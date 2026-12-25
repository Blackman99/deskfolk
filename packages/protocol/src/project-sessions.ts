/**
 * Project sessions (ADR 0095): you and a local agent in a directory, as in the agents' own desktop
 * apps, with no Bot. The app keeps permissions, the model, the thinking level and Stop; each run
 * of the agent is an `AgentRun`.
 */
import { isAgentEffort, type ClaudeCodeSessionListing } from "./bots.ts";
import { isThinkingLevel } from "./models.ts";

/** The agents a project session can run, in the order a new session offers them (ADR 0095, ADR 0099, ADR 0111, ADR 0115, ADR 0123, ADR 0124). */
export const PROJECT_AGENTS = ["claude_code", "codex", "antigravity", "grok", "opencode", "zcode", "endpoint"] as const;
export type ProjectAgent = (typeof PROJECT_AGENTS)[number];
/** Project agents backed by a local agent CLI on this computer (a subset of `BotRunner`). */
export type LocalProjectAgent = Exclude<ProjectAgent, "endpoint">;

/** Who a project session's agent lines are by: no Bot, the session's agent. */
export const PROJECT_AGENT_AUTHOR = "agent";

export function isProjectAgent(value: unknown): value is ProjectAgent {
  return typeof value === "string" && (PROJECT_AGENTS as readonly string[]).includes(value);
}

export function isLocalProjectAgent(agent: ProjectAgent): agent is LocalProjectAgent {
  return agent !== "endpoint";
}

/** Whether `value` is a valid effort / thinking level for a project session running `agent`. */
export function isProjectEffort(agent: ProjectAgent, value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  return isLocalProjectAgent(agent) ? isAgentEffort(agent, value) : isThinkingLevel(value);
}

/**
 * What each agent's project sessions have beyond a conversation in a directory with permissions
 * and Stop (ADR 0099): plan mode (ADR 0098), the `/` list of its commands, a choice of your
 * accounts, carrying on a terminal session, and a replay for the task map. What one lacks the
 * windows leave out and the routes refuse (422). `branches`: carrying a terminal session on
 * branches it, leaving yours as it was; an agent that cannot goes on in that same session.
 * `tasks`: what it runs in the background (and its subagents) shows and opens (ADR 0095, 25);
 * `stopsTask`: one of them can be ended alone, not only with the run. `asksFirst`: the agent asks
 * before each call it makes, so ask first and read-only hold before anything runs; one that
 * cannot be made to (`agy`, ADR 0111) is checked as it reports each call, and stopped after.
 */
export type ProjectAgentCaps = {
  plan: boolean; commands: boolean; accounts: boolean; importable: boolean; branches: boolean; replay: boolean;
  tasks: boolean; stopsTask: boolean; asksFirst: boolean;
};

export const PROJECT_AGENT_CAPS: Record<ProjectAgent, ProjectAgentCaps> = {
  claude_code: { plan: true, commands: true, accounts: true, importable: true, branches: true, replay: true, tasks: true, stopsTask: true, asksFirst: true },
  codex: { plan: true, commands: true, accounts: true, importable: true, branches: true, replay: true, tasks: true, stopsTask: false, asksFirst: true },
  antigravity: { plan: true, commands: true, accounts: false, importable: true, branches: false, replay: true, tasks: true, stopsTask: false, asksFirst: false },
  grok: { plan: true, commands: true, accounts: true, importable: true, branches: true, replay: true, tasks: true, stopsTask: true, asksFirst: true },
  opencode: { plan: true, commands: true, accounts: false, importable: true, branches: true, replay: true, tasks: true, stopsTask: false, asksFirst: true },
  zcode: { plan: false, commands: true, accounts: false, importable: false, branches: false, replay: false, tasks: false, stopsTask: false, asksFirst: false },
  endpoint: { plan: true, commands: true, accounts: false, importable: false, branches: false, replay: true, tasks: false, stopsTask: false, asksFirst: true },
};

/** Safe fallback caps for an unknown `ProjectAgent` from a newer daemon. */
export const UNKNOWN_PROJECT_AGENT_CAPS: ProjectAgentCaps = {
  plan: false, commands: false, accounts: false, importable: false, branches: false, replay: false,
  tasks: false, stopsTask: false, asksFirst: false,
};

/** Capabilities for a project agent, safely falling back when a client encounters an unknown value. */
export function projectAgentCaps(agent: string | null | undefined): ProjectAgentCaps {
  return isProjectAgent(agent) ? PROJECT_AGENT_CAPS[agent] : UNKNOWN_PROJECT_AGENT_CAPS;
}

/**
 * One of your terminal sessions of an agent, to carry on as a project session (ADR 0095; Codex,
 * ADR 0099 addendum): `GET /v1/runtime/agents/:agent/sessions`, newest first. Each agent's are
 * asked of the agent itself, Claude Code's read from its session files.
 */
export type AgentSessionListing = ClaudeCodeSessionListing & { agent: ProjectAgent };

/** `GET /v1/runtime/agents/:agent/sessions`: `error` says why the agent could not be asked, with what it could list still in `items`. */
export type AgentSessionList = { items: AgentSessionListing[]; error: string | null };

export type AgentRunStatus = "running" | "waiting_approval" | "completed" | "failed" | "stopped" | "interrupted";

/**
 * What a run waits on you for under ask first: the same kinds as a Bot's approval card. In plan
 * mode (ADR 0098) it can also be the plan Claude Code asks you to approve: `kind_key` is
 * `PLAN_APPROVAL_KIND`, `summary` the plan as markdown, `target` the file it is saved in.
 */
export type AgentRunApproval = {
  /** Stable identifier for this approval card so concurrent desktop/phone answers never approve a later card. */
  id?: string;
  kind_key: string;
  target: string;
  summary: string;
};

/** The approval kind of a plan Claude Code presents in plan mode (ADR 0098). */
export const PLAN_APPROVAL_KIND = "plan";

/**
 * The mode a project session's runs start Claude Code in (ADR 0098): `plan` is its plan mode — it
 * looks around, writes a plan and asks you to approve it before it changes anything. Null on the
 * session is as usual.
 */
export type ProjectAgentMode = "plan";

export function isProjectAgentMode(value: unknown): value is ProjectAgentMode {
  return value === "plan";
}

export type AgentRun = {
  id: string;
  session_id: string;
  status: AgentRunStatus;
  /** What it is doing now, as one line ("Bash npm test"); null between steps. */
  activity: string | null;
  /** What it has said so far in this run, before its reply. */
  partial: string | null;
  approval: AgentRunApproval | null;
  /** Why it failed, in the agent's own words where it gave any. */
  error: string | null;
  created_at: string;
  updated_at: string;
  /**
   * What it runs beside its reply (`AgentTask`), oldest first. Absent from a daemon older than these
   * and for Codex, which has none.
   */
  tasks?: AgentTask[];
  /** Its reply is done and it is still `running` only for its background tasks: the agent itself is not at work. */
  idle?: boolean;
  /**
   * The questions it waits on you to answer (ADR 0095 addendum 2026-11-17): ids of the session's
   * `ask` lines, each a Bot's question card. While any is open the run is `waiting_approval`. Absent
   * from a daemon older than these; emptied once the run ends.
   */
  asks?: string[];
};

/** Whether `askId` is a question the session's run waits on now: its card takes an answer. */
export function runAwaitsAsk(run: AgentRun | null | undefined, askId: string): boolean {
  return !!run && (run.status === "running" || run.status === "waiting_approval") && (run.asks ?? []).includes(askId);
}

/**
 * What a project session's Claude Code runs beside its reply (ADR 0095, 25): a shell command in the
 * background, a Monitor watching a command or a socket, or a subagent, foreground or background.
 * Kept on the run; what one printed is read when you open it (`AgentTaskDetail`).
 */
export type AgentTaskKind = "shell" | "monitor" | "subagent" | "other";

/** A task cannot outlive its run: one still going when the run ended reads as `stopped`. */
export type AgentTaskStatus = "running" | "completed" | "failed" | "stopped";

export type AgentTask = {
  /** Claude Code's own: for a subagent also the name of its session file. */
  id: string;
  /** The tool call that started it: its tool frames are this task's. */
  tool_use_id: string | null;
  kind: AgentTaskKind;
  status: AgentTaskStatus;
  description: string;
  /** What a shell or a Monitor runs, or the address a Monitor watches; the start of it when long. */
  command: string | null;
  /** A subagent's type (`general-purpose`). */
  agent_type: string | null;
  /** Where a subagent is now, in Claude Code's words (`Reading a.txt`). */
  activity: string | null;
  /** How it ended, in Claude Code's words: a command's exit code, a subagent's last words. */
  summary: string | null;
  tool_uses: number | null;
  tokens: number | null;
  started_at: string;
  ended_at: string | null;
  /** Where Claude Code keeps what it prints, once it has said; the daemon reads it, a window never does. */
  output_file: string | null;
  /**
   * A consultant's (ADR 0116): the other agent asked in, and the model it was asked to run on (null:
   * that agent's default). Absent from every other task and from a daemon older than that ADR.
   */
  agent?: ProjectAgent;
  model?: string | null;
};

/**
 * One consultant the composer's switch brings in (ADR 0116 addendum 2026-11-23): which agent, the
 * account directory (omitted or null: that agent's default), and the model and thinking level it
 * runs on (null: that agent's default).
 */
export type ConsultMember = {
  agent: ProjectAgent;
  model: string | null;
  effort: string | null;
  config_dir?: string | null;
  /** For `agent: "endpoint"`: the configured model endpoint id (`Provider.id`). */
  provider_id?: string | null;
};

/**
 * The composer's consultant switch, a project session's own like plan mode: while `on`, every line
 * of yours is talked over with `members` first, each answering on its own, and the agent sums them
 * up. Off keeps the members for the next time it is turned on.
 */
export type ProjectConsultSetting = { on: boolean; members: ConsultMember[] };

/**
 * How much of the model's context window a project session's conversation fills, as the agent last
 * reported it: `used` is the latest prompt size in tokens (uncached input + cache read + cache
 * write), `limit` is the model's context window in tokens (null when the agent did not report one
 * and the model is unknown), and `model` is the model it ran on (null when unknown).
 */
export type ProjectContextUsage = {
  used: number;
  limit: number | null;
  model?: string | null;
};

/**
 * Context usage as stored or sent: a JSON string or an object. Null for anything invalid or empty.
 */
export function parseProjectContext(value: unknown): ProjectContextUsage | null {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { used, limit, model } = raw as { used?: unknown; limit?: unknown; model?: unknown };
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
  const cleanLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.round(limit) : null;
  if (limit !== undefined && limit !== null && cleanLimit === null) return null;
  const cleanModel = typeof model === "string" && model.trim() ? model.trim() : null;
  return { used: Math.round(used), limit: cleanLimit, ...(cleanModel !== null ? { model: cleanModel } : {}) };
}

/** At most this many consultants on the switch at once. */
export const CONSULT_MEMBERS_MAX = 3;

/**
 * The switch as stored or sent: a JSON string or an object. Null for anything that is not one —
 * an unknown agent, too many members, a model that is not a string — or for none at all. With no
 * members it cannot be on.
 */
export function parseConsultSetting(value: unknown): ProjectConsultSetting | null {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { on, members } = raw as { on?: unknown; members?: unknown };
  if (typeof on !== "boolean" || !Array.isArray(members) || members.length > CONSULT_MEMBERS_MAX) return null;
  const out: ConsultMember[] = [];
  for (const member of members) {
    if (!member || typeof member !== "object") return null;
    const { agent, model, effort, config_dir, provider_id } = member as {
      agent?: unknown; model?: unknown; effort?: unknown; config_dir?: unknown; provider_id?: unknown;
    };
    if (!isProjectAgent(agent)) return null;
    if (model !== undefined && model !== null && (typeof model !== "string" || !model.trim())) return null;
    if (effort !== undefined && effort !== null && (typeof effort !== "string" || !effort.trim())) return null;
    if (config_dir !== undefined && config_dir !== null && (typeof config_dir !== "string" || !config_dir.trim())) return null;
    if (provider_id !== undefined && provider_id !== null && (typeof provider_id !== "string" || !provider_id.trim())) return null;
    const cleanDir = typeof config_dir === "string" ? config_dir.trim() : null;
    if (cleanDir !== null && !PROJECT_AGENT_CAPS[agent].accounts) return null;
    const cleanProvider = typeof provider_id === "string" ? provider_id.trim() : null;
    if (cleanProvider !== null && agent !== "endpoint") return null;
    const rawEffort = typeof effort === "string" ? effort.trim() : null;
    const next: ConsultMember = {
      agent,
      model: typeof model === "string" ? model.trim() : null,
      effort: rawEffort && isProjectEffort(agent, rawEffort) ? rawEffort : null,
      ...(cleanDir !== null ? { config_dir: cleanDir } : {}),
      ...(cleanProvider !== null ? { provider_id: cleanProvider } : {}),
    };
    // The same agent, account/endpoint, model and level twice is one consultant.
    if (
      !out.some(
        (one) =>
          one.agent === next.agent &&
          (one.config_dir ?? null) === (next.config_dir ?? null) &&
          (one.provider_id ?? null) === (next.provider_id ?? null) &&
          one.model === next.model &&
          one.effort === next.effort,
      )
    ) {
      out.push(next);
    }
  }
  return { on: on && out.length > 0, members: out };
}

/**
 * The id of a consultant's task starts so (ADR 0116): `consult_<consultant session>_<the line it was
 * asked>`, both ULIDs — within the 64 letters, digits, `_` and `-` a task id may be on the phone's relay.
 */
export const CONSULT_TASK_PREFIX = "consult_";

/** Whether a task is one asking a consultant (ADR 0116), not something the agent itself started. */
export function isConsultTask(task: Pick<AgentTask, "id">): boolean {
  return task.id.startsWith(CONSULT_TASK_PREFIX);
}

/** The consultant session and the line a consultant's task asked, from its id; null for any other task. */
export function consultTaskParts(id: string): { consultant: string; message: string } | null {
  if (!id.startsWith(CONSULT_TASK_PREFIX)) return null;
  const [consultant, message] = id.slice(CONSULT_TASK_PREFIX.length).split("_");
  return consultant && message ? { consultant, message } : null;
}

/**
 * A task and the run it belongs to (`GET /v1/project-sessions/:id/tasks`, the session's whole list,
 * newest run first). A finished command's or Monitor's `output` is the end of what it printed, as a
 * Bot's kept commands have theirs; null when that can no longer be read.
 */
export type AgentRunTask = AgentTask & { run_id: string; output?: string | null };

/** One thing a subagent did, read from its session file: what it said, or a tool call with its result. */
export type AgentTaskStep =
  | { kind: "say"; at: string; text: string }
  | {
    kind: "call";
    id: string;
    at: string;
    tool: string;
    /** The tool and what it names (`Bash npm test`). */
    label: string;
    /** Null while it has no result yet. */
    ok: boolean | null;
    duration_ms: number;
    /** The start of what it returned. */
    output: string | null;
  };

/** `GET /v1/agent-runs/:id/tasks/:task`: read again each time, so it follows a task still going. */
export type AgentTaskDetail = {
  task: AgentTask;
  /** A shell's or a Monitor's: the end of what it printed; null once nothing can read it any more. */
  output: string | null;
  /** The whole of what it printed, in bytes; `output` is only the end of it when larger. */
  output_bytes: number | null;
  /** A subagent's: what it was asked, the model it ran on, and what it did so far. */
  prompt: string | null;
  model: string | null;
  steps: AgentTaskStep[];
};

/**
 * `POST /v1/project-sessions`: a new session in `dir`, or, with `import`, one carrying on a
 * terminal session (its directory is the session's own; `dir` is then ignored).
 */
/**
 * What a project session's runs ask the agent for (ADR 0095), each from its next step on; a key
 * left out stays as it is, null goes back to the agent's own default (your settings).
 */
export type PatchProjectSessionRequest = {
  /** An alias or a full id, as the agent or endpoint names it. */
  model?: string | null;
  /** One of the levels the session's agent takes, or a thinking level for `endpoint`. */
  effort?: string | null;
  /** Plan mode on (`plan`) or off (null), from the run's next step on (ADR 0098). */
  mode?: ProjectAgentMode | null;
  /**
   * The account directory its next run spends: one listed in Settings, null for the daemon's own.
   * Refused (409) while a run is going on. Local agents with `accounts` only.
   */
  config_dir?: string | null;
  /** For `endpoint` project sessions: the model endpoint id (`Provider.id`); null uses Settings' default. */
  provider_id?: string | null;
  /** The composer's consultant switch (ADR 0116 addendum 2026-11-23); null clears it. */
  consult?: ProjectConsultSetting | null;
};

export type CreateProjectSessionRequest = {
  /** Claude Code when left out. */
  agent?: ProjectAgent;
  dir?: string;
  /** The account directory; omitted or null is the daemon's own environment. Local agents with `accounts` only. */
  config_dir?: string | null;
  /** For `endpoint` project sessions: initial model endpoint id, model and thinking level. */
  provider_id?: string | null;
  model?: string | null;
  effort?: string | null;
  /**
   * A terminal session of the agent to carry on (`PROJECT_AGENT_CAPS[agent].importable`), as its
   * listing names it: the session's id and the account it was found under.
   */
  import?: { session_id: string; config_dir?: string | null };
};

/**
 * One slash command a project session's agent offers in its directory: Claude Code's as its own `/`
 * lists it (ADR 0098); Codex's one the app carries out for it, or a skill (ADR 0099).
 */
export type ClaudeCodeCommand = {
  /** Without the slash: `compact`, `review`, a skill's `pdf`, a plugin's `plugin:command`. */
  name: string;
  description: string;
  /** What it takes after its name (`<file>`); empty when it takes nothing. */
  argument_hint: string;
  /** Other names that run it. */
  aliases: string[];
};

/**
 * `GET /v1/project-sessions/:id/commands`: what typing `/` offers in the session (ADR 0098), the
 * account's and the directory's own commands and skills; empty with `error` set when Claude Code
 * could not be asked. In a Codex session (ADR 0099), the commands the app carries out for Codex
 * and the directory's skills, the commands listed still, with `error` set, when the skills could
 * not be asked.
 */
export type ClaudeCodeCommandList = {
  commands: ClaudeCodeCommand[];
  checked_at: string;
  error: string | null;
};

/**
 * `GET /v1/project-sessions/:id/locate?path=`: where a path the agent cites is on this computer
 * (ADR 0095). `path` is absolute, or null when nothing matches or the closest matches are several;
 * `matches` are what a lookup by name found, relative to the project directory (empty when the
 * path was there as written).
 */
export type ProjectPathLookup = {
  path: string | null;
  kind: "file" | "dir" | null;
  matches: string[];
};

/**
 * Where a tool call of a project session's agent works (ADR 0095), for the task map: a path
 * relative to the project directory (`""` its root), a path outside it — Claude Code's own files
 * under `~/.claude*` apart — or, for a shell command, a test or type check, or git; an MCP tool
 * works at its server, by the server's name. `none` for a call that names no place (a subagent, a
 * question, a to-do list).
 */
export type AgentToolPlace =
  | { zone: "project"; path: string }
  | { zone: "outside"; path: string }
  | { zone: "claude_home"; path: string }
  | { zone: "check"; check: "test" | "typecheck" }
  | { zone: "git" }
  | { zone: "service"; server: string }
  | { zone: "none" };

/** What a shell command did, read from its words; the command itself is never carried. */
export type AgentShellAction = "check" | "git" | "write" | "search" | "read" | "script" | "run";

/**
 * Rides a `ToolFrame` for a project session's run (ADR 0095): the frame's `turn_id` is then the
 * run's id. A frame of its own would drop the link of a window or phone older than this, which
 * reads any frame it does not know as a broken event stream; this one they read as a tool frame of
 * a turn they do not show.
 */
export type AgentRunToolInfo = {
  session_id: string;
  /** The subagent that made the call; null for the agent itself. */
  agent_id: string | null;
  place: AgentToolPlace;
  action?: AgentShellAction;
  /** The model that made the call (`claude-opus-5-5`); null when it is not known yet. */
  model: string | null;
  at: string;
  /** On `exited`: whether the call succeeded. */
  ok?: boolean;
};

export type AgentReplayDecision = { decision: string; source: string | null; reason_type: string | null };

/** One tool call, read back from the agent's own session files (`GET /v1/project-sessions/:id/replay`). */
export type AgentReplayCall = {
  /** The tool call's id (`toolu_…`). */
  id: string;
  at: string;
  agent_id: string | null;
  tool: string;
  place: AgentToolPlace;
  action?: AgentShellAction;
  /** The model that made the call, as its message names it; null when none does. */
  model: string | null;
  /** The file it names, its last name only; null when it names none. */
  file: string | null;
  ok: boolean;
  /** From the call to the record carrying its result; 0 when no result was written. */
  duration_ms: number;
  /** What Claude Code wrote down about letting the call run, as it wrote it. */
  decision: AgentReplayDecision | null;
};

export type AgentReplaySubagent = {
  id: string;
  description: string;
  agent_type: string | null;
  model: string | null;
  /** The tool call that started it, when its record says. */
  spawned_by: string | null;
  first_at: string | null;
  last_at: string | null;
  calls: number;
};

/** What you said, and your answers to its questions. */
export type AgentReplayLine =
  | { kind: "say"; at: string; text: string }
  | { kind: "answer"; at: string; asked_at: string; questions: string[]; answers: string[] };

export type AgentReplay = {
  session_id: string;
  /** The agent's own session read, and the terminal session it was carried on from when read too. */
  agent_session: string | null;
  source_session: string | null;
  calls: AgentReplayCall[];
  subagents: AgentReplaySubagent[];
  said: AgentReplayLine[];
};
