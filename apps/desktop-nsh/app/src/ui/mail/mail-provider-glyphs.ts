/**
 * Vector marks for every built-in mail provider preset (`packages/protocol/src/mail-providers.ts`).
 * Pure `<path>` / geometry only (no `<text>` elements, no duplicate `xmlns`), rendered as cached SVG
 * data URIs on brand tiles like `settings/AgentLogo.tsx`.
 */
import type { MailProviderPresetId } from "@real-bot/protocol";

export type MailProviderTile = {
  background: string;
  color?: string;
  padding?: number;
  custom?: boolean;
};

/** Brand tile styling keyed by every preset id so adding a preset without a logo fails typecheck. */
export const MAIL_PROVIDER_TILES: Record<MailProviderPresetId, MailProviderTile> = {
  icloud: { background: "#ffffff", padding: 0.14 },
  gmail: { background: "#ffffff", padding: 0.14 },
  outlook: { background: "#ffffff", padding: 0.14 },
  qq: { background: "#ffffff", padding: 0.14 },
  "163": { background: "#d92b2b", color: "#ffffff", padding: 0.1 },
  "126": { background: "#16a34a", color: "#ffffff", padding: 0.1 },
  exmail: { background: "#ffffff", padding: 0.14 },
  alimail: { background: "#ffffff", padding: 0.14 },
  feishu_mail: { background: "#ffffff", padding: 0.14 },
  lark_mail: { background: "#ffffff", padding: 0.14 },
  fastmail: { background: "#ffffff", padding: 0.14 },
  custom: { background: "", padding: 0.16, custom: true },
};

/** Pure-vector 24×24 SVG glyphs keyed by every `MailProviderPresetId`. */
export const MAIL_PROVIDER_GLYPHS: Record<MailProviderPresetId, string> = {
  // iCloud Mail: blue cloud silhouette
  icloud:
    '<svg viewBox="0 0 24 24"><defs><linearGradient id="mp-icloud" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#48b3ff"/><stop offset="100%" stop-color="#007aff"/></linearGradient></defs><path d="M7.2 18.5h10.1a4.2 4.2 0 0 0 .5-8.37A5.6 5.6 0 0 0 6.95 8.8a3.85 3.85 0 0 0 .25 9.7z" fill="url(#mp-icloud)"/></svg>',

  // Gmail: signature four-color M envelope
  gmail:
    '<svg viewBox="0 0 24 24"><path d="M2 7.2V18a1.5 1.5 0 0 0 1.5 1.5H6V11.2L2 8.2z" fill="#4285f4"/><path d="M22 7.2V18a1.5 1.5 0 0 1-1.5 1.5H18V11.2l4-3z" fill="#34a853"/><path d="M18 11.2V5.4l2.2-1.65A1.35 1.35 0 0 1 22 4.8v2.4l-4 4z" fill="#fbbc04"/><path d="M6 11.2V5.4l6 4.5 6-4.5v5.8l-6 4.5-6-4.5z" fill="#ea4335"/><path d="M2 7.2V4.8a1.35 1.35 0 0 1 1.8-1.05L6 5.4v5.8l-4-4z" fill="#c5221f"/></svg>',

  // Outlook: layered Microsoft blue envelope + O badge
  outlook:
    '<svg viewBox="0 0 24 24"><rect x="9" y="4" width="12.5" height="15.5" rx="2" fill="#28a8ea"/><path d="M9 9.5l6.25 4.2L21.5 9.5v8A2 2 0 0 1 19.5 19.5H11a2 2 0 0 1-2-2v-8z" fill="#0364b8"/><path d="M9 12.2l6.25 4.2 6.25-4.2V17.5a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2v-5.3z" fill="#14447d"/><rect x="2" y="6.5" width="11.5" height="11.5" rx="2" fill="#0078d4"/><circle cx="7.75" cy="12.25" r="3.1" fill="none" stroke="#ffffff" stroke-width="1.9"/></svg>',

  // QQ Mail: bright QQ blue envelope with signature golden flap
  qq:
    '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.6" fill="#12b7f5"/><path d="M2.6 6.4L12 13.4l9.4-7a2.5 2.5 0 0 0-2-1.4H4.6a2.5 2.5 0 0 0-2 1.4z" fill="#ffc300"/><path d="M2.4 17.8l6.3-5.6L12 14.6l3.3-2.4 6.3 5.6a2.4 2.4 0 0 1-1.6.7H4a2.4 2.4 0 0 1-1.6-.7z" fill="#0b9be0"/></svg>',

  // 163 NetEase Mail: crisp path-drawn "163" monogram on NetEase red tile
  "163":
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 9.4L5 7.8v8.4"/><path d="M13 8.2a3.3 3.3 0 0 0-4.2 2.9v2.3a2.4 2.4 0 1 0 4.8 0 2.3 2.3 0 0 0-2.4-2.3 2.3 2.3 0 0 0-2.4 1.6"/><path d="M16.4 8.6a2.4 2.4 0 0 1 4.2 1.5 2 2 0 0 1-2.1 2 2.2 2.2 0 0 1 2.3 2.2 2.5 2.5 0 0 1-4.5 1.4"/></svg>',

  // 126 NetEase Mail: crisp path-drawn "126" monogram on NetEase green tile
  "126":
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 9.4L5 7.8v8.4"/><path d="M8.8 9.8a2.3 2.3 0 0 1 4.3-.2c.4 1-.2 2.1-1.4 3.1L8.6 16h4.8"/><path d="M20.6 8.2a3.3 3.3 0 0 0-4.2 2.9v2.3a2.4 2.4 0 1 0 4.8 0 2.3 2.3 0 0 0-2.4-2.3 2.3 2.3 0 0 0-2.4 1.6"/></svg>',

  // Tencent Exmail: Tencent blue corporate mail emblem
  exmail:
    '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.4" fill="#0052d9"/><path d="M3 7l9 6.2L21 7" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.5 13.5l5.5 4.2" stroke="#66a3ff" stroke-width="1.6" stroke-linecap="round"/><path d="M8.5 13.5L3 17.7" stroke="#66a3ff" stroke-width="1.6" stroke-linecap="round"/></svg>',

  // Alibaba Enterprise Mail: Alibaba orange mail emblem
  alimail:
    '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.6" fill="#ff6a00"/><path d="M3.2 7.2L12 13.4l8.8-6.2" fill="none" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 15.6h7" stroke="#ffd2ad" stroke-width="1.8" stroke-linecap="round"/></svg>',

  // Feishu Mail: Feishu folded cyan + royal blue wing emblem
  feishu_mail:
    '<svg viewBox="0 0 24 24"><path d="M4.2 5.2l11.2 4.3-4.6 4.7-6.6-9z" fill="#00d6b9"/><path d="M15.4 9.5l4.9-1.2-9.5 10.6-3.3-3.1 7.9-6.3z" fill="#3370ff"/><path d="M4.2 5.2l6.6 9-3.3 1.6-3.3-10.6z" fill="#133c9a" opacity="0.88"/></svg>',

  // Lark Mail: Lark global bright teal/blue bird-wing + envelope accent
  lark_mail:
    '<svg viewBox="0 0 24 24"><path d="M3.5 13.2L13.2 4l2.1 5.6-11.8 3.6z" fill="#00d6b9"/><path d="M15.3 9.6l5.2-1.4-6.9 11.4-4.7-4.5 6.4-5.5z" fill="#3370ff"/><path d="M3.5 13.2l5.4 1.9 4.7 4.5-6.6-1.4-3.5-5z" fill="#00a896"/></svg>',

  // Fastmail: deep navy + electric blue + yellow wing envelope
  fastmail:
    '<svg viewBox="0 0 24 24"><path d="M2.5 7.5a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-9z" fill="#1e3a8a"/><path d="M3 7l9 6.5L21 7" fill="none" stroke="#facc15" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.5 16.5l6.8-4.8 2.7 2 2.7-2 6.8 4.8a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#3b82f6" opacity="0.85"/></svg>',

  // Custom IMAP / SMTP: themed server + mail outline in the app's own ink
  custom:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="1.8"/><rect x="3" y="13" width="18" height="7" rx="1.8"/><circle cx="7" cy="7.5" r="0.8" fill="currentColor" stroke="none"/><circle cx="7" cy="16.5" r="0.8" fill="currentColor" stroke="none"/></svg>',
};

const uriCache = new Map<string, string>();

/** Builds a cached SVG data URI for `preset`, safe in both Chromium and WebKit (single `xmlns`). */
export function mailProviderLogoUri(preset: MailProviderPresetId, color: string, size: number): string {
  const key = `${preset}|${color}|${size}`;
  const hit = uriCache.get(key);
  if (hit) return hit;
  const raw = MAIL_PROVIDER_GLYPHS[preset] ?? MAIL_PROVIDER_GLYPHS.custom;
  const svg = raw
    .replace(/currentColor/g, color)
    .replace(/(<svg\b[^>]*?)\s+xmlns="[^"]*"/, "$1")
    .replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" `);
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  uriCache.set(key, uri);
  return uri;
}
