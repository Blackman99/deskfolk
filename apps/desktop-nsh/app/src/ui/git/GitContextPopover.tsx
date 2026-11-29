/**
 * Unified Repo -> Worktree switcher popover (ADR 0118), drawn as a tree when the project holds
 * more than one repository: each repo is a node that folds (chevron, worktree count while folded) and
 * its worktrees hang under it on guide lines. A lone repo shows its worktrees without a root row.
 * Folding is kept while the pane lives; the repo being viewed opens again each time the picker does.
 * Desktop renders an anchored `Overlay` with internal `Scroll`; phones render a `BottomSheet`
 * using the sheet's own scroll container (no nested double-scroll).
 * On local connections, dirty/ahead/behind badges lazy-load per row with `AbortSignal` and bounded
 * concurrency (2); on remote serial links, zero extra requests are fanned out and rows show
 * current worktree counts plus snapshot-derived session/live status.
 */
import type {
  GitProjectTreeResponse,
  GitRepoSummary,
  GitTreeRepo,
  GitTreeWorktree,
  SessionSummary,
} from "@real-bot/protocol";
import { cleanup, computed, effect, keymap, Overlay, Scroll, signal, Text, untracked, View, type JSX, type ViewRef } from "nsh";
import { newProjectIn } from "../../m/sidebar/project-actions.ts";
import { dirDisplay, isLiveRun, projectAgentOf } from "../../m/sidebar/project-groups.ts";
import { copy, runtime } from "../../runtime";
import { BottomSheet } from "../BottomSheet";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { narrowWindow } from "../Modal";
import { AgentLogo } from "../settings/AgentLogo";
import { MENU_SURFACE, shadow } from "../styles";
import { tip } from "../tip";
import type { GitHost } from "./git-levels";

type LazyStatus = {
  dirty: number;
  ahead: number;
  behind: number;
  at: number;
};

const LAZY_TTL_MS = 15_000;
const LAZY_MAX_ROWS = 16;
const LAZY_CONCURRENCY = 2;

/**
 * Tree geometry, in points from the left of a repo block. `guide` is the middle of the repo row's
 * chevron (row padding + half the icon), where the 1pt guide line is centred; a worktree row starts
 * at `indent`; `elbowY` is the middle of a worktree row's first line (wrapper `pt-[4px]` + border +
 * the row's top padding + half the branch line).
 */
const TREE_DESKTOP = { guide: 14, indent: 24, elbowY: 20 } as const;
const TREE_SHEET = { guide: 18, indent: 28, elbowY: 25 } as const;

export function GitContextPopover(props: {
  open: boolean;
  anchor: ViewRef | null;
  host?: GitHost;
  narrow?: boolean;
  isRemote?: boolean;
  sessionId: string;
  tree: GitProjectTreeResponse | null;
  currentSummary?: GitRepoSummary | null;
  selectedRepoId: string | null;
  selectedWorktreePath: string | null;
  onClose: () => void;
  onSelect: (repoId: string, worktreePath: string) => void;
  onOpenFolder: (dirPath: string) => void;
}) {
  const t = () => copy();
  const statuses = signal<Record<string, LazyStatus>>({});
  const sessionsById = computed(() => new Map(runtime.snapshot.sessions.map((s) => [s.id, s] as const)));
  const useSheet = () => narrowWindow() || (props.host === "page" && props.narrow === true);
  /** Repo ids folded in the tree; replaced whole on each change. */
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const toggleRepo = (id: string) => {
    const next = new Set(collapsed());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    collapsed.set(next);
  };

  // Each opening shows the worktree being viewed: its repo unfolds if it was folded.
  effect(() => {
    if (!props.open) return;
    const id = props.selectedRepoId;
    untracked(() => {
      const cur = collapsed();
      if (!id || !cur.has(id)) return;
      const next = new Set(cur);
      next.delete(id);
      collapsed.set(next);
    });
  });

  // Escape closes desktop overlay cleanly.
  effect(() => {
    if (!props.open || useSheet()) return;
    const off = keymap.bind("escape", () => props.onClose(), { when: "always" });
    return () => off();
  });

  // Lazily fetch dirty/ahead/behind on LOCAL links only; remote links are serial and skip fan-out.
  let fetchGen = 0;
  effect(() => {
    const isOpen = props.open;
    const tree = props.tree;
    const sid = props.sessionId;
    const remote = props.isRemote === true;
    if (!isOpen || !tree || remote) return;
    const api = runtime.client;
    if (!api) return;
    const gen = ++fetchGen;
    const ac = new AbortController();
    cleanup(() => ac.abort());

    untracked(() => {
      const now = Date.now();
      const cache = statuses();
      const queue: Array<{ repoId: string; wtPath: string }> = [];
      for (const repo of tree.repos) {
        for (const wt of repo.worktrees) {
          if (wt.prunable) continue;
          const prev = cache[wt.path];
          if (prev && now - prev.at < LAZY_TTL_MS) continue;
          queue.push({ repoId: repo.id, wtPath: wt.path });
          if (queue.length >= LAZY_MAX_ROWS) break;
        }
        if (queue.length >= LAZY_MAX_ROWS) break;
      }
      if (queue.length === 0) return;

      let cursor = 0;
      const worker = async () => {
        while (cursor < queue.length && gen === fetchGen && !ac.signal.aborted) {
          const item = queue[cursor++]!;
          try {
            const sum = await api.gitSummary(sid, { repo: item.repoId, worktree: item.wtPath, quick: true }, ac.signal);
            if (gen !== fetchGen || ac.signal.aborted) return;
            statuses.set({
              ...statuses(),
              [item.wtPath]: {
                dirty: sum.dirty_count,
                ahead: sum.ahead,
                behind: sum.behind,
                at: Date.now(),
              },
            });
          } catch {
            // Ignore aborted or transient status failures on individual rows.
          }
        }
      };

      for (let i = 0; i < Math.min(LAZY_CONCURRENCY, queue.length); i += 1) {
        void worker();
      }
    });
  });

  const startSessionIn = (wtPath: string) => {
    const cur = sessionsById().get(props.sessionId);
    const agent = cur ? projectAgentOf(cur) : "claude_code";
    props.onClose();
    void newProjectIn(runtime, wtPath, agent);
  };

  const renderWorktreeRow = (repo: GitTreeRepo, wt: GitTreeWorktree, sheet: boolean) => {
    const selected = () => props.selectedWorktreePath === wt.path;
    const branchLabel = wt.branch ?? (wt.head_oid ? wt.head_oid.slice(0, 7) : t().git.detachedHead);
    const pathLabel = wt.rel_path === "." ? dirDisplay(wt.path) : wt.rel_path;
    const st = () => {
      if (selected() && props.currentSummary?.is_repo) {
        return {
          dirty: props.currentSummary.dirty_count,
          ahead: props.currentSummary.ahead,
          behind: props.currentSummary.behind,
        };
      }
      return statuses()[wt.path] ?? null;
    };
    const sessions = (): SessionSummary[] =>
      wt.session_ids
        .map((id) => sessionsById().get(id))
        .filter((s): s is SessionSummary => Boolean(s));
    const anyLive = () => sessions().some((s) => isLiveRun(runtime.snapshot.agentRuns[s.id]));

    return (
      <View
        testID={`git-ctx-wt-${wt.branch ?? wt.head_oid ?? wt.path}`}
        class={`rounded-(--radius-sm) gap-[5px] ${sheet ? "px-[10px] py-[10px]" : "px-[8px] py-[7px]"} ${
          selected() ? "bg-accent-tint/70 border border-accent-border" : "border border-transparent hover:bg-row-hover"
        }`}
      >
        <View class={`flex-row items-center gap-[6px] min-w-0 ${sheet ? "min-h-[36px]" : ""}`}>
          <View
            role="menuitem"
            disabled={wt.prunable}
            onPress={() => {
              if (wt.prunable) return;
              props.onSelect(repo.id, wt.path);
              props.onClose();
            }}
            class="cursor-pointer select-none disabled:cursor-default flex-1 min-w-0 gap-[3px]"
          >
            <View class="flex-row items-center gap-[5px] min-w-0">
              <Icon
                name={selected() ? "check" : "git-branch"}
                size={sheet ? 16 : 12}
                class={`shrink-0 ${selected() ? "tint-brand" : "tint-ink-muted"}`}
              />
              <Text
                class={`font-mono shrink min-w-0 line-clamp-1 ${sheet ? "text-[14px]" : "text-[12px]"} ${
                  selected() ? "font-semibold text-brand" : wt.prunable ? "text-ink-muted" : "font-medium text-ink"
                }`}
              >
                {branchLabel}
              </Text>
              <If when={wt.is_main}>
                <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-chip items-center justify-center shrink-0">
                  <Text class="text-[10px] font-medium text-ink-secondary">{t().git.worktrees.mainBadge}</Text>
                </View>
              </If>
              <If when={wt.is_project_dir}>
                <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-accent-tint items-center justify-center shrink-0">
                  <Text class="text-[10px] font-semibold text-brand">{t().git.projectDirBadge}</Text>
                </View>
              </If>
              <If when={wt.locked}>
                <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-warn-bg items-center justify-center shrink-0">
                  <Text class="text-[10px] font-medium text-warn-text">{t().git.worktrees.lockedBadge}</Text>
                </View>
              </If>
              <If when={wt.prunable}>
                <View class="px-[5px] h-[16px] rounded-(--radius-xs) bg-danger-bg items-center justify-center shrink-0">
                  <Text class="text-[10px] font-medium text-danger-text">{t().git.worktrees.prunableBadge}</Text>
                </View>
              </If>
            </View>
            <View tooltip={tip(wt.path)} class={`min-w-0 ${sheet ? "pl-[21px]" : "pl-[17px]"}`}>
              <Text class={`font-mono text-ink-muted line-clamp-1 ${sheet ? "text-[12px]" : "text-[10.5px]"}`}>{pathLabel}</Text>
            </View>
          </View>

          {/* Status column: fixed width on desktop overlay so lazy counts never shift geometry */}
          <View class={`${sheet ? "min-w-[60px]" : "w-[74px]"} flex-row items-center justify-end gap-[4px] shrink-0`}>
            <If
              when={st()}
              else={
                <If when={props.isRemote && (anyLive() || sessions().length > 0)}>
                  <Text class={`text-[11px] font-medium ${anyLive() ? "text-brand" : "text-ink-muted"}`}>
                    {anyLive() ? t().git.worktrees.liveRunning : t().git.sessionsCount(sessions().length)}
                  </Text>
                </If>
              }
            >
              {(s) => (
                <>
                  <If when={s().dirty > 0}>
                    <Text class="text-[11px] font-semibold text-brand">{t().git.dirtyBadge(s().dirty)}</Text>
                  </If>
                  <If when={s().ahead > 0}>
                    <Text class="font-mono text-[11px] text-ok-text">{`↑${s().ahead}`}</Text>
                  </If>
                  <If when={s().behind > 0}>
                    <Text class="font-mono text-[11px] text-warn-text">{`↓${s().behind}`}</Text>
                  </If>
                </>
              )}
            </If>
          </View>

          {/* Desktop-only row-end quick actions; on phones, actions live in the header `⋯` sheet */}
          <If when={!sheet}>
            <View class="flex-row items-center gap-[1px] shrink-0">
              <IconButton
                icon="plus"
                size="xs"
                label={t().git.worktrees.newSession}
                disabled={wt.prunable}
                onPress={() => startSessionIn(wt.path)}
              />
              <IconButton
                icon="terminal"
                size="xs"
                label={t().git.worktrees.openTerminal}
                disabled={wt.prunable}
                onPress={() => {
                  props.onClose();
                  void runtime.openTerminalAt(wt.path);
                }}
              />
              <IconButton
                icon="folder"
                size="xs"
                label={t().git.worktrees.openDir}
                disabled={wt.prunable}
                onPress={() => {
                  props.onClose();
                  props.onOpenFolder(wt.path);
                }}
              />
            </View>
          </If>
        </View>

        {/* Linked project sessions: full-width 44px rows on mobile sheet, compact chips on desktop */}
        <If when={sessions().length > 0}>
          <View class={sheet ? "gap-[4px] pl-[21px] pt-[2px]" : "flex-row flex-wrap gap-[4px] pl-[17px]"}>
            <Each of={sessions()} key={(s) => s.id}>
              {(s) => {
                const live = () => isLiveRun(runtime.snapshot.agentRuns[s().id]);
                return (
                  <View
                    role="button"
                    testID={`git-ctx-session-${s().id}`}
                    tooltip={tip(s().name || t().project.untitled)}
                    onPress={() => {
                      props.onClose();
                      void runtime.openChat(s().id);
                    }}
                    class={`cursor-pointer select-none flex-row items-center border border-line bg-pane hover:border-accent-border active:bg-row-hover ${
                      sheet
                        ? "gap-[8px] px-[10px] min-h-[44px] rounded-(--radius-control-sm)"
                        : "gap-[4px] px-[6px] h-[21px] rounded-(--radius-control-xs)"
                    }`}
                  >
                    <AgentLogo runner={projectAgentOf(s())} size={sheet ? 18 : 12} />
                    <Text class={`${sheet ? "text-[13px] flex-1" : "text-[11px] max-w-[140px]"} text-ink shrink min-w-0 line-clamp-1`}>
                      {s().name || t().project.untitled}
                    </Text>
                    <If when={live()}>
                      <View class="w-[6px] h-[6px] rounded-full bg-brand shrink-0" />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    );
  };

  /**
   * One worktree under its repo node (`inTree`): the row, indented, with the guide line coming down
   * from the repo's chevron and an elbow into the row; the last child's line stops at its elbow.
   * Outside a tree the row stands as before, 4pt below the one above.
   */
  const treeBranch = (sheet: boolean, inTree: () => boolean, last: () => boolean, row: JSX.Element) => {
    const g = sheet ? TREE_SHEET : TREE_DESKTOP;
    return (
      <View class="relative" style={inTree() ? { paddingTop: 4, paddingLeft: g.indent } : undefined}>
        <If when={inTree()}>
          <View
            accessible={false}
            class="absolute bg-line"
            style={
              last()
                ? { left: g.guide - 0.5, top: 0, width: 1, height: g.elbowY + 1 }
                : { left: g.guide - 0.5, top: 0, bottom: 0, width: 1 }
            }
          />
          <View
            accessible={false}
            class="absolute bg-line"
            style={{ left: g.guide - 0.5, top: g.elbowY, width: g.indent - g.guide - 1.5, height: 1 }}
          />
        </If>
        {row}
      </View>
    );
  };

  const listContent = (sheet: boolean) => {
    const repos = () => props.tree?.repos ?? [];
    const multiRepo = () => repos().length > 1;
    return (
      <View class={sheet ? "gap-[8px]" : "p-[6px] gap-[8px]"}>
        <If when={repos().length === 0}>
          <View class="py-4 px-3 items-center">
            <Text class="text-[12px] text-ink-muted">{t().git.worktrees.empty}</Text>
          </View>
        </If>
        <Each of={repos()} key={(r) => r.id}>
          {(repo) => {
            const asTree = () => multiRepo() || Boolean(repo().error);
            const hasRows = () => repo().worktrees.length > 0;
            const open = () => !collapsed().has(repo().id);
            const isLast = (wt: GitTreeWorktree) => repo().worktrees.at(-1)?.path === wt.path;
            return (
              <View testID={`git-ctx-repo-${repo().id}`} class={asTree() ? "" : "gap-[4px]"}>
                <If when={asTree()}>
                  <View
                    role="button"
                    testID={`git-ctx-repo-toggle-${repo().id}`}
                    accessibilityLabel={repo().name}
                    accessibilityState={{ expanded: open() }}
                    disabled={!hasRows()}
                    onPress={() => toggleRepo(repo().id)}
                    class={`cursor-pointer select-none disabled:cursor-default flex-row items-center rounded-(--radius-sm) hover:bg-row-hover active:bg-row-hover ${
                      sheet ? "min-h-[40px] px-[10px] gap-[6px]" : "px-[8px] py-[4px] gap-[4px]"
                    }`}
                  >
                    <View
                      accessible={false}
                      class="shrink-0"
                      style={{ transform: open() ? "rotate(90deg)" : "none", opacity: hasRows() ? 1 : 0 }}
                    >
                      <Icon name="chevron-right" size={sheet ? 16 : 12} class="tint-ink-muted" />
                    </View>
                    <Icon name="folder" size={sheet ? 16 : 12} class="tint-ink-muted shrink-0" />
                    <Text
                      class={`${sheet ? "text-[13.5px]" : "text-[11.5px]"} font-semibold text-ink-secondary line-clamp-1 shrink min-w-0`}
                    >
                      {repo().name}
                    </Text>
                    <If when={repo().id !== "." && repo().id !== repo().name}>
                      <Text class="font-mono text-[10px] text-ink-muted line-clamp-1 shrink min-w-0">{repo().id}</Text>
                    </If>
                    <If when={!open() && hasRows()}>
                      <Text class="ml-auto pl-[6px] font-mono text-[10.5px] text-ink-muted shrink-0">
                        {String(repo().worktrees.length)}
                      </Text>
                    </If>
                  </View>
                </If>
                <If when={repo().error}>
                  <Text
                    class="text-[11px] text-danger-text pr-[8px] py-[2px]"
                    style={{ paddingLeft: asTree() ? (sheet ? TREE_SHEET : TREE_DESKTOP).indent : 8 }}
                  >
                    {repo().error}
                  </Text>
                </If>
                <If when={!asTree() || open()}>
                  <Each of={repo().worktrees} key={(wt) => wt.path}>
                    {(wt) => treeBranch(sheet, asTree, () => isLast(wt()), renderWorktreeRow(repo(), wt(), sheet))}
                  </Each>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    );
  };

  return (
    <If when={props.open}>
      <If
        when={useSheet()}
        else={
          <Overlay
            anchor={props.anchor}
            placement="bottom"
            align="start"
            offset={4}
            margin={8}
            onPressOutside={() => props.onClose()}
            onCancel={() => props.onClose()}
          >
            <View
              role="menu"
              testID="git-context-popover"
              accessibilityLabel={t().git.pickerTitle}
              class={`w-[440px] max-w-[92vw] ${MENU_SURFACE}`}
              style={{ boxShadow: shadow("menu") }}
            >
              <Scroll class="max-h-[420px]">{listContent(false)}</Scroll>
            </View>
          </Overlay>
        }
      >
        {/* BottomSheet already provides its own Scroll container; render plain list inside to avoid double scroll. */}
        <BottomSheet title={t().git.pickerTitle} closeLabel={t().common.close} onClose={() => props.onClose()}>
          <View role="menu" testID="git-context-popover" accessibilityLabel={t().git.pickerTitle}>
            {listContent(true)}
          </View>
        </BottomSheet>
      </If>
    </If>
  );
}
