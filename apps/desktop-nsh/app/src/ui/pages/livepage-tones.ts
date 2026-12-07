import type { LivePageTone } from "@real-bot/protocol";

export type ToneLook = {
  badge: string;
  badgeText: string;
  metricValue: string;
  metricAccent: string;
  /** A callout's ground and edge (addendum 2). */
  callout: string;
  /** Text and icon tint on a tinted ground. */
  ink: string;
  tint: string;
  /** A solid fill: a progress bar, a step's dot. */
  fill: string;
};

const TONES: Record<LivePageTone, ToneLook> = {
  neutral: {
    badge: "bg-muted border-line",
    badgeText: "text-ink-secondary",
    metricValue: "text-ink",
    metricAccent: "border-line",
    callout: "bg-muted border-line",
    ink: "text-ink",
    tint: "tint-ink-muted",
    fill: "bg-muted-light",
  },
  info: {
    badge: "bg-accent-tint border-accent-border",
    badgeText: "text-brand",
    metricValue: "text-brand",
    metricAccent: "border-accent-border",
    callout: "bg-accent-tint border-accent-border",
    ink: "text-brand",
    tint: "tint-brand",
    fill: "bg-brand",
  },
  accent: {
    badge: "bg-accent-tint border-accent-border",
    badgeText: "text-brand",
    metricValue: "text-brand",
    metricAccent: "border-accent-border",
    callout: "bg-accent-tint border-accent-border",
    ink: "text-brand",
    tint: "tint-brand",
    fill: "bg-brand",
  },
  ok: {
    badge: "bg-ok-bg border-ok-line",
    badgeText: "text-ok-text",
    metricValue: "text-ok-text",
    metricAccent: "border-ok-line",
    callout: "bg-ok-bg border-ok-line",
    ink: "text-ok-text",
    tint: "tint-ok-text",
    fill: "bg-ok",
  },
  warn: {
    badge: "bg-warn-bg border-warn-line",
    badgeText: "text-warn-text",
    metricValue: "text-warn-text",
    metricAccent: "border-warn-line",
    callout: "bg-warn-bg border-warn-line",
    ink: "text-warn-text",
    tint: "tint-warn-text",
    fill: "bg-warn",
  },
  danger: {
    badge: "bg-danger-bg border-danger-line",
    badgeText: "text-danger-text",
    metricValue: "text-danger-text",
    metricAccent: "border-danger-line",
    callout: "bg-danger-bg border-danger-line",
    ink: "text-danger-text",
    tint: "tint-danger-text",
    fill: "bg-danger",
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
