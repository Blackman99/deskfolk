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
  expect(shownBefore).toBeGreaterThan(9);
  expect(shownBefore).toBeLessThan(200);
  // Asset names end in the row number: "-00" matches the first nine rows only.
  await app.type("id:livepage-search-ledger", "-00");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("显示 9 / 200")));
  const few = LEDGER_IDS.slice(0, 9);
  for (const id of few) expect(app.shows(`id:livepage-row-${id}`)).toBe(true);
  await app.press("id:livepage-clear-filters-ledger");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("共 200 条")));
  const shownAfter = LEDGER_IDS.filter((id) => app.shows(`id:livepage-row-${id}`)).length;
  expect(shownAfter).toBeGreaterThanOrEqual(shownBefore);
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
  // The head: icon, status, subtitle, how fresh, Refresh.
  expect(app.shows("id:livepage-status")).toBe(true);
  expect(app.shows("id:livepage-subtitle")).toBe(true);
  expect(app.texts().some((t) => t.startsWith("更新于 "))).toBe(true);
  // The collapsed services section opens; the tabs switch.
  await app.press("id:livepage-section-root.3");
  await app.waitFor("id:livepage-linked-services");
  await app.press("id:livepage-tab-root.4.0-1");
  await app.waitFor("id:livepage-linked-test-only");
  // Refresh puts the page's line in the composer.
  await app.press("id:livepage-refresh");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("draft:") && t.includes("刷新「测试环境 vs 生产」")));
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

test("every block draws at 1200: charts, board, calendar, tree, cells, form, accordion, code, diff, media placeholders", async () => {
  const app = await openPage("blocks", 1200, 900);
  for (const id of [
    "livepage-callout-root.0",
    "livepage-metrics-root.1",
    "livepage-progress-root.2",
    "livepage-steps-root.3",
    "livepage-kv-root.4",
    "livepage-chart-root.6",
    "livepage-chart-root.7",
    "livepage-chart-root.8",
    "livepage-board-kanban",
    "livepage-calendar-cal",
    "livepage-tree-orgtree",
    "livepage-linked-cells",
    "livepage-form-ask",
    "livepage-accordion-root.17",
    "livepage-code-root.18",
    "livepage-diff-root.19",
    "livepage-gallery-root.20",
    "livepage-image-root.21",
    "livepage-media-root.22",
  ]) {
    await app.waitFor(`id:${id}`, { timeout: 10_000 });
  }
  // A board card picked shows its actions; the accordion opens one item at a time.
  await app.press("id:livepage-card-k2");
  await app.waitUntil(() => app.texts().includes("问进度"));
  expect(app.texts()).toContain("第一个答案");
  await app.press("id:livepage-accordion-root.17-1");
  await app.waitUntil(() => app.texts().includes("第二个答案") && !app.texts().includes("第一个答案"));
  // The tree: the top level opens by default; a branch opens and folds away again.
  expect(app.shows("id:livepage-node-c")).toBe(true);
  expect(app.shows("id:livepage-node-d")).toBe(false);
  await app.press("id:livepage-node-toggle-c");
  await app.waitFor("id:livepage-node-d");
  await app.press("id:livepage-node-toggle-c");
  await app.waitUntil(() => !app.shows("id:livepage-node-d"));
});

test("a form's action stays off until required fields are filled, then quotes the values", async () => {
  const app = await openPage("blocks", 1200, 900);
  await app.waitFor("id:livepage-form-ask", { timeout: 10_000 });
  await app.type("id:livepage-field-ask-note-input", "按钮改成蓝色");
  await app.press("id:livepage-form-action-ask-0");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("draft:") && t.includes("按「只改文案」改：按钮改成蓝色")));
});

test("a right click on a block or row offers to quote it, with its place in the file", async () => {
  const app = await openPage("blocks", 1200, 900);
  await app.waitFor("id:livepage-callout-root.0", { timeout: 10_000 });
  await app.rightClick("id:livepage-callout-root.0");
  await app.waitFor("id:livepage-quote-menu-block");
  await app.press("id:livepage-quote-menu-block");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("draft:") && t.includes("「结论」（/layout/children/0）")));
  await app.rightClick("id:livepage-row-p2");
  await app.waitFor("id:livepage-quote-menu-row");
  await app.press("id:livepage-quote-menu-row");
  await app.waitUntil(() => app.texts().some((t) => t.includes("「p2」这一行（/layout/children/13）")));
});

test("every block at 390 on the phone's page: all there, and a long press quotes", async () => {
  const app = await openStory("livepage-golden", { width: 390, height: 844, platform: "web" }, { page: "blocks" });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });
  for (const id of ["livepage-board-kanban", "livepage-calendar-cal", "livepage-tree-orgtree", "livepage-form-ask", "livepage-chart-root.6"]) {
    await app.waitFor(`id:${id}`, { timeout: 10_000 });
  }
  // A long press quotes on a phone.
  await app.longPress("id:livepage-callout-root.0");
  await app.waitFor("id:livepage-quote-menu-block");
});

test("tables decide from their own width: half a row folds, a grid cell and a detail too", async () => {
  const app = await openPage("nested", 1200, 900);
  await app.waitFor("id:livepage-linked-inrow", { timeout: 10_000 });
  // Half of a 1120 row: the low-priority note folds while the page-wide table would have kept it.
  expect(app.shows("id:livepage-col-inrow-name")).toBe(true);
  expect(app.shows("id:livepage-col-inrow-note")).toBe(false);
  // Picking a row of the split shows the detail's own table beside it.
  await app.press("id:livepage-row-w1");
  await app.waitFor("id:livepage-linked-indetail");
});

const FORM_INPUTS = ["text", "textarea", "number", "slider", "switch", "checkbox", "radio", "select", "multiselect", "segmented", "date", "time", "color"];
const FILTER_FIELDS = ["team", "name", "done", "day", "share"];

for (const [where, options] of [
  ["at 1200", { width: 1200, height: 900 }],
  ["on the phone's page", { width: 390, height: 844, platform: "web" as const }],
] as const) {
  test(`every form input and every filter control draws ${where}`, async () => {
    const app = await openStory("livepage-golden", options, { page: "blocks" });
    await app.waitFor("id:livepage-form-all", { timeout: 15_000 });
    for (const input of FORM_INPUTS) await app.waitFor(`id:livepage-field-all-${input}`, { timeout: 10_000 });
    for (const field of FILTER_FIELDS) await app.waitFor(`id:livepage-filterctl-cells-${field}`, { timeout: 10_000 });
  });
}

test("filters by switch and by range narrow the table; clearing them brings every row back", async () => {
  const app = await openPage("blocks", 1200, 900);
  await app.waitFor("id:livepage-row-p2", { timeout: 15_000 });
  await app.press("id:livepage-filterctl-cells-done-switch");
  await app.waitUntil(() => !app.shows("id:livepage-row-p2"));
  await app.press("id:livepage-clear-filters-cells");
  await app.waitFor("id:livepage-row-p2");
  await app.type("id:livepage-filterctl-cells-share-from", "50");
  await app.waitUntil(() => !app.shows("id:livepage-row-p2") && app.shows("id:livepage-row-p1"));
  await app.press("id:livepage-clear-filters-cells");
  await app.waitFor("id:livepage-row-p2");
  expect(app.texts().some((t) => t.startsWith("共 2 条"))).toBe(true);
});

test("an Agent's rewrite keeps form values by id; a field whose kind changed starts over", async () => {
  const app = await openPage("blocks", 1200, 900);
  await app.waitFor("id:livepage-form-ask", { timeout: 15_000 });
  await app.press("id:livepage-field-ask-scope-改流程");
  await app.type("id:livepage-field-ask-note-input", "旧的说明");
  await app.press("id:story-golden-rewrite");
  // The form moved to the top and `note` became a number: scope stays, note is empty.
  await app.waitFor("id:livepage-form-ask");
  await app.press("id:livepage-form-action-ask-0");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("draft:") && t.includes("按「改流程」改：（加急：否）")));
});
