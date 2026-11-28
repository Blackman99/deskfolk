/**
 * A phone's bottom bar (`MobileNavigation.svelte`): your Bots' conversations, the project sessions
 * (ADR 0095), the file drop, settings. The file drop is an entry, as the wide list's foot has it: it
 * opens that conversation, which covers the bar like any other, and its unread count rides on the
 * icon, since it is no longer a row of the Bots page. The workspace is one of the Tools, not a
 * destination of its own. The caller mounts it on a phone; there is no media query to hide it. It
 * is the `mobile-nav` hook, and its Settings tab is one of the floor (ADR 0108).
 */
import { safeArea, Text, View, type ViewRef } from "nsh";
import { copy } from "../runtime";
import { unreadBadge } from "../m/sidebar/unread";
import { Icon, type IconName } from "./Icon";
import { floor } from "./interface/floor";
import { ui } from "./interface/hooks";

export type Destination = "sessions" | "projects" | "files" | "settings";

export function MobileNavigation(props: {
  active: Destination;
  updateAvailable?: boolean;
  /** The file drop's unread messages, shown on its icon. */
  filesUnread?: number;
  /** A long press (or right click) on 文件: the file drop's menu, as its row had (clear history). */
  onFilesMenu?: (at: { x: number; y: number }) => void;
  onNavigate: (destination: Destination) => void;
}) {
  const filesMenu = (destination: Destination) =>
    destination === "files" && props.onFilesMenu
      ? (e: { pagePosition: { x: number; y: number } }) => props.onFilesMenu?.({ x: e.pagePosition.x, y: e.pagePosition.y })
      : undefined;
  const settingsFloor = floor("settings-entry", () => ({ ink: props.active === "settings" ? "brand" : "ink-muted", ground: ["pane"] }));
  const filesUnread = () => props.filesUnread ?? 0;
  const tabLabel = (destination: Destination, label: string) =>
    destination === "files" && filesUnread() > 0 ? `${label} · ${copy().sidebar.unread} ${filesUnread()}` : label;
  const tab = (destination: Destination, icon: IconName, label: () => string, testID: string) => (
    <View
      role="button"
      ref={(node: ViewRef) => {
        if (destination === "settings") settingsFloor(node);
      }}
      testID={testID}
      accessibilityLabel={tabLabel(destination, label())}
      accessibilityState={{ selected: props.active === destination }}
      onPress={() => props.onNavigate(destination)}
      onLongPress={filesMenu(destination)}
      onContextMenu={filesMenu(destination)}
      delayLongPress={450}
      class="cursor-pointer select-none items-center justify-center gap-1 min-w-[44px] min-h-[48px] px-2 py-[3px] rounded-(--radius-md) active:bg-row-hover active:scale-[0.96]"
    >
      <View>
        <Icon name={icon} size={24} filled={props.active === destination} class={props.active === destination ? "tint-brand" : "tint-ink-muted"} />
        <If when={destination === "settings" && props.updateAvailable}>
          <View
            testID="nav-update-dot"
            accessibilityLabel={copy().sidebar.updateAvailable}
            class="absolute top-[-1px] right-[-5px] w-[6px] h-[6px] rounded-full bg-brand"
          />
        </If>
        <If when={destination === "files" && filesUnread() > 0}>
          <View
            testID="nav-files-unread"
            accessible={false}
            class="absolute top-[-4px] left-[14px] min-w-[16px] h-[16px] px-[4px] rounded-full bg-mustard items-center justify-center"
          >
            <Text class="text-[10px] font-bold text-on-mustard">{unreadBadge(filesUnread())}</Text>
          </View>
        </If>
      </View>
      <Text class={`text-[12px] ${props.active === destination ? "text-brand font-semibold" : "text-ink-muted font-medium"}`}>{label()}</Text>
    </View>
  );
  return (
    <View
      role="navigation"
      accessibilityLabel={copy().sidebar.mainNavigation}
      testID="mobile-nav"
      class={ui("mobile-nav", "flex-row w-full px-3 pt-[3px] border-t border-line-subtle bg-pane")}
      style={{ height: 60 + safeArea().bottom, paddingBottom: 3 + safeArea().bottom }}
    >
      <View class="flex-1">{tab("sessions", "message", () => copy().sidebar.botsTab, "nav-sessions")}</View>
      <View class="flex-1">{tab("projects", "folder", () => copy().project.section, "nav-projects")}</View>
      <View class="flex-1">{tab("files", "file-down", () => copy().sidebar.fileDrop, "nav-files")}</View>
      <View class="flex-1">{tab("settings", "settings", () => copy().settings.title, "nav-settings")}</View>
    </View>
  );
}
