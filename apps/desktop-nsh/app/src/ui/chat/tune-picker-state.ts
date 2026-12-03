/**
 * What `TunePicker.svelte`'s script holds, as one controller (the picture is `TunePicker.tsx`'s):
 * the path in focus, how far it is open (the columns side by side, or how deep the phone's sheet
 * has gone), the column the keys move in, and the walking, opening and picking. The tree it walks
 * (`tune-picker.ts`) says what each level lists; this does not know models from accounts.
 */
import { computed, signal } from "nsh";
import { stepIn } from "../../platform/page-route";
import { runtime } from "../../runtime";
import type { TuneFocus, TuneLevel, TuneRow, TuneTree } from "../../m/chat/tune-picker";

/** Pointing opens what is under a row after a moment, so a slanting path to the column beside it does not open every row it crosses. */
export const HOVER_INTENT_MS = 90;

export function createTune(options: {
  tree: () => TuneTree;
  disabled: () => boolean;
  phone: () => boolean;
  sheetTitle: () => string;
  /** True when desktop columns cascade right-to-left (`flex-row-reverse`), so ← enters and → backs out. */
  reverse?: () => boolean;
  /** Called as the picker opens: what it lists may have changed since (another sign-in). */
  onOpen?: () => void;
}) {
  const tree = options.tree;
  const open = signal(false);
  /** The path in focus: what each column's highlighted row is, and so what the next column lists. */
  const focus = signal<TuneFocus>({});
  /** How far the path is open; one is the first level alone. */
  const depth = signal(1);
  /** The column the arrow keys move in, and whether they moved last (its row is ringed then, not under a pointer). */
  const active = signal("");
  const keyed = signal(false);
  /** Which way the phone's sheet went last. */
  const sheetStep = signal<"forward" | "back">("forward");

  const levels = computed(() => tree().levels(focus()));
  const shown = computed(() => levels().slice(0, Math.max(1, depth())));
  /** The level the phone's sheet lists: the deepest one open. */
  const sheetLevel = (): TuneLevel => shown()[shown().length - 1]!;

  const rowsOf = (level: string): TuneRow[] => tree().rows(level, focus());
  const checkedOf = (level: string): string => tree().checked(level, focus());
  const focusOf = (level: string): string => focus()[level] ?? "";
  const opensMore = (level: string, value: string): boolean => tree().opensMore(level, value, focus());
  const isLeaf = (level: string): boolean => levels().find((entry) => entry.key === level)?.leaf === true;
  const columnOf = (level: string): number => levels().findIndex((entry) => entry.key === level);

  /** The phone sheet's heading a level down: the row it went into (an account, a model). At the top, the picker's own. */
  const sheetTitle = (): string => {
    const at = shown().length - 1;
    if (at === 0) return options.sheetTitle();
    const parent = shown()[at - 1]!.key;
    return rowsOf(parent).find((row) => row.value === focusOf(parent))?.label ?? options.sheetTitle();
  };

  /** The width every column that may open takes, so opening one never moves the others. */
  const reserve = (): number => {
    const widths = tree().room(focus()).map((entry) => entry.width);
    return widths.reduce((sum, width) => sum + width, 0) + 4 * Math.max(0, widths.length - 1);
  };

  function focusAt(level: string, value: string): void {
    const next = tree().focusAt(level, value, focus());
    if (next !== focus()) focus.set(next);
  }

  /** Puts the path through a row and opens what is under it, if anything: its column beside it, or the sheet a level down. */
  function openAt(level: string, value: string): void {
    focusAt(level, value);
    const at = columnOf(level);
    depth.set(opensMore(level, value) ? at + 2 : at + 1);
  }

  /** The column `level` opens on its own path's row, or the first one that can be taken when that row is not in it. */
  function landIn(level: string): void {
    const rows = rowsOf(level);
    if (!rows.some((row) => row.value === focusOf(level) && !row.disabled)) step(level, "first");
  }

  let hoverTimer: ReturnType<typeof setTimeout> | undefined;

  function openPicker(): void {
    if (options.disabled() || open()) return;
    focus.set(tree().start());
    depth.set(1);
    active.set(levels()[0]!.key);
    keyed.set(false);
    sheetStep.set("forward");
    open.set(true);
    options.onOpen?.();
  }

  function close(): void {
    if (!open()) return;
    clearTimeout(hoverTimer);
    open.set(false);
  }

  /** Takes the path in focus up to `level`, as one change. */
  function commit(level: string): void {
    const picked = focus();
    close();
    tree().commit(level, picked);
  }

  /** A press or a tap: a row with something under it opens it (the sheet goes into it); a row with nothing under it is the pick. */
  function press(level: string, row: TuneRow): void {
    if (row.disabled) return;
    clearTimeout(hoverTimer);
    active.set(level);
    if (opensMore(level, row.value)) {
      const deeper = () => {
        sheetStep.set("forward");
        openAt(level, row.value);
      };
      // On the hosted phone page the level's history entry is written before the sheet goes down into it.
      if (runtime.hosted && options.phone()) stepIn(deeper);
      else deeper();
      return;
    }
    focusAt(level, row.value);
    commit(level);
  }

  /** Levels the phone's sheet is down below its first list; null while it is closed (or beside the columns). */
  const sheetDepth = (): number | null => (open() && options.phone() ? Math.max(0, shown().length - 1) : null);

  /** The phone sheet's Back: one level up. */
  function sheetBack(): void {
    sheetStep.set("back");
    depth.set(Math.max(1, shown().length - 1));
  }

  function hover(level: string, row: TuneRow): void {
    if (row.disabled) return;
    clearTimeout(hoverTimer);
    keyed.set(false);
    if (isLeaf(level)) {
      active.set(level);
      focusAt(level, row.value);
      return;
    }
    // Back on the row whose column is open: it stays open, and so does anything beyond it.
    const at = columnOf(level);
    if (row.value === focusOf(level) && depth() >= (opensMore(level, row.value) ? at + 2 : at + 1)) {
      active.set(level);
      return;
    }
    hoverTimer = setTimeout(() => {
      active.set(level);
      openAt(level, row.value);
    }, HOVER_INTENT_MS);
  }

  function step(level: string, by: 1 | -1 | "first" | "last"): void {
    const rows = rowsOf(level);
    if (rows.length === 0) return;
    const from = rows.findIndex((row) => row.value === focusOf(level));
    const order =
      by === "first"
        ? rows.map((_, i) => i)
        : by === "last"
          ? rows.map((_, i) => rows.length - 1 - i)
          : rows.map((_, i) => (from + by * (i + 1) + rows.length * 2) % rows.length);
    const next = order.map((i) => rows[i]!).find((row) => !row.disabled);
    if (next) focusAt(level, next.value);
  }

  /** Right, or Enter on a row with something under it: its column opens and the keys go into it. */
  function enter(): boolean {
    const at = columnOf(active());
    if (at < 0 || !opensMore(active(), focusOf(active()))) return false;
    depth.set(at + 2);
    active.set(levels()[at + 1]!.key);
    landIn(active());
    return true;
  }

  /** A key while the columns are open (desktop); true when it was the picker's. */
  function key(name: "down" | "up" | "home" | "end" | "left" | "right" | "enter" | "space" | "tab"): boolean {
    if (!open() || options.phone()) return false;
    const at = columnOf(active());
    if (name !== "enter" && name !== "space" && name !== "tab") keyed.set(true);
    switch (name) {
      case "tab":
        close();
        return false;
      case "down":
      case "up":
      case "home":
      case "end":
        step(active(), name === "down" ? 1 : name === "up" ? -1 : name === "home" ? "first" : "last");
        // Another row: what was open beside the one before closes.
        depth.set(at + 1);
        return true;
      case "right":
        if (options.reverse?.()) {
          if (at > 0) {
            depth.set(at);
            active.set(levels()[at - 1]!.key);
          }
        } else {
          enter();
        }
        return true;
      case "left":
        // Back a column, closing the one the keys were in (or deeper when columns cascade right-to-left).
        if (options.reverse?.()) {
          enter();
        } else if (at > 0) {
          depth.set(at);
          active.set(levels()[at - 1]!.key);
        }
        return true;
      case "enter":
      case "space":
        if (!enter()) commit(active());
        return true;
    }
  }

  /** A column the keys were in can go: the model in focus may take no level. */
  function settleActive(): void {
    if (open() && !shown().some((entry) => entry.key === active())) active.set(shown()[shown().length - 1]!.key);
  }

  return {
    open, focus, depth, active, keyed, sheetStep, sheetDepth, levels, shown, sheetLevel, sheetTitle, reserve,
    rowsOf, checkedOf, focusOf, opensMore, isLeaf, columnOf,
    openPicker, close, commit, press, sheetBack, hover, key, settleActive,
    stop: () => clearTimeout(hoverTimer),
  };
}

export type Tune = ReturnType<typeof createTune>;

/** One column's measured pieces: its height, where its list starts in it, how far that list is scrolled, and where each row starts in the list. */
export type ColumnFrame = { height: number; listTop: number; scroll: number; rows: Record<string, number> };

/** A column's tallest: the room on the trigger's side, kept between these (`--tune-height` in the Svelte one). */
export const COLUMN_MIN = 220;
export const COLUMN_MAX = 640;
/** Before the popover says how much room it has. */
export const COLUMN_HEIGHT = 420;

export function columnHeight(room: number | null): number {
  return room === null ? COLUMN_HEIGHT : Math.max(COLUMN_MIN, Math.min(COLUMN_MAX, room));
}

/** How far the popover keeps off the window's edges, each side. */
export const POPOVER_MARGIN = 8;
/** The gap between two columns (`gap-1`). */
export const COLUMN_GAP = 4;
/** The narrowest the columns get, as a share of their own widths: past it the last one is cut, not every name. */
export const COLUMN_FIT_MIN = 0.6;

/**
 * How much every column narrows so the widest path a picker can open (`widths`, its columns' own
 * widths) fits a window `windowWidth` wide, side by side within the popover's margins: 1 when it
 * fits as it is. On a desktop window near the phone layout's width, a Bot's four levels (runner,
 * endpoint, model, level) are wider than the window, and the level column was out of it.
 */
export function columnFit(widths: readonly number[], windowWidth: number): number {
  const need = widths.reduce((sum, width) => sum + width, 0);
  const room = windowWidth - 2 * POPOVER_MARGIN - COLUMN_GAP * Math.max(0, widths.length - 1);
  if (need <= 0 || need <= room) return 1;
  return Math.max(COLUMN_FIT_MIN, room / need);
}

/**
 * Which way the columns cascade from the trigger: right (normal) while every column fits to the
 * right of the trigger's left edge; left (pinned to its right edge, columns opening to the left)
 * when the trigger sits on the right side of the window (the Bot settings drawer) so opening deeper
 * columns never shifts the earlier ones out from under the pointer.
 */
export function cascadeSide(trigger: { x: number; width: number } | null, widths: readonly number[], windowWidth: number): "right" | "left" {
  if (!trigger || widths.length === 0) return "right";
  const fit = columnFit(widths, windowWidth);
  const need = widths.reduce((sum, width) => sum + Math.floor(width * fit), 0) + COLUMN_GAP * Math.max(0, widths.length - 1);
  if (trigger.x + need <= windowWidth - POPOVER_MARGIN) return "right";
  if (trigger.x + trigger.width - need >= POPOVER_MARGIN) return "left";
  return trigger.x + trigger.width > windowWidth - trigger.x ? "left" : "right";
}

/**
 * How far each column stands off the trigger's edge (`lineUp()` in the Svelte one, which measured
 * the DOM). The first sits on the edge, so a column opening or closing never moves it; each next
 * one's first row is level with the row it came from, the parent's list scrolled as it is, moved
 * back to the edge when that would put it past it (over the composer) and back into `room` when it
 * would leave it. `side` is where the popover went: "top", the columns stand on the edge with their
 * feet; "bottom", they hang from it by their heads. `room` is the popover's room on that side, null
 * until it says.
 */
export function columnShifts(
  keys: readonly string[],
  focusOf: (level: string) => string,
  frames: Record<string, ColumnFrame | undefined>,
  side: "top" | "bottom",
  room: number | null,
): number[] {
  const shifts: number[] = [];
  keys.forEach((key, at) => {
    const frame = frames[key];
    const parentKey = at > 0 ? keys[at - 1]! : null;
    const parent = parentKey === null ? undefined : frames[parentKey];
    const rowY = parentKey === null ? undefined : parent?.rows[focusOf(parentKey)];
    if (!frame || !parent || rowY === undefined) {
      shifts.push(0);
      return;
    }
    // Where the parent's row starts, down from the parent column's head.
    const row = parent.listTop + rowY - parent.scroll;
    const wanted = side === "top" ? shifts[at - 1]! + parent.height - row - frame.height + frame.listTop : shifts[at - 1]! + row - frame.listTop;
    const most = room === null ? Infinity : room - frame.height;
    shifts.push(Math.max(0, Math.min(wanted, most)));
  });
  return shifts;
}
