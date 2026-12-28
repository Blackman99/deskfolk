/**
 * Zero-dependency RFC 3501 / 6154 / 2971 / 2177 IMAP4rev1 client over `node:tls` / `node:net`
 * (ADR 0125). Supports direct TLS, STARTTLS, LOGIN, XOAUTH2, 163/126 `ID` handshake,
 * SPECIAL-USE folder discovery, UIDVALIDITY-aware sync, Apple Mail 7-color flags,
 * UID MOVE/COPY/EXPUNGE, APPEND (Drafts/Sent), folder CRUD, and IDLE push.
 */
import net from "node:net";
import tls from "node:tls";
import {
  appleMailFlagColorFromKeywords,
  appleMailKeywordsForFlagColor,
  type MailBatchOp,
  type MailFlagColor,
  type MailSpecialUse,
  type MailTlsMode,
} from "@real-bot/protocol";

export type ImapConnectionOptions = {
  host: string;
  port: number;
  tls: MailTlsMode;
  username: string;
  secret: string;
  authKind: "password" | "oauth_google" | "oauth_microsoft";
  requiresImapId?: boolean;
  rejectUnauthorized?: boolean;
  timeoutMs?: number;
};

export type ImapMailboxInfo = {
  path: string;
  delimiter: string;
  name: string;
  specialUse: MailSpecialUse;
  flags: string[];
};

export type ImapSelectedMailbox = {
  path: string;
  exists: number;
  uidValidity: number | null;
  uidNext: number | null;
  highestModseq: string | null;
};

export type ImapFetchedMessage = {
  uid: number;
  flags: string[];
  flagColor: MailFlagColor | null;
  isUnread: boolean;
  isFlagged: boolean;
  isAnswered: boolean;
  isForwarded: boolean;
  size: number;
  internalDateMs: number | null;
  raw: Uint8Array;
};

type TaggedResponse = {
  tag: string;
  status: "OK" | "NO" | "BAD";
  text: string;
  lines: string[];
  literals: Uint8Array[];
};

const CRLF = "\r\n";

export function encodeXoauth2(username: string, accessToken: string): string {
  return Buffer.from(`user=${username}\x01auth=Bearer ${accessToken}\x01\x01`, "utf8").toString("base64");
}

/** Decode RFC 3501 section 5.1.3 Modified UTF-7 mailbox names (e.g. `&XfJT0ZAB-` -> `已发送`). */
export function decodeModifiedUtf7(input: string): string {
  if (!input.includes("&")) return input;
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch !== "&") {
      out += ch;
      continue;
    }
    const dash = input.indexOf("-", i + 1);
    if (dash === -1) {
      out += input.slice(i);
      break;
    }
    if (dash === i + 1) {
      out += "&";
      i = dash;
      continue;
    }
    const encoded = input.slice(i + 1, dash).replace(/,/g, "/");
    try {
      const bytes = Buffer.from(encoded, "base64");
      const codeUnits: number[] = [];
      for (let j = 0; j + 1 < bytes.length; j += 2) {
        codeUnits.push((bytes[j]! << 8) | bytes[j + 1]!);
      }
      out += String.fromCharCode(...codeUnits);
    } catch {
      out += input.slice(i, dash + 1);
    }
    i = dash;
  }
  return out;
}

/** Encode a Unicode mailbox name into RFC 3501 Modified UTF-7. */
export function encodeModifiedUtf7(input: string): string {
  let out = "";
  let nonAscii: number[] = [];
  const flush = () => {
    if (!nonAscii.length) return;
    const buf = Buffer.alloc(nonAscii.length * 2);
    for (let j = 0; j < nonAscii.length; j++) {
      buf[j * 2] = (nonAscii[j]! >> 8) & 0xff;
      buf[j * 2 + 1] = nonAscii[j]! & 0xff;
    }
    out += `&${buf.toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`;
    nonAscii = [];
  };
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 0x26) {
      flush();
      out += "&-";
    } else if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += input[i]!;
    } else {
      nonAscii.push(code);
    }
  }
  flush();
  return out;
}

function quoteImapString(str: string): string {
  if (/[\r\n]/.test(str)) {
    const bytes = Buffer.from(str, "utf8");
    return `{${bytes.byteLength}}\r\n${str}`;
  }
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function inferSpecialUse(path: string, flags: string[]): MailSpecialUse {
  const fset = new Set(flags.map((f) => f.toLowerCase()));
  if (path.toUpperCase() === "INBOX") return "inbox";
  if (fset.has("\\sent")) return "sent";
  if (fset.has("\\drafts")) return "drafts";
  if (fset.has("\\junk") || fset.has("\\spam")) return "junk";
  if (fset.has("\\trash")) return "trash";
  if (fset.has("\\archive")) return "archive";
  if (fset.has("\\all")) return "all";
  if (fset.has("\\flagged")) return "flagged";
  if (fset.has("\\important")) return "important";
  const lower = path.toLowerCase();
  if (/(^|[/.])(sent|sent messages|sent items|已发送)$/.test(lower)) return "sent";
  if (/(^|[/.])(drafts?|草稿箱?)$/.test(lower)) return "drafts";
  if (/(^|[/.])(junk|spam|垃圾邮件)$/.test(lower)) return "junk";
  if (/(^|[/.])(trash|deleted|deleted messages|deleted items|已删除|废纸篓)$/.test(lower)) return "trash";
  if (/(^|[/.])(archive|归档)$/.test(lower)) return "archive";
  return "custom";
}

export class ImapClient {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buf = Buffer.alloc(0);
  private tagCounter = 0;
  private readonly opts: ImapConnectionOptions;
  private readonly timeoutMs: number;
  private selectedPath: string | null = null;
  private idleActive = false;
  private onDataWaiter: (() => void) | null = null;
  private closedError: Error | null = null;
  private capabilities = new Set<string>();

  constructor(opts: ImapConnectionOptions) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 25_000;
  }

  hasCapability(cap: string): boolean {
    return this.capabilities.has(cap.toUpperCase());
  }

  private absorbCapabilities(lines: string[]): void {
    for (const line of lines) {
      const bracket = /\[CAPABILITY\s+([^\]]+)\]/i.exec(line);
      if (bracket) {
        for (const tok of bracket[1]!.split(/\s+/)) {
          if (tok) this.capabilities.add(tok.toUpperCase());
        }
      }
      const untagged = /^\*\s+CAPABILITY\s+(.+)$/i.exec(line);
      if (untagged) {
        for (const tok of untagged[1]!.split(/\s+/)) {
          if (tok) this.capabilities.add(tok.toUpperCase());
        }
      }
    }
  }

  async connect(): Promise<void> {
    const rejectUnauthorized = this.opts.rejectUnauthorized ?? true;
    const servername = net.isIP(this.opts.host) ? undefined : this.opts.host;
    const sock =
      this.opts.tls === "tls"
        ? tls.connect({
            host: this.opts.host,
            port: this.opts.port,
            ...(servername ? { servername } : {}),
            rejectUnauthorized,
          })
        : net.connect({ host: this.opts.host, port: this.opts.port });

    this.attachSocket(sock);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`IMAP connect timeout to ${this.opts.host}:${this.opts.port}`)), this.timeoutMs);
      sock.once(this.opts.tls === "tls" ? "secureConnect" : "connect", () => {
        clearTimeout(timer);
        resolve();
      });
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    // Wait for server greeting (`* OK ...`).
    const greeting = await this.readLine();
    if (!greeting.startsWith("* OK") && !greeting.startsWith("* PREAUTH")) {
      throw new Error(`Unexpected IMAP greeting: ${greeting}`);
    }
    this.absorbCapabilities([greeting]);

    if (this.opts.tls === "starttls") {
      const st = await this.command("STARTTLS");
      if (st.status !== "OK") throw new Error(`IMAP STARTTLS failed: ${st.text}`);
      const raw = this.socket as net.Socket;
      raw.removeAllListeners("data");
      raw.removeAllListeners("error");
      raw.removeAllListeners("close");
      // Discard any unencrypted buffered bytes before TLS upgrade (RFC 2595 response injection guard).
      this.buf = Buffer.alloc(0);
      this.capabilities.clear();
      const sec = tls.connect({
        socket: raw,
        ...(servername ? { servername } : {}),
        rejectUnauthorized,
      });
      this.attachSocket(sec);
      await new Promise<void>((resolve, reject) => {
        sec.once("secureConnect", resolve);
        sec.once("error", reject);
      });
    }

    if (!greeting.startsWith("* PREAUTH")) {
      if (this.opts.authKind === "oauth_google" || this.opts.authKind === "oauth_microsoft") {
        const token = encodeXoauth2(this.opts.username, this.opts.secret);
        const res = await this.command(`AUTHENTICATE XOAUTH2 ${token}`);
        if (res.status !== "OK") throw new Error(`IMAP XOAUTH2 failed: ${res.text}`);
        this.absorbCapabilities([...res.lines, res.text]);
      } else {
        const res = await this.command(`LOGIN ${quoteImapString(this.opts.username)} ${quoteImapString(this.opts.secret)}`);
        if (res.status !== "OK") throw new Error(`IMAP LOGIN failed: ${res.text}`);
        this.absorbCapabilities([...res.lines, res.text]);
      }
    }

    // Fetch authoritative post-auth capabilities (MOVE, UIDPLUS, IDLE, UTF8=ACCEPT, etc.).
    const capRes = await this.command("CAPABILITY").catch(() => null);
    if (capRes?.status === "OK") {
      this.absorbCapabilities([...capRes.lines, capRes.text]);
    }

    if (this.opts.requiresImapId) {
      await this.command(`ID ("name" "Deskfolk" "version" "1.0" "vendor" "Deskfolk")`).catch(() => undefined);
    }
  }

  private attachSocket(sock: net.Socket | tls.TLSSocket): void {
    this.socket = sock;
    this.closedError = null;
    sock.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      const w = this.onDataWaiter;
      this.onDataWaiter = null;
      w?.();
    });
    sock.on("error", (err) => {
      this.closedError = err;
      const w = this.onDataWaiter;
      this.onDataWaiter = null;
      w?.();
    });
    sock.on("close", () => {
      this.closedError ??= new Error("IMAP connection closed");
      const w = this.onDataWaiter;
      this.onDataWaiter = null;
      w?.();
    });
  }

  private async waitForData(timeoutMs = this.timeoutMs): Promise<void> {
    if (this.closedError) throw this.closedError;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.onDataWaiter = null;
        reject(new Error("IMAP read timeout"));
      }, timeoutMs);
      this.onDataWaiter = () => {
        clearTimeout(timer);
        if (this.closedError && this.buf.length === 0) reject(this.closedError);
        else resolve();
      };
    });
  }

  private async readLine(timeoutMs = this.timeoutMs): Promise<string> {
    for (;;) {
      const idx = this.buf.indexOf(CRLF);
      if (idx !== -1) {
        const line = this.buf.subarray(0, idx).toString("utf8");
        this.buf = this.buf.subarray(idx + 2);
        return line;
      }
      await this.waitForData(timeoutMs);
    }
  }

  private async readExactBytes(length: number): Promise<Uint8Array> {
    while (this.buf.length < length) {
      await this.waitForData();
    }
    const out = new Uint8Array(this.buf.subarray(0, length));
    this.buf = this.buf.subarray(length);
    return out;
  }

  private nextTag(): string {
    this.tagCounter += 1;
    return `A${String(this.tagCounter).padStart(4, "0")}`;
  }

  async command(cmd: string): Promise<TaggedResponse> {
    if (!this.socket) throw new Error("IMAP not connected");
    const tag = this.nextTag();
    this.socket.write(`${tag} ${cmd}${CRLF}`);
    const lines: string[] = [];
    const literals: Uint8Array[] = [];
    for (;;) {
      const line = await this.readLine();
      if (line.startsWith("+ ")) {
        // Continuation (e.g. XOAUTH2 error challenge): abort cleanly with empty line
        this.socket.write(CRLF);
        continue;
      }
      const litMatch = /\{(\d+)\}$/.exec(line);
      if (litMatch) {
        // Combine literal prefix + trailing tokens (e.g. `UID 42)` arriving after literal body)
        // into one logical response line so FETCH parsers see attributes before OR after literals.
        let combined = line;
        let curLitMatch: RegExpExecArray | null = litMatch;
        while (curLitMatch) {
          const len = Number(curLitMatch[1]);
          literals.push(await this.readExactBytes(len));
          const tail = await this.readLine();
          combined = `${combined} ${tail}`;
          curLitMatch = /\{(\d+)\}$/.exec(tail);
        }
        lines.push(combined);
        continue;
      }
      if (line.startsWith(`${tag} `)) {
        const rest = line.slice(tag.length + 1);
        const sp = rest.indexOf(" ");
        const status = (sp === -1 ? rest : rest.slice(0, sp)).toUpperCase() as "OK" | "NO" | "BAD";
        const text = sp === -1 ? "" : rest.slice(sp + 1);
        return { tag, status, text, lines, literals };
      }
      lines.push(line);
    }
  }

  async listMailboxes(): Promise<ImapMailboxInfo[]> {
    const res = await this.command(`LIST "" "*"`);
    if (res.status !== "OK") throw new Error(`IMAP LIST failed: ${res.text}`);
    const out: ImapMailboxInfo[] = [];
    for (const line of res.lines) {
      const m = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"([^"]*)"|NIL)\s+(?:"((?:\\.|[^"])*)"|([^\s]+))$/i.exec(line);
      if (!m) continue;
      const flags = m[1]!.split(/\s+/).filter(Boolean);
      if (flags.some((f) => f.toLowerCase() === "\\noselect")) continue;
      const delimiter = m[2] ?? "/";
      const wirePath = (m[3] ?? m[4] ?? "").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      const decodedPath = decodeModifiedUtf7(wirePath);
      const name = delimiter && decodedPath.includes(delimiter) ? decodedPath.split(delimiter).at(-1)! : decodedPath;
      out.push({ path: wirePath, delimiter, name, specialUse: inferSpecialUse(decodedPath, flags), flags });
    }
    return out;
  }

  async selectMailbox(path: string): Promise<ImapSelectedMailbox> {
    const res = await this.command(`SELECT ${quoteImapString(path)}`);
    if (res.status !== "OK") throw new Error(`IMAP SELECT ${path} failed: ${res.text}`);
    this.selectedPath = path;
    let exists = 0;
    let uidValidity: number | null = null;
    let uidNext: number | null = null;
    let highestModseq: string | null = null;
    for (const line of res.lines) {
      const ex = /^\*\s+(\d+)\s+EXISTS/i.exec(line);
      if (ex) exists = Number(ex[1]);
      const uv = /UIDVALIDITY\s+(\d+)/i.exec(line);
      if (uv) uidValidity = Number(uv[1]);
      const un = /UIDNEXT\s+(\d+)/i.exec(line);
      if (un) uidNext = Number(un[1]);
      const hm = /HIGHESTMODSEQ\s+(\d+)/i.exec(line);
      if (hm) highestModseq = hm[1]!;
    }
    return { path, exists, uidValidity, uidNext, highestModseq };
  }

  async searchUids(criteria: string): Promise<number[]> {
    const res = await this.command(`UID SEARCH ${criteria}`);
    if (res.status !== "OK") throw new Error(`IMAP UID SEARCH failed: ${res.text}`);
    const uids: number[] = [];
    for (const line of res.lines) {
      if (line.toUpperCase().startsWith("* SEARCH")) {
        const parts = line.slice(8).trim().split(/\s+/).filter(Boolean);
        for (const p of parts) {
          const n = Number(p);
          if (Number.isInteger(n) && n > 0) uids.push(n);
        }
      }
    }
    return uids;
  }

  /** Fetch UID + FLAGS for reconciliation of remote reads/flags/deletions. */
  async fetchUidFlags(uidRange = "1:*"): Promise<
    Array<{
      uid: number;
      flags: string[];
      flagColor: MailFlagColor | null;
      isUnread: boolean;
      isFlagged: boolean;
      isAnswered: boolean;
      isForwarded: boolean;
    }>
  > {
    const res = await this.command(`UID FETCH ${uidRange} (UID FLAGS)`);
    if (res.status !== "OK") throw new Error(`IMAP UID FETCH FLAGS failed: ${res.text}`);
    const out: Array<{
      uid: number;
      flags: string[];
      flagColor: MailFlagColor | null;
      isUnread: boolean;
      isFlagged: boolean;
      isAnswered: boolean;
      isForwarded: boolean;
    }> = [];
    for (const line of res.lines) {
      if (!/^\*\s+\d+\s+FETCH\s+\(/i.test(line)) continue;
      const uid = Number(/\bUID\s+(\d+)/i.exec(line)?.[1] ?? 0);
      if (!uid) continue;
      const flagsStr = /\bFLAGS\s+\(([^)]*)\)/i.exec(line)?.[1] ?? "";
      const flags = flagsStr.split(/\s+/).filter(Boolean);
      const lowerFlags = new Set(flags.map((f) => f.toLowerCase()));
      out.push({
        uid,
        flags,
        flagColor: appleMailFlagColorFromKeywords(flags),
        isUnread: !lowerFlags.has("\\seen"),
        isFlagged: lowerFlags.has("\\flagged"),
        isAnswered: lowerFlags.has("\\answered"),
        isForwarded: lowerFlags.has("$forwarded"),
      });
    }
    return out;
  }

  async fetchMessagesByUids(uids: number[], headersOnly = false): Promise<ImapFetchedMessage[]> {
    if (!uids.length) return [];
    const set = uids.join(",");
    const bodySpec = headersOnly ? "BODY.PEEK[HEADER]" : "BODY.PEEK[]";
    const res = await this.command(`UID FETCH ${set} (UID FLAGS RFC822.SIZE INTERNALDATE ${bodySpec})`);
    if (res.status !== "OK") throw new Error(`IMAP UID FETCH failed: ${res.text}`);

    const results: ImapFetchedMessage[] = [];
    let litIdx = 0;
    for (const line of res.lines) {
      if (!/^\*\s+\d+\s+FETCH\s+\(/i.test(line)) continue;
      const litCount = (line.match(/\{\d+\}/g) ?? []).length;
      const raw = litCount > 0 ? (res.literals[litIdx] ?? new Uint8Array(0)) : new Uint8Array(0);
      litIdx += litCount;
      const uid = Number(/\bUID\s+(\d+)/i.exec(line)?.[1] ?? 0);
      if (!uid) continue;
      const flagsStr = /\bFLAGS\s+\(([^)]*)\)/i.exec(line)?.[1] ?? "";
      const flags = flagsStr.split(/\s+/).filter(Boolean);
      const lowerFlags = new Set(flags.map((f) => f.toLowerCase()));
      const size = Number(/\bRFC822\.SIZE\s+(\d+)/i.exec(line)?.[1] ?? 0);
      const idateRaw = /\bINTERNALDATE\s+"([^"]+)"/i.exec(line)?.[1];
      const internalDateMs = idateRaw && Number.isFinite(Date.parse(idateRaw)) ? Date.parse(idateRaw) : null;
      results.push({
        uid,
        flags,
        flagColor: appleMailFlagColorFromKeywords(flags),
        isUnread: !lowerFlags.has("\\seen"),
        isFlagged: lowerFlags.has("\\flagged"),
        isAnswered: lowerFlags.has("\\answered"),
        isForwarded: lowerFlags.has("$forwarded"),
        size: size || raw.byteLength,
        internalDateMs,
        raw,
      });
    }
    return results;
  }

  private async requireOk(cmd: string, label: string): Promise<TaggedResponse> {
    const res = await this.command(cmd);
    if (res.status !== "OK") throw new Error(`IMAP ${label} failed: ${res.text}`);
    return res;
  }

  /** Expunge ONLY the specified UIDs: uses RFC 4315 UID EXPUNGE when supported, or verifies no unrelated \\Deleted UIDs exist before EXPUNGE. */
  private async safeExpungeUids(uids: number[]): Promise<void> {
    const set = uids.join(",");
    if (this.hasCapability("UIDPLUS")) {
      await this.requireOk(`UID EXPUNGE ${set}`, "UID EXPUNGE");
      return;
    }
    // Without UIDPLUS, check whether any unrelated message is currently marked \Deleted.
    const deleted = await this.searchUids("DELETED").catch(() => null);
    const targetSet = new Set(uids);
    if (deleted && deleted.every((u) => targetSet.has(u))) {
      await this.requireOk("EXPUNGE", "EXPUNGE");
    }
    // If unrelated \Deleted messages exist on a non-UIDPLUS server, leave \Deleted marked rather than destroying unrelated user data.
  }

  async applyUidOp(uids: number[], op: MailBatchOp, targetFolderPath?: string, options?: { gmailArchiveRemoveFromInbox?: boolean }): Promise<void> {
    if (!uids.length) return;
    if (op.op === "mute_thread") return;
    // Chunk large UID sets so IMAP command lines stay well under RFC 2683 server length limits.
    const chunkSize = 200;
    for (let i = 0; i < uids.length; i += chunkSize) {
      await this.applyUidOpChunk(uids.slice(i, i + chunkSize), op, targetFolderPath, options);
    }
  }

  private async applyUidOpChunk(uids: number[], op: MailBatchOp, targetFolderPath?: string, options?: { gmailArchiveRemoveFromInbox?: boolean }): Promise<void> {
    if (!uids.length) return;
    const set = compressUidSet(uids);
    switch (op.op) {
      case "mark_read":
        await this.requireOk(`UID STORE ${set} +FLAGS.SILENT (\\Seen)`, "mark_read");
        break;
      case "mark_unread":
        await this.requireOk(`UID STORE ${set} -FLAGS.SILENT (\\Seen)`, "mark_unread");
        break;
      case "set_flag": {
        const { add, remove } = appleMailKeywordsForFlagColor(op.color);
        if (remove.length) await this.requireOk(`UID STORE ${set} -FLAGS.SILENT (${remove.join(" ")})`, "clear_flag_bits");
        await this.requireOk(`UID STORE ${set} +FLAGS.SILENT (${add.join(" ")})`, "set_flag");
        break;
      }
      case "clear_flag":
        await this.requireOk(`UID STORE ${set} -FLAGS.SILENT (\\Flagged $MailFlagBit0 $MailFlagBit1 $MailFlagBit2)`, "clear_flag");
        break;
      case "move_folder":
      case "archive":
      case "mark_junk":
      case "move_trash": {
        if (!targetFolderPath) {
          if (op.op === "archive" && options?.gmailArchiveRemoveFromInbox) {
            // Gmail archive semantics: remove from INBOX while keeping in [Gmail]/All Mail.
            await this.requireOk(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`, "gmail_archive_mark");
            await this.safeExpungeUids(uids);
            return;
          }
          throw new Error(`No target folder resolved for ${op.op}`);
        }
        if (this.hasCapability("MOVE")) {
          const moveRes = await this.command(`UID MOVE ${set} ${quoteImapString(targetFolderPath)}`);
          if (moveRes.status === "OK") return;
          // Fall back if server rejected MOVE despite advertising it
        }
        await this.requireOk(`UID COPY ${set} ${quoteImapString(targetFolderPath)}`, "UID COPY");
        await this.requireOk(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`, "mark_deleted");
        await this.safeExpungeUids(uids);
        break;
      }
      case "copy_folder":
        if (!targetFolderPath) throw new Error("No target folder resolved for copy_folder");
        await this.requireOk(`UID COPY ${set} ${quoteImapString(targetFolderPath)}`, "UID COPY");
        break;
      case "delete_forever":
        await this.requireOk(`UID STORE ${set} +FLAGS.SILENT (\\Deleted)`, "delete_forever_mark");
        await this.safeExpungeUids(uids);
        break;
      case "mute_thread":
        // Local-only thread mute state; no IMAP command required.
        break;
    }
  }

  async appendMessage(folderPath: string, rawBytes: Uint8Array, flags: string[] = ["\\Seen"]): Promise<number | null> {
    if (!this.socket) throw new Error("IMAP not connected");
    const tag = this.nextTag();
    const flagClause = flags.length ? `(${flags.join(" ")}) ` : "";
    this.socket.write(`${tag} APPEND ${quoteImapString(folderPath)} ${flagClause}{${rawBytes.byteLength}}${CRLF}`);
    const cont = await this.readLine();
    if (!cont.startsWith("+")) throw new Error(`IMAP APPEND rejected: ${cont}`);
    this.socket.write(Buffer.from(rawBytes));
    this.socket.write(CRLF);
    for (;;) {
      const line = await this.readLine();
      if (line.startsWith(`${tag} `)) {
        if (!line.slice(tag.length + 1).toUpperCase().startsWith("OK")) {
          throw new Error(`IMAP APPEND failed: ${line}`);
        }
        const m = /APPENDUID\s+\d+\s+(\d+)/i.exec(line);
        return m ? Number(m[1]) : null;
      }
    }
  }

  private encodeMailboxName(path: string): string {
    if (this.hasCapability("UTF8=ACCEPT") || /^[\x20-\x7e]*$/.test(path)) return path;
    return encodeModifiedUtf7(path);
  }

  async createMailbox(path: string): Promise<void> {
    const res = await this.command(`CREATE ${quoteImapString(this.encodeMailboxName(path))}`);
    if (res.status !== "OK") throw new Error(`IMAP CREATE failed: ${res.text}`);
  }

  async renameMailbox(oldPath: string, newPath: string): Promise<void> {
    const res = await this.command(`RENAME ${quoteImapString(oldPath)} ${quoteImapString(this.encodeMailboxName(newPath))}`);
    if (res.status !== "OK") throw new Error(`IMAP RENAME failed: ${res.text}`);
  }

  async deleteMailbox(path: string): Promise<void> {
    const res = await this.command(`DELETE ${quoteImapString(path)}`);
    if (res.status !== "OK") throw new Error(`IMAP DELETE failed: ${res.text}`);
  }

  async findMessageIdInFolder(folderPath: string, messageIdHeader: string): Promise<boolean> {
    await this.selectMailbox(folderPath);
    const clean = messageIdHeader.replace(/^<|>$/g, "");
    const uids = await this.searchUids(`HEADER Message-ID ${quoteImapString(clean)}`);
    return uids.length > 0;
  }

  /** Wait in IMAP IDLE until the server signals EXISTS/EXPUNGE or timeout expires. */
  async idleOnce(maxWaitMs = 240_000): Promise<boolean> {
    if (!this.socket || !this.selectedPath) return false;
    const tag = this.nextTag();
    this.idleActive = true;
    this.socket.write(`${tag} IDLE${CRLF}`);
    const first = await this.readLine(10_000);
    if (!first.startsWith("+")) {
      this.idleActive = false;
      return false;
    }
    let changed = false;
    try {
      const line = await this.readLine(maxWaitMs);
      if (/\b(EXISTS|EXPUNGE|FETCH)\b/i.test(line)) changed = true;
    } catch {
      // timeout — refresh IDLE
    } finally {
      this.idleActive = false;
      if (this.socket && !this.socket.destroyed) {
        this.socket.write(`DONE${CRLF}`);
        for (;;) {
          const doneLine = await this.readLine(5_000).catch(() => `${tag} OK`);
          if (doneLine.startsWith(`${tag} `)) break;
        }
      }
    }
    return changed;
  }

  async close(): Promise<void> {
    if (!this.socket) return;
    try {
      if (this.idleActive) this.socket.write(`DONE${CRLF}`);
      await this.command("LOGOUT").catch(() => undefined);
    } finally {
      this.socket.destroy();
      this.socket = null;
    }
  }
}

/** Sort and compact ascending UID runs into RFC 3501 sequence-set ranges (e.g. `1:4,7,9:12`). */
export function compressUidSet(uids: readonly number[]): string {
  const sorted = [...new Set(uids.filter((u) => Number.isInteger(u) && u > 0))].sort((a, b) => a - b);
  if (!sorted.length) return "";
  const ranges: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? String(start) : `${start}:${prev}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? String(start) : `${start}:${prev}`);
  return ranges.join(",");
}
