/**
 * Standalone story for `GitContextPopover`, the Git pane's repo/worktree picker: two repositories
 * drawn as a tree (`params.single` gives one repository, which has no root row; `params.narrow`
 * the phone's sheet). Status counts come from a stubbed `gitSummary`; Open and Close buttons
 * reopen the picker, and the last pick is written under them.
 */
import type { GitProjectTreeResponse, GitRepoSummary, GitTreeRepo, GitTreeWorktree } from "@real-bot/protocol";
import { cleanup, effect, host, signal, Text, untracked, View, type ViewRef } from "nsh";
import { runtime } from "../src/runtime";
import { GitContextPopover } from "../src/ui/git/GitContextPopover";

const ROOT = "/tmp/deskfolk-story-project";

const worktree = (rel: string, branch: string, isMain = false): GitTreeWorktree => ({
  path: `${ROOT}/${rel}`,
  rel_path: rel,
  branch,
  head_oid: "1234567890abcdef1234567890abcdef12345678",
  detached: false,
  is_main: isMain,
  is_project_dir: false,
  locked: false,
  locked_reason: null,
  prunable: false,
  session_ids: [],
});

const repo = (id: string, worktrees: GitTreeWorktree[]): GitTreeRepo => ({
  id,
  name: id,
  repo_root: `${ROOT}/${id}`,
  common_root: `${ROOT}/${id}/.git`,
  error: null,
  worktrees,
});

const REPOS = [
  repo("hl-social", [worktree("hl-social", "feat/nav-progress", true), worktree(".wt/hls-dart", "feat/dart-integration")]),
  repo("steez", [
    worktree("steez", "feat/highlight-tags", true),
    worktree(".wt/steez-alltags", "feat/all-chain-labels"),
    worktree(".wt/steez-am", "feat/adverse-media"),
  ]),
];

/** dirty / ahead / behind per worktree path, for the stubbed `gitSummary`. */
const STATUS: Record<string, [number, number, number]> = {
  [`${ROOT}/steez`]: [5, 0, 0],
  [`${ROOT}/.wt/steez-am`]: [0, 15, 218],
};

const SUMMARY: GitRepoSummary = {
  is_repo: true,
  git_available: true,
  git_error: null,
  repo_id: "hl-social",
  repo_root: `${ROOT}/hl-social`,
  common_root: `${ROOT}/hl-social/.git`,
  worktree_root: `${ROOT}/hl-social`,
  project_boundary: ROOT,
  default_worktree: `${ROOT}/hl-social`,
  relative_prefix: "",
  repos: [],
  branch: "feat/nav-progress",
  head_oid: "1234567890abcdef1234567890abcdef12345678",
  detached: false,
  upstream: "origin/feat/nav-progress",
  ahead: 0,
  behind: 0,
  staged_count: 0,
  unstaged_count: 0,
  untracked_count: 0,
  conflicted_count: 0,
  dirty_count: 0,
  operation: null,
  other_dirty_worktrees: 0,
  signature: "story-git-picker",
  checked_at: "2026-11-29T12:00:00.000Z",
};

export default function GitPickerStory() {
  const params = host.params as { single?: boolean; narrow?: boolean };
  const repos = params.single === true ? REPOS.slice(0, 1) : REPOS;
  const tree: GitProjectTreeResponse = {
    git_available: true,
    git_error: null,
    project_boundary: ROOT,
    default_repo_id: "hl-social",
    default_worktree: `${ROOT}/hl-social`,
    repos,
    checked_at: SUMMARY.checked_at,
  };
  const ready = signal(false);
  const open = signal(true);
  const last = signal("");
  const anchor = signal<ViewRef | null>(null);

  effect(() => {
    void runtime.connection;
    const client = runtime.client;
    if (!client) return;
    const orig = client.gitSummary.bind(client);
    client.gitSummary = async (_sid, opts): Promise<GitRepoSummary> => {
      const [dirty, ahead, behind] = STATUS[opts?.worktree ?? ""] ?? [0, 0, 0];
      return { ...SUMMARY, dirty_count: dirty, ahead, behind };
    };
    untracked(() => ready.set(true));
    cleanup(() => {
      client.gitSummary = orig;
    });
  });

  const button = (id: string, label: string, onPress: () => void) => (
    <View
      role="button"
      testID={id}
      onPress={onPress}
      class="cursor-pointer select-none h-[28px] px-[10px] rounded-(--radius-sm) border border-line items-center justify-center hover:bg-row-hover"
    >
      <Text class="text-[12px] text-ink">{label}</Text>
    </View>
  );

  return (
    <View class="flex-1 bg-pane p-[16px] gap-[10px]">
      <View class="flex-row items-center gap-[8px]">
        <View
          ref={(r: ViewRef) => anchor.set(r)}
          class="w-[300px] h-[30px] rounded-(--radius-sm) border border-line px-[10px] justify-center"
        >
          <Text class="text-[12px] text-ink">hl-social › feat/nav-progress</Text>
        </View>
        {button("git-picker-open", "Open", () => open.set(true))}
        {button("git-picker-close", "Close", () => open.set(false))}
        <Text testID="git-picker-last" class="text-[11px] text-ink-muted">
          {last()}
        </Text>
      </View>
      <If when={ready()}>
        <GitContextPopover
          open={open()}
          anchor={anchor()}
          host={params.narrow === true ? "page" : "pane"}
          narrow={params.narrow === true}
          isRemote={false}
          sessionId="story-git-picker"
          tree={tree}
          currentSummary={SUMMARY}
          selectedRepoId="hl-social"
          selectedWorktreePath={`${ROOT}/hl-social`}
          onClose={() => open.set(false)}
          onSelect={(repoId, path) => last.set(`picked ${repoId} ${path.slice(ROOT.length + 1)}`)}
          onOpenFolder={() => {}}
        />
      </If>
    </View>
  );
}
