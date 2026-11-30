/**
 * How the app looks as a whole in this window, from your interface profile's style layer (ADR 0117
 * decision 7): corners, shadows, the conversation's width and the font. The controller writes it
 * with the look (empty while the look is off here: the switch, ⌥⇧⌘U, a failed floor); the places
 * a style applies read it — the theme's paint, `shadow()`, the conversation's width. Reactive.
 */
import type { InterfaceStyle } from "@real-bot/protocol";
import { state } from "../../lib/reactive";

const current = state<InterfaceStyle>({});

export function interfaceStyle(): InterfaceStyle {
  return current.get();
}

export function setInterfaceStyle(next: InterfaceStyle): void {
  if (JSON.stringify(next) !== JSON.stringify(current.get())) current.set(next);
}
