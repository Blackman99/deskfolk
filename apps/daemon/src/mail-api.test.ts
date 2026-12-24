import { describe, expect, test } from "bun:test";
import { createLocalApi } from "./local-api";
import { memoryKeyStore } from "./secrets";
import { Store } from "./store";
import { validateBusiness } from "./remote/routes";
import { isoPlus, ulid } from "./ids";

describe("mail local API routes & remote whitelist (ADR 0125)", () => {
  test("supports full CRUD for accounts, drafts, undo/scheduled send, rules, smart boxes, VIPs, signatures, reminders, and preferences", async () => {
    const store = new Store({ filename: ":memory:", endpointKey: memoryKeyStore() });
    const api = createLocalApi({ store, token: "test-token", schedule: false });
    const req = (method: string, path: string, body?: unknown) =>
      api.dispatchBusiness(
        new Request(`http://127.0.0.1:17890${path}`, {
          method,
          headers: body !== undefined ? { "Content-Type": "application/json" } : {},
          body: body !== undefined ? JSON.stringify(body) : undefined,
        }),
        { deviceId: "local", requestId: ulid(), requireRevision: false },
      );

    try {
      const presetsRes = await req("GET", "/v1/mail/presets");
      expect(presetsRes.status).toBe(200);
      const presets = (await presetsRes.json()) as { items: Array<{ id: string }> };
      expect(presets.items.some((p) => p.id === "icloud")).toBe(true);
      expect(presets.items.some((p) => p.id === "outlook")).toBe(true);
      expect(presets.items.some((p) => p.id === "gmail")).toBe(true);
      expect(presets.items.some((p) => p.id === "163")).toBe(true);

      const accRes = await req("POST", "/v1/mail/accounts", {
        email: "alice@163.com",
        provider_preset: "163",
        credential: "auth-code-xyz",
      });
      expect(accRes.status).toBe(201);
      const acc = (await accRes.json()) as { id: string; requires_imap_id: boolean; has_credential: boolean };
      expect(acc.requires_imap_id).toBe(true);
      expect(acc.has_credential).toBe(true);

      const prefRes = await req("PATCH", "/v1/mail/preferences", { undo_send_seconds: 20, block_remote_images: true });
      expect(prefRes.status).toBe(200);
      expect(((await prefRes.json()) as { undo_send_seconds: number }).undo_send_seconds).toBe(20);

      const draftRes = await req("POST", "/v1/mail/drafts", {
        account_id: acc.id,
        to: [{ name: "Bob", address: "bob@example.com" }],
        subject: "Plan review",
        text_body: "Looks good",
      });
      expect(draftRes.status).toBe(201);
      const draft = (await draftRes.json()) as { id: string; state: string };
      expect(draft.state).toBe("draft");

      const sendRes = await req("POST", `/v1/mail/drafts/${draft.id}/send`, {});
      expect(sendRes.status).toBe(200);
      expect(((await sendRes.json()) as { state: string }).state).toBe("undo_wait");

      const undoRes = await req("POST", `/v1/mail/outbox/${draft.id}/undo`, {});
      expect(undoRes.status).toBe(200);
      expect(((await undoRes.json()) as { state: string }).state).toBe("draft");

      const future = isoPlus(new Date().toISOString(), 120_000);
      const schedRes = await req("POST", `/v1/mail/drafts/${draft.id}/send`, { scheduled_at: future });
      expect(schedRes.status).toBe(200);
      expect(((await schedRes.json()) as { state: string }).state).toBe("scheduled");

      const vipRes = await req("POST", "/v1/mail/vips", { email: "boss@corp.com", name: "Boss" });
      expect(vipRes.status).toBe(201);

      const smartRes = await req("POST", "/v1/mail/smart-mailboxes", {
        name: "Unread VIP",
        filter: {
          match: "all",
          conditions: [
            { field: "is_vip", op: "is_true" },
            { field: "is_unread", op: "is_true" },
          ],
        },
      });
      expect(smartRes.status).toBe(201);

      const ruleRes = await req("POST", "/v1/mail/rules", {
        name: "Auto-flag receipts",
        filter: { match: "any", conditions: [{ field: "subject", op: "contains", value: "receipt" }] },
        actions: [{ type: "set_flag", color: "green" }, { type: "mark_read" }],
      });
      expect(ruleRes.status).toBe(201);

      const sigRes = await req("POST", "/v1/mail/signatures", {
        account_id: acc.id,
        name: "Work",
        text_body: "--\nAlice",
        html_body: "<p>Alice</p>",
        is_default: true,
      });
      expect(sigRes.status).toBe(201);

      const remRes = await req("POST", "/v1/mail/reminders", {
        account_id: acc.id,
        message_id: "m_1",
        thread_id: "thr_1",
        subject: "Follow up",
        from_label: "Boss",
        remind_at: future,
      });
      expect(remRes.status).toBe(201);

      const blkRes = await req("POST", "/v1/mail/blocked-senders", { pattern: "@spam.example", action: "junk" });
      expect(blkRes.status).toBe(201);

      const smimeCheck = await req("POST", "/v1/mail/smime/check-recipients", { emails: ["bob@example.com"] });
      expect(smimeCheck.status).toBe(200);
      expect(await smimeCheck.json()).toEqual({ ready: false, missing: ["bob@example.com"] });

      const delRes = await req("DELETE", `/v1/mail/accounts/${acc.id}`);
      expect(delRes.status).toBe(204);
    } finally {
      await api.mail.close();
      store.close();
    }
  });

  test("remote route whitelist allows mobile mail read/triage but rejects account creation", () => {
    expect(() =>
      validateBusiness({
        method: "GET",
        path: "/v1/mail/threads",
        query: { view: "unified:inbox", unread: "1" },
      } as never),
    ).not.toThrow();

    expect(() =>
      validateBusiness({
        method: "POST",
        path: "/v1/mail/accounts",
        body: { email: "x@y.com" },
      } as never),
    ).toThrow();
  });
});
