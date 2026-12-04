import { describe, expect, test } from "nsh/test";
import type { Message } from "@real-bot/protocol";
import type { MessengerApi } from "../messenger-api.ts";
import { FileDropArchiveStore } from "./archive-store.svelte.ts";

function msg(id: string, body: string, created_at: string, origin_device?: string): Message {
  return {
    id,
    session_id: "filedrop",
    turn_id: null,
    parent_id: null,
    kind: "user",
    author: "user",
    body,
    source_turn_id: null,
    created_at,
    attachments: [],
    reactions: [],
    ...(origin_device ? { origin_device } : {}),
  };
}

describe("FileDropArchiveStore", () => {
  test("passes filter params when serverFilter is true and skips empty sparse pages", async () => {
    const requested: string[] = [];
    const pages: Record<string, { items: Message[]; next: string | null }> = {
      "/v1/sessions/filedrop/messages?limit=50&category=link&origin=remote": {
        items: [],
        next: "2026-12-04T09:00:00.000Z|M1",
      },
      "/v1/sessions/filedrop/messages?cursor=2026-12-04T09%3A00%3A00.000Z%7CM1&limit=50&category=link&origin=remote": {
        items: [msg("M0", "https://example.com/found", "2026-12-04T08:00:00.000Z", "dev_phone")],
        next: null,
      },
    };
    const api = {
      get: async <T,>(path: string): Promise<T> => {
        requested.push(path);
        return (pages[path] ?? { items: [], next: null }) as T;
      },
    } as unknown as MessengerApi;

    const store = new FileDropArchiveStore();
    await store.load(api, { category: "link", q: "", origin: "remote" }, true);
    expect(requested).toHaveLength(2);
    expect(store.items.map((item) => item.key)).toEqual(["M0:link:https://example.com/found"]);
    expect(store.hasMore).toBe(false);
    store.dispose();
  });

  test("omits filter params and filters client-side when serverFilter is false", async () => {
    const requested: string[] = [];
    const api = {
      get: async <T,>(path: string): Promise<T> => {
        requested.push(path);
        return {
          items: [
            msg("M2", "just text", "2026-12-04T10:00:00.000Z"),
            msg("M1", "https://example.com/only-link", "2026-12-04T09:00:00.000Z"),
          ],
          next: null,
        } as T;
      },
    } as unknown as MessengerApi;

    const store = new FileDropArchiveStore();
    await store.load(api, { category: "link", q: "", origin: "all" }, false);
    expect(requested).toEqual(["/v1/sessions/filedrop/messages?limit=50"]);
    expect(store.items.map((item) => item.kind)).toEqual(["link"]);
    expect(store.items[0]?.message.id).toBe("M1");
    store.dispose();
  });
});
