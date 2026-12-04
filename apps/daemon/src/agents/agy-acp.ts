/**
 * Your `agy acp` (Antigravity, ADR 0111) for what the app asks of it besides a run: starting it
 * where a run would, the protocol's `initialize`, and a short-lived server for a question (listing
 * or reading your sessions, the `/` commands) that nothing goes to a model for.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { ClaudeCodeCommand, ClaudeCodeCommandList } from "@real-bot/protocol";
import daemonPackage from "../../package.json";
import { claudeLaunch } from "../claude-code/spawn";
import { rpcPeer, type RpcPeer } from "../engine/agent/jsonrpc";
import { acpCommandsOf, type CommandMemory } from "../project-acp";
import type { ResolvedAgent } from "./runtime";

export const AGY_ASK_TIMEOUT_MS = 30_000;
const AGY_COMMANDS_WAIT_MS = 5_000;
const agyCommandsInFlight = new WeakMap<CommandMemory, Map<string, Promise<ClaudeCodeCommandList>>>();

/** What `initialize` answers that the app reads: whether sessions can be listed, loaded and resumed, and whether tier metadata is offered. */
export type AgyCapabilities = { list: boolean; load: boolean; resume: boolean; image: boolean; tier: boolean };

/**
 * The protocol's handshake. The client offers no file system and no terminal: `agy` uses its own
 * tools, as in its terminal, and the app checks each call it reports (`project-runner-agy.ts`). It
 * offers forms (`elicitation`): `agy` then asks its questions (`ask_question`) as one, a card each.
 */
export async function initializeAgy(rpc: RpcPeer, timeoutMs = AGY_ASK_TIMEOUT_MS): Promise<AgyCapabilities> {
  const answer = await rpc.request<{
    agentCapabilities?: {
      loadSession?: boolean;
      sessionCapabilities?: Record<string, unknown>;
      promptCapabilities?: { image?: boolean };
      _meta?: { antigravity?: { tier?: unknown } };
    };
  }>("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
    clientInfo: { name: "deskfolk", title: "Deskfolk", version: typeof daemonPackage.version === "string" ? daemonPackage.version : "dev" },
  }, timeoutMs);
  const caps = answer?.agentCapabilities ?? {};
  const session = caps.sessionCapabilities ?? {};
  return {
    list: "list" in session,
    load: caps.loadSession === true || "load" in session,
    resume: "resume" in session,
    image: caps.promptCapabilities?.image === true,
    tier: caps._meta?.antigravity?.tier === true,
  };
}

/** Starts `agy acp` in `dir`, initializes it, runs `ask` on it, and ends it, however `ask` ends. */
export async function withAgyAcp<T>(agy: Pick<Extract<ResolvedAgent, { ok: true }>, "executable" | "args" | "env">, dir: string, ask: (rpc: RpcPeer, caps: AgyCapabilities) => Promise<T>, timeoutMs = AGY_ASK_TIMEOUT_MS): Promise<T> {
  const launch = claudeLaunch(agy.executable, agy.args, agy.env);
  const child = spawn(launch.command, launch.args, { cwd: dir, env: agy.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
  const rpc = rpcPeer(child.stdout, child.stdin, { jsonrpc: true });
  const exited = new Promise<never>((_, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("agy exited before it answered")));
  });
  // Its exit after the answer, when it is ended below, is nobody's failure.
  exited.catch(() => undefined);
  const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
  try {
    return await Promise.race([(async () => ask(rpc, await initializeAgy(rpc, timeoutMs)))(), exited]);
  } finally {
    clearTimeout(timer);
    rpc.close();
    child.kill("SIGTERM");
  }
}

/** Removes a throwaway `session/new` probe session through `agy conversations clean --yes <id>`. */
function cleanAgySession(agy: Pick<Extract<ResolvedAgent, { ok: true }>, "executable" | "args" | "env">, sessionId: string): Promise<void> {
  if (agy.args[0] !== "acp") return Promise.resolve();
  return new Promise((resolve) => {
    const launch = claudeLaunch(agy.executable, ["conversations", "clean", "--yes", sessionId], agy.env);
    const child = spawn(launch.command, launch.args, { env: agy.env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
    const timer = setTimeout(() => { child.kill("SIGTERM"); resolve(); }, 5_000);
    child.once("error", () => { clearTimeout(timer); resolve(); });
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}

/**
 * What typing `/` offers in an Antigravity session (ADR 0111): what a run in the directory last
 * heard (`available_commands_update`), else asked of a short-lived `agy acp` in that directory
 * without prompting a model. Resumes the session when one exists (touching nothing on disk);
 * before the first run, opens a session, reads `available_commands_update`, closes it, and cleans
 * up the empty conversation.
 */
export async function agyCommandList(
  resolve: () => Promise<ResolvedAgent>,
  memory: CommandMemory,
  dir: string,
  agentSession: string | null,
  opts: {
    clean?: (agy: Pick<Extract<ResolvedAgent, { ok: true }>, "executable" | "args" | "env">, sessionId: string) => Promise<void>;
    waitMs?: number;
  } = {},
): Promise<ClaudeCodeCommandList> {
  const checkedAt = () => new Date().toISOString();
  const kept = memory.get(dir);
  if (kept && kept.length > 0) return { commands: kept, checked_at: checkedAt(), error: null };

  let inflight = agyCommandsInFlight.get(memory);
  if (!inflight) {
    inflight = new Map();
    agyCommandsInFlight.set(memory, inflight);
  }
  const pending = inflight.get(dir);
  if (pending) return pending;

  const waitMs = opts.waitMs ?? AGY_COMMANDS_WAIT_MS;
  const clean = opts.clean ?? cleanAgySession;

  const asking = (async (): Promise<ClaudeCodeCommandList> => {
    if (!existsSync(dir)) return { commands: [], checked_at: checkedAt(), error: `${dir} is no longer there` };
    const agy = await resolve();
    if (!agy.ok) return { commands: [], checked_at: checkedAt(), error: agy.error };
    let createdSessionId: string | null = null;
    try {
      const commands = await withAgyAcp(agy, dir, async (rpc, caps) => {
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
          const parsed = acpCommandsOf(p.update.availableCommands);
          received = parsed;
          resolveWait?.(parsed);
        });

        let openedId: string | null = null;
        if (agentSession && caps.resume) {
          targetSession = agentSession;
          try {
            await rpc.request("session/resume", { sessionId: agentSession, cwd: dir, mcpServers: [] }, AGY_ASK_TIMEOUT_MS);
            openedId = agentSession;
          } catch {
            // The session may have been cleaned or moved: fall back to a fresh session.
            targetSession = null;
            resetWait();
          }
        }
        if (!openedId) {
          const opened = await rpc.request<{ sessionId?: string }>("session/new", { cwd: dir, mcpServers: [] }, AGY_ASK_TIMEOUT_MS);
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
        if (openedId) await rpc.request("session/close", { sessionId: openedId }, 5_000).catch(() => undefined);
        return list;
      });
      if (commands.length > 0) memory.set(dir, commands);
      return { commands, checked_at: checkedAt(), error: null };
    } catch (error) {
      return { commands: [], checked_at: checkedAt(), error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (createdSessionId) await clean(agy, createdSessionId).catch(() => undefined);
    }
  })().finally(() => inflight!.delete(dir));

  inflight.set(dir, asking);
  return asking;
}
