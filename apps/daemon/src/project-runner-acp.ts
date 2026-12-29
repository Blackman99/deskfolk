/**
 * Profile-driven project-session runner for Agent Client Protocol agents (OpenCode and ZCode):
 * runs the user's installed agent unmodified in the project directory with no app instructions and
 * no app filesystem/terminal overrides (`fs` and `terminal` off), keeping permissions, model, plan
 * mode, `/` commands, tasks, spend, context occupancy and Stop in the app.
 *
 * OpenCode (`opencode acp`, measured on 2.5.1):
 * - `OPENCODE_CONFIG_CONTENT` injects ask-for-everything rules (V1 + V2, top-level and per built-in
 *   agent `build`/`plan`/`explore`/`general`), mounts `deskfolk` MCP with `codemode: false` for
 *   user sessions, and denies `execute` for consultants.
 * - Rejecting a permission request cancels the turn (`stopReason: "cancelled"`), distinguished from
 *   user Stop so the app posts why the step was refused.
 * - Plan mode (`mode: "plan"`) allows writes only under `~/.opencode/plan/` and turns a written
 *   plan file into a plan approval card at turn end.
 * - Subagent child sessions carry `_meta["opencode/child-session"]` and run past `end_turn`; the
 *   run stays open (`idle: true`) to answer child permission requests and post OpenCode's follow-up
 *   summary.
 * - `usage_update.cost.amount` is cumulative across `session/resume` and resets to 0 on
 *   `session/fork`; deltas are recorded atomically via `store.recordProjectCumulativeSpend`.
 *
 * ZCode (`zcode-acp`, untested live on this machine):
 * - Runs with minimal honest caps (`commands` only, `asksFirst: false`, no `elicitation.form` so
 *   a bridge cannot turn tool approvals into question cards), requires `resume` or `load`, checks
 *   unasked calls as they start, and reports discovered models to Settings (`noteAgentModels`).
 */
import { homedir } from "node:os";
import {
  PLAN_APPROVAL_KIND,
  type AgentModel,
  type AgentRunApproval,
  type AgentRunToolInfo,
  type AgentTask,
  type Message,
  type ProjectAgent,
  type ToolFrame,
} from "@real-bot/protocol";
import { acpContextUsage, carryContextLimit } from "./agents/agent-context";
import { estimateAgentCost } from "./agents/agent-prices";
import {
  discardOpenCodeSession,
  initializeAcpProject,
  OPENCODE_HIDDEN_COMMANDS,
  opencodeCommandsOf,
  opencodeConfigContent,
  opencodeOpenDirs,
  opencodePlanDir,
  projectOpenCodeOf,
  projectZCodeOf,
  type AcpLaunch,
  type AcpProjectCapabilities,
} from "./agents/opencode-acp";
import { acpToolActionOf } from "./agents/opencode-sessions";
import type { ResolvedAgent } from "./agents/runtime";
import { noteAgentModels } from "./agents/status";
import { type AgentDecision } from "./claude-code/policy";
import { placeOfCall } from "./claude-code/tool-place";
import { APP_DATA_REFUSAL } from "./engine/agent/app-data-guard";
import { AGENT_CREDENTIALS_REFUSAL, AGENT_KEYCHAIN_REFUSAL, agentRecordDirs } from "./engine/agent/credentials";
import { classifyAcpError, usageOf } from "./engine/agent/drivers/acp";
import { rpcPeer, RpcError, type RpcPeer } from "./engine/agent/jsonrpc";
import { decideAction, type AppAction } from "./engine/agent/policy";
import { agentTrace } from "./engine/agent/trace";
import { HttpError } from "./errors";
import { ulid } from "./ids";
import { namesSavedMail, projectPermission, sessionReadMail } from "./mail-tools/taint";
import { isDeskfolkAppTool } from "./project-app-tools";
import { DESCRIBE_PAGE_TOOL, SHOW_PAGE_TOOL } from "./live-page-tool";
import { READ_ONLY_REFUSAL } from "./permission-gate";
import {
  acpCommandsOf,
  createCommandMemory,
  frameOf,
  lineBlocks,
  spawnRecorded,
  takeNext,
  updateQueuedAcpEdit,
  type Block,
  type CommandMemory,
  type Queued,
} from "./project-acp";
import { questionDesk, type AgentAnswer, type QuestionDesk } from "./project-asks";
import { CONSULT_SERVER, CONSULT_TOOL, type ConsultDesk, type ConsultMount } from "./project-consult";
import { clip, COMPACTING, firstLine, slashCommandOf, targetText, type ProjectRunner } from "./project-runner";
import { agyContentOf, agyQuestionsOf } from "./project-runner-agy";
import type { Store } from "./store";
import { projectCorrectionBody, type EditMessageResult } from "./store/message-edits";
import { PartialCoalescer } from "./stream-coalesce";
import { isWithinPath } from "./workspace-paths";

const DISCARD_EXIT_WAIT_MS = 10_000;
const RPC_TIMEOUT_MS = 60_000;
const PROMPT_TIMEOUT_MS = 60 * 60_000;
const DEFAULT_SETTLE_MS = 4_000;
const IDLE_MAX_MS = 5 * 60_000;
const DEFAULT_AGENTS = new Set(["build", "plan", "explore", "general"]);

const APP_TOOL_NAMES = new Set([
  `${CONSULT_SERVER}_${CONSULT_TOOL}`,
  `${CONSULT_SERVER}_${DESCRIBE_PAGE_TOOL}`,
  `${CONSULT_SERVER}_${SHOW_PAGE_TOOL}`,
  `${CONSULT_SERVER}__${CONSULT_TOOL}`,
  `${CONSULT_SERVER}__${DESCRIBE_PAGE_TOOL}`,
  `${CONSULT_SERVER}__${SHOW_PAGE_TOOL}`,
]);

const SCHEDULING_TOOLS = new Set(["goal", "automation", "schedule"]);

export type AcpProjectDeps = {
  store: Store;
  consult?: ConsultDesk;
  resolve?: () => Promise<ResolvedAgent>;
  onTool?: (frame: ToolFrame) => void;
  settleMs?: number;
  idleMaxMs?: number;
  commands?: CommandMemory;
  discard?: (agent: AcpLaunch, sessionId: string) => Promise<void>;
};

export type ProjectAcpProfile = {
  agent: Extract<ProjectAgent, "opencode" | "zcode">;
  label: string;
  providerName: string;
  asksFirst: boolean;
  offerElicitation: boolean;
  supportsPlan: boolean;
  supportsTasks: boolean;
  supportsFork: boolean;
  supportsDelete: boolean;
  cumulativeCost: boolean;
  hiddenCommands: ReadonlySet<string>;
  checkUnasked: "at_end" | "at_start";
  mountMcpInConfig: boolean;
  planDir?: (home?: string) => string;
  openDirs?: (home?: string) => string[];
  buildEnv?: (opts: { consultMount: { command: string; args: string[]; env: Record<string, string> } | null; isConsultant: boolean; extraAgents: ReadonlySet<string> }) => Record<string, string>;
  parseCommands: (listed: unknown) => ReturnType<typeof acpCommandsOf>;
  loginHint: (en: boolean) => string;
  defaultResolve: (store: Store) => () => Promise<ResolvedAgent>;
  defaultDiscard?: (agent: AcpLaunch, sessionId: string) => Promise<void>;
  noteModels?: (models: AgentModel[], defaultModel: string | null) => void;
};

export const OPENCODE_PROJECT_PROFILE: ProjectAcpProfile = {
  agent: "opencode",
  label: "OpenCode",
  providerName: "OpenCode",
  asksFirst: true,
  offerElicitation: true,
  supportsPlan: true,
  supportsTasks: true,
  supportsFork: true,
  supportsDelete: true,
  cumulativeCost: true,
  hiddenCommands: OPENCODE_HIDDEN_COMMANDS,
  checkUnasked: "at_end",
  mountMcpInConfig: true,
  planDir: opencodePlanDir,
  openDirs: opencodeOpenDirs,
  buildEnv: (opts) => ({ OPENCODE_CONFIG_CONTENT: opencodeConfigContent(opts) }),
  parseCommands: opencodeCommandsOf,
  loginHint: (en) => (en ? "OpenCode is not signed in: run `opencode auth login` in a terminal." : "OpenCode 还没登录：在终端里运行 opencode auth login。"),
  defaultResolve: projectOpenCodeOf,
  defaultDiscard: discardOpenCodeSession,
};

export const ZCODE_PROJECT_PROFILE: ProjectAcpProfile = {
  agent: "zcode",
  label: "ZCode",
  providerName: "ZCode",
  asksFirst: false,
  offerElicitation: false,
  supportsPlan: false,
  supportsTasks: false,
  supportsFork: false,
  supportsDelete: false,
  cumulativeCost: false,
  hiddenCommands: new Set(),
  checkUnasked: "at_start",
  mountMcpInConfig: false,
  parseCommands: acpCommandsOf,
  loginHint: (en) => (en ? "ZCode is not signed in: sign in to ZCode first." : "ZCode 还没登录：先在 ZCode 里完成登录。"),
  defaultResolve: projectZCodeOf,
  noteModels: (models, defaultModel) => noteAgentModels("zcode", null, models, defaultModel),
};

type Answer = "allow" | "deny" | "revise";
type Waiting = { approval: AgentRunApproval; resolve: (answer: Answer, words?: string) => void };
type ChildMeta = { id: string; parentID?: string; title?: string; depth?: number };

type ToolState = {
  id: string;
  name: string;
  kind: string | null;
  title: string;
  rawInput: Record<string, unknown>;
  locations: string[];
  status: string | null;
  gated: boolean;
  started: boolean;
  finished: boolean;
  child: ChildMeta | null;
};

type Live = {
  runId: string;
  sessionId: string;
  queue: Queued[];
  abort: AbortController;
  rpc: RpcPeer | null;
  acpSession: string | null;
  stopped: boolean;
  ending: boolean;
  prevDone: Promise<void> | null;
  waiting: Waiting[];
  asks: QuestionDesk | null;
  tasks: Map<string, AgentTask>;
  inPrompt: boolean;
  hasChildActivity: boolean;
  postTurnText: string;
  deniedNotes: string[];
  writtenPlan: { path: string; content: string } | null;
  settle: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  wakeIdle: (() => void) | null;
  done: Promise<void>;
};

function childMetaOf(params: Record<string, unknown>, update?: Record<string, unknown>): ChildMeta | null {
  const fromUpdate = (update?._meta as Record<string, unknown> | undefined)?.["opencode/child-session"];
  const fromParams = (params._meta as Record<string, unknown> | undefined)?.["opencode/child-session"];
  const raw = (fromUpdate ?? fromParams) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) return null;
  return {
    id: raw.id,
    ...(typeof raw.parentID === "string" ? { parentID: raw.parentID } : {}),
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
    ...(typeof raw.depth === "number" ? { depth: raw.depth } : {}),
  };
}

function stopReason(decision: AgentDecision, en: boolean): string {
  if (decision.kind !== "deny") return en ? "the permission mode asks first" : "权限模式要求先问你";
  if (decision.reason === AGENT_CREDENTIALS_REFUSAL) return en ? "your agents' own settings and credentials are off limits" : "本机 Agent 自己的设置和凭据碰不得";
  if (decision.reason === APP_DATA_REFUSAL) return en ? "Deskfolk's own API token, its mail and its data folder as a whole are off limits" : "Deskfolk 自己的接口令牌、邮件和整个数据目录碰不得";
  if (decision.reason === AGENT_KEYCHAIN_REFUSAL) {
    return en ? "the keychain items that sign your agents in and hold this app's keys are off limits" : "钥匙串里 Agent 的登录和应用自己的密钥碰不得";
  }
  if (decision.reason === READ_ONLY_REFUSAL) return en ? "the permission mode is read-only" : "权限模式是只读";
  return decision.reason;
}

function formatStopNote(label: string, action: AppAction, reason: string, en: boolean): string {
  const target = action.appName === "shell" ? (action.command ?? "") : (action.paths[0] ?? action.vendorTool);
  const head = en
    ? `${label} was refused (${reason}):`
    : `已拦截 ${label} 的操作（${reason}）：`;
  if (!target) return head.slice(0, -1);
  if (target.includes("\n") || target.length > 120) return `${head}\n${target}`;
  return `${head} ${target}`;
}

function pickOption(options: unknown, kinds: readonly string[]): string | null {
  if (!Array.isArray(options)) return null;
  for (const kind of kinds) {
    const found = options.find((opt) => opt && typeof opt === "object" && (opt as { kind?: unknown }).kind === kind) as { optionId?: unknown } | undefined;
    if (typeof found?.optionId === "string") return found.optionId;
  }
  return null;
}

function extractModels(configOptions: unknown): { models: AgentModel[]; defaultModel: string | null } | null {
  if (!Array.isArray(configOptions)) return null;
  const opt = configOptions.find((entry) => entry && typeof entry === "object" && ((entry as { id?: unknown }).id === "model" || (entry as { category?: unknown }).category === "model")) as {
    currentValue?: unknown;
    options?: Array<{ value?: unknown; name?: unknown }>;
  } | undefined;
  if (!opt || !Array.isArray(opt.options)) return null;
  const models: AgentModel[] = [];
  for (const one of opt.options) {
    if (typeof one?.value !== "string" || !one.value) continue;
    models.push({ id: one.value, name: typeof one.name === "string" && one.name ? one.name : one.value, efforts: [] });
  }
  if (models.length === 0) return null;
  return { models, defaultModel: typeof opt.currentValue === "string" ? opt.currentValue : null };
}

function degradeImages(blocks: Block[], en: boolean): Block[] {
  const out: Block[] = [];
  let dropped = 0;
  for (const block of blocks) {
    if (block.type === "image") dropped += 1;
    else out.push(block);
  }
  if (dropped > 0) {
    const note = en
      ? `[${dropped} image attachment(s) omitted: this agent does not accept image blocks]`
      : `[已省略 ${dropped} 张图片附件：该 Agent 当前不支持图片输入]`;
    out.push({ type: "text", text: note });
  }
  return out.length > 0 ? out : [{ type: "text", text: "" }];
}

function isSearchOnlyExecute(tool: Pick<ToolState, "name" | "rawInput">): boolean {
  if (tool.name !== "execute") return false;
  const code = typeof tool.rawInput.code === "string" ? tool.rawInput.code.trim() : "";
  return /^return\s+search\s*\(\s*\{[^{}]*\}\s*\)\s*;?$/.test(code);
}

/** Creates a project-session runner for an ACP agent driven by `profile`. */
export function createAcpProjectRunner(profile: ProjectAcpProfile, deps: AcpProjectDeps): ProjectRunner {
  const { store } = deps;
  const resolveAgentFor = deps.resolve ?? profile.defaultResolve(store);
  const discard = deps.discard ?? profile.defaultDiscard;
  const commands = deps.commands ?? createCommandMemory();
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS;
  const idleMaxMs = deps.idleMaxMs ?? IDLE_MAX_MS;
  const liveBySession = new Map<string, Live>();
  const liveByRun = new Map<string, Live>();
  const lastDoneBySession = new Map<string, Promise<void>>();
  const extraAgents = new Set<string>();
  const pendingDiscards = new Set<Promise<void>>();
  let closing = false;

  const en = () => store.settingsCached().locale === "en";
  const hiddenLine = (cmd: string) => (en()
    ? `/${cmd} is unavailable in a project session: ${profile.label} exits when this run finishes.`
    : `项目会话里不能用 /${cmd}：这一轮结束时 ${profile.label} 进程会退出。`);

  function emitTasks(live: Live): void {
    store.updateAgentRun(live.runId, { tasks: [...live.tasks.values()] });
  }

  function finishRunningTasks(live: Live, status: "completed" | "stopped"): void {
    let changed = false;
    const now = new Date().toISOString();
    for (const [id, task] of live.tasks) {
      if (task.status === "running") {
        live.tasks.set(id, { ...task, status, ended_at: now });
        changed = true;
      }
    }
    if (changed) emitTasks(live);
  }

  function scheduleSettle(live: Live): void {
    if (live.inPrompt || live.stopped) return;
    if (live.settle) clearTimeout(live.settle);
    live.settle = setTimeout(() => {
      live.settle = null;
      if (live.inPrompt || live.stopped) return;
      if (live.postTurnText.trim()) {
        store.insertAgentLine(live.sessionId, { kind: "bot", body: live.postTurnText.trim() });
        live.postTurnText = "";
      }
      finishRunningTasks(live, "completed");
      live.hasChildActivity = false;
      live.wakeIdle?.();
    }, settleMs);
  }

  function cancelTimers(live: Live): void {
    if (live.settle) { clearTimeout(live.settle); live.settle = null; }
    if (live.idleTimer) { clearTimeout(live.idleTimer); live.idleTimer = null; }
  }

  function startRun(sessionId: string, first: Queued): void {
    const project = store.projectOf(sessionId);
    if (!project) return;
    const run = store.createAgentRun(sessionId);
    const abort = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    const live: Live = {
      runId: run.id,
      sessionId,
      queue: [first],
      abort,
      rpc: null,
      acpSession: project.agentSession,
      stopped: false,
      ending: false,
      prevDone: lastDoneBySession.get(sessionId) ?? null,
      waiting: [],
      asks: null,
      tasks: new Map(),
      inPrompt: false,
      hasChildActivity: false,
      postTurnText: "",
      deniedNotes: [],
      writtenPlan: null,
      settle: null,
      idleTimer: null,
      wakeIdle: null,
      done,
    };
    liveBySession.set(sessionId, live);
    liveByRun.set(run.id, live);
    lastDoneBySession.set(sessionId, done);

    void executeRun(live).finally(() => {
      live.ending = true;
      cancelTimers(live);
      live.asks?.close();
      live.asks = null;
      if (liveBySession.get(sessionId) === live) liveBySession.delete(sessionId);
      liveByRun.delete(live.runId);
      resolveDone();
    });
  }

  async function executeRun(live: Live): Promise<void> {
    if (live.prevDone) await live.prevDone;
    const project = store.projectOf(live.sessionId);
    if (!project) {
      store.updateAgentRun(live.runId, { status: "failed", error: "project session no longer exists" });
      return;
    }
    live.acpSession = project.agentSession;
    const isConsultant = project.parentId !== null;
    const resolved = await resolveAgentFor();
    if (!resolved.ok) {
      const msg = resolved.error;
      store.insertAgentLine(live.sessionId, { kind: "system", body: msg });
      store.updateAgentRun(live.runId, { status: "failed", error: msg });
      return;
    }

    const waitApproval = (rawApproval: AgentRunApproval, timeoutMs?: number): Promise<{ answer: Answer; words?: string; timedOut?: boolean }> =>
      new Promise((resolve) => {
        const approval: AgentRunApproval = { ...rawApproval, id: rawApproval.id ?? ulid() };
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const entry: Waiting = {
          approval,
          resolve: (answer, words) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            const next = live.waiting[0];
            if (!live.stopped) {
              store.updateAgentRun(
                live.runId,
                next
                  ? { status: "waiting_approval", approval: next.approval }
                  : { status: (live.asks?.open().length ?? 0) > 0 ? "waiting_approval" : "running", approval: null },
              );
            }
            resolve({ answer, words });
          },
        };
        live.waiting.push(entry);
        if (live.waiting.length === 1) store.updateAgentRun(live.runId, { status: "waiting_approval", approval });
        if (timeoutMs && timeoutMs > 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const idx = live.waiting.indexOf(entry);
            if (idx >= 0) live.waiting.splice(idx, 1);
            const next = live.waiting[0];
            if (!live.stopped) {
              store.updateAgentRun(
                live.runId,
                next
                  ? { status: "waiting_approval", approval: next.approval }
                  : { status: (live.asks?.open().length ?? 0) > 0 ? "waiting_approval" : "running", approval: null },
              );
            }
            resolve({ answer: "deny", timedOut: true });
          }, timeoutMs);
        }
      });

    let consultMount: ConsultMount | null = null;
    if (!isConsultant && deps.consult) {
      consultMount = deps.consult.mount(live.sessionId, live.runId, {
        waitApproval: async (approval, timeoutMs) => {
          const r = await waitApproval(approval, timeoutMs);
          if (r.timedOut) return "timeout";
          return r.answer === "allow" ? "allow" : "deny";
        },
        isPlanMode: () => profile.supportsPlan && (store.projectOf(live.sessionId)?.mode ?? null) === "plan",
      });
    }
    const stdioMcp = consultMount ? consultMount.stdio() : null;
    const extraEnv = profile.buildEnv
      ? profile.buildEnv({ consultMount: profile.mountMcpInConfig ? stdioMcp : null, isConsultant, extraAgents })
      : {};
    const env = { ...resolved.env, ...extraEnv };
    const mcpServers = !profile.mountMcpInConfig && stdioMcp
      ? [{ name: CONSULT_SERVER, command: stdioMcp.command, args: stdioMcp.args, env: Object.entries(stdioMcp.env).map(([name, value]) => ({ name, value })) }]
      : [];

    const child = spawnRecorded(store, live.abort, resolved.executable, resolved.args, project.dir, env);
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    const rpc = rpcPeer(child.stdout!, child.stdin!, { jsonrpc: true, trace: agentTrace(live.runId) });
    live.rpc = rpc;
    void exited.then(() => rpc.close(new Error(`${profile.label} exited`)));

    const partial = new PartialCoalescer<string, string>((runId, text) => {
      if (!live.stopped) store.updateAgentRun(runId, { partial: text });
    });
    const asks = questionDesk(store, live.sessionId, (open) => {
      if (live.stopped) return;
      store.updateAgentRun(live.runId, { status: open.length > 0 || live.waiting.length > 0 ? "waiting_approval" : "running", asks: open });
    });
    live.asks = asks;

    const tools = new Map<string, ToolState>();
    let said = "";
    let lastHadTool = false;
    let model = project.model ?? "";
    let lastCostTicks: number | null = null;
    let caps: AcpProjectCapabilities;

    const currentMode = () => store.projectOf(live.sessionId)?.mode ?? null;
    const planDir = profile.planDir ? profile.planDir(homedir()) : null;
    const openDirs = profile.openDirs ? profile.openDirs(homedir()) : [];

    const emitToolFrame = (tool: ToolState, phase: "started" | "exited", ok?: boolean) => {
      if (!deps.onTool) return;
      const action = acpToolActionOf(tool, project.dir);
      const frame = frameOf(action);
      const { place, action: shellAction } = placeOfCall(frame.place.tool, frame.place.input, {
        projectDir: project.dir,
        cwd: action.cwd,
        home: homedir(),
        configDirs: store.allAgentConfigDirs(),
      });
      const info: AgentRunToolInfo = {
        session_id: live.sessionId,
        agent_id: tool.child?.id ?? null,
        place,
        ...(shellAction ? { action: shellAction } : {}),
        model: model || null,
        at: new Date().toISOString(),
        ...(phase === "exited" ? { ok } : {}),
      };
      deps.onTool({
        type: "tool",
        turn_id: live.runId,
        id: tool.id,
        name: frame.name,
        phase,
        ...(frame.command !== undefined ? { command: frame.command, target: frame.command } : { target: frame.target ?? targetText(place) }),
        ...(phase === "exited" ? { exit_code: ok ? 0 : 1 } : {}),
        agent_run: info,
      });
    };

    const ensureChildTask = (childMeta: ChildMeta) => {
      if (!profile.supportsTasks) return;
      live.hasChildActivity = true;
      const existing = live.tasks.get(childMeta.id);
      if (!existing) {
        live.tasks.set(childMeta.id, {
          id: childMeta.id,
          tool_use_id: null,
          kind: "subagent",
          status: "running",
          description: childMeta.title || "Subagent",
          command: null,
          agent_type: null,
          activity: null,
          summary: null,
          tool_uses: 0,
          tokens: null,
          started_at: new Date().toISOString(),
          ended_at: null,
          output_file: null,
        });
        emitTasks(live);
      }
    };

    const judgeCall = (tool: ToolState, isChild: boolean): { allow: true } | { ask: true; action: AppAction; approval: AgentRunApproval } | { deny: true; action: AppAction; reason: string } => {
      const action = acpToolActionOf(tool, project.dir);
      const toolLower = tool.name.toLowerCase();

      // App's own MCP tools (consult, show_page, describe_page, mail_*): main user session only.
      if (APP_TOOL_NAMES.has(toolLower) || isDeskfolkAppTool(toolLower, CONSULT_SERVER)) {
        if (isChild || isConsultant) {
          return { deny: true, action, reason: en() ? "only the main session may use Deskfolk tools" : "只有主会话能调用应用工具" };
        }
        return { allow: true };
      }

      // Scheduling tools that outlive the run process.
      if (SCHEDULING_TOOLS.has(toolLower)) {
        return {
          deny: true,
          action,
          reason: en() ? `${profile.label} ends when this run finishes, so schedules cannot run` : `这一轮结束时 ${profile.label} 会退出，不能设定后续计划任务`,
        };
      }

      // Dynamic subagent guard (OpenCode): if a subagent specifies a custom agent name not covered by
      // our injected `OPENCODE_CONFIG_CONTENT` ask rules, refuse once and add it for the next run.
      if (profile.agent === "opencode" && toolLower === "subagent") {
        const subName = typeof tool.rawInput.agent === "string"
          ? tool.rawInput.agent
          : typeof tool.rawInput.subagent_type === "string"
            ? tool.rawInput.subagent_type
            : null;
        if (subName && !DEFAULT_AGENTS.has(subName) && !extraAgents.has(subName)) {
          extraAgents.add(subName);
          return {
            deny: true,
            action,
            reason: en()
              ? `subagent "${subName}" was not covered by permission rules yet; send another message to retry with it covered`
              : `子代理「${subName}」尚未纳入权限规则；再发一句即可在下一轮启用`,
          };
        }
        if (isConsultant || currentMode() === "plan") {
          return { deny: true, action, reason: en() ? "subagents are disabled in read-only or plan mode" : "只读或计划模式下不能启动子代理" };
        }
        const mode = store.projectPermissionMode(live.sessionId);
        if (mode === "read_only") return { deny: true, action, reason: READ_ONLY_REFUSAL };
        return { allow: true };
      }

      // Plan mode: allow writes strictly inside OpenCode's plan folder; deny every other mutation.
      const inPlan = profile.supportsPlan && currentMode() === "plan";
      if (inPlan && planDir && action.appName === "write_file" && action.paths.length > 0 && action.paths.every((p) => isWithinPath(planDir, p, process.platform))) {
        const content = typeof tool.rawInput.content === "string" ? tool.rawInput.content : null;
        if (content) live.writtenPlan = { path: action.paths[0]!, content };
        return { allow: true };
      }
      if (inPlan && (action.appName === "write_file" || action.appName === "shell" || action.appName === "other")) {
        return { deny: true, action, reason: en() ? "plan mode only allows reading and writing the plan file" : "计划模式下只读，除计划文件外不能改动或执行命令" };
      }

      // Read-only / consultant mode: refuse unknown tools (`other`, e.g. `execute`).
      if (namesSavedMail([action.command, action.paths])) store.markMailTaint("session", live.sessionId);
      const permMode = projectPermission(store, live.sessionId);
      if (action.appName === "other") {
        if (isSearchOnlyExecute(tool)) return { allow: true };
        if (permMode === "read_only") return { deny: true, action, reason: READ_ONLY_REFUSAL };
        if (permMode === "ask_first") {
          return {
            ask: true,
            action,
            approval: { kind_key: "tool", target: action.vendorTool, summary: clip(tool.title || action.vendorTool, 300) },
          };
        }
        return { allow: true };
      }

      const decision = decideAction(action, {
        mode: "work",
        permission: permMode,
        afterMail: sessionReadMail(store, live.sessionId),
        workspace: project.dir,
        home: homedir(),
        configDirs: store.allAgentConfigDirs(),
        openDirs,
        readableDirs: agentRecordDirs(homedir(), (runner) => (runner === "claude_code" ? store.claudeCodeConfigDirs() : store.agentConfigDirs(runner))),
      });
      if (decision.kind === "allow") return { allow: true };
      if (decision.kind === "deny") return { deny: true, action, reason: stopReason(decision, en()) };
      return { ask: true, action, approval: decision.approval };
    };

    const handlePermission = async (params: Record<string, unknown>): Promise<unknown> => {
      const tc = (params.toolCall ?? {}) as Record<string, unknown>;
      const childMeta = childMetaOf(params, tc);
      if (childMeta) ensureChildTask(childMeta);
      const id = typeof tc.toolCallId === "string" && tc.toolCallId ? tc.toolCallId : `perm_${Date.now()}`;
      const existing = tools.get(id);
      const locations = Array.isArray(tc.locations) ? (tc.locations as Array<{ path?: unknown }>).flatMap((l) => (typeof l.path === "string" ? [l.path] : [])) : (existing?.locations ?? []);
      const rawInput = tc.rawInput && typeof tc.rawInput === "object" ? (tc.rawInput as Record<string, unknown>) : (existing?.rawInput ?? {});
      const tool: ToolState = existing ?? {
        id,
        name: typeof tc.name === "string" ? tc.name : (typeof tc.title === "string" ? tc.title : "tool"),
        kind: typeof tc.kind === "string" ? tc.kind : null,
        title: typeof tc.title === "string" ? tc.title : "",
        rawInput,
        locations,
        status: typeof tc.status === "string" ? tc.status : "pending",
        gated: true,
        started: false,
        finished: false,
        child: childMeta,
      };
      tool.gated = true;
      tool.rawInput = rawInput;
      tool.locations = locations;
      if (typeof tc.name === "string" && tc.name) tool.name = tc.name;
      if (typeof tc.title === "string" && tc.title) tool.title = tc.title;
      if (typeof tc.kind === "string" && tc.kind) tool.kind = tc.kind;
      if (childMeta) tool.child = childMeta;
      tools.set(id, tool);

      const allowId = pickOption(params.options, ["allow_once"]) ?? "once";
      const rejectId = pickOption(params.options, ["reject_once", "reject_always"]) ?? "reject";

      const verdict = judgeCall(tool, childMeta !== null);
      if ("allow" in verdict) {
        if (tool.name.toLowerCase() === "subagent") live.hasChildActivity = true;
        return { outcome: { outcome: "selected", optionId: allowId } };
      }
      if ("deny" in verdict) {
        live.deniedNotes.push(formatStopNote(profile.label, verdict.action, verdict.reason, en()));
        return { outcome: { outcome: "selected", optionId: rejectId } };
      }
      // Ask first: put up approval card and wait for user decision.
      const { answer } = await waitApproval(verdict.approval);
      if (answer === "allow") {
        return { outcome: { outcome: "selected", optionId: allowId } };
      }
      live.deniedNotes.push(formatStopNote(profile.label, verdict.action, en() ? "you denied it" : "你拒绝了这一步", en()));
      return { outcome: { outcome: "selected", optionId: rejectId } };
    };

    const checkUnaskedTool = (tool: ToolState) => {
      if (tool.gated || live.stopped) return;
      const verdict = judgeCall(tool, tool.child !== null);
      if ("allow" in verdict) return;
      const reason = "deny" in verdict ? verdict.reason : (en() ? "the permission mode asks first" : "权限模式要求先问你");
      live.deniedNotes.push(formatStopNote(profile.label, verdict.action, reason, en()));
      if (live.acpSession && !rpc.closed) rpc.notify("session/cancel", { sessionId: live.acpSession });
    };

    rpc.onRequest(async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      if (method === "session/request_permission") return handlePermission(p);
      if (method === "elicitation/create" && profile.offerElicitation) {
        const parsed = agyQuestionsOf(p.requestedSchema);
        if (!parsed) return { action: "decline" };
        const answers: AgentAnswer[] | null = await asks.ask(parsed.map((q) => q.question));
        if (!answers) return { action: "cancel" };
        return { action: "accept", content: agyContentOf(parsed, answers) };
      }
      throw new RpcError(-32601, `unsupported method: ${method}`);
    });

    rpc.onNotification((method, params) => {
      if (method !== "session/update") return;
      const p = (params ?? {}) as Record<string, unknown>;
      const update = p.update as Record<string, unknown> | undefined;
      if (!update) return;
      if (live.acpSession && typeof p.sessionId === "string" && p.sessionId !== live.acpSession) return;
      const childMeta = childMetaOf(p, update);
      const kind = update.sessionUpdate;

      if (kind === "available_commands_update") {
        const parsed = profile.parseCommands(update.availableCommands);
        if (parsed.length > 0) commands.set(project.dir, parsed);
        return;
      }

      if (kind === "usage_update") {
        // Ignore child session usage updates so subagent context/cost never overwrites parent.
        if (childMeta) return;
        const ctx = acpContextUsage(update, model || null);
        if (ctx) store.recordProjectContext(live.sessionId, carryContextLimit(store.projectOf(live.sessionId)?.context, ctx));
        const cost = update.cost as { amount?: unknown } | undefined;
        if (typeof cost?.amount === "number" && Number.isFinite(cost.amount) && cost.amount >= 0) {
          lastCostTicks = Math.round(cost.amount * 1e10);
        }
        return;
      }

      if (kind === "agent_message_chunk") {
        if (childMeta) {
          ensureChildTask(childMeta);
          return;
        }
        const content = update.content as { type?: string; text?: string } | undefined;
        if (content?.type !== "text" || typeof content.text !== "string") return;
        if (live.inPrompt) {
          if (lastHadTool && said.length > 0 && !said.endsWith("\n\n")) said += "\n\n";
          lastHadTool = false;
          said += content.text;
          partial.push(live.runId, said);
        } else if (live.hasChildActivity) {
          live.postTurnText += content.text;
          scheduleSettle(live);
        }
        return;
      }

      if (kind === "tool_call" || kind === "tool_call_update") {
        const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
        if (!id) return;
        if (childMeta) ensureChildTask(childMeta);
        const raw = (update.rawInput ?? update.args) as Record<string, unknown> | undefined;
        const locations = Array.isArray(update.locations) ? (update.locations as Array<{ path?: unknown }>).flatMap((l) => (typeof l.path === "string" ? [l.path] : [])) : [];
        let tool = tools.get(id);
        if (!tool) {
          tool = {
            id,
            name: typeof update.name === "string" ? update.name : (typeof update.title === "string" ? update.title : "tool"),
            kind: typeof update.kind === "string" ? update.kind : null,
            title: typeof update.title === "string" ? update.title : "",
            rawInput: raw && typeof raw === "object" ? raw : {},
            locations,
            status: typeof update.status === "string" ? update.status : null,
            gated: false,
            started: false,
            finished: false,
            child: childMeta,
          };
          tools.set(id, tool);
        } else {
          if (typeof update.name === "string" && update.name) tool.name = update.name;
          if (typeof update.kind === "string" && update.kind) tool.kind = update.kind;
          if (typeof update.title === "string" && update.title) tool.title = update.title;
          if (raw && typeof raw === "object" && Object.keys(raw).length > 0) tool.rawInput = raw;
          if (locations.length > 0) tool.locations = locations;
          if (typeof update.status === "string") tool.status = update.status;
          if (childMeta) tool.child = childMeta;
        }
        if (tool.name.toLowerCase() === "subagent" && !childMeta) live.hasChildActivity = true;

        if (!tool.started && (tool.status === "in_progress" || tool.status === "completed" || tool.status === "failed")) {
          tool.started = true;
          if (!childMeta) lastHadTool = true;
          emitToolFrame(tool, "started");
          if (childMeta && profile.supportsTasks) {
            const task = live.tasks.get(childMeta.id);
            if (task) {
              live.tasks.set(childMeta.id, { ...task, tool_uses: (task.tool_uses ?? 0) + 1, activity: clip(tool.title || tool.name, 120) });
              emitTasks(live);
            }
          } else if (live.inPrompt && !live.stopped) {
            store.updateAgentRun(live.runId, { activity: clip(tool.title || tool.name, 120) });
          }
          if (profile.checkUnasked === "at_start") checkUnaskedTool(tool);
        }

        if (!tool.finished && (tool.status === "completed" || tool.status === "failed")) {
          tool.finished = true;
          emitToolFrame(tool, "exited", tool.status === "completed");
          if (profile.checkUnasked === "at_end") checkUnaskedTool(tool);
          if (!live.inPrompt && live.hasChildActivity) scheduleSettle(live);
        }
      }
    });

    try {
      caps = await initializeAcpProject(rpc, { offerElicitation: profile.offerElicitation, timeoutMs: RPC_TIMEOUT_MS });
      if (!caps.resume && !caps.load) {
        const msg = en()
          ? `${profile.label} does not support resuming or loading sessions over ACP.`
          : `${profile.label} 的 ACP 接口不支持恢复或加载会话，无法用于项目会话。`;
        store.insertAgentLine(live.sessionId, { kind: "system", body: msg });
        store.updateAgentRun(live.runId, { status: "failed", error: msg });
        return;
      }

      // Open, fork, or resume the ACP session.
      const openSession = async (): Promise<{ sessionId: string; configOptions?: unknown }> => {
        const current = store.projectOf(live.sessionId);
        // 1. Imported session that hasn't been forked yet.
        if (!live.acpSession && current?.source && profile.supportsFork && caps.fork) {
          try {
            const forked = await rpc.request<{ sessionId: string; configOptions?: unknown }>(
              "session/fork",
              { sessionId: current.source, cwd: project.dir, mcpServers },
              RPC_TIMEOUT_MS,
            );
            return forked;
          } catch (error) {
            const dirHint = error instanceof RpcError && error.data && typeof error.data === "object"
              ? (error.data as { directory?: unknown }).directory
              : null;
            if (typeof dirHint === "string" && dirHint) {
              return rpc.request<{ sessionId: string; configOptions?: unknown }>(
                "session/fork",
                { sessionId: current.source, cwd: dirHint, mcpServers },
                RPC_TIMEOUT_MS,
              );
            }
            throw error;
          }
        }
        // 2. Existing session: resume (or load if resume unsupported).
        if (live.acpSession) {
          const method = caps.resume ? "session/resume" : "session/load";
          try {
            const res = await rpc.request<{ configOptions?: unknown }>(
              method,
              { sessionId: live.acpSession, cwd: project.dir, mcpServers },
              RPC_TIMEOUT_MS,
            );
            return { sessionId: live.acpSession, configOptions: res?.configOptions };
          } catch (error) {
            const dirHint = error instanceof RpcError && error.data && typeof error.data === "object"
              ? (error.data as { directory?: unknown }).directory
              : null;
            if (typeof dirHint === "string" && dirHint) {
              const res = await rpc.request<{ configOptions?: unknown }>(
                method,
                { sessionId: live.acpSession, cwd: dirHint, mcpServers },
                RPC_TIMEOUT_MS,
              );
              return { sessionId: live.acpSession, configOptions: res?.configOptions };
            }
            // Session no longer exists on agent: re-fork if source exists, otherwise note clearly and start fresh.
            if (error instanceof RpcError && (error.code === -32602 || error.code === -32603)) {
              if (current?.source && profile.supportsFork && caps.fork) {
                try {
                  return await rpc.request<{ sessionId: string; configOptions?: unknown }>(
                    "session/fork",
                    { sessionId: current.source, cwd: project.dir, mcpServers },
                    RPC_TIMEOUT_MS,
                  );
                } catch {
                  // Fall through to fresh session.
                }
              }
              store.insertAgentLine(live.sessionId, {
                kind: "system",
                body: en()
                  ? `The previous ${profile.label} session could not be found; started a new conversation.`
                  : `之前的 ${profile.label} 会话已找不到，已开启一段新对话。`,
              });
              return rpc.request<{ sessionId: string; configOptions?: unknown }>("session/new", { cwd: project.dir, mcpServers }, RPC_TIMEOUT_MS);
            }
            throw error;
          }
        }
        // 3. Brand new session.
        return rpc.request<{ sessionId: string; configOptions?: unknown }>("session/new", { cwd: project.dir, mcpServers }, RPC_TIMEOUT_MS);
      };

      const opened = await openSession();
      live.acpSession = opened.sessionId;
      store.recordProjectAgentSession(live.sessionId, opened.sessionId);

      // Record discovered models for agents that only list them in session configOptions (ZCode).
      if (profile.noteModels && opened.configOptions) {
        const discovered = extractModels(opened.configOptions);
        if (discovered) profile.noteModels(discovered.models, discovered.defaultModel);
      }

      // Apply configured model and mode (build / plan) via `session/set_config_option`.
      if (project.model) {
        model = project.model;
        await rpc.request("session/set_config_option", { sessionId: live.acpSession, configId: "model", value: project.model }, RPC_TIMEOUT_MS).catch(() => undefined);
      } else if (opened.configOptions) {
        const discovered = extractModels(opened.configOptions);
        if (discovered?.defaultModel) model = discovered.defaultModel;
      }
      if (profile.supportsPlan) {
        const desiredMode = currentMode() === "plan" ? "plan" : "build";
        await rpc.request("session/set_config_option", { sessionId: live.acpSession, configId: "mode", value: desiredMode }, RPC_TIMEOUT_MS).catch(() => undefined);
      }

      // Prompt loop.
      while (!live.stopped) {
        const next = takeNext(live.queue);
        if (!next) break;
        if (next.command && profile.hiddenCommands.has(next.command)) {
          store.insertAgentLine(live.sessionId, { kind: "system", body: hiddenLine(next.command) });
          continue;
        }
        if (next.command === "compact") {
          store.updateAgentRun(live.runId, { activity: COMPACTING[en() ? "en" : "zh"] });
        }

        said = "";
        lastHadTool = false;
        live.deniedNotes = [];
        live.writtenPlan = null;
        live.inPrompt = true;
        const promptBlocks = caps.image ? next.blocks : degradeImages(next.blocks, en());
        let promptRes: { stopReason?: string; usage?: Record<string, number> };
        try {
          promptRes = await rpc.request<{ stopReason?: string; usage?: Record<string, number> }>(
            "session/prompt",
            { sessionId: live.acpSession, prompt: promptBlocks },
            PROMPT_TIMEOUT_MS,
          );
        } finally {
          live.inPrompt = false;
          partial.flush(live.runId);
          store.updateAgentRun(live.runId, { activity: null, partial: null });
        }

        // Record spend (tokens + OpenCode cumulative cost delta).
        const used = usageOf(promptRes?.usage);
        if (used || lastCostTicks !== null) {
          try {
            if (profile.cumulativeCost) {
              store.recordProjectCumulativeSpend(live.sessionId, {
                kind: "turn",
                purpose: "project",
                botId: null,
                turnId: live.runId,
                providerId: "",
                providerName: profile.providerName,
                model,
                thinkingLevel: null,
                inputTokens: used?.input ?? null,
                outputTokens: used?.output ?? null,
                totalTokens: used ? used.input + used.output : null,
                cachedTokens: used?.cached ?? null,
                reasoningTokens: null,
                agentSession: live.acpSession,
                totalCostTicks: lastCostTicks,
                estimatedCostUsdTicks: lastCostTicks === null && used
                  ? estimateAgentCost(model, { inputTokens: used.input, outputTokens: used.output, cachedTokens: used.cached })
                  : null,
                missingReason: null,
              });
            } else if (used) {
              store.insertSpend({
                kind: "turn",
                purpose: "project",
                sessionId: live.sessionId,
                botId: null,
                turnId: live.runId,
                providerId: "",
                providerName: profile.providerName,
                model,
                thinkingLevel: null,
                inputTokens: used.input,
                outputTokens: used.output,
                totalTokens: used.input + used.output,
                cachedTokens: used.cached,
                reasoningTokens: null,
                costUsdTicks: null,
                estimatedCostUsdTicks: estimateAgentCost(model, { inputTokens: used.input, outputTokens: used.output, cachedTokens: used.cached }),
                missingReason: null,
              });
            }
          } catch (error) {
            console.error(`[project ${live.sessionId}] could not record spend`, error);
          }
        }

        const reply = said.trim();
        if (reply) store.insertAgentLine(live.sessionId, { kind: "bot", body: reply });
        else if (next.command === "compact" && !live.stopped && live.deniedNotes.length === 0) {
          store.insertAgentLine(live.sessionId, {
            kind: "system",
            body: en()
              ? `Ran /compact: ${profile.label} condensed the earlier conversation into a summary.`
              : `已执行 /compact：${profile.label} 把之前的对话压成了摘要。`,
          });
        }
        for (const note of live.deniedNotes) {
          store.insertAgentLine(live.sessionId, { kind: "system", body: note });
        }

        // Plan approval card when plan mode wrote a plan file.
        const writtenPlan = live.writtenPlan as { path: string; content: string } | null;
        if (profile.supportsPlan && currentMode() === "plan" && writtenPlan && !live.stopped && live.deniedNotes.length === 0) {
          const { answer, words } = await waitApproval({ kind_key: PLAN_APPROVAL_KIND, target: writtenPlan.path, summary: writtenPlan.content });
          if (live.stopped) break;
          if (answer === "allow") {
            store.tuneProjectSession(live.sessionId, { mode: null });
            await rpc.request("session/set_config_option", { sessionId: live.acpSession, configId: "mode", value: "build" }, RPC_TIMEOUT_MS).catch(() => undefined);
            live.queue.unshift({
              blocks: [{ type: "text", text: en() ? "The plan is approved. Carry it out now." : "计划已批准，现在按计划去做。" }],
              command: null,
              messageId: null,
            });
            continue;
          }
          if (answer === "revise" && words) {
            live.queue.unshift({ blocks: [{ type: "text", text: words }], command: null, messageId: null });
            continue;
          }
        }

        // Keep run open (idle) while background child sessions are active (OpenCode subagents).
        if (!live.stopped && live.queue.length === 0 && live.hasChildActivity) {
          store.updateAgentRun(live.runId, { idle: true, activity: null, partial: null });
          await new Promise<void>((resolve) => {
            live.wakeIdle = () => { live.wakeIdle = null; resolve(); };
            live.idleTimer = setTimeout(() => {
              live.idleTimer = null;
              if (live.postTurnText.trim()) {
                store.insertAgentLine(live.sessionId, { kind: "bot", body: live.postTurnText.trim() });
                live.postTurnText = "";
              }
              finishRunningTasks(live, "completed");
              live.hasChildActivity = false;
              live.wakeIdle?.();
            }, idleMaxMs);
          });
          store.updateAgentRun(live.runId, { idle: false });
        }
      }

      live.ending = true;
      if (liveBySession.get(live.sessionId) === live) liveBySession.delete(live.sessionId);
      if (live.stopped) {
        finishRunningTasks(live, "stopped");
        store.updateAgentRun(live.runId, { status: "stopped", activity: null, partial: null, approval: null, idle: false });
      } else {
        finishRunningTasks(live, "completed");
        store.updateAgentRun(live.runId, { status: "completed", activity: null, partial: null, approval: null, idle: false });
      }
    } catch (error) {
      live.ending = true;
      if (liveBySession.get(live.sessionId) === live) liveBySession.delete(live.sessionId);
      partial.flush(live.runId);
      const reply = said.trim();
      if (reply) store.insertAgentLine(live.sessionId, { kind: "bot", body: reply });
      if (live.stopped) {
        finishRunningTasks(live, "stopped");
        store.updateAgentRun(live.runId, { status: "stopped", activity: null, partial: null, approval: null, idle: false });
      } else {
        const classified = classifyAcpError(error);
        const rawMsg = error instanceof Error ? error.message : String(error);
        const detail = classified.failKind === "agent_signed_out"
          ? profile.loginHint(en())
          : (firstLine(rawMsg) || firstLine(stderr) || `${profile.label} failed`);
        store.insertAgentLine(live.sessionId, { kind: "system", body: detail });
        finishRunningTasks(live, "stopped");
        store.updateAgentRun(live.runId, { status: "failed", error: detail, activity: null, partial: null, approval: null, idle: false });
      }
    } finally {
      consultMount?.close();
      if (live.acpSession && !rpc.closed) {
        await rpc.request("session/close", { sessionId: live.acpSession }, 2_000).catch(() => undefined);
      }
      rpc.close();
      live.abort.abort();
      await exited;
    }
  }

  return {
    heard(message: Message) {
      if (closing) return;
      const project = store.projectOf(message.session_id);
      if (!project || project.agent !== profile.agent) return;
      if (project.parentId === null) store.nameProjectSessionIfUnnamed(message.session_id, message.body);
      const live = liveBySession.get(message.session_id);
      // If a plan card or question card is waiting, your line feeds back to it.
      if (live?.asks?.takeLine(message)) return;
      if (live?.waiting[0]?.approval.kind_key === PLAN_APPROVAL_KIND) {
        live.waiting.shift()!.resolve("revise", message.body);
        return;
      }
      const entry: Queued = { blocks: lineBlocks(store, message, en()), command: slashCommandOf(message.body), messageId: message.id };
      if (live && !live.stopped && !live.ending) {
        live.queue.push(entry);
        if (live.wakeIdle) {
          cancelTimers(live);
          live.wakeIdle();
        }
        return;
      }
      startRun(message.session_id, entry);
    },

    noteEdited(result: EditMessageResult) {
      if (closing || !result.edit) return;
      const sessionId = result.message.session_id;
      const project = store.projectOf(sessionId);
      if (!project || project.agent !== profile.agent) return;
      const locale = store.settingsCached().locale;
      const live = liveBySession.get(sessionId);
      if (live && !live.stopped && !live.ending) {
        if (updateQueuedAcpEdit(live.queue, store, result, locale, slashCommandOf)) return;
        live.queue.push({
          blocks: [{ type: "text", text: projectCorrectionBody(locale, result.edit.body_after, result.edit.body_before) }],
          command: null,
          messageId: null,
          editOf: result.message.id,
          editBefore: result.edit.body_before,
        });
        if (live.wakeIdle) {
          cancelTimers(live);
          live.wakeIdle();
        }
        return;
      }
      startRun(sessionId, {
        blocks: [{ type: "text", text: projectCorrectionBody(locale, result.edit.body_after, result.edit.body_before) }],
        command: null,
        messageId: null,
      });
    },

    answer(runId: string, allow: boolean) {
      const live = liveByRun.get(runId);
      const head = live?.waiting.shift();
      if (!head) throw new HttpError(409, "conflict", "no approval is pending on this run");
      head.resolve(allow ? "allow" : "deny");
      return store.getAgentRun(runId);
    },

    answerAsk(sessionId: string, askId: string, input: { selected?: string[]; custom?: string }) {
      const live = liveBySession.get(sessionId);
      if (!live?.asks) throw new HttpError(409, "conflict", "no question is pending on this session");
      return live.asks.answer(askId, input);
    },

    stop(runId: string) {
      const live = liveByRun.get(runId);
      if (!live) return store.getAgentRun(runId);
      live.stopped = true;
      cancelTimers(live);
      for (const w of live.waiting.splice(0)) w.resolve("deny");
      live.asks?.close();
      if (live.acpSession && live.rpc && !live.rpc.closed) {
        live.rpc.notify("session/cancel", { sessionId: live.acpSession });
      }
      live.wakeIdle?.();
      live.abort.abort();
      finishRunningTasks(live, "stopped");
      return store.updateAgentRun(runId, { status: "stopped", activity: null, partial: null, approval: null, idle: false });
    },

    stopSession(sessionId: string) {
      const live = liveBySession.get(sessionId);
      if (live) this.stop(live.runId);
    },

    discardAgentSession(sessionId: string) {
      if (!profile.supportsDelete || !discard) return;
      const project = store.projectOf(sessionId);
      if (!project || project.agent !== profile.agent || !project.agentSession) return;
      // Never delete an unbranched terminal session.
      if (project.source && project.source === project.agentSession) return;
      const targetId = project.agentSession;
      const live = liveBySession.get(sessionId);
      const task = (async () => {
        if (live) {
          await Promise.race([live.done, new Promise<void>((resolve) => setTimeout(resolve, DISCARD_EXIT_WAIT_MS))]);
        }
        const resolved = await resolveAgentFor();
        if (resolved.ok) await discard(resolved, targetId).catch(() => undefined);
      })();
      pendingDiscards.add(task);
      void task.finally(() => pendingDiscards.delete(task));
    },

    stopTask(runId: string, _taskId: string) {
      throw new HttpError(422, "invalid_args", `${profile.label} cannot stop one background task alone; stop the run instead`);
    },

    async taskOutput() {
      return null;
    },

    tune(sessionId: string, change: { model?: string | null; effort?: string | null; mode?: "plan" | null }) {
      const live = liveBySession.get(sessionId);
      if (!live || live.stopped || !live.acpSession || !live.rpc || live.rpc.closed) return;
      if (change.model) {
        void live.rpc.request("session/set_config_option", { sessionId: live.acpSession, configId: "model", value: change.model }, RPC_TIMEOUT_MS).catch(() => undefined);
      }
      if (profile.supportsPlan && change.mode !== undefined) {
        const value = change.mode === "plan" ? "plan" : "build";
        void live.rpc.request("session/set_config_option", { sessionId: live.acpSession, configId: "mode", value }, RPC_TIMEOUT_MS).catch(() => undefined);
      }
    },

    async idle() {
      await Promise.all([...lastDoneBySession.values()]);
      await Promise.all([...pendingDiscards]);
    },

    close() {
      closing = true;
      for (const live of liveBySession.values()) {
        live.stopped = true;
        cancelTimers(live);
        for (const w of live.waiting.splice(0)) w.resolve("deny");
        live.asks?.close();
        live.wakeIdle?.();
        live.abort.abort();
      }
    },
  };
}
