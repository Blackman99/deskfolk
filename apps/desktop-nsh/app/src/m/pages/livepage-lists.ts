/**
 * Which live pages the desktop's lists show (ADR 0120, addendum 1), the way `terminal-tabs.ts` says
 * which terminal sessions they show. A page is open, closed or removed (`LivePageState`); being in a
 * tab is the window's business:
 * - 可接回: open pages no tab shows — their tab was closed, or they never auto-opened;
 * - 已关闭: pages ended with 结束, to open again;
 * - a removed page is on neither; its chip under the reply opens it again.
 *
 * A tab is matched to its records by path, as opening one does (`pane-open.ts`): the same path is
 * the same file, whichever conversation presented it.
 */
import { isLivePageHtmlFilename, livePageStateOf, type LivePageRecord } from "@real-bot/protocol";
import { baseName } from "../paths.ts";
import { allLeaves } from "../workbench/layout-tree.ts";
import type { WorkbenchLayout } from "../workbench/layout-types.ts";
import { contentOfTab, contentToParams } from "../workbench/pane-content.ts";

/** A page's path as a livepage tab carries it. */
export function livePageTabPath(path: string): string {
  return contentToParams({ kind: "livepage", sessionId: null, path }).path ?? path;
}

/** The paths the layout's livepage tabs show, tiled and floating. */
export function livePagePathsIn(layout: WorkbenchLayout): Set<string> {
  const paths = new Set<string>();
  for (const leaf of allLeaves(layout)) {
    for (const tab of leaf.tabs) {
      if (tab.kind !== "livepage") continue;
      const content = contentOfTab(tab);
      if (content?.kind === "livepage") paths.add(livePageTabPath(content.path));
    }
  }
  return paths;
}

/** 可接回: open pages no tab shows, newest shown first (the list's own order). */
export function reattachableLivePages(list: readonly LivePageRecord[], shown: ReadonlySet<string>): LivePageRecord[] {
  return list.filter((row) => livePageStateOf(row) === "open" && !shown.has(livePageTabPath(row.path)));
}

/** 已关闭: pages ended with 结束, the latest ended first. */
export function closedLivePages(list: readonly LivePageRecord[]): LivePageRecord[] {
  return list
    .filter((row) => livePageStateOf(row) === "closed")
    .sort((a, b) => ((a.state_at ?? "") < (b.state_at ?? "") ? 1 : (a.state_at ?? "") > (b.state_at ?? "") ? -1 : 0));
}

/**
 * Every record the window knows: the lists', then the opened conversations' — a removed page is on
 * no list, and only its conversation still has it, for its chip.
 */
export function knownLivePages(list: readonly LivePageRecord[], opened: readonly LivePageRecord[]): LivePageRecord[] {
  const listed = new Set(list.map((row) => row.id));
  return [...list, ...opened.filter((row) => !listed.has(row.id))];
}

/**
 * The records a livepage tab stands for: its own conversation's, else every one of the same file
 * (a tab opened from a Bot↔Bot popup carries the conversation under it). Empty for a page file
 * opened on its own, which no agent presented.
 */
export function livePageRecordsFor(list: readonly LivePageRecord[], sessionId: string | null, path: string): LivePageRecord[] {
  const at = livePageTabPath(path);
  const same = list.filter((row) => livePageTabPath(row.path) === at);
  const own = sessionId ? same.filter((row) => row.session_id === sessionId) : [];
  return own.length > 0 ? own : same;
}

/** What a list row calls a page: its title; an HTML page, whose title the app never trusts, its file name. */
export function livePageName(row: Pick<LivePageRecord, "path" | "title">, fallback: string): string {
  if (isLivePageHtmlFilename(row.path)) return baseName(row.path) || row.path;
  return row.title.trim() || baseName(row.path) || fallback;
}

/** Whether a list row matches what was typed in the + menu's field: its name, its conversation's, or its path. */
export function livePageMatches(row: LivePageRecord, sessionName: string, needle: string, fallback: string): boolean {
  if (!needle) return true;
  return `${livePageName(row, fallback)} ${sessionName} ${row.path}`.toLowerCase().includes(needle);
}
