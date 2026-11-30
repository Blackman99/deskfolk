/**
 * How wide a conversation's column may grow on a wide pane: its messages and its box (ADR 0117
 * decision 7, the style `chat_width`). The app's own widths stay what they were (760 for a Bot
 * conversation's box, 800 for the messages and a project session's box); narrow takes 120 off,
 * wide adds 240, full lets the column take the pane. A phone is narrower than any of them, so it
 * never sees a difference. Reactive.
 */
import type { ViewStyle } from "nsh";
import { interfaceStyle } from "../../m/interface/style.svelte.ts";

const SHIFT = { narrow: -120, wide: 240 } as const;

/** The column's widest, in points, for the app's own `base`; null when it may take the whole pane. */
export function chatColumnWidth(base: number): number | null {
  const width = interfaceStyle().chat_width;
  if (width === "full") return null;
  return base + (width ? SHIFT[width] : 0);
}

/** `style` for a column that is `w-full` and centred: its widest as `maxWidth`, or none. */
export function chatColumnStyle(base: number): ViewStyle {
  const width = chatColumnWidth(base);
  return width === null ? {} : { maxWidth: width };
}
