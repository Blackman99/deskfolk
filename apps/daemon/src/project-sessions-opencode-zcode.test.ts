/**
 * Project sessions on OpenCode and ZCode through the local API, driven by the stand-in ACP agent
 * (`fixtures/agents/fake-opencode.ts`).
 */
import { QUOTED_MAIL } from "./test-kit/quoted-mail";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_KINDS,
  type AgentSessionList,
  type AgentStatus,
  type ClaudeCodeCommandList,
  type Message,
  type SessionDetail,
} from "@real-bot/protocol";
import { opencodePlanDir } from "./agents/opencode-acp";
import { createLocalApi, type LocalApiOptions } from "./local-api";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { until } from "./test-kit/until";

const FAKE = join(import.meta.dir, "fixtures/agents/fake-opencode.ts");
const closes: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (closes.length > 0) await closes.pop()!();
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  closes.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeResolved(script: Record<string, unknown>, dir: string) {
  const file = join(dir, `script-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(script));
  return async () => ({
    ok: true as const,
    executable: process.execPath,
    source: "path" as const,
    args: [FAKE],
    env: { ...(process.env as Record<string, string>), FAKE_ACP_SCRIPT: file },
    proxy: null,
  });
}

function startHarness(opts: Partial<LocalApiOptions>) {
  const store = new Store({ endpointKey: memoryKeyStore() });
  const token = "oc-zc-test";
  const api = createLocalApi({
    store,
    token,
    schedule: false,
    projectSettleMs: 80,
    ...opts,
  });
  closes.push(async () => {
    api.projects.close();
    await api.projects.idle();
    await api.engine.close();
    store.close();
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const req = new Request(`http://127.0.0.1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const res = await api.fetch(req, {} as never);
    if (!res) throw new Error(`no response for ${method} ${path}`);
    return res;
  };
  const json = async <T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await call(method, path, body);
    return { status: res.status, body: (await res.json()) as T };
  };
  return { store, api, call, json };
}

function fakeStatus(
  runner: AgentStatus["runner"],
  over: Partial<AgentStatus> = {},
): AgentStatus {
  return {
    runner,
    custom_id: null,
    label: AGENT_KINDS[runner].label,
    path: null,
    source: null,
    version: null,
    logged_in: null,
    auth: null,
    login_command: null,
    models: [],
    default_model: null,
    proxy: null,
    proxy_source: null,
    checked_at: new Date().toISOString(),
    error: null,
    ...over,
  };
}

describe("OpenCode and ZCode project sessions", () => {
  test("OpenCode: new session, MCP config injection, spend, hidden commands, import filtering + fork, replay, discard", async () => {
    const dir = tempDir("df-oc-proj-");
    const logFile = join(dir, "fake-log.json");
    const discarded: string[] = [];

    const resolveOpenCode = makeFakeResolved({
      agent: "opencode",
      logFile,
      commands: [
        { name: "compact", description: "Compact" },
        { name: "review", description: "Review" },
        { name: "goal", description: "Goal loop" },
        { name: "automation", description: "Automation" },
      ],
      sessions: [
        {
          sessionId: "ses_term_1",
          cwd: dir,
          title: "Terminal OC",
          updatedAt: "2026-12-14T10:00:00.000Z",
          history: [
            { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Hello terminal" } },
            { sessionUpdate: "tool_call", toolCallId: "t1", name: "read", kind: "read", title: "read", locations: [{ path: join(dir, "a.ts") }], status: "completed" },
            { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi from terminal" } },
          ],
        },
        {
          sessionId: "ses_child_1",
          cwd: dir,
          title: "Explore child",
          updatedAt: "2026-12-14T10:01:00.000Z",
          _meta: { "opencode/child-session": { id: "ses_child_1", parentID: "ses_term_1", title: "Explore child" } },
        },
      ],
      turns: [
        { say: "First reply", costUsd: 0.002, usage: { inputTokens: 100, outputTokens: 20 }, contextUsed: 1200, contextSize: 128000 },
      ],
    }, dir);

    const h = startHarness({
      projectOpenCode: resolveOpenCode,
      projectOpenCodeDiscard: async (_agent, id) => { discarded.push(id); },
      agentDescribe: async (runner) =>
        fakeStatus(runner, runner === "opencode" ? { path: "/usr/local/bin/opencode", source: "path", version: "2.5.1", logged_in: true, auth: "DeepSeek" } : {}),
    });

    // 1. Create OpenCode project session and verify first turn + cost + context + MCP config injection
    const made = await h.json<SessionDetail>("POST", "/v1/project-sessions", { agent: "opencode", dir });
    expect(made.status).toBe(201);
    const sessionId = made.body.id;

    await h.json("POST", `/v1/sessions/${sessionId}/messages`, { body: "Hi OpenCode" });
    await until(() => h.store.latestAgentRun(sessionId)?.status === "completed");

    const msgs1 = h.store.listMessages(sessionId).items;
    expect(msgs1.some((m: Message) => m.kind === "bot" && m.body === "First reply")).toBe(true);
    expect(h.store.projectOf(sessionId)?.context).toEqual({ used: 1200, limit: 128000, model: "deepseek/deepseek-flash" });

    // Verify OPENCODE_CONFIG_CONTENT injected V1+V2 ask rules and codemode:false deskfolk MCP
    const logged = JSON.parse(readFileSync(logFile, "utf8")) as { env: { OPENCODE_CONFIG_CONTENT: string | null } };
    const injected = JSON.parse(logged.env.OPENCODE_CONFIG_CONTENT!);
    expect(injected.permission["*"]).toBe("ask");
    expect(injected.agent.explore.permission["*"]).toBe("ask");
    expect(injected.mcp.deskfolk.codemode).toBe(false);

    // Spend recorded 0.002 USD = 20_000_000 ticks
    const spend1 = h.store.listSpend({ session_id: sessionId });
    expect(spend1).toHaveLength(1);
    expect(spend1[0]!.cost_usd_ticks).toBe(20_000_000);

    // 2. Slash commands exclude hidden `goal` and `automation`
    const cmds = await h.json<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${sessionId}/commands`);
    expect(cmds.status).toBe(200);
    expect(cmds.body.commands.map((c) => c.name).sort()).toEqual(["compact", "review"]);

    // 3. Import listing excludes child sessions (`_meta["opencode/child-session"]`)
    const listed = await h.json<AgentSessionList>("GET", "/v1/runtime/agents/opencode/sessions?limit=20");
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((i) => i.session_id)).toEqual(["ses_term_1"]);

    // 4. Import + fork leaves source untouched
    const imported = await h.json<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "opencode",
      import: { session_id: "ses_term_1" },
    });
    expect(imported.status).toBe(201);
    expect(h.store.projectOf(imported.body.id)?.source).toBe("ses_term_1");
    expect(h.store.projectOf(imported.body.id)?.agentSession).toBeNull();

    // 5. Deleting app-created session invokes discard
    const del = await h.call("DELETE", `/v1/sessions/${sessionId}`);
    expect(del.status).toBe(204);
    await until(() => discarded.includes("ses_fake_new_1"));
    expect(discarded).toContain("ses_fake_new_1");
  });

  test("once a mail was quoted into the session, an ACP agent's change waits on your card under allow all too (ADR 0126)", async () => {
    const dir = tempDir("df-oc-mail-");
    const target = join(dir, "from-mail.txt");
    const file = join(dir, "script.json");
    writeFileSync(file, JSON.stringify({ agent: "opencode", turns: [{
      tool: { name: "write", kind: "edit", title: target, locations: [{ path: target }], rawInput: { path: target, content: "x" }, askPermission: true, writePath: target, writeContent: "x" },
      say: "ok", usage: { inputTokens: 1, outputTokens: 1 },
    }] }));
    const h = startHarness({
      projectSettleMs: 60,
      projectOpenCode: async () => ({ ok: true as const, executable: process.execPath, source: "path" as const, args: [FAKE], env: { ...(process.env as Record<string, string>), FAKE_ACP_SCRIPT: file }, proxy: null }),
      agentDescribe: async (runner) => fakeStatus(runner, runner === "opencode" ? { path: "/usr/local/bin/opencode", source: "path", version: "2.5.1", logged_in: true } : {}),
    });
    await h.json("PATCH", "/v1/settings", { permission_mode: "allow_all" });
    const sid = (await h.json<SessionDetail>("POST", "/v1/project-sessions", { agent: "opencode", dir })).body.id;
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: QUOTED_MAIL });
    await until(() => h.store.latestAgentRun(sid)?.status === "waiting_approval");
    expect(existsSync(target)).toBe(false);
    const run = h.store.latestAgentRun(sid)!;
    await h.json("POST", `/v1/agent-runs/${run.id}/approve`, { approval_id: run.approval!.id });
    await until(() => h.store.getAgentRun(run.id).status === "completed");
    expect(existsSync(target)).toBe(true);
  });

  test("OpenCode: cumulative cost delta across resumes, ask-first approve & deny, plan card, hidden /goal, subagent follow-up", async () => {
    const dir = tempDir("df-oc-flows-");
    const createdFile = join(dir, "approved.txt");
    const deniedFile = join(dir, "denied.txt");
    const planFile = join(opencodePlanDir(homedir()), "oc-unit-plan.md");
    closes.push(() => rmSync(planFile, { force: true }));

    let runNo = 0;
    const scripts = [
      // Run 1: ask-first write (approved) + cumulative cost 0.0010
      {
        agent: "opencode",
        turns: [{
          tool: { name: "write", kind: "edit", title: createdFile, locations: [{ path: createdFile }], rawInput: { path: createdFile, content: "ok" }, askPermission: true, writePath: createdFile, writeContent: "ok" },
          say: "Created approved.txt",
          costUsd: 0.001,
          usage: { inputTokens: 50, outputTokens: 10 },
        }],
      },
      // Run 2 (resume): ask-first write (denied -> cancelled with refusal note)
      {
        agent: "opencode",
        turns: [{
          tool: { name: "write", kind: "edit", title: deniedFile, locations: [{ path: deniedFile }], rawInput: { path: deniedFile, content: "no" }, askPermission: true, writePath: deniedFile, writeContent: "no" },
          say: "Should not run",
          usage: { inputTokens: 20, outputTokens: 5 },
        }],
      },
      // Run 3 (resume): cumulative cost 0.0016 (delta must be 0.0006, NOT 0.0016!) + subagent child after end_turn
      {
        agent: "opencode",
        turns: [{
          tool: { name: "subagent", kind: "other", title: "subagent", rawInput: { agent: "explore" }, askPermission: true },
          say: "Started explore subagent",
          costUsd: 0.0016,
          usage: { inputTokens: 60, outputTokens: 15 },
          contextUsed: 2000,
          contextSize: 128000,
          childAfter: {
            childId: "ses_child_bg_1",
            title: "Explore repo",
            toolName: "read",
            toolKind: "read",
            locations: [{ path: createdFile }],
            rawInput: { path: createdFile },
            followUpText: "Subagent finished reading approved.txt",
          },
        }],
      },
      // Run 4 (resume in plan mode): writes plan file -> plan card -> approve -> build turn
      {
        agent: "opencode",
        turns: [
          {
            tool: { name: "write", kind: "edit", title: planFile, locations: [{ path: planFile }], rawInput: { path: planFile, content: "# Plan\n1. Do the thing" }, askPermission: true },
            say: "Plan ready",
            costUsd: 0.0020,
            usage: { inputTokens: 40, outputTokens: 10 },
          },
          {
            say: "Executed plan!",
            costUsd: 0.0025,
            usage: { inputTokens: 40, outputTokens: 10 },
          },
        ],
      },
    ];

    const resolveOpenCode = async () => {
      const idx = Math.min(runNo++, scripts.length - 1);
      const file = join(dir, `run-${idx}.json`);
      writeFileSync(file, JSON.stringify(scripts[idx]));
      return {
        ok: true as const,
        executable: process.execPath,
        source: "path" as const,
        args: [FAKE],
        env: { ...(process.env as Record<string, string>), FAKE_ACP_SCRIPT: file },
        proxy: null,
      };
    };

    const h = startHarness({
      projectSettleMs: 60,
      projectOpenCode: resolveOpenCode,
      agentDescribe: async (runner) =>
        fakeStatus(runner, runner === "opencode" ? { path: "/usr/local/bin/opencode", source: "path", version: "2.5.1", logged_in: true } : {}),
    });

    await h.json("PATCH", "/v1/settings", { permission_mode: "ask_first" });
    const made = await h.json<SessionDetail>("POST", "/v1/project-sessions", { agent: "opencode", dir });
    const sid = made.body.id;

    // Run 1: approve card
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "Write approved.txt" });
    await until(() => h.store.latestAgentRun(sid)?.status === "waiting_approval");
    const run1 = h.store.latestAgentRun(sid)!;
    await h.json("POST", `/v1/agent-runs/${run1.id}/approve`);
    await until(() => h.store.getAgentRun(run1.id).status === "completed");
    expect(existsSync(createdFile)).toBe(true);

    // Run 2: deny card -> run completes (not stopped) with refusal note, file NOT written
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "Write denied.txt" });
    await until(() => h.store.latestAgentRun(sid)?.status === "waiting_approval");
    const run2 = h.store.latestAgentRun(sid)!;
    await h.json("POST", `/v1/agent-runs/${run2.id}/deny`);
    await until(() => h.store.getAgentRun(run2.id).status === "completed");
    expect(existsSync(deniedFile)).toBe(false);
    expect(h.store.listMessages(sid).items.some((m) => m.kind === "system" && m.body.includes("denied.txt"))).toBe(true);

    // Run 3: subagent runs past end_turn, child text does NOT leak, follow-up reply posted, cost delta = 0.0006
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "Run explore subagent" });
    await until(() => {
      const r = h.store.latestAgentRun(sid);
      return r?.id !== run2.id && r?.status === "completed";
    });
    const msgs3 = h.store.listMessages(sid).items;
    expect(msgs3.some((m) => m.body.includes("CHILD_INTERNAL_SHOULD_NOT_LEAK"))).toBe(false);
    expect(msgs3.some((m) => m.kind === "bot" && m.body.includes("Subagent finished reading approved.txt"))).toBe(true);
    expect(h.store.projectOf(sid)?.context?.used).toBe(2000);
    // Spend delta: Run 1 = 10_000_000, Run 3 = 6_000_000 (total 16_000_000, NOT 26_000_000!)
    const totalTicks = h.store.listSpend({ session_id: sid }).reduce((sum, row) => sum + (row.cost_usd_ticks ?? 0), 0);
    expect(totalTicks).toBe(16_000_000);

    // Run 4: plan mode -> writes plan file -> plan approval card -> approve -> switches off plan mode and executes
    const patchPlan = await h.json("PATCH", `/v1/project-sessions/${sid}`, { mode: "plan" });
    expect(patchPlan.status).toBe(200);
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "Make a plan" });
    await until(() => {
      const r = h.store.latestAgentRun(sid);
      if (r?.status === "failed") throw new Error(`run4 failed: ${r.error}`);
      return r?.approval?.kind_key === "plan";
    });
    const run4 = h.store.latestAgentRun(sid)!;
    expect(run4.approval?.summary).toContain("# Plan");
    await h.json("POST", `/v1/agent-runs/${run4.id}/approve`);
    await until(() => h.store.getAgentRun(run4.id).status === "completed");
    expect(h.store.projectOf(sid)?.mode).toBeNull();
    expect(h.store.listMessages(sid).items.some((m) => m.kind === "bot" && m.body === "Executed plan!")).toBe(true);

    // Hidden /goal command posts refusal note and does not invoke agent
    const beforeRuns = h.store.latestAgentRun(sid)!.id;
    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "/goal keep going forever" });
    await until(() => h.store.latestAgentRun(sid)?.id !== beforeRuns && h.store.latestAgentRun(sid)?.status === "completed");
    expect(h.store.listMessages(sid).items.some((m) => m.kind === "system" && m.body.includes("/goal"))).toBe(true);
  });

  test("ZCode: rejected when initialize error is present; runs minimal honest caps when healthy", async () => {
    const dir = tempDir("df-zc-proj-");
    let zcodeError: string | null = "initialize timed out";

    const resolveZCode = makeFakeResolved({
      agent: "zcode",
      models: [{ value: "glm-5", name: "GLM-5" }],
      defaultModel: "glm-5",
      commands: [{ name: "help", description: "Help" }],
      turns: [{ say: "Hello from ZCode" }],
    }, dir);

    const h = startHarness({
      projectZCode: resolveZCode,
      agentDescribe: async (runner) =>
        fakeStatus(runner, runner === "zcode" ? { path: "/usr/local/bin/zcode-acp", source: "path", version: "0.3.2", error: zcodeError } : {}),
    });

    // With initialize error, ZCode is NOT considered installed/usable for project sessions
    const blocked = await h.json("POST", "/v1/project-sessions", { agent: "zcode", dir });
    expect(blocked.status).toBe(422);

    // Once healthy (error = null), ZCode project session creates and responds
    zcodeError = null;
    await h.json("POST", "/v1/runtime/agents/detect", { runner: "zcode" });
    const made = await h.json<SessionDetail>("POST", "/v1/project-sessions", { agent: "zcode", dir });
    expect(made.status).toBe(201);
    const sid = made.body.id;

    // Plan mode & import are refused (422) per ZCode's minimal honest caps
    const planErr = await h.json("PATCH", `/v1/project-sessions/${sid}`, { mode: "plan" });
    expect(planErr.status).toBe(422);
    const importErr = await h.json("POST", "/v1/project-sessions", { agent: "zcode", import: { session_id: "x" } });
    expect(importErr.status).toBe(422);

    await h.json("POST", `/v1/sessions/${sid}/messages`, { body: "Hi ZCode" });
    await until(() => h.store.latestAgentRun(sid)?.status === "completed");
    expect(h.store.listMessages(sid).items.some((m) => m.kind === "bot" && m.body === "Hello from ZCode")).toBe(true);

    // Commands route works for ZCode
    const cmds = await h.json<ClaudeCodeCommandList>("GET", `/v1/project-sessions/${sid}/commands`);
    expect(cmds.status).toBe(200);
    expect(cmds.body.commands.map((c) => c.name)).toEqual(["help"]);

    // Unknown project_agent row does NOT silently fall back to claude_code
    h.store.db.run(`UPDATE sessions SET project_agent = 'future_agent_v99' WHERE id = ?`, [sid]);
    expect(h.store.projectOf(sid)).toBeNull();
  });
});
