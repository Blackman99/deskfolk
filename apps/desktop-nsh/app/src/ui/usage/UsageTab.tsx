/**
 * The workbench's usage tab (ADR 0080), opened from Tools and the menu bar where the settings
 * say: a bar with when it was checked, a switch for the floating usage widget and Refresh, then
 * the board. The bar is there from the start; the board's placeholders stand in until the first
 * answer, then each card fills as its own account answers.
 */
import { Scroll, Text, View } from "nsh";
import { copy } from "../../runtime";
import { usageCheckedAgo, usageCheckedTime, usageLatestCheck } from "../../m/usage/usage.ts";
import { usageWidget } from "../../m/usage/usage-widget.svelte.ts";
import { Button } from "../Button";
import { Switch } from "../Switch";
import { tip } from "../tip";
import { UsageBoard, UsageBoardSkeleton } from "./UsageBoard";
import { persistUsageWidget, useUsageFeed } from "./usage-session";
import { onGlassCard } from "../glass";

export function UsageTab() {
  /** On a glass card (`glass.ts`) this leaves its ground to the card. */
  const glassCard = onGlassCard();
  persistUsageWidget();
  const { feed, client, locale } = useUsageFeed();
  const latest = () => (feed.agents ? usageLatestCheck(feed.agents) : null);
  const checked = () => usageCheckedAgo(latest(), feed.now, copy());
  const checkedExact = () => usageCheckedTime(latest(), locale());
  return (
    <View testID="usage-tab" accessibilityLabel={copy().usage.title} class={`flex-1 min-h-0 min-w-0 overflow-hidden ${glassCard() ? "" : "bg-sidebar-bg"}`}>
      <View class="flex-row flex-wrap items-center gap-x-[12px] gap-y-[6px] pt-[18px] px-[24px] pb-[14px] border-b border-line shrink-0">
        <Text role="header" class="text-[18px] font-semibold text-ink">{copy().usage.title}</Text>
        <View class="flex-row flex-wrap items-center gap-x-[16px] gap-y-[6px] ml-auto">
          <Switch
            testID="usage-tab-widget"
            label={copy().usage.widget}
            checked={!usageWidget.hidden}
            onChange={(show) => (show ? usageWidget.unhide() : usageWidget.hide())}
            class="flex-row-reverse rounded-(--radius-sm)"
          >
            <Text class="text-[13px] text-ink-secondary">{copy().usage.widget}</Text>
          </Switch>
          <View class="flex-row items-center gap-[8px]">
            <If when={checked()}>
              {(time) => (
                <Text testID="usage-checked" tooltip={checkedExact() ? tip(checkedExact()!) : undefined} class="text-[12px] text-ink-muted">
                  {feed.failed ? copy().usage.stale(time()) : copy().usage.checkedAt(time())}
                </Text>
              )}
            </If>
            <Button
              testID="usage-refresh"
              disabled={feed.busy || !client()}
              onPress={() => {
                const api = client();
                if (api) void feed.load(api, true);
              }}
            >
              {feed.busy ? copy().usage.refreshing : copy().usage.refresh}
            </Button>
          </View>
        </View>
      </View>
      <Scroll class="flex-1 min-h-0" contentClass="pt-[20px] px-[24px] pb-[32px]">
        <If
          when={feed.agents}
          else={
            feed.failed ? <Text testID="usage-board-failed" class="text-[13px] text-ink-muted">{copy().usage.failed}</Text> : <UsageBoardSkeleton meter="bar" />
          }
        >
          {(agents) => <UsageBoard agents={agents()} locale={locale()} now={feed.now} meter="bar" />}
        </If>
      </Scroll>
    </View>
  );
}
