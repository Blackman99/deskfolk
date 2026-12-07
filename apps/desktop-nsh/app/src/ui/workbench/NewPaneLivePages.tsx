/**
 * The 活页 rows of a pane's new-tab menu (`NewPaneMenu`), under its terminals (ADR 0120, addendum 1):
 * the open pages no tab shows, then the ones ended with 结束, narrowed by the menu's field. A press
 * opens the page in this pane, open again; the row's × takes it off the lists for good (its chip
 * under the reply still opens it). Nothing here when no page matches.
 */
import { Text, View } from "nsh";
import type { LivePageRecord } from "@real-bot/protocol";
import { livePageMatches, livePageName } from "../../m/pages/livepage-lists.ts";
import type { ShellWorkbench } from "../../m/workbench/shell-workbench.svelte.ts";
import { copy } from "../../runtime";
import { Icon } from "../Icon";
import { tip } from "../tip";

/** The part of the shell's workbench state these rows read and call. */
export type NewPaneLivePagesHost = Pick<
  ShellWorkbench,
  "reattachableLivePages" | "closedLivePages" | "livePageStatesOn" | "sessionName" | "openLivePageInPane" | "removeLivePages"
>;

export function NewPaneLivePages(props: { workbench: NewPaneLivePagesHost; leafId: string; needle: string; onPick?: () => void }) {
  const lp = () => copy().livepage;
  const matching = (rows: LivePageRecord[]) =>
    rows.filter((row) => livePageMatches(row, props.workbench.sessionName(row.session_id), props.needle, lp().title));
  const open = () => matching(props.workbench.reattachableLivePages);
  const closed = () => matching(props.workbench.closedLivePages);

  const row = (page: () => LivePageRecord, ended: boolean) => {
    const id = page().id;
    const name = () => livePageName(page(), lp().title);
    const meta = () => (ended ? lp().closedMeta(props.workbench.sessionName(page().session_id)) : props.workbench.sessionName(page().session_id));
    return (
      <View class="flex-row items-center w-full gap-[2px] rounded-(--radius-md) hover:bg-row-hover">
        <View
          role="menuitem"
          testID={`wb-menu-livepage-${id}`}
          accessibilityLabel={`${name()} · ${meta()}`}
          tooltip={tip(`${name()}\n${meta()}\n${page().path}`)}
          onPress={() => {
            props.workbench.openLivePageInPane(props.leafId, page());
            props.onPick?.();
          }}
          class="cursor-pointer select-none flex-1 min-w-0 flex-row items-center gap-2 min-h-[32px] px-2 py-[5px] rounded-(--radius-md) focus-visible:bg-row-hover"
        >
          <View accessible={false} class="w-[22px] h-[22px] shrink-0 items-center justify-center rounded-(--radius-sm) bg-bg">
            <Icon name={ended ? "history" : "layout"} size={16} class="tint-ink-muted" />
          </View>
          <View class="flex-1 min-w-0">
            <Text class={`text-[13px] line-clamp-1 ${ended ? "text-ink-secondary" : "text-ink"}`}>{name()}</Text>
            <Text class="text-[11px] text-ink-muted line-clamp-1">{meta()}</Text>
          </View>
        </View>
        <If when={props.workbench.livePageStatesOn}>
          <View
            role="button"
            testID={`wb-menu-livepage-remove-${id}`}
            accessibilityLabel={`${lp().remove} · ${name()}`}
            tooltip={tip(lp().removeHint)}
            onPress={() => void props.workbench.removeLivePages([page()])}
            class="cursor-pointer select-none group shrink-0 w-[26px] h-[26px] mr-[3px] items-center justify-center rounded-(--radius-control-xs) hover:bg-line-subtle"
          >
            <Icon name="x" size={12} class="tint-ink-muted group-hover:tint-ink" />
          </View>
        </If>
      </View>
    );
  };

  return (
    <If when={open().length > 0 || closed().length > 0}>
      <View testID="wb-new-pane-livepages">
        <Text role="none" class="px-2 pt-2 pb-[2px] mt-1 border-t border-line text-[11px] font-semibold text-ink-muted tracking-wide">
          {lp().listsTitle}
        </Text>
        <Each of={open()} key={(page) => page.id}>
          {(page) => row(page, false)}
        </Each>
        <Each of={closed()} key={(page) => page.id}>
          {(page) => row(page, true)}
        </Each>
      </View>
    </If>
  );
}
