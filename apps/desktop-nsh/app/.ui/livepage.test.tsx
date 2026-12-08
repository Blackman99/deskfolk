/** Headless UI tests for LivePageView (ADR 0120): filters, split master-detail, narrow drill-down, quote-to-composer, and stale-reload resilience. */
import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

test("wide: renders metrics, grouped rows, facet filters, split detail, quote-to-composer, and stale-reload fallback", async () => {
  const app = await openStory("livepage", { width: 1200, height: 820 });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });
  await app.waitFor("id:livepage-title", { timeout: 10_000 });

  expect(app.texts()).toContain("测试环境未上生产功能点盘点");
  expect(app.texts()).toContain("title:测试环境未上生产功能点盘点");
  expect(app.shows("id:livepage-row-f1")).toBe(true);
  expect(app.shows("id:livepage-row-f3")).toBe(true);

  // Filter by risk = high -> only f1 and f4 remain.
  await app.press("id:livepage-filter-risk-high");
  await app.waitUntil(() => !app.shows("id:livepage-row-f3"));
  expect(app.shows("id:livepage-row-f1")).toBe(true);
  expect(app.shows("id:livepage-row-f4")).toBe(true);

  // Clear filters restores all 4 rows.
  await app.press("id:livepage-clear-filters-staging-features");
  await app.waitFor("id:livepage-row-f3");

  // Selecting a row populates the split detail panel and its quote action fills the session draft.
  await app.press("id:livepage-row-f1");
  await app.waitUntil(() => app.texts().some((t) => t.includes("DB migration")));
  await app.press("id:livepage-action-root.1.detail.1-0");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("draft:") && t.includes("新版多币种结算与汇率锁单")));

  // Expanding collapsed section shows both markdown and graceful fallback for unknown block.
  await app.press("id:livepage-section-root.2");
  await app.waitUntil(() => app.texts().some((t) => t.includes("future_widget")));

  // Corrupting the file mid-write keeps the last valid view and displays the stale notice.
  await app.press("id:story-lp-corrupt");
  await app.waitFor("id:livepage-stale-notice");
  expect(app.shows("id:livepage-row-f1")).toBe(true);
  await app.press("id:story-lp-restore");
  await app.waitUntil(() => !app.shows("id:livepage-stale-notice"));
});

test("narrow: split view drills down into detail and returns cleanly via Back", async () => {
  const app = await openStory("livepage", { width: 390, height: 844 });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });
  await app.waitFor("id:livepage-row-f2", { timeout: 10_000 });

  await app.press("id:livepage-row-f2");
  await app.waitFor("id:livepage-detail-back-staging-features", { timeout: 10_000 });
  expect(app.shows("id:livepage-row-f2")).toBe(false);

  await app.press("id:livepage-detail-back-staging-features");
  await app.waitFor("id:livepage-row-f2", { timeout: 10_000 });
});

test("html escape hatch: gates on setting at render time, degrades without local macOS host, and draws app-owned header", async () => {
  const app = await openStory("livepage", { width: 1000, height: 760 });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });

  await app.press("id:story-lp-mode-html");
  await app.waitFor("id:livepage-html-root", { timeout: 10_000 });
  expect(app.shows("id:livepage-html-disabled")).toBe(true);
  expect(app.shows("id:livepage-html-webview")).toBe(false);
  expect(app.texts()).toContain("pricing-calc.html");
  expect(app.texts()).toContain("· Release Review");

  // Enabling the switch while api=null (non-local host) still degrades instead of mounting WebView.
  await app.press("id:story-lp-html-toggle");
  await app.waitFor("id:livepage-html-degraded", { timeout: 10_000 });
  expect(app.shows("id:livepage-html-webview")).toBe(false);
});

test("pictures: clicking an image or gallery item enlarges it in the lightbox without opening the artifact preview", async () => {
  const app = await openStory("livepage", { width: 1000, height: 760 });
  await app.waitFor("id:livepage-view", { timeout: 15_000 });

  await app.press("id:story-lp-mode-pictures");
  await app.waitFor("id:livepage-image-box-root.0-open", { timeout: 10_000 });

  // Clicking the image block opens the lightbox directly and never triggers onOpenFile.
  await app.press("id:livepage-image-box-root.0-open");
  await app.waitFor("id:msg-image-lightbox", { timeout: 10_000 });
  await app.waitFor("id:msg-image-full", { timeout: 10_000 });
  expect(app.texts()).toContain("file:");

  // Close the lightbox, then verify gallery picture click also maximizes directly.
  await app.press("id:msg-image-full");
  await app.waitUntil(() => !app.shows("id:msg-image-lightbox"), { timeout: 10_000 });

  await app.waitFor("id:livepage-gallery-picture-root.1-open", { timeout: 10_000 });
  await app.press("id:livepage-gallery-picture-root.1-open");
  await app.waitFor("id:msg-image-lightbox", { timeout: 10_000 });
  expect(app.texts()).toContain("file:");
});
