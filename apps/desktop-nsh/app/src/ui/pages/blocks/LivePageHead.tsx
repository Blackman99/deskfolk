/**
 * A live page's head (ADR 0120, addendum 2): icon, title and status; a subtitle; where the data
 * comes from and how fresh it is; the page's own buttons and Refresh (which only fills the
 * composer). Narrow, the buttons go under the title.
 */
import { cleanup, signal, Text, View } from "nsh";
import type { LivePageFile } from "@real-bot/protocol";
import { formatRelativeTime } from "../../../m/pages/livepage-query.ts";
import { copy, runtime } from "../../../runtime";
import { Button } from "../../Button";
import { Icon, type IconName } from "../../Icon";
import { toneLook } from "../livepage-tones";
import type { LivePageBlockCtx } from "./block-ctx";

const lp = () => copy().livepage;
const locale = (): "zh" | "en" => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");

/** Ticks once a minute while the page shows, so "3 分钟前" keeps up. */
const minute = signal(Date.now());
let ticking: ReturnType<typeof setInterval> | null = null;
let watchers = 0;
function watchMinute(): () => void {
  watchers += 1;
  if (!ticking) ticking = setInterval(() => minute.set(Date.now()), 60_000);
  return () => {
    watchers -= 1;
    if (watchers <= 0 && ticking) {
      clearInterval(ticking);
      ticking = null;
    }
  };
}

export function LivePageHead(props: {
  page: LivePageFile;
  ctx: LivePageBlockCtx;
  width: () => number;
  /** Fills the composer with the page's refresh line. */
  onRefresh: (text: string) => void;
}) {
  const narrow = () => props.width() < 560;
  if (props.page.updated_at) cleanup(watchMinute());
  const updated = () => {
    const at = props.page.updated_at ? Date.parse(props.page.updated_at) : Number.NaN;
    if (!Number.isFinite(at)) return null;
    return lp().updatedAgo(formatRelativeTime(at, minute(), locale()));
  };
  const status = () => props.page.status;
  const hasButtons = () => Boolean(props.page.refresh) || (props.page.actions?.length ?? 0) > 0;
  const buttons = () => (
    <View class="flex-row flex-wrap items-center gap-2 shrink-0">
      <If when={props.page.refresh}>
        <Button
          size="sm"
          variant="secondary"
          testID="livepage-refresh"
          icon="refresh"
          label={lp().refreshHint}
          onPress={() => props.onRefresh(props.page.refresh ?? "")}
        >
          {lp().refresh}
        </Button>
      </If>
      {(props.page.actions ?? []).map((action, i) => (
        <Button size="sm" variant={i === 0 && !props.page.refresh ? "primary" : "secondary"} testID={`livepage-head-action-${i}`} onPress={() => props.ctx.runAction(action, [])}>
          {props.ctx.actionLabel(action)}
        </Button>
      ))}
    </View>
  );

  return (
    <View testID="livepage-page-head" class="gap-[10px] pb-[14px] border-b border-line-subtle min-w-0">
      <View class="flex-row items-start gap-3 min-w-0">
        <If when={props.page.icon}>
          <View class="w-[36px] h-[36px] rounded-(--radius-card-sm) bg-accent-tint items-center justify-center shrink-0">
            <Icon name={props.page.icon as IconName} size={20} class="tint-brand" />
          </View>
        </If>
        <View class="flex-1 min-w-0 gap-[4px]">
          <View class="flex-row flex-wrap items-center gap-x-[10px] gap-y-[4px] min-w-0">
            <Text testID="livepage-title" class="text-[20px] leading-[26px] font-semibold text-ink">
              {props.page.title}
            </Text>
            <If when={status()}>
              {() => {
                const tl = toneLook(status()!.tone);
                return (
                  <View testID="livepage-status" class={`px-[8px] py-[2px] rounded-full border ${tl.badge}`}>
                    <Text class={`text-[12px] font-medium ${tl.badgeText}`}>{status()!.label}</Text>
                  </View>
                );
              }}
            </If>
          </View>
          <If when={props.page.subtitle}>
            <Text testID="livepage-subtitle" class="text-[13px] text-ink-secondary">
              {props.page.subtitle ?? ""}
            </Text>
          </If>
        </View>
        <If when={hasButtons() && !narrow()}>{buttons()}</If>
      </View>
      <If when={updated() || (props.page.meta?.length ?? 0) > 0}>
        <View testID="livepage-meta" class="flex-row flex-wrap items-center gap-x-[14px] gap-y-[4px] min-w-0">
          <If when={updated()}>
            <View class="flex-row items-center gap-[4px]">
              <Icon name="clock" size={12} class="tint-ink-muted" />
              <Text testID="livepage-updated" class="text-[12px] text-ink-muted">
                {updated() ?? ""}
              </Text>
            </View>
          </If>
          {(props.page.meta ?? []).map((m) => (
            <View class="flex-row items-center gap-[4px] min-w-0">
              <Text class="text-[12px] text-ink-muted">{m.label}</Text>
              <Text class="text-[12px] text-ink-secondary font-medium line-clamp-1">{m.value}</Text>
            </View>
          ))}
        </View>
      </If>
      <If when={props.page.note}>
        <Text testID="livepage-note" class="text-[12px] text-ink-muted">
          {props.page.note ?? ""}
        </Text>
      </If>
      <If when={hasButtons() && narrow()}>{buttons()}</If>
    </View>
  );
}
