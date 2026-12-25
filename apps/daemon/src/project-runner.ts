/**
 * A project session's agent (ADR 0095): your own Claude Code in the session's directory, as in its
 * desktop app, with no Bot. The app keeps two things: every tool goes through the app's permission
 * mode (`decideAgentCall`, an approval card under ask first), and Stop ends the run and what it
 * started. In plan mode (ADR 0098) it writes no file but its plan, and the plan is a card of its
 * own: approved, it gets to work; not, it keeps planning. Nothing else of a Bot's turn runs: no jobs, organizer, end contract or supervisor. The
 * agent keeps the history itself — the first run starts or branches its session, every later one
 * resumes it — so a run is sent only your new line, with its pictures. What it sends to the
 * background keeps the run open until it ends (ADR 0095, 25), so a line you send meanwhile is
 * answered at once and what it started is seen, opened and ended here.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import type { CanUseTool, HookCallbackMatcher, HookInput, HookJSONOutput, Options, PermissionResult, SDKMessage, SDKResultMessage, SDKUserMessage, SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { isClaudeEffort, PLAN_APPROVAL_KIND, type AgentRun, type ClaudeCodeStatus, type AgentRunApproval, type AgentRunToolInfo, type Attachment, type ClaudeEffort, type Message, type ProjectAgentMode, type ToolFrame } from "@real-bot/protocol";
import { homedir } from "node:os";
import { placeOfCall } from "./claude-code/tool-place";
import { modelOf } from "./claude-code/replay";
import { changeVerdict } from "./permission-gate";
import { agentAnnotations } from "./annotation-context";
import { accountOf, claudeChildEnv } from "./claude-code/status";
import { AGENT_BACKGROUND_TOOLS, AGENT_WORK_TOOLS, decideAgentCall } from "./claude-code/policy";
import { answerText, questionDesk, type AgentQuestion, type QuestionDesk } from "./project-asks";
import { backgroundTaskOf, createTaskBoard, type TaskBoard, type TaskCall } from "./claude-code/task-board";
import type { ClaudeCodeProbe } from "./claude-code/probe";
import { withSystemProxy } from "./claude-code/proxy";
import { claudeLaunch, killsTree } from "./claude-code/spawn";
import { defaultConfigDir, tildeDir } from "./claude-code/account";
import { claudeMemoryDirs, claudePlanDirs } from "./claude-code/memory-dir";
import { carriedTotals, resultTotals, type ModelTotals } from "./claude-code/model-usage";
import { carryContextLimit, claudeAssistantPromptTokens, claudeContextUsageField, claudeControlContextUsage, claudeControlContextWindow, claudeResultContextWindow, sameModelBase } from "./agents/agent-context";
import { findClaudeSessionFile } from "./claude-code/sessions";
import { inputQueue, LIMIT_ERRORS, SIGNED_OUT_ERRORS, userMessage, zodShape, type AgentToolBridge } from "./engine/agent-runner";
import { CONSULT_SERVER, CONSULT_TOOL, CONSULT_WAIT_MS, type ConsultDesk } from "./project-consult";
import { ulid } from "./ids";
import { effectiveUntrustedMailPermissionMode, isProjectSessionTainted } from "./mail-tools/taint";
import { isDeskfolkAppTool, isMailToolName } from "./project-app-tools";
import { DESCRIBE_PAGE_TOOL, SHOW_PAGE_TOOL } from "./live-page-tool";
import { consultBrief } from "./project-consult-brief";
import { outNote, pickClaudeAccount, seatOf, soonestBack } from "./claude-code/account-pick";
import { LIMIT_GUESS_MS, resetMs, RESUME_MARGIN_MS } from "./engine/agent/account-switch";
import { agentRecordDirs } from "./engine/agent/credentials";
import { lineTime, pickUpDetail } from "./prompts/transcript-copy";
import { continueNote, EXIT_WAIT_MS, moveProjectAccount, outOfUsageLine, switchedLine } from "./project-limits";
import { recordLiveProc } from "./live-procs";
import { HttpError } from "./errors";
import { pictureMime } from "./loop-pictures";
import type { Store } from "./store";
import { projectCorrectionBody, type EditMessageResult } from "./store/message-edits";
import { visionImage } from "./vision-image";

/**
 * The SDK's `query` as the runner uses it, or a test's stand-in. `deskfolk` is the app's own tool
 * for the run (ADR 0116, `consult`), mounted as the in-process `deskfolk` MCP server; a stand-in
 * gets the bridge itself.
 */
export type ProjectQuery = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options; deskfolk?: AgentToolBridge }) => AsyncIterable<SDKMessage> & {
  close(): void;
  /** The SDK's own: the model for the steps still to come in this run. */
  setModel?(model?: string): Promise<void>;
  /** The SDK's own: the session's flag settings, here its thinking level (null: the model's default). */
  applyFlagSettings?(settings: { effortLevel?: ClaudeEffort | null }): Promise<void>;
  /** The SDK's own: plan mode on or off for the steps still to come. */
  setPermissionMode?(mode: ClaudeMode): Promise<void>;
  /** The SDK's own: ends one background task; it stays on the list, as stopped. */
  stopTask?(taskId: string): Promise<void>;
  /** The SDK's own, though not in its types: the last 8 KiB a shell or Monitor task wrote. */
  getTaskOutput?(taskId: string): Promise<{ output: string; total_bytes: number; truncated: boolean }>;
  /** The SDK's own: current context window occupancy and exact window limit without API calls (`detail: "summary"`). */
  getContextUsage?(opts?: { detail?: "summary" | "full" }): Promise<{ totalTokens?: number; maxTokens?: number; rawMaxTokens?: number; model?: string }>;
};

/** The two of Claude Code's own modes a project session runs in: as usual, or planning (ADR 0098). */
type ClaudeMode = "default" | "plan";

/** Your answer on a card: a line sent while a plan waits on you is a change to it (`revise`). */
type Answer = "allow" | "deny" | "revise";

export type ProjectRunnerDeps = {
  store: Store;
  claudeCode: ClaudeCodeProbe | undefined;
  query?: ProjectQuery;
  /** Spawning Claude Code; the SDK's own spawn, made detached and recorded, unless a test brings one. */
  spawnProcess?: (options: SpawnOptions) => SpawnedProcess;
  /**
   * Each tool call starting and ending, with where it works, for the task map (ADR 0095): to the
   * windows and phones as tool frames, never stored. The replay reads the session files instead.
   */
  onTool?: (frame: ToolFrame) => void;
  /** How long a run whose tasks have all ended waits for Claude Code to take that up by itself; a test's is short. */
  settleMs?: number;
  /** The consult tool each run of a session of yours gets (ADR 0116). */
  consult?: ConsultDesk;
};

export type ProjectRunner = {
  /** Your line in a project session: into the live run, or the start of a new one. */
  heard(message: Message): void;
  /** A line of yours in a project session was edited (ADR 0063): update it if still queued, else tell the agent. */
  noteEdited(result: EditMessageResult): void;
  /** Your answer on the run's approval card. */
  answer(runId: string, allow: boolean): AgentRun;
  /**
   * Your answer on one of the agent's question cards (ADR 0095 addendum 2026-11-17), as for a Bot's
   * question: options by label, words of your own. Refused once the run no longer waits on it.
   */
  answerAsk(sessionId: string, askId: string, input: { selected?: unknown; custom?: unknown }): Message;
  stop(runId: string): AgentRun;
  /** Stops the session's live run, if any: its history is being cleared or the session deleted. */
  stopSession(sessionId: string): void;
  /**
   * The session is being deleted or its history cleared: once its run has ended, what the agent
   * keeps of the session the app opened goes too (Antigravity's: `discardAgySession`). A terminal
   * session it carried on is the terminal's and stays. Called before the rows go: it reads them.
   */
  discardAgentSession?(sessionId: string): void;
  /**
   * The session's model or thinking level changed: a live run takes it from its next step (null:
   * the agent's default); a key left out is not touched.
   */
  tune(sessionId: string, change: { model?: string | null; effort?: string | null; mode?: ProjectAgentMode | null }): void;
  /** Ends one of the run's background tasks; the task's own message says when it has. */
  stopTask(runId: string, taskId: string): AgentRun;
  /** What a task of the live run has printed so far, asked of the agent; null when it cannot be asked. */
  taskOutput(runId: string, taskId: string): Promise<{ output: string; total_bytes: number } | null>;
  /**
   * Sessions out of usage on every account pick up by themselves (ADR 0110), from the scheduler's
   * tick: each one due by `now` whose run is still its last starts a run that goes on. Claude Code's only.
   */
  resumeAfterLimits?(now?: Date): void;
  /** Resolves once every run started so far has ended (tests). */
  idle(): Promise<void>;
  close(): void;
};

type Live = {
  runId: string;
  sessionId: string;
  input: ReturnType<typeof inputQueue<SDKUserMessage>>;
  abort: AbortController;
  /**
   * Lines sent that no result has answered yet, oldest first: each with the uuid a result lists it
   * by, and the command it runs (`compact`) or null. Claude Code folds a line sent mid-step into the
   * step it is on, so one result can answer several.
   */
  sent: Array<{ uuid: ReturnType<typeof crypto.randomUUID>; command: string | null; messageId: string | null; editOf?: string; editBefore?: string }>;
  /**
   * The approvals waiting on you, oldest first, and how to answer each: Claude Code can ask about
   * two calls at once (it runs independent tools in parallel). The first is the card; answering it
   * brings the next.
   */
  waiting: Array<{ approval: AgentRunApproval; resolve: (answer: Answer) => void }>;
  /** The approval each tool call asked for, by call id, read back when Claude Code asks. */
  asked: Map<string, AgentRunApproval>;
  /**
   * What it has said since its last result, whole: the working bubble shows the start of it, and a
   * run cut short before its result keeps it as its line.
   */
  said: string;
  stopped: boolean;
  /** Its input is closed (everything answered, or stopped): a new line waits for the next run. */
  closing: boolean;
  done: Promise<void>;
  /** The SDK query, once it is started: a model change reaches it here. */
  query: ReturnType<ProjectQuery> | null;
  /** Claude Code's mode as last known: the session's when the run starts, then as it says. */
  mode: ClaudeMode;
  /** What it has running beside its reply. */
  board: TaskBoard;
  /** Its reply is done and only its background tasks keep the run open. */
  idle: boolean;
  /** Whether this Claude Code has said which lines a result answers. */
  lists: boolean;
  /** What Claude Code asks you (`AskUserQuestion`): question cards it waits on. */
  questions: QuestionDesk;
  /** Re-queries Claude Code's local context summary (e.g. after a mid-run model switch). */
  refreshContext?: () => void;
};

const STDERR_KEEP = 8 * 1024;
const ACTIVITY_MAX = 160;
/** The consult tool's call as Claude Code names it (ADR 0116). */
const CONSULT_CALL = `mcp__${CONSULT_SERVER}__${CONSULT_TOOL}`;
const SHOW_PAGE_CALL = `mcp__${CONSULT_SERVER}__${SHOW_PAGE_TOOL}`;
const DESCRIBE_PAGE_CALL = `mcp__${CONSULT_SERVER}__${DESCRIBE_PAGE_TOOL}`;
const APP_MCP_CALLS = new Set([CONSULT_CALL, SHOW_PAGE_CALL, DESCRIBE_PAGE_CALL]);
/** How long Claude Code lets the consult tool hold a call: past the longest wait it makes. */
const CONSULT_TOOL_TIMEOUT_MS = CONSULT_WAIT_MS.claude_code + 5 * 60_000;
const PARTIAL_MAX = 4000;
/** The tools a task can come from: a long run need not hold on to what every other call wrote. */
const TASK_TOOLS = new Set(["Bash", "Monitor", "Agent", "Task"]);
/** Claude Code takes up a task's end at once when it is going to: this long is well past that. */
const SETTLE_MS = 2000;

let sdkQuery: Promise<ProjectQuery> | null = null;

function loadQuery(): Promise<ProjectQuery> {
  sdkQuery ??= (async (): Promise<ProjectQuery> => {
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const { z } = await import("zod");
    return ({ prompt, options, deskfolk }) => {
      if (!deskfolk) return sdk.query({ prompt, options });
      // The app's own tool, as a Bot's are mounted (`engine/agent-runner.ts`): loaded up front, not behind tool search.
      const server = sdk.createSdkMcpServer({
        name: CONSULT_SERVER,
        version: "1",
        tools: deskfolk.tools.map((entry) => sdk.tool(entry.name, entry.description, zodShape(z, entry.inputSchema), async (args) => {
          const out = await deskfolk.call(entry.name, args as Record<string, unknown>);
          return { content: [{ type: "text" as const, text: out.text }], isError: out.isError };
        }, { alwaysLoad: true, ...(entry.readOnly ? { annotations: { readOnlyHint: true } } : {}) })),
      });
      return sdk.query({ prompt, options: { ...options, mcpServers: { [CONSULT_SERVER]: { ...server, timeout: CONSULT_TOOL_TIMEOUT_MS } } } });
    };
  })();
  return sdkQuery;
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A place as a few words, for a reader that knows only `ToolFrame.target`. */
export function targetText(place: AgentRunToolInfo["place"]): string | undefined {
  if (place.zone === "project") return place.path || ".";
  if (place.zone === "outside" || place.zone === "claude_home") return place.path;
  if (place.zone === "check") return place.check;
  if (place.zone === "git") return "git";
  if (place.zone === "service") return place.server;
  return undefined;
}

/**
 * The slash command a line runs, by its name (`/compact keep the tests` runs `compact`); null for
 * any other line, a path included (`/Users/me/a.ts 看一下`).
 */
export function slashCommandOf(text: string): string | null {
  return /^\/([^\s/]+)(?=\s|$)/.exec(text.trim())?.[1] ?? null;
}

function commandOf(content: LineContent): string | null {
  return typeof content === "string" ? slashCommandOf(content) : null;
}

export function firstLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/).find((part) => part.trim())?.trim();
  return line ? clip(line, 300) : null;
}

type ImageBlock = { type: "image"; source: { type: "base64"; media_type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string } };
type LineContent = SDKUserMessage["message"]["content"];
type Project = NonNullable<ReturnType<Store["projectOf"]>>;

/** What the Messages API takes as one picture; a bigger one goes by its path. */
const PICTURE_BYTES_MAX = 5_000_000;

/** A file of a line as an image Claude Code can look at, shrunk as a Bot's are; null for anything else. */
function pictureOf(abs: string, att: Attachment): ImageBlock | null {
  const mime = pictureMime(att.original_filename) ?? pictureMime(abs);
  if (!mime) return null;
  try {
    const image = visionImage(abs, mime, statSync(abs));
    if (image.bytes.byteLength > PICTURE_BYTES_MAX) return null;
    return { type: "image", source: { type: "base64", media_type: image.mime as ImageBlock["source"]["media_type"], data: image.bytes.toString("base64") } };
  } catch {
    return null;
  }
}

/**
 * Your line as Claude Code reads it: its pictures first, as a paste into Claude Code sends them,
 * then your words. Any other file, or a picture too big or of a type it does not take, is named by
 * its path on this computer: the app keeps what you send in its inbox, not in the session's
 * directory, so a relative path would point nowhere. A batch of annotations (ADR 0095 decision 28)
 * adds each one after your words and its crop among the pictures.
 */
function lineContent(store: Store, message: Message, en: boolean): LineContent {
  const notes = agentAnnotations(store, message.id, en ? "en" : "zh");
  // The consultant switch's note, when it is on (ADR 0116 addendum 2026-11-23).
  const brief = consultBrief(store, message, en);
  if (message.attachments.length === 0 && !notes && !brief) return message.body;
  const pictures: ImageBlock[] = [];
  const named: string[] = [];
  for (const att of message.attachments) {
    let abs: string;
    try {
      abs = store.getAttachmentFilePath(att);
    } catch {
      continue;
    }
    const picture = pictureOf(abs, att);
    if (picture) pictures.push(picture);
    else named.push(`${en ? "Attached: " : "附件："}${abs}`);
  }
  for (const crop of notes?.crops ?? []) {
    pictures.push({ type: "image", source: { type: "base64", media_type: crop.mime as ImageBlock["source"]["media_type"], data: Buffer.from(crop.bytes).toString("base64") } });
  }
  const text = [message.body.trim() ? message.body : "", ...named, notes?.text ?? "", brief ?? ""].filter(Boolean).join("\n\n");
  // The API takes no empty text block: a line of pictures alone is just them.
  if (pictures.length === 0) return text || message.body;
  return text ? [...pictures, { type: "text", text }] : pictures;
}

/** One line for what a tool call is doing: its name and what it names. */
export function activityOf(name: string, input: Record<string, unknown>): string {
  const named = ["command", "file_path", "notebook_path", "pattern", "url", "query", "description", "path"]
    .map((key) => input[key])
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);
  return clip(named ? `${name} ${named.replace(/\s+/g, " ").trim()}` : name, ACTIVITY_MAX);
}

/** Claude Code's mode as an `init` or `status` message says it; null when it says none. */
function modeOf(message: SDKMessage): ClaudeMode | null {
  const mode = (message as { permissionMode?: unknown }).permissionMode;
  return typeof mode === "string" ? (mode === "plan" ? "plan" : "default") : null;
}

const PLAN_MODE_DENIED = {
  en: "plan mode is on: nothing changes before the user approves your plan. Present it with ExitPlanMode",
  zh: "计划模式开着：用户批准计划之前什么都不改。用 ExitPlanMode 交上计划",
};
const PLAN_REVISE = {
  en: "The user has not approved this plan: they want it changed, and their next message says how. Stay in plan mode, revise the plan and present it again with ExitPlanMode.",
  zh: "用户还没批准这个计划，要改的地方在用户的下一条消息里。留在计划模式，改好计划后再用 ExitPlanMode 交上来。",
};
const PLAN_KEEP = {
  en: "The user has not approved this plan and wants to keep planning. Stay in plan mode; ask what to change if it is unclear, then present the revised plan with ExitPlanMode.",
  zh: "用户没有批准这个计划，要接着改。留在计划模式；不清楚改哪里就问，改好后再用 ExitPlanMode 交上来。",
};
export const COMPACTING = { en: "Compacting the conversation", zh: "正在压缩上下文" };

/** The app's line for a command that answered nothing. */
function commandRan(command: string, en: boolean): string {
  if (command === "clear") return en ? "Ran /clear: Claude Code starts over with an empty context; the lines here stay" : "已执行 /clear：Claude Code 从空的上下文重新开始，这里的记录还在";
  if (command === "compact") return en ? "Ran /compact: Claude Code keeps a summary of the conversation so far" : "已执行 /compact：Claude Code 把之前的对话压成了摘要";
  return en ? `Ran /${command}` : `已执行 /${command}`;
}

export function createProjectRunner(deps: ProjectRunnerDeps): ProjectRunner {
  const { store } = deps;
  const lives = new Map<string, Live>();
  const settling = new Set<Promise<void>>();
  /** Each session's last Claude Code process ending: a session is copied to another account only after (ADR 0110). */
  const exits = new Map<string, Promise<void>>();

  // Each write reaches the windows and phones as its event through the store's change journal.
  const update = (runId: string, patch: Parameters<Store["updateAgentRun"]>[1]) => store.updateAgentRun(runId, patch);
  const postLine = (sessionId: string, kind: "bot" | "system", body: string) => {
    store.insertAgentLine(sessionId, { kind, body });
  };
  const locale = () => store.settingsCached().locale;

  /** The SDK's spawn, but in a process group of its own and on the record, so Stop and a crashed daemon's next boot can end it. */
  function spawnRecorded(options: SpawnOptions): SpawnedProcess {
    const windows = process.platform === "win32";
    const launch = claudeLaunch(options.command, options.args, options.env as Record<string, string>);
    const child = spawn(launch.command, launch.args, {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
      detached: !windows,
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
    });
    if (child.pid) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      try {
        recordLiveProc(store, { pid: child.pid, exited }, { pgid: windows ? null : child.pid, command: `${options.command} (project session)` });
      } catch {
        // the record is for cleanup after a crash; the run itself does not need it
      }
    }
    killsTree(child);
    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
    return child as unknown as SpawnedProcess;
  }

  function heard(message: Message): void {
    const sessionId = message.session_id;
    if (!store.projectOf(sessionId)) return;
    // Claude Code waits on its questions: your words are the answer to each (a command still goes as one).
    const live = lives.get(sessionId);
    if (!commandOf(message.body) && live && !live.stopped && live.questions.takeLine(message)) return;
    // A command names nothing: the session takes its name from the first thing you ask.
    if (!commandOf(message.body)) store.nameProjectSessionIfUnnamed(sessionId, message.body);
    startRun(sessionId, () => lineContent(store, message, locale() === "en"), message.id);
  }

  function noteEdited(result: EditMessageResult): void {
    const edit = result.edit;
    if (!edit) return;
    const message = result.message;
    const sessionId = message.session_id;
    if (!store.projectOf(sessionId)) return;
    const live = lives.get(sessionId);
    if (live && !live.stopped && !live.closing) {
      const direct = live.sent.find((entry) => entry.messageId === message.id && !entry.editOf);
      if (direct) {
        const next = lineContent(store, message, locale() === "en");
        if (live.input.replace((item) => item.uuid === direct.uuid, { ...userMessage(next), uuid: direct.uuid })) {
          direct.command = commandOf(next);
          return;
        }
      }
      const corr = live.sent.find((entry) => entry.editOf === message.id);
      if (corr) {
        const before = corr.editBefore ?? edit.body_before;
        const next = projectCorrectionBody(locale(), edit.body_after, before);
        if (live.input.replace((item) => item.uuid === corr.uuid, { ...userMessage(next), uuid: corr.uuid })) return;
      }
    }
    startRun(sessionId, () => projectCorrectionBody(locale(), edit.body_after, edit.body_before), null, { of: message.id, before: edit.body_before });
  }

  /**
   * Into the session's live run, or the start of a new one: your line (`messageId`), or what the app
   * says to go on after a limit (null). The content is made when it goes in.
   */
  function startRun(sessionId: string, contentOf: () => LineContent, messageId: string | null, edit?: { of: string; before: string }): void {
    const project = store.projectOf(sessionId);
    if (!project) return;
    const live = lives.get(sessionId);
    if (live && (live.stopped || live.closing)) {
      // Winding down: the line opens the next run once this one is gone.
      void live.done.then(() => startRun(sessionId, contentOf, messageId, edit));
      return;
    }
    if (live) {
      // A plan waiting on you is not approved by what you say next: it is what to change.
      if (live.waiting[0]?.approval.kind_key === PLAN_APPROVAL_KIND) live.waiting.shift()!.resolve("revise");
      // Read at Claude Code's next step: folded into the step it is on, or answered on its own.
      send(live, contentOf(), messageId, edit);
      setIdle(live, false);
      return;
    }
    const run = store.createAgentRun(sessionId);
    const input = inputQueue<SDKUserMessage>();
    let finish!: () => void;
    // The call each task came from, as the hook saw it: a Monitor is known only by this.
    const taskCalls = new Map<string, TaskCall>();
    const fresh: Live = {
      runId: run.id, sessionId, input, abort: new AbortController(), sent: [], waiting: [], asked: new Map(), said: "", stopped: false, closing: false, query: null,
      done: new Promise<void>((resolve) => { finish = resolve; }), mode: project.mode === "plan" ? "plan" : "default",
      board: createTaskBoard((id) => (id ? taskCalls.get(id) : undefined)), idle: false, lists: false,
      questions: questionDesk(store, sessionId, (open) => {
        if (!fresh.stopped) update(run.id, { asks: open, status: open.length > 0 || fresh.waiting.length > 0 ? "waiting_approval" : "running" });
      }),
    };
    lives.set(sessionId, fresh);
    send(fresh, contentOf(), messageId, edit);
    const running = runSession(fresh, project, taskCalls).catch((error) => {
      console.error(`[project ${sessionId}] run failed`, error);
      if (!fresh.stopped) fail(fresh, firstLine(String(error)) ?? "error");
    }).finally(() => {
      fresh.questions.close();
      if (lives.get(sessionId) === fresh) lives.delete(sessionId);
      finish();
    });
    settling.add(running);
    void running.finally(() => settling.delete(running));
  }

  function send(live: Live, content: LineContent, messageId: string | null = null, edit?: { of: string; before: string }): void {
    const uuid = crypto.randomUUID();
    live.sent.push({ uuid, command: commandOf(content), messageId, ...(edit ? { editOf: edit.of, editBefore: edit.before } : {}) });
    live.input.push({ ...userMessage(content), uuid });
  }

  function setIdle(live: Live, idle: boolean): void {
    if (live.idle === idle) return;
    live.idle = idle;
    update(live.runId, { idle });
  }

  /** What it said in a step that ends before its result (Stop, a failure, the daemon going down) stays on the record, as the bubble showed it. */
  function keepSaid(live: Live): void {
    const said = live.said.trim();
    live.said = "";
    if (!said) return;
    try {
      postLine(live.sessionId, "bot", said);
    } catch (error) {
      // The run still has to end: a session gone meanwhile has nowhere to keep it.
      console.error(`[project ${live.sessionId}] could not keep what it said`, error);
    }
  }

  function fail(live: Live, detail: string): void {
    const run = store.getAgentRun(live.runId);
    if (!["running", "waiting_approval"].includes(run.status)) return;
    keepSaid(live);
    update(live.runId, { status: "failed", activity: null, partial: null, approval: null, error: detail });
    postLine(live.sessionId, "system", locale() === "en" ? `Claude Code stopped: ${detail}` : `Claude Code 出错停下了：${detail}`);
  }

  async function runSession(live: Live, start: NonNullable<ReturnType<Store["projectOf"]>>, taskCalls: Map<string, TaskCall>): Promise<void> {
    const en = locale() === "en";
    let project = start;
    const status = deps.claudeCode ? await deps.claudeCode.current() : null;
    if (!status?.path) return fail(live, en ? "Claude Code was not found on this computer" : "这台电脑上没找到 Claude Code");
    // Its account known to be out of usage (ADR 0110): the session moves to another of yours first.
    // A consultant stays on the account it was asked on (ADR 0116).
    const picked = project.parentId ? null : pickClaudeAccount({ status, listed: store.claudeCodeConfigDirs(), preferred: project.configDir, outs: store.accountsOut() });
    if (picked?.switched) {
      await exited(live.sessionId);
      if (live.stopped) return;
      const note = outNote(seatOf(status, project.configDir), store.accountsOut());
      project = moveTo(live.sessionId, project, picked.configDir, note?.known ? note.until : null) ?? project;
    }
    if ((accountOf(status, project.configDir) ?? status).logged_in === false) {
      const where = project.configDir ? tildeDir(project.configDir) : null;
      return fail(live, en ? (where ? `the Claude account in ${where} is not signed in` : "Claude Code is not signed in")
        : (where ? `${where} 的 Claude 账号还没登录` : "Claude Code 还没登录"));
    }
    if (!existsSync(project.dir)) return fail(live, en ? `${project.dir} is no longer there` : `${project.dir} 已经不在了`);
    if (live.stopped) return;

    // A consultant only looks (ADR 0116); every other session reads its permission dynamically so
    // untrusted-mail tainting (ADR 0126) takes effect immediately on the very next tool call.
    const effectivePermission = () =>
      effectiveUntrustedMailPermissionMode(
        store.projectPermissionMode(live.sessionId),
        isProjectSessionTainted(live.sessionId),
      );
    const consultant = project.parentId !== null;
    const waitAppApproval = async (rawApproval: AgentRunApproval, timeoutMs?: number): Promise<"allow" | "deny" | "timeout"> => {
      if (live.stopped) return "deny";
      const approval: AgentRunApproval = { ...rawApproval, id: rawApproval.id ?? ulid() };
      const outcome = await new Promise<"allow" | "deny" | "timeout">((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const entry = {
          approval,
          resolve: (ans: Answer) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(ans === "allow" ? "allow" : "deny");
          },
        };
        live.waiting.push(entry);
        if (live.waiting.length === 1) update(live.runId, { status: "waiting_approval", approval });
        if (timeoutMs && timeoutMs > 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const idx = live.waiting.indexOf(entry);
            if (idx >= 0) live.waiting.splice(idx, 1);
            const next = live.waiting[0];
            if (!live.stopped) {
              update(live.runId, next ? { status: "waiting_approval", approval: next.approval } : { status: live.questions.open().length > 0 ? "waiting_approval" : "running", approval: null });
            }
            resolve("timeout");
          }, timeoutMs);
        }
      });
      if (!live.stopped) {
        const next = live.waiting[0];
        update(live.runId, next ? { status: "waiting_approval", approval: next.approval } : { status: live.questions.open().length > 0 ? "waiting_approval" : "running", approval: null });
      }
      return outcome;
    };
    // The app's own tools (ADR 0116 / ADR 0120 / ADR 0126) for this run of a session of yours: gone with the run.
    const mount = consultant ? null : (deps.consult?.mount(live.sessionId, live.runId, { waitApproval: waitAppApproval, isPlanMode: () => live.mode === "plan" }) ?? null);
    const configDirs = store.claudeCodeConfigDirs();
    const accountDir = project.configDir ?? (process.env.CLAUDE_CONFIG_DIR?.trim() || defaultConfigDir());
    // Its memory of this project and its saved plans, under the account it runs on: the things in there it may open.
    const memoryDirs = claudeMemoryDirs(project.dir, accountDir);
    const planDirs = claudePlanDirs(accountDir);
    const home = homedir();
    /** Your agents' conversation records: its file tools read them, never write them (ADR 0095 addendum 2026-11-23). */
    const readableDirs = agentRecordDirs(home, (runner) => store.agentConfigDirs(runner));
    /** The calls under way, by id: when each started and where, for its exited frame. */
    const started = new Map<string, { at: number; name: string; info: AgentRunToolInfo; command?: string }>();
    /**
     * Which model makes each call, for the map's logos: by the call's id, from the message that
     * asked for it (a subagent's too); failing that the agent's last known model, then the run's.
     */
    const models = { byCall: new Map<string, string>(), byAgent: new Map<string, string>(), main: null as string | null };
    const modelFor = (id: string, agentId: string | null): string | null => {
      const model = models.byCall.get(id) ?? (agentId ? models.byAgent.get(agentId) : models.main) ?? null;
      if (model && agentId) models.byAgent.set(agentId, model);
      return model;
    };
    const deny = (reason: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
    // The app's answer comes before any allow rule in your settings: a hook's decision is final.
    const preToolUse = async (raw: HookInput, toolUseId: string | undefined): Promise<HookJSONOutput> => {
      if (raw.hook_event_name !== "PreToolUse") return {};
      const id = toolUseId ?? raw.tool_use_id;
      const toolInput = (raw.tool_input ?? {}) as Record<string, unknown>;
      // The call's own mode, as Claude Code says it; the run's as last known otherwise.
      const planning = (raw.permission_mode ?? live.mode) === "plan";
      // The app's own tool (ADR 0116) is the app's to run: it only asks another agent, so it goes in
      // plan mode and read-only too. A subagent of Claude Code's asks no one.
      if (raw.tool_name === CONSULT_CALL && raw.agent_id) return deny(en ? "only the agent itself may ask a consultant, not a subagent" : "只有它自己能请参谋，子代理不行");
      if (raw.tool_name === SHOW_PAGE_CALL && raw.agent_id) return deny(en ? "only the agent itself may present a live page, not a subagent" : "只有它自己能展示活页，子代理不行");
      if (isMailToolName(raw.tool_name, CONSULT_SERVER) && raw.agent_id) return deny(en ? "only the main agent may access mail tools, not a subagent" : "只有主代理能调用邮件工具，子代理不行");
      const decision = (APP_MCP_CALLS.has(raw.tool_name) || isDeskfolkAppTool(raw.tool_name, CONSULT_SERVER)) && mount
        ? { kind: "allow" as const, effect: false, appName: raw.tool_name }
        : decideAgentCall({
          tool: raw.tool_name, input: toolInput, cwd: raw.cwd || project.dir, agentId: raw.agent_id ?? null,
          mode: "work", workspace: project.dir, configDirs, memoryDirs, readableDirs, plan: { on: planning, dirs: planDirs }, background: !consultant, questions: true, permission: effectivePermission(),
        });
      if (decision.kind === "deny") return deny(decision.reason);
      if (TASK_TOOLS.has(raw.tool_name)) taskCalls.set(id, { tool: raw.tool_name, input: toolInput });
      if (!raw.agent_id) update(live.runId, { activity: activityOf(raw.tool_name, toolInput) });
      const { place, action } = placeOfCall(raw.tool_name, toolInput, { projectDir: project.dir, cwd: raw.cwd || project.dir, home, configDirs });
      const info: AgentRunToolInfo = { session_id: live.sessionId, agent_id: raw.agent_id ?? null, place, ...(action ? { action } : {}),
        model: modelFor(id, raw.agent_id ?? null), at: new Date().toISOString() };
      // A command says itself, as a Bot's does: the chat's command card and its working line read it.
      const command = raw.tool_name === "Bash" && typeof toolInput.command === "string" ? toolInput.command : undefined;
      started.set(id, { at: Date.now(), name: raw.tool_name, info, ...(command ? { command } : {}) });
      deps.onTool?.({ type: "tool", turn_id: live.runId, id, name: raw.tool_name, phase: "started",
        ...(command ? { command, target: command } : { target: targetText(place) }), agent_run: info });
      if (decision.kind === "ask") {
        live.asked.set(id, decision.approval);
        const plan = decision.approval.kind_key === PLAN_APPROVAL_KIND;
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: plan ? "the plan waits on the user" : decision.approval.summary } };
      }
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
    };
    const postToolUse = async (raw: HookInput, toolUseId: string | undefined, ok: boolean): Promise<HookJSONOutput> => {
      const agentId = (raw as { agent_id?: string }).agent_id;
      if (!agentId) update(live.runId, { activity: null });
      // Sent to the background: the call returned, the work did not. It ends with its task, not here.
      if (ok && backgroundTaskOf((raw as { tool_response?: unknown }).tool_response)) return {};
      ended(toolUseId ?? (raw as { tool_use_id?: string }).tool_use_id ?? "", ok);
      return {};
    };
    /** A call that started is over: it ran (or failed), or it was refused on its card. */
    const ended = (id: string, ok: boolean) => {
      const call = started.get(id);
      if (!call) return;
      started.delete(id);
      deps.onTool?.({ type: "tool", turn_id: live.runId, id, name: call.name, phase: "exited",
        ...(call.command ? { command: call.command, target: call.command, exit_code: ok ? 0 : 1 } : { target: targetText(call.info.place) }),
        duration_ms: Date.now() - call.at, agent_run: { ...call.info, at: new Date().toISOString(), ok } });
    };
    /**
     * Claude Code's questions (`AskUserQuestion`): a card each, and it waits for every answer. It
     * reads them by question, what you picked joined with ", " and your words after.
     */
    const answerQuestions = async (toolInput: Record<string, unknown>): Promise<PermissionResult> => {
      const raw = Array.isArray(toolInput.questions) ? (toolInput.questions as Array<Record<string, unknown>>) : [];
      const questions: AgentQuestion[] = raw.map((q) => ({
        question: typeof q.question === "string" ? q.question : "",
        header: typeof q.header === "string" ? q.header : null,
        options: Array.isArray(q.options) ? (q.options as Array<Record<string, unknown>>).map((option) => ({ label: String(option.label ?? ""), description: typeof option.description === "string" ? option.description : null })) : [],
        multiSelect: q.multiSelect === true,
      }));
      const answers = await live.questions.ask(questions);
      if (!answers || live.stopped) return { behavior: "deny", message: en ? "stopped" : "已停止", interrupt: true };
      const answered: Record<string, string> = {};
      raw.forEach((q, index) => {
        const text = answers[index] ? answerText(answers[index]!) : "";
        if (typeof q.question === "string" && text) answered[q.question] = text;
      });
      return { behavior: "allow", updatedInput: { ...toolInput, answers: answered } };
    };
    const canUseTool: CanUseTool = async (toolName, toolInput, options): Promise<PermissionResult> => {
      if ((APP_MCP_CALLS.has(toolName) || isDeskfolkAppTool(toolName, CONSULT_SERVER)) && mount) return { behavior: "allow", updatedInput: toolInput };
      if (toolName === "AskUserQuestion") {
        live.asked.delete(options.toolUseID);
        return answerQuestions(toolInput);
      }
      const asked = live.asked.get(options.toolUseID);
      // Claude Code asking on its own while it plans: nothing changes before the plan is approved.
      if (!asked && live.mode === "plan") return { behavior: "deny", message: en ? PLAN_MODE_DENIED.en : PLAN_MODE_DENIED.zh };
      // Claude Code asking on its own (a protected file): answered by the mode, as for a Bot.
      if (!asked) {
        const verdict = changeVerdict(effectivePermission());
        if (verdict === "allow") return { behavior: "allow", updatedInput: toolInput };
        if (verdict === "refuse") return { behavior: "deny", message: en ? "the permission mode is read-only" : "权限模式是只读" };
      }
      const rawApproval = asked ?? { kind_key: "agent-permission", target: options.blockedPath ?? toolName, summary: clip(`${toolName} ${options.title ?? options.description ?? JSON.stringify(toolInput)}`, 300) };
      const approval: AgentRunApproval = { ...rawApproval, id: rawApproval.id ?? ulid() };
      const answer = await new Promise<Answer>((resolve) => {
        live.waiting.push({ approval, resolve });
        // Another call already asking keeps the card until it is answered.
        if (live.waiting.length === 1) update(live.runId, { status: "waiting_approval", approval });
      });
      live.asked.delete(options.toolUseID);
      if (live.stopped) return { behavior: "deny", message: en ? "stopped" : "已停止", interrupt: true };
      // The next call still asking is the card now; with none, the run is at work again, or waits on its questions.
      const next = live.waiting[0];
      update(live.runId, next ? { status: "waiting_approval", approval: next.approval } : { status: live.questions.open().length > 0 ? "waiting_approval" : "running", approval: null });
      if (answer !== "allow") ended(options.toolUseID, false);
      if (approval.kind_key === PLAN_APPROVAL_KIND) {
        if (answer !== "allow") return { behavior: "deny", message: (answer === "revise" ? PLAN_REVISE : PLAN_KEEP)[en ? "en" : "zh"] };
        // Approved: it works as usual from here, under the app's permission mode, and so do later runs.
        live.mode = "default";
        store.tuneProjectSession(live.sessionId, { mode: null });
        return { behavior: "allow", updatedInput: toolInput, updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] };
      }
      if (answer !== "allow") return { behavior: "deny", message: en ? "denied: the user does not want this. Do not do the same thing another way." : "denied：用户拒绝了这个动作。不要换办法做同一件事。" };
      return { behavior: "allow", updatedInput: toolInput };
    };
    const hooks: Partial<Record<"PreToolUse" | "PostToolUse" | "PostToolUseFailure", HookCallbackMatcher[]>> = {
      PreToolUse: [{ hooks: [(raw, toolUseId) => preToolUse(raw, toolUseId)], timeout: 86_400 }],
      PostToolUse: [{ hooks: [(raw, toolUseId) => postToolUse(raw, toolUseId, true)] }],
      PostToolUseFailure: [{ hooks: [(raw, toolUseId) => postToolUse(raw, toolUseId, false)] }],
    };
    const env = withSystemProxy(claudeChildEnv(process.env, project.configDir), status);
    // As in the terminal (ADR 0095, 25). A daemon started from inside a Bot's turn could pass the switch on.
    delete env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
    env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS = "1";
    let stderr = "";
    // The first run starts the agent's session, or branches off the terminal session it carries on;
    // every later run resumes the one it has.
    const resume = project.agentSession ?? project.source;
    // What the session carries in: Claude Code's totals go on from it, and the ledger bills only what grows past it.
    const carried = resume ? findClaudeSessionFile({ configDir: project.configDir, dir: accountDir }, resume) : null;
    const billed = (carried ? carriedTotals(carried) : null) ?? new Map<string, ModelTotals>();
    const options: Options = {
      pathToClaudeCodeExecutable: status.path,
      spawnClaudeCodeProcess: (spawnOptions) => {
        const child = (deps.spawnProcess ?? spawnRecorded)(spawnOptions);
        // Its end, so a move to another account copies the session only once it has stopped writing it.
        exits.set(live.sessionId, child.exitCode !== null ? Promise.resolve() : new Promise<void>((resolve) => child.once("exit", () => resolve())));
        return child;
      },
      cwd: project.dir,
      env,
      // As in your terminal: your settings and CLAUDE.md, Claude Code's own system prompt.
      settingSources: ["user", "project", "local"],
      persistSession: true,
      ...(resume ? { resume, forkSession: project.agentSession === null } : {}),
      // The session's own picks; none leaves them to your settings, as in the terminal.
      ...(project.model ? { model: project.model } : {}),
      ...(project.effort && isClaudeEffort(project.effort) ? { effort: project.effort } : {}),
      includePartialMessages: false,
      // The session's own: plan mode carries from run to run until a plan is approved or you turn it off.
      permissionMode: live.mode,
      // Always offered, so plan mode turned on mid-run has a way out.
      // Its own questions too, on cards of yours (ADR 0095 addendum 2026-11-17). A consultant
      // (ADR 0116) never plans and sends nothing to the background; its questions go to the agent that asked it.
      tools: consultant ? [...AGENT_WORK_TOOLS, "AskUserQuestion"] : [...AGENT_WORK_TOOLS, "ExitPlanMode", "AskUserQuestion", ...AGENT_BACKGROUND_TOOLS],
      systemPrompt: { type: "preset", preset: "claude_code" },
      hooks,
      canUseTool,
      abortController: live.abort,
      stderr: (data) => { stderr = (stderr + data).slice(-STDERR_KEEP); },
    };

    let query: ProjectQuery;
    try {
      query = deps.query ?? (await loadQuery());
    } catch {
      return fail(live, en ? "the Agent SDK could not be loaded" : "Agent SDK 载入失败");
    }
    if (live.stopped) return;
    let failure: string | null = null;
    /** The plan's limit turned a request away (ADR 0110): when it resets, and whether extra usage carried on. */
    let limit: { resetsAt: number | null; carried: boolean } | null = null;
    let limitHit = false;
    /** Your lines the failed result had taken: one the limit turned away is still unanswered. */
    let turnedAway: Live["sent"] = [];
    const session = query({ prompt: live.input.iterable, options, ...(mount ? { deskfolk: mount.bridge } : {}) });
    live.query = session;
    /** Nothing of yours left to answer and nothing going in the background: the run is over. Its input closed, Claude Code winds down by itself. */
    const settle = () => {
      if (live.closing || live.stopped || live.sent.length > 0 || live.board.going() > 0) return;
      live.closing = true;
      live.input.close();
    };
    let settling: ReturnType<typeof setTimeout> | null = null;
    let recordedSession: string | null = null;
    // Current authoritative context window size (and which model it belongs to) + latest main prompt tokens.
    let contextWindow: number | null = project.context?.limit ?? null;
    let contextWindowModel: string | null = project.context?.model ?? null;
    let lastPromptTokens: number | null = null;
    /** Queries Claude Code's local context summary (no API calls) for exact window & occupancy. */
    const refreshContextSummary = async (preferSummary: boolean): Promise<void> => {
      if (live.stopped || typeof session.getContextUsage !== "function") return;
      try {
        const res = await Promise.race([
          session.getContextUsage({ detail: "summary" }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000).unref?.()),
        ]);
        if (live.stopped || !res) return;
        const info = claudeControlContextWindow(res);
        if (info.limit !== null) {
          contextWindow = info.limit;
          contextWindowModel = info.model ?? models.main;
        }
        const summary = claudeControlContextUsage(res);
        if (summary && (preferSummary || lastPromptTokens === null)) {
          store.recordProjectContext(live.sessionId, carryContextLimit(store.projectOf(live.sessionId)?.context, summary));
        } else if (lastPromptTokens !== null && contextWindow !== null) {
          store.recordProjectContext(live.sessionId, { used: lastPromptTokens, limit: contextWindow, model: models.main });
        }
      } catch {
        // Older CLI or closing session: result/assistant usage remains recorded.
      }
    };
    live.refreshContext = () => { void refreshContextSummary(false); };
    try {
      for await (const message of session) {
        if (live.stopped) break;
        if (message.type === "system" && message.subtype === "init") {
          const own = (message as { session_id?: string }).session_id;
          // Every turn says it, those Claude Code starts by itself too.
          if (own && own !== recordedSession) store.recordProjectAgentSession(live.sessionId, own);
          recordedSession = own ?? recordedSession;
          models.main = modelOf({ model: (message as { model?: string }).model }) ?? models.main;
          if (models.main && contextWindowModel && !sameModelBase(models.main, contextWindowModel)) {
            contextWindow = null;
            contextWindowModel = models.main;
          }
          live.mode = modeOf(message) ?? live.mode;
          setIdle(live, false);
          void refreshContextSummary(false);
          continue;
        }
        if (message.type === "system" && ["task_started", "task_progress", "task_updated", "task_notification", "background_tasks_changed"].includes(message.subtype)) {
          if (live.board.apply(message)) publishTasks(live);
          const call = live.board.endedCall(message);
          if (call) ended(call, (message as { status?: string }).status === "completed");
          // The last one gone with the agent at rest: Claude Code goes on by itself if it has something
          // to say about it, and says nothing when you stopped the task, so the run is not left waiting.
          if (message.subtype === "background_tasks_changed" && live.idle && live.board.going() === 0) {
            if (settling) clearTimeout(settling);
            settling = setTimeout(() => { if (live.idle) settle(); }, deps.settleMs ?? SETTLE_MS);
          }
          continue;
        }
        if (message.type === "user") {
          if (live.board.noteResult(message)) publishTasks(live);
          continue;
        }
        if (message.type === "rate_limit_event") {
          // Only news on its own: with extra usage on, Claude Code goes on past the plan's limit.
          const info = message.rate_limit_info;
          if (info?.status === "rejected") {
            limit = { resetsAt: resetMs(info.resetsAt),
              carried: info.isUsingOverage === true || info.overageStatus === "allowed" || info.overageStatus === "allowed_warning" };
          }
          continue;
        }
        if (message.type === "system" && message.subtype === "status") {
          live.mode = modeOf(message) ?? live.mode;
          // `/compact` says it is at it; nothing else on screen would.
          const compacting = (message as { status?: string | null }).status === "compacting";
          if (compacting || store.getAgentRun(live.runId).activity === COMPACTING[en ? "en" : "zh"]) {
            update(live.runId, { activity: compacting ? COMPACTING[en ? "en" : "zh"] : null });
          }
          continue;
        }
        if (message.type === "assistant") {
          const model = modelOf(message.message);
          if (model) {
            if (!message.parent_tool_use_id) models.main = model;
            for (const block of Array.isArray(message.message.content) ? message.message.content : []) {
              if (block.type === "tool_use") models.byCall.set(block.id, model);
            }
          }
          if (message.parent_tool_use_id) continue;
          if (models.main && contextWindowModel && !sameModelBase(models.main, contextWindowModel)) {
            contextWindow = null;
            contextWindowModel = models.main;
          }
          const explicitContext = claudeContextUsageField(message);
          if (explicitContext) {
            lastPromptTokens = explicitContext.used;
            if (explicitContext.limit !== null) {
              contextWindow = explicitContext.limit;
              contextWindowModel = explicitContext.model ?? models.main;
            }
            store.recordProjectContext(live.sessionId, explicitContext);
          } else {
            const promptTokens = claudeAssistantPromptTokens(message.message);
            if (promptTokens !== null) {
              lastPromptTokens = promptTokens;
              store.recordProjectContext(live.sessionId, { used: promptTokens, limit: contextWindow, model: models.main });
            }
          }
          const blocks = Array.isArray(message.message.content) ? message.message.content : [];
          const text = blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
          const error = (message as { error?: string }).error;
          if (error) {
            // Claude Code's own line about a request that failed: the failure, never a reply.
            if (SIGNED_OUT_ERRORS.has(error) || LIMIT_ERRORS.has(error)) failure = firstLine(text) ?? error;
            if (LIMIT_ERRORS.has(error)) limitHit = true;
            continue;
          }
          if (text.trim()) {
            live.said = live.said ? `${live.said}\n\n${text}` : text;
            update(live.runId, { partial: clip(live.said, PARTIAL_MAX) });
          }
          continue;
        }
        if (message.type === "result") {
          // The lines it answers: the ones it lists, or the oldest when it lists none of ours (an
          // older Claude Code lists none).
          const listed = (message as { user_message_uuids?: unknown }).user_message_uuids;
          if (Array.isArray(listed)) live.lists = true;
          const mine = Array.isArray(listed) ? live.sent.filter((line) => listed.includes(line.uuid)) : [];
          // A turn it started by itself (a task ended, a Monitor's event) lists nothing, and answers no line of yours.
          const itsOwn = !Array.isArray(listed) && (live.lists || live.board.any());
          const answered = mine.length > 0 ? mine : itsOwn ? [] : live.sent.slice(0, 1);
          live.sent = live.sent.filter((line) => !answered.includes(line));
          const command = answered.find((line) => line.command)?.command ?? null;
          bill(live, message, billed, models.main);
          const reportedWindow = claudeResultContextWindow(message, models.main);
          if (reportedWindow !== null) {
            contextWindow = reportedWindow;
            contextWindowModel = models.main;
          }
          if (command === "clear") {
            lastPromptTokens = null;
            store.recordProjectContext(live.sessionId, null);
          } else {
            if (lastPromptTokens !== null) {
              store.recordProjectContext(live.sessionId, { used: lastPromptTokens, limit: contextWindow, model: models.main });
            }
            await refreshContextSummary(true);
          }
          if (message.subtype !== "success" || message.is_error || failure) {
            failure ??= message.subtype === "success" ? firstLine(message.result ?? "") ?? "error" : message.errors?.[0] ?? message.subtype;
            if (limit && !limit.carried) limitHit = true;
            turnedAway = answered;
            break;
          }
          // A request went through on this account: whatever held it out is over (ADR 0110).
          store.clearAccountOut("claude_code", seatOf(status, project.configDir).dir);
          if ((message.result ?? "").trim()) postLine(live.sessionId, "bot", message.result!.trim());
          // A command that answers nothing (`/compact`, `/clear`) still says it ran.
          else if (command) postLine(live.sessionId, "system", commandRan(command, en));
          live.said = "";
          update(live.runId, { partial: null, activity: null });
          settle();
          // Only its background tasks keep it open now: the agent itself is at rest, and a line you send is answered at once.
          if (!live.closing && live.sent.length === 0) setIdle(live, true);
        }
      }
    } catch (error) {
      if (!live.stopped) failure ??= firstLine(stderr.split("\n").filter(Boolean).at(-1) ?? "") ?? firstLine(String(error)) ?? "error";
    } finally {
      mount?.close();
      if (settling) clearTimeout(settling);
      // A call cut by Stop or a crash never reports its end: it ends with the run.
      for (const id of [...started.keys()]) ended(id, false);
      live.closing = true;
      live.input.close();
      try {
        session.close();
      } catch {
        // already over
      }
    }
    if (live.stopped) return;
    if (failure && limitHit) return outOfUsage(live, project, status, failure, limit?.resetsAt ?? null, [...turnedAway, ...live.sent]);
    if (failure) return fail(live, failure);
    update(live.runId, { status: "completed", activity: null, partial: null, approval: null });
  }

  /** Resolves once the session's last Claude Code has exited, or after `EXIT_WAIT_MS`. */
  async function exited(sessionId: string): Promise<void> {
    const exit = exits.get(sessionId);
    if (!exit) return;
    await Promise.race([exit, new Promise<void>((resolve) => setTimeout(resolve, EXIT_WAIT_MS).unref?.())]);
  }

  /** Moves the session to another account and says so in one line; the project as it now is, or null when it is gone. */
  function moveTo(sessionId: string, project: Project, to: string | null, resetsAt: number | null): Project | null {
    const en = locale() === "en";
    const name = (dir: string | null) => (dir ? tildeDir(dir) : en ? "the default account" : "默认账号");
    try {
      moveProjectAccount(store, sessionId, project, to);
      postLine(sessionId, "system", switchedLine(locale(), name(project.configDir), name(to),
        resetsAt ? (en ? `resets ${lineTime(resetsAt, "en")}` : `${lineTime(resetsAt, "zh")} 重置`) : null));
    } catch (error) {
      console.error(`[project ${sessionId}] could not move to another account`, error);
      return null;
    }
    return store.projectOf(sessionId);
  }

  /**
   * The run's request was turned away by its account's plan limit (ADR 0110): the account is noted
   * out, and the session moves to another of yours and goes on there, told what was left; with none
   * left, the line says when it picks up by itself, and it does then. With no reset said, it stops
   * as any failure does.
   */
  function outOfUsage(live: Live, project: Project, status: ClaudeCodeStatus, detail: string, resetsAt: number | null, unanswered: Live["sent"]): void {
    const run = store.getAgentRun(live.runId);
    if (!["running", "waiting_approval"].includes(run.status)) return;
    const seat = seatOf(status, project.configDir);
    const known = resetsAt !== null && resetsAt > Date.now();
    store.markAccountOut({ runner: "claude_code", dir: seat.dir, email: seat.email, until: known ? resetsAt! : Date.now() + LIMIT_GUESS_MS, known });
    // A consultant (ADR 0116) neither moves nor waits for the reset: the agent that asked it is told now.
    if (project.parentId) return fail(live, detail);
    const lines = unanswered.flatMap((line) => (line.messageId ? [line.messageId] : []));
    const listed = store.claudeCodeConfigDirs();
    const next = pickClaudeAccount({ status, listed, preferred: project.configDir, outs: store.accountsOut() });
    if (next?.switched) {
      keepSaid(live);
      update(live.runId, { status: "failed", activity: null, partial: null, approval: null, error: detail });
      void (async () => {
        await exited(live.sessionId);
        // A line of yours meanwhile started a run that moved the session already.
        if (store.projectOf(live.sessionId)?.configDir === project.configDir && !moveTo(live.sessionId, project, next.configDir, known ? resetsAt : null)) return;
        startRun(live.sessionId, () => continueNote(locale(), "switched", messagesOf(lines)), null);
      })();
      return;
    }
    const back = soonestBack(status, listed, store.accountsOut(), undefined, seat);
    if (back === null) return fail(live, detail);
    const en = locale() === "en";
    const reset = known ? (en ? `resets ${lineTime(resetsAt!, "en")}` : `${lineTime(resetsAt!, "zh")} 重置`) : null;
    fail(live, outOfUsageLine(locale(), pickUpDetail(locale(), reset, back)));
    store.addProjectResume({ session_id: live.sessionId, run_id: live.runId, at: back + RESUME_MARGIN_MS, lines });
  }

  /** Your lines by id, those still there. */
  function messagesOf(ids: readonly string[]): Message[] {
    return ids.flatMap((id) => {
      try {
        return [store.getMessage(id)];
      } catch {
        return [];
      }
    });
  }

  /** Sessions out of usage on every account pick up by themselves once the soonest reset is past (ADR 0110). */
  function resumeAfterLimits(now: Date = new Date()): void {
    for (const due of store.projectResumes()) {
      if (due.at > now.getTime()) break;
      const project = store.projectOf(due.session_id);
      // Every other agent's runner takes its own sessions' (project-runner-codex.ts and the rest).
      if (project && project.agent !== "claude_code") continue;
      store.dropProjectResume(due.session_id);
      if (!project) continue;
      // You spoke since, or stopped it, or a run is going: the session has moved on.
      if (lives.has(due.session_id) || store.latestAgentRun(due.session_id)?.id !== due.run_id) continue;
      startRun(due.session_id, () => continueNote(locale(), "reset", messagesOf(due.lines)), null);
    }
  }

  /**
   * What the run has cost since its last row, per model, as the spend ledger's `project` line (ADR
   * 0095, 2026-10-27): a result's totals are the whole session's, carried across runs, so a row
   * bills what grew past `billed`. Totals smaller than that started from zero after all and bill whole.
   */
  function bill(live: Live, result: SDKResultMessage, billed: Map<string, ModelTotals>, model: string | null): void {
    for (const [name, total] of resultTotals(result, model)) {
      const before = billed.get(name);
      const base = before && total.input >= before.input && total.output >= before.output && total.cost >= before.cost
        ? before : { input: 0, output: 0, cached: 0, cost: 0 };
      billed.set(name, total);
      const delta = { input: total.input - base.input, output: total.output - base.output, cached: Math.max(0, total.cached - base.cached), cost: total.cost - base.cost };
      if (delta.input <= 0 && delta.output <= 0 && delta.cost <= 0) continue;
      try {
        store.insertSpend({
          kind: "turn", purpose: "project", sessionId: live.sessionId, botId: null, turnId: live.runId, providerId: "", providerName: "Claude Agent",
          model: name, thinkingLevel: null, inputTokens: delta.input, outputTokens: delta.output, totalTokens: delta.input + delta.output,
          cachedTokens: delta.cached, reasoningTokens: null, costUsdTicks: null, estimatedCostUsdTicks: Math.max(0, Math.round(delta.cost * 1e10)), missingReason: null,
        });
      } catch (error) {
        console.error(`[project ${live.sessionId}] could not record spend`, error);
      }
    }
  }

  function publishTasks(live: Live): void {
    update(live.runId, { tasks: live.board.list() });
  }

  function liveRun(runId: string): Live {
    for (const live of lives.values()) if (live.runId === runId) return live;
    throw new Error("not live");
  }

  return {
    heard,
    noteEdited,
    resumeAfterLimits,
    answerAsk(sessionId, askId, input) {
      const live = lives.get(sessionId);
      if (!live || live.stopped) throw new HttpError(422, "invalid_args", "ask is no longer pending");
      return live.questions.answer(askId, input);
    },
    answer(runId, allow) {
      const run = store.getAgentRun(runId);
      let live: Live;
      try {
        live = liveRun(runId);
      } catch {
        return run;
      }
      const head = run.status === "waiting_approval" ? live.waiting.shift() : undefined;
      if (!head) return run;
      head.resolve(allow ? "allow" : "deny");
      return store.getAgentRun(runId);
    },
    stop(runId) {
      const run = store.getAgentRun(runId);
      let live: Live;
      try {
        live = liveRun(runId);
      } catch {
        return run;
      }
      live.stopped = true;
      // Before the run reads as stopped, and so before a line you send next.
      keepSaid(live);
      for (const asking of live.waiting.splice(0)) asking.resolve("deny");
      live.questions.close();
      live.input.close();
      live.abort.abort();
      return update(runId, { status: "stopped", activity: null, partial: null, approval: null });
    },
    stopSession(sessionId) {
      const live = lives.get(sessionId);
      if (live && !live.stopped) this.stop(live.runId);
    },
    stopTask(runId, taskId) {
      const run = store.getAgentRun(runId);
      try {
        // Best effort, as a model change is: one that ended meanwhile has nothing to stop.
        liveRun(runId).query?.stopTask?.(taskId).catch(() => {});
      } catch {
        // The run is over, and its tasks with it.
      }
      return run;
    },
    async taskOutput(runId, taskId) {
      try {
        const output = await liveRun(runId).query?.getTaskOutput?.(taskId);
        return output ? { output: output.output, total_bytes: output.total_bytes } : null;
      } catch {
        return null;
      }
    },
    tune(sessionId, change) {
      const live = lives.get(sessionId);
      if (!live || live.stopped || live.closing) return;
      // Known before the query starts too: the run starts in it.
      if (change.mode !== undefined) {
        live.mode = change.mode === "plan" ? "plan" : "default";
        live.query?.setPermissionMode?.(live.mode).catch(() => {});
      }
      if (!live.query) return;
      // Best effort: a run that ends meanwhile has nothing to switch, and the next one starts on it.
      if (change.model !== undefined) {
        live.query.setModel?.(change.model ?? undefined).then(() => live.refreshContext?.()).catch(() => {});
      }
      if (change.effort !== undefined) {
        const effortLevel = change.effort && isClaudeEffort(change.effort) ? change.effort : null;
        live.query.applyFlagSettings?.({ effortLevel }).catch(() => {});
      }
    },
    async idle() {
      while (settling.size > 0) await Promise.all([...settling]);
    },
    close() {
      for (const live of lives.values()) {
        live.stopped = true;
        keepSaid(live);
        for (const asking of live.waiting.splice(0)) asking.resolve("deny");
        live.questions.close();
        live.input.close();
        live.abort.abort();
      }
    },
  };
}
