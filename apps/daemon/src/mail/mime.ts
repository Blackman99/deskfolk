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
  "utf-8": "utf-8",
  gb2312: "gb18030",
  gbk: "gb18030",
  gb18030: "gb18030",
  big5: "big5",
  latin1: "windows-1252",
  "iso-8859-1": "windows-1252",
  "us-ascii": "utf-8",
  ascii: "utf-8",
  shift_jis: "shift_jis",
  sjis: "shift_jis",
  "euc-jp": "euc-jp",
  "iso-2022-jp": "iso-2022-jp",
  "euc-kr": "euc-kr",
  "windows-1252": "windows-1252",
};

export function decodeBytes(bytes: Uint8Array, charset = "utf-8"): string {
  const normalized = CHARSET_ALIASES[charset.trim().toLowerCase()] ?? charset.trim().toLowerCase();
  try {
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

export function decodeQuotedPrintable(input: string, charset = "utf-8"): string {
  const cleaned = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (ch === "=" && i + 2 < cleaned.length) {
      const hex = cleaned.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(cleaned.charCodeAt(i) & 0xff);
  }
  return decodeBytes(new Uint8Array(bytes), charset);
}

export function decodeBase64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(clean, "base64"));
}

/** Decode RFC 2047 encoded-words (`=?charset?B|Q?text?=`) in mail headers. */
export function decodeMimeWords(raw: string): string {
  // Collapse whitespace between adjacent encoded-words per RFC 2047 section 6.2.
  const collapsed = raw.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_full, charset: string, enc: string, text: string) => {
    try {
      if (enc.toUpperCase() === "B") {
        return decodeBytes(decodeBase64ToBytes(text), charset);
      }
      const q = text.replace(/_/g, " ");
      return decodeQuotedPrintable(q, charset);
    } catch {
      return text;
    }
  });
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

function splitHeaderAndBody(raw: Uint8Array): { headerText: string; bodyBytes: Uint8Array } {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) {
      return {
        headerText: new TextDecoder("latin1").decode(raw.subarray(0, i)),
        bodyBytes: raw.subarray(i + 4),
      };
    }
    if (raw[i] === 10 && raw[i + 1] === 10) {
      return {
        headerText: new TextDecoder("latin1").decode(raw.subarray(0, i)),
        bodyBytes: raw.subarray(i + 2),
      };
    }
  }
  return { headerText: new TextDecoder("latin1").decode(raw), bodyBytes: new Uint8Array(0) };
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

function parseHeaderParams(raw: string): { main: string; params: Record<string, string> } {
  const parts = raw.split(";");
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
  // Handle RFC 2231 `filename*=utf-8''...`
  for (const [k, v] of Object.entries(params)) {
    if (k.endsWith("*")) {
      const base = k.slice(0, -1);
      const m = /^([^']*)'[^']*'(.*)$/.exec(v);
      if (m) {
        try {
          params[base] = decodeURIComponent(m[2]!);
        } catch {
          params[base] = m[2]!;
        }
      }
    }
  }
  return { main, params };
}

function decodeTransferBytes(bodyBytes: Uint8Array, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") {
    return decodeBase64ToBytes(new TextDecoder("latin1").decode(bodyBytes));
  }
  if (enc === "quoted-printable") {
    const text = new TextDecoder("latin1").decode(bodyBytes).replace(/=\r?\n/g, "");
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "=" && i + 2 < text.length && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
        out.push(parseInt(text.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        out.push(text.charCodeAt(i) & 0xff);
      }
    }
    return new Uint8Array(out);
  }
  return bodyBytes;
}

function splitMultipart(bodyBytes: Uint8Array, boundary: string): Uint8Array[] {
  const latin = new TextDecoder("latin1").decode(bodyBytes);
  const marker = `--${boundary}`;
  const segments = latin.split(marker);
  const parts: Uint8Array[] = [];
  for (let i = 1; i < segments.length; i++) {
    let seg = segments[i]!;
    if (seg.startsWith("--")) break;
    if (seg.startsWith("\r\n")) seg = seg.slice(2);
    else if (seg.startsWith("\n")) seg = seg.slice(1);
    if (seg.endsWith("\r\n")) seg = seg.slice(0, -2);
    else if (seg.endsWith("\n")) seg = seg.slice(0, -1);
    const bytes = new Uint8Array(seg.length);
    for (let j = 0; j < seg.length; j++) bytes[j] = seg.charCodeAt(j) & 0xff;
    parts.push(bytes);
  }
  return parts;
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
      htmlParts.push(decodeBytes(decodedBytes, partCt.params.charset || "utf-8"));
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
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function encodeHeaderWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function formatAddress(addr: MailAddress): string {
  if (!addr.name.trim()) return addr.address;
  return `${encodeHeaderWord(addr.name.trim())} <${addr.address}>`;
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
    `Message-ID: ${input.messageId}`,
    `Subject: ${encodeHeaderWord(input.subject)}`,
    `MIME-Version: 1.0`,
  ];
  if (input.to.length) envelopeHeaders.push(`To: ${input.to.map(formatAddress).join(", ")}`);
  if (input.cc?.length) envelopeHeaders.push(`Cc: ${input.cc.map(formatAddress).join(", ")}`);
  if (input.includeBccHeader && input.bcc?.length) envelopeHeaders.push(`Bcc: ${input.bcc.map(formatAddress).join(", ")}`);
  if (input.inReplyTo) envelopeHeaders.push(`In-Reply-To: ${input.inReplyTo}`);
  if (input.references?.length) envelopeHeaders.push(`References: ${input.references.join(" ")}`);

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

/** Split an RFC 4155 `.mbox` stream into individual raw `.eml` messages. */
export function splitMboxMessages(mboxBytes: Uint8Array): Uint8Array[] {
  const text = new TextDecoder("latin1").decode(mboxBytes);
  const lines = text.split(/\r?\n/);
  const messages: Uint8Array[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("From ") && current.length > 0) {
      messages.push(latin1ToBytes(current.join("\r\n")));
      current = [];
      continue;
    }
    if (line.startsWith("From ") && current.length === 0) continue;
    current.push(line.startsWith(">From ") ? line.slice(1) : line);
  }
  if (current.length > 0) messages.push(latin1ToBytes(current.join("\r\n")));
  return messages;
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}
