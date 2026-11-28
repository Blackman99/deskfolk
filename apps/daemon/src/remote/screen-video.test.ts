import { afterEach, expect, test } from "bun:test";
import { decodeTunnelChunk, encodeTunnelChunk, TUNNEL_WINDOW, type TunnelChunk } from "@real-bot/remote";
import { Store } from "../store";
import { memoryKeyStore } from "../secrets";
import { ScreenService } from "./screen";
import { TunnelMux, type TunnelSocket } from "./tunnel";
import { screenHelperPath } from "./screen-helper";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

class FakeSocket implements TunnelSocket {
  written: Uint8Array[] = [];
  writableLength = 0;
  paused = false;
  destroyed = false;
  private listeners: Record<string, Array<(value?: unknown) => void>> = {};
  write(bytes: Uint8Array) { this.written.push(bytes); return true; }
  end() {}
  destroy() { this.destroyed = true; }
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  on(event: string, listener: (value: any) => void) { (this.listeners[event] ??= []).push(listener as (value?: unknown) => void); return this; }
  emit(event: string, value?: unknown) { for (const listener of this.listeners[event] ?? []) listener(value); }
}

test("concurrent RFB and video tunnels share one TUNNEL_WINDOW with RFB priority", () => {
  const sent: TunnelChunk[] = [];
  const mux = new TunnelMux((body) => sent.push(decodeTunnelChunk(body)));
  const rfb = new FakeSocket();
  const video = new FakeSocket();
  const rfbId = mux.open(rfb, undefined, 0);
  const videoId = mux.open(video, undefined, 1);

  // Fill half the window from video, then send a burst from both RFB and video.
  video.emit("data", new Uint8Array(TUNNEL_WINDOW / 2).fill(2));
  const afterFirst = sent.filter((c) => c.kind === "data").reduce((n, c) => n + c.chunk.length, 0);
  expect(afterFirst).toBe(TUNNEL_WINDOW / 2);

  // Fill remaining window from video; total in-flight across BOTH tunnels must never exceed TUNNEL_WINDOW.
  video.emit("data", new Uint8Array(TUNNEL_WINDOW).fill(2));
  rfb.emit("data", new Uint8Array(1024).fill(1));
  const totalInFlight = () => sent.filter((c) => c.kind === "data").reduce((n, c) => n + c.chunk.length, 0);
  expect(totalInFlight()).toBe(TUNNEL_WINDOW);

  // When video bytes are acked, RFB (priority 0) gets the freed room BEFORE video (priority 1).
  const videoSentBefore = sent.filter((c) => c.kind === "data" && c.tunnelId === videoId).reduce((n, c) => n + c.chunk.length, 0);
  mux.receive(encodeTunnelChunk({ tunnelId: videoId, offset: BigInt(videoSentBefore), kind: "ack", chunk: new Uint8Array() }));
  const rfbSent = sent.filter((c) => c.kind === "data" && c.tunnelId === rfbId).reduce((n, c) => n + c.chunk.length, 0);
  expect(rfbSent).toBe(1024);
  // Combined unacked bytes still stay <= TUNNEL_WINDOW.
  const totalSent = totalInFlight();
  expect(totalSent - videoSentBefore).toBeLessThanOrEqual(TUNNEL_WINDOW);
});

test("screenHelperPath finds real-bot-screen on macOS only", () => {
  expect(screenHelperPath({}, "win32", () => true)).toBeNull();
  expect(screenHelperPath({}, "linux", () => true)).toBeNull();
  expect(screenHelperPath({ REAL_BOT_SCREEN_HELPER: "/x/real-bot-screen" }, "darwin", () => false)).toBe("/x/real-bot-screen");
  expect(screenHelperPath({}, "darwin", (p) => p.endsWith("/real-bot-screen"), "/app/native/real-bot-daemon")).toBe("/app/native/real-bot-screen");
});

function emitRfbServerInit(
  link: { tunnels: TunnelMux },
  tunnelId: number,
  rfb: FakeSocket,
  width = 1920,
  height = 1080,
) {
  rfb.emit("data", new TextEncoder().encode("RFB 003.008\n"));
  // Security types: 1 type = None (1)
  rfb.emit("data", new Uint8Array([1, 1]));
  // Client sends its 12-byte version + 1-byte chosen security type (None = 1)
  const clientHead = new Uint8Array(13);
  clientHead.set(new TextEncoder().encode("RFB 003.008\n"), 0);
  clientHead[12] = 1;
  link.tunnels.receive(encodeTunnelChunk({ tunnelId, offset: 0n, kind: "data", chunk: clientHead }));
  // SecurityResult: OK (0)
  rfb.emit("data", new Uint8Array([0, 0, 0, 0]));
  // ServerInit: w(2) + h(2) + pixel_format(16) + name_len(4) + name("Mac")
  const init = new Uint8Array(24 + 3);
  const dv = new DataView(init.buffer);
  dv.setUint16(0, width, false);
  dv.setUint16(2, height, false);
  dv.setUint32(20, 3, false);
  init.set(new TextEncoder().encode("Mac"), 24);
  rfb.emit("data", init);
}

async function setupVideoSession(nowRef?: { now: number }) {
  const store = new Store({ endpointKey: memoryKeyStore(null) });
  const rfbSockets: FakeSocket[] = [];
  const videoSockets: FakeSocket[] = [];
  const screen = new ScreenService({
    store,
    helperPath: () => null,
    videoHelperPath: () => "/fake/real-bot-screen",
    wakeDisplay: () => ({ stop() {} }),
    connect: () => { const s = new FakeSocket(); rfbSockets.push(s); return s; },
    spawnVideo: () => { const s = new FakeSocket(); videoSockets.push(s); return s; },
    now: () => nowRef?.now ?? 1_000_000,
  });
  // Override probe so we don't open a real TCP socket in sandboxed unit tests.
  (screen as unknown as { probe(): Promise<boolean> }).probe = async () => true;
  cleanup.push(() => { screen.close(); store.close(); });
  await screen.configure({ enabled: true });
  const link = { routeId: "r1", deviceId: "d1", deviceName: "Phone", tunnels: new TunnelMux(() => {}) };
  const { session_id } = await screen.handle(link, "/remote/screen/start", {});
  const { tunnel_id } = await screen.handle(link, "/remote/screen/tunnel", { session_id });
  return { screen, link, session_id: session_id as string, rfbTunnelId: tunnel_id as number, rfb: rfbSockets[0]!, videoSockets };
}

test("video-tunnel is strictly gated on RFB ServerInit and closing video keeps RFB alive", async () => {
  const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();

  // Before RFB authentication completes, video-tunnel must be rejected with 403.
  await expect(screen.handle(link, "/remote/screen/video-tunnel", { session_id }))
    .rejects.toMatchObject({ status: 403, code: "rfb_not_authenticated" });
  expect(videoSockets.length).toBe(0);

  // After RFB ServerInit, video-tunnel succeeds.
  emitRfbServerInit(link, rfbTunnelId, rfb);
  const res = await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
  expect(typeof res.tunnel_id).toBe("number");
  expect(videoSockets.length).toBe(1);

  // Closing the video socket only tears down video; the RFB session remains active.
  videoSockets[0]!.emit("close");
  expect(screen.status().sessions.length).toBe(1);
  expect(rfb.destroyed).toBe(false);
});

test("every session teardown path destroys the spawned video helper", async () => {
  // 1. 45s keepalive sweep
  {
    const clock = { now: 1_000_000 };
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession(clock);
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    clock.now += 46_000;
    (screen as unknown as { sweep(): void }).sweep();
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
  // 2. linkClosed
  {
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    screen.linkClosed("r1");
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
  // 3. disabling Screen Sharing toggle
  {
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    await screen.configure({ enabled: false });
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
  // 4. Mac-side disconnect (`endAll`)
  {
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    screen.endAll();
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
  // 5. new /start from the same device
  {
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    await screen.handle(link, "/remote/screen/start", {});
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
  // 6. explicit /stop from phone
  {
    const { screen, link, session_id, rfbTunnelId, rfb, videoSockets } = await setupVideoSession();
    emitRfbServerInit(link, rfbTunnelId, rfb);
    await screen.handle(link, "/remote/screen/video-tunnel", { session_id });
    await screen.handle(link, "/remote/screen/stop", { session_id });
    expect(videoSockets[0]!.destroyed).toBe(true);
  }
});
