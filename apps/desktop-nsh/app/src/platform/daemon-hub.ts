/**
 * Bridge to the desktop Rust host's process-wide `DaemonHub` (`host/src/daemon_hub.rs`).
 *
 * When multiple desktop windows are open inside one `deskfolk-nsh` process, all windows share a
 * single upstream WebSocket to the local daemon and a coalesced snapshot cache instead of opening
 * N WebSockets and duplicating every broadcast frame on the Bun daemon.
 *
 * Absent on web, hosted phone, older host builds, and `nsh test` (where `host.params.daemonHub` is
 * not set), in which case `ConnectionLoop` falls back transparently to a direct `WebSocket`.
 */
import type { RuntimeSnapshot } from "@real-bot/protocol";
import { host, platform } from "nsh";

export type HubSocketHandle = {
  close(): void;
};

/** True only when running inside a desktop host that exposes `shell.hub.*`. */
export function hasDaemonHub(): boolean {
  if (platform.os === "web") return false;
  const params = (host as { params?: Record<string, unknown> } | undefined)?.params;
  return params?.daemonHub === true && typeof host?.call === "function" && typeof host?.on === "function";
}

/**
 * Attaches this window to the shared upstream WebSocket for `(origin, token)` and resolves once
 * the initial `ready` frame has been delivered to `onFrame`.
 */
export function openDaemonHubSocket(
  origin: string,
  token: string,
  handlers: {
    onFrame: (raw: string) => void;
    onClose: () => void;
  },
): { handle: HubSocketHandle; ready: Promise<void> } {
  let closed = false;
  const offFrame = host.on("shell.hub.frame", (payload: unknown) => {
    if (closed || typeof payload !== "string") return;
    handlers.onFrame(payload);
  });
  const offClosed = host.on("shell.hub.closed", () => {
    if (closed) return;
    cleanup();
    handlers.onClose();
  });

  const cleanup = () => {
    if (closed) return;
    closed = true;
    offFrame();
    offClosed();
  };

  const handle: HubSocketHandle = {
    close() {
      if (closed) return;
      cleanup();
      void host.call("shell.hub.unsubscribe").catch(() => undefined);
    },
  };

  const ready = host
    .call<{ ready?: string }>("shell.hub.subscribe", { origin, token })
    .then((res) => {
      if (closed) throw new Error("event socket closed");
      if (typeof res?.ready !== "string") throw new Error("invalid hub ready frame");
      handlers.onFrame(res.ready);
    })
    .catch((err) => {
      cleanup();
      throw err;
    });

  return { handle, ready };
}

/** Fetches `/v1/snapshot` through the host's coalesced process-wide cache. */
export async function fetchDaemonHubSnapshot(origin: string, token: string, force = false): Promise<RuntimeSnapshot> {
  const raw = await host.call<string>("shell.hub.snapshot", { origin, token, force });
  if (typeof raw !== "string") throw new Error("invalid hub snapshot");
  return JSON.parse(raw) as RuntimeSnapshot;
}
