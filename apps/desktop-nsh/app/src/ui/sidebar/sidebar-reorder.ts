/**
 * In-sidebar drag-and-drop reordering for Bot rows, project directories, and project sessions
 * inside each directory. Works alongside dragging a session out onto the workbench: while the
 * pointer stays within the sidebar's horizontal bounds it reorders the list; crossing into the
 * workbench hides the sidebar indicator/ghost and lets the workbench take the drop.
 */
import { keymap, signal, type ListRef, type ScrollEvent, type ViewRef } from "nsh";
import type { ProjectDirGroup } from "../../m/sidebar/project-groups";
import type { DragPhase, DragPoint } from "../workbench/types";
import {
  computeDropSlot,
  isInsideListBounds,
  isNoOpReorder,
  listScrollStep,
  type ListRect,
  type VerticalSlot,
} from "./sidebar-reorder-math";

export type ReorderTarget =
  | { kind: "bot"; key: string; label: string }
  | { kind: "dir"; key: string; label: string }
  | { kind: "project"; key: string; dir: string; label: string };

export type ActiveReorder = {
  target: ReorderTarget;
  /** Pointer position in window coordinates. */
  x: number;
  y: number;
  /** True while the pointer is inside the sidebar's reorder zone. */
  inside: boolean;
  /** Gap index (`0..N`) when inside and slots were measured. */
  insertIndex: number | null;
  /** Y coordinate of the insertion indicator relative to the list wrapper. */
  indicatorTop: number | null;
  /** True when dropping here leaves the item where it already is. */
  noOp: boolean;
};

export type SidebarReorderDeps = {
  getBotIds: () => readonly string[];
  getProjectGroups: () => readonly ProjectDirGroup[];
  onCommit: (target: ReorderTarget, insertIndex: number) => void;
};

export function createSidebarReorder(deps: SidebarReorderDeps) {
  const active = signal<ActiveReorder | null>(null);
  const rowRefs = new Map<string, ViewRef>();
  let wrapRef: ViewRef | null = null;
  let listRef: ListRef | null = null;
  let scrollOffset = 0;
  let maxScroll = 0;

  let dragId = 0;
  let currentTarget: ReorderTarget | null = null;
  let currentHandoff = false;
  let currentForward: ((phase: DragPhase, point: DragPoint) => void) | undefined;
  let listRect: ListRect | null = null;
  let slots: VerticalSlot[] = [];
  let measured = false;
  let pendingMeasure: Promise<void> | null = null;
  let latestPoint: DragPoint = { x: 0, y: 0, dx: 0, dy: 0 };
  let cancelled = false;
  let unbindEscape: (() => void) | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;

  function registerRow(rowKey: string, node: ViewRef | null): () => void {
    if (node) rowRefs.set(rowKey, node);
    return () => {
      if (node && rowRefs.get(rowKey) === node) rowRefs.delete(rowKey);
    };
  }

  function onScroll(e: ScrollEvent): void {
    scrollOffset = e.offset.y;
    maxScroll = Math.max(0, e.contentSize.height - e.size.height);
  }

  function siblingKeysOf(target: ReorderTarget): readonly string[] {
    if (target.kind === "bot") return deps.getBotIds();
    if (target.kind === "dir") return deps.getProjectGroups().map((g) => g.dir);
    return deps.getProjectGroups().find((g) => g.dir === target.dir)?.sessions.map((s) => s.id) ?? [];
  }

  async function measureTargets(target: ReorderTarget, id: number): Promise<void> {
    const wrapBox = await wrapRef?.measure().catch(() => null);
    if (id !== dragId) return;
    if (wrapBox) {
      listRect = {
        x: wrapBox.pagePosition.x,
        y: wrapBox.pagePosition.y,
        width: wrapBox.bounds.size.width,
        height: wrapBox.bounds.size.height,
      };
    }

    const nextSlots: VerticalSlot[] = [];
    if (target.kind === "bot") {
      const ids = deps.getBotIds();
      const boxes = await Promise.all(
        ids.map(async (sessionId, index) => {
          const box = await rowRefs.get(`bot:${sessionId}`)?.measure().catch(() => null);
          return box ? { index, key: sessionId, top: box.pagePosition.y, bottom: box.pagePosition.y + box.bounds.size.height } : null;
        }),
      );
      for (const box of boxes) if (box) nextSlots.push(box);
    } else if (target.kind === "project") {
      const group = deps.getProjectGroups().find((g) => g.dir === target.dir);
      const ids = group?.sessions.map((s) => s.id) ?? [];
      const boxes = await Promise.all(
        ids.map(async (sessionId, index) => {
          const box = await rowRefs.get(`project:${sessionId}`)?.measure().catch(() => null);
          return box ? { index, key: sessionId, top: box.pagePosition.y, bottom: box.pagePosition.y + box.bounds.size.height } : null;
        }),
      );
      for (const box of boxes) if (box) nextSlots.push(box);
    } else {
      const groups = deps.getProjectGroups();
      const boxes = await Promise.all(
        groups.map(async (group, index) => {
          const refs: ViewRef[] = [];
          const dirRef = rowRefs.get(`dir:${group.dir}`);
          if (dirRef) refs.push(dirRef);
          for (const session of group.sessions) {
            const pRef = rowRefs.get(`project:${session.id}`);
            if (pRef) refs.push(pRef);
          }
          if (refs.length === 0) return null;
          const measuredRefs = await Promise.all(refs.map((ref) => ref.measure().catch(() => null)));
          let top = Infinity;
          let bottom = -Infinity;
          for (const box of measuredRefs) {
            if (!box) continue;
            top = Math.min(top, box.pagePosition.y);
            bottom = Math.max(bottom, box.pagePosition.y + box.bounds.size.height);
          }
          return top < bottom ? { index, key: group.dir, top, bottom } : null;
        }),
      );
      for (const box of boxes) if (box) nextSlots.push(box);
    }

    if (id !== dragId) return;
    slots = nextSlots;
    measured = true;
    updateActive(latestPoint);
  }

  function updateActive(point: DragPoint): void {
    if (!currentTarget || cancelled) return;
    const inside = isInsideListBounds(point.x, listRect, currentHandoff);
    const keys = siblingKeysOf(currentTarget);
    const fromIndex = keys.indexOf(currentTarget.key);
    const drop = inside && measured && keys.length > 1 ? computeDropSlot(slots, point.y) : null;
    const noOp = isNoOpReorder(fromIndex, drop?.insertIndex ?? null);
    const rawTop = drop && listRect ? drop.indicatorY - listRect.y : null;
    const indicatorTop = rawTop !== null && listRect ? Math.max(2, Math.min(listRect.height - 4, rawTop)) : null;
    active.set({
      target: currentTarget,
      x: point.x,
      y: point.y,
      inside,
      insertIndex: drop?.insertIndex ?? null,
      indicatorTop,
      noOp,
    });
  }

  function stopScroll(): void {
    if (scrollTimer !== undefined) {
      clearTimeout(scrollTimer);
      scrollTimer = undefined;
    }
  }

  function scheduleScroll(): void {
    if (scrollTimer !== undefined || !currentTarget || cancelled) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = undefined;
      if (!currentTarget || cancelled || !listRef) return;
      const now = active();
      if (!now?.inside) return;
      const step = listScrollStep(listRect, latestPoint.y, scrollOffset, maxScroll);
      if (step === 0) return;
      const next = Math.max(0, Math.min(maxScroll, scrollOffset + step));
      if (Math.abs(next - scrollOffset) < 0.5) return;
      scrollOffset = next;
      listRef.scrollToOffset({ offset: next, animated: false });
      const id = dragId;
      pendingMeasure = measureTargets(currentTarget, id);
      scheduleScroll();
    }, 16);
  }

  function cleanupDrag(): void {
    stopScroll();
    unbindEscape?.();
    unbindEscape = null;
    currentTarget = null;
    currentHandoff = false;
    currentForward = undefined;
    active.set(null);
  }

  function cancel(): void {
    if (!currentTarget) return;
    cancelled = true;
    const forward = currentForward;
    const point = latestPoint;
    dragId++;
    cleanupDrag();
    forward?.("cancel", point);
  }

  function handleDrag(
    target: ReorderTarget,
    phase: DragPhase,
    point: DragPoint,
    forwardSessionDrag?: (phase: DragPhase, point: DragPoint) => void,
  ): void {
    if (phase === "start") {
      if (currentTarget) cancel();
      const id = ++dragId;
      cancelled = false;
      measured = false;
      slots = [];
      currentTarget = target;
      currentHandoff = Boolean(forwardSessionDrag) && target.kind !== "dir";
      currentForward = forwardSessionDrag;
      latestPoint = point;
      unbindEscape = keymap.bind("escape", () => cancel(), { when: "always" });
      forwardSessionDrag?.("start", point);
      pendingMeasure = measureTargets(target, id);
      updateActive(point);
      return;
    }

    if (!currentTarget || cancelled) {
      return;
    }

    if (phase === "move") {
      latestPoint = point;
      forwardSessionDrag?.("move", point);
      updateActive(point);
      if (measured) scheduleScroll();
      return;
    }

    if (phase === "cancel") {
      const forward = currentForward;
      dragId++;
      cleanupDrag();
      forward?.("cancel", point);
      return;
    }

    // phase === "end"
    const finishedId = dragId;
    const finishedTarget = currentTarget;
    const finishedHandoff = currentHandoff;
    const forward = currentForward;
    const finalPoint = latestPoint;
    const inFlight = pendingMeasure;
    const wasMeasured = measured;

    cleanupDrag();
    forward?.("end", finalPoint);

    const commitDrop = () => {
      if (cancelled) return;
      if (!isInsideListBounds(finalPoint.x, listRect, finishedHandoff)) return;
      const keys = siblingKeysOf(finishedTarget);
      if (keys.length <= 1) return;
      const drop = computeDropSlot(slots, finalPoint.y);
      if (!drop) return;
      const fromIndex = keys.indexOf(finishedTarget.key);
      if (isNoOpReorder(fromIndex, drop.insertIndex)) return;
      deps.onCommit(finishedTarget, drop.insertIndex);
    };

    if (wasMeasured) {
      commitDrop();
    } else if (inFlight) {
      // A very quick drag (or headless test drag) may release before `measure()` settles.
      void inFlight.then(() => {
        if (finishedId === dragId && !cancelled) commitDrop();
      });
    }
  }

  /** Whether a row is currently the dragged item (for a directory, its visible children dim too). */
  function isRowDimmed(kind: "bot" | "dir" | "project", key: string, dir?: string): boolean {
    const now = active();
    if (!now || !now.inside) return false;
    if (now.target.kind === "dir") {
      return (kind === "dir" && key === now.target.key) || (kind === "project" && dir === now.target.key);
    }
    return now.target.kind === kind && now.target.key === key;
  }

  return {
    active,
    registerRow,
    setWrapRef: (node: ViewRef | null) => {
      wrapRef = node;
    },
    setListRef: (node: ListRef | null) => {
      listRef = node;
    },
    onScroll,
    handleDrag,
    isRowDimmed,
    cancel,
  };
}
