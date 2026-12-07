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
import { cleanup, Clipboard, computed, effect, ErrorBoundary, Scroll, signal, Text, untracked, View } from "nsh";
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
import {
  activeTabIndexOf,
  linkedStateOf,
  patchLinkedState,
  sectionCollapsedOf,
  setActiveTabIndex,
  setSectionCollapsed,
} from "../../m/pages/livepage-state.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { MarkdownBody } from "../lazy-views";
import { openWebLink } from "../open-web-link";
import { settled } from "../workbench/drag-settle";
import { LivePageLinked } from "./LivePageLinked";
import { toneLook } from "./livepage-tones";

/** The page's own padding (`p-4`) and the gap between its head and body (`gap-4`). */
const PAGE_PAD = 16;
const PAGE_GAP = 16;

/** A block's width, and (for a fill page's body only) the height left for it under the page's head. */
type Room = { width: () => number; fill: () => number | null };
const NO_FILL = () => null;
/** A metric beside other metrics grows to at most this (`METRIC_MAX_WIDTH`), packed to the left. */
const METRIC_CAP = "max-w-[320px]";

export function LivePageView(props: {
  source: string;
  pagePath: string;
  tabId?: string | null;
  sessionId?: string | null;
  api: MessengerApi | null;
  onOpenFile?: (relpath: string) => void;
  onTitle?: (title: string | null) => void;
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
      return;
    }
    void Clipboard.writeText(text).catch(() => {});
    showToast(lp().noSessionForQuote, { tone: "info" });
  };

  const runAction = (action: LivePageAction, targetRows: LivePageRow[]) => {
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

  const renderNode = (node: LivePageNode, pathKey: string, detailRow: () => LivePageRow | null, room: Room) => {
    return (
      <ErrorBoundary
        fallback={
          <View class="p-3 rounded-(--radius-card-sm) border border-danger-line bg-danger-bg">
            <Text class="text-[12px] text-danger-text">{lp().blockCrash}</Text>
          </View>
        }
      >
        {renderInnerNode(node, pathKey, detailRow, room)}
      </ErrorBoundary>
    );
  };

  const renderInnerNode = (node: LivePageNode, pathKey: string, detailRow: () => LivePageRow | null, room: Room) => {
    const width = room.width;
    switch (node.type) {
      case "stack":
        return (
          <View class="gap-3 min-w-0">
            {node.children.map((child, i) => renderNode(child, `${pathKey}.${i}`, detailRow, { width, fill: NO_FILL }))}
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
                    {renderNode(child, `${pathKey}.${i}`, detailRow, childRoom)}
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
                {line.map(({ child }, cIdx) => (
                  <View class={`flex-1 min-w-0 ${cap}`}>{renderNode(child, `${pathKey}.${rIdx}_${cIdx}`, detailRow, cellRoom)}</View>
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
        return (
          <View class={tight() ? "min-w-0" : "rounded-(--radius-card-sm) border border-line bg-pane overflow-hidden"}>
            <View
              role="button"
              testID={`livepage-section-${pathKey}`}
              onPress={() => setSectionCollapsed(pageKey(), key(), !collapsed())}
              class={`cursor-pointer select-none flex-row items-center gap-2 py-2 hover:bg-row-hover ${tight() ? "px-1" : "px-3 bg-muted/60"}`}
            >
              <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size={12} class="tint-ink-muted shrink-0" />
              <Text class="text-[13px] font-semibold text-ink line-clamp-1">{node.title}</Text>
            </View>
            <If when={!collapsed()}>
              <View class={`gap-3 min-w-0 ${tight() ? "pt-2" : "p-3 border-t border-line-subtle"}`}>
                {node.children.map((child, i) => renderNode(child, `${pathKey}.${i}`, detailRow, innerRoom))}
              </View>
            </If>
          </View>
        );
      }
      case "tabs": {
        const key = () => stateKeyOf(node, pathKey);
        const activeIdx = () => Math.min(activeTabIndexOf(pageKey(), key()), Math.max(0, node.tabs.length - 1));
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
              return tab ? renderNode(tab.child, `${pathKey}.t${activeIdx()}`, detailRow, { width, fill: NO_FILL }) : null;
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
        const sides = () => splitWidths(width());
        const wide = () => sides().sideBySide;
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
              {renderNode(node.detail, `${pathKey}.detail`, selectedRow, {
                // The detail panel's own padding (p-3) and border.
                width: () => Math.max(0, sides().detail - 26),
                fill: NO_FILL,
              })}
            </If>
          </View>
        );

        return (
          <View class={`gap-3 min-w-0 ${wide() ? "flex-row items-start" : ""}`}>
            <If when={!showDetailOnly()}>
              <View class={wide() ? "flex-[3] min-w-0" : "min-w-0"}>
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
                />
              </View>
            </If>
            <If when={wide() || showDetailOnly()}>
              <View class={wide() ? "flex-[2] min-w-0" : "min-w-0"}>{detailPanel()}</View>
            </If>
          </View>
        );
      }
      case "text":
        return (
          <View class="min-w-0">
            <MarkdownBody
              source={node.markdown}
              copyLabel={copy().chat.copyCode}
              copiedLabel={copy().chat.copied}
              onOpenArtifact={(rel) => {
                const resolved = resolveLivePageRelativePath(props.pagePath, rel);
                props.onOpenFile?.(resolved ?? rel);
              }}
            />
          </View>
        );
      case "metric": {
        const look = toneLook(node.tone);
        return (
          <View
            testID={`livepage-metric-${pathKey}`}
            class={`px-3 py-[10px] rounded-(--radius-card-sm) border bg-pane gap-[4px] min-w-0 ${look.metricAccent}`}
          >
            <Text class="text-[11px] font-medium text-ink-muted line-clamp-1">{node.label}</Text>
            <Text class={`text-[20px] font-semibold line-clamp-1 ${look.metricValue}`}>{String(node.value)}</Text>
            <If when={node.hint}>
              <Text class="text-[11px] text-ink-secondary line-clamp-2">{node.hint ?? ""}</Text>
            </If>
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
        <View class="gap-1 pb-2 border-b border-line-subtle min-w-0">
          <Text testID="livepage-title" class="text-[18px] font-semibold text-ink">
            {page.title}
          </Text>
          <If when={page.note}>
            <Text testID="livepage-note" class="text-[12px] text-ink-muted">
              {page.note ?? ""}
            </Text>
          </If>
        </View>
        <If when={staleNotice()}>
          <View testID="livepage-stale-notice" class="px-3 py-2 rounded-(--radius-card-sm) border border-warn-line bg-warn-bg">
            <Text class="text-[12px] text-warn-text">{lp().reloadStaleNotice}</Text>
          </View>
        </If>
        {leading.length > 0 ? (
          <View class="gap-3 min-w-0">{leading.map((child, i) => renderNode(child, `root.${i}`, () => null, leadRoom))}</View>
        ) : null}
      </View>
    );
  };

  /** The page's body: the whole layout (document), or the one block that fills what the head leaves (fill). */
  const renderBody = (page: LivePageFile) => {
    const arr = arrangement();
    const layout = page.layout;
    if (arr.mode === "fill" && arr.main >= 0 && layout.type === "stack") {
      return renderNode(layout.children[arr.main]!, `root.${arr.main}`, () => null, { width: blockWidth, fill: fillRoom });
    }
    return renderNode(layout, "root", () => null, { width: blockWidth, fill: arr.mode === "fill" ? fillRoom : NO_FILL });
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
