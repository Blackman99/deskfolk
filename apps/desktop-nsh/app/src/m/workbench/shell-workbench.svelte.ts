import { derived, effect, state } from "../../lib/reactive";
/**
 * The desktop workbench cluster: the layout itself, its localStorage persistence, the effects
 * that keep it in step with the selected conversation and the live snapshot, and the pane-open /
 * terminal-tab / window-menu plumbing that acts on it.
 *
 * Lives beside `Shell.svelte` rather than inside it so the shell's own script can stay about the
 * three-column skeleton. Everything here is wired to one Shell instance: the constructor
 * takes getters for whatever it needs to read from that instance, and never snapshots them.
 */
import { untrack } from "../../lib/reactive";
import { isLivePageHtmlFilename, type LivePageRecord, type SessionSummary, type Terminal } from "@real-bot/protocol";
import type { Copy } from "../copy.ts";
import type { MessengerRuntime } from "../runtime.svelte.ts";
import { classifySession, youBotPeer } from "../sidebar/session-groups.ts";
import { projectDirLabel } from "../sidebar/project-groups.ts";
import { isOutsideProjectBundle, projectDirOf } from "../overlays/artifact-lookup.ts";
import { spendCopyFor } from "../spend/spend-copy.ts";
import { orderTerminals, statusLabel, terminalNames } from "../overlays/terminals.ts";
import { hideDesktopWindow, listenToWindow } from "../desktop-shell.ts";
import {
  activateTab,
  addTab,
  allLeaves,
  closeLeaf as closeWorkbenchPane,
  closeTab as closeWorkbenchTab,
  closeTabs as closeWorkbenchTabs,
  emptyLayout,
  emptyLayout as freshLayout,
  focusLeaf,
  leafById,
  replaceTabParams,
  splitLeaf,
} from "./layout-tree.ts";
import { healLayout, loadWorkbenchLayout, saveWorkbenchLayout } from "./workbench-layout.ts";
import { contentOfTab, contentsEqual, PANE_KIND_SET, tabFor, type PaneContent } from "./pane-content.ts";
import { paneMin, WB_FALLBACK_MIN } from "./pane-mins.ts";
import type { FloatFrame, Rect, WorkbenchLayout, WorkbenchTab } from "./layout-types.ts";
import {
  activeSessionId,
  chatDragSource,
  dropDuplicateBoundTabs,
  existingTarget,
  findBound,
  findKind,
  openContent,
  stampProjectPreviews,
  type OpenOptions,
  type PlaceContext,
} from "./pane-open.ts";
import { canSplit, computeGeometry, neighbourLeaf } from "./layout-geometry.ts";
import { endedTerminalsClosed } from "./terminal-tabs.ts";
import { clampFrame, frameForOpen, stepPastFloats } from "./float-frame.ts";
import { loadFloatFrames, openKindOf, rememberFloatFrame } from "./open-placement.ts";
import { webUrlLabel } from "./external-link-open.ts";
import { clearWebTabMeta, webTabMetaOf } from "./web-tab-meta.svelte.ts";
import { clearLivePageTabTitle, livePageTabTitleOf } from "../pages/livepage-tab-meta.svelte.ts";
import { clearLivePageUiState } from "../pages/livepage-state.svelte.ts";
import { claimLivePageAutoOpen } from "../pages/livepage-auto-open.ts";
import { livePageAutoOpen } from "../pages/livepage-auto-open-store.svelte.ts";
import { closedLivePages, knownLivePages, livePagePathsIn, livePageRecordsFor, reattachableLivePages } from "../pages/livepage-lists.ts";
import { setLivePagesState } from "../pages/livepage-state-actions.ts";
import { showToast } from "../toast.svelte.ts";
import { baseName } from "../paths.ts";
import { openPlacements } from "./open-placement-store.svelte.ts";
import type { PreviewHandle } from "./preview-context.ts";
import type { IncomingTab } from "./tab-drag.ts";
import {
  MENU_COMMANDS,
  applyCommand,
  type CommandContext,
  type WorkbenchCommand,
} from "./workbench-commands.ts";

export type ShellWorkbenchDeps = {
  runtime: () => MessengerRuntime;
  wide: () => boolean;
  shellWidth: () => number;
  shellEl: () => HTMLElement | null;
  sessionsById: () => ReadonlyMap<string, SessionSummary>;
  titleOf: (session: SessionSummary) => string;
  t: () => Copy;
};

export class ShellWorkbench {
  private readonly getRuntime: () => MessengerRuntime;
  private readonly getWide: () => boolean;
  private readonly getShellWidth: () => number;
  private readonly getShellEl: () => HTMLElement | null;
  private readonly getSessionsById: () => ReadonlyMap<string, SessionSummary>;
  private readonly titleOf: (session: SessionSummary) => string;
  private readonly getT: () => Copy;

  #layout$s = state<WorkbenchLayout>(loadWorkbenchLayout() ?? emptyLayout("wb-root"));
	get layout(): WorkbenchLayout { return this.#layout$s.get(); }
	set layout(value: WorkbenchLayout) { this.#layout$s.set(value); }
  /** The workbench's own box as it last measured it; until then, the shell's. */
  private viewport: Rect | null = null;
  private paneSeq = 0;
  private selectionInitialized = false;
  private spendInitialized = false;
  /** The previews on screen, by tab, so one holding an unsaved edit can be asked before it turns. */
  private readonly previewPanes = new Map<string, PreviewHandle>();

  constructor(deps: ShellWorkbenchDeps) {
    this.getRuntime = deps.runtime;
    this.getWide = deps.wide;
    this.getShellWidth = deps.shellWidth;
    this.getShellEl = deps.shellEl;
    this.getSessionsById = deps.sessionsById;
    this.titleOf = deps.titleOf;
    this.getT = deps.t;

    /**
     * The two directions the conversation and the arrangement follow each other.
     *
     * Each tracks only its own side. Tracking both makes them fight — the same shape of bug the
     * URL effects in `+page.svelte` carry a comment about — and each is a no-op once the two
     * already agree, so they settle rather than ping-pong.
     */
    effect(() => {
      if (!this.getWide()) return;
      const runtime = this.getRuntime();
      const id = runtime.selectedId;
      const restoring = !this.selectionInitialized;
      this.selectionInitialized = true;
      if (!id) return;
      untrack(() => {
        const leaf = leafById(this.layout, this.layout.focus.leafId);
        const active = leaf?.tabs.find((tab) => tab.id === leaf.activeTabId);
        // A remembered tool tab is in front of the URL's underlying conversation.
        if (restoring && active && active.kind !== "chat") return;
        if (activeSessionId(this.layout) === id) return;
        const content: PaneContent = { kind: "chat", sessionId: id };
        this.commitLayout(openContent(this.layout, content, this.openOptions(content)));
      });
    });

    /**
     * Terminal tabs name sessions the snapshot does not carry, so the list is read as soon as the
     * workbench is connected — and again after a reconnect — rather than when a terminal opens.
     */
    effect(() => {
      const runtime = this.getRuntime();
      if (!this.getWide() || runtime.connection !== "connected") return;
      untrack(() => void runtime.refreshTerminals());
    });

    /** Drop tabs whose conversation or terminal has gone, the way pinned rows are cleaned. */
    effect(() => {
      const runtime = this.getRuntime();
      const live = {
        sessionIds: new Set(runtime.snapshot.sessions.map((row) => row.id)),
        // A Bot↔Bot direct is read in its popup, never in a tab: one a saved layout kept goes (ADR 0091). A consultant has no tab either (ADR 0116).
        botDirectIds: new Set(runtime.snapshot.sessions.filter((row) => ["bot-bot", "consultant"].includes(classifySession(row))).map((row) => row.id)),
        terminalIds: runtime.terminalsLoaded ? new Set(runtime.terminals.map((row) => row.id)) : null,
        knownKinds: PANE_KIND_SET,
      };
      const sessions = runtime.snapshot.sessions;
      // Only a bound on the window: the workbench keeps its floating panes inside its own box. A
      // guessed height here pulled up, on the next snapshot, any pane left lower than it allowed.
      const viewport = {
        x: 0,
        y: 0,
        width: this.getShellWidth(),
        height: untrack(() => this.getShellEl()?.clientHeight) || Number.POSITIVE_INFINITY,
      };
      untrack(() => {
        // A project's sessions share one preview: one saved per session names its project first, then folds.
        const healed = dropDuplicateBoundTabs(
          stampProjectPreviews(
            healLayout(this.layout, live, viewport, WB_FALLBACK_MIN, this.freshPaneId()),
            (sessionId) => projectDirOf(sessions, sessionId),
          ),
          this.freshPaneId,
        );
        if (healed !== this.layout) this.commitLayout(healed);
      });
    });

    /**
     * While the workbench is on, every "open this" in the app lands in a pane rather than in a
     * full-screen layer. Cleared below the breakpoint, where those layers are still the app.
     *
     * The terminal page is a phone screen. A wide window opens a terminal tab instead, and a tab
     * stays out of the address, so a page left open while the window grows leaves the address too.
     */
    effect(() => {
      const runtime = this.getRuntime();
      if (!this.getWide() || !runtime.terminalOpen) return;
      untrack(() => runtime.closeTerminal());
    });

    effect(() => {
      const runtime = this.getRuntime();
      if (!this.getWide()) {
        runtime.paneOpener = null;
        runtime.openSessionIds = null;
        runtime.shownSessionIds = null;
        runtime.livePageAutoOpener = null;
        return;
      }
      // What each pane has in front: the conversations the held-lines trim keeps whole.
      runtime.shownSessionIds = () => {
        const ids = new Set<string>();
        for (const leaf of allLeaves(untrack(() => this.layout))) {
          const sid = leaf.tabs.find((tab) => tab.id === leaf.activeTabId)?.params.sessionId;
          if (sid) ids.add(sid);
        }
        return ids;
      };
      runtime.openSessionIds = () => {
        const ids = new Set<string>();
        for (const leaf of allLeaves(untrack(() => this.layout))) {
          for (const tab of leaf.tabs) {
            const sid = tab.params.sessionId;
            if (sid) ids.add(sid);
          }
        }
        return ids;
      };
      runtime.paneOpener = (content, sourceLeafId) => {
        untrack(() => {
          // A pane opens under a Bot↔Bot direct's popup, so the popup steps aside for it (ADR 0091).
          runtime.closeBotDm();
          // "The terminal", asked for without naming one, is the one you have if there is one.
          if (content.kind === "terminal" && !content.terminalId) void this.showTerminal();
          else this.openGuarded(this.ownSettings(this.underBotDirect(content)), sourceLeafId);
        });
      };
      runtime.livePageAutoOpener = (record) => {
        untrack(() => {
          // HTML live pages never auto-open; users always open them explicitly via the reply chip.
          if (isLivePageHtmlFilename(record.path)) return;
          const mode = livePageAutoOpen.mode;
          if (mode === "off" || !claimLivePageAutoOpen(record.id)) return;
          const content: PaneContent = { kind: "livepage", sessionId: record.session_id, path: record.path };
          const placement = mode === "tab" ? "tab" : mode === "side" ? "side-right" : "tab-background";
          const keepFocus = mode !== "tab";
          const sourceLeafId = findBound(this.layout, "chat", record.session_id)?.leafId ?? null;
          this.commitLayout(
            openContent(this.layout, content, {
              id: this.freshPaneId,
              placement,
              place: this.placeContext(),
              keepFocus,
              ...(sourceLeafId ? { sourceLeafId } : {}),
            }),
          );
        });
      };
      return () => {
        runtime.paneOpener = null;
        runtime.openSessionIds = null;
        runtime.shownSessionIds = null;
        runtime.livePageAutoOpener = null;
      };
    });

    /**
     * The native menu owns its accelerators on the Mac, so a command picked there is handed to the
     * page rather than guessed at by it (on Windows the page catches Ctrl+W itself and comes here
     * too — see `matchesCloseTab`).
     */
    effect(() => {
      if (!this.getWide()) return;
      return listenToWindow("pane-command", (id) => {
        if (typeof id === "string") this.runMenuCommand(id);
      });
    });

    /** URL restores and browser Back use the same singleton tab as the sidebar. */
    effect(() => {
      if (!this.getWide()) return;
      const runtime = this.getRuntime();
      const spend = runtime.spendOpen;
      const restoring = !this.spendInitialized;
      this.spendInitialized = true;
      untrack(() => {
        if (spend) {
          this.openGuarded({ kind: "spend" });
          return;
        }
        if (restoring) return;
        const leaf = leafById(this.layout, this.layout.focus.leafId);
        const tab = leaf?.tabs.find((candidate) => candidate.id === leaf.activeTabId);
        if (leaf && tab?.kind === "spend") {
          const selectedId = runtime.selectedId;
          if (selectedId) this.openGuarded({ kind: "chat", sessionId: selectedId });
          else this.onPaneCloseTab(leaf.id, tab.id);
        }
      });
    });

    /** Following the active pane keeps Stop, the composer and the URL pointing at one conversation. */
    effect(() => {
      if (!this.getWide()) return;
      const runtime = this.getRuntime();
      const id = activeSessionId(this.layout);
      const leaf = leafById(this.layout, this.layout.focus.leafId);
      const tab = leaf?.tabs.find((candidate) => candidate.id === leaf.activeTabId);
      untrack(() => {
        runtime.spendOpen = tab?.kind === "spend";
        // A Bot↔Bot direct is never the selection: selecting it opens its popup again (ADR 0091).
        if (id && runtime.selectedId !== id && !this.isBotDirect(id)) void runtime.selectSession(id, { preservePage: true });
      });
    });
  }

  private isBotDirect = (sessionId: string): boolean => {
    const session = this.getRuntime().snapshot.sessions.find((row) => row.id === sessionId);
    return session ? ["bot-bot", "consultant"].includes(classifySession(session)) : false;
  };

  /**
   * A file or a flow opened from a Bot↔Bot direct's popup belongs to the conversation under the
   * popup: a pane of the direct's own would select the direct, and that opens the popup again.
   */
  private underBotDirect = (content: PaneContent): PaneContent => {
    if (content.kind === "chat" || !("sessionId" in content) || !content.sessionId) return content;
    if (!this.isBotDirect(content.sessionId)) return content;
    const under = this.getRuntime().selectedId;
    if (content.kind === "preview") return { ...content, sessionId: under };
    return under ? { ...content, sessionId: under } : content;
  };

  freshPaneId = (): string => `wb-${Date.now().toString(36)}-${++this.paneSeq}`;

  /**
   * Every change to the arrangement comes through here. Taking a terminal's tab away (its ×, its
   * pane closed, Close Others, a replace, Reset Layout) never ends a shell that runs: it goes on
   * under 接回, and 结束会话 in the tab's head is what ends it. A session whose shell has already
   * ended is forgotten once no tab shows it (`endedTerminalsClosed`), since nothing is left to
   * carry on with. Healing drops only sessions the runtime no longer has, so it forgets nothing.
   */
  commitLayout = (next: WorkbenchLayout): void => {
    if (next === this.layout) return;
    const before = this.layout;
    this.layout = next;
    saveWorkbenchLayout(next);
    this.forgetEndedTerminals(before, next);
  };

  private forgetEndedTerminals(before: WorkbenchLayout, after: WorkbenchLayout): void {
    untrack(() => {
      const runtime = this.getRuntime();
      const ended = endedTerminalsClosed(before, after, runtime.terminalsLoaded ? runtime.terminals : null);
      for (const id of ended) void runtime.endTerminal(id);
    });
  }

  /** What a tab is called. The layout carries ids; the names come from what they point at. */
  paneTitle = (tab: WorkbenchTab): string => {
    const t = this.getT();
    const content = contentOfTab(tab);
    if (!content) return t.pane.title;
    switch (content.kind) {
      case "chat":
        return this.sessionName(content.sessionId);
      case "terminal": {
        const row = this.getRuntime().terminals.find((candidate) => candidate.id === content.terminalId);
        return row ? (this.terminalNamesById.get(row.id) ?? row.title) : t.terminal.title;
      }
      case "workspace":
        return content.selected ? (content.selected.split("/").pop() ?? t.sidebar.workspace) : t.sidebar.workspace;
      case "routines":
        return t.routines.title;
      case "spend":
        return spendCopyFor(this.getRuntime().snapshot.settings.locale === "en" ? "en" : "zh").title;
      case "usage":
        return t.usage.title;
      case "roles":
        return t.routing.tab;
      case "trace":
        return t.pane.flowOf(this.sessionName(content.sessionId));
      case "map":
        return t.pane.mapOf(this.sessionName(content.sessionId));
      case "git": {
        const base = projectDirLabel(content.projectDir);
        const suffix = content.worktree && content.worktree !== content.projectDir
          ? projectDirLabel(content.worktree)
          : content.repo && content.repo !== "."
            ? projectDirLabel(content.repo)
            : null;
        return t.pane.gitOf(suffix && suffix !== base ? `${base} · ${suffix}` : base);
      }
      case "preview":
        // A project's sessions share its preview, so it goes by the project's name rather than one of theirs —
        // except while it is showing an attachment bundle outside the project (such as multiple files in `inbox/`).
        if (content.projectDir && !isOutsideProjectBundle(content.projectDir, content.siblings)) {
          return t.pane.projectFolderOf(projectDirLabel(content.projectDir));
        }
        return content.sessionId ? t.pane.artifactsOf(this.sessionName(content.sessionId)) : t.pane.title;
      case "web":
        return webTabMetaOf(tab.id)?.title?.trim() || content.title?.trim() || webUrlLabel(content.url) || t.pane.newWeb;
      case "filedrop":
        return t.filedrop.sidePaneTitle;
      case "livepage":
        return livePageTabTitleOf(tab.id) || baseName(content.path) || t.livepage.title;
      case "mail":
        return t.mail.title;
      case "mail-compose":
        return t.mail.composeTitle;
    }
  };

  /** The conversation's own name, the same words its chat tab uses. */
  sessionName = (sessionId: string): string => {
    const runtime = this.getRuntime();
    const session = runtime.snapshot.sessions.find((row) => row.id === sessionId);
    return session ? this.titleOf(session) : this.getT().top.deleted;
  };

  /**
   * A direct conversation's own settings are its Bot's profile, however they were asked for — the
   * header's button or the Bot's avatar in the transcript. One spelling, so the header can tell
   * they are open and toggling them finds them.
   */
  ownSettings = (content: PaneContent): PaneContent => {
    if (content.kind !== "chat" || content.side?.kind !== "settings" || !content.side.botId) return content;
    const session = this.getSessionsById().get(content.sessionId);
    if (!session || classifySession(session) !== "you-bot" || youBotPeer(session) !== content.side.botId) {
      return content;
    }
    return { ...content, side: { kind: "settings", botId: null } };
  };

  /** A conversation pulled out of the list: its tab, where it has one, else a new tab for it. */
  sessionDragSource = (sessionId: string): IncomingTab => chatDragSource(this.layout, sessionId, this.freshPaneId);

  trackPreviewPane = (tabId: string, pane: PreviewHandle | null): void => {
    if (pane) this.previewPanes.set(tabId, pane);
    else this.previewPanes.delete(tabId);
  };

  /**
   * Open through the layout, asking first when this would turn a conversation's preview away
   * from a file with an unsaved edit. That preview is its conversation's only one, so "open
   * beside it instead" is not on offer; its own save / discard / cancel question decides.
   */
  openGuarded = (content: PaneContent, sourceLeafId?: string | null): void => {
    this.reviveLivePage(content);
    const open = () => this.commitLayout(openContent(this.layout, content, this.openOptions(content, sourceLeafId)));
    const at = existingTarget(this.layout, content);
    const pane = at ? this.previewPanes.get(at.tab.id) : undefined;
    const current = at ? contentOfTab(at.tab) : null;
    if (at && pane?.blocksClose() && !(current && contentsEqual(current, content))) {
      // Bring the question to where the keyboard is, then turn only once it is answered.
      this.commitLayout(activateTab(focusLeaf(this.layout, at.leafId), at.leafId, at.tab.id));
      pane.requestLeaveFromParent(open);
      return;
    }
    open();
  };

  /**
   * Fill a pane from its own empty state or its + menu: whatever you pick lands in that pane, as a
   * tab in front, whatever the placement for its kind — you already said where.
   */
  openInPane = (leafId: string, content: PaneContent): void => {
    this.reviveLivePage(content);
    const focused = focusLeaf(this.layout, leafId);
    this.commitLayout(openContent(focused, content, { id: this.freshPaneId }));
  };

  /**
   * A floating pane moved or resized by hand: the kind of window in front of it remembers the frame,
   * so it opens there the next time it opens floating.
   */
  rememberFloat = (leafId: string, frame: FloatFrame): void => {
    const pane = this.layout.floating.find((candidate) => candidate.leaf.id === leafId);
    const tab = pane?.leaf.tabs.find((candidate) => candidate.id === pane.leaf.activeTabId);
    const content = tab ? contentOfTab(tab) : null;
    if (content) rememberFloatFrame(this.openKind(content), frame);
  };

  /** What the workbench measured itself at, so a split or a float is sized against the real box. */
  setViewport = (viewport: Rect): void => {
    this.viewport = viewport;
  };

  /**
   * How a new tab for this content is placed: its kind's choice in the settings, against the
   * workbench as it is on screen.
   */
  openOptions = (content: PaneContent, sourceLeafId?: string | null): OpenOptions => ({
    id: this.freshPaneId,
    placement: openPlacements.get(this.openKind(content)),
    place: this.placeContext(),
    ...(sourceLeafId ? { sourceLeafId } : {}),
  });

  private openKind = (content: PaneContent) => openKindOf(content);

  private placeContext(): PlaceContext {
    // The workbench's measured box; before it has one, the shell's; before that (the shell's width
    // starts unbounded), a common desktop window, so the arithmetic below never meets Infinity.
    const usable = (box: Rect | null): box is Rect =>
      !!box && Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0;
    const shell = { x: 0, y: 0, width: this.getShellWidth(), height: this.getShellEl()?.clientHeight || 800 };
    const viewport = usable(this.viewport) ? this.viewport : usable(shell) ? shell : { x: 0, y: 0, width: 1280, height: 800 };
    const minOf = (content: PaneContent) => paneMin(tabFor(content, "measure"));
    return {
      neighbour: (layout, leafId, dir) => neighbourLeaf(computeGeometry(layout, viewport, paneMin), leafId, dir),
      fits: (layout, leafId, axis, content) => canSplit(layout, leafId, axis, viewport, paneMin, minOf(content)),
      floatFrame: (layout, content) => {
        // Where this kind was last left floating, pulled inside the window as it is now; else the middle.
        const min = minOf(content);
        const kept = loadFloatFrames()[this.openKind(content)];
        if (!kept) return frameForOpen(viewport, min, layout.floating.length);
        return stepPastFloats(clampFrame(kept, min, viewport), layout.floating.map((pane) => pane.frame), min, viewport);
      },
      holdsEdit: (tabId) => this.previewPanes.get(tabId)?.blocksClose() ?? false,
      kindOf: (content) => this.openKind(content),
    };
  }

  /**
   * A terminal tab is one shell. A new tab starts its own and is bound to it before it shows, so
   * two tabs are never the same terminal. If it cannot start one it opens anyway and says why.
   */
  openNewTerminal = async (leafId: string | null): Promise<void> => {
    const created = await this.getRuntime().startTerminal();
    const content: PaneContent = {
      kind: "terminal",
      terminalId: created?.id ?? null,
      cwd: created?.cwd ?? null,
    };
    if (leafId && leafById(this.layout, leafId)) this.openInPane(leafId, content);
    else this.commitLayout(openContent(this.layout, content, this.openOptions(content)));
  };

  /**
   * Opens a web link (`target="_blank"`, `window.open()`, Cmd+Click, middle-click) as a new tab
   * directly beside the active tab in `leafId`, just like Chrome — either in front or in the
   * background without stealing focus.
   */
  openWebTabInLeaf = (leafId: string, url: string, opts?: { background?: boolean }): void => {
    const leaf = leafById(this.layout, leafId);
    if (!leaf) {
      this.openGuarded({ kind: "web", url });
      return;
    }
    const activeIdx = leaf.activeTabId ? leaf.tabs.findIndex((t) => t.id === leaf.activeTabId) : -1;
    const insertAt = activeIdx >= 0 ? activeIdx + 1 : leaf.tabs.length;
    const nextTab = tabFor({ kind: "web", url }, this.freshPaneId());
    const activate = !opts?.background;
    let next = addTab(this.layout, leafId, nextTab, insertAt, activate);
    if (activate) next = focusLeaf(next, leafId);
    this.commitLayout(next);
  };

  /**
   * A session no tab shows (`untabbedTerminals`), in a tab where a new terminal would open: the
   * tools' 接回, which has no pane of its own to open into.
   */
  reattachTerminal = (terminalId: string): void => {
    const cwd = this.getRuntime().terminals.find((row) => row.id === terminalId)?.cwd || null;
    const content: PaneContent = { kind: "terminal", terminalId, cwd };
    this.commitLayout(openContent(this.layout, content, this.openOptions(content)));
  };

  /** Whether the tab in front of the focused pane, the one the keyboard is in, is a terminal. */
  terminalInFront = (): boolean => {
    const leaf = leafById(this.layout, this.layout.focus.leafId);
    return leaf?.tabs.find((tab) => tab.id === leaf.activeTabId)?.kind === "terminal";
  };

  /** Reopen the nearest terminal tab, creating a shell when none is open. */
  showTerminal = async (): Promise<void> => {
    const open = findKind(this.layout, "terminal");
    if (open) {
      this.commitLayout(activateTab(focusLeaf(this.layout, open.leafId), open.leafId, open.tab.id));
      return;
    }
    await this.openNewTerminal(null);
  };

  /**
   * Sessions no tab shows: one whose tab or pane was closed, one the phone started, or one Reset
   * Layout left running. Closing a tab never stops its shell, so what is still there has to be
   * reachable from where you open things — to carry on with, or to end from its tab's head.
   */
  #untabbedTerminals$s = derived<Terminal[]>(() => {
    const shown = new Set(
      allLeaves(this.layout)
        .flatMap((leaf) => leaf.tabs)
        .filter((tab) => tab.kind === "terminal")
        .map((tab) => tab.params.terminalId),
    );
    return orderTerminals(this.getRuntime().terminals.filter((row) => !shown.has(row.id)));
  });
	get untabbedTerminals(): Terminal[] { return this.#untabbedTerminals$s.get(); }

  #terminalNamesById$s = derived<Map<string, string>>(() => terminalNames(this.getRuntime().terminals));
	get terminalNamesById(): Map<string, string> { return this.#terminalNamesById$s.get(); }

  /** A session's name, and how it ended when it has. */
  terminalName = (row: Terminal): string => {
    const name = this.terminalNamesById.get(row.id) ?? row.title;
    const status = statusLabel(row, this.getT());
    return status ? `${name} · ${status}` : name;
  };

  /**
   * The live pages on the desktop's lists (ADR 0120, addendum 1): the runtime's, newest shown first.
   * An older runtime keeps no list; then the pages of the conversations opened so far stand in, all
   * open, so 接回 still finds them.
   */
  #livePageList$s = derived<LivePageRecord[]>(() => {
    const snapshot = this.getRuntime().snapshot;
    return snapshot.livePageListOn ? snapshot.livePageList : [...snapshot.livePages].reverse();
  });
	get livePageList(): LivePageRecord[] { return this.#livePageList$s.get(); }

  /** Whether pages can be ended and removed here: the runtime keeps their states. */
  get livePageStatesOn(): boolean { return this.getRuntime().snapshot.livePageListOn; }

  /** 可接回: open pages no tab shows, newest shown first. */
  #reattachableLivePages$s = derived<LivePageRecord[]>(() => reattachableLivePages(this.livePageList, livePagePathsIn(this.layout)));
	get reattachableLivePages(): LivePageRecord[] { return this.#reattachableLivePages$s.get(); }

  /** 已关闭: pages ended with 结束, the latest first. */
  #closedLivePages$s = derived<LivePageRecord[]>(() => closedLivePages(this.livePageList));
	get closedLivePages(): LivePageRecord[] { return this.#closedLivePages$s.get(); }

  /** The records a page in a tab may stand for, a removed one included (`knownLivePages`). */
  private livePageRecordsOf = (sessionId: string | null, path: string): LivePageRecord[] =>
    livePageRecordsFor(knownLivePages(this.livePageList, this.getRuntime().snapshot.livePages), sessionId, path);

  private livePageDeps = () => {
    const runtime = this.getRuntime();
    return { api: runtime.client, listOn: runtime.snapshot.livePageListOn, t: this.getT().livepage, say: (text: string) => showToast(text, { tone: "error" }) };
  };

  /**
   * Opening a page makes it open again, wherever it was opened from — its chip, 接回, 已关闭: a page
   * on screen is never one you ended or removed. Not waited for; an older runtime has nothing to change.
   */
  private reviveLivePage(content: PaneContent): void {
    if (content.kind !== "livepage") return;
    untrack(() => {
      void setLivePagesState(this.livePageDeps(), this.livePageRecordsOf(content.sessionId, content.path), "open", { quiet: true });
    });
  }

  /** A page from the lists, in a tab where its kind opens (the tools' 接回 and 已关闭 have no pane of their own). */
  openLivePage = (record: LivePageRecord): void => {
    this.openGuarded({ kind: "livepage", sessionId: record.session_id, path: record.path });
  };

  /** A page from the lists into this pane (+ menu). */
  openLivePageInPane = (leafId: string, record: LivePageRecord): void => {
    this.openInPane(leafId, { kind: "livepage", sessionId: record.session_id, path: record.path });
  };

  /** 移除 and 清空已关闭: off the lists, saying their chips under the replies still open them. */
  removeLivePages = async (records: readonly LivePageRecord[]): Promise<boolean> => {
    const done = await setLivePagesState(this.livePageDeps(), records, "removed");
    if (done && records.length > 0) showToast(this.getT().livepage.removedToast, { tone: "info" });
    return done;
  };

  /**
   * 结束 in a page's head: its tab closes and the page moves to 已关闭. The tab goes first, so a page
   * whose state could not be written still lands somewhere you can reach — under 可接回.
   */
  endLivePage = (leafId: string, tabId: string, sessionId: string | null, path: string): void => {
    const records = this.livePageRecordsOf(sessionId, path);
    this.onPaneCloseTab(leafId, tabId);
    void setLivePagesState(this.livePageDeps(), records, "closed");
  };

  /** Write the session a terminal pane settled on back into its tab, so a restart comes back to it. */
  bindTerminalTab = (leafId: string, tabId: string, terminalId: string | null): void => {
    const runtime = this.getRuntime();
    const leaf = leafById(this.layout, leafId);
    const tab = leaf?.tabs.find((candidate) => candidate.id === tabId);
    if (!tab || tab.kind !== "terminal") return;
    if ((tab.params.terminalId ?? null) === terminalId) return;
    const cwd = (terminalId && runtime.terminals.find((row) => row.id === terminalId)?.cwd) || tab.params.cwd;
    const params: Record<string, string> = {};
    if (terminalId) params.terminalId = terminalId;
    if (cwd) params.cwd = cwd;
    this.commitLayout(replaceTabParams(this.layout, leafId, tabId, params));
  };

  /**
   * A command by its native-menu id. Closing a tab closes the one in front of you and, once there
   * is nothing left to close, asks the window to hide — which is what 关窗 has always meant.
   */
  runMenuCommand = (id: string): void => {
    if (id === "pane-reset") {
      this.commitLayout(freshLayout(this.freshPaneId()));
      return;
    }
    if (id === "view-spend") {
      this.getRuntime().openSpend();
      return;
    }
    // The menu bar icon's "Show all usage…".
    if (id === "view-usage") {
      this.getRuntime().openUsage();
      return;
    }
    if (id === "pane-close-tab" && allLeaves(this.layout).every((leaf) => leaf.tabs.length === 0)) {
      void hideDesktopWindow();
      return;
    }
    const command = MENU_COMMANDS[id];
    if (command) this.runWorkbenchCommand(command);
  };

  runWorkbenchCommand = (command: WorkbenchCommand): void => {
    if (command.kind === "close-pane") {
      this.onPaneClose(this.layout.focus.leafId);
      return;
    }
    this.commitLayout(
      applyCommand(this.layout, command, this.workbenchCommandContext(), (current, leafId, axis, side) =>
        splitLeaf(current, leafId, axis, side, [], { leaf: this.freshPaneId(), branch: this.freshPaneId() }),
      ),
    );
  };

  private workbenchCommandContext(): CommandContext {
    return {
      viewport: { x: 0, y: 0, width: this.getShellWidth(), height: this.getShellEl()?.clientHeight || 800 },
      mins: paneMin,
      ids: this.freshPaneId,
      newPaneMin: WB_FALLBACK_MIN,
    };
  }

  onPaneClose = (leafId: string): void => {
    const leaf = leafById(this.layout, leafId);
    if (!leaf) return;
    const blocked = leaf.tabs.find((tab) => this.previewPanes.get(tab.id)?.blocksClose());
    if (blocked) {
      const pane = this.previewPanes.get(blocked.id)!;
      this.commitLayout(activateTab(focusLeaf(this.layout, leafId), leafId, blocked.id));
      pane.requestLeaveFromParent(() => this.onPaneClose(leafId));
      return;
    }
    this.commitLayout(closeWorkbenchPane(this.layout, leafId, this.freshPaneId()));
  };

  onPaneCloseTab = (leafId: string, tabId: string): void => {
    clearWebTabMeta(tabId);
    clearLivePageTabTitle(tabId);
    clearLivePageUiState(tabId);
    this.commitLayout(closeWorkbenchTab(this.layout, leafId, tabId, this.freshPaneId()));
  };

  /** Close others, to the right, all: asked about first, like closing the pane, when one holds an unsaved edit. */
  onPaneCloseTabs = (leafId: string, tabIds: string[]): void => {
    const leaf = leafById(this.layout, leafId);
    if (!leaf) return;
    const blocked = leaf.tabs.find((tab) => tabIds.includes(tab.id) && this.previewPanes.get(tab.id)?.blocksClose());
    if (blocked) {
      const pane = this.previewPanes.get(blocked.id)!;
      this.commitLayout(activateTab(focusLeaf(this.layout, leafId), leafId, blocked.id));
      pane.requestLeaveFromParent(() => this.onPaneCloseTabs(leafId, tabIds));
      return;
    }
    for (const id of tabIds) {
      clearWebTabMeta(id);
      clearLivePageTabTitle(id);
      clearLivePageUiState(id);
    }
    this.commitLayout(closeWorkbenchTabs(this.layout, leafId, tabIds, this.freshPaneId()));
  };
}
