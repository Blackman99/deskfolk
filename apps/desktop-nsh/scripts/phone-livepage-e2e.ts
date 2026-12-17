/**
 * Phone web E2E steps for Live pages (ADR 0120):
 * 1. Tapping a native `*.page.json` chip under a reply opens a full-screen NSH native live page;
 *    its table is cards that sort from a sheet Back puts away first, a row's detail opens over the
 *    list and Back returns to the list (ADR 0120, addendum 2); then Back returns cleanly to the
 *    conversation (and next Back to the roster in Chromium).
 * 2. Tapping an `.html` live page chip opens the app-owned header + degradation notice without
 *    mounting a `<WebView>`, and Back returns cleanly.
 */
import type { Locator, Page } from "../../../node_modules/.pnpm/node_modules/playwright-core";

export type PhoneLivePageE2eDeps = {
  page: Page;
  origin: string;
  writerDirect: string;
  row: Locator;
  nativeId: string;
  htmlId: string;
  testid: (page: Page, id: string) => Locator;
  until: <T>(what: string, ms: number, probe: () => Promise<T | undefined | null | false> | T | undefined | null | false) => Promise<T>;
  onTop: (page: Page, id: string) => Promise<boolean>;
  shownIn: (page: Page, containerId: string, text: string) => Promise<boolean>;
  back: () => Promise<void>;
  backTwice: (what: string, first: string, second: string) => Promise<boolean>;
  present: (id: string) => string;
  absent: (id: string) => string;
  shot: (name: string) => string;
  step: (line: string) => void;
};

export async function verifyPhoneLivePages(d: PhoneLivePageE2eDeps): Promise<void> {
  const { page, origin, writerDirect, row, nativeId, htmlId, testid, until, onTop, shownIn, back, backTwice, present, absent, shot, step } = d;

  // 1. Native *.page.json live page chip -> full-screen native live page -> Back twice
  const nativeChip = testid(page, `livepage-chip-${nativeId}`);
  await nativeChip.waitFor({ timeout: 15_000 });
  await nativeChip.tap();
  await until("native live page over the conversation", 15_000, () => onTop(page, "preview-sheet"));
  await testid(page, "livepage-view").waitFor({ timeout: 15_000 });
  await until("native live page content", 15_000, () => shownIn(page, "livepage-view", "多币种结算"));
  await page.screenshot({ path: shot("3c-livepage-native") });

  // The table is cards on a phone: sorting and filtering come from a sheet, which Back puts away
  // before the page (ADR 0120, addendum 2).
  await testid(page, "livepage-sheet-open-l1").tap();
  await until("sort and filter sheet over the live page", 10_000, () => onTop(page, "livepage-sheet-l1"));
  await testid(page, "livepage-sort-l1-age").tap();
  await until("sorted by days waiting", 10_000, () => shownIn(page, "livepage-sheet-l1", "滞留天数：从小到大"));
  await page.screenshot({ path: shot("3c-livepage-sheet") });
  await back();
  await until("Back puts the sheet away and keeps the page", 10_000, async () =>
    (await testid(page, "livepage-sheet-l1").count()) === 0 && (await testid(page, "livepage-view").count()) > 0,
  );
  step("a live page's table on the phone sorts from its sheet, and Back puts the sheet away first");

  // A row's detail is a page of its own over the list: Back returns to the list, not the conversation.
  await testid(page, "livepage-row-f2").tap();
  await testid(page, "livepage-detail-back-l1").waitFor({ timeout: 10_000 });
  await until("the row's detail", 10_000, () => shownIn(page, "livepage-detail-l1", "周舟"));
  await back();
  await until("Back from a row's detail returns to the list", 10_000, async () =>
    (await testid(page, "livepage-detail-back-l1").count()) === 0 &&
    (await testid(page, "livepage-row-f2").count()) > 0 &&
    (await testid(page, "preview-sheet").count()) > 0,
  );
  step("a live page row's detail opens over the list on the phone and Back returns to the list");

  // The blocks under the split draw on the phone's page: a chart on a Canvas, a tree, a calendar,
  // a board, a picture read over the relay, a form (ADR 0120, addendum 2).
  for (const id of ["livepage-chart-root.1", "livepage-tree-org", "livepage-calendar-cal", "livepage-board-risk", "livepage-gallery-root.5", "livepage-form-ask"]) {
    const block = testid(page, id);
    await block.waitFor({ state: "attached", timeout: 15_000 });
    await block.scrollIntoViewIfNeeded();
    await block.waitFor({ timeout: 10_000 });
  }
  await until("the gallery's picture came over the relay", 20_000, async () =>
    !(await shownIn(page, "livepage-gallery-root.5", "图片读不出来")) && !(await shownIn(page, "livepage-gallery-root.5", "正在读取图片")),
  );
  await page.screenshot({ path: shot("3c-livepage-blocks") });
  step("a live page's chart, tree, calendar, board, picture and form draw on the phone");

  const walkedNative = await backTwice(
    "native live page",
    `${absent("preview-sheet")} && ${present("conversation")}`,
    `${absent("conversation")} && ${present(`session-${writerDirect}`)}`,
  );
  if (walkedNative) {
    if (!page.url().startsWith(origin)) throw new Error(`Back after Back from native live page left the page for ${page.url()}`);
    await row.click();
    await testid(page, "conversation").waitFor({ timeout: 10_000 });
  }
  step("native live page chip opens full-screen NSH view over the relay and Back returns cleanly");

  // Quoting from the page on the phone puts the page away so the composer shows, with the line in
  // it; Back from there walks on inside the app (ADR 0120, addendum 2).
  const inputOf = async (testID: string) => {
    const box = testid(page, testID).first();
    await box.waitFor({ state: "attached", timeout: 15_000 });
    const tag = await box.evaluate((el) => el.tagName);
    return tag === "INPUT" || tag === "TEXTAREA" ? box : box.locator("input, textarea").first();
  };
  await nativeChip.waitFor({ timeout: 15_000 });
  await nativeChip.scrollIntoViewIfNeeded();
  await nativeChip.tap();
  try {
    await until("native live page reopened over the conversation", 3_000, () => onTop(page, "preview-sheet"));
  } catch {
    // On a slow runner the first tap right after reopening the conversation can land while the
    // virtual list is still settling at the bottom; retry once now that the list has settled.
    await nativeChip.scrollIntoViewIfNeeded();
    await nativeChip.tap();
    await until("native live page reopened over the conversation", 15_000, () => onTop(page, "preview-sheet"));
  }
  await testid(page, "livepage-view").waitFor({ timeout: 15_000 });
  const note = await inputOf("livepage-field-ask-note-input");
  await note.scrollIntoViewIfNeeded();
  await note.fill("phone-note");
  const quote = testid(page, "livepage-form-action-ask-0");
  await quote.scrollIntoViewIfNeeded();
  await quote.tap();
  try {
    await until("quoting put the page away and filled the composer", 15_000, async () => {
      if ((await testid(page, "preview-sheet").count()) > 0) return false;
      // The composer draws its text itself (a rich editor): read what it shows, not a field's value.
      return shownIn(page, "composer-input", "补充：phone-note");
    });
  } catch (error) {
    await page.screenshot({ path: shot("3c-livepage-quote-failed") });
    const sheet = await testid(page, "preview-sheet").count();
    const draft = await testid(page, "composer-input").first().innerText().catch(() => "(no composer)");
    const typed = await note.inputValue().catch(() => "(gone)");
    throw new Error(`${(error as Error).message}: preview-sheet ${sheet}, composer "${draft}", note "${typed}"`);
  }
  await page.screenshot({ path: shot("3c-livepage-quoted") });
  await back();
  await until("Back from the conversation walks to the roster, inside the app", 10_000, async () =>
    page.url().startsWith(origin) && (await testid(page, "conversation").count()) === 0,
  );
  await row.click();
  await testid(page, "conversation").waitFor({ timeout: 10_000 });
  step("quoting from a live page's form on the phone puts the page away, fills the composer, and Back stays in the app");

  // 2. HTML live page chip -> app-owned header + degradation notice (no WebView mounted on phone)
  const htmlChip = testid(page, `livepage-chip-${htmlId}`);
  await htmlChip.waitFor({ timeout: 15_000 });
  await htmlChip.tap();
  await testid(page, "livepage-html-root").waitFor({ timeout: 15_000 });
  await testid(page, "livepage-html-degraded").waitFor({ timeout: 10_000 });
  if ((await testid(page, "livepage-html-webview").count()) > 0) {
    throw new Error("HTML live page mounted a WebView on the phone instead of degrading");
  }
  await until("HTML live page filename in app-owned header", 10_000, () => shownIn(page, "livepage-html-header", "calc.html"));
  await page.screenshot({ path: shot("3d-livepage-html-degraded") });
  await back();
  await until("closing degraded HTML live page returns to conversation", 10_000, async () =>
    (await testid(page, "preview-sheet").count()) === 0 && (await testid(page, "conversation").count()) > 0,
  );
  step("HTML live page chip degrades cleanly on phone without mounting WebView and Back returns to conversation");
}
