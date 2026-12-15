import { state } from "../../lib/reactive";
import {
  FILE_DROP_SESSION_ID,
  type AnnotationFilter,
  type ClientEvent,
  type Message,
  type SequencedEvent,
  type SessionDetail,
  type SessionSummary,
} from "@real-bot/protocol";
import { ApiError } from "../api.ts";
import { deepEqual } from "../deep-equal.ts";
import type { EventSync } from "../event-sync.ts";
import type { MessengerApi } from "../messenger-api.ts";
import type { NotificationCapabilities } from "../notifications/types.ts";
import type { KeptHistory, SessionView } from "../session-view.svelte.ts";
import { collectUntilMessage } from "../sidebar/search-jump.ts";
import { classifySession } from "../sidebar/session-groups.ts";
import { isLiveStatus } from "./transcript.ts";
import { selectionGate } from "./selection-gate.ts";
import type { Snapshot } from "../snapshot.ts";
import type { PaneContent } from "../workbench/pane-content.ts";
import { MAX_HELD_LINES, MAX_SHOWN_LINES, trimHeldLines } from "./held-lines.ts";

/**
 * What this sub-store reaches back into the runtime for, read at call time: the client and the
 * event reader a read rides on and the connection it belongs to, the snapshot a conversation's
 * history goes into, the conversation the app is pointed at and its view, the pages a selection
 * closes or puts back, and the event and annotation machinery a read hands its result to.
 * `selectSession` itself goes through the runtime too: a component or a test may replace it there.
 */
export interface SessionHistoryHost {
  readonly api: MessengerApi | null;
  readonly sync: EventSync | null;
  readonly connectionSeq: number;
  snapshot: Snapshot;
  selectedId: string | null;
  readonly activeView: SessionView | null;
  focusedTurnId: string | null;
  historyLoading: boolean;
  readonly notificationCapabilities: NotificationCapabilities;
  readonly spendOpen: boolean;
  readonly terminalOpen: boolean;
  readonly traceOpen: boolean;
  traceSessionId: string | null;
  threadOpen: boolean;
  sessionView(id: string): SessionView;
  selectSession(id: string, opts?: { messageId?: string; preservePage?: boolean }): Promise<void>;
  markSessionRead(id: string): Promise<void>;
  setHighlightedMessage(messageId: string | null, sessionId?: string): void;
  ingest(event: ClientEvent, frame?: SequencedEvent): void;
  /** Applies the events the socket brought that still wait (`connection/event-inbox.ts`). */
  flushEvents(): void;
  loadAnnotations(filter: AnnotationFilter & { target_session_id?: string }): Promise<void>;
  markDisconnected(): void;
  toPane(content: PaneContent): boolean;
  closeRoutines(): void;
  closeSpend(): void;
  closeTerminal(): void;
  closeRemoteScreen(): void;
  closeListPage(): void;
  closeGit(): void;
  readonly views: Map<string, SessionView>;
  readonly openSessionIds: (() => ReadonlySet<string>) | null;
  /** The conversations a pane shows now (each pane's tab in front), registered by the wide workbench. */
  readonly shownSessionIds: (() => ReadonlySet<string>) | null;
  forgetTurnCommands(turnIds: Iterable<string>): void;
  forgetAgentCalls(sessionId: string): void;
  forgetThreadSessions?(sessionIds: ReadonlySet<string>): void;
  closeSessionSettings(): void;
  openSpend(): void;
  openTerminal(): void;
}

/**
 * Selecting a conversation and reading its history: the detail read and the events that raced it,
 * paging further back, reaching a message a link names, and marking it read. `MessengerRuntime`
 * forwards every public method here under the same name, and reaches back in through
 * {@link SessionHistoryHost}.
 */
export class SessionHistory {
  constructor(private readonly host: SessionHistoryHost) {}

  private get sessionMessageNext(): string | null { return this.host.activeView?.messageNext ?? null; }
  private set sessionMessageNext(value: string | null) { const view = this.host.activeView; if (view) view.messageNext = value; }

  private get sessionDetailId(): string | null {
    const view = this.host.activeView;
    return view?.detailLoaded ? view.sessionId : null;
  }
  private set sessionDetailId(value: string | null) {
    const view = this.host.activeView;
    if (view) view.detailLoaded = value === view.sessionId;
  }

  sessionLoad = Promise.resolve();

  /**
   * The connection each conversation's history was read in. The event stream carries every
   * conversation's lines, not only the one selected, so a history read in this connection is still
   * current when it is selected again, and is not read again (a new connection, a gap or a link to a
   * message reads it again).
   */
  private readIn = new Map<string, number>();

  /**
   * LRU order of sessions whose full history was loaded into `snapshot.messages`. Sessions beyond
   * {@link MAX_CACHED_SESSIONS} that are not open in any pane and have no live turns are trimmed
   * back to their `last_message` so QuickJS memory stays bounded over long desktop sessions.
   */
  private readonly recentLoaded: string[] = [];

  /** Selections asked for so far: one that waited for its entry goes on only if none came after it. */
  private selections = 0;

  /** A trim of the conversations no pane shows, due a moment after new lines came in. */
  private trimTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * The Bot↔Bot direct open in its popup over the conversation you are in, or null (ADR 0091). It is
   * read there and nowhere else: never the selection, a pane or a row of the list.
   */
  #botDmSessionId$s = state<string | null>(null);
	get botDmSessionId(): string | null { return this.#botDmSessionId$s.get(); }
	set botDmSessionId(value: string | null) { this.#botDmSessionId$s.set(value); }

  /** A ledger or search link can outlive the conversation it names. */
  async openChat(id: string, opts?: { messageId?: string }): Promise<void> {
    if (!this.host.snapshot.sessions.some((session) => session.id === id)) return;
    await this.host.selectSession(id, opts);
  }

  async selectSession(id: string, opts?: { messageId?: string; preservePage?: boolean }): Promise<void> {
    // Every way to a Bot↔Bot direct — its entry under a message, search, a notification, a link —
    // opens its popup instead; going anywhere else puts the popup away.
    const target = this.host.snapshot.sessions.find((session) => session.id === id);
    if (target && classifySession(target) === "bot-bot") return this.openBotDm(target, opts);
    // A consultant has no page of its own: it opens from the row under the reply that asked it (ADR 0116).
    if (target && classifySession(target) === "consultant") return;
    // The phone's page writes the conversation's history entry before it shows (`selection-gate.ts`).
    // Of selections made while one waits, the last goes on.
    const asked = ++this.selections;
    const entry = selectionGate(id);
    if (entry) {
      await entry;
      if (asked !== this.selections) return;
    }
    this.botDmSessionId = null;
    const previousId = this.host.selectedId;
    const previousSpend = this.host.spendOpen;
    const previousTerminal = this.host.terminalOpen;
    if (!opts?.preservePage) {
      this.host.closeRoutines();
      this.host.closeSpend();
      this.host.closeTerminal();
      this.host.closeRemoteScreen();
      this.host.closeListPage();
      this.host.closeGit();
      // Selecting the conversation already underneath a pane must still bring it forward.
      if (this.host.selectedId === id) this.host.toPane({ kind: "chat", sessionId: id });
    }
    const api = this.host.api;
    const sync = this.host.sync;
    const view = this.host.sessionView(id);
    const connection = this.host.connectionSeq;
    const selection = ++view.loadSeq;
    const messageId = opts?.messageId;
    this.host.setHighlightedMessage(messageId ?? null, id);
    // The window stays open across conversations and follows the one on screen.
    if (this.host.traceOpen && this.host.selectedId !== id) this.host.traceSessionId = id;
    if (this.host.selectedId !== id) {
      this.host.closeGit();
      this.host.closeSessionSettings();
      this.host.threadOpen = false;
    }
    // A selected row may still have only summary data, not its history cursor.
    if (this.host.selectedId === id && this.sessionDetailId === id && messageId) {
      const revision = view.revision;
      await this.ensureMessageLoaded(id, messageId);
      if (this.host.api !== api || this.host.sync !== sync || this.host.connectionSeq !== connection ||
        selection !== view.loadSeq || this.host.selectedId !== id || revision !== view.revision) return;
      this.host.setHighlightedMessage(messageId, id);
      return;
    }
    this.host.selectedId = id;
    const current = !messageId && view.detailLoaded && this.readIn.get(id) === connection && Boolean(api && sync);
    const held = this.heldHistory(view, connection);
    if (!current) {
      this.sessionDetailId = null;
      this.sessionMessageNext = null;
    }
    // The reply you were aiming and the chips offered stay with the conversation, like its draft:
    // clicking into another pane is not leaving this one. Opening one drafts nothing: that is ✨.
    if (this.host.focusedTurnId) {
      const focused = this.host.snapshot.turns.find((turn) => turn.id === this.host.focusedTurnId);
      if (!focused || focused.session_id !== id) this.host.focusedTurnId = null;
    }
    if (!this.host.notificationCapabilities.bounded_read_v1) {
      this.host.snapshot = {
        ...this.host.snapshot,
        sessions: this.host.snapshot.sessions.map((s) =>
          s.id === id ? { ...s, unread_count: 0 } : s,
        ),
      };
    }
    if (!api || !sync) return;
    if (current) {
      // Read in this connection and kept current by its events since. A read of it still on its way
      // has gone stale with this selection and will not clear its own flag.
      view.historyLoading = false;
      if (!this.host.notificationCapabilities.bounded_read_v1) await this.host.markSessionRead(id);
      return;
    }
    this.host.historyLoading = true;
    this.sessionLoad = this.sessionLoad.catch(() => {}).then(async () => {
      if (selection !== view.loadSeq || this.host.connectionSeq !== connection ||
        this.host.api !== api || this.host.sync !== sync) return;
      // Everything received so far is applied before the cursor holds still: the read installs
      // over it and then applies only what came after its own watermark.
      this.host.flushEvents();
      sync.pause();
      let readingDetail = true;
      try {
        const detail = await api.sessionSnapshot(id);
        readingDetail = false;
        if (this.host.api !== api || this.host.sync !== sync) return;
        const ready = await sync.waitThrough(detail);
        if (this.host.api !== api || this.host.sync !== sync) return;
        if (!ready) throw new Error("event instance changed");
        const frames = sync.install();
        if (!frames) throw new Error("event gap");
        for (const frame of frames) this.host.ingest(frame.payload, frame);
        if (selection !== view.loadSeq || this.host.connectionSeq !== connection) return;
        const unread = this.host.notificationCapabilities.bounded_read_v1 ? detail.session.unread_count : 0;
        this.applySessionDetail(id, { ...detail.session, unread_count: unread }, detail.judgements, detail.live_pages ?? [], undefined, held);
        // Pulled, not in the snapshot: what was sent here, and what hangs on this conversation's
        // deliveries (drafts on a Bot↔Bot artifact live in your direct but belong to this view).
        // The file drop has no Bot, so nothing there can be annotated or annotated from.
        if (id !== FILE_DROP_SESSION_ID) {
          void this.host.loadAnnotations({ session_id: id });
          void this.host.loadAnnotations({ target_session_id: id });
        }
        for (const frame of frames) {
          if (frame.event_instance_id !== detail.event_instance_id) throw new Error("event instance changed");
          if (frame.seq > detail.watermark_seq) this.host.ingest(frame.payload, frame);
        }
        if (messageId) {
          const revision = view.revision;
          await this.ensureMessageLoaded(id, messageId);
          if (this.host.api !== api || this.host.sync !== sync || this.host.connectionSeq !== connection ||
            selection !== view.loadSeq || this.host.selectedId !== id || revision !== view.revision) return;
          this.host.setHighlightedMessage(messageId, id);
        }
        if (this.host.api !== api || this.host.sync !== sync || this.host.connectionSeq !== connection ||
          selection !== view.loadSeq || this.host.selectedId !== id) return;
        if (!this.host.notificationCapabilities.bounded_read_v1) {
          await this.host.markSessionRead(id);
        }
      } catch (error) {
        if (this.host.api !== api || this.host.sync !== sync) return;
        if (readingDetail && error instanceof ApiError && error.status === 404 && error.code === "not_found") {
          // Resume the event stream even when a stale ledger link has no detail to install.
          const frames = sync.install();
          if (!frames) { this.host.markDisconnected(); return; }
          const stillSelected = this.host.selectedId === id;
          for (const frame of frames) this.host.ingest(frame.payload, frame);
          if (stillSelected && selection === view.loadSeq) {
            this.host.selectedId = previousId && previousId !== id && this.host.snapshot.sessions.some((session) => session.id === previousId)
              ? previousId : null;
            if (previousSpend) this.host.openSpend();
            if (previousTerminal) this.host.openTerminal();
          }
          return;
        }
        this.host.markDisconnected();
      } finally {
        // Only the newest read of this conversation owns its flag; an older one must not clear it.
        if (selection === view.loadSeq && this.host.connectionSeq === connection) view.historyLoading = false;
      }
    });
    await this.sessionLoad;
  }

  closeBotDm(): void {
    this.botDmSessionId = null;
  }

  /**
   * The popup over the conversation on screen. Opened with nothing under it — a link, or a
   * notification on a window just opened — the conversation it came from goes under it first.
   */
  private async openBotDm(session: SessionSummary, opts?: { messageId?: string }): Promise<void> {
    const origin = session.origin_session_id;
    if (!this.host.selectedId && origin && this.host.snapshot.sessions.some((row) => row.id === origin)) {
      const entry = session.entry_message_id ?? session.origin_message_id;
      await this.host.selectSession(origin, entry ? { messageId: entry } : undefined);
    }
    this.botDmSessionId = session.id;
    await this.peekSession(session.id, opts);
  }

  /**
   * A conversation's history read beside the one selected, for its popup: the same read as a
   * selection, without moving the selection, a pane, the address or a page, and without marking it
   * read (a Bot↔Bot direct has nothing of yours to read).
   */
  private async peekSession(id: string, opts?: { messageId?: string }): Promise<void> {
    const api = this.host.api;
    const sync = this.host.sync;
    const view = this.host.sessionView(id);
    const connection = this.host.connectionSeq;
    const selection = ++view.loadSeq;
    const messageId = opts?.messageId;
    const held = this.heldHistory(view, connection);
    this.host.setHighlightedMessage(messageId ?? null, id);
    if (!api || !sync) return;
    view.historyLoading = true;
    const stale = () => this.host.api !== api || this.host.sync !== sync ||
      this.host.connectionSeq !== connection || selection !== view.loadSeq;
    this.sessionLoad = this.sessionLoad.catch(() => {}).then(async () => {
      if (stale()) return;
      this.host.flushEvents();
      sync.pause();
      let readingDetail = true;
      try {
        const detail = await api.sessionSnapshot(id);
        readingDetail = false;
        if (this.host.api !== api || this.host.sync !== sync) return;
        const ready = await sync.waitThrough(detail);
        if (this.host.api !== api || this.host.sync !== sync) return;
        if (!ready) throw new Error("event instance changed");
        const frames = sync.install();
        if (!frames) throw new Error("event gap");
        for (const frame of frames) this.host.ingest(frame.payload, frame);
        if (stale()) return;
        this.applySessionDetail(id, detail.session, detail.judgements, detail.live_pages ?? [], view, held);
        void this.host.loadAnnotations({ session_id: id });
        void this.host.loadAnnotations({ target_session_id: id });
        for (const frame of frames) {
          if (frame.event_instance_id !== detail.event_instance_id) throw new Error("event instance changed");
          if (frame.seq > detail.watermark_seq) this.host.ingest(frame.payload, frame);
        }
        if (messageId) {
          const revision = view.revision;
          await this.ensureMessageLoaded(id, messageId, view);
          if (stale() || revision !== view.revision) return;
          this.host.setHighlightedMessage(messageId, id);
        }
      } catch (error) {
        if (this.host.api !== api || this.host.sync !== sync) return;
        if (readingDetail && error instanceof ApiError && error.status === 404 && error.code === "not_found") {
          // Gone meanwhile: the stream goes on, and the popup with nothing to show closes.
          const frames = sync.install();
          if (!frames) { this.host.markDisconnected(); return; }
          for (const frame of frames) this.host.ingest(frame.payload, frame);
          if (this.botDmSessionId === id) this.botDmSessionId = null;
          return;
        }
        this.host.markDisconnected();
      } finally {
        if (selection === view.loadSeq && this.host.connectionSeq === connection) view.historyLoading = false;
      }
    });
    await this.sessionLoad;
  }

  /** The transcript holds everything that was fetched for it, and the Mac has more behind it. */
  get hasOlderMessages(): boolean {
    return this.sessionMessageNext !== null;
  }

  /**
   * One page further back. The cursor belongs to the fetch that produced it, so a page landing
   * after the selection moved, the history was cleared, or the connection was replaced is
   * dropped rather than mixed into a transcript it does not belong to.
   */
  async loadOlderMessages(sessionId?: string): Promise<void> {
    const api = this.host.api;
    const sync = this.host.sync;
    const id = sessionId ?? this.host.selectedId;
    if (!api || !id) return;
    // A pane scrolled to its top pages its own conversation back, in front or not.
    const view = this.host.sessionView(id);
    const cursor = view.messageNext;
    if (!cursor || view.olderLoading) return;
    const connection = this.host.connectionSeq;
    const selection = view.loadSeq;
    const revision = view.revision;
    view.olderLoading = true;
    try {
      const page = await api.messages(id, { cursor });
      if (this.host.api !== api || this.host.sync !== sync ||
        this.host.connectionSeq !== connection || view.loadSeq !== selection || view.revision !== revision) return;
      view.messageNext = page.next ?? null;
      const known = new Set(this.host.snapshot.messages.map((message) => message.id));
      const added = page.items.filter((message) => !known.has(message.id));
      if (added.length > 0) {
        this.host.snapshot = { ...this.host.snapshot, messages: [...this.host.snapshot.messages, ...added] };
      }
    } catch {
      // What is on screen stays; a real drop surfaces as the socket closing.
    } finally {
      view.olderLoading = false;
    }
  }

  async markSessionRead(id: string): Promise<void> {
    const api = this.host.api;
    if (!api) return;
    try {
      await api.markSessionRead(id);
    } catch {
      // The selected session is already shown as read; socket failure owns reconnection.
    }
  }

  /** With `detached`, for a popup's conversation: its own cursor, whatever is selected. */
  private async ensureMessageLoaded(sessionId: string, messageId: string, detached?: SessionView): Promise<void> {
    const api = this.host.api;
    const sync = this.host.sync;
    const view = this.host.sessionView(sessionId);
    const connection = this.host.connectionSeq;
    const selection = view.loadSeq;
    const revision = view.revision;
    if (!api) return;
    const loaded = this.host.snapshot.messages.filter((m) => m.session_id === sessionId);
    if (loaded.some((m) => m.id === messageId)) return;
    const result = await collectUntilMessage(
      loaded,
      messageId,
      (cursor) => api.messages(sessionId, { cursor }),
      detached ? detached.messageNext : this.sessionMessageNext,
    );
    if ((!detached && this.host.selectedId !== sessionId) || this.host.api !== api || this.host.sync !== sync ||
      this.host.connectionSeq !== connection || view.loadSeq !== selection || view.revision !== revision) return;
    if (detached) detached.messageNext = result.next;
    else this.sessionMessageNext = result.next;
    const current = new Map(this.host.snapshot.messages.map((message) => [message.id, message]));
    for (const message of result.messages) if (!current.has(message.id)) current.set(message.id, message);
    this.host.snapshot = { ...this.host.snapshot, messages: [...current.values()] };
  }

  /**
   * What a read of the first page goes over: the history kept over a dropped link, or the one read
   * in this connection; none for a conversation not read yet, whose lines (its last one, what came
   * since) have nothing paged behind them.
   */
  private heldHistory(view: SessionView, connection: number): KeptHistory | undefined {
    if (view.kept) return view.kept;
    return view.detailLoaded && this.readIn.get(view.sessionId) === connection ? { next: view.messageNext, newest: null } : undefined;
  }

  /**
   * With `detached`, for a popup's conversation: its own view takes the cursor, not the selection's.
   * `held` is the history read before this one (`firstPageOver`).
   */
  private applySessionDetail(
    id: string,
    detail: SessionDetail,
    judgements: Snapshot["judgements"],
    livePages: Snapshot["livePages"],
    detached?: SessionView,
    held?: KeptHistory,
  ): void {
    this.readIn.set(id, this.host.connectionSeq);
    this.touchRecent(id);
    const page = firstPageOver(this.host.snapshot.messages, id, detail.messages.items, detail.messages.next ?? null, held);
    const view = detached ?? this.host.sessionView(id);
    view.kept = undefined;
    if (detached) {
      detached.detailLoaded = true;
      detached.messageNext = page.next;
    } else {
      this.sessionDetailId = id;
      this.sessionMessageNext = page.next;
    }
    const current = this.host.snapshot;
    const fresh = {
      sessions: current.sessions.map((s) =>
        s.id === id
          ? {
              id: detail.id,
              kind: detail.kind,
              name: detail.name,
              last_read_at: detail.last_read_at ?? s.last_read_at ?? null,
              archived_at: detail.archived_at ?? s.archived_at ?? null,
              origin_session_id: detail.origin_session_id ?? s.origin_session_id ?? null,
              origin_message_id: detail.origin_message_id ?? s.origin_message_id ?? null,
              entry_message_id: detail.entry_message_id ?? s.entry_message_id ?? null,
              created_at: detail.created_at,
              updated_at: detail.updated_at,
              participants: detail.participants,
              last_message: s.last_message,
              live_turns: s.live_turns,
              unread_count: detail.unread_count ?? s.unread_count ?? 0,
              unread_by_receiver: detail.unread_by_receiver !== undefined ? detail.unread_by_receiver : s.unread_by_receiver,
              waiting_on_you: s.waiting_on_you ?? null,
              project_parent_id: detail.project_parent_id !== undefined ? detail.project_parent_id : (s.project_parent_id ?? null),
              notification_preference: detail.notification_preference ?? s.notification_preference,
              // The conversation's engine (ADR 0085): the job's inspector and the engine pickers read it
              // from here. Null is a choice (back to the default); a detail without it keeps the row's.
              playbook_id: detail.playbook_id !== undefined ? detail.playbook_id : (s.playbook_id ?? null),
              // A project session's directory and agent (ADR 0095): the sidebar groups by them, the header shows them.
              ...(detail.kind === "project"
                ? {
                    project_dir: detail.project_dir ?? s.project_dir ?? null,
                    project_agent: detail.project_agent ?? s.project_agent ?? null,
                    project_config_dir: detail.project_config_dir ?? s.project_config_dir ?? null,
                    project_provider_id: detail.project_provider_id !== undefined ? detail.project_provider_id : (s.project_provider_id ?? null),
                    project_agent_session: detail.project_agent_session ?? s.project_agent_session ?? null,
                    project_source: detail.project_source ?? s.project_source ?? null,
                    // Null is a choice here (back to the agent's default), not a gap to fill.
                    project_model: detail.project_model !== undefined ? detail.project_model : (s.project_model ?? null),
                    project_effort: detail.project_effort !== undefined ? detail.project_effort : (s.project_effort ?? null),
                    project_mode: detail.project_mode !== undefined ? detail.project_mode : (s.project_mode ?? null),
                    project_consult: detail.project_consult !== undefined ? detail.project_consult : (s.project_consult ?? null),
                    project_context: detail.project_context !== undefined ? detail.project_context : (s.project_context ?? null),
                  }
                : {}),
            }
          : s,
      ),
    };
    // A page read again (selecting a conversation, as making its pane the current one does) mostly says
    // what is already here: each row that says the same stays the object it was, and an array that
    // gained nothing stays as it was, so nothing that reads them works it out anew.
    this.host.snapshot = {
      ...current,
      sessions: keepSame(current.sessions, fresh.sessions),
      messages: mergeSessionRows(current.messages, id, page.items),
      turns: mergeSessionRows(current.turns, id, detail.turns),
      judgements: mergeSessionRows(current.judgements, id, judgements),
      livePages: mergeSessionRows(current.livePages, id, livePages),
      pendingJudgements: mergeSessionRows(current.pendingJudgements, id, detail.pending_judgements ?? []),
    };
    this.evictStaleSessions(id);
  }

  /** New lines came in: trims the conversations no pane shows to their newest lines, a moment later. */
  scheduleTrim(): void {
    if (this.trimTimer) return;
    this.trimTimer = setTimeout(() => {
      this.trimTimer = null;
      this.trimHeld();
    }, TRIM_AFTER_MS);
  }

  /**
   * Trims conversations not shown on screen to `bgMax` (default {@link MAX_HELD_LINES}), caps
   * shown conversations without a search highlight or scrolled-up reader at `shownMax` (default
   * {@link MAX_SHOWN_LINES}), and sweeps finished turns/judgements/live pages of unopened sessions.
   */
  trimHeld(bgMax: number = MAX_HELD_LINES, shownMax: number = MAX_SHOWN_LINES): void {
    const shown = new Set<string>(this.host.shownSessionIds?.() ?? []);
    if (this.host.selectedId) shown.add(this.host.selectedId);
    if (this.botDmSessionId) shown.add(this.botDmSessionId);
    // Keep highlighted or scrolled-up sessions untrimmed so search jumps and back-reading never jump.
    const protectedShown = new Set<string>();
    for (const sid of shown) {
      const view = this.host.views.get(sid);
      if (view?.highlightedMessageId || view?.atBottom === false) protectedShown.add(sid);
    }
    const snap = this.host.snapshot;
    let nextMessages = snap.messages;
    const trimmedBg = trimHeldLines(nextMessages, shown, bgMax);
    if (trimmedBg) {
      for (const [sessionId, cursor] of trimmedBg.cut) {
        const view = this.host.views.get(sessionId);
        if (view?.detailLoaded) view.messageNext = cursor;
      }
      nextMessages = trimmedBg.messages;
    }
    const trimmedShown = trimHeldLines(nextMessages, protectedShown, shownMax);
    if (trimmedShown) {
      for (const [sessionId, cursor] of trimmedShown.cut) {
        if (!shown.has(sessionId)) continue;
        const view = this.host.views.get(sessionId);
        if (view?.detailLoaded) view.messageNext = cursor;
      }
      nextMessages = trimmedShown.messages;
    }

    // Sweep finished turns, judgements, and live pages accumulated via WebSocket events for
    // background sessions that were never opened (and thus never entered `recentLoaded`).
    const resident = new Set<string>(shown);
    for (const sid of this.recentLoaded) resident.add(sid);
    const droppedTurnIds: string[] = [];
    const nextTurns = snap.turns.filter((t) => {
      if (resident.has(t.session_id) || isLiveStatus(t.status)) return true;
      droppedTurnIds.push(t.id);
      return false;
    });
    const nextJudgements = snap.judgements.filter((j) => resident.has(j.session_id));
    const nextLivePages = snap.livePages.filter((lp) => resident.has(lp.session_id));
    if (droppedTurnIds.length > 0) this.host.forgetTurnCommands(droppedTurnIds);

    if (
      nextMessages !== snap.messages
      || nextTurns.length !== snap.turns.length
      || nextJudgements.length !== snap.judgements.length
      || nextLivePages.length !== snap.livePages.length
    ) {
      this.host.snapshot = {
        ...snap,
        ...(nextMessages !== snap.messages ? { messages: nextMessages } : {}),
        ...(nextTurns.length !== snap.turns.length ? { turns: nextTurns } : {}),
        ...(nextJudgements.length !== snap.judgements.length ? { judgements: nextJudgements } : {}),
        ...(nextLivePages.length !== snap.livePages.length ? { livePages: nextLivePages } : {}),
      };
    }
  }

  /** Aggressive shrink invoked by the desktop host's dual-process memory governor. */
  trimUnderPressure(level: "tight" | "critical"): void {
    const keepSessions = level === "critical" ? 1 : 2;
    this.evictStaleSessions(this.host.selectedId ?? "", keepSessions);
    this.trimHeld(level === "critical" ? 10 : 20, level === "critical" ? 60 : 80);
  }

  private touchRecent(id: string): void {
    const at = this.recentLoaded.indexOf(id);
    if (at >= 0) this.recentLoaded.splice(at, 1);
    this.recentLoaded.push(id);
  }

  /**
   * Evicts oldest loaded session histories beyond `maxSessions` (default {@link MAX_CACHED_SESSIONS}),
   * sparing the active session, currently visible workbench panes, any Bot↔Bot popup, and live turns.
   */
  private evictStaleSessions(keepId: string, maxSessions: number = MAX_CACHED_SESSIONS): void {
    if (this.recentLoaded.length <= maxSessions) return;
    const snap = this.host.snapshot;
    const visible = this.host.shownSessionIds?.();
    const liveSessions = new Set<string>();
    for (const turn of snap.turns) {
      if (isLiveStatus(turn.status)) liveSessions.add(turn.session_id);
    }
    const evict = new Set<string>();
    const keptRecent: string[] = [];
    let excess = this.recentLoaded.length - maxSessions;
    for (const sid of this.recentLoaded) {
      const protectedSession =
        sid === keepId
        || sid === this.host.selectedId
        || sid === this.botDmSessionId
        || (visible?.has(sid) ?? false)
        || liveSessions.has(sid);
      if (excess > 0 && !protectedSession) {
        evict.add(sid);
        excess -= 1;
      } else {
        keptRecent.push(sid);
      }
    }
    if (evict.size === 0) return;
    this.recentLoaded.length = 0;
    this.recentLoaded.push(...keptRecent);

    const keepMessageIds = new Set<string>();
    for (const session of snap.sessions) {
      if (evict.has(session.id) && session.last_message) keepMessageIds.add(session.last_message.id);
    }
    const droppedTurnIds: string[] = [];
    const nextMessages = snap.messages.filter((m) => !evict.has(m.session_id) || keepMessageIds.has(m.id));
    const nextTurns = snap.turns.filter((t) => {
      if (!evict.has(t.session_id) || isLiveStatus(t.status)) return true;
      droppedTurnIds.push(t.id);
      return false;
    });
    const nextJudgements = snap.judgements.filter((j) => !evict.has(j.session_id));
    const nextLivePages = snap.livePages.filter((lp) => !evict.has(lp.session_id));
    const nextAnnotations = snap.annotations.filter((a) => !evict.has(a.session_id) && !(a.target_session_id && evict.has(a.target_session_id)));
    const nextDelegations = snap.delegations.filter((d) => !evict.has(d.thread_session_id));

    for (const sid of evict) {
      this.readIn.delete(sid);
      this.host.forgetAgentCalls(sid);
      const view = this.host.views.get(sid);
      if (view) {
        view.detailLoaded = false;
        view.messageNext = null;
        view.kept = undefined;
        // Release idle SessionView instances (each owns ~19 reactive signals) when no unsent
        // edit/attachment/reply state would be lost; persisted drafts reload from draftStore.
        if (
          !view.sending
          && !view.editingMessageId
          && !view.replyingToId
          && view.stagedAttachments.length === 0
          && view.stagedPaths.length === 0
        ) {
          this.host.views.delete(sid);
        }
      }
    }
    this.host.forgetThreadSessions?.(evict);
    if (droppedTurnIds.length > 0) this.host.forgetTurnCommands(droppedTurnIds);
    this.host.snapshot = {
      ...snap,
      ...(nextMessages.length !== snap.messages.length ? { messages: nextMessages } : {}),
      ...(nextTurns.length !== snap.turns.length ? { turns: nextTurns } : {}),
      ...(nextJudgements.length !== snap.judgements.length ? { judgements: nextJudgements } : {}),
      ...(nextLivePages.length !== snap.livePages.length ? { livePages: nextLivePages } : {}),
      ...(nextAnnotations.length !== snap.annotations.length ? { annotations: nextAnnotations } : {}),
      ...(nextDelegations.length !== snap.delegations.length ? { delegations: nextDelegations } : {}),
    };
  }
}

/** Maximum closed/inactive conversations whose full message history stays resident in QuickJS memory. */
export const MAX_CACHED_SESSIONS = 5;

/** How long after a new line the conversations no pane shows are trimmed: one pass for a burst. */
export const TRIM_AFTER_MS = 5_000;

/**
 * A conversation's first page read again (a link that came back, a link to a line) over the history
 * read before it. When the page reaches back into that history (its oldest line is one of it, and
 * there is more behind it), the held lines older than the page stay and paging goes on from the
 * cursor they were paged with: a reader scrolled back keeps their place. Otherwise the page is the
 * history, as on a first read: more than a page arrived meanwhile, or the history was cleared, and
 * nothing older is known to follow on. A line that came with the link's snapshot is no part of what
 * was read before (`held.newest`). Lines held inside the page's span that it lacks are gone.
 */
function firstPageOver(
  current: readonly Message[],
  sessionId: string,
  page: readonly Message[],
  next: string | null,
  held: KeptHistory | undefined,
): { items: readonly Message[]; next: string | null } {
  // The page is newest first, as the Mac pages (`created_at`, then `id`, descending).
  const oldest = page.at(-1);
  if (next === null || !held || !oldest) return { items: page, next };
  if (held.newest && before(held.newest, oldest)) return { items: page, next };
  const lines = current.filter((message) => message.session_id === sessionId);
  if (!lines.some((message) => message.id === oldest.id)) return { items: page, next };
  const older = lines.filter((message) => before(message, oldest));
  return older.length > 0 ? { items: [...page, ...older], next: held.next } : { items: page, next };
}

function before(a: { created_at: string; id: string }, b: { created_at: string; id: string }): boolean {
  return a.created_at < b.created_at || (a.created_at === b.created_at && a.id < b.id);
}

/** `next`, with each item that says the same as the one at its index in `current` kept, and `current` itself when all do. */
function keepSame<T>(current: readonly T[], next: readonly T[]): T[] {
  let same = current.length === next.length;
  const out = next.map((item, index) => {
    const before = current[index];
    if (before !== undefined && deepEqual(before, item)) return before;
    same = false;
    return item;
  });
  return same ? (current as T[]) : out;
}

/**
 * A conversation's rows replaced by the page just read: each row that says the same as the one of
 * its id here stays that object, and when the page adds, drops and changes nothing the array stays.
 */
function mergeSessionRows<T extends { id: string; session_id?: string | null }>(current: readonly T[], sessionId: string, incoming: readonly T[]): T[] {
  const before = new Map<string, T>();
  const rest: T[] = [];
  for (const row of current) {
    if (row.session_id === sessionId) before.set(row.id, row);
    else rest.push(row);
  }
  let same = before.size === incoming.length;
  const kept = incoming.map((row) => {
    const old = before.get(row.id);
    if (old && deepEqual(old, row)) return old;
    same = false;
    return row;
  });
  return same ? (current as T[]) : [...rest, ...kept];
}
