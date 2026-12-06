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

function ensurePage(pageKey: string): LivePageUiState {
  return store.get()[pageKey] ?? { linked: {}, sections: {}, tabs: {} };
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
  const page = cur[pageKey] ?? { linked: {}, sections: {}, tabs: {} };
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
  const page = cur[pageKey] ?? { linked: {}, sections: {}, tabs: {} };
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
  const page = cur[pageKey] ?? { linked: {}, sections: {}, tabs: {} };
  store.set({
    ...cur,
    [pageKey]: {
      ...page,
      tabs: { ...page.tabs, [tabsKey]: index },
    },
  });
}

export function clearLivePageUiState(pageKey: string): void {
  const cur = store.get();
  if (!(pageKey in cur)) return;
  const next = { ...cur };
  delete next[pageKey];
  store.set(next);
}
