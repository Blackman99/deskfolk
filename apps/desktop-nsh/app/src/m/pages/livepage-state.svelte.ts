/**
 * External UI state for live pages, keyed by tab id (or file path when opened in preview/mobile),
 * so switching away from a workbench tab preserves search queries, active filters, sorting,
 * selection, collapsed sections, and active inner tabs (`leaf-bodies.ts` unmounts inactive tabs).
 */
import type { LivePageSortSpec } from "@real-bot/protocol";
import { state } from "../../lib/reactive.ts";

export type LinkedViewState = {
  query: string;
  filters: Record<string, string[]>;
  sort: LivePageSortSpec | null;
  selectedKey: string | null;
  selectedKeys: string[];
  detailOpen: boolean;
};

export type LivePageUiState = {
  linked: Record<string, LinkedViewState>;
  sections: Record<string, boolean>;
  tabs: Record<string, number>;
  /**
   * Any other block's view state, by a key the block names (ADR 0120, addendum 2): a form's
   * values (`form:<id>:<field>`), a filter's range, the open accordion item, a calendar's month, a
   * tree's open rows, a gallery's picture. In the window only: never written to a file or the daemon.
   */
  values: Record<string, unknown>;
};

const EMPTY_LINKED: LinkedViewState = {
  query: "",
  filters: {},
  sort: null,
  selectedKey: null,
  selectedKeys: [],
  detailOpen: false,
};

const store = state<Readonly<Record<string, LivePageUiState>>>({});

const EMPTY_PAGE: LivePageUiState = { linked: {}, sections: {}, tabs: {}, values: {} };

function ensurePage(pageKey: string): LivePageUiState {
  return store.get()[pageKey] ?? EMPTY_PAGE;
}

export function linkedStateOf(pageKey: string, nodeId: string): LinkedViewState {
  return ensurePage(pageKey).linked[nodeId] ?? EMPTY_LINKED;
}

export function patchLinkedState(
  pageKey: string,
  nodeId: string,
  patch: Partial<LinkedViewState>,
): void {
  const cur = store.get();
  const page = cur[pageKey] ?? EMPTY_PAGE;
  const prev = page.linked[nodeId] ?? EMPTY_LINKED;
  store.set({
    ...cur,
    [pageKey]: {
      ...page,
      linked: {
        ...page.linked,
        [nodeId]: { ...prev, ...patch },
      },
    },
  });
}

export function sectionCollapsedOf(pageKey: string, sectionKey: string, defaultCollapsed: boolean): boolean {
  const map = ensurePage(pageKey).sections;
  return sectionKey in map ? map[sectionKey]! : defaultCollapsed;
}

export function setSectionCollapsed(pageKey: string, sectionKey: string, collapsed: boolean): void {
  const cur = store.get();
  const page = cur[pageKey] ?? EMPTY_PAGE;
  store.set({
    ...cur,
    [pageKey]: {
      ...page,
      sections: { ...page.sections, [sectionKey]: collapsed },
    },
  });
}

export function activeTabIndexOf(pageKey: string, tabsKey: string): number {
  return ensurePage(pageKey).tabs[tabsKey] ?? 0;
}

export function setActiveTabIndex(pageKey: string, tabsKey: string, index: number): void {
  const cur = store.get();
  const page = cur[pageKey] ?? EMPTY_PAGE;
  store.set({
    ...cur,
    [pageKey]: {
      ...page,
      tabs: { ...page.tabs, [tabsKey]: index },
    },
  });
}

/** A block's view state under `key`, or `fallback` while it has none. */
export function blockValueOf<T>(pageKey: string, key: string, fallback: T): T {
  const values = ensurePage(pageKey).values ?? {};
  return key in values ? (values[key] as T) : fallback;
}

export function setBlockValue(pageKey: string, key: string, value: unknown): void {
  const cur = store.get();
  const page = cur[pageKey] ?? EMPTY_PAGE;
  store.set({ ...cur, [pageKey]: { ...page, values: { ...(page.values ?? {}), [key]: value } } });
}

export function clearLivePageUiState(pageKey: string): void {
  const cur = store.get();
  if (!(pageKey in cur)) return;
  const next = { ...cur };
  delete next[pageKey];
  store.set(next);
}
