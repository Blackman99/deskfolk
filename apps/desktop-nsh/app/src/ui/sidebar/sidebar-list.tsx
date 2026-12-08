/**
 * The list of the sidebar (`Sidebar.svelte`'s `.groups`): collapsible section headings, compact
 * Bot rows, project directories with their single-line tree sessions, the archived list and the
 * empty notes, in one virtualised `List`. `rows` is the flat array `listRows` builds; every row
 * reads its item through the accessor, since a cell is recycled for another row.
 */
import { cleanup, computed, effect, List, Overlay, platform, signal, Text, View, type ViewRef } from "nsh";
import { sessionPan, type SessionDragHandler } from "./session-drag";
import { PROJECT_AGENT_CAPS, type Bot, type GitPaneView, type ProjectAgent, type SessionSummary } from "@real-bot/protocol";
import { HOSTED_MESSENGER } from "../../m/remote/mode.ts";
import { isSessionPinned } from "../../m/sidebar/pinned-sessions";
import { projectAgentOf, type ProjectDirGroup } from "../../m/sidebar/project-groups";
import { sameSessionStatus, type SessionStatusResult } from "../../m/sidebar/session-status";
import { unreadBadge } from "../../m/sidebar/unread";
import type { SidebarSectionKey } from "../../m/sidebar/sidebar-fold-state";
import { ghostPlacement } from "../../m/workspace-drag.svelte.ts";
import { viewportSize } from "../../platform/viewport";
import { copy } from "../../runtime";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Icon } from "../Icon";
import { shadow } from "../styles";
import { tip } from "../tip";
import type { DragPhase, DragPoint } from "../workbench/types";
import { dismissRailTips } from "./RailTooltip";
import { DirGitBadge } from "./DirGitBadge";
import { ProjectSessionRow } from "./ProjectSessionRow";
import { SessionRow, type MenuAt } from "./SessionRow";
import type { ListRow } from "./sidebar-list-model";
import { createSidebarReorder } from "./sidebar-reorder";
import { SEAM_BORDER, SIDE_MUTED_TEXT, SIDE_MUTED_TINT } from "../glass";
import { foldMotion } from "./fold-motion";

/** What the list asks the sidebar: how to word a session and what its rows do. */
export type SidebarListEnv = {
  phone: boolean;
  selectedId: () => string | null;
  contextMenuSessionId: () => string | null;
  renamingSessionId: () => string | null;
  pinnedSessionIds: () => string[];
  botsById: () => ReadonlyMap<string, Bot>;
  titleOf: (session: SessionSummary) => string;
  archivedSuffix: (session: SessionSummary) => string;
  timeOf: (session: SessionSummary) => string;
  statusOf: (session: SessionSummary) => SessionStatusResult;
  projectStatusOf: (session: SessionSummary) => SessionStatusResult;
  unreadOf: (session: SessionSummary) => number;
  previewOf: (session: SessionSummary) => string;
  elsewhereOf: (session: SessionSummary, status: SessionStatusResult) => string | null;
  botStatusOf: (botId: string) => SessionStatusResult | undefined;
  onSelect: (session: SessionSummary) => void;
  onOpenContextMenu: (at: MenuAt, session: SessionSummary) => void;
  onTogglePin?: (sessionId: string) => void;
  onRenameSession?: (sessionId: string, name: string | null) => Promise<boolean>;
  onDragSession?: SessionDragHandler;
  /** Ordered IDs of visible Bot section rows, for in-sidebar drag reordering. */
  botIds: () => readonly string[];
  /** Ordered project directory groups, for in-sidebar drag reordering. */
  projectGroups: () => readonly ProjectDirGroup[];
  onReorderBot?: (draggedId: string, insertIndex: number) => void;
  onReorderDir?: (draggedDir: string, insertIndex: number) => void;
  onReorderProject?: (dir: string, draggedId: string, insertIndex: number) => void;
  closeArchived: () => void;
  /** The + of a section, with the view it hangs the menu from. */
  onSectionAdd: (section: SidebarSectionKey, anchor: ViewRef | null) => void;
  sectionMenuOpen: (section: SidebarSectionKey) => boolean;
  toggleSection: (section: SidebarSectionKey) => void;
  toggleDir: (dir: string) => void;
  /** A directory's +. */
  onDirAdd: (group: ProjectDirGroup, anchor: ViewRef | null) => void;
  /** A right-click on a directory's row, where the pointer was. */
  onDirMenu: (group: ProjectDirGroup, anchor: ViewRef | null, at: MenuAt) => void;
  /** Open a project directory's Git view (or repo/worktree picker) from its inline status badge. */
  onOpenDirGit?: (group: ProjectDirGroup, target: GitPaneView | "picker") => void;
  dirAddExpanded: (dir: string) => boolean;
  onCreateBot: () => void;
  onCreateGroup: () => void;
  onNewProject: (agent: ProjectAgent) => void;
  onImportProject: () => void;
  installedProjectAgents: () => readonly ProjectAgent[];
  checkingProjectAgents: () => boolean;
  onOpenSettings: () => void;
};

function rowOf<K extends ListRow["kind"]>(row: ListRow, kind: K): Extract<ListRow, { kind: K }> | null {
  return row.kind === kind ? (row as Extract<ListRow, { kind: K }>) : null;
}

export function SidebarSectionHeading(props: {
  testID: string;
  title: string;
  add?: SidebarSectionKey;
  collapsible?: SidebarSectionKey;
  open?: boolean;
  count?: number;
  live?: boolean;
  unread?: number;
  divider?: boolean;
  first?: boolean;
  /** True when rendered pinned above an independent section list outside a padded `List`. */
  pinned?: boolean;
  env: SidebarListEnv;
}) {
  const fold = foldMotion();
  const t = () => copy();
  const phone = () => props.env.phone;
  let plus: ViewRef | null = null;
  const section = () => props.add;
  const collapsible = () => props.collapsible;
  const isOpen = () => props.open !== false;
  const spacing = () => {
    if (props.pinned) return `px-4 shrink-0 ${isOpen() ? "pt-[6px] pb-[4px]" : "py-[5px]"}`;
    const horiz = phone() ? "px-[14px] pb-1" : "px-[8px] pb-[3px]";
    const top = props.divider ? `mt-2 pt-2 border-t ${SEAM_BORDER}` : props.first ? "pt-[4px]" : phone() ? "pt-3" : "pt-[10px]";
    return `${horiz} ${top}`;
  };
  return (
    <View
      testID={props.testID}
      class={`flex-row items-center justify-between ${spacing()}`}
      style={fold?.text}
    >
      <If
        when={collapsible()}
        else={<Text class={`text-[11.5px] font-semibold ${SIDE_MUTED_TEXT}`}>{props.title}</Text>}
      >
        {(key) => (
          <View
            role="button"
            testID={`section-toggle:${key()}`}
            accessibilityLabel={t().sidebar.toggleSection(props.title)}
            accessibilityState={{ expanded: isOpen() }}
            onPress={() => props.env.toggleSection(key())}
            class="cursor-pointer select-none flex-row items-center gap-[4px] py-[2px] pr-[6px] rounded-(--radius-xs) hover:bg-row-hover"
          >
            <Icon name={isOpen() ? "chevron-down" : "chevron-right"} size={12} class={SIDE_MUTED_TINT} />
            <Text class={`text-[11.5px] font-semibold ${SIDE_MUTED_TEXT}`}>{props.title}</Text>
            <If when={!isOpen() && (props.count ?? 0) > 0}>
              <Text class={`text-[11px] font-medium ${SIDE_MUTED_TEXT}`}>{String(props.count)}</Text>
            </If>
            <If when={props.live}>
              <View testID={`section-live:${key()}`} accessible={false} class="w-[6px] h-[6px] rounded-full bg-brand ml-[2px]" />
            </If>
            <If when={!isOpen() && (props.unread ?? 0) > 0}>
              <View
                testID={`section-unread:${key()}`}
                tooltip={tip(t().sidebar.unread)}
                class="items-center justify-center rounded-full bg-mustard min-w-[16px] h-[16px] px-[4px] ml-[2px]"
              >
                <Text class="font-bold text-on-mustard text-[10px]">{unreadBadge(props.unread!)}</Text>
              </View>
            </If>
          </View>
        )}
      </If>
      <If when={section()}>
        {(which) => (
          <View
            role="button"
            testID={which() === "bots" ? "bot-add" : "project-add"}
            ref={(node: ViewRef) => {
              plus = node;
            }}
            tooltip={tip(which() === "bots" ? t().sidebar.createMenu : t().project.add)}
            accessibilityLabel={which() === "bots" ? t().sidebar.createMenu : t().project.add}
            accessibilityState={{ expanded: props.env.sectionMenuOpen(which()) }}
            onPress={() => props.env.onSectionAdd(which(), plus)}
            class="cursor-pointer select-none w-[22px] h-[22px] rounded-(--radius-sm) items-center justify-center hover:bg-line-subtle group"
          >
            <Icon name="plus" size={12} class={`${SIDE_MUTED_TINT} group-hover:tint-brand`} />
          </View>
        )}
      </If>
    </View>
  );
}

export function SidebarList(props: { rows: ListRow[]; env: SidebarListEnv; testID?: string; contentClass?: string }) {
  const fold = foldMotion();
  const t = () => copy();
  const env = () => props.env;
  const phone = () => props.env.phone;
  const canReorder = () => !phone() && !HOSTED_MESSENGER;
  const ghostSize = signal({ width: 0, height: 0 });

  const reorder = createSidebarReorder({
    getBotIds: () => env().botIds(),
    getProjectGroups: () => env().projectGroups(),
    onCommit: (target, insertIndex) => {
      if (target.kind === "bot") env().onReorderBot?.(target.key, insertIndex);
      else if (target.kind === "dir") env().onReorderDir?.(target.key, insertIndex);
      else env().onReorderProject?.(target.dir, target.key, insertIndex);
    },
  });
  cleanup(() => reorder.cancel());

  const dropLine = () => {
    const now = reorder.active();
    if (!now || !now.inside || now.noOp || now.indicatorTop === null) return null;
    return { top: now.indicatorTop, indented: now.target.kind === "project" };
  };
  const dragGhost = () => {
    const now = reorder.active();
    if (!now || !now.inside) return null;
    return { x: now.x, y: now.y, label: now.target.label, isDir: now.target.kind === "dir" };
  };

  function Session(p: { row: Extract<ListRow, { kind: "session" }> }) {
    const e = env();
    const session = () => p.row.session;
    const rowNode = signal<ViewRef | null>(null);
    effect(() => {
      const node = rowNode();
      const row = p.row;
      if (!node || row.variant !== "bot") return;
      return reorder.registerRow(row.key, node);
    });
    // Once per change, and kept when equal: it reads every turn, approval and message, so each streamed
    // token made every row work it out again in each binding that read it.
    const status = computed(() => e.statusOf(session()), { equals: sameSessionStatus });
    const variant = () => p.row.variant;
    const onDrag = () => {
      if (variant() === "bot" && canReorder() && e.onReorderBot) {
        return (phase: DragPhase, point: DragPoint) => {
          const s = session();
          const forward = e.onDragSession ? (ph: DragPhase, pt: DragPoint) => e.onDragSession?.(ph, pt, s) : undefined;
          reorder.handleDrag({ kind: "bot", key: s.id, label: e.titleOf(s) }, phase, point, forward);
        };
      }
      return e.onDragSession ? (phase: DragPhase, point: DragPoint) => e.onDragSession?.(phase, point, session()) : undefined;
    };
    return (
      <View ref={(node: ViewRef) => rowNode.set(node)}>
        <SessionRow
          session={session()}
          on={e.selectedId() === session().id}
          contextOpen={e.contextMenuSessionId() === session().id}
          compact={!phone() && variant() === "bot"}
          archived={variant() === "archived"}
          fileDrop={variant() === "file-drop"}
          title={variant() === "file-drop" ? t().sidebar.fileDrop : `${e.titleOf(session())}${e.archivedSuffix(session())}`}
          time={e.timeOf(session())}
          status={status()}
          showCount={variant() !== "file-drop"}
          preview={e.previewOf(session()) || (variant() === "file-drop" ? t().sidebar.fileDropHint : t().sidebar.noMessages)}
          elsewhere={variant() === "bot" ? e.elsewhereOf(session(), status()) : null}
          unread={e.unreadOf(session())}
          bots={e.botsById()}
          botStatus={e.botStatusOf}
          onSelect={() => e.onSelect(session())}
          onContextMenu={(at) => e.onOpenContextMenu(at, session())}
          onDrag={onDrag()}
          dimmed={variant() === "bot" && reorder.isRowDimmed("bot", session().id)}
          suppressActions={Boolean(reorder.active())}
          pinned={variant() === "bot" ? isSessionPinned(e.pinnedSessionIds(), session().id) : undefined}
          onTogglePin={variant() === "bot" && e.onTogglePin ? () => e.onTogglePin?.(session().id) : undefined}
        />
      </View>
    );
  }

  function Project(p: { row: Extract<ListRow, { kind: "project" }> }) {
    const e = env();
    const session = () => p.row.session;
    const rowNode = signal<ViewRef | null>(null);
    effect(() => {
      const node = rowNode();
      const row = p.row;
      if (!node) return;
      return reorder.registerRow(row.key, node);
    });
    const status = computed(() => e.projectStatusOf(session()), { equals: sameSessionStatus });
    const onDrag = () => {
      if (canReorder() && e.onReorderProject) {
        return (phase: DragPhase, point: DragPoint) => {
          const s = session();
          const forward = e.onDragSession ? (ph: DragPhase, pt: DragPoint) => e.onDragSession?.(ph, pt, s) : undefined;
          reorder.handleDrag({ kind: "project", key: s.id, dir: p.row.dir, label: s.name || t().project.untitled }, phase, point, forward);
        };
      }
      return e.onDragSession ? (phase: DragPhase, point: DragPoint) => e.onDragSession?.(phase, point, session()) : undefined;
    };
    return (
      <View ref={(node: ViewRef) => rowNode.set(node)} class={phone() ? "pl-[14px]" : "flex-row items-stretch pl-[13px]"}>
        <If when={!phone()}>
          <View accessible={false} class="w-[1px] mr-[6px] bg-ink/8 dark:bg-ink/10 shrink-0" />
        </If>
        <View class="flex-1 min-w-0">
          <ProjectSessionRow
            session={session()}
            on={e.selectedId() === session().id}
            contextOpen={e.contextMenuSessionId() === session().id}
            title={session().name || t().project.untitled}
            agent={projectAgentOf(session())}
            name={session().name}
            renaming={e.renamingSessionId() === session().id}
            onRename={e.onRenameSession ? (name) => e.onRenameSession!(session().id, name) : undefined}
            time={e.timeOf(session())}
            status={status()}
            preview={e.previewOf(session()) || t().sidebar.noMessages}
            unread={e.unreadOf(session())}
            bots={e.botsById()}
            botStatus={e.botStatusOf}
            onSelect={() => e.onSelect(session())}
            onContextMenu={(at) => e.onOpenContextMenu(at, session())}
            onDrag={onDrag()}
            dimmed={reorder.isRowDimmed("project", session().id, p.row.dir)}
            suppressActions={Boolean(reorder.active())}
            pinned={isSessionPinned(e.pinnedSessionIds(), session().id)}
            onTogglePin={e.onTogglePin ? () => e.onTogglePin?.(session().id) : undefined}
          />
        </View>
      </View>
    );
  }

  function Dir(p: { row: Extract<ListRow, { kind: "dir" }> }) {
    const e = env();
    let head: ViewRef | null = null;
    let add: ViewRef | null = null;
    let swallowUntil = 0;
    const hovered = signal(false);
    const rowNode = signal<ViewRef | null>(null);
    effect(() => {
      const node = rowNode();
      const row = p.row;
      if (!node) return;
      return reorder.registerRow(row.key, node);
    });
    const group = () => p.row.group;
    const dirDimmed = () => reorder.isRowDimmed("dir", group().dir);
    const showHoverActions = () =>
      platform.desktop && !phone() && !reorder.active() && (hovered() || e.dirAddExpanded(group().dir));
    const showFoldedMeta = () => p.row.live || (!p.row.open && (p.row.count > 0 || (p.row.unread ?? 0) > 0));
    return (
      <View
        ref={(node: ViewRef) => rowNode.set(node)}
        testID="project-dir"
        class="relative mt-[2px]"
        style={{ ...fold?.text, ...(dirDimmed() ? { opacity: 0.45 } : {}) }}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onContextMenu={(ev) => e.onDirMenu(group(), head, { x: ev.pagePosition.x, y: ev.pagePosition.y })}
      >
        <View
          class={`flex-row items-center rounded-(--radius-sm) hover:bg-row-hover ${
            phone() ? "min-h-[44px]" : "min-h-[28px] pr-[2px]"
          }`}
        >
          <View
            role="button"
            testID={`project-dir-head:${group().dir}`}
            ref={(node: ViewRef) => {
              head = node;
            }}
            tooltip={tip(group().dir)}
            accessibilityLabel={t().project.toggleDir(group().label)}
            accessibilityState={{ expanded: p.row.open }}
            onPress={() => {
              if (Date.now() < swallowUntil) return;
              e.toggleDir(group().dir);
            }}
            {...sessionPan(
              () =>
                canReorder() && e.onReorderDir && e.projectGroups().length > 1
                  ? (phase, point) => reorder.handleDrag({ kind: "dir", key: group().dir, label: group().label }, phase, point)
                  : undefined,
              () => (swallowUntil = Date.now() + 300),
            )}
            class={`cursor-pointer select-none flex-1 min-w-[92px] flex-row items-center gap-[5px] pl-[8px] pr-[4px] py-[3px] ${phone() ? "min-h-[44px] pl-[14px]" : "min-h-[28px]"}`}
          >
            <Icon name={p.row.open ? "chevron-down" : "chevron-right"} size={12} class={SIDE_MUTED_TINT} />
            <Icon name="folder" size={16} class="tint-ink-secondary" />
            <Text testID="project-dir-name" class="flex-1 min-w-0 line-clamp-1 text-[12.5px] font-semibold text-ink-secondary">{group().label}</Text>
          </View>
          <If when={!showHoverActions()}>
            <If when={e.onOpenDirGit}>
              {(openGit) => (
                <DirGitBadge
                  dir={group().dir}
                  phone={phone()}
                  onOpen={(target) => openGit()(group(), target)}
                />
              )}
            </If>
            <If when={showFoldedMeta()}>
              <View
                role="button"
                accessibilityLabel={t().project.toggleDir(group().label)}
                onPress={() => e.toggleDir(group().dir)}
                class={`cursor-pointer select-none shrink-0 flex-row items-center gap-[5px] pl-[4px] ${
                  phone() ? "min-h-[44px] pr-[4px]" : "h-[28px] pr-[5px]"
                }`}
              >
                <If when={p.row.live}>
                  <View testID="project-dir-live" accessible={false} class="shrink-0 w-[6px] h-[6px] rounded-full bg-brand" />
                </If>
                <If when={!p.row.open && (p.row.unread ?? 0) > 0}>
                  <View
                    testID="project-dir-unread"
                    tooltip={tip(t().sidebar.unread)}
                    class="shrink-0 items-center justify-center rounded-full bg-mustard min-w-[16px] h-[16px] px-[4px]"
                  >
                    <Text class="font-bold text-on-mustard text-[10px]">{unreadBadge(p.row.unread!)}</Text>
                  </View>
                </If>
                <If when={!p.row.open && p.row.count > 0}>
                  <Text class={`shrink-0 text-[11px] font-medium ${SIDE_MUTED_TEXT}`}>{String(p.row.count)}</Text>
                </If>
              </View>
            </If>
          </If>
          <If when={phone()}>
            <View
              role="button"
              testID={`project-dir-add:${group().dir}`}
              ref={(node: ViewRef) => {
                add = node;
              }}
              tooltip={tip(t().project.newHere(group().label))}
              accessibilityLabel={t().project.newHere(group().label)}
              accessibilityState={{ expanded: e.dirAddExpanded(group().dir) }}
              onPress={() => e.onDirAdd(group(), add)}
              class="cursor-pointer select-none group shrink-0 items-center justify-center rounded-(--radius-sm) hover:bg-line-subtle w-[40px] h-[40px] mr-[4px]"
            >
              <Icon name="plus" size={12} class={`${SIDE_MUTED_TINT} group-hover:tint-brand`} />
            </View>
          </If>
        </View>
        <If when={showHoverActions()}>
          <View
            testID={`project-dir-actions:${group().dir}`}
            class="absolute right-[6px] top-0 bottom-0 justify-center"
            style={{ pointerEvents: "box-none" }}
          >
            <View
              class="flex-row items-center gap-[2px] p-[2px] rounded-(--radius-pill-group) bg-pane border border-line"
              style={{ boxShadow: shadow("md") }}
            >
              <If when={e.onOpenDirGit}>
                {(openGit) => (
                  <DirGitBadge
                    dir={group().dir}
                    phone={false}
                    inPill
                    onOpen={(target) => openGit()(group(), target)}
                  />
                )}
              </If>
              <View
                role="button"
                testID={`project-dir-add:${group().dir}`}
                ref={(node: ViewRef) => {
                  add = node;
                }}
                tooltip={tip(t().project.newHere(group().label))}
                accessibilityLabel={t().project.newHere(group().label)}
                accessibilityState={{ expanded: e.dirAddExpanded(group().dir) }}
                onPress={() => e.onDirAdd(group(), add)}
                class="cursor-pointer select-none group w-[22px] h-[22px] rounded-(--radius-control-sm) items-center justify-center hover:bg-row-hover active:scale-[0.9]"
              >
                <Icon name="plus" size={12} class={`${SIDE_MUTED_TINT} group-hover:tint-brand`} />
              </View>
            </View>
          </View>
        </If>
      </View>
    );
  }

  function Heading(p: { row: Extract<ListRow, { kind: "ghead" }> }) {
    return (
      <SidebarSectionHeading
        testID={p.row.key}
        title={p.row.title}
        add={p.row.add}
        collapsible={p.row.collapsible}
        open={p.row.open}
        count={p.row.count}
        live={p.row.live}
        unread={p.row.unread}
        divider={p.row.divider}
        first={p.row.first}
        env={env()}
      />
    );
  }

  function Note(p: { text: string; testID?: string }) {
    return (
      <Text testID={p.testID} class={`text-center ${SIDE_MUTED_TEXT} px-5 py-9 ${phone() ? "text-[13px]" : "text-[12px]"}`} style={fold?.text}>
        {p.text}
      </Text>
    );
  }

  const renderRow = (item: () => ListRow) => (
    <>
      <If when={rowOf(item(), "ghead")}>{(row) => <Heading row={row()} />}</If>
      <If when={rowOf(item(), "archived-ghead")}>
        <View testID="archived-ghead" class="flex-row items-center justify-between px-[10px] pt-[6px] pb-1" style={fold?.text}>
          <Text class={`text-[12px] font-semibold ${SIDE_MUTED_TEXT}`}>{t().sidebar.archivedSessions}</Text>
          <View
            role="button"
            testID="back-to-sessions"
            accessibilityLabel={t().sidebar.backToSessions}
            onPress={() => env().closeArchived()}
            class="cursor-pointer select-none px-1 py-[2px] rounded-(--radius-sm) hover:bg-line-subtle"
          >
            <Text class="text-[11px] font-medium text-brand">{t().sidebar.backToSessions}</Text>
          </View>
        </View>
      </If>
      <If when={rowOf(item(), "archived-empty")}>
        <Note testID="archived-empty" text={t().sidebar.archivedEmpty} />
      </If>
      <If when={rowOf(item(), "session")}>{(row) => <Session row={row()} />}</If>
      <If when={rowOf(item(), "dir")}>{(row) => <Dir row={row()} />}</If>
      <If when={rowOf(item(), "project")}>{(row) => <Project row={row()} />}</If>
      <If when={rowOf(item(), "hint")}>{(row) => <Note testID="working-empty" text={row().text} />}</If>
      <If when={rowOf(item(), "roster-empty")}>
        <View style={fold?.text}>
          <EmptyState size="inline" level={3} title={t().sidebar.rosterEmpty} hint={t().sidebar.rosterEmptyHint}>
            <Button testID="roster-empty-add-bot" variant="primary" onPress={() => env().onCreateBot()}>{t().sidebar.addBot}</Button>
            <Button testID="roster-empty-add-group" variant="secondary" onPress={() => env().onCreateGroup()}>{t().sidebar.addGroup}</Button>
          </EmptyState>
        </View>
      </If>
      <If when={rowOf(item(), "projects-empty")}>
        <View style={fold?.text}>
          <If
            when={env().installedProjectAgents().length > 0}
            else={
              <If
                when={env().checkingProjectAgents()}
                else={
                  <EmptyState size="inline" level={3} title={t().project.noInstalledAgents} hint={t().project.noInstalledAgentsHint}>
                    <Button testID="projects-empty-open-settings" variant="secondary" onPress={() => env().onOpenSettings()}>
                      {t().project.openAgentsSettings}
                    </Button>
                  </EmptyState>
                }
              >
                <Note testID="projects-empty-checking" text={t().project.checkingAgents} />
              </If>
            }
          >
            <EmptyState size="inline" level={3} title={t().project.emptyList} hint={t().project.emptyListHint}>
              <Each of={env().installedProjectAgents()} key={(agent) => agent}>
                {(agent, index) => (
                  <Button testID={`projects-empty-new-${agent()}`} variant={index() === 0 ? "primary" : "secondary"} onPress={() => env().onNewProject(agent())}>
                    {`${t().project.newWith(t().project.agentNames[agent()])}…`}
                  </Button>
                )}
              </Each>
              <If when={env().installedProjectAgents().some((agent) => PROJECT_AGENT_CAPS[agent].importable)}>
                <Button testID="projects-empty-import" variant="secondary" onPress={() => env().onImportProject()}>{t().project.importSession}</Button>
              </If>
            </EmptyState>
          </If>
        </View>
      </If>
    </>
  );

  return (
    <>
      <View ref={(node: ViewRef) => reorder.setWrapRef(node)} class="relative flex-1 min-h-0">
        <List
          ref={(node) => reorder.setListRef(node)}
          testID={props.testID ?? "session-list"}
          each={props.rows.slice()}
          keyExtractor={(row: ListRow) => row.key}
          estimatedItemSize={phone() ? 64 : 38}
          scrollbar={!phone()}
          desktop={{ windowDrag: true }}
          onScroll={(ev) => {
            dismissRailTips();
            reorder.onScroll(ev);
          }}
          class="flex-1 min-h-0"
          contentClass={props.contentClass ?? `px-2 pt-[4px] ${phone() ? "pb-[84px]" : "pb-3"}`}
        >
          {renderRow}
        </List>
        <If when={dropLine()}>
          {(line) => (
            <View
              testID="sidebar-drop-line"
              accessible={false}
              class="absolute flex-row items-center"
              style={{
                left: line().indented ? 20 : 8,
                right: 8,
                top: line().top - 3,
                height: 6,
                zIndex: 40,
                pointerEvents: "none",
              }}
            >
              <View accessible={false} class="w-[6px] h-[6px] rounded-full bg-brand shrink-0" />
              <View accessible={false} class="flex-1 h-[2px] bg-brand rounded-full -ml-[1px]" />
            </View>
          )}
        </If>
      </View>
      <If when={dragGhost()}>
        {(ghost) => {
          const at = () => ghostPlacement(ghost(), ghostSize(), viewportSize());
          return (
            <Overlay class="left-0 top-0 right-0 bottom-0" style={{ pointerEvents: "none" }}>
              <View
                testID="sidebar-drag-ghost"
                accessible={false}
                onLayout={(ev) => ghostSize.set({ width: ev.bounds.size.width, height: ev.bounds.size.height })}
                class="absolute max-w-[240px] flex-row items-center gap-[5px] px-2 py-[3px] rounded-(--radius-sm) bg-pane border border-line"
                style={{ left: at().x, top: at().y, boxShadow: shadow("drag"), pointerEvents: "none" }}
              >
                <If when={ghost().isDir}>
                  <Icon name="folder" size={12} class="tint-ink-secondary shrink-0" />
                </If>
                <Text class="text-[12px] font-medium text-ink line-clamp-1">{ghost().label}</Text>
              </View>
            </Overlay>
          );
        }}
      </If>
    </>
  );
}
