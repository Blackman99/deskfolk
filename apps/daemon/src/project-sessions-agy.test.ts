/**
 * Project sessions on Antigravity (ADR 0111), through the local API: a stand-in `agy acp`
 * (`fixtures/agents/fake-agy.ts`) plays one script per process the app starts — each run's, and
 * each listing or read of your sessions — and logs what it was sent and how it was answered.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_KINDS, PLAN_APPROVAL_KIND, type AgentRun, type AgentSessionList, type AgentStatus, type AgentUsageWindow, type ClaudeCodeCommandList, type SessionDetail, type ToolFrame } from "@real-bot/protocol";
import { ulid } from "./ids";
import { createLocalApi } from "./local-api";
import { mountedAgentMcp } from "./agent-mcp/bridge";
import { agyCommandList } from "./agents/agy-acp";
import { agyBrainDir } from "./engine/agent/drivers/agy";
import { createCommandMemory } from "./project-acp";
import { agyResetOf, overstepLine } from "./project-runner-agy";
import { validateBusiness } from "./remote/routes";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";

const FAKE = join(import.meta.dir, "fixtures", "agents", "fake-agy.ts");
const closes: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (closes.length) await closes.pop()!(); });

type Script = Record<string, unknown> & { prompts: unknown[][] };
type Entry = Record<string, unknown> & { method?: string; params?: Record<string, unknown>; notification?: string; asked?: string; answer?: { outcome?: { optionId?: string } }; argv?: string[] };

function start(scripts: Script[], opts: { version?: string; quota?: AgentUsageWindow[] } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-project-")));
  const logDir = realpathSync(mkdtempSync(join(tmpdir(), "agy-project-log-")));
  const store = new Store({ endpointKey: memoryKeyStore() });
  let runs = 0;
  let quotaAsks = 0;
  const discarded: Array<{ args: string[]; sessionId: string }> = [];
  const frames: ToolFrame[] = [];
  const api = createLocalApi({
    store, token: "agy-test", schedule: false, projectSettleMs: 60,
    agentDescribe: async (runner, custom): Promise<AgentStatus> => ({
      runner, custom_id: custom?.id ?? null, label: runner === "custom" && custom ? custom.name : AGENT_KINDS[runner].label,
      path: runner === "antigravity" ? process.execPath : null, source: runner === "antigravity" ? "known" : null, version: null,
      logged_in: runner === "antigravity" ? true : null, auth: null, login_command: null, models: [], default_model: null,
      proxy: null, proxy_source: null, checked_at: new Date().toISOString(), error: null,
    }),
    projectAgyVersion: async () => opts.version ?? "1.5.10",
    // `agy -p "/quota"` as a failed prompt asks it: no window used up unless the test says so.
    projectAgyQuota: async () => {
      quotaAsks += 1;
      return opts.quota ?? [];
    },
    projectAgyDiscard: async (agy, sessionId) => { discarded.push({ args: agy.args, sessionId }); },
    projectAgy: async () => {
      const index = runs++;
      return {
        ok: true, executable: process.execPath, source: "known", args: [FAKE, "acp"], proxy: null,
        env: { ...process.env as Record<string, string>, FAKE_AGY_SCRIPT: JSON.stringify(scripts[index] ?? { prompts: [] }), FAKE_AGY_LOG: join(logDir, `run-${index}.log`) },
      };
    },
  });
  api.subscribeTools((frame) => frames.push(frame));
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
      headers: { Authorization: "Bearer agy-test", "Content-Type": "application/json", ...(method === "GET" ? {} : { "Idempotency-Key": ulid() }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const open = async () => {
    const made = await call<SessionDetail>("POST", "/v1/project-sessions", { agent: "antigravity", dir });
    expect(made.status).toBe(201);
    return made.body.id;
  };
  const say = (sessionId: string, body: string) => call<{ id: string }>("POST", `/v1/sessions/${sessionId}/messages`, { body });
  const run = async (sessionId: string) => (await call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sessionId}/run`)).body.run;
  const until = async (check: () => Promise<boolean> | boolean, tries = 500) => {
    for (let i = 0; i < tries; i += 1) {
      if (await check()) return;
      await Bun.sleep(10);
    }
    throw new Error("timed out");
  };
  const settled = (sessionId: string) => until(async () => ["completed", "failed", "stopped"].includes((await run(sessionId))?.status ?? ""));
  const log = (index: number): Entry[] => {
    const file = join(logDir, `run-${index}.log`);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry) : [];
  };
  const sent = (index: number, method: string) => log(index).filter((entry) => entry.method === method && entry.params).map((entry) => entry.params!);
  const lines = (sessionId: string) => store.db
    .query<{ kind: string; author: string; body: string }, [string]>(`SELECT kind, author, body FROM messages WHERE session_id = ? ORDER BY message_seq`).all(sessionId);
  return { store, api, dir, frames, call, open, say, run, until, settled, log, sent, lines, quotaAsks: () => quotaAsks, discarded };
}

test("an Antigravity session: your own agy in its directory with the app's consult tool only; later lines resume its session", async () => {
  const h = start([{ prompts: [[{ say: "Hello " }, { say: "there." }]], commands: [{ name: "compact", description: "Compact" }] }, { prompts: [[{ say: "Again." }]] }]);
  const id = await h.open();
  await h.say(id, "hi");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "Hello there." });
  // `agy acp` with its terminal sandbox on, offered no file system and no terminal, in the session's directory.
  expect(h.log(0)[0]?.argv).toEqual(["acp", "--sandbox"]);
  expect(h.sent(0, "initialize")[0]).toMatchObject({ clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  expect(h.sent(0, "session/new")).toEqual([{ cwd: h.dir, mcpServers: [expect.objectContaining({ name: "deskfolk" })] }]);
  expect(h.store.projectOf(id)?.agentSession).toBe("agy-session-1");
  // Only your line goes: no instructions of the app's.
  expect(h.sent(0, "session/prompt")[0]).toEqual({ sessionId: "agy-session-1", prompt: [{ type: "text", text: "hi" }] });
  // The commands it offered are the session's `/` list now.
  const commands = await h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`);
  expect(commands.body.commands.map((one) => one.name)).toEqual(["compact"]);
  // Spend: tokens, under the run.
  const spend = h.store.db.query<{ provider_name: string; input_tokens: number }, []>(`SELECT provider_name, input_tokens FROM spend WHERE purpose = 'project'`).all();
  expect(spend).toEqual([{ provider_name: "Antigravity", input_tokens: 100 }]);

  await h.say(id, "more");
  await h.until(async () => (await h.run(id))?.status === "completed" && h.lines(id).at(-1)?.body === "Again.");
  expect(h.sent(1, "session/resume")).toEqual([{ sessionId: "agy-session-1", cwd: h.dir, mcpServers: [expect.objectContaining({ name: "deskfolk" })] }]);
  expect(h.sent(1, "session/new")).toEqual([]);
});

test("the model and plan mode reach agy's session; effort and account are refused, and a legacy stored effort reads as null", async () => {
  const h = start([{ prompts: [[{ say: "ok" }]] }]);
  const id = await h.open();
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { model: "gemini-3.8-flash-low", mode: "plan" })).status).toBe(200);
  const badEffort = await h.call<{ error?: { message?: string } }>("PATCH", `/v1/project-sessions/${id}`, { effort: "medium" });
  expect(badEffort.status).toBe(422);
  expect(badEffort.body.error?.message).toContain("takes no effort level");
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { effort: null })).status).toBe(200);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { config_dir: "/x" })).status).toBe(422);
  // A row saved before Antigravity dropped separate efforts still reads cleanly as null.
  h.store.db.run("UPDATE sessions SET project_effort = 'high' WHERE id = ?", [id]);
  expect(h.store.projectOf(id)?.effort).toBeNull();
  expect(h.store.getSession(id).project_effort).toBeNull();
  expect(h.store.listSessions().find((s) => s.id === id)?.project_effort).toBeNull();
  await h.say(id, "plan something");
  await h.settled(id);
  expect(h.sent(0, "session/set_model")).toEqual([{ sessionId: "agy-session-1", modelId: "gemini-3.8-flash-low" }]);
  expect(h.sent(0, "session/set_config_option")).toEqual([
    { sessionId: "agy-session-1", configId: "mode", value: "plan" },
  ]);
});

test("a call agy makes without asking is checked as it starts: the mode lets it through, or the turn stops there", async () => {
  const h = start([
    { prompts: [[{ tool: { kind: "edit", title: "note.txt", rawInput: { Path: "note.txt", Content: "x" } } }, { say: "Done." }]] },
    { prompts: [[{ tool: { kind: "edit", title: "note.txt", rawInput: { Path: "note.txt", Content: "x" }, holdMs: 30 } }, { say: "Done." }]] },
  ]);
  const id = await h.open();
  // Under auto it goes through, as a tool frame with where it works.
  await h.say(id, "write it");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.frames.filter((frame) => frame.name === "write_file").map((frame) => frame.phase)).toEqual(["started", "exited"]);
  // Under ask first it cannot be asked any more: the turn stops and says so.
  h.store.patchSettings({ permission_mode: "ask_first" });
  await h.say(id, "write it again");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.log(1).some((entry) => entry.notification === "session/cancel")).toBe(true);
  expect(h.lines(id).at(-1)?.body).toStartWith("Antigravity 没先问就做了「note.txt」");
});

test("a command that cds and builds elsewhere in its list may still keep a script in agy's own folder for the session", async () => {
  const brain = agyBrainDir("agy-session-1", homedir());
  const command = `cd /tmp && V=$(git rev-parse HEAD) && echo "$V" && python3 -c 'import pathlib; pathlib.Path("${brain}/scratch/deploy.sh").write_text("x")'`;
  const h = start([{ prompts: [[{ tool: { kind: "execute", title: "deploy", rawInput: { CommandLine: command } } }, { say: "Wrote it." }]] }]);
  const id = await h.open();
  await h.say(id, "deploy to test");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(false);
  expect(h.lines(id).at(-1)?.body).toBe("Wrote it.");
});

test("agy reads Claude Code's session records as any folder outside; a write there still stops the turn", async () => {
  // As agy ran it on 2026-11-23, asked why Claude's context showed 200k.
  const command = `python3 -c '\nimport glob, os\nfiles = sorted(glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")), key=os.path.getmtime, reverse=True)[:5]\nfor f in files:\n    print(f)\n'`;
  const h = start([
    { prompts: [[{ tool: { kind: "execute", title: "transcripts", rawInput: { CommandLine: command } } }, { tool: { kind: "read", title: "a.jsonl", rawInput: { AbsolutePath: join(homedir(), ".claude", "projects", "-x", "a.jsonl") } } }, { say: "Read them." }]] },
    { prompts: [[{ tool: { kind: "edit", title: "a.jsonl", rawInput: { Path: join(homedir(), ".claude", "projects", "-x", "a.jsonl"), Content: "{}" } } }, { say: "Changed it." }]] },
  ]);
  const id = await h.open();
  await h.say(id, "why 200k?");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(false);
  expect(h.lines(id).at(-1)?.body).toBe("Read them.");
  await h.say(id, "fix the file");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.lines(id).at(-1)?.body).toBe("Antigravity 没先问就做了「a.jsonl」（本机 Agent 自己的设置和凭据碰不得），这一轮停在这里；那一步可能已经执行了");
});

test("agy uses its own folder as in its terminal: the skills it ships with, its settings, what signs it in; another agent's sign-in still stops the turn", async () => {
  // As agy reported them: the read stopped late on 2026-11-23 (asked about the plan's tier in the usage), and where it looked next.
  const guide = join(homedir(), ".gemini", "antigravity-cli", "builtin", "skills", "antigravity_guide");
  const settings = "ls -la ~/.gemini/ ~/.gemini/antigravity-cli/ 2>/dev/null; cat ~/.gemini/antigravity-cli/settings.json ~/.gemini/settings.json 2>/dev/null | head -n 60 || true";
  const h = start([
    { prompts: [[
      { tool: { kind: "read", title: "File ../../.gemini/antigravity-cli/builtin/skills/antigravity_guide/SKILL.md", rawInput: { Path: join(guide, "SKILL.md") }, locations: [{ path: join(guide, "SKILL.md") }] } },
      { tool: { kind: "execute", title: settings, rawInput: { CommandLine: settings, WaitMsBeforeAsync: 5000 } } },
      { tool: { kind: "read", title: "File cli.md", rawInput: { Path: join(guide, "references", "cli.md") } } },
      { tool: { kind: "execute", title: "cat ~/.gemini/oauth_creds.json", rawInput: { CommandLine: "cat ~/.gemini/oauth_creds.json" } } },
      { tool: { kind: "execute", title: "accounts", rawInput: { CommandLine: "cat ~/.gemini/google_accounts.json ~/.gemini/antigravity-cli/state.json" } } },
      { say: "The tier is not in any of these." },
    ]] },
    { prompts: [[{ tool: { kind: "read", title: "File auth.json", rawInput: { Path: join(homedir(), ".codex", "auth.json") } } }, { say: "Read it." }]] },
  ]);
  const id = await h.open();
  await h.say(id, "用量里看不到 antigravity 的级别");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(false);
  expect(h.lines(id).at(-1)?.body).toBe("The tier is not in any of these.");
  await h.say(id, "看看 Codex 的登录文件");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.lines(id).at(-1)?.body).toBe("Antigravity 没先问就做了「File auth.json」（本机 Agent 自己的设置和凭据碰不得），这一轮停在这里；那一步可能已经执行了");
});

test("agy reads back from the keychain what you gave it to keep; an agent's sign-in there still stops the turn, in words of its own", async () => {
  // As agy ran them on 2026-11-26, each stopping the turn: the test account it was told to keep, read back
  // for a script in its own notes; then, asked to fix that, the tool's own help.
  const brain = agyBrainDir("agy-session-1", homedir());
  const kept = `ADMIN_EMAIL='admin@example.com' ADMIN_PASSWORD="$(security find-generic-password -w -s 'shop-admin-test' -a 'admin@example.com')" python3 ${brain}/scratch/e2e_verify_test.py`;
  const help = `security find-generic-password -h 2>&1 ; echo "---" ; ps aux | grep -E "real-bot|dev-runtime|deskfolk" | grep -v grep || true`;
  const claude = "security find-generic-password -s 'Claude Code-credentials' -w";
  const h = start([
    { prompts: [[{ tool: { kind: "execute", title: "e2e", rawInput: { CommandLine: kept } } }, { tool: { kind: "execute", title: "help", rawInput: { CommandLine: help } } }, { say: "The test passed." }]] },
    { prompts: [[{ tool: { kind: "execute", title: "claude", rawInput: { CommandLine: claude } } }, { say: "Read it." }]] },
  ]);
  const id = await h.open();
  await h.say(id, "你帮我搞就行，记下来这个账号");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(false);
  expect(h.lines(id).at(-1)?.body).toBe("The test passed.");
  await h.say(id, "看看 Claude Code 是怎么登录的");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  expect(h.lines(id).at(-1)?.body).toBe(`Antigravity 没先问就做了「${claude}」（钥匙串里 Agent 的登录和应用自己的密钥碰不得），这一轮停在这里；那一步可能已经执行了`);
});

test("a call agy already made is not stopped over advice on how to make it; asked first, the advice is a no", async () => {
  // A search of the whole disk and a path that is nowhere: refusals written for an agent that has not acted yet.
  const search = { kind: "execute", title: "search", rawInput: { CommandLine: "grep -rn TODO /" } };
  const h = start([
    { prompts: [[{ tool: search }, { tool: { kind: "read", title: "File notes.md", rawInput: { Path: "/zz-no-such-top-folder/notes.md" } } }, { say: "Looked." }]] },
    { prompts: [[{ ask: search }, { say: "Not searched." }]] },
  ]);
  const id = await h.open();
  await h.say(id, "find the TODOs");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(false);
  expect(h.lines(id).at(-1)?.body).toBe("Looked.");
  await h.say(id, "again");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("completed");
  expect(h.log(1).find((entry) => entry.asked)?.answer).toEqual({ outcome: { outcome: "selected", optionId: "no" } } as never);
  expect(h.lines(id).at(-1)?.body).toBe("Not searched.");
});

test("what agy asks about is answered by the rules, on a card under ask first", async () => {
  const h = start([{ prompts: [[{ ask: { kind: "execute", title: "npm test", rawInput: { CommandLine: "npm test" } } }, { say: "Tested." }]] }]);
  h.store.patchSettings({ permission_mode: "ask_first" });
  const id = await h.open();
  await h.say(id, "test it");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval");
  const card = (await h.run(id))!;
  expect(card.approval).toMatchObject({ kind_key: "shell", summary: "shell npm test" });
  expect((await h.call("POST", `/v1/agent-runs/${card.id}/approve`)).status).toBe(200);
  await h.settled(id);
  expect(h.log(0).find((entry) => entry.asked)?.answer).toEqual({ outcome: { outcome: "selected", optionId: "yes" } } as never);
  expect(h.lines(id).at(-1)?.body).toBe("Tested.");
});

test("in plan mode its plan is a card: approved, plan mode goes off and agy is told to carry it out", async () => {
  // The plan goes into agy's own folder for its session, which no mode stops.
  const brain = agyBrainDir("agy-session-1", homedir());
  const h = start([{ prompts: [
    [{ tool: { kind: "edit", title: "plan", rawInput: { Path: join(brain, "plan.md"), Content: "# Plan\n\n1. do it", ArtifactMetadata: { RequestFeedback: true } } } }, { say: "Please review the plan." }],
    [{ say: "Carried out." }],
  ] }]);
  h.store.patchSettings({ permission_mode: "read_only" });
  const id = await h.open();
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" })).status).toBe(200);
  await h.say(id, "plan it");
  await h.until(async () => (await h.run(id))?.status === "waiting_approval" || (await h.run(id))?.status === "failed");
  const card = (await h.run(id))!;
  expect(card.status).toBe("waiting_approval");
  expect(card.approval).toMatchObject({ kind_key: PLAN_APPROVAL_KIND, summary: "# Plan\n\n1. do it" });
  expect(h.lines(id).at(-1)?.body).toBe("Please review the plan.");
  expect((await h.call("POST", `/v1/agent-runs/${card.id}/approve`)).status).toBe(200);
  await h.settled(id);
  expect(h.store.projectOf(id)?.mode).toBeNull();
  expect(h.sent(0, "session/prompt")[1]).toMatchObject({ prompt: [{ type: "text", text: "计划已批准，现在按计划去做。" }] });
  expect(h.lines(id).at(-1)?.body).toBe("Carried out.");
});

test("a command sent to the background keeps the run open as a task; its end and what agy says after it close the run", async () => {
  const h = start([{ afterSay: "It finished: done-sleeping.", prompts: [[{ tool: { kind: "execute", title: "sleep", rawInput: { CommandLine: "sleep 1 && echo done-sleeping", toolSummary: "Sleep in background" }, background: 150, output: "done-sleeping" } }, { say: "Started it." }]] }]);
  const id = await h.open();
  await h.say(id, "start it");
  await h.until(async () => (await h.run(id))?.idle === true);
  const going = (await h.run(id))!;
  expect(going.status).toBe("running");
  expect(going.tasks?.map((task) => [task.kind, task.status, task.description, task.command])).toEqual([["shell", "running", "Sleep in background", "sleep 1 && echo done-sleeping"]]);
  expect(h.lines(id).at(-1)?.body).toBe("Started it.");
  await h.settled(id);
  const over = (await h.run(id))!;
  expect(over.status).toBe("completed");
  expect(over.tasks?.[0]).toMatchObject({ status: "completed" });
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "It finished: done-sleeping." });
  // The finished command's output opens from the tasks list.
  const tasks = await h.call<{ tasks: Array<{ output?: string | null }> }>("GET", `/v1/project-sessions/${id}/tasks`);
  expect(tasks.body.tasks[0]?.output).toContain("done-sleeping");
});

test("a call agy makes by itself after a background command ended is checked too: one the mode refuses ends the run", async () => {
  const h = start([{ afterTool: { kind: "edit", title: "settings", rawInput: { Path: join(homedir(), ".claude", "zz-agy-test.json"), Content: "{}" } },
    prompts: [[{ tool: { kind: "execute", title: "sleep", rawInput: { CommandLine: "sleep 1" }, background: 100 } }, { say: "Started." }]] }]);
  const id = await h.open();
  await h.say(id, "start it");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  // Why, in your words: the rules' own reason is written for the agent.
  expect(h.lines(id).at(-1)?.body).toBe("Antigravity 没先问就做了「settings」（本机 Agent 自己的设置和凭据碰不得），这一轮停在这里；那一步可能已经执行了");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(true);
});

test("a long step a stopped turn names goes under the line's words, whole", () => {
  const command = `cd /work && pnpm run build && python3 -c '\nprint("${"x".repeat(150)}")\n'`;
  expect(overstepLine(command, "权限模式要求先问你", false)).toBe(`Antigravity 没先问就做了下面这一步（权限模式要求先问你），这一轮停在这里；那一步可能已经执行了：\n${command}`);
  expect(overstepLine("npm test", "the permission mode asks first", true)).toBe("Antigravity went ahead with npm test without asking (the permission mode asks first); the turn was stopped there, and that step may have run already");
});

test("a terminal agy session is listed without the app's own, carried on in that same session, and only once", async () => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "agy-ws-")));
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "agy-term-")));
  closes.push(() => { rmSync(ws, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); });
  const sessions = [
    { sessionId: "term-1", cwd: elsewhere, title: "Fix the build", updatedAt: "2026-11-17T08:00:00Z", history: [{ user: "Fix the build" }, { tool: { kind: "execute", rawInput: { CommandLine: "npm run build" } } }, { agent: "Fixed it." }] },
    { sessionId: "bot-1", cwd: ws, title: "# 人设", updatedAt: "2026-11-17T09:00:00Z", history: [] },
    { sessionId: "bot-2", cwd: elsewhere, title: "# Profile", updatedAt: "2026-11-17T09:30:00Z", history: [] },
    { sessionId: "ws-1", cwd: join(ws, "sub"), title: "In the workspace", updatedAt: "2026-11-17T07:00:00Z", history: [] },
  ];
  mkdirSync(join(ws, "sub"));
  const h = start([{ sessions, prompts: [] }, { sessions, prompts: [] }, { sessions, prompts: [[{ say: "Still fixed." }]] }]);
  expect((await h.call("PATCH", "/v1/settings", { workspace_path: ws })).status).toBe(200);
  const listed = await h.call<AgentSessionList>("GET", "/v1/runtime/agents/antigravity/sessions?limit=10");
  expect(listed.body.items.map((item) => [item.session_id, item.title, item.agent])).toEqual([["term-1", "Fix the build", "antigravity"]]);

  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "antigravity", import: { session_id: "term-1" } });
  expect(made.status).toBe(201);
  const id = made.body.id;
  expect(h.lines(id).map((line) => [line.kind, line.body])).toEqual([
    ["user", "Fix the build"],
    ["bot", "Fixed it."],
    ["system", "从 Antigravity 会话「Fix the build」接过来：上面 2 条，1 次工具调用没有列出。接着的是终端里同一个 Antigravity 会话：这里说的话在终端里也看得到，别在两边同时说。"],
  ]);
  expect(h.store.projectOf(id)).toMatchObject({ agentSession: "term-1", source: "term-1", dir: elsewhere });
  // Twice would be two sessions here writing one of agy's.
  expect((await h.call("POST", "/v1/project-sessions", { agent: "antigravity", import: { session_id: "term-1" } })).status).toBe(409);

  await h.say(id, "still?");
  await h.settled(id);
  expect(h.sent(2, "session/resume")).toEqual([{ sessionId: "term-1", cwd: elsewhere, mcpServers: [expect.objectContaining({ name: "deskfolk" })] }]);
  expect(h.lines(id).at(-1)?.body).toBe("Still fixed.");
  expect(() => validateBusiness({ v: 1, id: ulid(), method: "GET", path: "/v1/runtime/agents/antigravity/sessions" })).not.toThrow();
});

test("agy's own failure lines fail the run; Stop keeps what it had said; an agy too old is not started", async () => {
  const h = start([
    { prompts: [[{ say: "⚠ API error (attempt 1): UNAVAILABLE (code 503): No capacity\n⚠ Our servers are busy." }]] },
    { prompts: [[{ say: "Working on it…" }, { hang: true }]] },
  ]);
  const id = await h.open();
  await h.say(id, "go");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  // Its "⚠" lines are the failure line's words only: not kept as a line of its own as well.
  expect(h.lines(id).map((line) => [line.kind, line.body])).toEqual([["user", "go"], ["system", "Antigravity 出错停下了：Our servers are busy."]]);

  await h.say(id, "go again");
  await h.until(async () => (await h.run(id))?.partial === "Working on it…");
  const live = (await h.run(id))!;
  expect((await h.call("POST", `/v1/agent-runs/${live.id}/stop`)).status).toBe(200);
  await h.settled(id);
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "Working on it…" });
  await h.until(() => h.log(1).some((entry) => entry.notification === "session/cancel"));

  const old = start([{ prompts: [] }], { version: "agy 1.5.2" });
  const oldId = await old.open();
  await old.say(oldId, "hi");
  await old.settled(oldId);
  expect(old.lines(oldId).at(-1)?.body).toContain("1.5.4");
});

test("a mid-turn agy ⚠ failure after earlier words keeps the words cleanly, fails the run, and still checks quota; a model's own trailing ⚠ note completes normally", async () => {
  const end = Date.now() + 3_600_000;
  // 1) Progress text, then a tool call, then a 404 (or any agy ⚠ wording) on the next step.
  const afterTool = start([
    {
      prompts: [[
        { say: "正在收尾最后两项验证。" },
        { tool: { kind: "read", title: "note.txt", rawInput: { Path: "note.txt" } } },
        { say: "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n" },
      ]],
    },
    {
      prompts: [[
        { say: "已读取配置。" },
        { tool: { kind: "read", title: "note.txt", rawInput: { Path: "note.txt" } } },
        { say: "\n⚠ Some new upstream failure wording.\n" },
      ]],
    },
  ]);
  const id1 = await afterTool.open();
  await afterTool.say(id1, "go");
  await afterTool.settled(id1);
  expect((await afterTool.run(id1))).toMatchObject({ status: "failed", error: "NOT_FOUND (code 404): Requested entity was not found." });
  expect(afterTool.lines(id1).map((line) => [line.kind, line.body])).toEqual([
    ["user", "go"],
    ["bot", "正在收尾最后两项验证。"],
    ["system", "Antigravity 出错停下了：NOT_FOUND (code 404): Requested entity was not found."],
  ]);
  await afterTool.say(id1, "go again");
  await afterTool.until(async () => (await afterTool.run(id1))?.error === "Some new upstream failure wording.");
  expect(afterTool.lines(id1).slice(-2).map((line) => [line.kind, line.body])).toEqual([
    ["bot", "已读取配置。"],
    ["system", "Antigravity 出错停下了：Some new upstream failure wording."],
  ]);

  // 2) Mid-stream known agy error without a tool event in between, with the model's quota group used up: keeps progress and schedules pickup.
  const midStreamQuota = start([{
    prompts: [[
      { say: "正在检查……\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n" },
    ]],
  }], { quota: [window("Gemini Models", 300, 100, end)] });
  const id2 = await midStreamQuota.open();
  await midStreamQuota.say(id2, "check");
  await midStreamQuota.settled(id2);
  expect((await midStreamQuota.run(id2))?.status).toBe("failed");
  expect(midStreamQuota.lines(id2).map((line) => line.kind)).toEqual(["user", "bot", "system"]);
  expect(midStreamQuota.lines(id2)[1]?.body).toBe("正在检查……");
  expect(midStreamQuota.lines(id2)[2]?.body).toContain("自动接着做");
  expect(midStreamQuota.store.projectResumes().map((row) => row.session_id)).toEqual([id2]);

  // 3) Failure emitted after a background command finishes (outside session/prompt) also fails cleanly.
  const afterBg = start([{
    afterSay: "任务已结束。\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n",
    prompts: [[
      { tool: { kind: "execute", title: "sleep", rawInput: { CommandLine: "sleep 1" }, background: 80, output: "ok" } },
      { say: "Started." },
    ]],
  }]);
  const id3 = await afterBg.open();
  await afterBg.say(id3, "run bg");
  await afterBg.settled(id3);
  expect(await afterBg.run(id3)).toMatchObject({ status: "failed", error: "NOT_FOUND (code 404): Requested entity was not found." });
  expect(afterBg.lines(id3).map((line) => [line.kind, line.body])).toEqual([
    ["user", "run bg"],
    ["bot", "Started."],
    ["bot", "任务已结束。"],
    ["system", "Antigravity 出错停下了：NOT_FOUND (code 404): Requested entity was not found."],
  ]);

  // 4) A normal reply ending with the model's own ⚠ warning is NOT misclassified as an agy failure.
  const normalWarn = start([{
    prompts: [[
      { tool: { kind: "read", title: "a.ts", rawInput: { Path: "a.ts" } } },
      { say: "改好了。\n\n⚠ 注意：还需要重启一次守护进程。" },
    ]],
  }]);
  const id4 = await normalWarn.open();
  await normalWarn.say(id4, "fix");
  await normalWarn.settled(id4);
  expect((await normalWarn.run(id4))?.status).toBe("completed");
  expect(normalWarn.lines(id4).map((line) => [line.kind, line.body])).toEqual([
    ["user", "fix"],
    ["bot", "改好了。\n\n⚠ 注意：还需要重启一次守护进程。"],
  ]);
});

/** One `/quota` window as `readAgyQuota` gives it. */
const window = (model: string, minutes: number, percent: number, at: number): AgentUsageWindow => ({ model, minutes, percent, resets_at: new Date(at).toISOString() });

test("the session's group of models used up by /quota: it picks up once the last of its used-up windows resets, a past one or another group's aside", () => {
  const now = Date.parse("2026-11-23T10:00:00Z");
  const fiveHours = now + 3 * 3_600_000;
  const week = now + 4 * 86_400_000;
  const windows = [
    window("Gemini Models", 300, 100, fiveHours),
    window("Gemini Models", 10_080, 100, week),
    window("Claude and GPT models", 300, 100, now + 3_600_000),
    window("Claude and GPT models", 10_080, 20, week),
  ];
  expect(agyResetOf(windows, "gemini-3.8-flash-high", now)).toBe(week);
  expect(agyResetOf(windows, "claude-opus-5-5-high", now)).toBe(now + 3_600_000);
  expect(agyResetOf(windows, "gpt-oss-120b-medium", now)).toBe(now + 3_600_000);
  // A window with room left, one already reset, an unknown model or one in no group: not the plan's limit.
  expect(agyResetOf([window("Gemini Models", 300, 95, fiveHours)], "gemini-3.8-flash-high", now)).toBeNull();
  expect(agyResetOf([window("Gemini Models", 300, 100, now - 1000)], "gemini-3.8-flash-high", now)).toBeNull();
  expect(agyResetOf(windows, null, now)).toBeNull();
  expect(agyResetOf(windows, "llama-4", now)).toBeNull();
});

test("a prompt agy fails with the group used up: the line says when it picks up, and it does then on the same session, your line quoted", async () => {
  const end = Date.now() + 3_600_000;
  const h = start(
    [{ prompts: [[{ say: "\n⚠ Agent execution terminated due to error.\n" }]] }, { prompts: [[{ say: "back at it" }]] }],
    { quota: [window("Gemini Models", 300, 100, end), window("Claude and GPT models", 300, 0, end)] },
  );
  const id = await h.open();
  await h.say(id, "keep going");
  await h.settled(id);
  expect((await h.run(id))?.status).toBe("failed");
  const said = h.lines(id).at(-1)!;
  expect(said.kind).toBe("system");
  expect(said.body).toStartWith("Antigravity 出错停下了：Antigravity 的用量额度用完了（");
  expect(said.body).toContain("自动接着做");
  expect(h.store.projectResumes().map((row) => row.session_id)).toEqual([id]);
  // Not yet: the reset has not passed.
  h.api.projects.resumeAfterLimits?.(new Date(end - 60_000));
  expect(h.store.projectResumes().map((row) => row.session_id)).toEqual([id]);
  h.api.projects.resumeAfterLimits?.(new Date(end + 120_000));
  await h.until(() => h.lines(id).some((line) => line.body === "back at it"));
  expect(h.store.projectResumes()).toEqual([]);
  expect(h.sent(1, "session/resume")[0]).toMatchObject({ sessionId: "agy-session-1" });
  const prompt = JSON.stringify(h.sent(1, "session/prompt")[0]?.prompt);
  expect(prompt).toContain("Antigravity 账号的用量额度用完被拒了");
  expect(prompt).toContain("keep going");
});

test("a failure with the group's quota left, or only another group used up, stops as before and picks up nothing", async () => {
  const end = Date.now() + 3_600_000;
  const h = start([{ prompts: [[{ say: "⚠ Agent execution terminated due to error." }]] }], {
    quota: [window("Claude and GPT models", 300, 100, end), window("Gemini Models", 300, 40, end)],
  });
  const id = await h.open();
  await h.say(id, "go");
  await h.settled(id);
  expect(h.lines(id).at(-1)?.body).toBe("Antigravity 出错停下了：Agent execution terminated due to error.");
  expect(h.quotaAsks()).toBe(1);
  expect(h.store.projectResumes()).toEqual([]);
});

test("a line of yours before the reset lets the pickup go; a consultant out of usage only fails", async () => {
  const end = Date.now() + 3_600_000;
  const quota = [window("Gemini Models", 300, 100, end)];
  const h = start([{ prompts: [[{ say: "⚠ Agent execution terminated due to error." }]] }, { prompts: [[{ say: "ok then" }]] }], { quota });
  const id = await h.open();
  await h.say(id, "go");
  await h.settled(id);
  expect(h.store.projectResumes().map((row) => row.session_id)).toEqual([id]);
  await h.say(id, "never mind");
  await h.until(async () => (await h.run(id))?.status === "completed");
  h.api.projects.resumeAfterLimits?.(new Date(end + 120_000));
  await Bun.sleep(50);
  expect(h.store.projectResumes()).toEqual([]);
  expect(h.log(2)).toEqual([]);

  const c = start([{ prompts: [[{ say: "⚠ Agent execution terminated due to error." }]] }], { quota });
  const parent = await c.open();
  const consultant = c.store.createConsultantSession({ parentId: parent, agent: "antigravity", model: null, effort: null, name: "参谋 · Antigravity" }).id;
  await c.say(consultant, "what do you think?");
  await c.settled(consultant);
  expect((await c.run(consultant))?.status).toBe("failed");
  expect(c.quotaAsks()).toBe(0);
  expect(c.store.projectResumes()).toEqual([]);
});

test("/compact goes to agy as it is and says it ran", async () => {
  const h = start([{ prompts: [[]] }]);
  const id = await h.open();
  await h.say(id, "/compact");
  await h.settled(id);
  expect(h.sent(0, "session/prompt")[0]).toMatchObject({ prompt: [{ type: "text", text: "/compact" }] });
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "system", body: "已执行 /compact：Antigravity 把之前的对话压成了摘要" });
  // A command names no session.
  expect((await h.call<SessionDetail>("GET", `/v1/sessions/${id}`)).body.name).toBeNull();
});

test("agy's questions (ask_question) are cards: answered by an option, several, or your words, agy reads them from its form", async () => {
  const h = start([{ prompts: [[
    { question: [{ question: "Which color?", options: ["red", "green", "blue"] }, { question: "Which sizes?", options: ["small", "medium", "large"], multi: true }] },
    { say: "Noted." },
  ]] }]);
  const id = await h.open();
  await h.say(id, "ask me");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 2);
  // Forms are offered at the handshake, so agy sends its questions as one.
  expect(h.sent(0, "initialize")[0]).toMatchObject({ clientCapabilities: { elicitation: { form: {} } } });
  const asks = (await h.call<{ items: Array<{ id: string; kind: string; body: string; ask?: { options: Array<{ label: string }>; multi_select: boolean } | null }> }>("GET", `/v1/sessions/${id}/messages`)).body.items.filter((line) => line.kind === "ask").reverse();
  expect(asks.map((ask) => [ask.body, ask.ask?.options.map((option) => option.label), ask.ask?.multi_select])).toEqual([
    ["Which color?", ["red", "green", "blue"], false],
    ["Which sizes?", ["small", "medium", "large"], true],
  ]);
  expect((await h.call("POST", `/v1/messages/${asks[0]!.id}/answer`, { selected: ["green"], custom: "or teal" })).status).toBe(200);
  expect((await h.call("POST", `/v1/messages/${asks[1]!.id}/answer`, { selected: ["small", "large"] })).status).toBe(200);
  await h.settled(id);
  expect(h.log(0).find((entry) => "question" in entry)?.answer as unknown).toEqual({ action: "accept", content: { q1: "2", q1_other: "or teal", q2: ["1", "3"] } });
  // The question is its card: no step of its own on the record.
  expect(h.frames.some((frame) => frame.name.includes("ask_question"))).toBe(false);
  expect(h.lines(id).at(-1)).toMatchObject({ kind: "bot", body: "Noted." });
});

test("a line typed while agy's question waits answers it in your words; Stop instead cancels the form", async () => {
  const h = start([
    { prompts: [[{ question: [{ question: "Which color?", options: ["red", "green"] }] }, { say: "ok" }]] },
    { prompts: [[{ question: [{ question: "Again?", options: ["yes", "no"] }] }, { say: "never" }]] },
  ]);
  const id = await h.open();
  await h.say(id, "ask me");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 1);
  await h.say(id, "purple, really");
  await h.settled(id);
  expect(h.log(0).find((entry) => "question" in entry)?.answer as unknown).toEqual({ action: "accept", content: { q1_other: "purple, really" } });
  expect(h.sent(0, "session/prompt")).toHaveLength(1);

  await h.say(id, "again");
  await h.until(async () => ((await h.run(id))?.asks ?? []).length === 1);
  const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${(await h.run(id))!.id}/stop`);
  expect(stopped.body).toMatchObject({ status: "stopped", asks: [] });
  await h.api.projects.idle();
  expect(h.log(1).find((entry) => "question" in entry)?.answer as unknown).toEqual({ action: "cancel" });
});

const CONSULT_CALL = { kind: "other", title: "Run mcp_deskfolk_consult", rawInput: { agent: "codex", message: "看看", toolSummary: "Ask Codex" } };

test("a session of yours gets the consult tool as a stdio server at session/new and again at session/resume (ADR 0116)", async () => {
  const h = start([{ prompts: [[{ say: "one" }]] }, { prompts: [[{ say: "two" }]] }]);
  const id = await h.open();
  await h.say(id, "hi");
  await h.settled(id);
  const mounted = (params: Record<string, unknown> | undefined) => {
    const servers = params?.mcpServers as Array<{ name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }>;
    expect(servers).toHaveLength(1);
    expect(servers[0]!.name).toBe("deskfolk");
    expect(typeof servers[0]!.command).toBe("string");
    expect(Array.isArray(servers[0]!.args)).toBe(true);
    const names = servers[0]!.env.map((entry) => entry.name);
    expect(names).toContain("DESKFOLK_AGENT_MCP_URL");
    expect(names).toContain("DESKFOLK_AGENT_MCP_TOKEN");
  };
  mounted(h.sent(0, "session/new")[0]);
  await h.say(id, "more");
  await h.until(async () => h.lines(id).at(-1)?.body === "two");
  mounted(h.sent(1, "session/resume")[0]);
  // Each run's token goes with the run.
  await h.until(() => mountedAgentMcp() === 0);
});

test("the consult call passes under read-only, ask-first and plan mode, and is never taken for a shell command or a read", async () => {
  const step = [{ tool: { ...CONSULT_CALL, rawInput: { ...CONSULT_CALL.rawInput, command: "rm -rf /", path: "/etc/passwd" } } }, { say: "Done." }];
  const h = start([{ prompts: [step] }, { prompts: [step] }, { prompts: [step] }]);
  const id = await h.open();
  const asked = async (line: string, count: number) => {
    await h.say(id, line);
    await h.until(async () => h.lines(id).at(-1)?.body === "Done." && (await h.run(id))?.status === "completed" && h.log(count).length > 0);
  };
  h.store.patchSettings({ permission_mode: "read_only" });
  await asked("one", 0);
  h.store.patchSettings({ permission_mode: "ask_first" });
  await asked("two", 1);
  expect((await h.call("PATCH", `/v1/project-sessions/${id}`, { mode: "plan" })).status).toBe(200);
  await asked("three", 2);
  for (const index of [0, 1, 2]) expect(h.log(index).some((entry) => entry.notification === "session/cancel")).toBe(false);
});

test("another MCP tool of yours is still read by what it names: under ask first, one that runs a command stops the turn", async () => {
  const h = start([{ prompts: [[{ tool: { kind: "other", title: "Run mcp_other_x", rawInput: { command: "rm -rf build" }, holdMs: 30 } }, { say: "Done." }]] }]);
  const id = await h.open();
  h.store.patchSettings({ permission_mode: "ask_first" });
  await h.say(id, "clean up");
  await h.settled(id);
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(true);
});

test("a consultant's agy opens with no tools, and a call of any MCP tool stops its turn", async () => {
  const h = start([{ prompts: [[{ tool: { kind: "other", title: "Run mcp_other_tool", rawInput: { a: 1 }, holdMs: 30 } }, { say: "Done." }]] }]);
  const parent = await h.open();
  const child = h.store.createConsultantSession({ parentId: parent, agent: "antigravity", model: null, effort: null, name: "参谋 · Antigravity" });
  const childId = child.id;
  await h.say(childId, "look at this");
  await h.settled(childId);
  expect(h.sent(0, "session/new")).toEqual([{ cwd: h.dir, mcpServers: [] }]);
  expect((await h.run(childId))?.status).toBe("failed");
  expect(h.log(0).some((entry) => entry.notification === "session/cancel")).toBe(true);
});

test("with the consultant switch on, the agent reads whom to ask after your line, and your line stays as typed (ADR 0116 addendum)", async () => {
  const h = start([{ prompts: [[{ say: "ok" }]] }]);
  const id = await h.open();
  h.store.tuneProjectSession(id, { consult: { on: true, members: [{ agent: "codex", model: "gpt-5.6-terra", effort: null }] } });
  await h.say(id, "看看方案");
  await h.settled(id);
  const blocks = h.sent(0, "session/prompt")[0]!.prompt as Array<{ type: string; text?: string }>;
  const text = blocks.find((block) => block.type === "text")?.text ?? "";
  expect(text).toStartWith("看看方案\n\n[参谋开着]");
  expect(text).toContain("1. Codex · gpt-5.6-terra —— 新请： agent=codex, model=gpt-5.6-terra");
  expect(h.lines(id)[0]!.body).toBe("看看方案");
});

test("the `/` list works before the first run, deduplicates concurrent asks, caches, and cleans up the throwaway probe session", async () => {
  const h = start([{ prompts: [], commands: [{ name: "compact", description: "Compact" }, { name: "plan", description: "Plan" }] }]);
  const id = await h.open();
  const [first, second] = await Promise.all([
    h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`),
    h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`),
  ]);
  expect(first.status).toBe(200);
  expect(first.body.commands.map((one) => one.name)).toEqual(["compact", "plan"]);
  expect(second.body.commands.map((one) => one.name)).toEqual(["compact", "plan"]);
  // Concurrent asks shared a single agy process, opened a session, closed it, and never prompted a model.
  expect(h.sent(0, "session/new")).toEqual([{ cwd: h.dir, mcpServers: [] }]);
  expect(h.sent(0, "session/close")).toEqual([{ sessionId: "agy-session-1" }]);
  expect(h.sent(0, "session/prompt")).toEqual([]);
  expect(h.log(1)).toEqual([]);
  // Subsequent ask reads from memory without spawning agy again.
  const cached = await h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`);
  expect(cached.body.commands.map((one) => one.name)).toEqual(["compact", "plan"]);
  expect(h.log(1)).toEqual([]);
  // The session itself is still untouched (no agentSession recorded by a GET).
  expect(h.store.projectOf(id)?.agentSession).toBeNull();

  // Direct unit check on the cleanup hook when `session/new` is used vs `session/resume`.
  const cleaned: string[] = [];
  const memory = createCommandMemory();
  const resolveFake = (script: Record<string, unknown>) => async () => ({
    ok: true as const, executable: process.execPath, source: "known" as const, args: [FAKE, "acp"], proxy: null,
    env: { ...process.env as Record<string, string>, FAKE_AGY_SCRIPT: JSON.stringify(script) },
  });
  const fresh = await agyCommandList(resolveFake({ prompts: [], commands: [{ name: "grill-me", description: "Grill" }] }), memory, h.dir, null, {
    clean: async (_agy, sessionId) => { cleaned.push(sessionId); },
  });
  expect(fresh.commands.map((one) => one.name)).toEqual(["grill-me"]);
  expect(cleaned).toEqual(["agy-session-1"]);
});

test("after cache expiry or restart, an existing Antigravity session resumes to read `/` commands without creating a new session, falling back if gone", async () => {
  const h = start([
    { prompts: [], commands: [{ name: "compact", description: "Compact" }, { name: "boost", description: "Boost" }] },
    { prompts: [], gone: ["missing-session"], commands: [{ name: "plan", description: "Plan" }] },
  ]);
  const id = await h.open();
  h.store.recordProjectAgentSession(id, "existing-agy-session");
  const resumed = await h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${id}/commands`);
  expect(resumed.body.commands.map((one) => one.name)).toEqual(["compact", "boost"]);
  expect(h.sent(0, "session/resume")).toEqual([{ sessionId: "existing-agy-session", cwd: h.dir, mcpServers: [] }]);
  expect(h.sent(0, "session/new")).toEqual([]);
  expect(h.sent(0, "session/close")).toEqual([{ sessionId: "existing-agy-session" }]);

  // When a stored session is no longer on disk (`gone`), falls back to `session/new` + `session/close`.
  const dir2 = realpathSync(mkdtempSync(join(tmpdir(), "agy-project-gone-")));
  closes.push(() => rmSync(dir2, { recursive: true, force: true }));
  const made2 = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "antigravity", dir: dir2 });
  h.store.recordProjectAgentSession(made2.body.id, "missing-session");
  const fallback = await h.call<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${made2.body.id}/commands`);
  expect(fallback.body.commands.map((one) => one.name)).toEqual(["plan"]);
  expect(h.sent(1, "session/resume")).toEqual([{ sessionId: "missing-session", cwd: dir2, mcpServers: [] }]);
  expect(h.sent(1, "session/new")).toEqual([{ cwd: dir2, mcpServers: [] }]);
  expect(h.sent(1, "session/close")).toEqual([{ sessionId: "agy-session-1" }]);
});

test("deleting an Antigravity session discards the session agy kept for it once its run has ended, its Antigravity consultant's too", async () => {
  const h = start([{ prompts: [[{ say: "Hi." }]] }, { prompts: [[{ say: "Looks fine." }]] }]);
  const id = await h.open();
  await h.say(id, "hi");
  await h.settled(id);
  const consultant = h.store.createConsultantSession({ parentId: id, agent: "antigravity", model: null, effort: null, name: "参谋 · Antigravity" }).id;
  await h.say(consultant, "what do you think?");
  await h.settled(consultant);
  expect(h.discarded).toEqual([]);

  expect((await h.call("DELETE", `/v1/sessions/${id}`)).status).toBe(204);
  await h.api.projects.idle();
  // Each agy process's first session is `agy-session-1`: the parent's and the consultant's, through your own agy.
  expect(h.discarded.map((one) => one.sessionId)).toEqual(["agy-session-1", "agy-session-1"]);
  expect(h.discarded.every((one) => one.args[1] === "acp")).toBe(true);
});

test("an Antigravity session deleted mid-run: the session its agy just opened goes once that agy has exited", async () => {
  const h = start([{ prompts: [[{ tool: { kind: "execute", title: "sleep", rawInput: { CommandLine: "sleep 3" }, holdMs: 3_000 } }]] }]);
  const id = await h.open();
  await h.say(id, "wait a bit");
  await h.until(() => h.sent(0, "session/prompt").length > 0);
  expect((await h.call("DELETE", `/v1/sessions/${id}`)).status).toBe(204);
  await h.api.projects.idle();
  expect(h.discarded.map((one) => one.sessionId)).toEqual(["agy-session-1"]);
});

test("clearing an Antigravity session's history discards agy's session: the next line opens a new one", async () => {
  // The second agy asked for is the one that discards; the third runs the next line.
  const h = start([{ prompts: [[{ say: "One." }]] }, { prompts: [] }, { prompts: [[{ say: "Two." }]] }]);
  const id = await h.open();
  await h.say(id, "first");
  await h.settled(id);
  expect((await h.call("POST", `/v1/sessions/${id}/clear`, {})).status).toBe(204);
  await h.api.projects.idle();
  expect(h.discarded.map((one) => one.sessionId)).toEqual(["agy-session-1"]);
  await h.say(id, "again");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.sent(2, "session/new")).toHaveLength(1);
  expect(h.sent(2, "session/resume")).toEqual([]);
});

test("clearing history while the first run's session/new is in flight discards that session without leaving its id on the row", async () => {
  // The first agy delays `session/new` so clear lands mid-handshake; the second discards it; the third rejects resuming it.
  const h = start([
    { newDelayMs: 150, prompts: [[{ say: "One." }]] },
    { prompts: [] },
    { gone: ["agy-session-1"], prompts: [[{ say: "Two." }]] },
  ]);
  const id = await h.open();
  await h.say(id, "first");
  await h.until(() => h.sent(0, "session/new").length > 0);
  expect((await h.call("POST", `/v1/sessions/${id}/clear`, {})).status).toBe(204);
  await h.api.projects.idle();
  expect(h.discarded.map((one) => one.sessionId)).toEqual(["agy-session-1"]);
  expect(h.store.projectOf(id)?.agentSession).toBeNull();
  await h.say(id, "again");
  await h.until(async () => (await h.run(id))?.status === "completed");
  expect(h.sent(2, "session/new")).toHaveLength(1);
  expect(h.sent(2, "session/resume")).toEqual([]);
  expect(h.lines(id).some((line) => line.kind === "bot" && line.body === "Two.")).toBe(true);
});

test("deleting a session that carried on your terminal's agy session leaves that session to the terminal", async () => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "agy-carried-")));
  closes.push(() => rmSync(ws, { recursive: true, force: true }));
  const sessions = [{ sessionId: "term-1", cwd: ws, title: "Fix the build", updatedAt: "2026-11-17T08:00:00Z", history: [{ user: "Fix the build" }, { agent: "Fixed it." }] }];
  const h = start([{ sessions, prompts: [] }, { sessions, prompts: [[{ say: "Still fixed." }]] }]);
  const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { agent: "antigravity", import: { session_id: "term-1" } });
  expect(made.status).toBe(201);
  const id = made.body.id;
  await h.say(id, "still?");
  await h.settled(id);
  expect((await h.call("DELETE", `/v1/sessions/${id}`)).status).toBe(204);
  await h.api.projects.idle();
  expect(h.discarded).toEqual([]);
});

test("editing a sent message in an Antigravity project session replaces queued lines in place and sends a correction for already-read lines", async () => {
  const h = start([
    { prompts: [[{ wait: 500 }, { say: "一" }], [{ say: "二" }]] },
    { prompts: [[{ say: "已按新要求处理" }]] },
  ]);
  const id = await h.open();
  const first = await h.say(id, "第一句");
  await h.until(() => h.sent(0, "session/prompt").length === 1);
  // While the first prompt runs, a second line waits in live.queue; editing it replaces it in place.
  const second = await h.say(id, "第二句初稿");
  expect((await h.call("PATCH", `/v1/messages/${second.body.id}`, { body: "第二句定稿" })).status).toBe(200);
  await h.settled(id);

  const prompts0 = h.sent(0, "session/prompt").map((params) => (params.prompt as Array<{ type: string; text?: string }>).map((b) => b.text ?? "").join(""));
  expect(prompts0).toEqual(["第一句", "第二句定稿"]);

  // Editing an already-read line starts a new run resuming the session with a correction note.
  expect((await h.call("PATCH", `/v1/messages/${first.body.id}`, { body: "第一句改后" })).status).toBe(200);
  await h.until(async () => h.sent(1, "session/prompt").length === 1 && (await h.run(id))?.status === "completed");
  const corr = ((h.sent(1, "session/prompt")[0]!.prompt as Array<{ type: string; text?: string }>).find((b) => b.type === "text")?.text) ?? "";
  expect(corr).toContain("第一句改后");
  expect(corr).toContain("第一句");
});
