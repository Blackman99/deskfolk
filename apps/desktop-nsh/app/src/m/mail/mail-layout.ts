import { persistedWidth } from "../storage.ts";

export const MAIL_SIDEBAR_WIDTH_KEY = "real-bot-mail-sidebar-width";
export const MAIL_LIST_WIDTH_KEY = "real-bot-mail-list-width";

export const MAIL_SIDEBAR_MIN = 150;
export const MAIL_SIDEBAR_DEFAULT = 205;
export const MAIL_SIDEBAR_MAX = 360;

export const MAIL_LIST_MIN = 200;
export const MAIL_LIST_DEFAULT = 290;
export const MAIL_LIST_MAX = 560;

/** Minimum width kept for the reading pane when the mail pane has room for all three columns. */
export const MAIL_READER_MIN = 260;

/** Combined width of the two 1px vertical split handles between the three columns. */
const DIVIDERS_WIDTH = 2;

const sidebarWidth = persistedWidth({
  key: MAIL_SIDEBAR_WIDTH_KEY,
  min: MAIL_SIDEBAR_MIN,
  default: MAIL_SIDEBAR_DEFAULT,
  max: MAIL_SIDEBAR_MAX,
  ratio: 0.34,
});

const listWidth = persistedWidth({
  key: MAIL_LIST_WIDTH_KEY,
  min: MAIL_LIST_MIN,
  default: MAIL_LIST_DEFAULT,
  max: MAIL_LIST_MAX,
  ratio: 0.48,
});

export function loadMailSidebarWidth(): number {
  return sidebarWidth.load();
}

export function saveMailSidebarWidth(w: number): void {
  sidebarWidth.save(w);
}

export function loadMailListWidth(): number {
  return listWidth.load();
}

export function saveMailListWidth(w: number): void {
  listWidth.save(w);
}

/** Clamps a dragged sidebar width while preserving the current list width and the reader's floor. */
export function clampMailSidebarDrag(target: number, currentList: number, paneWidth?: number): number {
  const base = sidebarWidth.clamp(target, paneWidth);
  if (paneWidth === undefined || !Number.isFinite(paneWidth) || paneWidth <= 0) return base;
  const maxForReader = Math.max(MAIL_SIDEBAR_MIN, Math.floor(paneWidth - currentList - MAIL_READER_MIN - DIVIDERS_WIDTH));
  return Math.min(base, maxForReader);
}

/** Clamps a dragged thread-list width while preserving the current sidebar width and the reader's floor. */
export function clampMailListDrag(target: number, currentSidebar: number, paneWidth?: number): number {
  const base = listWidth.clamp(target, paneWidth);
  if (paneWidth === undefined || !Number.isFinite(paneWidth) || paneWidth <= 0) return base;
  const maxForReader = Math.max(MAIL_LIST_MIN, Math.floor(paneWidth - currentSidebar - MAIL_READER_MIN - DIVIDERS_WIDTH));
  return Math.min(base, maxForReader);
}

/** Resolves laid-out sidebar and list widths together so the reading pane never collapses. */
export function resolveMailColumns(preferredSidebar: number, preferredList: number, paneWidth?: number): { sidebar: number; list: number } {
  const sidebar = sidebarWidth.clamp(preferredSidebar, paneWidth);
  const list = clampMailListDrag(preferredList, sidebar, paneWidth);
  return { sidebar, list };
}
