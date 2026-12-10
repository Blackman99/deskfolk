/**
 * Optional native Rust VT100/ANSI emulator (`libdeskfolk_vt_shm`) loaded via `bun:ffi`.
 *
 * When present, replaces `@xterm/headless` inside the Bun daemon (removing its JS cell grids from
 * JSC's heap) and publishes the parsed terminal grid directly into a lock-free seqlock shared
 * memory file so desktop NSH panes can render straight from shared pages without a second parser
 * or localhost WebSocket byte duplication.
 *
 * When absent (tests without a compiled cdylib, unsupported platforms, or `REAL_BOT_VT_LIB=none`),
 * `loadNativeVt()` returns `null` and `TerminalScreen` falls back seamlessly to `@xterm/headless`.
 */
import { dlopen, FFIType, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ScreenColors } from "./terminal-screen";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type VtSymbols = {
  vt_create: (rows: number, cols: number, scrollback: number, shmPathPtr: Pointer | null, shmPathLen: number) => Pointer | null;
  vt_destroy: (handle: Pointer) => void;
  vt_feed: (handle: Pointer, data: Pointer | null, len: number, quiet: number, streamOffset: bigint) => void;
  vt_take_replies: (handle: Pointer, outLen: Pointer) => Pointer | null;
  vt_resize: (handle: Pointer, rows: number, cols: number) => void;
  vt_clear: (handle: Pointer) => void;
  vt_set_colors: (handle: Pointer, data: Pointer, len: number) => void;
  vt_serialize: (handle: Pointer, maxScrollback: number, maxBytes: number, outLen: Pointer) => Pointer | null;
  vt_rows: (handle: Pointer) => number;
  vt_cols: (handle: Pointer) => number;
  vt_free_buf: (buf: Pointer, len: number) => void;
};

let cachedSymbols: VtSymbols | null | undefined;

function libFilename(): string {
  if (process.platform === "darwin") return "libdeskfolk_vt_shm.dylib";
  if (process.platform === "win32") return "deskfolk_vt_shm.dll";
  return "libdeskfolk_vt_shm.so";
}

function candidatePaths(): string[] {
  const override = process.env.REAL_BOT_VT_LIB?.trim();
  if (override === "none" || override === "0" || override === "false") return [];
  if (override) return [override];
  const file = libFilename();
  const execDir = dirname(process.execPath);
  return [
    join(execDir, file),
    join(execDir, "lib", file),
    join(import.meta.dir, "..", "..", "desktop-nsh", "target", "release", file),
    join(import.meta.dir, "..", "..", "desktop-nsh", "target", "debug", file),
  ];
}

export function loadNativeVt(): VtSymbols | null {
  if (cachedSymbols) return cachedSymbols;
  const override = process.env.REAL_BOT_VT_LIB?.trim();
  if (override === "none" || override === "0" || override === "false") {
    cachedSymbols = null;
    return null;
  }
  if (cachedSymbols === null) return null;
  for (const candidate of candidatePaths()) {
    if (!existsSync(candidate)) continue;
    try {
      const lib = dlopen(candidate, {
        vt_create: {
          args: [FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64],
          returns: FFIType.ptr,
        },
        vt_destroy: { args: [FFIType.ptr], returns: FFIType.void },
        vt_feed: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.u8, FFIType.u64],
          returns: FFIType.void,
        },
        vt_take_replies: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
        vt_resize: { args: [FFIType.ptr, FFIType.u32, FFIType.u32], returns: FFIType.void },
        vt_clear: { args: [FFIType.ptr], returns: FFIType.void },
        vt_set_colors: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.void },
        vt_serialize: {
          args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr],
          returns: FFIType.ptr,
        },
        vt_rows: { args: [FFIType.ptr], returns: FFIType.u32 },
        vt_cols: { args: [FFIType.ptr], returns: FFIType.u32 },
        vt_free_buf: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.void },
      });
      cachedSymbols = lib.symbols as unknown as VtSymbols;
      return cachedSymbols;
    } catch {
      // Try next candidate or fall back cleanly to @xterm/headless.
    }
  }
  return null;
}

export class NativeVtScreen {
  private handle: Pointer | null;
  private readonly outLen = new BigUint64Array(1);
  readonly shmPath: string | null;

  constructor(
    private readonly lib: VtSymbols,
    rows: number,
    cols: number,
    scrollback: number,
    shmPath: string | null,
  ) {
    let pathBytes: Uint8Array | null = null;
    if (shmPath) pathBytes = encoder.encode(shmPath);
    const h = lib.vt_create(
      rows,
      cols,
      scrollback,
      pathBytes && pathBytes.length > 0 ? ptr(pathBytes) : null,
      pathBytes?.length ?? 0,
    );
    if (!h) throw new Error("vt_create returned null");
    this.handle = h;
    this.shmPath = shmPath && existsSync(shmPath) ? shmPath : null;
  }

  get rows(): number {
    return this.handle ? this.lib.vt_rows(this.handle) : 0;
  }

  get cols(): number {
    return this.handle ? this.lib.vt_cols(this.handle) : 0;
  }

  feed(bytes: Uint8Array, quiet: boolean, streamOffset: number): string[] {
    if (!this.handle || !bytes.length) return [];
    this.lib.vt_feed(this.handle, ptr(bytes), bytes.length, quiet ? 1 : 0, BigInt(Math.max(0, streamOffset)));
    if (quiet) return [];
    return this.takeReplies();
  }

  resize(rows: number, cols: number): void {
    if (!this.handle) return;
    this.lib.vt_resize(this.handle, rows, cols);
  }

  clear(): void {
    if (!this.handle) return;
    this.lib.vt_clear(this.handle);
  }

  setColors(colors: ScreenColors): void {
    if (!this.handle) return;
    const lines = [
      colors.foreground ?? "",
      colors.background ?? "",
      colors.cursor ?? "",
      ...Array.from({ length: 16 }, (_, i) => colors.palette?.[i] ?? ""),
    ];
    const encoded = encoder.encode(lines.join("\n"));
    this.lib.vt_set_colors(this.handle, ptr(encoded), encoded.length);
  }

  serialize(maxScrollback: number, maxBytes: number): string {
    if (!this.handle) return "";
    this.outLen[0] = 0n;
    const buf = this.lib.vt_serialize(this.handle, maxScrollback, maxBytes, ptr(this.outLen));
    const len = Number(this.outLen[0]);
    if (!buf || len === 0) return "";
    try {
      const view = new Uint8Array(toArrayBuffer(buf, 0, len));
      return decoder.decode(view);
    } finally {
      this.lib.vt_free_buf(buf, len);
    }
  }

  dispose(): void {
    if (!this.handle) return;
    const h = this.handle;
    this.handle = null;
    this.lib.vt_destroy(h);
  }

  private takeReplies(): string[] {
    if (!this.handle) return [];
    this.outLen[0] = 0n;
    const buf = this.lib.vt_take_replies(this.handle, ptr(this.outLen));
    const len = Number(this.outLen[0]);
    if (!buf || len === 0) return [];
    try {
      const view = new Uint8Array(toArrayBuffer(buf, 0, len));
      const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
      const out: string[] = [];
      let pos = 0;
      while (pos + 4 <= len) {
        const size = dv.getUint32(pos, true);
        pos += 4;
        if (pos + size > len) break;
        out.push(decoder.decode(view.subarray(pos, pos + size)));
        pos += size;
      }
      return out;
    } finally {
      this.lib.vt_free_buf(buf, len);
    }
  }
}

export function createNativeVtScreen(
  rows: number,
  cols: number,
  scrollback: number,
  shmPath: string | null,
): NativeVtScreen | null {
  const lib = loadNativeVt();
  if (!lib) return null;
  try {
    return new NativeVtScreen(lib, rows, cols, scrollback, shmPath);
  } catch {
    return null;
  }
}
