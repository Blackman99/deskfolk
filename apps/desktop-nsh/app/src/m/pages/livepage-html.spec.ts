import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LIVE_PAGE_HTML_CSP, LIVE_PAGE_HTML_PREFIX, buildIsolatedLivePageHtml } from "./livepage-html.ts";

describe("isolated HTML live-page builder (ADR 0120)", () => {
  test("always prepends the strict offline CSP prefix even for adversarial inputs", () => {
    const inputs = [
      "<!doctype html><html><head><title>Normal</title></head><body>ok</body></html>",
      "leading text before head<head><script src='https://evil.test/a.js'></script></head>",
      "\uFEFF\uFEFFleading BOM<head></head><body>hi</body>",
      "<!--><head><meta http-equiv='refresh' content='0;url=https://evil.test'></head>",
      "<body>no head at all</body>",
      "<svg onload=fetch('https://evil.test')></svg>",
      "",
    ];
    for (const raw of inputs) {
      const built = buildIsolatedLivePageHtml(raw, "light");
      expect(built.startsWith(LIVE_PAGE_HTML_PREFIX)).toBe(true);
      expect(built.charCodeAt(0)).not.toBe(0xfeff);
    }
  });

  test("CSP blocks network origins, form actions, and base-uri, without nonce", () => {
    expect(LIVE_PAGE_HTML_CSP).toContain("default-src 'none'");
    expect(LIVE_PAGE_HTML_CSP).toContain("base-uri 'none'");
    expect(LIVE_PAGE_HTML_CSP).toContain("form-action 'none'");
    expect(LIVE_PAGE_HTML_CSP).not.toMatch(/https?:|\*|nonce-/i);
  });

  test("LivePageHtmlView mounts WebView with incognito + allowNavigation={[]} and zero host bridges", () => {
    const raw = readFileSync(new URL("../../ui/pages/LivePageHtmlView.tsx", import.meta.url), "utf8");
    const code = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    expect(code).toContain("<WebView");
    expect(code).toContain("incognito");
    expect(code).toContain("allowNavigation={[]}");
    expect(code).not.toContain("onMessage");
    expect(code).not.toContain("baseUrl");
    expect(code).not.toContain("onDownload");
    expect(code).not.toContain("injectedJavaScript");
    expect(code).not.toContain("postMessage");
    expect(code).not.toContain("evaluate(");
    expect(code).not.toContain("setLivePageTabTitle");
  });
});
