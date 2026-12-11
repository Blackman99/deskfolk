/**
 * Zero-dependency Claude Code wire-protocol session over `claude --output-format stream-json
 * --verbose --input-format stream-json`.
 *
 * Replaces `@anthropic-ai/claude-agent-sdk` for control-plane probes (`usage.ts`, `models.ts`,
 * `commands.ts`, `context-window.ts`) and will later host full agent turns without loading the
 * SDK's bundled AJV/OpenTelemetry/zod runtime (~25–35 MB RSS).
 */
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { claudeLaunch, killsTree } from "./spawn";

const STDERR_TAIL_MAX = 4096;

export type WireSpawnOptions = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
};

/** Minimal child-process handle required by `ClaudeWireSession` (satisfied by `ChildProcess` and mocks). */
export type WireChildProcess = {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr?: Readable | null;
  killed?: boolean;
  exitCode?: number | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  once?(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
};

export type WireSessionOptions = {
  executable: string;
  cwd: string;
  env: Record<string, string | undefined>;
  settingSources?: string[];
  strictMcpConfig?: boolean;
  persistSession?: boolean;
  tools?: string[] | { type: "preset"; preset: "claude_code" };
  model?: string;
  extraArgs?: string[];
  signal?: AbortSignal;
  spawnProcess?: (options: WireSpawnOptions) => WireChildProcess;
};

export type WireInitializeResponse = {
  commands?: Array<{ name?: unknown; description?: unknown; argumentHint?: unknown; aliases?: unknown }>;
  models?: Array<{
    value?: unknown;
    displayName?: unknown;
    description?: unknown;
    resolvedModel?: unknown;
    supportsEffort?: unknown;
    supportedEffortLevels?: unknown;
  }>;
  agents?: unknown[];
  [key: string]: unknown;
};

type PendingControl = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

/** Spawns `claude` through `claudeLaunch` (handles Windows `.cmd` wrappers) and kills its whole tree on stop. */
export function spawnClaudeWire(options: WireSpawnOptions): WireChildProcess {
  const launch = claudeLaunch(options.command, options.args, options.env as Record<string, string>);
  const child = spawn(launch.command, launch.args, {
    cwd: options.cwd,
    env: options.env as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments: launch.verbatim,
  });
  killsTree(child);
  options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
  return child;
}

/** Builds the CLI argument vector matching `@anthropic-ai/claude-agent-sdk`'s stream-json transport. */
export function buildWireArgs(options: Pick<WireSessionOptions, "settingSources" | "strictMcpConfig" | "persistSession" | "tools" | "model" | "extraArgs">): string[] {
  const args = ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json"];
  if (options.tools !== undefined) {
    if (Array.isArray(options.tools)) {
      args.push("--tools", options.tools.length === 0 ? "" : options.tools.join(","));
    } else {
      args.push("--tools", "default");
    }
  }
  if (options.settingSources !== undefined) {
    args.push(`--setting-sources=${options.settingSources.join(",")}`);
  }
  if (options.strictMcpConfig) {
    args.push("--strict-mcp-config");
  }
  if (options.persistSession === false) {
    args.push("--no-session-persistence");
  }
  if (options.model) {
    args.push("--model", options.model);
  }
  if (options.extraArgs?.length) {
    args.push(...options.extraArgs);
  }
  return args;
}

/** Prepares child environment variables matching the SDK's transport hygiene. */
export function buildWireEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  if (!out.CLAUDE_CODE_ENTRYPOINT) out.CLAUDE_CODE_ENTRYPOINT = "sdk-ts";
  if (!out.CLAUDE_AGENT_SDK_CLIENT_APP) out.CLAUDE_AGENT_SDK_CLIENT_APP = "deskfolk";
  delete out.NODE_OPTIONS;
  if (out.DEBUG_CLAUDE_AGENT_SDK && out.DEBUG_CLAUDE_AGENT_SDK !== "0" && out.DEBUG_CLAUDE_AGENT_SDK !== "false") {
    out.DEBUG = "1";
  } else {
    delete out.DEBUG;
  }
  return out;
}

export class ClaudeWireSession {
  private readonly child: WireChildProcess;
  private readonly pending = new Map<string, PendingControl>();
  private readonly unmatched = new Map<string, { subtype?: string; response?: unknown; error?: string }>();
  private readonly initialization: Promise<WireInitializeResponse>;
  private latestCommands: WireInitializeResponse["commands"] | undefined;
  private closed = false;
  private exitError: Error | null = null;
  private stderrTail = "";
  private nextReq = 0;

  constructor(options: WireSessionOptions) {
    const args = buildWireArgs(options);
    const env = buildWireEnv(options.env);
    const spawner = options.spawnProcess ?? spawnClaudeWire;
    this.child = spawner({
      command: options.executable,
      args,
      cwd: options.cwd,
      env,
      signal: options.signal,
    });

    this.attachStreams();
    this.initialization = this.request<WireInitializeResponse>({ subtype: "initialize" });
    this.initialization.catch(() => {});
  }

  private attachStreams(): void {
    const decoder = new StringDecoder("utf8");
    let buffer = "";

    this.child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = buffer.indexOf("\n");
      }
    });

    this.child.stdout?.on("end", () => {
      const rest = (buffer + decoder.end()).trim();
      buffer = "";
      if (rest) this.handleLine(rest);
    });

    this.child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_MAX);
    });

    this.child.stdin?.on("error", () => {
      // EPIPE on fast shutdown is expected; `exit` settles pending requests.
    });

    this.child.on("error", (err) => {
      this.failAll(err instanceof Error ? err : new Error(String(err)));
    });

    this.child.on("exit", (code, signal) => {
      const detail = this.stderrTail.trim();
      const reason = signal ? `claude exited on signal ${signal}` : `claude exited with code ${code ?? "unknown"}`;
      this.failAll(new Error(detail ? `${reason}: ${detail}` : reason));
    });
  }

  private handleLine(line: string): void {
    if (!line.startsWith("{")) return;
    let frame: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      frame = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (frame.type === "control_response" && frame.response && typeof frame.response === "object") {
      const resp = frame.response as { request_id?: string; subtype?: string; response?: unknown; error?: string };
      const id = typeof resp.request_id === "string" ? resp.request_id : "";
      if (!id) return;
      const waiter = this.pending.get(id);
      if (waiter) {
        this.pending.delete(id);
        this.settleResponse(waiter, resp);
      } else {
        if (this.unmatched.size >= 64) {
          const oldest = this.unmatched.keys().next().value;
          if (oldest !== undefined) this.unmatched.delete(oldest);
        }
        this.unmatched.set(id, resp);
      }
      return;
    }

    if (frame.type === "system" && frame.subtype === "commands_changed" && Array.isArray(frame.commands)) {
      this.latestCommands = frame.commands as WireInitializeResponse["commands"];
    }
  }

  private settleResponse(waiter: PendingControl, resp: { subtype?: string; response?: unknown; error?: string }): void {
    if (resp.subtype === "success") {
      waiter.resolve(resp.response);
    } else {
      waiter.reject(new Error(typeof resp.error === "string" && resp.error ? resp.error : "Claude Code control request failed"));
    }
  }

  private failAll(error: Error): void {
    if (!this.exitError) this.exitError = error;
    for (const [id, waiter] of this.pending) {
      this.pending.delete(id);
      waiter.reject(error);
    }
  }

  private writeLine(payload: Record<string, unknown>): void {
    if (this.closed) throw new Error("Claude wire session is closed");
    if (this.exitError) throw this.exitError;
    if (!this.child.stdin || this.child.stdin.destroyed) {
      throw new Error("Claude wire session stdin is closed");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  request<T = unknown>(payload: { subtype: string; [key: string]: unknown }, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Claude wire session is closed"));
    if (this.exitError) return Promise.reject(this.exitError);
    const id = `req_${++this.nextReq}_${Math.random().toString(36).slice(2, 10)}`;

    const buffered = this.unmatched.get(id);
    if (buffered) {
      this.unmatched.delete(id);
      return buffered.subtype === "success"
        ? Promise.resolve(buffered.response as T)
        : Promise.reject(new Error(buffered.error ?? "Claude Code control request failed"));
    }

    return new Promise<T>((resolve, reject) => {
      let detachAbort: (() => void) | undefined;
      const doneResolve = (val: unknown) => {
        detachAbort?.();
        resolve(val as T);
      };
      const doneReject = (err: Error) => {
        detachAbort?.();
        reject(err);
      };

      if (signal) {
        const onAbort = () => {
          this.pending.delete(id);
          doneReject(new Error("Control request aborted"));
          try {
            if (!this.closed && this.child.stdin && !this.child.stdin.destroyed) {
              this.child.stdin.write(`${JSON.stringify({ type: "control_cancel_request", request_id: id })}\n`);
            }
          } catch {
            // best-effort cancel
          }
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        detachAbort = () => signal.removeEventListener("abort", onAbort);
      }

      this.pending.set(id, { resolve: doneResolve, reject: doneReject });
      try {
        this.writeLine({ request_id: id, type: "control_request", request: payload });
      } catch (err) {
        this.pending.delete(id);
        doneReject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async supportedModels(): Promise<NonNullable<WireInitializeResponse["models"]>> {
    const init = await this.initialization;
    return Array.isArray(init?.models) ? init.models : [];
  }

  async supportedCommands(): Promise<NonNullable<WireInitializeResponse["commands"]>> {
    const init = await this.initialization;
    const list = this.latestCommands ?? init?.commands;
    return Array.isArray(list) ? list : [];
  }

  async getUsage(options?: { skipBehaviors?: boolean }): Promise<unknown> {
    await this.initialization;
    return this.request({
      subtype: "get_usage",
      ...(options?.skipBehaviors ? { skip_behaviors: true } : {}),
    });
  }

  async getContextUsage(options?: { detail?: "summary" | "full" }): Promise<unknown> {
    await this.initialization;
    return this.request({
      subtype: "get_context_usage",
      ...(options?.detail ? { detail: options.detail } : {}),
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("Claude wire session closed"));
    try {
      this.child.stdin?.end();
    } catch {
      // ignore
    }
    try {
      if (!this.child.killed && this.child.exitCode == null) {
        this.child.kill("SIGTERM");
      }
    } catch {
      // already exited
    }
  }
}

/** Opens a short-lived no-prompt Claude wire session, runs `run` with a timeout, and always closes it. */
export async function withWireProbe<T>(
  options: Omit<WireSessionOptions, "signal">,
  timeoutMs: number,
  timeoutMessage: string,
  run: (session: ClaudeWireSession) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  const session = new ClaudeWireSession({ ...options, signal: abort.signal });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      timer.unref?.();
    });
    return await Promise.race([run(session), late]);
  } finally {
    clearTimeout(timer);
    session.close();
    abort.abort();
  }
}
