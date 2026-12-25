import type { Approval, McpServer, Memory, Routine, SkillSummary } from "./admin.ts";
import type { Bot } from "./bots.ts";
import type { ClientEvent } from "./events.ts";
import type { Hold } from "./holds.ts";
import type { InterfaceState } from "./interface.ts";
import type { Provider } from "./providers.ts";
import type { AgentRun, AgentRunToolInfo } from "./project-sessions.ts";
import type { BotToolInfo } from "./bot-replay.ts";
import type { Judgement } from "./routing.ts";
import type { SessionDetail, SessionSummary } from "./sessions.ts";
import type { Settings } from "./settings.ts";

export type EventCursor = {
  event_instance_id: string;
  watermark_seq: number;
};

export type CredentialOperation = { id: string; kind: string; entity_id: string; request_id: string | null; can_repair: boolean };

/** A STUN or TURN server the Mac's settings name for the remote screen's direct connection. */
export type RemoteScreenIceServer = { urls: string[]; username?: string; credential?: string };

/**
 * The remote screen as the Mac's own window sees it (`GET/PUT /v1/remote/screen`, loopback only):
 * whether paired devices may view and control this Mac through macOS Screen Sharing, which ICE
 * servers a direct connection may use, whether Screen Sharing answered, and who is connected now.
 */
export type RemoteScreenStatus = {
  enabled: boolean;
  iceServers: RemoteScreenIceServer[];
  /** Null before anything looked. */
  sharing: boolean | null;
  /** Whether this Mac can take a direct connection at all (its WebRTC helper is in place). */
  direct: boolean;
  sessions: Array<{
    deviceId: string;
    deviceName: string;
    mode: "connecting" | "direct" | "relay";
    since: number;
    /** Bytes carried so far each way; a direct session's come from its helper every couple of seconds. */
    toPhone: number;
    fromPhone: number;
    /**
     * What Screen Sharing announced, read off a relayed session's plain RFB after its sign-in: the
     * framebuffer and how the first update is encoded (RFB encoding number).
     */
    framebuffer?: { width: number; height: number; firstEncoding?: number };
  }>;
  /** Pixel sizes while a smooth session has the display lowered, and what it is otherwise. */
  lowered?: { width: number; height: number; fromWidth: number; fromHeight: number };
};

export type RuntimeSnapshot = EventCursor & {
  remoteStatus?: { state: "off" | "native_unavailable" | "activation_gated" | "connecting" | "online" | "disconnected" | "trust_mismatch"; diagnostic: string | null; devices: number };
  credentialOperations?: CredentialOperation[];
  settings: Settings;
  /** Your interface profile (ADR 0106); absent from a daemon older than it, where windows show the app's own. */
  interface?: InterfaceState;
  bots: Bot[];
  sessions: SessionSummary[];
  /**
   * The project sessions' runs at work right now (ADR 0095), so a list says so with no chat opened:
   * `agent_run.upsert` carries only what changes after this. A run that has ended is not here; its
   * chat reads it on opening. Absent from an older daemon, where a row learns only from those two.
   */
  liveAgentRuns?: AgentRun[];
  /**
   * The live pages still on the desktop's lists (ADR 0120, addendum 1) — `open` or `closed`, from
   * every conversation, newest shown first; `live_page.upsert` keeps it current. Absent from an
   * older daemon, where a window knows only the pages of the conversations it has opened.
   */
  livePageList?: import("./live-pages.ts").LivePageRecord[];
  // No `spend`: 3,700 usage rows were 1.4 MB of every snapshot and nothing on screen read them.
  // `GET /v1/spend` serves them to whatever view needs them, when it opens.
  approvals: Approval[];
  mcpServers: McpServer[];
  providers: Provider[];
  skills: SkillSummary[];
  memories: Memory[];
  routines: Routine[];
  notificationSummary?: import("./notifications.ts").NotificationSummary;
  notificationPolicy?: import("./notifications.ts").NotificationPolicy;
  notificationCapabilities?: import("./notifications.ts").NotificationCapabilities;
  /**
   * The holds in force, newest first; `hold.upsert` keeps them current. Absent from a daemon that
   * predates holds or has not reached their engine level, so a client offers stops only when it is here.
   */
  holds?: Hold[];
  /**
   * Present from a daemon whose working Bot hears a line of yours in a direct at its next step
   * (ADR 0040 P4a). Absent from an older one, where that line would cut the turn off, so a client
   * keeps the direct's composer to Stop while the Bot works.
   */
  turnInbox?: true;
  /**
   * Present from a daemon that takes your lines in a conversation in the order they came (ADR 0063):
   * one sent while the last is still being read waits for it, so a direct's Send stays open then.
   */
  linesInOrder?: true;
  /** Present from a daemon that lets you change a line of yours after sending it (ADR 0063). */
  messageEdits?: true;
  /**
   * Present from a daemon that lets you take back a line of yours still waiting for a Bot to read
   * it, or have the working Bot read it now (ADR 0069).
   */
  queuedLineActions?: true;
  /** Present from a daemon whose `GET /v1/sessions/filedrop/messages` supports `category`, `q` and `origin`. */
  fileDropFilter?: true;
};

export type SessionSnapshot = EventCursor & {
  session: SessionDetail;
  judgements: Judgement[];
  /** Live pages presented in this session (ADR 0120). Absent from older daemons. */
  live_pages?: import("./live-pages.ts").LivePageRecord[];
};

export type DurableEvent = Exclude<ClientEvent, { event: "turn.token" | "turn.tool" }>;
export type SequencedEvent = {
  type: "event";
  event_instance_id: string;
  seq: number;
  payload: DurableEvent;
};

/**
 * Paths whose writes carry no request receipt, and therefore no in-flight slot on a client.
 *
 * Both ends have to agree, which is why this lives here. A receipt is keyed `(device, request)`
 * and stored in the same transaction as its effect — right for a message, absurd for a keystroke.
 * A client that treats these as ordinary mutations will refuse the second keystroke while the
 * first is still in flight, which looks exactly like a terminal dropping characters.
 *
 * `/v1/workspace/trash` moves files, not rows, so no transaction could hold it together with a
 * receipt; a repeat is harmless instead, since a path already gone is reported as trashed. A speed
 * test (ADR 0067) streams for up to minutes before it records anything, and a repeat only measures
 * again. A transcription (ADR 0073) waits on the speech endpoint and stores nothing; a repeat only
 * transcribes again. Translating words you selected (ADR 0121) waits on a model and stores nothing
 * but its spend; a repeat only translates again. Your Claude Code's routes (ADR 0061) answer with what `claude` says after it
 * is looked up again, which takes seconds; setting its path or its account list sets the whole
 * value, so a repeat sets the same thing again. A step of your own tried on a sample (ADR 0105) may
 * run a command or a model for a while and stores nothing; a repeat only tries it again. What a
 * window found after applying your interface (ADR 0106) is kept in memory only; a repeat says it again.
 * Files dropped on the file tree are copied while the request waits, which for a big folder takes
 * longer than a receipt's synchronous write may hold the daemon; a repeat copies them again, under
 * the next free names, as dropping them twice does. Moving rows in a file tree is files too, like
 * the Trash: a repeat finds the sources gone and moves nothing twice.
 */
export function isNonReceiptPath(path: string): boolean {
  const withoutQuery = path.split("?")[0] ?? "";
  return withoutQuery === "/v1/models/probe"
    || /^\/v1\/providers\/[^/]+\/speed-test$/.test(withoutQuery)
    || withoutQuery === "/v1/speech/transcribe"
    || withoutQuery === "/v1/translate"
    || /^\/v1\/playbooks\/[^/]+\/custom-steps\/try$/.test(withoutQuery)
    || withoutQuery === "/v1/interface/window"
    || withoutQuery === "/v1/workspace/trash"
    || withoutQuery === "/v1/workspace/import"
    || withoutQuery === "/v1/workspace/move"
    || withoutQuery === "/v1/notification-presence"
    || withoutQuery === "/v1/notifications/gotify/test"
    || withoutQuery.startsWith("/v1/runtime/claude-code/")
    || withoutQuery.startsWith("/v1/runtime/agents/")
    || withoutQuery === "/v1/runtime/custom-agents"
    || withoutQuery === "/v1/terminals"
    || withoutQuery.startsWith("/v1/terminals/")
    || withoutQuery.startsWith("/v1/streams/")
    || /^\/v1\/mail\/accounts\/[^/]+\/(test|sync)$/.test(withoutQuery)
    || (withoutQuery.startsWith("/v1/mail/oauth/") && withoutQuery !== "/v1/mail/oauth/config")
    || /^\/v1\/mail\/messages\/[^/]+\/(load-remote-images|fetch-body)$/.test(withoutQuery)
    || withoutQuery === "/v1/mail/import"
    || withoutQuery === "/v1/mail/folders"
    || withoutQuery.startsWith("/v1/mail/folders/")
    || /^\/v1\/mail\/action-requests\/[^/]+\/approve$/.test(withoutQuery)
    || withoutQuery === "/v1/mail/smime/certs"
    || withoutQuery === "/v1/mail/rules/run";
}

/**
 * A tool call starting and finishing, on the same socket as {@link StreamFrame} and with the same
 * standing: ephemeral, no cursor, no catch-up. It is what turns a stream of bytes into something
 * readable — which command produced them, and how it ended. The record that survives a reload is
 * the turn's, not this.
 */
export type ToolFrame = {
  type: "tool";
  /** The turn's id; for a project session's run (ADR 0095, `agent_run` set) the run's. */
  turn_id: string;
  /** The tool call id; with the turn id it is also the output stream's id. */
  id: string;
  name: string;
  phase: "started" | "exited";
  /** The `shell` command line, when that is what ran. */
  command?: string;
  /**
   * What the call is about, in a few words: the path a file tool touches, the name a roster or
   * skill tool acts on, the subject a memory is filed under. Clipped, and never a body — a write's
   * content or a message's text stays in the turn's record. Absent when the arguments name nothing.
   */
  target?: string;
  /** For an MCP tool: its server's name and the tool's own name, not the model-facing `mcp_…` one. */
  mcp_server?: string;
  mcp_tool?: string;
  exit_code?: number | null;
  duration_ms?: number;
  /** A project session's agent at work (ADR 0095): which session, which subagent, and where. */
  agent_run?: AgentRunToolInfo;
  /** A Bot at work (ADR 0097): which conversation, which Bot, where, and on which model. */
  bot_call?: BotToolInfo;
};

export type StreamFrame = {
  type: "stream";
  /** A terminal session id, or `<turn_id>:<tool_call_id>` for a command. */
  id: string;
  /** Byte offset of the first byte of `data` within the stream. */
  offset: number;
  /** base64 (empty when delivered in binary form with {@link rawBytes}). */
  data: string;
  /** Raw payload bytes when delivered over a binary WebSocket frame (zero base64/JSON copy). */
  rawBytes?: Uint8Array;
  /** Bytes the ring dropped before `offset`; the reader fell behind. */
  skipped?: number;
  /** The producer is done. No more frames for this id. */
  closed?: boolean;
};

export type SyncFrame = SequencedEvent
  | ({ type: "ready" } & EventCursor)
  | ({ type: "resnapshot" } & EventCursor);
export type CatchupResponse = EventCursor & { events: SequencedEvent[]; resnapshot: boolean };

export type WsAuthMessage = {
  type: "auth";
  token: string;
  /** Omit for the original, unsequenced local event stream. */
  protocol?: "sync-v1";
  /** Opt in to binary WebSocket frames for {@link StreamFrame} payloads (no base64/JSON overhead). */
  binary_streams?: boolean;
};

/** Magic header byte for binary {@link StreamFrame} WebSocket messages. */
const BINARY_STREAM_MAGIC = 0x01;
const BINARY_STREAM_FIXED = 1 + 1 + 2 + 8 + 8; // magic + flags + idLen + offset + skipped

function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++]! & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const cp = (((b0 & 0x07) << 18) | ((bytes[i++]! & 0x3f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f)) - 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += "\ufffd";
    }
  }
  return out;
}

/**
 * Encodes a stream chunk into a compact binary WebSocket frame:
 * `[0x01][flags:u8][idLen:u16BE][offset:f64BE][skipped:f64BE][idUtf8][payload]`.
 */
export function encodeBinaryStreamFrame(input: {
  id: string;
  offset: number;
  bytes: Uint8Array;
  skipped?: number;
  closed?: boolean;
}): Uint8Array {
  const idBytes = utf8Encode(input.id);
  const out = new Uint8Array(BINARY_STREAM_FIXED + idBytes.byteLength + input.bytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint8(0, BINARY_STREAM_MAGIC);
  view.setUint8(1, input.closed ? 1 : 0);
  view.setUint16(2, idBytes.byteLength, false);
  view.setFloat64(4, input.offset, false);
  view.setFloat64(12, input.skipped ?? 0, false);
  out.set(idBytes, BINARY_STREAM_FIXED);
  out.set(input.bytes, BINARY_STREAM_FIXED + idBytes.byteLength);
  return out;
}

/** Decodes a binary WebSocket message produced by {@link encodeBinaryStreamFrame}, or null if invalid. */
export function decodeBinaryStreamFrame(raw: ArrayBuffer | ArrayBufferView): StreamFrame | null {
  const bytes = raw instanceof ArrayBuffer
    ? new Uint8Array(raw)
    : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (bytes.byteLength < BINARY_STREAM_FIXED) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== BINARY_STREAM_MAGIC) return null;
  const flags = view.getUint8(1);
  const idLen = view.getUint16(2, false);
  const payloadStart = BINARY_STREAM_FIXED + idLen;
  if (idLen === 0 || payloadStart > bytes.byteLength) return null;
  const offset = view.getFloat64(4, false);
  const skipped = view.getFloat64(12, false);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(skipped) || skipped < 0) return null;
  const id = utf8Decode(bytes.subarray(BINARY_STREAM_FIXED, payloadStart));
  const rawBytes = bytes.subarray(payloadStart);
  return {
    type: "stream",
    id,
    offset,
    data: "",
    rawBytes,
    ...(skipped ? { skipped } : {}),
    ...(flags & 1 ? { closed: true } : {}),
  };
}
