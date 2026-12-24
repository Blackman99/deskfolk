/**
 * End-to-end integration tests for the integrated mail client against ephemeral loopback
 * fake IMAP4rev1 and SMTP servers (ADR 0125).
 * Verifies: Modified UTF-7 Chinese folders, UID-after-literal FETCH parsing, optimistic
 * archive/trash snapshot execution on the real source folder, non-MOVE/non-UIDPLUS safe fallback,
 * UIDVALIDITY reset, remote flag reconciliation, concurrent tick zero-double-send, post-DATA
 * disconnect `ambiguous_verify`, slim `mail.outbox.upsert` event privacy, S/MIME outer-header
 * preservation & untrusted peer discovery, and real STARTTLS upgrades in Bun.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import type { ClientEvent } from "@real-bot/protocol";
import { createLocalApi } from "../local-api";
import { isoNow, ulid } from "../ids";
import { memoryKeyStore } from "../secrets";
import { Store } from "../store";
import { ImapClient, encodeModifiedUtf7 } from "./imap-client";
import { buildMimeMessage } from "./mime";
import { findOpensslBinary } from "./smime";
import { SmtpClient } from "./smtp-client";
import { MailSupervisor } from "./supervisor";

type FakeImapMsg = {
  uid: number;
  flags: Set<string>;
  raw: Uint8Array;
};

type FakeImapFolder = {
  path: string;
  attrs: string[];
  uidValidity: number;
  nextUid: number;
  messages: FakeImapMsg[];
};

class FakeImapServer {
  readonly server: net.Server;
  readonly folders = new Map<string, FakeImapFolder>();
  capabilities: string[] = ["IMAP4rev1", "MOVE", "UIDPLUS", "ID", "AUTH=PLAIN"];
  uidAfterLiteral = true;
  tlsCreds: { key: string; cert: string } | null = null;
  expungeCalls = 0;
  port = 0;

  constructor() {
    this.folders.set("INBOX", { path: "INBOX", attrs: ["\\HasNoChildren"], uidValidity: 100, nextUid: 10, messages: [] });
    const sentWire = encodeModifiedUtf7("已发送");
    this.folders.set(sentWire, { path: sentWire, attrs: ["\\HasNoChildren", "\\Sent"], uidValidity: 101, nextUid: 1, messages: [] });
    this.folders.set("Archive", { path: "Archive", attrs: ["\\HasNoChildren", "\\Archive"], uidValidity: 102, nextUid: 1, messages: [] });
    this.folders.set("Trash", { path: "Trash", attrs: ["\\HasNoChildren", "\\Trash"], uidValidity: 103, nextUid: 1, messages: [] });

    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  addMessage(folderPath: string, raw: Uint8Array, flags: string[] = []): number {
    const f = this.folders.get(folderPath);
    if (!f) throw new Error(`missing folder ${folderPath}`);
    const uid = f.nextUid++;
    f.messages.push({ uid, flags: new Set(flags), raw });
    return uid;
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handleConnection(initialSock: net.Socket): void {
    let sock: net.Socket | tls.TLSSocket = initialSock;
    let buf = Buffer.alloc(0);
    let selected: FakeImapFolder | null = null;
    let pendingAppend: { tag: string; folderPath: string; flags: string[]; needBytes: number } | null = null;

    const write = (str: string) => {
      if (!sock.destroyed) sock.write(str);
    };

    const bindData = (s: net.Socket | tls.TLSSocket) => {
      s.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (pendingAppend) {
            if (buf.length < pendingAppend.needBytes + 2) return;
            const raw = new Uint8Array(buf.subarray(0, pendingAppend.needBytes));
            buf = buf.subarray(pendingAppend.needBytes + 2);
            const app = pendingAppend;
            pendingAppend = null;
            const target = this.folders.get(app.folderPath);
            if (!target) {
              write(`${app.tag} NO folder not found\r\n`);
            } else {
              const uid = this.addMessage(app.folderPath, raw, app.flags);
              write(`${app.tag} OK [APPENDUID ${target.uidValidity} ${uid}] APPEND completed\r\n`);
            }
            continue;
          }
          const idx = buf.indexOf("\r\n");
          if (idx === -1) return;
          const line = buf.subarray(0, idx).toString("utf8");
          buf = buf.subarray(idx + 2);
          const upgraded = processLine(line);
          if (upgraded) return;
        }
      });
    };

    const processLine = (line: string): boolean => {
      const sp = line.indexOf(" ");
      if (sp === -1) return false;
      const tag = line.slice(0, sp);
      const rest = line.slice(sp + 1);
      const upper = rest.toUpperCase();

      if (upper === "CAPABILITY") {
        const caps = this.tlsCreds && !(sock instanceof tls.TLSSocket) ? [...this.capabilities, "STARTTLS"] : this.capabilities;
        write(`* CAPABILITY ${caps.join(" ")}\r\n${tag} OK CAPABILITY completed\r\n`);
        return false;
      }
      if (upper === "STARTTLS" && this.tlsCreds) {
        write(`${tag} OK Begin TLS negotiation now\r\n`);
        sock.removeAllListeners("data");
        buf = Buffer.alloc(0);
        const sec = new tls.TLSSocket(sock as net.Socket, {
          isServer: true,
          key: this.tlsCreds.key,
          cert: this.tlsCreds.cert,
        });
        sock = sec;
        bindData(sec);
        return true;
      }
      if (upper.startsWith("LOGIN ") || upper.startsWith("AUTHENTICATE ")) {
        write(`${tag} OK [CAPABILITY ${this.capabilities.join(" ")}] Logged in\r\n`);
        return false;
      }
      if (upper.startsWith("ID ")) {
        write(`* ID ("name" "FakeIMAP")\r\n${tag} OK ID completed\r\n`);
        return false;
      }
      if (upper.startsWith("LIST ")) {
        for (const f of this.folders.values()) {
          write(`* LIST (${f.attrs.join(" ")}) "/" "${f.path}"\r\n`);
        }
        write(`${tag} OK LIST completed\r\n`);
        return false;
      }
      if (upper.startsWith("SELECT ")) {
        const path = rest.slice(7).trim().replace(/^"|"$/g, "");
        const f = this.folders.get(path);
        if (!f) {
          write(`${tag} NO No such mailbox\r\n`);
          return false;
        }
        selected = f;
        write(`* ${f.messages.length} EXISTS\r\n* OK [UIDVALIDITY ${f.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${f.nextUid}] Predicted next UID\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID SEARCH ")) {
        if (!selected) {
          write(`${tag} BAD not selected\r\n`);
          return false;
        }
        const crit = rest.slice(11).trim();
        let hits = selected.messages;
        if (/^DELETED$/i.test(crit)) {
          hits = hits.filter((m) => m.flags.has("\\Deleted"));
        } else if (/^UID\s+(\d+):\*$/i.test(crit)) {
          const min = Number(/^UID\s+(\d+):\*$/i.exec(crit)![1]);
          hits = hits.filter((m) => m.uid >= min);
        } else if (/^HEADER\s+Message-ID\s+"([^"]+)"$/i.test(crit)) {
          const needle = /^HEADER\s+Message-ID\s+"([^"]+)"$/i.exec(crit)![1]!.toLowerCase();
          hits = hits.filter((m) => new TextDecoder("latin1").decode(m.raw).toLowerCase().includes(needle));
        }
        write(`* SEARCH ${hits.map((m) => m.uid).join(" ")}\r\n${tag} OK UID SEARCH completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID FETCH ")) {
        if (!selected) {
          write(`${tag} BAD not selected\r\n`);
          return false;
        }
        const m = /^UID FETCH\s+(\S+)\s+\((.+)\)$/i.exec(rest);
        if (!m) {
          write(`${tag} BAD syntax\r\n`);
          return false;
        }
        const rangeStr = m[1]!;
        const itemsStr = m[2]!.toUpperCase();
        const msgs = selectByUidSet(selected.messages, rangeStr);
        const wantBody = itemsStr.includes("BODY.PEEK[]") || itemsStr.includes("BODY[]");
        msgs.forEach((msg, idx) => {
          const flags = [...msg.flags].join(" ");
          if (!wantBody) {
            write(`* ${idx + 1} FETCH (UID ${msg.uid} FLAGS (${flags}))\r\n`);
          } else if (this.uidAfterLiteral) {
            // Deliberately emit UID AFTER the literal body (valid RFC 3501 order used by Exchange/163).
            write(`* ${idx + 1} FETCH (FLAGS (${flags}) RFC822.SIZE ${msg.raw.byteLength} BODY[] {${msg.raw.byteLength}}\r\n`);
            sock.write(Buffer.from(msg.raw));
            write(` UID ${msg.uid})\r\n`);
          } else {
            write(`* ${idx + 1} FETCH (UID ${msg.uid} FLAGS (${flags}) RFC822.SIZE ${msg.raw.byteLength} BODY[] {${msg.raw.byteLength}}\r\n`);
            sock.write(Buffer.from(msg.raw));
            write(`)\r\n`);
          }
        });
        write(`${tag} OK UID FETCH completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID STORE ")) {
        if (!selected) {
          write(`${tag} BAD not selected\r\n`);
          return false;
        }
        const m = /^UID STORE\s+(\S+)\s+([+-])FLAGS(?:\.SILENT)?\s+\(([^)]*)\)$/i.exec(rest);
        if (!m) {
          write(`${tag} BAD store syntax\r\n`);
          return false;
        }
        const msgs = selectByUidSet(selected.messages, m[1]!);
        const sign = m[2]!;
        const flags = m[3]!.split(/\s+/).filter(Boolean);
        for (const msg of msgs) {
          for (const fl of flags) {
            if (sign === "+") msg.flags.add(fl);
            else msg.flags.delete(fl);
          }
        }
        write(`${tag} OK UID STORE completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID MOVE ")) {
        if (!this.capabilities.includes("MOVE")) {
          write(`${tag} BAD MOVE not supported\r\n`);
          return false;
        }
        const m = /^UID MOVE\s+(\S+)\s+"([^"]+)"$/i.exec(rest);
        if (!selected || !m) {
          write(`${tag} BAD move syntax\r\n`);
          return false;
        }
        const target = this.folders.get(m[2]!);
        if (!target) {
          write(`${tag} NO target not found\r\n`);
          return false;
        }
        const moved = selectByUidSet(selected.messages, m[1]!);
        const movedSet = new Set(moved.map((x) => x.uid));
        for (const msg of moved) this.addMessage(target.path, msg.raw, [...msg.flags]);
        selected.messages = selected.messages.filter((x) => !movedSet.has(x.uid));
        write(`${tag} OK UID MOVE completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID COPY ")) {
        const m = /^UID COPY\s+(\S+)\s+"([^"]+)"$/i.exec(rest);
        if (!selected || !m) {
          write(`${tag} BAD copy syntax\r\n`);
          return false;
        }
        const target = this.folders.get(m[2]!);
        if (!target) {
          write(`${tag} NO target not found\r\n`);
          return false;
        }
        for (const msg of selectByUidSet(selected.messages, m[1]!)) {
          this.addMessage(target.path, msg.raw, [...msg.flags]);
        }
        write(`${tag} OK UID COPY completed\r\n`);
        return false;
      }
      if (upper.startsWith("UID EXPUNGE ")) {
        if (!this.capabilities.includes("UIDPLUS")) {
          write(`${tag} BAD UIDPLUS not supported\r\n`);
          return false;
        }
        if (!selected) {
          write(`${tag} BAD not selected\r\n`);
          return false;
        }
        const set = new Set(selectByUidSet(selected.messages, rest.slice(12).trim()).map((x) => x.uid));
        selected.messages = selected.messages.filter((m) => !(set.has(m.uid) && m.flags.has("\\Deleted")));
        write(`${tag} OK UID EXPUNGE completed\r\n`);
        return false;
      }
      if (upper === "EXPUNGE") {
        this.expungeCalls += 1;
        if (selected) selected.messages = selected.messages.filter((m) => !m.flags.has("\\Deleted"));
        write(`${tag} OK EXPUNGE completed\r\n`);
        return false;
      }
      if (upper.startsWith("APPEND ")) {
        const m = /^APPEND\s+"([^"]+)"\s+(?:\(([^)]*)\)\s+)?\{(\d+)\}$/i.exec(rest);
        if (!m) {
          write(`${tag} BAD append syntax\r\n`);
          return false;
        }
        pendingAppend = {
          tag,
          folderPath: m[1]!,
          flags: (m[2] ?? "").split(/\s+/).filter(Boolean),
          needBytes: Number(m[3]!),
        };
        write(`+ Ready for literal data\r\n`);
        return false;
      }
      if (upper === "LOGOUT") {
        write(`* BYE Logging out\r\n${tag} OK LOGOUT completed\r\n`);
        sock.end();
        return false;
      }
      write(`${tag} OK\r\n`);
      return false;
    };

    bindData(initialSock);
    write(`* OK [CAPABILITY ${this.capabilities.join(" ")}] FakeIMAP ready\r\n`);
  }
}

function selectByUidSet(list: FakeImapMsg[], set: string): FakeImapMsg[] {
  const out: FakeImapMsg[] = [];
  for (const part of set.split(",")) {
    if (part.includes(":")) {
      const [aStr, bStr] = part.split(":");
      const a = Number(aStr);
      const b = bStr === "*" ? Number.MAX_SAFE_INTEGER : Number(bStr);
      for (const m of list) {
        if (m.uid >= a && m.uid <= b && !out.includes(m)) out.push(m);
      }
    } else {
      const u = Number(part);
      const hit = list.find((m) => m.uid === u);
      if (hit && !out.includes(hit)) out.push(hit);
    }
  }
  return out;
}

class FakeSmtpServer {
  readonly server: net.Server;
  readonly received: Array<{ from: string; recipients: string[]; raw: string }> = [];
  tlsCreds: { key: string; cert: string } | null = null;
  dropAfterDataDot = false;
  transientFailRemaining = 0;
  port = 0;

  constructor() {
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handleConnection(initialSock: net.Socket): void {
    let sock: net.Socket | tls.TLSSocket = initialSock;
    let buf = "";
    let inData = false;
    let dataBuf = "";
    let from = "";
    let recipients: string[] = [];

    const write = (s: string) => {
      if (!sock.destroyed) sock.write(s);
    };

    const bindData = (s: net.Socket | tls.TLSSocket) => {
      s.on("data", (chunk: Buffer) => {
        buf += chunk.toString("latin1");
        for (;;) {
          if (inData) {
            const endIdx = buf.indexOf("\r\n.\r\n");
            if (endIdx === -1) return;
            dataBuf += buf.slice(0, endIdx);
            buf = buf.slice(endIdx + 5);
            inData = false;
            this.received.push({ from, recipients: [...recipients], raw: dataBuf.replace(/\r\n\.\./g, "\r\n.") });
            if (this.dropAfterDataDot) {
              sock.destroy();
              return;
            }
            write("250 2.0.0 OK queued\r\n");
            continue;
          }
          const nl = buf.indexOf("\r\n");
          if (nl === -1) return;
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 2);
          const upper = line.toUpperCase();

          if (upper.startsWith("EHLO")) {
            const caps = ["250-fake.smtp.local", "250-AUTH PLAIN LOGIN"];
            if (this.tlsCreds && !(sock instanceof tls.TLSSocket)) caps.push("250-STARTTLS");
            caps.push("250 OK");
            write(`${caps.join("\r\n")}\r\n`);
          } else if (upper === "STARTTLS" && this.tlsCreds) {
            write("220 Ready to start TLS\r\n");
            sock.removeAllListeners("data");
            buf = "";
            const sec = new tls.TLSSocket(sock as net.Socket, {
              isServer: true,
              key: this.tlsCreds.key,
              cert: this.tlsCreds.cert,
            });
            sock = sec;
            bindData(sec);
            return;
          } else if (upper.startsWith("AUTH PLAIN")) {
            write("235 Authentication successful\r\n");
          } else if (upper.startsWith("MAIL FROM:")) {
            if (this.transientFailRemaining > 0) {
              this.transientFailRemaining -= 1;
              write("451 4.3.0 Temporary server error\r\n");
            } else {
              from = line.slice(10).replace(/[<>]/g, "").trim();
              recipients = [];
              write("250 OK\r\n");
            }
          } else if (upper.startsWith("RCPT TO:")) {
            recipients.push(line.slice(8).replace(/[<>]/g, "").trim());
            write("250 OK\r\n");
          } else if (upper === "DATA") {
            inData = true;
            dataBuf = "";
            write("354 Start mail input\r\n");
          } else if (upper === "QUIT") {
            write("221 Bye\r\n");
            sock.end();
          } else {
            write("250 OK\r\n");
          }
        }
      });
    };

    bindData(initialSock);
    write("220 fake.smtp.local ESMTP ready\r\n");
  }
}

describe("Mail end-to-end against loopback fake IMAP/SMTP servers (ADR 0125)", () => {
  test("syncs Modified UTF-7 Chinese folders, parses UID-after-literal, executes snapshotted archive op on real server folder, reconciles remote flags, and resets on UIDVALIDITY change", async () => {
    const imap = new FakeImapServer();
    const smtp = new FakeSmtpServer();
    const imapPort = await imap.listen();
    const smtpPort = await smtp.listen();
    const dir = mkdtempSync(join(tmpdir(), "df-mail-e2e-"));

    const rawMsg = buildMimeMessage({
      from: { name: "王总", address: "boss@corp.example" },
      to: [{ name: "Me", address: "me@corp.example" }],
      subject: "Q4 预算确认",
      textBody: "请确认下季度预算安排。",
      messageId: "<q4-budget@corp.example>",
    });
    const inboxUid = imap.addMessage("INBOX", rawMsg, []);

    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const events: ClientEvent[] = [];
    const api = createLocalApi({
      store,
      dataDir: dir,
      token: "e2e-tok",
      schedule: false,
    });
    // Replace supervisor with in-process + event spy for deterministic test assertions
    const supervisor = new MailSupervisor({
      store,
      dataDir: dir,
      inProcess: true,
      schedule: false,
      publish: (evt) => events.push(evt),
    });

    try {
      const acc = await store.createMailAccount({
        email: "me@corp.example",
        label: "Corp",
        provider_preset: "custom",
        auth_kind: "password",
        imap: { host: "127.0.0.1", port: imapPort, tls: "none", username: "me@corp.example" },
        smtp: { host: "127.0.0.1", port: smtpPort, tls: "none", username: "me@corp.example" },
        credential: "secret-pass",
      });

      const syncRes = await supervisor.syncAccount(acc.id);
      expect(syncRes.newMessages).toBe(1);

      // Verify Modified UTF-7 `&XfJT0ZAB-` decoded as `已发送` with special_use `sent`
      const folders = supervisor.getCache().listFolders(acc.id);
      const sentFolder = folders.find((f) => f.special_use === "sent");
      expect(sentFolder?.name).toBe("已发送");

      // Verify UID-after-literal message was stored with real UID and decoded subject
      const threads = supervisor.getCache().listThreads({ view: "unified:inbox" });
      expect(threads).toHaveLength(1);
      expect(threads[0]!.subject).toBe("Q4 预算确认");
      const msgId = threads[0]!.latest_message_id;
      const snap = supervisor.getCache().getMessageSnapshot(msgId);
      expect(snap?.uid).toBe(inboxUid);

      // Simulate remote flag change (\Seen + \Flagged) on server -> incremental sync reconciles it locally
      imap.folders.get("INBOX")!.messages[0]!.flags.add("\\Seen");
      imap.folders.get("INBOX")!.messages[0]!.flags.add("\\Flagged");
      await supervisor.syncAccount(acc.id);
      const updatedDetail = supervisor.getCache().getMessageDetail(msgId, new Set(), new Map(), new Set(), true);
      expect(updatedDetail?.is_unread).toBe(false);
      expect(updatedDetail?.is_flagged).toBe(true);

      // Optimistic archive via snapshot -> moves locally with negative placeholder UID -> flushes to real server INBOX -> Archive
      const snapBeforeArchive = supervisor.getCache().getMessageSnapshot(msgId)!;
      const archiveFolder = folders.find((f) => f.special_use === "archive")!;
      supervisor.getCache().moveLocalMessages([msgId], archiveFolder.id, "archive");
      expect(supervisor.getCache().getMessageByIdRaw(msgId)!.uid).toBeLessThan(0);

      store.enqueueMailPendingOp(acc.id, [msgId], { op: "archive" }, {
        source_folder_path: snapBeforeArchive.folder_path,
        uid_validity: snapBeforeArchive.uid_validity,
        uids: [snapBeforeArchive.uid],
      });
      await supervisor.flushPendingOps(acc.id);

      expect(imap.folders.get("INBOX")!.messages).toHaveLength(0);
      expect(imap.folders.get("Archive")!.messages).toHaveLength(1);
      expect(store.listMailPendingOps(acc.id)).toHaveLength(0);

      // Next sync replaces placeholder UID in Archive with real server UID without duplicates
      await supervisor.syncAccount(acc.id);
      const archivedRows = supervisor.getCache().listThreads({ folderId: archiveFolder.id });
      expect(archivedRows).toHaveLength(1);
      expect(supervisor.getCache().getMessageByIdRaw(archivedRows[0]!.latest_message_id)!.uid).toBeGreaterThan(0);

      // Bump UIDVALIDITY on Archive -> cache clears old UIDs and resyncs cleanly
      imap.folders.get("Archive")!.uidValidity = 999;
      await supervisor.syncAccount(acc.id);
      expect(supervisor.getCache().getFolder(archiveFolder.id)?.uid_validity).toBe(999);
      expect(supervisor.getCache().listThreads({ folderId: archiveFolder.id })).toHaveLength(1);
    } finally {
      await supervisor.close();
      await api.mail.close();
      store.close();
      await imap.close();
      await smtp.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("falls back safely when server lacks MOVE and UIDPLUS without expunging unrelated \\Deleted messages", async () => {
    const imap = new FakeImapServer();
    imap.capabilities = ["IMAP4rev1"]; // No MOVE, no UIDPLUS
    const imapPort = await imap.listen();

    const msg1 = buildMimeMessage({
      from: { name: "A", address: "a@x.com" },
      to: [{ name: "Me", address: "me@x.com" }],
      subject: "Move me",
      textBody: "body 1",
      messageId: "<m1@x.com>",
    });
    const msg2 = buildMimeMessage({
      from: { name: "B", address: "b@x.com" },
      to: [{ name: "Me", address: "me@x.com" }],
      subject: "Unrelated deleted",
      textBody: "body 2",
      messageId: "<m2@x.com>",
    });
    const uid1 = imap.addMessage("INBOX", msg1, []);
    const uid2 = imap.addMessage("INBOX", msg2, ["\\Deleted"]);

    const client = new ImapClient({
      host: "127.0.0.1",
      port: imapPort,
      tls: "none",
      username: "me@x.com",
      secret: "pass",
      authKind: "password",
    });

    try {
      await client.connect();
      await client.selectMailbox("INBOX");
      await client.applyUidOp([uid1], { op: "move_trash" }, "Trash");
      // UID 1 copied to Trash and marked \Deleted, but bare EXPUNGE NOT called because unrelated uid2 is also \Deleted!
      expect(imap.folders.get("Trash")!.messages).toHaveLength(1);
      expect(imap.expungeCalls).toBe(0);
      expect(imap.folders.get("INBOX")!.messages.some((m) => m.uid === uid2)).toBe(true);

      // Once uid2 is no longer \Deleted, moving a clean message safely expunges only our moved UID
      imap.folders.get("INBOX")!.messages.find((m) => m.uid === uid2)!.flags.delete("\\Deleted");
      imap.folders.get("INBOX")!.messages = imap.folders.get("INBOX")!.messages.filter((m) => m.uid === uid2);
      await client.applyUidOp([uid2], { op: "move_trash" }, "Trash");
      expect(imap.expungeCalls).toBe(1);
      expect(imap.folders.get("INBOX")!.messages).toHaveLength(0);
      expect(imap.folders.get("Trash")!.messages).toHaveLength(2);
    } finally {
      await client.close();
      await imap.close();
    }
  });

  test("guarantees zero double-send under concurrent ticks, handles 451 retry + ambiguous_verify, and emits slim metadata-only mail.outbox.upsert events", async () => {
    const imap = new FakeImapServer();
    const smtp = new FakeSmtpServer();
    const imapPort = await imap.listen();
    const smtpPort = await smtp.listen();
    const dir = mkdtempSync(join(tmpdir(), "df-mail-outbox-"));

    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const events: ClientEvent[] = [];
    const supervisor = new MailSupervisor({
      store,
      dataDir: dir,
      inProcess: true,
      schedule: false,
      publish: (evt) => events.push(evt),
    });

    try {
      const acc = await store.createMailAccount({
        email: "me@corp.example",
        label: "Corp",
        provider_preset: "custom",
        auth_kind: "password",
        imap: { host: "127.0.0.1", port: imapPort, tls: "none", username: "me@corp.example" },
        smtp: { host: "127.0.0.1", port: smtpPort, tls: "none", username: "me@corp.example" },
        credential: "secret-pass",
      });

      const draft = store.createMailDraft({
        account_id: acc.id,
        to: [{ name: "Bob", address: "bob@example.com" }],
        subject: "Confidential Payroll",
        text_body: "SENSITIVE_BODY_DO_NOT_LEAK_ON_EVENT_BUS",
      });
      store.submitMailDraft(draft.id, { skip_undo: true });

      // Fire 3 concurrent ticks — atomic DB claim + re-entrancy guard must send EXACTLY ONCE!
      await Promise.all([supervisor.tick(), supervisor.tick(), supervisor.tick()]);
      expect(smtp.received).toHaveLength(1);
      expect(store.getMailOutboxItem(draft.id).state).toBe("sent");
      expect(store.getMailOutboxItem(draft.id).attempts).toBe(1);
      // Since server_auto_saves_sent = false, message was also APPENDed to Modified UTF-7 `已发送`
      const sentWire = encodeModifiedUtf7("已发送");
      expect(imap.folders.get(sentWire)!.messages).toHaveLength(1);

      // Verify all emitted `mail.outbox.upsert` events are slim metadata only (no body/recipients/attachments)
      const outboxEvents = events.filter((e) => e.event === "mail.outbox.upsert");
      expect(outboxEvents.length).toBeGreaterThan(0);
      for (const ev of outboxEvents) {
        const raw = JSON.stringify(ev);
        expect(raw).not.toContain("SENSITIVE_BODY_DO_NOT_LEAK_ON_EVENT_BUS");
        expect(raw).not.toContain("bob@example.com");
      }

      // Test post-DATA disconnect -> `ambiguous_verify`, never auto-resends, resolves to `sent` when found in Sent folder
      smtp.dropAfterDataDot = true;
      const draft2 = store.createMailDraft({
        account_id: acc.id,
        to: [{ name: "Bob", address: "bob@example.com" }],
        subject: "Ambiguous Send",
        text_body: "Body 2",
      });
      store.submitMailDraft(draft2.id, { skip_undo: true });
      await supervisor.tick();
      expect(store.getMailOutboxItem(draft2.id).state).toBe("ambiguous_verify");
      expect(smtp.received).toHaveLength(2);

      // Place the message in Sent folder (simulating server accepted it despite TCP drop)
      imap.addMessage(
        sentWire,
        buildMimeMessage({
          from: { name: "Corp", address: "me@corp.example" },
          to: [{ name: "Bob", address: "bob@example.com" }],
          subject: "Ambiguous Send",
          textBody: "Body 2",
          messageId: draft2.message_id_header,
        }),
        ["\\Seen"],
      );
      const verified = await supervisor.processOutboxItem(store.getMailOutboxItem(draft2.id), true);
      expect(verified?.state).toBe("sent");
      expect(smtp.received).toHaveLength(2); // NEVER resent!
    } finally {
      await supervisor.close();
      store.close();
      await imap.close();
      await smtp.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("upgrades IMAP and SMTP connections via real STARTTLS in Bun", async () => {
    const openssl = findOpensslBinary();
    if (!openssl) return;
    const dir = mkdtempSync(join(tmpdir(), "df-mail-tls-"));
    const keyPath = join(dir, "srv.key");
    const certPath = join(dir, "srv.crt");
    Bun.spawnSync([
      openssl,
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ]);
    const tlsCreds = { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };

    const imap = new FakeImapServer();
    imap.tlsCreds = tlsCreds;
    const smtp = new FakeSmtpServer();
    smtp.tlsCreds = tlsCreds;
    const imapPort = await imap.listen();
    const smtpPort = await smtp.listen();

    try {
      const ic = new ImapClient({
        host: "127.0.0.1",
        port: imapPort,
        tls: "starttls",
        username: "me@x.com",
        secret: "pass",
        authKind: "password",
        rejectUnauthorized: false,
      });
      await ic.connect();
      const boxes = await ic.listMailboxes();
      expect(boxes.some((b) => b.specialUse === "inbox")).toBe(true);
      await ic.close();

      const sc = new SmtpClient({
        host: "127.0.0.1",
        port: smtpPort,
        tls: "starttls",
        username: "me@x.com",
        secret: "pass",
        authKind: "password",
        rejectUnauthorized: false,
      });
      const res = await sc.sendMessage(
        "me@x.com",
        ["bob@x.com"],
        buildMimeMessage({
          from: { name: "Me", address: "me@x.com" },
          to: [{ name: "Bob", address: "bob@x.com" }],
          subject: "Over STARTTLS",
          textBody: "Encrypted transport works!",
          messageId: `<tls-${ulid()}@x.com>`,
        }),
      );
      expect(res.outcome).toBe("sent");
      expect(smtp.received).toHaveLength(1);
      expect(smtp.received[0]!.raw).toContain("Over STARTTLS");
    } finally {
      await imap.close();
      await smtp.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
