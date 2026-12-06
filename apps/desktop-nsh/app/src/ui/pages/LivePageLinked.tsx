/**
 * Native NSH table and list renderer for live pages (`table` and `list` nodes).
 *
 * Uses virtualised `List` with row recycling — all interactive state (search query, facet filters,
 * sort spec, selection) lives outside the rows in `livepage-state.svelte.ts`. Wide panes render a
 * multi-column tabular layout with sortable headers; narrow panes and phones collapse cleanly into
 * structured cards.
 */
import { computed, effect, List, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type {
  LivePageAction,
  LivePageListNode,
  LivePageRow,
  LivePageSortSpec,
  LivePageTableNode,
} from "@real-bot/protocol";
import {
  buildVirtualListItems,
  distinctFilterOptions,
  filterAndSortRows,
  formatLivePageCell,
  rowKeyOf,
  type LivePageListItem,
} from "../../m/pages/livepage-query.ts";
import type { ResolvedDatasetState } from "../../m/pages/livepage-datasets.svelte.ts";
import { linkedStateOf, patchLinkedState } from "../../m/pages/livepage-state.svelte.ts";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { Checkbox } from "../Checkbox";
import { Icon } from "../Icon";
import { resolveCellTone, toneLook } from "./livepage-tones";

const COMPACT_WIDTH = 560;
const SEARCH_DEBOUNCE_MS = 120;

export function LivePageLinked(props: {
  pageKey: string;
  node: LivePageTableNode | LivePageListNode;
  dataset: ResolvedDatasetState | undefined;
  paneWidth: number;
  inSplit?: boolean;
  onAction: (action: LivePageAction, rows: LivePageRow[]) => void;
  onOpenRowDetail?: () => void;
}) {
  const lp = () => copy().livepage;
  const viewState = () => linkedStateOf(props.pageKey, props.node.id);
  const queryDraft = signal(viewState().query);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const stored = viewState().query;
    if (debounceTimer === null && queryDraft() !== stored) queryDraft.set(stored);
  });

  const setQuery = (next: string) => {
    queryDraft.set(next);
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      patchLinkedState(props.pageKey, props.node.id, { query: next });
    }, SEARCH_DEBOUNCE_MS);
  };

  const rows = () => props.dataset?.rows ?? [];
  const keyField = () => props.dataset?.keyField ?? "id";
  const effectiveSort = (): LivePageSortSpec | null => viewState().sort ?? props.node.sort ?? null;

  const filterOptions = computed(() => {
    const specs = props.node.filters ?? [];
    const all = rows();
    return specs.map((spec) => ({
      spec,
      options: distinctFilterOptions(all, spec.field),
    }));
  });

  const filteredRows = computed(() =>
    filterAndSortRows({
      rows: rows(),
      searchFields: props.node.search,
      query: viewState().query,
      filterSpecs: props.node.filters,
      activeFilters: viewState().filters,
      sort: effectiveSort(),
    }),
  );

  const items = computed<LivePageListItem[]>(() =>
    buildVirtualListItems({
      rows: filteredRows(),
      keyField: keyField(),
      groupBy: props.node.group_by,
      ungroupedLabel: lp().ungrouped,
    }),
  );

  const hasActiveFilters = computed(() => {
    if (viewState().query.trim()) return true;
    return Object.values(viewState().filters).some((vals) => vals.length > 0);
  });

  const selectedKeySet = computed(() => new Set(viewState().selectedKeys));
  const selectedRows = computed(() => {
    const keys = selectedKeySet();
    if (keys.size === 0) return [];
    const kf = keyField();
    return rows().filter((r) => keys.has(rowKeyOf(r, kf)));
  });

  const selectMode = () => props.node.select ?? (props.inSplit ? "one" : "none");
  const isCompact = () => props.node.type === "list" || props.paneWidth < COMPACT_WIDTH;

  const toggleFilterValue = (field: string, value: string, multi: boolean) => {
    const prev = viewState().filters;
    const current = prev[field] ?? [];
    let nextVals: string[];
    if (current.includes(value)) {
      nextVals = current.filter((v) => v !== value);
    } else {
      nextVals = multi ? [...current, value] : [value];
    }
    patchLinkedState(props.pageKey, props.node.id, {
      filters: { ...prev, [field]: nextVals },
    });
  };

  const clearAllFilters = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    queryDraft.set("");
    patchLinkedState(props.pageKey, props.node.id, { query: "", filters: {} });
  };

  const toggleSort = (field: string) => {
    const cur = effectiveSort();
    const next: LivePageSortSpec =
      cur && cur.field === field
        ? { field, dir: cur.dir === "asc" ? "desc" : "asc" }
        : { field, dir: "asc" };
    patchLinkedState(props.pageKey, props.node.id, { sort: next });
  };

  const toggleMultiRow = (key: string, checked: boolean) => {
    const prev = viewState().selectedKeys;
    const next = checked ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key);
    patchLinkedState(props.pageKey, props.node.id, { selectedKeys: next });
  };

  const selectSingleRow = (key: string) => {
    patchLinkedState(props.pageKey, props.node.id, { selectedKey: key, detailOpen: true });
    props.onOpenRowDetail?.();
  };

  const actionLabel = (action: LivePageAction): string => {
    if (action.label) return action.label;
    switch (action.do) {
      case "open_file":
        return lp().actionOpenFile;
      case "open_url":
        return lp().actionOpenUrl;
      case "copy":
        return lp().actionCopy;
      case "quote_to_composer":
        return lp().actionQuote;
    }
  };

  const renderBadge = (val: string | number | boolean | null | undefined, tones?: Readonly<Record<string, any>>) => {
    const text = formatLivePageCell(val, "badge");
    const look = toneLook(resolveCellTone(val, tones));
    return (
      <View class={`px-[7px] py-[2px] rounded-full border self-start ${look.badge}`}>
        <Text class={`text-[11px] font-medium line-clamp-1 ${look.badgeText}`}>{text}</Text>
      </View>
    );
  };

  const renderRow = (item: LivePageListItem) => {
    if (item.kind === "group") {
      return (
        <View
          testID={`livepage-group-${item.label}`}
          class="flex-row items-center justify-between px-3 py-[6px] bg-muted border-b border-line-subtle"
        >
          <Text class="text-[11px] font-semibold text-ink-secondary line-clamp-1">{item.label}</Text>
          <Text class="text-[11px] text-ink-muted">{lp().groupCount(item.count)}</Text>
        </View>
      );
    }

    const row = item.row;
    const key = rowKeyOf(row, keyField());
    const active = () => viewState().selectedKey === key;
    const checked = () => selectedKeySet().has(key);
    const interactive = () => props.inSplit || selectMode() !== "none";

    const onPressRow = () => {
      if (props.inSplit || selectMode() === "one") {
        selectSingleRow(key);
      } else if (selectMode() === "many") {
        toggleMultiRow(key, !checked());
      }
    };

    const renderCompactRow = () => {
      const node = props.node;
      const titleField = node.type === "list" ? node.title : node.columns[0]?.field ?? keyField();
      const firstTextCol = node.type === "list" ? undefined : node.columns.slice(1).find((c) => c.as !== "badge");
      const subtitleField = node.type === "list" ? node.subtitle : firstTextCol?.field;
      const badges =
        node.type === "list"
          ? node.badges ?? []
          : node.columns
              .slice(1)
              .filter((c) => c.as === "badge")
              .map((c) => ({ field: c.field, tones: c.tones }));
      const extras =
        node.type === "list"
          ? []
          : node.columns.slice(1).filter((c) => c.as !== "badge" && c.field !== subtitleField);

      return (
        <View
          testID={`livepage-row-${key}`}
          role={interactive() ? "button" : undefined}
          onPress={interactive() ? onPressRow : undefined}
          class={`flex-row items-start gap-2 px-3 py-[10px] border-b border-line-subtle ${
            interactive() ? "cursor-pointer select-none hover:bg-row-hover" : ""
          } ${active() ? "bg-accent-tint/60" : "bg-pane"}`}
        >
          <If when={selectMode() === "many"}>
            <View class="pt-[2px]">
              <Checkbox
                checked={checked()}
                accessibilityLabel={formatLivePageCell(row[titleField])}
                onChange={(next) => toggleMultiRow(key, next)}
              />
            </View>
          </If>
          <View class="flex-1 min-w-0 gap-[4px]">
            <View class="flex-row items-center justify-between gap-2 min-w-0">
              <Text class="text-[13px] font-medium text-ink flex-1 min-w-0 line-clamp-2">
                {formatLivePageCell(row[titleField])}
              </Text>
              <If when={props.inSplit}>
                <Icon name="chevron-right" size={12} class="tint-ink-muted shrink-0" />
              </If>
            </View>
            <If when={subtitleField && row[subtitleField] !== null && row[subtitleField] !== undefined && String(row[subtitleField]).trim()}>
              <Text class="text-[12px] text-ink-secondary line-clamp-2">
                {firstTextCol
                  ? `${firstTextCol.title}: ${formatLivePageCell(row[subtitleField!], firstTextCol.as)}`
                  : formatLivePageCell(row[subtitleField!])}
              </Text>
            </If>
            <If when={badges.length > 0 || extras.length > 0}>
              <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
                {badges.map((b) =>
                  row[b.field] !== null && row[b.field] !== undefined && String(row[b.field]).trim()
                    ? renderBadge(row[b.field], b.tones)
                    : null,
                )}
                {extras.map((col) => (
                  <Text class="text-[11px] text-ink-muted">
                    {`${col.title}: ${formatLivePageCell(row[col.field], col.as)}`}
                  </Text>
                ))}
              </View>
            </If>
          </View>
        </View>
      );
    };

    const renderTableRow = () => {
      const table = props.node as LivePageTableNode;
      return (
        <View
          testID={`livepage-row-${key}`}
          role={interactive() ? "button" : undefined}
          onPress={interactive() ? onPressRow : undefined}
          class={`flex-row items-center gap-2 px-3 py-[8px] border-b border-line-subtle ${
            interactive() ? "cursor-pointer select-none hover:bg-row-hover" : ""
          } ${active() ? "bg-accent-tint/60" : "bg-pane"}`}
        >
          <If when={selectMode() === "many"}>
            <View class="w-[24px] shrink-0">
              <Checkbox
                checked={checked()}
                accessibilityLabel={key}
                onChange={(next) => toggleMultiRow(key, next)}
              />
            </View>
          </If>
          {table.columns.map((col, idx) => {
            const val = row[col.field];
            const flexClass = idx === 0 ? "flex-[2] min-w-[140px]" : "flex-1 min-w-[76px]";
            if (col.as === "badge") {
              return <View class={`${flexClass} min-w-0`}>{renderBadge(val, col.tones)}</View>;
            }
            const isMono = col.as === "code" || col.as === "path" || col.as === "number" || col.as === "duration";
            const isLinkLike = col.as === "url" || col.as === "path";
            return (
              <View class={`${flexClass} min-w-0`}>
                <Text
                  class={`text-[12px] line-clamp-2 ${isMono ? "font-mono" : ""} ${
                    isLinkLike ? "text-brand" : idx === 0 ? "text-ink font-medium" : "text-ink-secondary"
                  }`}
                >
                  {formatLivePageCell(val, col.as)}
                </Text>
              </View>
            );
          })}
        </View>
      );
    };

    return (
      <If when={isCompact()} else={renderTableRow()}>
        {renderCompactRow()}
      </If>
    );
  };

  const hasToolbar = () =>
    Boolean(props.node.search && props.node.search.length > 0) ||
    Boolean(props.node.filters && props.node.filters.length > 0) ||
    rows().length > 0;

  return (
    <View testID={`livepage-linked-${props.node.id}`} class="flex-1 min-h-[200px] min-w-0 rounded-(--radius-card-sm) border border-line bg-pane overflow-hidden">
      <If when={hasToolbar()}>
        <View class="gap-2 px-3 py-2 border-b border-line-subtle bg-muted/60">
          <View class="flex-row flex-wrap items-center gap-2">
            <If when={props.node.search && props.node.search.length > 0}>
              <View class="flex-1 min-w-[160px] max-w-[320px] flex-row items-center gap-[6px] h-[28px] px-2 rounded-(--radius-control-sm) border border-line bg-input-bg">
                <Icon name="search" size={12} class="tint-ink-muted shrink-0" />
                <Input
                  testID={`livepage-search-${props.node.id}`}
                  value={queryDraft()}
                  onChange={(e) => setQuery(e.value)}
                  placeholder={lp().searchPlaceholder}
                  accessibilityLabel={lp().searchPlaceholder}
                  autoCapitalize="none"
                  autoCorrect={false}
                  class="flex-1 min-w-0 text-[12px] text-ink bg-transparent"
                />
              </View>
            </If>
            <Text testID={`livepage-count-${props.node.id}`} class="text-[11px] text-ink-muted ml-auto">
              {lp().rowCount(filteredRows().length, rows().length)}
            </Text>
            <If when={hasActiveFilters()}>
              <View
                role="button"
                testID={`livepage-clear-filters-${props.node.id}`}
                onPress={clearAllFilters}
                class="cursor-pointer select-none px-[8px] py-[3px] rounded-(--radius-control-xs) hover:bg-row-hover"
              >
                <Text class="text-[11px] text-brand">{lp().clearFilters}</Text>
              </View>
            </If>
          </View>
          <If when={filterOptions().some((g) => g.options.length > 0)}>
            <Scroll horizontal contentClass="flex-row items-center gap-2">
              {filterOptions().map(({ spec, options }) =>
                options.length === 0 ? null : (
                  <View class="flex-row items-center gap-[4px] shrink-0">
                    <Text class="text-[11px] text-ink-muted mr-[2px]">{`${spec.label}:`}</Text>
                    {options.map((opt) => {
                      const picked = () => (viewState().filters[spec.field] ?? []).includes(opt);
                      return (
                        <View
                          role="button"
                          testID={`livepage-filter-${spec.field}-${opt}`}
                          onPress={() => toggleFilterValue(spec.field, opt, Boolean(spec.multi))}
                          class={`cursor-pointer select-none px-[8px] py-[2px] rounded-full border ${
                            picked()
                              ? "bg-accent-tint border-accent-border"
                              : "bg-pane border-line hover:bg-row-hover"
                          }`}
                        >
                          <Text class={`text-[11px] ${picked() ? "text-brand font-medium" : "text-ink-secondary"}`}>
                            {opt}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                ),
              )}
            </Scroll>
          </If>
        </View>
      </If>

      <If when={selectedRows().length > 0 && (props.node.actions?.length ?? 0) > 0}>
        <View
          testID={`livepage-selection-bar-${props.node.id}`}
          class="flex-row flex-wrap items-center gap-2 px-3 py-[6px] bg-accent-tint border-b border-accent-border"
        >
          <Text class="text-[12px] font-medium text-brand">{lp().selectedCount(selectedRows().length)}</Text>
          {(props.node.actions ?? []).map((action, idx) => (
            <Button
              size="sm"
              variant={idx === 0 ? "primary" : "secondary"}
              testID={`livepage-bulk-action-${props.node.id}-${idx}`}
              onPress={() => props.onAction(action, selectedRows())}
            >
              {actionLabel(action)}
            </Button>
          ))}
          <View
            role="button"
            onPress={() => patchLinkedState(props.pageKey, props.node.id, { selectedKeys: [] })}
            class="cursor-pointer select-none ml-auto px-[6px] py-[2px] rounded-(--radius-control-xs) hover:bg-pane/50"
          >
            <Text class="text-[11px] text-ink-secondary">{lp().clearSelection}</Text>
          </View>
        </View>
      </If>

      <If when={props.dataset?.error}>
        <View class="px-3 py-2 bg-danger-bg border-b border-danger-line">
          <Text class="text-[12px] text-danger-text">
            {props.dataset?.file ? `${lp().dataError(props.dataset.file)}: ${props.dataset.error}` : props.dataset?.error ?? ""}
          </Text>
        </View>
      </If>

      <If when={!isCompact() && props.node.type === "table"}>
        <View class="flex-row items-center gap-2 px-3 py-[6px] bg-muted border-b border-line">
          <If when={selectMode() === "many"}>
            <View class="w-[24px] shrink-0" />
          </If>
          {(props.node as LivePageTableNode).columns.map((col, idx) => {
            const flexClass = idx === 0 ? "flex-[2] min-w-[140px]" : "flex-1 min-w-[76px]";
            const sortable = col.sortable !== false;
            const sort = () => effectiveSort();
            const isSorted = () => sort()?.field === col.field;
            return (
              <View
                role={sortable ? "button" : undefined}
                testID={`livepage-col-${props.node.id}-${col.field}`}
                onPress={sortable ? () => toggleSort(col.field) : undefined}
                class={`${flexClass} flex-row items-center gap-1 min-w-0 ${sortable ? "cursor-pointer select-none" : ""}`}
              >
                <Text class="text-[11px] font-semibold text-ink-muted line-clamp-1">{col.title}</Text>
                <If when={isSorted()}>
                  <Icon
                    name={sort()?.dir === "desc" ? "arrow-down" : "arrow-up"}
                    size={12}
                    class="tint-brand shrink-0"
                  />
                </If>
              </View>
            );
          })}
        </View>
      </If>

      <If
        when={!props.dataset?.loading || rows().length > 0}
        else={
          <View class="px-4 py-8 items-center justify-center">
            <Text class="text-[12px] text-ink-muted">{lp().loadingData}</Text>
          </View>
        }
      >
        <If
          when={items().length > 0}
          else={
            <View class="px-4 py-8 items-center justify-center">
              <Text class="text-[12px] text-ink-muted">
                {rows().length === 0 ? lp().emptyDataset : lp().emptyRows}
              </Text>
            </View>
          }
        >
          <List
            testID={`livepage-list-${props.node.id}`}
            class="flex-1 min-h-[160px]"
            each={items()}
            keyExtractor={(item) => item.key}
          >
            {(item) => renderRow(item())}
          </List>
        </If>
      </If>
    </View>
  );
}
