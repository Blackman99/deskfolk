/**
 * The remote screen page's state and its connection life, apart from how it is drawn: the
 * `<script>` of `RemoteScreenView.svelte` with the native RFB client (`ScreenSession`) where noVNC
 * was. A connection goes loading, linking, then waits on the Mac's answer; the Mac asks for its
 * account or shows the screen; a drop, a refusal or a silence ends in a state the page can
 * reconnect from. The account password Screen Sharing asks for stays in memory, to sign straight
 * back in after a drop.
 */
import { signal, type Signal } from "nsh";
import type { Copy } from "../../m/copy.ts";
import { ApiError } from "../../m/api.ts";
import { connectScreen, type ScreenApi, type ScreenConnection, type SmoothResult, type TransportKind } from "../../m/remote/screen-connect.ts";
import type { RememberedSignIn } from "../../m/remote/screen-sign-in.ts";
import { loadScreenFlag, saveScreenFlag } from "../../m/overlays/screen-prefs.ts";
import { loadDisplayChoice, saveDisplayChoice, type DisplayChoice, type ScreenDisplay } from "../../m/overlays/screen-displays.ts";
import { loadTrackpadMode, saveTrackpadMode, type Point } from "../../m/overlays/screen-trackpad.ts";
import { PointerOut } from "../../m/overlays/screen-pointer.ts";
import type { Modifier } from "../../m/overlays/remote-screen-keys.ts";
import { actualZoom, boxFor, keepShown, maxZoom, zoomAround, type Size, type ZoomView } from "../../m/overlays/screen-zoom.ts";
import type { ViewportParams } from "../../m/remote/video-wire.ts";
import { desiredServerScale, ScreenCanvas } from "./remote-screen-canvas.ts";
import { ScreenSession, type ScreenEvent } from "./remote-screen-session.ts";
import { probeSupportedCodecs, VideoStreamPlayer, webCodecsAvailable, type VideoTelemetry } from "./remote-screen-video.ts";

export type Phase = "connecting" | "signin" | "live" | "ended" | "failed" | "paused";
/** Where a connection is while it is connecting, so a page that stays on it says which step. */
export type Step = "loading" | "linking" | "answer";

export type ScreenViewApi = ScreenApi & {
  screenStatus(sessionId: string): Promise<{ mode: string }>;
  screenStop(sessionId: string): Promise<void>;
};

export type ControllerOptions = {
  api: ScreenViewApi;
  /** The page's words (`screenCopy(copy(), host)`), read when they are needed. */
  words: () => Copy["screen"];
  connect?: typeof connectScreen;
  keepaliveMs?: number;
  answerMs?: number;
  remember?: RememberedSignIn;
  host: "mac" | "windows" | "linux";
};

export const WHOLE: ZoomView = { zoom: 1, pan: { x: 0, y: 0 } };
/** How far the trackpad pointer keeps from a stage edge the picture runs past, in points. */
export const POINTER_MARGIN = 40;

const clamp = (n: number, low: number, high: number): number => Math.min(Math.max(n, low), high);

export class ScreenController {
  readonly phase = signal<Phase>("connecting");
  readonly step = signal<Step>("loading");
  readonly route = signal<ScreenConnection["mode"] | null>(null);
  readonly problem = signal<string | null>(null);
  readonly needsUsername = signal(true);
  readonly username = signal("");
  readonly password = signal("");
  /** The stage the picture is shown on, and the picture's own size once the Mac announced it. */
  readonly stage = signal<Size>({ w: 0, h: 0 });
  readonly frame = signal<Size | null>(null);
  /** Zoomed on the phone, never on the Mac. */
  readonly view = signal<ZoomView>(WHOLE);
  /** Whether a sign-in that gets in is kept for next time. */
  readonly keepSignIn = signal(true);
  /** Picture bytes arriving, while they do: a big first frame is a wait, not a broken screen. */
  readonly transfer = signal<{ total: number; rate: number } | null>(null);
  readonly trackpad = signal(loadTrackpadMode());
  /** Where the Mac's pointer is, as far as this page knows, in the Mac's pixels. */
  readonly pointer = signal<Point | null>(null);
  /** The left button held down by a drag. */
  readonly dragging = signal(false);
  readonly smooth = signal(loadScreenFlag("smooth"));
  /** A line said for a few seconds over the picture: the trackpad's gestures, smooth mode's answer. */
  readonly tip = signal<string | null>(null);
  /** The live connection's tiles (empty before one). */
  readonly session: Signal<ScreenSession | null> = signal<ScreenSession | null>(null);
  /** The key row's modifiers armed for the next key. */
  readonly armed = signal<Modifier[]>([]);
  readonly keyboardUp = signal(false);
  /** Whether the failed sign-in was the Mac refusing it (the form says so). */
  readonly refused = signal(false);
  /** A Mac's screens as it last listed them, the one it is sending (`null`: all), and the picker. */
  readonly displays = signal<ScreenDisplay[]>([]);
  readonly currentDisplay = signal<number | null>(null);
  readonly displayMenu = signal(false);
  /** The dual `<canvas>` surface used when running in a browser DOM (null/unmounted in headless `.ui` tests). */
  readonly canvas = new ScreenCanvas();
  readonly usingCanvas = signal(false);
  /** Whether hardware `video-v1` is currently driving the video overlay canvas (false = RFB picture). */
  readonly videoActive = signal(false);
  /** Actual transport kind (`direct` P2P, `turn` UDP relay, or `relay` WebSocket tunnel). */
  readonly transport = signal<TransportKind>("relay");
  /** Compact live telemetry string shown in the header HUD (codec, resolution, fps, bitrate, rtt). */
  readonly hud = signal<string | null>(null);
  /** Last video fallback reason, surfaced on the HUD tooltip for quick diagnosis. */
  readonly videoReason = signal<string | null>(null);

  readonly out = new PointerOut((bytes) => {
    const at = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.#session?.pointer(at.getUint16(2), at.getUint16(4), at.getUint8(1));
  });

  #session: ScreenSession | null = null;
  #video: VideoStreamPlayer | null = null;
  #videoGen = 0;
  #videoStarting = false;
  #videoStartTimer: ReturnType<typeof setTimeout> | null = null;
  #videoHideTimer: ReturnType<typeof setTimeout> | null = null;
  #awaitingRfbReveal = false;
  #allowHevc = true;
  #lastScaleSentAt = 0;
  #connection: ScreenConnection | null = null;
  #keepalive: ReturnType<typeof setInterval> | null = null;
  #answerTimer: ReturnType<typeof setTimeout> | null = null;
  #scaleTimer: ReturnType<typeof setTimeout> | null = null;
  #meter: ReturnType<typeof setInterval> | null = null;
  #tipTimer: ReturnType<typeof setTimeout> | null = null;
  #dpr = 2;
  #rememberedLoaded = false;
  #remembered: { username?: string; password?: string } | null = null;
  #smoothAnswer: SmoothResult | null | undefined;
  #attempt = 0;
  #gone = false;
  /** Gestures to reset with a connection (the trackpad's, the touch reader's). */
  readonly resetters: Array<() => void> = [];

  constructor(private readonly options: ControllerOptions) {}

  get #connect(): typeof connectScreen {
    return this.options.connect ?? connectScreen;
  }

  get words(): Copy["screen"] {
    return this.options.words();
  }

  get host(): "mac" | "windows" | "linux" {
    return this.options.host;
  }

  get remember(): RememberedSignIn | undefined {
    return this.options.remember;
  }

  /** The tile list of the live connection, for the stage. */
  tiles() {
    return this.session()?.tiles() ?? [];
  }

  #explain(error: unknown): string {
    const code = error instanceof ApiError ? error.code : null;
    if (code === "screen_disabled") return this.words.disabledOnMac;
    if (code === "screen_sharing_off") return this.words.sharingOff;
    return this.words.failed;
  }

  teardown(): void {
    if (this.#keepalive) clearInterval(this.#keepalive);
    this.#keepalive = null;
    this.#clearAnswerTimer();
    if (this.#scaleTimer) clearTimeout(this.#scaleTimer);
    this.#scaleTimer = null;
    if (this.#meter) clearInterval(this.#meter);
    this.#meter = null;
    this.transfer.set(null);
    for (const reset of this.resetters) reset();
    this.out.reset();
    this.dragging.set(false);
    this.displays.set([]);
    this.currentDisplay.set(null);
    this.displayMenu.set(false);
    const video = this.#video;
    this.#video = null;
    this.#videoStarting = false;
    if (this.#videoStartTimer) clearTimeout(this.#videoStartTimer);
    this.#videoStartTimer = null;
    if (this.#videoHideTimer) clearTimeout(this.#videoHideTimer);
    this.#videoHideTimer = null;
    this.#awaitingRfbReveal = false;
    video?.close();
    this.canvas.setVideoVisible(false);
    this.videoActive.set(false);
    this.hud.set(null);
    this.videoReason.set(null);
    const held = this.#connection;
    this.#connection = null;
    const session = this.#session;
    this.#session = null;
    this.session.set(null);
    // The session closes its channel; a connection that never got one attached closes it here.
    if (session) session.close();
    else {
      try {
        held?.channel.close();
      } catch {
        // Already closed.
      }
    }
    if (held) void this.options.api.screenStop(held.sessionId).catch(() => {});
  }

  /** The page is leaving. */
  dispose(): void {
    this.#gone = true;
    if (this.#tipTimer) clearTimeout(this.#tipTimer);
    this.#attempt++;
    this.teardown();
    this.canvas.dispose();
    this.usingCanvas.set(false);
  }

  /** Attaches the `<canvas>` renderer if a browser DOM is available; no-op in headless `.ui` tests. */
  mountCanvas(dpr: number): void {
    this.#dpr = Math.max(1, dpr || 1);
    const mounted = this.canvas.mount("screen-surface", this.#dpr);
    const active = mounted && (this.#session ? this.#session.attachCanvas(this.canvas) : true);
    this.usingCanvas.set(active);
    if (mounted && this.phase() === "live" && this.#session && this.#connection && !this.#video && !this.#videoStarting) {
      this.#scheduleVideoStart(this.#session, this.#connection, 0);
    }
  }

  /**
   * Schedules a leading + trailing throttled (180 ms) Apple `SetServerScaling` (`0x08`) or
   * `video-v1` RoI viewport update so continuous pinch/pan gestures sharpen immediately instead
   * of waiting until the finger lifts.
   */
  scheduleServerScale(dpr?: number, immediate = false): void {
    if (dpr !== undefined && dpr > 0) this.#dpr = dpr;
    if (this.options.host !== "mac" || !this.#session || this.phase() !== "live") return;
    const run = () => {
      this.#scaleTimer = null;
      this.#lastScaleSentAt = Date.now();
      const frame = this.frame();
      const stage = this.stage();
      if (!frame || !stage.w || !stage.h || !this.#session || this.phase() !== "live") return;
      if (this.#video && this.videoActive()) {
        this.#video.sendViewport(this.#buildViewport(stage, frame));
        return;
      }
      const next = desiredServerScale(stage, frame, this.view().zoom, this.#dpr, this.smooth());
      this.#session.setScale(next);
    };
    const elapsed = Date.now() - this.#lastScaleSentAt;
    if (immediate || elapsed >= 180) {
      if (this.#scaleTimer) clearTimeout(this.#scaleTimer);
      run();
      return;
    }
    if (this.#scaleTimer) clearTimeout(this.#scaleTimer);
    this.#scaleTimer = setTimeout(run, 180 - elapsed);
  }

  #bitrateCeilingKbps(): number {
    const kind = this.transport();
    if (kind === "relay") return this.smooth() ? 2200 : 5000;
    if (kind === "turn") return this.smooth() ? 6000 : 16000;
    return this.smooth() ? 8000 : 25000;
  }

  #buildViewport(stage: Size, frame: Size): ViewportParams {
    const view = this.view();
    const box = boxFor(stage, frame, view);
    const scale = box.width / frame.w || 1;
    const visLeft = Math.max(0, -box.left / scale);
    const visTop = Math.max(0, -box.top / scale);
    const visRight = Math.min(frame.w, (stage.w - box.left) / scale);
    const visBottom = Math.min(frame.h, (stage.h - box.top) / scale);
    const roiX = clamp(visLeft / frame.w, 0, 0.95);
    const roiY = clamp(visTop / frame.h, 0, 0.95);
    const roiW = clamp((visRight - visLeft) / frame.w, 0.05, 1 - roiX);
    const roiH = clamp((visBottom - visTop) / frame.h, 0.05, 1 - roiY);
    const dev = this.canvas.deviceStageSize(stage, this.#dpr);
    return {
      gen: ++this.#videoGen,
      displayId: this.currentDisplay() ?? 0,
      targetW: dev.w,
      targetH: dev.h,
      roiX: view.zoom > 1.05 ? roiX : 0,
      roiY: view.zoom > 1.05 ? roiY : 0,
      roiW: view.zoom > 1.05 ? roiW : 1,
      roiH: view.zoom > 1.05 ? roiH : 1,
      maxBitrateKbps: this.#bitrateCeilingKbps(),
      maxFps: 60,
      // In tap mode the phone hides its virtual arrow, so ask Mac to draw the real system cursor.
      showCursor: !this.trackpad(),
    };
  }

  #isAllDisplaysView(): boolean {
    return this.currentDisplay() === null && this.displays().length >= 2;
  }

  #scheduleVideoStart(session: ScreenSession, opened: ScreenConnection, delayMs = 0): void {
    if (this.#videoStartTimer) clearTimeout(this.#videoStartTimer);
    this.#videoStartTimer = setTimeout(() => {
      this.#videoStartTimer = null;
      void this.#startVideoIfAvailable(session, opened);
    }, delayMs);
  }

  #beginRfbReveal(): void {
    this.#awaitingRfbReveal = true;
    if (this.#videoHideTimer) clearTimeout(this.#videoHideTimer);
    this.#videoHideTimer = setTimeout(() => {
      this.#videoHideTimer = null;
      this.#awaitingRfbReveal = false;
      this.canvas.setVideoVisible(false);
    }, 700);
  }

  #finishRfbReveal(): void {
    if (!this.#awaitingRfbReveal) return;
    this.#awaitingRfbReveal = false;
    if (this.#videoHideTimer) clearTimeout(this.#videoHideTimer);
    this.#videoHideTimer = null;
    if (!this.videoActive()) this.canvas.setVideoVisible(false);
  }

  #formatVideoHud(stats: VideoTelemetry): string {
    const codec = stats.codec.toUpperCase();
    const res = stats.width && stats.height ? `${stats.width}×${stats.height}` : "";
    const mbps = stats.bitrateKbps > 0 ? `${(stats.bitrateKbps / 1000).toFixed(1)}M` : "";
    const fps = stats.fps > 0 ? `${stats.fps}fps` : "";
    const latency = stats.rttMs > 0 ? `${stats.rttMs}ms` : `${stats.decodeMs}ms`;
    return [codec, res, fps, mbps, latency].filter(Boolean).join(" · ");
  }

  async #startVideoIfAvailable(session: ScreenSession, opened: ScreenConnection): Promise<void> {
    if (this.#video || this.#videoStarting || this.#session !== session || this.#gone) return;
    if (this.#isAllDisplaysView()) {
      this.videoReason.set("all_displays");
      this.hud.set("RFB · all-displays");
      return;
    }
    if (!opened.openVideo) {
      this.videoReason.set("no_video_offer");
      this.hud.set(this.usingCanvas() ? "RFB · no-video-offer" : null);
      return;
    }
    if (!this.canvas.mounted) {
      this.videoReason.set("no_canvas");
      this.hud.set(null);
      return;
    }
    if (!webCodecsAvailable()) {
      this.videoReason.set("no_webcodecs");
      this.hud.set("RFB · no-webcodecs");
      return;
    }
    this.#videoStarting = true;
    try {
      const transport = opened.detectTransport ? await opened.detectTransport() : opened.mode;
      if (this.#session !== session || this.#gone) return;
      this.transport.set(transport);
      const stage = this.stage();
      const frame = this.frame();
      const dev = this.canvas.deviceStageSize(stage.w && stage.h ? stage : { w: 1280, h: 720 }, this.#dpr);
      const codecs = await probeSupportedCodecs(dev.w, dev.h, this.#allowHevc);
      if (this.#session !== session || this.#gone) return;
      const channel = await opened.openVideo();
      if (!channel || this.#session !== session || this.#gone) {
        channel?.close();
        this.videoReason.set("open_video_failed");
        this.hud.set(this.usingCanvas() ? "RFB · open-video-failed" : null);
        return;
      }
      this.hud.set(`VIDEO · ${transport}`);
      const initialVp = stage.w && stage.h && frame ? this.#buildViewport(stage, frame) : undefined;
      const player = new VideoStreamPlayer(
        channel,
        this.canvas,
        {
          onVideoActive: (active, reason) => {
            if (this.#video !== player) return;
            this.videoActive.set(active);
            if (active) {
              this.#awaitingRfbReveal = false;
              if (this.#videoHideTimer) clearTimeout(this.#videoHideTimer);
              this.#videoHideTimer = null;
              this.videoReason.set(null);
              session.setVideoPaused(true);
            } else {
              if (reason) this.videoReason.set(reason);
              this.hud.set(reason ? `RFB · ${reason}` : "RFB");
              this.#beginRfbReveal();
              session.setVideoPaused(false);
            }
          },
          onCursorPos: (cursor) => {
            if (this.#video !== player || !cursor.visible || !cursor.onDisplay) return;
            if (!this.trackpad()) this.pointer.set({ x: cursor.x, y: cursor.y });
          },
          onTelemetry: (stats) => {
            if (this.#video !== player) return;
            this.hud.set(this.#formatVideoHud(stats));
          },
          onHevcFailed: () => {
            if (this.#video !== player) return;
            this.#video = null;
            this.#allowHevc = false;
            this.videoActive.set(false);
            this.videoReason.set("hevc_fallback_h264");
            this.hud.set("VIDEO · h264-retry");
            this.#scheduleVideoStart(session, opened, 350);
          },
          onClosed: () => {
            if (this.#video !== player) return;
            this.#video = null;
            this.videoActive.set(false);
            this.#beginRfbReveal();
            session.setVideoPaused(false);
          },
        },
        codecs,
        initialVp,
      );
      this.#video = player;
    } finally {
      this.#videoStarting = false;
    }
  }

  async start(): Promise<void> {
    this.teardown();
    const mine = ++this.#attempt;
    this.phase.set("connecting");
    this.step.set("loading");
    this.problem.set(null);
    this.refused.set(false);
    this.route.set(null);
    this.showTip(null);
    try {
      if (!this.#rememberedLoaded && this.options.remember) {
        this.#rememberedLoaded = true;
        this.#remembered = await this.options.remember.load();
        if (this.#remembered?.username) this.username.set(this.#remembered.username);
        if (mine !== this.#attempt) return;
      }
      this.step.set("linking");
      // On macOS, server-side scaling (`SetServerScaling` 0x08) replaces `display-hold` so smooth
      // mode never blurs the Mac's own physical screen and works across external displays too.
      const opened = await this.#connect(this.options.api);
      if (mine !== this.#attempt || this.#gone) {
        opened.channel.close();
        void this.options.api.screenStop(opened.sessionId).catch(() => {});
        if (mine === this.#attempt) throw new Error("screen_unmounted");
        return;
      }
      this.#connection = opened;
      this.route.set(opened.mode);
      this.#smoothAnswer = opened.smooth;
      const initialScale = this.options.host === "mac" && this.smooth() ? 0.5 : undefined;
      const session = new ScreenSession(
        opened.channel,
        (event) => this.#onEvent(session, event),
        loadDisplayChoice(),
        initialScale,
        this.canvas,
      );
      if (this.options.host !== "mac" && opened.mode === "direct") {
        session.setQuality(8);
      }
      this.#session = session;
      this.session.set(session);
      if (this.canvas.mounted) {
        this.usingCanvas.set(session.attachCanvas(this.canvas));
      }
      this.#awaitAnswer(session);
      this.#keepalive = setInterval(() => {
        const live = this.#connection;
        if (!live) return;
        this.options.api.screenStatus(live.sessionId).catch((error) => {
          if (this.#connection !== live) return;
          if (error instanceof ApiError && error.code === "screen_session_gone") {
            this.teardown();
            this.phase.set("ended");
          }
        });
      }, this.options.keepaliveMs ?? 15_000);
    } catch (error) {
      if (mine !== this.#attempt) return;
      this.teardown();
      this.problem.set(this.#explain(error));
      this.phase.set("failed");
    }
  }

  #onEvent(session: ScreenSession, event: ScreenEvent): void {
    if (this.#session !== session) return;
    switch (event.type) {
      case "credentials": {
        this.#clearAnswerTimer();
        const needsUsername = event.needs.includes("username");
        this.needsUsername.set(needsUsername);
        const kept = this.#remembered;
        // What a kept sign-in has is sent as it is, as noVNC does; the page asks only for what is missing.
        if (kept && kept.password !== undefined && (!needsUsername || kept.username)) {
          session.credentials(kept.username ?? "", kept.password);
          return;
        }
        this.phase.set("signin");
        return;
      }
      case "connected":
        this.#clearAnswerTimer();
        this.phase.set("live");
        this.#onSize(event.width, event.height);
        if (this.canvas.mounted) this.usingCanvas.set(session.attachCanvas(this.canvas));
        this.scheduleServerScale();
        if (this.#smoothAnswer !== undefined) this.showTip(this.#smoothText(this.#smoothAnswer));
        // In: whatever got it in is kept, unless the person said not to.
        if (this.#remembered && this.keepSignIn()) {
          void this.options.remember?.save({ ...this.#remembered, password: this.#remembered.password ?? "" });
        }
        if (this.#connection) {
          this.#watchTransfer(this.#connection);
          // Wait briefly for Apple's initial display layout (`displays` event with asking=false)
          // so CLIENT_HELLO captures the right displayId on frame 1 instead of restarting the stream.
          this.#scheduleVideoStart(session, this.#connection, event.awaitingLayout ? 600 : 0);
        }
        return;
      case "update":
        this.#finishRfbReveal();
        return;
      case "resized":
        this.#onSize(event.width, event.height);
        if (this.canvas.mounted) this.usingCanvas.set(session.attachCanvas(this.canvas));
        this.scheduleServerScale();
        return;
      case "surface":
        if (this.canvas.mounted) this.usingCanvas.set(session.attachCanvas(this.canvas));
        return;
      case "displays":
        this.displays.set(event.displays);
        this.currentDisplay.set(event.current);
        if (!event.asking && this.#connection) {
          if (this.#isAllDisplaysView()) {
            // Single-display ScreenCaptureKit stream does not cover the combined multi-display desktop.
            if (this.#video) {
              const v = this.#video;
              this.#video = null;
              v.close();
              this.videoActive.set(false);
              this.#beginRfbReveal();
              session.setVideoPaused(false);
            }
            this.videoReason.set("all_displays");
            this.hud.set("RFB");
          } else if (this.#video && this.videoActive()) {
            this.scheduleServerScale(undefined, true);
          } else if (!this.#video) {
            this.#scheduleVideoStart(session, this.#connection, 0);
          }
        }
        return;
      case "failed":
        if (event.securityFailure) {
          // A kept sign-in Screen Sharing no longer takes is forgotten, never retried.
          void this.options.remember?.forget();
          this.#remembered = null;
          this.password.set("");
          this.refused.set(true);
          this.problem.set(this.words.wrongPassword);
        }
        this.#finish();
        return;
      case "closed":
        this.#finish();
        return;
      default:
        return;
    }
  }

  /** The Mac ended it: the page goes back to asking when the account was refused, to "disconnected" otherwise. */
  #finish(): void {
    const signInFailed = this.refused();
    this.teardown();
    this.phase.set(signInFailed ? "signin" : "ended");
  }

  /**
   * The channel is up and the client is talking; Screen Sharing should ask for a password or show
   * the screen within seconds. One that says nothing is a dead end the page must not spin on.
   */
  #awaitAnswer(session: ScreenSession): void {
    this.step.set("answer");
    this.#clearAnswerTimer();
    this.#answerTimer = setTimeout(() => {
      if (this.#session !== session || this.phase() !== "connecting") return;
      this.#attempt++;
      this.teardown();
      this.problem.set(this.words.noAnswer);
      this.phase.set("failed");
    }, this.options.answerMs ?? 20_000);
  }

  #clearAnswerTimer(): void {
    if (this.#answerTimer) clearTimeout(this.#answerTimer);
    this.#answerTimer = null;
  }

  /** Samples the channel each second; shown while more than a trickle is arriving. */
  #watchTransfer(opened: ScreenConnection): void {
    if (this.#meter) clearInterval(this.#meter);
    let last = opened.channel.bytesIn ?? 0;
    this.#meter = setInterval(() => {
      const total = opened.channel.bytesIn ?? 0;
      const rate = total - last;
      last = total;
      this.transfer.set(rate > 16 * 1024 ? { total, rate } : null);
    }, 1000);
  }

  /** The picture's size, announced at the start and again when the Mac's resolution changes. */
  #onSize(width: number, height: number): void {
    if (!width || !height) return;
    const next = { w: width, h: height };
    const frame = this.frame();
    if (frame && (frame.w !== next.w || frame.h !== next.h)) {
      // A new size (smooth mode, or the Mac's own resolution changed): the pointer keeps its
      // place on the screen, and the view starts whole again.
      const pointer = this.pointer();
      if (pointer) this.pointer.set({ x: (pointer.x * next.w) / frame.w, y: (pointer.y * next.h) / frame.h });
      this.view.set(WHOLE);
    }
    this.frame.set(next);
  }

  /** How far the picture may be zoomed (twice actual size). */
  zoomLimit(pixelRatio: number): number {
    const frame = this.frame();
    return frame ? maxZoom(this.stage(), frame, pixelRatio) : 1;
  }

  /** Where the trackpad pointer is shown on the stage: always somewhere the page shows (see keepShown). */
  pointerShown(): Point | null {
    const frame = this.frame();
    const stage = this.stage();
    if (!this.trackpad() || !frame || !stage.w || !stage.h) return null;
    const view = this.view();
    const box = boxFor(stage, frame, view);
    const at = keepShown(stage, frame, view, this.pointer() ?? { x: frame.w / 2, y: frame.h / 2 }, POINTER_MARGIN);
    return { x: box.left + (at.x * box.width) / frame.w, y: box.top + (at.y * box.height) / frame.h };
  }

  /** The header's button: as sharp as it gets, around the middle; or back to the whole screen. */
  toggleZoom(pixelRatio: number): void {
    const frame = this.frame();
    if (!frame) return;
    const stage = this.stage();
    if (this.view().zoom > 1.01) {
      this.view.set(WHOLE);
      return;
    }
    // A screen small enough to be sharp already still gets closer. Around the trackpad pointer, when there is one.
    const sharp = Math.max(actualZoom(stage, frame, pixelRatio), 2);
    this.view.set(
      zoomAround(stage, frame, this.view(), this.pointerShown() ?? { x: stage.w / 2, y: stage.h / 2 }, sharp, this.zoomLimit(pixelRatio)),
    );
  }

  /** Where a touch on the stage lands on the Mac's screen, in the Mac's pixels (null with no picture). */
  toFrame(at: Point): Point | null {
    const frame = this.frame();
    const stage = this.stage();
    if (!frame || !stage.w || !stage.h) return null;
    const box = boxFor(stage, frame, this.view());
    if (!box.width || !box.height) return null;
    return {
      x: clamp(((at.x - box.left) / box.width) * frame.w, 0, frame.w - 1),
      y: clamp(((at.y - box.top) / box.height) * frame.h, 0, frame.h - 1),
    };
  }

  toggleTrackpad(): void {
    for (const reset of this.resetters) reset();
    this.trackpad.set(!this.trackpad());
    saveTrackpadMode(this.trackpad());
    this.showTip(this.trackpad() ? this.words.trackpadHint : null);
    if (this.phase() === "live" && this.videoActive()) this.scheduleServerScale(undefined, true);
  }

  showTip(text: string | null): void {
    if (this.#tipTimer) clearTimeout(this.#tipTimer);
    this.tip.set(text);
    this.#tipTimer = text
      ? setTimeout(() => {
          this.tip.set(null);
          this.#tipTimer = null;
        }, 6000)
      : null;
  }

  /** Toggles server-side scaling cap in place on macOS (no reconnect, no Mac display blur). */
  toggleSmooth(): void {
    this.smooth.set(!this.smooth());
    saveScreenFlag("smooth", this.smooth());
    if (this.phase() === "live") this.scheduleServerScale();
  }

  /** The picker's row: kept on this phone for the next connection, and asked of the Mac now. */
  chooseDisplay(choice: DisplayChoice): void {
    this.displayMenu.set(false);
    saveDisplayChoice(choice);
    this.#session?.selectDisplay(choice);
  }

  #smoothText(answer: SmoothResult | null): string {
    const words = this.words;
    if (!answer) return words.smoothUnsupported;
    if (answer.applied) return words.smoothApplied(`${answer.width}×${answer.height}`);
    return answer.reason === "already_low" ? words.smoothAlreadyLow : words.smoothFailed;
  }

  /** The form's submit: to the Mac as the answer it asked for, or a fresh connection after a refusal. */
  signIn(): void {
    const credentials = { ...(this.needsUsername() ? { username: this.username() } : {}), password: this.password() };
    this.#remembered = credentials;
    if (!this.keepSignIn()) void this.options.remember?.forget();
    const session = this.#session;
    if (session && !this.refused()) {
      this.phase.set("connecting");
      this.#awaitAnswer(session);
      session.credentials(credentials.username ?? "", credentials.password);
      return;
    }
    void this.start();
  }

  /** The header's Disconnect. */
  disconnect(): void {
    this.#attempt++;
    this.teardown();
    this.phase.set("ended");
  }

  /** The app left the screen: a connection under way is let go, and comes back with it. */
  setBackground(background: boolean): void {
    const phase = this.phase();
    if (background) {
      if (phase === "live" || phase === "connecting" || phase === "signin") {
        this.#attempt++;
        this.teardown();
        this.phase.set("paused");
      }
    } else if (phase === "paused") {
      void this.start();
    }
  }

  takeArmed(): Modifier[] {
    const held = this.armed();
    this.armed.set([]);
    return held;
  }

  toggleModifier(id: Modifier): void {
    this.armed.set(this.armed().includes(id) ? this.armed().filter((m) => m !== id) : [...this.armed(), id]);
  }

  send(keysym: number, down: boolean): void {
    this.#session?.key(keysym, down);
  }

  ctrlAltDel(): void {
    this.#session?.ctrlAltDel();
  }
}
