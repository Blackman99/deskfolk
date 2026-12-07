/**
 * `POST /v1/translate` (ADR 0121): words you selected, translated on the model chosen for it. It
 * stores nothing but its spend and waits on a model, so it carries no request receipt; the remote
 * link takes it with the same bounds.
 */
import { describe, expect, test } from "bun:test";
import { TRANSLATE_TEXT_MAX, isNonReceiptPath, type TranslateResponse } from "@real-bot/protocol";
import type { CompletionsClient, JudgeRequest } from "./completions";
import { ulid } from "./ids";
import { validateBusiness } from "./remote/routes";
import { jsonAuth, registerLocalApiCleanup, startLocalApi, type Harness } from "./test-kit/local-api-harness";

registerLocalApiCleanup();

function translateVia(h: Harness, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${h.origin}/v1/translate`, { method: "POST", headers: { ...jsonAuth(h), "X-Request-Id": ulid() }, body: JSON.stringify(body) });
}

async function withEndpoint(answer: (request: JudgeRequest) => string | null) {
  const asked: JudgeRequest[] = [];
  const completions: CompletionsClient = {
    complete: async () => ({ ok: false, failKind: "unreachable", hadChoices: false, usage: null, missingReason: null }),
    judge: async (request) => {
      asked.push(request);
      const content = answer(request);
      return { content, toolCalls: [], hadToolCalls: false, usage: null, failKind: content === null ? "endpoint_error" : null };
    },
  };
  const h = await startLocalApi({ completions });
  await h.store.patchSettings({
    endpoint_base_url: "http://127.0.0.1:1/v1",
    endpoint_api_key: "k",
    endpoint_models: ["m1"],
    endpoint_default_model: "m1",
  });
  const bot = h.store.createBot({ name: "助手", duties: "d", boundaries: "b" });
  return { h, asked, session: bot.direct_session.id };
}

describe("POST /v1/translate", () => {
  test("answers with the translation and the model, and keeps no receipt", async () => {
    const { h, asked, session } = await withEndpoint(() => "你好");
    const res = await translateVia(h, { text: "hello", session_id: session });
    expect(res.status).toBe(200);
    expect((await res.json()) as TranslateResponse).toEqual({ text: "你好", model: "m1", truncated: false });
    expect(asked.map((request) => [request.model, request.messages.at(-1)?.content])).toEqual([["m1", "hello"]]);
    expect(isNonReceiptPath("/v1/translate")).toBe(true);
    expect(h.store.db.query("SELECT count(*) AS n FROM request_receipts WHERE path = '/v1/translate'").get()).toEqual({ n: 0 });
    expect(h.store.db.query("SELECT count(*) AS n FROM messages WHERE session_id = ?").get(session)).toEqual({ n: 0 });
  });

  test("refuses no words, too many words and an unknown conversation; says when the model gives nothing", async () => {
    const { h, session } = await withEndpoint(() => null);
    const code = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
    expect(await code(await translateVia(h, { text: "  ", session_id: session }))).toEqual([422, "invalid_args"]);
    expect(await code(await translateVia(h, { text: "x".repeat(TRANSLATE_TEXT_MAX + 1), session_id: session }))).toEqual([413, "translate_too_long"]);
    expect(await code(await translateVia(h, { text: "hello" }))).toEqual([422, "invalid_args"]);
    expect((await translateVia(h, { text: "hello", session_id: ulid() })).status).toBe(404);
    expect(await code(await translateVia(h, { text: "hello", session_id: session }))).toEqual([502, "translate_failed"]);
  });

  test("with no endpoint and nothing chosen it says there is no model", async () => {
    const h = await startLocalApi();
    const bot = h.store.createBot({ name: "助手", duties: "d", boundaries: "b" });
    const res = await translateVia(h, { text: "hello", session_id: bot.direct_session.id });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("translate_no_model");
  });
});

describe("over the remote link", () => {
  const id = ulid();
  test("the words and the conversation are taken, within the same bound", () => {
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/translate", body: { text: "hello", session_id: ulid() } })).not.toThrow();
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/translate", body: { text: "hello" } })).toThrow();
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/translate", body: { text: "", session_id: ulid() } })).toThrow();
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/translate", body: { text: "x".repeat(TRANSLATE_TEXT_MAX + 1), session_id: ulid() } })).toThrow();
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/translate", body: { text: "hello", session_id: "not-an-id" } })).toThrow();
  });
});
