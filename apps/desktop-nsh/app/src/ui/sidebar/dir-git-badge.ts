/**
 * Formats a project directory's `GitRepoSummary` into the compact inline status badge shown on the
 * right side of a sidebar project directory row (e.g. `main ⇡6 *1`).
 */
import type { GitOperationKind, GitPaneView, GitRepoSummary } from "@real-bot/protocol";

export type DirGitBadgeLabels = {
  detachedHead: string;
  reposCount: (n: number) => string;
  ahead: (n: number) => string;
  behind: (n: number) => string;
  dirtyBadge: (n: number) => string;
  clean: string;
  openGit: string;
  openWorktrees: string;
  operation: Record<GitOperationKind, string>;
};

/**
 * Semantic state of the repository head / dirty indicator, mapped onto Deskfolk's sidebar palette:
 * - `"normal"`: quiet muted branch, brand-teal dirty count (`*N`), green ahead (`⇡N`), amber behind (`⇣N`).
 * - `"warn"`: active merge/rebase/cherry-pick/revert operation without conflicts.
 * - `"danger"`: unresolved merge conflicts.
 */
export type DirGitBadgeState = "normal" | "warn" | "danger";

export type DirGitBadgeModel = {
  multiParent: boolean;
  /** Branch name, short detached SHA, or multi-repo count label. */
  branch: string;
  /** Ahead indicator (`⇡N`), or null when 0. */
  ahead: string | null;
  /** Behind indicator (`⇣N`), or null when 0. */
  behind: string | null;
  /** Dirty working-tree count (`*N`), or null when clean. */
  dirty: string | null;
  state: DirGitBadgeState;
  tooltip: string;
  ariaLabel: string;
  target: GitPaneView | "picker";
};

export function formatDirGitBadge(
  summary: GitRepoSummary | null | undefined,
  labels: DirGitBadgeLabels,
): DirGitBadgeModel | null {
  if (!summary || !summary.is_repo) return null;

  if (summary.default_worktree === null && summary.repos.length > 1) {
    const count = labels.reposCount(summary.repos.length);
    return {
      multiParent: true,
      branch: count,
      ahead: null,
      behind: null,
      dirty: null,
      state: "normal",
      tooltip: `${count}\n${labels.openWorktrees}`,
      ariaLabel: `${count} · ${labels.openWorktrees}`,
      target: "picker",
    };
  }

  const branch =
    summary.branch ??
    (summary.detached ? (summary.head_oid ? summary.head_oid.slice(0, 7) : labels.detachedHead) : "");
  if (!branch) return null;

  const ahead = summary.ahead > 0 ? `⇡${summary.ahead}` : null;
  const behind = summary.behind > 0 ? `⇣${summary.behind}` : null;
  const dirty = summary.dirty_count > 0 ? `*${summary.dirty_count}` : null;
  const state: DirGitBadgeState =
    summary.conflicted_count > 0 ? "danger" : summary.operation ? "warn" : "normal";

  const headDesc =
    summary.branch ??
    (summary.detached && summary.head_oid
      ? `${labels.detachedHead} (${summary.head_oid.slice(0, 7)})`
      : labels.detachedHead);
  const parts: string[] = [headDesc];
  if (summary.ahead > 0) parts.push(labels.ahead(summary.ahead));
  if (summary.behind > 0) parts.push(labels.behind(summary.behind));
  parts.push(summary.dirty_count > 0 ? labels.dirtyBadge(summary.dirty_count) : labels.clean);
  if (summary.operation) parts.push(labels.operation[summary.operation]);
  const summaryText = parts.join(" · ");

  return {
    multiParent: false,
    branch,
    ahead,
    behind,
    dirty,
    state,
    tooltip: `${summaryText}\n${labels.openGit}`,
    ariaLabel: `${summaryText} · ${labels.openGit}`,
    target: "changes",
  };
}

export function sameDirGitBadge(a: DirGitBadgeModel | null, b: DirGitBadgeModel | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.multiParent === b.multiParent &&
    a.branch === b.branch &&
    a.ahead === b.ahead &&
    a.behind === b.behind &&
    a.dirty === b.dirty &&
    a.state === b.state &&
    a.tooltip === b.tooltip &&
    a.ariaLabel === b.ariaLabel &&
    a.target === b.target
  );
}
