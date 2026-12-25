/**
 * Main-daemon Mail Supervisor (ADR 0125).
 * Owns the read-side handle to `<dataDir>/mail.sqlite`, supervises the isolated `--mail-sync`
 * worker subprocess (lazy start, crash backoff, stdin credential passing), drives undo-send,
 * scheduled-send, reminder triggers, and pending-op flushes, and emits coalesced ClientEvents.
 */
import { join } from "node:path";
import {
  MAIL_CACHE_DB_NAME,
  toMailOutboxEventSummary,
  type ClientEvent,
  type MailAccount,
  type MailOutboxItem,
} from "@real-bot/protocol";
import { isoNow, isoPlus, ulid } from "../ids";
import { isCompiledBinary } from "../platform";
import type { Store } from "../store";
import { MailCacheDb } from "./cache-db";
import { MailOAuthFlowManager } from "./oauth";
import { MailWorkerEngine, type MailWorkerEvent, type MailWorkerRequest, type MailWorkerResponse, type WorkerSmimeIdentity } from "./worker";

export type MailWorkerCall = MailWorkerRequest extends infer R ? (R extends MailWorkerRequest ? Omit<R, "reqId"> : never) : never;

export type MailSupervisorOptions = {
  store: Store;
  dataDir: string;
  publish: (event: ClientEvent) => void;
  /** Run worker engine in-process (for unit tests without spawning a subprocess). */
  inProcess?: boolean;
  /** Allow self-signed certificates on loopback test servers. */
  rejectUnauthorized?: boolean;
  /** Start periodic tick loop for undo-send / scheduled-send / reminders / sync. */
  schedule?: boolean;
};

function mailWorkerCommand(): string[] {
  if (isCompiledBinary(import.meta.path)) return [process.execPath, "--mail-sync"];
  return [process.execPath, join(import.meta.dir, "..", "main.ts"), "--mail-sync"];
}

export class MailSupervisor {
  readonly oauth = new MailOAuthFlowManager();
  private readonly store: Store;
  private readonly dataDir: string;
  private readonly publish: (event: ClientEvent) => void;
  private readonly inProcess: boolean;
  private readonly rejectUnauthorized: boolean;

  private cache: MailCacheDb | null = null;
  private localEngine: MailWorkerEngine | null = null;
  private child: ReturnType<typeof Bun.spawn> | null = null;
  private childReady: Promise<void> | null = null;
  private readonly inflight = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly syncInFlight = new Set<string>();
  private readonly lastAutoSyncAt = new Map<string, number>();
  private readonly lastAmbiguousCheckAt = new Map<string, number>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickRunning = false;
  private closed = false;

  constructor(opts: MailSupervisorOptions) {
    this.store = opts.store;
    this.dataDir = opts.dataDir;
    this.publish = opts.publish;
    this.inProcess = opts.inProcess ?? false;
    this.rejectUnauthorized = opts.rejectUnauthorized ?? true;

    // Recover any outbox items interrupted mid-send into `ambiguous_verify` (never blind resend).
    const recovered = this.store.recoverCrashedOutbox();
    for (const item of recovered) {
      this.publishOutbox(item);
    }

    if (opts.schedule !== false) {
      this.tickTimer = setInterval(() => {
        void this.tick().catch(() => undefined);
      }, 2_000);
      this.tickTimer.unref();
    }
  }

  private publishOutbox(item: MailOutboxItem): void {
    this.publish({ event: "mail.outbox.upsert", occurred_at: isoNow(), ...toMailOutboxEventSummary(item) });
  }

  getCache(): MailCacheDb {
    if (!this.cache) {
      const dbPath = this.dataDir === ":memory:" ? ":memory:" : join(this.dataDir, MAIL_CACHE_DB_NAME);
      const blobDir = this.dataDir === ":memory:" ? join("/tmp", `df-mail-blobs-${ulid()}`) : join(this.dataDir, "mail-cache");
      this.cache = new MailCacheDb(dbPath, blobDir);
    }
    return this.cache;
  }

  private handleWorkerEvent(evt: MailWorkerEvent): void {
    const now = isoNow();
    if (evt.type === "folder_changed") {
      this.publish({
        event: "mail.folder.changed",
        occurred_at: now,
        account_id: String(evt.payload.account_id ?? ""),
        folder_ids: Array.isArray(evt.payload.folder_ids) ? (evt.payload.folder_ids as string[]) : [],
      });
    } else if (evt.type === "discovered_peer_cert") {
      const p = evt.payload as {
        email: string;
        subject: string;
        issuer: string;
        fingerprint: string;
        notBefore: string;
        notAfter: string;
        pemCert: string;
      };
      try {
        // Insert-only and untrusted by default until explicitly trusted by the user in Settings.
        const inserted = this.store.upsertDiscoveredPeerCertSync({
          email: p.email,
          subject: p.subject,
          issuer: p.issuer,
          fingerprint: p.fingerprint,
          pem_cert: p.pemCert,
          not_before: p.notBefore,
          not_after: p.notAfter,
        });
        if (inserted) this.publish({ event: "mail.meta.changed", occurred_at: now, area: "smime" });
      } catch {
        // ignore duplicate/invalid cert
      }
    } else if (evt.type === "oauth_token_rotated") {
      const accountId = String(evt.payload.account_id ?? "");
      const credentialJson = String(evt.payload.credential_json ?? "");
      if (accountId && credentialJson) {
        void this.store.patchMailAccount(accountId, { credential: credentialJson }).catch(() => undefined);
      }
    } else if (evt.type === "rule_reminder") {
      const p = evt.payload as {
        account_id: string;
        message_id: string;
        thread_id: string;
        subject: string;
        from_label: string;
        delay_minutes: number;
      };
      try {
        this.store.createMailReminder({
          account_id: p.account_id,
          message_id: p.message_id,
          thread_id: p.thread_id,
          subject: p.subject,
          from_label: p.from_label,
          remind_at: isoPlus(now, p.delay_minutes * 60_000),
        });
        this.publish({ event: "mail.meta.changed", occurred_at: now, area: "reminders" });
      } catch {
        // ignore
      }
    } else if (evt.type === "new_mail_notify") {
      const p = evt.payload as {
        account_id: string;
        message_id: string;
        thread_id: string;
        sender: string;
        subject: string;
        snippet?: string;
      };
      this.emitMailNotification({
        semanticKey: `mail:${p.message_id}`,
        accountId: p.account_id,
        threadId: p.thread_id,
        title: `${p.sender || "新邮件"} · 新邮件`,
        summary: p.subject || p.snippet || "收到一封新邮件",
      });
    }
  }

  private emitMailNotification(input: {
    semanticKey: string;
    accountId: string;
    threadId: string;
    title: string;
    summary: string;
  }): void {
    try {
      const account = this.store.listMailAccounts().find((a) => a.id === input.accountId);
      if (account && account.notify_mode === "off") return;
      const row = this.store.createNotification({
        semantic_key: input.semanticKey,
        kind: "mail",
        action_state: "none",
        mail_account_id: input.accountId,
        mail_thread_id: input.threadId,
        mail_title: input.title,
        mail_summary: input.summary,
      });
      const item = this.store.getNotification(row.id);
      if (item) {
        this.publish({ event: "notification.upsert", occurred_at: isoNow(), ...item });
      }
    } catch {
      // ignore duplicate or invalid mail notification
    }
  }

  private async ensureWorker(): Promise<void> {
    if (this.closed) throw new Error("mail supervisor is closed");
    if (this.inProcess) {
      if (!this.localEngine) {
        this.localEngine = new MailWorkerEngine((evt) => this.handleWorkerEvent(evt));
        await this.localEngine.handle({
          reqId: ulid(),
          cmd: "init",
          dataDir: this.dataDir,
          rejectUnauthorized: this.rejectUnauthorized,
        });
      }
      return;
    }
    if (this.childReady) return this.childReady;
    this.childReady = (async () => {
      const proc = Bun.spawn(mailWorkerCommand(), {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        env: { HOME: process.env.HOME ?? "", PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "" },
        windowsHide: true,
      });
      this.child = proc;
      void this.readChildStdout(proc);
      void proc.exited.then(() => {
        if (this.child === proc) {
          this.child = null;
          this.childReady = null;
          for (const [, waiter] of this.inflight) {
            clearTimeout(waiter.timer);
            waiter.reject(new Error("mail worker exited unexpectedly"));
          }
          this.inflight.clear();
        }
      });
      await this.callChildRaw({
        reqId: ulid(),
        cmd: "init",
        dataDir: this.dataDir,
        rejectUnauthorized: this.rejectUnauthorized,
      });
    })();
    return this.childReady;
  }

  private async readChildStdout(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
    if (!proc.stdout || typeof proc.stdout === "number") return;
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try {
              const msg = JSON.parse(line) as MailWorkerResponse | MailWorkerEvent;
              if (msg.kind === "evt") this.handleWorkerEvent(msg);
              else if (msg.kind === "res") {
                const waiter = this.inflight.get(msg.reqId);
                if (waiter) {
                  clearTimeout(waiter.timer);
                  this.inflight.delete(msg.reqId);
                  if (msg.ok) waiter.resolve(msg.data);
                  else waiter.reject(new Error(msg.error ?? "mail worker error"));
                }
              }
            } catch {
              // ignore malformed stdout line
            }
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch {
      // stream closed
    }
  }

  private callChildRaw(req: MailWorkerRequest, timeoutMs = 60_000): Promise<unknown> {
    if (!this.child || !this.child.stdin || typeof this.child.stdin === "number") {
      return Promise.reject(new Error("mail worker stdin unavailable"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.inflight.delete(req.reqId)) {
          reject(new Error(`mail worker command ${req.cmd} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      timer.unref();
      this.inflight.set(req.reqId, { resolve, reject, timer });
      (this.child!.stdin as { write: (s: string) => void }).write(`${JSON.stringify(req)}\n`);
    });
  }

  async callWorker(req: MailWorkerCall): Promise<unknown> {
    await this.ensureWorker();
    const full = { ...req, reqId: ulid() } as MailWorkerRequest;
    if (this.inProcess) {
      return this.localEngine!.handle(full);
    }
    const timeoutMs = req.cmd === "sync_account" ? 180_000 : 60_000;
    return this.callChildRaw(full, timeoutMs);
  }

  private async loadSmimeContext(): Promise<{ identities: WorkerSmimeIdentity[]; trustedCertPems: string[] }> {
    const certs = this.store.listMailSmimeCerts();
    const identities: WorkerSmimeIdentity[] = [];
    const trustedCertPems: string[] = [];
    for (const c of certs) {
      const row = this.store.getMailSmimeCertRow(c.id);
      if (!row) continue;
      if (row.trusted) trustedCertPems.push(row.pem_cert);
      if (row.kind === "identity" && row.has_private_key && row.p12_relpath) {
        const passphrase = await this.store.getMailSmimePassphrase(row.id);
        identities.push({
          id: row.id,
          email: row.email,
          pemCert: row.pem_cert,
          p12Path: join(this.dataDir, row.p12_relpath),
          passphrase,
        });
      }
    }
    return { identities, trustedCertPems };
  }

  async testAccount(account: MailAccount, overrideSecret?: string): Promise<{ ok: boolean; folderCount: number }> {
    const secret = overrideSecret ?? (await this.store.getMailAccountCredential(account.id)) ?? "";
    if (!secret) throw new Error("account credential not set");
    return (await this.callWorker({ cmd: "test_connection", account, secret })) as { ok: boolean; folderCount: number };
  }

  syncAccountInBackground(accountId: string): boolean {
    if (this.syncInFlight.has(accountId)) return false;
    void this.syncAccount(accountId).catch(() => undefined);
    return true;
  }

  async fetchMessageBody(messageId: string): Promise<{ ok: boolean }> {
    const rec = this.getCache().getMessageByIdRaw(messageId);
    if (!rec) throw new Error("message not found");
    const account = this.store.getMailAccount(rec.account_id);
    const secret = await this.store.getMailAccountCredential(rec.account_id);
    if (!secret) throw new Error("account credentials missing");
    const { identities, trustedCertPems } = await this.loadSmimeContext();
    return (await this.callWorker({
      cmd: "fetch_body",
      account,
      secret,
      messageId: rec.id,
      smimeIdentities: identities,
      trustedCertPems,
    })) as { ok: boolean };
  }

  async syncAccount(accountId: string): Promise<{ syncedFolders: number; newMessages: number }> {
    if (this.syncInFlight.has(accountId)) {
      return { syncedFolders: 0, newMessages: 0 };
    }
    this.syncInFlight.add(accountId);
    this.lastAutoSyncAt.set(accountId, Date.now());
    const account = this.store.getMailAccount(accountId);
    const secret = await this.store.getMailAccountCredential(accountId);
    if (!secret) {
      this.syncInFlight.delete(accountId);
      const updated = this.store.setMailAccountSyncState(accountId, { status: "auth_required", last_error: "Missing credentials" });
      if (updated) this.emitSyncState(updated);
      throw new Error("missing account credential");
    }
    const syncing = this.store.setMailAccountSyncState(accountId, { status: "syncing", last_error: null });
    if (syncing) this.emitSyncState(syncing);

    try {
      const { identities, trustedCertPems } = await this.loadSmimeContext();
      const res = (await this.callWorker({
        cmd: "sync_account",
        account,
        secret,
        rules: this.store.listMailRules(),
        vipEmails: this.store.listMailVips().map((v) => v.email),
        blockedSenders: this.store.listBlockedMailSenders(),
        smimeIdentities: identities,
        trustedCertPems,
      })) as { syncedFolders: number; newMessages: number };
      const done = this.store.setMailAccountSyncState(accountId, { status: "connected", last_sync_at: isoNow(), last_error: null });
      if (done) this.emitSyncState(done);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuth = /auth|login|xoauth2|535|534|token refresh/i.test(msg);
      const failed = this.store.setMailAccountSyncState(accountId, {
        status: isAuth ? "auth_required" : "error",
        last_error: msg,
      });
      if (failed) this.emitSyncState(failed);
      throw err;
    } finally {
      this.syncInFlight.delete(accountId);
    }
  }

  /**
   * Process an outbox item. When `alreadyClaimed` is true (dispatched via `claimNextQueuedOutboxItem`),
   * the row is already atomically in `sending` state with `attempts` incremented once.
   */
  async processOutboxItem(item: MailOutboxItem, alreadyClaimed = false): Promise<MailOutboxItem | null> {
    const account = this.store.getMailAccount(item.account_id);
    const secret = await this.store.getMailAccountCredential(item.account_id);
    if (!secret) {
      const failed = this.store.transitionMailOutboxState(item.id, "failed_permanent", "Account credentials missing");
      if (failed) this.publishOutbox(failed);
      return failed;
    }

    if (item.state === "ambiguous_verify") {
      const res = (await this.callWorker({
        cmd: "verify_ambiguous_send",
        account,
        secret,
        messageIdHeader: item.message_id_header,
      })) as { found: boolean };
      const next = this.store.transitionMailOutboxState(
        item.id,
        res.found ? "sent" : "ambiguous_verify",
        res.found ? null : "Could not confirm delivery in Sent folder; retry manually if needed",
      );
      if (next) this.publishOutbox(next);
      return next;
    }

    let current = item;
    if (!alreadyClaimed) {
      const sending = this.store.transitionMailOutboxState(item.id, "sending", null, { incrementAttempts: true });
      if (sending) {
        current = sending;
        this.publishOutbox(sending);
      }
    } else {
      this.publishOutbox(current);
    }

    let signer: { pemCert: string; p12Path: string; passphrase: string } | null = null;
    const certId = current.smime_cert_id ?? account.default_smime_cert_id;
    let senderCertPem: string | null = null;
    if (certId) {
      const certRow = this.store.getMailSmimeCertRow(certId);
      if (certRow) {
        senderCertPem = certRow.pem_cert;
        if (current.smime_sign && certRow.p12_relpath) {
          signer = {
            pemCert: certRow.pem_cert,
            p12Path: join(this.dataDir, certRow.p12_relpath),
            passphrase: (await this.store.getMailSmimePassphrase(certRow.id)) ?? "",
          };
        }
      }
    }

    let recipientCertPems: string[] | undefined;
    if (current.smime_encrypt) {
      if (current.bcc.length > 0) {
        const failed = this.store.transitionMailOutboxState(current.id, "failed_permanent", "S/MIME encryption cannot be used with Bcc recipients");
        if (failed) this.publishOutbox(failed);
        return failed;
      }
      const recipients = [...current.to, ...current.cc].map((a) => a.address);
      const found = this.store.findPeerSmimeCertsByEmails(recipients);
      const missing = recipients.filter((addr) => !found.has(addr.toLowerCase()));
      if (missing.length) {
        const failed = this.store.transitionMailOutboxState(current.id, "failed_permanent", `Missing trusted S/MIME certificates for: ${missing.join(", ")}`);
        if (failed) this.publishOutbox(failed);
        return failed;
      }
      const pems = new Set([...found.values()].map((r) => r.pem_cert));
      // Include sender's own identity cert so sender can read their Sent copy.
      if (senderCertPem) pems.add(senderCertPem);
      recipientCertPems = [...pems];
    }

    const res = (await this.callWorker({
      cmd: "send_outbox",
      account,
      secret,
      item: current,
      signer,
      recipientCertPems,
    })) as { outcome: "sent" | "ambiguous_verify" | "failed_retryable" | "failed_permanent"; error?: string };

    const exhausted = res.outcome === "failed_retryable" && current.attempts >= 3;
    const finalState = exhausted ? "failed_permanent" : res.outcome;
    const nextRetryAt =
      finalState === "failed_retryable" ? isoPlus(isoNow(), 30_000 * 2 ** Math.max(0, current.attempts - 1)) : null;
    const settled = this.store.transitionMailOutboxState(current.id, finalState, res.error ?? null, { nextRetryAt });
    if (settled) this.publishOutbox(settled);
    return settled;
  }

  async flushPendingOps(accountId?: string): Promise<void> {
    const ops = this.store.listDueMailPendingOps(accountId);
    for (const pending of ops) {
      try {
        const account = this.store.getMailAccount(pending.account_id);
        const secret = await this.store.getMailAccountCredential(pending.account_id);
        if (!secret) continue;
        await this.callWorker({
          cmd: "apply_op",
          account,
          secret,
          messageIds: pending.message_ids,
          op: pending.op,
          sourceFolderPath: pending.source_folder_path,
          uidValidity: pending.uid_validity,
          uids: pending.uids,
        });
        this.store.completeMailPendingOp(pending.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const permanent = msg.startsWith("UIDVALIDITY_CHANGED:");
        this.store.failMailPendingOp(pending.id, msg, permanent);
      }
    }
  }

  /** Periodic tick: promotes due outbox items, atomically claims & dispatches sends, checks ambiguous sends, triggers reminders, flushes ops, and runs periodic incremental sync. */
  async tick(): Promise<void> {
    if (this.closed || this.tickRunning) return;
    this.tickRunning = true;
    try {
      const promoted = this.store.promoteDueOutboxItems();
      for (const item of promoted) {
        this.publishOutbox(item);
      }
      // Atomically claim queued outbox items one by one so overlapping calls can never double-send.
      for (;;) {
        const claimed = this.store.claimNextQueuedOutboxItem();
        if (!claimed) break;
        await this.processOutboxItem(claimed, true).catch(() => undefined);
      }
      // Periodically verify `ambiguous_verify` items against Sent folder (at most once every 30s per item).
      const ambiguous = this.store.listMailOutbox({ states: ["ambiguous_verify"] });
      const nowMs = Date.now();
      for (const item of ambiguous) {
        const last = this.lastAmbiguousCheckAt.get(item.id) ?? 0;
        if (nowMs - last < 30_000) continue;
        this.lastAmbiguousCheckAt.set(item.id, nowMs);
        await this.processOutboxItem(item, true).catch(() => undefined);
      }
      const dueReminders = this.store.triggerDueMailReminders();
      if (dueReminders.length) {
        for (const rem of dueReminders) {
          this.emitMailNotification({
            semanticKey: `mail_reminder:${rem.id}`,
            accountId: rem.account_id,
            threadId: rem.thread_id,
            title: `稍后提醒 · ${rem.from_label || "邮件"}`,
            summary: rem.subject || "你设置的邮件提醒已到期",
          });
        }
        this.publish({ event: "mail.meta.changed", occurred_at: isoNow(), area: "reminders" });
      }
      const dueOps = this.store.listDueMailPendingOps();
      if (dueOps.length) {
        await this.flushPendingOps().catch(() => undefined);
      }
      // Periodic background incremental sync for enabled accounts every 60s
      // (and immediately once after a cache rebuild leaves an account with 0 folders).
      const accounts = this.store.listMailAccounts();
      for (const acc of accounts) {
        if (!acc.enabled || acc.status === "auth_required" || acc.status === "paused") continue;
        const lastSync = this.lastAutoSyncAt.get(acc.id) ?? (acc.last_sync_at ? Date.parse(acc.last_sync_at) : 0);
        const cacheEmpty = !this.lastAutoSyncAt.has(acc.id) && this.getCache().listFolders(acc.id).length === 0;
        if ((cacheEmpty || nowMs - lastSync >= 60_000) && !this.syncInFlight.has(acc.id)) {
          this.syncAccountInBackground(acc.id);
        }
      }
    } finally {
      this.tickRunning = false;
    }
  }

  private emitSyncState(account: MailAccount): void {
    this.publish({
      event: "mail.sync.state",
      occurred_at: isoNow(),
      state: {
        account_id: account.id,
        status: account.status,
        progress: null,
        last_sync_at: account.last_sync_at,
        last_error: account.last_error,
      },
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.oauth.closeAll();
    if (this.child) {
      await this.callChildRaw({ reqId: ulid(), cmd: "shutdown" }).catch(() => undefined);
      this.child.kill();
      this.child = null;
    }
    this.cache?.close();
    this.cache = null;
  }
}
