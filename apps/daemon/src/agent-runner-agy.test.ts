/**
 * A Bot run by your Antigravity `agy acp` (ADR 0079, addendum of 2026-11-12), end to end through the
 * real engine and store: the stand-in ACP agent (`fixtures/agents/fake-acp-agent.ts`) is shaped like
 * `agy acp` 1.5.6 — its models, modes and options, the tokens each prompt's answer reports, its own
 * calls reported only once under way and never asked about — and plays a script against the app's
 * side of the protocol.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientEvent, PermissionMode } from "@real-bot/protocol";
import type { CompletionOk, JudgeResult } from "./completions";
import { handleAgentMcp, isAgentMcpPath, setAgentMcpPort } from "./agent-mcp/bridge";
import { agyAnswersQuota } from "./agents/usage";
import { agyServesAcp, agyTooOld } from "./agents/agy-version";
import { AGENT_LAUNCH } from "./agents/registry";
import { agyDriver, agyFailure, discardAgySession, splitAgyFailure, type AgyLaunch } from "./engine/agent/drivers/agy";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { createTurnEngine } from "./turn-engine";

function judged(content: string): JudgeResult {
  return { content, toolCalls: [], hadToolCalls: false, usage: null, failKind: null };
}
function say(content: string): CompletionOk {
  return { ok: true, content, toolCalls: [], finishReason: "stop", hadChoices: true, usage: null, missingReason: null };
}

const FAKE = join(import.meta.dir, "fixtures", "agents", "fake-acp-agent.ts");

// The stdio shim reaches the app's tools on the daemon's own port.
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, srv) {
    const url = new URL(request.url);
    if (isAgentMcpPath(url.pathname)) return handleAgentMcp(request, (held) => srv.timeout(held, 0));
    return new Response(null, { status: 404 });
  },
});
setAgentMcpPort(server.port ?? null);

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closes.length) await closes.pop()!();
});

const MODEL_SELECT = { id: "model", name: "Model", category: "model", type: "select", currentValue: "gemini-3.8-flash",
  options: [{ value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }, { value: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" }] };
const MODE_SELECT = (current: string) => ({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: current,
  options: [{ value: "default", name: "Default" }, { value: "accept-edits", name: "Accept edits" }, { value: "auto", name: "Auto" }, { value: "plan", name: "Plan" }] });

/** `session/new` as `agy acp` 1.5.6 answers it (measured 2026-11-12), left in a mode of your own. */
const AGY_SESSION = {
  models: {
    availableModels: [
      { modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
      { modelId: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
      { modelId: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" },
    ],
    currentModelId: "gemini-3.8-flash-high",
  },
  modes: { currentModeId: "accept-edits" },
  configOptions: [
    MODEL_SELECT,
    { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: "high",
      options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
    MODE_SELECT("accept-edits"),
  ],
};

type Step = Record<string, unknown>;
type Entry = Record<string, unknown>;

async function harness(prompts: Step[][], opts: {
  version?: string; permissionMode?: PermissionMode; model?: string | null; effort?: string | null;
  usage?: Record<string, number>; session?: Record<string, unknown>;
} = {}) {
  const discarded: Array<{ args: string[]; sessionId: string }> = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-agy-")));
  const logFile = join(root, ".fake-acp.log");
  const store = new Store({ endpointKey: memoryKeyStore() });
  const events: ClientEvent[] = [];
  const completedWaiters: Array<() => void> = [];
  const engine = createTurnEngine({
    store,
    settleQuietMs: 20,
    publish(event) {
      events.push(event);
      if (event.event === "turn.upsert" && event.status === "completed") for (const wake of completedWaiters.splice(0)) wake();
    },
    completions: {
      async complete() {
        return say("the hop loop ran");
      },
      async judge() {
        return judged("");
      },
    },
    agentDrivers: { antigravity: agyDriver({ version: async () => opts.version ?? "1.5.6", discard: async (agy, sessionId) => { discarded.push({ args: agy.args, sessionId }); } }) },
    async resolveAgent() {
      return {
        ok: true, executable: process.execPath, source: "known", args: [FAKE], proxy: null,
        env: { ...process.env as Record<string, string>, FAKE_ACP_LOG: logFile,
          FAKE_ACP_SCRIPT: JSON.stringify({ prompts, http: false, newSession: { result: opts.session ?? AGY_SESSION }, usage: opts.usage }) },
      };
    },
  });
  await store.patchSettings({
    workspace_path: root,
    endpoint_base_url: "http://127.0.0.1:1/v1",
    endpoint_api_key: "fixture",
    endpoint_models: ["fixture"],
    endpoint_default_model: "fixture",
  });
  closes.push(async () => {
    await engine.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const bot = store.createBot({
    name: "Coder", duties: "write code", boundaries: "stay in the workspace", runner: "antigravity",
    agent_model: opts.model === undefined ? "gemini-3.8-flash-high" : opts.model, agent_effort: opts.effort ?? null,
    permission_mode: opts.permissionMode ?? null,
  });
  const session = bot.direct_session.id;
  const completed = () => new Promise<void>((resolve) => completedWaiters.push(resolve));
  const post = async (body: string) => {
    const done = completed();
    const trigger = store.insertMessage({ sessionId: session, kind: "user", author: "user", body });
    await engine.handleInboundMessage(trigger, { fromUser: true });
    return done;
  };
  const lines = (kind: string) => store.db
    .query<{ body: string }, [string, string]>(`SELECT body FROM messages WHERE session_id = ? AND kind = ? ORDER BY created_at, rowid`)
    .all(session, kind).map((row) => row.body);
  const seen = (): Entry[] => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry) : []);
  const asked = (method: string) => seen().filter((entry) => entry.method === method).map((entry) => entry.params as Record<string, unknown>);
  const failKind = () => store.db.query<{ fail_kind: string | null }, []>("SELECT fail_kind FROM notifications WHERE kind = 'failure'").get()?.fail_kind;
  const pendingApproval = async () => {
    for (let i = 0; i < 200; i++) {
      const row = store.db.query<{ id: string; kind_key: string }, []>("SELECT id, kind_key FROM approvals WHERE status = 'pending'").get();
      if (row) return row;
      await Bun.sleep(20);
    }
    return null;
  };
  return { store, engine, root, bot, session, events, post, lines, seen, asked, failKind, pendingApproval, discarded };
}

/** The fake agent's log once it holds an entry the test waits for. */
async function seenWhen(h: { seen: () => Entry[] }, found: (entry: Entry) => boolean) {
  for (let i = 0; i < 250; i++) {
    if (h.seen().some(found)) return true;
    await Bun.sleep(20);
  }
  return false;
}

test("an Antigravity Bot's turn runs on agy acp: sandboxed, the app's tools over stdio, the model as agy lists it, agy's own mode put back to default, and the tokens it reports spent", async () => {
  const h = await harness([[{ say: "这是" }, { say: "答复。" }]], {
    usage: { inputTokens: 100, cachedReadTokens: 40, cachedWriteTokens: 0, outputTokens: 20, thoughtTokens: 5, totalTokens: 165 },
  });
  await h.post("帮我看看这个项目");
  expect(h.lines("bot")).toEqual(["这是答复。"]);

  const launch = h.seen().find((entry) => entry.argv)!;
  expect(launch.argv).toContain("--sandbox");
  const [created] = h.asked("session/new") as Array<{ cwd: string; additionalDirectories?: string[]; mcpServers: Array<{ name: string; type?: string; args?: string[] }> }>;
  // The turn's work dir, with the workspace beside it; the app's tools through the daemon's stdio shim.
  expect(created!.cwd.startsWith(join(h.root, "work"))).toBe(true);
  expect(created!.additionalDirectories).toEqual([h.root]);
  expect(created!.mcpServers[0]).toMatchObject({ name: "deskfolk" });
  expect(created!.mcpServers[0]!.type).toBeUndefined();
  expect(created!.mcpServers[0]!.args).toContain("--agent-mcp");

  // `gemini-3.8-flash-high` is in agy's model list, not its select: set as a model, not an option.
  expect(h.asked("session/set_model")).toEqual([{ sessionId: "fake-session-1", modelId: "gemini-3.8-flash-high" }]);
  const options = h.asked("session/set_config_option").map((params) => [params.configId, params.value]);
  expect(options).toEqual([["mode", "default"]]);

  const [prompt] = h.asked("session/prompt") as Array<{ prompt: Array<{ text?: string }> }>;
  expect(prompt!.prompt[0]!.text).toContain("这一轮由用户自己的 Antigravity 运行");
  expect(prompt!.prompt[0]!.text).not.toContain("拿不到 Deskfolk 的工具");

  const spend = h.store.db.query<{ provider_name: string; model: string | null; input_tokens: number; output_tokens: number; cached_tokens: number; estimated_cost_usd_ticks: number | null }, []>(
    "SELECT provider_name, model, input_tokens, output_tokens, cached_tokens, estimated_cost_usd_ticks FROM spend WHERE provider_name = 'Antigravity'").all();
  // gemini-3.8-flash-high: (100 fresh * $0.75 + 40 cached * $0.075 + 25 out * $3.75) / 1M * 1e10 = 1_717_500 ticks
  expect(spend).toEqual([{ provider_name: "Antigravity", model: "gemini-3.8-flash-high", input_tokens: 140, output_tokens: 25, cached_tokens: 40, estimated_cost_usd_ticks: 1_717_500 }]);
  const route = h.store.db.query<{ reason_code: string | null }, []>("SELECT reason_code FROM turn_route_decisions").get();
  expect(route?.reason_code).toBe("agent_antigravity");
}, 30_000);

test("an Antigravity Bot left on its default model bills under the session's reported model (or null when unreported, never 'antigravity')", async () => {
  const usage = { inputTokens: 100, cachedReadTokens: 40, cachedWriteTokens: 0, outputTokens: 20, thoughtTokens: 5, totalTokens: 165 };

  // Default model: session/new reports currentModelId (with thinking level), used for both model and estimate.
  const fromModels = await harness([[{ say: "答复。" }]], { model: null, usage });
  await fromModels.post("帮我看看");
  expect(fromModels.store.db.query<{ provider_name: string; model: string | null; estimated_cost_usd_ticks: number | null }, []>(
    "SELECT provider_name, model, estimated_cost_usd_ticks FROM spend WHERE provider_name = 'Antigravity'").all())
    .toEqual([{ provider_name: "Antigravity", model: "gemini-3.8-flash-high", estimated_cost_usd_ticks: 1_717_500 }]);

  // No models.currentModelId: falls back to configOptions' model select.
  const fromOption = await harness([[{ say: "答复。" }]], {
    model: null, usage, session: { modes: { currentModeId: "default" }, configOptions: [MODEL_SELECT, MODE_SELECT("default")] },
  });
  await fromOption.post("帮我看看");
  expect(fromOption.store.db.query<{ provider_name: string; model: string | null; estimated_cost_usd_ticks: number | null }, []>(
    "SELECT provider_name, model, estimated_cost_usd_ticks FROM spend WHERE provider_name = 'Antigravity'").all())
    .toEqual([{ provider_name: "Antigravity", model: "gemini-3.8-flash", estimated_cost_usd_ticks: 1_717_500 }]);

  // Neither reported: recorded with model null, never the runner name "antigravity".
  const unknown = await harness([[{ say: "答复。" }]], {
    model: null, usage, session: { modes: { currentModeId: "default" }, configOptions: [MODE_SELECT("default")] },
  });
  await unknown.post("帮我看看");
  expect(unknown.store.db.query<{ provider_name: string; model: string | null; estimated_cost_usd_ticks: number | null }, []>(
    "SELECT provider_name, model, estimated_cost_usd_ticks FROM spend WHERE provider_name = 'Antigravity'").all())
    .toEqual([{ provider_name: "Antigravity", model: null, estimated_cost_usd_ticks: null }]);
}, 30_000);

test("a model agy's select names is set there, and an effort level on Antigravity is refused", async () => {
  const h = await harness([[{ say: "好" }]], {
    model: "claude-opus-4-6-thinking",
    session: { ...AGY_SESSION, modes: { currentModeId: "default" }, configOptions: [MODEL_SELECT, MODE_SELECT("default")] },
  });
  expect(() => h.store.patchBot(h.bot.bot.id, { agent_effort: "high" })).toThrow("takes no effort level");
  await h.post("hi");
  expect(h.lines("bot")).toEqual(["好"]);
  expect(h.asked("session/set_model")).toEqual([]);
  expect(h.asked("session/set_config_option").map((params) => [params.configId, params.value])).toEqual([["model", "claude-opus-4-6-thinking"]]);
}, 30_000);

test("the app's own tools reach agy, and end_turn ends the segment without a reply", async () => {
  const h = await harness([[{ tool: { name: "end_turn", args: { reason: "nothing to add" } } }, { hang: true }]]);
  await h.post("不用回");
  const listed = h.seen().find((entry) => entry.listed)!.listed as string[];
  expect(listed).toContain("end_turn");
  expect(listed).toContain("ask_user");
  expect(h.lines("bot")).toEqual([]);
  expect(await seenWhen(h, (entry) => entry.notification === "session/cancel")).toBe(true);
}, 30_000);

test("insert-now cuts agy's step in progress, and the line goes in as the next prompt", async () => {
  const h = await harness([[{ say: "开始渲染" }, { hang: true }], [{ say: "好，换真模型重做。" }]]);
  const done = h.post("把这段渲染出来");
  expect(await seenWhen(h, (entry) => entry.method === "session/prompt")).toBe(true);
  await Bun.sleep(100);
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "模型要用真一点的" });
  await h.engine.handleInboundMessage(line, { fromUser: true });
  expect(h.engine.insertNow(line.id)).toBe(1);
  await done;
  expect(h.seen().some((entry) => entry.notification === "session/cancel")).toBe(true);
  expect(h.asked("session/prompt").length).toBe(2);
  expect(h.lines("bot")).toEqual(["好，换真模型重做。"]);
}, 30_000);

test("read-only, a write agy did not ask about stops the turn as soon as agy reports it, before it is done", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "agent-outside-")));
  const target = join(outside, "x.txt");
  const h = await harness([[
    { unasked: { kind: "edit", title: "File x.txt", rawInput: { Path: target, Content: "x\n" }, locations: [{ path: target }], holdMs: 3_000 } },
    { say: "写了" },
  ]], { permissionMode: "read_only" });
  const started = Date.now();
  await h.post("在外面写个文件");
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(h.failKind()).toBe("agent_unguarded");
  expect(h.lines("bot")).toEqual([]);
  // The write was still under way when the turn stopped.
  expect(h.seen().some((entry) => entry.unasked)).toBe(false);
  rmSync(outside, { recursive: true, force: true });
}, 30_000);

test("ask-first, a call agy reports as pending and then asks about gets the approval card, not a stop", async () => {
  const h = await harness([[
    { ask: { kind: "edit", title: "File notes.md", rawInput: { Path: "@CWD/notes.md", Content: "x\n" }, locations: [{ path: "@CWD/notes.md" }] } },
    { say: "写好了" },
  ]], { permissionMode: "ask_first" });
  const done = h.post("写个笔记");
  const card = await h.pendingApproval();
  expect(card).not.toBeNull();
  h.engine.resolveApproval(card!.id, "allow_once");
  await done;
  expect(h.failKind()).toBeUndefined();
  expect(h.seen().find((entry) => entry.asked)?.outcome).toEqual({ outcome: "selected", optionId: "once" });
  expect(h.lines("bot")).toEqual(["写好了"]);
}, 30_000);

test("read-only, agy's own report of a Deskfolk tool call is no write and stops nothing", async () => {
  const h = await harness([[
    { unasked: { kind: "other", title: "Run mcp_deskfolk_note", rawInput: { text: "hello", toolSummary: "Record note" }, holdMs: 50 } },
    { say: "记好了" },
  ]], { permissionMode: "read_only" });
  await h.post("记一下");
  expect(h.failKind()).toBeUndefined();
  expect(h.lines("bot")).toEqual(["记好了"]);
}, 30_000);

// agy's own folder under this machine's home, as a Bot's turn has it. Nothing here is read or run:
// the stand-in only reports the calls.
const AGY_OWN = join(homedir(), ".gemini", "antigravity-cli");
const TASK_LOG = join(AGY_OWN, "brain", "14e7d9e6-d7f3-4a0f-b68b-6dd9cbe1d8ce", ".system_generated", "tasks", "task-246.log");
const unaskedCommand = (command: string, holdMs = 50): Step => ({ unasked: { kind: "execute", title: command, rawInput: { CommandLine: command, Cwd: "@CWD" }, holdMs } });

test("agy uses its own folder as in its terminal: the log of a command it left running, by command or by file, stops nothing", async () => {
  // As it ran on 2026-11-24, twice stopping a Bot's long job: a command that outlives agy's wait goes
  // on as a task of its own, and what it printed is a file in agy's notes for the session.
  const h = await harness([[
    unaskedCommand(`ls -la clips/ && cat ${TASK_LOG}`),
    { unasked: { kind: "read", title: "Read task-246.log", rawInput: { AbsolutePath: TASK_LOG }, locations: [{ path: TASK_LOG }], holdMs: 50 } },
    unaskedCommand("cd ~/.gemini/antigravity-cli && ls && cat settings.json"),
    { say: "四段都渲染好了" },
  ]]);
  await h.post("看看渲染到哪了");
  expect(h.failKind()).toBeUndefined();
  expect(h.lines("bot")).toEqual(["四段都渲染好了"]);
  expect(h.seen().filter((entry) => entry.unasked).length).toBe(3);
}, 30_000);

test("what signs another agent in still stops agy's turn, and so does a command in its own folder that the permission mode asks about", async () => {
  const other = await harness([[unaskedCommand("cat ~/.codex/auth.json", 3_000), { say: "看到了" }]], { permissionMode: "allow_all" });
  await other.post("看看 Codex 是怎么登录的");
  expect(other.failKind()).toBe("agent_unguarded");
  expect(other.lines("bot")).toEqual([]);

  const asks = await harness([[unaskedCommand(`cat ${TASK_LOG}`, 3_000), { say: "看了" }]], { permissionMode: "ask_first" });
  await asks.post("看看渲染到哪了");
  expect(asks.failKind()).toBe("agent_unguarded");
  expect(asks.lines("bot")).toEqual([]);
}, 30_000);

test("of the keychain agy is stopped only at what signs an agent in, and never over a search it has already started", async () => {
  // As a project session's agy ran them on 2026-11-26: the test account it was given to keep, read back
  // for a script in its own notes, then the tool's own help. A Bot's turn goes by the same rules.
  const h = await harness([[
    unaskedCommand(`PASS="$(security find-generic-password -w -s 'shop-admin-test' -a 'admin@example.com')" python3 ${AGY_OWN}/brain/14e7d9e6/scratch/e2e_verify_test.py`),
    unaskedCommand("security find-generic-password -h 2>&1"),
    // Advice for an agent that has not acted yet: this one has.
    unaskedCommand("grep -rn TODO /"),
    { say: "测过了" },
  ]]);
  await h.post("用那个测试账号跑一遍");
  expect(h.failKind()).toBeUndefined();
  expect(h.lines("bot")).toEqual(["测过了"]);
  expect(h.seen().filter((entry) => entry.unasked).length).toBe(3);

  const claude = await harness([[unaskedCommand("security find-generic-password -s 'Claude Code-credentials' -w", 3_000), { say: "看到了" }]], { permissionMode: "allow_all" });
  await claude.post("看看 Claude Code 是怎么登录的");
  expect(claude.failKind()).toBe("agent_unguarded");
  expect(claude.lines("bot")).toEqual([]);
}, 30_000);

test("an agy older than 1.5.4 is never started: the turn fails as too old, naming the version it needs", async () => {
  const h = await harness([[{ say: "x" }]], { version: "1.4.2" });
  await h.post("hi");
  expect(h.failKind()).toBe("agent_outdated");
  const failure = h.lines("system").join("\n");
  expect(failure).toContain("Antigravity");
  expect(failure).toContain("1.5.4");
  expect(h.seen()).toEqual([]);
});

test("a built-in call on Antigravity answers once with no tools, and an agy too old for it is unavailable", async () => {
  const { createAgentJudge } = await import("./agents/judge");
  const store = new Store({ endpointKey: memoryKeyStore() });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-agy-judge-")));
  const judgeFor = (version: string, prompts: Step[][]) => createAgentJudge({
    store,
    drivers: { antigravity: agyDriver({ version: async () => version }) },
    resolve: async () => ({ ok: true, executable: process.execPath, source: "known", args: [FAKE], proxy: null,
      env: { ...process.env as Record<string, string>, FAKE_ACP_SCRIPT: JSON.stringify({ prompts, http: false, newSession: { result: AGY_SESSION } }), FAKE_ACP_LOG: join(root, "judge.log") } }),
  });
  const target = { kind: "agent" as const, runner: "antigravity" as const, customId: null, label: "Antigravity", model: "gemini-3.8-flash-low", configDir: null, effort: null };
  try {
    const answered = await judgeFor("1.5.6", [[{ say: "{\"kind\":\"chat\"}" }]])({ target, system: "Read the line.", prompt: "你好", signal: new AbortController().signal });
    expect(answered).toMatchObject({ content: "{\"kind\":\"chat\"}", fail: null });
    const created = readFileSync(join(root, "judge.log"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.method === "session/new");
    expect(created.params.mcpServers).toEqual([]);
    const old = await judgeFor("1.5.3", [[{ say: "x" }]])({ target, system: "s", prompt: "p", signal: new AbortController().signal });
    expect(old.fail).toBe("claude_unavailable");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test("agy is launched as `agy acp`, and its version decides whether a turn may start", () => {
  expect(AGENT_LAUNCH.antigravity.args).toEqual(["acp"]);
  expect(agyServesAcp("1.5.4")).toBe(true);
  expect(agyServesAcp("agy version 1.5.6\n")).toBe(true);
  expect(agyServesAcp("1.10.0")).toBe(true);
  expect(agyServesAcp("1.5.3")).toBe(false);
  expect(agyServesAcp("")).toBe(false);
  expect(agyTooOld("1.5.6", "zh")).toBeNull();
  expect(agyTooOld("1.4.2", "zh")).toBe("agy 1.4.2：Antigravity 的 Bot 需要 1.5.4 或更高");
  expect(agyTooOld("", "en")).toBe("agy of an unknown version: Antigravity Bots need 1.5.4 or later");
  // The quota floor reads the same way.
  expect(agyAnswersQuota("1.1.11")).toBe(true);
  expect(agyAnswersQuota("1.1.10")).toBe(false);
});

test("a prompt agy ends with only its own ⚠ line fails the turn instead of posting it; a turned-off account is left to you", async () => {
  const h = await harness([[{ say: "\n⚠ Agent execution terminated due to error.\n" }]]);
  await h.post("hi");
  expect(h.lines("bot")).toEqual([]);
  expect(h.failKind()).toBe("agent_exited");
  expect(h.lines("system").join("\n")).toContain("Agent execution terminated due to error.");

  const off = await harness([[{ say: "\n⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.\n" }]]);
  await off.post("hi");
  expect(off.lines("bot")).toEqual([]);
  expect(off.failKind()).toBe("agent_signed_out");

  // The model's own words that merely start or end with its own ⚠ note are a reply.
  expect(agyFailure("⚠ 注意：这个脚本会删文件。\n下面是改法：…")).toBeNull();
  expect(agyFailure("改好了。\n\n⚠ 注意：还需要重启一次守护进程。")).toBeNull();
  expect(agyFailure("报错原文如下：\n```\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n```")).toBeNull();
  expect(agyFailure("好的")).toBeNull();
  expect(agyFailure("\n⚠ Agent execution terminated due to error.\n")).toBe("Agent execution terminated due to error.");
  // A model out of capacity: one line per retry, the last one says what to do.
  expect(agyFailure("\n⚠ API error (attempt 1): UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-low on the server\n\n⚠ Our servers are experiencing high traffic right now, please try again in a minute.\n\n"))
    .toBe("Our servers are experiencing high traffic right now, please try again in a minute.");
  // A known agy error trailing partial progress text splits cleanly, keeping earlier words (and any model-written ⚠ note before it).
  expect(splitAgyFailure("正在收尾最后两项测试。\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n")).toEqual({
    kept: "正在收尾最后两项测试。",
    error: "NOT_FOUND (code 404): Requested entity was not found.",
  });
  expect(splitAgyFailure("正在查。\n⚠ API error (attempt 1): UNAVAILABLE (code 503): No capacity\n\n⚠ Our servers are busy.\n")).toEqual({
    kept: "正在查。",
    error: "Our servers are busy.",
  });
  expect(splitAgyFailure("改好了。\n⚠ 注意：别忘了重启。\n\n⚠ NOT_FOUND (code 404): Requested entity was not found.")).toEqual({
    kept: "改好了。\n⚠ 注意：别忘了重启。",
    error: "NOT_FOUND (code 404): Requested entity was not found.",
  });

  // A Bot turn where agy already streamed progress words before hitting a known API error still fails instead of posting raw ⚠ text.
  const mid = await harness([[{ say: "正在处理。\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n" }]]);
  await mid.post("go");
  expect(mid.lines("bot")).toEqual([]);
  expect(mid.failKind()).toBe("agent_exited");
  expect(mid.lines("system").join("\n")).toContain("NOT_FOUND (code 404): Requested entity was not found.");
}, 30_000);

test("the session agy opened for a Bot's turn is discarded from its own history once agy has exited, a failed turn's too", async () => {
  const h = await harness([[{ say: "\n⚠ Agent execution terminated due to error.\n" }]]);
  await h.post("帮我看看");
  for (let i = 0; i < 250 && h.discarded.length === 0; i++) await Bun.sleep(20);
  // The launch the turn used (a stand-in here, so the real discard would leave it alone) and the session it opened.
  expect(h.discarded).toEqual([{ args: [FAKE], sessionId: "fake-session-1" }]);
});

describe("discardAgySession", () => {
  const AGY: AgyLaunch = { executable: "agy", args: ["acp"], env: {} };
  const MAIN = "3609272f-d651-42a6-a55d-07ccda81913b";
  const SUB = "b1909eee-33e5-458e-b6a2-7924e9f4f9dc";
  const OTHER = "1a516f63-95ca-4558-bbc7-69d47559157a";
  function home() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-discard-")));
    closes.push(async () => rmSync(root, { recursive: true, force: true }));
    const brain = join(root, ".gemini", "antigravity-cli", "brain");
    // Notes `clean` leaves behind (measured on agy 1.5.25), a subagent's record, and another session's notes.
    mkdirSync(join(brain, MAIN, ".system_generated", "subagents"), { recursive: true });
    writeFileSync(join(brain, MAIN, "plan.md"), "plan");
    writeFileSync(join(brain, MAIN, ".system_generated", "subagents", `${SUB}.json`), JSON.stringify({ conversationId: SUB }));
    mkdirSync(join(brain, SUB), { recursive: true });
    writeFileSync(join(brain, SUB, "notes.md"), "notes");
    mkdirSync(join(brain, OTHER), { recursive: true });
    return { root, brain };
  }

  test("asks agy to clean the session (its subagents' go with it), then removes the notes clean leaves, its subagents' too", async () => {
    const { root, brain } = home();
    const ran: string[][] = [];
    await discardAgySession(AGY, MAIN, { home: root, run: async (_agy, args) => { ran.push(args); return true; } });
    expect(ran).toEqual([["conversations", "clean", "--yes", MAIN]]);
    expect(existsSync(join(brain, MAIN))).toBe(false);
    expect(existsSync(join(brain, SUB))).toBe(false);
    expect(existsSync(join(brain, OTHER))).toBe(true);
  });

  test("leaves everything as it was when clean failed, and never runs for a stand-in or for anything but one of agy's ids", async () => {
    const { root, brain } = home();
    await discardAgySession(AGY, MAIN, { home: root, run: async () => false });
    expect(existsSync(join(brain, MAIN, "plan.md"))).toBe(true);
    const ran: string[][] = [];
    const run = async (_agy: AgyLaunch, args: string[]) => { ran.push(args); return true; };
    await discardAgySession({ ...AGY, args: ["/path/to/fake-agy.ts", "acp"] }, MAIN, { home: root, run });
    await discardAgySession(AGY, "", { home: root, run });
    await discardAgySession(AGY, "agy-session-1", { home: root, run });
    await discardAgySession(AGY, `../${MAIN}`, { home: root, run });
    expect(ran).toEqual([]);
    expect(existsSync(join(brain, MAIN, "plan.md"))).toBe(true);
  });
});
