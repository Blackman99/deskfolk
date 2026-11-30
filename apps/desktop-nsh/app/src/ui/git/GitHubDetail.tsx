/**
 * Read-only GitHub PR / Issue detail viewer with Markdown rendering, CI check summary,
 * comments, "Quote to composer" draft insertion, and "Open on GitHub" (ADR 0118).
 * On narrow mobile pages, actions pin cleanly to a sticky bottom bar with safe-area padding.
 */
import type { GitHubIssueDetail, GitHubPrDetail } from "@real-bot/protocol";
import { cleanup, effect, safeArea, Scroll, signal, Text, untracked, View, type ScrollRef } from "nsh";
import { openExternalLink } from "../../m/open-link.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { MarkdownBody } from "../lazy-views";
import type { WebImages } from "../WebImage";
import type { GitHost } from "./git-levels";
import { formatRelativeIso } from "./git-ui-helpers";
import { onGlassCard, SUNKEN_GLASS } from "../glass";

/** `partial`: only the list row's summary so far; the body and comments are on their way. */
export type SelectedGitHubItem =
  | { kind: "pr"; detail: GitHubPrDetail; partial?: boolean }
  | { kind: "issue"; detail: GitHubIssueDetail; partial?: boolean };

/** A body still on its way says so only after this long, so a quick answer never flashes it. */
const LOADING_SHOWN_AFTER_MS = 250;

export function GitHubDetail(props: {
  item: SelectedGitHubItem | null;
  loading: boolean;
  /** The detail could not be read: shown where its body would be. */
  failed?: boolean;
  host?: GitHost;
  narrow?: boolean;
  /** A picture the body or a comment shows, read by the runtime from GitHub (`WebImage`). */
  loadImage?: (url: string) => Promise<Blob>;
  onQuote: (number: number, title: string, url: string) => void;
  onBack?: () => void;
}) {
  /** On a glass card (`glass.ts`) this leaves its ground to the card. */
  const glassCard = onGlassCard();
  const t = () => copy();
  const webImages: WebImages | undefined = props.loadImage
    ? {
        load: (url) => props.loadImage!(url),
        get failedLabel() {
          return t().git.github.imageUnavailable;
        },
      }
    : undefined;
  const locale = () => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");
  const isMobilePage = () => props.host === "page" && props.narrow === true;

  const itemKey = () => (props.item ? `${props.item.kind}:${props.item.detail.number}` : null);
  const pending = () => props.item?.partial === true && !props.failed;
  const loadingLong = signal(false);
  effect(() => {
    const waiting = pending();
    void itemKey();
    untracked(() => loadingLong.set(false));
    if (!waiting) return;
    const timer = setTimeout(() => loadingLong.set(true), LOADING_SHOWN_AFTER_MS);
    cleanup(() => clearTimeout(timer));
  });

  // The body scroll is kept across items: another item starts at its top.
  let bodyScroll: ScrollRef | null = null;
  let shownKey: string | null = null;
  effect(() => {
    const key = itemKey();
    if (key === shownKey) return;
    shownKey = key;
    bodyScroll?.scrollTo({ y: 0, animated: false });
  });

  const stateBadge = (state: string, isDraft?: boolean) => {
    const g = t().git.github;
    if (isDraft) return { bg: "bg-chip", text: "text-ink-muted", label: g.draftBadge };
    if (state === "MERGED") return { bg: "bg-purple-bg", text: "text-purple-text", label: g.stateMerged };
    if (state === "CLOSED") return { bg: "bg-danger-bg", text: "text-danger-text", label: g.stateClosed };
    return { bg: "bg-ok-bg", text: "text-ok-text", label: g.stateOpen };
  };

  return (
    <View testID="git-github-detail" class={`flex-1 min-h-0 min-w-0 ${glassCard() ? "" : "bg-pane"}`}>
      <If when={props.loading && !props.item}>
        <View class="flex-1 items-center justify-center p-6">
          <Text class="text-[13px] text-ink-muted">{t().git.loading}</Text>
        </View>
      </If>

      <If when={!props.loading && !props.item}>
        <EmptyState
          testID="git-github-detail-empty"
          title={props.failed ? t().git.github.detailFailed : t().git.github.selectItemHint}
        />
      </If>

      <If when={props.item}>
        {(sel) => {
          const d = () => sel().detail;
          const pr = () => (sel().kind === "pr" ? (sel().detail as GitHubPrDetail) : null);
          const badge = () => stateBadge(d().state, pr()?.is_draft);
          return (
            <View class="flex-1 min-h-0">
              <View
                class={`px-[12px] py-[10px] border-b border-line-subtle gap-[6px] ${glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg"} shrink-0`}
                style={isMobilePage() ? { paddingTop: Math.max(8, safeArea().top) } : undefined}
              >
                <View class="flex-row items-center gap-[6px] flex-wrap">
                  <If when={props.onBack}>
                    <View
                      role="button"
                      testID="git-gh-detail-back"
                      accessibilityLabel={t().common.back}
                      onPress={() => props.onBack?.()}
                      class={`cursor-pointer select-none flex-row items-center justify-center rounded-(--radius-control-sm) hover:bg-row-hover active:bg-row-hover shrink-0 ${
                        isMobilePage() ? "w-[40px] h-[40px] -ml-[6px]" : "gap-[2px] px-[6px] h-[22px]"
                      }`}
                    >
                      <Icon name="chevron-left" size={isMobilePage() ? 20 : 12} class="tint-ink-secondary" />
                      <If when={!isMobilePage()}>
                        <Text class="text-[11px] text-ink-muted">{t().common.back}</Text>
                      </If>
                    </View>
                  </If>
                  <View class={`px-[7px] h-[20px] rounded-full items-center justify-center ${badge().bg}`}>
                    <Text class={`text-[11px] font-semibold ${badge().text}`}>{badge().label}</Text>
                  </View>
                  <Text class="font-mono text-[12px] text-ink-muted">{`#${d().number}`}</Text>
                  <Text class="text-[11px] text-ink-muted">{d().author}</Text>
                  <Text class="text-[11px] text-ink-muted">{formatRelativeIso(d().updated_at, locale())}</Text>
                </View>

                <Text testID="git-gh-detail-title" class="text-[15px] font-semibold text-ink">{d().title}</Text>

                <If when={pr()}>
                  {(p) => (
                    <View class="flex-row flex-wrap items-center gap-[6px]">
                      <Text class="font-mono text-[11px] text-ink-secondary">{`${p().head_ref} → ${p().base_ref}`}</Text>
                      <Text class="font-mono text-[11px] text-ok-text">{`+${p().additions}`}</Text>
                      <Text class="font-mono text-[11px] text-danger-text">{`-${p().deletions}`}</Text>
                      <If when={p().review_decision}>
                        <View class="px-[6px] h-[18px] rounded-(--radius-xs) bg-chip items-center justify-center">
                          <Text class="text-[10px] font-medium text-ink-secondary">
                            {p().review_decision === "APPROVED"
                              ? t().git.github.reviewApproved
                              : p().review_decision === "CHANGES_REQUESTED"
                                ? t().git.github.reviewChanges
                                : t().git.github.reviewRequired}
                          </Text>
                        </View>
                      </If>
                      <If when={p().checks}>
                        {(ck) => (
                          <View
                            class={`px-[6px] h-[18px] rounded-(--radius-xs) items-center justify-center ${
                              ck().failed > 0 ? "bg-danger-bg" : ck().pending > 0 ? "bg-warn-bg" : "bg-ok-bg"
                            }`}
                          >
                            <Text
                              class={`text-[10px] font-semibold ${
                                ck().failed > 0 ? "text-danger-text" : ck().pending > 0 ? "text-warn-text" : "text-ok-text"
                              }`}
                            >
                              {t().git.github.checksSummary(ck().passed, ck().total, ck().failed, ck().pending)}
                            </Text>
                          </View>
                        )}
                      </If>
                    </View>
                  )}
                </If>

                <If when={!isMobilePage()}>
                  <View class="flex-row flex-wrap items-center gap-[6px] pt-[2px]">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="reply"
                      testID="git-gh-quote"
                      onPress={() => props.onQuote(d().number, d().title, d().url)}
                    >
                      {t().git.github.quoteToComposer}
                    </Button>
                    <If when={d().url}>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="external"
                        testID="git-gh-open-external"
                        onPress={() => void openExternalLink(d().url)}
                      >
                        {t().git.github.openOnGitHub}
                      </Button>
                    </If>
                  </View>
                </If>
              </View>

              <Scroll
                ref={(r: ScrollRef) => (bodyScroll = r)}
                class="flex-1 min-h-0"
                contentClass="p-[12px] gap-[12px]"
              >
                <If when={sel().partial}>
                  <Text testID="git-gh-detail-pending" class="text-[12px] text-ink-muted">
                    {props.failed ? t().git.github.detailFailed : loadingLong() ? t().git.loading : ""}
                  </Text>
                </If>

                <If when={!sel().partial}>
                  <If when={d().labels.length > 0}>
                    <View class="flex-row flex-wrap gap-[4px]">
                      <Each of={d().labels.slice()} key={(l) => l.name}>
                        {(l) => (
                          <View class="px-[6px] h-[18px] rounded-full bg-chip border border-line items-center justify-center">
                            <Text class="text-[10px] text-ink-secondary">{l().name}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  <If
                    when={d().body.trim().length > 0}
                    else={<Text class="text-[12px] text-ink-muted">{t().git.github.noBody}</Text>}
                  >
                    <MarkdownBody source={d().body} copyLabel={t().pane.copy} webImages={webImages} />
                  </If>

                  <If when={pr()?.checks && pr()!.checks!.items.length > 0}>
                    <View class="p-[10px] rounded-(--radius-card-sm) border border-line-subtle bg-sidebar-bg gap-[4px]">
                      <Each of={pr()!.checks!.items.slice()} key={(c) => `${c.name}:${c.status}`}>
                        {(c) => (
                          <View class="flex-row items-center gap-[6px]">
                            <Text
                              class={`text-[11px] font-semibold ${
                                c().conclusion === "SUCCESS" || c().status === "SUCCESS"
                                  ? "text-ok-text"
                                  : c().conclusion === "FAILURE" || c().status === "FAILURE"
                                    ? "text-danger-text"
                                    : "text-warn-text"
                              }`}
                            >
                              {c().conclusion === "SUCCESS" || c().status === "SUCCESS" ? "✓" : c().conclusion === "FAILURE" || c().status === "FAILURE" ? "✕" : "•"}
                            </Text>
                            <Text class="text-[11px] text-ink flex-1 min-w-0 line-clamp-1">{c().name}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  <If when={d().comments.length > 0}>
                    <View class="gap-[8px] pt-[6px] border-t border-line-subtle">
                      <Text class="text-[12px] font-semibold text-ink-secondary">{t().git.github.commentsHead(d().comments.length)}</Text>
                      <If when={d().comments_truncated}>
                        <Text class="text-[11px] text-ink-muted">{t().git.github.commentsTruncated}</Text>
                      </If>
                      <Each of={d().comments.slice()} key={(c) => `${c.author}:${c.created_at}`}>
                        {(c) => (
                          <View class="p-[10px] rounded-(--radius-card-sm) border border-line-subtle bg-sidebar-bg gap-[6px]">
                            <View class="flex-row items-center gap-[6px]">
                              <Text class="text-[12px] font-semibold text-ink">{c().author}</Text>
                              <Text class="text-[11px] text-ink-muted">{formatRelativeIso(c().created_at, locale())}</Text>
                            </View>
                            <MarkdownBody source={c().body} copyLabel={t().pane.copy} webImages={webImages} />
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </If>
              </Scroll>

              {/* Sticky bottom action bar on mobile pages */}
              <If when={isMobilePage()}>
                <View
                  testID="git-gh-mobile-bar"
                  class={`flex-row items-center gap-[8px] px-[12px] pt-[8px] border-t border-line ${glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg"} shrink-0`}
                  style={{ paddingBottom: Math.max(10, safeArea().bottom) }}
                >
                  <Button
                    variant="primary"
                    size="md"
                    icon="reply"
                    testID="git-gh-quote"
                    class="flex-1"
                    onPress={() => props.onQuote(d().number, d().title, d().url)}
                  >
                    {t().git.github.quoteToComposer}
                  </Button>
                  <If when={d().url}>
                    <Button
                      variant="secondary"
                      size="md"
                      icon="external"
                      testID="git-gh-open-external"
                      onPress={() => void openExternalLink(d().url)}
                    >
                      {t().git.github.openOnGitHub}
                    </Button>
                  </If>
                </View>
              </If>
            </View>
          );
        }}
      </If>
    </View>
  );
}
