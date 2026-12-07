/**
 * Native NSH table and list renderer for live pages (`table` and `list` nodes).
 *
 * All interactive state (search query, facet filters, sort spec, selection) lives outside the rows
 * in `livepage-state.svelte.ts`. How the block lays out follows its own width (ADR 0120, addendum 2,
 * `livepage-layout.ts`):
 * - a table shows the columns that fit and folds the rest under each row as `title: value`,
 *   least important first; it turns into cards only when fewer than three columns would be left;
 * - up to 20 items grow to their natural height inside the page; more scroll inside a virtual
 *   list whose height is what a fill page's head leaves, or the window less a margin;
 * - in cards (a phone, a narrow pane) sorting and filtering live in a bottom sheet, with touch-sized
 *   filter chips in the toolbar.
 */
import { computed, effect, List, platform, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type {
  LivePageAction,
  LivePageCellKind,
  LivePageListNode,
  LivePageRow,
  LivePageSortSpec,
  LivePageTableColumn,
  LivePageTableNode,
} from "@real-bot/protocol";
import { columnMinWidth, linkedHeight, planTableColumns, type TablePlan } from "../../m/pages/livepage-layout.ts";
import {
  buildVirtualListItems,
  distinctFilterOptions,
  filterAndSortRows,
  formatLivePageCell,
  isTicked,
  rowKeyOf,
  shareOf,
  tagsOf,
  type LivePageListItem,
} from "../../m/pages/livepage-query.ts";
import { tip } from "../tip";
import { narrowWindow } from "../Modal";
import { activeRanges } from "../../m/pages/livepage-ranges.ts";
import { LivePageFilterControl } from "../lazy-views";
import type { ResolvedDatasetState } from "../../m/pages/livepage-datasets.svelte.ts";
import { linkedStateOf, patchLinkedState, setBlockValue } from "../../m/pages/livepage-state.svelte.ts";
import { rangeKey } from "../../m/pages/livepage-forms.ts";
import { stepIn } from "../../platform/page-route";
import { copy, runtime } from "../../runtime";
import { BottomSheet, SheetItem, SheetSeparator } from "../BottomSheet";
import { Button } from "../Button";
import { Checkbox } from "../Checkbox";
import { Icon } from "../Icon";
import { resolveCellTone, toneLook } from "./livepage-tones";

const SEARCH_DEBOUNCE_MS = 120;

/** Cell kinds read as figures: right-aligned, so their digits line up down the column. */
const FIGURE_KINDS: ReadonlySet<LivePageCellKind> = new Set(["number", "duration", "percent", "currency", "bytes"]);
const MONO_KINDS: ReadonlySet<LivePageCellKind> = new Set(["code", "path", "number", "duration", "percent", "currency", "bytes"]);

/** A column's share of the row: in proportion to its narrowest width, never below it once the plan fits. */
function cellStyle(col: LivePageTableColumn, index: number) {
  return { flexGrow: columnMinWidth(col, index), flexShrink: 1, flexBasis: 0, minWidth: 0 };
}

export function LivePageLinked(props: {
  pageKey: string;
  node: LivePageTableNode | LivePageListNode;
  dataset: ResolvedDatasetState | undefined;
  /** This block's own width (ADR 0120, addendum 2). */
  width: number;
  /** The pane's height: a long list in a document page is about this tall. */
  viewport: number;
  /** On a fill page's body, the height its head leaves; null elsewhere. */
  fillRoom: number | null;
  inSplit?: boolean;
  /** A split too narrow for side by side: a row's detail is a page of its own over the list. */
  detailIsPage?: boolean;
  onAction: (action: LivePageAction, rows: LivePageRow[]) => void;
  onOpenRowDetail?: () => void;
  /** A right click (a long press on a phone) on a row, or on the block: offer to quote it. */
  onQuote?: (at: { x: number; y: number }, row?: { key: string }) => void;
}) {
  const lp = () => copy().livepage;
  const viewState = () => linkedStateOf(props.pageKey, props.node.id);
  const queryDraft = signal(viewState().query);
  const sheetOpen = signal(false);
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

  /** Date and number ranges set from the filter bar (`as: date_range | range`), kept in the window. */
  const ranges = computed(() => activeRanges(props.pageKey, props.node.id, props.node.filters ?? []));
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
      ranges: ranges(),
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
    if (Object.values(ranges()).some((r) => r.from !== undefined || r.to !== undefined)) return true;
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

  /** Which columns this table shows at its width, and which fold under each row. */
  const plan = computed<TablePlan>(() =>
    props.node.type === "table"
      ? planTableColumns(props.width, props.node.columns, { selectMany: selectMode() === "many" })
      : { mode: "cards", visible: [], folded: [] },
  );
  const isCompact = () => props.node.type === "list" || plan().mode === "cards";
  const tableColumns = (): LivePageTableColumn[] => (props.node.type === "table" ? props.node.columns : []);
  const visibleColumns = () => plan().visible.map((i) => ({ col: tableColumns()[i]!, index: i }));
  /** Folded only as a table: cards show every field anyway. */
  const foldedColumns = () => (isCompact() ? [] : plan().folded.map((i) => tableColumns()[i]!));

  /** Null: natural height. A number: the block's height, its rows scrolling inside. */
  const height = computed(() => linkedHeight({ items: items().length, viewport: props.viewport, fillRoom: props.fillRoom }));

  const sortableColumns = () => tableColumns().filter((c) => c.sortable !== false);
  /** Cards have no header to sort from: the sheet carries sorting (and the filters, roomier). */
  const hasSheet = () =>
    isCompact() && (sortableColumns().length > 0 || filterOptions().some((g) => g.options.length > 0));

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
    // Ranges live beside the chips (in the page's block values): cleared with them.
    for (const spec of props.node.filters ?? []) {
      if (spec.as === "range" || spec.as === "date_range") setBlockValue(props.pageKey, rangeKey(props.node.id, spec.field), {});
    }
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
    const apply = () => {
      patchLinkedState(props.pageKey, props.node.id, { selectedKey: key, detailOpen: true });
      props.onOpenRowDetail?.();
    };
    // On the phone's page the detail's history entry is written first, then the detail drawn: a
    // back swipe's picture of the list is taken while the list still shows.
    if (runtime.hosted && props.detailIsPage) stepIn(apply);
    else apply();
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

  const locale = (): "zh" | "en" => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");

  /**
   * A table cell by its kind: badges and tags as chips, a tick, a small bar, an initial; text and
   * figures (right-aligned) otherwise.
   */
  const renderCell = (col: LivePageTableColumn, val: string | number | boolean | null | undefined, first: boolean) => {
    const kind = col.as ?? "text";
    if (kind === "badge") return renderBadge(val, col.tones);
    if (kind === "tags") {
      const tags = tagsOf(val);
      return (
        <View class="flex-row flex-wrap gap-[4px] min-w-0">
          {tags.length === 0 ? <Text class="text-[12px] text-ink-muted">—</Text> : tags.slice(0, 6).map((t) => renderBadge(t, col.tones))}
        </View>
      );
    }
    if (kind === "check") {
      return isTicked(val) ? <Icon name="check" size={12} class="tint-ok-text" /> : <Text class="text-[12px] text-ink-muted">—</Text>;
    }
    if (kind === "progress") {
      const share = shareOf(val);
      return (
        <View class="flex-row items-center gap-[6px] min-w-0">
          <View class="flex-1 h-[5px] rounded-full bg-line overflow-hidden min-w-[24px]">
            <View class={`h-full rounded-full ${toneLook(resolveCellTone(val, col.tones) === "neutral" ? "accent" : resolveCellTone(val, col.tones)).fill}`} style={{ width: `${(share ?? 0) * 100}%` }} />
          </View>
          <Text class="text-[11px] text-ink-secondary shrink-0">{share === null ? "—" : `${Math.round(share * 100)}%`}</Text>
        </View>
      );
    }
    if (kind === "avatar") {
      const name = val === null || val === undefined ? "" : String(val);
      return (
        <View class="flex-row items-center gap-[6px] min-w-0">
          <View class="w-[20px] h-[20px] rounded-full bg-accent-tint items-center justify-center shrink-0">
            <Text class="text-[10px] font-semibold text-brand">{name.trim().slice(0, 1).toUpperCase() || "?"}</Text>
          </View>
          <Text class="text-[12px] text-ink-secondary line-clamp-1 shrink">{name || "—"}</Text>
        </View>
      );
    }
    const isLinkLike = kind === "url" || kind === "path";
    return (
      <Text
        class={`text-[12px] line-clamp-2 ${MONO_KINDS.has(kind) ? "font-mono" : ""} ${FIGURE_KINDS.has(kind) ? "text-right" : ""} ${
          isLinkLike ? "text-brand" : first ? "text-ink font-medium" : "text-ink-secondary"
        }`}
      >
        {formatLivePageCell(val, col.as, { unit: col.unit, locale: locale() })}
      </Text>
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
          onContextMenu={props.onQuote ? (e) => props.onQuote!(e.pagePosition, { key }) : undefined}
          onLongPress={props.onQuote && (narrowWindow() || !platform.desktop) ? (e) => props.onQuote!(e.pagePosition, { key }) : undefined}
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
                    {`${col.title}: ${formatLivePageCell(row[col.field], col.as, { unit: col.unit, locale: locale() })}`}
                  </Text>
                ))}
              </View>
            </If>
          </View>
        </View>
      );
    };

    const renderTableRow = () => {
      const folded = foldedColumns();
      const foldedLine = folded
        .map((col) => `${col.title}: ${formatLivePageCell(row[col.field], col.as, { unit: col.unit, locale: locale() })}`)
        .join(" · ");
      return (
        <View
          testID={`livepage-row-${key}`}
          role={interactive() ? "button" : undefined}
          onPress={interactive() ? onPressRow : undefined}
          onContextMenu={props.onQuote ? (e) => props.onQuote!(e.pagePosition, { key }) : undefined}
          onLongPress={props.onQuote && (narrowWindow() || !platform.desktop) ? (e) => props.onQuote!(e.pagePosition, { key }) : undefined}
          class={`gap-[2px] px-3 py-[8px] border-b border-line-subtle ${
            interactive() ? "cursor-pointer select-none hover:bg-row-hover" : ""
          } ${active() ? "bg-accent-tint/60" : "bg-pane"}`}
        >
          <View class="flex-row items-center gap-2 min-w-0">
            <If when={selectMode() === "many"}>
              <View class="w-[24px] shrink-0">
                <Checkbox
                  checked={checked()}
                  accessibilityLabel={key}
                  onChange={(next) => toggleMultiRow(key, next)}
                />
              </View>
            </If>
            {visibleColumns().map(({ col, index }) => (
              <View style={cellStyle(col, index)}>{renderCell(col, row[col.field], index === 0)}</View>
            ))}
          </View>
          <If when={folded.length > 0}>
            <Text
              testID={`livepage-row-folded-${key}`}
              class={`text-[11px] text-ink-muted line-clamp-1 ${selectMode() === "many" ? "pl-[32px]" : ""}`}
            >
              {foldedLine}
            </Text>
          </If>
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

  /** Filter chips: touch-sized in cards (a phone's), compact beside a table's header. */
  const chipClass = (picked: boolean) =>
    `rounded-full border justify-center ${
      isCompact() ? "min-h-[32px] px-3" : "px-[8px] py-[2px]"
    } ${picked ? "bg-accent-tint border-accent-border" : "bg-pane border-line hover:bg-row-hover"}`;

  const sortSheet = () => (
    <BottomSheet
      title={lp().sortAndFilter}
      closeLabel={lp().done}
      onClose={() => sheetOpen.set(false)}
      testID={`livepage-sheet-${props.node.id}`}
    >
      <View class="gap-1 pb-2">
        <If when={sortableColumns().length > 0}>
          <Text class="px-3 pt-1 pb-1 text-[12px] font-semibold text-ink-muted">{lp().sortHeading}</Text>
          <SheetItem
            testID={`livepage-sort-default-${props.node.id}`}
            label={lp().sortDefault}
            active={viewState().sort === null}
            onPress={() => patchLinkedState(props.pageKey, props.node.id, { sort: null })}
          />
          {sortableColumns().map((col) => {
            const current = () => (viewState().sort?.field === col.field ? viewState().sort!.dir : null);
            return (
              <SheetItem
                testID={`livepage-sort-${props.node.id}-${col.field}`}
                label={current() === "desc" ? lp().sortDesc(col.title) : current() === "asc" ? lp().sortAsc(col.title) : col.title}
                active={current() !== null}
                trailing={
                  current() ? <Icon name={current() === "desc" ? "arrow-down" : "arrow-up"} size={16} class="tint-brand" /> : undefined
                }
                onPress={() =>
                  patchLinkedState(props.pageKey, props.node.id, {
                    sort: { field: col.field, dir: current() === "asc" ? "desc" : "asc" },
                  })
                }
              />
            );
          })}
        </If>
        {filterOptions().map(({ spec, options }) =>
          options.length === 0 || (spec.as && spec.as !== "chips" && spec.as !== "select" && spec.as !== "segmented") ? null : (
            <View class="gap-1">
              <SheetSeparator />
              <Text class="px-3 pt-1 pb-1 text-[12px] font-semibold text-ink-muted">{lp().filterHeading(spec.label)}</Text>
              {options.map((opt) => (
                <SheetItem
                  testID={`livepage-sheet-filter-${spec.field}-${opt}`}
                  label={opt}
                  active={(viewState().filters[spec.field] ?? []).includes(opt)}
                  trailing={
                    (viewState().filters[spec.field] ?? []).includes(opt) ? (
                      <Icon name="check" size={16} class="tint-brand" />
                    ) : undefined
                  }
                  onPress={() => toggleFilterValue(spec.field, opt, Boolean(spec.multi))}
                />
              ))}
            </View>
          ),
        )}
      </View>
    </BottomSheet>
  );

  return (
    <View
      testID={`livepage-linked-${props.node.id}`}
      class="min-w-0 rounded-(--radius-card-sm) border border-line bg-pane overflow-hidden"
      style={height() !== null ? { height: height()! } : undefined}
    >
      <If when={hasToolbar()}>
        <View
          class="gap-2 px-3 py-2 border-b border-line-subtle bg-muted/60"
          onContextMenu={props.onQuote ? (e) => props.onQuote!(e.pagePosition) : undefined}
        >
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
            <If when={hasSheet()}>
              <View
                role="button"
                testID={`livepage-sheet-open-${props.node.id}`}
                accessibilityLabel={lp().sortAndFilter}
                onPress={() => sheetOpen.set(true)}
                hitSlop={8}
                class="cursor-pointer select-none flex-row items-center gap-[4px] min-h-[32px] px-2 rounded-(--radius-control-sm) border border-line bg-pane hover:bg-row-hover"
              >
                <Icon name="sliders" size={12} class="tint-ink-secondary" />
                <Text class="text-[12px] text-ink-secondary">{lp().sortAndFilter}</Text>
              </View>
            </If>
            <Text testID={`livepage-count-${props.node.id}`} class="text-[11px] text-ink-muted ml-auto">
              {foldedColumns().length > 0
                ? `${lp().rowCount(filteredRows().length, rows().length)} · ${lp().foldedColumns(foldedColumns().length)}`
                : lp().rowCount(filteredRows().length, rows().length)}
            </Text>
            <If when={hasActiveFilters()}>
              <View
                role="button"
                testID={`livepage-clear-filters-${props.node.id}`}
                onPress={clearAllFilters}
                hitSlop={6}
                class="cursor-pointer select-none px-[8px] py-[3px] rounded-(--radius-control-xs) hover:bg-row-hover"
              >
                <Text class="text-[11px] text-brand">{lp().clearFilters}</Text>
              </View>
            </If>
          </View>
          <If when={filterOptions().some((g) => g.options.length > 0)}>
            <Scroll horizontal contentClass="flex-row items-center gap-2">
              {filterOptions().map(({ spec, options }) =>
                spec.as && spec.as !== "chips" ? (
                  <LivePageFilterControl
                    pageKey={props.pageKey}
                    nodeId={props.node.id}
                    spec={spec}
                    options={options}
                    rows={rows()}
                    selected={viewState().filters[spec.field] ?? []}
                    onSelect={(values) => patchLinkedState(props.pageKey, props.node.id, { filters: { ...viewState().filters, [spec.field]: values } })}
                    compact={isCompact()}
                  />
                ) : options.length === 0 ? null : (
                  <View class="flex-row items-center gap-[4px] shrink-0">
                    <Text class="text-[11px] text-ink-muted mr-[2px]">{`${spec.label}:`}</Text>
                    {options.map((opt) => {
                      const picked = () => (viewState().filters[spec.field] ?? []).includes(opt);
                      return (
                        <View
                          role="button"
                          testID={`livepage-filter-${spec.field}-${opt}`}
                          onPress={() => toggleFilterValue(spec.field, opt, Boolean(spec.multi))}
                          hitSlop={isCompact() ? 6 : 4}
                          class={`cursor-pointer select-none ${chipClass(picked())}`}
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
            hitSlop={6}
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
          {visibleColumns().map(({ col, index }) => {
            const sortable = col.sortable !== false;
            const sort = () => effectiveSort();
            const isSorted = () => sort()?.field === col.field;
            const figure = FIGURE_KINDS.has(col.as ?? "text");
            return (
              <View
                role={sortable ? "button" : undefined}
                testID={`livepage-col-${props.node.id}-${col.field}`}
                onPress={sortable ? () => toggleSort(col.field) : undefined}
                style={cellStyle(col, index)}
                class={`flex-row items-center gap-1 ${figure ? "justify-end" : ""} ${sortable ? "cursor-pointer select-none" : ""}`}
              >
                <Text tooltip={tip(col.hint)} class="text-[11px] font-semibold text-ink-muted line-clamp-1">{col.title}</Text>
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
          <If
            when={height() !== null}
            else={
              <View testID={`livepage-list-${props.node.id}`} class="min-w-0">
                {items().map((item) => renderRow(item))}
              </View>
            }
          >
            <List
              testID={`livepage-list-${props.node.id}`}
              class="flex-1 min-h-0"
              each={items()}
              keyExtractor={(item) => item.key}
            >
              {(item) => renderRow(item())}
            </List>
          </If>
        </If>
      </If>

      <If when={sheetOpen()}>{sortSheet()}</If>
    </View>
  );
}
