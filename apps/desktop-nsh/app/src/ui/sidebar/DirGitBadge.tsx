/**
 * Inline Git status badge (`main ⇡6 *1`) shown on the right side of a sidebar project directory
 * row (and carried into its hover pill on desktop). Colors stay within Deskfolk's soft tonal
 * palette: quiet muted branch name, brand-teal dirty count (`*N`), soft sage ahead (`⇡N`),
 * warm amber behind (`⇣N`), and danger red on conflicts. Clicking opens that project's Git view
 * (or repo/worktree picker for multi-repo folders).
 */
import { computed, Text, View } from "nsh";
import type { GitPaneView } from "@real-bot/protocol";
import { projectGitStore } from "../../m/git/git-store.svelte";
import { copy } from "../../runtime";
import { SIDE_MUTED_TEXT } from "../glass";
import { tip } from "../tip";
import { formatDirGitBadge, sameDirGitBadge, type DirGitBadgeState } from "./dir-git-badge";

function branchInk(state: DirGitBadgeState): string {
  if (state === "danger") return "text-danger-text";
  if (state === "warn") return "text-warn-text";
  return `${SIDE_MUTED_TEXT} group-hover:text-ink-secondary`;
}

function dirtyInk(state: DirGitBadgeState): string {
  if (state === "danger") return "text-danger-text";
  if (state === "warn") return "text-warn-text";
  return "text-brand";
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
        const branchFont = () => (b().multiParent ? "" : "font-mono");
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
            <Text
              testID="project-dir-git-branch"
              class={`shrink min-w-0 line-clamp-1 ${branchFont()} ${sizeClass()} font-medium ${branchInk(b().state)}`}
            >
              {b().branch}
            </Text>
            <If when={b().ahead}>
              {(ahead) => (
                <Text testID="project-dir-git-ahead" class={`shrink-0 font-mono ${sizeClass()} font-medium text-av-4-text`}>
                  {ahead()}
                </Text>
              )}
            </If>
            <If when={b().behind}>
              {(behind) => (
                <Text testID="project-dir-git-behind" class={`shrink-0 font-mono ${sizeClass()} font-medium text-av-2-text`}>
                  {behind()}
                </Text>
              )}
            </If>
            <If when={b().dirty}>
              {(dirty) => (
                <Text testID="project-dir-git-dirty" class={`shrink-0 font-mono ${sizeClass()} font-semibold ${dirtyInk(b().state)}`}>
                  {dirty()}
                </Text>
              )}
            </If>
          </View>
        );
      }}
    </If>
  );
}
