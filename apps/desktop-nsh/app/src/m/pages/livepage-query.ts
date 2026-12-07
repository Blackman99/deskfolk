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
  sort?: LivePageSortSpec | null;
}): LivePageRow[] {
  const needle = opts.query?.trim().toLowerCase() ?? "";
  const activeFilters = opts.activeFilters ?? {};
  const filterEntries = (opts.filterSpecs ?? [])
    .map((spec) => [spec.field, activeFilters[spec.field] ?? []] as const)
    .filter(([, selected]) => selected.length > 0);

  let result = opts.rows.filter((row) => {
    for (const [field, selected] of filterEntries) {
      const val = row[field];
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

export function formatLivePageCell(value: LivePageScalar | undefined, kind: LivePageCellKind = "text"): string {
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
  if (kind === "number" && typeof value === "number") {
    return value.toLocaleString();
  }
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
