/**
 * Project sessions on Codex (ADR 0099), through the local API: a stand-in app-server
 * (`fixtures/agents/fake-codex.ts`) plays one script per run against the Codex project runner and
 * logs what it was sent and how its approvals were answered.
 */
import { QUOTED_MAIL } from "./test-kit/quoted-mail";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_KINDS, type AgentReplay, type AgentRun, type AgentSessionList, type AgentStatus, type ClaudeCodeCommandList, type ClientEvent, type SessionDetail, type ToolFrame } from "@real-bot/protocol";
import { CODEX_BUILTIN_COMMANDS, type CodexCommandList } from "./agents/codex-commands";
import type { ClaudeCommandList } from "./claude-code/commands";
import { ulid } from "./ids";
import { CONSULT_CODEX_TIMEOUT_S } from "./project-consult";
import { createLocalApi } from "./local-api";
import { validateBusiness } from "./remote/routes";
import { sha256 } from "./request-digest";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";

const FAKE = join(import.meta.dir, "fixtures", "agents", "fake-codex.ts");

const closes: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closes.length) await closes.pop()!(); });

type Step = Record<string, unknown>;
/** One app-server's script: each run of a session starts an app-server of its own. */
type Script = { signedOut?: boolean; model?: string; resumable?: string; resumedUsage?: { input: number; output: number; cached: number; turnId: string }; skills?: Array<{ name: string; description: string; path: string }>; compactMs?: number; stored?: unknown[]; mcpServers?: Array<{ name: string; pluginId?: string | null }>; turns: Step[][] };
type Entry = Record<string, unknown> & { method?: string; params?: Record<string, unknown>; asked?: string; answer?: { decision?: string } };

function start(scripts: Script[], opts: { claudeCommands?: ClaudeCommandList; codexCommands?: CodexCommandList } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-project-")));
  const logDir = realpathSync(mkdtempSync(join(tmpdir(), "codex-project-log-")));
  const store = new Store({ endpointKey: memoryKeyStore() });
  let runs = 0;
  const api = createLocalApi({
    store, token: "codex-test", schedule: false,
    agentDescribe: async (runner, custom): Promise<AgentStatus> => ({
      runner, custom_id: custom?.id ?? null, label: runner === "custom" && custom ? custom.name : AGENT_KINDS[runner].label,
      path: runner === "codex" ? process.execPath : null, source: runner === "codex" ? "known" : null, version: null,
      logged_in: runner === "codex" ? true : null, auth: null, login_command: null, models: [], default_model: null,
      proxy: null, proxy_source: null, checked_at: new Date().toISOString(), error: null,
    }),
    ...(opts.claudeCommands ? { claudeCommands: opts.claudeCommands } : {}),
    ...(opts.codexCommands ? { codexCommands: opts.codexCommands } : {}),
    projectCodex: async () => {
      const index = runs++;
      return {
        ok: true, executable: process.execPath, source: "known", args: [FAKE], proxy: null,
        env: { ...process.env as Record<string, string>, FAKE_CODEX_SCRIPT: JSON.stringify(scripts[index] ?? { turns: [] }), FAKE_CODEX_LOG: join(logDir, `run-${index}.log`) },
      };
    },
  });
  const events: ClientEvent[] = [];
  api.subscribeSync((frame) => { if (frame.type === "event") events.push(frame.payload); });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: api.fetch, websocket: api.websocket });
  closes.push(async () => {
    api.projects.close();
    await api.projects.idle();
    await api.engine.close();
    store.close();
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
    rmSync(logDir, { recursive: true, force: true });
  });
  const origin = `http://${server.hostname}:${server.port}`;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { Authorization: "Bearer codex-test", "Content-Type": "application/json", ...(method === "GET" ? {} : { "Idempotency-Key": ulid() }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const open = async () => {
    const made = await call<SessionDetail>("POST", "/v1/project-sessions", { agent: "codex", dir });
    expect(made.status).toBe(201);
    return made.body.id;
  };
  const say = async (sessionId: string, body: string) => call<{ id: string }>("POST", `/v1/sessions/${sessionId}/messages`, { body });
  const run = async (sessionId: string) => (await call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sessionId}/run`)).body.run;
  const until = async (check: () => Promise<boolean> | boolean, tries = 400) => {
    for (let i = 0; i < tries; i += 1) {
      if (await check()) return;
      await Bun.sleep(10);
    }
    throw new Error("timed out");
  };
  const settled = (sessionId: string) => until(async () => ["completed", "failed", "stopped"].includes((await run(sessionId))?.status ?? ""));
  /** What the app-server of run `index` was sent and answered. */
  const log = (index: number): Entry[] => {
    const file = join(logDir, `run-${index}.log`);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry) : [];
  };
  const sent = (index: number, method: string) => log(index).filter((entry) => entry.method === method && entry.params).map((entry) => entry.params!);
  const lines = (sessionId: string) => store.db
    .query<{ kind: string; author: string; body: string }, [string]>(`SELECT kind, author, body FROM messages WHERE session_id = ? ORDER BY created_at, id`).all(sessionId);
  return { store, api, dir, events, call, open, say, run, until, settled, log, sent, lines, origin };
}

test("a Codex session: your own Codex in its directory, asking before it acts; later lines resume its thread", async () => {
  const h = start([
    { model: "gpt-5.6-luna", turns: [[{ commentary: "先看一下" }, { say: "答一" }]] },
    { turns: [[{ say: "答二" }]] },
  ]);
  const id = await h.open();
  expect(h.store.getSession(id).project_agent).toBe("codex");
  await h.say(id, "你好");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");

  // As in Codex's own app: your config, AGENTS.md and MCP servers, no instructions or tools of the app's.
  const opened = h.sent(0, "thread/start")[0]!;
  expect(opened).toMatchObject({ cwd: h.dir, approvalPolicy: "untrusted", sandbox: "read-only", ephemeral: false, serviceName: "deskfolk" });
  expect(opened.developerInstructions).toBeUndefined();
  expect(opened.dynamicTools).toBeUndefined();
  // The app's `consult` tool rides in the thread's config override, not as a dynamic tool (ADR 0116).
  const consult = (opened.config as { mcp_servers?: Record<string, { env?: Record<string, string>; tool_timeout_sec?: number }> }).mcp_servers!.deskfolk!;
  expect(Object.keys((opened.config as { mcp_servers: object }).mcp_servers)).toEqual(["deskfolk"]);
  expect(consult.env).toMatchObject({ DESKFOLK_AGENT_MCP_URL: expect.any(String), DESKFOLK_AGENT_MCP_TOKEN: expect.any(String) });
  expect(consult.tool_timeout_sec).toBe(CONSULT_CODEX_TIMEOUT_S);
  expect(opened.model).toBeUndefined();
  expect(h.sent(0, "turn/start")[0]).toMatchObject({ threadId: "thread-1", input: [{ type: "text", text: "你好" }] });
  expect(h.store.projectOf(id)?.agentSession).toBe("thread-1");
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "你好" },
    { kind: "bot", author: "agent", body: "答一" },
  ]);
  // What it said beside its work showed while the run went on.
  expect(h.events.some((event) => event.event === "agent_run.upsert" && event.partial === "先看一下")).toBe(true);
  expect(h.store.getSession(id).name).toBe("你好");

  await h.say(id, "再来");
  await h.until(() => h.lines(id).length === 4);
  await h.settled(id);
  expect(h.sent(1, "thread/start")).toEqual([]);
  expect(h.sent(1, "thread/resume")[0]).toMatchObject({ threadId: "thread-1", cwd: h.dir, approvalPolicy: "untrusted", sandbox: "read-only" });
  // A resume carries the tool too: the config is not saved into the thread.
  const resumed = h.sent(1, "thread/resume")[0]!.config as { mcp_servers: Record<string, { env: Record<string, string>; tool_timeout_sec: number }> };
  expect(resumed.mcp_servers.deskfolk!.env.DESKFOLK_AGENT_MCP_URL).toBeTruthy();
  expect(resumed.mcp_servers.deskfolk!.env.DESKFOLK_AGENT_MCP_TOKEN).toBeTruthy();
  expect(resumed.mcp_servers.deskfolk!.tool_timeout_sec).toBe(CONSULT_CODEX_TIMEOUT_S);
  expect(h.lines(id).at(-1)).toEqual({ kind: "bot", author: "agent", body: "答二" });
});

test("under ask first a command waits on the run's card; approving runs it, denying reaches Codex as declined", async () => {
  const h = start([{ turns: [[{ command: "npm test" }, { command: "rm -rf build" }, { say: "好" }]] }]);
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = await h.open();
  await h.say(id, "跑测试");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const first = (await h.run(id))!;
  expect(first.approval?.summary).toContain("npm test");
  expect((await h.call("POST", `/v1/agent-runs/${first.id}/approve`)).status).toBe(200);
  await h.until(async () => (await h.run(id))?.approval?.summary.includes("rm -rf build") ?? false);
  expect((await h.call("POST", `/v1/agent-runs/${first.id}/deny`)).status).toBe(200);
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).filter((entry) => entry.asked).map((entry) => [entry.asked, entry.answer?.decision])).toEqual([["npm test", "accept"], ["rm -rf build", "decline"]]);
});

test("read-only refuses a file change with no card; Codex's own sign-in is refused in any mode", async () => {
  const h = start([
    { turns: [[{ fileChange: "@CWD/a.txt" }, { say: "改不了" }]] },
    { turns: [[{ command: `cat ${join(homedir(), ".codex", "auth.json")}` }, { command: "ls" }, { say: "好" }]] },
  ]);
  h.store.patchSettings({ permission_mode: "read_only" });
  const id = await h.open();
  await h.say(id, "写个文件");
  await h.settled(id);
  expect(h.log(0).filter((entry) => entry.asked).map((entry) => entry.answer?.decision)).toEqual(["decline"]);
  expect(existsSync(join(h.dir, "a.txt"))).toBe(false);
  expect(h.events.some((event) => event.event === "agent_run.upsert" && event.status === "waiting_approval")).toBe(false);

  h.store.patchSettings({ permission_mode: "auto" });
  await h.say(id, "看看");
  await h.until(() => h.log(1).filter((entry) => entry.asked).length === 2);
  await h.settled(id);
  expect(h.log(1).filter((entry) => entry.asked).map((entry) => entry.answer?.decision)).toEqual(["decline", "accept"]);
});

test("Stop ends a run waiting on you; your next line resumes the thread in a new run", async () => {
  const h = start([{ turns: [[{ command: "npm test" }, { say: "不该到这" }]] }, { turns: [[{ say: "又来了" }]] }]);
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = await h.open();
  await h.say(id, "跑测试");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body.status).toBe("stopped");
  await h.api.projects.idle();
  expect(h.lines(id).map((line) => line.body)).toEqual(["跑测试"]);

  await h.say(id, "接着");
  await h.until(() => h.lines(id).length === 3);
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.sent(1, "thread/resume")[0]).toMatchObject({ threadId: "thread-1" });
});

test("Stop keeps what Codex had said beside its work as its line", async () => {
  const h = start([{ turns: [[{ commentary: "先看一下" }, { commentary: "再跑测试" }, { hang: true }]] }]);
  const id = await h.open();
  await h.say(id, "跑测试");
  await h.until(async () => (await h.run(id))?.partial === "先看一下\n\n再跑测试");
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body).toMatchObject({ status: "stopped", partial: null });
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "跑测试" },
    { kind: "bot", author: "agent", body: "先看一下\n\n再跑测试" },
  ]);
  await h.api.projects.idle();
  // Codex winding down after the interrupt says nothing more on the record.
  expect(h.lines(id)).toHaveLength(2);
  expect((await h.run(id))).toMatchObject({ status: "stopped", partial: null });
});

test("a failed turn keeps what Codex had said, then says why", async () => {
  const h = start([{ turns: [[{ commentary: "先看一下" }, { fail: { message: "boom", codexErrorInfo: "other", errorNotice: true } }]] }]);
  const id = await h.open();
  await h.say(id, "你好");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.lines(id).map((line) => [line.kind, line.body])).toEqual([["user", "你好"], ["bot", "先看一下"], ["system", "Codex 出错停下了：boom"]]);
});

test("a turn Codex's plan limit stopped, with its reset said, picks up by itself then (ADR 0110)", async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 7200;
  const h = start([
    { turns: [[{ limits: { resetsAt } }, { fail: { message: "You've hit your usage limit", codexErrorInfo: "usageLimitExceeded", errorNotice: true } }]] },
    { turns: [[{ say: "额度回来了，接着做完了" }]] },
  ]);
  const id = await h.open();
  await h.say(id, "跑一遍测试");
  await h.settled(id);
  const line = h.lines(id).find((row) => row.kind === "system")?.body ?? "";
  expect(line).toContain("Codex 的用量额度用完了");
  expect(line).toContain("重置，到时自动接着做");
  expect(h.store.projectResumes().map((row) => row.at)).toEqual([resetsAt * 1000 + 60_000]);
  h.api.projects.resumeAfterLimits!(new Date(resetsAt * 1000 + 61_000));
  await h.until(() => h.lines(id).some((row) => row.body === "额度回来了，接着做完了"));
  const asked = h.sent(1, "turn/start").map((params) => JSON.stringify(params.input));
  expect(asked.some((input) => input.includes("现在额度恢复了") && input.includes("跑一遍测试"))).toBe(true);
  expect(h.store.projectResumes()).toEqual([]);
});

test("a consultant's Codex thread never asks and only looks, has no consult tool, and a usage limit just fails it (ADR 0116)", async () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 7200;
  const h = start([
    { turns: [[{ limits: { resetsAt } }, { fail: { message: "You've hit your usage limit", codexErrorInfo: "usageLimitExceeded", errorNotice: true } }]] },
  ]);
  const parent = await h.open();
  const consultant = h.store.createConsultantSession({ parentId: parent, agent: "codex", model: null, effort: null, name: "参谋 · Codex" }).id;
  await h.say(consultant, "看一眼这个目录");
  await h.settled(consultant);
  const opened = h.sent(0, "thread/start")[0]!;
  expect(opened).toMatchObject({ cwd: h.dir, approvalPolicy: "never", sandbox: "read-only" });
  expect(JSON.stringify(opened.config ?? {})).not.toContain("deskfolk");
  expect((await h.run(consultant))?.status).toBe("failed");
  expect(h.store.accountsOut().map((row) => row.runner)).toEqual(["codex"]);
  expect(h.store.projectResumes()).toEqual([]);
});

test("a consultant's Codex thread has your MCP servers, the ones plugins bring and your apps all switched off (ADR 0116)", async () => {
  const h = start([{ mcpServers: [{ name: "notes" }, { name: "linear", pluginId: "linear@market" }], turns: [[{ say: "看过了" }]] }]);
  const parent = await h.open();
  const consultant = h.store.createConsultantSession({ parentId: parent, agent: "codex", model: null, effort: null, name: "参谋 · Codex" }).id;
  await h.say(consultant, "看一眼这个目录");
  await h.settled(consultant);
  const opened = h.sent(0, "thread/start")[0]!;
  // Your own server by name; a plugin's goes off with the plugins, as on a Bot's thread.
  expect(opened.config).toEqual({ features: { plugins: false, apps: false }, mcp_servers: { notes: { enabled: false } } });
});

test("moved to another Codex account, the next run carries the thread over from the one that has it", async () => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), "codex-home-b-")));
  closes.push(() => rmSync(other, { recursive: true, force: true }));
  const stored = [{ id: "thread-1", cwd: "/x", preview: "hi", source: "vscode", updatedAt: 1, turns: [
    { id: "t1", status: "completed", startedAt: 1, completedAt: 2, items: [{ type: "userMessage", id: "u", content: [{ type: "text", text: "Remember HERON" }] }, { type: "agentMessage", id: "a", text: "ok", phase: "final_answer" }] },
  ] }];
  // Run 1 on the default account; run 2 on the other, which does not have the thread; then the default account's app-server is asked for it.
  const h = start([{ turns: [[{ say: "ok" }]] }, { resumable: "none-here", turns: [[{ say: "HERON" }]] }, { stored, turns: [] }]);
  h.store.setAgentConfigDirs("codex", [other]);
  const id = await h.open();
  await h.say(id, "Remember HERON");
  await h.settled(id);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: other })).status).toBe(200);
  await h.say(id, "Which word?");
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).at(-1)?.body === "HERON");
  // Made anew there from the conversation read under the default account.
  expect(h.sent(2, "thread/read")).toEqual([expect.objectContaining({ threadId: "thread-1", includeTurns: true })]);
  const rebuilt = h.sent(1, "thread/resume").find((params) => Array.isArray(params.history));
  expect(rebuilt?.history).toEqual([
    { type: "message", role: "user", content: [{ type: "input_text", text: "Remember HERON" }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }], phase: "final_answer" },
  ]);
  expect(h.store.projectOf(id)?.configDir).toBe(other);
  expect(h.lines(id).some((line) => line.kind === "system" && line.body.includes("从你的另一个 Codex 账号接了过来"))).toBe(true);
});

test("out of usage, a Codex session moves to another account of yours and goes on, quoting what it had not answered", async () => {
  const other = realpathSync(mkdtempSync(join(tmpdir(), "codex-home-b-")));
  closes.push(() => rmSync(other, { recursive: true, force: true }));
  const resetsAt = Math.floor(Date.now() / 1000) + 7200;
  const h = start([
    { turns: [[{ limits: { resetsAt } }, { fail: { message: "You've hit your usage limit", codexErrorInfo: "usageLimitExceeded", errorNotice: true } }]] },
    { turns: [[{ say: "换了账号，接着做完了" }]] },
  ]);
  h.store.setAgentConfigDirs("codex", [other]);
  const id = await h.open();
  await h.say(id, "跑一遍测试");
  await h.until(() => h.lines(id).some((row) => row.body === "换了账号，接着做完了"));
  expect(h.store.projectOf(id)?.configDir).toBe(other);
  // The line names the agent whose account ran out, not Claude.
  expect(h.lines(id).some((row) => row.kind === "system" && row.body.startsWith("Codex 账号") && row.body.includes("这个会话换到"))).toBe(true);
  expect(h.store.accountsOut().map((row) => [row.runner, row.known])).toEqual([["codex", true]]);
  const asked = h.sent(1, "turn/start").map((params) => JSON.stringify(params.input));
  expect(asked.some((input) => input.includes("现在会话换到了用户的另一个账号") && input.includes("跑一遍测试"))).toBe(true);
  expect(h.store.projectResumes()).toEqual([]);
});

test("in plan mode a Codex turn closes with its plan on a card: approved, plan mode goes off and Codex carries it out", async () => {
  const h = start([{ model: "gpt-5.6-luna", turns: [[{ commentary: "Looking around." }, { plan: "# Plan\n\n1. Do it" }], [{ say: "Done." }]] }]);
  const id = await h.open();
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" })).status).toBe(200);
  await h.say(id, "plan it");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const card = (await h.run(id))!;
  expect(card.approval).toEqual({ kind_key: "plan", target: h.dir, summary: "# Plan\n\n1. Do it" });
  expect(h.sent(0, "turn/start")[0]).toMatchObject({ collaborationMode: { mode: "plan", settings: { model: "gpt-5.6-luna", reasoning_effort: "medium", developer_instructions: null } } });
  // Its words beside the work are not the reply: the plan is.
  expect(h.lines(id).some((line) => line.body === "Looking around.")).toBe(false);
  expect((await h.call("POST", `/v1/agent-runs/${card.id}/approve`)).status).toBe(200);
  await h.settled(id);
  expect(h.store.projectOf(id)?.mode).toBeNull();
  expect(h.sent(0, "turn/start")[1]).toMatchObject({ input: [{ type: "text", text: "计划已批准，现在按计划去做。" }], collaborationMode: { mode: "default" } });
  expect(h.lines(id).at(-1)?.body).toBe("Done.");
});

test("a subagent Codex sends is a task with its own model; opened, it reads its own thread", async () => {
  const sub = [{ id: "sub-1", cwd: "/x", preview: "Count", source: "subAgent", updatedAt: 1, model: "gpt-5.6-luna", turns: [
    { id: "s1", status: "completed", startedAt: 10, completedAt: 12, items: [
      { type: "userMessage", id: "u", content: [{ type: "text", text: "Count the files" }] },
      { type: "commandExecution", id: "c", command: "/bin/zsh -lc 'ls'", status: "completed", exitCode: 0, aggregatedOutput: "a\nb", durationMs: 40 },
      { type: "agentMessage", id: "a", text: "2 files", phase: "final_answer" },
    ] },
  ] }];
  const h = start([{ model: "gpt-5.6-terra", turns: [[{ spawn: { prompt: "Count the files", model: "gpt-5.6-luna", nickname: "Feynman", says: "2 files", command: "ls" } }, { say: "It found 2 files." }]] }, { stored: sub, turns: [] }]);
  const frames: ToolFrame[] = [];
  h.api.subscribeTools((frame) => frames.push(frame));
  const id = await h.open();
  await h.say(id, "count with a subagent");
  await h.settled(id);
  const run = (await h.run(id))!;
  expect(run.tasks).toEqual([expect.objectContaining({ id: "sub-1", kind: "subagent", status: "completed", description: "Count the files", agent_type: "Feynman", summary: "2 files", tool_uses: 1 })]);
  // The subagent's call is made by its own model, under its thread.
  expect(frames.find((frame) => frame.phase === "started")?.agent_run).toMatchObject({ agent_id: "sub-1", model: "gpt-5.6-luna" });
  const detail = await h.call<{ prompt: string; model: string; steps: Array<{ kind: string; tool?: string; text?: string; output?: string }> }>("GET", `/v1/agent-runs/${run.id}/tasks/sub-1`);
  expect(detail.body).toMatchObject({ prompt: "Count the files", model: "gpt-5.6-luna" });
  expect(detail.body.steps.map((step) => [step.kind, step.tool ?? step.text])).toEqual([["call", "shell"], ["say", "2 files"]]);
});

test("a command Codex leaves running past its turn is a task the run stays open for, idle, until it ends", async () => {
  const h = start([{ turns: [[{ background: { command: "sleep 1 && echo done", ms: 200, output: "done-sleeping" } }, { say: "Started it." }]] }]);
  const id = await h.open();
  await h.say(id, "start it in the background");
  await h.until(async () => (await h.run(id))?.idle === true);
  const going = (await h.run(id))!;
  expect(going.status).toBe("running");
  expect(going.tasks).toEqual([expect.objectContaining({ kind: "shell", status: "running", command: "sleep 1 && echo done" })]);
  expect(h.lines(id).at(-1)?.body).toBe("Started it.");
  await h.settled(id);
  const over = (await h.run(id))!;
  expect(over.status).toBe("completed");
  expect(over.tasks?.[0]).toMatchObject({ status: "completed", summary: "exit 0" });
  const tasks = await h.call<{ tasks: Array<{ output?: string | null }> }>("GET", `/v1/project-sessions/${id}/tasks`);
  expect(tasks.body.tasks[0]?.output).toContain("done-sleeping");
});

test("Codex's own memories and skills are folders it may use by the mode; its sign-in beside them stays shut", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "codex-home-own-")));
  closes.push(() => rmSync(home, { recursive: true, force: true }));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  closes.push(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  const h = start([{ turns: [[{ command: `cat ${home}/memories/notes.md` }, { command: `sed -n 1,20p ${home}/skills/pdf/SKILL.md` }, { command: `cat ${home}/auth.json` }, { say: "read" }]] }]);
  h.store.patchSettings({ permission_mode: "auto" });
  // Listed as one of your Codex accounts, as the default one under your home folder is known: its sign-in is a credential.
  h.store.setAgentConfigDirs("codex", [home]);
  const id = await h.open();
  await h.say(id, "look at your notes");
  await h.settled(id);
  const answers = h.log(0).filter((entry) => entry.asked).map((entry) => [entry.asked, entry.answer?.decision]);
  expect(answers).toEqual([
    [`cat ${home}/memories/notes.md`, "accept"],
    [`sed -n 1,20p ${home}/skills/pdf/SKILL.md`, "accept"],
    [`cat ${home}/auth.json`, "decline"],
  ]);
});

test("a line sent while a turn is going is steered into it", async () => {
  const h = start([{ turns: [[{ sleep: 1500 }, { say: "两句都答了" }]] }]);
  const id = await h.open();
  await h.say(id, "第一句");
  await h.until(() => h.sent(0, "turn/start").length === 1);
  // The runner steers only once it holds the turn's id, from Codex's answer to `turn/start`; a line
  // that comes before that answer is read waits as the next turn. Nothing outside the runner shows
  // when it has read it, so the second line comes well inside the turn rather than at its first
  // moment: on a slow machine (the macOS release runner) that answer was still unread.
  await Bun.sleep(300);
  await h.say(id, "第二句");
  await h.settled(id);
  expect(h.sent(0, "turn/start")).toHaveLength(1);
  expect(h.sent(0, "turn/steer")[0]).toMatchObject({ threadId: "thread-1", expectedTurnId: "turn-1", input: [{ type: "text", text: "第二句" }] });
  expect(h.lines(id).map((line) => line.body)).toEqual(["第一句", "第二句", "两句都答了"]);
});

test("a line's pictures reach Codex by their path, ahead of its words; any other file by its path", async () => {
  const h = start([{ turns: [[{ say: "红色" }]] }]);
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "codex-project-ws-")));
  closes.push(() => rmSync(ws, { recursive: true, force: true }));
  expect((await h.call("PATCH", "/v1/settings", { workspace_path: ws })).status).toBe(200);
  const id = await h.open();
  const form = new FormData();
  form.append("body", "这是什么颜色");
  form.append("files", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "image.png", { type: "image/png" }));
  form.append("files", new File([new Uint8Array([1, 2])], "notes.txt", { type: "text/plain" }));
  const posted = await fetch(`${h.origin}/v1/sessions/${id}/messages`, { method: "POST", headers: { Authorization: "Bearer codex-test", "Idempotency-Key": ulid() }, body: form });
  expect(posted.status).toBe(201);
  const attachments = ((await posted.json()) as { attachments: Array<{ workspace_relpath: string }> }).attachments;
  await h.settled(id);
  const [picture, notes] = attachments.map((att) => join(ws, att.workspace_relpath));
  expect(h.sent(0, "turn/start")[0]!.input).toEqual([
    { type: "localImage", path: picture },
    { type: "text", text: `这是什么颜色\n\n附件：${notes}`, text_elements: [] },
  ]);
});

test("a batch of annotations reaches Codex spelled out after your words, each crop as a picture by its path", async () => {
  const h = start([{ turns: [[{ say: "改好了" }]] }]);
  const id = await h.open();
  writeFileSync(join(h.dir, "a.ts"), "const a = 1;\n");
  const line = h.store.insertAgentLine(id, { kind: "bot", body: "看过 a.ts 了" });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const draft = await h.call<{ id: string }>("POST", "/v1/annotations", {
    target_message_id: line.id, relpath: join(h.dir, "a.ts"), anchor_kind: "text_range",
    anchor: { start_line: 1, start_col: 1, end_line: 1, end_col: 13, quote: "const a = 1;", prefix: "", suffix: "\n" },
    content_sha256: sha256(new TextEncoder().encode("const a = 1;\n")), body: "改成 let", crop: { mime: "image/png", base64: png.toString("base64") },
  });
  expect(draft.status).toBe(201);
  expect((await h.call("POST", "/v1/annotations/send", { session_id: id, body: "看看", annotation_ids: [draft.body.id] })).status).toBe(201);
  await h.settled(id);
  const [picture, text] = h.sent(0, "turn/start")[0]!.input as Array<{ type: string; path?: string; text?: string }>;
  expect(picture!.type).toBe("localImage");
  expect(readFileSync(picture!.path!).equals(png)).toBe(true);
  expect(text!.text!.startsWith("看看\n\n（下面是我在文件上写的批注")).toBe(true);
  expect(text!.text).toContain(`[批注 1/1] ${join(h.dir, "a.ts")} · 文本`);
  expect(text!.text).toContain("意见：改成 let");
  rmSync(picture!.path!, { force: true });
});

test("each command and file change reaches the windows as a tool frame with where it works", async () => {
  const h = start([{ model: "gpt-5.6-luna", turns: [[{ command: "bun test src/a.test.ts" }, { fileChange: "@CWD/src/a.ts" }, { say: "好" }]] }]);
  const frames: ToolFrame[] = [];
  h.api.subscribeTools((frame) => frames.push(frame));
  const id = await h.open();
  await h.say(id, "改一下");
  await h.settled(id);
  const runId = (await h.run(id))!.id;
  expect(frames.map((frame) => [frame.phase, frame.name, frame.turn_id === runId, frame.agent_run?.session_id === id])).toEqual([
    ["started", "shell", true, true], ["exited", "shell", true, true], ["started", "write_file", true, true], ["exited", "write_file", true, true],
  ]);
  expect(frames[0]).toMatchObject({ command: "bun test src/a.test.ts", agent_run: { agent_id: null, place: { zone: "check", check: "test" }, action: "check", model: "gpt-5.6-luna" } });
  expect(frames[1]).toMatchObject({ exit_code: 0, agent_run: { ok: true } });
  expect(frames[2]!.agent_run).toMatchObject({ place: { zone: "project", path: "src/a.ts" } });
  expect(frames[3]!.agent_run?.ok).toBe(true);
  expect(existsSync(join(h.dir, "src", "a.ts"))).toBe(true);
});

test("a failed turn says why in Codex's own words; a signed-out Codex says how to sign in", async () => {
  const unsupported = JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", message: "The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account." } });
  const h = start([{ turns: [[{ fail: { message: unsupported, codexErrorInfo: "other", errorNotice: true } }]] }, { signedOut: true, turns: [] }]);
  const id = await h.open();
  await h.say(id, "你好");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.lines(id).at(-1)).toEqual({ kind: "system", author: "app", body: "Codex 出错停下了：The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account." });

  await h.say(id, "再试");
  await h.until(() => h.lines(id).length === 4);
  expect(h.lines(id).at(-1)?.body).toBe("Codex 出错停下了：Codex 还没登录：在终端里运行 codex login");
  expect(h.sent(1, "thread/resume")).toEqual([]);
});

test("a Codex session's model and level reach its next turn; what it has not got is refused, its replay is empty, and `/` lists Codex's", async () => {
  const claudeCommands: ClaudeCommandList = { list: async () => { throw new Error("Claude Code is not asked for a Codex session"); } };
  const asked: string[] = [];
  const listed: ClaudeCodeCommandList = { commands: [...CODEX_BUILTIN_COMMANDS, { name: "pdf:pdf", description: "Read PDF files", argument_hint: "", aliases: [] }], checked_at: new Date().toISOString(), error: null };
  const codexCommands: CodexCommandList = { list: async (dir) => { asked.push(dir); return listed; } };
  const h = start([{ turns: [[{ say: "好" }]] }], { claudeCommands, codexCommands });
  const id = await h.open();
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { model: "gpt-5.6-luna", effort: "high" })).status).toBe(200);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { effort: "ultra" })).status).toBe(422);
  // Plan mode is Codex's collaboration mode (ADR 0099 addendum 2026-11-17).
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" })).status).toBe(200);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: null })).status).toBe(200);
  // Codex's accounts are its homes (ADR 0099 addendum): one not listed is refused.
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: null })).status).toBe(200);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: "/not/listed" })).status).toBe(422);
  await h.say(id, "你好");
  await h.settled(id);
  expect(h.sent(0, "thread/start")[0]).toMatchObject({ model: "gpt-5.6-luna" });
  expect(h.sent(0, "turn/start")[0]).toMatchObject({ model: "gpt-5.6-luna", effort: "high" });

  const replay = await h.call<AgentReplay>("GET", `/v1/project-sessions/${id}/replay`);
  expect(replay.body).toEqual({ session_id: id, agent_session: "thread-1", source_session: null, calls: [], subagents: [], said: [] });
  const commands = await h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`);
  expect(commands.body).toEqual(listed);
  expect(asked).toEqual([h.dir]);

  // A thread Codex does not have cannot be carried on.
  expect((await h.call("POST", "/v1/project-sessions", { agent: "codex", import: { session_id: "x" } })).status).toBe(404);
  expect((await h.call("POST", "/v1/project-sessions", { agent: "codex", dir: h.dir, config_dir: "/somewhere" })).status).toBe(422);
  expect((await h.call("POST", "/v1/project-sessions", { agent: "opencode", dir: h.dir })).status).toBe(422);
  // The phone reaches the same route.
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "POST", path: "/v1/project-sessions", body: { agent: "codex", dir: "/tmp/x" } })).not.toThrow();
});

test("a terminal Codex thread is listed, carried on with its lines, and branched on the first run; yours stays as it was", async () => {
  const at = Math.floor(Date.parse("2026-11-17T08:00:00Z") / 1000);
  const turn = (id: string, said: string, answer: string, start: number) => ({
    id, status: "completed", startedAt: start, completedAt: start + 9,
    items: [
      { type: "userMessage", id: `${id}-u`, content: [{ type: "text", text: said }] },
      { type: "agentMessage", id: `${id}-c`, text: "Looking.", phase: "commentary" },
      { type: "commandExecution", id: `${id}-x`, command: "ls", status: "completed" },
      { type: "agentMessage", id: `${id}-a`, text: answer, phase: "final_answer" },
    ],
  });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-import-")));
  closes.push(() => rmSync(dir, { recursive: true, force: true }));
  const stored = [
    { id: "term-1", cwd: dir, preview: "Remember the word HERON\nplease", name: null, source: "cli", updatedAt: at, gitInfo: { branch: "main" }, turns: [turn("t1", "Remember the word HERON", "ok", at - 60), turn("t2", "And GULL", "ok too", at - 30)] },
    { id: "term-2", cwd: "/elsewhere", preview: "x", name: "Named in Codex", source: "vscode", updatedAt: at - 100, turns: [] },
    { id: "app-1", cwd: dir, preview: "the app's own", source: "appServer", updatedAt: at + 50, turns: [] },
    { id: "sub-1", cwd: dir, preview: "a subagent", source: "exec", parentThreadId: "term-1", updatedAt: at + 40, turns: [] },
    { id: "exec-1", cwd: dir, preview: "from codex exec", source: "exec", updatedAt: at - 200, turns: [] },
  ];
  // Each ask starts an app-server of its own: the list, the read, then each run.
  const h = start([{ stored, turns: [] }, { stored, turns: [] }, { stored, turns: [[{ say: "HERON and GULL" }]] }, { turns: [[{ say: "again" }]] }]);

  const listed = await h.call<AgentSessionList>("GET", "/v1/runtime/agents/codex/sessions?limit=10");
  expect(listed.status).toBe(200);
  expect(listed.body.error).toBeNull();
  // Yours from Codex's terminal, its extension and `codex exec`, newest first, through every page; no subagent, nothing of the app's.
  expect(listed.body.items.map((item) => [item.session_id, item.title, item.agent, item.config_dir])).toEqual([
    ["term-1", "Remember the word HERON", "codex", null],
    ["term-2", "Named in Codex", "codex", null],
    ["exec-1", "from codex exec", "codex", null],
  ]);
  expect(listed.body.items[0]).toMatchObject({ cwd: dir, git_branch: "main", modified_at: new Date(at * 1000).toISOString() });
  expect(h.sent(0, "thread/list")[0]).toMatchObject({ sourceKinds: ["cli", "vscode", "exec"], archived: false });

  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "codex", import: { session_id: "term-1" } });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({ project_agent: "codex", project_dir: dir, name: "Remember the word HERON" });
  const id = made.body.id;
  expect(h.lines(id).map((line) => [line.kind, line.body])).toEqual([
    ["user", "Remember the word HERON"],
    ["bot", "ok"],
    ["user", "And GULL"],
    ["bot", "ok too"],
    ["system", "从 Codex 会话「Remember the word HERON」接过来：上面 4 条，2 次工具调用没有列出。Codex 记得这些全部内容；终端里的原会话不受影响。"],
  ]);
  // Carried on now, so the next list leaves it out.
  const again = await h.call<AgentSessionList>("GET", "/v1/runtime/agents/codex/sessions?limit=10");
  expect(again.body.items.map((item) => item.session_id)).toEqual(["term-2", "exec-1"]);

  await h.say(id, "Which words?");
  await h.settled(id);
  // The first run branches your thread rather than opening a new one.
  expect(h.sent(2, "thread/fork")).toEqual([expect.objectContaining({ threadId: "term-1", cwd: dir, approvalPolicy: "untrusted", sandbox: "read-only" })]);
  expect(h.sent(2, "thread/start")).toEqual([]);
  expect(h.sent(2, "turn/start")[0]).toMatchObject({ threadId: "thread-1" });
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "HERON and GULL" });
  expect(h.store.projectOf(id)).toMatchObject({ agentSession: "thread-1", source: "term-1" });

  // Later runs resume the branch.
  await h.say(id, "Again?");
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).at(-1)?.body === "again");
  expect(h.sent(3, "thread/resume")).toEqual([expect.objectContaining({ threadId: "thread-1" })]);
  expect(h.sent(3, "thread/fork")).toEqual([]);
  // The phone reaches the list too.
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: "/v1/runtime/agents/codex/sessions", query: { limit: "40" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: "/v1/runtime/agents/opencode/sessions", query: { limit: "40" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: "/v1/runtime/agents/custom/sessions" })).toThrow();
});

test("/new in a carried-on Codex session starts a thread of its own, not another branch of yours", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-import-new-")));
  closes.push(() => rmSync(dir, { recursive: true, force: true }));
  const stored = [{ id: "term-1", cwd: dir, preview: "hi", source: "cli", updatedAt: 1_794_900_000, turns: [{ id: "t1", status: "completed", startedAt: 1_794_900_000, completedAt: 1_794_900_005, items: [{ type: "userMessage", id: "u", content: [{ type: "text", text: "hi" }] }, { type: "agentMessage", id: "a", text: "hello", phase: "final_answer" }] }] }];
  const h = start([{ stored, turns: [] }, { stored, turns: [] }, { turns: [[{ say: "new one" }]] }]);
  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "codex", import: { session_id: "term-1" } });
  expect(made.status).toBe(201);
  const id = made.body.id;
  await h.say(id, "/new");
  await h.settled(id);
  expect(h.store.projectOf(id)).toMatchObject({ agentSession: null, source: null });
  await h.say(id, "fresh start");
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).at(-1)?.body === "new one");
  expect(h.sent(2, "thread/fork")).toEqual([]);
  expect(h.sent(2, "thread/start")).toHaveLength(1);
});

test("/compact compacts Codex's thread in a turn of its own and says it ran; a command names no session", async () => {
  const h = start([{ turns: [] }]);
  const id = await h.open();
  await h.say(id, "/compact");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.sent(0, "thread/compact/start")).toEqual([{ threadId: "thread-1" }]);
  expect(h.sent(0, "turn/start")).toEqual([]);
  expect(h.lines(id)).toEqual([
    { kind: "user", author: "user", body: "/compact" },
    { kind: "system", author: "app", body: "已执行 /compact：Codex 把之前的对话压成了摘要" },
  ]);
  expect(h.events.some((event) => event.event === "agent_run.upsert" && event.activity === "正在压缩上下文")).toBe(true);
  expect(h.store.getSession(id).name).toBeNull();
});

test("Stop interrupts a compaction by the turn Codex named for it", async () => {
  const h = start([{ compactMs: 5_000, turns: [] }]);
  const id = await h.open();
  await h.say(id, "/compact");
  await h.until(() => h.log(0).some((entry) => entry.method === "thread/compact/start"));
  await Bun.sleep(80);
  expect((await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`)).body.status).toBe("stopped");
  await h.until(() => h.sent(0, "turn/interrupt").length === 1);
  expect(h.sent(0, "turn/interrupt")[0]).toEqual({ threadId: "thread-1", turnId: expect.stringMatching(/^compact-/) });
});

test("/review reviews the uncommitted changes, or what you wrote after it: its commands run unasked, its findings are the reply", async () => {
  const h = start([
    { turns: [[{ unasked: "git diff" }, { say: "没发现问题" }]] },
    { turns: [[{ say: "add 用了减号" }]] },
  ]);
  h.store.patchSettings({ permission_mode: "auto" });
  const frames: ToolFrame[] = [];
  h.api.subscribeTools((frame) => frames.push(frame));
  const id = await h.open();
  await h.say(id, "/review");
  await h.settled(id);
  expect(h.sent(0, "review/start")).toEqual([{ threadId: "thread-1", target: { type: "uncommittedChanges" }, delivery: "inline" }]);
  expect(h.sent(0, "turn/start")).toEqual([]);
  expect(h.log(0).some((entry) => entry.asked)).toBe(false);
  expect(frames.map((frame) => [frame.phase, frame.name, frame.command])).toEqual([["started", "shell", "git diff"], ["exited", "shell", "git diff"]]);
  // Its findings are said once: the reply, not words beside its work as well.
  expect(h.events.some((event) => event.event === "agent_run.upsert" && event.partial === "没发现问题")).toBe(false);

  await h.say(id, "/review 看看 calc.py 的 add");
  await h.until(() => h.lines(id).length === 4);
  await h.settled(id);
  expect(h.sent(1, "review/start")).toEqual([{ threadId: "thread-1", target: { type: "custom", instructions: "看看 calc.py 的 add" }, delivery: "inline" }]);
  expect(h.lines(id).map((line) => [line.kind, line.body])).toEqual([
    ["user", "/review"], ["bot", "没发现问题"], ["user", "/review 看看 calc.py 的 add"], ["bot", "add 用了减号"],
  ]);
});

test("/review waits on one card under ask first and starts once approved; denied it says so; read-only refuses it", async () => {
  const h = start([{ turns: [[{ unasked: "git diff" }, { say: "好" }]] }, { turns: [] }, { turns: [] }]);
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = await h.open();
  await h.say(id, "/review");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const card = (await h.run(id))!;
  expect(card.approval).toMatchObject({ kind_key: "codex-review", target: h.dir });
  expect(card.approval?.summary).toContain("review 未提交的改动");
  expect(h.sent(0, "review/start")).toEqual([]);
  expect((await h.call("POST", `/v1/agent-runs/${card.id}/approve`)).status).toBe(200);
  await h.settled(id);
  expect(h.sent(0, "review/start")).toHaveLength(1);
  expect(h.lines(id).at(-1)).toEqual({ kind: "bot", author: "agent", body: "好" });

  await h.say(id, "/review");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  expect((await h.call("POST", `/v1/agent-runs/${(await h.run(id))!.id}/deny`)).status).toBe(200);
  await h.settled(id);
  expect(h.sent(1, "review/start")).toEqual([]);
  expect(h.lines(id).at(-1)).toEqual({ kind: "system", author: "app", body: "没有执行 /review：你拒绝了" });

  h.store.patchSettings({ permission_mode: "read_only" });
  await h.say(id, "/review");
  await h.until(() => h.lines(id).length === 6);
  await h.settled(id);
  expect(h.sent(2, "review/start")).toEqual([]);
  expect(h.lines(id).at(-1)).toEqual({ kind: "system", author: "app", body: "只读模式下不能用 /review：审查时 Codex 自己跑命令，不经过应用" });
});

test("/new opens a new Codex thread: what follows it, and every later line, go there", async () => {
  const h = start([{ turns: [[{ say: "答一" }]] }, { turns: [[{ say: "新的" }]] }, { turns: [[{ say: "接着新的" }]] }, { turns: [] }, { turns: [[{ say: "第三个" }]] }]);
  const id = await h.open();
  await h.say(id, "你好");
  await h.settled(id);
  await h.say(id, "/new 从头来");
  await h.until(() => h.lines(id).length === 5);
  await h.settled(id);
  expect(h.sent(1, "thread/resume")[0]).toMatchObject({ threadId: "thread-1" });
  expect(h.sent(1, "thread/start")[0]).toMatchObject({ cwd: h.dir, approvalPolicy: "untrusted", sandbox: "read-only", ephemeral: false });
  expect(h.sent(1, "turn/start").map(({ collaborationMode: _mode, ...rest }) => rest)).toEqual([{ threadId: "thread-2", input: [{ type: "text", text: "从头来", text_elements: [] }] }]);
  expect(h.store.projectOf(id)?.agentSession).toBe("thread-2");
  expect(h.lines(id).slice(2).map((line) => [line.kind, line.body])).toEqual([
    ["user", "/new 从头来"], ["system", "已执行 /new：Codex 开了一个新会话，从空的上下文重新开始，这里的记录还在"], ["bot", "新的"],
  ]);

  await h.say(id, "再来");
  await h.until(() => h.lines(id).length === 7);
  await h.settled(id);
  expect(h.sent(2, "thread/resume")[0]).toMatchObject({ threadId: "thread-2" });

  // Alone it opens no thread yet: Codex keeps one only once it has had a turn, so the next line's run starts it.
  await h.say(id, "/new");
  await h.until(() => h.lines(id).length === 9);
  await h.settled(id);
  expect(h.sent(3, "thread/start")).toEqual([]);
  expect(h.store.projectOf(id)?.agentSession).toBeNull();
  await h.say(id, "第三句");
  await h.until(() => h.lines(id).length === 11);
  await h.settled(id);
  expect(h.sent(4, "thread/resume")).toEqual([]);
  expect(h.sent(4, "thread/start")).toHaveLength(1);
  expect(h.lines(id).at(-1)).toEqual({ kind: "bot", author: "agent", body: "第三个" });
});

test("a skill named after `/` goes as Codex's own `$` sends one; a command sent mid-turn waits for its end; a name Codex has not got goes as your words", async () => {
  const path = "/skills/hello/SKILL.md";
  const h = start([{ skills: [{ name: "hello", description: "Say hello", path }], turns: [[{ sleep: 300 }, { say: "Ahoy" }], [{ say: "状态" }]] }]);
  const id = await h.open();
  await h.say(id, "/hello 打个招呼");
  await h.until(() => h.sent(0, "turn/start").length === 1);
  await h.say(id, "/status");
  await h.until(() => h.lines(id).length === 4);
  await h.settled(id);
  expect(h.sent(0, "skills/list")).toEqual([{ cwds: [h.dir] }]);
  expect(h.sent(0, "turn/start").map(({ collaborationMode: _mode, ...rest }) => rest)).toEqual([
    { threadId: "thread-1", input: [{ type: "text", text: "$hello 打个招呼", text_elements: [] }, { type: "skill", name: "hello", path }] },
    { threadId: "thread-1", input: [{ type: "text", text: "/status", text_elements: [] }] },
  ]);
  expect(h.sent(0, "turn/steer")).toEqual([]);
  expect(h.lines(id).map((line) => line.body)).toEqual(["/hello 打个招呼", "/status", "Ahoy", "状态"]);
});

test("each Codex call's usage goes in the ledger as a project session's, once; an earlier run's turn a resume repeats is not billed again", async () => {
  const h = start([
    { model: "gpt-5.6-luna", turns: [[
      { usage: { input: 1000, output: 50, cached: 800 } },
      // The same update again bills nothing.
      { usage: { input: 1000, output: 50, cached: 800 } },
      { usage: { input: 2200, output: 120, cached: 1700, last: { input: 1200, output: 70, cached: 900 } } },
      // After a compaction its totals start over; the call is still the last one.
      { usage: { input: 1500, output: 30, cached: 0 } },
      { say: "好" },
    ]] },
    { model: "gpt-5.6-luna", resumedUsage: { input: 1500, output: 30, cached: 0, turnId: "turn-earlier" }, turns: [[{ usage: { input: 400, output: 20, cached: 300 } }, { say: "再好" }]] },
  ]);
  const id = await h.open();
  await h.say(id, "看看");
  await h.settled(id);
  const first = (await h.run(id))!.id;
  await h.say(id, "接着");
  await h.until(async () => (await h.run(id))?.id !== first);
  await h.settled(id);
  const second = (await h.run(id))!.id;

  const rows = h.store.db
    .query<Record<string, unknown>, [string]>(`SELECT * FROM spend WHERE session_id = ? ORDER BY created_at, id`).all(id)
    .map((row) => ({ run: row.turn_id === first ? 1 : row.turn_id === second ? 2 : null, input: row.input_tokens, output: row.output_tokens, cached: row.cached_tokens }));
  expect(rows).toEqual([
    { run: 1, input: 1000, output: 50, cached: 800 },
    { run: 1, input: 1200, output: 70, cached: 900 },
    { run: 1, input: 1500, output: 30, cached: 0 },
    { run: 2, input: 400, output: 20, cached: 300 },
  ]);
  // No Bot, named after the session. Codex reports no price: each row is estimated from the model's public API price (agents/agent-prices.ts), so the cap counts it.
  expect(h.store.db.query(`SELECT DISTINCT kind, purpose, bot_id, session_name, provider_name, model, cost_usd_ticks FROM spend`).all()).toEqual([
    { kind: "turn", purpose: "project", bot_id: null, session_name: "看看", provider_name: "Codex", model: "gpt-5.6-luna", cost_usd_ticks: null },
  ]);
  expect(h.store.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM spend WHERE estimated_cost_usd_ticks IS NULL OR estimated_cost_usd_ticks <= 0`).get()?.n).toBe(0);
});

/** Codex's `request_user_input` as the fake sends it: two questions, options with descriptions. */
const QUESTIONS = [
  { id: "tier", header: "交付级别", question: "这次要达到哪个门槛？", options: [{ label: "可发布预览版 (Recommended)", description: "AppImage 和 deb" }, { label: "正式支持", description: "有承诺" }] },
  { id: "target", header: "目标平台", question: "首批哪个平台？", options: [{ label: "Ubuntu 24.04" }, { label: "Ubuntu 22.04" }] },
];
type AskLine = { id: string; kind: string; body: string; ask?: { options: Array<{ label: string; description?: string | null }>; multi_select: boolean } | null; ask_answer?: { selected: string[]; custom: string | null } | null; taken_as?: string | null };
const asksOf = async (h: ReturnType<typeof start>, id: string) =>
  (await h.call<{ items: AskLine[] }>("GET", `/v1/sessions/${id}/messages`)).body.items.filter((line) => line.kind === "ask").reverse();

test("Codex's questions are cards: each answered on its card, by an option or in your words, and Codex goes on with them", async () => {
  const h = start([{ turns: [[{ questions: QUESTIONS }, { say: "好，按这个做计划。" }]] }]);
  const id = await h.open();
  await h.say(id, "Linux 版要支持该怎么做");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  const waiting = (await h.run(id))!;
  expect(waiting.status).toBe("waiting_approval");
  expect(waiting.approval).toBeNull();
  const [tier, target] = await asksOf(h, id);
  expect(tier).toMatchObject({ body: "这次要达到哪个门槛？", ask: { options: [{ label: "可发布预览版 (Recommended)", description: "AppImage 和 deb" }, { label: "正式支持", description: "有承诺" }], multi_select: false } });
  expect(waiting.asks).toEqual([tier!.id, target!.id]);

  const first = await h.call<AskLine>("POST", `/v1/messages/${tier!.id}/answer`, { selected: ["可发布预览版 (Recommended)"] });
  expect(first.status).toBe(200);
  expect(first.body.ask_answer).toMatchObject({ selected: ["可发布预览版 (Recommended)"], custom: null });
  // One still open: the run waits on it, and Codex has heard nothing yet.
  expect((await h.run(id))).toMatchObject({ status: "waiting_approval", asks: [target!.id] });
  expect(h.log(0).some((entry) => "questions" in entry)).toBe(false);

  expect((await h.call("POST", `/v1/messages/${target!.id}/answer`, { custom: "两个都要" })).status).toBe(200);
  await h.settled(id);
  expect(h.log(0).find((entry) => "questions" in entry)?.answer as unknown).toEqual({ answers: { tier: { answers: ["可发布预览版 (Recommended)"] }, target: { answers: ["两个都要"] } } });
  expect((await h.run(id))).toMatchObject({ status: "completed", asks: [] });
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "好，按这个做计划。" });
  // A card answered once takes no second answer.
  expect((await h.call("POST", `/v1/messages/${tier!.id}/answer`, { selected: ["正式支持"] })).status).toBe(422);
});

test("a line you type while Codex's questions wait answers each of them in your words, and is no turn of its own", async () => {
  const h = start([{ turns: [[{ questions: QUESTIONS }, { say: "收到。" }]] }]);
  const id = await h.open();
  await h.say(id, "怎么做");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  const typed = await h.say(id, "都选推荐的");
  await h.settled(id);
  expect(h.log(0).find((entry) => "questions" in entry)?.answer as unknown).toEqual({ answers: { tier: { answers: ["都选推荐的"] }, target: { answers: ["都选推荐的"] } } });
  expect((await asksOf(h, id)).map((ask) => ask.ask_answer?.custom)).toEqual(["都选推荐的", "都选推荐的"]);
  expect(h.store.getMessage(typed.body.id).taken_as).toBe("answer");
  expect(h.sent(0, "turn/start")).toHaveLength(1);
  expect(h.sent(0, "turn/steer")).toHaveLength(0);
});

test("Stop while Codex's questions wait leaves cards that take no answer; the run waits on nothing", async () => {
  const h = start([{ turns: [[{ questions: QUESTIONS }, { say: "不该到这" }]] }]);
  const id = await h.open();
  await h.say(id, "怎么做");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body).toMatchObject({ status: "stopped", asks: [] });
  await h.api.projects.idle();
  const [tier] = await asksOf(h, id);
  expect((await h.call("POST", `/v1/messages/${tier!.id}/answer`, { selected: ["正式支持"] })).status).toBe(422);
  expect(tier!.ask_answer ?? null).toBeNull();
  expect(h.lines(id).some((line) => line.body === "不该到这")).toBe(false);
});

test("a question Codex marks secret gets no card, only a line saying it asked; options a card cannot hold are trimmed", async () => {
  const many = Array.from({ length: 10 }, (_, index) => ({ label: index === 1 ? "选项 0" : `选项 ${index}` }));
  const h = start([{ turns: [[{ questions: [
    { id: "token", header: "Token", question: "你的 API key？", isSecret: true, options: null },
    { id: "one", question: "只有一个选项？", options: [{ label: "唯一" }] },
    { id: "many", question: "选一个", options: [{ label: "选项 0" }, ...many] },
  ] }, { say: "好" }]] }]);
  const id = await h.open();
  await h.say(id, "开始");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  expect(h.lines(id).some((line) => line.kind === "system" && line.body.includes("Token"))).toBe(true);
  const [one, many8] = await asksOf(h, id);
  // One option is no choice: a question for your words.
  expect(one!.ask ?? null).toBeNull();
  expect(many8!.ask?.options.map((option) => option.label)).toEqual(["选项 0", "选项 2", "选项 3", "选项 4", "选项 5", "选项 6", "选项 7", "选项 8"]);
  expect((await h.call("POST", `/v1/messages/${one!.id}/answer`, { custom: "随便" })).status).toBe(200);
  expect((await h.call("POST", `/v1/messages/${many8!.id}/answer`, { selected: ["选项 3"] })).status).toBe(200);
  await h.settled(id);
  expect(h.log(0).find((entry) => "questions" in entry)?.answer as unknown).toEqual({ answers: { one: { answers: ["随便"] }, many: { answers: ["选项 3"] } } });
});

test("with the consultant switch on, Codex reads whom to ask after your line, and your line stays as typed (ADR 0116 addendum)", async () => {
  const h = start([{ turns: [[{ say: "ok" }]] }]);
  const id = await h.open();
  h.store.tuneProjectSession(id, { consult: { on: true, members: [{ agent: "grok", model: null, effort: null }] } });
  await h.say(id, "看看方案");
  await h.settled(id);
  const text = (h.sent(0, "turn/start")[0]!.input as Array<{ type: string; text?: string }>).find((part) => part.type === "text")?.text ?? "";
  expect(text).toStartWith("看看方案\n\n[参谋开着]");
  expect(text).toContain("1. Grok —— 新请： agent=grok");
  expect(h.lines(id)[0]!.body).toBe("看看方案");
});

test("editing a sent message in a Codex project session updates queued lines in place and notifies Codex for already-read lines", async () => {
  const h = start([
    { turns: [[{ sleep: 500 }, { say: "第一句完成" }], [{ say: "第二句完成" }]] },
    { turns: [[{ say: "收到修改" }]] },
  ]);
  const id = await h.open();
  const first = await h.say(id, "先做第一件事");
  await h.until(() => h.sent(0, "turn/start").length === 1);
  // Queue a command and a follow-up line behind it so the follow-up waits in live.queue.
  await h.say(id, "/compact");
  const queued = await h.say(id, "第二件事初版");
  expect((await h.call("PATCH", `/v1/messages/${queued.body.id}`, { body: "第二件事改版" })).status).toBe(200);
  await h.settled(id);

  const turns0 = h.sent(0, "turn/start").map((params) => (params.input as Array<{ type: string; text?: string }>).map((part) => part.text ?? "").join(""));
  expect(turns0).toEqual(["先做第一件事", "第二件事改版"]);

  // Editing an already-read line starts a new run resuming the thread with a correction note.
  expect((await h.call("PATCH", `/v1/messages/${first.body.id}`, { body: "先做第一件事（补充）" })).status).toBe(200);
  await h.until(async () => h.sent(1, "turn/start").length === 1 && (await h.run(id))?.status === "completed");
  const corr = ((h.sent(1, "turn/start")[0]!.input as Array<{ type: string; text?: string }>).find((part) => part.type === "text")?.text) ?? "";
  expect(corr).toContain("先做第一件事（补充）");
  expect(corr).toContain("先做第一件事");
});

test("once a mail was quoted into the session, Codex's commands wait on your card under allow all too (ADR 0126)", async () => {
  const h = start([{ turns: [[{ command: "npm test" }, { say: "好" }]] }]);
  h.store.patchSettings({ permission_mode: "allow_all" });
  const id = await h.open();
  await h.say(id, QUOTED_MAIL);
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  expect((await h.run(id))?.approval).toMatchObject({ kind_key: "shell" });
  expect((await h.call("POST", `/v1/agent-runs/${(await h.run(id))!.id}/approve`)).status).toBe(200);
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
});
