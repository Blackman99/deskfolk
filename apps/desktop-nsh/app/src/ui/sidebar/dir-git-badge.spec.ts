import { expect, test } from "bun:test";
import type { GitRepoSummary } from "@real-bot/protocol";
import { en, zh } from "../../m/copy/git.ts";
import { formatDirGitBadge, sameDirGitBadge } from "./dir-git-badge.ts";

function makeSummary(overrides: Partial<GitRepoSummary> = {}): GitRepoSummary {
  return {
    is_repo: true,
    git_available: true,
    git_error: null,
    repo_id: ".",
    repo_root: "/work/repo",
    common_root: "/work/repo/.git",
    worktree_root: "/work/repo",
    project_boundary: "/work/repo",
    default_worktree: "/work/repo",
    relative_prefix: "",
    repos: [{ id: ".", path: "/work/repo", name: "repo" }],
    branch: "main",
    head_oid: "abc1234567890",
    detached: false,
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    staged_count: 0,
    unstaged_count: 0,
    untracked_count: 0,
    conflicted_count: 0,
    dirty_count: 0,
    operation: null,
    other_dirty_worktrees: 0,
    signature: "sig-1",
    checked_at: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

test("returns null when summary is missing or directory is not a git repo", () => {
  expect(formatDirGitBadge(null, zh)).toBeNull();
  expect(formatDirGitBadge(undefined, zh)).toBeNull();
  expect(formatDirGitBadge(makeSummary({ is_repo: false }), zh)).toBeNull();
  expect(formatDirGitBadge(makeSummary({ branch: null, detached: false }), zh)).toBeNull();
});

test("formats branch with ahead, behind, and dirty counts", () => {
  const badge = formatDirGitBadge(
    makeSummary({ branch: "main", ahead: 6, behind: 0, dirty_count: 1 }),
    zh,
  );
  expect(badge).toEqual({
    multiParent: false,
    branch: "main",
    ahead: "⇡6",
    behind: null,
    staged: null,
    dirty: "*1",
    state: "normal",
    tooltip: "main · 领先 6 · 1 处改动\n查看 Git 改动",
    ariaLabel: "main · 领先 6 · 1 处改动 · 查看 Git 改动",
    target: "changes",
  });

  const both = formatDirGitBadge(
    makeSummary({ branch: "feat/ui", ahead: 2, behind: 3, dirty_count: 4 }),
    en,
  );
  expect(both?.branch).toBe("feat/ui");
  expect(both?.ahead).toBe("⇡2");
  expect(both?.behind).toBe("⇣3");
  expect(both?.staged).toBeNull();
  expect(both?.dirty).toBe("*4");
  expect(both?.tooltip).toBe("feat/ui · 2 ahead · 3 behind · 4 changes\nOpen Git view");
});

test("formats staged-only, staged+unstaged, and partially staged (MM) changes", () => {
  const stagedOnly = formatDirGitBadge(
    makeSummary({ branch: "main", staged_count: 2, unstaged_count: 0, untracked_count: 0, dirty_count: 2 }),
    zh,
  );
  expect(stagedOnly).toEqual({
    multiParent: false,
    branch: "main",
    ahead: null,
    behind: null,
    staged: "+2",
    dirty: null,
    state: "normal",
    tooltip: "main · 已暂存 2\n查看 Git 改动",
    ariaLabel: "main · 已暂存 2 · 查看 Git 改动",
    target: "changes",
  });

  const mixed = formatDirGitBadge(
    makeSummary({
      branch: "feat/ui",
      ahead: 1,
      staged_count: 2,
      unstaged_count: 1,
      untracked_count: 2,
      dirty_count: 5,
    }),
    en,
  );
  expect(mixed?.ahead).toBe("⇡1");
  expect(mixed?.staged).toBe("+2");
  expect(mixed?.dirty).toBe("*3");
  expect(mixed?.tooltip).toBe("feat/ui · 1 ahead · 2 staged · 3 unstaged\nOpen Git view");

  // Single file with both staged and unstaged changes (MM): dirty_count=1, staged_count=1, unstaged_count=1.
  const bothAreas = formatDirGitBadge(
    makeSummary({ branch: "main", staged_count: 1, unstaged_count: 1, dirty_count: 1 }),
    zh,
  );
  expect(bothAreas?.staged).toBe("+1");
  expect(bothAreas?.dirty).toBe("*1");
  expect(bothAreas?.tooltip).toBe("main · 已暂存 1 · 未暂存 1\n查看 Git 改动");
});

test("formats clean repo with branch only", () => {
  const badge = formatDirGitBadge(makeSummary({ branch: "main", ahead: 0, behind: 0, dirty_count: 0 }), zh);
  expect(badge?.branch).toBe("main");
  expect(badge?.ahead).toBeNull();
  expect(badge?.behind).toBeNull();
  expect(badge?.staged).toBeNull();
  expect(badge?.dirty).toBeNull();
  expect(badge?.state).toBe("normal");
  expect(badge?.tooltip).toBe("main · 工作树干净\n查看 Git 改动");
});

test("flags conflicts with danger state and active git operations with warn state", () => {
  const conflict = formatDirGitBadge(
    makeSummary({
      branch: null,
      detached: true,
      head_oid: "9f8e7d6c5b4a",
      dirty_count: 2,
      conflicted_count: 1,
      operation: "rebase",
    }),
    zh,
  );
  expect(conflict?.branch).toBe("9f8e7d6");
  expect(conflict?.dirty).toBe("*2");
  expect(conflict?.state).toBe("danger");
  expect(conflict?.tooltip).toContain("游离 HEAD (9f8e7d6)");
  expect(conflict?.tooltip).toContain("正在变基");

  const rebasing = formatDirGitBadge(
    makeSummary({ branch: "main", dirty_count: 1, conflicted_count: 0, operation: "merge" }),
    zh,
  );
  expect(rebasing?.state).toBe("warn");
});

test("formats multi-repo parent folder and targets picker", () => {
  const badge = formatDirGitBadge(
    makeSummary({
      default_worktree: null,
      branch: null,
      repos: [
        { id: "a", path: "/work/a", name: "a" },
        { id: "b", path: "/work/b", name: "b" },
      ],
    }),
    zh,
  );
  expect(badge).toEqual({
    multiParent: true,
    branch: "2 个仓库",
    ahead: null,
    behind: null,
    staged: null,
    dirty: null,
    state: "normal",
    tooltip: "2 个仓库\n切换仓库 / 工作树…",
    ariaLabel: "2 个仓库 · 切换仓库 / 工作树…",
    target: "picker",
  });
});

test("sameDirGitBadge compares structurally", () => {
  const a = formatDirGitBadge(makeSummary({ ahead: 6, dirty_count: 1 }), zh);
  const b = formatDirGitBadge(makeSummary({ ahead: 6, dirty_count: 1 }), zh);
  const c = formatDirGitBadge(makeSummary({ ahead: 6, dirty_count: 2 }), zh);
  const d = formatDirGitBadge(makeSummary({ ahead: 6, staged_count: 1, dirty_count: 1 }), zh);
  expect(sameDirGitBadge(a, b)).toBe(true);
  expect(sameDirGitBadge(a, c)).toBe(false);
  expect(sameDirGitBadge(a, d)).toBe(false);
  expect(sameDirGitBadge(a, null)).toBe(false);
  expect(sameDirGitBadge(null, null)).toBe(true);
});
