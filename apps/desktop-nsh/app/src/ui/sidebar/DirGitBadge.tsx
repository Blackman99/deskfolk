/**
 * Inline Git status badge (`main ⇡6 +2 *1`) shown on the right side of a sidebar project directory
 * row (and carried into its hover pill on desktop), plus shared content/tone primitives reused by
 * `PaneChatBar` so both locations stay visually in sync. Colors stay within Deskfolk's soft tonal
 * palette: quiet muted/secondary branch name, soft sage ahead (`⇡N`) and staged (`+N`), warm amber
 * behind (`⇣N`), brand-teal unstaged/untracked count (`*N`), and danger red on conflicts. Clicking
 * opens that project's Git view (or repo/worktree picker for multi-repo folders).
 */
import { computed, Text, View } from "nsh";
import type { GitPaneView } from "@real-bot/protocol";
import { projectGitStore } from "../../m/git/git-store.svelte";
import { copy } from "../../runtime";
import { SIDE_MUTED_TEXT } from "../glass";
import { tip } from "../tip";
import { formatDirGitBadge, sameDirGitBadge, type DirGitBadgeModel, type DirGitBadgeState } from "./dir-git-badge";

export function gitBadgeBranchInk(state: DirGitBadgeState, normal: string): string {
  if (state === "danger") return "text-danger-text";
  if (state === "warn") return "text-warn-text";
  return normal;
}

export function gitBadgeDirtyInk(state: DirGitBadgeState): string {
  if (state === "danger") return "text-danger-text";
  if (state === "warn") return "text-warn-text";
  return "text-brand";
}

export function gitBadgeIconInk(state: DirGitBadgeState): string {
  if (state === "danger") return "tint-danger-text";
  if (state === "warn") return "tint-warn-text";
  return "tint-ink-muted";
}

export function DirGitBadgeContent(props: {
  badge: DirGitBadgeModel;
  sizeClass: string;
  normalBranchClass: string;
  testIdPrefix: string;
}) {
  const b = () => props.badge;
  const branchFont = () => (b().multiParent ? "" : "font-mono");
  return (
    <>
      <Text
        testID={`${props.testIdPrefix}-branch`}
        class={`shrink min-w-0 line-clamp-1 ${branchFont()} ${props.sizeClass} font-medium ${gitBadgeBranchInk(b().state, props.normalBranchClass)}`}
      >
        {b().branch}
      </Text>
      <If when={b().ahead}>
        {(ahead) => (
          <Text testID={`${props.testIdPrefix}-ahead`} class={`shrink-0 font-mono ${props.sizeClass} font-medium text-av-4-text`}>
            {ahead()}
          </Text>
        )}
      </If>
      <If when={b().behind}>
        {(behind) => (
          <Text testID={`${props.testIdPrefix}-behind`} class={`shrink-0 font-mono ${props.sizeClass} font-medium text-av-2-text`}>
            {behind()}
          </Text>
        )}
      </If>
      <If when={b().staged}>
        {(staged) => (
          <Text testID={`${props.testIdPrefix}-staged`} class={`shrink-0 font-mono ${props.sizeClass} font-semibold text-av-4-text`}>
            {staged()}
          </Text>
        )}
      </If>
      <If when={b().dirty}>
        {(dirty) => (
          <Text testID={`${props.testIdPrefix}-dirty`} class={`shrink-0 font-mono ${props.sizeClass} font-semibold ${gitBadgeDirtyInk(b().state)}`}>
            {dirty()}
          </Text>
        )}
      </If>
    </>
  );
}

export function DirGitBadge(props: {
  dir: string;
  phone: boolean;
  /** Rendered inside the floating hover pill rather than inline on the resting row. */
  inPill?: boolean;
  onOpen: (target: GitPaneView | "picker") => void;
}) {
  const t = () => copy();
  const badge = computed(
    () => formatDirGitBadge(projectGitStore.get(props.dir)?.summary, t().git),
    { equals: sameDirGitBadge },
  );

  return (
    <If when={badge()}>
      {(b) => {
        const sizeClass = () => (props.phone ? "text-[12px] leading-[16px]" : "text-[11px] leading-[15px]");
        const boxClass = () =>
          props.inPill
            ? "shrink min-w-0 max-w-[160px] h-[22px] px-[6px] rounded-(--radius-control-sm) hover:bg-row-hover active:scale-[0.95]"
            : props.phone
              ? "shrink min-w-0 max-w-[46%] min-h-[34px] px-[8px] rounded-(--radius-xs) hover:bg-row-hover active:scale-[0.97]"
              : "shrink min-w-0 max-w-[48%] h-[22px] px-[5px] rounded-(--radius-xs) hover:bg-row-hover active:scale-[0.97]";
        return (
          <View
            role="button"
            testID={`project-dir-git:${props.dir}`}
            accessibilityLabel={b().ariaLabel}
            tooltip={tip(b().tooltip)}
            onPress={() => props.onOpen(b().target)}
            class={`cursor-pointer select-none group overflow-hidden flex-row items-center gap-[5px] ${boxClass()}`}
          >
            <DirGitBadgeContent
              badge={b()}
              sizeClass={sizeClass()}
              normalBranchClass={`${SIDE_MUTED_TEXT} group-hover:text-ink-secondary`}
              testIdPrefix="project-dir-git"
            />
          </View>
        );
      }}
    </If>
  );
}
