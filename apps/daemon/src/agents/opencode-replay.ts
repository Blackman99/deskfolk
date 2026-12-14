/**
 * Task-map replay for an OpenCode project session, read from `session/load`: OpenCode's replayed
 * updates carry no timestamps, so calls after each user line are matched to the app's stored lines
 * and spread between that line and the reply that followed it (same method as `agy-replay.ts`).
 */
import { homedir } from "node:os";
import type { AgentReplay, AgentReplayCall, AgentReplayLine } from "@real-bot/protocol";
import { fileOfCall, placeOfCall } from "../claude-code/tool-place";
import type { AgyReplayContext, AgyReplayLineInput } from "./agy-replay";
import type { AgyReplayEntry } from "./agy-sessions";
import { withAcpProject } from "./opencode-acp";
import { acpToolActionOf, loadOpenCodeSession } from "./opencode-sessions";
import type { ResolvedAgent } from "./runtime";

const FALLBACK_SPAN_MS = 60_000;

type Group = { text: string; tools: Array<Extract<AgyReplayEntry, { kind: "tool" }>> };
type Window = { start: number; end: number };

function groupsOf(entries: AgyReplayEntry[]): Group[] {
  const groups: Group[] = [];
  let current: Group = { text: "", tools: [] };
  let opened = false;
  for (const entry of entries) {
    if (entry.kind === "user") {
      if (opened || current.tools.length > 0) groups.push(current);
      current = { text: entry.text.trim(), tools: [] };
      opened = true;
    } else if (entry.kind === "tool") current.tools.push(entry);
  }
  if (opened || current.tools.length > 0) groups.push(current);
  return groups;
}

function match(groups: Group[], users: Array<{ index: number; text: string }>): number[] {
  const out: number[] = [];
  let from = 0;
  for (const group of groups) {
    let found = -1;
    if (group.text) {
      for (const pass of [0, 1]) {
        for (let i = from; i < users.length && found < 0; i += 1) {
          const text = users[i]!.text;
          if (!text) continue;
          if (pass === 0 ? text === group.text : text.includes(group.text) || group.text.includes(text)) found = i;
        }
        if (found >= 0) break;
      }
    }
    out.push(found);
    if (found >= 0) from = found + 1;
  }
  return out;
}

const when = (value: string): number => Date.parse(value);

/** Pure mapping from loaded OpenCode replay entries and the app's session lines to `AgentReplay`. */
export function opencodeReplayOf(entries: AgyReplayEntry[], lines: AgyReplayLineInput[], ctx: AgyReplayContext): AgentReplay {
  const users = lines.flatMap((line, index) => (line.kind === "user" ? [{ index, text: line.body.trim(), at: when(line.created_at) }] : []));
  const groups = groupsOf(entries);
  const matched = match(groups, users);
  const windows: Array<Window | null> = groups.map((_, i) => {
    const user = matched[i]! >= 0 ? users[matched[i]!]! : null;
    if (!user || !Number.isFinite(user.at)) return null;
    const reply = lines.slice(user.index + 1).find((line) => line.kind === "bot" && Number.isFinite(when(line.created_at)) && when(line.created_at) >= user.at);
    return { start: user.at, end: reply ? when(reply.created_at) : user.at + FALLBACK_SPAN_MS };
  });
  for (let i = 0; i < groups.length; i += 1) {
    if (windows[i]) continue;
    let j = i;
    while (j < groups.length && !windows[j]) j += 1;
    const before = i > 0 ? windows[i - 1]! : null;
    const after = j < groups.length ? windows[j]! : null;
    const now = lines.length ? Math.max(...lines.map((line) => when(line.created_at)).filter(Number.isFinite), Date.now() - FALLBACK_SPAN_MS) : Date.now() - FALLBACK_SPAN_MS;
    const end = after ? after.start : (before ? before.end : now) + FALLBACK_SPAN_MS;
    const start = before ? Math.min(before.end, end) : end - FALLBACK_SPAN_MS;
    const total = groups.slice(i, j).reduce((sum, group) => sum + group.tools.length, 0);
    let used = 0;
    for (let k = i; k < j; k += 1) {
      const share = total > 0 ? (end - start) / total : 0;
      windows[k] = { start: start + share * used, end: start + share * (used + groups[k]!.tools.length) };
      used += groups[k]!.tools.length;
    }
    i = j - 1;
  }
  const calls: AgentReplayCall[] = [];
  groups.forEach((group, g) => {
    const window = windows[g]!;
    const n = group.tools.length;
    group.tools.forEach((entry, i) => {
      const update = entry.update;
      const raw = (update.rawInput ?? update.args) as Record<string, unknown> | undefined;
      const locations = Array.isArray(update.locations) ? (update.locations as Array<{ path?: unknown }>).flatMap((one) => (typeof one.path === "string" ? [one.path] : [])) : [];
      const action = acpToolActionOf({
        name: typeof update.name === "string" ? update.name : null,
        kind: typeof update.kind === "string" ? update.kind : null,
        title: typeof update.title === "string" ? update.title : "",
        rawInput: raw && typeof raw === "object" ? raw : {},
        locations,
      }, ctx.projectDir);
      const frame = action.appName === "shell" ? { name: "shell", tool: "Bash", input: { command: action.command ?? "" } }
        : action.appName === "write_file" ? { name: "write_file", tool: "Write", input: { file_path: action.paths[0] ?? action.cwd } }
        : action.appName === "read_file" ? { name: "Read", tool: "Read", input: { file_path: action.paths[0] ?? action.cwd } }
        : action.appName === "list_dir" ? { name: "Grep", tool: "Grep", input: { path: action.paths[0] ?? action.cwd } }
        : action.appName === "web" ? { name: "WebFetch", tool: "WebFetch", input: {} }
        : { name: action.vendorTool, tool: action.vendorTool, input: {} };
      const { place, action: shellAction } = placeOfCall(frame.tool, frame.input, { projectDir: ctx.projectDir, cwd: action.cwd, home: ctx.home, configDirs: ctx.configDirs });
      const slot = (window.end - window.start) / (n + 1);
      const at = window.start + slot * (i + 1);
      const status = typeof update.status === "string" ? update.status : "";
      calls.push({
        id: entry.id,
        at: new Date(at).toISOString(),
        agent_id: null,
        tool: frame.name,
        place,
        ...(shellAction ? { action: shellAction } : {}),
        model: null,
        file: fileOfCall(frame.tool, frame.input),
        ok: status !== "failed" && status !== "error",
        duration_ms: Math.max(0, Math.round(slot)),
        decision: null,
      });
    });
  });
  const said: AgentReplayLine[] = [];
  for (let i = 0; i < groups.length; i += 1) {
    const text = groups[i]!.text;
    if (!text) continue;
    said.push({ kind: "say", at: new Date(windows[i]!.start).toISOString(), text });
  }
  return { session_id: ctx.sessionId, agent_session: ctx.agentSession, source_session: null, calls, subagents: [], said };
}

/** Asks OpenCode to load the session and returns its task-map replay; empty when unavailable. */
export async function readOpenCodeReplay(
  resolve: () => Promise<ResolvedAgent>,
  lines: AgyReplayLineInput[],
  ctx: { sessionId: string; agentSession: string | null; projectDir: string; configDirs?: string[] },
): Promise<AgentReplay> {
  const empty: AgentReplay = { session_id: ctx.sessionId, agent_session: ctx.agentSession, source_session: null, calls: [], subagents: [], said: [] };
  if (!ctx.agentSession) return empty;
  const oc = await resolve();
  if (!oc.ok) return empty;
  const loaded = await withAcpProject(oc, ctx.projectDir, async (rpc, caps) => {
    if (!caps.load) return null;
    return loadOpenCodeSession(rpc, ctx.agentSession!, ctx.projectDir);
  });
  if (!loaded) return empty;
  return opencodeReplayOf(loaded.entries, lines, { ...ctx, home: homedir() });
}
