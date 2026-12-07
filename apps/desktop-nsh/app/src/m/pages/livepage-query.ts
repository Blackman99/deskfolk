/**
 * Pure query pipeline for live page tables and lists: search, facet filtering, sorting,
 * grouping into flat virtual-list items, distinct option extraction, and cell formatting.
 */
import type {
  LivePageCellKind,
  LivePageFilterSpec,
  LivePageRow,
  LivePageScalar,
  LivePageSortSpec,
} from "@real-bot/protocol";
import { dayOf, numberOf } from "./livepage-forms.ts";

export type LivePageListItem =
  | { kind: "group"; key: string; label: string; count: number }
  | { kind: "row"; key: string; row: LivePageRow; index: number };

export function rowKeyOf(row: LivePageRow, keyField = "id"): string {
  const raw = row[keyField];
  return raw === null || raw === undefined ? "" : String(raw);
}

export function distinctFilterOptions(rows: readonly LivePageRow[], field: string): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const val = row[field];
    if (val === null || val === undefined) continue;
    const s = String(val).trim();
    if (s) seen.add(s);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

export function filterAndSortRows(opts: {
  rows: readonly LivePageRow[];
  searchFields?: readonly string[];
  query?: string;
  filterSpecs?: readonly LivePageFilterSpec[];
  activeFilters?: Readonly<Record<string, readonly string[]>>;
  /** Inclusive ranges by field: numbers compare as numbers, YYYY-MM-DD strings as days. A row with no value in the field is out. */
  ranges?: Readonly<Record<string, { from?: string | number; to?: string | number }>>;
  sort?: LivePageSortSpec | null;
}): LivePageRow[] {
  const needle = opts.query?.trim().toLowerCase() ?? "";
  const activeFilters = opts.activeFilters ?? {};
  const filterEntries = (opts.filterSpecs ?? [])
    .map((spec) => [spec.field, activeFilters[spec.field] ?? []] as const)
    .filter(([, selected]) => selected.length > 0);

  const toggles = new Set(
    (opts.filterSpecs ?? []).filter((spec) => spec.as === "toggle").map((spec) => spec.field),
  );
  const rangeEntries = Object.entries(opts.ranges ?? {}).filter(
    ([, r]) => r && ((r.from !== undefined && r.from !== "") || (r.to !== undefined && r.to !== "")),
  );
  const inBound = (val: LivePageScalar | undefined, bound: string | number | undefined, side: "from" | "to") => {
    if (bound === undefined || bound === "") return true;
    if (typeof bound === "number") {
      const n = numberOf(val);
      return n !== null && (side === "from" ? n >= bound : n <= bound);
    }
    const day = dayOf(val);
    return day !== null && (side === "from" ? day >= bound : day <= bound);
  };

  let result = opts.rows.filter((row) => {
    for (const [field, r] of rangeEntries) {
      if (!inBound(row[field], r.from, "from") || !inBound(row[field], r.to, "to")) return false;
    }
    for (const [field, selected] of filterEntries) {
      const val = row[field];
      if (toggles.has(field) && selected.includes("__on")) {
        if (!isTicked(val)) return false;
        continue;
      }
      const str = val === null || val === undefined ? "" : String(val).trim();
      if (!selected.includes(str)) return false;
    }
    if (needle) {
      const fields = opts.searchFields && opts.searchFields.length > 0 ? opts.searchFields : Object.keys(row);
      let matched = false;
      for (const field of fields) {
        const val = row[field];
        if (val !== null && val !== undefined && String(val).toLowerCase().includes(needle)) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  });

  if (opts.sort) {
    const { field, dir } = opts.sort;
    const factor = dir === "desc" ? -1 : 1;
    result = [...result].sort((a, b) => compareScalars(a[field], b[field]) * factor);
  }

  return result;
}

export function compareScalars(a: LivePageScalar | undefined, b: LivePageScalar | undefined): number {
  const aEmpty = a === undefined || a === null || a === "";
  const bEmpty = b === undefined || b === null || b === "";
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export function buildVirtualListItems(opts: {
  rows: readonly LivePageRow[];
  keyField?: string;
  groupBy?: string;
  ungroupedLabel: string;
}): LivePageListItem[] {
  const keyField = opts.keyField || "id";
  if (!opts.groupBy) {
    return opts.rows.map((row, index) => ({
      kind: "row",
      key: `r:${rowKeyOf(row, keyField) || index}`,
      row,
      index,
    }));
  }

  const groups = new Map<string, LivePageRow[]>();
  const order: string[] = [];
  for (const row of opts.rows) {
    const raw = row[opts.groupBy];
    const label = raw === null || raw === undefined || String(raw).trim() === "" ? opts.ungroupedLabel : String(raw).trim();
    let bucket = groups.get(label);
    if (!bucket) {
      bucket = [];
      groups.set(label, bucket);
      order.push(label);
    }
    bucket.push(row);
  }

  const out: LivePageListItem[] = [];
  let rowIndex = 0;
  for (const label of order) {
    const bucket = groups.get(label)!;
    out.push({ kind: "group", key: `g:${label}`, label, count: bucket.length });
    for (const row of bucket) {
      out.push({
        kind: "row",
        key: `r:${rowKeyOf(row, keyField) || rowIndex}`,
        row,
        index: rowIndex,
      });
      rowIndex += 1;
    }
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * A date or time cell's moment: an ISO string, or a number of seconds (or, past 1e11, milliseconds)
 * since 1970. Null when it is not one — the cell then shows the value as written.
 */
function momentOf(value: string | number): Date | null {
  if (typeof value === "number") {
    const ms = Math.abs(value) > 1e11 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = value.trim();
  // Only ISO-like text: Date's own parser takes looser forms differently per engine.
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) return null;
  const d = new Date(text.includes("T") || text.length === 10 ? text : text.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

export type CellFormatOptions = {
  /** A number's unit, after it; a currency's symbol or code, before it. */
  unit?: string;
  /** For relative times. */
  locale?: "zh" | "en";
  /** Now, for relative times (tests pin it). */
  now?: number;
};

/** True for the values a `check` cell reads as ticked. */
export function isTicked(value: LivePageScalar | undefined): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") return ["true", "yes", "y", "1", "✓", "是", "已完成", "done"].includes(value.trim().toLowerCase());
  return false;
}

/** A `tags` cell's tags: split on commas, 、, ; or |. */
export function tagsOf(value: LivePageScalar | undefined): string[] {
  if (value === null || value === undefined || value === "") return [];
  return String(value)
    .split(/[,，、;；|]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** A `progress` or `percent` cell's share, 0–1 (the value is a percentage, 0–100). */
export function shareOf(value: LivePageScalar | undefined): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : null;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(n: number): string {
  let v = Math.abs(n);
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  const shown = i === 0 ? String(Math.round(v)) : v >= 100 ? v.toFixed(0) : v.toFixed(1);
  return `${n < 0 ? "-" : ""}${shown} ${BYTE_UNITS[i]}`;
}

/** "3 分钟前" / "3 min ago", or "3 天后" / "in 3 days" for a time ahead. */
export function formatRelativeTime(ms: number, now: number, locale: "zh" | "en"): string {
  const diff = Math.round((now - ms) / 1000);
  const ahead = diff < 0;
  const s = Math.abs(diff);
  const [n, zhUnit, enUnit] =
    s < 45
      ? [0, "", ""]
      : s < 3600
        ? [Math.max(1, Math.round(s / 60)), "分钟", "min"]
        : s < 86_400
          ? [Math.round(s / 3600), "小时", "h"]
          : s < 30 * 86_400
            ? [Math.round(s / 86_400), "天", "d"]
            : s < 365 * 86_400
              ? [Math.round(s / (30 * 86_400)), "个月", "mo"]
              : [Math.round(s / (365 * 86_400)), "年", "y"];
  if (n === 0) return locale === "zh" ? "刚刚" : "just now";
  if (locale === "zh") return ahead ? `${n} ${zhUnit}后` : `${n} ${zhUnit}前`;
  return ahead ? `in ${n} ${enUnit}` : `${n} ${enUnit} ago`;
}

export function formatLivePageCell(
  value: LivePageScalar | undefined,
  kind: LivePageCellKind = "text",
  opts: CellFormatOptions = {},
): string {
  if (kind === "check") return isTicked(value) ? "✓" : "—";
  if (value === undefined || value === null) return "—";
  if (typeof value === "boolean") return value ? "✓" : "—";
  if ((kind === "date" || kind === "datetime") && value !== "") {
    // A bare date stays as written (no time zone to shift it); anything with a time reads in local time.
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
    const d = momentOf(value);
    if (d) {
      const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
      return kind === "date" ? day : `${day} ${two(d.getHours())}:${two(d.getMinutes())}`;
    }
  }
  if (kind === "relative_time" && value !== "") {
    const d = momentOf(value);
    if (d) return formatRelativeTime(d.getTime(), opts.now ?? Date.now(), opts.locale ?? "zh");
  }
  if (kind === "number" && typeof value === "number") {
    const text = value.toLocaleString();
    return opts.unit ? `${text} ${opts.unit}` : text;
  }
  if ((kind === "percent" || kind === "progress") && typeof value === "number") {
    return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
  }
  if (kind === "currency" && typeof value === "number") {
    const text = value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (!opts.unit) return text;
    return /^[A-Z]{3}$/.test(opts.unit) ? `${opts.unit} ${text}` : `${opts.unit}${text}`;
  }
  if (kind === "bytes" && typeof value === "number") return formatBytes(value);
  if (kind === "duration" && typeof value === "number") {
    const s = Math.max(0, Math.round(value));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const remS = s % 60;
    if (m < 60) return remS ? `${m}m ${remS}s` : `${m}m`;
    const h = Math.floor(m / 60);
    const remM = m % 60;
    return remM ? `${h}h ${remM}m` : `${h}h`;
  }
  return String(value);
}
