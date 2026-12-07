/**
 * Persisted vertical split ratio between the sidebar's Bots and Projects sections.
 * Stored as a fraction of the split container's available height (`0..1`) so window resizes
 * and expanding/collapsing the live strip preserve the user's chosen proportion.
 */
import { readStored, writeStored } from "../storage.ts";

export const SIDEBAR_SPLIT_STORAGE_KEY = "real-bot-sidebar-section-split";

export const SIDEBAR_SPLIT_DEFAULT = 0.5;
/** Minimum height (pt) kept for each open section pane whenever the container is tall enough. */
export const SIDEBAR_SPLIT_MIN_PX = 80;
export const SIDEBAR_SPLIT_MIN_RATIO = 0.12;
export const SIDEBAR_SPLIT_MAX_RATIO = 0.88;
/** Layout height (pt) occupied by the hairline divider between the two panes. */
export const SIDEBAR_SPLITTER_PX = 1;

export function clampSidebarSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SIDEBAR_SPLIT_DEFAULT;
  return Math.min(SIDEBAR_SPLIT_MAX_RATIO, Math.max(SIDEBAR_SPLIT_MIN_RATIO, ratio));
}

/**
 * Resolves the top (Bots) pane's pixel height from `ratio` and the split container's height,
 * guaranteeing both panes stay at least `SIDEBAR_SPLIT_MIN_PX` tall (or half each if very short).
 */
export function resolveBotsPaneHeight(ratio: number, containerHeight: number): number {
  const available = Math.max(0, containerHeight - SIDEBAR_SPLITTER_PX);
  if (available <= 0) return 0;
  const clamped = clampSidebarSplitRatio(ratio);
  const minPx = Math.min(SIDEBAR_SPLIT_MIN_PX, Math.floor(available / 2));
  const maxPx = Math.max(minPx, available - minPx);
  const lo = Math.max(minPx, Math.round(available * SIDEBAR_SPLIT_MIN_RATIO));
  const hi = Math.min(maxPx, Math.round(available * SIDEBAR_SPLIT_MAX_RATIO));
  if (lo >= hi) return Math.floor(available / 2);
  return Math.min(hi, Math.max(lo, Math.round(available * clamped)));
}

/** Converts a dragged Bots pane height back into a clamped ratio to store. */
export function ratioFromBotsPaneHeight(height: number, containerHeight: number): number {
  const available = Math.max(0, containerHeight - SIDEBAR_SPLITTER_PX);
  if (available <= 0) return SIDEBAR_SPLIT_DEFAULT;
  const resolved = resolveBotsPaneHeight(height / available, containerHeight);
  return clampSidebarSplitRatio(resolved / available);
}

export function loadSidebarSplitRatio(): number {
  const raw = readStored(SIDEBAR_SPLIT_STORAGE_KEY);
  if (!raw) return SIDEBAR_SPLIT_DEFAULT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? clampSidebarSplitRatio(parsed) : SIDEBAR_SPLIT_DEFAULT;
}

export function saveSidebarSplitRatio(ratio: number): void {
  writeStored(SIDEBAR_SPLIT_STORAGE_KEY, clampSidebarSplitRatio(ratio).toFixed(4));
}
