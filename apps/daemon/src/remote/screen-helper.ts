import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TunnelSocket } from "./tunnel";

/**
 * Locates the macOS ScreenCaptureKit + VideoToolbox helper (`real-bot-screen`), packaged beside
 * the daemon or built from `apps/runtime-helper`. Returns `null` on non-macOS or when not built.
 */
export function screenHelperPath(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  exists: (path: string) => boolean = existsSync,
  execPath: string = process.execPath,
): string | null {
  if (platform !== "darwin") return null;
  const override = env.REAL_BOT_SCREEN_HELPER;
  if (override) return override;
  const name = "real-bot-screen";
  const packaged = join(dirname(execPath), name);
  if (exists(packaged)) return packaged;
  const root = resolve(import.meta.dir, "../../../..");
  for (const rel of [
    "apps/runtime-helper/.build/release/real-bot-screen",
    "apps/runtime-helper/.build/debug/real-bot-screen",
    "apps/runtime-helper/.build/out/Products/Release/real-bot-screen",
    "apps/runtime-helper/.build/out/Products/Debug/real-bot-screen",
  ]) {
    const candidate = join(root, rel);
    if (exists(candidate)) return candidate;
  }
  return null;
}

export type VideoSpawn = (path: string, args: string[]) => TunnelSocket;

/**
 * Spawns `real-bot-screen` and wraps its binary stdin/stdout stream as a `TunnelSocket` so the
 * relay's `TunnelMux` can carry `video-v1` frames alongside the RFB tunnel.
 */
export const spawnScreenHelper: VideoSpawn = (path: string, args: string[]): TunnelSocket => {
  const child = Bun.spawn([path, ...args], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const listeners: Record<string, Array<(value?: unknown) => void>> = {};
  let paused = false;
  let resumeWaiter: (() => void) | null = null;
  let destroyed = false;

  const emit = (event: string, value?: unknown) => {
    for (const listener of listeners[event] ?? []) listener(value);
  };

  void (async () => {
    const reader = child.stdout.getReader();
    try {
      for (;;) {
        while (paused && !destroyed) {
          await new Promise<void>((resolve) => { resumeWaiter = resolve; });
        }
        if (destroyed) break;
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) emit("data", value);
      }
    } catch {
      emit("error", new Error("screen_helper_read"));
    } finally {
      try { reader.releaseLock(); } catch {}
      emit("end");
      emit("close");
    }
  })();

  const killSoon = () => {
    if (destroyed) return;
    destroyed = true;
    const wake = resumeWaiter;
    resumeWaiter = null;
    wake?.();
    try { child.stdin.end(); } catch {}
    setTimeout(() => { try { child.kill(); } catch {} }, 1000).unref?.();
  };

  return {
    write(bytes: Uint8Array) {
      if (destroyed) return false;
      try {
        child.stdin.write(bytes);
        child.stdin.flush?.();
        return true;
      } catch {
        return false;
      }
    },
    writableLength: 0,
    end: killSoon,
    destroy: killSoon,
    pause() { paused = true; },
    resume() {
      paused = false;
      const wake = resumeWaiter;
      resumeWaiter = null;
      wake?.();
    },
    on(event: "data" | "end" | "close" | "error", listener: (value: never) => void) {
      (listeners[event] ??= []).push(listener as (value?: unknown) => void);
      return this;
    },
  };
};
