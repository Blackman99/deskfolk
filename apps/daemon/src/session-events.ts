import { randomBytes } from "node:crypto";
import type { CatchupResponse, ClientEvent, EventCursor, ProjectAgent, ProjectAgentMode, ProjectConsultSetting, ProjectContextUsage, SequencedEvent, SessionKind, SyncFrame } from "@real-bot/protocol";
import { displayAvatar } from "./avatar-display";

export const EVENT_RING_COUNT = 2000;
export const EVENT_RING_BYTES = 16 * 1024 * 1024;

/** All methods are synchronous: no commit, publish or snapshot can yield inside this barrier. */
export class EventStream {
  private instance = randomBytes(16).toString("hex");
  private seq = 0;
  private bytes = 0;
  private ring: { frame: SequencedEvent; bytes: number }[] = [];
  private readonly listeners = new Set<(frame: SyncFrame, serialized: string) => void>();

  constructor(private readonly limits = { count: EVENT_RING_COUNT, bytes: EVENT_RING_BYTES }) {}

  cursor(): EventCursor {
    return { event_instance_id: this.instance, watermark_seq: this.seq };
  }

  subscribe(listener: (frame: SyncFrame, serialized: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private send(frame: SyncFrame, serialized: string): void {
    for (const listener of this.listeners) listener(frame, serialized);
  }

  publish(payload: ClientEvent): void {
    if (payload.event === "turn.token" || payload.event === "turn.tool") return;
    // Every sequenced portrait passes here — live, replayed from the journal, caught up — so this
    // is the one place it becomes the small marked copy clients are sent.
    if (payload.event === "bot.upsert") payload = { ...payload, avatar: displayAvatar(payload.avatar) };
    let frame: SequencedEvent = {
      type: "event", event_instance_id: this.instance, seq: this.seq + 1, payload,
    };
    let serialized = JSON.stringify(frame);
    let bytes = Buffer.byteLength(serialized);
    if (this.ring.length >= this.limits.count || this.bytes + bytes > this.limits.bytes || this.seq === Number.MAX_SAFE_INTEGER) {
      this.resnapshot();
      frame = { ...frame, event_instance_id: this.instance, seq: 1 };
      serialized = JSON.stringify(frame);
      bytes = Buffer.byteLength(serialized);
    }
    if (bytes > this.limits.bytes) return;
    this.seq = frame.seq;
    this.bytes += bytes;
    this.ring.push({ frame, bytes });
    this.send(frame, serialized);
  }

  /**
   * Starts the stream over, so every client takes a fresh snapshot: the ring ran out, or the
   * snapshot changed in a way no event carries (the engine level went up, and `holds` is in it now).
   */
  resnapshot(): void {
    this.instance = randomBytes(16).toString("hex");
    this.seq = 0;
    this.bytes = 0;
    this.ring = [];
    const frame: SyncFrame = { type: "resnapshot", ...this.cursor() };
    this.send(frame, JSON.stringify(frame));
  }

  catchup(cursor: EventCursor): CatchupResponse {
    const resnapshot = cursor.event_instance_id !== this.instance ||
      !Number.isSafeInteger(cursor.watermark_seq) || cursor.watermark_seq < 0 || cursor.watermark_seq > this.seq;
    return {
      ...this.cursor(), resnapshot,
      events: resnapshot ? [] : this.ring.filter(({ frame }) => frame.seq > cursor.watermark_seq).map(({ frame }) => frame),
    };
  }
}

export type SessionUpsertInput = {
  id: string;
  kind: SessionKind;
  name: string | null;
  last_read_at?: string | null;
  archived_at?: string | null;
  origin_session_id: string | null;
  origin_message_id: string | null;
  entry_message_id?: string | null;
  playbook_id?: string | null;
  project_dir?: string | null;
  project_agent?: ProjectAgent | null;
  project_config_dir?: string | null;
  project_agent_session?: string | null;
  project_source?: string | null;
  project_model?: string | null;
  project_effort?: string | null;
  project_mode?: ProjectAgentMode | null;
  project_parent_id?: string | null;
  project_consult?: ProjectConsultSetting | null;
  project_context?: ProjectContextUsage | null;
  created_at: string;
  updated_at: string;
  participants: { member: string; joined_at: string; left_at: string | null }[];
  unread_count?: number;
  unread_by_receiver?: Record<string, number>;
};

/** Legacy publishers share these fields so archive state and direct origins cannot drift. */
export function sessionUpsertFields(session: SessionUpsertInput) {
  return {
    id: session.id,
    kind: session.kind,
    name: session.name,
    last_read_at: session.last_read_at ?? null,
    archived_at: session.archived_at ?? null,
    origin_session_id: session.origin_session_id,
    origin_message_id: session.origin_message_id,
    ...(session.entry_message_id !== undefined ? { entry_message_id: session.entry_message_id } : {}),
    playbook_id: session.playbook_id ?? null,
    // A project session's directory and agent (ADR 0095), so the sidebar can group it.
    ...(session.kind === "project"
      ? { project_dir: session.project_dir ?? null, project_agent: session.project_agent ?? null, project_config_dir: session.project_config_dir ?? null,
          project_agent_session: session.project_agent_session ?? null, project_source: session.project_source ?? null,
          project_model: session.project_model ?? null, project_effort: session.project_effort ?? null, project_mode: session.project_mode ?? null,
          project_parent_id: session.project_parent_id ?? null, project_consult: session.project_consult ?? null,
          project_context: session.project_context ?? null }
      : {}),
    created_at: session.created_at,
    updated_at: session.updated_at,
    participants: session.participants,
    unread_count: session.unread_count ?? 0,
    ...(session.unread_by_receiver !== undefined ? { unread_by_receiver: session.unread_by_receiver } : {}),
  };
}
