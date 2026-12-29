/**
 * 批注：你对某个产物某一处写的一句意见，挂在一个工作区相对路径、一个锚点和交出这个产物的那条消息上。
 * 先是草稿，Bot 看不见；攒够一批一起发出，合成一条引用交付消息的回复并 @ 交出它的 Bot。发出后是
 * 「待处理」，Bot 或你把它标成「已处理」。批注不是产物的快照：只记下当时的引文、位置和哈希，
 * 陈旧与否每次现算（`packages/protocol` 的 `annotationStale`）。
 *
 * 项目会话里（ADR 0095 决定 28）没有 Bot：批注挂在项目目录里文件的绝对路径和 Agent 的一条回复上，
 * `bot_id` 为空；一批发出是你在这个会话里的一句话，不引用、不 @，Agent 收到的是这句话加上每条批注。
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import {
  ANNOTATION_BATCH_MAX,
  ANNOTATION_BODY_MAX,
  ANNOTATION_CROP_MAX_BYTES,
  ANNOTATION_CROP_MIMES,
  USER_MEMBER,
  annotationStale,
  isAnnotationAnchorKind,
  looksLikeHostAbsolutePath,
  normalizeCitedPath,
  parseMentions,
  validateAnchor,
  type Annotation,
  type AnnotationAnchor,
  type AnnotationAnchorKind,
  type AnnotationCrop,
  type AnnotationFilter,
  type AnnotationStatus,
  type CreateAnnotationRequest,
  type CurrentContent,
  type Message,
  type PatchAnnotationRequest,
  type SendAnnotationsRequest,
} from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { classifyPath, expandHome, isAbsoluteHostPath } from "../workspace-paths";
import { getBot, listBots } from "./bots";
import { markLineFromMail } from "./mail-taint";
import { hydrateMessage, resolveAttachmentLocation } from "./messages";
import { recordQuote } from "./quotes";
import { AGENT_AUTHOR, projectDirs, projectOf } from "./project-sessions";
import { createDirect } from "./sessions";
import { isPresent, messageRow, requireString, sessionRow, touchSession, workspacePath, type MessageRow, type StoreContext } from "./shared";
import { taskOfTurn } from "./tasks";

type AnnotationRow = {
  id: string;
  status: AnnotationStatus;
  relpath: string;
  file_key: string | null;
  anchor_kind: AnnotationAnchorKind;
  anchor: string;
  content_sha256: string;
  target_message_id: string;
  target_session_id: string;
  target_turn_id: string | null;
  bot_id: string | null;
  session_id: string;
  message_id: string | null;
  body: string;
  crop_mime: string | null;
  resolved_by: string | null;
  resolved_note: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Everything but the crop bytes, which a list never needs and a card fetches on its own. */
const COLUMNS =
  "id, status, relpath, file_key, anchor_kind, anchor, content_sha256, target_message_id, target_session_id, target_turn_id, bot_id, session_id, message_id, body, crop_mime, resolved_by, resolved_note, resolved_at, created_at, updated_at";

/** Text bigger than this is not read back for relocation; the hash alone decides. */
const RELOCATE_TEXT_MAX = 4 * 1024 * 1024;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Hashes remembered across calls, one per file, least recently used dropped first. */
const HASH_CACHE_MAX = 256;
/** A file written this recently can still change inside the same timestamp tick, so its hash is not kept. */
const HASH_SETTLE_MS = 2000;
const HASH_CHUNK_BYTES = 1024 * 1024;
const hashCache = new Map<string, { stamp: string; sha256: string }>();

function stampOf(st: Stats): string {
  return `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
}

/**
 * Lowercase hex SHA-256 of the file's bytes — the string the file routes send as the ETag, which is
 * what the messenger saves as `content_sha256`. Read in chunks, so a large clip never sits in memory
 * whole, and kept per path until its size, times, or inode change: every read of an annotation, every
 * sync event, and every model hop asks again, and a 1 GB render must be hashed once, not each time.
 */
function fileSha256(abs: string): { sha256: string; size: number } {
  const st = statSync(abs);
  if (!st.isFile()) throw new Error("not a file");
  const stamp = stampOf(st);
  const hit = hashCache.get(abs);
  if (hit && hit.stamp === stamp) {
    hashCache.delete(abs);
    hashCache.set(abs, hit);
    return { sha256: hit.sha256, size: st.size };
  }
  const startedAt = Date.now();
  const hash = createHash("sha256");
  const fd = openSync(abs, "r");
  let held = false;
  try {
    const chunk = Buffer.allocUnsafe(Math.max(1, Math.min(HASH_CHUNK_BYTES, st.size)));
    let offset = 0;
    for (let read = readSync(fd, chunk, 0, chunk.length, offset); read > 0; read = readSync(fd, chunk, 0, chunk.length, offset)) {
      hash.update(chunk.subarray(0, read));
      offset += read;
    }
    // Only a file that held still while it was read is worth remembering.
    held = stampOf(fstatSync(fd)) === stamp;
  } finally {
    closeSync(fd);
  }
  const sha256 = hash.digest("hex");
  hashCache.delete(abs);
  if (held && startedAt - st.mtimeMs > HASH_SETTLE_MS) {
    hashCache.set(abs, { stamp, sha256 });
    while (hashCache.size > HASH_CACHE_MAX) hashCache.delete(hashCache.keys().next().value!);
  }
  return { sha256, size: st.size };
}

function readText(abs: string): string | null {
  try {
    const bytes = readFileSync(abs);
    return bytes.byteLength <= RELOCATE_TEXT_MAX ? new TextDecoder("utf-8", { fatal: false }).decode(bytes) : null;
  } catch {
    return null;
  }
}

/**
 * A file in a project session's directory, named by its absolute path as the preview opened it
 * (ADR 0095 decision 28): where it is on disk, symlinks resolved. Null for a relative path or one in
 * no project; `dirs` narrows the search to one session's directory, as creating an annotation does.
 */
function projectFile(ctx: StoreContext, path: string, dirs?: readonly string[]): { abs: string; isDir: boolean } | null {
  const expanded = expandHome(path);
  if (!isAbsoluteHostPath(expanded)) return null;
  for (const dir of dirs ?? projectDirs(ctx)) {
    try {
      const classified = classifyPath(dir, expanded);
      if (classified.zone !== "inside") continue;
      return { abs: classified.abs, isDir: existsSync(classified.abs) && statSync(classified.abs).isDirectory() };
    } catch {
      // A project directory that is gone.
    }
  }
  return null;
}

/** A project file's key: its absolute path with symlinks and letter case resolved, never a workspace-relative one. */
function projectKey(ctx: StoreContext, path: string, dirs?: readonly string[]): string | null {
  const file = projectFile(ctx, path, dirs);
  if (!file) return null;
  try {
    return existsSync(file.abs) ? realpathSync(file.abs) : file.abs;
  } catch {
    return file.abs;
  }
}

/** Where an annotated file is: in the workspace, or in a project session's directory. */
function locateAnnotated(ctx: StoreContext, relpath: string): { abs: string; isDir: boolean } | null {
  return resolveAttachmentLocation(ctx, relpath) ?? projectFile(ctx, relpath);
}

function currentContent(ctx: StoreContext, relpath: string): CurrentContent {
  const located = locateAnnotated(ctx, relpath);
  if (!located || located.isDir) return { exists: false };
  let hashed: { sha256: string; size: number };
  try {
    hashed = fileSha256(located.abs);
  } catch {
    return { exists: false };
  }
  let text: string | null | undefined;
  return {
    exists: true,
    sha256: hashed.sha256,
    // Only a text anchor whose hash moved relocates by the text, so it is read then, and only when small.
    get text(): string | null {
      if (text === undefined) text = hashed.size <= RELOCATE_TEXT_MAX ? readText(located.abs) : null;
      return text;
    },
  };
}

/**
 * What a file looks like now, looked up at most once per path while one call runs: a list over the
 * same file asks for the hash once, not once per annotation. Across calls the hash cache above keeps
 * an unchanged file from being read again.
 */
export class FileProbe {
  private readonly seen = new Map<string, CurrentContent>();

  constructor(private readonly ctx: StoreContext) {}

  probe(relpath: string, wantText: boolean): CurrentContent {
    let current = this.seen.get(relpath);
    if (!current) {
      current = currentContent(this.ctx, relpath);
      this.seen.set(relpath, current);
    }
    return wantText || !current.exists ? current : { exists: true, sha256: current.sha256 };
  }
}

/**
 * The file a cited path names, relative to the workspace with symlinks and on-disk letter case
 * resolved — how `read_file` and the file routes name it. Stored beside the path as cited
 * (`file_key`), so the Bot's tools find an annotation however the delivery spelled its path.
 */
function resolvedPath(ctx: StoreContext, path: string): string | null {
  const located = resolveAttachmentLocation(ctx, path);
  if (!located) return null;
  try {
    // The file's own name in its on-disk case too: classifyPath resolves the folders, not the leaf.
    const abs = existsSync(located.abs) ? realpathSync(located.abs) : located.abs;
    const rel = relative(realpathSync(workspacePath(ctx) || ctx.inboxRoot), abs);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    return rel.split(sep).join("/");
  } catch {
    return null;
  }
}

/**
 * A path filter: the path as cited (what a preview of that citation stored) or the file it
 * resolves to (what an annotation made through any other spelling of the same file carries).
 */
function pathMatch(ctx: StoreContext, path: string): { sql: string; args: string[] } {
  const cited = normalizeCitedPath(path) ?? path;
  // A project's file is keyed by its absolute path; the same file may sit in the workspace too.
  const keys = [...new Set([resolvedPath(ctx, cited), projectKey(ctx, cited)].filter((key): key is string => key !== null))];
  if (keys.length === 0) return { sql: "relpath = ?", args: [cited] };
  return { sql: `(relpath = ? OR file_key IN (${keys.map(() => "?").join(", ")}))`, args: [cited, ...keys] };
}

function toAnnotation(row: AnnotationRow, probe: FileProbe | null): Annotation {
  const anchor = JSON.parse(row.anchor) as AnnotationAnchor;
  const annotation: Annotation = {
    id: row.id,
    status: row.status,
    relpath: row.relpath,
    file_key: row.file_key,
    anchor_kind: row.anchor_kind,
    anchor,
    content_sha256: row.content_sha256,
    target_message_id: row.target_message_id,
    target_session_id: row.target_session_id,
    target_turn_id: row.target_turn_id,
    bot_id: row.bot_id,
    session_id: row.session_id,
    message_id: row.message_id,
    body: row.body,
    crop_mime: row.crop_mime,
    resolved_by: row.resolved_by,
    resolved_note: row.resolved_note,
    resolved_at: row.resolved_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (probe) {
    annotation.stale = annotationStale(annotation, probe.probe(row.relpath, row.anchor_kind === "text_range"));
  }
  return annotation;
}

function annotationRow(ctx: StoreContext, id: string): AnnotationRow {
  const row = ctx.db.query<AnnotationRow, [string]>(`SELECT ${COLUMNS} FROM annotations WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "annotation not found");
  return row;
}

export function getAnnotation(ctx: StoreContext, id: string, probe: FileProbe | null = new FileProbe(ctx)): Annotation {
  return toAnnotation(annotationRow(ctx, id), probe);
}

/** True when the row exists; the event journal asks after a delete. */
export function hasAnnotation(ctx: StoreContext, id: string): boolean {
  return Boolean(ctx.db.query<{ id: string }, [string]>(`SELECT id FROM annotations WHERE id = ?`).get(id));
}

export function listAnnotations(ctx: StoreContext, filter: AnnotationFilter = {}): Annotation[] {
  const where: string[] = [];
  const args: string[] = [];
  const add = (column: string, value: unknown): void => {
    if (value === undefined || value === null || value === "") return;
    if (typeof value !== "string") throw new HttpError(422, "invalid_args", `${column} must be a string`);
    where.push(`${column} = ?`);
    args.push(value);
  };
  if (typeof filter.relpath === "string" && filter.relpath) {
    const match = pathMatch(ctx, filter.relpath);
    where.push(match.sql);
    args.push(...match.args);
  } else add("relpath", filter.relpath);
  add("session_id", filter.session_id);
  add("target_session_id", filter.target_session_id);
  add("message_id", filter.message_id);
  add("target_message_id", filter.target_message_id);
  if (filter.status !== undefined && filter.status !== null && (filter.status as string) !== "") {
    if (!["draft", "open", "resolved"].includes(filter.status)) throw new HttpError(422, "invalid_args", "status must be draft, open, or resolved");
    add("status", filter.status);
  }
  const rows = ctx.db
    .query<AnnotationRow, string[]>(
      `SELECT ${COLUMNS} FROM annotations${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at ASC, id ASC`,
    )
    .all(...args);
  const probe = new FileProbe(ctx);
  return rows.map((row) => toAnnotation(row, probe));
}

/** The annotations one sent message carries, oldest first — what its cards and the Bot's context list. */
export function annotationsOfMessage(ctx: StoreContext, messageId: string): Annotation[] {
  return listAnnotations(ctx, { message_id: messageId });
}

/** Annotations still waiting on a file for a Bot; `read_file` names the count. A project session's are its agent's. */
export function openAnnotationCount(ctx: StoreContext, relpath: string): number {
  const match = pathMatch(ctx, relpath);
  const row = ctx.db
    .query<{ n: number }, string[]>(`SELECT COUNT(*) AS n FROM annotations WHERE ${match.sql} AND status = 'open' AND bot_id IS NOT NULL`)
    .get(...match.args);
  return row?.n ?? 0;
}

export function annotationCrop(ctx: StoreContext, id: string): { mime: string; bytes: Uint8Array } | null {
  const row = ctx.db.query<{ crop_mime: string | null; crop: Uint8Array | null }, [string]>(`SELECT crop_mime, crop FROM annotations WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, "not_found", "annotation not found");
  if (!row.crop_mime || !row.crop) return null;
  return { mime: row.crop_mime, bytes: row.crop };
}

/** Standard alphabet, padded to a multiple of four. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const CROP_MAGIC: Record<string, readonly number[]> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
};

function decodeCrop(input: unknown): { mime: string; bytes: Uint8Array } | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new HttpError(422, "invalid_args", "crop must be { mime, base64 }");
  const crop = input as Partial<AnnotationCrop>;
  if (typeof crop.mime !== "string" || !(ANNOTATION_CROP_MIMES as readonly string[]).includes(crop.mime)) {
    throw new HttpError(422, "invalid_args", "crop must be a PNG or JPEG");
  }
  if (typeof crop.base64 !== "string" || !crop.base64) throw new HttpError(422, "invalid_args", "crop needs base64 bytes");
  // Buffer.from skips what it cannot decode, so junk would pass as a few stray bytes.
  if (!BASE64.test(crop.base64)) throw new HttpError(422, "invalid_args", "crop is not valid base64");
  const bytes = Uint8Array.from(Buffer.from(crop.base64, "base64"));
  if (bytes.byteLength === 0) throw new HttpError(422, "invalid_args", "crop is empty");
  if (bytes.byteLength > ANNOTATION_CROP_MAX_BYTES) throw new HttpError(422, "invalid_args", "crop must be 1 MB or smaller");
  // The crop goes to the model as this image type on every later hop; bytes that are not one would fail each of them.
  const magic = CROP_MAGIC[crop.mime]!;
  if (bytes.byteLength < magic.length || magic.some((byte, i) => bytes[i] !== byte)) {
    throw new HttpError(422, "invalid_args", `crop bytes are not ${crop.mime === "image/png" ? "a PNG" : "a JPEG"}`);
  }
  return { mime: crop.mime, bytes };
}

function checkBody(value: unknown): string {
  const body = requireString("body", value).trim();
  if (!body) throw new HttpError(422, "invalid_args", "body must not be empty");
  if ([...body].length > ANNOTATION_BODY_MAX) throw new HttpError(422, "invalid_args", `body must be ${ANNOTATION_BODY_MAX} characters or fewer`);
  return body;
}

function checkSha(value: unknown): string {
  const sha = requireString("content_sha256", value).toLowerCase();
  if (!SHA256_HEX.test(sha)) throw new HttpError(422, "invalid_args", "content_sha256 must be a hex SHA-256");
  return sha;
}

function checkAnchor(kind: unknown, anchor: unknown): { kind: AnnotationAnchorKind; anchor: AnnotationAnchor } {
  if (!isAnnotationAnchorKind(kind)) throw new HttpError(422, "invalid_args", "anchor_kind is not one this build knows");
  const checked = validateAnchor(kind, anchor);
  if (!checked.ok) throw new HttpError(422, "invalid_args", `anchor: ${checked.reason}`);
  return { kind, anchor: checked.anchor };
}

/**
 * Only a workspace file can be annotated: a link has nobody to hand the note to, and a path
 * outside the workspace is not something a Bot can change. An artifact cited by its absolute path
 * inside the workspace is still a workspace file. The path is stored as it was cited, so the preview of that citation
 * and the card that opens it spell it the same way; the file it resolves to ({@link resolvedPath})
 * is stored beside it, and `read_file`'s pending count and a path filter match either.
 *
 * In a project session (`projectDir` set) it is the other way round: only a file inside that
 * session's directory, named by its absolute path, which is what its agent works on; its key is the
 * resolved absolute path, so a Bot's tools never take it for a workspace file.
 */
export function checkAnnotatedPath(ctx: StoreContext, value: unknown, projectDir: string | null = null): { relpath: string; fileKey: string } {
  const raw = requireString("relpath", value);
  const cited = normalizeCitedPath(raw);
  if (!cited || cited === ".") throw new HttpError(422, "invalid_args", "relpath must name a file");
  // `C:\notes.md` starts like a one-letter scheme; a drive path is a file, not a link.
  if ((/^[a-z][a-z0-9+.-]*:/i.test(cited) && !looksLikeHostAbsolutePath(cited)) || cited.includes("://")) {
    throw new HttpError(422, "invalid_args", "only workspace files can be annotated, not links");
  }
  if (projectDir !== null) {
    const file = projectFile(ctx, cited, [projectDir]);
    if (!file) throw new HttpError(422, "invalid_args", "relpath must be an absolute path inside this project session's directory");
    if (!existsSync(file.abs)) throw new HttpError(422, "invalid_args", "the file does not exist");
    if (file.isDir) throw new HttpError(422, "invalid_args", "relpath must name a file, not a directory");
    return { relpath: cited, fileKey: projectKey(ctx, cited, [projectDir]) ?? file.abs };
  }
  const located = resolveAttachmentLocation(ctx, cited);
  if (!located) throw new HttpError(422, "invalid_args", "relpath must stay inside the workspace");
  if (!existsSync(located.abs)) throw new HttpError(422, "invalid_args", "the file does not exist");
  if (located.isDir || statSync(located.abs).isDirectory()) throw new HttpError(422, "invalid_args", "relpath must name a file, not a directory");
  const fileKey = resolvedPath(ctx, cited);
  if (!fileKey) throw new HttpError(422, "invalid_args", "relpath must stay inside the workspace");
  return { relpath: cited, fileKey };
}

/**
 * 挂到谁：交付消息必须是 Bot 的消息；批注挂在它和交出它的 Bot 上。发往的会话是交付消息所在的会话，
 * 除非那是一条你不在的 Bot↔Bot 私聊——那就发到你和交付 Bot 的私聊里（没有就建一条）。
 * 项目会话里是 Agent 的一条回复：没有 Bot，发往的就是这个项目会话，文件得在它的目录里。
 */
function targetOf(ctx: StoreContext, messageId: unknown): { target: MessageRow; botId: string | null; sessionId: string; projectDir: string | null } {
  const target = messageRow(ctx, requireString("target_message_id", messageId));
  if (target.kind === "bot" && target.author === AGENT_AUTHOR) {
    const project = projectOf(ctx, target.session_id);
    if (!project) throw new HttpError(422, "invalid_args", "annotations hang on a Bot's message");
    return { target, botId: null, sessionId: target.session_id, projectDir: project.dir };
  }
  if (target.kind !== "bot" || target.author === USER_MEMBER) {
    throw new HttpError(422, "invalid_args", "annotations hang on a Bot's message");
  }
  const botId = getBot(ctx, target.author).id;
  const sessionId = isPresent(ctx, target.session_id, USER_MEMBER) ? target.session_id : createDirect(ctx, USER_MEMBER, botId).id;
  return { target, botId, sessionId, projectDir: null };
}

export function createAnnotation(ctx: StoreContext, input: CreateAnnotationRequest): Annotation {
  const { target, botId, sessionId, projectDir } = targetOf(ctx, input.target_message_id);
  const { relpath, fileKey } = checkAnnotatedPath(ctx, input.relpath, projectDir);
  const { kind, anchor } = checkAnchor(input.anchor_kind, input.anchor);
  const sha = checkSha(input.content_sha256);
  const body = checkBody(input.body);
  const crop = decodeCrop(input.crop);
  const now = isoNow();
  const id = ulid();
  ctx.db.run(
    `INSERT INTO annotations
       (id, status, relpath, file_key, anchor_kind, anchor, content_sha256, target_message_id, target_session_id, target_turn_id, bot_id,
        session_id, message_id, body, crop_mime, crop, resolved_by, resolved_note, resolved_at, created_at, updated_at)
     VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    [id, relpath, fileKey, kind, JSON.stringify(anchor), sha, target.id, target.session_id, target.turn_id, botId, sessionId, body, crop?.mime ?? null, crop?.bytes ?? null, now, now],
  );
  return getAnnotation(ctx, id);
}

/**
 * A draft is still yours to edit; a sent annotation is part of its message and only its state
 * moves — `open ↔ resolved`, by you.
 */
export function patchAnnotation(ctx: StoreContext, id: string, patch: PatchAnnotationRequest): Annotation {
  const row = annotationRow(ctx, id);
  const keys = Object.keys(patch ?? {}).filter((key) => (patch as Record<string, unknown>)[key] !== undefined);
  if (keys.length === 0) throw new HttpError(422, "invalid_args", "PATCH body must include at least one field");
  const now = isoNow();
  if (row.status === "draft") {
    if (patch.status !== undefined) throw new HttpError(422, "invalid_args", "a draft is sent, not resolved");
    const sets: string[] = [];
    const args: unknown[] = [];
    if (patch.body !== undefined) {
      sets.push("body = ?");
      args.push(checkBody(patch.body));
    }
    if (patch.anchor !== undefined) {
      sets.push("anchor = ?");
      args.push(JSON.stringify(checkAnchor(row.anchor_kind, patch.anchor).anchor));
    }
    if ((patch as Record<string, unknown>).content_sha256 !== undefined) {
      sets.push("content_sha256 = ?");
      args.push(checkSha((patch as Record<string, unknown>).content_sha256));
    }
    if (patch.crop !== undefined) {
      const crop = decodeCrop(patch.crop);
      sets.push("crop_mime = ?", "crop = ?");
      args.push(crop?.mime ?? null, crop?.bytes ?? null);
    }
    if (sets.length === 0) throw new HttpError(422, "invalid_args", "nothing to change on a draft");
    ctx.db.run(`UPDATE annotations SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, [...args, now, id] as never);
    return getAnnotation(ctx, id);
  }
  const editing = keys.filter((key) => key !== "status");
  if (editing.length > 0) throw new HttpError(422, "invalid_args", "a sent annotation only changes state");
  if (patch.status !== "open" && patch.status !== "resolved") throw new HttpError(422, "invalid_args", "status must be open or resolved");
  // Already there — say, a Resolve clicked on a card the Bot's resolution had not reached yet: nothing
  // to write, and the Bot's name and note on it stay.
  if (patch.status === row.status) return toAnnotation(row, new FileProbe(ctx));
  if (patch.status === "resolved") {
    ctx.db.run(`UPDATE annotations SET status = 'resolved', resolved_by = ?, resolved_note = NULL, resolved_at = ?, updated_at = ? WHERE id = ?`, [USER_MEMBER, now, now, id]);
  } else {
    ctx.db.run(`UPDATE annotations SET status = 'open', resolved_by = NULL, resolved_note = NULL, resolved_at = NULL, updated_at = ? WHERE id = ?`, [now, id]);
  }
  return getAnnotation(ctx, id);
}

/** Bots mark a sent annotation handled and say how; they never reopen, delete, or create one. */
export function resolveAnnotationByBot(ctx: StoreContext, id: string, botId: string, note: unknown): Annotation {
  const row = annotationRow(ctx, id);
  const text = typeof note === "string" ? note.trim() : "";
  if (!text) throw new HttpError(422, "invalid_args", "note is required: say what changed");
  if (row.status === "draft") throw new HttpError(422, "invalid_args", "this annotation has not been sent yet");
  // A project session's annotation is its agent's, and only you mark it (ADR 0095 decision 28).
  if (row.bot_id === null) throw new HttpError(422, "invalid_args", "this annotation is a project session's, not a Bot's");
  if (row.status === "resolved") throw new HttpError(409, "conflict", "this annotation is already resolved");
  const now = isoNow();
  ctx.db.run(`UPDATE annotations SET status = 'resolved', resolved_by = ?, resolved_note = ?, resolved_at = ?, updated_at = ? WHERE id = ?`, [
    botId,
    [...text].slice(0, ANNOTATION_BODY_MAX).join(""),
    now,
    now,
    id,
  ]);
  return getAnnotation(ctx, id);
}

export function deleteAnnotation(ctx: StoreContext, id: string): void {
  const row = annotationRow(ctx, id);
  if (row.status !== "draft") throw new HttpError(422, "invalid_args", "a sent annotation is part of its message; resolve it instead");
  ctx.db.run(`DELETE FROM annotations WHERE id = ?`, [id]);
}

/**
 * 整批发送：在一个事务里建一条引用交付消息的用户消息（正文前面补上交付 Bot 的 `@名字`，已经点过名的
 * 不重复；再接上你的总话），草稿转为 `open` 并填上 `message_id`。交付消息在你不在的 Bot↔Bot 私聊里时，
 * 消息没有 `parent_id`，改为记下 `annotation_source_message_id`。一批里有不属于这个会话的草稿、已经发出
 * 的、或者超过上限，整批拒绝。开轮（点名、参与规则）由调用方按普通用户消息那条路走。
 */
export function sendAnnotations(ctx: StoreContext, input: SendAnnotationsRequest): { message: Message; annotations: Annotation[] } {
  return ctx.tx.run(() => sendAnnotationsRows(ctx, input));
}

function sendAnnotationsRows(ctx: StoreContext, input: SendAnnotationsRequest): { message: Message; annotations: Annotation[] } {
  const sessionId = requireString("session_id", input.session_id);
  const summary = typeof input.body === "string" ? input.body.trim() : "";
  if (input.body !== undefined && typeof input.body !== "string") throw new HttpError(422, "invalid_args", "body must be a string");
  if (!Array.isArray(input.annotation_ids) || !input.annotation_ids.every((id) => typeof id === "string" && id)) {
    throw new HttpError(422, "invalid_args", "annotation_ids must be a list of ids");
  }
  const ids = [...new Set(input.annotation_ids)];
  if (ids.length === 0) throw new HttpError(422, "invalid_args", "annotation_ids must name at least one draft");
  if (ids.length > ANNOTATION_BATCH_MAX) throw new HttpError(422, "invalid_args", `a batch holds at most ${ANNOTATION_BATCH_MAX} annotations`);
  sessionRow(ctx, sessionId);
  if (!isPresent(ctx, sessionId, USER_MEMBER)) throw new HttpError(403, "not_a_member", "you are not in this session");
  const rows = ids.map((id) => annotationRow(ctx, id));
  for (const row of rows) {
    if (row.status !== "draft") throw new HttpError(422, "invalid_args", `annotation ${row.id} was already sent`);
    if (row.session_id !== sessionId) throw new HttpError(422, "invalid_args", `annotation ${row.id} is not for this session`);
  }
  if (projectOf(ctx, sessionId) !== null) return sendToAgent(ctx, sessionId, summary, rows);
  // The quoted delivery is the newest one in the batch; the cards name each of their own.
  const targets = new Map<string, MessageRow>();
  for (const row of rows) if (!targets.has(row.target_message_id)) targets.set(row.target_message_id, messageRow(ctx, row.target_message_id));
  const latest = [...targets.values()].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1)).at(-1)!;
  const sameSession = latest.session_id === sessionId;
  const parentId = sameSession ? (latest.parent_id ?? latest.id) : null;
  const sourceId = sameSession ? null : latest.id;
  // Every delivering Bot is named, once.
  const botIds = [...new Set(rows.map((row) => row.bot_id).filter((id): id is string => id !== null))];
  const names: string[] = [];
  for (const botId of botIds) {
    try {
      names.push(getBot(ctx, botId).name);
    } catch {
      // A Bot deleted since the delivery has nobody to wake; the annotations still go out.
    }
  }
  const roster = listBots(ctx).map((bot) => bot.name);
  const parsed = parseMentions(summary, roster);
  const missing = parsed.everyone ? [] : names.filter((name) => !parsed.mentions.includes(name));
  const body = `${missing.map((name) => `@${name}`).join(" ")} ${summary}`.trim();
  if (!body) throw new HttpError(422, "invalid_args", "nobody to send this to");
  const taskId = latest.turn_id ? taskOfTurn(ctx, latest.turn_id) : null;
  const now = isoNow();
  const id = ulid();
  ctx.db.run(
    `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, source_turn_id, task_id, annotation_source_message_id, created_at)
     VALUES (?, ?, NULL, ?, 'user', ?, ?, NULL, ?, ?, ?)`,
    [id, sessionId, parentId, USER_MEMBER, body, taskId, sourceId, now],
  );
  markLineFromMail(ctx, { id, body });
  for (const row of rows) {
    ctx.db.run(`UPDATE annotations SET status = 'open', message_id = ?, updated_at = ? WHERE id = ?`, [id, now, row.id]);
  }
  // Your words are kept in the same write (ADR 0040): what you added to the batch, as a line of
  // yours, and each annotation under the plan and ticket of the delivery it is about.
  if (summary) recordQuote(ctx, { via: "message", body, messageId: id, sessionId, taskId, now });
  for (const row of rows) {
    const lineage = row.target_turn_id
      ? ctx.db.query<{ task_id: string | null; ticket_id: string | null }, [string]>(`SELECT task_id, ticket_id FROM turns WHERE id = ?`).get(row.target_turn_id)
      : null;
    recordQuote(ctx, { via: "annotation", body: row.body, messageId: id, sessionId, taskId: lineage?.task_id, ticketId: lineage?.ticket_id, now });
  }
  touchSession(ctx, sessionId, now);
  const probe = new FileProbe(ctx);
  return {
    message: hydrateMessage(ctx, messageRow(ctx, id)),
    annotations: ids.map((annotationId) => getAnnotation(ctx, annotationId, probe)),
  };
}

/**
 * A project session's batch (ADR 0095 decision 28): your line in that session, as one typed in its
 * composer is — no quote, no `@`, no job, which only a Bot's conversation has — with the annotations
 * under it. What you added is kept as your words; with nothing added the line is empty and the cards
 * carry it. The agent reads the line with every annotation spelled out (`annotation-context.ts`).
 */
function sendToAgent(ctx: StoreContext, sessionId: string, summary: string, rows: AnnotationRow[]): { message: Message; annotations: Annotation[] } {
  const now = isoNow();
  const id = ulid();
  ctx.db.run(
    `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, source_turn_id, created_at)
     VALUES (?, ?, NULL, NULL, 'user', ?, ?, NULL, ?)`,
    [id, sessionId, USER_MEMBER, summary, now],
  );
  markLineFromMail(ctx, { id, body: summary });
  for (const row of rows) {
    ctx.db.run(`UPDATE annotations SET status = 'open', message_id = ?, updated_at = ? WHERE id = ?`, [id, now, row.id]);
  }
  if (summary) recordQuote(ctx, { via: "message", body: summary, messageId: id, sessionId, now });
  for (const row of rows) recordQuote(ctx, { via: "annotation", body: row.body, messageId: id, sessionId, now });
  touchSession(ctx, sessionId, now);
  const probe = new FileProbe(ctx);
  return {
    message: hydrateMessage(ctx, messageRow(ctx, id)),
    annotations: rows.map((row) => getAnnotation(ctx, row.id, probe)),
  };
}

/**
 * The task a message's annotations point back at for the turn `botId` is woken into: the delivery
 * turn's, so that turn keeps working in the folder the artifact came from. Of this Bot's deliveries in
 * the batch (all of them, for a Bot the batch only @-mentions) the newest decides — the rule
 * `sendAnnotations` files the message under — so a batch over two of one Bot's jobs runs in the job the
 * message sits in, and each Bot of a group batch works in its own folder. Null for a message that
 * carries none.
 */
export function annotationTaskOfMessage(
  ctx: StoreContext,
  messageId: string,
  botId: string,
): { taskId: string; ticketId: string | null } | null {
  const all = ctx.db
    .query<{ bot_id: string; target_turn_id: string | null }, [string]>(
      `SELECT a.bot_id, a.target_turn_id FROM annotations a
       JOIN messages m ON m.id = a.target_message_id
       WHERE a.message_id = ?
       ORDER BY m.created_at DESC, m.id DESC`,
    )
    .all(messageId);
  const own = all.filter((row) => row.bot_id === botId);
  const rows = own.length > 0 ? own : all;
  for (const row of rows) {
    if (!row.target_turn_id) continue;
    const lineage = ctx.db
      .query<{ task_id: string | null; ticket_id: string | null }, [string]>(
        `SELECT task_id, ticket_id FROM turns WHERE id = ?`,
      )
      .get(row.target_turn_id);
    if (lineage?.task_id) return { taskId: lineage.task_id, ticketId: lineage.ticket_id ?? null };
  }
  return null;
}
