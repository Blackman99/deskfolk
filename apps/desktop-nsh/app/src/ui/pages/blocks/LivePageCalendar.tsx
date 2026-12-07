/**
 * Native NSH calendar for live pages (`calendar` node, ADR 0120 addendum 2): a dataset's rows on
 * a month, by the day their date field names. From 480 wide a Monday-first month grid whose day
 * cells show up to two titles; pressing a day lists its rows under the grid. Narrower: an agenda
 * of the month grouped by day. Rendered plainly (fine up to about 500 rows).
 */
import { computed, Text, View } from "nsh";
import type { LivePageCalendarNode, LivePageRow } from "@real-bot/protocol";
import {
  agendaOf,
  defaultMonth,
  monthGrid,
  rowsByDay,
  stepMonth,
  todayIso,
  weekdayOf,
} from "../../../m/pages/livepage-collections.ts";
import { formatLivePageCell, rowKeyOf } from "../../../m/pages/livepage-query.ts";
import { blockValueOf, setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { copy, runtime } from "../../../runtime";
import { Button } from "../../Button";
import { Icon } from "../../Icon";
import { resolveCellTone, toneLook } from "../livepage-tones";
import type { LivePageBlockProps } from "./block-ctx";

const GRID_MIN = 480;
const WORDS = {
  zh: { weekdays: ["一", "二", "三", "四", "五", "六", "日"], month: (y: string, m: number) => `${y} 年 ${m} 月`, none: "这个月没有条目", more: (n: number) => `+${n}`, weekday: (i: number) => `周${["一", "二", "三", "四", "五", "六", "日"][i]}`, prev: "上个月", next: "下个月" },
  en: { weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], month: (y: string, m: number) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`, none: "Nothing this month", more: (n: number) => `+${n}`, weekday: (i: number) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i]!, prev: "Previous month", next: "Next month" },
};

export function LivePageCalendar(props: LivePageBlockProps<LivePageCalendarNode>) {
  const node = props.node;
  const ctx = props.ctx;
  const words = () => WORDS[runtime.snapshot.settings.locale === "en" ? "en" : "zh"];
  const lp = () => copy().livepage;
  const state = () => ctx.dataset(node.data);
  const rows = () => state()?.rows ?? [];
  const keyField = () => state()?.keyField ?? "id";
  const byDay = computed(() => rowsByDay(rows(), node.date));
  const stored = () => blockValueOf<string>(ctx.pageKey(), `calendar:${node.id}:month`, "");
  const month = () => stored() || defaultMonth(rows(), node.date);
  const dayKey = `calendar:${node.id}:day`;
  const pickedDay = () => blockValueOf<string>(ctx.pageKey(), dayKey, "");
  const pickedKey = () => blockValueOf<string>(ctx.pageKey(), `calendar:${node.id}:picked`, "");
  const today = todayIso();
  const wide = () => props.width() >= GRID_MIN;
  const step = (d: number) => setBlockValue(ctx.pageKey(), `calendar:${node.id}:month`, stepMonth(month(), d));
  const pickRow = (key: string) => setBlockValue(ctx.pageKey(), `calendar:${node.id}:picked`, pickedKey() === key ? "" : key);
  const pickedRow = (): LivePageRow | undefined => {
    const k = pickedKey();
    return k ? rows().find((r) => rowKeyOf(r, keyField()) === k) : undefined;
  };
  const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
  const title = (row: LivePageRow) => formatLivePageCell(row[node.title]);

  const renderBadge = (val: string | number | boolean | null | undefined, tones?: Readonly<Record<string, any>>) => {
    const look = toneLook(resolveCellTone(val, tones));
    return (
      <View class={`px-[7px] py-[2px] rounded-full border self-start ${look.badge}`}>
        <Text class={`text-[11px] font-medium line-clamp-1 ${look.badgeText}`}>{formatLivePageCell(val, "badge")}</Text>
      </View>
    );
  };

  const renderItem = (row: LivePageRow) => {
    const key = rowKeyOf(row, keyField());
    const sub = node.subtitle ? row[node.subtitle] : undefined;
    return (
      <View
        testID={`livepage-calendar-item-${key}`}
        role="button"
        onPress={() => pickRow(key)}
        class={`gap-[4px] px-3 py-[10px] min-h-[44px] border-b border-line-subtle cursor-pointer select-none hover:bg-row-hover ${
          pickedKey() === key ? "bg-accent-tint/60" : "bg-pane"
        }`}
      >
        <Text class="text-[13px] font-medium text-ink line-clamp-2">{title(row)}</Text>
        {filled(sub) ? <Text class="text-[12px] text-ink-secondary line-clamp-2">{formatLivePageCell(sub)}</Text> : null}
        {(node.badges ?? []).some((b) => filled(row[b.field])) ? (
          <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
            {(node.badges ?? []).map((b) => (filled(row[b.field]) ? renderBadge(row[b.field], b.tones) : null))}
          </View>
        ) : null}
      </View>
    );
  };

  const dayLabel = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))} ${words().weekday(weekdayOf(iso))}`;

  const renderHeader = () => {
    const [y, m] = [month().slice(0, 4), Number(month().slice(5, 7))];
    return (
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-[13px] font-semibold text-ink">{words().month(y, m)}</Text>
        <View class="flex-row items-center gap-1">
          <View
            testID={`livepage-calendar-prev-${node.id}`}
            role="button"
            accessibilityLabel={words().prev}
            onPress={() => step(-1)}
            class="w-[44px] h-[44px] items-center justify-center rounded-(--radius-card-sm) cursor-pointer hover:bg-row-hover"
          >
            <Icon name="chevron-left" size={16} class="tint-ink-muted" />
          </View>
          <View
            testID={`livepage-calendar-next-${node.id}`}
            role="button"
            accessibilityLabel={words().next}
            onPress={() => step(1)}
            class="w-[44px] h-[44px] items-center justify-center rounded-(--radius-card-sm) cursor-pointer hover:bg-row-hover"
          >
            <Icon name="chevron-right" size={16} class="tint-ink-muted" />
          </View>
        </View>
      </View>
    );
  };

  const renderGrid = () => {
    const cells = monthGrid(month());
    const weeks = [0, 1, 2, 3, 4, 5].map((w) => cells.slice(w * 7, w * 7 + 7));
    return (
      <View class="border border-line rounded-(--radius-card-sm) overflow-hidden bg-pane">
        <View class="flex-row bg-muted border-b border-line">
          {words().weekdays.map((d) => (
            <View class="flex-1 min-w-0 py-[6px] items-center">
              <Text class="text-[11px] font-semibold text-ink-muted">{d}</Text>
            </View>
          ))}
        </View>
        {weeks.map((week) => (
          <View class="flex-row border-b border-line-subtle">
            {week.map((cell) => {
              const items = byDay().get(cell.iso) ?? [];
              const picked = () => pickedDay() === cell.iso;
              return (
                <View
                  testID={`livepage-day-${node.id}-${cell.iso}`}
                  role="button"
                  onPress={() => setBlockValue(ctx.pageKey(), dayKey, picked() ? "" : cell.iso)}
                  class={`flex-1 min-w-0 basis-0 min-h-[64px] gap-[2px] p-[4px] border-r border-line-subtle cursor-pointer select-none hover:bg-row-hover ${
                    picked() ? "bg-accent-tint/60" : cell.inMonth ? "bg-pane" : "bg-muted/50"
                  }`}
                >
                  <Text
                    class={`text-[11px] ${cell.iso === today ? "font-bold text-brand" : cell.inMonth ? "text-ink-secondary" : "text-ink-muted"}`}
                  >
                    {String(cell.day)}
                  </Text>
                  {items.slice(0, 2).map((row) => (
                    <Text class="text-[10px] text-ink line-clamp-1">{title(row)}</Text>
                  ))}
                  {items.length > 2 ? <Text class="text-[10px] text-ink-muted">{words().more(items.length - 2)}</Text> : null}
                </View>
              );
            })}
          </View>
        ))}
      </View>
    );
  };

  const renderAgenda = () => {
    const days = agendaOf(byDay(), month());
    if (days.length === 0) {
      return (
        <View class="px-4 py-8 items-center justify-center">
          <Text class="text-[12px] text-ink-muted">{words().none}</Text>
        </View>
      );
    }
    return (
      <View class="border border-line rounded-(--radius-card-sm) overflow-hidden bg-pane">
        {days.map((d) => (
          <View testID={`livepage-day-${node.id}-${d.iso}`}>
            <View class="px-3 py-[6px] bg-muted border-b border-line-subtle">
              <Text class={`text-[11px] font-semibold ${d.iso === today ? "text-brand" : "text-ink-secondary"}`}>{dayLabel(d.iso)}</Text>
            </View>
            {d.rows.map(renderItem)}
          </View>
        ))}
      </View>
    );
  };

  return (
    <View testID={`livepage-calendar-${node.id}`} class="gap-2 min-w-0">
      {state()?.error ? (
        <View class="px-3 py-2 bg-danger-bg border border-danger-line rounded-(--radius-card-sm)">
          <Text class="text-[12px] text-danger-text">
            {state()?.file ? `${lp().dataError(state()!.file!)}: ${state()!.error}` : state()!.error ?? ""}
          </Text>
        </View>
      ) : null}
      {() => {
        if (state()?.loading && rows().length === 0) {
          return (
            <View class="px-4 py-8 items-center justify-center">
              <Text class="text-[12px] text-ink-muted">{lp().loadingData}</Text>
            </View>
          );
        }
        if (rows().length === 0) {
          return (
            <View class="px-4 py-8 items-center justify-center">
              <Text class="text-[12px] text-ink-muted">{lp().emptyDataset}</Text>
            </View>
          );
        }
        return (
          <View class="gap-2">
            {renderHeader()}
            {wide() ? renderGrid() : renderAgenda()}
            {wide() && pickedDay() ? (
              <View class="border border-line rounded-(--radius-card-sm) overflow-hidden bg-pane">
                <View class="px-3 py-[6px] bg-muted border-b border-line-subtle">
                  <Text class="text-[11px] font-semibold text-ink-secondary">{dayLabel(pickedDay())}</Text>
                </View>
                {(byDay().get(pickedDay()) ?? []).length === 0 ? (
                  <View class="px-4 py-4 items-center">
                    <Text class="text-[12px] text-ink-muted">{lp().emptyRows}</Text>
                  </View>
                ) : (
                  (byDay().get(pickedDay()) ?? []).map(renderItem)
                )}
              </View>
            ) : null}
          </View>
        );
      }}
      {() => {
        const row = pickedRow();
        if (!row || !node.actions || node.actions.length === 0) return null;
        return (
          <View class="flex-row flex-wrap items-center gap-2 min-w-0">
            {node.actions.map((action, idx) => (
              <Button
                size="sm"
                variant={idx === 0 ? "primary" : "secondary"}
                testID={`livepage-action-${props.pathKey}-${idx}`}
                onPress={() => ctx.runAction(action, [row])}
              >
                {ctx.actionLabel(action)}
              </Button>
            ))}
          </View>
        );
      }}
    </View>
  );
}
