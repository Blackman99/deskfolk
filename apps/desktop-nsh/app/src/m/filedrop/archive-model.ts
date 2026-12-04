import {
  FILE_DROP_SESSION_ID,
  FILEDROP_DESKTOP_RECEIVER,
  type FileDropCategory,
  type FileDropItem,
  type Message,
} from "@real-bot/protocol";
import { readStored, writeStored } from "../storage.ts";

export type FileDropViewMode = "chat" | "archive";
export type FileDropOriginTab = "all" | "desktop" | "remote";

const MODE_STORAGE_KEY = "real-bot.filedrop.mode";

export function loadFileDropMode(): FileDropViewMode {
  return readStored(MODE_STORAGE_KEY) === "archive" ? "archive" : "chat";
}

export function saveFileDropMode(mode: FileDropViewMode): void {
  writeStored(MODE_STORAGE_KEY, mode);
}

/** Builds the query path for `api.get(...)` so `api-base.ts` and `remote/api.ts` need no new methods. */
export function buildFileDropMessagesPath(opts: {
  cursor?: string | null;
  limit?: number;
  category?: FileDropCategory;
  q?: string;
  origin?: FileDropOriginTab;
  serverFilter: boolean;
}): string {
  const params = new URLSearchParams();
  if (opts.cursor) params.set("cursor", opts.cursor);
  if (opts.limit !== undefined) params.set("limit", String(opts.limit));
  if (opts.serverFilter) {
    if (opts.category && opts.category !== "all") params.set("category", opts.category);
    const trimmed = opts.q?.trim() ?? "";
    if (trimmed) params.set("q", trimmed.slice(0, 200));
    if (opts.origin && opts.origin !== "all") params.set("origin", opts.origin);
  }
  const qs = params.toString();
  return `/v1/sessions/${FILE_DROP_SESSION_ID}/messages${qs ? `?${qs}` : ""}`;
}

export type OriginCopy = {
  originThisDevice: string;
  originFromDesktop: string;
  originFromRemote: string;
  originFromNamed: (name: string) => string;
};

/** Formats a message's origin without ambiguous "本机" wording on phones. */
export function originDisplayLabel(
  message: Pick<Message, "origin_device" | "origin_name">,
  currentReceiverId: string,
  text: OriginCopy,
): string | null {
  const origin = message.origin_device;
  if (!origin) return null;
  if (origin === currentReceiverId) return text.originThisDevice;
  if (origin === FILEDROP_DESKTOP_RECEIVER) return text.originFromDesktop;
  if (message.origin_name && message.origin_name.trim()) return text.originFromNamed(message.origin_name.trim());
  return text.originFromRemote;
}

/** Month heading (`YYYY-MM`) for grouping image gallery tiles. */
export function monthKeyOf(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function formatMonthHeading(monthKey: string, locale: "zh" | "en"): string {
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!year || !month) return monthKey;
  if (locale === "zh") return `${year} 年 ${month} 月`;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[month - 1] ?? monthStr} ${year}`;
}

export type MonthGroup<T extends FileDropItem> = {
  monthKey: string;
  items: T[];
};

export function groupItemsByMonth<T extends FileDropItem>(items: readonly T[]): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = [];
  for (const item of items) {
    const key = monthKeyOf(item.message.created_at);
    const last = groups[groups.length - 1];
    if (last && last.monthKey === key) {
      last.items.push(item);
    } else {
      groups.push({ monthKey: key, items: [item] });
    }
  }
  return groups;
}

export function formatShortTimestamp(isoDate: string, locale: "zh" | "en"): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (d.getFullYear() === now.getFullYear()) {
    return locale === "zh" ? `${month}月${day}日 ${hh}:${mm}` : `${month}/${day} ${hh}:${mm}`;
  }
  return `${d.getFullYear()}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export const GALLERY_PADDING_X = 24;
export const GALLERY_GAP = 8;
const GALLERY_TARGET_TILE = 156;

/** Explicit square tile geometry (NSH/Taffy does not enforce Tailwind `aspect-square` on flex items). */
export function galleryGridMetrics(paneWidth: number): { columns: number; tileSize: number } {
  const inner = Math.max(240, paneWidth - GALLERY_PADDING_X);
  const columns =
    paneWidth < 460
      ? 3
      : Math.max(3, Math.floor((inner + GALLERY_GAP) / (GALLERY_TARGET_TILE + GALLERY_GAP)));
  const tileSize = Math.max(72, Math.floor((inner - GALLERY_GAP * (columns - 1)) / columns));
  return { columns, tileSize };
}
