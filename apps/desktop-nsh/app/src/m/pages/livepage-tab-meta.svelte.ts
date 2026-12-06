/**
 * Transient per-tab live-page title store (mirrors `web-tab-meta.svelte.ts`) so a `livepage` tab
 * shows its filename while loading and updates instantaneously to the parsed `page.title` without
 * dirtying persisted layout storage.
 */
import { state } from "../../lib/reactive.ts";

const titles = state<Readonly<Record<string, string>>>({});

export function livePageTabTitleOf(tabId: string): string | null {
  return titles.get()[tabId] ?? null;
}

export function setLivePageTabTitle(tabId: string, title: string | null): void {
  const clean = title?.trim() || null;
  const cur = titles.get();
  if (!clean) {
    if (!(tabId in cur)) return;
    const next = { ...cur };
    delete next[tabId];
    titles.set(next);
    return;
  }
  if (cur[tabId] === clean) return;
  titles.set({ ...cur, [tabId]: clean });
}

export function clearLivePageTabTitle(tabId: string): void {
  setLivePageTabTitle(tabId, null);
}
