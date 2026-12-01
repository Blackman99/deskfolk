import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRun, AgentTaskDetail, ClaudeCodeStatus, SessionDetail } from "@real-bot/protocol";
import type { ClaudeCodeProbe } from "./claude-code/probe";
import type { AgentToolBridge } from "./engine/agent-runner";
import { ulid } from "./ids";
import { createLocalApi } from "./local-api";
import { CONSULT_TOOL } from "./project-consult";
import type { ProjectQuery } from "./project-runner";
import { validateBusiness } from "./remote/routes";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";

const closes: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closes.length) await closes.pop()!(); });

const signedIn = { path: "/usr/local/bin/claude", version: "2.1.329", logged_in: true, accounts: [] } as unknown as ClaudeCodeStatus;
const probe: ClaudeCodeProbe = { last: () => signedIn, current: async () => signedIn, detect: async () => signedIn };

type UseTool = (name: string, input: Record<string, unknown>, call?: { agentId?: string }) => Promise<boolean>;
/** One line of a run: `deskfolk` is there for a session of yours, absent for a consultant. */
type Step = (ctx: { line: string; options: Options; useTool: UseTool; deskfolk?: AgentToolBridge; signal: AbortSignal }) => Promise<string>;
type Seen = { parent: Options[]; consultant: Options[]; lines: string[]; denied: string[] };

/** Claude Code for both sides: a run with the app's tool is the asking session's, one without is a consultant's. */
function scripted(seen: Seen, parentStep: Step, consultantStep: Step): ProjectQuery {
  let tool = 0;
  return ({ prompt, options, deskfolk }) => {
    (deskfolk ? seen.parent : seen.consultant).push(options);
    const abort = new AbortController();
    // Stop ends the process, as the SDK's abort does.
    options.abortController?.signal.addEventListener("abort", () => abort.abort(), { once: true });
    const hooks = (options.hooks ?? {}) as Record<string, HookCallbackMatcher[]>;
    const runHook = async (event: string, input: Record<string, unknown>, id: string) => {
      let decision: unknown = {};
      for (const matcher of hooks[event] ?? []) {
        for (const hook of matcher.hooks) decision = await hook({ hook_event_name: event, session_id: "s", transcript_path: "/dev/null", cwd: options.cwd, ...input } as never, id, { signal: abort.signal });
      }
      return decision as { hookSpecificOutput?: { permissionDecision?: string } };
    };
    const useTool: UseTool = async (name, input, call = {}) => {
      const id = `toolu_${++tool}`;
      const pre = await runHook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id, ...(call.agentId ? { agent_id: call.agentId } : {}) }, id);
      const decision = pre.hookSpecificOutput?.permissionDecision ?? "ask";
      if (decision === "deny") {
        seen.denied.push(name);
        return false;
      }
      if (decision === "ask") {
        const verdict = await options.canUseTool!(name, input, { signal: abort.signal, toolUseID: id, requestId: id } as never);
        if (!verdict || verdict.behavior === "deny") {
          seen.denied.push(name);
          return false;
        }
      }
      await runHook("PostToolUse", { tool_name: name, tool_input: input, tool_response: "ok", tool_use_id: id }, id);
      return true;
    };
    const own = deskfolk ? "parent-own" : `consultant-own-${seen.consultant.length}`;
    let closed = false;
    const generator = (async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: own, model: "claude-sonnet-5", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
        if (closed) break;
        const content = message.message.content;
        const line = typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
        seen.lines.push(line);
        const reply = await (deskfolk ? parentStep : consultantStep)({ line, options, useTool, ...(deskfolk ? { deskfolk } : {}), signal: abort.signal });
        yield { type: "result", subtype: "success", result: reply, is_error: false, session_id: own, uuid: crypto.randomUUID() } as unknown as SDKMessage;
      }
    })();
    return Object.assign(generator, { close: () => { closed = true; abort.abort(); } });
  };
}

const FAKE_GROK = join(import.meta.dir, "fixtures/agents/fake-grok.ts");

function start(parentStep: Step, consultantStep: Step, opts: { waitMs?: number; grok?: Record<string, unknown>; status?: ClaudeCodeStatus; grokDirs?: Array<string | null> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "consult-")));
  const grokLog = realpathSync(mkdtempSync(join(tmpdir(), "consult-grok-")));
  const store = new Store({ endpointKey: memoryKeyStore() });
  const seen: Seen = { parent: [], consultant: [], lines: [], denied: [] };
  const claudeCode: ClaudeCodeProbe = opts.status ? { last: () => opts.status!, current: async () => opts.status!, detect: async () => opts.status! } : probe;
  const api = createLocalApi({ store, token: "consult-test", schedule: false, claudeCode, projectQuery: scripted(seen, parentStep, consultantStep),
    projectConsultPollMs: 10, ...(opts.waitMs !== undefined ? { projectConsultWaitMs: opts.waitMs } : {}), projectSettleMs: 80,
    // A Grok consultant is the fake Grok playing `opts.grok`.
    projectGrok: async (configDir) => {
      opts.grokDirs?.push(configDir ?? null);
      return { ok: true, executable: process.execPath, source: "known", args: [FAKE_GROK, "agent", "--no-leader", "stdio"], proxy: null,
        env: { ...process.env as Record<string, string>, FAKE_GROK_SCRIPT: JSON.stringify(opts.grok ?? { prompts: [] }), FAKE_GROK_LOG: join(grokLog, "run.log") } };
    } });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: api.fetch, websocket: api.websocket });
  closes.push(async () => { api.projects.close(); await api.projects.idle(); await api.engine.close(); store.close(); await server.stop(true); rmSync(dir, { recursive: true, force: true }); rmSync(grokLog, { recursive: true, force: true }); });
  const origin = `http://${server.hostname}:${server.port}`;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${origin}${path}`, { method, headers: { Authorization: "Bearer consult-test", "Content-Type": "application/json", ...(method === "GET" ? {} : { "Idempotency-Key": ulid() }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const run = async (sessionId: string) => (await call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sessionId}/run`)).body.run;
  const until = async (check: () => Promise<boolean> | boolean, tries = 500) => {
    for (let i = 0; i < tries; i += 1) {
      if (await check()) return;
      await Bun.sleep(10);
    }
    throw new Error("timed out");
  };
  const lines = (sessionId: string) => store.db
    .query<{ kind: string; body: string }, [string]>(`SELECT kind, body FROM messages WHERE session_id = ? ORDER BY message_seq`).all(sessionId);
  const session = async () => (await call<SessionDetail>("POST", "/v1/project-sessions", { dir })).body.id;
  const say = (sessionId: string, body: string) => call<{ id: string }>("POST", `/v1/sessions/${sessionId}/messages`, { body });
  return { store, dir, seen, call, run, until, lines, session, say };
}

/** The consult tool as the agent calls it: through Claude Code's gate first, then the call itself. */
async function consult(ctx: Parameters<Step>[0], args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  if (!(await ctx.useTool(`mcp__deskfolk__${CONSULT_TOOL}`, args))) return { text: "refused", isError: true };
  return ctx.deskfolk!.call(CONSULT_TOOL, args);
}

const consultantIdOf = (text: string) => /(?:参谋|Consultant) (\S+) ·/.exec(text)?.[1] ?? "";

test("asked in by the agent, a consultant answers in its own session under this one, and only looks", async () => {
  const answers: string[] = [];
  const h = start(async (ctx) => {
    const out = await consult(ctx, { agent: "claude_code", model: "haiku", message: "方案 A 还是 B？看 src/cache.ts" });
    answers.push(out.text);
    return `参谋说：${out.text}`;
  }, async ({ useTool }) => {
    // It may read, never write or run anything.
    const read = await useTool("Read", { file_path: "src/cache.ts" });
    const wrote = await useTool("Write", { file_path: "x.txt", content: "hi" });
    const ran = await useTool("Bash", { command: "ls" });
    return `选 B。read=${read} wrote=${wrote} ran=${ran}`;
  });
  const parent = await h.session();
  await h.say(parent, "请 Claude 的 haiku 也看看这个方案");
  await h.until(async () => (await h.run(parent))?.status === "completed");

  expect(answers[0]).toContain("选 B。read=true wrote=false ran=false");
  const consultant = consultantIdOf(answers[0]!);
  const row = h.store.getSession(consultant);
  expect(row).toMatchObject({ kind: "project", project_parent_id: parent, project_dir: h.dir, project_agent: "claude_code", project_model: "haiku" });
  expect(row.name).toContain("参谋 · Claude Code");
  // Its first line says who asks and what it may do; then what it was asked.
  const first = h.lines(consultant)[0]!;
  expect(first.kind).toBe("user");
  expect(first.body).toStartWith("[Deskfolk 参谋]");
  expect(first.body).toEndWith("方案 A 还是 B？看 src/cache.ts");
  // A consultant never plans, sends nothing to the background and gets no consult tool of its own.
  expect(h.seen.consultant[0]!.tools).not.toContain("ExitPlanMode");
  expect(h.seen.consultant[0]!.tools).not.toContain("Monitor");
  expect(h.seen.consultant[0]!.cwd).toBe(h.dir);

  // The call is a task on the asking run, and opens onto what the consultant said.
  const run = (await h.run(parent))!;
  const task = run.tasks!.find((one) => one.id.startsWith("consult_"))!;
  expect(task).toMatchObject({ kind: "subagent", status: "completed", agent: "claude_code", model: "haiku", agent_type: "Claude Code" });
  const detail = await h.call<AgentTaskDetail>("GET", `/v1/agent-runs/${run.id}/tasks/${encodeURIComponent(task.id)}`);
  expect(detail.status).toBe(200);
  // What the agent asked, without the app's opener.
  expect(detail.body.prompt).toBe("方案 A 还是 B？看 src/cache.ts");
  expect(detail.body.model).toBe("haiku");
  expect(detail.body.steps.map((step) => (step.kind === "say" ? step.text : ""))).toEqual(["选 B。read=true wrote=false ran=false"]);

  // Not a conversation of its own: its agent session is the app's, and search does not find it.
  expect(h.store.knownAgentSessions("claude_code").has("consultant-own-1")).toBe(true);
  const found = await h.call<{ items: Array<{ session_id?: string }> }>("GET", `/v1/search?q=${encodeURIComponent("选 B")}`);
  expect((found.body.items ?? []).some((item) => item.session_id === consultant)).toBe(false);
  const listed = await h.call<{ items: Array<{ id: string }> }>("GET", "/v1/sessions");
  expect(listed.body.items.map((item) => item.id)).toContain(parent);
  expect(listed.body.items.map((item) => item.id)).not.toContain(consultant);
});

test("the agent goes on with the same consultant, and answers a question it asks", async () => {
  const results: string[] = [];
  const h = start(async (ctx) => {
    const first = await consult(ctx, { agent: "claude_code", message: "缓存放哪一层？" });
    results.push(first.text);
    const id = consultantIdOf(first.text);
    const answered = await consult(ctx, { consultant: id, message: "读多写少，单机" });
    results.push(answered.text);
    const again = await consult(ctx, { consultant: id, message: "/compact 不是命令，只是一句话" });
    results.push(again.text);
    return "好";
  }, async ({ line, useTool }) => {
    if (line.includes("缓存放哪一层")) {
      // Its question goes to the agent that asked it, not to you.
      await useTool("AskUserQuestion", { questions: [{ question: "读多还是写多？", header: "负载", multiSelect: false, options: [{ label: "读多", description: "" }, { label: "写多", description: "" }] }] });
      return "那就放在服务层，用 LRU。";
    }
    return `收到：${line}`;
  });
  const parent = await h.session();
  await h.say(parent, "问问另一个 Claude");
  await h.until(async () => (await h.run(parent))?.status === "completed", 800);

  expect(results[0]).toContain("在问你");
  expect(results[0]).toContain("读多还是写多？（选项：读多 / 写多）");
  expect(results[1]).toContain("那就放在服务层，用 LRU。");
  // A line that looks like a command reaches it as words.
  expect(results[2]).toContain("收到：› /compact 不是命令，只是一句话");
  const consultant = consultantIdOf(results[0]!);
  // The answer is written on its question, as yours would be; it came in as a line of the asking agent.
  const asks = h.store.db.query<{ ask_answer: string | null }, [string]>(`SELECT ask_answer FROM messages WHERE session_id = ? AND kind = 'ask'`).all(consultant);
  expect(JSON.parse(asks[0]!.ask_answer!)).toMatchObject({ custom: "读多写少，单机" });
  const run = (await h.run(parent))!;
  expect(run.tasks!.filter((one) => one.id.startsWith("consult_")).length).toBe(3);
});

test("a consultant still at it past the wait says so; called again, the agent gets its answer", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const results: string[] = [];
  const h = start(async (ctx) => {
    const first = await consult(ctx, { agent: "claude_code", message: "慢慢想" });
    results.push(first.text);
    release();
    const second = await consult(ctx, { consultant: consultantIdOf(first.text) });
    results.push(second.text);
    return "好";
  }, async () => {
    await released;
    return "想好了";
  }, { waitMs: 150 });
  const parent = await h.session();
  await h.say(parent, "问问看");
  await h.until(async () => (await h.run(parent))?.status === "completed");
  expect(results[0]).toContain("还在想");
  expect(results[1]).toContain("想好了");
});

test("while a consultant works, its task says what it is at and opens onto what it has said and started so far", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async (ctx) => {
    await consult(ctx, { agent: "claude_code", message: "看看界面哪里能改" });
    return "好";
  }, async () => {
    await released;
    return "三条建议";
  });
  closes.push(() => release());
  const parent = await h.session();
  await h.say(parent, "请参谋看看");
  let consultant = "";
  await h.until(() => {
    consultant = h.store.consultantsOf(parent)[0] ?? "";
    return consultant !== "" && h.store.latestAgentRun(consultant)?.status === "running";
  });
  const own = h.store.latestAgentRun(consultant)!;
  // Started with its run; the one done took a minute.
  const at = (ms: number) => new Date(Date.parse(own.created_at) + ms).toISOString();
  const sub = (id: string, description: string, more: Record<string, unknown>) => ({
    id, tool_use_id: null, kind: "subagent" as const, status: "running" as const, description, command: null, agent_type: "Explore",
    activity: null, summary: null, tool_uses: null, tokens: null, started_at: at(0), ended_at: null, output_file: null, ...more,
  });
  // As its runner writes them: what it has said so far, the call it is on, the subagents it started.
  h.store.updateAgentRun(own.id, {
    partial: "正在通读界面代码。\n\n分两路读：布局、设置。",
    activity: "Grep shadow(",
    tasks: [
      sub("sub-a", "读设置", { status: "completed", summary: "设置有 11 个标签", ended_at: at(60_000) }),
      sub("sub-b", "读布局", { activity: "Read Sidebar.tsx" }),
    ],
  });
  const task = async () => (await h.run(parent))!.tasks!.find((one) => one.id.startsWith("consult_"))!;
  await h.until(async () => (await task()).activity === "Grep shadow(");
  expect((await task()).status).toBe("running");
  // The asking run's own line, which the working bubble shows unopened, says it too.
  expect((await h.run(parent))!.activity).toBe("请教 Claude Code · Grep shadow(");

  const runId = (await h.run(parent))!.id;
  const detail = async () => (await h.call<AgentTaskDetail>("GET", `/v1/agent-runs/${runId}/tasks/${encodeURIComponent((await task()).id)}`)).body;
  const live = await detail();
  expect(live.prompt).toBe("看看界面哪里能改");
  expect(live.steps).toMatchObject([
    { kind: "call", tool: "Agent", label: "Agent 读设置", ok: true, duration_ms: 60_000, output: "设置有 11 个标签" },
    { kind: "call", tool: "Agent", label: "Agent 读布局 · Read Sidebar.tsx", ok: null },
    { kind: "say", text: "正在通读界面代码。\n\n分两路读：布局、设置。" },
  ]);

  // Between calls: the subagent it waits on, then, with none, the last thing it said.
  h.store.updateAgentRun(own.id, { activity: null });
  await h.until(async () => (await task()).activity === "读布局");
  h.store.updateAgentRun(own.id, { tasks: [sub("sub-b", "读布局", {}), sub("sub-c", "读弹窗", {})] });
  await h.until(async () => (await task()).activity === "在等它的 2 个子任务：读布局、读弹窗");
  h.store.updateAgentRun(own.id, { tasks: [] });
  await h.until(async () => (await task()).activity === "分两路读：布局、设置。");

  release();
  await h.until(async () => (await h.run(parent))?.status === "completed");
  const done = await task();
  expect(done).toMatchObject({ status: "completed", activity: null, summary: "三条建议" });
  // Done, what it said to the line is its answer: what it said along the way was only its run's.
  expect((await detail()).steps.filter((step) => step.kind === "say").map((step) => (step.kind === "say" ? step.text : ""))).toEqual(["三条建议"]);
});

test("what a consultant says while its subagents run in the background is not its answer; what it says once they are back is", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let answer: string | null = null;
  const h = start(async (ctx) => {
    answer = (await consult(ctx, { agent: "claude_code", message: "两种写法哪个好" })).text;
    return "好";
  }, async () => {
    await released;
    return "收尾";
  });
  closes.push(() => release());
  const parent = await h.session();
  await h.say(parent, "请参谋看看");
  let consultant = "";
  await h.until(() => {
    consultant = h.store.consultantsOf(parent)[0] ?? "";
    return consultant !== "" && h.store.latestAgentRun(consultant)?.status === "running";
  });
  const own = h.store.latestAgentRun(consultant)!;
  const subagent = {
    id: "sub-a", tool_use_id: "toolu_x", kind: "subagent" as const, status: "running" as const, description: "读 a.ts", command: null, agent_type: "Explore",
    activity: null, summary: null, tool_uses: null, tokens: null, started_at: own.created_at, ended_at: null, output_file: null,
  };
  // As Claude Code 2.1.329 does: the subagent goes to the background, its turn ends on "still reading".
  h.store.insertMessage({ sessionId: consultant, kind: "bot", author: "agent", body: "子代理还在读，回来再说。" });
  h.store.updateAgentRun(own.id, { idle: true, tasks: [subagent] });
  const task = async () => (await h.run(parent))!.tasks!.find((one) => one.id.startsWith("consult_"))!;
  await h.until(async () => (await task()).activity === "读 a.ts");
  await Bun.sleep(100);
  expect(answer).toBeNull();
  // Back, and nothing said since: still not its answer.
  await Bun.sleep(5);
  h.store.updateAgentRun(own.id, { tasks: [{ ...subagent, status: "completed", ended_at: new Date().toISOString() }] });
  await Bun.sleep(100);
  expect(answer).toBeNull();
  // What it says after is.
  await Bun.sleep(5);
  h.store.insertMessage({ sessionId: consultant, kind: "bot", author: "agent", body: "结论：b.ts。" });
  await h.until(() => answer !== null);
  expect(answer!).toContain("子代理还在读，回来再说。");
  expect(answer!).toContain("结论：b.ts。");
});

test("Stop on the asking run stops its consultants with it", async () => {
  let result: { text: string; isError: boolean } | null = null;
  const h = start(async (ctx) => {
    result = await consult(ctx, { agent: "claude_code", message: "想很久" });
    return "好";
  }, async ({ signal }) => {
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    return "不会到这里";
  });
  const parent = await h.session();
  await h.say(parent, "问问看");
  let consultant = "";
  await h.until(() => {
    consultant = h.store.consultantsOf(parent)[0] ?? "";
    return consultant !== "" && h.store.latestAgentRun(consultant)?.status === "running";
  });
  const live = (await h.run(parent))!;
  await h.call("POST", `/v1/agent-runs/${live.id}/stop`);
  await h.until(() => h.store.latestAgentRun(consultant)?.status === "stopped");
  await h.until(() => result !== null);
  expect(result!.isError).toBe(true);
});

test("a subagent of the agent asks no consultant, and a consultant's own run has no consult tool", async () => {
  const h = start(async (ctx) => {
    const bySubagent = await ctx.useTool(`mcp__deskfolk__${CONSULT_TOOL}`, { agent: "codex", message: "?" }, { agentId: "sub-1" });
    const own = await consult(ctx, { agent: "claude_code", message: "你好" });
    return `sub=${bySubagent} own=${own.isError ? "error" : "ok"}`;
  }, async ({ deskfolk }) => `has tool: ${deskfolk ? "yes" : "no"}`);
  const parent = await h.session();
  await h.say(parent, "问问看");
  await h.until(async () => (await h.run(parent))?.status === "completed");
  expect(h.lines(parent).at(-1)!.body).toBe("sub=false own=ok");
  const consultant = h.store.consultantsOf(parent)[0]!;
  expect(h.lines(consultant).at(-1)!.body).toBe("has tool: no");
  expect(h.seen.denied).toContain(`mcp__deskfolk__${CONSULT_TOOL}`);
});

test("deleting the session deletes its consultants; a runner's own task list keeps the consultants' tasks", async () => {
  const h = start(async (ctx) => (await consult(ctx, { agent: "claude_code", message: "看一眼" })).text, async () => "看过了");
  const parent = await h.session();
  await h.say(parent, "问问看");
  await h.until(async () => (await h.run(parent))?.status === "completed");
  const run = (await h.run(parent))!;
  const consultant = h.store.consultantsOf(parent)[0]!;
  // What a runner says of its own tasks replaces its list, but not the consultants' on it.
  h.store.updateAgentRun(run.id, { tasks: [] });
  expect(h.store.getAgentRun(run.id).tasks!.some((one) => one.id.startsWith("consult_"))).toBe(true);
  const removed = await h.call("DELETE", `/v1/sessions/${parent}`);
  expect(removed.status).toBe(204);
  expect(() => h.store.getSession(consultant)).toThrow();
  // Its agent's session stays known to the app, so no list of your terminal sessions offers it.
  expect(h.store.knownAgentSessions("claude_code").has("consultant-own-1")).toBe(true);
});

test("a Grok consultant's question goes to the asking agent, and its answer goes back on the same run", async () => {
  const results: string[] = [];
  const h = start(async (ctx) => {
    const first = await consult(ctx, { agent: "grok", message: "回复用户时用哪种语气？" });
    results.push(first.text);
    const answered = await consult(ctx, { consultant: consultantIdOf(first.text), message: "Formal" });
    results.push(answered.text);
    return "好";
  }, async () => "unused", { grok: { prompts: [[{ question: [{ question: "Tone?", options: ["Formal", "Casual"] }] }, { say: "Formal it is." }]] } });
  const parent = await h.session();
  await h.say(parent, "问问 Grok");
  await h.until(async () => (await h.run(parent))?.status === "completed", 800);
  expect(results[0]).toContain("在问你");
  expect(results[0]).toContain("Tone?（选项：Formal / Casual）");
  expect(results[1]).toContain("Formal it is.");
  const consultant = h.store.consultantsOf(parent)[0]!;
  // One Grok run took both the question and its answer.
  expect(h.store.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?`).get(consultant)?.n).toBe(1);
});

test("the consultant switch is stored as sent, checked, and off with no members (ADR 0116 addendum)", async () => {
  const h = start(async () => "好", async () => "好");
  const parent = await h.session();
  const patch = (consult: unknown) => h.call<SessionDetail & { error?: unknown }>("PATCH", `/v1/project-sessions/${parent}`, { consult });
  const set = await patch({ on: true, members: [{ agent: "codex", model: "gpt-5.6-terra", effort: null }, { agent: "claude_code", model: "opus", effort: "high" }] });
  expect(set.status).toBe(200);
  expect(set.body.project_consult).toEqual({ on: true, members: [{ agent: "codex", model: "gpt-5.6-terra", effort: null }, { agent: "claude_code", model: "opus", effort: "high" }] });
  // Listed with it, as the sidebar and the composer read it.
  const listed = await h.call<{ items: Array<{ id: string; project_consult?: unknown }> }>("GET", "/v1/sessions");
  expect(listed.body.items.find((item) => item.id === parent)?.project_consult).toEqual(set.body.project_consult);
  // No members: off, whatever was sent.
  expect((await patch({ on: true, members: [] })).body.project_consult).toEqual({ on: false, members: [] });
  // Four is one too many; an agent the app does not run is refused.
  const four = Array.from({ length: 4 }, () => ({ agent: "grok", model: null, effort: null }));
  expect((await patch({ on: true, members: four })).status).toBe(422);
  expect((await patch({ on: true, members: [{ agent: "gemini", model: null, effort: null }] })).status).toBe(422);
  // Antigravity models carry their own level, so any effort on an Antigravity member normalizes to null.
  const agy = await patch({ on: true, members: [{ agent: "antigravity", model: "gemini-4-neon-high", effort: "high" }] });
  expect(agy.status).toBe(200);
  expect(agy.body.project_consult).toEqual({ on: true, members: [{ agent: "antigravity", model: "gemini-4-neon-high", effort: null }] });
  expect((await patch(null)).body.project_consult).toBeNull();
});

test("with the switch on, each line of yours reaches the agent with whom to ask; a member asked before goes on in its own consultant", async () => {
  const h = start(async (ctx) => {
    // The first line: the agent asks the Claude member as told, which opens its consultant.
    if (ctx.line.startsWith("缓存放哪")) await consult(ctx, { agent: "claude_code", model: "haiku", message: "缓存放哪一层？" });
    return "好";
  }, async () => "服务层");
  const parent = await h.session();
  await h.call("PATCH", `/v1/project-sessions/${parent}`, { consult: { on: true, members: [{ agent: "claude_code", model: "haiku", effort: null }, { agent: "codex", model: null, effort: "high" }] } });
  await h.say(parent, "缓存放哪一层？");
  await h.until(async () => (await h.run(parent))?.status === "completed");
  const first = h.seen.lines[0]!;
  expect(first).toStartWith("缓存放哪一层？\n\n[参谋开着]");
  expect(first).toContain("1. Claude Code · haiku —— 新请： agent=claude_code, model=haiku");
  expect(first).toContain("2. Codex · high —— 新请： agent=codex, effort=high");
  // What you said is kept as you said it.
  expect(h.lines(parent)[0]!.body).toBe("缓存放哪一层？");

  const consultant = h.store.consultantsOf(parent)[0]!;
  await h.say(parent, "那失效呢？");
  await h.until(() => h.seen.lines.some((line) => line.startsWith("那失效呢？")));
  const second = h.seen.lines.find((line) => line.startsWith("那失效呢？"))!;
  expect(second).toContain(`1. Claude Code · haiku —— 接着用 consultant=${consultant}`);
  expect(second).toContain("2. Codex · high —— 新请： agent=codex, effort=high");

  // A command goes as typed; a line that starts with a path is no command; switched off, a line goes alone.
  await h.until(async () => (await h.run(parent))?.status === "completed");
  await h.say(parent, "/compact");
  await h.until(() => h.seen.lines.includes("/compact"));
  await h.until(async () => (await h.run(parent))?.status === "completed");
  await h.say(parent, "/Users/me/plan.md 这个怎么样");
  await h.until(() => h.seen.lines.some((line) => line.startsWith("/Users/me/plan.md 这个怎么样\n\n[参谋开着]")));
  await h.until(async () => (await h.run(parent))?.status === "completed");
  await h.call("PATCH", `/v1/project-sessions/${parent}`, { consult: { on: false, members: [{ agent: "codex", model: null, effort: null }] } });
  await h.say(parent, "就这样");
  await h.until(() => h.seen.lines.includes("就这样"));
});

test("two members on one model at two levels each go on in a consultant of their own; clearing the history starts them over", async () => {
  const h = start(async (ctx) => {
    if (ctx.line.startsWith("第一句")) {
      await Promise.all([
        consult(ctx, { agent: "claude_code", model: "opus", effort: "high", message: "高" }),
        consult(ctx, { agent: "claude_code", model: "opus", effort: "low", message: "低" }),
      ]);
    }
    return "好";
  }, async ({ line }) => `收到：${line.slice(-1)}`);
  const parent = await h.session();
  await h.call("PATCH", `/v1/project-sessions/${parent}`, { consult: { on: true, members: [{ agent: "claude_code", model: "opus", effort: "high" }, { agent: "claude_code", model: "opus", effort: "low" }, { agent: "claude_code", model: "opus", effort: "high" }] } });
  // The same agent, model and level twice is one member.
  expect(h.store.projectOf(parent)?.consult?.members).toHaveLength(2);
  await h.say(parent, "第一句");
  await h.until(async () => (await h.run(parent))?.status === "completed");
  const [high, low] = h.store.consultantsOf(parent);
  expect(h.store.projectOf(high!)?.effort).toBe("high");
  expect(h.store.projectOf(low!)?.effort).toBe("low");
  await h.say(parent, "第二句");
  await h.until(() => h.seen.lines.some((line) => line.startsWith("第二句")));
  const second = h.seen.lines.find((line) => line.startsWith("第二句"))!;
  expect(second).toContain(`1. Claude Code · opus · high —— 接着用 consultant=${high}`);
  expect(second).toContain(`2. Claude Code · opus · low —— 接着用 consultant=${low}`);
  // Cleared, the session starts over, and so do its consultants.
  await h.until(async () => (await h.run(parent))?.status === "completed");
  expect((await h.call("POST", `/v1/sessions/${parent}/clear`)).status).toBe(204);
  expect(h.store.consultantsOf(parent)).toEqual([]);
});

test("a consultant can be asked on a specific account, stays on it, and two accounts on the same model are two consultants", async () => {
  const homeA = realpathSync(mkdtempSync(join(tmpdir(), "consult-claude-a-")));
  const homeB = realpathSync(mkdtempSync(join(tmpdir(), "consult-claude-b-")));
  const grokB = realpathSync(mkdtempSync(join(tmpdir(), "consult-grok-b-")));
  closes.push(() => { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); rmSync(grokB, { recursive: true, force: true }); });
  const grokDirs: Array<string | null> = [];
  const multiStatus = {
    path: "/usr/local/bin/claude",
    version: "2.1.329",
    logged_in: true,
    accounts: [
      { config_dir: null, config_directory: null, logged_in: true, auth_method: "claude.ai", subscription_type: "max", email: "a@example.com", error: null, login_command: "" },
      { config_dir: homeA, config_directory: homeA, logged_in: true, auth_method: "claude.ai", subscription_type: "max", email: "a2@example.com", error: null, login_command: "" },
      { config_dir: homeB, config_directory: homeB, logged_in: true, auth_method: "claude.ai", subscription_type: "max", email: "b@example.com", error: null, login_command: "" },
    ],
  } as unknown as ClaudeCodeStatus;
  const results: Array<{ text: string; isError: boolean }> = [];
  const h = start(async (ctx) => {
    if (ctx.line.startsWith("第一句")) {
      results.push(await consult(ctx, { agent: "claude_code", config_dir: "/not/listed", message: "bad" }));
      results.push(await consult(ctx, { agent: "antigravity", config_dir: homeA, message: "bad" }));
      results.push(await consult(ctx, { agent: "claude_code", model: "opus", effort: "high", message: "默认号" }));
      results.push(await consult(ctx, { agent: "claude_code", config_dir: homeB, model: "opus", effort: "high", message: "B 号" }));
      results.push(await consult(ctx, { agent: "grok", config_dir: grokB, message: "Grok B 号" }));
    }
    return "好";
  }, async ({ options }) => `dir=${options.env?.CLAUDE_CONFIG_DIR ?? "default"}`, {
    status: multiStatus,
    grokDirs,
    grok: { prompts: [[{ say: "grok-b-ok" }]] },
  });
  h.store.setClaudeCodeConfigDirs([homeA, homeB]);
  h.store.setAgentConfigDirs("grok", [grokB]);
  // Even if homeB is recorded as out of usage, a consultant explicitly asked on homeB stays on homeB.
  h.store.markAccountOut({ runner: "claude_code", dir: homeB, email: "b@example.com", until: Date.now() + 60_000, known: true });

  const parent = await h.session();
  // Unlisted account and account on Antigravity are refused by PATCH.
  expect((await h.call("PATCH", `/v1/project-sessions/${parent}`, { consult: { on: true, members: [{ agent: "claude_code", model: "opus", effort: null, config_dir: "/not/listed" }] } })).status).toBe(422);
  expect((await h.call("PATCH", `/v1/project-sessions/${parent}`, { consult: { on: true, members: [{ agent: "antigravity", model: null, effort: null, config_dir: homeA }] } })).status).toBe(422);
  // The phone's relay lets config_dir through on consult members.
  expect(() => validateBusiness({ v: 1, id: "r1", method: "PATCH", path: `/v1/project-sessions/${parent}`, body: { consult: { on: true, members: [{ agent: "claude_code", model: "opus", effort: "high", config_dir: homeB }] } } })).not.toThrow();

  // Same agent/model/effort on default account vs homeB are two distinct consultants; duplicates collapse.
  const set = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${parent}`, {
    consult: {
      on: true,
      members: [
        { agent: "claude_code", model: "opus", effort: "high" },
        { agent: "claude_code", model: "opus", effort: "high", config_dir: homeB },
        { agent: "grok", model: null, effort: null, config_dir: grokB },
      ],
    },
  });
  expect(set.status).toBe(200);
  expect(set.body.project_consult).toEqual({
    on: true,
    members: [
      { agent: "claude_code", model: "opus", effort: "high" },
      { agent: "claude_code", model: "opus", effort: "high", config_dir: homeB },
      { agent: "grok", model: null, effort: null, config_dir: grokB },
    ],
  });

  await h.say(parent, "第一句");
  await h.until(async () => (await h.run(parent))?.status === "completed", 800);
  const first = h.seen.lines[0]!;
  expect(first).toContain("1. Claude Code · opus · high —— 新请： agent=claude_code, model=opus, effort=high");
  expect(first).toContain(`2. Claude Code · opus · high · ${homeB} —— 新请： agent=claude_code, config_dir=${homeB}, model=opus, effort=high`);
  expect(first).toContain(`3. Grok · ${grokB} —— 新请： agent=grok, config_dir=${grokB}`);

  // Invalid tool calls failed; valid calls ran on their respective accounts.
  expect(results[0]!.isError).toBe(true);
  expect(results[1]!.isError).toBe(true);
  expect(results[2]!.isError).toBe(false);
  expect(results[3]!.isError).toBe(false);
  expect(results[3]!.text).toContain(`dir=${homeB}`);
  expect(results[3]!.text).toContain(homeB);
  expect(results[4]!.isError).toBe(false);
  expect(results[4]!.text).toContain("grok-b-ok");
  expect(grokDirs).toEqual([grokB]);

  const [defC, bC, grokC] = h.store.consultantsOf(parent);
  expect(h.store.projectOf(defC!)?.configDir).toBeNull();
  expect(h.store.projectOf(bC!)?.configDir).toBe(homeB);
  expect(h.store.projectOf(grokC!)?.configDir).toBe(grokB);

  // On the next line, each account's consultant is matched to its own session id.
  await h.say(parent, "第二句");
  await h.until(() => h.seen.lines.some((line) => line.startsWith("第二句")));
  const second = h.seen.lines.find((line) => line.startsWith("第二句"))!;
  expect(second).toContain(`1. Claude Code · opus · high —— 接着用 consultant=${defC}`);
  expect(second).toContain(`2. Claude Code · opus · high · ${homeB} —— 接着用 consultant=${bC}`);
  expect(second).toContain(`3. Grok · ${grokB} —— 接着用 consultant=${grokC}`);

  // If homeB is later removed from Settings, the user can still switch off or remove another member.
  await h.until(async () => (await h.run(parent))?.status === "completed");
  h.store.setClaudeCodeConfigDirs([homeA]);
  const toggledOff = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${parent}`, {
    consult: { on: false, members: [{ agent: "claude_code", model: "opus", effort: "high", config_dir: homeB }] },
  });
  expect(toggledOff.status).toBe(200);
  expect(toggledOff.body.project_consult).toEqual({ on: false, members: [{ agent: "claude_code", model: "opus", effort: "high", config_dir: homeB }] });
});
