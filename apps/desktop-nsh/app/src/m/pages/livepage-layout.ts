/**
 * How a live page fits the room it has (ADR 0120, addendum 2). Pure arithmetic shared by the
 * renderer and its width-matrix spec: every block decides from its own width (worked out from the
 * page down: a row's share, a split's side, a section's inside), not from the whole pane's.
 *
 * - grid: the declared columns are a ceiling; the real count is what fits at the cell minimum.
 * - row: wraps into balanced lines instead of stacking everything below one width.
 * - table: folds its least important columns away one by one; becomes cards only when fewer than
 *   three columns (or fewer than it has) would be left.
 * - page: "fill" when its body is one table, list or split (that body takes the window's height
 *   and the page does not scroll for it), "document" otherwise (the page scrolls; a long table gets
 *   a height that follows the window).
 */
import type { LivePageCellKind, LivePageNode, LivePageTableColumn } from "@real-bot/protocol";

/** Spacing the renderer draws with; the arithmetic below must match it. */
export const LP_SPACE = {
  /** Between blocks (`gap-3`). */
  gap: 12,
  /** Around the page (`p-4`), each side. */
  pagePad: 16,
  /** Inside a section, each side (`p-3`), plus its 1px border. */
  sectionInset: 13,
  /** A table row's padding, each side (`px-3`). */
  rowPad: 12,
  /** Between a table row's cells (`gap-2`). */
  cellGap: 8,
  /** A row's checkbox column when many rows can be picked. */
  checkbox: 32,
} as const;

/** The widest a document-style page's blocks run, centred beyond it. */
export const DOCUMENT_MAX_WIDTH = 1120;
/** Below this a section drops its frame and inner padding: every point goes to content. */
export const TIGHT_WIDTH = 320;
/** A split shows list and detail side by side from this width of its own. */
export const SPLIT_SIDE_BY_SIDE = 720;
/** The narrowest a split's detail may be beside its list. */
export const SPLIT_DETAIL_MIN = 260;
/** Up to this many list items, a table or list grows to its natural height inside the page. */
export const NATURAL_ROWS_MAX = 20;
/** A long table or list is never shorter than this. */
export const LIST_MIN_HEIGHT = 320;

/** The narrowest a block may be before its row wraps: a metric, or anything else. */
export const ROW_ITEM_MIN = { metric: 150, other: 240 } as const;
/** The narrowest a grid cell may be. */
export const GRID_CELL_MIN = 200;

/** A cell's narrowest legible width by kind; the first column (the row's name) is never narrower than `first`. */
export const CELL_MIN: Record<LivePageCellKind, number> & { first: number } = {
  first: 160,
  text: 120,
  number: 72,
  duration: 72,
  date: 92,
  datetime: 132,
  badge: 84,
  path: 140,
  url: 140,
  code: 112,
  check: 48,
  percent: 64,
  progress: 96,
  tags: 120,
  avatar: 112,
  relative_time: 88,
  currency: 96,
  bytes: 72,
};

/** How many items of at least `min` fit side by side in `width`, between 1 and `max`. */
export function fitCount(width: number, min: number, max: number, gap: number = LP_SPACE.gap): number {
  if (max <= 1 || width <= 0) return 1;
  const fit = Math.floor((width + gap) / (min + gap));
  return Math.max(1, Math.min(max, fit));
}

/** Split `items` into lines of `per` (the last may be shorter). */
export function chunk<T>(items: readonly T[], per: number): T[][] {
  const size = Math.max(1, Math.floor(per));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Each item's width when `per` share a line of `width`. */
export function shareWidth(width: number, per: number, gap: number = LP_SPACE.gap): number {
  const n = Math.max(1, per);
  return Math.max(0, (width - gap * (n - 1)) / n);
}

/** Lines as even as they can be: 6 metrics that fit 5 to a line go 3 + 3, not 5 + 1. */
export function balancedPerLine(count: number, maxPerLine: number): number {
  if (count <= 0) return 1;
  const max = Math.max(1, Math.min(count, maxPerLine));
  const lines = Math.ceil(count / max);
  return Math.ceil(count / lines);
}

/** A grid's real column count: its declared columns as a ceiling, fewer when cells would be too narrow. */
export function gridColumns(width: number, declared: number): number {
  return fitCount(width, GRID_CELL_MIN, declared);
}

/** How many of a row's children share a line at `width` (balanced). */
export function rowPerLine(width: number, children: readonly Pick<LivePageNode, "type">[]): number {
  if (children.length <= 1) return 1;
  const min = children.every((c) => c.type === "metric") ? ROW_ITEM_MIN.metric : ROW_ITEM_MIN.other;
  return balancedPerLine(children.length, fitCount(width, min, children.length));
}

/** The width inside a section's frame; a tight section has no frame. */
export function sectionInnerWidth(width: number): number {
  return width < TIGHT_WIDTH ? width : Math.max(0, width - 2 * LP_SPACE.sectionInset);
}

/** The widest a split's detail grows, however it is dragged: past it, lines get too long to read. */
export const SPLIT_DETAIL_MAX = 560;
/** The narrowest the list beside a detail may be dragged to. */
export const SPLIT_LIST_MIN = 320;

/**
 * A split's two sides, or (narrow) the list alone with the detail as its own page. `detail` is the
 * width the reader dragged the detail to (none: 40% of the room), kept between the detail's
 * minimum and maximum and so the list keeps its own minimum.
 */
export function splitWidths(width: number, detail?: number | null): { sideBySide: boolean; list: number; detail: number } {
  const room = width - LP_SPACE.gap;
  const wanted = detail ?? room * 0.4;
  const most = Math.min(SPLIT_DETAIL_MAX, room - SPLIT_LIST_MIN);
  const side = Math.max(SPLIT_DETAIL_MIN, Math.min(most, wanted));
  if (width >= SPLIT_SIDE_BY_SIDE && most >= SPLIT_DETAIL_MIN) {
    return { sideBySide: true, list: room - side, detail: side };
  }
  return { sideBySide: false, list: width, detail: width };
}

/**
 * The page's block width inside the pane, padding off. Only a fill page whose body holds a table
 * runs the whole width (its columns use it); every other page is capped and centred — a list or a
 * few metrics stretched across a wide screen only spread apart.
 */
export function pageBlockWidth(paneWidth: number, arrangement: Pick<PageArrangement, "mode" | "wide">): number {
  const inner = Math.max(0, paneWidth - 2 * LP_SPACE.pagePad);
  return arrangement.mode === "fill" && arrangement.wide ? inner : Math.min(inner, DOCUMENT_MAX_WIDTH);
}

export function columnMinWidth(column: Pick<LivePageTableColumn, "as">, index: number): number {
  const kind = CELL_MIN[column.as ?? "text"];
  return index === 0 ? Math.max(CELL_MIN.first, kind) : kind;
}

export type TablePlan = {
  /** `cards` when too few columns would be left to read as a table. */
  mode: "table" | "cards";
  /** Column indexes drawn as columns, in declared order. */
  visible: number[];
  /** Column indexes folded under each row as `title: value`, in declared order. */
  folded: number[];
};

/**
 * Which columns a table can show at `width`. The first column always stays. Columns fold away
 * last-declared first, `priority: "low"` ones before any other. Fewer than three columns left (or
 * fewer than the table has, if it has under three) turns the table into cards.
 */
export function planTableColumns(
  width: number,
  columns: readonly Pick<LivePageTableColumn, "as" | "priority">[],
  opts: { selectMany?: boolean } = {},
): TablePlan {
  const all = columns.map((_, i) => i);
  if (columns.length === 0) return { mode: "table", visible: [], folded: [] };
  const room = width - 2 * LP_SPACE.rowPad - (opts.selectMany ? LP_SPACE.checkbox : 0);
  const need = (idx: readonly number[]) =>
    idx.reduce((sum, i) => sum + columnMinWidth(columns[i]!, i), 0) + LP_SPACE.cellGap * Math.max(0, idx.length - 1);

  // Fold order: low priority from the end, then the rest from the end; never the first column.
  const lowFirst = all.slice(1).reverse().filter((i) => columns[i]!.priority === "low");
  const rest = all.slice(1).reverse().filter((i) => columns[i]!.priority !== "low");
  const foldOrder = [...lowFirst, ...rest];

  let visible = all;
  for (const i of foldOrder) {
    if (need(visible) <= room) break;
    visible = visible.filter((v) => v !== i);
  }
  if (need(visible) > room && visible.length > 1) visible = [0];

  const folded = all.filter((i) => !visible.includes(i));
  const enough = Math.min(3, columns.length);
  return { mode: visible.length < enough ? "cards" : "table", visible, folded };
}

export type PageArrangement = {
  mode: "fill" | "document";
  /** In fill mode, the index of the root stack's child that takes the rest of the height (-1: the root itself). */
  main: number;
  /** A fill page whose body is a table (alone or as a split's list): it may use the pane's whole width. */
  wide: boolean;
};

/** The most a metric grows to beside others in a row or grid of metrics only. */
export const METRIC_MAX_WIDTH = 320;

const BODY_TYPES = new Set(["table", "list", "split"]);
const HEAVY_TYPES = new Set(["table", "list", "split", "tabs", "section"]);

function holdsHeavy(node: LivePageNode): boolean {
  if (HEAVY_TYPES.has(node.type)) return true;
  if ("children" in node) return node.children.some(holdsHeavy);
  return false;
}

/**
 * Fill when the page's body is one table, list or split: the root itself, or a root stack's last
 * child with nothing heavy (no other table, list, split, tabs or section) above it.
 */
export function pageArrangement(layout: LivePageNode): PageArrangement {
  const isTable = (body: LivePageNode) => body.type === "table" || (body.type === "split" && body.list.type === "table");
  if (BODY_TYPES.has(layout.type)) return { mode: "fill", main: -1, wide: isTable(layout) };
  if (layout.type === "stack" && layout.children.length > 0) {
    const last = layout.children.length - 1;
    const body = layout.children[last]!;
    if (BODY_TYPES.has(body.type) && !layout.children.slice(0, last).some(holdsHeavy)) {
      return { mode: "fill", main: last, wide: isTable(body) };
    }
  }
  return { mode: "document", main: -1, wide: false };
}

/**
 * A table's or list's height: null for its natural height (few items: it grows with the page),
 * else a fixed height its virtual list scrolls inside — the room left under the page's head for
 * the page's body (fill), or the window less a margin, so the whole table can be brought into
 * view and scrolled there (document).
 */
export function linkedHeight(opts: {
  items: number;
  viewport: number;
  /** The fill page's body: the room its head leaves, or null elsewhere. */
  fillRoom: number | null;
}): number | null {
  if (opts.items <= NATURAL_ROWS_MAX) return null;
  if (opts.fillRoom !== null) return Math.max(LIST_MIN_HEIGHT, Math.floor(opts.fillRoom));
  return Math.max(LIST_MIN_HEIGHT, Math.floor(opts.viewport - 96));
}

function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * Keys for the state a section (open or closed) and a tabs block (which tab) keep across the
 * Agent's rewrites: its `id`, else its title (a tabs block's tab titles) with the occurrence number
 * among blocks titled the same, never its position — a block moved up keeps its state.
 */
export function blockStateKeys(layout: LivePageNode): Map<LivePageNode, string> {
  const keys = new Map<LivePageNode, string>();
  const seen = new Map<string, number>();
  const visit = (node: LivePageNode) => {
    if (node.type === "section" || node.type === "tabs") {
      if (node.id) {
        keys.set(node, `id:${node.id}`);
      } else {
        const label = node.type === "section" ? node.title : node.tabs.map((t) => t.title).join("\u0000");
        const base = `${node.type}:${hashText(label)}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        keys.set(node, `${base}#${n}`);
      }
    }
    if ("children" in node) node.children.forEach(visit);
    if (node.type === "tabs") node.tabs.forEach((t) => visit(t.child));
    if (node.type === "split") visit(node.detail);
  };
  visit(layout);
  return keys;
}
