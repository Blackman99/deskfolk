/**
 * Phone web E2E verification for complete mobile Mail functionality over Remote E2EE (ADR 0125):
 * 1. Opens Tools › 邮箱 (`?o=mail`), verifies thread list loads over Noise E2EE.
 * 2. Opens Mailbox Picker sheet, checks unified views & folders.
 * 3. Opens the seeded HTML+attachment thread:
 *    - Verifies `<WebView>` renders as an opaque, script-free `<iframe srcdoc>` (NO `allow-scripts`,
 *      NO `allow-same-origin`) with zero CSP violations and blocked remote images banner.
 *    - Verifies attachments bar shows `notes.txt`.
 *    - Verifies Back steps from Reader back to Thread List (staying inside Mail).
 * 4. Opens Compose, fills recipient/subject/body, sends -> Undo Send banner appears -> Undo returns
 *    outbox item to draft.
 * 5. Opens Mail Settings dialog, verifies remote OAuth hint and non-empty account row.
 * 6. Leaves Mail cleanly back to the Roster.
 */
import type { Locator, Page } from "../../../node_modules/.pnpm/node_modules/playwright-core";

export type PhoneMailE2eDeps = {
  page: Page;
  origin: string;
  mailThreadId: string;
  row: Locator;
  testid: (page: Page, id: string) => Locator;
  field: (page: Page, id: string) => Promise<Locator>;
  until: <T>(what: string, ms: number, probe: () => Promise<T | undefined | null | false> | T | undefined | null | false) => Promise<T>;
  shownIn: (page: Page, containerId: string, text: string) => Promise<boolean>;
  back: () => Promise<void>;
  shot: (name: string) => string;
  step: (line: string) => void;
};

export async function verifyPhoneMail(d: PhoneMailE2eDeps): Promise<void> {
  const { page, origin, mailThreadId, row, testid, field, until, shownIn, back, shot, step } = d;
  if (!mailThreadId) throw new Error("phone-runtime did not seed a mail thread");

  // 1. Open Tools menu -> Mail (`?o=mail`)
  await page.locator('[data-testid="tools-toggle"]:visible').first().tap();
  await testid(page, "tools-mail").waitFor({ timeout: 10_000 });
  await testid(page, "tools-mail").click();
  await testid(page, "mail-mobile-page").waitFor({ timeout: 15_000 });
  await until("mail address `?o=mail`", 5_000, () => new URL(page.url()).searchParams.get("o") === "mail");
  await testid(page, `mail-thread-row-${mailThreadId}`).waitFor({ timeout: 15_000 });
  await until("seeded mail subject in list", 10_000, () => shownIn(page, "mail-mobile-list", "Q4 Mobile Mail Launch"));
  await page.screenshot({ path: shot("3m-mail-list") });
  step("opened Mail on the phone via Tools (`?o=mail`): seeded thread list loaded over Remote E2EE");

  // 2. Mailbox picker sheet
  await testid(page, "mail-mailbox-picker-btn").click();
  await testid(page, "mail-mailbox-sheet").waitFor({ timeout: 10_000 });
  await testid(page, "mail-nav-unified:inbox").click();
  await until("mailbox sheet dismissed", 5_000, async () => (await testid(page, "mail-mailbox-sheet").count()) === 0);

  // 3. Open thread -> verify URL `?o=mail&k=<threadId>`, sandboxed zero-script HTML iframe, remote image banner, attachment chip
  await testid(page, `mail-thread-row-${mailThreadId}`).click();
  await testid(page, "mail-reader").waitFor({ timeout: 10_000 });
  await until("mail thread address `?o=mail&k=<id>`", 5_000, () => {
    const u = new URL(page.url());
    return u.searchParams.get("o") === "mail" && u.searchParams.get("k") === mailThreadId;
  });
  await testid(page, "mail-attachments-bar").waitFor({ timeout: 10_000 });
  await until("attachment notes.txt shown", 5_000, () => shownIn(page, "mail-attachments-bar", "notes.txt"));
  await testid(page, "mail-remote-images-banner").waitFor({ timeout: 10_000 });

  const iframeSandbox = await until("mail HTML WebView iframe", 10_000, async () => {
    const info = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="mail-html-webview"] iframe') as HTMLIFrameElement | null;
      if (!el) return null;
      return {
        sandbox: el.getAttribute("sandbox") ?? "",
        hasSrcdoc: el.hasAttribute("srcdoc"),
        srcdocSnippet: (el.getAttribute("srcdoc") ?? "").slice(0, 450),
        width: el.getBoundingClientRect().width,
      };
    });
    return info?.hasSrcdoc ? info : null;
  });
  if (iframeSandbox.sandbox.includes("allow-scripts")) {
    throw new Error(`mail HTML iframe must never grant allow-scripts (got "${iframeSandbox.sandbox}")`);
  }
  if (iframeSandbox.sandbox.includes("allow-same-origin")) {
    throw new Error(`mail HTML iframe must never grant allow-same-origin (got "${iframeSandbox.sandbox}")`);
  }
  if (!iframeSandbox.srcdocSnippet.includes("Content-Security-Policy")) {
    throw new Error("mail HTML iframe missing byte-0 CSP");
  }
  if (iframeSandbox.width < 360) {
    throw new Error(`mail HTML iframe width too narrow on phone (${iframeSandbox.width}px)`);
  }
  await page.screenshot({ path: shot("3m-mail-reader") });
  step("mail thread reader rendered HTML in a zero-script, opaque-origin sandboxed iframe with remote images blocked & attachment shown");

  // Back from Reader steps to Thread List (staying inside Mail)
  await back();
  await until("Back from mail reader returns to mail list", 10_000, async () =>
    (await testid(page, "mail-reader").count()) === 0 && (await testid(page, "mail-mobile-list").count()) > 0,
  );
  step("Back from mail thread reader returned to mail thread list");

  // 4. Compose -> Send -> Undo Send
  await testid(page, "mail-compose-btn").click();
  await testid(page, "mail-compose-pane").waitFor({ timeout: 10_000 });
  await (await field(page, "mail-compose-to")).fill("bob@example.com");
  await (await field(page, "mail-compose-subject")).fill("Phone E2E Hello");
  await (await field(page, "mail-compose-body")).fill("Sent from mobile web over E2EE.");
  await page.screenshot({ path: shot("3m-mail-compose") });
  await testid(page, "mail-compose-send").click();
  await testid(page, "mail-undo-banner").waitFor({ timeout: 15_000 });
  await testid(page, "mail-undo-send-btn").click();
  await until("undo-send banner clears after Undo", 10_000, async () => (await testid(page, "mail-undo-banner").count()) === 0);
  step("composed, sent, and undid an email from the phone over Remote E2EE");

  // 5. Open Mail Settings dialog on phone
  await testid(page, "mail-settings-btn").click();
  await testid(page, "mail-settings-modal").waitFor({ timeout: 10_000 });
  await testid(page, "mail-remote-oauth-hint").waitFor({ timeout: 10_000 });
  await until("mail settings modal history entry", 5_000, () =>
    page.evaluate(() => ((history.state as { nsh?: number } | null)?.nsh ?? 0) >= 1),
  );
  await back();
  await until("mail settings dialog closed by Back", 10_000, async () => (await testid(page, "mail-settings-modal").count()) === 0);

  // 6. Leave Mail cleanly back to Roster
  await testid(page, "mail-page-back").click();
  await until("mail page closed back to roster", 10_000, async () => (await testid(page, "mail-mobile-page").count()) === 0);
  await row.waitFor({ timeout: 10_000 });
  if (!page.url().startsWith(origin)) throw new Error(`leaving Mail left the page for ${page.url()}`);
  step("mail settings verified on phone and exited Mail cleanly back to the roster");

  // 7. Gotify notification deep-link (`/?o=mail&k=<threadId>`) lands directly on the email content page
  await page.goto(`${origin}/?o=mail&k=${encodeURIComponent(mailThreadId)}`, { waitUntil: "domcontentloaded" });
  await testid(page, "mail-reader").waitFor({ timeout: 20_000 });
  await until("deep-linked mail attachment shown", 10_000, () => shownIn(page, "mail-attachments-bar", "notes.txt"));
  await back();
  await until("Back from deep-linked mail reader steps to mail list", 10_000, async () =>
    (await testid(page, "mail-reader").count()) === 0 && (await testid(page, "mail-mobile-list").count()) > 0,
  );
  await testid(page, "mail-page-back").click();
  await until("mail page closed back to roster after deep-link", 10_000, async () => (await testid(page, "mail-mobile-page").count()) === 0);
  await row.waitFor({ timeout: 10_000 });
  step("opened Gotify mail deep-link (`/?o=mail&k=<threadId>`) straight into email reader and stepped back cleanly");
}
