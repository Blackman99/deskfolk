import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { LivePageRecord, RuntimeSnapshot } from "@real-bot/protocol";
import { SCHEMA_SQL } from "../schema";
import { Store } from "./index";
import { migrateSchema } from "./migrate";
import { auth, registerLocalApiCleanup, startLocalApi } from "../test-kit/local-api-harness";

registerLocalApiCleanup();

function seeded() {
  const store = new Store();
  const bot = store.createBot({ name: "Analyst", duties: "Audit", boundaries: "None" });
  const sessionId = bot.direct_session.id;
  const first = store.upsertLivePage({ sessionId, path: "reports/a.page.json", title: "A" });
  const second = store.upsertLivePage({ sessionId, path: "reports/b.page.json", title: "B" });
  return { store, sessionId, first, second };
}

describe("a live page's place on the lists (ADR 0120, addendum 1)", () => {
  test("a page starts open; closing and removing touch only its state, and the list leaves removed ones out", () => {
    const { store, first, second } = seeded();
    try {
      expect(first.state).toBe("open");
      expect(first.state_at).toBeNull();
      // Newest shown first.
      expect(store.listListedLivePages().map((row) => row.id)).toEqual([second.id, first.id]);

      const [closed] = store.setLivePageState([first.id], "closed");
      expect(closed!.state).toBe("closed");
      expect(closed!.state_at).not.toBeNull();
      // The chip's place and the agent's last presentation stay as they were.
      expect(closed!.shown_at).toBe(first.shown_at);
      expect(closed!.updated_at).toBe(first.updated_at);
      expect(store.listListedLivePages().map((row) => [row.id, row.state])).toEqual([[second.id, "open"], [first.id, "closed"]]);

      store.setLivePageState([first.id, second.id], "removed");
      expect(store.listListedLivePages()).toEqual([]);
      // The conversation still has both, for its chips.
      expect(store.listLivePages(first.session_id).map((row) => row.state)).toEqual(["removed", "removed"]);

      // Unknown ids are skipped; setting the state it already has changes nothing.
      const again = store.setLivePageState([first.id, "nope"], "removed");
      expect(again.map((row) => row.id)).toEqual([first.id]);
      expect(again[0]!.state_at).toBe(store.getLivePage(first.id)!.state_at);
    } finally {
      store.close();
    }
  });

  test("shown again by the agent, a closed or removed page is open again", () => {
    const { store, sessionId, first } = seeded();
    try {
      store.setLivePageState([first.id], "removed");
      const shown = store.upsertLivePage({ sessionId, path: "reports/a.page.json", title: "A v2" });
      expect(shown.id).toBe(first.id);
      expect(shown.state).toBe("open");
      expect(shown.state_at).not.toBeNull();
      expect(store.listListedLivePages().some((row) => row.id === first.id)).toBe(true);

      // An open page shown again keeps when its state last changed.
      const before = store.getLivePage(first.id)!.state_at;
      expect(store.upsertLivePage({ sessionId, path: "reports/a.page.json", title: "A v3" }).state_at).toBe(before);
    } finally {
      store.close();
    }
  });

  test("a state change reaches the windows as live_page.upsert carrying it", () => {
    const { store, first } = seeded();
    const events: Array<{ event: string; state?: string }> = [];
    store.onCommit((event) => events.push(event as { event: string; state?: string }));
    try {
      store.setLivePageState([first.id], "closed");
      expect(events.filter((event) => event.event === "live_page.upsert").map((event) => event.state)).toEqual(["closed"]);
    } finally {
      store.close();
    }
  });

  test("a live_pages table from before the lists gains the state columns, every page open", () => {
    const db = new Database(":memory:");
    try {
      db.exec(SCHEMA_SQL.replace("  state TEXT NOT NULL DEFAULT 'open',\n  state_at TEXT\n", "  -- (an older build)\n  legacy_tail INTEGER\n"));
      const cols = () => db.query<{ name: string }, []>("PRAGMA table_info(live_pages)").all().map((row) => row.name);
      expect(cols()).not.toContain("state");
      migrateSchema(db);
      expect(cols()).toContain("state");
      expect(cols()).toContain("state_at");
    } finally {
      db.close();
    }
  });
});

describe("POST /v1/live-pages/state and the snapshot's list", () => {
  test("moves pages between states and the runtime snapshot lists the ones still on the lists", async () => {
    const { store, first, second } = seeded();
    const h = await startLocalApi({ store });
    const post = (body: unknown) =>
      fetch(`${h.origin}/v1/live-pages/state`, { method: "POST", headers: auth(h, { "Content-Type": "application/json" }), body: JSON.stringify(body) });

    const snapshot = async () => ((await (await fetch(`${h.origin}/v1/snapshot`, { headers: auth(h) })).json()) as RuntimeSnapshot).livePageList ?? [];
    expect((await snapshot()).map((row) => row.id)).toEqual([second.id, first.id]);

    const closed = await post({ ids: [first.id], state: "closed" });
    expect(closed.status).toBe(200);
    expect(((await closed.json()) as { items: LivePageRecord[] }).items.map((row) => row.state)).toEqual(["closed"]);

    expect((await post({ ids: [second.id], state: "removed" })).status).toBe(200);
    expect((await snapshot()).map((row) => [row.id, row.state])).toEqual([[first.id, "closed"]]);

    expect((await post({ ids: [first.id], state: "open" })).status).toBe(200);
    expect((await snapshot()).map((row) => row.state)).toEqual(["open"]);

    expect((await post({ ids: [], state: "closed" })).status).toBe(422);
    expect((await post({ ids: [first.id], state: "gone" })).status).toBe(422);
    expect((await post({ ids: ["01NOPE"], state: "closed" })).status).toBe(404);
  });
});
