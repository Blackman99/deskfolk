import { rawState } from "../../lib/reactive";
import {
  cleanSidebarOrder,
  emptySidebarOrder,
  loadSidebarOrder,
  reorderBots,
  reorderProjectDirs,
  reorderProjectSessions,
  saveSidebarOrder,
  type SidebarOrder,
} from "./sidebar-order.ts";

const state = rawState<SidebarOrder>(loadSidebarOrder());

function commit(next: SidebarOrder | null): boolean {
  if (!next) return false;
  state.set(next);
  saveSidebarOrder(next);
  return true;
}

/**
 * Reactive manual order for the sidebar and folded rail, backed by local storage.
 * Shared across Sidebar and SidebarRail so folding keeps the exact same arrangement.
 */
export const sidebarOrder = {
  get current(): SidebarOrder {
    return state.get();
  },
  moveBot(visibleBotIds: readonly string[], draggedId: string, insertIndex: number): boolean {
    return commit(reorderBots(state.get(), visibleBotIds, draggedId, insertIndex));
  },
  moveProjectDir(visibleDirs: readonly string[], draggedDir: string, insertIndex: number): boolean {
    return commit(reorderProjectDirs(state.get(), visibleDirs, draggedDir, insertIndex));
  },
  moveProjectSession(dir: string, visibleSessionIds: readonly string[], draggedId: string, insertIndex: number): boolean {
    return commit(reorderProjectSessions(state.get(), dir, visibleSessionIds, draggedId, insertIndex));
  },
  clean(validSessionIds: ReadonlySet<string>, validDirs: ReadonlySet<string>): void {
    const res = cleanSidebarOrder(state.get(), validSessionIds, validDirs);
    if (res.changed) commit(res.order);
  },
  reload(): void {
    state.set(loadSidebarOrder());
  },
  reset(): void {
    const empty = emptySidebarOrder();
    state.set(empty);
    saveSidebarOrder(empty);
  },
};
