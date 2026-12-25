/** Settings › Mail leads with direct Google Account connection and keeps other providers & advanced tools collapsed. */
import { expect, test } from "nsh/test";
import { openStory, seeded } from "./fixture";

async function openMailSettings() {
  const app = await openStory("shell", { width: 1280, height: 820 }, { elsewhere: seeded.elsewhere });
  await app.waitFor(`id:session-${seeded.writerDirect}`, { timeout: 15_000 });
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-modal", { timeout: 10_000 });
  await app.waitFor("id:settings-tab-mail", { timeout: 10_000 });
  await app.press("id:settings-tab-mail");
  await app.waitFor("id:settings-mail-tab", { timeout: 10_000 });
  return app;
}

test("settings › mail centers on Connect Google Account and keeps other providers & advanced collapsed by default", async () => {
  const app = await openMailSettings();

  const tabLayout = app.layout("id:settings-mail-tab");
  expect(tabLayout).not.toBeNull();
  expect(tabLayout!.width).toBeGreaterThan(200);
  expect(tabLayout!.height).toBeGreaterThan(200);
  expect(tabLayout!.hidden).toBe(false);

  const googleBtnLayout = app.layout("id:mail-connect-google");
  expect(googleBtnLayout).not.toBeNull();
  expect(googleBtnLayout!.height).toBeGreaterThan(0);
  expect(googleBtnLayout!.clipped).toBe(false);

  expect(app.shows("id:mail-set-default-btn")).toBe(true);
  expect(app.shows("id:mail-notify-global-toggle")).toBe(true);
  expect(app.shows("id:mail-other-providers-toggle")).toBe(true);
  expect(app.shows("id:mail-advanced-toggle")).toBe(true);
  expect(app.shows("id:mail-other-providers-panel")).toBe(false);
  expect(app.shows("id:mail-advanced-panel")).toBe(false);

  // Clicking Connect Google when no credentials exist opens the one-time setup inline.
  await app.press("id:mail-connect-google");
  await app.waitFor("id:mail-google-setup");
  expect(app.shows("id:mail-google-client-id")).toBe(true);
  expect(app.shows("id:mail-google-client-secret")).toBe(true);
  expect(app.enabled("id:mail-google-save-connect")).toBe(false);

  // Expanding Other Email Providers reveals the provider selector & email auto-detection.
  await app.press("id:mail-other-providers-toggle");
  await app.waitFor("id:mail-other-providers-panel");
  await app.type("id:mail-add-email", "alice@163.com");
  await app.waitUntil(() => app.texts().includes("163 网易邮箱"));
  expect(app.enabled("id:mail-add-submit")).toBe(true);

  // Expanding Advanced Settings reveals Google OAuth config management and S/MIME / local import.
  await app.press("id:mail-advanced-toggle");
  await app.waitFor("id:mail-advanced-panel");
  expect(app.texts("id:mail-advanced-panel").join("\n")).toContain("S/MIME 证书管理");

  // Saving Google OAuth credentials enables one-click Connect Google (opens Google OAuth URL in browser).
  await app.type("id:mail-google-config-client-id", "test-google-client.apps.googleusercontent.com");
  await app.type("id:mail-google-config-client-secret", "GOCSPX-test-secret");
  await app.press("id:mail-google-config-save");
  await app.waitUntil(() => app.shows("id:mail-google-config-clear"));

  await app.press("id:mail-connect-google");
  await app.waitFor("id:mail-google-connecting");
  await app.waitUntil(() =>
    app.openedUrls().some((u) => u.startsWith("https://accounts.google.com/o/oauth2/v2/auth") && u.includes("test-google-client.apps.googleusercontent.com")),
  );
  await app.press("id:mail-oauth-cancel");
  await app.waitFor("id:mail-connect-google");

  // Clean up saved credentials so fixture state stays clean.
  await app.press("id:mail-google-config-clear");
  await app.waitFor("id:mail-google-config-clear", { state: "gone" });
});
