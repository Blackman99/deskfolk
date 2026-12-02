/** Pure geometry and hit-testing math for in-sidebar drag-and-drop reordering. */

export type ListRect = { x: number; y: number; width: number; height: number };

export type VerticalSlot = {
  /** Position in the full sibling list (`0..N-1`). */
  index: number;
  /** Session ID (for bot/project) or directory path (for dir). */
  key: string;
  /** Top edge in window coordinates. */
  top: number;
  /** Bottom edge in window coordinates. */
  bottom: number;
};

export type DropSlot = {
  /** Gap index (`0..N`): insert before sibling `insertIndex`. */
  insertIndex: number;
  /** Y coordinate in window coordinates where the drop line sits. */
  indicatorY: number;
};

/** Small slack past the sidebar edge when a workbench sits beside it. */
export const SIDEBAR_DRAG_EDGE_SLACK_PX = 8;
/** Wider slack when there is no workbench handoff (directory drags, or narrow/tablet layouts). */
export const SIDEBAR_DRAG_SOLO_SLACK_PX = 64;
export const SIDEBAR_SCROLL_BAND_PX = 36;
export const SIDEBAR_SCROLL_MIN_PX = 3;
export const SIDEBAR_SCROLL_MAX_PX = 14;

/** Whether `pointX` (window coordinates) is still within the sidebar's reorder zone. */
export function isInsideListBounds(pointX: number, listRect: ListRect | null, handoffToWorkbench: boolean): boolean {
  if (!listRect || listRect.width <= 0) return true;
  const slack = handoffToWorkbench ? SIDEBAR_DRAG_EDGE_SLACK_PX : SIDEBAR_DRAG_SOLO_SLACK_PX;
  return pointX >= listRect.x - SIDEBAR_DRAG_SOLO_SLACK_PX && pointX <= listRect.x + listRect.width + slack;
}

/**
 * Finds the drop gap for pointer `y` among measured sibling slots (sorted by `index` ascending).
 * Crossing a slot's vertical midpoint switches from inserting before it to inserting after it.
 */
export function computeDropSlot(slots: readonly VerticalSlot[], y: number): DropSlot | null {
  if (slots.length === 0) return null;
  for (const slot of slots) {
    const mid = (slot.top + slot.bottom) / 2;
    if (y < mid) return { insertIndex: slot.index, indicatorY: slot.top };
  }
  const last = slots[slots.length - 1]!;
  return { insertIndex: last.index + 1, indicatorY: last.bottom };
}

/** Whether inserting an item currently at `fromIndex` into gap `insertIndex` leaves order unchanged. */
export function isNoOpReorder(fromIndex: number, insertIndex: number | null): boolean {
  return fromIndex < 0 || insertIndex === null || insertIndex === fromIndex || insertIndex === fromIndex + 1;
}

/** Auto-scroll step (in points per 16ms tick) while dragging near the top or bottom of the list. */
export function listScrollStep(
  listRect: ListRect | null,
  pointerY: number,
  scrollOffset: number,
  maxScroll: number,
): number {
  if (!listRect || listRect.height <= 0 || maxScroll <= 0) return 0;
  const topBand = listRect.y + SIDEBAR_SCROLL_BAND_PX;
  const bottomBand = listRect.y + listRect.height - SIDEBAR_SCROLL_BAND_PX;
  const speed = (depth: number) =>
    Math.round(SIDEBAR_SCROLL_MIN_PX + (SIDEBAR_SCROLL_MAX_PX - SIDEBAR_SCROLL_MIN_PX) * Math.min(1, Math.max(0, depth)));
  if (pointerY < topBand && scrollOffset > 0.5) {
    return -speed((topBand - pointerY) / SIDEBAR_SCROLL_BAND_PX);
  }
  if (pointerY > bottomBand && scrollOffset < maxScroll - 0.5) {
    return speed((pointerY - bottomBand) / SIDEBAR_SCROLL_BAND_PX);
  }
  return 0;
}
