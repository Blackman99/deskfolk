/** Every answer from the Mac lets the connection apply its waiting events before the caller goes on. */
import { afterEach, expect, test } from "bun:test";
import { LocalApi } from "./local-api.ts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function apiAnswering(respond: () => Promise<Response>) {
  globalThis.fetch = (async () => respond()) as unknown as typeof fetch;
  const api = new LocalApi({ origin: "http://fixture", token: "fixture" });
  const calls: string[] = [];
  api.answered = () => calls.push("answered");
  return { api, calls };
}

const body = { name: "T", base_url: "http://127.0.0.1:9/v1", api_key: "k", models: [] } as never;

test("a write's answer is heard before the caller goes on", async () => {
  const { api, calls } = apiAnswering(async () => Response.json({ id: "p1" }));
  const created = api.createProvider(body).then(() => calls.push("caller"));
  await created;
  expect(calls).toEqual(["answered", "caller"]);
});

test("a refusal is heard too, before the caller sees the error", async () => {
  const { api, calls } = apiAnswering(async () => Response.json({ error: { code: "invalid", message: "no" } }, { status: 422 }));
  await api.createProvider(body).catch(() => calls.push("caller"));
  expect(calls).toEqual(["answered", "caller"]);
});

test("a request that never got an answer still lets the events in", async () => {
  const { api, calls } = apiAnswering(async () => {
    throw new Error("offline");
  });
  await api.createProvider(body).catch(() => calls.push("caller"));
  expect(calls).toEqual(["answered", "caller"]);
});
