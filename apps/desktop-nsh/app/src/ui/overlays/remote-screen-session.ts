/**
 * One RFB session over a `ScreenChannel`: the transport half of the native client. The Rust side
 * (`Screens` in `deskfolk/native`, `app/native/src/rfb`) holds the protocol, the decoders and the
 * framebuffer; this owns the wire. Incoming bursts coalesce into one `Screens.feed` per microtask
 * batch, and changed pixels are drawn directly to a single `<canvas>` via `Screens.takeDirtyRgba`
 * in browsers (falling back to 256-pixel BMP tiles in headless `.ui` tests where there is no DOM).
 */
import { signal, untracked, type Signal } from "nsh";
import { Screens } from "deskfolk/native";
import type { ScreenChannel } from "../../m/remote/rfb-channel.ts";
import { choiceNumber, type DisplayChoice, type ScreenDisplay } from "../../m/overlays/screen-displays.ts";
import type { ScreenCanvas } from "./remote-screen-canvas.ts";

/** What the Rust client reports (`feed` and `credentials` return them as a JSON array). */
export type ScreenEvent =
  | { type: "credentials"; needs: string[] }
  | { type: "connected"; width: number; height: number; name: string; awaitingLayout?: boolean }
  | { type: "resized"; width: number; height: number }
  | { type: "surface"; width: number; height: number }
  /** A Mac's screens and the one being sent (`null`: all of them); `asking`: another was just asked for. */
  | { type: "displays"; current: number | null; displays: ScreenDisplay[]; asking: boolean; scale?: number }
  | { type: "bell" }
  | { type: "clipboard"; text: string }
  | { type: "failed"; reason: string; securityFailure?: boolean }
  | { type: "closed" }
  | { type: "update" };

/** A 256-pixel square of the picture, shown as an `Image` in tile-fallback mode. */
export type Tile = { key: string; x: number; y: number; w: number; h: number; uri: Signal<string> };

/** Live performance telemetry for the remote screen (Phase 0-A). */
export type ScreenMetrics = {
  feedMs: number;
  drawMs: number;
  dirtyBlocks: number;
  renderer: "canvas" | "tiles" | "video";
};

type RawTile = { x: number; y: number; w: number; h: number; uri: string };

let counter = 0;

/** How long the picture waits for the Mac to answer a switch of screen or scale before asking for the whole screen itself. */
const DISPLAY_ANSWER_MS = 3000;
/** How long we wait for Apple's initial display layout after handshake before falling back to a full update request. */
const INITIAL_LAYOUT_MS = 1500;
/** Per-frame dirty RGBA byte budget when drawing to `<canvas>` so huge updates never starve touch input. */
const CANVAS_DIRTY_BUDGET = 6 * 1024 * 1024;

export class ScreenSession {
  readonly id = `screen-${++counter}`;
  /** The tiles the picture is made of (used only in headless/tile-fallback mode). */
  readonly tiles = signal<Tile[]>([]);
  /** Live telemetry snapshot for diagnostics and Playwright checks. */
  readonly metrics = signal<ScreenMetrics>({ feedMs: 0, drawMs: 0, dirtyBlocks: 0, renderer: "tiles" });
  #byKey = new Map<string, Tile>();
  #canvas: ScreenCanvas | null = null;
  #canvasActive = false;
  #videoActive = false;
  #drawDue = false;
  #closed = false;
  #displayWait: ReturnType<typeof setTimeout> | null = null;
  #pendingIn: Uint8Array[] = [];
  #feedScheduled = false;

  constructor(
    private readonly channel: ScreenChannel,
    private readonly onEvent: (event: ScreenEvent) => void,
    /** Which of a Mac's screens to ask for once it lists them. */
    display: DisplayChoice = "main",
    /** Optional initial Apple server scaling factor (`0x08`). */
    initialScale?: number,
    /** Optional canvas renderer when running in a browser DOM. */
    canvas?: ScreenCanvas | null,
  ) {
    this.#canvas = canvas ?? null;
    Screens.open(this.id);
    Screens.seed(this.id, crypto.getRandomValues(new Uint8Array(32)));
    Screens.selectDisplay(this.id, choiceNumber(display));
    if (initialScale !== undefined && Number.isFinite(initialScale)) {
      Screens.setScale(this.id, initialScale);
    }
    channel.binaryType = "arraybuffer";
    channel.onmessage = (message) => this.#enqueue(new Uint8Array(message.data));
    channel.onclose = () => this.#end();
    channel.onerror = () => this.#end();
    // The Mac may have spoken already: nothing is lost, the channel holds it until a handler is attached.
    this.#flush();
  }

  /** Whether the session is actively painting onto a `<canvas>` rather than DOM tile `<Image>`s. */
  get canvasActive(): boolean {
    return this.#canvasActive;
  }

  /** Attaches or re-checks the `<canvas>` renderer once the stage DOM is present. */
  attachCanvas(canvas: ScreenCanvas | null): boolean {
    this.#canvas = canvas;
    if (!canvas || !canvas.mounted) {
      this.#canvasActive = false;
      return false;
    }
    const [sw, sh] = Screens.surfaceSize(this.id);
    if (sw && sh && !canvas.setSurfaceSize(sw, sh)) {
      this.#canvasActive = false;
      return false;
    }
    if (!this.#canvasActive) {
      this.#canvasActive = true;
      this.#byKey.clear();
      this.tiles.set([]);
      Screens.invalidate(this.id);
      this.#scheduleDraw();
    }
    return true;
  }

  /** The Mac's unscaled display size; 0 × 0 until connected. */
  size(): { w: number; h: number } {
    const [w, h] = Screens.size(this.id);
    return { w: w ?? 0, h: h ?? 0 };
  }

  /** The actual scaled framebuffer pixel size; 0 × 0 until connected. */
  surfaceSize(): { w: number; h: number } {
    const [w, h] = Screens.surfaceSize(this.id);
    return { w: w ?? 0, h: h ?? 0 };
  }

  credentials(username: string, password: string): void {
    if (this.#closed) return;
    this.#dispatch(Screens.credentials(this.id, username, password));
    this.#flush();
  }

  pointer(x: number, y: number, buttons: number): void {
    if (this.#closed) return;
    Screens.pointer(this.id, x, y, buttons);
    this.#flush();
  }

  key(keysym: number, down: boolean): void {
    if (this.#closed) return;
    Screens.key(this.id, keysym, down);
    this.#flush();
  }

  /** Another of the Mac's screens: the Mac's answering layout brings `resized` and `displays`. */
  selectDisplay(choice: DisplayChoice): void {
    if (this.#closed) return;
    if (Screens.selectDisplay(this.id, choiceNumber(choice))) this.#awaitDisplay(DISPLAY_ANSWER_MS);
    this.#flush();
  }

  /** Requests macOS Screen Sharing server-side scaling (`0x08`, `(0.25..=1.0]`). */
  setScale(scale: number): void {
    if (this.#closed) return;
    if (Screens.setScale(this.id, scale)) this.#awaitDisplay(DISPLAY_ANSWER_MS);
    this.#flush();
  }

  /** Adjusts Tight JPEG quality (`0..=9`) for Windows/Linux VNC servers. */
  setQuality(quality: number): void {
    if (this.#closed) return;
    Screens.setQuality(this.id, quality);
    this.#flush();
  }

  /** Silences RFB pixel updates while the hardware video stream drives the canvas, or resumes RFB. */
  setVideoPaused(paused: boolean): void {
    if (this.#closed) return;
    this.#videoActive = paused;
    Screens.setVideoPaused(this.id, paused);
    this.#flush();
    if (!paused) {
      Screens.invalidate(this.id);
      this.#scheduleDraw();
    }
  }

  #awaitDisplay(ms: number): void {
    if (this.#displayWait) clearTimeout(this.#displayWait);
    this.#displayWait = setTimeout(() => {
      this.#displayWait = null;
      if (this.#closed) return;
      Screens.requestUpdate(this.id, true);
      this.#flush();
    }, ms);
  }

  /** The clipboard text for the Mac. */
  cutText(text: string): void {
    if (this.#closed) return;
    Screens.cutText(this.id, text);
    this.#flush();
  }

  /** Ctrl, Alt and Delete as one press: what a Windows VNC server running as a service turns into the secure attention sequence. */
  ctrlAltDel(): void {
    for (const keysym of [0xffe3, 0xffe9, 0xffff]) this.key(keysym, true);
    for (const keysym of [0xffff, 0xffe9, 0xffe3]) this.key(keysym, false);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#pendingIn.length = 0;
    if (this.#displayWait) clearTimeout(this.#displayWait);
    this.#displayWait = null;
    channelQuiet(this.channel);
    Screens.close(this.id);
    this.#byKey.clear();
    this.tiles.set([]);
  }

  #enqueue(bytes: Uint8Array): void {
    if (this.#closed || bytes.length === 0) return;
    this.#pendingIn.push(bytes);
    if (this.#feedScheduled) return;
    this.#feedScheduled = true;
    queueMicrotask(() => this.#drainIncoming());
  }

  #drainIncoming(): void {
    this.#feedScheduled = false;
    if (this.#closed || this.#pendingIn.length === 0) return;
    const chunks = this.#pendingIn;
    this.#pendingIn = [];
    let batch: Uint8Array;
    if (chunks.length === 1) {
      batch = chunks[0]!;
    } else {
      const total = chunks.reduce((n, c) => n + c.length, 0);
      batch = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        batch.set(c, off);
        off += c.length;
      }
    }
    const t0 = performance.now();
    const eventsJson = Screens.feed(this.id, batch);
    const feedMs = performance.now() - t0;
    this.#dispatch(eventsJson);
    this.#flush();
    const prev = untracked(() => this.metrics());
    this.metrics.set({ ...prev, feedMs: Math.round(feedMs * 10) / 10 });
  }

  /** The channel ended: an empty feed tells the client, which answers `closed`, or `failed` before it was connected. */
  #end(): void {
    if (this.#closed) return;
    this.#drainIncoming();
    this.#dispatch(Screens.feed(this.id, new Uint8Array(0)));
    this.#flush();
  }

  #flush(): void {
    const out = Screens.takeOutgoing(this.id);
    if (out.length === 0) return;
    try {
      this.channel.send(out);
    } catch {
      // A channel that cannot send is closing; its close arrives on its own.
    }
  }

  #dispatch(json: string): void {
    let events: ScreenEvent[];
    try {
      events = JSON.parse(json) as ScreenEvent[];
    } catch {
      return;
    }
    for (const event of events) {
      if (this.#closed) return;
      if (event.type === "update") {
        this.#scheduleDraw();
        this.onEvent(event);
      } else if (event.type === "surface") {
        this.#syncSurface(event.width, event.height);
        this.#scheduleDraw();
        this.onEvent(event);
      } else if (event.type === "resized" || event.type === "connected") {
        this.#syncSurface(event.width, event.height);
        if (!this.#canvasActive) {
          this.#byKey.clear();
          this.tiles.set([]);
        }
        if (event.type === "connected" && event.awaitingLayout) {
          this.#awaitDisplay(INITIAL_LAYOUT_MS);
        }
        this.#scheduleDraw();
        this.onEvent(event);
      } else if (event.type === "displays") {
        if (this.#displayWait) clearTimeout(this.#displayWait);
        this.#displayWait = null;
        if (event.asking) this.#awaitDisplay(DISPLAY_ANSWER_MS);
        this.onEvent(event);
      } else this.onEvent(event);
    }
  }

  #syncSurface(w: number, h: number): void {
    if (!this.#canvas) return;
    const [sw, sh] = Screens.surfaceSize(this.id);
    const rw = sw || w;
    const rh = sh || h;
    if (this.#canvas.mounted && rw > 0 && rh > 0) {
      this.#canvasActive = this.#canvas.setSurfaceSize(rw, rh);
    }
  }

  #scheduleDraw(): void {
    if (this.#drawDue || this.#videoActive) return;
    this.#drawDue = true;
    setTimeout(() => {
      this.#drawDue = false;
      if (!this.#closed && !this.#videoActive) this.draw();
    }, 16);
  }

  /** Draws changed regions: directly to `<canvas>` when mounted, else updates the fallback tile grid. */
  draw(): void {
    if (this.#videoActive) return;
    const t0 = performance.now();
    if (this.#canvas && this.#canvas.mounted) {
      const [sw, sh] = Screens.surfaceSize(this.id);
      if (sw && sh && (this.#canvas.width !== sw || this.#canvas.height !== sh)) {
        this.#canvasActive = this.#canvas.setSurfaceSize(sw, sh);
      }
      if (this.#canvasActive) {
        const packed = Screens.takeDirtyRgba(this.id, CANVAS_DIRTY_BUDGET);
        if (packed.byteLength > 0) {
          const blocks = this.#canvas.drawDirtyRgba(packed);
          const drawMs = performance.now() - t0;
          const prev = untracked(() => this.metrics());
          this.metrics.set({ ...prev, drawMs: Math.round(drawMs * 10) / 10, dirtyBlocks: blocks, renderer: "canvas" });
          // Keep draining on the next frame until takeDirtyRgba returns 0 bytes. Checking
          // `packed.byteLength >= CANVAS_DIRTY_BUDGET` missed partial chunks because take_dirty_rgba
          // stops strictly before exceeding the budget, leaving 5K/Retina screens stuck on row 0.
          if (blocks > 0) this.#scheduleDraw();
        }
        return;
      }
    }

    let raw: RawTile[];
    try {
      raw = JSON.parse(Screens.dirtyTiles(this.id)) as RawTile[];
    } catch {
      return;
    }
    const added: Tile[] = [];
    for (const tile of raw) {
      const key = `${tile.x},${tile.y}`;
      const known = this.#byKey.get(key);
      if (known) {
        known.uri.set(tile.uri);
        continue;
      }
      const fresh: Tile = { key, x: tile.x, y: tile.y, w: tile.w, h: tile.h, uri: signal(tile.uri) };
      this.#byKey.set(key, fresh);
      added.push(fresh);
    }
    if (added.length) this.tiles.set([...untracked(() => this.tiles()), ...added]);
    if (raw.length) {
      const drawMs = performance.now() - t0;
      const prev = untracked(() => this.metrics());
      this.metrics.set({ ...prev, drawMs: Math.round(drawMs * 10) / 10, dirtyBlocks: raw.length, renderer: "tiles" });
    }
  }
}

function channelQuiet(channel: ScreenChannel): void {
  channel.onmessage = null;
  channel.onclose = null;
  channel.onerror = null;
  try {
    channel.close();
  } catch {
    // Already closed.
  }
}
