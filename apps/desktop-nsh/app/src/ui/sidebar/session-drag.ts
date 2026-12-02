/**
 * A conversation or directory row dragged inside the sidebar (to reorder) or pulled out onto the
 * workbench (`Shell.tsx`'s `createSessionDrag`). A row's pan reports the drag in the window's
 * coordinates: start, moves, then end or cancel. A press that never travels the threshold is still
 * the row's press; touch is left to scroll the list.
 */
import { PanResponder } from "nsh";
import type { SessionSummary } from "@real-bot/protocol";
import { WB_DRAG_THRESHOLD_PX } from "../../m/workbench/drop-zones.ts";
import type { DragPhase, DragPoint } from "../workbench/types";

/** What a row reports, once the list knows whose row it is. */
export type SessionDrag = (phase: DragPhase, point: DragPoint) => void;

/** What the sidebar, the rail and the pinned roster hear: the drag, and the conversation it is of. */
export type SessionDragHandler = (phase: DragPhase, point: DragPoint, session: SessionSummary) => void;

/**
 * The handlers to spread on a draggable row (`{...sessionPan(() => props.onDrag, onEnd)}`);
 * nothing happens while `drag()` is unset or on touch input. `onEnd` fires after a granted drag
 * finishes so the row can swallow any stray press that follows release.
 */
export function sessionPan(drag: () => SessionDrag | undefined, onEnd?: () => void) {
  let started = false;
  let from = { x: 0, y: 0 };
  let last: DragPoint = { x: 0, y: 0, dx: 0, dy: 0 };
  const at = (g: { moveX: number; moveY: number }): DragPoint => ({
    x: g.moveX,
    y: g.moveY,
    dx: g.moveX - from.x,
    dy: g.moveY - from.y,
  });
  return PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (e, g) => {
      if (e.pointerType === "touch") return false;
      if (!drag() || Math.hypot(g.dx, g.dy) < WB_DRAG_THRESHOLD_PX) return false;
      from = { x: g.moveX - g.dx, y: g.moveY - g.dy };
      return true;
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (_e, g) => {
      started = true;
      last = at(g);
      drag()?.("start", { x: from.x, y: from.y, dx: 0, dy: 0 });
      drag()?.("move", last);
    },
    onPanResponderMove: (_e, g) => {
      if (!started) return;
      last = at(g);
      drag()?.("move", last);
    },
    onPanResponderRelease: () => {
      if (!started) return;
      started = false;
      // Use the last tracked move position: on NSH, release itself may report (0, 0).
      drag()?.("end", last);
      onEnd?.();
    },
    onPanResponderTerminate: () => {
      if (!started) return;
      started = false;
      drag()?.("cancel", last);
      onEnd?.();
    },
  }).panHandlers;
}
