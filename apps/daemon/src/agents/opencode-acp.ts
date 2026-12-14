/**
 * Your OpenCode (`opencode acp`, ADR 0079) for project sessions and session cleanup: starting it
 * where a run would, `initialize`, short-lived asks (`session/delete`, `/` commands), the config
 * override that puts every tool call behind the app's permission gate (`OPENCODE_CONFIG_CONTENT`),
 * and the folders of its own a project session may reach.
 *
 * Measured on OpenCode 2.5.1 (2026-12-14):
 * - `OPENCODE_CONFIG_CONTENT` overrides user/project `opencode.json` V1 and V2 `allow` rules when
 *   both top-level `permission`/`permissions` and built-in agent (`build`, `plan`, `explore`,
 *   `general`) rules are set to `"ask"`.
 * - Mounting the app's stdio MCP server via `mcp.deskfolk` with `codemode: false` exposes
 *   `deskfolk_consult`, `deskfolk_describe_page`, `deskfolk_show_page` directly (never through
 *   Code Mode `execute`).
 * - `session/delete` from `homedir()` removes both the parent session and its child sessions.
 * - Plan mode writes plans under `~/.opencode/plan/`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClaudeCodeCommand, ClaudeCodeCommandList } from "@real-bot/protocol";
import daemonPackage from "../../package.json";
import { claudeLaunch } from "../claude-code/spawn";
import { rpcPeer, type RpcPeer } from "../engine/agent/jsonrpc";
import { acpCommandsOf, type CommandMemory } from "../project-acp";
import type { Store } from "../store";
import { resolveAgent, type ResolvedAgent } from "./runtime";

export const OPENCODE_ASK_TIMEOUT_MS = 30_000;
const OPENCODE_COMMANDS_WAIT_MS = 5_000;
const opencodeCommandsInFlight = new WeakMap<CommandMemory, Map<string, Promise<ClaudeCodeCommandList>>>();

/** OpenCode session ids start with `ses_`: nothing else is ever handed to `session/delete`. */
const OPENCODE_SESSION_ID = /^ses_[A-Za-z0-9_-]+$/;

/**
 * Slash commands hidden from OpenCode project sessions: `goal` and `automation` schedule work past
 * the reply, whereas a project session's OpenCode process ends with its run.
 */
export const OPENCODE_HIDDEN_COMMANDS = new Set(["goal", "automation"]);

/** Filters OpenCode's `available_commands_update` list, dropping scheduling commands. */
export function opencodeCommandsOf(listed: unknown): ClaudeCodeCommand[] {
  return acpCommandsOf(listed).filter((command) => !OPENCODE_HIDDEN_COMMANDS.has(command.name));
}

/** What `initialize` answers for an ACP project agent. */
export type AcpProjectCapabilities = {
  list: boolean;
  load: boolean;
  resume: boolean;
  fork: boolean;
  delete: boolean;
  image: boolean;
  childSessionUpdates: boolean;
};

/** How the app launches an ACP agent: executable, base args (`["acp"]` for OpenCode) and env. */
export type AcpLaunch = Pick<Extract<ResolvedAgent, { ok: true }>, "executable" | "args" | "env">;

/** Handshake for an ACP project session (`fs` and `terminal` off so the agent uses its own tools). */
export async function initializeAcpProject(
  rpc: RpcPeer,
  opts: { offerElicitation?: boolean; timeoutMs?: number } = {},
): Promise<AcpProjectCapabilities> {
  const timeoutMs = opts.timeoutMs ?? OPENCODE_ASK_TIMEOUT_MS;
  const clientCapabilities: Record<string, unknown> = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    ...(opts.offerElicitation ? { elicitation: { form: {} } } : {}),
  };
  const answer = await rpc.request<{
    agentCapabilities?: {
      loadSession?: boolean;
      sessionCapabilities?: Record<string, unknown>;
      promptCapabilities?: { image?: boolean };
      _meta?: Record<string, unknown>;
    };
  }>("initialize", {
    protocolVersion: 1,
    clientCapabilities,
    clientInfo: {
      name: "deskfolk",
      title: "Deskfolk",
      version: typeof daemonPackage.version === "string" ? daemonPackage.version : "dev",
    },
  }, timeoutMs);
  const caps = answer?.agentCapabilities ?? {};
  const session = caps.sessionCapabilities ?? {};
  return {
    list: "list" in session,
    load: caps.loadSession === true || "load" in session,
    resume: "resume" in session,
    fork: "fork" in session,
    delete: "delete" in session,
    image: caps.promptCapabilities?.image === true,
    childSessionUpdates: caps._meta?.["opencode/child-session-updates"] === true,
  };
}

/** Where OpenCode writes plan files in plan mode (`~/.opencode/plan`). */
export function opencodePlanDir(home = homedir()): string {
  return join(home, ".opencode", "plan");
}

/**
 * OpenCode's non-secret folders a project session may read/use as outside-project folders: its
 * plan folder, skills, agents, plugins, commands and tool output. Sign-in (`auth.json`,
 * `mcp-auth.json`), settings (`opencode.json`) and its DB stay shut.
 */
export function opencodeOpenDirs(home = homedir()): string[] {
  return [
    opencodePlanDir(home),
    join(home, ".config", "opencode", "skills"),
    join(home, ".config", "opencode", "agents"),
    join(home, ".config", "opencode", "plugins"),
    join(home, ".config", "opencode", "commands"),
    join(home, ".local", "share", "opencode", "tool-output"),
  ];
}

const OPENCODE_DEFAULT_AGENTS = ["build", "plan", "explore", "general"] as const;

/**
 * Builds the `OPENCODE_CONFIG_CONTENT` JSON injected per launch (never written to disk):
 * - Forces every tool call to ask (`permission` V1 + `permissions` V2) at both top level and on
 *   built-in agents (`build`, `plan`, `explore`, `general`, plus any dynamic `extraAgents`).
 * - For a consultant (`isConsultant`), denies `execute` to disable Code Mode / `fetch`.
 * - For a user's session with `consultMount`, registers `mcp.deskfolk` with `codemode: false` so
 *   `deskfolk_consult` / `deskfolk_describe_page` / `deskfolk_show_page` appear as direct tools.
 */
export function opencodeConfigContent(opts: {
  consultMount?: { command: string; args: string[]; env: Record<string, string> } | null;
  isConsultant: boolean;
  extraAgents?: Iterable<string>;
}): string {
  const permV1: Record<string, string> = opts.isConsultant ? { "*": "ask", execute: "deny" } : { "*": "ask" };
  const permV2: Array<{ permission: string; pattern: string; action: string }> = opts.isConsultant
    ? [{ permission: "*", pattern: "*", action: "ask" }, { permission: "execute", pattern: "*", action: "deny" }]
    : [{ permission: "*", pattern: "*", action: "ask" }];
  const agentMap: Record<string, { permission: Record<string, string>; permissions: typeof permV2 }> = {};
  for (const name of new Set([...OPENCODE_DEFAULT_AGENTS, ...(opts.extraAgents ?? [])])) {
    agentMap[name] = { permission: permV1, permissions: permV2 };
  }
  const config: Record<string, unknown> = {
    permission: permV1,
    permissions: permV2,
    agent: agentMap,
  };
  if (opts.consultMount && !opts.isConsultant) {
    config.mcp = {
      deskfolk: {
        type: "local",
        command: [opts.consultMount.command, ...opts.consultMount.args],
        environment: opts.consultMount.env,
        codemode: false,
      },
    };
  }
  return JSON.stringify(config);
}

/** The OpenCode a project session starts, found as a Bot's is. */
export function projectOpenCodeOf(store: Store): () => Promise<ResolvedAgent> {
  return () => resolveAgent({ runner: "opencode", custom: null, setting: store.agentPath("opencode"), configDir: null });
}

/** The ZCode a project session starts, found as a Bot's is (`zcode-acp`, no extra args). */
export function projectZCodeOf(store: Store): () => Promise<ResolvedAgent> {
  return () => resolveAgent({ runner: "zcode", custom: null, setting: store.agentPath("zcode"), configDir: null });
}

/** Starts an ACP agent in `dir`, initializes it, runs `ask`, and ends it cleanly. */
export async function withAcpProject<T>(
  agent: AcpLaunch,
  dir: string,
  ask: (rpc: RpcPeer, caps: AcpProjectCapabilities) => Promise<T>,
  opts: { offerElicitation?: boolean; timeoutMs?: number } = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? OPENCODE_ASK_TIMEOUT_MS;
  const launch = claudeLaunch(agent.executable, agent.args, agent.env);
  const child = spawn(launch.command, launch.args, {
    cwd: dir,
    env: agent.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments: launch.verbatim,
  });
  const rpc = rpcPeer(child.stdout, child.stdin, { jsonrpc: true });
  const exited = new Promise<never>((_, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("agent exited before it answered")));
  });
  exited.catch(() => undefined);
  const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
  try {
    return await Promise.race([
      (async () => ask(rpc, await initializeAcpProject(rpc, { offerElicitation: opts.offerElicitation, timeoutMs })))(),
      exited,
    ]);
  } finally {
    clearTimeout(timer);
    rpc.close();
    child.kill("SIGTERM");
  }
}

/**
 * Deletes a session OpenCode created (together with its child sessions, verified on 2.5.1) via a
 * short-lived `opencode acp` started in `homedir()` (always exists, even if a Bot's turn folder
 * was removed). Guarded by `args[0] === "acp"` and `ses_*` id format, as `discardAgySession` is.
 */
export async function discardOpenCodeSession(agent: AcpLaunch, sessionId: string, cwd = homedir()): Promise<void> {
  if (agent.args[0] !== "acp" || !OPENCODE_SESSION_ID.test(sessionId)) return;
  await withAcpProject(agent, existsSync(cwd) ? cwd : homedir(), async (rpc, caps) => {
    if (!caps.delete) return;
    await rpc.request("session/delete", { sessionId, cwd: existsSync(cwd) ? cwd : homedir() }, 15_000).catch(() => undefined);
  }, { timeoutMs: 20_000 }).catch(() => undefined);
}

/**
 * What typing `/` offers in an OpenCode or ZCode project session: what a run in `dir` last heard,
 * else asked of a short-lived ACP process without prompting a model.
 */
export async function acpCommandList(
  resolve: () => Promise<ResolvedAgent>,
  memory: CommandMemory,
  dir: string,
  agentSession: string | null,
  opts: {
    filter?: (listed: unknown) => ClaudeCodeCommand[];
    clean?: (agent: AcpLaunch, sessionId: string) => Promise<void>;
    waitMs?: number;
  } = {},
): Promise<ClaudeCodeCommandList> {
  const checkedAt = () => new Date().toISOString();
  const kept = memory.get(dir);
  if (kept && kept.length > 0) return { commands: kept, checked_at: checkedAt(), error: null };

  let inflight = opencodeCommandsInFlight.get(memory);
  if (!inflight) {
    inflight = new Map();
    opencodeCommandsInFlight.set(memory, inflight);
  }
  const pending = inflight.get(dir);
  if (pending) return pending;

  const waitMs = opts.waitMs ?? OPENCODE_COMMANDS_WAIT_MS;
  const parse = opts.filter ?? acpCommandsOf;

  const asking = (async (): Promise<ClaudeCodeCommandList> => {
    if (!existsSync(dir)) return { commands: [], checked_at: checkedAt(), error: `${dir} is no longer there` };
    const agent = await resolve();
    if (!agent.ok) return { commands: [], checked_at: checkedAt(), error: agent.error };
    let createdSessionId: string | null = null;
    try {
      const commands = await withAcpProject(agent, dir, async (rpc, caps) => {
        let targetSession: string | null = null;
        let received: ClaudeCodeCommand[] | null = null;
        let resolveWait: ((list: ClaudeCodeCommand[]) => void) | null = null;
        let waiting = new Promise<ClaudeCodeCommand[]>((done) => { resolveWait = done; });
        const resetWait = () => {
          received = null;
          waiting = new Promise<ClaudeCodeCommand[]>((done) => { resolveWait = done; });
        };
        rpc.onNotification((method, params) => {
          const p = (params ?? {}) as { sessionId?: string; update?: Record<string, unknown> };
          if (method !== "session/update" || !p.update || p.update.sessionUpdate !== "available_commands_update") return;
          if (targetSession && p.sessionId && p.sessionId !== targetSession) return;
          const parsed = parse(p.update.availableCommands);
          received = parsed;
          resolveWait?.(parsed);
        });
        let openedId: string | null = null;
        if (agentSession && caps.resume) {
          targetSession = agentSession;
          try {
            await rpc.request("session/resume", { sessionId: agentSession, cwd: dir, mcpServers: [] }, OPENCODE_ASK_TIMEOUT_MS);
            openedId = agentSession;
          } catch {
            targetSession = null;
            resetWait();
          }
        }
        if (!openedId) {
          const opened = await rpc.request<{ sessionId?: string }>("session/new", { cwd: dir, mcpServers: [] }, OPENCODE_ASK_TIMEOUT_MS);
          if (typeof opened?.sessionId === "string" && opened.sessionId) {
            openedId = opened.sessionId;
            targetSession = openedId;
            createdSessionId = openedId;
          }
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const list = received ?? await Promise.race([
          waiting,
          new Promise<ClaudeCodeCommand[]>((done) => { timer = setTimeout(() => done([]), waitMs); }),
        ]);
        if (timer) clearTimeout(timer);
        if (openedId) {
          if (createdSessionId && caps.delete) {
            await rpc.request("session/delete", { sessionId: openedId, cwd: dir }, 5_000).catch(() => undefined);
            createdSessionId = null;
          } else {
            await rpc.request("session/close", { sessionId: openedId }, 5_000).catch(() => undefined);
          }
        }
        return list;
      });
      if (commands.length > 0) memory.set(dir, commands);
      return { commands, checked_at: checkedAt(), error: null };
    } catch (error) {
      return { commands: [], checked_at: checkedAt(), error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (createdSessionId && opts.clean) await opts.clean(agent, createdSessionId).catch(() => undefined);
    }
  })().finally(() => inflight!.delete(dir));

  inflight.set(dir, asking);
  return asking;
}
