/**
 * Transient per-tab web metadata (favicon data URI, live title, loading indicator) kept in memory
 * rather than persisted layout JSON so tab labels update instantaneously without dirtying layout
 * storage during page loads.
 */
import { state } from "../../lib/reactive.ts";

export type WebTabMeta = {
  favicon: string | null;
  title: string | null;
  loading: boolean;
};

const table = state<Readonly<Record<string, WebTabMeta>>>({});

export function webTabMetaOf(tabId: string): WebTabMeta | null {
  return table.get()[tabId] ?? null;
}

export function setWebTabMeta(tabId: string, patch: Partial<WebTabMeta>): void {
  const cur = table.get();
  const prev = cur[tabId] ?? { favicon: null, title: null, loading: false };
  const nextFavicon = patch.favicon !== undefined ? patch.favicon : prev.favicon;
  const nextTitle = patch.title !== undefined ? patch.title : prev.title;
  const nextLoading = patch.loading !== undefined ? patch.loading : prev.loading;
  if (prev.favicon === nextFavicon && prev.title === nextTitle && prev.loading === nextLoading && cur[tabId]) return;
  table.set({ ...cur, [tabId]: { favicon: nextFavicon, title: nextTitle, loading: nextLoading } });
}

export function clearWebTabMeta(tabId: string): void {
  const cur = table.get();
  if (!(tabId in cur)) return;
  const copy = { ...cur };
  delete copy[tabId];
  table.set(copy);
}
