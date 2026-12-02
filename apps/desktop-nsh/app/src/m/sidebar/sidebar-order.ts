/**
 * Custom manual ordering for sidebar sections:
 * - Bot list (`bots`: direct + group session IDs)
 * - Project directory groups (`projectDirs`: directory paths)
 * - Project sessions within each directory (`projectSessions[dir]`: session IDs)
 *
 * Once items are manually ordered, their order stays fixed regardless of new messages or activity;
 * newly created sessions and newly appearing directories sort ahead of previously ordered items.
 */
import { forgetStored, readStored, writeStored } from "../storage.ts";

export const SIDEBAR_ORDER_STORAGE_KEY = "real-bot-sidebar-order";

export type SidebarOrder = {
  bots: string[];
  projectDirs: string[];
  projectSessions: Record<string, string[]>;
};

export function emptySidebarOrder(): SidebarOrder {
  return { bots: [], projectDirs: [], projectSessions: {} };
}

function uniqueStrings(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function loadSidebarOrder(): SidebarOrder {
  const raw = readStored(SIDEBAR_ORDER_STORAGE_KEY);
  if (!raw) return emptySidebarOrder();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptySidebarOrder();
    const record = parsed as Record<string, unknown>;
    const bots = uniqueStrings(record.bots);
    const projectDirs = uniqueStrings(record.projectDirs);
    const projectSessions: Record<string, string[]> = {};
    if (record.projectSessions && typeof record.projectSessions === "object" && !Array.isArray(record.projectSessions)) {
      for (const [dir, list] of Object.entries(record.projectSessions as Record<string, unknown>)) {
        if (!dir) continue;
        const cleaned = uniqueStrings(list);
        if (cleaned.length > 0) projectSessions[dir] = cleaned;
      }
    }
    return { bots, projectDirs, projectSessions };
  } catch {
    return emptySidebarOrder();
  }
}

export function saveSidebarOrder(order: SidebarOrder): void {
  const hasProjects = Object.keys(order.projectSessions).length > 0;
  if (order.bots.length === 0 && order.projectDirs.length === 0 && !hasProjects) {
    forgetStored(SIDEBAR_ORDER_STORAGE_KEY);
    return;
  }
  writeStored(SIDEBAR_ORDER_STORAGE_KEY, JSON.stringify(order));
}

/**
 * Applies a saved manual key order to `items`.
 * - Empty `order`: preserves `items` in their default order.
 * - Non-empty `order`: keys absent from `order` (newly created items) come first in their default
 *   order, followed by ranked keys in their saved manual order.
 */
export function applyKeyOrder<T>(
  items: readonly T[],
  order: readonly string[] | undefined,
  keyOf: (item: T) => string,
): T[] {
  if (!order || order.length === 0 || items.length <= 1) return [...items];
  const rank = new Map<string, number>();
  for (let i = 0; i < order.length; i++) rank.set(order[i]!, i);
  const unranked: T[] = [];
  const ranked: { item: T; rank: number }[] = [];
  for (const item of items) {
    const r = rank.get(keyOf(item));
    if (r === undefined) unranked.push(item);
    else ranked.push({ item, rank: r });
  }
  if (ranked.length === 0) return [...items];
  ranked.sort((a, b) => a.rank - b.rank);
  return [...unranked, ...ranked.map((entry) => entry.item)];
}

/**
 * Moves `draggedKey` inside `keys` to drop gap `insertIndex` (`0..keys.length`, where `0` is before
 * the first key and `keys.length` is after the last). Returns `null` when the drop is a no-op.
 */
export function moveKey(keys: readonly string[], draggedKey: string, insertIndex: number): string[] | null {
  const from = keys.indexOf(draggedKey);
  if (from < 0) return null;
  const clamped = Math.max(0, Math.min(keys.length, insertIndex));
  if (clamped === from || clamped === from + 1) return null;
  const next = keys.filter((k) => k !== draggedKey);
  const target = clamped > from ? clamped - 1 : clamped;
  next.splice(target, 0, draggedKey);
  return next;
}

/**
 * Commits a newly reordered list of visible keys while keeping keys that were temporarily hidden
 * (e.g. pinned or filtered out) anchored after their previous visible predecessor.
 */
export function mergeOrder(previousOrder: readonly string[], newVisible: readonly string[]): string[] {
  const visible = uniqueStrings(newVisible);
  if (previousOrder.length === 0) return visible;
  const visibleSet = new Set(visible);
  const anchored = new Map<string | null, string[]>();
  let anchor: string | null = null;
  for (const key of previousOrder) {
    if (visibleSet.has(key)) {
      anchor = key;
    } else {
      const bucket = anchored.get(anchor);
      if (bucket) bucket.push(key);
      else anchored.set(anchor, [key]);
    }
  }
  const out: string[] = [];
  const leading = anchored.get(null);
  if (leading) out.push(...leading);
  for (const key of visible) {
    out.push(key);
    const trailing = anchored.get(key);
    if (trailing) out.push(...trailing);
  }
  return out;
}

export function reorderBots(
  order: SidebarOrder,
  visibleBotIds: readonly string[],
  draggedId: string,
  insertIndex: number,
): SidebarOrder | null {
  const nextVisible = moveKey(visibleBotIds, draggedId, insertIndex);
  if (!nextVisible) return null;
  return { ...order, bots: mergeOrder(order.bots, nextVisible) };
}

export function reorderProjectDirs(
  order: SidebarOrder,
  visibleDirs: readonly string[],
  draggedDir: string,
  insertIndex: number,
): SidebarOrder | null {
  const nextVisible = moveKey(visibleDirs, draggedDir, insertIndex);
  if (!nextVisible) return null;
  return { ...order, projectDirs: mergeOrder(order.projectDirs, nextVisible) };
}

export function reorderProjectSessions(
  order: SidebarOrder,
  dir: string,
  visibleSessionIds: readonly string[],
  draggedId: string,
  insertIndex: number,
): SidebarOrder | null {
  const nextVisible = moveKey(visibleSessionIds, draggedId, insertIndex);
  if (!nextVisible) return null;
  const prev = order.projectSessions[dir] ?? [];
  return {
    ...order,
    projectSessions: {
      ...order.projectSessions,
      [dir]: mergeOrder(prev, nextVisible),
    },
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Drops session IDs and directories that no longer exist in the runtime snapshot. */
export function cleanSidebarOrder(
  order: SidebarOrder,
  validSessionIds: ReadonlySet<string>,
  validDirs: ReadonlySet<string>,
): { order: SidebarOrder; changed: boolean } {
  const bots = order.bots.filter((id) => validSessionIds.has(id));
  const projectDirs = order.projectDirs.filter((dir) => validDirs.has(dir));
  const projectSessions: Record<string, string[]> = {};
  let projectsChanged = false;
  for (const [dir, ids] of Object.entries(order.projectSessions)) {
    if (!validDirs.has(dir)) {
      projectsChanged = true;
      continue;
    }
    const kept = ids.filter((id) => validSessionIds.has(id));
    if (kept.length !== ids.length) projectsChanged = true;
    if (kept.length > 0) projectSessions[dir] = kept;
    else if (ids.length > 0) projectsChanged = true;
  }
  const changed = !sameList(bots, order.bots) || !sameList(projectDirs, order.projectDirs) || projectsChanged;
  return {
    order: changed ? { bots, projectDirs, projectSessions } : order,
    changed,
  };
}
