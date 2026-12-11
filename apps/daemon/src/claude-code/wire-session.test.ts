import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { buildWireArgs, buildWireEnv, ClaudeWireSession, withWireProbe, type WireChildProcess, type WireSpawnOptions } from "./wire-session";

class FakeChild extends EventEmitter implements WireChildProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  sent: Array<Record<string, unknown>> = [];
  private stdinBuf = "";

  constructor(onRequest?: (frame: Record<string, unknown>, child: FakeChild) => void) {
    super();
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.stdinBuf += chunk.toString();
      let nl = this.stdinBuf.indexOf("\n");
      while (nl >= 0) {
        const line = this.stdinBuf.slice(0, nl).trim();
        this.stdinBuf = this.stdinBuf.slice(nl + 1);
        if (line) {
          const frame = JSON.parse(line) as Record<string, unknown>;
          this.sent.push(frame);
          onRequest?.(frame, this);
        }
        nl = this.stdinBuf.indexOf("\n");
      }
    });
  }

  reply(frame: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(frame)}\n`);
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe("ClaudeWireSession", () => {
  test("buildWireArgs and buildWireEnv match Claude Code stream-json transport flags", () => {
    expect(buildWireArgs({
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      model: "claude-opus-4-7",
    })).toEqual([
      "--output-format", "stream-json",
      "--verbose",
      "--input-format", "stream-json",
      "--tools", "",
      "--setting-sources=",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--model", "claude-opus-4-7",
    ]);

    expect(buildWireArgs({ settingSources: ["user", "project", "local"], tools: { type: "preset", preset: "claude_code" } })).toEqual([
      "--output-format", "stream-json",
      "--verbose",
      "--input-format", "stream-json",
      "--tools", "default",
      "--setting-sources=user,project,local",
    ]);

    const env = buildWireEnv({ PATH: "/usr/bin", NODE_OPTIONS: "--inspect", DEBUG: "1" });
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe("sdk-ts");
    expect(env.CLAUDE_AGENT_SDK_CLIENT_APP).toBe("deskfolk");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.DEBUG).toBeUndefined();
  });

  test("handles initialize, supportedModels, supportedCommands, getUsage, and getContextUsage", async () => {
    let spawned: WireSpawnOptions | null = null;
    const child = new FakeChild((frame, c) => {
      if (frame.type !== "control_request") return;
      const req = frame.request as { subtype: string; skip_behaviors?: boolean; detail?: string };
      const id = frame.request_id as string;
      if (req.subtype === "initialize") {
        // Noise before JSON must be ignored gracefully.
        c.stdout.write("starting claude...\n");
        c.reply({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: id,
            response: {
              models: [{ value: "opus", displayName: "Opus" }],
              commands: [{ name: "compact", description: "Compact" }],
            },
          },
        });
      } else if (req.subtype === "get_usage") {
        expect(req.skip_behaviors).toBe(true);
        c.reply({
          type: "control_response",
          response: { subtype: "success", request_id: id, response: { subscription_type: "team", rate_limits_available: true } },
        });
      } else if (req.subtype === "get_context_usage") {
        expect(req.detail).toBe("summary");
        c.reply({
          type: "control_response",
          response: { subtype: "success", request_id: id, response: { maxTokens: 200_000 } },
        });
      }
    });

    const session = new ClaudeWireSession({
      executable: "/usr/local/bin/claude",
      cwd: "/tmp",
      env: { PATH: "/usr/bin" },
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      tools: [],
      spawnProcess: (opts) => {
        spawned = opts;
        return child;
      },
    });

    expect(await session.supportedModels()).toEqual([{ value: "opus", displayName: "Opus" }]);
    expect(await session.supportedCommands()).toEqual([{ name: "compact", description: "Compact" }]);
    // Dynamic commands_changed frame overrides initialize's commands list.
    child.reply({ type: "system", subtype: "commands_changed", commands: [{ name: "review", description: "Review" }] });
    await Promise.resolve();
    expect(await session.supportedCommands()).toEqual([{ name: "review", description: "Review" }]);
    expect(await session.getUsage({ skipBehaviors: true })).toEqual({ subscription_type: "team", rate_limits_available: true });
    expect(await session.getContextUsage({ detail: "summary" })).toEqual({ maxTokens: 200_000 });

    session.close();
    expect(child.killed).toBe(true);
    expect(spawned!.command).toBe("/usr/local/bin/claude");
  });

  test("rejects pending control requests on error response or premature exit with stderr tail", async () => {
    const child = new FakeChild((frame, c) => {
      const req = frame.request as { subtype: string };
      if (req.subtype === "initialize") {
        c.reply({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
      } else if (req.subtype === "get_usage") {
        c.reply({ type: "control_response", response: { subtype: "error", request_id: frame.request_id, error: "unsupported_request" } });
      }
    });
    const session = new ClaudeWireSession({
      executable: "claude",
      cwd: "/tmp",
      env: {},
      spawnProcess: () => child,
    });
    await expect(session.getUsage()).rejects.toThrow("unsupported_request");
    session.close();

    const dying = new FakeChild();
    const failing = withWireProbe(
      { executable: "claude", cwd: "/tmp", env: {}, spawnProcess: () => dying },
      5_000,
      "timed out",
      (s) => s.supportedModels(),
    );
    dying.stderr.write("not logged in\n");
    dying.exitCode = 1;
    dying.emit("exit", 1, null);
    await expect(failing).rejects.toThrow(/exited with code 1: not logged in/);
  });
});
