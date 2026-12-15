import {
  INTERRUPT_NOTE_BODY,
  USER_MEMBER,
  isHiddenTranscriptKind,
  livePageStateOf,
  type AgentRun,
  type Annotation,
  type Approval,
  type Routine,
  type RuntimeSnapshot,
  type Bot,
  type ClientEvent,
  type CredentialOperation,
  type DelegationView,
  type Hold,
  type InterfaceState,
  type Judgement,
  type LivePageRecord,
  type McpServer,
  type Memory,
  type Message,
  type Provider,
  type PendingJudgement,
  type SearchHit,
  type SessionSummary,
  type Settings,
  type SkillSummary,
  type Turn,
} from "@real-bot/protocol";
import { noBuiltinModels } from "./settings/builtin-models.ts";
import { isConsultantSession } from "./sidebar/session-groups.ts";

export type Snapshot = {
  credentialOperations: CredentialOperation[];
  settings: Settings;
  /** Your interface profile (ADR 0106); null from a daemon older than it, where windows show the app's own. */
  interface: InterfaceState | null;
  bots: Bot[];
  sessions: SessionSummary[];
  mcpServers: McpServer[];
  providers: Provider[];
  /** Skills without their bodies (fetched by id when an editor or review opens one). */
  skills: SkillSummary[];
  memories: Memory[];
  routines: Routine[];
  messages: Message[];
  turns: Turn[];
  /**
   * The newest run of each project session (ADR 0095), by session id: the runtime snapshot brings
   * the live ones, events carry changes, and a chat reads a run that has ended when it opens.
   */
  agentRuns: Record<string, AgentRun>;
  judgements: Judgement[];
  pendingJudgements: PendingJudgement[];
  approvals: Approval[];
  searchHits: SearchHit[];
  /** Annotations pulled for each conversation opened and each file previewed, then followed by events. */
  annotations: Annotation[];
  /** Live pages presented in opened conversations, then followed by events (ADR 0120). */
  livePages: LivePageRecord[];
  /**
   * The live pages still on the desktop's lists, from every conversation, newest shown first
   * (ADR 0120, addendum 1): the runtime snapshot brings them, `live_page.upsert` keeps them current
   * and drops one once it is removed. Only meaningful while `livePageListOn`.
   */
  livePageList: LivePageRecord[];
  /** Whether the runtime keeps the lists (its snapshot carried `livePageList`); an older one has no states. */
  livePageListOn: boolean;
  /** Durable delegations fetched for opened peer threads, then followed by sequenced events. */
  delegations: DelegationView[];
  /** Your stops in force, newest first: the list and the board mark what they hold. */
  holds: Hold[];
  /** Whether stops can be made here: the daemon has reached holds (its snapshot lists them). */
  holdsOn: boolean;
  /**
   * Whether a line of yours in a direct reaches the working Bot at its next step (ADR 0040 P4a):
   * the composer stays open. False for a daemon that would cut the turn off instead.
   */
  turnInbox: boolean;
  /**
   * Whether the daemon takes your lines in a conversation in the order they came (ADR 0063): a
   * direct's Send stays open while your last line is still being read.
   */
  linesInOrder: boolean;
  /** Whether a line of yours can be changed after it went out (ADR 0063). */
  messageEdits: boolean;
  /** Whether a line of yours no Bot has read yet can be taken back, or read by the working Bot now (ADR 0069). */
  queuedLineActions: boolean;
  /** Whether `GET /v1/sessions/filedrop/messages` accepts `category`, `q` and `origin`. */
  fileDropFilter: boolean;
};

const EMPTY_MESSAGES: readonly Message[] = Object.freeze([]);

type MessageIndex = {
  bySession: Map<string, Message[]>;
  byId: Map<string, Message>;
  /** Count of unlinked interrupt system lines: lets `turn.upsert` skip scanning all messages in O(1). */
  unlinkedInterrupts: number;
};

/**
 * One message array's index. A full index is the maps over every loaded message; a delta is what
 * one event changed on top of the array it started from.
 *
 * Copying the maps for every event made applying one cost O(all loaded messages): 20 µs at 3 000
 * messages, 155 µs at 30 000 (Bun; slower in QuickJS). A delta only names the session bucket it
 * replaced and the one message it added or changed, so applying an event is O(1); a reader walks
 * back through the deltas until it finds its answer or a full index, and a chain longer than
 * {@link FOLD_CHAIN_DEPTH} is folded into a full index once, on the first read that needs it.
 */
type MessageDelta = {
  kind: "delta";
  /** The array this change started from. */
  parent: readonly Message[];
  depth: number;
  sessionId: string;
  /** The session's bucket afterwards; null when the session's lines were dropped. */
  bucket: Message[] | null;
  removed?: Message;
  added?: Message;
};
type MessageEntry = { kind: "full"; index: MessageIndex } | MessageDelta;

const messageIndices = new WeakMap<readonly Message[], MessageEntry>();
/** A read that finds a chain this deep folds it into a full index for the array it started from. */
const FOLD_CHAIN_DEPTH = 32;
/** An event arriving on a chain this deep folds the previous array first, so a chain stays bounded. */
const MAX_CHAIN_DEPTH = 64;

function isUnlinkedInterrupt(m: Message): boolean {
  return m.kind === "system" && m.body === INTERRUPT_NOTE_BODY && !m.source_turn_id;
}

function buildIndex(messages: readonly Message[]): MessageIndex {
  const bySession = new Map<string, Message[]>();
  const byId = new Map<string, Message>();
  let unlinkedInterrupts = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    byId.set(m.id, m);
    if (isUnlinkedInterrupt(m)) unlinkedInterrupts++;
    let bucket = bySession.get(m.session_id);
    if (!bucket) {
      bucket = [];
      bySession.set(m.session_id, bucket);
    }
    bucket.push(m);
  }
  return { bySession, byId, unlinkedInterrupts };
}

/**
 * The full index of `messages`, resolving whatever deltas lie between it and the last full index.
 * The deltas are replayed onto one copy of the base maps, not one copy per delta.
 */
function fullIndex(messages: readonly Message[]): MessageIndex {
  const entry = messageIndices.get(messages);
  if (entry?.kind === "full") return entry.index;
  if (!entry) {
    const idx = buildIndex(messages);
    messageIndices.set(messages, { kind: "full", index: idx });
    return idx;
  }
  const deltas: MessageDelta[] = [];
  let array: readonly Message[] = messages;
  let node: MessageEntry | undefined = entry;
  while (node?.kind === "delta") {
    deltas.push(node);
    array = node.parent;
    node = messageIndices.get(array);
  }
  const base = node?.kind === "full" ? node.index : buildIndex(array);
  const bySession = new Map(base.bySession);
  const byId = new Map(base.byId);
  let unlinkedInterrupts = base.unlinkedInterrupts;
  for (let i = deltas.length - 1; i >= 0; i--) {
    const delta = deltas[i]!;
    if (delta.bucket && delta.bucket.length > 0) bySession.set(delta.sessionId, delta.bucket);
    else bySession.delete(delta.sessionId);
    if (delta.removed) {
      byId.delete(delta.removed.id);
      if (isUnlinkedInterrupt(delta.removed)) unlinkedInterrupts--;
    }
    if (delta.added) {
      byId.set(delta.added.id, delta.added);
      if (isUnlinkedInterrupt(delta.added)) unlinkedInterrupts++;
    }
  }
  const idx: MessageIndex = { bySession, byId, unlinkedInterrupts };
  messageIndices.set(messages, { kind: "full", index: idx });
  return idx;
}

/** The bucket of `sessionId`, or null; the same array for as long as the session's lines are untouched. */
function sessionBucket(messages: readonly Message[], sessionId: string): Message[] | null {
  let array = messages;
  let entry = messageIndices.get(array);
  while (entry) {
    if (entry.kind === "full") return entry.index.bySession.get(sessionId) ?? null;
    if (entry.sessionId === sessionId) return entry.bucket && entry.bucket.length > 0 ? entry.bucket : null;
    if (entry.depth >= FOLD_CHAIN_DEPTH) return fullIndex(messages).bySession.get(sessionId) ?? null;
    array = entry.parent;
    entry = messageIndices.get(array);
  }
  return fullIndex(array).bySession.get(sessionId) ?? null;
}

/** How many unlinked interrupt notes are in `messages`, resolved through the delta chain. */
function unlinkedInterruptCount(messages: readonly Message[]): number {
  let array = messages;
  let entry = messageIndices.get(array);
  let delta = 0;
  while (entry?.kind === "delta") {
    if (entry.depth >= FOLD_CHAIN_DEPTH) return fullIndex(messages).unlinkedInterrupts;
    if (entry.removed && isUnlinkedInterrupt(entry.removed)) delta--;
    if (entry.added && isUnlinkedInterrupt(entry.added)) delta++;
    array = entry.parent;
    entry = messageIndices.get(array);
  }
  return fullIndex(array).unlinkedInterrupts + delta;
}

/**
 * Returns the messages belonging to `sessionId` with a stable array reference across events that
 * only touch other conversations, allowing per-pane `computed` graphs to skip unrelated work.
 */
export function messagesForSession(messages: readonly Message[], sessionId: string): readonly Message[] {
  if (!sessionId || messages.length === 0) return EMPTY_MESSAGES;
  return sessionBucket(messages, sessionId) ?? EMPTY_MESSAGES;
}

/** O(1) lookup by message id over any snapshot message array. */
export function messageById(messages: readonly Message[], id: string): Message | undefined {
  if (!id || messages.length === 0) return undefined;
  let array = messages;
  let entry = messageIndices.get(array);
  while (entry) {
    if (entry.kind === "full") return entry.index.byId.get(id);
    if (entry.added?.id === id) return entry.added;
    if (entry.removed?.id === id) return undefined;
    if (entry.depth >= FOLD_CHAIN_DEPTH) return fullIndex(messages).byId.get(id);
    array = entry.parent;
    entry = messageIndices.get(array);
  }
  return fullIndex(array).byId.get(id);
}

/** Shallow element-identity equality for filtered per-session reactive slices (`turns`, `judgements`). */
export function sameRefArray<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Records what `nextMessages` changed from `prevMessages` as a delta on the new array, in place of
 * copying both maps.
 */
function linkMessageIndex(
  nextMessages: Message[],
  prevMessages: readonly Message[],
  sessionId: string,
  nextBucket: Message[] | null,
  oldMsg: Message | undefined,
  newMsg: Message | undefined,
): void {
  const prev = messageIndices.get(prevMessages);
  const depth = prev?.kind === "delta" ? prev.depth + 1 : 0;
  if (depth >= MAX_CHAIN_DEPTH) fullIndex(prevMessages);
  messageIndices.set(nextMessages, {
    kind: "delta",
    parent: prevMessages,
    depth: depth >= MAX_CHAIN_DEPTH ? 1 : depth,
    sessionId,
    bucket: nextBucket,
    removed: oldMsg,
    added: newMsg,
  });
}

function dropSessionMessages(messages: Message[], sessionId: string): Message[] {
  const idx = fullIndex(messages);
  const removed = idx.bySession.get(sessionId);
  if (!removed || removed.length === 0) return messages;
  const next = messages.filter((m) => m.session_id !== sessionId);
  const bySession = new Map(idx.bySession);
  bySession.delete(sessionId);
  const byId = new Map(idx.byId);
  let unlinkedInterrupts = idx.unlinkedInterrupts;
  for (const m of removed) {
    byId.delete(m.id);
    if (isUnlinkedInterrupt(m)) unlinkedInterrupts--;
  }
  messageIndices.set(next, { kind: "full", index: { bySession, byId, unlinkedInterrupts } });
  return next;
}

export function emptySnapshot(): Snapshot {
  return {
    settings: {
      workspace_path: null,
      endpoint_base_url: null,
      endpoint_key_set: false,
      endpoint_models: [],
      endpoint_model_catalog: [],
      endpoint_default_model: null,
      default_provider_id: null,
      reader_model: null,
      organizer_model: null,
      builtin_models: noBuiltinModels(),
      launch_at_login: true,
      locale: "zh",
      theme: "system",
      wizard_complete: false,
    },
    credentialOperations: [],
    interface: null,
    bots: [],
    sessions: [],
    mcpServers: [],
    providers: [],
    skills: [],
    memories: [],
    routines: [],
    messages: [],
    turns: [],
    agentRuns: {},
    judgements: [],
    pendingJudgements: [],
    approvals: [],
    searchHits: [],
    annotations: [],
    livePages: [],
    livePageList: [],
    livePageListOn: false,
    delegations: [],
    holds: [],
    holdsOn: false,
    turnInbox: false,
    linesInOrder: false,
    messageEdits: false,
    queuedLineActions: false,
    fileDropFilter: false,
  };
}

export function fromRuntimeSnapshot(snapshot: RuntimeSnapshot): Snapshot {
  return {
    ...emptySnapshot(), ...snapshot,
    interface: snapshot.interface ?? null,
    messages: snapshot.sessions.flatMap((session) => session.last_message ? [session.last_message] : []),
    turns: snapshot.sessions.flatMap((session) => session.live_turns ?? []),
    pendingJudgements: snapshot.sessions.flatMap((session) => session.pending_judgements ?? []),
    agentRuns: (snapshot.liveAgentRuns ?? []).reduce<Record<string, AgentRun>>((runs, run) => keepNewestRun(runs, run), {}),
    livePageList: snapshot.livePageList ?? [],
    livePageListOn: snapshot.livePageList !== undefined,
    holds: snapshot.holds ?? [],
    holdsOn: snapshot.holds !== undefined,
    turnInbox: snapshot.turnInbox === true,
    linesInOrder: snapshot.linesInOrder === true,
    messageEdits: snapshot.messageEdits === true,
    queuedLineActions: snapshot.queuedLineActions === true,
    fileDropFilter: snapshot.fileDropFilter === true,
  };
}

/**
 * A snapshot installed over a link that came back holds each conversation's last line only, and
 * the conversation on screen would shrink to it until its history is read again a moment later:
 * a reader scrolled back was dropped at the newest line. Its lines stay instead, as they were. The
 * snapshot's last line may have come after a gap, and beside them it would leave the lines in
 * between missing; the read that follows the install says what is current.
 */
export function keepSessionLines(fresh: Snapshot, held: Snapshot, sessionId: string): Snapshot {
  const kept = held.messages.filter((message) => message.session_id === sessionId);
  return kept.length > 0 ? { ...fresh, messages: [...fresh.messages.filter((message) => message.session_id !== sessionId), ...kept] } : fresh;
}

export function applyEvent(snapshot: Snapshot, event: ClientEvent): Snapshot {
  switch (event.event) {
    case "credential_operations.changed": return { ...snapshot, credentialOperations: event.items };
    case "delegation.changed": {
      const { event: _event, occurred_at: _at, ...row } = event;
      return { ...snapshot, delegations: upsert(snapshot.delegations, row) };
    }
    case "settings.changed": {
      const { event: _e, occurred_at: _at, ...settings } = event;
      return { ...snapshot, settings };
    }
    case "interface.changed": {
      const { event: _e, occurred_at: _at, ...state } = event;
      return { ...snapshot, interface: state };
    }
    case "bot.upsert": {
      const { event: _e, occurred_at: _at, deleted_at, ...bot } = event;
      if (deleted_at) return { ...snapshot, bots: snapshot.bots.filter((b) => b.id !== bot.id) };
      return { ...snapshot, bots: upsert(snapshot.bots, bot) };
    }
    case "session.upsert": {
      const { event: _e, occurred_at: _at, ...session } = event;
      const existing = snapshot.sessions.find((s) => s.id === session.id);
      const merged: SessionSummary = {
        ...session,
        last_read_at:
          session.last_read_at !== undefined ? session.last_read_at : (existing?.last_read_at ?? null),
        archived_at:
          session.archived_at !== undefined ? session.archived_at : (existing?.archived_at ?? null),
        origin_session_id:
          session.origin_session_id !== undefined
            ? session.origin_session_id
            : (existing?.origin_session_id ?? null),
        origin_message_id:
          session.origin_message_id !== undefined
            ? session.origin_message_id
            : (existing?.origin_message_id ?? null),
        entry_message_id:
          session.entry_message_id !== undefined
            ? session.entry_message_id
            : (existing?.entry_message_id ?? null),
        unread_count:
          session.unread_count !== undefined ? session.unread_count : (existing?.unread_count ?? 0),
        unread_by_receiver:
          session.unread_by_receiver !== undefined ? session.unread_by_receiver : existing?.unread_by_receiver,
        project_parent_id:
          session.project_parent_id !== undefined ? session.project_parent_id : (existing?.project_parent_id ?? null),
        // The composer's consultant switch (ADR 0116): null is a choice (never set), so it is carried as sent.
        project_consult:
          session.project_consult !== undefined ? session.project_consult : (existing?.project_consult ?? null),
        project_context:
          session.project_context !== undefined ? session.project_context : (existing?.project_context ?? null),
        waiting_on_you:
          session.waiting_on_you !== undefined ? session.waiting_on_you : (existing?.waiting_on_you ?? null),
        last_message: (() => {
          const incoming =
            session.last_message !== undefined ? session.last_message : (existing?.last_message ?? null);
          return incoming && isHiddenTranscriptKind(incoming.kind) ? null : incoming;
        })(),
        live_turns: session.live_turns !== undefined ? session.live_turns : (existing?.live_turns ?? []),
        pending_judgements:
          session.pending_judgements !== undefined
            ? session.pending_judgements
            : (existing?.pending_judgements ?? []),
        notification_preference:
          session.notification_preference !== undefined
            ? session.notification_preference
            : existing?.notification_preference,
      };
      return {
        ...snapshot,
        sessions: upsert(snapshot.sessions, merged),
      };
    }
    case "session.removed": {
      // A removal may name a session this snapshot never held: an older runtime names every hidden one
      // on any change of a Bot, a hundred and more at once. Only what held the session changes, so such
      // a removal runs no reader; on the NSH app each one ran them all, ~20 ms apiece.
      let agentRuns = snapshot.agentRuns;
      if (Object.prototype.hasOwnProperty.call(agentRuns, event.id)) {
        const { [event.id]: _run, ...rest } = agentRuns;
        agentRuns = rest;
      }
      return {
        ...snapshot,
        agentRuns,
        sessions: filterChanged(snapshot.sessions, (s) => s.id !== event.id),
        annotations: filterChanged(snapshot.annotations, (a) => a.session_id !== event.id && a.target_session_id !== event.id),
        livePages: filterChanged(snapshot.livePages, (lp) => lp.session_id !== event.id),
        livePageList: filterChanged(snapshot.livePageList, (lp) => lp.session_id !== event.id),
        messages: dropSessionMessages(snapshot.messages, event.id),
        turns: filterChanged(snapshot.turns, (t) => t.session_id !== event.id),
        judgements: filterChanged(snapshot.judgements, (j) => j.session_id !== event.id),
        pendingJudgements: filterChanged(snapshot.pendingJudgements, (j) => j.session_id !== event.id),
      };
    }
    case "session.cleared": {
      return {
        ...snapshot,
        sessions: mapChanged(snapshot.sessions, (s) =>
          s.id === event.id ? { ...s, last_message: null, live_turns: [], unread_count: 0 } : s,
        ),
        annotations: filterChanged(snapshot.annotations, (a) => a.session_id !== event.id && a.target_session_id !== event.id),
        livePages: filterChanged(snapshot.livePages, (lp) => lp.session_id !== event.id),
        livePageList: filterChanged(snapshot.livePageList, (lp) => lp.session_id !== event.id),
        messages: dropSessionMessages(snapshot.messages, event.id),
        turns: filterChanged(snapshot.turns, (t) => t.session_id !== event.id),
        judgements: filterChanged(snapshot.judgements, (j) => j.session_id !== event.id),
        pendingJudgements: filterChanged(snapshot.pendingJudgements, (j) => j.session_id !== event.id),
      };
    }
    case "attribution.changed": {
      const primary = event.filings.find((filing) => filing.is_primary) ?? event.filings[0];
      const update = (message: Message): Message => message.id === event.message_id && message.session_id === event.session_id
        ? { ...message, filing_state: event.filing_state, filings: event.filings, task_id: primary?.task_id ?? null, ticket_id: primary?.ticket_id ?? null }
        : message;
      const existing = messageById(snapshot.messages, event.message_id);
      let nextMessages = snapshot.messages;
      if (existing && existing.session_id === event.session_id) {
        const updated = update(existing);
        nextMessages = mapChanged(snapshot.messages, (m) => (m.id === event.message_id ? updated : m));
        const prevBucket = sessionBucket(snapshot.messages, event.session_id) ?? [];
        const nextBucket = mapChanged(prevBucket, (m) => (m.id === event.message_id ? updated : m));
        linkMessageIndex(nextMessages, snapshot.messages, event.session_id, nextBucket, existing, updated);
      }
      return {
        ...snapshot,
        messages: nextMessages,
        sessions: mapChanged(snapshot.sessions, (session) => session.last_message?.id === event.message_id
          ? { ...session, last_message: update(session.last_message) } : session),
      };
    }
    case "message.upsert": {
      const { event: _e, occurred_at: _at, ...message } = event;
      if (isHiddenTranscriptKind(message.kind)) return snapshot;
      const existing = messageById(snapshot.messages, message.id);
      const nextMessages = existing
        ? mapChanged(snapshot.messages, (m) => (m.id === message.id ? message : m))
        : [...snapshot.messages, message];
      const prevBucket = sessionBucket(snapshot.messages, message.session_id) ?? [];
      const nextBucket = existing
        ? mapChanged(prevBucket, (m) => (m.id === message.id ? message : m))
        : [...prevBucket, message];
      linkMessageIndex(nextMessages, snapshot.messages, message.session_id, nextBucket, existing, message);
      return {
        ...snapshot,
        messages: nextMessages,
        sessions: mapChanged(snapshot.sessions, (s) => s.last_message?.id === message.id ? { ...s, last_message: message } : s),
      };
    }
    case "message.created": {
      const { event: _e, occurred_at: _at, ...message } = event;
      if (isHiddenTranscriptKind(message.kind)) return snapshot;
      if (messageById(snapshot.messages, message.id)) return snapshot;
      const nextMessages = [...snapshot.messages, message];
      const prevBucket = sessionBucket(snapshot.messages, message.session_id) ?? [];
      linkMessageIndex(nextMessages, snapshot.messages, message.session_id, [...prevBucket, message], undefined, message);
      // A consultant's lines are read in its task's popup, never counted as unread (ADR 0116).
      const sessions = mapChanged(snapshot.sessions, (s) =>
        s.id === message.session_id
          ? {
              ...s,
              last_message: message,
              unread_count:
                message.author === USER_MEMBER || isConsultantSession(s)
                  ? (s.unread_count ?? 0)
                  : (s.unread_count ?? 0) + 1,
            }
          : s,
      );
      return { ...snapshot, messages: nextMessages, sessions };
    }
    case "turn.upsert": {
      const { event: _e, occurred_at: _at, ...turn } = event;
      const voidApprovals = turn.status === "stopped" || turn.status === "redirected" || turn.status === "interrupted";
      let nextMessages = snapshot.messages;
      if (unlinkedInterruptCount(snapshot.messages) > 0) {
        const target = messageById(snapshot.messages, turn.trigger_message_id);
        if (target && isUnlinkedInterrupt(target)) {
          const updated = { ...target, source_turn_id: turn.id };
          nextMessages = mapChanged(snapshot.messages, (m) => (m.id === target.id ? updated : m));
          const prevBucket = sessionBucket(snapshot.messages, target.session_id) ?? [];
          const nextBucket = mapChanged(prevBucket, (m) => (m.id === target.id ? updated : m));
          linkMessageIndex(nextMessages, snapshot.messages, target.session_id, nextBucket, target, updated);
        }
      }
      return {
        ...snapshot,
        turns: upsert(snapshot.turns, turn),
        messages: nextMessages,
        approvals: voidApprovals
          ? mapChanged(snapshot.approvals, (approval) =>
              approval.turn_id === turn.id && approval.status === "pending"
                ? { ...approval, status: "voided", resolved_at: turn.updated_at }
                : approval,
            )
          : snapshot.approvals,
      };
    }
    case "agent_run.upsert": {
      const { event: _e, occurred_at: _at, ...run } = event;
      return { ...snapshot, agentRuns: keepNewestRun(snapshot.agentRuns, run) };
    }
    case "turn.token": {
      return {
        ...snapshot,
        turns: snapshot.turns.map((turn) =>
          turn.id === event.turn_id
            ? { ...turn, partial_text: `${turn.partial_text ?? ""}${event.text}` }
            : turn,
        ),
      };
    }
    // Usage is not kept on the client: nothing shows it, and on a phone it was most of every
    // snapshot. A view that needs it asks `GET /v1/spend` when it opens.
    case "spend.created":
    case "spend.removed":
    case "spend.repriced":
      return snapshot;
    case "judgement.started": {
      const { event: _e, occurred_at: _at, ...row } = event;
      if (snapshot.pendingJudgements.some((j) => j.id === row.id)) return snapshot;
      return { ...snapshot, pendingJudgements: [...snapshot.pendingJudgements, row] };
    }
    case "judgement.created": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return {
        ...snapshot,
        pendingJudgements: snapshot.pendingJudgements.filter(
          (j) => !(j.session_id === row.session_id && j.message_id === row.message_id && j.bot_id === row.bot_id),
        ),
        judgements: snapshot.judgements.some((j) => j.id === row.id)
          ? snapshot.judgements
          : [...snapshot.judgements, row],
      };
    }
    case "judgement.ended": {
      return {
        ...snapshot,
        pendingJudgements: snapshot.pendingJudgements.filter((j) => j.id !== event.id),
      };
    }
    case "approval.removed":
      return { ...snapshot, approvals: snapshot.approvals.filter((row) => row.id !== event.id) };
    case "annotation.removed":
      return { ...snapshot, annotations: snapshot.annotations.filter((a) => a.id !== event.id) };
    case "annotation.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return { ...snapshot, annotations: upsert(snapshot.annotations, row) };
    }
    case "live_page.removed":
      return {
        ...snapshot,
        livePages: snapshot.livePages.filter((lp) => lp.id !== event.id),
        livePageList: filterChanged(snapshot.livePageList, (lp) => lp.id !== event.id),
      };
    case "live_page.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      const next = upsert(snapshot.livePages, row).sort((a, b) =>
        a.shown_at < b.shown_at ? -1 : a.shown_at > b.shown_at ? 1 : a.id.localeCompare(b.id),
      );
      return { ...snapshot, livePages: next, livePageList: listLivePage(snapshot.livePageList, row) };
    }
    case "approval.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return {
        ...snapshot,
        approvals: upsert(snapshot.approvals, row),
      };
    }
    case "mcp.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return {
        ...snapshot,
        mcpServers: upsert(snapshot.mcpServers, row).sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
        ),
      };
    }
    case "mcp.removed": {
      return {
        ...snapshot,
        mcpServers: snapshot.mcpServers.filter((s) => s.id !== event.id),
      };
    }
    case "provider.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return {
        ...snapshot,
        providers: upsert(snapshot.providers, row).sort(
          (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
        ),
      };
    }
    case "provider.removed": {
      return {
        ...snapshot,
        providers: snapshot.providers.filter((s) => s.id !== event.id),
      };
    }
    case "skill.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return {
        ...snapshot,
        skills: upsert(snapshot.skills, row).sort(
          (a, b) =>
            a.bot_id.localeCompare(b.bot_id) ||
            a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
            a.id.localeCompare(b.id),
        ),
      };
    }
    case "memory.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      // Newest first: the pane is scanned for what the Bot just learned, not browsed A-Z.
      return {
        ...snapshot,
        memories: upsert(snapshot.memories, row).sort(
          (a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id),
        ),
      };
    }
    case "routine.upsert": {
      const { event: _e, occurred_at: _at, ...row } = event;
      return { ...snapshot, routines: upsert(snapshot.routines, row) };
    }
    case "routine.removed":
      return { ...snapshot, routines: snapshot.routines.filter((row) => row.id !== event.id) };
    case "memory.removed": {
      return { ...snapshot, memories: snapshot.memories.filter((m) => m.id !== event.id) };
    }
    case "skill.removed": {
      return {
        ...snapshot,
        skills: snapshot.skills.filter((s) => s.id !== event.id),
      };
    }
    case "hold.upsert": {
      // Lifted is gone from the list; a new one goes first, as the snapshot orders them.
      const { event: _e, occurred_at: _at, ...hold } = event;
      const rest = snapshot.holds.filter((row) => row.id !== hold.id);
      if (hold.lifted_at) return { ...snapshot, holds: rest, holdsOn: true };
      const known = snapshot.holds.some((row) => row.id === hold.id);
      return { ...snapshot, holds: known ? snapshot.holds.map((row) => (row.id === hold.id ? hold : row)) : [hold, ...rest], holdsOn: true };
    }
    case "reaction.changed": {
      const target = messageById(snapshot.messages, event.message_id);
      if (!target) return snapshot;
      const reactions =
        event.op === "add"
          ? [
              ...target.reactions.filter(
                (r) => !(r.actor === event.actor && r.emoji === event.emoji),
              ),
              {
                message_id: target.id,
                actor: event.actor,
                emoji: event.emoji,
                created_at: event.occurred_at,
              },
            ]
          : target.reactions.filter(
              (r) => !(r.actor === event.actor && r.emoji === event.emoji),
            );
      const updated = { ...target, reactions };
      const nextMessages = mapChanged(snapshot.messages, (m) => (m.id === event.message_id ? updated : m));
      const prevBucket = sessionBucket(snapshot.messages, target.session_id) ?? [];
      const nextBucket = mapChanged(prevBucket, (m) => (m.id === event.message_id ? updated : m));
      linkMessageIndex(nextMessages, snapshot.messages, target.session_id, nextBucket, target, updated);
      return { ...snapshot, messages: nextMessages };
    }
    default:
      return snapshot;
  }
}

/** One run per session: a run replaces the one held when it is the same run or no older. */
export function keepNewestRun(runs: Record<string, AgentRun>, run: AgentRun): Record<string, AgentRun> {
  const held = runs[run.session_id];
  if (held && held.id !== run.id && held.created_at > run.created_at) return runs;
  if (held && held.id === run.id && held.updated_at > run.updated_at) return runs;
  return { ...runs, [run.session_id]: run };
}

/**
 * `list.map(fn)`, or `list` itself when `fn` returned every item unchanged: a view that tells a change
 * by the array (the sorted transcript, the message lookup) then keeps what it worked out, and the NSH
 * app's snapshot runs no reader of an untouched key.
 */
function mapChanged<T>(list: T[], fn: (item: T) => T): T[] {
  let out: T[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const before = list[i]!;
    const after = fn(before);
    if (out) out.push(after);
    else if (after !== before) {
      out = list.slice(0, i);
      out.push(after);
    }
  }
  return out ?? list;
}

/** `list.filter(keep)`, or `list` itself when it keeps every item, as {@link mapChanged}. */
function filterChanged<T>(list: T[], keep: (item: T) => boolean): T[] {
  return list.every(keep) ? list : list.filter(keep);
}

/**
 * The desktop's list with a page as an event brings it: in, newest shown first, while it is open or
 * closed; out once it is removed (no `live_page.removed` comes for that: the row is still there, for
 * its chip).
 */
function listLivePage(list: LivePageRecord[], row: LivePageRecord): LivePageRecord[] {
  const rest = list.filter((lp) => lp.id !== row.id);
  if (livePageStateOf(row) === "removed") return rest.length === list.length ? list : rest;
  return [...rest, row].sort((a, b) => (a.shown_at < b.shown_at ? 1 : a.shown_at > b.shown_at ? -1 : b.id.localeCompare(a.id)));
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex((row) => row.id === item.id);
  if (index === -1) return [...list, item];
  return list.map((row, i) => (i === index ? item : row));
}
