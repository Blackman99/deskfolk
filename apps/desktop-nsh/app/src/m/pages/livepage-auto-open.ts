/**
 * Local-only preference for whether an Agent/Bot `show_page` call auto-opens a desktop workbench
 * tab (ADR 0120). Kept in local storage rather than the synced interface profile so older daemons
 * never reject it and a Bot cannot toggle it via `edit_interface`.
 *
 * - `"tab"` (default): opens a new tab in the current pane and focuses it.
 * - `"background"`: opens a silent background tab in the current pane without stealing keyboard focus.
 * - `"side"`: opens beside the conversation (`side-right`) without stealing keyboard focus.
 * - `"off"`: never auto-opens; user clicks the reply chip to open.
 */
import { livePageStateOf, type LivePageRecord } from "@real-bot/protocol";
import { readStored, writeStored } from "../storage.ts";

export type LivePageAutoOpenMode = "tab" | "background" | "side" | "off";

const STORAGE_KEY = "real-bot-livepage-auto-open";
const VALID: ReadonlySet<string> = new Set(["tab", "background", "side", "off"]);

export const DEFAULT_LIVE_PAGE_AUTO_OPEN: LivePageAutoOpenMode = "tab";

export function loadLivePageAutoOpen(): LivePageAutoOpenMode {
  const raw = readStored(STORAGE_KEY);
  return raw && VALID.has(raw) ? (raw as LivePageAutoOpenMode) : DEFAULT_LIVE_PAGE_AUTO_OPEN;
}

export function saveLivePageAutoOpen(mode: LivePageAutoOpenMode): void {
  writeStored(STORAGE_KEY, mode);
}

const autoOpened = new Set<string>();

/** Returns true the first time a given live page record id is seen for auto-opening in this window. */
export function claimLivePageAutoOpen(recordId: string): boolean {
  if (autoOpened.has(recordId)) return false;
  autoOpened.add(recordId);
  if (autoOpened.size > 512) {
    const first = autoOpened.values().next().value;
    if (first !== undefined) autoOpened.delete(first);
  }
  return true;
}

/**
 * Whether a `live_page.upsert` is the agent presenting the page — new, or shown again (`shown_at`
 * moved) — rather than 结束, 移除 or opening it again, which change only its state (ADR 0120,
 * addendum 1). Only a presented page that is open may open by itself.
 */
export function livePageShownAnew(prior: Pick<LivePageRecord, "shown_at"> | undefined, row: Pick<LivePageRecord, "shown_at" | "state">): boolean {
  return livePageStateOf(row) === "open" && (!prior || prior.shown_at !== row.shown_at);
}
