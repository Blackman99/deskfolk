import {
  connectorFor,
  isProjectAgent,
  PROJECT_AGENT_CAPS,
  PROJECT_AGENTS,
  projectAgentCaps,
  type AgentRun,
  type AgentsStatusResponse,
  type ClaudeCodeStatus,
  type ProjectAgent,
  type Provider,
  type SessionSummary,
} from "@real-bot/protocol";
import type { VendorId } from "../model-source.ts";
import { agentStatusOf } from "../runner-choice.ts";
import { isConsultantSession } from "./session-groups.ts";
import { listingAgent, tildePath, type ImportListing } from "./import-claude-session.ts";
import { applyKeyOrder, type SidebarOrder } from "./sidebar-order.ts";

/** The agents a project session can run, in the order the sheet offers them (ADR 0095: Claude Code first, ADR 0099: then Codex). */
export { PROJECT_AGENTS };

/** Whether a project agent is available on this computer; null while the daemon has not reported yet. */
export function projectAgentInstalled(
  agent: ProjectAgent,
  claude: ClaudeCodeStatus | null,
  agents: AgentsStatusResponse | null,
  providers?: readonly Pick<Provider, "models">[],
): boolean | null {
  if (agent === "endpoint") return providers ? providers.some((p) => p.models.length > 0) : false;
  if (agent === "claude_code") return claude ? Boolean(claude.path) : null;
  if (!agents) return null;
  const status = agentStatusOf(agents, agent);
  if (agent === "zcode") return Boolean(status?.path) && !status?.error;
  return Boolean(status?.path);
}

/** The project agents confirmed available on this computer, in `PROJECT_AGENTS` order. */
export function installedProjectAgents(
  claude: ClaudeCodeStatus | null,
  agents: AgentsStatusResponse | null,
  providers?: readonly Pick<Provider, "models">[],
): ProjectAgent[] {
  return PROJECT_AGENTS.filter((agent) => projectAgentInstalled(agent, claude, agents, providers) === true);
}

/** Safe agent lookup: returns `projectAgentCaps(agent)` without crashing on unknown values from a newer daemon. */
export { projectAgentCaps };

/** Resolves the configured endpoint for an `endpoint` project session (explicit or Settings' default). */
export function projectEndpointOf(
  session: Pick<SessionSummary, "project_agent" | "project_provider_id">,
  providers: readonly Pick<Provider, "id" | "name" | "base_url" | "api_format" | "models">[],
  defaultProviderId?: string | null,
): Pick<Provider, "id" | "name" | "base_url" | "api_format" | "models"> | null {
  if (session.project_agent !== "endpoint") return null;
  if (session.project_provider_id) {
    return providers.find((p) => p.id === session.project_provider_id) ?? null;
  }
  return (defaultProviderId ? providers.find((p) => p.id === defaultProviderId && p.models.length > 0) : null)
    ?? providers.find((p) => p.models.length > 0)
    ?? null;
}

/** Built-in vendor logo id (e.g. `"deepseek"`) for an endpoint project session, or null for custom endpoints / local agents. */
export function projectSessionVendor(
  session: Pick<SessionSummary, "project_agent" | "project_provider_id">,
  providers: readonly Pick<Provider, "id" | "name" | "base_url" | "api_format" | "models">[],
  defaultProviderId?: string | null,
): VendorId | null {
  const ep = projectEndpointOf(session, providers, defaultProviderId);
  if (!ep) return null;
  return connectorFor(ep.base_url, ep.api_format)?.connector.id ?? null;
}

/** Display label for a project session's agent (endpoint name for `endpoint` sessions, or safe fallback). */
export function projectSessionAgentLabel(
  session: Pick<SessionSummary, "project_agent" | "project_provider_id">,
  providers: readonly Pick<Provider, "id" | "name" | "base_url" | "api_format" | "models">[],
  agentNames: Record<ProjectAgent, string>,
  defaultProviderId?: string | null,
): string {
  const agent = projectAgentOf(session);
  if (agent === "endpoint") {
    const ep = projectEndpointOf(session, providers, defaultProviderId);
    if (ep?.name) return ep.name;
  }
  return isProjectAgent(agent) ? agentNames[agent] : String(agent);
}

/**
 * One directory of the 「项目」 section and the project sessions that ran in it, newest first,
 * whichever agent each ran: a directory can hold sessions of different agents, each wearing its own mark.
 */
export type ProjectDirGroup = {
  dir: string;
  /** The last segment of the path: what the row says. */
  label: string;
  sessions: SessionSummary[];
};

/** The last segment of a directory path, either separator; the whole path when it has none. */
export function projectDirLabel(dir: string): string {
  const trimmed = dir.replace(/[\\/]+$/, "");
  const last = trimmed.split(/[\\/]/).pop();
  return last || trimmed || dir;
}

function newestFirst(a: SessionSummary, b: SessionSummary): number {
  return a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0;
}

/** The agent a project session runs; a row from before agents were named is Claude Code's. */
export function projectAgentOf(session: Pick<SessionSummary, "project_agent">): ProjectAgent {
  return session.project_agent ?? "claude_code";
}

/** When each directory got its first project session, read from every session that still exists. */
function dirFirstSeen(all: readonly SessionSummary[]): Map<string, string> {
  const first = new Map<string, string>();
  for (const session of all) {
    const dir = session.project_dir;
    if (session.kind !== "project" || !dir || isConsultantSession(session)) continue;
    const seen = first.get(dir);
    if (seen === undefined || session.created_at < seen) first.set(dir, session.created_at);
  }
  return first;
}

/**
 * Project sessions grouped by directory, whatever agent each ran; a session with no directory is
 * left out. Inside a directory the sessions run newest first. The directories themselves keep
 * their places: newest first by when each got its first session, so a new folder comes in on top,
 * and a new session, a new line or a read in one directory moves only that directory's rows.
 * `all` is every session (pinned, archived and filtered out too), so pinning a directory's oldest
 * session or showing only the working ones does not move its directory either.
 */
export function groupProjectSessions(
  sessions: readonly SessionSummary[],
  all: readonly SessionSummary[] = sessions,
  order?: Pick<SidebarOrder, "projectDirs" | "projectSessions">,
): ProjectDirGroup[] {
  const byDir = new Map<string, ProjectDirGroup>();
  for (const session of sessions) {
    const dir = session.project_dir;
    if (!dir || isConsultantSession(session)) continue;
    const group = byDir.get(dir);
    if (group) group.sessions.push(session);
    else byDir.set(dir, { dir, label: projectDirLabel(dir), sessions: [session] });
  }
  const groups = [...byDir.values()];
  for (const group of groups) {
    group.sessions.sort(newestFirst);
    const sessionOrder = order?.projectSessions[group.dir];
    if (sessionOrder && sessionOrder.length > 0) {
      group.sessions = applyKeyOrder(group.sessions, sessionOrder, (s) => s.id);
    }
  }
  const first = dirFirstSeen(all);
  const firstOf = (group: ProjectDirGroup): string =>
    first.get(group.dir) ?? group.sessions.reduce((min, s) => (s.created_at < min ? s.created_at : min), group.sessions[0]!.created_at);
  groups.sort((a, b) => {
    const at = firstOf(a);
    const bt = firstOf(b);
    if (at !== bt) return at < bt ? 1 : -1;
    return a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0;
  });
  return order?.projectDirs && order.projectDirs.length > 0
    ? applyKeyOrder(groups, order.projectDirs, (g) => g.dir)
    : groups;
}

/** The session a directory row's own actions go by: the open one when it is in this directory, else its newest. */
export function dirSession(group: ProjectDirGroup, selectedId: string | null): SessionSummary {
  return group.sessions.find((session) => session.id === selectedId) ?? group.sessions[0]!;
}

/** Whether the agent is at work in this run, or waiting on you inside it. */
export function isLiveRun(run: AgentRun | null | undefined): boolean {
  return run?.status === "running" || run?.status === "waiting_approval";
}

/** The project sessions whose newest run is live. */
export function liveRunSessionIds(runs: Readonly<Record<string, AgentRun>>): string[] {
  return Object.values(runs).filter(isLiveRun).map((run) => run.session_id);
}

/** One directory the sheet offers: start a session in it, or carry on one of the terminal's from it. */
export type PickerDir = {
  dir: string;
  label: string;
  /** The agent's terminal sessions that ran in it, newest first. */
  listings: ImportListing[];
  /** When anything last happened in it, a terminal session or one of the app's. */
  latest: string;
};

/**
 * The directories the sheet offers for an agent, newest first: where the terminal's sessions of any
 * agent ran and where the app's project sessions did, each once. Under its directory each lists
 * only the picked agent's terminal sessions, and only for an agent whose sessions can be carried
 * on (`PROJECT_AGENT_CAPS`); the rest only say which folders you worked in lately. A terminal
 * session with no directory is left out.
 */
export function pickerDirs(
  listings: readonly ImportListing[],
  sessions: readonly SessionSummary[],
  agent: ProjectAgent,
): PickerDir[] {
  const byDir = new Map<string, PickerDir>();
  const at = (dir: string, when: string): PickerDir => {
    let entry = byDir.get(dir);
    if (!entry) {
      entry = { dir, label: projectDirLabel(dir), listings: [], latest: when };
      byDir.set(dir, entry);
    } else if (when > entry.latest) entry.latest = when;
    return entry;
  };
  const carries = PROJECT_AGENT_CAPS[agent].importable;
  for (const listing of listings) {
    if (!listing.cwd) continue;
    const entry = at(listing.cwd, listing.modified_at);
    if (carries && listingAgent(listing) === agent) entry.listings.push(listing);
  }
  for (const session of sessions) {
    if (session.kind === "project" && session.project_dir && !isConsultantSession(session)) at(session.project_dir, session.updated_at);
  }
  const dirs = [...byDir.values()];
  for (const entry of dirs) entry.listings.sort((a, b) => (a.modified_at < b.modified_at ? 1 : a.modified_at > b.modified_at ? -1 : 0));
  return dirs.sort((a, b) => (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0));
}

/** Whether an agent's listing comes from more than one of your accounts, so each row says which. */
export function listingSpansAccounts(listings: readonly ImportListing[], agent: ProjectAgent = "claude_code"): boolean {
  return new Set(listings.filter((listing) => listingAgent(listing) === agent).map((listing) => listing.config_dir ?? "")).size > 1;
}

/** Longer than this, a header line shows only a directory's last two names. */
const DIR_DISPLAY_MAX = 40;

/**
 * A directory the way a terminal shows it: home as `~`. A long one keeps its end, `…/app/web`:
 * a header line has room for little, and the start of a path is the part that says least.
 */
export function dirDisplay(dir: string | null | undefined): string {
  if (!dir) return "";
  const shown = tildePath(dir);
  if (shown.length <= DIR_DISPLAY_MAX) return shown;
  const names = shown.split(/[\\/]/).filter(Boolean);
  return `…/${names.slice(-2).join("/")}`;
}

/** Whether a typed directory is an absolute path; the daemon refuses a relative one with 422. */
export function isAbsoluteDir(value: string): boolean {
  const dir = value.trim();
  return dir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith("\\\\");
}
