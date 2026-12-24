/**
 * Zero-script, strict offline CSP HTML document builder for rendered email bodies (ADR 0125).
 * Mirrors `livepage-html.ts` byte-0 CSP injection, tightened further by removing `script-src`
 * completely so no inline or external JavaScript can ever run inside an email body.
 */

export const MAIL_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

export const MAIL_HTML_PREFIX =
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MAIL_HTML_CSP}">`;

const MAIL_BASE_STYLE =
  `<style>html,body{margin:0;padding:12px 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.6;word-wrap:break-word;overflow-wrap:anywhere;}img{max-width:100%;height:auto;}blockquote{margin:8px 0;padding-left:12px;border-left:2px solid rgba(128,128,128,.35);opacity:.85;}pre{overflow-x:auto;padding:8px;border-radius:6px;background:rgba(128,128,128,.12);}@media(prefers-color-scheme:dark){body{color:#e6e8ec;background:transparent;}a{color:#7cb7ff;}}</style>`;

export function buildIsolatedMailHtml(sanitizedHtml: string, scheme: "light" | "dark"): string {
  const clean = sanitizedHtml.replace(/^\uFEFF+/, "");
  const colorMeta = `<meta name="color-scheme" content="${scheme}">`;
  return `${MAIL_HTML_PREFIX}${colorMeta}${MAIL_BASE_STYLE}${clean}`;
}
