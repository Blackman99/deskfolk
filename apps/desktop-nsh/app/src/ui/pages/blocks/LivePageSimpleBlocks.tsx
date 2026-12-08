/**
 * The small blocks of a live page (ADR 0120, addendum 2): metric cards (with unit, change and a
 * tiny trend), a strip of them, callouts, key–value pairs, progress bars, steps, dividers, code and
 * before/after. Each takes its node and its own width; none reads a dataset.
 */
import { Text, View } from "nsh";
import type { LivePageMetricBody, LivePageNode, LivePageTone } from "@real-bot/protocol";
import { resolveLivePageRelativePath, isSafeLivePageUrl } from "@real-bot/protocol";
import { balancedPerLine, chunk, fitCount, METRIC_MAX_WIDTH, shareWidth } from "../../../m/pages/livepage-layout.ts";
import { diffCounts, diffLines, diffMarkdown, fenced } from "../../../m/pages/livepage-diff.ts";
import { formatLivePageCell } from "../../../m/pages/livepage-query.ts";
import { copy, runtime } from "../../../runtime";
import { Icon, type IconName } from "../../Icon";
import { MarkdownBody } from "../../lazy-views";
import { openWebLink } from "../../open-web-link";
import { toneLook } from "../livepage-tones";
import type { LivePageBlockCtx } from "./block-ctx";
import { Sparkline } from "./LivePageChart";

type Of<T extends LivePageNode["type"]> = Extract<LivePageNode, { type: T }>;
const lp = () => copy().livepage;
const locale = (): "zh" | "en" => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");

/** Which way a change points and whether that is good: a number's sign, or a leading +/− in text. */
function deltaLook(delta: NonNullable<LivePageMetricBody["delta"]>): { dir: "up" | "down" | "flat"; tone: LivePageTone } {
  const n = typeof delta.value === "number" ? delta.value : Number.parseFloat(String(delta.value).replace(/[^\d.+-]/g, ""));
  const text = String(delta.value).trim();
  const dir = Number.isFinite(n) && n !== 0 ? (n > 0 ? "up" : "down") : text.startsWith("-") || text.startsWith("−") ? "down" : text.startsWith("+") ? "up" : "flat";
  if (dir === "flat") return { dir, tone: "neutral" };
  const good = delta.good ?? "up";
  return { dir, tone: dir === good ? "ok" : "danger" };
}

/** One metric card: label, value with unit, the change and a tiny trend. */
export function MetricCard(props: { body: LivePageMetricBody; testID?: string; width: () => number }) {
  const look = () => toneLook(props.body.tone);
  const delta = () => (props.body.delta ? deltaLook(props.body.delta) : null);
  return (
    <View
      testID={props.testID}
      class={`px-[14px] py-[12px] rounded-(--radius-card-sm) border bg-pane gap-[6px] min-w-0 ${look().metricAccent}`}
    >
      <Text class="text-[12px] font-medium text-ink-muted line-clamp-1">{props.body.label}</Text>
      <View class="flex-row items-end gap-[6px] min-w-0">
        <Text class={`text-[24px] leading-[28px] font-semibold line-clamp-1 shrink ${look().metricValue}`}>{String(props.body.value)}</Text>
        <If when={props.body.unit}>
          <Text class="text-[13px] text-ink-muted pb-[3px] shrink-0">{props.body.unit ?? ""}</Text>
        </If>
      </View>
      <If when={delta()}>
        {() => {
          const d = delta()!;
          const tl = toneLook(d.tone);
          return (
            <View class="flex-row items-center gap-[4px] min-w-0">
              <If when={d.dir !== "flat"}>
                <Icon name={d.dir === "up" ? "arrow-up" : "arrow-down"} size={12} class={tl.tint} />
              </If>
              <Text class={`text-[12px] font-medium ${tl.ink}`}>{String(props.body.delta!.value)}</Text>
              <Text class="text-[11px] text-ink-muted">{lp().sinceLast}</Text>
            </View>
          );
        }}
      </If>
      <If when={(props.body.spark?.length ?? 0) > 1}>
        {() => <Sparkline values={props.body.spark ?? []} tone={props.body.tone} width={Math.max(40, Math.min(props.width(), METRIC_MAX_WIDTH) - 28)} height={28} />}
      </If>
      <If when={props.body.hint}>
        <Text class="text-[11px] text-ink-secondary line-clamp-2">{props.body.hint ?? ""}</Text>
      </If>
    </View>
  );
}

/** A strip of metrics: wraps into even lines, each card at most 320 wide, packed left. */
export function MetricsStrip(props: { node: Of<"metrics">; width: () => number; pathKey: string }) {
  const per = () => balancedPerLine(props.node.items.length, fitCount(props.width(), 150, props.node.items.length));
  const cardWidth = () => shareWidth(props.width(), per());
  return (
    <View testID={`livepage-metrics-${props.pathKey}`} class="gap-3 min-w-0">
      {() =>
        chunk(
          props.node.items.map((body, i) => ({ body, i })),
          per(),
        ).map((line) => (
          <View class="flex-row items-stretch gap-3 min-w-0">
            {line.map(({ body, i }) => (
              <View class="flex-1 min-w-0 max-w-[320px]">
                <MetricCard body={body} width={cardWidth} testID={`livepage-metric-${props.pathKey}-${i}`} />
              </View>
            ))}
          </View>
        ))
      }
    </View>
  );
}

const CALLOUT_ICON: Record<LivePageTone, IconName> = {
  neutral: "info",
  info: "info",
  accent: "sparkles",
  ok: "check",
  warn: "bell",
  danger: "shield",
};

export function Callout(props: { node: Of<"callout">; ctx: LivePageBlockCtx; pathKey: string }) {
  const tone = () => props.node.tone ?? "info";
  const look = () => toneLook(tone());
  return (
    <View testID={`livepage-callout-${props.pathKey}`} class={`flex-row gap-[10px] px-[14px] py-[12px] rounded-(--radius-card-sm) border min-w-0 ${look().callout}`}>
      <Icon name={CALLOUT_ICON[tone()]} size={16} class={`${look().tint} shrink-0 mt-[2px]`} />
      <View class="flex-1 min-w-0 gap-[4px]">
        <If when={props.node.title}>
          <Text class={`text-[13px] font-semibold ${look().ink}`}>{props.node.title ?? ""}</Text>
        </If>
        <MarkdownBody
          source={props.node.markdown}
          copyLabel={copy().chat.copyCode}
          copiedLabel={copy().chat.copied}
          onOpenArtifact={(rel) => props.ctx.openFile(resolveLivePageRelativePath(props.ctx.pagePath, rel) ?? rel)}
          onOpenImage={(rel, from) => props.ctx.openImage(resolveLivePageRelativePath(props.ctx.pagePath, rel) ?? rel, from)}
          loadArtifactImage={(rel, signal) => {
            if (!props.ctx.api) return Promise.reject(new Error("API unavailable"));
            return props.ctx.api.getWorkspaceFileBlob(resolveLivePageRelativePath(props.ctx.pagePath, rel) ?? rel, undefined, { size: "thumb", signal });
          }}
        />
      </View>
    </View>
  );
}

export function KeyValues(props: { node: Of<"kv">; ctx: LivePageBlockCtx; width: () => number; pathKey: string }) {
  const declared = () => Math.max(1, Math.min(3, Math.round(props.node.columns ?? (props.node.items.length >= 4 ? 2 : 1))));
  const cols = () => fitCount(props.width(), 220, declared());
  const value = (item: Of<"kv">["items"][number]) => {
    const text = formatLivePageCell(item.value, item.as, { locale: locale() });
    if (item.as === "badge" || item.tone) {
      const tl = toneLook(item.tone);
      return (
        <View class={`px-[8px] py-[2px] rounded-full border self-start ${tl.badge}`}>
          <Text class={`text-[12px] font-medium ${tl.badgeText}`}>{text}</Text>
        </View>
      );
    }
    if (item.as === "url" && typeof item.value === "string" && isSafeLivePageUrl(item.value)) {
      return (
        <View role="link" onPress={() => openWebLink(String(item.value))} class="cursor-pointer self-start">
          <Text class="text-[13px] text-brand underline line-clamp-2">{text}</Text>
        </View>
      );
    }
    if (item.as === "path" && typeof item.value === "string" && resolveLivePageRelativePath(props.ctx.pagePath, item.value)) {
      return (
        <View role="link" onPress={() => props.ctx.openFile(resolveLivePageRelativePath(props.ctx.pagePath, String(item.value))!)} class="cursor-pointer self-start">
          <Text class="text-[13px] font-mono text-brand underline">{text}</Text>
        </View>
      );
    }
    const mono = item.as === "code" || item.as === "path";
    return <Text class={`text-[13px] text-ink ${mono ? "font-mono" : ""}`}>{text}</Text>;
  };
  return (
    <View testID={`livepage-kv-${props.pathKey}`} class="gap-[10px] min-w-0">
      {() =>
        chunk(props.node.items, cols()).map((line) => (
          <View class="flex-row items-start gap-4 min-w-0">
            {line.map((item) => (
              <View class="flex-1 min-w-0 gap-[3px] pb-[8px] border-b border-line-subtle">
                <Text class="text-[11px] font-medium text-ink-muted">{item.label}</Text>
                {value(item)}
                <If when={item.hint}>
                  <Text class="text-[11px] text-ink-muted">{item.hint ?? ""}</Text>
                </If>
              </View>
            ))}
            {Array.from({ length: cols() - line.length }, () => (
              <View class="flex-1 min-w-0" />
            ))}
          </View>
        ))
      }
    </View>
  );
}

export function ProgressBar(props: { node: Of<"progress">; pathKey: string }) {
  const max = () => (props.node.max && props.node.max > 0 ? props.node.max : 100);
  const share = () => Math.max(0, Math.min(1, props.node.value / max()));
  const look = () => toneLook(props.node.tone ?? "accent");
  const figure = () => {
    const pct = Math.round(share() * 100);
    return props.node.max ? `${props.node.value} / ${props.node.max} · ${pct}%` : `${pct}%`;
  };
  return (
    <View testID={`livepage-progress-${props.pathKey}`} class="gap-[6px] min-w-0">
      <View class="flex-row items-baseline justify-between gap-2 min-w-0">
        <Text class="text-[13px] font-medium text-ink line-clamp-1 flex-1 min-w-0">{props.node.label}</Text>
        <Text class="text-[12px] text-ink-secondary shrink-0">{figure()}</Text>
      </View>
      <View class="h-[6px] rounded-full bg-line overflow-hidden" accessibilityLabel={figure()}>
        <View class={`h-full rounded-full ${look().fill}`} style={{ width: `${share() * 100}%` }} />
      </View>
      <If when={props.node.hint}>
        <Text class="text-[11px] text-ink-muted">{props.node.hint ?? ""}</Text>
      </If>
    </View>
  );
}

const STEP_LOOK = {
  done: { icon: "check", tone: "ok" },
  current: { icon: "target", tone: "accent" },
  todo: { icon: null, tone: "neutral" },
  blocked: { icon: "x", tone: "danger" },
  skipped: { icon: "minus", tone: "neutral" },
} as const satisfies Record<string, { icon: IconName | null; tone: LivePageTone }>;

/** Steps: across when there is room for up to six, else down the page. */
export function Steps(props: { node: Of<"steps">; width: () => number; pathKey: string }) {
  const across = () => props.width() >= 640 && props.node.items.length <= 6;
  const dot = (state: keyof typeof STEP_LOOK) => {
    const look = STEP_LOOK[state];
    const tl = toneLook(look.tone);
    return (
      <View
        class={`w-[22px] h-[22px] rounded-full items-center justify-center shrink-0 border ${
          state === "todo" ? "border-line bg-pane" : state === "current" ? "border-accent-border bg-accent-tint" : tl.badge
        }`}
      >
        {look.icon ? <Icon name={look.icon} size={12} class={tl.tint} /> : null}
      </View>
    );
  };
  const label = (item: Of<"steps">["items"][number]) => {
    const state = item.state ?? "todo";
    return (
      <View class="gap-[2px] min-w-0">
        <Text
          class={`text-[13px] line-clamp-2 ${state === "current" ? "text-ink font-semibold" : state === "skipped" ? "text-ink-muted line-through" : state === "todo" ? "text-ink-secondary" : "text-ink"}`}
        >
          {item.title}
        </Text>
        <Text class={`text-[11px] ${state === "blocked" ? "text-danger-text" : "text-ink-muted"}`}>
          {item.note ? `${lp().stepState[state]} · ${item.note}` : lp().stepState[state]}
        </Text>
      </View>
    );
  };
  return (
    <View testID={`livepage-steps-${props.pathKey}`} class="min-w-0">
      {() =>
        across() ? (
          <View class="flex-row items-start min-w-0">
            {props.node.items.map((item, i) => (
              <View class="flex-1 min-w-0 gap-[6px]">
                <View class="flex-row items-center min-w-0">
                  {dot(item.state ?? "todo")}
                  <If when={i < props.node.items.length - 1}>
                    <View class={`flex-1 h-[2px] mx-[6px] ${item.state === "done" ? "bg-ok" : "bg-line"}`} />
                  </If>
                </View>
                <View class="pr-2 min-w-0">{label(item)}</View>
              </View>
            ))}
          </View>
        ) : (
          <View class="gap-0 min-w-0">
            {props.node.items.map((item, i) => (
              <View class="flex-row items-stretch gap-[10px] min-w-0">
                <View class="items-center">
                  {dot(item.state ?? "todo")}
                  <If when={i < props.node.items.length - 1}>
                    <View class={`w-[2px] flex-1 min-h-[14px] my-[3px] ${item.state === "done" ? "bg-ok" : "bg-line"}`} />
                  </If>
                </View>
                <View class="flex-1 min-w-0 pb-[12px]">{label(item)}</View>
              </View>
            ))}
          </View>
        )
      }
    </View>
  );
}

export function Divider(props: { node: Of<"divider"> }) {
  return (
    <View class="flex-row items-center gap-[10px] py-[4px] min-w-0">
      <If when={props.node.label} else={<View class="flex-1 h-[1px] bg-line" />}>
        <Text class="text-[11px] font-semibold text-ink-muted uppercase tracking-[0.04em] shrink-0">{props.node.label ?? ""}</Text>
        <View class="flex-1 h-[1px] bg-line" />
      </If>
    </View>
  );
}

/** Code with the app's colours and its copy button, through the Markdown renderer. */
export function CodeBlockNode(props: { node: Of<"code">; pathKey: string }) {
  return (
    <View testID={`livepage-code-${props.pathKey}`} class="gap-[6px] min-w-0">
      <If when={props.node.title}>
        <Text class="text-[12px] font-semibold text-ink-secondary font-mono">{props.node.title ?? ""}</Text>
      </If>
      <MarkdownBody source={fenced(props.node.code, props.node.lang ?? "")} copyLabel={lp().codeCopy} copiedLabel={copy().chat.copied} />
    </View>
  );
}

export function DiffNode(props: { node: Of<"diff">; pathKey: string }) {
  const lines = () => diffLines(props.node.before, props.node.after);
  const counts = () => diffCounts(lines());
  return (
    <View testID={`livepage-diff-${props.pathKey}`} class="gap-[6px] min-w-0">
      <View class="flex-row items-center gap-2 min-w-0">
        <If when={props.node.title}>
          <Text class="text-[12px] font-semibold text-ink-secondary font-mono flex-1 min-w-0 line-clamp-1">{props.node.title ?? ""}</Text>
        </If>
        <Text class="text-[11px] font-medium text-danger-text">{`−${counts().removed}`}</Text>
        <Text class="text-[11px] font-medium text-ok-text">{`+${counts().added}`}</Text>
      </View>
      <MarkdownBody source={diffMarkdown(lines())} copyLabel={lp().codeCopy} copiedLabel={copy().chat.copied} />
    </View>
  );
}
