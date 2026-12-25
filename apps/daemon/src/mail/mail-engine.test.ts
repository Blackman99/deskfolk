import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MailCacheDb } from "./cache-db";
import { isPrivateOrReservedIp } from "./image-proxy";
import { buildMimeMessage, buildMimeParts, decodeMimeWords, parseMimeMessage, splitMboxMessages } from "./mime";
import { decodeModifiedUtf7, encodeModifiedUtf7 } from "./imap-client";
import { evaluateMailRules } from "./rules-engine";
import { sanitizeMailHtml } from "./sanitizer";
import { extractPkcs12, findOpensslBinary, smimeDecryptMime, smimeEncryptMime, smimeSignMime, smimeVerifyMime, wrapSmimeWithEnvelopeHeaders } from "./smime";
import { dotStuffMime } from "./smtp-client";
import { computeThreadId, normalizeThreadSubject } from "./threader";
import { Store } from "../store";
import { memoryKeyStore } from "../secrets";
import { isoPlus } from "../ids";

describe("mail MIME, sanitizer, and threading (ADR 0125)", () => {
  test("builds and parses UTF-8 multipart/alternative + attachment MIME round-trip", () => {
    const raw = buildMimeMessage({
      from: { name: "张三", address: "zhangsan@example.com" },
      to: [{ name: "李四", address: "lisi@example.com" }],
      cc: [{ name: "王五", address: "wangwu@example.com" }],
      subject: "季度财务报告 Q4",
      textBody: "请查收附件中的财务报表。",
      htmlBody: `<p>请查收附件</p><img src="https://tracker.evil.example/px.gif"><script>alert(1)</script>`,
      messageId: "<msg-1@example.com>",
      attachments: [
        { filename: "报告.txt", mimeType: "text/plain", content: new TextEncoder().encode("Revenue: 100M") },
      ],
    });
    const parsed = parseMimeMessage(raw);
    expect(parsed.subject).toBe("季度财务报告 Q4");
    expect(parsed.from[0]).toEqual({ name: "张三", address: "zhangsan@example.com" });
    expect(parsed.to[0]?.address).toBe("lisi@example.com");
    expect(parsed.cc[0]?.address).toBe("wangwu@example.com");
    expect(parsed.textBody).toContain("财务报表");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]!.filename).toBe("报告.txt");
    expect(new TextDecoder().decode(parsed.attachments[0]!.content)).toBe("Revenue: 100M");

    const sanitized = sanitizeMailHtml(parsed.htmlBody!, parsed.attachments, false);
    expect(sanitized.html).not.toContain("<script");
    expect(sanitized.html).not.toContain("alert(1)");
    expect(sanitized.hasRemoteImages).toBe(true);
    expect(sanitized.html).toContain('data-df-blocked-src="https://tracker.evil.example/px.gif"');
    expect(sanitized.html).toContain('src=""');
  });

  test("decodes GBK RFC 2047 encoded words and splits .mbox", () => {
    const gbkBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]); // "中文" in GBK
    const word = `=?GBK?B?${Buffer.from(gbkBytes).toString("base64")}?=`;
    expect(decodeMimeWords(word)).toBe("中文");

    const mbox = [
      "From a@example.com Mon Jan 1 00:00:00 2026",
      "From: a@example.com",
      "Subject: First",
      "",
      "Hello 1",
      ">From someone quoted",
      "From b@example.com Mon Jan 1 01:00:00 2026",
      "From: b@example.com",
      "Subject: Second",
      "",
      "Hello 2",
    ].join("\r\n");
    const split = splitMboxMessages(new TextEncoder().encode(mbox));
    expect(split).toHaveLength(2);
    expect(parseMimeMessage(split[0]!).subject).toBe("First");
    expect(parseMimeMessage(split[0]!).textBody).toContain("From someone quoted");
    expect(parseMimeMessage(split[1]!).subject).toBe("Second");
  });

  test("preserves 8-bit UTF-8 octets (0x80..0x9F) across multipart, quoted-printable, mbox, and SMTP dot-stuffing", () => {
    const sample = "根据您的搜索，为您推荐 westlakedata1.site。* 需要帮助？请联系我们。客户编号： 711767509";
    const binaryPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x80, 0x82, 0x8c, 0x8e, 0x9a, 0x9c, 0x9f]);

    // 1. Nested multipart/mixed > multipart/alternative with 8bit UTF-8, boundary prefix collision,
    //    quoted-printable containing both soft breaks & literal 8-bit UTF-8, and raw binary attachment.
    const rawParts = [
      new TextEncoder().encode(
        [
          "From: GoDaddy <offers@godaddy.com>",
          "To: user@example.com",
          "Subject: 根据您的搜索，为您推荐",
          'Content-Type: multipart/mixed; boundary="b"',
          "",
          "--b",
          'Content-Type: multipart/alternative; boundary="b_inner"',
          "",
          "--b_inner",
          'Content-Type: text/plain; charset="utf-8"',
          "Content-Transfer-Encoding: 8bit",
          "",
          `${sample} (inline --b token)`,
          "--b_inner",
          'Content-Type: text/html; charset="utf-8"',
          "Content-Transfer-Encoding: quoted-printable",
          "",
          `<h1>=E6=A0=B9=E6=8D=AE= \r\n=E6=82=A8=E7=9A=84搜索，为您推荐</h1><p>${sample}</p>`,
          "--b_inner--",
          "--b",
          'Content-Type: application/octet-stream; name="raw.bin"',
          'Content-Disposition: attachment; filename="raw.bin"',
          "Content-Transfer-Encoding: binary",
          "",
          "",
        ].join("\r\n"),
      ),
      binaryPayload,
      new TextEncoder().encode("\r\n--b--\r\n"),
    ];
    const totalLen = rawParts.reduce((s, p) => s + p.byteLength, 0);
    const rawMultipart = new Uint8Array(totalLen);
    let off = 0;
    for (const p of rawParts) {
      rawMultipart.set(p, off);
      off += p.byteLength;
    }

    const parsed = parseMimeMessage(rawMultipart);
    expect(parsed.subject).toBe("根据您的搜索，为您推荐");
    expect(parsed.textBody).toBe(`${sample} (inline --b token)`);
    expect(parsed.htmlBody).toBe(`<h1>根据您的搜索，为您推荐</h1><p>${sample}</p>`);
    expect(parsed.attachments).toHaveLength(1);
    expect(Array.from(parsed.attachments[0]!.content)).toEqual(Array.from(binaryPayload));

    // 2. HTML part without MIME charset falls back to <meta charset="gb2312">.
    const gbkHead = new TextEncoder().encode(
      'From: a@example.com\r\nSubject: GBK HTML\r\nContent-Type: text/html\r\n\r\n<meta charset="gb2312"><p>',
    );
    const gbkBody = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]); // "中文" in GBK/GB2312
    const gbkTail = new TextEncoder().encode("</p>");
    const gbkRaw = new Uint8Array(gbkHead.length + gbkBody.length + gbkTail.length);
    gbkRaw.set(gbkHead, 0);
    gbkRaw.set(gbkBody, gbkHead.length);
    gbkRaw.set(gbkTail, gbkHead.length + gbkBody.length);
    expect(parseMimeMessage(gbkRaw).htmlBody).toBe('<meta charset="gb2312"><p>中文</p>');

    // 3. Adjacent RFC 2047 encoded-words splitting a 3-byte UTF-8 character across words.
    expect(decodeMimeWords("=?UTF-8*zh-CN?Q?=E6=82?= =?UTF-8?Q?=A8=E7=9A=84?=")).toBe("您的");

    // 4. splitMboxMessages preserves raw 8-bit UTF-8 octets in 0x80..0x9F.
    const mboxRaw = new TextEncoder().encode(
      `From offers@godaddy.com Mon Jan 1 00:00:00 2026\r\nFrom: offers@godaddy.com\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${sample}\r\n`,
    );
    const mboxMsgs = splitMboxMessages(mboxRaw);
    expect(mboxMsgs).toHaveLength(1);
    expect(parseMimeMessage(mboxMsgs[0]!).textBody).toBe(sample);

    // 5. dotStuffMime preserves 8-bit UTF-8 octets and stuffs leading dots.
    const stuffed = dotStuffMime(new TextEncoder().encode(`.leading\n${sample}`));
    expect(new TextDecoder("utf-8").decode(stuffed)).toBe(`..leading\r\n${sample}\r\n`);
  });

  test("strips meta refresh, inline event handlers, javascript: hrefs, and resolves cid: inline images", () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const res = sanitizeMailHtml(
      `<meta http-equiv="refresh" content="0;url=https://evil.com"><a href="javascript:steal()" onclick="evil()">x</a><img src="cid:logo1@x">`,
      [{ partId: "2", cid: "logo1@x", filename: "logo.png", mimeType: "image/png", size: 4, isInline: true, content: png }],
      false,
    );
    expect(res.html).not.toContain("refresh");
    expect(res.html).not.toContain("onclick");
    expect(res.html).not.toContain("javascript:");
    expect(res.html).toContain("data:image/png;base64,");
    expect(res.hasRemoteImages).toBe(false);

    // Unquoted remote image URLs are also blocked and tracked.
    const unquoted = sanitizeMailHtml(`<img width=24 src=https://cdn.example.com/pixel.png alt="x">`, [], false);
    expect(unquoted.hasRemoteImages).toBe(true);
    expect(unquoted.html).toContain('data-df-blocked-src="https://cdn.example.com/pixel.png" src=""');
  });

  test("threads replies via References/In-Reply-To and scopes threads by account", () => {
    expect(normalizeThreadSubject("Re: 回复：Fwd:   Budget 2027")).toBe("budget 2027");
    const t1 = computeThreadId({ accountId: "acc1", messageId: "<root@x>", inReplyTo: null, references: [], subject: "Budget 2027" });
    const t2 = computeThreadId({
      accountId: "acc1",
      messageId: "<child@x>",
      inReplyTo: "<root@x>",
      references: ["<root@x>"],
      subject: "Re: Budget 2027",
    });
    const tOtherAccount = computeThreadId({ accountId: "acc2", messageId: "<root@x>", inReplyTo: null, references: [], subject: "Budget 2027" });
    expect(t2).toBe(t1);
    expect(tOtherAccount).not.toBe(t1);

    // Non-reply generic subject without References must NOT merge via subject lookup
    let subjectLookupCalled = false;
    computeThreadId({
      accountId: "acc1",
      messageId: "<receipt-2@x>",
      inReplyTo: null,
      references: [],
      subject: "Receipt",
      lookupBySubject: () => {
        subjectLookupCalled = true;
        return "thr_wrong";
      },
    });
    expect(subjectLookupCalled).toBe(false);

    // Modified UTF-7 round-trip for Chinese IMAP folder names
    expect(decodeModifiedUtf7(encodeModifiedUtf7("已发送"))).toBe("已发送");
    expect(decodeModifiedUtf7(encodeModifiedUtf7("R&D/草稿箱"))).toBe("R&D/草稿箱");
  });

  test("blocks private and loopback IPs in remote image anti-SSRF guard", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.5")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
  });
});

describe("MailCacheDb, Smart Mailboxes, Rules, and Hybrid Search", () => {
  test("indexes messages, queries unified views, smart mailboxes, VIPs, and Chinese 2-char + 3+ char search", () => {
    const cache = new MailCacheDb(":memory:", "/tmp");
    try {
      const inbox = cache.upsertFolder({
        id: "f_inbox",
        account_id: "acc1",
        path: "INBOX",
        delimiter: "/",
        name: "Inbox",
        special_use: "inbox",
        uid_validity: 100,
      });
      cache.upsertMessage({
        id: "m1",
        account_id: "acc1",
        folder_id: inbox.id,
        folder_role: "inbox",
        uid: 1,
        message_id: "<1@corp.com>",
        thread_id: "thr_1",
        from: [{ name: "CEO", address: "ceo@corp.com" }],
        to: [{ name: "Me", address: "me@corp.com" }],
        cc: [],
        bcc: [],
        reply_to: [],
        subject: "年度报销审批通知",
        snippet: "请尽快提交报销发票",
        date_ms: Date.now() - 1000,
        size: 2048,
        is_unread: true,
        is_flagged: true,
        flag_color: "orange",
        is_answered: false,
        is_forwarded: false,
        is_muted: false,
        has_attachments: true,
        smime_state: "none",
        text_body: "请尽快提交报销发票给财务。",
        html_body: null,
        has_remote_images: false,
        raw_headers: [],
        body_fetched: true,
      });

      const vips = new Set(["ceo@corp.com"]);
      expect(cache.listThreads({ view: "unified:inbox", vipEmails: vips })).toHaveLength(1);
      expect(cache.listThreads({ view: "unified:vip", vipEmails: vips })).toHaveLength(1);
      expect(cache.listThreads({ view: "unified:flagged", flagColor: "orange" })).toHaveLength(1);
      expect(cache.listThreads({ view: "unified:flagged", flagColor: "blue" })).toHaveLength(0);

      // Smart mailbox AST query
      const smart = cache.listThreads({
        smartFilter: {
          match: "all",
          conditions: [
            { field: "is_vip", op: "is_true" },
            { field: "has_attachment", op: "is_true" },
          ],
        },
        vipEmails: vips,
      });
      expect(smart).toHaveLength(1);

      // 4-char CJK FTS5 trigram search
      expect(cache.searchMessages("报销审批", { vipEmails: vips })).toHaveLength(1);
      // 2-char CJK bounded scan search
      expect(cache.searchMessages("发票", { vipEmails: vips })).toHaveLength(1);
      // Structured operator search
      expect(cache.searchMessages("from:ceo@corp.com is:unread has:attachment", { vipEmails: vips })).toHaveLength(1);
      expect(cache.searchMessages("from:nobody@corp.com", { vipEmails: vips })).toHaveLength(0);

      // UIDVALIDITY change clears cached folder messages cleanly
      cache.upsertFolder({
        id: "f_inbox",
        account_id: "acc1",
        path: "INBOX",
        delimiter: "/",
        name: "Inbox",
        special_use: "inbox",
        uid_validity: 200,
      });
      expect(cache.listThreads({ view: "unified:inbox" })).toHaveLength(0);
    } finally {
      cache.close();
    }
  });

  test("evaluates rules with stop_evaluating and blocked sender precedence", () => {
    const sample = {
      id: "m1",
      account_id: "acc1",
      folder_id: "f1",
      folder_role: "inbox" as const,
      uid: 1,
      message_id: "<1@x>",
      thread_id: "t1",
      from: [{ name: "Newsletter", address: "news@promo.com" }],
      to: [{ name: "Me", address: "me@x.com" }],
      cc: [],
      bcc: [],
      reply_to: [],
      subject: "Weekly Invoice Digest",
      snippet: "invoice",
      date_ms: Date.now(),
      size: 1024,
      is_unread: true,
      is_flagged: false,
      flag_color: null,
      is_answered: false,
      is_forwarded: false,
      is_muted: false,
      has_attachments: false,
      smime_state: "none" as const,
      text_body: "invoice body",
      html_body: null,
      has_remote_images: false,
      raw_headers: [],
      body_fetched: true,
    };

    const res = evaluateMailRules(
      sample,
      [
        {
          id: "r1",
          name: "Flag invoices",
          account_id: null,
          enabled: true,
          sort_order: 0,
          filter: { match: "all", conditions: [{ field: "subject", op: "contains", value: "invoice" }] },
          actions: [{ type: "set_flag", color: "purple" }, { type: "set_reminder", delay_minutes: 60 }, { type: "stop_evaluating" }],
          created_at: "",
          updated_at: "",
        },
        {
          id: "r2",
          name: "Should not run after stop",
          account_id: null,
          enabled: true,
          sort_order: 1,
          filter: { match: "all", conditions: [{ field: "subject", op: "contains", value: "weekly" }] },
          actions: [{ type: "move_trash" }],
          created_at: "",
          updated_at: "",
        },
      ],
      new Set(),
      [],
    );
    expect(res.matchedRuleIds).toEqual(["r1"]);
    expect(res.ops).toEqual([{ op: "set_flag", color: "purple" }]);
    expect(res.reminderDelayMinutes).toBe(60);

    // Blocked domain preempts rules
    const blockedRes = evaluateMailRules(sample, [], new Set(), [{ id: "b1", pattern: "@promo.com", action: "junk", created_at: "" }]);
    expect(blockedRes.ops).toEqual([{ op: "mark_junk" }]);
  });
});

describe("S/MIME PKCS#12, signing, verification, encryption, and decryption", () => {
  test("round-trips sign + encrypt + decrypt + verify with OpenSSL CMS", () => {
    if (!findOpensslBinary()) return;
    const dir = mkdtempSync(join(tmpdir(), "df-smime-test-"));
    try {
      const keyPath = join(dir, "k.pem");
      const certPath = join(dir, "c.pem");
      const p12Path = join(dir, "id.p12");
      Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=Alice/emailAddress=alice@example.com"]);
      Bun.spawnSync(["openssl", "pkcs12", "-export", "-out", p12Path, "-inkey", keyPath, "-in", certPath, "-passout", "pass:p12pass"]);

      const { cert, keyPem } = extractPkcs12(new Uint8Array(Bun.file(p12Path).size ? require("node:fs").readFileSync(p12Path) : []), "p12pass");
      expect(cert.email).toBe("alice@example.com");
      expect(cert.fingerprint.length).toBeGreaterThan(20);

      const { envelopeHeaders, mimeEntityBytes } = buildMimeParts({
        from: { name: "Alice", address: "alice@example.com" },
        to: [{ name: "Alice", address: "alice@example.com" }],
        subject: "Secret",
        textBody: "Top secret payload 机密内容",
        messageId: "<sec@example.com>",
      });
      const signed = smimeSignMime(mimeEntityBytes, cert.pemCert, keyPem);
      const encrypted = wrapSmimeWithEnvelopeHeaders(envelopeHeaders, smimeEncryptMime(signed, [cert.pemCert]));
      // Outer RFC 5322 headers remain readable outside S/MIME encryption
      const outer = parseMimeMessage(encrypted);
      expect(outer.subject).toBe("Secret");
      expect(outer.from[0]?.address).toBe("alice@example.com");
      expect(outer.isSmimeEncrypted).toBe(true);

      const decrypted = smimeDecryptMime(encrypted, cert.pemCert, keyPem);
      const verified = smimeVerifyMime(decrypted, [cert.pemCert]);

      expect(verified.info.state).toBe("signed_valid");
      expect(verified.extractedSignerCert?.email).toBe("alice@example.com");
      expect(parseMimeMessage(verified.innerMime!).textBody).toContain("机密内容");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Main Store outbox state machine (undo-send, scheduled-send, crash recovery)", () => {
  test("supports undo-send window, scheduled send promotion, and never auto-resends crashed sends", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    try {
      const acc = await store.createMailAccount({
        email: "me@icloud.com",
        provider_preset: "icloud",
        credential: "app-pass-123",
      });
      expect(acc.has_credential).toBe(true);
      expect(await store.getMailAccountCredential(acc.id)).toBe("app-pass-123");

      // Undo-send window
      store.patchMailPreferences({ undo_send_seconds: 15 });
      const draft = store.createMailDraft({
        account_id: acc.id,
        to: [{ name: "Bob", address: "bob@example.com" }],
        subject: "Hi",
        text_body: "Body",
      });
      const waiting = store.submitMailDraft(draft.id);
      expect(waiting.state).toBe("undo_wait");
      const undone = store.undoMailSend(draft.id);
      expect(undone.state).toBe("draft");

      // Scheduled send promotion
      const future = isoPlus(new Date().toISOString(), 60_000);
      const sched = store.submitMailDraft(draft.id, { scheduled_at: future });
      expect(sched.state).toBe("scheduled");
      const promoted = store.promoteDueOutboxItems(isoPlus(future, 1000));
      expect(promoted.map((x) => x.id)).toContain(draft.id);
      expect(store.getMailOutboxItem(draft.id).state).toBe("queued");

      // Crash mid-send moves to `ambiguous_verify`, never back to `queued`
      store.transitionMailOutboxState(draft.id, "sending", null, true);
      const recovered = store.recoverCrashedOutbox();
      expect(recovered).toHaveLength(1);
      expect(store.getMailOutboxItem(draft.id).state).toBe("ambiguous_verify");
    } finally {
      store.close();
    }
  });
});
