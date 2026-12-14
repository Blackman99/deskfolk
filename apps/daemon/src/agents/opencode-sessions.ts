/**
 * Your OpenCode sessions to carry on as project sessions, asked of `opencode acp` itself:
 * `session/list` (paginated, child sessions skipped via `_meta["opencode/child-session"]`, legacy
 * Bot turns skipped via `isAppsOwn`), and `session/load` for the conversation lines. OpenCode
 * supports `session/fork`, so carrying one on branches it and leaves the terminal session intact.
 */
import type { AgentSessionListing } from "@real-bot/protocol";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { RpcPeer } from "../engine/agent/jsonrpc";
import { pathsOf } from "../engine/agent/drivers/acp";
import { absoluteFrom, unwrapShell, type AppAction, type AppActionName } from "../engine/agent/policy";
import { isAppsOwn, type AgyReplayEntry } from "./agy-sessions";
import type { ImportedLine, ImportedSession } from "./agent-sessions";
import { OPENCODE_ASK_TIMEOUT_MS, withAcpProject } from "./opencode-acp";
import type { ResolvedAgent } from "./runtime";

export const OPENCODE_SESSIONS_MAX_AGE_MS = 60_000;

export type OpenCodeSessionInfo = {
  sessionId: string;
  cwd?: string | null;
  title?: string | null;
  updatedAt?: string | null;
  _meta?: Record<string, unknown> | null;
};

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** OpenCode marks every subagent child session in `session/list` with `_meta["opencode/child-session"]`. */
export function isOpenCodeChildSession(session: OpenCodeSessionInfo): boolean {
  return Boolean(session._meta && session._meta["opencode/child-session"]);
}

export function opencodeListing(session: OpenCodeSessionInfo): AgentSessionListing {
  const title = (session.title ?? "").split("\n").find((line) => line.trim())?.trim() ?? "";
  return {
    agent: "opencode",
    session_id: session.sessionId,
    config_dir: null,
    title: title.slice(0, 200) || session.sessionId,
    cwd: session.cwd ? real(session.cwd) : null,
    git_branch: null,
    modified_at: session.updatedAt ?? new Date(0).toISOString(),
    size: 0,
  };
}

/** Every session OpenCode lists across pages (100 per page). */
export async function listOpenCodeSessions(rpc: RpcPeer): Promise<OpenCodeSessionInfo[]> {
  const out: OpenCodeSessionInfo[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 50; pages += 1) {
    const page: { sessions?: OpenCodeSessionInfo[]; nextCursor?: string | null } = await rpc.request(
      "session/list",
      cursor ? { cursor } : {},
      OPENCODE_ASK_TIMEOUT_MS,
    );
    for (const session of page.sessions ?? []) if (typeof session?.sessionId === "string") out.push(session);
    cursor = typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : null;
    if (!cursor) break;
  }
  return out;
}

/**
 * Loads one OpenCode session via `session/load` for import or task-map replay. Child-session
 * updates (`_meta["opencode/child-session"]`) are skipped so subagent traffic stays out of the
 * top-level transcript.
 */
export async function loadOpenCodeSession(
  rpc: RpcPeer,
  sessionId: string,
  cwd: string,
): Promise<{ entries: AgyReplayEntry[]; title: string | null }> {
  const entries: AgyReplayEntry[] = [];
  const tools = new Map<string, Extract<AgyReplayEntry, { kind: "tool" }>>();
  let title: string | null = null;
  rpc.onNotification((method, params) => {
    const p = (params ?? {}) as { sessionId?: string; update?: Record<string, unknown>; _meta?: Record<string, unknown> };
    if (method !== "session/update" || p.sessionId !== sessionId || !p.update) return;
    const update = p.update;
    if (p._meta?.["opencode/child-session"] || (update._meta as Record<string, unknown> | undefined)?.["opencode/child-session"]) return;
    const kind = update.sessionUpdate;
    if (kind === "user_message_chunk" || kind === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type !== "text" || typeof content.text !== "string") return;
      const speaker = kind === "user_message_chunk" ? "user" : "agent";
      const last = entries.at(-1);
      if (last && last.kind === speaker) last.text += content.text;
      else entries.push({ kind: speaker, text: content.text });
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = String(update.toolCallId ?? "");
      if (!id) return;
      const known = tools.get(id);
      if (known) known.update = { ...known.update, ...update };
      else {
        const entry = { kind: "tool" as const, id, update };
        tools.set(id, entry);
        entries.push(entry);
      }
    } else if (kind === "session_info_update" && typeof update.title === "string") title = update.title;
  });
  await rpc.request("session/load", { sessionId, cwd, mcpServers: [] }, OPENCODE_ASK_TIMEOUT_MS * 2);
  await rpc.request("session/close", { sessionId }, 5_000).catch(() => undefined);
  return { entries, title };
}

export function opencodeImported(session: OpenCodeSessionInfo, loaded: { entries: AgyReplayEntry[]; title: string | null }): ImportedSession {
  const said = loaded.entries.filter((entry): entry is Extract<AgyReplayEntry, { kind: "user" | "agent" }> => entry.kind !== "tool" && entry.text.trim().length > 0);
  const end = Date.parse(session.updatedAt ?? "") || Date.now();
  const lines: ImportedLine[] = said.map((entry, index) => ({
    role: entry.kind === "user" ? "user" : "assistant",
    text: entry.text.trim(),
    at: new Date(end - (said.length - index)).toISOString(),
  }));
  const listed = opencodeListing(session);
  const emptyText = loaded.entries.filter((entry) => entry.kind !== "tool" && !entry.text.trim()).length;
  return {
    session_id: session.sessionId,
    title: loaded.title?.trim() || listed.title,
    cwd: listed.cwd,
    lines,
    tool_calls: loaded.entries.length - said.length - emptyText,
  };
}

/**
 * Translates an ACP tool call (OpenCode or generic ACP like ZCode) into the app's policy action.
 * Unknown tools (`execute`, MCP tools, etc.) map to `other`, which asks under ask-first and is
 * refused under read-only and plan mode.
 */
export function acpToolActionOf(
  tool: { name?: string | null; kind: string | null; title: string; rawInput: Record<string, unknown>; locations: string[] },
  cwd: string,
): AppAction {
  const raw = tool.rawInput;
  const name = (tool.name ?? "").toLowerCase();
  const kind = (tool.kind ?? "").toLowerCase();
  const str = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : null);
  const callCwd = str("cwd") ?? str("workdir") ?? cwd;
  const command = str("command") ?? str("cmd") ?? (Array.isArray(raw.args) ? raw.args.map(String).join(" ") : null);
  const paths = [...new Set([...tool.locations, ...pathsOf(raw)].map((p) => absoluteFrom(callCwd, p)))];
  let appName: AppActionName;
  if (kind === "execute" || name === "shell" || name === "bash" || (command !== null && !paths.length && name !== "execute")) {
    appName = "shell";
  } else if (kind === "edit" || kind === "delete" || kind === "move" || name === "write" || name === "edit" || name === "apply_patch" || name === "patch") {
    appName = "write_file";
  } else if (kind === "read" || name === "read" || name === "read_file") {
    appName = "read_file";
  } else if (kind === "search" || name === "glob" || name === "grep" || name === "list" || name === "ls") {
    appName = "list_dir";
  } else if (kind === "fetch" || name === "webfetch" || name === "websearch" || name === "web_search" || name === "web_fetch") {
    appName = "web";
  } else {
    appName = "other";
  }
  const vendorTool = tool.name || tool.title || tool.kind || "tool";
  return {
    appName,
    vendorTool,
    cwd: callCwd,
    paths,
    ...(appName === "shell" && command !== null ? { command: unwrapShell(command) } : {}),
  };
}

export type OpenCodeSessions = {
  list(limit: number, exclude: ReadonlySet<string>, workspace: string | null): Promise<AgentSessionListing[]>;
  read(sessionId: string): Promise<ImportedSession | null>;
};

export function createOpenCodeSessions(deps: { resolve: () => Promise<ResolvedAgent>; now?: () => number }): OpenCodeSessions {
  const now = deps.now ?? Date.now;
  let kept: { sessions: OpenCodeSessionInfo[]; at: number } | null = null;
  const ask = async <T>(question: (rpc: RpcPeer) => Promise<T>): Promise<T> => {
    const oc = await deps.resolve();
    if (!oc.ok) throw new Error(oc.error);
    return withAcpProject(oc, homedir(), async (rpc, caps) => {
      if (!caps.list || !caps.load) throw new Error("this OpenCode cannot list or load its sessions");
      return question(rpc);
    });
  };
  const sessions = async (): Promise<OpenCodeSessionInfo[]> => {
    if (kept && now() - kept.at < OPENCODE_SESSIONS_MAX_AGE_MS) return kept.sessions;
    const listed = await ask(listOpenCodeSessions);
    kept = { sessions: listed, at: now() };
    return listed;
  };
  return {
    async list(limit, exclude, workspace) {
      return (await sessions())
        .filter((session) => !isOpenCodeChildSession(session) && !exclude.has(session.sessionId) && !isAppsOwn(session, workspace))
        .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
        .slice(0, limit)
        .map(opencodeListing);
    },
    async read(sessionId) {
      return ask(async (rpc) => {
        const session = (await listOpenCodeSessions(rpc)).find((one) => one.sessionId === sessionId);
        if (!session) return null;
        return opencodeImported(session, await loadOpenCodeSession(rpc, sessionId, session.cwd ?? homedir()));
      });
    },
  };
}
