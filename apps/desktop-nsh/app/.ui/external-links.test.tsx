/**
 * End-to-end desktop test for external links in conversation output:
 * - external http(s) links show an inline external-open icon;
 * - on desktop, clicking one opens the in-app WebView pane by default (with toolbar + open in browser);
 * - switching Settings › Behavior › External links to System browser opens subsequent links via `openUrl`.
 */
import { expect, test } from "nsh/test";
import { openApp, seeded } from "./fixture";

test("conversation external links carry the icon, open in WebView by default, and obey Settings › Behavior", async () => {
  const app = await openApp();

  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });
  await app.press(`id:session-${seeded.writerDirect}`);
  await app.waitFor("id:composer-input", { timeout: 10_000 });

  const body = "请看 [示例文档](https://example.com/docs) 以及 https://example.org/guide";
  await app.type("id:composer-input", body);
  await app.keyboard.press("enter");

  // Both the Markdown link and the bare URL render the inline external-open icon.
  await app.waitUntil(() => app.count("id:md-external-link-icon") >= 2, { timeout: 15_000 });
  expect(app.shows("id:web-pane")).toBe(false);

  // Right-clicking the Markdown link text opens the link menu with Open in system browser and Copy link.
  await app.rightClick("示例文档");
  await app.waitFor("id:external-link-menu", { timeout: 5_000 });
  expect(app.shows("id:external-link-menu-open-browser")).toBe(true);
  expect(app.shows("id:external-link-menu-copy")).toBe(true);
  expect(app.shows("id:msg-context-menu")).toBe(false);

  // Choosing Copy link puts the URL on the clipboard, closes the menu, and leaves WebView closed.
  await app.press("id:external-link-menu-copy");
  await app.waitFor("id:external-link-menu", { state: "gone", timeout: 5_000 });
  expect(app.clipboard()).toBe("https://example.com/docs");
  expect(app.shows("id:web-pane")).toBe(false);
  expect(app.openedUrls()).toEqual([]);

  // Right-clicking the bare URL text opens the same menu, and Open in system browser opens it via
  // `openUrl` directly even while the default Behavior setting is WebView.
  await app.rightClick("id:msg-bubble >> text:https://example.org/guide >> nth=0");
  await app.waitFor("id:external-link-menu", { timeout: 5_000 });
  await app.press("id:external-link-menu-open-browser");
  await app.waitFor("id:external-link-menu", { state: "gone", timeout: 5_000 });
  await app.waitUntil(() => app.openedUrls().includes("https://example.org/guide"), { timeout: 5_000 });
  expect(app.shows("id:web-pane")).toBe(false);

  // Right-clicking the inline external-open icon also opens the link menu.
  await app.rightClick("label:https://example.org/guide");
  await app.waitFor("id:external-link-menu", { timeout: 5_000 });
  await app.press("id:external-link-menu-copy");
  await app.waitFor("id:external-link-menu", { state: "gone", timeout: 5_000 });
  expect(app.clipboard()).toBe("https://example.org/guide");

  // Default desktop behavior: left-clicking the external link still opens it inside a WebView workbench pane.
  await app.press("示例文档");
  await app.waitFor("id:web-pane", { timeout: 10_000 });
  expect(app.shows("id:web-pane-toolbar")).toBe(true);
  expect(app.shows("id:web-pane-open-browser")).toBe(true);
  expect(app.value("id:web-pane-address")).toContain("https://example.com/docs");
  expect(app.openedUrls()).toEqual(["https://example.org/guide"]);

  // The WebView toolbar's button still lets you pop the page out to the system default browser.
  // The "copied" toast lies over the toolbar's corner for a few seconds: close it first, as a person
  // would (since NSH 0.9 a test's press on a covered view fails instead of reaching the cover, #5072).
  if (app.shows("id:toast")) {
    await app.press("id:toast-close");
    await app.waitFor("id:toast", { state: "gone" });
  }
  await app.press("id:web-pane-open-browser");
  await app.waitUntil(() => app.openedUrls().includes("https://example.com/docs"), { timeout: 5_000 });

  // Switch Settings › Behavior › External links to System default browser.
  await app.press("设置");
  await app.waitFor("id:settings-tab-behavior", { timeout: 10_000 });
  await app.press("id:settings-tab-behavior");
  await app.waitFor("id:settings-card-external-link", { timeout: 10_000 });
  await app.press("id:external-link-open-browser");
  await app.press("id:settings-close");
  await app.waitFor("id:settings-card-external-link", { state: "gone", timeout: 10_000 });

  // Pressing the second external link (or its icon) now calls `openUrl` instead of opening another WebView pane.
  const guideOpensBefore = app.openedUrls().filter((u) => u === "https://example.org/guide").length;
  await app.press("label:https://example.org/guide");
  await app.waitUntil(() => app.openedUrls().filter((u) => u === "https://example.org/guide").length > guideOpensBefore, { timeout: 5_000 });
  expect(app.value("id:web-pane-address")).toContain("https://example.com/docs");

  // Restore the default WebView setting so subsequent runs start clean.
  await app.press("设置");
  await app.waitFor("id:settings-tab-behavior", { timeout: 10_000 });
  await app.press("id:settings-tab-behavior");
  await app.waitFor("id:external-link-open-webview", { timeout: 10_000 });
  await app.press("id:external-link-open-webview");
  await app.press("id:settings-close");
  await app.waitFor("id:settings-card-external-link", { state: "gone", timeout: 10_000 });

  // Tab bar `+` can open a fresh blank WebView tab, and submitting a URL in its address bar loads it.
  await app.press("id:wb-new-tab >> nth=0");
  await app.waitFor("id:wb-new-pane-web", { timeout: 5_000 });
  await app.press("id:wb-new-pane-web");
  await app.waitFor("id:web-pane-empty", { timeout: 10_000 });
  const blankAddr = app.value("id:web-pane-address >> nth=0") === "" ? "id:web-pane-address >> nth=0" : "id:web-pane-address >> nth=1";
  await app.type(blankAddr, "example.net/start");
  await app.submit(blankAddr);
  await app.waitFor("id:web-pane-empty", { state: "gone", timeout: 10_000 });
  expect(app.value(blankAddr)).toContain("https://example.net/start");

  // Edit the address bar without submitting, switch to the chat tab in the same pane, and switch
  // back: the WebView pane stays mounted (hidden while inactive) so its in-memory state survives.
  await app.type(blankAddr, "/unsaved-draft");
  expect(app.value(blankAddr)).toContain("https://example.net/start/unsaved-draft");
  expect(app.count("id:web-pane-address")).toBe(2);

  await app.press("role:tab >> nth=0");
  await app.waitFor("id:composer-input", { timeout: 10_000 });
  expect(app.count("id:web-pane-address")).toBe(1);

  await app.press("role:tab >> nth=1");
  await app.waitUntil(() => app.count("id:web-pane-address") === 2, { timeout: 10_000 });
  expect(app.value(blankAddr)).toContain("https://example.net/start/unsaved-draft");

  // Sidebar Tools also opens a fresh blank WebView tab on desktop, and typing a search query in
  // the omnibox turns it into a search URL just like Chrome.
  await app.press("工具");
  await app.waitFor("id:tools-web", { timeout: 5_000 });
  await app.press("id:tools-web");
  await app.waitFor("id:web-pane-empty", { timeout: 10_000 });
  const searchAddr =
    app.value("id:web-pane-address >> nth=0") === ""
      ? "id:web-pane-address >> nth=0"
      : app.value("id:web-pane-address >> nth=1") === ""
        ? "id:web-pane-address >> nth=1"
        : "id:web-pane-address >> nth=2";
  await app.type(searchAddr, "rust webkit kvo");
  await app.submit(searchAddr);
  await app.waitFor("id:web-pane-empty", { state: "gone", timeout: 10_000 });
  expect(app.value(searchAddr)).toContain("https://www.google.com/search?q=rust%20webkit%20kvo");
});
