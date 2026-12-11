/**
 * Subscribes to the desktop host's dual-process memory governor (`host/src/memory_governor.rs`).
 * When combined `deskfolk-nsh + daemon` physical footprint enters tight/critical budget, invokes
 * `onPressure` so the JS runtime trims non-visible and bottom-pinned session histories immediately.
 */
import { cleanup, host, platform } from "nsh";

export type MemoryPressureLevel = "tight" | "critical";

export function installMemoryPressure(onPressure: (level: MemoryPressureLevel) => void): void {
  if (platform.os === "web" || typeof host?.on !== "function") return;
  const off = host.on("shell.memory.pressure", (payload: unknown) => {
    const level = (payload as { level?: unknown } | null)?.level;
    onPressure(level === "critical" ? "critical" : "tight");
  });
  cleanup(off);
}
