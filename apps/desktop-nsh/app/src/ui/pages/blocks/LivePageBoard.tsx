/**
 * Native NSH board for live pages (`board` node, ADR 0120 addendum 2): a dataset's rows as cards in
 * columns picked by one field. Wide: columns side by side in a horizontal scroll. Narrow (< 560):
 * one column at a time with chips to switch. Pressing a card picks it and shows the node's actions
 * under the board. Rendered plainly (no virtual list), fine up to about 500 cards.
 */
import { computed, Scroll, Text, View } from "nsh";
import type { LivePageBoardNode, LivePageRow } from "@real-bot/protocol";
import { boardColumns } from "../../../m/pages/livepage-collections.ts";
import { formatLivePageCell, rowKeyOf } from "../../../m/pages/livepage-query.ts";
import { blockValueOf, setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { copy, runtime } from "../../../runtime";
import { Button } from "../../Button";
import { resolveCellTone, toneLook } from "../livepage-tones";
import type { LivePageBlockProps } from "./block-ctx";

const NARROW = 560;
const COLUMN_WIDTH = 260;
const WORDS = {
  zh: { other: "未分组" },
  en: { other: "Other" },
};

export function LivePageBoard(props: LivePageBlockProps<LivePageBoardNode>) {
  const node = props.node;
  const ctx = props.ctx;
  const words = () => WORDS[runtime.snapshot.settings.locale === "en" ? "en" : "zh"];
  const lp = () => copy().livepage;
  const state = () => ctx.dataset(node.data);
  const rows = () => state()?.rows ?? [];
  const keyField = () => state()?.keyField ?? "id";
  const columns = computed(() => boardColumns(rows(), node.column, node.columns ?? []));
  const colName = (c: { name: string; other: boolean }) => (c.other ? words().other : c.name);
  const narrow = () => props.width() < NARROW;

  const pickedKey = () => blockValueOf<string>(ctx.pageKey(), `board:${node.id}:picked`, "");
  const pick = (key: string) => setBlockValue(ctx.pageKey(), `board:${node.id}:picked`, pickedKey() === key ? "" : key);
  const pickedRow = (): LivePageRow | undefined => {
    const k = pickedKey();
    return k ? rows().find((r) => rowKeyOf(r, keyField()) === k) : undefined;
  };
  const colIndex = () => {
    const i = blockValueOf<number>(ctx.pageKey(), `board:${node.id}:column`, 0);
    return Math.max(0, Math.min(i, columns().length - 1));
  };

  const renderBadge = (val: string | number | boolean | null | undefined, tones?: Readonly<Record<string, any>>) => {
    const look = toneLook(resolveCellTone(val, tones));
    return (
      <View class={`px-[7px] py-[2px] rounded-full border self-start ${look.badge}`}>
        <Text class={`text-[11px] font-medium line-clamp-1 ${look.badgeText}`}>{formatLivePageCell(val, "badge")}</Text>
      </View>
    );
  };
  const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";

  const renderCard = (row: LivePageRow) => {
    const key = rowKeyOf(row, keyField());
    const sub = node.subtitle ? row[node.subtitle] : undefined;
    return (
      <View
        testID={`livepage-card-${key}`}
        role="button"
        onPress={() => pick(key)}
        class={`gap-[4px] px-3 py-[10px] min-h-[44px] rounded-(--radius-card-sm) border border-line cursor-pointer select-none hover:bg-row-hover ${
          pickedKey() === key ? "bg-accent-tint/60" : "bg-pane"
        }`}
      >
        <Text class="text-[13px] font-medium text-ink line-clamp-2">{formatLivePageCell(row[node.title])}</Text>
        {filled(sub) ? <Text class="text-[12px] text-ink-secondary line-clamp-2">{formatLivePageCell(sub)}</Text> : null}
        {(node.badges ?? []).some((b) => filled(row[b.field])) ? (
          <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
            {(node.badges ?? []).map((b) => (filled(row[b.field]) ? renderBadge(row[b.field], b.tones) : null))}
          </View>
        ) : null}
      </View>
    );
  };

  const renderColumn = (c: ReturnType<typeof columns>[number], i: number, fullWidth: boolean) => (
    <View
      testID={`livepage-board-col-${node.id}-${i}`}
      class={`gap-2 p-2 rounded-(--radius-card-sm) bg-muted ${fullWidth ? "" : "shrink-0"}`}
      style={fullWidth ? undefined : { width: COLUMN_WIDTH }}
    >
      <View class="flex-row items-center justify-between gap-2 px-1">
        <Text class="text-[12px] font-semibold text-ink-secondary line-clamp-1 flex-1 min-w-0">{colName(c)}</Text>
        <Text class="text-[11px] text-ink-muted">{String(c.count)}</Text>
      </View>
      {c.rows.map(renderCard)}
    </View>
  );

  return (
    <View testID={`livepage-board-${node.id}`} class="gap-2 min-w-0">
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
        if (columns().length === 0) {
          return (
            <View class="px-4 py-8 items-center justify-center">
              <Text class="text-[12px] text-ink-muted">{lp().emptyDataset}</Text>
            </View>
          );
        }
        if (narrow()) {
          return (
            <View class="gap-2">
              <Scroll horizontal contentClass="flex-row items-center gap-2">
                {columns().map((c, i) => (
                  <View
                    testID={`livepage-board-chip-${node.id}-${i}`}
                    role="button"
                    onPress={() => setBlockValue(ctx.pageKey(), `board:${node.id}:column`, i)}
                    class={`flex-row items-center gap-1 px-3 min-h-[44px] rounded-full border cursor-pointer select-none shrink-0 ${
                      colIndex() === i ? "bg-accent-tint/60 border-line" : "bg-pane border-line"
                    }`}
                  >
                    <Text class="text-[12px] text-ink">{colName(c)}</Text>
                    <Text class="text-[11px] text-ink-muted">{String(c.count)}</Text>
                  </View>
                ))}
              </Scroll>
              {renderColumn(columns()[colIndex()]!, colIndex(), true)}
            </View>
          );
        }
        return (
          <Scroll horizontal contentClass="flex-row items-start gap-2">
            {columns().map((c, i) => renderColumn(c, i, false))}
          </Scroll>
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
