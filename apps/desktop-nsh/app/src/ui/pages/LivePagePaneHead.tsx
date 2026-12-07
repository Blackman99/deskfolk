/**
 * The head of a live page's workbench tab (ADR 0120, addendum 1), like a terminal's (`PaneTerminal`):
 * which conversation it came from, a press away, and 结束 — the tab closes and the page moves to
 * 已关闭, to be opened again from 工具 › 活页 or a pane's +. Closing the tab instead only puts it under
 * 可接回. Nothing is lost either way, so 结束 needs no second press. Only for a page an agent
 * presented; a page file opened on its own has no record, and no head.
 */
import { Text, View } from "nsh";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { SEAM_BORDER } from "../glass";
import { Icon } from "../Icon";
import { tip } from "../tip";

export function LivePagePaneHead(props: {
  sessionName: string;
  /** Whether 结束 can be written: the runtime keeps the pages' states. */
  canEnd: boolean;
  onOpenSession: () => void;
  onEnd: () => void;
}) {
  const lp = () => copy().livepage;
  return (
    <View testID="livepage-head" class={`flex-row items-center gap-2 px-2 py-[5px] border-b ${SEAM_BORDER}`}>
      <View class="flex-1 shrink min-w-0 flex-row items-center">
        <View
          role="button"
          testID="livepage-head-source"
          accessibilityLabel={lp().fromSession(props.sessionName)}
          tooltip={tip(lp().openSessionHint)}
          onPress={props.onOpenSession}
          class="cursor-pointer select-none group shrink min-w-0 flex-row items-center gap-[6px] px-[6px] py-[3px] rounded-(--radius-control-xs) hover:bg-row-hover"
        >
          <Icon name="message" size={12} class="tint-ink-muted group-hover:tint-ink shrink-0" />
          <Text class="shrink min-w-0 line-clamp-1 text-[12px] text-ink-muted group-hover:text-ink">{lp().fromSession(props.sessionName)}</Text>
        </View>
      </View>
      <If when={props.canEnd}>
        <View tooltip={tip(lp().endHint)} class="shrink-0">
          <Button size="sm" variant="secondary" testID="livepage-end" onPress={props.onEnd}>
            {lp().end}
          </Button>
        </View>
      </If>
    </View>
  );
}
