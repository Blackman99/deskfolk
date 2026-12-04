/**
 * Which tab bodies a workbench pane keeps mounted (`WorkbenchLeaf`).
 *
 * Conversations share one body (`CHAT_BODY`) so switching chats does not rebuild the stage.
 * WebView tabs that have been activated in this pane stay mounted while inactive (hidden in place
 * rather than unmounted) so switching back to a web tab does not recreate `WKWebView` / `WebView2`
 * and reload the page from scratch. Unvisited web tabs stay lazy until first activated, and closing
 * or moving a web tab out of the pane drops it immediately.
 */
import type { LeafNode } from "../../m/workbench/layout-types.ts";

/** The one body every conversation of a pane is drawn in. */
export const CHAT_BODY = "\u0000chat";

/** Body key for the pane's active tab, or `null` when the pane has no active tab. */
export function activeBodyKey(leaf: LeafNode): string | null {
  const id = leaf.activeTabId;
  if (!id) return null;
  const active = leaf.tabs.find((tab) => tab.id === id);
  if (!active) return null;
  return active.kind === "chat" ? CHAT_BODY : active.id;
}

/** Maximum mounted (active + hidden) WebView tabs retained per workbench leaf to bound WebKit RSS. */
export const MAX_KEPT_WEB_TABS = 4;

/**
 * Updates the ordered list of kept-alive web tab ids for `leaf`:
 * - drops any id that is no longer a web tab in `leaf.tabs`;
 * - records the currently active tab when it is a web tab;
 * - evicts the oldest inactive web tab when the count exceeds `maxKept`, preserving stable order
 *   for surviving tabs so native WebViews are never reparented.
 * Returns `kept` unchanged when nothing was added or removed so callers avoid redundant writes.
 */
export function syncKeptWebTabs(
  kept: readonly string[],
  leaf: LeafNode,
  maxKept: number = MAX_KEPT_WEB_TABS,
): readonly string[] {
  const liveWebIds = new Set(leaf.tabs.filter((tab) => tab.kind === "web").map((tab) => tab.id));
  const activeWebId = leaf.activeTabId && liveWebIds.has(leaf.activeTabId) ? leaf.activeTabId : null;

  let changed = false;
  const next: string[] = [];
  for (const id of kept) {
    if (liveWebIds.has(id)) next.push(id);
    else changed = true;
  }
  if (activeWebId && !next.includes(activeWebId)) {
    next.push(activeWebId);
    changed = true;
  }
  const limit = Math.max(1, maxKept);
  while (next.length > limit) {
    const evictIdx = next.findIndex((id) => id !== activeWebId);
    if (evictIdx < 0) break;
    next.splice(evictIdx, 1);
    changed = true;
  }
  return changed ? next : kept;
}

/**
 * Ordered body keys to keep mounted in `leaf`.
 *
 * Kept web tabs stay in their stable insertion order so switching between them toggles visibility
 * without reparenting native WebViews; an active non-web body (chat, terminal, preview…) sits after
 * them and unmounts as before when another tab becomes active.
 */
export function leafBodyKeys(leaf: LeafNode, keptWebIds: readonly string[]): string[] {
  const liveWebIds = new Set(leaf.tabs.filter((tab) => tab.kind === "web").map((tab) => tab.id));
  const keys: string[] = [];
  for (const id of keptWebIds) {
    if (liveWebIds.has(id) && !keys.includes(id)) keys.push(id);
  }
  const active = activeBodyKey(leaf);
  if (active && !keys.includes(active)) keys.push(active);
  return keys;
}
