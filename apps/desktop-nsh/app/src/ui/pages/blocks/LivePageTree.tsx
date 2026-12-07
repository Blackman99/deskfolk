/**
 * Native NSH tree for live pages (`tree` node, ADR 0120 addendum 2): a dataset's rows as an
 * indented outline by each row's parent key. Top-level nodes start open; a chevron opens and
 * closes a node. Pressing a row picks it and shows the node's actions under the tree. Rendered
 * plainly (no virtual list), fine up to about 500 rows.
 */
import { computed, Text, View } from "nsh";
import type { LivePageRow, LivePageTreeNode } from "@real-bot/protocol";
import { buildTree, defaultOpenKeys, flattenTree } from "../../../m/pages/livepage-collections.ts";
import { formatLivePageCell, rowKeyOf } from "../../../m/pages/livepage-query.ts";
import { blockValueOf, setBlockValue } from "../../../m/pages/livepage-state.svelte.ts";
import { copy } from "../../../runtime";
import { Button } from "../../Button";
import { Icon } from "../../Icon";
import { resolveCellTone, toneLook } from "../livepage-tones";
import type { LivePageBlockProps } from "./block-ctx";

const INDENT = 16;

export function LivePageTree(props: LivePageBlockProps<LivePageTreeNode>) {
  const node = props.node;
  const ctx = props.ctx;
  const lp = () => copy().livepage;
  const state = () => ctx.dataset(node.data);
  const rows = () => state()?.rows ?? [];
  const keyField = () => state()?.keyField ?? "id";
  const forest = computed(() => buildTree(rows(), node.parent, keyField()));
  const openKey = `tree:${node.id}:open`;
  /** Null until the reader opens or closes something: then the top level is open. */
  const openSet = (): Set<string> => {
    const stored = blockValueOf<string[] | null>(ctx.pageKey(), openKey, null);
    return new Set(stored ?? defaultOpenKeys(forest()));
  };
  const flat = computed(() => flattenTree(forest(), openSet()));
  const toggle = (key: string) => {
    const s = openSet();
    if (s.has(key)) s.delete(key);
    else s.add(key);
    setBlockValue(ctx.pageKey(), openKey, [...s]);
  };
  const pickedKey = () => blockValueOf<string>(ctx.pageKey(), `tree:${node.id}:picked`, "");
  const pick = (key: string) => setBlockValue(ctx.pageKey(), `tree:${node.id}:picked`, pickedKey() === key ? "" : key);
  const pickedRow = (): LivePageRow | undefined => {
    const k = pickedKey();
    return k ? rows().find((r) => rowKeyOf(r, keyField()) === k) : undefined;
  };
  const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";

  const renderBadge = (val: string | number | boolean | null | undefined, tones?: Readonly<Record<string, any>>) => {
    const look = toneLook(resolveCellTone(val, tones));
    return (
      <View class={`px-[7px] py-[2px] rounded-full border self-start ${look.badge}`}>
        <Text class={`text-[11px] font-medium line-clamp-1 ${look.badgeText}`}>{formatLivePageCell(val, "badge")}</Text>
      </View>
    );
  };

  const renderRow = (item: ReturnType<typeof flat>[number]) => {
    const row = item.row;
    const sub = node.subtitle ? row[node.subtitle] : undefined;
    return (
      <View
        testID={`livepage-node-${item.key}`}
        role="button"
        onPress={() => pick(item.key)}
        style={{ paddingLeft: 4 + item.depth * INDENT }}
        class={`flex-row items-start gap-1 pr-3 py-[4px] min-h-[44px] border-b border-line-subtle cursor-pointer select-none hover:bg-row-hover ${
          pickedKey() === item.key ? "bg-accent-tint/60" : "bg-pane"
        }`}
      >
        {item.hasChildren ? (
          <View
            testID={`livepage-node-toggle-${item.key}`}
            role="button"
            onPress={() => toggle(item.key)}
            class="w-[36px] h-[36px] items-center justify-center shrink-0 cursor-pointer"
          >
            <Icon name={item.open ? "chevron-down" : "chevron-right"} size={16} class="tint-ink-muted" />
          </View>
        ) : (
          <View class="w-[36px] shrink-0" />
        )}
        <View class="flex-1 min-w-0 gap-[3px] py-[6px]">
          <Text class="text-[13px] font-medium text-ink line-clamp-2">{formatLivePageCell(row[node.title])}</Text>
          {filled(sub) ? <Text class="text-[12px] text-ink-secondary line-clamp-2">{formatLivePageCell(sub)}</Text> : null}
          {(node.badges ?? []).some((b) => filled(row[b.field])) ? (
            <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
              {(node.badges ?? []).map((b) => (filled(row[b.field]) ? renderBadge(row[b.field], b.tones) : null))}
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View testID={`livepage-tree-${node.id}`} class="gap-2 min-w-0">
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
        if (flat().length === 0) {
          return (
            <View class="px-4 py-8 items-center justify-center">
              <Text class="text-[12px] text-ink-muted">{lp().emptyDataset}</Text>
            </View>
          );
        }
        return (
          <View class="border border-line rounded-(--radius-card-sm) overflow-hidden bg-pane">{flat().map(renderRow)}</View>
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
