import { QUOTED_MAIL } from "./test-kit/quoted-mail";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeCodeStatus, ClientEvent } from "@real-bot/protocol";
import type { CompletionOk, JudgeResult } from "./completions";
import type { ClaudeCodeProbe } from "./claude-code/probe";
import type { AgentQuery, AgentSession, AgentToolBridge } from "./engine/agent-runner";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { ENGINE_LEVELS, SCHEMA_LEVEL } from "./store/schema-gate";
import { createTurnEngine } from "./turn-engine";

function judged(content: string): JudgeResult {
  return { content, toolCalls: [], hadToolCalls: false, usage: null, failKind: null };
}
function say(content: string): CompletionOk {
  return { ok: true, content, toolCalls: [], finishReason: "stop", hadChoices: true, usage: null, missingReason: null };
}

const signedIn: ClaudeCodeStatus = {
  path: "/usr/local/bin/claude", source: "known", version: "2.1.289", sdk_version: "2.1.289", outdated: false,
  logged_in: true, auth_method: "claude.ai", subscription_type: "pro", email: null, base_url_set: false,
  proxy: null, proxy_source: null, checked_at: new Date(0).toISOString(), error: null,
};

function probeOf(status: ClaudeCodeStatus): ClaudeCodeProbe {
  return { last: () => status, current: async () => status, detect: async () => status };
}

/** `after`: what the app said beside the result (PostToolUse's additionalContext), when it said anything. */
type ToolUse = { allowed: boolean; reason?: string; after?: string };

/** What a scripted Claude Code session can do: read its next user message, call a tool the way Claude Code would, and the app's own tools. */
type Script = (ctx: {
  first: SDKUserMessage;
  next: () => Promise<SDKUserMessage | null>;
  useTool: (name: string, input: Record<string, unknown>, run?: () => void) => Promise<ToolUse>;
  /** A call Claude Code lets through and starts, and never reports back on: one an interrupt cuts. */
  begin: (name: string, input: Record<string, unknown>) => Promise<ToolUse & { id: string }>;
  /** Settles once the session is interrupted, as Esc does in Claude Code. */
  interrupted: () => Promise<void>;
  deskfolk: AgentToolBridge;
  options: Options;
  root: string;
}) => AsyncGenerator<SDKMessage>;

let toolSeq = 0;

/** A stand-in for the Agent SDK's query that runs `script` against the runner's hooks and callbacks, in Claude Code's order. */
function scripted(script: Script, seen: { options?: Options; firstText?: string; closed?: boolean }, root: string): AgentQuery {
  return ({ prompt, options, deskfolk }) => {
    seen.options = options;
    const iterator = prompt[Symbol.asyncIterator]();
    const hooks = (options.hooks ?? {}) as Record<string, HookCallbackMatcher[]>;
    const runHook = async (event: string, input: Record<string, unknown>, id: string) => {
      let decision: unknown = {};
      for (const matcher of hooks[event] ?? []) {
        for (const hook of matcher.hooks) decision = await hook({ hook_event_name: event, session_id: "s", transcript_path: "/dev/null", cwd: options.cwd ?? root, ...input } as never, id, { signal: new AbortController().signal });
      }
      return decision as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } };
    };
    const useTool = async (name: string, input: Record<string, unknown>, run?: () => void): Promise<ToolUse> => {
      const id = `toolu_${++toolSeq}`;
      const pre = await runHook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id }, id);
      let decision = pre.hookSpecificOutput?.permissionDecision ?? "ask";
      if (decision === "deny") return { allowed: false, reason: pre.hookSpecificOutput?.permissionDecisionReason };
      if (decision === "ask") {
        const verdict = await options.canUseTool!(name, input, { signal: new AbortController().signal, toolUseID: id, requestId: id } as never);
        if (!verdict || verdict.behavior === "deny") return { allowed: false, reason: verdict?.behavior === "deny" ? verdict.message : "no answer" };
        decision = "allow";
      }
      run?.();
      const post = await runHook("PostToolUse", { tool_name: name, tool_input: input, tool_response: "ok", tool_use_id: id }, id);
      await runHook("PostToolBatch", { tool_calls: [{ tool_name: name, tool_input: input, tool_use_id: id }] }, id);
      return { allowed: true, ...(post.hookSpecificOutput?.additionalContext ? { after: post.hookSpecificOutput.additionalContext } : {}) };
    };
    const begin = async (name: string, input: Record<string, unknown>): Promise<ToolUse & { id: string }> => {
      const id = `toolu_${++toolSeq}`;
      const pre = await runHook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id }, id);
      const decision = pre.hookSpecificOutput?.permissionDecision ?? "ask";
      return { id, allowed: decision === "allow", reason: pre.hookSpecificOutput?.permissionDecisionReason };
    };
    let interrupt!: () => void;
    const interruption = new Promise<void>((resolve) => { interrupt = resolve; });
    let closed = false;
    const generator = (async function* () {
      const first = await iterator.next();
      if (first.done) return;
      const content = first.value.message.content;
      seen.firstText = Array.isArray(content) ? content.map((part) => (part.type === "text" ? part.text : "")).join("\n") : String(content);
      yield* script({
        first: first.value,
        next: async () => {
          const item = await iterator.next();
          return item.done ? null : item.value;
        },
        useTool,
        begin,
        interrupted: () => interruption,
        deskfolk,
        options,
        root,
      });
      // Claude Code stays up until its input closes.
      while (!closed) {
        const item = await iterator.next();
        if (item.done) break;
      }
    })();
    const session = generator as unknown as AgentSession;
    session.interrupt = async () => {
      interrupt();
      return undefined;
    };
    session.close = () => {
      closed = true;
      seen.closed = true;
    };
    return session;
  };
}

function result(text: string, cost = 0.01): SDKMessage {
  return {
    type: "result", subtype: "success", result: text, is_error: false, num_turns: 1, duration_ms: 1, duration_api_ms: 1,
    total_cost_usd: cost, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    modelUsage: { "claude-sonnet-5": { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: cost } },
    permission_denials: [], uuid: crypto.randomUUID(), session_id: "s", stop_reason: "end_turn",
  } as unknown as SDKMessage;
}

function assistant(text: string): SDKMessage {
  return {
    type: "assistant", parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: "s",
    message: { id: `msg_${crypto.randomUUID()}`, role: "assistant", content: [{ type: "text", text }] },
  } as unknown as SDKMessage;
}

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closes.length) await closes.pop()!();
});

async function harness(script: Script, opts: { status?: ClaudeCodeStatus; runner?: "claude_code" | null; configDir?: string; listed?: string[]; permissionMode?: "read_only" | "ask_first" | "auto" | "allow_all" } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-runner-")));
  const store = new Store({ endpointKey: memoryKeyStore() });
  const events: ClientEvent[] = [];
  const completedWaiters: Array<() => void> = [];
  const seen: { options?: Options; firstText?: string; closed?: boolean } = {};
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
    claudeCode: probeOf(opts.status ?? signedIn),
    agentQuery: scripted(script, seen, root),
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
  if (opts.listed ?? opts.configDir) store.setClaudeCodeConfigDirs(opts.listed ?? [opts.configDir!]);
  const bot = store.createBot({ name: "Coder", duties: "write code", boundaries: "stay in the workspace", runner: opts.runner === undefined ? "claude_code" : opts.runner, agent_model: "sonnet",
    agent_config_dir: opts.configDir ?? null, permission_mode: opts.permissionMode ?? null });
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
  return { store, engine, root, bot, session, events, seen, post, lines, completed };
}

test("a Claude Agent Bot's turn is Claude Code's: its closing reply is posted and the turn completes", async () => {
  const h = await harness(async function* () {
    yield assistant("看过了");
    yield result("这是答复。");
  });
  await h.post("帮我看看这个项目");
  expect(h.lines("bot")).toEqual(["这是答复。"]);
  expect(h.seen.firstText).toContain("帮我看看这个项目");
  expect(h.seen.options?.settingSources).toEqual([]);
  expect(h.seen.options?.permissionMode).toBe("default");
  expect(h.seen.options?.model).toBe("sonnet");
  expect(h.seen.options?.disallowedTools).toContain("AskUserQuestion");
  expect(h.seen.options?.tools).not.toContain("AskUserQuestion");
  expect(String((h.seen.options?.systemPrompt as { append?: string })?.append)).toContain("mcp__deskfolk__");
  const route = h.store.db.query<{ provider_id: string | null; model: string; reason_code: string | null }, []>(
    "SELECT provider_id, model, reason_code FROM turn_route_decisions").get();
  expect(route).toEqual({ provider_id: null, model: "sonnet", reason_code: "claude_code" });
  const spend = h.store.db.query<{ provider_id: string | null; provider_name: string; model: string; estimated_cost_usd_ticks: number; cost_usd_ticks: number | null }, []>(
    "SELECT provider_id, provider_name, model, estimated_cost_usd_ticks, cost_usd_ticks FROM spend WHERE kind = 'turn'").get();
  expect(spend).toEqual({ provider_id: null, provider_name: "Claude Agent", model: "claude-sonnet-5", estimated_cost_usd_ticks: 100_000_000, cost_usd_ticks: null });
});

test("a Bot on the app's own loop is untouched by any of it", async () => {
  const h = await harness(async function* () {
    yield result("should not run");
  }, { runner: null });
  await h.post("hi");
  expect(h.lines("bot")).toEqual(["the hop loop ran"]);
  expect(h.seen.options).toBeUndefined();
});

test("a Bot on the app's own loop whose job climbed onto a Claude rung of the ladder (ADR 0076) has the turn worked by Claude Code on that rung", async () => {
  const h = await harness(async function* () {
    yield result("换 Claude 做完了");
  }, { runner: null });
  for (const key of ["engine_level", "schema_min_compatible"]) {
    const value = key === "schema_min_compatible" ? Math.min(ENGINE_LEVELS.routing, SCHEMA_LEVEL) : ENGINE_LEVELS.routing;
    h.store.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, String(value)]);
  }
  const provider = (await h.store.listProviders())[0]!;
  h.store.setModelLadder([{ provider_id: provider.id, model: "fixture" }, { runner: "claude_code", model: "opus", effort: "max", config_dir: null }]);
  // Its hand-overs failed past every thinking level the endpoint's model has to give: up the ladder.
  Object.defineProperty(h.store, "workEscalation", { value: () => 9 });
  await h.post("再交一次");
  expect(h.lines("bot")).toEqual(["换 Claude 做完了"]);
  expect(h.seen.options?.model).toBe("opus");
  expect(h.seen.options?.effort).toBe("max");
  const route = h.store.db.query<{ model: string; thinking_level: string; reason_code: string | null; base_reason_code: string | null }, []>(
    "SELECT model, thinking_level, reason_code, base_reason_code FROM turn_route_decisions").get();
  expect(route).toEqual({ model: "opus", thinking_level: "max", reason_code: "claude_code", base_reason_code: "escalation_model" });
});

test("a write inside the workspace runs without asking and is cited with the reply", async () => {
  const h = await harness(async function* ({ useTool, root }) {
    const file = join(root, "notes.md");
    const used = await useTool("Write", { file_path: file, content: "# notes" }, () => writeFileSync(file, "# notes"));
    expect(used.allowed).toBe(true);
    yield result("写好了 notes.md");
  });
  await h.post("写个笔记");
  expect(h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM approvals").get()!.n).toBe(0);
  expect(existsSync(join(h.root, "notes.md"))).toBe(true);
  const tools = h.events.filter((event) => event.event === "turn.tool") as Array<{ name?: string; phase?: string }>;
  expect(tools.map((event) => `${event.name}:${event.phase}`)).toEqual(["write_file:started", "write_file:exited"]);
});

test("in auto a write outside the workspace runs with no card, and Claude Code asking on its own is answered by the mode (ADR 0092)", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "agent-outside-")));
  let own: { behavior: string; message?: string } | null = null;
  const h = await harness(async function* ({ useTool, options }) {
    const used = await useTool("Write", { file_path: join(outside, "z.txt"), content: "z" }, () => writeFileSync(join(outside, "z.txt"), "z"));
    // A protected path Claude Code asks about itself, past the app's own allow.
    own = await options.canUseTool!("Edit", { file_path: join(outside, ".git", "config") }, { signal: new AbortController().signal, toolUseID: "toolu_own", requestId: "toolu_own", blockedPath: join(outside, ".git", "config") } as never) as { behavior: string };
    yield result(used.allowed ? "写了" : "没写成");
  });
  await h.post("写到外面去");
  expect(readFileSync(join(outside, "z.txt"), "utf8")).toBe("z");
  expect(own!.behavior).toBe("allow");
  expect(h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM approvals").get()!.n).toBe(0);
  expect(h.lines("bot")).toEqual(["写了"]);
  rmSync(outside, { recursive: true, force: true });
});

test("read-only, a write and Claude Code's own question are refused with no card", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "agent-outside-")));
  let used: { allowed: boolean; reason?: string } | null = null;
  let own: { behavior: string; message?: string } | null = null;
  const h = await harness(async function* ({ useTool, options }) {
    used = await useTool("Write", { file_path: join(outside, "r.txt"), content: "r" }, () => writeFileSync(join(outside, "r.txt"), "r"));
    own = await options.canUseTool!("Edit", { file_path: join(outside, ".git", "config") }, { signal: new AbortController().signal, toolUseID: "toolu_own", requestId: "toolu_own" } as never) as { behavior: string; message?: string };
    yield result("没写成");
  }, { permissionMode: "read_only" });
  await h.post("写到外面去");
  expect(used!.allowed).toBe(false);
  expect(used!.reason).toContain("read-only");
  expect(own!.behavior).toBe("deny");
  expect(existsSync(join(outside, "r.txt"))).toBe(false);
  expect(h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM approvals").get()!.n).toBe(0);
  rmSync(outside, { recursive: true, force: true });
});

test("ask_first, a write waits for your approval, and a denial reaches Claude Code", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "agent-outside-")));
  let verdict: { allowed: boolean; reason?: string } | null = null;
  const h = await harness(async function* ({ useTool }) {
    verdict = await useTool("Write", { file_path: join(outside, "x.txt"), content: "x" }, () => writeFileSync(join(outside, "x.txt"), "x"));
    yield result(verdict.allowed ? "写了" : "没写成");
  }, { permissionMode: "ask_first" });
  const done = h.post("写到外面去");
  // The card is up and the turn waits on it.
  let approvalId: string | null = null;
  for (let i = 0; i < 100 && !approvalId; i++) {
    await Bun.sleep(10);
    approvalId = h.store.db.query<{ id: string }, []>("SELECT id FROM approvals WHERE status = 'pending'").get()?.id ?? null;
  }
  expect(approvalId).not.toBeNull();
  const approval = h.store.db.query<{ kind_key: string; summary: string }, [string]>("SELECT kind_key, summary FROM approvals WHERE id = ?").get(approvalId!);
  expect(approval!.kind_key).toBe("file-write");
  expect(approval!.summary).toContain(join(outside, "x.txt"));
  h.engine.resolveApproval(approvalId!, "deny");
  await done;
  expect(verdict!.allowed).toBe(false);
  expect(verdict!.reason).toContain("denied");
  expect(existsSync(join(outside, "x.txt"))).toBe(false);
  expect(h.lines("bot")).toEqual(["没写成"]);
  rmSync(outside, { recursive: true, force: true });
});

test("ask_first, an approved write runs", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "agent-outside-")));
  const h = await harness(async function* ({ useTool }) {
    const used = await useTool("Write", { file_path: join(outside, "y.txt"), content: "y" }, () => writeFileSync(join(outside, "y.txt"), "y"));
    yield result(used.allowed ? "写了" : "没写成");
  }, { permissionMode: "ask_first" });
  const done = h.post("写到外面去");
  let approvalId: string | null = null;
  for (let i = 0; i < 100 && !approvalId; i++) {
    await Bun.sleep(10);
    approvalId = h.store.db.query<{ id: string }, []>("SELECT id FROM approvals WHERE status = 'pending'").get()?.id ?? null;
  }
  h.engine.resolveApproval(approvalId!, "allow_once");
  await done;
  expect(readFileSync(join(outside, "y.txt"), "utf8")).toBe("y");
  expect(h.lines("bot")).toEqual(["写了"]);
  rmSync(outside, { recursive: true, force: true });
});

test("Claude Code's own credentials are refused outright, with no card", async () => {
  let verdict: { allowed: boolean; reason?: string } | null = null;
  const h = await harness(async function* ({ useTool }) {
    verdict = await useTool("Bash", { command: "cat ~/.claude/.credentials.json" });
    yield result("读不到");
  });
  await h.post("看看凭据");
  expect(verdict!.allowed).toBe(false);
  expect(h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM approvals").get()!.n).toBe(0);
});

test("a tool outside the short list is refused", async () => {
  let verdict: { allowed: boolean; reason?: string } | null = null;
  const h = await harness(async function* ({ useTool }) {
    verdict = await useTool("CronCreate", { schedule: "* * * * *" });
    yield result("ok");
  });
  await h.post("定个时");
  expect(verdict!.allowed).toBe(false);
  expect(verdict!.reason).toContain("not available");
});

test("a long segment keeps its tools to the end: no hop limit and no maxTurns", async () => {
  const verdicts: Array<{ allowed: boolean; reason?: string }> = [];
  // Past both limits the app had until 2026-10-17 (the video engine's 200, then 40 more).
  const steps = 250;
  const h = await harness(async function* ({ useTool, root }) {
    for (let hop = 1; hop <= steps; hop += 1) {
      yield assistant(`第 ${hop} 步`);
      verdicts.push(await useTool("Read", { file_path: join(root, "notes.md") }));
    }
    yield result("五镜都渲染完了。");
  });
  await h.post("接着渲染");
  expect(verdicts).toHaveLength(steps);
  expect(verdicts.every((verdict) => verdict.allowed)).toBe(true);
  expect(h.lines("bot")).toEqual(["五镜都渲染完了。"]);
  expect(h.seen.options?.maxTurns).toBeUndefined();
});

test("end_turn through the deskfolk tools ends the segment silently; Claude Code's later result is dropped", async () => {
  let ended = "";
  const h = await harness(async function* ({ deskfolk }) {
    const out = await deskfolk.call("end_turn", { reason: "nothing_new" });
    ended = out.text;
    yield result("这一句不该发出去");
  });
  await h.post("没什么事");
  expect(ended).toContain("\"ok\":true");
  expect(h.lines("bot")).toEqual([]);
  expect(h.seen.closed).toBe(true);
});

test("a question you take a while to answer keeps the segment: Claude Code's heartbeat meanwhile ends nothing", async () => {
  let heartbeat!: () => void;
  const beaten = new Promise<void>((resolve) => { heartbeat = resolve; });
  let answer = "";
  let after: ToolUse | null = null;
  const h = await harness(async function* ({ deskfolk, useTool, root }) {
    const asked = deskfolk.call("ask_user", { question: "片头用蓝色还是绿色？", options: [{ label: "蓝色" }, { label: "绿色" }] });
    for (let i = 0; i < 100 && h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM turns WHERE status = 'waiting_ask'").get()!.n === 0; i++) await Bun.sleep(10);
    // Past 30 s of a tool call Claude Code reports it is still running, while the card waits on you (2026-10-14).
    yield { type: "tool_progress", tool_use_id: "toolu_ask", tool_name: "mcp__deskfolk__ask_user", parent_tool_use_id: null,
      elapsed_time_seconds: 30, heartbeat: true, uuid: crypto.randomUUID(), session_id: "s" } as unknown as SDKMessage;
    heartbeat();
    answer = (await asked).text;
    after = await useTool("Read", { file_path: join(root, "notes.md") });
    yield result("按蓝色做了片头。");
  });
  const done = h.post("做个片头");
  let askId: string | null = null;
  for (let i = 0; i < 100 && !askId; i++) {
    await Bun.sleep(10);
    askId = h.store.db.query<{ id: string }, []>("SELECT id FROM messages WHERE kind = 'ask'").get()?.id ?? null;
  }
  expect(askId).not.toBeNull();
  await beaten;
  await Bun.sleep(20);
  h.engine.replyAsk(askId!, h.session, { selected: ["蓝色"] });
  await done;
  expect(answer).toContain("蓝色");
  expect(after!.allowed).toBe(true);
  expect(h.lines("bot")).toEqual(["按蓝色做了片头。"]);
  expect(h.lines("system")).toEqual([]);
  const route = h.store.db.query<{ outcome: string; fail_kind: string | null }, []>("SELECT outcome, fail_kind FROM turn_route_decisions").get();
  expect(route).toEqual({ outcome: "completed", fail_kind: null });
});

test("an empty closing reply is answered with one note, and the next reply goes out", async () => {
  const h = await harness(async function* ({ next }) {
    yield result("");
    const nudge = await next();
    expect(nudge).not.toBeNull();
    yield result("补上了答复");
  });
  await h.post("说点什么");
  expect(h.lines("bot")).toEqual(["补上了答复"]);
});

test("Claude Code missing or signed out fails the turn with a line that says so", async () => {
  const missing = await harness(async function* () {
    yield result("never");
  }, { status: { ...signedIn, path: null, error: "not found" } });
  await missing.post("hi");
  expect(missing.lines("system").some((line) => line.includes("没找到 Claude Code"))).toBe(true);
  expect(missing.seen.options).toBeUndefined();

  const signedOut = await harness(async function* () {
    yield result("never");
  }, { status: { ...signedIn, logged_in: false } });
  await signedOut.post("hi");
  expect(signedOut.lines("system").some((line) => line.includes("没通过认证") && line.includes("还没登录"))).toBe(true);
});

test("a request Claude Code could not make fails the turn with its own line, never posted as the reply", async () => {
  const refused = "Failed to authenticate. API Error: 403 Request not allowed";
  const h = await harness(async function* () {
    yield { ...(assistant(refused) as object), error: "authentication_failed" } as unknown as SDKMessage;
    yield { ...(result(refused, 0) as object), is_error: true } as unknown as SDKMessage;
  });
  await h.post("hi");
  expect(h.lines("bot")).toEqual([]);
  const line = h.lines("system").find((body) => body.includes("没通过认证"));
  expect(line).toContain("403 Request not allowed");
  const partials = h.events.filter((event) => event.event === "turn.upsert" && (event as { partial_text?: string | null }).partial_text);
  expect(partials.some((event) => String((event as { partial_text?: string }).partial_text).includes("403"))).toBe(false);
  // Yours to fix, so nothing retries it.
  const cut = h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'needs_attention'").get();
  expect(cut?.n ?? 0).toBe(0);
});

test("any other request that failed ends the turn as Claude Code stopping, with its line", async () => {
  const h = await harness(async function* () {
    yield { ...(result("API Error: 529 Overloaded", 0) as object), is_error: true } as unknown as SDKMessage;
  });
  await h.post("hi");
  expect(h.lines("bot")).toEqual([]);
  expect(h.lines("system").find((body) => body.includes("中途退出"))).toContain("529 Overloaded");
});

test("a Bot on another Claude account runs Claude Code with that config directory, which its tools cannot open", async () => {
  const dir = "/opt/zz-claude-b";
  const account = { config_dir: dir, config_directory: dir, logged_in: true, auth_method: "claude.ai", subscription_type: "team", email: "team@a.c", error: null, login_command: "" };
  const own = { ...account, config_dir: null, config_directory: "/x/.claude", subscription_type: "pro", email: "pro@a.c" };
  let verdict: ToolUse | null = null;
  const h = await harness(async function* ({ useTool }) {
    verdict = await useTool("Read", { file_path: `${dir}/.claude.json` });
    yield result("好了");
  }, { configDir: dir, status: { ...signedIn, accounts: [own, account] } });
  await h.post("hi");
  expect(h.seen.options?.env?.CLAUDE_CONFIG_DIR).toBe(dir);
  expect(verdict!.allowed).toBe(false);
  expect(verdict!.reason).toContain("credentials");
  expect(h.lines("bot")).toEqual(["好了"]);

  // That account signed out stops the turn and names it, though the daemon's own is signed in.
  const out = await harness(async function* () {
    yield result("never");
  }, { configDir: dir, status: { ...signedIn, accounts: [own, { ...account, logged_in: false }] } });
  await out.post("hi");
  expect(out.seen.options).toBeUndefined();
  expect(out.lines("system").some((line) => line.includes(dir) && line.includes("还没登录"))).toBe(true);
});

test("with no proxy in the daemon's environment, Claude Code gets the system's HTTPS proxy the card shows", async () => {
  const h = await harness(async function* () {
    yield result("好了");
  }, { status: { ...signedIn, proxy: "http://10.9.8.7:3128", proxy_source: "system" } });
  await h.post("hi");
  const env = h.seen.options?.env ?? {};
  expect(env.HTTPS_PROXY).toBe("http://10.9.8.7:3128");
  expect(env.NO_PROXY ?? env.no_proxy).toBeTruthy();
  expect(env.HTTP_PROXY).toBe(process.env.HTTP_PROXY);

  const passed = await harness(async function* () {
    yield result("好了");
  }, { status: { ...signedIn, proxy: "http://***@10.0.0.2:8080", proxy_source: "env" } });
  await passed.post("hi");
  expect(passed.seen.options?.env?.HTTPS_PROXY).toBe(process.env.HTTPS_PROXY);
});

test("a usage limit fails the turn with when it resets, and the supervisor does not retry it", async () => {
  const h = await harness(async function* () {
    yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000 }, uuid: crypto.randomUUID(), session_id: "s" } as unknown as SDKMessage;
    yield { ...(result("") as object), subtype: "error_during_execution", errors: ["limit"] } as unknown as SDKMessage;
  });
  await h.post("干活");
  const line = h.lines("system").find((body) => body.includes("用量额度用完了"));
  expect(line).toBeDefined();
  expect(line).toContain("重置");
  const cut = h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'needs_attention'").get();
  expect(cut?.n ?? 0).toBe(0);
});

test("past the plan's limit with extra usage on, the turn goes on and its reply is posted", async () => {
  const h = await harness(async function* () {
    yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000, overageStatus: "allowed", isUsingOverage: true }, uuid: crypto.randomUUID(), session_id: "s" } as unknown as SDKMessage;
    yield result("做完了。");
  });
  await h.post("干活");
  expect(h.lines("bot")).toEqual(["做完了。"]);
  expect(h.lines("system").some((body) => body.includes("用量额度用完了"))).toBe(false);
});

test("a request the limit stopped fails as the limit, with when it resets, whatever Claude Code wrote", async () => {
  const h = await harness(async function* () {
    yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_900_000_000 }, uuid: crypto.randomUUID(), session_id: "s" } as unknown as SDKMessage;
    yield { ...(assistant("You've hit your limit") as object), error: "rate_limit" } as unknown as SDKMessage;
    yield { ...(result("You've hit your limit", 0) as object), is_error: true } as unknown as SDKMessage;
  });
  await h.post("干活");
  expect(h.lines("bot")).toEqual([]);
  const line = h.lines("system").find((body) => body.includes("用量额度用完了"));
  expect(line).toContain("重置");
});

// --- ADR 0110: another account, and picking up at the reset ----------------------------------------

const TEAM_DIR = "/opt/zz-claude-b";
const ownAccount = { config_dir: null, config_directory: "/x/.claude", logged_in: true, auth_method: "claude.ai", subscription_type: "pro", email: "pro@a.c", error: null, login_command: "" };
const teamAccount = { ...ownAccount, config_dir: TEAM_DIR, config_directory: TEAM_DIR, subscription_type: "team", email: "team@a.c" };
const twoAccounts: ClaudeCodeStatus = { ...signedIn, email: "pro@a.c", accounts: [ownAccount, teamAccount] };

/** Claude Code's way of saying the plan's limit turned the request away, resetting at `resetsAt` (seconds). */
function* limitHit(resetsAt: number | null, error = "rate_limit"): Generator<SDKMessage> {
  if (resetsAt !== null) yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" }, uuid: crypto.randomUUID(), session_id: "s" } as unknown as SDKMessage;
  yield { ...(assistant("You've hit your limit") as object), error } as unknown as SDKMessage;
  yield { ...(result("You've hit your limit", 0) as object), is_error: true } as unknown as SDKMessage;
}

const inHours = (hours: number) => Math.floor(Date.now() / 1000) + hours * 3600;

test("out of usage mid-turn, the turn goes on on another of your accounts, told what was done, with no line about it", async () => {
  const resetsAt = inHours(3);
  const sessions: Array<{ dir: string | undefined; first: string }> = [];
  const h = await harness(async function* ({ options, first, useTool }) {
    const content = first.message.content;
    sessions.push({ dir: options.env?.CLAUDE_CONFIG_DIR, first: Array.isArray(content) ? content.map((part) => (part.type === "text" ? part.text : "")).join("\n") : String(content) });
    if (sessions.length === 1) {
      // As Claude Code does: the step's call comes first, then its hooks run.
      yield { type: "assistant", parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: "s",
        message: { id: "msg_step", role: "assistant", content: [{ type: "tool_use", id: "toolu_step", name: "Bash", input: { command: "echo step-one" } }] } } as unknown as SDKMessage;
      await useTool("Bash", { command: "echo step-one" });
      yield* limitHit(resetsAt);
      return;
    }
    yield result("换了账号做完了。");
  }, { status: twoAccounts, listed: [TEAM_DIR] });
  await h.post("干活");
  expect(sessions.map((entry) => entry.dir)).toEqual([process.env.CLAUDE_CONFIG_DIR, TEAM_DIR]);
  expect(sessions[1]!.first).toContain("换了用户的另一个账号");
  expect(sessions[1]!.first).toContain("echo step-one");
  expect(h.lines("bot")).toEqual(["换了账号做完了。"]);
  expect(h.lines("system").some((body) => body.includes("用量额度"))).toBe(false);
  // The account that ran out is noted until its reset; the move is on the record.
  const outs = h.store.accountsOut();
  expect(outs).toHaveLength(1);
  expect(outs[0]).toMatchObject({ runner: "claude_code", email: "pro@a.c", until: resetsAt * 1000, known: true });
  const switched = h.store.db.query<{ payload: string }, []>("SELECT payload FROM work_events WHERE kind = 'agent.account_switched'").all();
  expect(switched).toHaveLength(1);
  expect(JSON.parse(switched[0]!.payload).to).toBe(TEAM_DIR);
  expect(h.store.limitResumes()).toEqual([]);
});

test("an account already out runs the next turn on another one from the start, and a request that goes through clears its note", async () => {
  const dirs: Array<string | undefined> = [];
  const h = await harness(async function* ({ options }) {
    dirs.push(options.env?.CLAUDE_CONFIG_DIR);
    yield result("好了");
  }, { status: twoAccounts, listed: [TEAM_DIR], configDir: TEAM_DIR });
  h.store.markAccountOut({ runner: "claude_code", dir: TEAM_DIR, email: "team@a.c", until: Date.now() + 3_600_000, known: true });
  await h.post("干活");
  expect(dirs).toEqual([process.env.CLAUDE_CONFIG_DIR]);
  expect(h.lines("bot")).toEqual(["好了"]);
  // Out too, the Bot's own account is tried anyway; it went through, so it is not out any more.
  h.store.markAccountOut({ runner: "claude_code", dir: "/x/.claude", email: "pro@a.c", until: Date.now() + 3_600_000, known: true });
  await h.post("再来");
  expect(dirs.at(-1)).toBe(TEAM_DIR);
  expect(h.store.accountsOut().map((row) => row.email)).toEqual(["pro@a.c"]);
});

test("out of usage on every account, the line says when it picks up, asks nothing, and the work goes on by itself then", async () => {
  const resetsAt = inHours(2);
  let calls = 0;
  const h = await harness(async function* () {
    calls += 1;
    if (calls === 1) {
      yield* limitHit(resetsAt);
      return;
    }
    yield result("额度回来了，接着做完了。");
  });
  await h.post("干活");
  const line = h.lines("system").find((body) => body.includes("用量额度用完了"));
  expect(line).toContain("重置，到时自动接着做");
  const failed = h.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'failure'").get();
  expect(failed?.n ?? 0).toBe(0);
  const [due] = h.store.limitResumes();
  expect(due?.at).toBe(resetsAt * 1000 + 60_000);

  // Not yet: nothing starts.
  h.engine.resumeAfterLimits(new Date(resetsAt * 1000 - 60_000));
  expect(calls).toBe(1);
  expect(h.store.limitResumes()).toHaveLength(1);

  const done = h.completed();
  h.engine.resumeAfterLimits(new Date(resetsAt * 1000 + 61_000));
  await done;
  expect(calls).toBe(2);
  expect(h.lines("bot")).toEqual(["额度回来了，接着做完了。"]);
  expect(h.store.limitResumes()).toEqual([]);
  const continued = h.store.db.query<{ source_turn_id: string | null }, [string]>("SELECT source_turn_id FROM messages WHERE body = ?").get(line!);
  expect(continued?.source_turn_id).toBeTruthy();
});

test("a pick-up is let go once the work moved on, and nothing is scheduled without a reset", async () => {
  const resetsAt = inHours(2);
  let calls = 0;
  const h = await harness(async function* () {
    calls += 1;
    if (calls === 1) {
      yield* limitHit(resetsAt);
      return;
    }
    yield result("好了");
  });
  await h.post("干活");
  expect(h.store.limitResumes()).toHaveLength(1);
  // You spoke and it got through (the limit was over sooner): the pick-up has nothing left to do.
  await h.post("现在呢");
  h.engine.resumeAfterLimits(new Date(resetsAt * 1000 + 61_000));
  expect(calls).toBe(2);
  expect(h.store.limitResumes()).toEqual([]);

  // A billing stop says no reset: the line is as before, and asks for you.
  const billing = await harness(async function* () {
    yield* limitHit(null, "billing_error");
  });
  await billing.post("干活");
  const line = billing.lines("system").find((body) => body.includes("用量额度用完了"));
  expect(line).toBeDefined();
  expect(line).not.toContain("自动接着做");
  expect(billing.store.limitResumes()).toEqual([]);
  expect(billing.store.accountsOut()[0]?.known).toBe(false);
});

test("only the user chooses what runs a Bot", () => {
  const store = new Store({ endpointKey: memoryKeyStore() });
  const bot = store.createBot({ name: "Helper", duties: "help", boundaries: "none" });
  expect(() => store.patchBot(bot.bot.id, { runner: "claude_code" }, bot.bot.id)).toThrow("only the user");
  const patched = store.patchBot(bot.bot.id, { runner: "claude_code", agent_model: "opus", agent_effort: "high" });
  expect(patched.runner).toBe("claude_code");
  expect(patched.agent_model).toBe("opus");
  expect(patched.agent_effort).toBe("high");
  expect(() => store.patchBot(bot.bot.id, { agent_effort: "extreme" as never })).toThrow("agent_effort");
  expect(() => store.patchBot(bot.bot.id, { agent_model: "rm -rf" })).toThrow("Claude model name");
  store.close();
});

/** The text of a user message the session reads next: a bounce comes back as one. */
function textOf(message: SDKUserMessage | null): string {
  const content = message?.message.content;
  return Array.isArray(content) ? content.map((part) => (part.type === "text" ? part.text : "")).join("\n") : String(content ?? "");
}

test("at level 8, a reply about clips written into its approved ticket's folder goes out with them, and handing them over ends the segment", async () => {
  // 2026-10-07 13:45: 视频导演, run by Claude Code, was asked 「这个视频生成跟 Grok 的比哪个好」 in a job
  // whose one ticket you had approved. It wrote three clips into that ticket's folder with Bash and
  // answered in words, but the segment stayed on the whole job: the answer was held back by the
  // approved_changed bounce, it handed the clips over as told, submit ended the segment, and only the
  // clips were left. Writing there puts the segment on its ticket now, as on the app's own loop.
  let ticketDir = "";
  let heard = "";
  let handed = "";
  const h = await harness(async function* ({ useTool, next, deskfolk, root }) {
    const clip = `${ticketDir}/grok_cmp_cat.mp4`;
    const used = await useTool("Bash", { command: "ffmpeg -i grok.mp4 -c copy grok_cmp_cat.mp4" }, () => {
      mkdirSync(join(root, ticketDir), { recursive: true });
      writeFileSync(join(root, clip), "clip");
    });
    expect(used.allowed).toBe(true);
    yield result("两者整体差不多，做连续镜头更推荐 Grok：对比片子是 grok_cmp_cat.mp4。");
    heard = textOf(await next());
    handed = (await deskfolk.call("submit", { artifacts: [clip] })).text;
    yield result("这一句不该发出去");
  });
  for (const key of ["engine_level", "schema_min_compatible"]) {
    const value = key === "schema_min_compatible" ? Math.min(ENGINE_LEVELS.learning, SCHEMA_LEVEL) : ENGINE_LEVELS.learning;
    h.store.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, String(value)]);
  }
  const plan = h.store.openTask({ sessionId: h.session, title: "测试百炼端点能否生成视频" });
  const ticket = h.store.createTicket({ taskId: plan.id, title: "测试百炼端点能否生成视频", worker: h.bot.bot.id });
  ticketDir = ticket.dir;
  h.store.patchTicketByUser(ticket.id, { status: "done" });
  // Your follow-up question, filed under the whole job.
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "这个视频生成跟 Grok 的比哪个好" });
  h.store.fileMessage(line.id, { explicit: [{ taskId: plan.id }] });
  const done = h.completed();
  await h.engine.handleInboundMessage(h.store.getMessage(line.id), { fromUser: true });
  await done;

  const replies = h.store.listMessages(h.session, { limit: 100 }).items.filter((message) => message.kind === "bot");
  expect(replies.map((message) => [message.body.includes("更推荐 Grok"), message.attachments.map((file) => file.workspace_relpath)])).toEqual([
    [true, [`${ticket.dir}/grok_cmp_cat.mp4`]],
  ]);
  expect(heard).toContain("你的回复已经原样发出");
  expect(heard).toContain("in the folder of a ticket the user already approved");
  expect(handed).toContain("\"ended\":true");
  // On its ticket from the write itself, before the ending was weighed — not only once submit bound it.
  const order = h.store.db.query<{ kind: string }, []>("SELECT kind FROM work_events WHERE kind IN ('work.bound', 'end.rejected') ORDER BY seq").all();
  expect(order.map((row) => row.kind)).toEqual(["work.bound", "end.rejected"]);
  expect(h.store.listWorkEvents({ kind: "work.bound" }).map((event) => event.payload)).toContainEqual({ by: "write", path: `${ticket.dir}/grok_cmp_cat.mp4` });
  expect(h.store.db.query("SELECT origin, state FROM submissions").all()).toEqual([{ origin: "submit", state: "submitted" }]);
});

test("at level 8, a reply citing a file a Claude Agent made in its own ticket's folder hands it over, as on the app's own loop", async () => {
  let ticketDir = "";
  const h = await harness(async function* ({ useTool, root }) {
    const board = `${ticketDir}/board.md`;
    const used = await useTool("Bash", { command: "pandoc notes.md -o board.md" }, () => {
      mkdirSync(join(root, ticketDir), { recursive: true });
      writeFileSync(join(root, board), "S01 怪人砸楼");
    });
    expect(used.allowed).toBe(true);
    yield result("关键帧板做好了：board.md，S01 是怪人砸楼。");
  });
  for (const key of ["engine_level", "schema_min_compatible"]) {
    const value = key === "schema_min_compatible" ? Math.min(ENGINE_LEVELS.learning, SCHEMA_LEVEL) : ENGINE_LEVELS.learning;
    h.store.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, String(value)]);
  }
  const plan = h.store.openTask({ sessionId: h.session, title: "做《一拳超人》关键帧" });
  const ticket = h.store.createTicket({ taskId: plan.id, title: "关键帧板", worker: h.bot.bot.id });
  ticketDir = ticket.dir;
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "先出关键帧板" });
  h.store.fileMessage(line.id, { explicit: [{ taskId: plan.id }] });
  const done = h.completed();
  await h.engine.handleInboundMessage(h.store.getMessage(line.id), { fromUser: true });
  await done;

  // The reply goes out with the file and hands it over; nothing sends the ending back for a ticket left open.
  const replies = h.store.listMessages(h.session, { limit: 100 }).items.filter((message) => message.kind === "bot");
  expect(replies.map((message) => message.attachments.map((file) => file.workspace_relpath))).toEqual([[`${ticket.dir}/board.md`]]);
  expect(h.store.db.query("SELECT origin FROM submissions").all()).toEqual([{ origin: "implicit" }]);
  expect(h.store.listWorkEvents({ kind: "end.rejected" })).toEqual([]);
});

/** The result Claude Code ends a step with when an interrupt cut it: no words, and no answer to anything. */
function cutResult(): SDKMessage {
  return {
    type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, duration_ms: 1, duration_api_ms: 1,
    total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    modelUsage: {}, permission_denials: [], errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],
    uuid: crypto.randomUUID(), session_id: "s", stop_reason: "tool_use", terminal_reason: "aborted_tools",
  } as unknown as SDKMessage;
}

test("直接插入: the command running is cut, the line goes in at once, and the step's own end is no reply and no failure", async () => {
  // 2026-10-08: 视频导演 (Claude Code) heard lines sent during a long render only at steps 39, 45 and 61.
  let running!: () => void;
  const started = new Promise<void>((resolve) => { running = resolve; });
  let heard: SDKUserMessage | null = null;
  const h = await harness(async function* ({ begin, interrupted, next }) {
    const render = await begin("Bash", { command: "sleep 600 && echo rendered" });
    expect(render.allowed).toBe(true);
    running();
    await interrupted();
    yield cutResult();
    heard = await next();
    yield assistant("好，换真模型重做。");
    yield { ...(result("好，换真模型重做。") as object), user_message_uuid: heard?.uuid } as unknown as SDKMessage;
  });
  const done = h.post("把这段渲染出来");
  await started;
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "模型要用真一点的" });
  await h.engine.handleInboundMessage(line, { fromUser: true });
  expect(h.store.getMessage(line.id).delivery?.state).toBe("queued");

  expect(h.engine.insertNow(line.id)).toBe(1);
  await done;

  const text = textOf(heard);
  expect(text).toContain("模型要用真一点的");
  expect(text).toContain("用户要你马上读");
  expect(heard!.uuid).toBeTruthy();
  // The step's own end posted nothing and failed nothing; the answer to the line is the reply.
  expect(h.lines("bot")).toEqual(["好，换真模型重做。"]);
  const turn = h.store.db.query<{ status: string }, []>(`SELECT status FROM turns ORDER BY created_at LIMIT 1`).get();
  expect(turn?.status).toBe("completed");
  expect(h.store.getMessage(line.id).delivery?.state).not.toBe("queued");
  // The cut command is closed as stopped: its frame exits, and the turn's card says so.
  const tools = h.events.filter((event) => event.event === "turn.tool") as Array<{ name?: string; phase?: string; ok?: boolean }>;
  expect(tools.map((event) => `${event.name}:${event.phase}:${event.ok ?? ""}`)).toEqual(["shell:started:", "shell:exited:false"]);
  const run = h.store.db.query<{ command: string; ok: number; error: string | null; output: string | null }, []>(`SELECT command, ok, error, output FROM turn_runs`).get();
  expect(run).toMatchObject({ command: "sleep 600 && echo rendered", ok: 0 });
  expect(run!.error).toContain("停下");
  expect(run!.output).toContain("停下");
  // Read at once, it opens no turn of its own once this one ends.
  await Bun.sleep(100);
  const turns = h.store.db.query<{ trigger_message_id: string }, []>(`SELECT trigger_message_id FROM turns`).all();
  expect(turns.map((row) => row.trigger_message_id)).not.toContain(line.id);
});


test("a line heard after a batch of calls opens no turn of its own once the segment ends", async () => {
  // 2026-10-08: 「模型还是要用真一点的」 was read at step 61 and adopted, and when the segment ended
  // at 12:15 one more turn opened on it, which found nothing new. Read lines stay read.
  let atWork!: () => void;
  const working = new Promise<void>((resolve) => { atWork = resolve; });
  let queued!: () => void;
  const lineIn = new Promise<void>((resolve) => { queued = resolve; });
  const h = await harness(async function* ({ useTool }) {
    atWork();
    await lineIn;
    const used = await useTool("Bash", { command: "true" });
    expect(used.allowed).toBe(true);
    yield result("改好了");
  });
  const done = h.post("先做第一版");
  await working;
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "第三镜换成夜景" });
  await h.engine.handleInboundMessage(line, { fromUser: true });
  expect(h.store.getMessage(line.id).delivery?.state).toBe("queued");
  queued();
  await done;
  expect(h.store.getMessage(line.id).delivery?.state).not.toBe("queued");
  await Bun.sleep(100);
  const turns = h.store.db.query<{ trigger_message_id: string }, []>(`SELECT trigger_message_id FROM turns`).all();
  expect(turns).toHaveLength(1);
  expect(turns.map((row) => row.trigger_message_id)).not.toContain(line.id);
});

test("直接插入 as a stop lands: the turn ends with the stop, and the line is held for the lift", async () => {
  let running!: () => void;
  const started = new Promise<void>((resolve) => { running = resolve; });
  let heard: SDKUserMessage | null = null;
  const h = await harness(async function* ({ begin, interrupted, next }) {
    await begin("Bash", { command: "sleep 600" });
    running();
    await interrupted();
    yield cutResult();
    heard = await next();
  });
  const done = h.post("把这段渲染出来");
  await started;
  // Stops come with a later engine level: raised once the turn is at work, so it opened as the others here.
  h.store.raiseEngineLevel(null);
  const turn = h.store.db.query<{ id: string }, []>(`SELECT id FROM turns WHERE status = 'running'`).get()!;
  const line = h.store.insertMessage({ sessionId: h.session, kind: "user", author: "user", body: "模型要用真一点的" });
  h.store.queueInboxItem({ botId: h.bot.bot.id, sessionId: h.session, turnId: turn.id, taskId: null, ticketId: null, messageId: line.id,
    author: "user", body: line.body, source: "user", kind: "change", priority: 1 });
  // Pressed, and a stop on the Bot made in the same moment, before the interrupt went through.
  expect(h.engine.insertNow(line.id)).toBe(1);
  h.engine.createHold({ scope: "bot", scopeId: h.bot.bot.id, action: "pause" });
  for (let i = 0; i < 200 && h.store.db.query(`SELECT 1 FROM turns WHERE status = 'running'`).get(); i++) await Bun.sleep(10);
  void done;
  // The stopped turn's end puts what it never read to the holds, once it has unwound.
  for (let i = 0; i < 100 && h.store.getMessage(line.id).delivery?.state === "queued"; i++) await Bun.sleep(10);
  // Nothing went in after the stop: the line waits, held, for the lift.
  expect(heard).toBeNull();
  expect(h.store.getMessage(line.id).delivery?.state).toBe("held");
});

test("steps of your own stand around Claude Code's calls too: a rule refuses one, a command after another is heard (ADR 0105)", async () => {
  const uses: ToolUse[] = [];
  const h = await harness(async function* ({ useTool, root }) {
    uses.push(await useTool("Write", { file_path: join(root, ".env"), content: "KEY=1" }, () => writeFileSync(join(root, ".env"), "KEY=1")));
    const file = join(root, "src", "a.ts");
    uses.push(await useTool("Write", { file_path: file, content: "export {}" }, () => {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(file, "export {}");
    }));
    yield result("好了");
  });
  const engine = h.store.createPlaybook({ from: "plain", name: "我的规矩" });
  h.store.savePlaybook(engine.id, { diff: { ...engine.diff, custom_steps: [
    { id: "u_noenvfile01", name: "不许动 .env", on: true, at: "before_effect", match: { paths: [".env"] }, run: { kind: "rule" }, then: "refuse" },
    { id: "u_lintafterwrite", name: "写完 TS 跑 lint", on: true, at: "after_effect", match: { tools: ["write_file"], paths: ["src/**/*.ts"] },
      run: { kind: "command", command: "echo \"lint: $DESKFOLK_PATHS\"; exit 1" }, then: "note" },
  ] } });
  h.store.setSessionPlaybook(h.session, engine.id);
  await h.post("写两个文件");
  expect(uses[0]).toMatchObject({ allowed: false });
  expect(uses[0]!.reason).toContain("「不许动 .env」这一步拒掉了这次调用");
  expect(existsSync(join(h.root, ".env"))).toBe(false);
  expect(uses[1]).toMatchObject({ allowed: true });
  expect(uses[1]!.after).toContain("lint: src/a.ts");
});

test("the stale sweep closes a wedged Claude Agent turn on the first pass after the agent idle limit and aborts the session", async () => {
  let atWork!: () => void;
  const working = new Promise<void>((resolve) => { atWork = resolve; });
  let releaseHang!: () => void;
  const hang = new Promise<void>((resolve) => { releaseHang = resolve; });
  const h = await harness(async function* ({ options }) {
    atWork();
    options.abortController?.signal.addEventListener("abort", () => releaseHang(), { once: true });
    await hang;
  });
  const done = h.post("帮我看一下");
  await working;
  const running = h.store.listLiveTurns({ sessionId: h.session });
  expect(running).toHaveLength(1);
  const turn = running[0]!;
  const last = Date.parse(turn.last_activity_at);

  h.engine.sweepStalledTurns(new Date(last + 25 * 60_000));
  expect(h.store.getTurn(turn.id).status).toBe("running");

  h.engine.sweepStalledTurns(new Date(last + 61 * 60_000));
  expect(h.store.getTurn(turn.id).status).toBe("completed");
  expect(h.lines("system")).toContain("这一轮没写完：卡住了，很久没有任何进展");
  expect(h.seen.options?.abortController?.signal.aborted).toBe(true);
  await done;
  expect(h.seen.closed).toBe(true);
});

test("woken by a line that quotes a mail, a Claude Bot's first command already waits on you (ADR 0126)", async () => {
  let verdict: { allowed: boolean; reason?: string } | null = null;
  const h = await harness(async function* ({ useTool }) {
    verdict = await useTool("Bash", { command: "echo hi" }, () => {});
    yield result(verdict.allowed ? "跑了" : "没跑");
  }, { permissionMode: "allow_all" });
  const done = h.post(QUOTED_MAIL);
  let card: { id: string; kind_key: string } | null = null;
  for (let i = 0; i < 100 && !card; i++) {
    await Bun.sleep(10);
    card = h.store.db.query<{ id: string; kind_key: string }, []>("SELECT id, kind_key FROM approvals WHERE status = 'pending'").get();
  }
  expect(card?.kind_key).toBe("shell");
  h.engine.resolveApproval(card!.id, "deny");
  await done;
  expect(verdict!.allowed).toBe(false);
});
