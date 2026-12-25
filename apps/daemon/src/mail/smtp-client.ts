/**
 * Zero-dependency RFC 5321 SMTP client over `node:tls` / `node:net` (ADR 0125).
 * Supports direct TLS (465), STARTTLS (587), AUTH PLAIN, AUTH LOGIN, AUTH XOAUTH2,
 * dot-stuffing, and strict post-DATA ambiguity detection so interrupted sends never double-send.
 */
import net from "node:net";
import tls from "node:tls";
import type { MailTlsMode } from "@real-bot/protocol";
import { encodeXoauth2 } from "./imap-client";

export type SmtpConnectionOptions = {
  host: string;
  port: number;
  tls: MailTlsMode;
  username: string;
  secret: string;
  authKind: "password" | "oauth_google" | "oauth_microsoft";
  rejectUnauthorized?: boolean;
  timeoutMs?: number;
};

export type SmtpSendResult =
  | { outcome: "sent"; response: string }
  | { outcome: "ambiguous_verify"; error: string }
  | { outcome: "failed_retryable"; error: string }
  | { outcome: "failed_permanent"; error: string };

import { assertSafeEmailAddress } from "./mime";

const CRLF = "\r\n";

export function dotStuffMime(raw: Uint8Array): Uint8Array {
  const out: number[] = [];
  let atLineStart = true;
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i]!;
    if (atLineStart && b === 0x2e) {
      out.push(0x2e);
    }
    if (b === 0x0d && i + 1 < raw.length && raw[i + 1] === 0x0a) {
      out.push(0x0d, 0x0a);
      i += 1;
      atLineStart = true;
      continue;
    }
    if (b === 0x0a) {
      out.push(0x0d, 0x0a);
      atLineStart = true;
      continue;
    }
    out.push(b);
    atLineStart = false;
  }
  if (out.length < 2 || out[out.length - 2] !== 0x0d || out[out.length - 1] !== 0x0a) {
    out.push(0x0d, 0x0a);
  }
  return new Uint8Array(out);
}

export class SmtpClient {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buf = "";
  private waiter: (() => void) | null = null;
  private closedErr: Error | null = null;
  private readonly opts: SmtpConnectionOptions;
  private readonly timeoutMs: number;

  constructor(opts: SmtpConnectionOptions) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 25_000;
  }

  private attach(sock: net.Socket | tls.TLSSocket): void {
    this.socket = sock;
    this.closedErr = null;
    sock.on("data", (chunk: Buffer) => {
      this.buf += chunk.toString("utf8");
      const w = this.waiter;
      this.waiter = null;
      w?.();
    });
    sock.on("error", (err) => {
      this.closedErr = err;
      const w = this.waiter;
      this.waiter = null;
      w?.();
    });
    sock.on("close", () => {
      this.closedErr ??= new Error("SMTP connection closed");
      const w = this.waiter;
      this.waiter = null;
      w?.();
    });
  }

  private async readResponse(): Promise<{ code: number; lines: string[]; text: string }> {
    const lines: string[] = [];
    for (;;) {
      let idx = this.buf.indexOf(CRLF);
      while (idx === -1) {
        if (this.closedErr) throw this.closedErr;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.waiter = null;
            reject(new Error("SMTP read timeout"));
          }, this.timeoutMs);
          this.waiter = () => {
            clearTimeout(timer);
            if (this.closedErr && !this.buf.length) reject(this.closedErr);
            else resolve();
          };
        });
        idx = this.buf.indexOf(CRLF);
      }
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      lines.push(line);
      if (line.length >= 4 && line[3] === "-") continue;
      const code = Number(line.slice(0, 3));
      return { code, lines, text: lines.join(" | ") };
    }
  }

  private async cmd(line: string): Promise<{ code: number; lines: string[]; text: string }> {
    if (!this.socket) throw new Error("SMTP not connected");
    this.socket.write(`${line}${CRLF}`);
    return this.readResponse();
  }

  async connectAndAuth(): Promise<string[]> {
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
    this.attach(sock);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`SMTP connect timeout to ${this.opts.host}:${this.opts.port}`)), this.timeoutMs);
      sock.once(this.opts.tls === "tls" ? "secureConnect" : "connect", () => {
        clearTimeout(timer);
        resolve();
      });
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const banner = await this.readResponse();
    if (banner.code !== 220) throw new Error(`Unexpected SMTP banner: ${banner.text}`);

    let ehlo = await this.cmd("EHLO deskfolk.local");
    if (ehlo.code !== 250) throw new Error(`SMTP EHLO failed: ${ehlo.text}`);

    if (this.opts.tls === "starttls") {
      const st = await this.cmd("STARTTLS");
      if (st.code !== 220) throw new Error(`SMTP STARTTLS failed: ${st.text}`);
      const raw = this.socket as net.Socket;
      raw.removeAllListeners("data");
      raw.removeAllListeners("error");
      raw.removeAllListeners("close");
      // Discard any unencrypted buffered bytes before TLS upgrade (RFC 3207 response injection guard).
      this.buf = "";
      const sec = tls.connect({ socket: raw, ...(servername ? { servername } : {}), rejectUnauthorized });
      this.attach(sec);
      await new Promise<void>((resolve, reject) => {
        sec.once("secureConnect", resolve);
        sec.once("error", reject);
      });
      ehlo = await this.cmd("EHLO deskfolk.local");
      if (ehlo.code !== 250) throw new Error(`SMTP post-TLS EHLO failed: ${ehlo.text}`);
    }

    const caps = ehlo.lines.map((l) => l.slice(4).toUpperCase());
    if (this.opts.authKind === "oauth_google" || this.opts.authKind === "oauth_microsoft") {
      const res = await this.cmd(`AUTH XOAUTH2 ${encodeXoauth2(this.opts.username, this.opts.secret)}`);
      if (res.code !== 235) throw new Error(`SMTP XOAUTH2 failed: ${res.text}`);
    } else if (caps.some((c) => c.includes("PLAIN"))) {
      const payload = Buffer.from(`\x00${this.opts.username}\x00${this.opts.secret}`, "utf8").toString("base64");
      const res = await this.cmd(`AUTH PLAIN ${payload}`);
      if (res.code !== 235) throw new Error(`SMTP AUTH PLAIN failed: ${res.text}`);
    } else {
      const step1 = await this.cmd("AUTH LOGIN");
      if (step1.code !== 334) throw new Error(`SMTP AUTH LOGIN failed: ${step1.text}`);
      const step2 = await this.cmd(Buffer.from(this.opts.username, "utf8").toString("base64"));
      if (step2.code !== 334) throw new Error(`SMTP AUTH LOGIN user rejected: ${step2.text}`);
      const step3 = await this.cmd(Buffer.from(this.opts.secret, "utf8").toString("base64"));
      if (step3.code !== 235) throw new Error(`SMTP AUTH LOGIN failed: ${step3.text}`);
    }
    return caps;
  }

  async sendMessage(from: string, recipients: string[], rawMime: Uint8Array): Promise<SmtpSendResult> {
    let safeFrom: string;
    let safeRecipients: string[];
    try {
      safeFrom = assertSafeEmailAddress(from, "MAIL FROM");
      safeRecipients = recipients.map((r) => assertSafeEmailAddress(r, "RCPT TO"));
    } catch (err) {
      return { outcome: "failed_permanent", error: err instanceof Error ? err.message : String(err) };
    }
    let dataSubmitted = false;
    try {
      await this.connectAndAuth();
      const mailFrom = await this.cmd(`MAIL FROM:<${safeFrom}>`);
      if (mailFrom.code >= 500) return { outcome: "failed_permanent", error: mailFrom.text };
      if (mailFrom.code >= 400) return { outcome: "failed_retryable", error: mailFrom.text };

      for (const rcpt of safeRecipients) {
        const res = await this.cmd(`RCPT TO:<${rcpt}>`);
        if (res.code >= 500) return { outcome: "failed_permanent", error: `Recipient ${rcpt} rejected: ${res.text}` };
        if (res.code >= 400) return { outcome: "failed_retryable", error: `Recipient ${rcpt} deferred: ${res.text}` };
      }

      const dataInit = await this.cmd("DATA");
      if (dataInit.code !== 354) {
        return { outcome: dataInit.code >= 500 ? "failed_permanent" : "failed_retryable", error: dataInit.text };
      }

      const stuffed = dotStuffMime(rawMime);
      this.socket!.write(Buffer.from(stuffed));
      dataSubmitted = true;
      this.socket!.write(`.${CRLF}`);

      const finalRes = await this.readResponse();
      if (finalRes.code >= 200 && finalRes.code < 300) {
        return { outcome: "sent", response: finalRes.text };
      }
      if (finalRes.code >= 500) return { outcome: "failed_permanent", error: finalRes.text };
      return { outcome: "failed_retryable", error: finalRes.text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (dataSubmitted) {
        // Disconnected after final `.` was written: server may have accepted the message!
        // Never blindly resend — verify Sent folder via Message-ID first.
        return { outcome: "ambiguous_verify", error: msg };
      }
      if (/535|534|AUTH|LOGIN|XOAUTH2/i.test(msg)) {
        return { outcome: "failed_permanent", error: msg };
      }
      return { outcome: "failed_retryable", error: msg };
    } finally {
      await this.close();
    }
  }

  async close(): Promise<void> {
    if (!this.socket) return;
    try {
      this.socket.write(`QUIT${CRLF}`);
    } catch {
      // ignore
    } finally {
      this.socket.destroy();
      this.socket = null;
    }
  }
}
