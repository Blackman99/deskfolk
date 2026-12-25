import { describe, expect, test } from "bun:test";
import {
  clampMailListDrag,
  clampMailSidebarDrag,
  loadMailListWidth,
  loadMailSidebarWidth,
  MAIL_LIST_DEFAULT,
  MAIL_LIST_MAX,
  MAIL_LIST_MIN,
  MAIL_LIST_WIDTH_KEY,
  MAIL_READER_MIN,
  MAIL_SIDEBAR_DEFAULT,
  MAIL_SIDEBAR_MAX,
  MAIL_SIDEBAR_MIN,
  MAIL_SIDEBAR_WIDTH_KEY,
  resolveMailColumns,
  saveMailListWidth,
  saveMailSidebarWidth,
} from "./mail-layout.ts";

describe("mail column layout persistence and clamping", () => {
  test("returns defaults when nothing is stored and persists clamped widths", () => {
    localStorage.removeItem(MAIL_SIDEBAR_WIDTH_KEY);
    localStorage.removeItem(MAIL_LIST_WIDTH_KEY);
    expect(loadMailSidebarWidth()).toBe(MAIL_SIDEBAR_DEFAULT);
    expect(loadMailListWidth()).toBe(MAIL_LIST_DEFAULT);

    saveMailSidebarWidth(260);
    saveMailListWidth(360);
    expect(loadMailSidebarWidth()).toBe(260);
    expect(loadMailListWidth()).toBe(360);

    saveMailSidebarWidth(20);
    expect(loadMailSidebarWidth()).toBe(MAIL_SIDEBAR_MIN);
    saveMailSidebarWidth(999);
    expect(loadMailSidebarWidth()).toBe(MAIL_SIDEBAR_MAX);

    saveMailListWidth(50);
    expect(loadMailListWidth()).toBe(MAIL_LIST_MIN);
    saveMailListWidth(999);
    expect(loadMailListWidth()).toBe(MAIL_LIST_MAX);

    localStorage.removeItem(MAIL_SIDEBAR_WIDTH_KEY);
    localStorage.removeItem(MAIL_LIST_WIDTH_KEY);
  });

  test("dragging either split respects column bounds and keeps room for the reading pane", () => {
    // 1100px pane: plenty of room up to the column ratio/max caps.
    expect(clampMailSidebarDrag(280, 290, 1100)).toBe(280);
    expect(clampMailSidebarDrag(50, 290, 1100)).toBe(MAIL_SIDEBAR_MIN);
    expect(clampMailSidebarDrag(600, 290, 1100)).toBe(MAIL_SIDEBAR_MAX);

    expect(clampMailListDrag(420, 205, 1100)).toBe(420);
    expect(clampMailListDrag(80, 205, 1100)).toBe(MAIL_LIST_MIN);
    expect(clampMailListDrag(700, 205, 1100)).toBe(Math.floor(1100 * 0.48));

    // 760px pane with list=340: dragging sidebar right stops so reader keeps MAIL_READER_MIN (260).
    const maxSidebar = 760 - 340 - MAIL_READER_MIN - 2;
    expect(clampMailSidebarDrag(300, 340, 760)).toBe(maxSidebar);

    // 760px pane with sidebar=240: dragging list right stops so reader keeps MAIL_READER_MIN (260).
    const maxList = 760 - 240 - MAIL_READER_MIN - 2;
    expect(clampMailListDrag(400, 240, 760)).toBe(maxList);
  });

  test("resolveMailColumns shrinks the list when a pane narrows while keeping valid minimums", () => {
    const resolved = resolveMailColumns(260, 420, 760);
    expect(resolved.sidebar).toBe(Math.floor(760 * 0.34));
    expect(resolved.sidebar + resolved.list + MAIL_READER_MIN + 2).toBeLessThanOrEqual(760);

    // Extremely narrow pane still yields valid >= min widths (never negative/NaN).
    const tiny = resolveMailColumns(260, 420, 400);
    expect(tiny.sidebar).toBe(MAIL_SIDEBAR_MIN);
    expect(tiny.list).toBe(MAIL_LIST_MIN);
  });
});
