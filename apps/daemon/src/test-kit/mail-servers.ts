/**
 * Loopback IMAP4rev1 and SMTP servers for tests (ADR 0125): enough of each to sync, move, append and
 * deliver against, with what they were sent kept to look at. Taken out of `mail-e2e.test.ts`, which
 * drives the protocol engine with them; the agents' mail tools go through the same two.
 */
import net from "node:net";
import tls from "node:tls";
import { encodeModifiedUtf7 } from "../mail/imap-client";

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

export class FakeImapServer {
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

export class FakeSmtpServer {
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
