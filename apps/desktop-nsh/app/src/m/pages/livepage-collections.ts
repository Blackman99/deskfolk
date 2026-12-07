/**
 * Pure helpers for the three collection blocks (ADR 0120, addendum 2): a board's columns, a
 * calendar's month grid and a tree's forest. No UI, no store: rows in, plain shapes out.
 */
import type { LivePageRow, LivePageScalar } from "@real-bot/protocol";
import { rowKeyOf } from "./livepage-query.ts";

const two = (n: number) => String(n).padStart(2, "0");

function textOf(value: LivePageScalar | undefined): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

// ---------------------------------------------------------------------------------------- board

export type BoardColumn = {
  /** The column value as rows carry it; "" for the Other column. */
  name: string;
  /** True for the column of rows with no value (named "Other" / "未分组" by the view). */
  other: boolean;
  rows: LivePageRow[];
  count: number;
};

/**
 * Columns in the order the node names them, then any other values in order of appearance; rows
 * with an empty value go to a final "other" column that exists only when it has rows. Named
 * columns always show, empty ones too.
 */
export function boardColumns(rows: readonly LivePageRow[], columnField: string, order: readonly string[] = []): BoardColumn[] {
  const byName = new Map<string, LivePageRow[]>();
  for (const name of order) {
    const n = name.trim();
    if (n && !byName.has(n)) byName.set(n, []);
  }
  const other: LivePageRow[] = [];
  for (const row of rows) {
    const name = textOf(row[columnField]);
    if (!name) {
      other.push(row);
      continue;
    }
    const list = byName.get(name);
    if (list) list.push(row);
    else byName.set(name, [row]);
  }
  const out: BoardColumn[] = [...byName].map(([name, list]) => ({ name, other: false, rows: list, count: list.length }));
  if (other.length > 0) out.push({ name: "", other: true, rows: other, count: other.length });
  return out;
}

// ------------------------------------------------------------------------------------ calendar

/** A day as `YYYY-MM-DD`. */
export type IsoDay = string;
/** A month as `YYYY-MM`. */
export type IsoMonth = string;

export type CalendarCell = { iso: IsoDay; day: number; inMonth: boolean };

/**
 * A row's day: `YYYY-MM-DD` as written (no zone to shift), anything with a time in local time.
 * Null when there is nothing readable.
 */
export function rowDay(value: LivePageScalar | undefined): IsoDay | null {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (bare) {
      const d = new Date(Date.UTC(+bare[1]!, +bare[2]! - 1, +bare[3]!));
      return d.getUTCMonth() === +bare[2]! - 1 && d.getUTCDate() === +bare[3]! ? s : null;
    }
    if (!/^\d{4}-\d{2}-\d{2}[T ]/.test(s)) return null;
    return localDay(new Date(s));
  }
  return Number.isFinite(value) ? localDay(new Date(value)) : null;
}

function localDay(d: Date): IsoDay | null {
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Today as `YYYY-MM-DD` in local time. */
export function todayIso(now: Date = new Date()): IsoDay {
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function monthOf(day: IsoDay): IsoMonth {
  return day.slice(0, 7);
}

function parseMonth(month: IsoMonth): { y: number; m: number } {
  const hit = /^(\d{4})-(\d{2})$/.exec(month);
  return hit ? { y: +hit[1]!, m: +hit[2]! - 1 } : { y: 1970, m: 0 };
}

/** The month `delta` months from `month`. */
export function stepMonth(month: IsoMonth, delta: number): IsoMonth {
  const { y, m } = parseMonth(month);
  const t = y * 12 + m + delta;
  return `${String(Math.floor(t / 12)).padStart(4, "0")}-${two((((t % 12) + 12) % 12) + 1)}`;
}

/** Six weeks of seven days, weeks starting on Monday, covering `month`. */
export function monthGrid(month: IsoMonth): CalendarCell[] {
  const { y, m } = parseMonth(month);
  const first = Date.UTC(y, m, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday = 0
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(first + (i - lead) * 86_400_000);
    cells.push({
      iso: `${String(d.getUTCFullYear()).padStart(4, "0")}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`,
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() === m && d.getUTCFullYear() === y,
    });
  }
  return cells;
}

/** Rows grouped by their day, in row order within a day; rows with no readable date are left out. */
export function rowsByDay(rows: readonly LivePageRow[], dateField: string): Map<IsoDay, LivePageRow[]> {
  const out = new Map<IsoDay, LivePageRow[]>();
  for (const row of rows) {
    const day = rowDay(row[dateField]);
    if (!day) continue;
    const list = out.get(day);
    if (list) list.push(row);
    else out.set(day, [row]);
  }
  return out;
}

function dayNumber(day: IsoDay): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86_400_000;
}

/** The month to open on: that of the dated row nearest to today (ties: the earlier), else today's. */
export function defaultMonth(rows: readonly LivePageRow[], dateField: string, today: IsoDay = todayIso()): IsoMonth {
  const t = dayNumber(today);
  let best: IsoDay | null = null;
  let bestGap = Infinity;
  for (const day of rowsByDay(rows, dateField).keys()) {
    const gap = Math.abs(dayNumber(day) - t);
    if (gap < bestGap || (gap === bestGap && best !== null && day < best)) {
      best = day;
      bestGap = gap;
    }
  }
  return monthOf(best ?? today);
}

/** The month's days that have rows, in date order, for an agenda list. */
export function agendaOf(byDay: ReadonlyMap<IsoDay, LivePageRow[]>, month: IsoMonth): { iso: IsoDay; rows: LivePageRow[] }[] {
  return [...byDay]
    .filter(([iso]) => monthOf(iso) === month)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([iso, rows]) => ({ iso, rows }));
}

/** Monday = 0 … Sunday = 6, for the weekday header and a day's label. */
export function weekdayOf(day: IsoDay): number {
  return (((dayNumber(day) + 3) % 7) + 7) % 7;
}

// ----------------------------------------------------------------------------------------- tree

export type TreeNodeInfo = {
  key: string;
  row: LivePageRow;
  children: TreeNodeInfo[];
};

export type TreeFlatRow = {
  key: string;
  row: LivePageRow;
  depth: number;
  hasChildren: boolean;
  open: boolean;
};

/**
 * A forest from each row's parent key. A row with no parent, or whose parent key matches no row,
 * sits at the top; a row whose parent chain loops back to itself is cut loose to the top at the
 * point the loop closes. Children keep row order. A repeated key keeps its first row.
 */
export function buildTree(rows: readonly LivePageRow[], parentField: string, keyField = "id"): TreeNodeInfo[] {
  const nodes = new Map<string, TreeNodeInfo>();
  const order: TreeNodeInfo[] = [];
  for (const row of rows) {
    const key = rowKeyOf(row, keyField);
    if (nodes.has(key)) continue;
    const node: TreeNodeInfo = { key, row, children: [] };
    nodes.set(key, node);
    order.push(node);
  }
  const parentOf = new Map<string, string>();
  for (const node of order) {
    const p = textOf(node.row[parentField]);
    if (p && p !== node.key && nodes.has(p)) parentOf.set(node.key, p);
  }
  // Break cycles: walk each node's chain; a node reached twice in one walk closes a loop.
  const settled = new Set<string>();
  for (const node of order) {
    const walk = new Set<string>();
    let cur: string | undefined = node.key;
    while (cur !== undefined && !settled.has(cur)) {
      if (walk.has(cur)) {
        parentOf.delete(cur);
        break;
      }
      walk.add(cur);
      cur = parentOf.get(cur);
    }
    for (const k of walk) settled.add(k);
  }
  const roots: TreeNodeInfo[] = [];
  for (const node of order) {
    const p = parentOf.get(node.key);
    if (p) nodes.get(p)!.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/** Keys of nodes that are open by default: the top level. */
export function defaultOpenKeys(forest: readonly TreeNodeInfo[]): string[] {
  return forest.filter((n) => n.children.length > 0).map((n) => n.key);
}

/** The rows to draw: depth-first, a node's children only when its key is in `open`. */
export function flattenTree(forest: readonly TreeNodeInfo[], open: ReadonlySet<string>): TreeFlatRow[] {
  const out: TreeFlatRow[] = [];
  const visit = (node: TreeNodeInfo, depth: number) => {
    const isOpen = open.has(node.key);
    out.push({ key: node.key, row: node.row, depth, hasChildren: node.children.length > 0, open: isOpen });
    if (isOpen) for (const c of node.children) visit(c, depth + 1);
  };
  for (const root of forest) visit(root, 0);
  return out;
}
