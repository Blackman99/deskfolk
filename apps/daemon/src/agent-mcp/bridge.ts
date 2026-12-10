/**
 * The app's own tools as an MCP server a local agent connects to (ADR 0079): `end_turn`, `submit`,
 * `ask_user`, `delegate` and the rest, with your MCP servers' tools behind the app's own MCP host,
 * as every Bot has them. Claude Code gets them in process (ADR 0061); an agent in a process of its
 * own reaches them at `http://127.0.0.1:17890/v1/agent-mcp/<token>`, or through the daemon's stdio
 * shim (`--agent-mcp`) when it only speaks stdio MCP.
 *
 * The token is the whole credential: minted for one segment of one turn, never written anywhere,
 * handed to the agent only in the launch it makes, and gone when the segment ends — a call that
 * comes in after that is told the segment is over. The route sits before the daemon's own bearer
 * check, takes no browser origin and no host but the loopback, and is not on the phone's relay.
 */
import type { AgentToolBridge } from "../engine/agent-runner";

export const AGENT_MCP_PREFIX = "/v1/agent-mcp/";
/** The header an agent's stdio shim reads its token from, and sends back. */
export const AGENT_MCP_TOKEN_ENV = "DESKFOLK_AGENT_MCP_TOKEN";
export const AGENT_MCP_URL_ENV = "DESKFOLK_AGENT_MCP_URL";

const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"]);

type Entry = { turnId: string; bridge: AgentToolBridge };
type RpcRequest = { jsonrpc?: unknown; id?: string | number | null; method?: unknown; params?: unknown };
type RpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** The port the daemon listens on, once it does: agents reach the app's tools there. */
let listening: number | null = null;
export function setAgentMcpPort(port: number | null): void {
  listening = port;
}
export function agentMcpPort(): number | null {
  return listening;
}
const entries = new Map<string, Entry>();

/** A new token for one segment's tools. */
export function mintAgentMcp(turnId: string, bridge: AgentToolBridge): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Buffer.from(bytes).toString("base64url");
  entries.set(token, { turnId, bridge });
  return token;
}

export function revokeAgentMcp(token: string | null | undefined): void {
  if (token) entries.delete(token);
}

/** For tests: how many segments have their tools mounted. */
export function mountedAgentMcp(): number {
  return entries.size;
}

/** Whether a request is for the agents' MCP route (matched before the daemon's own token check). */
export function isAgentMcpPath(path: string): boolean {
  return path.startsWith(AGENT_MCP_PREFIX);
}

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

function rpcError(id: string | number | null, code: number, message: string): RpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleRpcMessage(entry: Entry, raw: unknown): Promise<RpcResponse | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return rpcError(null, -32600, "Invalid Request");
  }
  const msg = raw as RpcRequest;
  const hasId = msg.id !== undefined;
  const id = (typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null) ? msg.id : null;
  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return hasId ? rpcError(id, -32600, "Invalid Request") : null;
  }
  // Notifications carry no `id` and expect no JSON-RPC response body.
  if (!hasId) return null;

  const params = (msg.params && typeof msg.params === "object" && !Array.isArray(msg.params))
    ? (msg.params as Record<string, unknown>)
    : {};

  switch (msg.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(asked) ? asked : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "deskfolk", version: "1" },
          ...(entry.bridge.instructions ? { instructions: entry.bridge.instructions } : {}),
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: entry.bridge.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: { type: "object" as const, ...tool.inputSchema },
            ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
          })),
        },
      };
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      if (!name) return rpcError(id, -32602, "Invalid params: missing tool name");
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments))
        ? (params.arguments as Record<string, unknown>)
        : {};
      try {
        const out = await entry.bridge.call(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text" as const, text: out.text }], ...(out.isError ? { isError: true } : {}) },
        };
      } catch (error) {
        return rpcError(id, -32603, error instanceof Error ? error.message : String(error));
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

/**
 * Answers one MCP request: stateless JSON-RPC 2.0 over HTTP without loading `@modelcontextprotocol/sdk`
 * or `zod` into the daemon at startup. An answer that waits on an approval card holds the request
 * open for as long as that takes (`server.timeout(request, 0)` lifts Bun's idle cut).
 */
export async function handleAgentMcp(request: Request, keepOpen?: (request: Request) => void): Promise<Response> {
  const url = new URL(request.url);
  if (request.headers.get("Origin")) return Response.json({ error: { code: "forbidden_origin", message: "origin is not allowed" } }, { status: 403 });
  if (!LOOPBACK_HOST.test(request.headers.get("Host") ?? url.host)) return Response.json({ error: { code: "forbidden", message: "loopback only" } }, { status: 403 });
  const token = url.pathname.slice(AGENT_MCP_PREFIX.length);
  const entry = /^[A-Za-z0-9_-]{43}$/.test(token) ? entries.get(token) : undefined;
  if (!entry) return Response.json({ error: { code: "not_found", message: "this segment has ended" } }, { status: 404 });
  if (request.method !== "POST") {
    return Response.json(rpcError(null, -32000, "Method not allowed."), { status: 405, headers: { Allow: "POST" } });
  }
  keepOpen?.(request);
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error: Invalid JSON"), { status: 400 });
  }
  if (Array.isArray(payload)) {
    if (payload.length === 0) return Response.json(rpcError(null, -32600, "Invalid Request"), { status: 400 });
    const responses = (await Promise.all(payload.map((item) => handleRpcMessage(entry, item)))).filter((r): r is RpcResponse => r !== null);
    if (responses.length === 0) return new Response(null, { status: 202 });
    return Response.json(responses, { status: 200 });
  }
  const response = await handleRpcMessage(entry, payload);
  if (!response) return new Response(null, { status: 202 });
  return Response.json(response, { status: 200 });
}
