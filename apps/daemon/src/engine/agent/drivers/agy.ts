/**
 * Your Antigravity CLI (`agy acp`, ADR 0079 addendum of 2026-11-12): the Agent Client Protocol it
 * serves from 1.5.0, run as any ACP agent is (`acp.ts`): the app's tools reach it as the `deskfolk`
 * stdio MCP server, a Bot's model is set over the protocol, Stop and insert-now cut its
 * step, and it sees pictures. It runs under `agy`'s own terminal sandbox (`--sandbox`, its
 * commands' reads kept out of `~/.ssh` and the like) and in its `default` mode, which asks before
 * edits and commands as your `agy` settings say; the app never changes those settings, and
 * `agy acp` takes none per launch (`--settings` is the terminal's only).
 *
 * Under `always-proceed` it asks about nothing and runs its own file and command tools rather than
 * the app's `fs`/`terminal` (measured 2026-11-12, 1.5.6): each call is reported once under way
 * (`in_progress`), so it is checked then (`checkUnaskedAtStart`), and one its permission mode would
 * have asked about stops the turn, as in its print mode before. What it does ask about is answered by
 * the app's rules, as for any ACP agent.
 *
 * Such a stop holds nothing back, so its own folder (`agyHomeDir`) is its own, as in its terminal and
 * as in a project session of it (ADR 0111 addendum 2026-11-24, ADR 0079 addendum of the same day):
 * `agy` keeps what a command it left running printed there (`brain/<session>/.system_generated/tasks`)
 * and reads it back with a command of its own. The driver names the folder (`ownDirs`), and the
 * runner hands it to the rules.
 *
 * An `agy` older than 1.5.4 is not started: before it, cancelling or closing a session mid-prompt
 * could hang (fixed in 1.5.1) and so could a call that asked for permission twice (1.5.4). Its turn
 * fails as `agent_outdated`, saying which version it found.
 *
 * A Bot's turn never goes on in a session `agy` keeps: each start opens a new one. So once `agy` has
 * exited, the session it opened is discarded from its own history (`discardAgySession`), a built-in
 * call's too (ADR 0079 addendum of 2026-12-05): the app keeps the conversation itself.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeLaunch } from "../../../claude-code/spawn";
import { agyServesAcp, agyTooOld } from "../../../agents/agy-version";
import type { ResolvedAgent } from "../../../agents/runtime";
import type { AgentDriver } from "../driver";
import { acpDriver, AgentStartError } from "./acp";

const VERSION_TIMEOUT_MS = 15_000;

export type AgyDeps = {
  /** A test's stand-in for `agy --version`. */
  version?: (executable: string, env: Record<string, string>) => Promise<string>;
  /** A test's stand-in for discarding the session `agy` opened, once it has exited. */
  discard?: (agy: AgyLaunch, sessionId: string) => Promise<void>;
};

/** How the app starts your `agy`: the executable, its arguments (`acp` first for the real one) and environment. */
export type AgyLaunch = Pick<Extract<ResolvedAgent, { ok: true }>, "executable" | "args" | "env">;

/** `agy --version` per executable, kept while the file is the same one (an update replaces it). */
const versions = new Map<string, { stamp: string; text: string }>();

export function agyDriver(deps: AgyDeps = {}): AgentDriver {
  const inner = acpDriver({
    args: (_host, base) => [...base, "--sandbox"],
    // `agy models` lists them in the form a Bot keeps (`gemini-3.8-flash-high`).
    ownModelList: true,
    mode: "default",
    checkUnaskedAtStart: true,
    failureIn: agyFailure,
    discard: (host, sessionId) => (deps.discard ?? discardAgySession)({ executable: host.executable, args: host.launchArgs, env: host.env }, sessionId),
  });
  return {
    ...inner,
    ownDirs: () => [agyHomeDir()],
    async start(host, first) {
      const text = await (deps.version ?? agyVersionText)(host.executable, host.env);
      if (!agyServesAcp(text)) throw new AgentStartError("agent_outdated", agyTooOld(text, host.locale));
      return inner.start(host, first);
    },
  };
}

/** `agy`'s own folder under your home, the one it shares with Gemini CLI: its settings, its skills (the ones it ships with too), every session's notes. */
export function agyHomeDir(home = homedir()): string {
  return join(home, ".gemini");
}

/** Where `agy` keeps a session's own notes and plans (`brain/<session>`), under its default data folder. */
export function agyBrainDir(session: string, home = homedir()): string {
  return join(agyHomeDir(home), "antigravity-cli", "brain", session);
}

/** A session id as `agy` gives one (a UUID): nothing else is ever handed to `clean` or joined into a path. */
const AGY_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLEAN_TIMEOUT_MS = 30_000;

/**
 * Removes a session the app opened from `agy`'s own history, with the sessions its subagents ran:
 * `agy conversations clean --yes <id>` takes the conversations (and their annotations) but leaves
 * each one's notes, plans and step outputs (`brain/<id>`, measured on 1.5.25), so those go here,
 * and only once `clean` said it was done. Never for a stand-in (`acp` is the real one's first
 * argument) and never for anything but one of its ids. Best effort: a failure leaves it as it was.
 */
export async function discardAgySession(
  agy: AgyLaunch,
  sessionId: string,
  opts: { home?: string; run?: (agy: AgyLaunch, args: string[]) => Promise<boolean> } = {},
): Promise<void> {
  if (agy.args[0] !== "acp" || !AGY_SESSION_ID.test(sessionId)) return;
  const brain = join(agyHomeDir(opts.home ?? homedir()), "antigravity-cli", "brain");
  // Read before `clean`: the subagents' sessions are named in the parent's notes.
  const sessions = new Set<string>();
  subagentSessionsOf(brain, sessionId, sessions);
  if (!(await (opts.run ?? runAgy)(agy, ["conversations", "clean", "--yes", sessionId]))) return;
  for (const id of sessions) {
    try {
      rmSync(join(brain, id), { recursive: true, force: true });
    } catch {
      // what is left is agy's own folder's; nothing depends on it going
    }
  }
}

/** `id` and, through each subagent's record under its notes (`.system_generated/subagents/*.json`), every session it started. */
function subagentSessionsOf(brain: string, id: string, into: Set<string>): void {
  if (into.has(id)) return;
  into.add(id);
  const dir = join(brain, id, ".system_generated", "subagents");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const child = (JSON.parse(readFileSync(join(dir, name), "utf8")) as { conversationId?: unknown }).conversationId;
      if (typeof child === "string" && AGY_SESSION_ID.test(child)) subagentSessionsOf(brain, child, into);
    } catch {
      // one it cannot read: `clean` still takes its conversation with the parent's
    }
  }
}

/** Runs `agy <args>` to its end; true when it exited cleanly. */
function runAgy(agy: AgyLaunch, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const launch = claudeLaunch(agy.executable, args, agy.env);
    const child = spawn(launch.command, launch.args, { env: agy.env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
    const timer = setTimeout(() => child.kill("SIGTERM"), CLEAN_TIMEOUT_MS);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export async function agyVersionText(executable: string, env: Record<string, string>): Promise<string> {
  let stamp = "";
  try {
    const stat = statSync(executable);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    // asked anyway
  }
  const kept = versions.get(executable);
  if (kept && stamp && kept.stamp === stamp) return kept.text;
  const text = await new Promise<string>((resolve) => {
    const launch = claudeLaunch(executable, ["--version"], env);
    const child = spawn(launch.command, launch.args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    const timer = setTimeout(() => child.kill("SIGTERM"), VERSION_TIMEOUT_MS);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
  if (stamp && text.trim()) versions.set(executable, { stamp, text });
  return text;
}

/**
 * Known `agy acp` failure notices (`⚠ …`) that can trail normal words within the same step
 * (for example a mid-turn `NOT_FOUND (code 404)` or retryable `API error (attempt N)` after the
 * model already streamed progress text). Kept specific so a model's own `⚠` note at the end of
 * an answer is never mistaken for an `agy` failure.
 */
const AGY_ERROR_LINE = /^⚠\s+(?:API error \(attempt \d+\):|[A-Z][A-Z0-9_]{2,}\s+\(code \d{3}\):|Agent execution terminated due to error\.?$|Our servers are (?:experiencing high traffic|busy)\b|This service has been disabled in this account\b)/;

/**
 * Splits `agy acp`'s own trailing failure notice (`⚠ …` lines) out of a step's or prompt's text.
 * - When every non-empty line starts with `⚠` (<= 500 chars), the whole text is `agy`'s failure
 *   (`kept: ""`), matching any wording `agy` may use (ADR 0079 / ADR 0111).
 * - When earlier normal text precedes trailing `⚠` lines, those trailing lines are split off only
 *   from the first line matching a known `agy` failure notice (`AGY_ERROR_LINE`), keeping the words
 *   the model said before the failure intact.
 * Returns null for ordinary model replies (including ones that merely contain or end with a
 * model-written `⚠` warning).
 */
export function splitAgyFailure(text: string): { kept: string; error: string } | null {
  const rawLines = text.split("\n");
  let end = rawLines.length;
  while (end > 0 && rawLines[end - 1]!.trim() === "") end -= 1;
  if (end === 0) return null;

  let start = end;
  const tail: Array<{ index: number; line: string }> = [];
  while (start > 0) {
    const index = start - 1;
    const trimmed = rawLines[index]!.trim();
    if (!trimmed) {
      start -= 1;
      continue;
    }
    if (!trimmed.startsWith("⚠") || trimmed.length > 500) break;
    tail.unshift({ index, line: trimmed });
    start -= 1;
  }
  if (tail.length === 0) return null;

  const head = rawLines.slice(0, start).join("\n");
  const error = tail.at(-1)!.line.replace(/^⚠\s*/, "");
  if (!error) return null;

  // All non-empty lines are `⚠` lines: any wording `agy` uses counts as its failure.
  if (head.trim().length === 0) return { kept: "", error };
  // Preceded by normal text in the same block: only recognize `agy`'s own error notices.
  const firstKnown = tail.find((entry) => AGY_ERROR_LINE.test(entry.line));
  if (!firstKnown) return null;
  return { kept: rawLines.slice(0, firstKnown.index).join("\n").trimEnd(), error };
}

/**
 * `agy acp`'s own failure, said as a prompt's whole reply ("⚠ …" lines and nothing else) or
 * trailing partial words as a known `agy` error notice ("⚠ NOT_FOUND (code 404): …", "⚠ API error
 * (attempt N): …", "⚠ Agent execution terminated due to error.", a suspended account's notice).
 * The last line says it best. Words of the model that only begin or end with its own `⚠` note are
 * a reply.
 */
export function agyFailure(reply: string): string | null {
  return splitAgyFailure(reply)?.error ?? null;
}
