import { QUOTED_MAIL } from "./test-kit/quoted-mail";
import { until } from "./test-kit/until";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentReplay, AgentRun, Message, Provider, SessionDetail, ToolFrame } from "@real-bot/protocol";
import { createCompletionsClient, type FetchLike } from "./completions";
import { ulid } from "./ids";
import { createLocalApi } from "./local-api";
import { actionOfEndpointTool, decideEndpointTool, executeEndpointTool } from "./project-api-tools";
import { questionDesk } from "./project-asks";
import { validateBusiness } from "./remote/routes";
import { Store } from "./store";
import { memoryKeyStore } from "./secrets";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function sseChunk(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(events: string[]): Response {
  return new Response(events.join("") + "data: [DONE]\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== null && value !== undefined) return value;
    await Bun.sleep(20);
  }
  throw new Error("timed out waiting for condition");
}

async function startHarness(opts: {
  fetch: FetchLike;
  permission?: "read_only" | "ask_first" | "auto" | "allow_all";
  withProvider?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), "deskfolk-ep-project-"));
  const projectDir = join(dir, "repo");
  const dataDir = join(dir, "data");
  const wsDir = join(dir, "workspace");
  Bun.spawnSync(["mkdir", "-p", projectDir, dataDir, wsDir]);
  writeFileSync(join(projectDir, "AGENTS.md"), "Always keep changes minimal.\n");
  writeFileSync(join(projectDir, "hello.ts"), "export const greeting = 'hello';\nexport const version = 1;\n");

  const store = new Store({ endpointKey: memoryKeyStore() });
  await store.patchSettings({ workspace_path: wsDir, ...(opts.permission ? { permission_mode: opts.permission } : {}) });

  let provider: Provider | null = null;
  if (opts.withProvider !== false) {
    provider = await store.createProvider({
      name: "DeepSeek",
      base_url: "https://api.deepseek.com",
      api_format: "openai",
      api_key: "sk-deepseek-test",
      models: [
        {
          name: "deepseek-reasoner",
          pricing: { input: 0.55, output: 2.19, cached_input: 0.14 },
          thinking_levels: ["none", "low", "high"],
          context_window: 128_000,
        },
        {
          name: "deepseek-chat",
          thinking_levels: ["none", "high"],
        },
      ],
      default_model: "deepseek-reasoner",
    });
  }

  const frames: ToolFrame[] = [];
  const completions = createCompletionsClient({ fetch: opts.fetch, local: () => false });
  const api = createLocalApi({
    store,
    token: "ep-test",
    schedule: false,
    completions,
    localEndpoint: () => false,
  });
  api.subscribeTools((frame) => frames.push(frame));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: api.fetch, websocket: api.websocket });
  cleanups.push(async () => {
    api.projects.close();
    await api.projects.idle();
    await api.engine.close();
    store.close();
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  const origin = `http://${server.hostname}:${server.port}`;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${origin}${path}`, {
      method,
      headers: {
        Authorization: "Bearer ep-test",
        "Content-Type": "application/json",
        ...(method === "GET" ? {} : { "Idempotency-Key": ulid() }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };

  return { store, api, projectDir, provider, frames, call };
}

describe("endpoint project tools & policy", () => {
  test("read_file slices lines, edit_file updates uniquely, glob & grep find files, and credentials/keychain are refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deskfolk-ep-tools-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const repo = join(dir, "repo");
    const store = new Store({ endpointKey: memoryKeyStore() });
    cleanups.push(() => store.close());
    Bun.spawnSync(["mkdir", "-p", join(repo, "src")]);
    writeFileSync(join(repo, "src/app.ts"), "line1\nconst x = 1;\nconst y = 2;\nline4\n");

    const questions = questionDesk(store, "s1", () => {});
    const ctx = {
      store,
      projectDir: repo,
      runId: "r1",
      toolCallId: "c1",
      signal: new AbortController().signal,
      questions,
      consultMount: null,
    };

    const readRes = await executeEndpointTool("read_file", { path: "src/app.ts", offset: 2, limit: 2 }, ctx);
    expect(readRes.ok).toBe(true);
    expect(readRes.output).toContain("2: const x = 1;");
    expect(readRes.output).toContain("3: const y = 2;");
    expect(readRes.output).not.toContain("line4");

    const editRes = await executeEndpointTool("edit_file", { path: "src/app.ts", old_string: "const x = 1;", new_string: "const x = 42;" }, ctx);
    expect(editRes.ok).toBe(true);
    expect(readFileSync(join(repo, "src/app.ts"), "utf8")).toContain("const x = 42;");

    const globRes = await executeEndpointTool("glob", { pattern: "**/*.ts" }, ctx);
    expect(globRes.ok).toBe(true);
    expect(globRes.output).toContain("src/app.ts");

    const grepRes = await executeEndpointTool("grep", { pattern: "x = 42" }, ctx);
    expect(grepRes.ok).toBe(true);
    expect(grepRes.output).toContain("src/app.ts");

    // Credential directory and keychain are refused even under allow_all.
    const credDecision = decideEndpointTool({
      action: actionOfEndpointTool("read_file", { path: "/Users/alice/.claude/credentials.json" }, repo),
      projectDir: repo,
      permission: "allow_all",
      readOnly: false,
      configDirs: [],
      home: "/Users/alice",
    });
    expect(credDecision.kind).toBe("deny");

    const keychainDecision = decideEndpointTool({
      action: actionOfEndpointTool("shell", { command: "security find-generic-password -w -s deskfolk" }, repo),
      projectDir: repo,
      permission: "allow_all",
      readOnly: false,
      configDirs: [],
      home: "/Users/alice",
    });
    expect(keychainDecision.kind).toBe("deny");

    // Read-only denies edits, ask_first asks for edits.
    const roDecision = decideEndpointTool({
      action: actionOfEndpointTool("edit_file", { path: "src/app.ts" }, repo),
      projectDir: repo,
      permission: "auto",
      readOnly: true,
      configDirs: [],
    });
    expect(roDecision.kind).toBe("deny");

    const askDecision = decideEndpointTool({
      action: actionOfEndpointTool("edit_file", { path: "src/app.ts" }, repo),
      projectDir: repo,
      permission: "ask_first",
      readOnly: false,
      configDirs: [],
    });
    expect(askDecision.kind).toBe("ask");
  });
});

describe("endpoint project sessions (DeepSeek / API runner)", () => {
  test("multi-hop read → edit → reply carries reasoning_content, records spend & context, and replays for task map", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let hop = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        hop += 1;
        if (hop === 1) {
          return sseResponse([
            sseChunk({ choices: [{ index: 0, delta: { reasoning_content: "Let me read hello.ts first." }, finish_reason: null }] }),
            sseChunk({
              choices: [{
                index: 0,
                delta: { tool_calls: [{ index: 0, id: "tc_read", type: "function", function: { name: "read_file", arguments: '{"path":"hello.ts"}' } }] },
                finish_reason: null,
              }],
            }),
            sseChunk({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550, prompt_cache_hit_tokens: 100 },
            }),
          ]);
        }
        if (hop === 2) {
          return sseResponse([
            sseChunk({ choices: [{ index: 0, delta: { reasoning_content: "Now bump version to 2." }, finish_reason: null }] }),
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_edit",
                    type: "function",
                    function: { name: "edit_file", arguments: JSON.stringify({ path: "hello.ts", old_string: "version = 1", new_string: "version = 2" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 700, completion_tokens: 60, total_tokens: 760 },
            }),
          ]);
        }
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Updated hello.ts to version 2." }, finish_reason: null }] }),
          sseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 900, completion_tokens: 20, total_tokens: 920 },
          }),
        ]);
      },
    });

    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
      model: "deepseek-reasoner",
      effort: "high",
    });
    expect(created.status).toBe(201);
    expect(created.body.project_agent).toBe("endpoint");
    expect(created.body.project_provider_id).toBe(h.provider!.id);
    expect(created.body.project_model).toBe("deepseek-reasoner");
    expect(created.body.project_effort).toBe("high");

    const sid = created.body.id;
    const cmds = await h.call<{ commands: Array<{ name: string }> }>("GET", `/v1/project-sessions/${sid}/commands`);
    expect(cmds.status).toBe(200);
    expect(cmds.body.commands.map((c) => c.name)).toEqual(["compact", "clear"]);

    const posted = await h.call<Message>("POST", `/v1/sessions/${sid}/messages`, { body: "Bump version to 2 in hello.ts" });
    expect(posted.status).toBe(201);

    await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.status === "completed" ? r.body.run : null;
    });

    expect(readFileSync(join(h.projectDir, "hello.ts"), "utf8")).toContain("version = 2");

    // Verify system prompt loaded AGENTS.md, default max_tokens was sent, and hop 2 carried reasoning_content back to DeepSeek.
    expect(sentBodies[0]!.max_tokens).toBe(32_768);
    const hop1Msgs = sentBodies[0]!.messages as Array<Record<string, unknown>>;
    expect(String(hop1Msgs[0]!.content)).toContain("Always keep changes minimal.");
    const hop2Msgs = sentBodies[1]!.messages as Array<Record<string, unknown>>;
    const assistantHop1 = hop2Msgs.find((m) => m.role === "assistant");
    expect(assistantHop1?.reasoning_content).toBe("Let me read hello.ts first.");

    // Context usage and spend ledger updated, including non-zero estimated cost from configured pricing.
    const session = h.store.getSession(sid);
    expect(session.project_context).toEqual({ used: 900, limit: 128_000, model: "deepseek-reasoner" });
    const spendRows = h.store.listSpend({ session_id: sid });
    expect(spendRows.length).toBe(3);
    expect(spendRows[0]!.provider_id).toBe(h.provider!.id);
    expect(spendRows[0]!.purpose).toBe("project");
    expect(spendRows.every((row) => row.estimated_cost_usd_ticks !== null && row.estimated_cost_usd_ticks > 0)).toBe(true);

    // Task map replay matches executed tool calls.
    const replay = await h.call<AgentReplay>("GET", `/v1/project-sessions/${sid}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.body.calls.map((c) => c.tool)).toEqual(["read_file", "edit_file"]);
    expect(replay.body.calls[0]!.place).toEqual({ zone: "project", path: "hello.ts" });
    expect(h.frames.length).toBeGreaterThanOrEqual(4);
  });

  test("once a mail was quoted into the session, a model endpoint's command waits on your card under allow all too (ADR 0126)", async () => {
    let calls = 0;
    const h = await startHarness({ permission: "allow_all", fetch: async () => {
      calls += 1;
      return calls === 1
        ? sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "tc_mail", type: "function", function: { name: "shell", arguments: JSON.stringify({ command: "touch from-mail.txt" }) } }] }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
        ])
        : sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Not run." }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
    } });
    const made = await h.call<SessionDetail>("POST", "/v1/project-sessions", { dir: h.projectDir, agent: "endpoint", provider_id: h.provider!.id, model: "deepseek-chat" });
    await h.call("POST", `/v1/sessions/${made.body.id}/messages`, { body: QUOTED_MAIL });
    await until(() => h.store.latestAgentRun(made.body.id)?.status === "waiting_approval");
    const run = h.store.latestAgentRun(made.body.id)!;
    expect(run.approval).toMatchObject({ kind_key: "shell" });
    await h.call("POST", `/v1/agent-runs/${run.id}/deny`);
    await until(() => h.store.getAgentRun(run.id).status === "completed");
    expect(existsSync(join(h.projectDir, "from-mail.txt"))).toBe(false);
  });

  test("ask-first gates writes with an approval card, and Stop repairs dangling tool calls for the next run", async () => {
    let calls = 0;
    const h = await startHarness({
      permission: "ask_first",
      fetch: async (_url, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; tool_call_id?: string }> };
        if (calls === 1) {
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_write_1",
                    type: "function",
                    function: { name: "write_file", arguments: JSON.stringify({ path: "new.txt", content: "ok" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ]);
        }
        // On second run after Stop, verify dangling tool call was patched with a tool result.
        const patched = body.messages.find((m) => m.role === "tool" && m.tool_call_id === "tc_write_1");
        expect(patched).toBeDefined();
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Recovered cleanly." }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
      },
    });

    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Create new.txt" });
    const waiting = await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.status === "waiting_approval" ? r.body.run : null;
    });
    expect(waiting.approval?.kind_key).toBe("file-write");

    // Stop while waiting on approval card: file must not be written.
    const stopped = await h.call<AgentRun>("POST", `/v1/agent-runs/${waiting.id}/stop`);
    expect(stopped.status).toBe(200);
    await h.api.projects.idle();

    // Next message runs without 400 dangling tool_call_id error.
    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Continue anyway" });
    const done = await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.id !== waiting.id && r.body.run?.status === "completed" ? r.body.run : null;
    });
    expect(done.status).toBe("completed");
  });

  test("refuses creating an endpoint session when no provider has models, and remote routes validate provider_id and effort", async () => {
    const h = await startHarness({
      withProvider: false,
      fetch: async () => sseResponse([]),
    });
    const refused = await h.call<{ error: { code: string } }>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe("agent_not_installed");

    // Remote route validation accepts provider_id and thinking levels like "none".
    const id = ulid();
    expect(() =>
      validateBusiness({
        v: 1,
        id,
        method: "POST",
        path: "/v1/project-sessions",
        body: { agent: "endpoint", dir: "/tmp/repo", provider_id: "prov_1", model: "deepseek-reasoner", effort: "none" },
      }),
    ).not.toThrow();
    expect(() =>
      validateBusiness({
        v: 1,
        id,
        method: "PATCH",
        path: `/v1/project-sessions/${ulid()}`,
        body: { provider_id: "prov_1", model: "deepseek-chat", effort: "none" },
      }),
    ).not.toThrow();
    expect(() =>
      validateBusiness({
        v: 1,
        id,
        method: "PATCH",
        path: `/v1/project-sessions/${ulid()}`,
        body: { consult: { on: true, members: [{ agent: "endpoint", provider_id: "prov_1", model: "deepseek-reasoner", effort: "high" }] } },
      }),
    ).not.toThrow();
  });

  test("another agent can consult an endpoint consultant in strict read-only mode", async () => {
    let seenTools: string[] = [];
    const h = await startHarness({
      permission: "allow_all",
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { tools?: Array<{ function?: { name?: string } }> };
        seenTools = (body.tools ?? []).map((t) => t.function?.name ?? "");
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Option B is cleaner." }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
      },
    });

    // Create a host endpoint session and mount consult directly via creating a consultant session.
    const host = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const consultant = h.store.createConsultantSession({
      parentId: host.body.id,
      agent: "endpoint",
      providerId: h.provider!.id,
      model: "deepseek-reasoner",
      effort: "high",
      name: "Consultant · DeepSeek",
    });
    const posted = h.store.transaction(() => h.store.postMessage(consultant.id, { body: "Compare A vs B" }));
    h.api.projects.heard(posted);
    await h.api.projects.idle();

    expect(seenTools).toContain("read_file");
    expect(seenTools).toContain("grep");
    expect(seenTools).not.toContain("write_file");
    expect(seenTools).not.toContain("edit_file");
    expect(seenTools).not.toContain("shell");
    expect(seenTools).not.toContain("consult");
  });

  test("/compact compacts history into a summary and /clear advances epoch while preserving replay", async () => {
    let callCount = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async (_url, init) => {
        callCount += 1;
        const body = JSON.parse(String(init?.body)) as { stream?: boolean; messages: Array<{ role: string; content: string }> };
        if (!body.stream) {
          return new Response(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: "Summary: discussed hello.ts." }, finish_reason: "stop" }],
              usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: `reply-${callCount}` }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
      },
    });
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "First question" });
    await h.api.projects.idle();
    const epochBefore = h.store.currentProjectApiEpoch(sid);

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "/compact" });
    await h.api.projects.idle();
    expect(h.store.currentProjectApiEpoch(sid)).toBe(epochBefore + 1);
    const afterCompact = h.store.listActiveProjectApiMessages(sid);
    expect(afterCompact[0]?.role).toBe("summary");
    expect(String(afterCompact[0]?.content)).toContain("Summary: discussed hello.ts.");

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "/clear" });
    await h.api.projects.idle();
    expect(h.store.currentProjectApiEpoch(sid)).toBe(epochBefore + 2);
    expect(h.store.getSession(sid).project_context).toBeNull();
  });

  test("daily spend cap stops an endpoint project session at hop boundary using its own estimated spend", async () => {
    let called = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async () => {
        called += 1;
        // Hop 1 uses enough tokens (100k input @ $0.55/M = $0.055) to exceed the $0.01 daily cap by estimation alone.
        return sseResponse([
          sseChunk({
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "tc_cap_1",
                  type: "function",
                  function: { name: "list_dir", arguments: JSON.stringify({ path: "." }) },
                }],
              },
              finish_reason: null,
            }],
          }),
          sseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: { prompt_tokens: 100_000, completion_tokens: 500, total_tokens: 100_500 },
          }),
        ]);
      },
    });
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;
    await h.store.patchSettings({ spend_cap_usd: 0.01 });

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Do work" });
    await h.api.projects.idle();
    // Hop 1 ran and its estimated spend tripped the cap before hop 2 could fire.
    expect(called).toBe(1);
    const spendRows = h.store.listSpend({ session_id: sid });
    expect(spendRows.length).toBe(1);
    expect(spendRows[0]!.cost_usd_ticks).toBeNull();
    expect(spendRows[0]!.estimated_cost_usd_ticks!).toBeGreaterThan(100_000_000);
    const run = h.store.latestAgentRun(sid);
    expect(run?.status).toBe("stopped");
  });

  test("continues once on output truncation, nudges once on empty reply, and picks coding thinking level by default", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async (_url, init) => {
        callIdx += 1;
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (callIdx === 1) {
          // Truncated prose reply (finish_reason: length).
          return sseResponse([
            sseChunk({ choices: [{ index: 0, delta: { content: "First half of answer." }, finish_reason: null }] }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "length" }] }),
          ]);
        }
        if (callIdx === 2) {
          return sseResponse([
            sseChunk({ choices: [{ index: 0, delta: { content: "Second half of answer." }, finish_reason: null }] }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
          ]);
        }
        if (callIdx === 3) {
          // Empty reply on second user message.
          return sseResponse([
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
          ]);
        }
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Recovered after empty nudge." }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
      },
    });

    // No explicit effort -> should pick coding default ("low" or higher, not "none") from ["none", "low", "high"].
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Write a detailed answer" });
    await h.api.projects.idle();
    expect(callIdx).toBe(2);
    // Default thinking should NOT disable thinking (thinking: { type: "disabled" } is only sent for "none").
    expect(sentBodies[0]!.thinking).not.toEqual({ type: "disabled" });
    const msgs1 = h.store.listMessages(sid, { limit: 20 }).items;
    const reply1 = msgs1.filter((m) => m.kind === "bot")[0];
    expect(reply1?.body).toContain("First half of answer.");
    expect(reply1?.body).toContain("Second half of answer.");

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Second prompt" });
    await h.api.projects.idle();
    expect(callIdx).toBe(4);
    const msgs2 = h.store.listMessages(sid, { limit: 20 }).items;
    const reply2 = msgs2.filter((m) => m.kind === "bot")[0];
    expect(reply2?.body).toContain("Recovered after empty nudge.");
  });

  test("fails cleanly when truncated twice in a row instead of silently posting partial text", async () => {
    let calls = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async () => {
        calls += 1;
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: `Cut chunk ${calls}` }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "length" }] }),
        ]);
      },
    });
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Write something huge" });
    await h.api.projects.idle();
    expect(calls).toBe(2);
    const run = h.store.latestAgentRun(sid);
    expect(run?.status).toBe("failed");
    const msgs = h.store.listMessages(sid, { limit: 20 }).items;
    expect(msgs.some((m) => m.kind === "bot")).toBe(false);
    expect(msgs.some((m) => m.kind === "system" && /截断|truncated/i.test(m.body))).toBe(true);
  });

  test("Gemini endpoint preserves thought_signature extra_content across multi-hop parallel tool calls without index", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let hop = 0;
    const h = await startHarness({
      permission: "auto",
      withProvider: false,
      fetch: async (_url, init) => {
        hop += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        if (hop === 1) {
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    id: "gem_tc_1",
                    type: "function",
                    function: { name: "list_dir", arguments: "" },
                    extra_content: { google: { thought_signature: "CvcQ_gemini_sig==" } },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    id: "gem_tc_2",
                    type: "function",
                    function: { name: "read_file", arguments: JSON.stringify({ path: "hello.ts" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 3100, completion_tokens: 80, total_tokens: 3180 },
            }),
          ]);
        }
        // Verify hop 2 echoes Gemini's thought_signature back on the first tool call.
        const msgs = body.messages as Array<Record<string, unknown>>;
        const assistant = msgs.find((m) => m.role === "assistant")!;
        const calls = assistant.tool_calls as Array<Record<string, unknown>>;
        if (!calls?.[0]?.extra_content) {
          return new Response(
            JSON.stringify([{ error: { code: 400, message: "Function call is missing a thought_signature in functionCall parts" } }]),
            { status: 400 },
          );
        }
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Inspected project with Gemini." }, finish_reason: null }] }),
          sseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 3400, completion_tokens: 30, total_tokens: 3430 },
          }),
        ]);
      },
    });
    const gemini = await h.store.createProvider({
      name: "Gemini",
      base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
      api_key: "sk-gemini-test",
      api_format: "openai",
      models: [{ name: "models/gemini-4-neon", thinking_levels: ["low", "medium", "high"], context_window: 1_000_000 }],
      default_model: "models/gemini-4-neon",
    });
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: gemini.id,
      model: "models/gemini-4-neon",
      effort: "high",
    });
    expect(created.status).toBe(201);
    const sid = created.body.id;

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Inspect the project" });
    await h.api.projects.idle();
    expect(hop).toBe(2);
    const run = h.store.latestAgentRun(sid);
    expect(run?.status).toBe("completed");
    const msgs = h.store.listMessages(sid, { limit: 20 }).items;
    expect(msgs.some((m) => m.kind === "bot" && m.body.includes("Inspected project with Gemini."))).toBe(true);
    const hop2Assistant = (sentBodies[1]!.messages as Array<Record<string, unknown>>).find((m) => m.role === "assistant")!;
    expect((hop2Assistant.tool_calls as Array<Record<string, unknown>>)[0]!.extra_content).toEqual({
      google: { thought_signature: "CvcQ_gemini_sig==" },
    });
  });

  test("plan mode: omits write/shell tools, supports submit_plan revision and approval that unlocks edits, and blocks hallucinated writes", async () => {
    const seenToolNames: string[][] = [];
    let hop = 0;
    const h = await startHarness({
      permission: "auto",
      fetch: async (_url, init) => {
        hop += 1;
        const body = JSON.parse(String(init?.body)) as {
          tools?: Array<{ function: { name: string } }>;
          messages: Array<{ role: string; content?: unknown }>;
        };
        seenToolNames.push((body.tools ?? []).map((t) => t.function.name));

        if (hop === 1) {
          // Model tries a hallucinated write_file (must be refused) alongside submit_plan in hop 2.
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_plan_write",
                    type: "function",
                    function: { name: "write_file", arguments: JSON.stringify({ path: "blocked.txt", content: "nope" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ]);
        }
        if (hop === 2) {
          // Verify write_file was denied by plan mode guard, then submit draft plan v1.
          const toolResult = body.messages.filter((m) => m.role === "tool").at(-1);
          expect(String(toolResult?.content)).toContain("Plan mode is active");
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_submit_1",
                    type: "function",
                    function: { name: "submit_plan", arguments: JSON.stringify({ plan: "## Plan v1\nBump hello.ts to 2" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ]);
        }
        if (hop === 3) {
          // Verify user revision feedback reached the model while still in plan mode, then submit v2.
          const toolResult = body.messages.filter((m) => m.role === "tool").at(-1);
          expect(String(toolResult?.content)).toContain("Make it version 3");
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_submit_2",
                    type: "function",
                    function: { name: "submit_plan", arguments: JSON.stringify({ plan: "## Plan v2\nBump hello.ts to 3" }) },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ]);
        }
        if (hop === 4) {
          // After approval, plan mode is off and edit_file is unlocked.
          return sseResponse([
            sseChunk({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "tc_edit_after_plan",
                    type: "function",
                    function: {
                      name: "edit_file",
                      arguments: JSON.stringify({ path: "hello.ts", old_string: "version = 1", new_string: "version = 3" }),
                    },
                  }],
                },
                finish_reason: null,
              }],
            }),
            sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ]);
        }
        return sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "Implemented Plan v2 (version = 3)." }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]);
      },
    });

    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;

    // Enable plan mode via PATCH route (verify capabilities allow it).
    const patched = await h.call<SessionDetail>("PATCH", `/v1/project-sessions/${sid}`, { mode: "plan" });
    expect(patched.status).toBe(200);
    expect(patched.body.project_mode).toBe("plan");

    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Plan a version bump" });

    // Wait for Plan v1 card.
    const card1 = await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.status === "waiting_approval" && r.body.run.approval?.kind_key === "plan" ? r.body.run : null;
    });
    expect(card1.approval?.summary).toContain("Plan v1");
    expect(existsSync(join(h.projectDir, "blocked.txt"))).toBe(false);

    // Send a revision line while the plan card waits.
    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Make it version 3 instead" });

    // Wait for Plan v2 card.
    const card2 = await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.status === "waiting_approval" && r.body.run.approval?.summary.includes("Plan v2") ? r.body.run : null;
    });
    expect(h.store.projectOf(sid)?.mode).toBe("plan");

    // Approve Plan v2 -> plan mode turns off and implementation runs in the same run.
    const approved = await h.call<AgentRun>("POST", `/v1/agent-runs/${card2.id}/approve`);
    expect(approved.status).toBe(200);
    await h.api.projects.idle();

    expect(h.store.projectOf(sid)?.mode).toBeNull();
    expect(readFileSync(join(h.projectDir, "hello.ts"), "utf8")).toContain("version = 3");

    // Verify plan-mode hops omitted write/shell tools and included submit_plan, while post-approval hop flipped them.
    expect(seenToolNames[0]).toContain("submit_plan");
    expect(seenToolNames[0]).not.toContain("edit_file");
    expect(seenToolNames[0]).not.toContain("shell");
    expect(seenToolNames[3]).not.toContain("submit_plan");
    expect(seenToolNames[3]).toContain("edit_file");
    expect(seenToolNames[3]).toContain("shell");
  });

  test("plan mode: plain-text plan raises approval card and Keep planning leaves plan mode on", async () => {
    const h = await startHarness({
      permission: "auto",
      fetch: async () =>
        sseResponse([
          sseChunk({ choices: [{ index: 0, delta: { content: "## Markdown Plan\n1. Inspect\n2. Refactor" }, finish_reason: null }] }),
          sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        ]),
    });
    const created = await h.call<SessionDetail>("POST", "/v1/project-sessions", {
      agent: "endpoint",
      dir: h.projectDir,
      provider_id: h.provider!.id,
    });
    const sid = created.body.id;
    await h.call("PATCH", `/v1/project-sessions/${sid}`, { mode: "plan" });
    await h.call("POST", `/v1/sessions/${sid}/messages`, { body: "Draft a refactor plan" });

    const waiting = await waitFor(async () => {
      const r = await h.call<{ run: AgentRun | null }>("GET", `/v1/project-sessions/${sid}/run`);
      return r.body.run?.status === "waiting_approval" && r.body.run.approval?.kind_key === "plan" ? r.body.run : null;
    });
    expect(waiting.approval?.summary).toContain("## Markdown Plan");

    // Click Keep planning (deny) -> plan mode remains on and run finishes cleanly.
    await h.call("POST", `/v1/agent-runs/${waiting.id}/deny`);
    await h.api.projects.idle();
    expect(h.store.projectOf(sid)?.mode).toBe("plan");
    expect(h.store.latestAgentRun(sid)?.status).toBe("completed");
    const msgs = h.store.listMessages(sid, { limit: 20 }).items;
    expect(msgs.some((m) => m.kind === "bot" && m.body.includes("## Markdown Plan"))).toBe(true);
  });
});
