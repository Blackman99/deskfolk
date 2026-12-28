import { expect, test } from "nsh/test";
import {
  MAIL_LIST_DEFAULT,
  MAIL_LIST_MIN,
  MAIL_LIST_WIDTH_KEY,
  MAIL_SIDEBAR_DEFAULT,
  MAIL_SIDEBAR_MIN,
  MAIL_SIDEBAR_WIDTH_KEY,
} from "../src/m/mail/mail-layout.ts";
import { openStory } from "./fixture";

test("dragging both mail pane dividers resizes, clamps, and persists column widths", async () => {
  const app = await openStory("mail-pane", { width: 1120, height: 720 });
  await app.waitFor("id:mail-sidebar-split", { timeout: 15_000 });
  await app.waitFor("id:mail-list-split", { timeout: 15_000 });

  expect(Math.round(app.layout("id:mail-sidebar")!.width)).toBe(MAIL_SIDEBAR_DEFAULT);
  expect(Math.round(app.layout("id:mail-thread-list")!.width)).toBe(MAIL_LIST_DEFAULT);
  expect(app.shows("id:mail-nav-unified:inbox >> id:mail-nav-inbox-unread")).toBe(true);
  expect(app.shows("id:mail-nav-unified:inbox >> text:1")).toBe(true);

  // Drag left divider right by +80px -> sidebar widens and persists.
  await app.drag("id:mail-sidebar-split", { x: 80 });
  const widenedSidebar = Number(app.storage()[MAIL_SIDEBAR_WIDTH_KEY]);
  expect(widenedSidebar).toBeGreaterThanOrEqual(MAIL_SIDEBAR_DEFAULT + 60);
  expect(widenedSidebar).toBeLessThanOrEqual(MAIL_SIDEBAR_DEFAULT + 100);
  expect(Math.round(app.layout("id:mail-sidebar")!.width)).toBe(widenedSidebar);

  // Drag left divider far left -> clamps to MAIL_SIDEBAR_MIN.
  await app.drag("id:mail-sidebar-split", { x: -400 });
  expect(Number(app.storage()[MAIL_SIDEBAR_WIDTH_KEY])).toBe(MAIL_SIDEBAR_MIN);

  // Drag middle divider right by +90px -> thread list widens and persists.
  await app.drag("id:mail-list-split", { x: 90 });
  const widenedList = Number(app.storage()[MAIL_LIST_WIDTH_KEY]);
  expect(widenedList).toBeGreaterThanOrEqual(MAIL_LIST_DEFAULT + 70);
  expect(widenedList).toBeLessThanOrEqual(MAIL_LIST_DEFAULT + 110);
  expect(Math.round(app.layout("id:mail-thread-list")!.width)).toBe(widenedList);

  // Drag middle divider far left -> clamps to MAIL_LIST_MIN.
  await app.drag("id:mail-list-split", { x: -400 });
  expect(Number(app.storage()[MAIL_LIST_WIDTH_KEY])).toBe(MAIL_LIST_MIN);

  // Reopening restores persisted widths for both columns.
  const reopened = await openStory("mail-pane", {
    width: 1120,
    height: 720,
    storage: {
      [MAIL_SIDEBAR_WIDTH_KEY]: "260",
      [MAIL_LIST_WIDTH_KEY]: "360",
    },
  });
  await reopened.waitFor("id:mail-sidebar-split", { timeout: 15_000 });
  expect(Math.round(reopened.layout("id:mail-sidebar")!.width)).toBe(260);
  expect(Math.round(reopened.layout("id:mail-thread-list")!.width)).toBe(360);
});

test("clicking Settings in the mail pane toolbar opens standalone mail settings directly", async () => {
  const app = await openStory("mail-pane", { width: 1120, height: 720 });
  await app.waitFor("id:mail-settings-btn", { timeout: 15_000 });
  expect(app.shows("id:mail-settings-modal")).toBe(false);

  await app.press("id:mail-settings-btn");
  await app.waitFor("id:mail-settings-modal", { timeout: 10_000 });
  await app.waitFor("id:settings-mail-tab", { timeout: 10_000 });
  expect(app.shows("id:mail-connect-google")).toBe(true);
  expect(app.shows("id:mail-provider-logo-gmail")).toBe(true);
  expect(app.shows("id:mail-provider-logo-lark_mail")).toBe(true);
  expect(app.shows("id:mail-other-providers-toggle")).toBe(true);
  expect(app.shows("id:mail-advanced-toggle")).toBe(true);

  await app.press("id:mail-other-providers-toggle");
  await app.waitFor("id:mail-other-providers-panel");
  expect(app.shows("id:mail-provider-logo-icloud")).toBe(true);
  await app.type("id:mail-add-email", "alice@163.com");
  await app.waitUntil(() => app.shows("id:mail-provider-logo-163"));

  await app.keyboard.press("escape");
  await app.waitFor("id:mail-settings-modal", { state: "gone", timeout: 10_000 });
});

test("clicking Open Mail Settings from the empty mail pane opens the standalone dialog", async () => {
  const app = await openStory("mail-pane", { width: 1120, height: 720 }, { empty: true });
  await app.waitFor("id:mail-empty-open-settings", { timeout: 15_000 });

  await app.press("id:mail-empty-open-settings");
  await app.waitFor("id:mail-settings-modal", { timeout: 10_000 });
  await app.waitFor("id:settings-mail-tab", { timeout: 10_000 });
  expect(app.shows("id:mail-connect-google")).toBe(true);
});

test("mobile mail page (390x844) supports mailbox picker sheet, rules, settings, and thread reader drill-down", async () => {
  const app = await openStory("mail-pane", { width: 390, height: 844 }, { host: "page" });
  await app.waitFor("id:mail-mobile-page", { timeout: 15_000 });
  await app.waitFor("id:mail-mobile-list", { timeout: 10_000 });
  expect(app.shows("id:mail-mailbox-picker-btn")).toBe(true);
  expect(app.shows("id:mail-compose-btn")).toBe(true);
  expect(app.shows("id:mail-search-input")).toBe(true);
  expect(app.shows("id:mail-thread-row-thr-1")).toBe(true);

  // Mailbox picker sheet lists unified views, accounts/folders, and rules/settings shortcuts.
  await app.press("id:mail-mailbox-picker-btn");
  await app.waitFor("id:mail-mailbox-sheet", { timeout: 10_000 });
  expect(app.shows("id:mail-nav-unified:inbox")).toBe(true);
  expect(app.shows("id:mail-nav-unified:inbox >> id:mail-nav-inbox-unread")).toBe(true);
  expect(app.shows("id:mail-nav-unified:inbox >> text:1")).toBe(true);
  expect(app.shows("id:mail-sheet-rules")).toBe(true);
  expect(app.shows("id:mail-sheet-settings")).toBe(true);

  // Opening Rules from the mailbox sheet opens the phone-adapted rules modal.
  await app.press("id:mail-sheet-rules");
  await app.waitFor("id:mail-rules-modal", { timeout: 10_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:mail-rules-modal", { state: "gone", timeout: 10_000 });

  // Opening Mail Settings from the top bar opens the phone-adapted settings dialog.
  await app.press("id:mail-settings-btn");
  await app.waitFor("id:mail-settings-modal", { timeout: 10_000 });
  await app.waitFor("id:settings-mail-tab", { timeout: 10_000 });
  await app.keyboard.press("escape");
  await app.waitFor("id:mail-settings-modal", { state: "gone", timeout: 10_000 });
});

test("Apple Mail-style INBOX expands per account and right-click marks All Inboxes, per-account Inbox, and category folders read", async () => {
  const app = await openStory("mail-pane", { width: 1120, height: 720 }, { multiAccount: true });
  await app.waitFor("id:mail-nav-unified:inbox", { timeout: 15_000 });

  // All Inboxes shows combined unread (2 + 1 = 3) and expands per-account Inboxes underneath by default.
  expect(app.shows("id:mail-nav-unified:inbox >> text:3")).toBe(true);
  expect(app.shows("id:mail-nav-inbox-account-acc-work")).toBe(true);
  expect(app.shows("id:mail-nav-inbox-account-acc-work >> text:2")).toBe(true);
  expect(app.shows("id:mail-nav-inbox-account-acc-personal")).toBe(true);
  expect(app.shows("id:mail-nav-inbox-account-acc-personal >> text:1")).toBe(true);

  // Disclosure chevron collapses and re-expands per-account Inboxes.
  await app.press("id:mail-inbox-toggle");
  await app.waitFor("id:mail-nav-inbox-account-acc-work", { state: "gone", timeout: 5_000 });
  await app.press("id:mail-inbox-toggle");
  await app.waitFor("id:mail-nav-inbox-account-acc-work", { timeout: 5_000 });

  // Clicking a nested account Inbox filters the thread list to that account's Inbox.
  await app.press("id:mail-nav-inbox-account-acc-work");
  await app.waitFor("id:mail-thread-row-thr-work-1", { timeout: 5_000 });
  expect(app.shows("id:mail-thread-row-thr-personal-1")).toBe(false);

  // Right-click a single account's Inbox -> Mark All as Read clears only that account's Inbox.
  await app.rightClick("id:mail-nav-inbox-account-acc-work");
  await app.waitFor("id:mail-mailbox-context-menu", { timeout: 5_000 });
  await app.press("id:mail-context-mark-all-read");
  await app.waitFor("id:mail-mailbox-context-menu", { state: "gone", timeout: 5_000 });
  await app.waitUntil(() => app.shows("id:mail-nav-unified:inbox >> text:1"), { timeout: 5_000 });
  expect(app.shows("id:mail-nav-inbox-account-unread-acc-work")).toBe(false);
  expect(app.shows("id:mail-nav-inbox-account-unread-acc-personal")).toBe(true);
  expect(app.shows("id:mail-folder-unread-fld-work-cat")).toBe(true);

  // Right-click an individual account category folder -> Mark All as Read clears that folder.
  await app.rightClick("id:mail-folder-fld-work-cat");
  await app.waitFor("id:mail-mailbox-context-menu", { timeout: 5_000 });
  await app.press("id:mail-context-mark-all-read");
  await app.waitFor("id:mail-mailbox-context-menu", { state: "gone", timeout: 5_000 });
  await app.waitFor("id:mail-folder-unread-fld-work-cat", { state: "gone", timeout: 5_000 });
  expect(app.shows("id:mail-nav-unified:inbox >> text:1")).toBe(true);

  // Right-click All Inboxes -> Mark All as Read clears all remaining inbox unread messages.
  await app.rightClick("id:mail-nav-unified:inbox");
  await app.waitFor("id:mail-mailbox-context-menu", { timeout: 5_000 });
  await app.press("id:mail-context-mark-all-read");
  await app.waitFor("id:mail-mailbox-context-menu", { state: "gone", timeout: 5_000 });
  await app.waitFor("id:mail-nav-inbox-unread", { state: "gone", timeout: 5_000 });
  expect(app.shows("id:mail-nav-inbox-account-unread-acc-personal")).toBe(false);
});

test("mobile mail mailbox picker shows per-account Inboxes under All Inboxes and supports Mark All as Read", async () => {
  const app = await openStory("mail-pane", { width: 390, height: 844 }, { host: "page", multiAccount: true });
  await app.waitFor("id:mail-mailbox-picker-btn", { timeout: 15_000 });

  await app.press("id:mail-mailbox-picker-btn");
  await app.waitFor("id:mail-mailbox-sheet", { timeout: 10_000 });
  expect(app.shows("id:mail-nav-inbox-account-acc-work")).toBe(true);
  expect(app.shows("id:mail-nav-inbox-account-acc-personal")).toBe(true);

  // Pick Work Mail's Inbox from under All Inboxes and mark it all read.
  await app.press("id:mail-nav-inbox-account-acc-work");
  await app.waitFor("id:mail-mailbox-sheet", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:mail-mobile-mark-all-read", { timeout: 10_000 });
  await app.press("id:mail-mobile-mark-all-read");

  await app.press("id:mail-mailbox-picker-btn");
  await app.waitFor("id:mail-mailbox-sheet", { timeout: 10_000 });
  await app.waitUntil(() => app.shows("id:mail-nav-unified:inbox >> text:1"), { timeout: 5_000 });
  expect(app.shows("id:mail-nav-inbox-account-unread-acc-work")).toBe(false);
});
