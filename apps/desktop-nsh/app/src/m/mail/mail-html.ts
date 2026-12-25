/**
 * Zero-script, strict offline CSP HTML document builder for rendered email bodies (ADR 0125).
 * Mirrors `livepage-html.ts` byte-0 CSP injection, tightened further by removing `script-src`
 * completely so no inline or external JavaScript can ever run inside an email body.
 */
import {
  adaptMailHtmlForDarkMode,
  DEFAULT_DARK_MAIL_PALETTE,
  DEFAULT_LIGHT_MAIL_PALETTE,
  type MailThemePalette,
} from "./mail-dark-mode.ts";

export { DEFAULT_DARK_MAIL_PALETTE, DEFAULT_LIGHT_MAIL_PALETTE, type MailThemePalette } from "./mail-dark-mode.ts";

export const MAIL_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

export const MAIL_HTML_PREFIX =
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MAIL_HTML_CSP}">`;

function buildMailBaseStyle(scheme: "light" | "dark", palette: MailThemePalette): string {
  // Important: never put `overflow-wrap: anywhere` on `html, body` — it inherits into `<th>`/`<td>`
  // and collapses auto-layout table columns to 1 character wide (e.g. GitHub Actions `Status`).
  return `<style>
html{margin:0;padding:0;background-color:${palette.bg};-webkit-text-size-adjust:100%;text-size-adjust:100%;}
body{margin:0;padding:16px 20px;background-color:${palette.bg};color:${palette.text};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.6;-webkit-font-smoothing:antialiased;word-break:normal;overflow-wrap:break-word;}
a{color:${palette.link};overflow-wrap:anywhere;}
img{max-width:100%;height:auto;}
img[data-df-blocked-src]:not([src^="data:"]):not([src^="blob:"]),img[src=""],img:not([src]){display:none!important;}
table{max-width:100%;border-collapse:collapse;}
th,td{word-break:normal;overflow-wrap:normal;}
hr{border:0;border-top:1px solid ${palette.border};}
blockquote{margin:8px 0;padding-left:12px;border-left:2px solid ${palette.border};color:${palette.muted};}
pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;}
pre{overflow-x:auto;padding:10px 12px;border-radius:6px;background:${palette.surface};}
</style>`;
}

export function buildIsolatedMailHtml(
  sanitizedHtml: string,
  scheme: "light" | "dark",
  palette?: Partial<MailThemePalette>,
): string {
  const clean = sanitizedHtml.replace(/^\uFEFF+/, "");
  const resolvedPalette: MailThemePalette = {
    ...(scheme === "dark" ? DEFAULT_DARK_MAIL_PALETTE : DEFAULT_LIGHT_MAIL_PALETTE),
    ...palette,
  };
  const body = scheme === "dark" ? adaptMailHtmlForDarkMode(clean, resolvedPalette) : clean;
  const viewportMeta = `<meta name="viewport" content="width=device-width,initial-scale=1">`;
  const colorMeta = `<meta name="color-scheme" content="${scheme}">`;
  const baseStyle = buildMailBaseStyle(scheme, resolvedPalette);
  return `${MAIL_HTML_PREFIX}${viewportMeta}${colorMeta}${baseStyle}${body}`;
}
