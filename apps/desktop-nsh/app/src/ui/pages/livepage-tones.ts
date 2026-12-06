import type { LivePageTone } from "@real-bot/protocol";

export type ToneLook = {
  badge: string;
  badgeText: string;
  metricValue: string;
  metricAccent: string;
};

const TONES: Record<LivePageTone, ToneLook> = {
  neutral: {
    badge: "bg-muted border-line",
    badgeText: "text-ink-secondary",
    metricValue: "text-ink",
    metricAccent: "border-line",
  },
  info: {
    badge: "bg-accent-tint border-accent-border",
    badgeText: "text-brand",
    metricValue: "text-brand",
    metricAccent: "border-accent-border",
  },
  accent: {
    badge: "bg-accent-tint border-accent-border",
    badgeText: "text-brand",
    metricValue: "text-brand",
    metricAccent: "border-accent-border",
  },
  ok: {
    badge: "bg-ok-bg border-ok-line",
    badgeText: "text-ok-text",
    metricValue: "text-ok-text",
    metricAccent: "border-ok-line",
  },
  warn: {
    badge: "bg-warn-bg border-warn-line",
    badgeText: "text-warn-text",
    metricValue: "text-warn-text",
    metricAccent: "border-warn-line",
  },
  danger: {
    badge: "bg-danger-bg border-danger-line",
    badgeText: "text-danger-text",
    metricValue: "text-danger-text",
    metricAccent: "border-danger-line",
  },
};

export function toneLook(tone?: LivePageTone | null): ToneLook {
  return (tone && TONES[tone]) || TONES.neutral;
}

export function resolveCellTone(
  value: string | number | boolean | null | undefined,
  tones?: Readonly<Record<string, LivePageTone>>,
): LivePageTone {
  if (!tones || value === null || value === undefined) return "neutral";
  const key = String(value);
  return tones[key] ?? tones[key.toLowerCase()] ?? "neutral";
}
