/**
 * Placement, resizing, moving, and persisted size for `TranslationCard` (ADR 0121).
 *
 * Reuses the workbench floating-pane frame math (`float-frame.ts`) so clamping and 8-way resizing
 * behave identically everywhere in the desktop app.
 */
import { readStored, writeStored } from "../../m/storage.ts";
import { FLOAT_EDGE_GAP, clampFrame, resizeFrame, type Handle, type Viewport } from "../../m/workbench/float-frame.ts";
import type { FloatFrame, PaneMin } from "../../m/workbench/layout-types.ts";

export const TRANSLATION_MIN: PaneMin = { width: 300, height: 150 };
export const TRANSLATION_DEFAULT_WIDTH = 480;
export const TRANSLATION_DEFAULT_MAX_HEIGHT = 440;
/** Header, vertical padding, and footer height subtracted when capping the auto-sized scroll body. */
export const TRANSLATION_CHROME_HEIGHT = 86;
/** Half of each resize grip extends outside the card border, inside the overlay's own padded box. */
export const TRANSLATION_GRIP_OUTSET = 4;

export const TRANSLATION_SIZE_STORAGE_KEY = "real-bot-translation-card-size";

export type StoredTranslationSize = {
  width: number;
  /** Remembered card height once the user resizes vertically; null uses `TRANSLATION_DEFAULT_MAX_HEIGHT`. */
  height: number | null;
};

/** Loads the last size the user dragged the translation card to, or defaults if absent or corrupt. */
export function loadTranslationSize(): StoredTranslationSize {
  const raw = readStored(TRANSLATION_SIZE_STORAGE_KEY);
  if (!raw) return { width: TRANSLATION_DEFAULT_WIDTH, height: null };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredTranslationSize> | null;
    const width =
      typeof parsed?.width === "number" && Number.isFinite(parsed.width)
        ? Math.max(TRANSLATION_MIN.width, Math.round(parsed.width))
        : TRANSLATION_DEFAULT_WIDTH;
    const height =
      typeof parsed?.height === "number" && Number.isFinite(parsed.height)
        ? Math.max(TRANSLATION_MIN.height, Math.round(parsed.height))
        : null;
    return { width, height };
  } catch {
    return { width: TRANSLATION_DEFAULT_WIDTH, height: null };
  }
}

/** Persists the user's preferred translation card size. */
export function saveTranslationSize(size: StoredTranslationSize): void {
  const width = Math.max(TRANSLATION_MIN.width, Math.round(size.width));
  const height = size.height === null ? null : Math.max(TRANSLATION_MIN.height, Math.round(size.height));
  writeStored(TRANSLATION_SIZE_STORAGE_KEY, JSON.stringify({ width, height }));
}

function clampAxis(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, max), Math.max(min, Math.round(value)));
}

/**
 * Initial floating position for a translation card opened at `(anchorX, anchorY)`:
 * prefers below the pointer aligned to its start, flips above when below lacks room and above has
 * more, and always stays inside `viewport` by `FLOAT_EDGE_GAP`.
 */
export function placeTranslationCard(input: {
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  viewport: Viewport;
}): FloatFrame {
  const gap = FLOAT_EDGE_GAP;
  const { viewport } = input;
  const width =
    viewport.width > 0
      ? clampAxis(input.width, TRANSLATION_MIN.width, Math.max(TRANSLATION_MIN.width, viewport.width - gap * 2))
      : Math.max(TRANSLATION_MIN.width, Math.round(input.width));
  const measuredHeight = Math.max(1, Math.round(input.height));
  const height =
    viewport.height > 0
      ? Math.min(measuredHeight, Math.max(1, viewport.height - gap * 2))
      : measuredHeight;
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { x: Math.round(input.anchorX), y: Math.round(input.anchorY), width, height };
  }
  const x = clampAxis(input.anchorX, gap, viewport.width - width - gap);
  const spaceBelow = viewport.height - gap - input.anchorY;
  const spaceAbove = input.anchorY - gap;
  const rawY = input.anchorY + height <= viewport.height - gap || spaceBelow >= spaceAbove ? input.anchorY : input.anchorY - height;
  const y = clampAxis(rawY, gap, viewport.height - height - gap);
  return { x, y, width, height };
}

/**
 * Keeps a card with a pinned position inside `viewport` (without inflating auto-sized compact
 * cards up to `TRANSLATION_MIN.height`).
 */
export function clampTranslationPosition(
  pos: { x: number; y: number },
  size: { width: number; height: number },
  viewport: Viewport,
): FloatFrame {
  const gap = FLOAT_EDGE_GAP;
  const width =
    viewport.width > 0
      ? clampAxis(size.width, TRANSLATION_MIN.width, Math.max(TRANSLATION_MIN.width, viewport.width - gap * 2))
      : Math.max(TRANSLATION_MIN.width, Math.round(size.width));
  const measuredHeight = Math.max(1, Math.round(size.height));
  const height =
    viewport.height > 0
      ? Math.min(measuredHeight, Math.max(1, viewport.height - gap * 2))
      : measuredHeight;
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { x: Math.round(pos.x), y: Math.round(pos.y), width, height };
  }
  return {
    x: clampAxis(pos.x, gap, viewport.width - width - gap),
    y: clampAxis(pos.y, gap, viewport.height - height - gap),
    width,
    height,
  };
}

/** Moves a floating translation card by `(dx, dy)`, clamped to `viewport`. */
export function moveTranslationCard(origin: FloatFrame, dx: number, dy: number, viewport: Viewport): FloatFrame {
  return clampTranslationPosition({ x: origin.x + dx, y: origin.y + dy }, { width: origin.width, height: origin.height }, viewport);
}

/**
 * Resizes a floating translation card from any edge or corner. Pulling only `e` or `w` while
 * height is still auto-sized keeps height auto so wrapped text reflows without leaving blank space.
 */
export function resizeTranslationCard(
  origin: FloatFrame,
  handle: Handle,
  dx: number,
  dy: number,
  viewport: Viewport,
  hadExplicitHeight: boolean,
): { frame: FloatFrame; explicitHeight: boolean } {
  const vertical = handle.includes("n") || handle.includes("s");
  const explicitHeight = hadExplicitHeight || vertical;
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { frame: origin, explicitHeight };
  }
  const min: PaneMin = {
    width: TRANSLATION_MIN.width,
    height: explicitHeight ? TRANSLATION_MIN.height : Math.min(TRANSLATION_MIN.height, Math.max(1, origin.height)),
  };
  const frame = resizeFrame(origin, handle, dx, dy, min, viewport);
  return { frame, explicitHeight };
}

/** Clamps an explicit floating frame to the current viewport. */
export function clampTranslationFrame(frame: FloatFrame, viewport: Viewport): FloatFrame {
  if (viewport.width <= 0 || viewport.height <= 0) return frame;
  return clampFrame(frame, TRANSLATION_MIN, viewport);
}

/** Scroll area max-height while the card is auto-sized vertically. */
export function autoScrollMaxHeight(preferredHeight: number | null, viewportHeight: number): number {
  const cap = preferredHeight ?? TRANSLATION_DEFAULT_MAX_HEIGHT;
  const maxCard =
    viewportHeight > 0
      ? Math.min(cap, Math.max(TRANSLATION_MIN.height, viewportHeight - FLOAT_EDGE_GAP * 2))
      : cap;
  return Math.max(80, maxCard - TRANSLATION_CHROME_HEIGHT);
}
