/**
 * The window (`Shell.svelte`'s markup): onboarding until it is done, then the sidebar (or its rail,
 * folded), the main column and the preview beside it, and every layer over them. State and the
 * ways back live in `shell-state.ts`; this file only lays them out.
 *
 * Three layouts, as the Svelte grid had them:
 * - **wide** (a desktop window wider than 680 points): sidebar column, the workbench, the preview
 *   column. Every conversation, board, map and file is a workbench tab (`PaneContentHost`).
 * - **hosted tablet** (the phone's web build in a wide window): the sidebar column beside a main
 *   column that shows one page at a time, like the phone.
 * - **narrow** (a phone, or a narrow window): the roster fills the window and a page (a
 *   conversation, the calendar, spending, the remote screen) covers it while it is open, with the
 *   bottom bar on the roster's own pages.
 *
 * Not here, against the Svelte: `ImageCopy` (one DOM listener for every picture's right click;
 * NSH pictures carry their own `ImageContextMenu`), the pages' slide transitions and focus
 * restoring. A conversation dragged from the sidebar comes onto the workbench through
 * `session-drag.ts`; the interface profile is applied from `shell-state.ts` (ADR 0108).
 */
import { FILE_DROP_SESSION_ID, parseMailtoUrl, type LivePageRecord, type SessionSummary } from "@real-bot/protocol";
import { cleanup, computed, effect, host, PanResponder, platform, safeArea, Text, untracked, View } from "nsh";
import { snapshot } from "../../lib/reactive";
import { isSessionPinned } from "../../m/sidebar/pinned-sessions.ts";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { registerInAppMailtoHandler } from "../../m/open-link.ts";
import { updateChecker } from "../../m/update-checker.svelte.ts";
import { activateTab, focusLeaf, replaceTabParams } from "../../m/workbench/layout-tree.ts";
import { provideMenuCommands } from "../workbench/menu-commands";
import type { WorkbenchTab } from "../../m/workbench/layout-types.ts";
import { contentOfTab, contentToParams } from "../../m/workbench/pane-content.ts";
import { paneMin } from "../../m/workbench/pane-mins.ts";
import { classifySession, isFileDropSession } from "../../m/sidebar/session-groups.ts";
import { runtime } from "../../runtime";
import { Button } from "../Button";
import { RoutineCalendar } from "../calendar/RoutineCalendar";
import { BotDmDialog } from "../chat/BotDmDialog";
import { ChatHeader } from "../chat/ChatHeader";
import { ChatStage } from "../chat/ChatStage";
import { FileDropPane } from "../filedrop/FileDropPane";
import { ChatTabLabel } from "../chat/ChatTabLabel";
import { PaneChatBar, type PaneBarAction } from "../chat/PaneChatBar";
import { ProjectChat } from "../chat/ProjectChat";
import { Icon } from "../Icon";
import { GitPane, MailPane } from "../lazy-views";
import { MobileNavigation } from "../MobileNavigation";
import { Onboarding } from "../Onboarding";
import { ArtifactPreview } from "../overlays/ArtifactPreview";
import { DangerDialog } from "../overlays/DangerDialog";
import { RemoteScreenPane } from "../overlays/RemoteScreenPane";
import { TerminalPage } from "../overlays/TerminalPage";
import { ShellPreview } from "../overlays/ShellPreview";
import { TaskTrace } from "../overlays/TaskTrace";
import { WorkspaceExplorer } from "../overlays/WorkspaceExplorer";
import { SessionSettingsDrawer } from "../panels/SessionSettingsDrawer";
import { GlobalSearch } from "../search/GlobalSearch";
import { CallEditor } from "../settings/CallEditor";
import { SettingsModal } from "../lazy-views";
import { CreateBotSheet } from "../sidebar/CreateBotSheet";
import { CreateGroupSheet } from "../sidebar/CreateGroupSheet";
import { ProjectOpeningNotice } from "../sidebar/ProjectOpeningNotice";
import { ProjectSessionSheet } from "../sidebar/ProjectSessionSheet";
import { SessionContextMenu } from "../sidebar/SessionContextMenu";
import type { MenuAt } from "../sidebar/SessionRow";
import { Sidebar } from "../sidebar/Sidebar";
import { SidebarRail } from "../sidebar/SidebarRail";
import type { LivePageToList, ToolsLivePages } from "../sidebar/ToolsLivePageMenu";
import { livePageName } from "../../m/pages/livepage-lists.ts";
import { setLivePagesState } from "../../m/pages/livepage-state-actions.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { LoopsHeld } from "../interface/motion";
import { FoldMotionHere } from "../sidebar/fold-motion";
import { SpendOverlay } from "../spend/SpendOverlay";
import { ToastHost } from "../ToastHost";
import { UsageWidget } from "../usage/UsageWidget";
import { webTabMetaOf } from "../../m/workbench/web-tab-meta.svelte.ts";
import { NewPaneMenu } from "../workbench/NewPaneMenu";
import { PaneContentHost } from "../workbench/PaneContentHost";
import { PaneTabLabel } from "../workbench/PaneTabLabel";
import { WebPane } from "../workbench/WebPane";
import type { TabAction } from "../workbench/types";
import { Workbench, type WorkbenchApi } from "../workbench/Workbench";
import { WorkspaceDragGhost } from "../WorkspaceDragGhost";
import { bindShellKeys } from "./shell-keys";
import { createSessionDrag } from "./session-drag";
import { createShellState, type ShellState } from "./shell-state";
import { provideBackChain } from "../../platform/page-route";
import { WINDOW_CHROME } from "../../m/window-chrome";
import { windowGlass } from "../glass";

/** The sidebar's grip: 3 points either side of its edge's first column, so the edge can be aimed at. */
const SPLIT_GRIP = 7;
/** How many pages each section of the tools' 活页 level shows; the rest are a search away in a pane's +. */
const TOOLS_LIVE_PAGES_MAX = 8;

export function Shell() {
  const s = createShellState();
  // The phone's Back walks this before history (`platform/page-route.ts`).
  cleanup(provideBackChain(s));
  // Bound before any child mounts: a layer's own Escape, bound later, wins while it is open.
  bindShellKeys(s);
  return (
    <If when={!s.showOnboarding()} else={<Onboarding holding={s.onboardingHeld()} onHoldingChange={(on) => s.onboardingHeld.set(on)} onDismiss={() => s.dismissedOnboarding.set(true)} />}>
      <ShellBody s={s} />
    </If>
  );
}

function ShellBody(props: { s: ShellState }) {
  const s = props.s;
  const t = () => s.t();
  const snapshot = () => s.snapshot();
  const artifact = s.artifact;
  const workbench = s.workbench;
  // The pane menu's layout commands on Windows and Linux (`workbench/menu-commands.ts`).
  provideMenuCommands(workbench.runMenuCommand);
  // Probe whether the connected daemon supports integrated mail (ADR 0125) so UI stays gated against older daemons.
  effect(() => {
    const api = runtime.connection === "connected" ? runtime.client : null;
    untracked(() => void mailStore.probeSupport(api));
  });

  async function openIncomingMailUrl(rawUrl: string): Promise<boolean> {
    const trimmed = rawUrl.trim();
    const api = runtime.client;
    if (!api || !mailStore.supported()) return false;
    await mailStore.ensureLoaded(api);
    const acc = mailStore.accounts()[0];
    if (trimmed.toLowerCase().startsWith("mailto:")) {
      const parsed = parseMailtoUrl(trimmed);
      if (!parsed) return false;
      if (!acc) {
        runtime.openSettings();
        showToast(t().mail.emptyAccountsDesc);
        return true;
      }
      const draft = await api.createMailDraft({
        account_id: acc.id,
        to: parsed.to.map((address) => ({ name: "", address })),
        cc: parsed.cc.map((address) => ({ name: "", address })),
        bcc: parsed.bcc.map((address) => ({ name: "", address })),
        subject: parsed.subject,
        text_body: parsed.body,
      });
      if (s.wide()) workbench.openGuarded({ kind: "mail-compose", draftId: draft.id });
      else runtime.openMailCompose(draft.id);
      return true;
    }
    if (trimmed.toLowerCase().startsWith("file://") && trimmed.toLowerCase().endsWith(".eml")) {
      if (!acc) {
        runtime.openSettings();
        showToast(t().mail.emptyAccountsDesc);
        return true;
      }
      const filePath = decodeURIComponent(trimmed.replace(/^file:\/\//i, ""));
      try {
        await api.importMailFile({ account_id: acc.id, format: "eml", file_path: filePath });
        if (s.wide()) workbench.openGuarded({ kind: "mail" });
        else runtime.openMail();
        void mailStore.refreshThreads(api);
        showToast(t().mail.importMbox);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), { tone: "error" });
      }
      return true;
    }
    return false;
  }

  // Route `mailto:` links clicked inside the app into our compose pane (ADR 0125).
  registerInAppMailtoHandler(async (mailto) => {
    const api = runtime.client;
    if (!api || !mailStore.supported()) return true;
    await mailStore.ensureLoaded(api);
    const acc = mailStore.accounts()[0];
    if (!acc) {
      runtime.openSettings();
      showToast(t().mail.emptyAccountsDesc);
      return true;
    }
    const draft = await api.createMailDraft({
      account_id: acc.id,
      to: mailto.to.map((address) => ({ name: "", address })),
      cc: mailto.cc.map((address) => ({ name: "", address })),
      bcc: mailto.bcc.map((address) => ({ name: "", address })),
      subject: mailto.subject,
      text_body: mailto.body,
    });
    if (s.wide()) workbench.openGuarded({ kind: "mail-compose", draftId: draft.id });
    else runtime.openMailCompose(draft.id);
    return true;
  });
  cleanup(() => registerInAppMailtoHandler(null));

  // Receive external `mailto:` and `.eml` launches forwarded by macOS `DeskfolkNshAppDelegate` (including cold start).
  effect(() => {
    if (platform.os !== "macos" || !host.available() || !mailStore.supported()) return;
    const drain = () => {
      void host
        .call("shell.take_mail_open_urls", null)
        .then(async (urls) => {
          if (!Array.isArray(urls)) return;
          for (const u of urls) {
            if (typeof u === "string") await openIncomingMailUrl(u);
          }
        })
        .catch(() => undefined);
    };
    drain();
    return host.on("shell.event.mail_open_url", () => drain());
  });
  /** A conversation pulled out of the roster onto the workbench: only where the workbench is. */
  const sessionDrag = createSessionDrag({ source: workbench.sessionDragSource, titleOf: s.titleOf });
  /**
   * The tools' 可接回 rows under 终端: the running terminals no tab shows, named as their tabs would
   * be. Read only while that level is open; the list changes with every layout commit.
   */
  const reattachTerminals = () => workbench.untabbedTerminals.map((row) => ({ id: row.id, name: workbench.terminalName(row), cwd: row.cwd }));
  /** The tools' 活页 level: the newest few of 可接回 and 已关闭 (ADR 0120, addendum 1); the rest are in a pane's +. */
  const toolsLivePages = (): ToolsLivePages => {
    const lp = t().livepage;
    const listed = (row: LivePageRecord, closed: boolean): LivePageToList => {
      const session = workbench.sessionName(row.session_id);
      return { id: row.id, name: livePageName(row, lp.title), meta: closed ? lp.closedMeta(session) : session, path: row.path };
    };
    const open = workbench.reattachableLivePages;
    const closed = workbench.closedLivePages;
    const find = (ids: readonly string[]) => workbench.livePageList.filter((row) => ids.includes(row.id));
    return {
      reattachable: open.slice(0, TOOLS_LIVE_PAGES_MAX).map((row) => listed(row, false)),
      reattachableMore: Math.max(0, open.length - TOOLS_LIVE_PAGES_MAX),
      closed: closed.slice(0, TOOLS_LIVE_PAGES_MAX).map((row) => listed(row, true)),
      closedMore: Math.max(0, closed.length - TOOLS_LIVE_PAGES_MAX),
      canRemove: workbench.livePageStatesOn,
      onOpen: (id) => {
        const [row] = find([id]);
        if (row) workbench.openLivePage(row);
      },
      onRemove: (ids) => void workbench.removeLivePages(find(ids)),
      onClearClosed: () => void workbench.removeLivePages(workbench.closedLivePages),
    };
  };
  /** Opening a live page from the phone/narrow list page (`LivePagesPage`). */
  const openLivePageSheet = (record: LivePageRecord) => {
    artifact.openArtifactPath(record.path, undefined, null, false, null, null, record.session_id);
  };
  /** Ending a live page from its phone/narrow sheet header: close it and move it to 已关闭. */
  const endLivePageSheet = (records: readonly LivePageRecord[]) => {
    artifact.closeArtifactPreview();
    void setLivePagesState(
      {
        api: runtime.client,
        listOn: snapshot().livePageListOn,
        t: t().livepage,
        say: (text) => showToast(text, { tone: "error" }),
      },
      records,
      "closed",
    );
  };
  /** Opening a live page's source conversation from its phone/narrow sheet header. */
  const openLivePageSession = (sessionId: string) => {
    artifact.closeArtifactPreview();
    void runtime.selectSession(sessionId);
  };
  /** A page covers the roster on a phone while one is open. */
  const pageOpen = () => Boolean(runtime.routinesOpen || runtime.mailOpen || runtime.spendOpen || runtime.terminalOpen || runtime.screenOpen || runtime.gitOpen || runtime.webOpen || s.selected());
  /** A phone's page covers the roster: its avatars' loops hold still under it (`LoopsHeld`). */
  const rosterCovered = () => !s.sidebarColumn() && pageOpen();

  const openMenuAt = (at: MenuAt, session: SessionSummary) => {
    const fake = { preventDefault() {}, stopPropagation() {}, clientX: at.x, clientY: at.y } as unknown as MouseEvent;
    s.sessionMenu.openContextMenu(fake, session);
  };

  let originWidth = 0;
  const sidebarPan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      originWidth = s.sidebarWidth();
      s.sidebarDragging.set(true);
    },
    onPanResponderMove: (_e, g) => s.resizeSidebar(originWidth, g.dx),
    onPanResponderRelease: () => s.endSidebarResize(),
    onPanResponderTerminate: () => s.endSidebarResize(),
    onPanResponderTerminationRequest: () => false,
  });

  /**
   * Beside the phone layout the sidebar and the gutters around the cards are one ground; on a
   * window with material only part of it covers the glass, so the glass shows through (`glass.ts`).
   */
  const ground = () => (s.narrow() ? "bg-sidebar-bg" : windowGlass ? "bg-ground-glass" : "bg-ground");
  /** Beside the workbench the column is ground, each pane its own card; on macOS the tabs' centre line meets the lights' (26 pt). */
  const mainTop = () => (WINDOW_CHROME !== "mac" ? 0 : 6);
  /** How far past the sidebar's frame the content's edge is: a docked pane's card stands 4 points in (its `mx-1`). */
  const sidebarSeam = () => (s.wide() ? 4 : 0);

  return (
    <View
      class={`flex-1 min-h-0 min-w-0 ${ground()}`}
      onLayout={(e) => {
        s.shellWidth.set(e.bounds.size.width);
        s.shellHeight.set(e.bounds.size.height);
      }}
    >
      <WorkspaceDragGhost />
      <ToastHost />
      <View class="flex-1 min-h-0 flex-row">
        {/*
          * The sidebar: a column (or its rail) beside the main column, or the whole roster on a phone.
          * One frame holds either: as a column its width is the rail's or the sidebar's, and folding
          * eases it between the two (`toggleSidebar`). While it folds the frame holds both, each drawn
          * at its own width and cut at the frame's edge, the rail over the sidebar's left edge, and
          * the sidebar's words, its icons and the rail's icons each move their own way
          * (`sidebar-fold.ts`).
          */}
        <View
          testID="shell-sidebar-frame"
          class="h-full min-h-0"
          classList={{ "flex-1": !s.sidebarColumn(), "overflow-hidden": s.sidebarColumn() }}
          style={s.sidebarColumn() ? { width: s.sidebarFrameWidth() } : undefined}
        >
          <FoldMotionHere.Provider value={s.foldMotion}>
            <If when={s.sidebarListShown()}>
              <LoopsHeld.Provider value={rosterCovered}>
                <View
                  testID="shell-sidebar"
                  class="h-full min-h-0"
                  classList={{ "flex-1": !s.sidebarColumn() }}
                  style={s.sidebarColumn() ? { width: s.sidebarWidth(), ...s.foldMotion.sidebar, pointerEvents: s.sidebarLeaving() ? "none" : "auto" } : undefined}
                >
                  <Sidebar
                    selected={s.selected()}
                    pinnedSessionIds={s.pinnedSessionIds()}
                    searchOpen={s.searchOpen()}
                    onOpenSearch={s.openGlobalSearch}
                    createMenuOpen={s.createMenuOpen()}
                    onCreateMenuOpenChange={(open) => s.createMenuOpen.set(open)}
                    toolsMenuOpen={s.toolsMenuOpen()}
                    onToolsMenuOpenChange={(open) => s.toolsMenuOpen.set(open)}
                    workspaceOpen={runtime.workspaceOpen}
                    contextMenuSessionId={s.sessionMenu.contextMenu?.session.id ?? null}
                    renamingSessionId={s.sessionMenu.renamingSessionId}
                    phoneList={s.phoneList()}
                    onRenameSession={s.sessionMenu.finishRename}
                    onOpenContextMenu={openMenuAt}
                    onTogglePin={s.sessionMenu.handleMenuTogglePin}
                    onOpenProjectDir={(session) => void s.sessionMenu.handleMenuOpenProjectDir(session)}
                    onOpenProjectGit={(session, view) => s.sessionMenu.handleMenuShowGit(session, view)}
                    onToggleWorkspace={artifact.toggleWorkspaceExplorer}
                    onOpenRoutines={artifact.openRoutinesFromUi}
                    onOpenMail={mailStore.supported() ? (s.wide() ? () => workbench.openGuarded({ kind: "mail" }) : artifact.openMailFromUi) : null}
                    onOpenSpend={artifact.openSpendFromUi}
                    workbench={s.wide()}
                    onNewTerminal={() => void workbench.openNewTerminal(null)}
                    onNewWeb={platform.desktop && !runtime.hosted ? () => runtime.openWeb("") : null}
                    reattachTerminals={reattachTerminals()}
                    onReattachTerminal={workbench.reattachTerminal}
                    livePages={s.wide() ? toolsLivePages() : null}
                    onOpenLivePage={openLivePageSheet}
                    onOpenSettings={() => runtime.openSettings()}
                    onCreateBot={s.openCreateBot}
                    onCreateGroup={s.openCreateGroup}
                    onCollapse={s.sidebarColumn() ? s.toggleSidebar : undefined}
                    onHandle={(handle) => s.setSidebarHandle(handle)}
                    onDragSession={s.wide() ? sessionDrag.drag : undefined}
                  />
                </View>
              </LoopsHeld.Provider>
            </If>
            <If when={s.sidebarRailShown()}>
              <View
                testID="shell-rail"
                class="absolute top-0 bottom-0 left-0"
                style={{ width: s.railWidth, pointerEvents: s.railLeaving() ? "none" : "auto" }}
              >
                <SidebarRail
                  pinnedSessionIds={s.pinnedSessionIds()}
                  toolsMenuOpen={s.toolsMenuOpen()}
                  onToolsMenuOpenChange={(open) => s.toolsMenuOpen.set(open)}
                  workspaceOpen={runtime.workspaceOpen}
                  contextMenuSessionId={s.sessionMenu.contextMenu?.session.id ?? null}
                  onOpenContextMenu={(e, session) => openMenuAt({ x: e.pagePosition.x, y: e.pagePosition.y }, session)}
                  onExpand={s.toggleSidebar}
                  onOpenSearch={s.openGlobalSearch}
                  onToggleWorkspace={artifact.toggleWorkspaceExplorer}
                  onOpenRoutines={artifact.openRoutinesFromUi}
                  onOpenMail={mailStore.supported() ? (s.wide() ? () => workbench.openGuarded({ kind: "mail" }) : artifact.openMailFromUi) : null}
                  onOpenSpend={artifact.openSpendFromUi}
                  workbench={s.wide()}
                  onNewTerminal={() => void workbench.openNewTerminal(null)}
                  onNewWeb={platform.desktop && !runtime.hosted ? () => runtime.openWeb("") : null}
                  reattachTerminals={reattachTerminals()}
                  onReattachTerminal={workbench.reattachTerminal}
                  livePages={s.wide() ? toolsLivePages() : null}
                  onOpenLivePages={s.openLivePagesFromRail}
                  onOpenArchived={s.openArchivedFromRail}
                  onOpenSettings={() => runtime.openSettings()}
                  onDragSession={s.wide() ? sessionDrag.drag : undefined}
                  folding={s.sidebarFolding()}
                />
              </View>
            </If>
          </FoldMotionHere.Provider>
        </View>
        <If when={!s.sidebarHidden() && s.sidebarColumn()}>
          {/*
            * The sidebar has no edge of its own: where it meets the content is the card's edge. The
            * grip lies on that edge and takes no room in the row; pointed at or in hand it draws a
            * 2-point line in the brand across the edge, short of either end. Held, it stays lit while the pointer runs off the grip.
            */}
          <View
            testID="sidebar-split"
            accessibilityLabel={t().sidebar.resize}
            class="h-full cursor-col-resize group"
            style={{ width: SPLIT_GRIP, marginLeft: sidebarSeam() - 3, marginRight: 3 - sidebarSeam() - SPLIT_GRIP, zIndex: 5 }}
            {...sidebarPan.panHandlers}
          >
            <View
              accessible={false}
              class={`absolute rounded-[1px] ${s.sidebarDragging() ? "bg-brand" : "bg-transparent group-hover:bg-brand"}`}
              style={{ left: 2, width: 2, top: 12, bottom: 12, pointerEvents: "none" }}
            />
          </View>
        </If>
        {/* The main column: the workbench on a desktop; one page at a time elsewhere. */}
        <If when={s.sidebarColumn() || pageOpen()}>
          <View
            testID="shell-main"
            class="min-w-0 min-h-0"
            classList={{ "flex-1": s.sidebarColumn(), "absolute inset-0": !s.sidebarColumn(), "bg-pane": !s.wide(), "mr-1 mb-1": s.wide() }}
            style={!s.sidebarColumn() ? { zIndex: 10 } : s.wide() ? { marginTop: mainTop() } : undefined}
          >
            <If when={s.wide()} else={<MainPages s={s} />}>
              <ShellWorkbench s={s} onApi={sessionDrag.setApi} />
            </If>
          </View>
        </If>
        <ShellPreview
          wide={s.wide()}
          locale={snapshot().settings.locale === "en" ? "en" : "zh"}
          botsById={s.botsById()}
          artifact={artifact}
          onPane={(pane) => s.setPreviewPane(pane)}
          shellWidth={() => s.shellWidth()}
          sessionName={workbench.sessionName}
          onOpenSession={openLivePageSession}
          onEndLivePage={endLivePageSheet}
        >
          {(p) => (
            <ArtifactPreview
              attachment={p.attachment}
              relpath={p.relpath}
              siblings={p.siblings}
              api={p.api}
              workspacePath={p.workspacePath}
              forceTree={p.forceTree}
              noTree={p.noTree}
              taskId={p.taskId}
              projectDir={p.projectDir}
              target={p.target}
              sheet={p.sheet}
              livePageHead={p.livePageHead}
              livePageTitle={p.livePageTitle}
              annotations={p.annotations}
              annotationFocusId={p.annotationFocusId}
              annotationFileKey={p.annotationFileKey}
              bots={p.bots}
              locale={p.locale}
              sessions={p.sessions}
              viewedSessionId={p.viewedSessionId}
              onLoadAnnotations={p.onLoadAnnotations}
              onCreateAnnotation={p.onCreateAnnotation}
              onPatchAnnotation={p.onPatchAnnotation}
              onDeleteAnnotation={p.onDeleteAnnotation}
              onSendAnnotations={p.onSendAnnotations}
              onOpenTerminal={p.onOpenTerminal}
              onClose={p.onClose}
              onSelect={p.onSelect}
              onSelectWorkspacePath={p.onSelectWorkspacePath}
              ref={p.ref}
            />
          )}
        </ShellPreview>
      </View>
      {/* The phone's bottom bar: narrow windows only (the Svelte hid it above 680 points by CSS).
          Under settings' list the settings dialog draws it, as this one is under the dialog. */}
      <If when={s.narrow() && s.mobileNavigationVisible() && !runtime.settingsOpen}>
        <MobileNavigation
          active={s.mobileDestination()}
          updateAvailable={updateChecker.updateVisible}
          filesUnread={s.mobileFilesUnread()}
          onFilesMenu={(at) => {
            const drop = s.sessionsById().get(FILE_DROP_SESSION_ID);
            if (drop) openMenuAt(at, drop);
          }}
          onNavigate={s.navigateMobile}
        />
      </If>
      <ShellLayers s={s} />
    </View>
  );
}

/** The narrow and hosted main column: one page, the first of these that is open. */
function MainPages(props: { s: ShellState }) {
  const s = props.s;
  const t = () => s.t();
  // The terminal before the conversation: opening it leaves the conversation selected underneath.
  const gitSession = () => {
    const id = runtime.gitSessionId ?? s.selected()?.id ?? null;
    const row = id ? (s.sessionsById().get(id) ?? null) : null;
    return row?.kind === "project" && row.project_dir ? row : null;
  };
  // Deep-linked `?s=<bot-or-deleted>&o=git` seeds `gitOpen` before the snapshot arrives; once
  // connected, close Git cleanly if the target is not a valid project session.
  effect(() => {
    if (runtime.gitOpen && runtime.connection === "connected" && !gitSession()) {
      untracked(() => runtime.closeGit());
    }
  });
  const page = () =>
    runtime.routinesOpen
      ? "routines"
      : runtime.mailOpen
        ? "mail"
        : runtime.spendOpen
          ? "spend"
          : runtime.terminalOpen
            ? "terminal"
            : runtime.screenOpen && runtime.client?.kind === "remote"
              ? "screen"
              : runtime.gitOpen
                ? "git"
                : runtime.webOpen
                  ? "web"
                  : s.selected()
                    ? "chat"
                    : null;
  return (
    <View class="flex-1 min-h-0 min-w-0">
      <If when={page() === "routines"}>
        <RoutineCalendar onClose={() => runtime.closeRoutines()} />
      </If>
      <If when={page() === "mail"}>
        <MailPane
          host="page"
          threadId={runtime.mailThreadId}
          onSelectThread={(tid) => (runtime.mailThreadId = tid)}
          composeDraftId={runtime.mailComposeDraftId}
          onOpenCompose={(draftId) => runtime.openMailCompose(draftId)}
          onCloseCompose={() => runtime.closeMailCompose()}
          onClose={() => runtime.closeMail()}
        />
      </If>
      <If when={page() === "spend"}>
        <SpendOverlay backLabel={t().common.back} />
      </If>
      <If when={page() === "terminal"}>
        <TerminalPage />
      </If>
      <If when={page() === "screen" ? runtime.client : null}>
        {(api) => <RemoteScreenPane api={api() as unknown as Parameters<typeof RemoteScreenPane>[0]["api"]} onClose={() => runtime.closeRemoteScreen()} />}
      </If>
      <If when={page() === "git"}>
        <If
          when={gitSession()}
          else={
            <View testID="git-page-loading" class="flex-1 min-h-0 bg-pane">
              <View
                class="flex-row items-center px-[4px] border-b border-line shrink-0"
                style={{ paddingTop: safeArea().top, height: 48 + safeArea().top }}
              >
                <View
                  role="button"
                  testID="git-page-back"
                  accessibilityLabel={t().common.back}
                  onPress={() => runtime.closeGit()}
                  class="cursor-pointer select-none items-center justify-center w-[44px] h-[44px] rounded-(--radius-control-sm) active:bg-row-hover"
                >
                  <Icon name="chevron-left" size={20} class="tint-ink-secondary" />
                </View>
                <Text class="text-[16px] font-semibold text-ink px-[6px]">{t().git.title}</Text>
              </View>
              <View class="flex-1 items-center justify-center p-6">
                <Text class="text-[13px] text-ink-muted">{t().git.loading}</Text>
              </View>
            </View>
          }
        >
          {(session) => (
            <GitPane
              host="page"
              sessionId={session().id}
              projectDir={session().project_dir!}
              view={runtime.gitParams.view}
              worktree={runtime.gitParams.worktree}
              repo={runtime.gitParams.repo}
              pickerNonce={runtime.gitParams.pickerNonce}
              onClose={() => runtime.closeGit()}
              onChangeParams={(patch) => runtime.updateGitPageParams(session().project_dir!, patch)}
              onOpenArtifact={(relpath, att, messageId, forceTree, taskId, siblings, sid) =>
                s.artifact.openArtifactPath(relpath, att, messageId, forceTree, taskId, siblings, sid ?? session().id)
              }
            />
          )}
        </If>
      </If>
      <If when={page() === "web"}>
        <WebPane host="page" url={runtime.webUrl ?? ""} onClose={() => runtime.closeWeb()} />
      </If>
      <If when={page() === "chat" ? s.selected() : null}>
        {(selected) => (
          <View testID="conversation" class="flex-1 min-h-0 min-w-0">
            <If
              when={selected().id === FILE_DROP_SESSION_ID}
              else={
                <>
                  <ChatHeader
                    selected={selected()}
                    pinnedSessionIds={s.pinnedSessionIds()}
                    onTogglePin={s.togglePin}
                    onToggleSessionSettings={s.toggleSessionSettings}
                    onCreateBot={s.openCreateBot}
                    onShowOnboarding={() => s.dismissedOnboarding.set(false)}
                  />
                  <If
                    when={selected().kind === "project"}
                    else={
                      <ChatStage
                        selected={selected()}
                        onOpenProfile={(botId) => s.openProfile(botId)}
                        onOpenArtifact={(relpath, att, messageId, forceTree) => s.artifact.openArtifactPath(relpath, att, messageId, forceTree)}
                        onCreateBot={s.openCreateBot}
                      />
                    }
                  >
                    <ProjectChat selected={selected()} onOpenArtifact={(relpath, att, messageId) => s.artifact.openArtifactPath(relpath, att, messageId)} />
                  </If>
                </>
              }
            >
              <FileDropPane
                selected={selected()}
                narrow
                pinnedSessionIds={s.pinnedSessionIds()}
                onTogglePin={s.togglePin}
                onToggleSessionSettings={s.toggleSessionSettings}
                onShowOnboarding={() => s.dismissedOnboarding.set(false)}
                onOpenProfile={(botId) => s.openProfile(botId)}
                onOpenArtifact={(relpath, att, messageId, forceTree) => s.artifact.openArtifactPath(relpath, att, messageId, forceTree)}
                onCreateBot={s.openCreateBot}
              />
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

/** The desktop's workbench, with every tab's body, label, bar and menus. */
function ShellWorkbench(props: { s: ShellState; onApi: (api: WorkbenchApi) => void }) {
  const s = props.s;
  const t = () => s.t();
  const workbench = s.workbench;
  /**
   * The layout as plain objects: the mirrored workbench keeps it in a deep `state()`, and `Each`
   * over a reactive proxy's arrays draws nothing (PORTING.md). Every change replaces the whole
   * layout (the tree's operations are pure), so the top-level read is the one to follow.
   */
  const layout = computed(() => snapshot(workbench.layout));
  /** What a conversation's tab offers: pin, its job, its map, its settings (a project: its map). Drawn in the tab's bar and under its ⋯. */
  const chatBarActions = (leafId: string, tab: WorkbenchTab): PaneBarAction[] => {
    const content = contentOfTab(tab);
    if (content?.kind !== "chat") return [];
    const session = s.sessionsById().get(content.sessionId);
    if (session?.kind === "project") {
      const actions: PaneBarAction[] = [
        { id: "map", label: t().taskmap.open, icon: "minimap", run: () => workbench.openGuarded({ kind: "map", sessionId: session.id }, leafId) },
      ];
      if (session.project_dir) {
        actions.unshift({
          id: "git",
          label: t().git.title,
          icon: "git-branch",
          run: () => workbench.openGuarded({ kind: "git", sessionId: session.id, projectDir: session.project_dir! }, leafId),
        });
      }
      return actions;
    }
    if (!session || isFileDropSession(session)) return [];
    const pinned = isSessionPinned(s.pinnedSessionIds(), session.id);
    return [
      { id: "pin", label: pinned ? t().top.unpin : t().top.pin, icon: "pin", active: pinned, run: () => s.togglePin(session.id) },
      {
        id: "trace",
        label: t().plan.segmentTrace,
        icon: "hierarchy",
        run: () => workbench.openGuarded({ kind: "trace", sessionId: session.id, taskId: null, focus: null, focusNonce: null }, leafId),
      },
      { id: "map", label: t().taskmap.open, icon: "minimap", run: () => workbench.openGuarded({ kind: "map", sessionId: session.id }, leafId) },
      {
        id: "settings",
        label: classifySession(session) === "group" ? t().top.groupSettings : t().top.botSettings,
        icon: "settings",
        active: Boolean(content.side && !content.side.botId),
        run: () => {
          workbench.commitLayout(activateTab(focusLeaf(workbench.layout, leafId), leafId, tab.id));
          s.togglePaneSettings(session.id);
        },
      },
    ];
  };

  /** The same actions for the workbench's ⋯ menu, which draws a picture rather than naming one. */
  const chatTabActions = (leafId: string, tab: WorkbenchTab): TabAction[] =>
    chatBarActions(leafId, tab).map((action) => {
      const name = action.icon;
      return { ...action, icon: name ? () => <Icon name={name} filled={action.id === "pin" && action.active === true} /> : undefined };
    });

  const settingsSide = (sessionId: string, botId: string | null) => <SessionSettings s={s} beside={{ sessionId, botId }} />;

  return (
    <Workbench
      layout={layout()}
      mins={paneMin}
      wide={true}
      onApi={props.onApi}
      tabName={workbench.paneTitle}
      tabActions={chatTabActions}
      onLayout={workbench.commitLayout}
      onViewport={workbench.setViewport}
      onFloatAdjusted={workbench.rememberFloat}
      onActivate={(leafId, tabId) => workbench.commitLayout(activateTab(workbench.layout, leafId, tabId))}
      onCloseTab={workbench.onPaneCloseTab}
      onCloseTabs={workbench.onPaneCloseTabs}
      onClosePane={workbench.onPaneClose}
      tabBody={(tab, leafId) => (
        <PaneContentHost
          tab={tab}
          leafId={leafId}
          onOpenProfile={s.openProfile}
          onOpenArtifact={(relpath, att, messageId, forceTree, taskId, siblings, sessionId) =>
            s.artifact.openArtifactPath(relpath, att, messageId, forceTree, taskId, siblings, sessionId, leafId)
          }
          onRemoveTab={workbench.onPaneCloseTab}
          onBindTerminal={workbench.bindTerminalTab}
          onUpdateContent={(content) => workbench.commitLayout(replaceTabParams(workbench.layout, leafId, tab.id, contentToParams(content)))}
          onOpenContent={(content) => workbench.openGuarded(content, leafId)}
          sessionName={workbench.sessionName}
          onEndLivePage={workbench.endLivePage}
          onOpenWebTab={(url, opts) => workbench.openWebTabInLeaf(leafId, url, opts)}
          onPreviewPane={workbench.trackPreviewPane}
          onJump={s.jumpToTrace}
          onCloseSide={s.closePaneSide}
          settingsSide={settingsSide}
          chatBar={(barTab, barLeaf) => {
            // Read inside the `If`, not here: the pane calls this in a tracked insert, and the tab's
            // params and the session list read here made the bar again on every layout commit and
            // every session update (each streamed line updates its session's last message).
            const session = () => {
              const content = contentOfTab(barTab);
              return content?.kind === "chat" ? s.sessionsById().get(content.sessionId) : undefined;
            };
            return (
              <If when={session()} else={<View />}>
                {(row) => <PaneChatBar session={row()} actions={chatBarActions(barLeaf, barTab)} />}
              </If>
            );
          }}
          onCreateBot={s.openCreateBot}
        />
      )}
      tabLabel={(tab) => {
        // Read inside the `If`, as the chat bar's: here, in the strip's tracked insert, they made the
        // label again on every layout commit and every session update.
        const session = () => {
          const content = contentOfTab(tab);
          return content?.kind === "chat" ? s.sessionsById().get(content.sessionId) : undefined;
        };
        return (
          <If
            when={session()}
            else={
              <PaneTabLabel
                kind={contentOfTab(tab)?.kind ?? null}
                title={workbench.paneTitle(tab)}
                favicon={webTabMetaOf(tab.id)?.favicon ?? null}
              />
            }
          >
            {(row) => <ChatTabLabel session={row()} title={workbench.paneTitle(tab)} />}
          </If>
        );
      }}
      emptyLead={() => (
        <View class="flex-row gap-2">
          <Button variant="primary" icon="user-plus" onPress={s.openCreateBot}>
            {t().sidebar.addBot}
          </Button>
          <Button variant="secondary" icon="users" onPress={s.openCreateGroup}>
            {t().sidebar.addGroup}
          </Button>
        </View>
      )}
      menuActions={(leafId, query, close) => <NewPaneMenu workbench={workbench} leafId={leafId} query={query} onPick={close} />}
    />
  );
}

/** A conversation's settings: the drawer over the shell (`beside` null) or beside a workbench tab. */
function SessionSettings(props: { s: ShellState; beside: { sessionId: string; botId: string | null } | null }) {
  const s = props.s;
  return (
    <SessionSettingsDrawer
      beside={props.beside}
      narrow={s.narrow()}
      botsById={s.botsById()}
      sessionsById={s.sessionsById()}
      danger={s.danger}
      openProfile={s.openProfile}
      closePaneSide={s.closePaneSide}
      selected={s.selected()}
      selectedKind={s.selectedKind()}
      nestedProfile={s.nestedProfile()}
      profileBot={s.profileBot()}
      closeNestedProfile={s.closeNestedProfile}
      closeCurrentDrawerScreen={s.closeCurrentDrawerScreen}
      onProfilePane={(pane) => s.setProfilePane(pane ?? null)}
      profileFailed={s.profileFailed()}
      onProfileFailedChange={(v) => s.profileFailed.set(v)}
      paneMobileDetail={s.paneMobileDetail()}
      onPaneMobileDetailChange={(v) => s.paneMobileDetail.set(v)}
      groupDetail={s.groupDetail()}
      onGroupDetailChange={(v) => s.groupDetail.set(v)}
    />
  );
}

/** Everything over the shell: the job page, the workspace, the drawers, dialogs, sheets and menus. */
function ShellLayers(props: { s: ShellState }) {
  const s = props.s;
  const t = () => s.t();
  const snapshot = () => s.snapshot();
  const artifact = s.artifact;
  return (
    <>
      <If when={runtime.traceOpen ? s.selected() : null}>
        {(selected) => (
          <TaskTrace
            api={runtime.client}
            taskId={runtime.traceTaskId || null}
            line={runtime.traceLine}
            focus={runtime.traceFocus}
            focusToken={runtime.traceFocusToken}
            sessionId={runtime.traceSessionId || selected().id}
            activeSessionId={selected().id}
            sessions={snapshot().sessions}
            bots={snapshot().bots}
            providers={snapshot().providers}
            youLabel={t().common.you}
            deletedLabel={t().top.deleted}
            workspacePath={snapshot().settings.workspace_path}
            reloadToken={runtime.traceReload}
            onClose={() => runtime.closeTrace()}
            onJump={s.jumpFromTracePage}
            onOpenArtifact={artifact.openArtifactPath}
            holds={snapshot().holdsOn ? snapshot().holds : null}
            onStop={(choice) => runtime.stopScope(choice.scope, choice.id, runtime.traceSessionId || selected().id)}
            onLift={(hold) => runtime.liftHold(hold.id)}
            controlsDisabled={runtime.connection !== "connected"}
            onOpenRoles={(id) => runtime.openRoles(null, id)}
            onTask={(id) => {
              if (runtime.traceTaskId !== id) runtime.traceTaskId = id;
            }}
            callEditor={(role) => <CallEditor role={role} />}
          />
        )}
      </If>
      <If when={runtime.workspaceOpen}>
        <WorkspaceExplorer
          api={runtime.client}
          workspacePath={snapshot().settings.workspace_path}
          selected={runtime.workspaceSelected}
          onClose={artifact.closeWorkspaceExplorer}
          onOpenSettings={() => s.navigateMobile("settings")}
          onOpenTerminal={artifact.openTerminalFromWorkspace}
          onSelect={artifact.openWorkspaceFile}
          onHandle={(handle) => s.setWorkspacePane(handle)}
        >
          {(p) => (
            <ArtifactPreview
              attachment={null}
              relpath={p.relpath}
              siblings={[]}
              api={p.api}
              workspacePath={p.workspacePath}
              mode="workspace"
              onClose={p.onClose}
              onSelect={() => {}}
              onSelectWorkspacePath={p.onSelectWorkspacePath}
              onOpenTerminal={p.onOpenTerminal}
              ref={p.ref}
            />
          )}
        </WorkspaceExplorer>
      </If>
      <SessionSettings s={s} beside={null} />
      <If when={s.settingsEverOpened()}>
        <SettingsModal
          mobileSettingsDetail={s.mobileSettingsDetail()}
          onMobileSettingsDetailChange={(v) => s.mobileSettingsDetail.set(v)}
          saveFailed={s.saveFailed()}
          onSaveFailedChange={(v) => s.saveFailed.set(v)}
          providerEditor={s.providerEditor()}
          onProviderEditorChange={(v) => s.providerEditor.set(v)}
          confirmingProvider={s.danger.dangerConfirm?.kind === "provider"}
          confirmingIndependent={s.danger.confirmingIndependent}
          onConfirmingIndependentChange={(v) => (s.danger.confirmingIndependent = v)}
          patchImmediate={s.patchImmediate}
          openDeleteProviderConfirm={(id) => s.danger.openDeleteProviderConfirm(id)}
          closeSettings={s.closeSettings}
          workbench={s.wide()}
          onHandle={(handle) => s.setSettingsHandle(handle)}
          // Not tied to `settingsOpen`: leaving settings through the bar, the dialog goes as it came
          // (no head, no fade) instead of fading out with its head back for a moment.
          mobileNavigation={
            s.narrow() && s.mobileNavigationVisible()
              ? { active: s.mobileDestination(), updateAvailable: updateChecker.updateVisible, filesUnread: s.mobileFilesUnread(), onNavigate: s.navigateMobile }
              : null
          }
        />
      </If>
      <If when={s.dangerConfirmCopy()}>
        {(dangerCopy) => (
          <DangerDialog
            copy={dangerCopy()}
            onDismiss={() => s.danger.dismissDangerConfirm()}
            busy={Boolean(s.danger.dangerConfirm?.running)}
            optionChecked={s.danger.dangerConfirm?.eraseQuotes ?? false}
            onOptionChange={(checked) => s.danger.setDangerOption(checked)}
            onConfirm={() => void s.danger.confirmDanger()}
          />
        )}
      </If>
      <If when={runtime.createBotOpen}>
        <CreateBotSheet onClose={() => (runtime.createBotOpen = false)} />
      </If>
      <If when={runtime.createProjectOpen}>
        <ProjectSessionSheet mode={runtime.createProjectMode} agent={runtime.createProjectAgent} onClose={() => (runtime.createProjectOpen = false)} />
      </If>
      <ProjectOpeningNotice />
      <If when={runtime.createGroupOpen}>
        <CreateGroupSheet bots={s.visibleBots()} onClose={() => (runtime.createGroupOpen = false)} />
      </If>
      <If when={s.botDmSession()}>
        {(session) => (
          <BotDmDialog
            session={session()}
            onClose={() => runtime.closeBotDm()}
            onOpenProfile={(botId) => {
              runtime.closeBotDm();
              s.openProfile(botId);
            }}
            onOpenArtifact={(relpath, att, messageId, forceTree) => {
              runtime.closeBotDm();
              artifact.openArtifactPath(relpath, att, messageId, forceTree);
            }}
            onCreateBot={s.openCreateBot}
          />
        )}
      </If>
      <If when={s.sessionMenu.contextMenu}>
        {(menu) => (
          <SessionContextMenu
            session={menu().session}
            botsById={s.botsById()}
            isPinned={isSessionPinned(s.pinnedSessionIds(), menu().session.id)}
            x={menu().x}
            y={menu().y}
            onClose={s.sessionMenu.closeContextMenu}
            onTogglePin={() => s.sessionMenu.handleMenuTogglePin(menu().session.id)}
            onViewInfo={() => void s.sessionMenu.handleMenuViewInfo(menu().session)}
            onClearHistory={() => s.sessionMenu.handleMenuClearHistory(menu().session)}
            onToggleArchive={() => void s.sessionMenu.handleMenuToggleArchive(menu().session)}
            onDelete={() => s.sessionMenu.handleMenuDelete(menu().session)}
            onShowJobView={() => void s.sessionMenu.handleMenuShowJobView(menu().session)}
            onShowMap={runtime.paneOpener ? () => s.sessionMenu.handleMenuShowMap(menu().session) : undefined}
            onShowGit={() => s.sessionMenu.handleMenuShowGit(menu().session)}
            onOpenProjectDir={() => void s.sessionMenu.handleMenuOpenProjectDir(menu().session)}
            onOpenProjectTerminal={() => s.sessionMenu.handleMenuOpenProjectTerminal(menu().session)}
            onRename={s.sidebarHidden() ? undefined : () => s.sessionMenu.handleMenuRename(menu().session)}
          />
        )}
      </If>
      <If when={s.searchOpen()}>
        <GlobalSearch onClose={s.closeGlobalSearch} onSelect={s.selectSearchHit} />
      </If>
      {/* Every agent's usage, floating over a wide window (ADR 0080); a phone has the page in Tools. */}
      <If when={!s.narrow()}>
        <UsageWidget />
      </If>
    </>
  );
}

