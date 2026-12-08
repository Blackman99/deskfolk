/**
 * Native NSH Live Page renderer (ADR 0120).
 *
 * Parses a `*.page.json` document through `@real-bot/protocol` (leniently: a value this build does
 * not know falls back rather than failing the page), preserves the last valid page if a live reload
 * hits an in-flight write, loads referenced `.json`/`.jsonl` datasets, wraps every layout node in an
 * `ErrorBoundary`, and routes closed actions (`open_file`, `open_url`, `copy`, `quote_to_composer`)
 * safely through Deskfolk's existing primitives.
 *
 * Every block decides how to lay itself out from its own width, worked out from the page down
 * (`livepage-layout.ts`, ADR 0120 addendum 2); a page whose body is one table, list or split gives
 * that body the window's remaining height.
 */
import { cleanup, Clipboard, computed, effect, ErrorBoundary, PanResponder, platform, Scroll, signal, Text, untracked, View } from "nsh";
import {
  interpolateLivePageTemplate,
  isSafeLivePageUrl,
  parseLivePageText,
  resolveLivePageRelativePath,
  type LivePageAction,
  type LivePageFile,
  type LivePageNode,
  type LivePageProblem,
  type LivePageRow,
} from "@real-bot/protocol";
import { holdBack } from "../../m/chat/message-text-pages.ts";
import type { MessengerApi } from "../../m/messenger-api.ts";
import { createLivePageDatasetLoader, type ResolvedDatasetState } from "../../m/pages/livepage-datasets.svelte.ts";
import {
  blockStateKeys,
  chunk,
  gridColumns,
  LP_SPACE,
  pageArrangement,
  pageBlockWidth,
  rowPerLine,
  sectionInnerWidth,
  shareWidth,
  splitWidths,
  TIGHT_WIDTH,
  type PageArrangement,
} from "../../m/pages/livepage-layout.ts";
import { formatLivePageCell, rowKeyOf } from "../../m/pages/livepage-query.ts";
import { holdLevels } from "../../platform/page-levels";
import { stepIn } from "../../platform/page-route";
import {
  activeTabIndexOf,
  blockValueOf,
  linkedStateOf,
  patchLinkedState,
  sectionCollapsedOf,
  setActiveTabIndex,
  setBlockValue,
  setSectionCollapsed,
} from "../../m/pages/livepage-state.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { imageOrigin, type PressedPicture } from "../chat/image-origin";
import { MessageImageLightbox, type ImageOrigin } from "../chat/MessageImageLightbox";
import { LivePageForm, MarkdownBody } from "../lazy-views";
import { openWebLink } from "../open-web-link";
import { settled } from "../workbench/drag-settle";
import { LivePageLinked } from "./LivePageLinked";
import { toneLook } from "./livepage-tones";
import { tip } from "../tip";
import { narrowWindow } from "../Modal";
import { shadow } from "../styles";
import type { LivePageBlockCtx } from "./blocks/block-ctx";
import { LivePageBoard } from "./blocks/LivePageBoard";
import { LivePageCalendar } from "./blocks/LivePageCalendar";
import { LivePageChart } from "./blocks/LivePageChart";
import { LivePageHead } from "./blocks/LivePageHead";
import { LivePageGallery, LivePageImage } from "./blocks/LivePageImage";
import { LivePageMedia } from "./blocks/LivePageMedia";
import { LivePageQuoteMenu, type QuoteMenuEntry } from "./blocks/LivePageQuoteMenu";
import { Callout, CodeBlockNode, DiffNode, Divider, KeyValues, MetricCard, MetricsStrip, ProgressBar, Steps } from "./blocks/LivePageSimpleBlocks";
import { LivePageTree } from "./blocks/LivePageTree";

/** The page's own padding (`p-4`) and the gap between its head and body (`gap-4`). */
const PAGE_PAD = 16;
const PAGE_GAP = 16;

/** A block's width, and (for a fill page's body only) the height left for it under the page's head. */
type Room = { width: () => number; fill: () => number | null };
const NO_FILL = () => null;
/** A metric beside other metrics grows to at most this (`METRIC_MAX_WIDTH`), packed to the left. */
const METRIC_CAP = "max-w-[320px]";

/** Blocks a right click (a long press on a phone) quotes as a whole; tables and lists quote their rows themselves. */
const QUOTE_AS_BLOCK: ReadonlySet<string> = new Set([
  "text",
  "callout",
  "metric",
  "metrics",
  "kv",
  "progress",
  "steps",
  "chart",
  "image",
  "gallery",
  "media",
  "code",
  "diff",
  "board",
  "calendar",
  "tree",
  "form",
  "actions",
  "fields",
]);

const clip = (text: string, n = 24) => {
  const flat = text.replace(/[#*_`>\[\]()]/g, "").replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
};

/** A block's name in a quote: its title or label, else what it is. */
function blockLabel(node: LivePageNode): string {
  switch (node.type) {
    case "section":
      return node.title;
    case "tabs":
      return node.tabs.map((t) => t.title).join(" / ");
    case "accordion":
      return node.items.map((t) => t.title).join(" / ");
    case "split":
      return node.list.id;
    case "table":
    case "list":
    case "board":
    case "calendar":
    case "tree":
      return node.id;
    case "form":
      return node.title ?? node.id;
    case "chart":
      return node.title ?? `${node.kind} chart`;
    case "metric":
    case "progress":
      return node.label;
    case "metrics":
      return node.items
        .slice(0, 3)
        .map((m) => m.label)
        .join(" · ");
    case "kv":
      return node.items
        .slice(0, 3)
        .map((m) => m.label)
        .join(" · ");
    case "callout":
      return node.title ?? clip(node.markdown);
    case "text":
      return clip(node.markdown);
    case "steps":
      return node.items.map((s) => s.title).slice(0, 3).join(" → ");
    case "image":
    case "media":
      return node.caption ?? node.path;
    case "gallery":
      return node.images[0]?.caption ?? node.images[0]?.path ?? "gallery";
    case "code":
    case "diff":
      return node.title ?? node.type;
    case "divider":
      return node.label ?? "divider";
    case "actions":
      return node.actions.map((a) => a.label ?? a.do).join(" / ");
    case "fields":
      return node.items.map((f) => f.label).slice(0, 3).join(" · ");
    default:
      return node.type;
  }
}

/** The dataset a section's or tab's count is of: its own table or list (or a split's), when it shows one. */
function countedDataset(node: LivePageNode): string | null {
  const direct = (n: LivePageNode): string | null =>
    n.type === "table" || n.type === "list" || n.type === "board" || n.type === "calendar" || n.type === "tree"
      ? n.data
      : n.type === "split"
        ? n.list.data
        : null;
  const own = direct(node);
  if (own) return own;
  if (node.type === "stack" || node.type === "section") {
    const found = node.children.map(direct).filter((d): d is string => d !== null);
    return found.length === 1 ? found[0]! : null;
  }
  return null;
}

export function LivePageView(props: {
  source: string;
  pagePath: string;
  tabId?: string | null;
  sessionId?: string | null;
  api: MessengerApi | null;
  onOpenFile?: (relpath: string) => void;
  onOpenImage?: (relpath: string, from?: PressedPicture) => void;
  onTitle?: (title: string | null) => void;
  /** After something was quoted into the composer on a phone's page: put the page away so the composer shows. */
  onAfterQuote?: () => void;
}) {
  const lp = () => copy().livepage;
  const pageKey = () => props.tabId || props.pagePath;
  const rawWidth = signal(960);
  const rawHeight = signal(720);
  const paneWidth = settled(rawWidth);
  const paneHeight = settled(rawHeight);
  /** How tall the page's head (and, on a fill page, the blocks above its body) stands. */
  const leadHeight = signal(0);

  const lastValid = signal<LivePageFile | null>(null);
  const parseError = signal<{ unsupportedVersion?: number; problems: LivePageProblem[] } | null>(null);
  const staleNotice = signal(false);

  const arrangement = computed<PageArrangement>(() => {
    const page = lastValid();
    return page ? pageArrangement(page.layout) : { mode: "document", main: -1, wide: false };
  });
  const stateKeys = computed(() => {
    const page = lastValid();
    return page ? blockStateKeys(page.layout) : new Map<LivePageNode, string>();
  });
  /** The state key of a section or tabs block: its id or title, never its position. */
  const stateKeyOf = (node: LivePageNode, pathKey: string) => stateKeys().get(node) ?? pathKey;
  const blockWidth = () => pageBlockWidth(paneWidth(), arrangement());
  /** The height a fill page's body has under the head: the pane less the page's padding, head and gap. */
  const fillRoom = () => Math.max(0, paneHeight() - 2 * PAGE_PAD - leadHeight() - PAGE_GAP);

  const dsLoader = createLivePageDatasetLoader();
  cleanup(() => dsLoader.dispose());

  effect(() => {
    const res = parseLivePageText(props.source, { lenient: true });
    untracked(() => {
      if (res.ok) {
        lastValid.set(res.page);
        parseError.set(null);
        staleNotice.set(false);
        props.onTitle?.(res.page.title);
      } else if (lastValid() !== null) {
        // Keep the last valid view on screen while the file is being rewritten.
        staleNotice.set(true);
      } else {
        parseError.set({ unsupportedVersion: res.unsupportedVersion, problems: res.problems });
        props.onTitle?.(null);
      }
    });
  });

  effect(() => {
    const page = lastValid();
    const api = props.api;
    const path = props.pagePath;
    untracked(() => {
      dsLoader.sync({ api, pagePath: path, specs: page?.data });
    });
  });

  const quoteIntoSession = (text: string) => {
    const sid = props.sessionId;
    if (sid) {
      const view = runtime.sessionView(sid);
      const existing = view.draft.trim();
      view.draft = existing ? `${existing}\n${text} ` : `${text} `;
      showToast(lp().quotedToast, { tone: "info" });
      // The user's next words go after the quote: the composer takes the focus (on a phone, once the page is put away).
      view.askComposerFocus();
      props.onAfterQuote?.();
      return;
    }
    void Clipboard.writeText(text).catch(() => {});
    showToast(lp().noSessionForQuote, { tone: "info" });
  };

  const runAction = (action: LivePageAction, rows: LivePageRow[], vars?: Record<string, string>) => {
    // A form's values fill `{form.<id>}` beside each row's own fields.
    const targetRows = vars ? (rows.length > 0 ? rows : [{}]).map((r) => ({ ...r, ...vars })) : rows;
    const first = targetRows[0] ?? null;
    switch (action.do) {
      case "open_file": {
        const raw = action.path ?? (action.field && first ? String(first[action.field] ?? "") : "");
        const resolved = resolveLivePageRelativePath(props.pagePath, raw);
        if (resolved) props.onOpenFile?.(resolved);
        return;
      }
      case "open_url": {
        const raw = action.url ?? (action.field && first ? String(first[action.field] ?? "") : "");
        if (isSafeLivePageUrl(raw)) openWebLink(raw);
        return;
      }
      case "copy": {
        const lines =
          action.text !== undefined
            ? [interpolateLivePageTemplate(action.text, first)]
            : action.field
              ? (targetRows.length > 0 ? targetRows : first ? [first] : [])
                  .map((r) => (r[action.field!] === null || r[action.field!] === undefined ? "" : String(r[action.field!])))
                  .filter(Boolean)
              : [];
        const text = lines.join("\n");
        if (text) {
          void Clipboard.writeText(text).catch(() => {});
          showToast(lp().copiedToast, { tone: "info" });
        }
        return;
      }
      case "quote_to_composer": {
        const rowsForQuote = targetRows.length > 0 ? targetRows : first ? [first] : [null];
        const lines = rowsForQuote
          .map((row) => interpolateLivePageTemplate(action.template, row).trim())
          .filter(Boolean);
        if (lines.length > 0) quoteIntoSession(lines.join("\n"));
        return;
      }
    }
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

  const datasetOf = (name: string): ResolvedDatasetState | undefined => dsLoader.datasets[name];

  const enlarged = signal<{ from: string; relpath: string; origin: ImageOrigin | null; placeholder: string | null } | null>(null);
  const shownEnlarged = computed(() => {
    const e = enlarged();
    return e && e.from === props.pagePath ? e : null;
  });
  const openImage = (relpath: string, from?: PressedPicture) => {
    if (props.onOpenImage) {
      props.onOpenImage(relpath, from);
      return;
    }
    void imageOrigin(from?.view).then((origin) => {
      const open = () => enlarged.set({ from: props.pagePath, relpath, origin, placeholder: from?.shown ?? null });
      if (runtime.hosted) stepIn(open);
      else open();
    });
  };
  const loadMarkdownImage = (rel: string, signal: AbortSignal) => {
    if (!props.api) return Promise.reject(new Error("API unavailable"));
    const resolved = resolveLivePageRelativePath(props.pagePath, rel);
    return props.api.getWorkspaceFileBlob(resolved ?? rel, undefined, { size: "thumb", signal });
  };

  /** What every block renderer reads through (`blocks/block-ctx.ts`). */
  const ctx: LivePageBlockCtx = {
    pageKey,
    get pagePath() {
      return props.pagePath;
    },
    get api() {
      return props.api;
    },
    dataset: datasetOf,
    runAction,
    actionLabel,
    openFile: (relpath) => props.onOpenFile?.(relpath),
    openImage,
  };

  /** The block or row a right click (a long press on a phone) asked about. */
  const quoteMenu = signal<{ x: number; y: number; title: string; entries: QuoteMenuEntry[] } | null>(null);
  const openBlockMenu = (node: LivePageNode, ptr: string, at: { x: number; y: number }, row?: { key: string }) => {
    const label = blockLabel(node);
    const entries: QuoteMenuEntry[] = [];
    if (row) entries.push({ id: "row", label: lp().quoteRow, run: () => quoteIntoSession(lp().quoteRowText(props.pagePath, label, row.key, ptr)) });
    entries.push({ id: "block", label: lp().quoteBlock, run: () => quoteIntoSession(lp().quoteBlockText(props.pagePath, label, ptr)) });
    quoteMenu.set({ x: at.x, y: at.y, title: label, entries });
  };

  const renderNode = (node: LivePageNode, pathKey: string, detailRow: () => LivePageRow | null, room: Room, ptr: string) => {
    return (
      <ErrorBoundary
        fallback={
          <View class="p-3 rounded-(--radius-card-sm) border border-danger-line bg-danger-bg">
            <Text class="text-[12px] text-danger-text">{lp().blockCrash}</Text>
          </View>
        }
      >
        {QUOTE_AS_BLOCK.has(node.type) ? (
          <View
            testID={`livepage-block-${pathKey}`}
            class="min-w-0"
            onContextMenu={(e) => openBlockMenu(node, ptr, e.pagePosition)}
            onLongPress={narrowWindow() || !platform.desktop ? (e) => openBlockMenu(node, ptr, e.pagePosition) : undefined}
          >
            {renderInnerNode(node, pathKey, detailRow, room, ptr)}
          </View>
        ) : (
          renderInnerNode(node, pathKey, detailRow, room, ptr)
        )}
      </ErrorBoundary>
    );
  };

  const renderInnerNode = (node: LivePageNode, pathKey: string, detailRow: () => LivePageRow | null, room: Room, ptr: string) => {
    const width = room.width;
    switch (node.type) {
      case "stack":
        return (
          <View class="gap-3 min-w-0">
            {node.children.map((child, i) => renderNode(child, `${pathKey}.${i}`, detailRow, { width, fill: NO_FILL }, `${ptr}/children/${i}`))}
          </View>
        );
      case "row": {
        // Wraps into even lines; a line of metrics keeps each at a readable width, packed left.
        const metricsOnly = node.children.every((c) => c.type === "metric");
        const perLine = () => rowPerLine(width(), node.children);
        const lines = computed(() => chunk(node.children.map((child, i) => ({ child, i })), perLine()));
        const childRoom: Room = { width: () => shareWidth(width(), perLine()), fill: NO_FILL };
        return (
          <View class="gap-3 min-w-0">
            {lines().map((line) => (
              <View class="flex-row items-stretch gap-3 min-w-0">
                {line.map(({ child, i }) => (
                  <View class={`flex-1 min-w-0 ${metricsOnly ? METRIC_CAP : ""}`}>
                    {renderNode(child, `${pathKey}.${i}`, detailRow, childRoom, `${ptr}/children/${i}`)}
                  </View>
                ))}
              </View>
            ))}
          </View>
        );
      }
      case "grid": {
        // The declared columns are a ceiling; a short last line keeps its cells the same width as above.
        const cols = () => gridColumns(width(), node.columns);
        const cap = node.children.every((c) => c.type === "metric") ? METRIC_CAP : "";
        const lines = computed(() => chunk(node.children.map((child, i) => ({ child, i })), cols()));
        const cellRoom: Room = { width: () => shareWidth(width(), cols()), fill: NO_FILL };
        return (
          <View class="gap-3 min-w-0">
            {lines().map((line, rIdx) => (
              <View class="flex-row items-stretch gap-3 min-w-0">
                {line.map(({ child, i }, cIdx) => (
                  <View class={`flex-1 min-w-0 ${cap}`}>{renderNode(child, `${pathKey}.${rIdx}_${cIdx}`, detailRow, cellRoom, `${ptr}/children/${i}`)}</View>
                ))}
                {Array.from({ length: cols() - line.length }, () => (
                  <View class={`flex-1 min-w-0 ${cap}`} />
                ))}
              </View>
            ))}
          </View>
        );
      }
      case "section": {
        const key = () => stateKeyOf(node, pathKey);
        const collapsed = () => sectionCollapsedOf(pageKey(), key(), Boolean(node.collapsed));
        // Under 320 a section drops its frame: every point goes to what it holds.
        const tight = () => width() < TIGHT_WIDTH;
        const innerRoom: Room = { width: () => sectionInnerWidth(width()), fill: NO_FILL };
        const counted = countedDataset(node);
        const count = () => (counted ? (datasetOf(counted)?.rows.length ?? null) : null);
        return (
          <View
            class={tight() ? "min-w-0" : "rounded-(--radius-lg) border border-line bg-pane overflow-hidden"}
            style={tight() ? undefined : { boxShadow: shadow("xs") }}
          >
            <View
              role="button"
              testID={`livepage-section-${pathKey}`}
              onPress={() => setSectionCollapsed(pageKey(), key(), !collapsed())}
              onContextMenu={(e) => openBlockMenu(node, ptr, e.pagePosition)}
              onLongPress={narrowWindow() || !platform.desktop ? (e) => openBlockMenu(node, ptr, e.pagePosition) : undefined}
              class={`cursor-pointer select-none flex-row items-center gap-2 hover:bg-row-hover ${tight() ? "px-1 py-2" : "px-4 py-3"}`}
            >
              <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size={12} class="tint-ink-muted shrink-0" />
              <Text class="text-[14px] font-semibold text-ink line-clamp-1 shrink">{node.title}</Text>
              <If when={count() !== null}>
                <Text testID={`livepage-section-count-${pathKey}`} class="text-[12px] text-ink-muted shrink-0">
                  {String(count() ?? "")}
                </Text>
              </If>
              <If when={node.hint}>
                <View tooltip={tip(node.hint)} accessibilityLabel={node.hint} class="shrink-0">
                  <Icon name="info" size={12} class="tint-ink-muted" />
                </View>
              </If>
            </View>
            <If when={!collapsed()}>
              <View class={`gap-3 min-w-0 ${tight() ? "pt-2" : "px-4 pb-4"}`}>
                {node.children.map((child, i) => renderNode(child, `${pathKey}.${i}`, detailRow, innerRoom, `${ptr}/children/${i}`))}
              </View>
            </If>
          </View>
        );
      }
      case "tabs": {
        const key = () => stateKeyOf(node, pathKey);
        // Computed: the body below is made again only when the tab changes, not on every change of the page's state.
        const activeIdx = computed(() => Math.min(activeTabIndexOf(pageKey(), key()), Math.max(0, node.tabs.length - 1)));
        const activeTab = () => node.tabs[activeIdx()];
        return (
          <View class="gap-3 min-w-0">
            <Scroll horizontal contentClass="flex-row items-center gap-1 border-b border-line pb-1">
              {node.tabs.map((tab, i) => {
                const selected = () => activeIdx() === i;
                return (
                  <View
                    role="button"
                    testID={`livepage-tab-${pathKey}-${i}`}
                    onPress={() => setActiveTabIndex(pageKey(), key(), i)}
                    class={`cursor-pointer select-none px-3 py-[6px] rounded-(--radius-control-sm) border ${
                      selected()
                        ? "bg-accent-tint border-accent-border"
                        : "bg-transparent border-transparent hover:bg-row-hover"
                    }`}
                  >
                    <Text class={`text-[12px] ${selected() ? "text-brand font-medium" : "text-ink-secondary"}`}>
                      {tab.title}
                    </Text>
                  </View>
                );
              })}
            </Scroll>
            {/* Re-run on every switch: an `If` would keep the first tab's body while the next is still truthy. */}
            {() => {
              const tab = activeTab();
              return tab ? renderNode(tab.child, `${pathKey}.t${activeIdx()}`, detailRow, { width, fill: NO_FILL }, `${ptr}/tabs/${activeIdx()}/child`) : null;
            }}
          </View>
        );
      }
      case "split": {
        const listNode = node.list;
        const ds = () => datasetOf(listNode.data);
        const st = () => linkedStateOf(pageKey(), listNode.id);
        const selectedRow = computed<LivePageRow | null>(() => {
          const d = ds();
          if (!d) return null;
          const key = st().selectedKey;
          if (!key) return null;
          return d.rows.find((r) => rowKeyOf(r, d.keyField) === key) ?? null;
        });
        // The detail's width, as the reader dragged the seam (kept in the window), else 40%.
        const detailKey = `split:${listNode.id}:detail`;
        const sides = () => splitWidths(width(), blockValueOf<number | null>(pageKey(), detailKey, null));
        // Computed: the two sides are made again only when side by side turns on or off.
        const wide = computed(() => sides().sideBySide);
        let dragFrom = 0;
        const seam = PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onPanResponderGrant: () => {
            dragFrom = sides().detail;
          },
          onPanResponderMove: (_e, g) => setBlockValue(pageKey(), detailKey, Math.round(dragFrom - g.dx)),
          onPanResponderTerminationRequest: () => false,
        });
        const showDetailOnly = () => !wide() && st().detailOpen && selectedRow() !== null;
        const closeDetail = () => patchLinkedState(pageKey(), listNode.id, { detailOpen: false });
        // Narrow, the detail is a page of its own over the list: the phone's Back goes to the list first.
        effect(() => {
          if (!runtime.hosted || !showDetailOnly()) return;
          return holdBack(closeDetail);
        });
        cleanup(holdLevels({ name: "livepage-detail", depth: () => (showDetailOnly() ? 1 : 0), inModal: false, stepOut: closeDetail }));

        const detailPanel = () => (
          <View
            testID={`livepage-detail-${listNode.id}`}
            class="flex-1 min-w-0 rounded-(--radius-card-sm) border border-line bg-pane p-3 gap-3"
          >
            <If when={!wide()}>
              <View
                role="button"
                testID={`livepage-detail-back-${listNode.id}`}
                onPress={closeDetail}
                hitSlop={8}
                class="cursor-pointer select-none flex-row items-center gap-1 self-start px-2 py-1 rounded-(--radius-control-xs) hover:bg-row-hover"
              >
                <Icon name="arrow-left" size={12} class="tint-brand" />
                <Text class="text-[12px] text-brand font-medium">{lp().backToList}</Text>
              </View>
            </If>
            <If
              when={selectedRow() !== null}
              else={
                <View class="py-10 items-center justify-center">
                  <Text class="text-[12px] text-ink-muted">{lp().selectDetailHint}</Text>
                </View>
              }
            >
              {renderNode(
                node.detail,
                `${pathKey}.detail`,
                selectedRow,
                {
                  // The detail panel's own padding (p-3) and border.
                  width: () => Math.max(0, sides().detail - 26),
                  fill: NO_FILL,
                },
                `${ptr}/detail`,
              )}
            </If>
          </View>
        );

        const listView = () => (
          <LivePageLinked
            pageKey={pageKey()}
            node={listNode}
            dataset={ds()}
            width={sides().list}
            viewport={paneHeight()}
            fillRoom={room.fill()}
            inSplit
            detailIsPage={!wide()}
            onAction={runAction}
            onQuote={(at, row) => openBlockMenu(listNode, `${ptr}/list`, at, row)}
          />
        );
        return (
          <View class="min-w-0">
            {() =>
              wide() ? (
                <View class="flex-row items-start min-w-0">
                  <View class="flex-1 min-w-0">{listView()}</View>
                  {/* The seam between list and detail: drag it to give the detail more or less room. */}
                  <View
                    testID={`livepage-split-seam-${listNode.id}`}
                    accessibilityLabel={lp().splitSeam}
                    {...seam.panHandlers}
                    class="w-[12px] self-stretch cursor-col-resize select-none items-center group"
                  >
                    <View class="w-[1px] h-full bg-transparent group-hover:bg-accent-border group-active:bg-brand" />
                  </View>
                  <View class="min-w-0 shrink-0" style={{ width: sides().detail }}>
                    {detailPanel()}
                  </View>
                </View>
              ) : (
                <View class="gap-3 min-w-0">
                  <If when={!showDetailOnly()}>{listView()}</If>
                  <If when={showDetailOnly()}>{detailPanel()}</If>
                </View>
              )
            }
          </View>
        );
      }
      case "text":
        // Prose keeps to a reading width on a wide page; tables and charts use the room.
        return (
          <View class="min-w-0 max-w-[760px]">
            <MarkdownBody
              source={node.markdown}
              copyLabel={copy().chat.copyCode}
              copiedLabel={copy().chat.copied}
              onOpenArtifact={(rel) => {
                const resolved = resolveLivePageRelativePath(props.pagePath, rel);
                props.onOpenFile?.(resolved ?? rel);
              }}
              onOpenImage={(rel, from) => {
                const resolved = resolveLivePageRelativePath(props.pagePath, rel);
                openImage(resolved ?? rel, from);
              }}
              loadArtifactImage={loadMarkdownImage}
            />
          </View>
        );
      case "metric":
        return <MetricCard body={node} width={width} testID={`livepage-metric-${pathKey}`} />;
      case "metrics":
        return <MetricsStrip node={node} width={width} pathKey={pathKey} />;
      case "callout":
        return <Callout node={node} ctx={ctx} pathKey={pathKey} />;
      case "kv":
        return <KeyValues node={node} ctx={ctx} width={width} pathKey={pathKey} />;
      case "progress":
        return <ProgressBar node={node} pathKey={pathKey} />;
      case "steps":
        return <Steps node={node} width={width} pathKey={pathKey} />;
      case "divider":
        return <Divider node={node} />;
      case "code":
        return <CodeBlockNode node={node} pathKey={pathKey} />;
      case "diff":
        return <DiffNode node={node} pathKey={pathKey} />;
      case "chart":
        return <LivePageChart node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "image":
        return <LivePageImage node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "gallery":
        return <LivePageGallery node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "media":
        return <LivePageMedia node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "board":
        return <LivePageBoard node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "calendar":
        return <LivePageCalendar node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "tree":
        return <LivePageTree node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "form":
        return <LivePageForm node={node} width={width} ctx={ctx} pathKey={pathKey} />;
      case "accordion": {
        // One item open at a time; which one is kept by the block's id or its titles, not its place.
        const key = () => `accordion:${node.id ?? node.items.map((i) => i.title).join("\u0000")}`;
        const openIdx = computed(() => blockValueOf<number>(pageKey(), key(), 0));
        return (
          <View testID={`livepage-accordion-${pathKey}`} class="rounded-(--radius-lg) border border-line bg-pane overflow-hidden min-w-0">
            {node.items.map((item, i) => (
              <View class={i > 0 ? "border-t border-line-subtle" : ""}>
                <View
                  role="button"
                  testID={`livepage-accordion-${pathKey}-${i}`}
                  accessibilityState={{ expanded: openIdx() === i }}
                  onPress={() => setBlockValue(pageKey(), key(), openIdx() === i ? -1 : i)}
                  class="cursor-pointer select-none flex-row items-center gap-2 px-4 py-3 min-h-[44px] hover:bg-row-hover"
                >
                  <Text class="flex-1 min-w-0 text-[14px] font-medium text-ink line-clamp-2">{item.title}</Text>
                  <If when={item.hint}>
                    <View tooltip={tip(item.hint)} accessibilityLabel={item.hint} class="shrink-0">
                      <Icon name="info" size={12} class="tint-ink-muted" />
                    </View>
                  </If>
                  <Icon name={openIdx() === i ? "chevron-down" : "chevron-right"} size={12} class="tint-ink-muted shrink-0" />
                </View>
                <If when={openIdx() === i}>
                  <View class="px-4 pb-4 min-w-0">
                    {renderNode(item.child, `${pathKey}.a${i}`, detailRow, { width: () => Math.max(0, width() - 34), fill: NO_FILL }, `${ptr}/items/${i}/child`)}
                  </View>
                </If>
              </View>
            ))}
          </View>
        );
      }
      case "table":
      case "list":
        return (
          <View class="min-w-0">
            <LivePageLinked
              pageKey={pageKey()}
              node={node}
              dataset={datasetOf(node.data)}
              width={width()}
              viewport={paneHeight()}
              fillRoom={room.fill()}
              onAction={runAction}
              onQuote={(at, row) => openBlockMenu(node, ptr, at, row)}
            />
          </View>
        );
      case "fields": {
        const row = detailRow();
        return (
          <View class="gap-2 min-w-0">
            {node.items.map((item) => {
              const rawVal = row ? row[item.field] : null;
              const formatted = formatLivePageCell(rawVal, item.as);
              const isUrl = item.as === "url" && typeof rawVal === "string" && isSafeLivePageUrl(rawVal);
              const isPath = item.as === "path" && typeof rawVal === "string" && Boolean(resolveLivePageRelativePath(props.pagePath, rawVal));
              const isCode = item.as === "code" || item.as === "path" || item.as === "number" || item.as === "duration";
              return (
                <View class="gap-[2px] pb-2 border-b border-line-subtle min-w-0">
                  <Text class="text-[11px] font-medium text-ink-muted">{item.label}</Text>
                  <If
                    when={isUrl}
                    else={
                      <If
                        when={isPath}
                        else={
                          <If
                            when={item.as === "badge"}
                            else={
                              <Text class={`text-[13px] text-ink ${isCode ? "font-mono" : ""}`}>
                                {formatted}
                              </Text>
                            }
                          >
                            <View class={`px-[8px] py-[2px] rounded-full border self-start ${toneLook("neutral").badge}`}>
                              <Text class={`text-[11px] font-medium ${toneLook("neutral").badgeText}`}>{formatted}</Text>
                            </View>
                          </If>
                        }
                      >
                        <View
                          role="link"
                          onPress={() => {
                            const resolved = resolveLivePageRelativePath(props.pagePath, String(rawVal));
                            if (resolved) props.onOpenFile?.(resolved);
                          }}
                          class="cursor-pointer self-start"
                        >
                          <Text class="text-[12px] font-mono text-brand underline">{formatted}</Text>
                        </View>
                      </If>
                    }
                  >
                    <View
                      role="link"
                      onPress={() => openWebLink(String(rawVal))}
                      class="cursor-pointer self-start"
                    >
                      <Text class="text-[12px] text-brand underline line-clamp-2">{formatted}</Text>
                    </View>
                  </If>
                </View>
              );
            })}
          </View>
        );
      }
      case "actions": {
        const row = detailRow();
        return (
          <View class="flex-row flex-wrap items-center gap-2 min-w-0">
            {node.actions.map((action, idx) => (
              <Button
                size="sm"
                variant={idx === 0 ? "primary" : "secondary"}
                testID={`livepage-action-${pathKey}-${idx}`}
                onPress={() => runAction(action, row ? [row] : [])}
              >
                {actionLabel(action)}
              </Button>
            ))}
          </View>
        );
      }
      case "unknown":
        return (
          <View testID={`livepage-unknown-${pathKey}`} class="px-3 py-2 rounded-(--radius-card-sm) border border-warn-line bg-warn-bg">
            <Text class="text-[12px] text-warn-text">
              {node.reason === "limit" ? lp().limitBlock : lp().unknownBlock(node.rawType)}
            </Text>
          </View>
        );
    }
  };

  /**
   * The page's head and, on a fill page, the blocks above its body: measured, so the body knows
   * how much height is left under them.
   */
  const renderLead = (page: LivePageFile) => {
    const arr = arrangement();
    const layout = page.layout;
    const leading = arr.mode === "fill" && arr.main > 0 && layout.type === "stack" ? layout.children.slice(0, arr.main) : [];
    const leadRoom: Room = { width: blockWidth, fill: NO_FILL };
    return (
      <View
        testID={`livepage-lead-${arr.mode}`}
        class="gap-4 min-w-0"
        onLayout={(e) => {
          if (e.bounds.size.height > 0) leadHeight.set(e.bounds.size.height);
        }}
      >
        <LivePageHead page={page} ctx={ctx} width={blockWidth} onRefresh={(text) => quoteIntoSession(text)} />
        <If when={staleNotice()}>
          <View testID="livepage-stale-notice" class="px-3 py-2 rounded-(--radius-card-sm) border border-warn-line bg-warn-bg">
            <Text class="text-[12px] text-warn-text">{lp().reloadStaleNotice}</Text>
          </View>
        </If>
        {leading.length > 0 ? (
          <View class="gap-3 min-w-0">{leading.map((child, i) => renderNode(child, `root.${i}`, () => null, leadRoom, `/layout/children/${i}`))}</View>
        ) : null}
      </View>
    );
  };

  /** The page's body: the whole layout (document), or the one block that fills what the head leaves (fill). */
  const renderBody = (page: LivePageFile) => {
    const arr = arrangement();
    const layout = page.layout;
    if (arr.mode === "fill" && arr.main >= 0 && layout.type === "stack") {
      return renderNode(layout.children[arr.main]!, `root.${arr.main}`, () => null, { width: blockWidth, fill: fillRoom }, `/layout/children/${arr.main}`);
    }
    return renderNode(layout, "root", () => null, { width: blockWidth, fill: arr.mode === "fill" ? fillRoom : NO_FILL }, "/layout");
  };

  return (
    <View
      testID="livepage-view"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) rawWidth.set(e.bounds.size.width);
        if (e.bounds.size.height > 0) rawHeight.set(e.bounds.size.height);
      }}
      class="flex-1 min-h-0 min-w-0 bg-pane"
    >
      <If when={lastValid()}>
        {(page) => (
          <Scroll
            class="flex-1 min-h-0"
            contentClass={`p-4 gap-4 w-full self-center ${arrangement().mode === "fill" && arrangement().wide ? "" : "max-w-[1152px]"}`}
          >
            {renderLead(page())}
            {renderBody(page())}
          </Scroll>
        )}
      </If>
      {() => {
        const menu = quoteMenu();
        return menu ? <LivePageQuoteMenu x={menu.x} y={menu.y} title={menu.title} entries={menu.entries} onClose={() => quoteMenu.set(null)} /> : null;
      }}
      <If when={shownEnlarged()}>
        {(shown) => (
          <MessageImageLightbox
            relpath={shown().relpath}
            origin={shown().origin}
            placeholder={shown().placeholder}
            api={props.api}
            onClose={() => enlarged.set(null)}
          />
        )}
      </If>
      <If when={!lastValid() ? parseError() : null}>
        {(err) => (
          <Scroll class="flex-1 min-h-0" contentClass="p-5 gap-3 max-w-[720px]">
            <View testID="livepage-error" class="p-4 rounded-(--radius-card-sm) border border-danger-line bg-danger-bg gap-2">
              <Text class="text-[14px] font-semibold text-danger-text">
                {err().unsupportedVersion !== undefined
                  ? lp().unsupportedVersion(err().unsupportedVersion!)
                  : lp().invalidTitle}
              </Text>
              {err().problems.slice(0, 8).map((p) => (
                <Text class="text-[12px] font-mono text-danger-text">
                  {`${p.at || "/"}: ${p.message}`}
                </Text>
              ))}
            </View>
          </Scroll>
        )}
      </If>
    </View>
  );
}
