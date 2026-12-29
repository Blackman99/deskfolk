import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerAppDataDir } from "../engine/agent/app-data-guard";
import { memoryKeyStore } from "../secrets";
import { Store } from "../store";
import { serializeToolResult } from "../tool-results";
import { runWorkspaceTool } from "../workspace-tools";
import { MailCacheDb } from "./cache-db";
import { assertSafeEmailAddress, buildMimeMessage } from "./mime";
import { SmtpClient } from "./smtp-client";

describe("Phase 0 security hardening & mail engine fixes", () => {
  test("workspace-tools read_file and shell refuse Deskfolk data dir protected files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "df-appdata-ws-"));
    const ws = mkdtempSync(join(tmpdir(), "df-ws-bot-"));
    const unregister = registerAppDataDir(dir);
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    try {
      store.patchSettingsSync({ workspace_path: ws });
      writeFileSync(join(dir, "local-api.json"), '{"token":"secret"}');
      symlinkSync(join(dir, "local-api.json"), join(ws, "link.json"));

      const ctx = { store, signal: new AbortController().signal };
      const r1 = await runWorkspaceTool(ctx, "read_file", { path: join(dir, "local-api.json") });
      expect(r1.ok).toBe(false);
      expect(r1.error?.code).toBe("refused");

      const r2 = await runWorkspaceTool(ctx, "read_file", { path: "link.json" });
      expect(r2.ok).toBe(false);
      expect(r2.error?.code).toBe("refused");

      const r3 = await runWorkspaceTool(ctx, "shell", { command: `cat ${join(dir, "local-api.json")}` });
      expect(r3.ok).toBe(false);
      expect(r3.error?.code).toBe("refused");
    } finally {
      store.close();
      unregister();
      rmSync(dir, { recursive: true, force: true });
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("rejects CRLF/header injection in addresses and MIME/SMTP", async () => {
    expect(() => assertSafeEmailAddress("evil@example.com\r\nRCPT TO:<victim@example.com>")).toThrow();
    expect(() => assertSafeEmailAddress("evil@example.com>")).toThrow();
    expect(() => assertSafeEmailAddress("a@example.com,b@example.com")).toThrow();
    // Names people have, and a mail server inside a company network.
    for (const address of ["o'brien@example.com", "a/b@example.com", "a+b@example.com", "用户@例子.中国", "me@mailhost"]) {
      expect(assertSafeEmailAddress(address)).toBe(address);
    }
    expect(() =>
      buildMimeMessage({
        from: { name: "Me", address: "me@example.com" },
        to: [{ name: "Bad", address: "bad@example.com\r\nBcc: spy@evil.com" }],
        subject: "Hi",
        textBody: "Body",
        messageId: "<1@example.com>",
      }),
    ).toThrow();
    expect(() =>
      buildMimeMessage({
        from: { name: "Me", address: "me@example.com" },
        to: [{ name: "Ok", address: "ok@example.com" }],
        subject: "Hi",
        textBody: "Body",
        messageId: "<1@example.com>",
        inReplyTo: "<a@b>\r\nBcc: spy@evil.com",
      }),
    ).toThrow();

    const client = new SmtpClient({
      host: "127.0.0.1",
      port: 1,
      tls: "none",
      username: "u",
      secret: "p",
      authKind: "password",
    });
    const res = await client.sendMessage(
      "me@example.com",
      ["ok@example.com\r\nDATA"],
      new Uint8Array(0),
    );
    expect(res.outcome).toBe("failed_permanent");
  });

  test("reschedule rejects draft and retry rejects ambiguous_verify by default", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    try {
      const acc = await store.createMailAccount({
        email: "me@example.com",
        provider_preset: "custom",
        imap: { host: "imap.example.com", port: 993, tls: "tls", username: "me@example.com" },
        smtp: { host: "smtp.example.com", port: 465, tls: "tls", username: "me@example.com" },
        credential: "pw",
      });
      const draft = store.createMailDraft({
        account_id: acc.id,
        to: [{ name: "", address: "bob@example.com" }],
        subject: "Test",
        text_body: "Body",
      });
      const future = new Date(Date.now() + 3600_000).toISOString();
      expect(() => store.rescheduleMailOutbox(draft.id, future)).toThrow();

      // Transition to scheduled via submitMailDraft -> then reschedule works
      const sched = store.submitMailDraft(draft.id, { scheduled_at: future });
      expect(sched.state).toBe("scheduled");
      const moved = store.rescheduleMailOutbox(draft.id, new Date(Date.now() + 7200_000).toISOString());
      expect(moved.state).toBe("scheduled");

      // ambiguous_verify must NOT blindly retry
      store.db.run("UPDATE mail_outbox SET state = 'ambiguous_verify' WHERE id = ?", [draft.id]);
      expect(() => store.retryMailOutbox(draft.id)).toThrow();
      // Your own press on the row still sends it again.
      expect(store.retryMailOutbox(draft.id, { forceAmbiguous: true }).state).toBe("queued");
    } finally {
      store.close();
    }
  });

  test("upsertMessage replaces attachments cleanly on body refetch and removes orphan blobs", () => {
    const blobDir = mkdtempSync(join(tmpdir(), "df-mail-blobs-"));
    const cache = new MailCacheDb(":memory:", blobDir);
    try {
      const f = cache.upsertFolder({
        id: "f1",
        account_id: "a1",
        path: "INBOX",
        delimiter: "/",
        name: "INBOX",
        special_use: "inbox",
        uid_validity: 1,
      });
      const p1 = join(blobDir, "old.txt");
      const p2 = join(blobDir, "new.txt");
      writeFileSync(p1, "old");
      writeFileSync(p2, "new");

      const base = {
        id: "m1",
        account_id: "a1",
        folder_id: f.id,
        folder_role: "inbox" as const,
        uid: 42,
        message_id: "<42@example.com>",
        thread_id: "thr1",
        from: [{ name: "A", address: "a@example.com" }],
        to: [{ name: "B", address: "b@example.com" }],
        cc: [],
        bcc: [],
        reply_to: [],
        subject: "Att test",
        snippet: "hi",
        date_ms: Date.now(),
        size: 100,
        is_unread: false,
        is_flagged: false,
        flag_color: null,
        is_answered: false,
        is_forwarded: false,
        is_muted: false,
        has_attachments: true,
        smime_state: "none" as const,
        text_body: "hi",
        html_body: null,
        has_remote_images: false,
        raw_headers: [],
        body_fetched: true,
      };
      cache.upsertMessage({
        ...base,
        attachments: [{ id: "att1", part_id: "2", cid: null, filename: "a.txt", mime_type: "text/plain", size: 3, is_inline: false, local_path: p1 }],
      });
      cache.upsertMessage({
        ...base,
        attachments: [{ id: "att2", part_id: "2", cid: null, filename: "a.txt", mime_type: "text/plain", size: 3, is_inline: false, local_path: p2 }],
      });
      const detail = cache.getMessageDetail("m1", new Set(), new Map(), new Set(), true);
      expect(detail?.attachments.length).toBe(1);
      expect(detail?.attachments[0]?.id).toBe("att2");
      expect(existsSync(p1)).toBe(false);
      expect(existsSync(p2)).toBe(true);
    } finally {
      cache.close();
      rmSync(blobDir, { recursive: true, force: true });
    }
  });

  test("serializeToolResult with noSpillover never writes sensitive mail to workspace", () => {
    const ws = mkdtempSync(join(tmpdir(), "df-spill-"));
    try {
      const payload = { ok: true, data: { body: "SECRET_MAIL_CONTENT ".repeat(1000) } };
      const out = JSON.parse(serializeToolResult(payload, ws, null, { noSpillover: true }));
      expect(out.truncated).toBe(true);
      expect(out.full_result_saved).toBe(false);
      expect(existsSync(join(ws, "tool-results"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
