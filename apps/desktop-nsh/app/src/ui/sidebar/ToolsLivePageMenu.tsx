/**
 * The second level of the desktop's 工具 menu under 活页 (`ToolsMenu`), beside 终端's (ADR 0120,
 * addendum 1): under 可接回 the open pages no tab shows, under 已关闭 the pages ended with 结束, each
 * opened by a press. A row's × (or Delete on it) takes the page off the lists for good — its chip
 * under the reply still opens it — and leaves this menu open for the next; 清空已关闭 does it for
 * every closed one. Each section shows the newest few; the rest are a search away in a pane's +.
 *
 * Drawn inside the tools menu's overlay, like `ToolsTerminalMenu`: while it has the keyboard
 * (`keys`) ↑↓ walk it and its first row takes the focus; ← and Escape hand the keyboard back.
 */
import { effect, keymap, Overlay, Text, View, type ViewRef } from "nsh";
import { copy } from "../../runtime";
import { Icon } from "../Icon";
import { MENU_SURFACE, shadow } from "../styles";
import { tip } from "../tip";
import { rovingMenu } from "./menu-roving";

/** A live page on the lists: its id, what it is called, the conversation it came from, and its file. */
export type LivePageToList = { id: string; name: string; meta: string; path: string };

/** What the 活页 level shows and does, handed down from the shell's workbench. */
export type ToolsLivePages = {
  reattachable: LivePageToList[];
  /** Open pages past the ones shown. */
  reattachableMore: number;
  closed: LivePageToList[];
  closedMore: number;
  /** Whether pages can be taken off the lists: the runtime keeps their states. */
  canRemove: boolean;
  onOpen: (id: string) => void;
  onRemove: (ids: string[]) => void;
  onClearClosed: () => void;
};

/** The menu's padding and border: the overlay is placed by its own edge, the first row sits this far in. */
const INSET = 6;

export function ToolsLivePageMenu(props: {
  /** The 活页 row: it opens beside it. */
  anchor: ViewRef;
  big: boolean;
  keys: boolean;
  pages: ToolsLivePages;
  /** A page was picked: the whole menu closes and it opens. */
  onOpen: (id: string) => void;
  onBack: () => void;
  onTab: () => void;
  onMouseEnter: () => void;
}) {
  const lp = () => copy().livepage;
  const keys = () => [
    ...props.pages.reattachable.map((row) => `page-${row.id}`),
    ...props.pages.closed.map((row) => `page-${row.id}`),
    ...(props.pages.canRemove && props.pages.closed.length > 0 ? ["clear-closed"] : []),
  ];
  const roving = rovingMenu({ open: () => props.keys, keys, onTab: () => props.onTab() });
  let focusedKey: string | null = null;

  /** Off the lists; the keyboard moves on to the next row rather than falling out of the menu. */
  const remove = (id: string) => {
    const list = keys();
    const at = list.indexOf(`page-${id}`);
    const next = list.filter((key) => key !== `page-${id}`)[Math.max(0, Math.min(at, list.length - 2))];
    props.pages.onRemove([id]);
    if (focusedKey === `page-${id}` && next) setTimeout(() => refs.get(next)?.focus(), 0);
  };
  const refs = new Map<string, ViewRef>();

  effect(() => {
    if (!props.keys) return;
    const removeFocused = () => {
      if (props.pages.canRemove && focusedKey?.startsWith("page-")) remove(focusedKey.slice("page-".length));
    };
    const off = [
      keymap.bind("left", () => props.onBack(), { when: "always" }),
      keymap.bind("delete", removeFocused, { when: "always" }),
      keymap.bind("backspace", removeFocused, { when: "always" }),
    ];
    const timer = setTimeout(() => roving.focusEdge(false), 0);
    return () => {
      off.forEach((f) => f());
      clearTimeout(timer);
    };
  });

  const register = (key: string) => (node: ViewRef) => {
    refs.set(key, node);
    roving.ref(key)(node);
  };

  const pageRow = (row: () => LivePageToList, quiet: boolean) => {
    // The row's key: the same for the row's life; the press runs after the menu has closed.
    const id = row().id;
    const key = `page-${id}`;
    return (
      <View class="flex-row items-center shrink-0 gap-[2px]">
        <View
          role="menuitem"
          testID="tools-livepage-row"
          ref={register(key)}
          accessibilityLabel={`${row().name} · ${row().meta}`}
          tooltip={tip(`${row().name}\n${row().meta}\n${row().path}`)}
          onFocus={() => {
            focusedKey = key;
            roving.focused(key);
          }}
          onBlur={() => {
            if (focusedKey === key) focusedKey = null;
            roving.blurred(key);
          }}
          onPress={() => props.onOpen(id)}
          class={`cursor-pointer select-none flex-1 min-w-0 flex-row items-center gap-[10px] px-[10px] rounded-(--radius-sm) hover:bg-line-subtle focus:bg-line-subtle ${props.big ? "min-h-[44px]" : "min-h-[38px]"}`}
        >
          <Icon name={quiet ? "history" : "layout"} class="tint-ink-muted shrink-0" />
          <View class="flex-1 min-w-0">
            <Text class={`font-medium line-clamp-1 ${quiet ? "text-ink-secondary" : "text-ink"} ${props.big ? "text-[14px]" : "text-[13px]"}`}>{row().name}</Text>
            <Text class="text-[11px] text-ink-muted line-clamp-1">{row().meta}</Text>
          </View>
        </View>
        <If when={props.pages.canRemove}>
          <View
            role="button"
            testID="tools-livepage-remove"
            accessibilityLabel={`${lp().remove} · ${row().name}`}
            tooltip={tip(lp().removeHint)}
            onPress={() => remove(id)}
            class="cursor-pointer select-none group shrink-0 w-[26px] h-[26px] items-center justify-center rounded-(--radius-control-xs) hover:bg-line-subtle"
          >
            <Icon name="x" size={12} class="tint-ink-muted group-hover:tint-ink" />
          </View>
        </If>
      </View>
    );
  };

  const heading = (text: () => string) => (
    <Text role="none" class="px-[10px] pt-[2px] pb-[4px] text-[11px] font-semibold text-ink-muted">
      {text()}
    </Text>
  );
  const more = (n: () => number) => (
    <If when={n() > 0}>
      <Text testID="tools-livepage-more" class="px-[10px] pt-[2px] pb-[6px] text-[11px] text-ink-muted">{lp().moreInPane(n())}</Text>
    </If>
  );
  const nothing = () => props.pages.reattachable.length === 0 && props.pages.closed.length === 0 && props.pages.reattachableMore === 0 && props.pages.closedMore === 0;

  return (
    <Overlay anchor={props.anchor} placement="right" align="start" offset={INSET + 2} margin={8} onCancel={() => props.onBack()}>
      <View
        role="menu"
        testID="tools-livepage-menu"
        accessibilityLabel={lp().listsTitle}
        onMouseEnter={() => props.onMouseEnter()}
        class={`w-[272px] ${MENU_SURFACE}`}
        style={{ boxShadow: shadow("menu"), marginTop: -INSET }}
      >
        {heading(() => copy().pane.runningTerminals)}
        <If
          when={props.pages.reattachable.length > 0}
          else={
            <Text testID="tools-livepage-none" class="px-[10px] pt-[4px] pb-[8px] text-[12px] text-ink-muted">
              {nothing() ? lp().noneYet : lp().noReattachable}
            </Text>
          }
        >
          <Each of={props.pages.reattachable} key={(row) => row.id}>
            {(row) => pageRow(row, false)}
          </Each>
        </If>
        {more(() => props.pages.reattachableMore)}
        <If when={props.pages.closed.length > 0}>
          <>
          <View role="none" class="h-[1px] m-[5px] bg-line shrink-0" />
          {heading(() => lp().closedHeading)}
          <Each of={props.pages.closed} key={(row) => row.id}>
            {(row) => pageRow(row, true)}
          </Each>
          {more(() => props.pages.closedMore)}
          <If when={props.pages.canRemove}>
            <View
              role="menuitem"
              testID="tools-livepage-clear-closed"
              ref={register("clear-closed")}
              accessibilityLabel={lp().clearClosed}
              onFocus={() => {
                focusedKey = "clear-closed";
                roving.focused("clear-closed");
              }}
              onBlur={() => {
                if (focusedKey === "clear-closed") focusedKey = null;
                roving.blurred("clear-closed");
              }}
              onPress={() => props.pages.onClearClosed()}
              class={`cursor-pointer select-none flex-row items-center gap-[10px] shrink-0 px-[10px] rounded-(--radius-sm) hover:bg-line-subtle focus:bg-line-subtle ${props.big ? "min-h-[40px]" : "min-h-[34px]"}`}
            >
              <Icon name="trash" class="tint-ink-muted shrink-0" />
              <Text class={`flex-1 min-w-0 text-ink-secondary line-clamp-1 ${props.big ? "text-[14px]" : "text-[13px]"}`}>{lp().clearClosed}</Text>
            </View>
          </If>
          </>
        </If>
      </View>
    </Overlay>
  );
}
