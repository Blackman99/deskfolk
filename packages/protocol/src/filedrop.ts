import type { Attachment, Message } from "./messages.ts";

/** Categories shown in the file-drop archive view (shared by daemon filter and client extractor). */
export const FILEDROP_CATEGORIES = ["all", "image", "file", "link", "text"] as const;
export type FileDropCategory = (typeof FILEDROP_CATEGORIES)[number];
export type FileDropFilterCategory = Exclude<FileDropCategory, "all">;
export const FILEDROP_FILTER_CATEGORIES: readonly FileDropFilterCategory[] = ["image", "file", "link", "text"];

/** Canonical receiver / origin identifier for the local Mac desktop app. */
export const FILEDROP_DESKTOP_RECEIVER = "desktop" as const;

/** Normalize a request scope device id (`"local"` / empty -> `"desktop"`). */
export function normalizeOriginDevice(deviceId?: string | null): string {
  if (!deviceId || deviceId === "local") return FILEDROP_DESKTOP_RECEIVER;
  return deviceId;
}

export function isFileDropFilterCategory(value: unknown): value is FileDropFilterCategory {
  return typeof value === "string" && (FILEDROP_FILTER_CATEGORIES as readonly string[]).includes(value);
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "heic",
  "heif",
]);

function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Raster image attachments belong to the "image" gallery; videos and other files belong to "file". */
export function isFileDropImageAttachment(att: Pick<Attachment, "original_filename" | "workspace_relpath" | "mime" | "is_dir">): boolean {
  if (att.is_dir) return false;
  if (typeof att.mime === "string") {
    const mime = att.mime.toLowerCase();
    if (mime.startsWith("image/") && mime !== "image/svg+xml") return true;
  }
  if (IMAGE_EXTENSIONS.has(extensionOf(att.original_filename))) return true;
  if (IMAGE_EXTENSIONS.has(extensionOf(att.workspace_relpath))) return true;
  return false;
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi;
const TRAILING_PUNCT = /[.,;:!?'"\]}>，。；：！？】》」』]+$/;

function trimUrlCandidate(raw: string): string {
  let s = raw.replace(TRAILING_PUNCT, "");
  // Strip unmatched trailing ')' so "(https://example.com)" keeps a clean URL while preserving Wikipedia-style parens.
  while (s.endsWith(")")) {
    const opens = (s.match(/\(/g) ?? []).length;
    const closes = (s.match(/\)/g) ?? []).length;
    if (closes > opens) s = s.slice(0, -1).replace(TRAILING_PUNCT, "");
    else break;
  }
  return s;
}

function extractHostFromHttpUrl(raw: string): string | null {
  const match = /^https?:\/\/([^/?#\s]+)/i.exec(raw);
  if (!match) return null;
  let authority = match[1]!;
  const at = authority.lastIndexOf("@");
  if (at >= 0) authority = authority.slice(at + 1);
  if (!authority) return null;
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end <= 1) return null;
    return authority.slice(0, end + 1).toLowerCase();
  }
  const host = authority.split(":")[0] ?? "";
  if (!host || host.startsWith(".") || host.endsWith(".") || host.includes("..")) return null;
  return host.toLowerCase();
}

type RawUrlMatch = { url: string; host: string; start: number; end: number };

function scanFileDropUrls(body: string): RawUrlMatch[] {
  if (!body || !body.includes("://")) return [];
  const matches: RawUrlMatch[] = [];
  URL_PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_PATTERN.exec(body)) !== null) {
    const cleaned = trimUrlCandidate(m[0]);
    if (!cleaned) continue;
    const host = extractHostFromHttpUrl(cleaned);
    if (!host) continue;
    matches.push({
      url: cleaned,
      host,
      start: m.index,
      end: m.index + cleaned.length,
    });
  }
  return matches;
}

/** Extract unique http/https URLs from a file-drop message body in appearance order. */
export function extractFileDropUrls(body: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of scanFileDropUrls(body)) {
    if (seen.has(m.url)) continue;
    seen.add(m.url);
    out.push(m.url);
  }
  return out;
}

/** True when the message body consists solely of URLs (and whitespace), so it lives only under "link". */
export function isPureFileDropUrlBody(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) return false;
  const matches = scanFileDropUrls(body);
  if (matches.length === 0) return false;
  let cursor = 0;
  for (const m of matches) {
    if (body.slice(cursor, m.start).trim().length > 0) return false;
    cursor = m.end;
  }
  return body.slice(cursor).trim().length === 0;
}

export type FileDropMessageFilter = {
  category?: FileDropCategory;
  q?: string;
  origin?: string;
};

export type FileDropItem =
  | { kind: "image"; key: string; message: Message; attachment: Attachment }
  | { kind: "file"; key: string; message: Message; attachment: Attachment }
  | { kind: "link"; key: string; message: Message; url: string; host: string; note: string }
  | { kind: "text"; key: string; message: Message; text: string };

export function matchesFileDropOrigin(originDevice: string | null | undefined, originFilter?: string): boolean {
  if (!originFilter || originFilter === "all") return true;
  if (!originDevice) return false;
  if (originFilter === FILEDROP_DESKTOP_RECEIVER) return originDevice === FILEDROP_DESKTOP_RECEIVER;
  if (originFilter === "remote") return originDevice !== FILEDROP_DESKTOP_RECEIVER;
  return originDevice === originFilter;
}

function messageBodyMatchesQuery(body: string, needle: string): boolean {
  return body.toLowerCase().includes(needle);
}

function attachmentMatchesQuery(att: Pick<Attachment, "original_filename" | "workspace_relpath">, needle: string): boolean {
  return att.original_filename.toLowerCase().includes(needle) || att.workspace_relpath.toLowerCase().includes(needle);
}

/** Shared predicate used by daemon sparse-scan filtering and client fallback filtering. */
export function messageMatchesFileDropFilter(message: Message, filter: FileDropMessageFilter): boolean {
  if (message.kind !== "user") return false;
  if (!matchesFileDropOrigin(message.origin_device, filter.origin)) return false;

  const needle = (filter.q ?? "").trim().toLowerCase();
  if (needle) {
    const inBody = messageBodyMatchesQuery(message.body, needle);
    const inAtt = message.attachments.some((att) => attachmentMatchesQuery(att, needle));
    if (!inBody && !inAtt) return false;
  }

  const category = filter.category ?? "all";
  if (category === "all") {
    return message.attachments.length > 0 || message.body.trim().length > 0;
  }
  if (category === "image") {
    return message.attachments.some((att) => isFileDropImageAttachment(att));
  }
  if (category === "file") {
    return message.attachments.some((att) => !isFileDropImageAttachment(att));
  }
  if (category === "link") {
    return extractFileDropUrls(message.body).length > 0;
  }
  return message.body.trim().length > 0 && !isPureFileDropUrlBody(message.body);
}

/** Expand a file-drop message into categorized archive items, optionally filtered by category and query. */
export function extractFileDropItems(message: Message, filter: FileDropMessageFilter = {}): FileDropItem[] {
  if (message.kind !== "user") return [];
  if (!matchesFileDropOrigin(message.origin_device, filter.origin)) return [];

  const category = filter.category ?? "all";
  const needle = (filter.q ?? "").trim().toLowerCase();
  const bodyMatched = needle ? messageBodyMatchesQuery(message.body, needle) : true;
  const items: FileDropItem[] = [];

  for (const att of message.attachments) {
    const isImg = isFileDropImageAttachment(att);
    const kind = isImg ? "image" : "file";
    if (category !== "all" && category !== kind) continue;
    if (needle && !attachmentMatchesQuery(att, needle) && !bodyMatched) continue;
    items.push({ kind, key: `${message.id}:att:${att.id}`, message, attachment: att });
  }

  const trimmed = message.body.trim();
  if (trimmed) {
    const matches = scanFileDropUrls(message.body);
    const pureUrl = matches.length > 0 && isPureFileDropUrlBody(message.body);

    if (category === "all" || category === "link") {
      const seen = new Set<string>();
      for (const m of matches) {
        if (seen.has(m.url)) continue;
        seen.add(m.url);
        if (needle && !m.url.toLowerCase().includes(needle) && !bodyMatched) continue;
        items.push({
          kind: "link",
          key: `${message.id}:link:${m.url}`,
          message,
          url: m.url,
          host: m.host,
          note: pureUrl ? "" : trimmed,
        });
      }
    }

    if ((category === "all" || category === "text") && !pureUrl) {
      if (!needle || bodyMatched) {
        items.push({ kind: "text", key: `${message.id}:text`, message, text: trimmed });
      }
    }
  }

  return items;
}
