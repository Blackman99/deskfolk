/**
 * GitHub associated PRs & Issues + repository browser view (ADR 0118).
 * Prioritises items linked to the current branch, closing issues, commits, and chat URLs,
 * with clean degradation when `gh` is missing, signed out, offline, or non-GitHub.
 * Mobile pages wire detail drill-down into `stepIn` / `holdLevels` and return to chat on quote.
 */
import type {
  GitHubIssueSummary,
  GitHubListFilter,
  GitHubPrSummary,
  GitHubRelatedResponse,
  GitHubRepoStatus,
} from "@real-bot/protocol";
import { batch, cleanup, effect, safeArea, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { GitHubDetail, type SelectedGitHubItem } from "./GitHubDetail";
import { drillIn, registerGitLevels, type GitHost } from "./git-levels";
import { formatRelativeIso } from "./git-ui-helpers";
import { onGlassCard, SUNKEN_GLASS } from "../glass";

const FILTERS: readonly GitHubListFilter[] = ["open", "mine", "review_requested", "closed"];

type ItemKind = SelectedGitHubItem["kind"];
type Picked = { kind: ItemKind; number: number };

/** How long the mouse rests on a row before its detail is read ahead of a press. */
const PREFETCH_DWELL_MS = 150;
/** Reads ahead at most this many details at once, so a press never queues behind them in `gh`. */
const PREFETCH_MAX = 2;

/** A row's summary as a detail whose body and comments are still on their way. */
function provisionalPr(pr: GitHubPrSummary): SelectedGitHubItem {
  return {
    kind: "pr",
    partial: true,
    detail: { ...pr, body: "", labels: [], closing_issues: [], comments: [], comments_truncated: false },
  };
}

function provisionalIssue(issue: GitHubIssueSummary): SelectedGitHubItem {
  return { kind: "issue", partial: true, detail: { ...issue, body: "", comments: [], comments_truncated: false } };
}

export function GitHubView(props: {
  sessionId: string;
  projectDir: string;
  repo: string | null;
  worktree: string | null;
  isOtherWorktree?: boolean;
  host?: GitHost;
  isRemote?: boolean;
  narrow: boolean;
  reloadToken: number;
  forceRefreshToken: number;
  onDrillDepthChange?: (depth: number) => void;
  onLeaveAfterQuote?: () => void;
}) {
  /** On a glass card (`glass.ts`) this leaves its ground to the card. */
  const glassCard = onGlassCard();
  const t = () => copy();
  const isPage = () => props.host === "page";
  const locale = () => (runtime.snapshot.settings.locale === "en" ? "en" : "zh");

  const related = signal<GitHubRelatedResponse | null>(null);
  const relatedLoading = signal(false);
  const listKind = signal<"prs" | "issues">("prs");
  const filter = signal<GitHubListFilter>("open");
  const search = signal("");
  const submittedSearch = signal("");
  const prs = signal<GitHubPrSummary[]>([]);
  const issues = signal<GitHubIssueSummary[]>([]);
  const listLoading = signal(false);

  const selected = signal<SelectedGitHubItem | null>(null);
  /** The row last pressed: it is marked at once, while its detail may still be on its way. */
  const picked = signal<Picked | null>(null);
  const detailLoading = signal(false);
  const detailFailed = signal(false);
  const narrowDetail = signal(false);
  const isPicked = (kind: ItemKind, number: number) => {
    const p = picked();
    return p !== null && p.kind === kind && p.number === number;
  };

  effect(() => {
    props.onDrillDepthChange?.(props.narrow && narrowDetail() ? 1 : 0);
  });
  cleanup(() => props.onDrillDepthChange?.(0));

  registerGitLevels({
    name: "git-github-detail",
    active: () => isPage() && props.narrow,
    depth: () => (narrowDetail() ? 1 : 0),
    stepOut: () => narrowDetail.set(false),
  });

  let relSeq = 0;
  let listSeq = 0;
  let detailSeq = 0;
  let lastForce = props.forceRefreshToken;

  /**
   * Details read in this repository, by `kind:number`, so going back to one shows it at once (then
   * refreshes it). On this Mac, requests are not dropped when another row is pressed: the answer
   * still fills this, and only the last press decides what is shown. A remote link answers one
   * request at a time (`remote/transport.ts`), so there a press drops the one before, reads nothing
   * ahead and does not refresh a detail it already has.
   */
  const details = new Map<string, SelectedGitHubItem>();
  const inflight = new Map<string, Promise<SelectedGitHubItem | null>>();
  let scopeAc = new AbortController();
  let scopeKey: string | null = null;
  let prefetching = 0;
  /** On a remote link, the request of the last press, dropped when another row is pressed. */
  let pressRead: { key: string; ac: AbortController } | null = null;
  const dropPressRead = () => {
    if (!pressRead) return;
    pressRead.ac.abort();
    inflight.delete(pressRead.key);
    pressRead = null;
  };
  cleanup(() => {
    scopeAc.abort();
    pressRead?.ac.abort();
  });

  // A new conversation, repository or worktree starts over; a forced refresh reads details anew.
  effect(() => {
    const key = `${props.sessionId}\n${props.repo ?? ""}\n${props.worktree ?? ""}`;
    void props.forceRefreshToken;
    untracked(() => {
      details.clear();
      if (key === scopeKey) return;
      const first = scopeKey === null;
      scopeKey = key;
      if (first) return;
      scopeAc.abort();
      scopeAc = new AbortController();
      dropPressRead();
      inflight.clear();
      prefetching = 0;
      detailSeq++;
      batch(() => {
        selected.set(null);
        picked.set(null);
        detailLoading.set(false);
        detailFailed.set(false);
      });
    });
  });

  effect(() => {
    const sid = props.sessionId;
    const repo = props.repo;
    const wt = props.worktree;
    void props.reloadToken;
    const forceNow = props.forceRefreshToken;
    const refresh = forceNow !== lastForce;
    lastForce = forceNow;
    const api = runtime.client;
    if (!api) return;
    const seq = ++relSeq;
    const ac = new AbortController();
    cleanup(() => ac.abort());
    untracked(() => {
      relatedLoading.set(related() === null);
      void api
        .githubRelated(sid, { repo, worktree: wt, refresh }, ac.signal)
        .then((res) => {
          if (seq !== relSeq || ac.signal.aborted) return;
          batch(() => {
            related.set(res);
            if (!picked() && res.branch_pr) {
              selected.set({ kind: "pr", detail: res.branch_pr });
              picked.set({ kind: "pr", number: res.branch_pr.number });
            }
          });
        })
        .catch(() => {
          // Keep existing cached view on transient network/abort errors.
        })
        .finally(() => {
          if (seq === relSeq && !ac.signal.aborted) relatedLoading.set(false);
        });
    });
  });

  effect(() => {
    const st = related()?.status;
    if (!st || st.state !== "ok") return;
    const sid = props.sessionId;
    const repo = props.repo;
    const wt = props.worktree;
    const kind = listKind();
    const f = filter();
    const q = submittedSearch();
    void props.forceRefreshToken;
    const api = runtime.client;
    if (!api) return;
    const seq = ++listSeq;
    const ac = new AbortController();
    cleanup(() => ac.abort());
    untracked(() => {
      listLoading.set(true);
      if (kind === "prs") {
        void api
          .githubPulls(sid, { filter: f, q, repo, worktree: wt, refresh: false }, ac.signal)
          .then((res) => {
            if (seq === listSeq && !ac.signal.aborted) prs.set(res.items);
          })
          .catch(() => {})
          .finally(() => {
            if (seq === listSeq && !ac.signal.aborted) listLoading.set(false);
          });
      } else {
        void api
          .githubIssues(sid, { filter: f, q, repo, worktree: wt, refresh: false }, ac.signal)
          .then((res) => {
            if (seq === listSeq && !ac.signal.aborted) issues.set(res.items);
          })
          .catch(() => {})
          .finally(() => {
            if (seq === listSeq && !ac.signal.aborted) listLoading.set(false);
          });
      }
    });
  });

  const openDetailStep = () => {
    if (props.narrow) drillIn(isPage(), () => narrowDetail.set(true));
  };

  /** Reads one detail into `details`; a second ask for the same item joins the first. */
  const readDetail = (
    kind: ItemKind,
    number: number,
    signal: AbortSignal = scopeAc.signal,
  ): Promise<SelectedGitHubItem | null> => {
    const key = `${kind}:${number}`;
    const running = inflight.get(key);
    if (running) return running;
    const api = runtime.client;
    if (!api) return Promise.resolve(null);
    const opts = { repo: props.repo, worktree: props.worktree };
    const request: Promise<SelectedGitHubItem> =
      kind === "pr"
        ? api.githubPrDetail(props.sessionId, number, opts, signal).then((detail) => ({ kind: "pr", detail }))
        : api.githubIssueDetail(props.sessionId, number, opts, signal).then((detail) => ({ kind: "issue", detail }));
    const read = request
      .then((item) => {
        if (signal.aborted) return null;
        details.set(key, item);
        return item;
      })
      .finally(() => {
        if (inflight.get(key) === read) inflight.delete(key);
      });
    inflight.set(key, read);
    return read;
  };

  /**
   * Marks the row and shows what is already known at once: the detail read before, the branch's PR,
   * or the row's own summary with the body to come. The request then fills in or refreshes it.
   */
  const openItem = (kind: ItemKind, number: number, summary: () => SelectedGitHubItem) => {
    const seq = ++detailSeq;
    const key = `${kind}:${number}`;
    const remote = props.isRemote === true;
    if (remote && pressRead?.key !== key) dropPressRead();
    const branchPr = kind === "pr" && related()?.branch_pr?.number === number ? related()!.branch_pr! : null;
    const known: SelectedGitHubItem | null = details.get(key) ?? (branchPr ? { kind: "pr", detail: branchPr } : null);
    batch(() => {
      picked.set({ kind, number });
      selected.set(known ?? summary());
      detailLoading.set(known === null);
      detailFailed.set(false);
    });
    openDetailStep();
    // The branch's PR comes with `related` and is refreshed with it.
    if (branchPr) return;
    // A remote link keeps what it read: a refresh would hold up the next press.
    if (remote && known) return;
    if (remote) pressRead ??= { key, ac: new AbortController() };
    readDetail(kind, number, remote ? pressRead!.ac.signal : undefined).then(
      (item) => {
        if (seq !== detailSeq || !item) return;
        batch(() => {
          // A refresh that changed nothing leaves the shown detail as it is.
          if (!known || JSON.stringify(known.detail) !== JSON.stringify(item.detail)) selected.set(item);
          detailLoading.set(false);
        });
      },
      () => {
        if (seq !== detailSeq) return;
        batch(() => {
          detailLoading.set(false);
          // A detail read before stays on screen; only one still to come reports the failure.
          if (!known) detailFailed.set(true);
        });
      },
    );
  };

  const openPr = (pr: GitHubPrSummary) => openItem("pr", pr.number, () => provisionalPr(pr));
  const openIssue = (issue: GitHubIssueSummary) => openItem("issue", issue.number, () => provisionalIssue(issue));

  /** Reads a row's detail while the mouse rests on it, so the press that usually follows finds it. */
  const prefetchOnHover = (kind: ItemKind, number: number) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    cleanup(stop);
    return {
      onMouseEnter: () => {
        if (props.narrow || props.isRemote) return;
        stop();
        timer = setTimeout(() => {
          timer = null;
          const key = `${kind}:${number}`;
          if (details.has(key) || inflight.has(key) || prefetching >= PREFETCH_MAX) return;
          if (kind === "pr" && related()?.branch_pr?.number === number) return;
          prefetching++;
          const ac = scopeAc;
          readDetail(kind, number)
            .catch(() => null)
            .finally(() => {
              if (ac === scopeAc) prefetching--;
            });
        }, PREFETCH_DWELL_MS);
      },
      onMouseLeave: stop,
    };
  };

  const quoteToComposer = (number: number, title: string, url: string) => {
    const view = runtime.sessionView(props.sessionId);
    const snippet = `#${number} ${title}${url ? ` (${url})` : ""}`;
    const existing = view.draft.trim();
    view.draft = existing ? `${existing}\n${snippet} ` : `${snippet} `;
    showToast(t().git.github.quotedToast, { tone: "info" });
    if (isPage()) {
      props.onLeaveAfterQuote?.();
    }
  };

  /** A picture in a body or comment, read by the runtime: neither the window nor the phone's page loads it from GitHub itself. */
  const loadImage = (url: string): Promise<Blob> => {
    const api = runtime.client;
    return api ? api.githubImage(props.sessionId, url) : Promise.reject(new Error("API unavailable"));
  };

  const filterLabel = (f: GitHubListFilter) => {
    const g = t().git.github;
    if (f === "open") return g.filterOpen;
    if (f === "mine") return g.filterMine;
    if (f === "review_requested") return g.filterReview;
    return g.filterClosed;
  };

  const degradedView = (st: GitHubRepoStatus) => {
    const d = t().git.github.degraded;
    if (st.state === "not_repo") return <EmptyState testID="git-gh-not-repo" title={d.notRepoTitle} hint={d.notRepoHint} />;
    if (st.state === "not_github") {
      return <EmptyState testID="git-gh-not-github" title={d.notGithubTitle} hint={d.notGithubHint(st.remote_url)} />;
    }
    if (st.state === "no_gh") return <EmptyState testID="git-gh-no-gh" title={d.noGhTitle} hint={d.noGhHint} />;
    if (st.state === "not_authed") {
      return (
        <View testID="git-gh-not-authed" class="flex-1 items-center justify-center p-6 gap-[12px]">
          <EmptyState
            title={d.notAuthedTitle}
            hint={props.isRemote ? d.notAuthedRemoteHint : d.notAuthedHint}
          />
          <Button
            variant={props.isRemote ? "secondary" : "primary"}
            size="sm"
            icon="terminal"
            onPress={() => void runtime.openTerminalAt(props.projectDir)}
          >
            {d.openTerminalLogin}
          </Button>
        </View>
      );
    }
    return <EmptyState testID="git-gh-error" title={d.errorTitle} hint={st.error ?? ""} />;
  };

  const prRow = (pr: GitHubPrSummary, tag?: string) => {
    const active = () => !props.narrow && isPicked("pr", pr.number);
    return (
      <View
        role="button"
        testID={`git-gh-pr-${pr.number}`}
        accessibilityState={{ selected: active() }}
        onPress={() => openPr(pr)}
        {...prefetchOnHover("pr", pr.number)}
        class={`cursor-pointer select-none rounded-(--radius-sm) gap-[3px] ${
          props.narrow ? "px-[10px] py-[10px] active:bg-row-hover" : "px-[8px] py-[7px]"
        } ${active() ? "bg-accent-tint" : "hover:bg-row-hover"}`}
      >
        <View class="flex-row items-center gap-[5px]">
          <Text class="font-mono text-[11.5px] font-semibold text-brand">{`#${pr.number}`}</Text>
          <If when={tag}>
            <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-purple-bg items-center justify-center">
              <Text class="text-[10px] font-medium text-purple-text">{tag}</Text>
            </View>
          </If>
          <If when={pr.is_draft}>
            <Text class="text-[10px] text-ink-muted">{t().git.github.draftBadge}</Text>
          </If>
          <If when={pr.checks}>
            {(ck) => (
              <Text
                class={`text-[10.5px] font-semibold ml-auto ${
                  ck().failed > 0 ? "text-danger-text" : ck().pending > 0 ? "text-warn-text" : "text-ok-text"
                }`}
              >
                {ck().failed > 0 ? `✕ ${ck().failed}` : ck().pending > 0 ? "…" : `✓ ${ck().passed}`}
              </Text>
            )}
          </If>
        </View>
        <Text class={`${props.narrow ? "text-[13.5px]" : "text-[12px]"} line-clamp-2 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
          {pr.title}
        </Text>
        <View class="flex-row items-center gap-[6px]">
          <Text class="text-[10.5px] text-ink-muted">{pr.author}</Text>
          <Text class="text-[10.5px] text-ink-muted ml-auto">{formatRelativeIso(pr.updated_at, locale())}</Text>
        </View>
      </View>
    );
  };

  const issueRow = (issue: GitHubIssueSummary, tag?: string) => {
    const active = () => !props.narrow && isPicked("issue", issue.number);
    return (
      <View
        role="button"
        testID={`git-gh-issue-${issue.number}`}
        accessibilityState={{ selected: active() }}
        onPress={() => openIssue(issue)}
        {...prefetchOnHover("issue", issue.number)}
        class={`cursor-pointer select-none rounded-(--radius-sm) gap-[3px] ${
          props.narrow ? "px-[10px] py-[10px] active:bg-row-hover" : "px-[8px] py-[7px]"
        } ${active() ? "bg-accent-tint" : "hover:bg-row-hover"}`}
      >
        <View class="flex-row items-center gap-[5px]">
          <Text class={`font-mono text-[11.5px] font-semibold ${issue.state === "OPEN" ? "text-ok-text" : "text-purple-text"}`}>
            {`#${issue.number}`}
          </Text>
          <If when={tag}>
            <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-chip items-center justify-center">
              <Text class="text-[10px] text-ink-secondary">{tag}</Text>
            </View>
          </If>
        </View>
        <Text class={`${props.narrow ? "text-[13.5px]" : "text-[12px]"} line-clamp-2 ${active() ? "font-semibold text-brand" : "text-ink"}`}>
          {issue.title}
        </Text>
        <View class="flex-row items-center gap-[6px]">
          <Text class="text-[10.5px] text-ink-muted">{issue.author}</Text>
          <Text class="text-[10.5px] text-ink-muted ml-auto">{formatRelativeIso(issue.updated_at, locale())}</Text>
        </View>
      </View>
    );
  };

  const sourceTag = (src?: string) => {
    const g = t().git.github;
    if (src === "closing") return g.closingIssueTag;
    if (src === "chat") return g.chatRefTag;
    if (src === "commit" || src === "branch") return g.commitRefTag;
    return undefined;
  };

  return (
    <View testID="git-github-view" class={`flex-1 min-h-0 ${glassCard() ? "" : "bg-pane"}`}>
      <If when={relatedLoading() && !related()}>
        <View class="flex-1 items-center justify-center p-6">
          <Text class="text-[13px] text-ink-muted">{t().git.loading}</Text>
        </View>
      </If>

      <If when={related() && related()!.status.state !== "ok"}>
        {degradedView(related()!.status)}
      </If>

      <If when={related() && related()!.status.state === "ok"}>
        <View class="flex-1 min-h-0 flex-row">
          <If when={!props.narrow || !narrowDetail()}>
            <View
              testID="git-gh-list-pane"
              class={`${props.narrow ? "flex-1" : "w-[300px] shrink-0 border-r border-line"} min-h-0 ${glassCard() ? SUNKEN_GLASS : "bg-sidebar-bg"}`}
            >
              <If when={related()!.stale}>
                <View class="px-[8px] py-[5px] bg-warn-bg border-b border-warn-line shrink-0">
                  <Text class="text-[11px] text-warn-text">
                    {t().git.github.staleBanner(formatRelativeIso(related()!.fetched_at, locale()))}
                  </Text>
                </View>
              </If>

              <Scroll
                class="flex-1 min-h-0"
                contentClass="p-[8px] gap-[10px]"
                contentStyle={isPage() && props.narrow ? { paddingBottom: 12 + safeArea().bottom } : undefined}
              >
                {/* Related section */}
                <View class="gap-[4px]">
                  <Text class="text-[11px] font-semibold text-ink-secondary px-[4px]">
                    {props.isOtherWorktree ? t().git.github.relatedBranchHead : t().git.github.relatedHead}
                  </Text>
                  <If
                    when={
                      Boolean(related()!.branch_pr) ||
                      related()!.closing_issues.length > 0 ||
                      related()!.referenced_issues.length > 0 ||
                      related()!.referenced_prs.length > 0
                    }
                    else={<Text class="text-[11px] text-ink-muted px-[4px] py-[4px]">{t().git.github.noRelated}</Text>}
                  >
                    <If when={related()!.branch_pr}>{(bp) => prRow(bp(), t().git.github.branchPrTag)}</If>
                    <Each of={related()!.closing_issues.slice()} key={(i) => `close-${i.number}`}>
                      {(i) => issueRow(i(), t().git.github.closingIssueTag)}
                    </Each>
                    <Each of={related()!.referenced_prs.slice()} key={(p) => `ref-pr-${p.number}`}>
                      {(p) => prRow(p(), sourceTag(p().source))}
                    </Each>
                    <Each of={related()!.referenced_issues.slice()} key={(i) => `ref-is-${i.number}`}>
                      {(i) => issueRow(i(), sourceTag(i().source))}
                    </Each>
                  </If>
                </View>

                {/* Repo list section */}
                <View class="gap-[6px] pt-[8px] border-t border-line-subtle">
                  <View class="flex-row items-center justify-between px-[4px]">
                    <Text class="text-[11px] font-semibold text-ink-secondary">{t().git.github.listHead}</Text>
                    <View class="flex-row items-center gap-[4px]">
                      <View
                        role="button"
                        testID="git-gh-kind-prs"
                        onPress={() => listKind.set("prs")}
                        class={`cursor-pointer select-none px-[10px] rounded-(--radius-xs) items-center justify-center ${
                          props.narrow ? "h-[28px]" : "h-[20px]"
                        } ${listKind() === "prs" ? "bg-accent-tint" : "hover:bg-row-hover"}`}
                      >
                        <Text class={`${props.narrow ? "text-[12px]" : "text-[11px]"} font-medium ${listKind() === "prs" ? "text-brand" : "text-ink-muted"}`}>
                          {t().git.github.kindPrs}
                        </Text>
                      </View>
                      <View
                        role="button"
                        testID="git-gh-kind-issues"
                        onPress={() => listKind.set("issues")}
                        class={`cursor-pointer select-none px-[10px] rounded-(--radius-xs) items-center justify-center ${
                          props.narrow ? "h-[28px]" : "h-[20px]"
                        } ${listKind() === "issues" ? "bg-accent-tint" : "hover:bg-row-hover"}`}
                      >
                        <Text class={`${props.narrow ? "text-[12px]" : "text-[11px]"} font-medium ${listKind() === "issues" ? "text-brand" : "text-ink-muted"}`}>
                          {t().git.github.kindIssues}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View class="flex-row flex-wrap gap-[4px] px-[2px]">
                    <Each of={[...FILTERS]} key={(f) => f}>
                      {(f) => (
                        <View
                          role="button"
                          testID={`git-gh-filter-${f()}`}
                          onPress={() => filter.set(f())}
                          class={`cursor-pointer select-none px-[8px] rounded-(--radius-xs) items-center justify-center ${
                            props.narrow ? "h-[28px]" : "h-[20px]"
                          } ${filter() === f() ? "bg-accent-tint" : "hover:bg-row-hover"}`}
                        >
                          <Text class={`${props.narrow ? "text-[12px]" : "text-[11px]"} ${filter() === f() ? "text-brand font-medium" : "text-ink-muted"}`}>
                            {filterLabel(f())}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>

                  <Input
                    testID="git-gh-search"
                    autoCorrect={false}
                    value={search()}
                    placeholder={t().git.github.searchPlaceholder}
                    accessibilityLabel={t().git.github.searchPlaceholder}
                    onChange={(e) => search.set(e.value)}
                    onSubmit={() => submittedSearch.set(search().trim())}
                    class={`px-[10px] rounded-(--radius-sm) border border-line bg-input-bg text-ink ${
                      props.narrow ? "h-[36px] text-[13px]" : "h-[26px] text-[12px]"
                    }`}
                  />

                  <If when={listLoading()}>
                    <Text class="text-[11px] text-ink-muted px-[4px] py-[4px]">{t().git.loading}</Text>
                  </If>

                  <If when={!listLoading() && listKind() === "prs"}>
                    <If
                      when={prs().length > 0}
                      else={<Text class="text-[11px] text-ink-muted px-[4px] py-[4px]">{t().git.github.emptyList}</Text>}
                    >
                      <Each of={prs().slice()} key={(p) => `list-pr-${p.number}`}>
                        {(p) => prRow(p())}
                      </Each>
                    </If>
                  </If>

                  <If when={!listLoading() && listKind() === "issues"}>
                    <If
                      when={issues().length > 0}
                      else={<Text class="text-[11px] text-ink-muted px-[4px] py-[4px]">{t().git.github.emptyList}</Text>}
                    >
                      <Each of={issues().slice()} key={(i) => `list-is-${i.number}`}>
                        {(i) => issueRow(i())}
                      </Each>
                    </If>
                  </If>
                </View>
              </Scroll>
            </View>
          </If>

          <If when={!props.narrow || narrowDetail()}>
            <GitHubDetail
              item={selected()}
              loading={detailLoading()}
              failed={detailFailed()}
              host={props.host}
              narrow={props.narrow}
              loadImage={loadImage}
              onQuote={quoteToComposer}
              onBack={props.narrow ? () => narrowDetail.set(false) : undefined}
            />
          </If>
        </View>
      </If>
    </View>
  );
}
