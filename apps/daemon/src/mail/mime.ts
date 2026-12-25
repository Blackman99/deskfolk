/**
 * Zero-dependency RFC 5322 / MIME parser, RFC 2047/2231 decoder, MIME message builder,
 * and .mbox / .eml import/export helpers (ADR 0125).
 */
import type { MailAddress } from "@real-bot/protocol";

export type ParsedAttachment = {
  partId: string;
  cid: string | null;
  filename: string;
  mimeType: string;
  size: number;
  isInline: boolean;
  content: Uint8Array;
};

export type ParsedMimeMessage = {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  dateMs: number;
  textBody: string;
  htmlBody: string | null;
  attachments: ParsedAttachment[];
  rawHeaders: Array<{ name: string; value: string }>;
  contentType: string;
  isSmimeSigned: boolean;
  isSmimeEncrypted: boolean;
};

const CHARSET_ALIASES: Record<string, string> = {
  utf8: "utf-8",
  utf_8: "utf-8",
  "utf-8": "utf-8",
  "unicode-1-1-utf-8": "utf-8",
  gb2312: "gb18030",
  "gb_2312-80": "gb18030",
  "gb2312-80": "gb18030",
  csgb2312: "gb18030",
  "euc-cn": "gb18030",
  "cn-gb": "gb18030",
  gbk: "gb18030",
  "x-gbk": "gb18030",
  cp936: "gb18030",
  ms936: "gb18030",
  gb18030: "gb18030",
  big5: "big5",
  "big5-hkscs": "big5",
  cp950: "big5",
  latin1: "windows-1252",
  "iso-8859-1": "windows-1252",
  "iso8859-1": "windows-1252",
  "iso_8859-1": "windows-1252",
  "us-ascii": "utf-8",
  ascii: "utf-8",
  shift_jis: "shift_jis",
  "shift-jis": "shift_jis",
  sjis: "shift_jis",
  "x-sjis": "shift_jis",
  cp932: "shift_jis",
  ms932: "shift_jis",
  "euc-jp": "euc-jp",
  "iso-2022-jp": "iso-2022-jp",
  "euc-kr": "euc-kr",
  euc_kr: "euc-kr",
  ks_c_5601_1987: "euc-kr",
  "ks_c_5601-1987": "euc-kr",
  cp949: "euc-kr",
  "windows-1252": "windows-1252",
  utf16: "utf-16",
  "utf-16": "utf-16",
  utf16le: "utf-16le",
  "utf-16le": "utf-16le",
  utf16be: "utf-16be",
  "utf-16be": "utf-16be",
};

function normalizeCharsetName(charset: string): string {
  const cleaned = charset.split("*")[0]!.trim().replace(/^["']|["']$/g, "").toLowerCase();
  return CHARSET_ALIASES[cleaned] ?? (cleaned || "utf-8");
}

export function decodeBytes(bytes: Uint8Array, charset = "utf-8"): string {
  let normalized = normalizeCharsetName(charset);
  if (normalized === "utf-16") {
    normalized = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-16le";
  }
  try {
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function hexNibble(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
  if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
  return -1;
}

/** Decode Quoted-Printable directly on raw bytes so literal 8-bit octets (e.g. UTF-8 0x80..0x9F) are preserved verbatim. */
export function decodeQuotedPrintableToBytes(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 0x3d) {
      // Soft line break: `=` + optional horizontal whitespace + CRLF or LF (RFC 2045 §6.7).
      let j = i + 1;
      while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x09)) j++;
      if (j < bytes.length && bytes[j] === 0x0d && j + 1 < bytes.length && bytes[j + 1] === 0x0a) {
        i = j + 1;
        continue;
      }
      if (j < bytes.length && bytes[j] === 0x0a) {
        i = j;
        continue;
      }
      if (i + 2 < bytes.length) {
        const hi = hexNibble(bytes[i + 1]!);
        const lo = hexNibble(bytes[i + 2]!);
        if (hi !== -1 && lo !== -1) {
          out.push((hi << 4) | lo);
          i += 2;
          continue;
        }
      }
    }
    out.push(b);
  }
  return new Uint8Array(out);
}

function rawStringToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

export function decodeQuotedPrintable(input: string, charset = "utf-8"): string {
  return decodeBytes(decodeQuotedPrintableToBytes(rawStringToBytes(input)), charset);
}

export function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(clean, "base64"));
}

/** Decode RFC 2047 encoded-words (`=?charset?B|Q?text?=`) in mail headers. */
export function decodeMimeWords(raw: string): string {
  // Collapse whitespace between adjacent encoded-words per RFC 2047 section 6.2.
  const collapsed = raw.replace(/\?=\s+=\?/g, "?==?");
  const wordRe = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;
  // Merge adjacent encoded-words sharing the same charset before decoding bytes so
  // multi-byte characters split across word boundaries do not produce replacement chars.
  let out = "";
  let lastIndex = 0;
  let pendingCharset: string | null = null;
  let pendingChunks: Uint8Array[] = [];

  const flush = () => {
    if (!pendingChunks.length || pendingCharset === null) return;
    const total = pendingChunks.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of pendingChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    out += decodeBytes(merged, pendingCharset);
    pendingCharset = null;
    pendingChunks = [];
  };

  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(collapsed)) !== null) {
    if (m.index > lastIndex) {
      flush();
      out += collapsed.slice(lastIndex, m.index);
    }
    const charset = normalizeCharsetName(m[1]!);
    const enc = m[2]!.toUpperCase();
    const text = m[3]!;
    try {
      const chunk =
        enc === "B"
          ? decodeBase64ToBytes(text)
          : decodeQuotedPrintableToBytes(rawStringToBytes(text.replace(/_/g, " ")));
      if (pendingCharset !== null && pendingCharset !== charset) {
        flush();
      }
      pendingCharset = charset;
      pendingChunks.push(chunk);
    } catch {
      flush();
      out += text;
    }
    lastIndex = m.index + m[0].length;
  }
  flush();
  if (lastIndex < collapsed.length) out += collapsed.slice(lastIndex);
  return out;
}

/** Parse RFC 5322 address headers into `{ name, address }[]`. */
export function parseAddressList(raw: string): MailAddress[] {
  if (!raw.trim()) return [];
  const decoded = decodeMimeWords(raw);
  const parts: string[] = [];
  let cur = "";
  let inQuote = false;
  let depth = 0;
  for (let i = 0; i < decoded.length; i++) {
    const c = decoded[i]!;
    if (c === '"' && decoded[i - 1] !== "\\") inQuote = !inQuote;
    else if (!inQuote && c === "(") depth++;
    else if (!inQuote && c === ")" && depth > 0) depth--;
    else if (!inQuote && depth === 0 && c === ",") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());

  const out: MailAddress[] = [];
  for (const part of parts) {
    const angle = /^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(part);
    if (angle) {
      const name = angle[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"').trim();
      out.push({ name, address: angle[2]!.trim().toLowerCase() });
      continue;
    }
    const bare = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(part);
    if (bare) {
      const addr = bare[1]!.toLowerCase();
      const name = part.replace(bare[0], "").replace(/[()"]/g, "").trim();
      out.push({ name, address: addr });
    }
  }
  return out;
}

function decodeHeaderBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252", { fatal: false }).decode(bytes);
  }
}

function splitHeaderAndBody(raw: Uint8Array): { headerText: string; bodyBytes: Uint8Array } {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) {
      return {
        headerText: decodeHeaderBytes(raw.subarray(0, i)),
        bodyBytes: raw.subarray(i + 4),
      };
    }
    if (raw[i] === 10 && raw[i + 1] === 10) {
      return {
        headerText: decodeHeaderBytes(raw.subarray(0, i)),
        bodyBytes: raw.subarray(i + 2),
      };
    }
  }
  return { headerText: decodeHeaderBytes(raw), bodyBytes: new Uint8Array(0) };
}

function parseHeaders(headerText: string): Array<{ name: string; value: string }> {
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, " ");
  const lines = unfolded.split(/\r?\n/);
  const headers: Array<{ name: string; value: string }> = [];
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    headers.push({ name, value });
  }
  return headers;
}

function headerValue(headers: Array<{ name: string; value: string }>, name: string): string {
  const lower = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value ?? "";
}

function decodePercentEncoded(encoded: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === "%" && i + 2 < encoded.length) {
      const hi = hexNibble(encoded.charCodeAt(i + 1));
      const lo = hexNibble(encoded.charCodeAt(i + 2));
      if (hi !== -1 && lo !== -1) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    bytes.push(encoded.charCodeAt(i) & 0xff);
  }
  return decodeBytes(new Uint8Array(bytes), charset || "utf-8");
}

function parseHeaderParams(raw: string): { main: string; params: Record<string, string> } {
  const parts: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"' && raw[i - 1] !== "\\") inQuote = !inQuote;
    if (ch === ";" && !inQuote) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);

  const main = (parts[0] ?? "").trim().toLowerCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i]!.trim();
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const key = seg.slice(0, eq).trim().toLowerCase();
    let val = seg.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\"/g, '"');
    }
    params[key] = val;
  }
  // Handle RFC 2231 `filename*=utf-8''...` (and non-UTF-8 charsets like GBK).
  for (const [k, v] of Object.entries(params)) {
    if (k.endsWith("*")) {
      const base = k.slice(0, -1);
      const m = /^([^']*)'[^']*'(.*)$/.exec(v);
      if (m) {
        params[base] = decodePercentEncoded(m[2]!, m[1] || "utf-8");
      }
    }
  }
  return { main, params };
}

function decodeTransferBytes(bodyBytes: Uint8Array, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") {
    return decodeBase64ToBytes(Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength).toString("ascii"));
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintableToBytes(bodyBytes);
  }
  return bodyBytes;
}

/**
 * Split a MIME `multipart/*` body directly on raw `Uint8Array` boundaries.
 * Never round-trips through `TextDecoder("latin1")`, which maps `0x80..0x9F` to
 * Windows-1252 code points and corrupts 8-bit UTF-8/GBK bodies and binary parts.
 */
function splitMultipart(bodyBytes: Uint8Array, boundary: string): Uint8Array[] {
  const buf = Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength);
  const marker = Buffer.from(`--${boundary}`, "utf8");
  const parts: Uint8Array[] = [];
  let partStart = -1;
  let searchFrom = 0;

  while (searchFrom <= buf.length - marker.length) {
    const idx = buf.indexOf(marker, searchFrom);
    if (idx === -1) break;
    if (idx > 0 && buf[idx - 1] !== 0x0a) {
      searchFrom = idx + 1;
      continue;
    }
    let after = idx + marker.length;
    const isClosing = after + 1 < buf.length && buf[after] === 0x2d && buf[after + 1] === 0x2d;
    if (!isClosing) {
      while (after < buf.length && (buf[after] === 0x20 || buf[after] === 0x09)) after++;
      const atEol =
        after === buf.length ||
        buf[after] === 0x0a ||
        (buf[after] === 0x0d && (after + 1 === buf.length || buf[after + 1] === 0x0a));
      if (!atEol) {
        searchFrom = idx + 1;
        continue;
      }
    }

    if (partStart !== -1) {
      let partEnd = idx;
      if (partEnd >= partStart + 2 && buf[partEnd - 2] === 0x0d && buf[partEnd - 1] === 0x0a) {
        partEnd -= 2;
      } else if (partEnd >= partStart + 1 && buf[partEnd - 1] === 0x0a) {
        partEnd -= 1;
      }
      parts.push(bodyBytes.subarray(partStart, partEnd));
    }

    if (isClosing) {
      partStart = -1;
      break;
    }

    if (after < buf.length && buf[after] === 0x0d && after + 1 < buf.length && buf[after + 1] === 0x0a) {
      after += 2;
    } else if (after < buf.length && buf[after] === 0x0a) {
      after += 1;
    }
    partStart = after;
    searchFrom = after;
  }

  if (partStart !== -1 && partStart < bodyBytes.length) {
    let partEnd = bodyBytes.length;
    if (partEnd >= partStart + 2 && buf[partEnd - 2] === 0x0d && buf[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= partStart + 1 && buf[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }
    parts.push(bodyBytes.subarray(partStart, partEnd));
  }

  return parts;
}

function sniffHtmlCharset(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 4096)).toString("latin1");
  const m = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(head);
  return m?.[1]?.trim() || null;
}

/** Parse a complete raw RFC 5322 / MIME email into structured fields, bodies, and attachments. */
export function parseMimeMessage(rawInput: Uint8Array | string): ParsedMimeMessage {
  const rawBytes = typeof rawInput === "string" ? new TextEncoder().encode(rawInput) : rawInput;
  const { headerText, bodyBytes } = splitHeaderAndBody(rawBytes);
  const rawHeaders = parseHeaders(headerText);

  const ctHeader = headerValue(rawHeaders, "content-type") || "text/plain; charset=utf-8";
  const ct = parseHeaderParams(ctHeader);
  const smimeType = (ct.params["smime-type"] ?? "").toLowerCase();
  const isSmimeSigned =
    ct.main === "multipart/signed" ||
    ((ct.main === "application/pkcs7-mime" || ct.main === "application/x-pkcs7-mime") && smimeType === "signed-data");
  const isSmimeEncrypted =
    (ct.main === "application/pkcs7-mime" || ct.main === "application/x-pkcs7-mime") &&
    (smimeType === "enveloped-data" || smimeType === "");

  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ParsedAttachment[] = [];

  function walk(headers: Array<{ name: string; value: string }>, body: Uint8Array, partPrefix: string, depth: number): void {
    if (depth > 12) return;
    const partCt = parseHeaderParams(headerValue(headers, "content-type") || "text/plain; charset=utf-8");
    const disp = parseHeaderParams(headerValue(headers, "content-disposition"));
    const enc = headerValue(headers, "content-transfer-encoding");
    const cidRaw = headerValue(headers, "content-id").trim().replace(/^<|>$/g, "") || null;

    if (partCt.main.startsWith("multipart/") && partCt.params.boundary) {
      const children = splitMultipart(body, partCt.params.boundary);
      children.forEach((child, idx) => {
        const split = splitHeaderAndBody(child);
        walk(parseHeaders(split.headerText), split.bodyBytes, partPrefix ? `${partPrefix}.${idx + 1}` : `${idx + 1}`, depth + 1);
      });
      return;
    }

    const decodedBytes = decodeTransferBytes(body, enc);
    const filenameRaw = disp.params.filename ?? partCt.params.name ?? "";
    const filename = filenameRaw ? decodeMimeWords(filenameRaw) : "";
    const isAttachment =
      disp.main === "attachment" ||
      (disp.main === "inline" && Boolean(cidRaw || filename)) ||
      (partCt.main !== "text/plain" && partCt.main !== "text/html" && !partCt.main.startsWith("multipart/"));

    if (partCt.main === "text/plain" && !isAttachment) {
      textParts.push(decodeBytes(decodedBytes, partCt.params.charset || "utf-8"));
      return;
    }
    if (partCt.main === "text/html" && !isAttachment) {
      const headerCharset = partCt.params.charset?.trim();
      const lowerHeaderCharset = headerCharset?.toLowerCase() ?? "";
      const effectiveCharset =
        headerCharset && lowerHeaderCharset !== "us-ascii" && lowerHeaderCharset !== "ascii"
          ? headerCharset
          : sniffHtmlCharset(decodedBytes) ?? headerCharset ?? "utf-8";
      htmlParts.push(decodeBytes(decodedBytes, effectiveCharset));
      return;
    }
    if (isAttachment || filename || cidRaw) {
      attachments.push({
        partId: partPrefix || "1",
        cid: cidRaw,
        filename: filename || `attachment-${partPrefix || "1"}`,
        mimeType: partCt.main || "application/octet-stream",
        size: decodedBytes.byteLength,
        isInline: disp.main === "inline" || Boolean(cidRaw),
        content: decodedBytes,
      });
    }
  }

  walk(rawHeaders, bodyBytes, "", 0);

  const messageId = headerValue(rawHeaders, "message-id").trim() || `<gen-${Date.now()}-${Math.random().toString(36).slice(2)}@deskfolk.local>`;
  const inReplyTo = headerValue(rawHeaders, "in-reply-to").trim() || null;
  const refsRaw = headerValue(rawHeaders, "references");
  const references = refsRaw ? refsRaw.match(/<[^>]+>/g) ?? [] : [];
  const dateRaw = headerValue(rawHeaders, "date");
  const parsedDate = dateRaw ? Date.parse(dateRaw) : NaN;
  const dateMs = Number.isFinite(parsedDate) ? parsedDate : Date.now();
  const subject = decodeMimeWords(headerValue(rawHeaders, "subject"));
  const htmlBody = htmlParts.length ? htmlParts.join("\n") : null;
  const textBody = textParts.length ? textParts.join("\n") : htmlBody ? stripHtmlToText(htmlBody) : "";

  return {
    messageId,
    inReplyTo,
    references,
    from: parseAddressList(headerValue(rawHeaders, "from")),
    to: parseAddressList(headerValue(rawHeaders, "to")),
    cc: parseAddressList(headerValue(rawHeaders, "cc")),
    bcc: parseAddressList(headerValue(rawHeaders, "bcc")),
    replyTo: parseAddressList(headerValue(rawHeaders, "reply-to")),
    subject,
    dateMs,
    textBody,
    htmlBody,
    attachments,
    rawHeaders,
    contentType: ct.main,
    isSmimeSigned,
    isSmimeEncrypted,
  };
}

export function stripHtmlToText(html: string): string {
  // Strip HTML comments and hidden containers often used for invisible prompt injection.
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(head|title|style|script|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  // Iteratively drop elements with `hidden` attribute or invisible inline styles (display:none,
  // visibility:hidden, opacity:0, font-size:0, max-height:0) up to 4 nesting passes.
  const hiddenTag =
    /<([a-z][a-z0-9-]*)\b[^>]*(?:\bhidden(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?|\bstyle\s*=\s*(?:"[^"]*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)|font-size\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*;|\s*$)|max-height\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*;|\s*$))[^"]*"|'[^']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)|font-size\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*;|\s*$)|max-height\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*;|\s*$))[^']*'))[^>]*>[\s\S]*?<\/\1>/gi;
  for (let i = 0; i < 4; i++) {
    const next = cleaned.replace(hiddenTag, " ");
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // Strip zero-width & Unicode bidi spoofing characters.
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const UNSAFE_HEADER_RE = /[\r\n\0]/;
const SAFE_EMAIL_RE = /^[^\s<>@,;"'\\/\x00-\x1f\x7f]+@[^\s<>@,;"'\\/\x00-\x1f\x7f]+$/;

/** Reject CR/LF/NUL/angle-bracket characters that could inject SMTP commands or RFC 5322 headers. */
export function assertSafeEmailAddress(address: string, field = "address"): string {
  const trimmed = address.trim();
  if (!trimmed || UNSAFE_HEADER_RE.test(trimmed) || !SAFE_EMAIL_RE.test(trimmed)) {
    throw new Error(`Invalid ${field}: contains illegal characters or malformed email address`);
  }
  const at = trimmed.indexOf("@");
  const domain = trimmed.slice(at + 1);
  if (!domain || (!domain.includes(".") && domain.toLowerCase() !== "localhost")) {
    throw new Error(`Invalid ${field}: malformed domain`);
  }
  return trimmed;
}

function assertSafeHeaderToken(value: string, field: string): string {
  if (UNSAFE_HEADER_RE.test(value)) {
    throw new Error(`Invalid ${field}: header injection characters are not allowed`);
  }
  return value;
}

function encodeHeaderWord(value: string): string {
  const safe = value.replace(/[\r\n\0]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(safe)) return safe;
  return `=?UTF-8?B?${Buffer.from(safe, "utf8").toString("base64")}?=`;
}

function formatAddress(addr: MailAddress): string {
  const cleanAddr = assertSafeEmailAddress(addr.address, "email address");
  const cleanName = addr.name.replace(/[\r\n\0]+/g, " ").trim();
  if (!cleanName) return cleanAddr;
  return `${encodeHeaderWord(cleanName)} <${cleanAddr}>`;
}

function foldBase64(bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join("\r\n");
}

export type BuildMimeInput = {
  from: MailAddress;
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  subject: string;
  textBody: string;
  htmlBody?: string | null;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date?: Date;
  attachments?: Array<{ filename: string; mimeType: string; content: Uint8Array }>;
  includeBccHeader?: boolean;
};

/**
 * Build outer RFC 5322 envelope headers separately from the inner MIME entity so S/MIME
 * signing/encryption only wraps the MIME entity while preserving From/To/Subject/Date/Message-ID outside.
 */
export function buildMimeParts(input: BuildMimeInput): { envelopeHeaders: string[]; mimeEntityBytes: Uint8Array } {
  const envelopeHeaders: string[] = [
    `Date: ${(input.date ?? new Date()).toUTCString()}`,
    `From: ${formatAddress(input.from)}`,
    `Message-ID: ${assertSafeHeaderToken(input.messageId, "Message-ID")}`,
    `Subject: ${encodeHeaderWord(input.subject)}`,
    `MIME-Version: 1.0`,
  ];
  if (input.to.length) envelopeHeaders.push(`To: ${input.to.map(formatAddress).join(", ")}`);
  if (input.cc?.length) envelopeHeaders.push(`Cc: ${input.cc.map(formatAddress).join(", ")}`);
  if (input.includeBccHeader && input.bcc?.length) envelopeHeaders.push(`Bcc: ${input.bcc.map(formatAddress).join(", ")}`);
  if (input.inReplyTo) envelopeHeaders.push(`In-Reply-To: ${assertSafeHeaderToken(input.inReplyTo, "In-Reply-To")}`);
  if (input.references?.length) envelopeHeaders.push(`References: ${input.references.map((r) => assertSafeHeaderToken(r, "References")).join(" ")}`);

  const hasHtml = Boolean(input.htmlBody && input.htmlBody.trim().length > 0);
  const hasAtt = Boolean(input.attachments && input.attachments.length > 0);
  const rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  const renderBodyPart = (): { header: string; body: string } => {
    if (!hasHtml) {
      return {
        header: "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64",
        body: foldBase64(new TextEncoder().encode(input.textBody)),
      };
    }
    const altBoundary = `df_alt_${rand}`;
    const body = [
      `--${altBoundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      foldBase64(new TextEncoder().encode(input.textBody)),
      `--${altBoundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      foldBase64(new TextEncoder().encode(input.htmlBody!)),
      `--${altBoundary}--`,
    ].join("\r\n");
    return {
      header: `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      body,
    };
  };

  const inner = renderBodyPart();
  if (!hasAtt) {
    const raw = `${inner.header}\r\n\r\n${inner.body}\r\n`;
    return { envelopeHeaders, mimeEntityBytes: new TextEncoder().encode(raw) };
  }

  const mixBoundary = `df_mix_${rand}`;
  const chunks: string[] = [
    `Content-Type: multipart/mixed; boundary="${mixBoundary}"`,
    "",
    `--${mixBoundary}`,
    inner.header,
    "",
    inner.body,
  ];
  for (const att of input.attachments!) {
    const safeName = encodeHeaderWord(att.filename);
    chunks.push(
      `--${mixBoundary}`,
      `Content-Type: ${att.mimeType || "application/octet-stream"}; name="${safeName}"`,
      `Content-Disposition: attachment; filename="${safeName}"`,
      "Content-Transfer-Encoding: base64",
      "",
      foldBase64(att.content),
    );
  }
  chunks.push(`--${mixBoundary}--`, "");
  return { envelopeHeaders, mimeEntityBytes: new TextEncoder().encode(chunks.join("\r\n")) };
}

/** Build a compliant RFC 5322 / MIME message ready for SMTP submission or IMAP APPEND. */
export function buildMimeMessage(input: BuildMimeInput): Uint8Array {
  const { envelopeHeaders, mimeEntityBytes } = buildMimeParts(input);
  const prefix = new TextEncoder().encode(`${envelopeHeaders.join("\r\n")}\r\n`);
  const out = new Uint8Array(prefix.byteLength + mimeEntityBytes.byteLength);
  out.set(prefix, 0);
  out.set(mimeEntityBytes, prefix.byteLength);
  return out;
}

const FROM_PREFIX = new Uint8Array([0x46, 0x72, 0x6f, 0x6d, 0x20]); // "From "
const QUOTED_FROM_PREFIX = new Uint8Array([0x3e, 0x46, 0x72, 0x6f, 0x6d, 0x20]); // ">From "
const CRLF_BYTES = new Uint8Array([0x0d, 0x0a]);

function startsWithBytes(buf: Uint8Array, start: number, end: number, prefix: Uint8Array): boolean {
  if (end - start < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buf[start + i] !== prefix[i]) return false;
  }
  return true;
}

function joinByteLines(lines: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < lines.length; i++) {
    total += lines[i]!.byteLength;
    if (i > 0) total += 2;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      out.set(CRLF_BYTES, offset);
      offset += 2;
    }
    out.set(lines[i]!, offset);
    offset += lines[i]!.byteLength;
  }
  return out;
}

/** Split an RFC 4155 `.mbox` stream into individual raw `.eml` messages without corrupting 8-bit octets. */
export function splitMboxMessages(mboxBytes: Uint8Array): Uint8Array[] {
  const messages: Uint8Array[] = [];
  let current: Uint8Array[] = [];
  let lineStart = 0;

  const processLine = (start: number, end: number) => {
    const trimmedEnd = end > start && mboxBytes[end - 1] === 0x0d ? end - 1 : end;
    if (startsWithBytes(mboxBytes, start, trimmedEnd, FROM_PREFIX)) {
      if (current.length > 0) {
        messages.push(joinByteLines(current));
        current = [];
      }
      return;
    }
    if (startsWithBytes(mboxBytes, start, trimmedEnd, QUOTED_FROM_PREFIX)) {
      current.push(mboxBytes.subarray(start + 1, trimmedEnd));
    } else {
      current.push(mboxBytes.subarray(start, trimmedEnd));
    }
  };

  for (let i = 0; i < mboxBytes.length; i++) {
    if (mboxBytes[i] === 0x0a) {
      processLine(lineStart, i);
      lineStart = i + 1;
    }
  }
  if (lineStart < mboxBytes.length) {
    processLine(lineStart, mboxBytes.length);
  }
  if (current.length > 0) messages.push(joinByteLines(current));
  return messages;
}
