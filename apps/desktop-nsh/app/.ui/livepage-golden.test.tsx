/**
 * The reference live pages at five widths (ADR 0120 addendum 2): each block lays out from its own
 * width — a 12-column ledger folds columns before it turns into cards, a page whose body is one
 * table gives it the window's height, a split sits side by side only with room for its detail, and
 * cards carry sorting and filtering in a sheet.
 */
import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

const LEDGER_IDS = Array.from({ length: 200 }, (_, i) => `L${String(i + 1).padStart(3, "0")}`);

async function openPage(page: string, width: number, height: number) {
  const app = await openStory("livepage-golden", { width, height }, { page });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });
  await app.waitFor("id:livepage-title", { timeout: 10_000 });
  return app;
}

test("ledger at 1920: a fill page, every column shown", async () => {
  const app = await openPage("ledger", 1920, 1080);
  expect(app.shows("id:livepage-lead-fill")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-asset")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-note")).toBe(true);
  expect(app.texts().some((t) => t.includes("另") && t.includes("列"))).toBe(false);
});

test("ledger at 1440×900: the table takes the window's height — at least 15 rows, still virtual", async () => {
  const app = await openPage("ledger", 1440, 900);
  await app.waitFor("id:livepage-list-ledger");
  const shown = LEDGER_IDS.filter((id) => app.shows(`id:livepage-row-${id}`)).length;
  expect(shown).toBeGreaterThanOrEqual(15);
  expect(shown).toBeLessThan(200);
});

test("ledger: searched down to a few rows they all show at full height; cleared, it is a virtual list again", async () => {
  const app = await openPage("ledger", 1200, 820);
  await app.waitFor("id:livepage-list-ledger");
  const shownBefore = LEDGER_IDS.filter((id) => app.shows(`id:livepage-row-${id}`)).length;
  expect(shownBefore).toBeLessThan(200);
  // Asset names end in the row number: "-00" matches the first nine rows only.
  await app.type("id:livepage-search-ledger", "-00");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("显示 9 / 200")));
  const few = LEDGER_IDS.slice(0, 9);
  for (const id of few) expect(app.shows(`id:livepage-row-${id}`)).toBe(true);
  await app.press("id:livepage-clear-filters-ledger");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("共 200 条")));
  const shownAfter = LEDGER_IDS.filter((id) => app.shows(`id:livepage-row-${id}`)).length;
  expect(shownAfter).toBeGreaterThanOrEqual(15);
  expect(shownAfter).toBeLessThan(200);
});

test("ledger at 840: still a table, the low-priority and last columns folded under each row", async () => {
  const app = await openPage("ledger", 840, 760);
  expect(app.shows("id:livepage-col-ledger-asset")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-status")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-note")).toBe(false);
  expect(app.shows("id:livepage-col-ledger-report")).toBe(false);
  expect(app.texts().some((t) => t.includes("另") && t.includes("列"))).toBe(true);
  expect(app.shows("id:livepage-sheet-open-ledger")).toBe(false);
});

test("ledger at 560: four columns left, a table rather than cards", async () => {
  const app = await openPage("ledger", 560, 760);
  expect(app.shows("id:livepage-col-ledger-asset")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-score")).toBe(true);
  expect(app.shows("id:livepage-col-ledger-owner")).toBe(false);
});

test("ledger at 360: cards, sorted and filtered from the sheet", async () => {
  const app = await openPage("ledger", 360, 800);
  expect(app.shows("id:livepage-col-ledger-asset")).toBe(false);
  // Cards show every field: no "N more columns" beside the count.
  expect(app.texts().some((t) => t.includes("另") && t.includes("列"))).toBe(false);
  await app.waitFor("id:livepage-sheet-open-ledger");
  await app.press("id:livepage-sheet-open-ledger");
  await app.waitFor("id:livepage-sheet-ledger", { timeout: 10_000 });
  // Lowest score first by the page's own sort; flip it from the sheet.
  await app.press("id:livepage-sort-ledger-score");
  await app.waitUntil(() => app.texts().some((t) => t.includes("得分：从大到小") || t.includes("得分：从小到大")));
  await app.press("id:livepage-sheet-filter-status-异常");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("显示 ")));
});

test("inventory: a document page; sections and tabs keep their state by id", async () => {
  const app = await openPage("inventory", 1200, 820);
  expect(app.shows("id:livepage-lead-document")).toBe(true);
  // The collapsed services section opens; the tabs switch.
  await app.press("id:livepage-section-root.2");
  await app.waitFor("id:livepage-linked-services");
  await app.press("id:livepage-tab-root.3.0-1");
  await app.waitFor("id:livepage-linked-test-only");
});

test("comparison: side by side at 1200, one at a time at 600", async () => {
  const wide = await openPage("comparison", 1200, 820);
  expect(wide.texts()).toContain("点选左侧一条记录查看详情");
  const narrow = await openPage("comparison", 600, 820);
  expect(narrow.texts()).not.toContain("点选左侧一条记录查看详情");
  await narrow.press("id:livepage-row-b");
  await narrow.waitFor("id:livepage-detail-back-options");
});

test("checklist at 390: a grouped list; a row's detail opens over it and its back button returns", async () => {
  const app = await openPage("checklist", 390, 844);
  await app.waitFor("id:livepage-group-发布前");
  expect(app.shows("id:livepage-sheet-open-checklist")).toBe(true);
  await app.press("id:livepage-row-k2");
  await app.waitFor("id:livepage-detail-back-checklist");
  await app.press("id:livepage-detail-back-checklist");
  await app.waitFor("id:livepage-row-k2");
});
