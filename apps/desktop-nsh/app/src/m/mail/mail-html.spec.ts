import { describe, expect, test } from "bun:test";
import { adaptMailHtmlForDarkMode, DEFAULT_DARK_MAIL_PALETTE, parseCssColor } from "./mail-dark-mode.ts";
import { buildIsolatedMailHtml, MAIL_HTML_CSP } from "./mail-html.ts";

describe("isolated mail HTML wrapper (ADR 0125)", () => {
  test("prepends strict zero-script offline CSP at byte 0 and strips BOM", () => {
    const out = buildIsolatedMailHtml("\uFEFF<p>Hello</p>", "dark");
    expect(out.startsWith('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(MAIL_HTML_CSP).not.toContain("script-src");
    expect(MAIL_HTML_CSP).toContain("default-src 'none'");
    expect(MAIL_HTML_CSP).toContain("form-action 'none'");
    expect(out).toContain('<meta name="color-scheme" content="dark">');
    expect(out).toContain("<p>Hello</p>");
  });

  test("does not apply overflow-wrap:anywhere to body or table cells and hides blocked placeholder images", () => {
    const out = buildIsolatedMailHtml("<table><tr><th>Status</th><td>Job</td></tr></table>", "dark");
    expect(out).not.toMatch(/body\{[^}]*overflow-wrap:anywhere/);
    expect(out).toContain("th,td{word-break:normal;overflow-wrap:normal;}");
    expect(out).toContain('img[data-df-blocked-src]:not([src^="data:"]):not([src^="blob:"])');
  });

  test("adapts Google Security Alert dark text, light borders, and preserves brand CTA button in dark mode", () => {
    const googleHtml = `
      <div style="border: 1px solid #dadce0; border-radius: 8px; padding: 40px 20px;">
        <div style="color: rgba(0,0,0,0.87); font-size: 24px;">A new sign-in on Mac OS</div>
        <a style="background-color: #4184f3; color: #ffffff;">Check activity</a>
        <div style="color: rgba(0,0,0,0.54);">You received this email...</div>
      </div>
    `;
    const out = adaptMailHtmlForDarkMode(googleHtml, DEFAULT_DARK_MAIL_PALETTE);
    expect(out).toContain(`border: 1px solid ${DEFAULT_DARK_MAIL_PALETTE.border}`);
    expect(out).toContain(`color: ${DEFAULT_DARK_MAIL_PALETTE.text}`);
    expect(out).toContain(`color: ${DEFAULT_DARK_MAIL_PALETTE.muted}`);
    // Brand blue button background & white label stay intact.
    expect(out).toContain("background-color: #4184f3");
    expect(out).toContain("color: #ffffff");
  });

  test("adapts GitHub white-canvas email and legacy bgcolor while preserving green CTA button", () => {
    const githubHtml = `
      <style>body { background-color: #ffffff; color: #1f2328; } a { color: #0969da; }</style>
      <table bgcolor="#ffffff" style="background: #f6f8fa; border-color: #d0d7de;">
        <tr><td style="color: #24292f;">NSH desktop: All jobs have failed</td></tr>
        <tr><td><a style="background-color: #1f883d; color: #ffffff;">View workflow run</a></td></tr>
      </table>
    `;
    const out = adaptMailHtmlForDarkMode(githubHtml, DEFAULT_DARK_MAIL_PALETTE);
    expect(out).toContain(`background-color: ${DEFAULT_DARK_MAIL_PALETTE.bg}`);
    expect(out).toContain(`bgcolor="${DEFAULT_DARK_MAIL_PALETTE.bg}"`);
    expect(out).toContain(`background: ${DEFAULT_DARK_MAIL_PALETTE.surface}`);
    expect(out).toContain(`border-color: ${DEFAULT_DARK_MAIL_PALETTE.border}`);
    expect(out).toContain(`color: ${DEFAULT_DARK_MAIL_PALETTE.text}`);
    // GitHub green button stays green with white text; dark blue link is lightened.
    expect(out).toContain("background-color: #1f883d");
    expect(out).toContain("color: #ffffff");
    expect(out).not.toContain("#0969da");
  });

  test("leaves emails with native prefers-color-scheme:dark CSS and light-mode renders untouched", () => {
    const nativeDark = `<style>@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } }</style><body style="background:#ffffff;color:#000000;">Hi</body>`;
    expect(adaptMailHtmlForDarkMode(nativeDark)).toBe(nativeDark);

    const lightOut = buildIsolatedMailHtml(`<div style="background:#ffffff;color:#202124;">Hi</div>`, "light");
    expect(lightOut).toContain("background:#ffffff;color:#202124;");
  });

  test("parses hex, rgb, rgba, and named CSS colors", () => {
    expect(parseCssColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("rgba(0, 0, 0, 0.87)")).toEqual({ r: 0, g: 0, b: 0, a: 0.87 });
    expect(parseCssColor("rgb(31 35 40 / 50%)")).toEqual({ r: 31, g: 35, b: 40, a: 0.5 });
    expect(parseCssColor("white")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("transparent")).toBeNull();
  });
});
