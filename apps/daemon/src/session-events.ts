import { randomBytes } from "node:crypto";
import type { CatchupResponse, ClientEvent, EventCursor, ProjectAgent, ProjectAgentMode, ProjectConsultSetting, ProjectContextUsage, SequencedEvent, SessionKind, SyncFrame } from "@real-bot/protocol";
import { displayAvatar } from "./avatar-display";

export const EVENT_RING_COUNT = 512;
export const EVENT_RING_BYTES = 2 * 1024 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * All methods are synchronous: no commit, publish or snapshot can yield inside this barrier.
 *
 * Retained frames live as UTF-8 bytes inside a single bounded circular `Uint8Array` instead of
 * deep JS object graphs, keeping JSC heap usage strictly capped at `limits.bytes` with zero
 * retained GC-traced event objects.
 */
export class EventStream {
  private instance = randomBytes(16).toString("hex");
  private seq = 0;
  /** Highest seq evicted from the sliding window; 0 while no frames have been evicted. */
  private floorSeq = 0;
  private bytes = 0;
  private count = 0;
  private headSlot = 0;
  private tailSlot = 0;
  private writePos = 0;
  private buf: Uint8Array | null = null;
  private readonly maxSlots: number;
  private readonly seqs: Float64Array;
  private readonly offsets: Uint32Array;
  private readonly lengths: Uint32Array;
  private readonly listeners = new Set<(frame: SyncFrame, serialized: string) => void>();

  constructor(private readonly limits = { count: EVENT_RING_COUNT, bytes: EVENT_RING_BYTES }) {
    this.maxSlots = Math.max(1, limits.count);
    this.seqs = new Float64Array(this.maxSlots);
    this.offsets = new Uint32Array(this.maxSlots);
    this.lengths = new Uint32Array(this.maxSlots);
  }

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

  private readSlot(slot: number): string {
    const buf = this.buf!;
    const offset = this.offsets[slot]!;
    const len = this.lengths[slot]!;
    const cap = buf.byteLength;
    if (offset + len <= cap) {
      return textDecoder.decode(buf.subarray(offset, offset + len));
    }
    const first = cap - offset;
    const joined = new Uint8Array(len);
    joined.set(buf.subarray(offset, cap), 0);
    joined.set(buf.subarray(0, len - first), first);
    return textDecoder.decode(joined);
  }

  private writeBytes(encoded: Uint8Array): number {
    const cap = this.limits.bytes;
    if (!this.buf) this.buf = new Uint8Array(cap);
    const start = this.writePos;
    const len = encoded.byteLength;
    if (start + len <= cap) {
      this.buf.set(encoded, start);
      this.writePos = start + len === cap ? 0 : start + len;
    } else {
      const first = cap - start;
      this.buf.set(encoded.subarray(0, first), start);
      this.buf.set(encoded.subarray(first), 0);
      this.writePos = len - first;
    }
    return start;
  }

  publish(payload: ClientEvent): void {
    if (payload.event === "turn.token" || payload.event === "turn.tool") return;
    // Every sequenced portrait passes here — live, replayed from the journal, caught up — so this
    // is the one place it becomes the small marked copy clients are sent.
    if (payload.event === "bot.upsert") payload = { ...payload, avatar: displayAvatar(payload.avatar) };
    if (this.seq === Number.MAX_SAFE_INTEGER) this.resnapshot();
    const frame: SequencedEvent = {
      type: "event", event_instance_id: this.instance, seq: this.seq + 1, payload,
    };
    const serialized = JSON.stringify(frame);
    const encoded = textEncoder.encode(serialized);
    const bytes = encoded.byteLength;
    // A single frame larger than the entire ring cannot be retained for catch-up; rotate the
    // instance so subscribers reload a consistent snapshot rather than skipping it silently.
    if (bytes > this.limits.bytes) {
      this.resnapshot();
      return;
    }
    // Sliding window: evict oldest frames past count/byte limits instead of forcing every live
    // subscriber to disconnect and re-fetch a full snapshot. Only catch-up cursors behind
    // `floorSeq` need a resnapshot.
    while (this.count > 0 && (this.count >= this.maxSlots || this.bytes + bytes > this.limits.bytes)) {
      this.bytes -= this.lengths[this.headSlot]!;
      this.floorSeq = this.seqs[this.headSlot]!;
      this.headSlot = (this.headSlot + 1) % this.maxSlots;
      this.count--;
    }
    const offset = this.writeBytes(encoded);
    this.seqs[this.tailSlot] = frame.seq;
    this.offsets[this.tailSlot] = offset;
    this.lengths[this.tailSlot] = bytes;
    this.tailSlot = (this.tailSlot + 1) % this.maxSlots;
    this.count++;
    this.seq = frame.seq;
    this.bytes += bytes;
    this.send(frame, serialized);
  }

  /**
   * Starts the stream over, so every client takes a fresh snapshot: an oversize frame arrived, or
   * the snapshot changed in a way no event carries (the engine level went up, and `holds` is in it now).
   */
  resnapshot(): void {
    this.instance = randomBytes(16).toString("hex");
    this.seq = 0;
    this.floorSeq = 0;
    this.bytes = 0;
    this.count = 0;
    this.headSlot = 0;
    this.tailSlot = 0;
    this.writePos = 0;
    this.buf = null;
    const frame: SyncFrame = { type: "resnapshot", ...this.cursor() };
    this.send(frame, JSON.stringify(frame));
  }

  catchup(cursor: EventCursor): CatchupResponse {
    const resnapshot = cursor.event_instance_id !== this.instance ||
      !Number.isSafeInteger(cursor.watermark_seq) ||
      cursor.watermark_seq < this.floorSeq ||
      cursor.watermark_seq > this.seq;
    if (resnapshot) return { ...this.cursor(), resnapshot: true, events: [] };
    const skip = cursor.watermark_seq - this.floorSeq;
    const events: SequencedEvent[] = [];
    for (let i = skip; i < this.count; i++) {
      const slot = (this.headSlot + i) % this.maxSlots;
      events.push(JSON.parse(this.readSlot(slot)) as SequencedEvent);
    }
    return { ...this.cursor(), resnapshot: false, events };
  }

  /** Pre-serialized JSON response for HTTP `/v1/events/catchup`, avoiding parse+stringify round trips. */
  catchupJson(cursor: EventCursor): string {
    const resnapshot = cursor.event_instance_id !== this.instance ||
      !Number.isSafeInteger(cursor.watermark_seq) ||
      cursor.watermark_seq < this.floorSeq ||
      cursor.watermark_seq > this.seq;
    if (resnapshot) {
      return JSON.stringify({ ...this.cursor(), resnapshot: true, events: [] });
    }
    const skip = cursor.watermark_seq - this.floorSeq;
    const items: string[] = [];
    for (let i = skip; i < this.count; i++) {
      const slot = (this.headSlot + i) % this.maxSlots;
      items.push(this.readSlot(slot));
    }
    return `{"event_instance_id":${JSON.stringify(this.instance)},"watermark_seq":${this.seq},"resnapshot":false,"events":[${items.join(",")}]}`;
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
  project_provider_id?: string | null;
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
          project_provider_id: session.project_provider_id ?? null,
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
