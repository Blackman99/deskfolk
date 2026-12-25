/**
 * Security-first HTML email sanitizer (ADR 0125).
 * Defense-in-depth beside the strict script-disabled, network-blocked WebView CSP:
 * - Removes scripts, iframes, objects, embeds, forms, base tags, and meta refresh redirects.
 * - Removes inline event handlers (`on*`) and dangerous URL schemes (`javascript:`, `vbscript:`).
 * - Resolves `cid:` inline images to safe `data:` URIs.
 * - Blocks remote `http(s):` images by default to stop tracking pixels, recording `hasRemoteImages`.
 */
import type { ParsedAttachment } from "./mime";

export type SanitizeMailHtmlResult = {
  html: string;
  hasRemoteImages: boolean;
  remoteImageUrls: string[];
};

const MAX_INLINE_CID_BYTES = 5 * 1024 * 1024;
const ALLOWED_INLINE_IMAGE_MIME = /^image\/(png|jpeg|jpg|gif|webp|avif|bmp|x-icon)$/i;

export function sanitizeMailHtml(
  rawHtml: string,
  inlineAttachments: readonly ParsedAttachment[] = [],
  allowRemoteImages = false,
): SanitizeMailHtmlResult {
  const cidMap = new Map<string, ParsedAttachment>();
  for (const att of inlineAttachments) {
    if (att.cid) cidMap.set(att.cid.toLowerCase(), att);
  }

  const remoteUrls = new Set<string>();
  let html = rawHtml.replace(/^\uFEFF+/, "");

  // 1. Strip dangerous element blocks completely.
  const dropWithContent = ["script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "svg"];
  for (const tag of dropWithContent) {
    html = html.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, "gi"), "");
    html = html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), "");
  }

  // 2. Strip `<meta http-equiv="refresh">`, `<base>`, `<link>`, `<form>`, `<input>`, `<button>`.
  html = html.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
  html = html.replace(/<(base|link)\b[^>]*>/gi, "");
  html = html.replace(/<\/?(form|input|textarea|select|option|button)\b[^>]*>/gi, "");

  // 3. Strip inline `on*` event handlers and `srcdoc`.
  html = html.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // 4. Neutralize javascript:/vbscript:/data:text/html links in href/src/action.
  html = html.replace(
    /(\s(?:href|src|action|xlink:href)\s*=\s*)(["']?)\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"'\s>]*\2/gi,
    '$1"#"',
  );

  // 5. Rewrite `cid:` image sources to safe data URIs.
  html = html.replace(
    /(\bsrc\s*=\s*)(["'])cid:([^"']+)\2/gi,
    (_m, prefix: string, quote: string, cidRaw: string) => {
      const att = cidMap.get(cidRaw.trim().toLowerCase());
      if (!att || att.content.byteLength > MAX_INLINE_CID_BYTES || !ALLOWED_INLINE_IMAGE_MIME.test(att.mimeType)) {
        return `${prefix}${quote}${quote}`;
      }
      const b64 = Buffer.from(att.content).toString("base64");
      return `${prefix}${quote}data:${att.mimeType};base64,${b64}${quote}`;
    },
  );

  // 6. Block remote `http(s):` images (`<img src>`, `srcset`, `background`, CSS `url(...)`),
  // handling both quoted and unquoted attribute values.
  html = html.replace(
    /(<img\b[^>]*?\b)src(\s*=\s*)(?:(["'])(https?:\/\/[^"']+)\3|(https?:\/\/[^\s"'<>]+))/gi,
    (_m, before: string, eq: string, quote: string | undefined, quotedUrl: string | undefined, bareUrl: string | undefined) => {
      const url = quotedUrl ?? bareUrl ?? "";
      const q = quote ?? '"';
      remoteUrls.add(url);
      if (allowRemoteImages) return `${before}src${eq}${q}${url}${q}`;
      return `${before}data-df-blocked-src${eq}${q}${url}${q} src=""`;
    },
  );
  html = html.replace(
    /\bsrcset\s*=\s*(["'])([^"']+)\1/gi,
    (_m, quote: string, val: string) => {
      if (/https?:\/\//i.test(val)) remoteUrls.add(val.split(",")[0]!.trim().split(/\s+/)[0]!);
      return allowRemoteImages ? `srcset=${quote}${val}${quote}` : "";
    },
  );
  html = html.replace(
    /\bbackground\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi,
    (_m, quote: string, url: string) => {
      remoteUrls.add(url);
      return allowRemoteImages ? `background=${quote}${url}${quote}` : "";
    },
  );
  html = html.replace(
    /url\(\s*(["']?)(https?:\/\/[^"')]+)\1\s*\)/gi,
    (_m, _quote: string, url: string) => {
      remoteUrls.add(url);
      return allowRemoteImages ? `url("${url}")` : "none";
    },
  );

  // 7. Strip CSS `@import` which can phone home.
  html = html.replace(/@import\b[^;]+;?/gi, "");

  return {
    html,
    hasRemoteImages: remoteUrls.size > 0,
    remoteImageUrls: [...remoteUrls],
  };
}
