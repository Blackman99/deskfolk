/**
 * Isolated HTML live-page document builder (ADR 0120, Stage 5).
 *
 * Prepends a fixed doctype + strict offline Content-Security-Policy at byte 0 of the document
 * (stripping any leading UTF-8 BOM) rather than scanning for `<head>`. Scanning for `<head>` can
 * be defeated by leading non-whitespace characters that push the HTML parser into `<body>` before
 * `<meta http-equiv="Content-Security-Policy">` is reached.
 *
 * Never injects a CSP nonce (a nonce would disable `'unsafe-inline'`, breaking single-file inline
 * scripts and event handlers), never sets `baseUrl`, and never wires an `onMessage` bridge.
 */

export const LIVE_PAGE_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";

export const LIVE_PAGE_HTML_PREFIX =
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${LIVE_PAGE_HTML_CSP}">`;

/**
 * Wrap raw `.html` source for the isolated `LivePageHtmlView` WebView.
 * Always places the strict no-network CSP at the absolute start of the document.
 */
export function buildIsolatedLivePageHtml(raw: string, scheme: "light" | "dark"): string {
  const clean = raw.replace(/^\uFEFF+/, "");
  const colorMeta = scheme === "dark" || scheme === "light" ? `<meta name="color-scheme" content="${scheme}">` : "";
  return `${LIVE_PAGE_HTML_PREFIX}${colorMeta}${clean}`;
}
