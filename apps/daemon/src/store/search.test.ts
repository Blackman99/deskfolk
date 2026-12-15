import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ulid } from "../ids";
import { Store } from "./index";
import { rebuildMessageFts } from "./perf-migration";
import { SHORT_QUERY_SCAN_ROWS } from "./search";

const dirs: string[] = [];
const stores: Store[] = [];

function tempStore(): { store: Store; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "real-bot-search-"));
  dirs.push(dir);
  const file = join(dir, "state.sqlite");
  const store = new Store({ filename: file });
  stores.push(store);
  return { store, file };
}

afterEach(() => {
  while (stores.length) stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("store search pagination, Unicode folding, and FTS5 sync", () => {
  test("searchPage paginates through all older hits for both FTS5 (>= 3 chars) and short (< 3 chars) queries", () => {
    const { store } = tempStore();
    const bot = store.createBot({ name: "Archivist", duties: "notes", boundaries: "none" });
    const session = store.listSessions()[0]!;
    const inserted: string[] = [];
    for (let i = 0; i < 7; i++) {
      const m = store.insertMessage({
        sessionId: session.id,
        kind: "user",
        author: "user",
        body: `Entry #${i} with SQLite index and 的 token`,
      });
      inserted.push(m.id);
    }

    // FTS5 path (>= 3 code points)
    const ftsCollected: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const page = store.searchPage("SQLite", { messageLimit: 2, cursor });
      ftsCollected.push(...page.items.filter((h) => h.kind === "message").map((h) => h.id!));
      cursor = page.next;
      if (!cursor) break;
    }
    expect(ftsCollected).toEqual([...inserted].reverse());
    expect(store.searchPage("SQLite", { messageLimit: 2, cursor: "bad-cursor" })).toEqual({ items: [], next: null });

    // Short-query path (< 3 code points)
    const shortCollected: string[] = [];
    cursor = null;
    for (let guard = 0; guard < 10; guard++) {
      const page = store.searchPage("的", { messageLimit: 3, cursor });
      shortCollected.push(...page.items.filter((h) => h.kind === "message").map((h) => h.id!));
      cursor = page.next;
      if (!cursor) break;
    }
    expect(shortCollected).toEqual([...inserted].reverse());
    expect(store.searchPage("的", { messageLimit: 3, cursor: "r:1" })).toEqual({ items: [], next: null });
    void bot;
  });

  test("a 1-2 character scan reads a bounded page and hands back a cursor that goes on to older lines", () => {
    const { store } = tempStore();
    store.createBot({ name: "Archivist", duties: "notes", boundaries: "none" });
    const session = store.listSessions()[0]!;
    // More ordinary lines than one page reads, with the only match below them: the first page
    // cannot reach it and has to say where to go on instead of answering "no hit".
    const base = Date.UTC(2026, 0, 1);
    const insert = store.db.prepare(
      `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, created_at, message_seq)
       VALUES (?, ?, NULL, NULL, 'user', 'user', ?, ?, ?)`,
    );
    const ids: string[] = [];
    store.db.transaction(() => {
      for (let i = 0; i < SHORT_QUERY_SCAN_ROWS + 5; i++) {
        const id = ulid();
        ids.push(id);
        insert.run(id, session.id, i === 0 ? "最早一行 性能" : `ordinary line ${i}`, new Date(base + i * 1000).toISOString(), i + 1);
      }
    })();
    const first = store.searchPage("性能");
    expect(first.items.filter((h) => h.kind === "message")).toHaveLength(0);
    expect(first.next).not.toBeNull();
    const second = store.searchPage("性能", { cursor: first.next });
    expect(second.items.filter((h) => h.kind === "message").map((h) => h.id)).toEqual([ids[0]]);
    expect(second.next).toBeNull();
  });

  test("case-insensitive search matches non-ASCII scripts (Cyrillic, accented Latin) for both short and long queries", () => {
    const { store } = tempStore();
    store.createBot({ name: "Polyglot", duties: "languages", boundaries: "none" });
    const session = store.listSessions()[0]!;
    const ru = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "Привет мир и проверка" });
    const fr = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "Éclair Café résumé" });
    const zh = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "中文摘要测试 SQLite优化" });

    // >= 3 code points via FTS5 + JS Unicode verify
    expect(store.search("привет").map((h) => h.id)).toContain(ru.id);
    expect(store.search("ПРИВЕТ").map((h) => h.id)).toContain(ru.id);
    expect(store.search("éclair").map((h) => h.id)).toContain(fr.id);
    expect(store.search("CAFÉ").map((h) => h.id)).toContain(fr.id);
    expect(store.search("sqlite优化").map((h) => h.id)).toContain(zh.id);

    // < 3 code points via Unicode-folded scan
    expect(store.search("пр").map((h) => h.id)).toContain(ru.id);
    expect(store.search("éc").map((h) => h.id)).toContain(fr.id);
    expect(store.search("摘要").map((h) => h.id)).toContain(zh.id);
  });

  test("reopening Store auto-rebuilds messages_fts when rowid/count drift occurs", () => {
    const { store, file } = tempStore();
    store.createBot({ name: "Keeper", duties: "records", boundaries: "none" });
    const session = store.listSessions()[0]!;
    const m1 = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "first lighthouse beacon" });
    const m2 = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "second lighthouse beacon" });

    // Corrupt/clear FTS external content to simulate post-rebuild/VACUUM drift.
    store.db.run(`INSERT INTO messages_fts(messages_fts) VALUES('delete-all')`);
    expect(store.search("lighthouse").filter((h) => h.kind === "message")).toHaveLength(0);

    // Direct helper rebuilds immediately.
    rebuildMessageFts(store.db);
    expect(store.search("lighthouse").filter((h) => h.kind === "message").map((h) => h.id)).toEqual([m2.id, m1.id]);

    // Drift before reopen is auto-healed by migratePerfIndexes().
    store.db.run(`INSERT INTO messages_fts(messages_fts) VALUES('delete-all')`);
    store.close();
    stores.pop();

    const reopened = new Store({ filename: file });
    stores.push(reopened);
    expect(reopened.search("lighthouse").filter((h) => h.kind === "message").map((h) => h.id)).toEqual([m2.id, m1.id]);
  });

  test("reopening Store rebuilds messages_fts when rowids were renumbered under it", () => {
    const { store, file } = tempStore();
    store.createBot({ name: "Keeper", duties: "records", boundaries: "none" });
    const session = store.listSessions()[0]!;
    const m1 = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "first lighthouse beacon" });
    const m2 = store.insertMessage({ sessionId: session.id, kind: "user", author: "user", body: "second lighthouse beacon" });
    // A table rebuild that renumbers the newest row's rowid: the FTS triggers do not fire on a
    // rowid change, so the index still answers for the old rowid. The high rowid on the two sides
    // no longer agrees, which is the cheap check that catches it.
    store.db.run("UPDATE messages SET rowid = rowid + 10 WHERE id = ?", [m2.id]);
    store.close();
    stores.pop();

    const reopened = new Store({ filename: file });
    stores.push(reopened);
    expect(reopened.search("lighthouse").filter((h) => h.kind === "message").map((h) => h.id)).toEqual([m2.id, m1.id]);
  });
});
