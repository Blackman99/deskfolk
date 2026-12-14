/**
 * Stand-in ACP agent for OpenCode and ZCode project-session tests: speaks JSON-RPC over stdio and
 * replays scenarios from `FAKE_ACP_SCRIPT` (JSON file). Shared by OpenCode and ZCode tests.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Script = {
  agent?: "opencode" | "zcode";
  capabilities?: Record<string, unknown>;
  commands?: Array<{ name: string; description?: string }>;
  models?: Array<{ value: string; name?: string }>;
  defaultModel?: string;
  sessions?: Array<{
    sessionId: string;
    cwd: string;
    title: string;
    updatedAt: string;
    _meta?: Record<string, unknown>;
    history?: Array<Record<string, unknown>>;
  }>;
  turns?: Array<{
    say?: string;
    tool?: {
      id?: string;
      name: string;
      kind?: string;
      title?: string;
      rawInput?: Record<string, unknown>;
      locations?: Array<{ path: string }>;
      askPermission?: boolean;
      writePath?: string;
      writeContent?: string;
      child?: { id: string; parentID?: string; title?: string };
    };
    childAfter?: {
      childId: string;
      title: string;
      toolName: string;
      toolKind?: string;
      rawInput?: Record<string, unknown>;
      locations?: Array<{ path: string }>;
      followUpText: string;
    };
    askForm?: Record<string, unknown>;
    costUsd?: number;
    usage?: { inputTokens: number; outputTokens: number; cachedReadTokens?: number };
    contextUsed?: number;
    contextSize?: number;
  }>;
  logFile?: string;
};

const scriptPath = process.env.FAKE_ACP_SCRIPT;
const script: Script = scriptPath ? (JSON.parse(readFileSync(scriptPath, "utf8")) as Script) : {};
const isZcode = script.agent === "zcode";
const log: Array<Record<string, unknown>> = [];
const flushLog = () => {
  if (script.logFile) writeFileSync(script.logFile, JSON.stringify({ env: { OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT ?? null }, log }, null, 2));
};

let seq = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let turnIndex = 0;
let activeSession = "ses_fake_1";
let currentMode = "build";
let currentModel = script.defaultModel ?? "deepseek/deepseek-flash";
const deleted: string[] = [];

const send = (msg: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const notify = (method: string, params: Record<string, unknown>) => send({ jsonrpc: "2.0", method, params });
const callClient = (method: string, params: Record<string, unknown>) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve: (v) => resolve((v ?? {}) as Record<string, unknown>), reject });
    send({ jsonrpc: "2.0", id, method, params });
  });

const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: currentModel,
    options: script.models ?? [{ value: "deepseek/deepseek-flash", name: "DeepSeek Flash" }],
  },
  ...(!isZcode
    ? [{
        id: "mode",
        name: "Session Mode",
        category: "mode",
        type: "select",
        currentValue: currentMode,
        options: [{ value: "build", name: "Build" }, { value: "plan", name: "Plan" }],
      }]
    : []),
];

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id !== undefined && !msg.method) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
    return;
  }
  const method = msg.method ?? "";
  const params = msg.params ?? {};
  log.push({ method, params });
  flushLog();

  try {
    if (method === "initialize") {
      const defaultCaps = isZcode
        ? {
            loadSession: false,
            promptCapabilities: { image: false },
            sessionCapabilities: { resume: {} },
          }
        : {
            loadSession: true,
            mcpCapabilities: { http: true, sse: false },
            promptCapabilities: { embeddedContext: true, image: true },
            sessionCapabilities: { close: {}, delete: {}, fork: {}, list: {}, resume: {} },
            _meta: { "opencode/child-session-updates": true },
          };
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: script.capabilities ?? defaultCaps,
          agentInfo: { name: isZcode ? "ZCode" : "OpenCode", version: isZcode ? "0.3.2" : "2.5.1" },
        },
      });
      return;
    }

    if (method === "session/new") {
      activeSession = "ses_fake_new_1";
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: activeSession, configOptions: configOptions() } });
      if (script.commands) {
        notify("session/update", { sessionId: activeSession, update: { sessionUpdate: "available_commands_update", availableCommands: script.commands } });
      }
      return;
    }

    if (method === "session/resume") {
      activeSession = String(params.sessionId ?? activeSession);
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: configOptions() } });
      if (script.commands) {
        notify("session/update", { sessionId: activeSession, update: { sessionUpdate: "available_commands_update", availableCommands: script.commands } });
      }
      return;
    }

    if (method === "session/fork") {
      activeSession = `ses_fork_${String(params.sessionId ?? "src")}`;
      send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: activeSession, configOptions: configOptions() } });
      return;
    }

    if (method === "session/list") {
      const sessions = (script.sessions ?? []).filter((s) => !deleted.includes(s.sessionId));
      send({ jsonrpc: "2.0", id: msg.id, result: { sessions } });
      return;
    }

    if (method === "session/load") {
      const target = (script.sessions ?? []).find((s) => s.sessionId === params.sessionId);
      for (const update of target?.history ?? []) {
        notify("session/update", { sessionId: params.sessionId, update });
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: configOptions() } });
      return;
    }

    if (method === "session/delete") {
      deleted.push(String(params.sessionId ?? ""));
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }

    if (method === "session/close") {
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }

    if (method === "session/set_config_option") {
      if (params.configId === "mode") currentMode = String(params.value ?? "build");
      if (params.configId === "model") currentModel = String(params.value ?? currentModel);
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: configOptions() } });
      return;
    }

    if (method === "session/prompt") {
      const turn = script.turns?.[turnIndex++] ?? { say: "ok" };
      if (turn.askForm) {
        const ans = await callClient("elicitation/create", { message: "question", requestedSchema: turn.askForm });
        log.push({ elicitationAnswer: ans });
        flushLog();
      }
      if (turn.tool) {
        const tcId = turn.tool.id ?? `call_${turnIndex}`;
        const meta = turn.tool.child ? { "opencode/child-session": turn.tool.child } : undefined;
        notify("session/update", {
          sessionId: activeSession,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: tcId,
            name: turn.tool.name,
            title: turn.tool.title ?? turn.tool.name,
            kind: turn.tool.kind ?? "other",
            status: "pending",
            locations: turn.tool.locations ?? [],
            rawInput: turn.tool.rawInput ?? {},
            ...(meta ? { _meta: meta } : {}),
          },
        });
        notify("session/update", {
          sessionId: activeSession,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: tcId,
            name: turn.tool.name,
            title: turn.tool.title ?? turn.tool.name,
            kind: turn.tool.kind ?? "other",
            status: "in_progress",
            locations: turn.tool.locations ?? [],
            rawInput: turn.tool.rawInput ?? {},
            ...(meta ? { _meta: meta } : {}),
          },
        });
        if (turn.tool.askPermission) {
          const permRes = await callClient("session/request_permission", {
            sessionId: activeSession,
            toolCall: {
              toolCallId: tcId,
              name: turn.tool.name,
              title: turn.tool.title ?? turn.tool.name,
              kind: turn.tool.kind ?? "other",
              status: "pending",
              locations: turn.tool.locations ?? [],
              rawInput: turn.tool.rawInput ?? {},
              ...(meta ? { _meta: meta } : {}),
            },
            options: [
              { optionId: "once", kind: "allow_once", name: "Allow once" },
              { optionId: "reject", kind: "reject_once", name: "Reject" },
            ],
          });
          const picked = (permRes.outcome as { optionId?: string } | undefined)?.optionId;
          if (picked === "reject") {
            notify("session/update", { sessionId: activeSession, update: { sessionUpdate: "tool_call_update", toolCallId: tcId, status: "failed" } });
            send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "cancelled", usage: turn.usage } });
            return;
          }
        }
        if (turn.tool.writePath) writeFileSync(turn.tool.writePath, turn.tool.writeContent ?? "written");
        notify("session/update", {
          sessionId: activeSession,
          update: { sessionUpdate: "tool_call_update", toolCallId: tcId, status: "completed", ...(meta ? { _meta: meta } : {}) },
        });
      }
      if (turn.say) {
        notify("session/update", { sessionId: activeSession, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: turn.say } } });
      }
      if (turn.costUsd !== undefined || turn.contextUsed !== undefined) {
        notify("session/update", {
          sessionId: activeSession,
          update: {
            sessionUpdate: "usage_update",
            used: turn.contextUsed ?? 1000,
            size: turn.contextSize ?? 128000,
            ...(turn.costUsd !== undefined ? { cost: { amount: turn.costUsd, currency: "USD" } } : {}),
          },
        });
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", ...(turn.usage ? { usage: turn.usage } : {}) } });

      if (turn.childAfter) {
        const ca = turn.childAfter;
        setTimeout(async () => {
          const meta = { "opencode/child-session": { id: ca.childId, parentID: activeSession, depth: 1, title: ca.title } };
          notify("session/update", {
            sessionId: activeSession,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "CHILD_INTERNAL_SHOULD_NOT_LEAK" }, _meta: meta },
          });
          notify("session/update", {
            sessionId: activeSession,
            update: { sessionUpdate: "usage_update", used: 999999, size: 1000000, cost: { amount: 99, currency: "USD" }, _meta: meta },
          });
          await callClient("session/request_permission", {
            sessionId: activeSession,
            toolCall: {
              toolCallId: `${ca.childId}:call_1`,
              name: ca.toolName,
              title: ca.toolName,
              kind: ca.toolKind ?? "read",
              status: "pending",
              locations: ca.locations ?? [],
              rawInput: ca.rawInput ?? {},
              _meta: meta,
            },
            options: [
              { optionId: "once", kind: "allow_once", name: "Allow once" },
              { optionId: "reject", kind: "reject_once", name: "Reject" },
            ],
          });
          notify("session/update", {
            sessionId: activeSession,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ca.followUpText } },
          });
        }, 30);
      }
      return;
    }

    if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (error) {
    if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(error) } });
    }
  }
});
