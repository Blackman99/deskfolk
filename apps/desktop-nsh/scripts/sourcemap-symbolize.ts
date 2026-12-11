/**
 * On-demand VLQ Source Map v3 symbolizer for non-lean dev runs (`dev.ts`).
 *
 * `publishDevBuild` moves `*.map` out of `build/app/` into `build/app-map/` so `deskfolk-nsh`
 * never loads multi-megabyte source maps into process memory. When a JS error or stack frame
 * mentioning `<file>.js:<line>:<col>` appears on `deskfolk-nsh`'s stderr, `dev.ts` calls
 * {@link createSymbolizer} to lazily read the matching map from disk, append the original
 * `src/...:line:col` location, and drop the parsed map after {@link CACHE_TTL_MS} idle.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_VAL = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_VAL[B64.charCodeAt(i)] = i;

type Segment = {
  genCol: number;
  srcIdx: number;
  origLine: number;
  origCol: number;
};

export type ParsedSourceMap = {
  sources: string[];
  /** Indexed by 0-based generated line number; segments sorted by `genCol`. */
  lines: Segment[][];
};

export type OriginalLocation = {
  source: string;
  /** 1-based original line. */
  line: number;
  /** 1-based original column. */
  column: number;
};

/** Parses a standard Source Map v3 JSON string into a fast per-line lookup table. */
export function parseSourceMap(raw: string): ParsedSourceMap | null {
  let json: { sources?: unknown; mappings?: unknown };
  try {
    json = JSON.parse(raw) as { sources?: unknown; mappings?: unknown };
  } catch {
    return null;
  }
  if (!Array.isArray(json.sources) || typeof json.mappings !== "string") return null;
  const sources = json.sources.map((s) => String(s));
  const mappings = json.mappings;
  const lines: Segment[][] = [[]];

  let genCol = 0;
  let srcIdx = 0;
  let origLine = 0;
  let origCol = 0;
  let pos = 0;
  const len = mappings.length;

  const readVlq = (): number => {
    let result = 0;
    let shift = 0;
    while (pos < len) {
      const code = mappings.charCodeAt(pos++);
      const digit = code < 128 ? B64_VAL[code]! : -1;
      if (digit < 0) return 0;
      result += (digit & 31) << shift;
      shift += 5;
      if ((digit & 32) === 0) break;
    }
    return (result & 1) === 1 ? -(result >> 1) : result >> 1;
  };

  while (pos < len) {
    const ch = mappings.charCodeAt(pos);
    if (ch === 59 /* ; */) {
      pos++;
      lines.push([]);
      genCol = 0;
      continue;
    }
    if (ch === 44 /* , */) {
      pos++;
      continue;
    }
    genCol += readVlq();
    if (pos < len && mappings.charCodeAt(pos) !== 44 && mappings.charCodeAt(pos) !== 59) {
      srcIdx += readVlq();
      origLine += readVlq();
      origCol += readVlq();
      // Optional 5th field (name index): consume and discard.
      if (pos < len && mappings.charCodeAt(pos) !== 44 && mappings.charCodeAt(pos) !== 59) {
        readVlq();
      }
      lines[lines.length - 1]!.push({ genCol, srcIdx, origLine, origCol });
    }
  }
  return { sources, lines };
}

/** Resolves a 1-based `(line, column)` in generated JS to the nearest 1-based original location. */
export function resolvePosition(map: ParsedSourceMap, line: number, column: number): OriginalLocation | null {
  if (line < 1 || line > map.lines.length) return null;
  const row = map.lines[line - 1]!;
  if (row.length === 0) return null;
  const targetCol = Math.max(0, column - 1);
  let lo = 0;
  let hi = row.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (row[mid]!.genCol <= targetCol) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const seg = best >= 0 ? row[best]! : row[0]!;
  const source = map.sources[seg.srcIdx];
  if (!source) return null;
  return { source, line: seg.origLine + 1, column: seg.origCol + 1 };
}

const FRAME_RE = /\b([A-Za-z0-9_.-]+\.js):(\d+):(\d+)\b/g;
const CACHE_TTL_MS = 2_000;

/**
 * Creates a line symbolizer backed by `mapDir` (`build/app-map`). Parsed maps stay cached for at
 * most `ttlMs` after the last stack frame lookup and are then discarded completely.
 */
export function createSymbolizer(mapDir: string, ttlMs = CACHE_TTL_MS): {
  symbolizeLine(line: string): string;
  clear(): void;
} {
  const cache = new Map<string, ParsedSourceMap | null>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const scheduleClear = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      cache.clear();
    }, ttlMs);
    timer.unref?.();
  };

  const load = (jsFile: string): ParsedSourceMap | null => {
    if (cache.has(jsFile)) return cache.get(jsFile) ?? null;
    const mapPath = join(mapDir, `${jsFile}.map`);
    const parsed = existsSync(mapPath) ? parseSourceMap(readFileSync(mapPath, "utf8")) : null;
    cache.set(jsFile, parsed);
    scheduleClear();
    return parsed;
  };

  return {
    symbolizeLine(line: string): string {
      if (!line.includes(".js:")) return line;
      let matched = false;
      const rewritten = line.replace(FRAME_RE, (full, file: string, lineStr: string, colStr: string) => {
        const map = load(file);
        if (!map) return full;
        const orig = resolvePosition(map, Number(lineStr), Number(colStr));
        if (!orig) return full;
        matched = true;
        return `${full} [${orig.source}:${orig.line}:${orig.column}]`;
      });
      return matched ? rewritten : line;
    },
    clear(): void {
      if (timer) clearTimeout(timer);
      timer = null;
      cache.clear();
    },
  };
}
