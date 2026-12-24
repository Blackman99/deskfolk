import { describe, expect, test } from "bun:test";
import { buildIsolatedMailHtml, MAIL_HTML_CSP } from "./mail-html.ts";

describe("isolated mail HTML wrapper (ADR 0125)", () => {
  test("prepends strict zero-script offline CSP at byte 0 and strips BOM", () => {
    const out = buildIsolatedMailHtml("\uFEFF<p>Hello</p>", "dark");
    expect(out.startsWith("<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    expect(MAIL_HTML_CSP).not.toContain("script-src");
    expect(MAIL_HTML_CSP).toContain("default-src 'none'");
    expect(MAIL_HTML_CSP).toContain("form-action 'none'");
    expect(out).toContain('<meta name="color-scheme" content="dark">');
    expect(out).toContain("<p>Hello</p>");
  });
});
