/**
 * Phone web E2E steps for Live pages (ADR 0120):
 * 1. Tapping a native `*.page.json` chip under a reply opens a full-screen NSH native live page
 *    and Back returns cleanly to the conversation (and next Back to the roster in Chromium).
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
