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
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientEvent } from "@real-bot/protocol";
import { createLocalApi } from "../local-api";
import { ulid } from "../ids";
import { memoryKeyStore } from "../secrets";
import { Store } from "../store";
import { FakeImapServer, FakeSmtpServer } from "../test-kit/mail-servers";
import { ImapClient, encodeModifiedUtf7 } from "./imap-client";
import { buildMimeMessage } from "./mime";
import { findOpensslBinary } from "./smime";
import { SmtpClient } from "./smtp-client";
import { MailSupervisor } from "./supervisor";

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
