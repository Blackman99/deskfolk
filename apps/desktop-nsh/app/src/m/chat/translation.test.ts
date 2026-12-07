import "../../platform/install";
import { expect, test } from "nsh/test";
import type { TranslateRequest, TranslateResponse } from "@real-bot/protocol";
import { ApiError } from "../api.ts";
import { COPY } from "../copy.ts";
import { deferred, settle } from "../test-async.ts";
import { Translation, translateFailureText, translationOffered, wordsToTranslate } from "./translation.svelte.ts";

const zh = COPY.zh;

test("offered only by a Mac that lists translating among its built-in calls", () => {
  expect(translationOffered({ builtin_models: { translate: null } as never })).toBe(true);
  expect(translationOffered({ builtin_models: { reader: null } as never })).toBe(false);
  expect(translationOffered({})).toBe(false);
  expect(translationOffered(null)).toBe(false);
});

test("the menu sends the selection as it was, and nothing for white space", () => {
  expect(wordsToTranslate("  Hello,\nworld ")).toBe("  Hello,\nworld ");
  expect(wordsToTranslate(" \n ")).toBeNull();
  expect(wordsToTranslate(null)).toBeNull();
});

test("a failure says what to do about it", () => {
  expect(translateFailureText(new ApiError(409, "translate_no_model", "x"), zh)).toBe(zh.translate.noModel);
  expect(translateFailureText(new ApiError(413, "translate_too_long", "x"), zh)).toBe(zh.translate.tooLong);
  expect(translateFailureText(new ApiError(502, "translate_failed", "x"), zh)).toBe(zh.translate.failed);
  expect(translateFailureText(new ApiError(503, "request_unknown", "x"), zh)).toBe(zh.translate.offline);
  expect(translateFailureText(new Error("boom"), zh)).toBe(`${zh.translate.failed} (boom)`);
});

function client() {
  const calls: Array<{ body: TranslateRequest; signal?: AbortSignal; answer: ReturnType<typeof deferred<TranslateResponse>> }> = [];
  return {
    calls,
    translate(body: TranslateRequest, signal?: AbortSignal) {
      const answer = deferred<TranslateResponse>();
      calls.push({ body, signal, answer });
      return answer.promise;
    },
  };
}

test("works, then shows the translation; Retry asks again and drops the first answer", async () => {
  const api = client();
  const card = new Translation({ words: "Hello", sessionId: "s1", client: () => api, copy: () => zh });
  card.start();
  expect(card.phase).toBe("working");
  expect(api.calls[0]!.body).toEqual({ text: "Hello", session_id: "s1" });

  api.calls[0]!.answer.reject(new ApiError(502, "translate_failed", "x"));
  await settle();
  expect([card.phase, card.failure]).toEqual(["failed", zh.translate.failed]);

  card.start();
  expect([card.phase, card.failure]).toEqual(["working", null]);
  api.calls[1]!.answer.resolve({ text: "你好", model: "fast", truncated: false });
  await settle();
  expect(card.phase).toBe("done");
  expect(card.result).toEqual({ text: "你好", model: "fast", truncated: false });
});

test("closing drops the request, and an answer that comes back after is not shown", async () => {
  const api = client();
  const card = new Translation({ words: "Hello", sessionId: "s1", client: () => api, copy: () => zh });
  card.start();
  card.close();
  expect(api.calls[0]!.signal?.aborted).toBe(true);
  api.calls[0]!.answer.resolve({ text: "你好", model: "fast", truncated: false });
  await settle();
  expect([card.phase, card.result]).toEqual(["working", null]);
});

test("with no runtime it says so at once", () => {
  const card = new Translation({ words: "Hello", sessionId: "s1", client: () => null, copy: () => zh });
  card.start();
  expect([card.phase, card.failure]).toEqual(["failed", zh.translate.offline]);
});
