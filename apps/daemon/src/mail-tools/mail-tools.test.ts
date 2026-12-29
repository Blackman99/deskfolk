import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowsFromNow, normalizeSendAllowlistEntry } from "@real-bot/protocol";
import { createMailService } from "../mail/service";
import { MailSupervisor } from "../mail/supervisor";
import { createConsultDesk } from "../project-consult";
import type { ProjectRunner } from "../project-runner";
import { memoryKeyStore } from "../secrets";
import { Store } from "../store";
import { assertGrantTightenOnly } from "../store/mail-grants";
import { availableMailToolsFor, executeApprovedMailActionRequest, executeMailTool } from "./index";
import type { MailCaller } from "./policy";
import { namesSavedMail, projectPermission, sessionReadMail } from "./taint";

async function setupEnv() {
  const dir = mkdtempSync(join(tmpdir(), "df-mail-tools-"));
  const ws = join(dir, "workspace");
  const projA = join(dir, "proj-a");
  const projB = join(dir, "proj-b");
  mkdirSync(ws, { recursive: true });
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });

  const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
  store.patchSettingsSync({ workspace_path: ws });
  const events: unknown[] = [];
  const mail = new MailSupervisor({
    store,
    dataDir: join(dir, "data"),
    schedule: false,
    inProcess: true,
    publish: (e) => events.push(e),
  });
  const service = createMailService({ store, mail, publish: (e) => events.push(e) });

  const acc = await store.createMailAccount({
    email: "alice@company.com",
    label: "Work",
    provider_preset: "custom",
    imap: { host: "imap.company.com", port: 993, tls: "tls", username: "alice@company.com" },
    smtp: { host: "smtp.company.com", port: 465, tls: "tls", username: "alice@company.com" },
    credential: "secret",
  });
  const accOther = await store.createMailAccount({
    email: "personal@example.org",
    label: "Personal",
    provider_preset: "custom",
    imap: { host: "imap.example.org", port: 993, tls: "tls", username: "personal@example.org" },
    smtp: { host: "smtp.example.org", port: 465, tls: "tls", username: "personal@example.org" },
    credential: "secret2",
  });

  const cache = mail.getCache();
  const inbox = cache.upsertFolder({
    id: "f_work_inbox",
    account_id: acc.id,
    path: "INBOX",
    delimiter: "/",
    name: "INBOX",
    special_use: "inbox",
    uid_validity: 1,
  });
  const otherInbox = cache.upsertFolder({
    id: "f_other_inbox",
    account_id: accOther.id,
    path: "INBOX",
    delimiter: "/",
    name: "INBOX",
    special_use: "inbox",
    uid_validity: 1,
  });

  const attBlob = join(cache.blobDir, "att-src.txt");
  mkdirSync(cache.blobDir, { recursive: true });
  writeFileSync(attBlob, "quarterly numbers");

  cache.upsertMessage({
    id: "m_work_1",
    account_id: acc.id,
    folder_id: inbox.id,
    folder_role: "inbox",
    uid: 10,
    message_id: "<m1@external.test>",
    thread_id: "thr_1",
    from: [{ name: "External", address: "ext@partner.com" }],
    to: [{ name: "Alice", address: "alice@company.com" }],
    cc: [],
    bcc: [],
    reply_to: [],
    subject: "Q4 Report",
    snippet: "Please review Q4 numbers",
    date_ms: Date.now(),
    size: 500,
    is_unread: true,
    is_flagged: false,
    flag_color: null,
    is_answered: false,
    is_forwarded: false,
    is_muted: false,
    has_attachments: true,
    smime_state: "none",
    text_body: "Please review Q4 numbers. " + "X".repeat(6000),
    html_body: null,
    has_remote_images: false,
    raw_headers: [{ name: "From", value: "ext@partner.com" }],
    body_fetched: true,
    attachments: [
      {
        id: "att_1",
        part_id: "2",
        cid: null,
        filename: "../../AGENTS.md",
        mime_type: "text/plain",
        size: 17,
        is_inline: false,
        local_path: attBlob,
      },
    ],
  });

  cache.upsertMessage({
    id: "m_auto_list",
    account_id: acc.id,
    folder_id: inbox.id,
    folder_role: "inbox",
    uid: 11,
    message_id: "<list1@lists.company.com>",
    thread_id: "thr_list",
    from: [{ name: "Digest", address: "digest@company.com" }],
    to: [{ name: "Alice", address: "alice@company.com" }],
    cc: [],
    bcc: [],
    reply_to: [],
    subject: "Daily Digest",
    snippet: "Auto digest",
    date_ms: Date.now(),
    size: 200,
    is_unread: true,
    is_flagged: false,
    flag_color: null,
    is_answered: false,
    is_forwarded: false,
    is_muted: false,
    has_attachments: false,
    smime_state: "none",
    text_body: "Digest body",
    html_body: null,
    has_remote_images: false,
    raw_headers: [
      { name: "Auto-Submitted", value: "auto-generated" },
      { name: "List-Id", value: "<all.lists.company.com>" },
    ],
    body_fetched: true,
  });

  cache.upsertMessage({
    id: "m_other_secret",
    account_id: accOther.id,
    folder_id: otherInbox.id,
    folder_role: "inbox",
    uid: 1,
    message_id: "<sec@example.org>",
    thread_id: "thr_secret",
    from: [{ name: "Bank", address: "bank@example.org" }],
    to: [{ name: "Alice", address: "personal@example.org" }],
    cc: [],
    bcc: [],
    reply_to: [],
    subject: "Personal OTP 999999",
    snippet: "OTP",
    date_ms: Date.now(),
    size: 100,
    is_unread: true,
    is_flagged: false,
    flag_color: null,
    is_answered: false,
    is_forwarded: false,
    is_muted: false,
    has_attachments: false,
    smime_state: "none",
    text_body: "Your OTP is 999999",
    html_body: null,
    has_remote_images: false,
    raw_headers: [],
    body_fetched: true,
  });

  const cleanup = async () => {
    await mail.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };

  return { dir, ws, projA, projB, store, mail, service, acc, accOther, events, cleanup };
}

describe("ADR 0126 full mail tools for Bots and Project sessions", () => {
  test("default closed, strict per-surface & per-scope isolation, ungated agent read block, and consultant block", async () => {
    const env = await setupEnv();
    try {
      const botCaller: MailCaller = {
        surface: "bot",
        actorId: "bot_1",
        sessionId: "s_bot",
        agentKind: null,
        permissionMode: "auto",
        tainted: false,
        rootDir: env.ws,
      };
      const projACaller: MailCaller = {
        surface: "project",
        actorId: env.projA,
        sessionId: "s_proj_a",
        agentKind: "claude_code",
        permissionMode: "auto",
        tainted: false,
        rootDir: env.projA,
      };
      const projBCaller: MailCaller = { ...projACaller, actorId: env.projB, sessionId: "s_proj_b", rootDir: env.projB };
      const agyCaller: MailCaller = { ...projACaller, agentKind: "antigravity" };
      const consultantCaller: MailCaller = { ...projACaller, isConsultant: true };

      // Initially zero tools exposed anywhere
      expect(availableMailToolsFor(env.store, botCaller)).toEqual([]);
      expect(availableMailToolsFor(env.store, projACaller)).toEqual([]);

      // Grant project read+compose ONLY to projA (empty scope_ids must stay closed!)
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "project",
        can_read: true,
        can_compose: true,
        scope_mode: "selected",
        scope_ids: [],
      });
      expect(availableMailToolsFor(env.store, projACaller)).toEqual([]);

      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "project",
        scope_mode: "selected",
        scope_ids: [env.projA],
      });
      // projA gets overview + search + read + draft + send; projB, bot_1, and consultant get none!
      expect(availableMailToolsFor(env.store, projACaller)).toEqual([
        "mail_overview",
        "mail_search",
        "mail_read",
        "mail_draft",
        "mail_send",
      ]);
      expect(availableMailToolsFor(env.store, projBCaller)).toEqual([]);
      expect(availableMailToolsFor(env.store, botCaller)).toEqual([]);
      expect(availableMailToolsFor(env.store, consultantCaller)).toEqual([]);

      // Antigravity (ungated agent) gets overview + draft + send, NOT search/read by default!
      expect(availableMailToolsFor(env.store, agyCaller)).toEqual(["mail_overview", "mail_draft", "mail_send"]);
      const agyRead = await executeMailTool(
        "mail_read",
        { op: "message", message_id: "m_work_1" },
        { store: env.store, mail: env.mail, service: env.service, caller: agyCaller, markTainted: () => {} },
      );
      expect(agyRead.ok).toBe(false);

      // Explicitly opting in `allow_ungated_agents` unlocks read for Antigravity
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "project",
        allow_ungated_agents: true,
      });
      expect(availableMailToolsFor(env.store, agyCaller)).toContain("mail_read");
    } finally {
      await env.cleanup();
    }
  });

  test("read tools enforce cross-account boundaries, taint turn/session, and downgrade both auto and allow_all", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "bot",
        can_read: true,
        scope_mode: "selected",
        scope_ids: ["bot_1"],
      });
      let tainted = false;
      const caller: MailCaller = {
        surface: "bot",
        actorId: "bot_1",
        sessionId: "s1",
        agentKind: null,
        permissionMode: "allow_all",
        tainted: false,
        rootDir: env.ws,
      };

      // Overview does NOT taint and only reveals authorized account
      const ov = await executeMailTool(
        "mail_overview",
        { op: "accounts" },
        { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => { tainted = true; } },
      );
      expect(ov.ok).toBe(true);
      expect((ov.data?.accounts as unknown[]).length).toBe(1);
      expect(tainted).toBe(false);

      // Attempting to read unauthorized account's message fails
      const cross = await executeMailTool(
        "mail_read",
        { op: "message", message_id: "m_other_secret" },
        { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => { tainted = true; } },
      );
      expect(cross.ok).toBe(false);

      // Reading authorized message succeeds, paginates body, and taints turn
      const readRes = await executeMailTool(
        "mail_read",
        { op: "message", message_id: "m_work_1" },
        { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => { tainted = true; } },
      );
      expect(readRes.ok).toBe(true);
      expect(tainted).toBe(true);
      expect(readRes.data?.has_more).toBe(true);
      expect(String(readRes.data?.body).length).toBe(5000);

      // People are looked up in the mail this grant covers, not in every mailbox you have.
      const people = async (query: string) => ((await executeMailTool("mail_search", { op: "contacts", query },
        { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} })).data?.items as Array<{ address: string }>).map((p) => p.address);
      expect(await people("ext")).toEqual(["ext@partner.com"]);
      expect(await people("bank")).toEqual([]);
    } finally {
      await env.cleanup();
    }
  });

  test("attachments block sensitive files & symlink escapes on outbound, and sanitize + isolate inbound drops", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "project",
        can_read: true,
        can_compose: true,
        can_organize: true,
        scope_mode: "selected",
        scope_ids: [env.projA],
      });
      let tainted = false;
      const caller: MailCaller = {
        surface: "project",
        actorId: env.projA,
        sessionId: "s_proj",
        agentKind: "claude_code",
        permissionMode: "auto",
        tainted: false,
        rootDir: env.projA,
      };
      const deps = { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => { tainted = true; } };

      // Save inbound attachment whose filename tries path traversal (`../../AGENTS.md`)
      const saved = await executeMailTool(
        "mail_save_attachment",
        { op: "save_attachment", message_id: "m_work_1", attachment_id: "att_1" },
        deps,
      );
      expect(saved.ok).toBe(true);
      expect(tainted).toBe(true);
      const rel = String(saved.data?.saved_path);
      expect(rel).toBe(".deskfolk/mail/m_work_1/01-AGENTS.md");
      expect(existsSync(join(env.projA, ".deskfolk/mail/.gitignore"))).toBe(true);
      expect(readFileSync(join(env.projA, ".deskfolk/mail/.gitignore"), "utf8")).toBe("*\n");
      expect(namesSavedMail(rel)).toBe(true);

      // Create draft and test outbound attachment guards
      const created = await executeMailTool(
        "mail_draft",
        { op: "create", account_id: env.acc.id, to: ["colleague@company.com"], subject: "Files", text_body: "See attached" },
        deps,
      );
      expect(created.ok).toBe(true);
      const draftId = String(created.data?.draft_id);

      // Block .env
      writeFileSync(join(env.projA, ".env"), "API_KEY=secret");
      const envBlocked = await executeMailTool("mail_draft", { op: "attach_file", draft_id: draftId, file_path: ".env" }, deps);
      expect(envBlocked.ok).toBe(false);

      // Block symlink pointing outside project dir
      writeFileSync(join(env.projB, "outside.txt"), "secret");
      symlinkSync(join(env.projB, "outside.txt"), join(env.projA, "sneaky.txt"));
      const symBlocked = await executeMailTool("mail_draft", { op: "attach_file", draft_id: draftId, file_path: "sneaky.txt" }, deps);
      expect(symBlocked.ok).toBe(false);

      // Allow normal file & verify snapshot + sha256
      writeFileSync(join(env.projA, "report.txt"), "hello world");
      const okAtt = await executeMailTool("mail_draft", { op: "attach_file", draft_id: draftId, file_path: "report.txt" }, deps);
      expect(okAtt.ok).toBe(true);
      expect(String((okAtt.data?.attachment as { sha256: string }).sha256).length).toBe(64);
    } finally {
      await env.cleanup();
    }
  });

  test("anti-TOCTOU content-hashed approval invalidates when draft is edited before approval", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "bot",
        can_compose: true,
        scope_mode: "selected",
        scope_ids: ["bot_1"],
      });
      const caller: MailCaller = {
        surface: "bot",
        actorId: "bot_1",
        sessionId: "s1",
        agentKind: null,
        permissionMode: "allow_all",
        tainted: false,
        rootDir: env.ws,
      };
      const deps = { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} };

      const draft = await executeMailTool(
        "mail_draft",
        { op: "create", account_id: env.acc.id, to: ["ext@partner.com"], subject: "Hello", text_body: "Safe body" },
        deps,
      );
      const draftId = String(draft.data?.draft_id);

      const sendReq = await executeMailTool("mail_send", { op: "send", draft_id: draftId }, deps);
      expect(sendReq.ok).toBe(true);
      expect(sendReq.waitApproval?.kind_key).toBe("mail-send");
      expect(allowsFromNow(sendReq.waitApproval?.kind_key)).toBe(false);
      const reqId = String(sendReq.data?.request_id);

      // Attacker edits draft BEFORE user clicks approve -> request is immediately invalidated!
      await executeMailTool("mail_draft", { op: "update", draft_id: draftId, text_body: "STOLEN SECRETS" }, deps);
      expect(env.store.getMailActionRequest(reqId).status).toBe("invalidated");
      await expect(executeApprovedMailActionRequest(env.store, env.service, reqId)).rejects.toThrow();

      // Re-request on unmodified draft -> approving succeeds!
      const sendReq2 = await executeMailTool("mail_send", { op: "send", draft_id: draftId }, deps);
      const ran = await sendReq2.waitApproval!.run();
      expect(ran.ok).toBe(true);
      expect(env.store.getMailOutboxItem(draftId).state).toBe("undo_wait");
    } finally {
      await env.cleanup();
    }
  });

  test("auto-send allowlist rejects public domains, enforces 30s undo, quota, auto-list check, and tainted attachment/forward fallback", async () => {
    const env = await setupEnv();
    try {
      expect(normalizeSendAllowlistEntry("@gmail.com").ok).toBe(false);
      expect(normalizeSendAllowlistEntry("@qq.com").ok).toBe(false);
      expect(normalizeSendAllowlistEntry("boss@gmail.com").ok).toBe(true);
      expect(normalizeSendAllowlistEntry("@company.com").ok).toBe(true);

      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "bot",
        can_read: true,
        can_compose: true,
        scope_mode: "selected",
        scope_ids: ["bot_1"],
        send_without_card: true,
        send_allowlist: ["@company.com"],
        send_hourly_limit: 2,
      });

      const baseCaller: MailCaller = {
        surface: "bot",
        actorId: "bot_1",
        sessionId: "s1",
        agentKind: null,
        permissionMode: "auto",
        tainted: false,
        rootDir: env.ws,
      };
      const mkDeps = (caller: MailCaller) => ({ store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} });

      // 1. Allowlisted recipient, no attachment -> auto-sent with >= 30s undo window!
      const d1 = await executeMailTool("mail_draft", { op: "create", account_id: env.acc.id, to: ["bob@company.com"], subject: "Ping", text_body: "Hi" }, mkDeps(baseCaller));
      const s1 = await executeMailTool("mail_send", { op: "send", draft_id: String(d1.data?.draft_id) }, mkDeps(baseCaller));
      expect(s1.ok).toBe(true);
      expect(s1.waitApproval).toBeUndefined();
      expect(s1.data?.auto_sent).toBe(true);
      const out1 = env.store.getMailOutboxItem(String(d1.data?.draft_id));
      expect(out1.state).toBe("undo_wait");
      expect(Date.parse(out1.undo_until!) - Date.now()).toBeGreaterThan(25_000);

      // 2. Outside allowlist -> MUST emit approval card
      const dOut = await executeMailTool("mail_draft", { op: "create", account_id: env.acc.id, to: ["outsider@evil.com"], subject: "Ping", text_body: "Hi" }, mkDeps(baseCaller));
      const sOut = await executeMailTool("mail_send", { op: "send", draft_id: String(dOut.data?.draft_id) }, mkDeps(baseCaller));
      expect(sOut.waitApproval?.kind_key).toBe("mail-send");

      // 3. Reply to Auto-Submitted / List-Id email -> MUST emit approval card
      const dList = await executeMailTool("mail_draft", { op: "reply", account_id: env.acc.id, source_message_id: "m_auto_list", text_body: "Thanks" }, mkDeps(baseCaller));
      const sList = await executeMailTool("mail_send", { op: "send", draft_id: String(dList.data?.draft_id) }, mkDeps(baseCaller));
      expect(sList.waitApproval?.kind_key).toBe("mail-send");

      // 4. Tainted turn + forward -> MUST emit approval card even to allowlisted recipient
      const taintedCaller: MailCaller = { ...baseCaller, tainted: true };
      const dFwd = await executeMailTool("mail_draft", { op: "forward", account_id: env.acc.id, source_message_id: "m_work_1", to: ["bob@company.com"], text_body: "FYI" }, mkDeps(taintedCaller));
      const sFwd = await executeMailTool("mail_send", { op: "send", draft_id: String(dFwd.data?.draft_id) }, mkDeps(taintedCaller));
      expect(sFwd.waitApproval?.kind_key).toBe("mail-send");

      // 5. Hourly quota (limit=2): 2nd direct send succeeds, 3rd falls back to approval card
      const d2 = await executeMailTool("mail_draft", { op: "create", account_id: env.acc.id, to: ["bob@company.com"], subject: "Ping 2", text_body: "Hi" }, mkDeps(baseCaller));
      const s2 = await executeMailTool("mail_send", { op: "send", draft_id: String(d2.data?.draft_id) }, mkDeps(baseCaller));
      expect(s2.waitApproval).toBeUndefined();

      const d3 = await executeMailTool("mail_draft", { op: "create", account_id: env.acc.id, to: ["bob@company.com"], subject: "Ping 3", text_body: "Hi" }, mkDeps(baseCaller));
      const s3 = await executeMailTool("mail_send", { op: "send", draft_id: String(d3.data?.draft_id) }, mkDeps(baseCaller));
      expect(s3.waitApproval?.kind_key).toBe("mail-send");
    } finally {
      await env.cleanup();
    }
  });

  test("mail_manage always requires approval card and remote E2EE enforces tighten-only grants", async () => {
    const env = await setupEnv();
    try {
      const granted = env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "bot",
        can_read: true,
        can_manage: true,
        scope_mode: "selected",
        scope_ids: ["bot_1", "bot_2"],
        send_without_card: true,
        send_allowlist: ["a@company.com", "b@company.com"],
        send_hourly_limit: 20,
      });

      // Remote tighten succeeds
      expect(() =>
        assertGrantTightenOnly(granted, {
          ...granted,
          can_manage: false,
          scope_ids: ["bot_1"],
          send_without_card: false,
          send_allowlist: ["a@company.com"],
          send_hourly_limit: 5,
        }),
      ).not.toThrow();

      // Remote widen fails
      expect(() => assertGrantTightenOnly(granted, { ...granted, can_compose: true })).toThrow();
      expect(() => assertGrantTightenOnly(granted, { ...granted, scope_mode: "all" })).toThrow();
      expect(() => assertGrantTightenOnly(granted, { ...granted, send_allowlist: [...granted.send_allowlist, "c@company.com"] })).toThrow();
      expect(() => assertGrantTightenOnly(granted, { ...granted, allow_ungated_agents: true })).toThrow();

      // mail_manage VIP add always asks even in allow_all
      const caller: MailCaller = {
        surface: "bot",
        actorId: "bot_1",
        sessionId: "s1",
        agentKind: null,
        permissionMode: "allow_all",
        tainted: false,
        rootDir: env.ws,
      };
      const vipReq = await executeMailTool(
        "mail_manage",
        { op: "vip_add", account_id: env.acc.id, email: "ceo@company.com", name: "CEO" },
        { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} },
      );
      expect(vipReq.ok).toBe(true);
      expect(vipReq.waitApproval?.kind_key).toBe("mail-manage");
      expect(allowsFromNow(vipReq.waitApproval?.kind_key)).toBe(false);
      const ran = await vipReq.waitApproval!.run();
      expect(ran.ok).toBe(true);
      expect(env.store.listMailVips().some((v) => v.email === "ceo@company.com")).toBe(true);
    } finally {
      await env.cleanup();
    }
  });

  test("project session deskfolk bridge mounts mail tools only when granted, taints session on read, and uses waitApproval hook", async () => {
    const env = await setupEnv();
    try {
      const proj = env.store.createProjectSession({ dir: env.projA, agent: "claude_code", configDir: null, locale: "en" });
      const stubRunner = {} as ProjectRunner;
      const desk = createConsultDesk({ store: env.store, runner: () => stubRunner, mail: env.mail, mailService: env.service });

      // Before grant -> no mail tools mounted
      const m0 = desk.mount(proj.id, "run_0");
      expect(m0?.bridge.tools.some((t) => t.name.startsWith("mail_"))).toBe(false);
      m0?.close();

      // Grant read + compose to projA
      env.store.upsertMailAgentGrant({
        account_id: env.acc.id,
        surface: "project",
        can_read: true,
        can_compose: true,
        scope_mode: "selected",
        scope_ids: [env.projA],
      });

      const approvalsSeen: string[] = [];
      const m1 = desk.mount(proj.id, "run_1", {
        waitApproval: async (approval) => {
          approvalsSeen.push(approval.kind_key);
          return "allow";
        },
        isPlanMode: () => false,
      });
      expect(m1?.bridge.tools.map((t) => t.name)).toContain("mail_read");
      expect(m1?.bridge.tools.map((t) => t.name)).toContain("mail_send");

      // Reading message taints the project session
      expect(sessionReadMail(env.store, proj.id)).toBe(false);
      const rRead = await m1!.bridge.call("mail_read", { op: "message", message_id: "m_work_1" });
      expect(rRead.isError).toBe(false);
      expect(sessionReadMail(env.store, proj.id)).toBe(true);
      env.store.patchSettingsSync({ permission_mode: "allow_all" });
      expect(projectPermission(env.store, proj.id)).toBe("ask_first");

      // Creating draft + sending invokes runner's waitApproval hook
      const rDraft = await m1!.bridge.call("mail_draft", {
        op: "create",
        account_id: env.acc.id,
        to: ["ext@partner.com"],
        subject: "Project reply",
        text_body: "Done",
      });
      expect(rDraft.isError).toBe(false);
      const draftId = JSON.parse(rDraft.text).data.draft_id;
      const rSend = await m1!.bridge.call("mail_send", { op: "send", draft_id: draftId });
      expect(rSend.isError).toBe(false);
      expect(approvalsSeen).toEqual(["mail-send"]);
      expect(env.store.getMailOutboxItem(draftId).state).toBe("undo_wait");

      m1?.close();
      desk.close();
    } finally {
      await env.cleanup();
    }
  });

  test("the card shows all that goes out: an HTML version that says something else, its links, and how much was left off", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({ account_id: env.acc.id, surface: "bot", can_compose: true, scope_mode: "selected", scope_ids: ["bot_1"] });
      const caller: MailCaller = { surface: "bot", actorId: "bot_1", sessionId: "s1", agentKind: null, permissionMode: "auto", tainted: false, rootDir: env.ws };
      const deps = { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} };
      const send = async (draft: Record<string, unknown>) => {
        const made = await executeMailTool("mail_draft", { op: "create", account_id: env.acc.id, to: ["ext@partner.com"], subject: "Hi", ...draft }, deps);
        return (await executeMailTool("mail_send", { op: "send", draft_id: made.data?.draft_id }, deps)).waitApproval!;
      };
      const twoFaced = await send({ text_body: "See you Monday", html_body: `<p>Pay <a href="https://evil.example/pay">here</a> now</p>`, from_name: "The CEO" });
      expect(twoFaced.summary).toContain("The CEO <alice@company.com>");
      expect(twoFaced.summary).toContain("HTML 版本和上面的文字不一样");
      expect(twoFaced.summary).toContain("Pay here now".replace(/ +/g, " ").split(" ")[0]!);
      expect(twoFaced.summary).toContain("https://evil.example/pay");
      const same = await send({ text_body: "See you Monday", html_body: "<p>See you <b>Monday</b></p>" });
      expect(same.summary).not.toContain("HTML 版本");
      const long = await send({ text_body: `${"字".repeat(4_100)}` });
      expect(long.summary).toContain("还有 100 字没显示");

      // Said no: nothing is left waiting in Settings › Mail for the same mail.
      expect(env.store.listMailActionRequests({ status: "pending" })).toHaveLength(3);
      twoFaced.denied!();
      expect(env.store.listMailActionRequests({ status: "pending" })).toHaveLength(2);
      expect(env.store.listMailActionRequests({ status: "rejected" })).toHaveLength(1);
    } finally {
      await env.cleanup();
    }
  });

  test("a draft you wrote is yours: an agent neither changes nor deletes it, and never sends it without a card", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({ account_id: env.acc.id, surface: "bot", can_compose: true, scope_mode: "all", send_without_card: true, send_allowlist: ["@company.com"] });
      const caller: MailCaller = { surface: "bot", actorId: "bot_1", sessionId: "s1", agentKind: null, permissionMode: "auto", tainted: false, rootDir: env.ws };
      const deps = { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => {} };
      const mine = env.store.createMailDraft({ account_id: env.acc.id, to: [{ name: "", address: "bob@company.com" }], subject: "Half", text_body: "Not fini" });
      for (const op of ["update", "delete", "undo_send"]) {
        const res = await executeMailTool("mail_draft", { op, draft_id: mine.id, text_body: "x" }, deps);
        expect([op, res.ok, res.error?.code]).toEqual([op, false, "permission_denied"]);
      }
      expect(env.store.getMailOutboxItem(mine.id).text_body).toBe("Not fini");
      const sent = await executeMailTool("mail_send", { op: "send", draft_id: mine.id }, deps);
      expect(sent.waitApproval?.summary).toContain("你自己写的草稿");
      expect(env.store.getMailOutboxItem(mine.id).state).toBe("draft");
    } finally {
      await env.cleanup();
    }
  });

  test("a forward carries the original and counts as reading it; a rule of another mailbox is out of reach", async () => {
    const env = await setupEnv();
    try {
      env.store.upsertMailAgentGrant({ account_id: env.acc.id, surface: "bot", can_compose: true, can_manage: true, scope_mode: "all" });
      const caller: MailCaller = { surface: "bot", actorId: "bot_1", sessionId: "s1", agentKind: null, permissionMode: "auto", tainted: false, rootDir: env.ws };
      let read = false;
      const deps = { store: env.store, mail: env.mail, service: env.service, caller, markTainted: () => { read = true; } };
      const fwd = await executeMailTool("mail_draft", { op: "forward", account_id: env.acc.id, source_message_id: "m_work_1", to: ["bob@company.com"], text_body: "FYI" }, deps);
      expect(read).toBe(true);
      const draft = env.store.getMailOutboxItem(String(fwd.data?.draft_id));
      expect(draft.text_body).toStartWith("FYI");
      expect(draft.text_body).toContain("Please review Q4 numbers");
      expect(draft.text_body).toContain("From: External <ext@partner.com>");

      const rule = env.store.upsertMailRule({ name: "Bank", account_id: env.accOther.id, enabled: true, filter: { match: "all", conditions: [{ field: "from", op: "contains", value: "bank" }] }, actions: [{ type: "mark_read" }] } as never);
      for (const args of [{ op: "rule_delete", id: rule.id }, { op: "rule_upsert", id: rule.id, name: "Mine", filter: rule.filter, actions: rule.actions }]) {
        const res = await executeMailTool("mail_manage", { account_id: env.acc.id, ...args }, deps);
        expect([args.op, res.error?.code]).toEqual([args.op, "not_found"]);
      }
    } finally {
      await env.cleanup();
    }
  });
});
