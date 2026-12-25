/**
 * Opening databases that earlier builds created.
 *
 * Every other store test opens `:memory:`, which is always a fresh database, so `migrate.ts` never
 * runs against real rows and `SCHEMA_SQL` is only ever executed on an empty file. That blind spot
 * shipped a daemon that could not start: an index over `task_id` sat in `SCHEMA_SQL`, which runs
 * before the migration adds that column. On a fresh database the column was already there from the
 * `CREATE TABLE`; on every existing one the `CREATE TABLE IF NOT EXISTS` was a no-op, the index
 * threw `no such column: task_id`, and the window said only that it could not reach the runtime.
 *
 * The rule that broke, stated so it can be checked: **on an existing database every
 * `CREATE TABLE IF NOT EXISTS` is a no-op while every other statement still runs**, so anything in
 * `SCHEMA_SQL` that is not a `CREATE TABLE` has to be valid against the oldest shape still out
 * there — not against the `CREATE TABLE` directly above it. An index over a column that
 * `migrate.ts` adds belongs in `migrate.ts`.
 *
 * Each fixture in `fixtures/` is a schema as it once shipped. Opening one has to come up and be
 * usable. When you add a column to a table that already shipped, drop the previous `SCHEMA_SQL`
 * in here as a new fixture — the same moment you write the migration.
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MessageControl } from "@real-bot/protocol";
import { Store } from ".";
import { isoNow, ulid } from "../ids";
import { migrateSchema } from "./migrate";

const FIXTURES = join(dirname(import.meta.path), "fixtures");

/**
 * One turn row whose route decision still exists, and one judgement row whose model was never
 * stored. The ledger migration has to keep both and fill only what the old tables can answer.
 */
function seedLegacySpend(db: Database): void {
  const now = "2026-01-01T00:00:00.000Z";
  const botId = ulid();
  const sessionId = ulid();
  const messageId = ulid();
  const turnId = ulid();
  const judgementId = ulid();
  const providerId = ulid();
  db.run(
    `INSERT INTO providers (id, name, base_url, models, default_model, created_at, updated_at) VALUES (?, 'Legacy', 'https://legacy.invalid', '[]', NULL, ?, ?)`,
    [providerId, now, now],
  );
  db.run(
    `INSERT INTO bots (id, name, duties, boundaries, created_at, updated_at) VALUES (?, 'Ledger', 'write', 'none', ?, ?)`,
    [botId, now, now],
  );
  db.run(
    `INSERT INTO sessions (id, kind, name, created_at, updated_at) VALUES (?, 'direct', NULL, ?, ?)`,
    [sessionId, now, now],
  );
  db.run(
    `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, 'user', ?, NULL), (?, ?, ?, NULL)`,
    [sessionId, now, sessionId, botId, now],
  );
  db.run(
    `INSERT INTO messages (id, session_id, kind, author, body, created_at) VALUES (?, ?, 'user', 'user', 'hello', ?)`,
    [messageId, sessionId, now],
  );
  db.run(
    `INSERT INTO turns (id, session_id, bot_id, status, trigger_message_id, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, 'stopped', ?, ?, ?, ?)`,
    [turnId, sessionId, botId, messageId, now, now, now],
  );
  db.run(
    `INSERT INTO turn_route_decisions (turn_id, session_id, trigger_message_id, model, thinking_level, signature, created_at) VALUES (?, ?, ?, 'legacy-model', 'low', 'general', ?)`,
    [turnId, sessionId, messageId, now],
  );
  db.run(`UPDATE turn_route_decisions SET provider_id = ? WHERE turn_id = ?`, [providerId, turnId]);
  db.run(
    `INSERT INTO judgements (id, session_id, message_id, bot_id, decision, created_at) VALUES (?, ?, ?, ?, 'pass', ?)`,
    [judgementId, sessionId, messageId, botId, now],
  );
  // A shape from after the ledger already carries the kind and the names; the pre-ledger shape
  // has the migration fill them in from the decision and the session.
  const ledger = db
    .query<{ name: string }, []>("PRAGMA table_info(spend)")
    .all()
    .some((column) => column.name === "kind");
  if (ledger) {
    db.run(
      `INSERT INTO spend (id, session_id, session_name, bot_id, bot_name, turn_id, judgement_id, kind, provider_id, provider_name, model, thinking_level, input_tokens, output_tokens, total_tokens, created_at)
       VALUES (?, ?, 'Ledger', ?, 'Ledger', ?, NULL, 'turn', ?, 'Legacy', 'legacy-model', 'low', 3, 1, 4, ?)`,
      [ulid(), sessionId, botId, turnId, providerId, now],
    );
    db.run(
      `INSERT INTO spend (id, session_id, session_name, bot_id, bot_name, turn_id, judgement_id, kind, created_at)
       VALUES (?, ?, 'Ledger', ?, 'Ledger', NULL, ?, 'judgement', ?)`,
      [ulid(), sessionId, botId, judgementId, now],
    );
    return;
  }
  db.run(
    `INSERT INTO spend (id, session_id, bot_id, turn_id, judgement_id, input_tokens, output_tokens, total_tokens, created_at) VALUES (?, ?, ?, ?, NULL, 3, 1, 4, ?)`,
    [ulid(), sessionId, botId, turnId, now],
  );
  db.run(
    `INSERT INTO spend (id, session_id, bot_id, turn_id, judgement_id, created_at) VALUES (?, ?, ?, NULL, ?, ?)`,
    [ulid(), sessionId, botId, judgementId, now],
  );
}

function fixtureNames(): string[] {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

describe("endpoints from before Anthropic-format ones", () => {
  test("every endpoint already there speaks Chat Completions, and a new one can speak Messages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-api-format.sql"), "utf8"));
      old.run(`INSERT INTO providers (id, name, base_url, models, created_at, updated_at) VALUES (?, 'Old', 'https://api.openai.com/v1', '[]', ?, ?)`,
        [ulid(), isoNow(), isoNow()]);
      old.close();
      const store = new Store({ filename: file });
      const [existing] = await store.listProviders();
      expect(existing?.api_format).toBe("openai");
      const created = store.createProviderSync({ name: "Claude", base_url: "https://api.anthropic.com", api_format: "anthropic" });
      expect(created.api_format).toBe("anthropic");
      expect(store.patchProviderSync(created.id, { name: "Claude 2" }).api_format).toBe("anthropic");
      expect(store.patchProviderSync(created.id, { api_format: "openai" }).api_format).toBe("openai");
      expect(() => store.patchProviderSync(created.id, { api_format: "gemini" as never })).toThrow("api_format must be one of openai, anthropic");
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a database an earlier build created", () => {
  test("there is at least one shipped shape to open", () => {
    // Without this, deleting the fixtures would turn the suite below into a silent no-op.
    expect(fixtureNames().length).toBeGreaterThan(0);
  });

  for (const name of fixtureNames()) {
    test(`${name} opens, catches up, and still runs a turn`, () => {
      const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
      const file = join(dir, "state.sqlite");
      try {
        const old = new Database(file, { create: true, strict: true });
        old.exec(readFileSync(join(FIXTURES, name), "utf8"));
        seedLegacySpend(old);
        old.close();

        // The failure this guards against is the constructor throwing, which is what stops the
        // daemon from starting. Everything below only matters once it does not.
        const store = new Store({ filename: file });

        // The seeded turn's job — backfilled or already there — learns what it was asked for.
        expect(store.db.query<{ brief: string | null }, []>("SELECT brief FROM tasks").all()).toEqual([
          { brief: "hello" },
        ]);

        const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
        const trigger = store.postMessage(writer.direct_session.id, { body: "导出季度报表" });
        const turn = store.createTurn({
          sessionId: writer.direct_session.id,
          botId: writer.bot.id,
          triggerMessageId: trigger.id,
        });
        expect(store.getTask(turn.task_id!).dir.startsWith("work/")).toBe(true);

        // Reopening is its own risk: a migration that is not idempotent passes the first time.
        store.close();
        const reopened = new Store({ filename: file });
        expect(reopened.getTurn(turn.id).task_id).toBe(turn.task_id!);
        const ledger = reopened.db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'spend'").get()!.sql;
        expect(ledger).toContain("kind TEXT NOT NULL");
        expect(ledger).toContain("'organize'");
        expect(ledger).not.toContain("REFERENCES");
        // The plan columns and the ticket tables are there, and a plan that was closed before
        // plans had a status reads as done.
        const planTables = reopened.db
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tickets', 'task_spec_revisions') ORDER BY name")
          .all()
          .map((row) => row.name);
        expect(planTables).toEqual(["task_spec_revisions", "tickets"]);
        expect(reopened.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM tasks WHERE closed_at IS NOT NULL AND status != 'done'").get()!.n).toBe(0);
        expect(reopened.getTask(turn.task_id!)).toMatchObject({ status: "active", spec: null, routine_id: null });
        const ticket = reopened.createTicket({ taskId: turn.task_id!, title: "初稿", spec: "", status: "todo", worker: null });
        expect(reopened.listTickets(turn.task_id!).map((row) => row.id)).toEqual([ticket.id]);
        // Acceptance checks: the two tables come up (fresh tables, so SCHEMA_SQL alone brings them),
        // and `turn_runs` — which already existed — picked up its new `cwd` column.
        const checkTables = reopened.db
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('acceptance_checks', 'acceptance_check_runs') ORDER BY name")
          .all()
          .map((row) => row.name);
        expect(checkTables).toEqual(["acceptance_check_runs", "acceptance_checks"]);
        const turnRunCols = reopened.db.query<{ name: string }, []>("PRAGMA table_info(turn_runs)").all().map((row) => row.name);
        expect(turnRunCols).toContain("cwd");
        // `messages` picked up the 进度询问 status-line mark, defaulted to unhidden for every row
        // that predates it.
        const messageCols = reopened.db.query<{ name: string }, []>("PRAGMA table_info(messages)").all().map((row) => row.name);
        expect(messageCols).toContain("hidden_from_bots");
        expect(
          reopened.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM messages WHERE hidden_from_bots != 0").get()!.n,
        ).toBe(0);
        expect(reopened.listChecks(turn.task_id!)).toEqual([]);
        // Holds (ADR 0040 P2): a new table the schema brings up, and the wait columns on check_backs.
        const checkBackCols = reopened.db.query<{ name: string }, []>("PRAGMA table_info(check_backs)").all().map((row) => row.name);
        expect(checkBackCols).toEqual(expect.arrayContaining(["cause", "wait_spec", "suspended_at", "dedupe_key", "attempts"]));
        // A plan version a hold wrote says so, so the organizer reads past it.
        const revisionCols = reopened.db.query<{ name: string }, []>("PRAGMA table_info(task_spec_revisions)").all().map((row) => row.name);
        expect(revisionCols).toContain("cause");
        expect(reopened.listHolds()).toEqual([]);
        expect(reopened.db.query("SELECT * FROM held_scopes").all()).toEqual([]);
        // What the app made of your stops on a line; no line from before carries one.
        expect(messageCols).toContain("control");
        expect(reopened.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM messages WHERE control IS NOT NULL").get()!.n).toBe(0);
        // The Bot-only mark (ADR 0041): none of the lines from before is a note for a Bot alone.
        expect(messageCols).toContain("bot_only");
        expect(reopened.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM messages WHERE bot_only != 0").get()!.n).toBe(0);
        // The turn row's mode, and the triggers that read it (I2), which a trigger naming a column
        // the table lacks would break every turn written through; the work log, empty.
        const turnCols = reopened.db.query<{ name: string }, []>("PRAGMA table_info(turns)").all().map((row) => row.name);
        expect(turnCols).toContain("mode");
        // The one-live indexes (ADR 0040 I1, I1b). Both name columns an older shape lacks
        // (work_item_id, and for I1b also task_id), so they have to come up from the migration
        // rather than SCHEMA_SQL, including on a second open.
        const oneLive = reopened.db
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('turns_one_live_per_item', 'turns_one_live_per_bot_plan') ORDER BY name",
          )
          .all()
          .map((row) => row.name);
        expect(oneLive).toEqual(["turns_one_live_per_bot_plan", "turns_one_live_per_item"]);
        const triggers = reopened.db
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'turns' ORDER BY name")
          .all()
          .map((row) => row.name);
        expect(triggers).toEqual(["turns_end_reason_insert", "turns_end_reason_update", "turns_held_insert", "turns_held_update"]);
        expect(reopened.listWorkEvents()).toEqual([]);
        // Opening an older database raises neither the engine level nor the floor by itself.
        expect(reopened.capabilities().engine_level).toBe(0);
        reopened.patchSettingsSync({ workspace_path: join(dir, "workspace") });
        const check = reopened.createCheckByUser(turn.task_id!, { item: "交出 report.md", kind: "exists", path: "report.md" });
        expect(reopened.listChecks(turn.task_id!)).toEqual([check]);
        const kept = reopened.listSpend({});
        expect(kept).toHaveLength(2);
        const turnRow = kept.find((row) => row.turn_id !== null)!;
        const judgementRow = kept.find((row) => row.judgement_id !== null)!;
        expect(turnRow.kind).toBe("turn");
        expect(turnRow.model).toBe("legacy-model");
        expect(turnRow.thinking_level).toBe("low");
        expect(turnRow.provider_id).toBeTruthy();
        expect(turnRow.session_name).toBe("Ledger");
        expect(turnRow.bot_name).toBe("Ledger");
        expect(judgementRow.kind).toBe("judgement");
        expect(judgementRow.model).toBeNull();
        expect(judgementRow.provider_id).toBeNull();
        // What a call was for (ADR 0042): the rows already there have none, a new scribe row does.
        expect(kept.map((row) => row.purpose)).toEqual([null, null]);
        expect(() => reopened.db.run("UPDATE spend SET purpose = 'nonsense'")).toThrow();
        expect(reopened.insertSpend({ kind: "organize", purpose: "scribe", sessionId: writer.direct_session.id, botId: null }).purpose).toBe("scribe");
        reopened.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test("a status line written before the mark reads as the app's status answer, and no other line changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const seed = new Store({ filename: file });
      const bot = seed.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const session = bot.direct_session.id;
      const receipt: MessageControl = { kind: "receipt", verb: "stop", hold_ids: [], offer: ["undo"], scopes: [] };
      const lines = {
        // What a build from before the mark (an installed app, say) wrote for a 进度询问.
        status: seed.insertMessage({ sessionId: session, kind: "system", author: bot.bot.id, body: "这件事：写周报（进行中）", hiddenFromBots: true }),
        // A hidden line with no control that is not filed under a plan is not a status answer.
        other: seed.insertMessage({ sessionId: session, kind: "system", author: bot.bot.id, body: "别的应用行", hiddenFromBots: true }),
        receipt: seed.insertMessage({ sessionId: session, kind: "system", author: bot.bot.id, body: "已停下 Writer 的全部工作。", hiddenFromBots: true, control: receipt }),
        cut: seed.insertMessage({ sessionId: session, kind: "system", author: bot.bot.id, body: "中断" }),
        reply: seed.insertMessage({ sessionId: session, kind: "bot", author: bot.bot.id, body: "好的" }),
      };
      // The answer is filed under the plan it reports on, as status-question.ts writes it.
      const plan = seed.openTask({ sessionId: session, title: "写周报" });
      seed.db.run("UPDATE messages SET task_id = ? WHERE id = ?", [plan.id, lines.status.id]);
      seed.close();

      const store = new Store({ filename: file });
      expect(store.getMessage(lines.status.id).control).toEqual({ kind: "status", hold_ids: [], offer: [], scopes: [] });
      expect(store.getMessage(lines.other.id).control).toBeUndefined();
      expect(store.getMessage(lines.receipt.id).control).toEqual(receipt);
      expect(store.getMessage(lines.cut.id).control).toBeUndefined();
      expect(store.getMessage(lines.reply.id).control).toBeUndefined();
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the notes stopped work opened again on before the Bot-only mark leave the conversation, and nothing else does", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-bot-only-lines.sql"), "utf8"));
      const now = "2026-09-30T08:00:00.000Z";
      const botId = ulid();
      const sessionId = ulid();
      old.run(`INSERT INTO bots (id, name, duties, boundaries, created_at, updated_at) VALUES (?, 'Writer', 'write', 'none', ?, ?)`, [botId, now, now]);
      old.run(`INSERT INTO sessions (id, kind, name, created_at, updated_at) VALUES (?, 'direct', NULL, ?, ?)`, [sessionId, now, now]);
      old.run(
        `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, 'user', ?, NULL), (?, ?, ?, NULL)`,
        [sessionId, now, sessionId, botId, now],
      );
      const lines = {
        zh: "（应用提示）用户叫停了这件工作，现在解除了（原话：「继续」）。\n叫停期间这里说过的话都在上面的转录里。",
        en: "(App note) The user had stopped this work and has now lifted the stop.\nWhat was said here while it was stopped is in the transcript above.",
        receipt: "已解除叫停：Writer 的全部工作。",
        quoted: "用户叫停了这件工作，现在解除了——这是我转述的",
      };
      const ids: Record<string, string> = {};
      for (const [name, body] of Object.entries(lines)) {
        ids[name] = ulid();
        const kind = name === "quoted" ? "bot" : "system";
        old.run(`INSERT INTO messages (id, session_id, kind, author, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`, [ids[name]!, sessionId, kind, botId, body, now]);
      }
      old.close();

      const store = new Store({ filename: file });
      const flagged = store.db
        .query<{ id: string }, []>("SELECT id FROM messages WHERE bot_only = 1 ORDER BY id")
        .all()
        .map((row) => row.id);
      expect(flagged).toEqual([ids.zh!, ids.en!].sort());
      expect(store.listMessages(sessionId).items.map((message) => message.id).sort()).toEqual([ids.receipt!, ids.quoted!].sort());
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a ledger from before numbers and origins gets both, and every plan's old rules are taken in once", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      let store = new Store({ filename: file });
      const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const direct = writer.direct_session.id;
      const line = store.postMessage(direct, { body: "写一份周报，别超过一页" });
      const plan = store.createTurn({ sessionId: direct, botId: writer.bot.id, triggerMessageId: line.id }).task_id!;
      const quote = store.quoteOfMessage(line.id, "message")!;
      const said = store.addRequirement({ scope: "project", scopeId: direct, quote: "别超过一页", sourceKind: "message", sourceQuoteId: quote.id, addedBy: "scribe" });
      const typed = store.addRequirement({ scope: "plan", scopeId: plan, quote: "用表格", sourceKind: "board", addedBy: "user" });
      // The organizer's lines, before the ledger took them in.
      store.db.run(`UPDATE tasks SET spec = ? WHERE id = ?`, [
        JSON.stringify({ kind: null, goal: "周报", acceptance: [], rules: ["每周五交"], process: [], progress: { done: [], open: [], blocked: [] }, status: "active" }),
        plan,
      ]);
      store.close();
      const old = new Database(file, { strict: true });
      old.run("ALTER TABLE requirements DROP COLUMN seq");
      old.run("ALTER TABLE requirements DROP COLUMN origin_task_id");
      old.run("DROP TABLE requirement_exclusions");
      old.run("DELETE FROM settings WHERE key = 'requirements_imported'");
      old.close();

      store = new Store({ filename: file });
      expect(store.db.query<{ name: string }, []>("PRAGMA table_info(requirements)").all().map((row) => row.name)).toEqual(expect.arrayContaining(["seq", "origin_task_id"]));
      expect(store.db.query("SELECT 1 FROM sqlite_master WHERE name = 'requirement_exclusions'").get()).not.toBeNull();
      expect(store.listRequirements().map((entry) => [entry.id, entry.seq, entry.origin_task_id, entry.status])).toEqual([
        [said.id, 1, plan, "open"],
        [typed.id, 2, plan, "open"],
        [expect.any(String), 3, plan, "unverified"],
      ]);
      store.close();
      store = new Store({ filename: file });
      expect(store.listRequirements()).toHaveLength(3);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an inbox from before a line had a conversation to be answered in gets the column, and its rows are kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      let store = new Store({ filename: file });
      const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const direct = writer.direct_session.id;
      const line = store.postMessage(direct, { body: "标题短一点" });
      const turn = store.createTurn({ sessionId: direct, botId: writer.bot.id, triggerMessageId: line.id });
      const item = store.queueInboxItem({ botId: writer.bot.id, sessionId: direct, turnId: turn.id, taskId: null, ticketId: null,
        messageId: line.id, author: "user", body: line.body, source: "user", kind: "change", priority: 1 });
      store.close();
      // Rebuilt without the column rather than `DROP COLUMN reply_in`: an older SQLite (3.50 does, 3.54
      // does not; the macOS release runner's does) cuts a dropped last column back to the nearest
      // comma, one inside the comment above it too, and the table's text then ends in that comment.
      const old = new Database(file, { strict: true });
      const { sql } = old.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'inbox_items'").get()!;
      const indexes = old.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'inbox_items' AND sql IS NOT NULL").all();
      const columns = old.query<{ name: string }, []>("PRAGMA table_info(inbox_items)").all()
        .map((row) => row.name).filter((name) => name !== "reply_in").join(", ");
      old.transaction(() => {
        old.run(sql.replace("inbox_items", "inbox_items_before").replace(/,(\s*--.*\n)*\s*reply_in TEXT/, ""));
        old.run(`INSERT INTO inbox_items_before (${columns}) SELECT ${columns} FROM inbox_items`);
        old.run("DROP TABLE inbox_items");
        old.run("ALTER TABLE inbox_items_before RENAME TO inbox_items");
        for (const index of indexes) old.run(index.sql);
      })();
      expect(old.query<{ name: string }, []>("PRAGMA table_info(inbox_items)").all().map((row) => row.name)).not.toContain("reply_in");
      old.close();

      store = new Store({ filename: file });
      expect(store.db.query<{ name: string }, []>("PRAGMA table_info(inbox_items)").all().map((row) => row.name)).toContain("reply_in");
      expect(store.getInboxItem(item.seq)).toMatchObject({ body_snapshot: "标题短一点", reply_in: null });
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a database from before mail notifications keeps its notifications and policy, and takes a mail one", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-mail-notifications.sql"), "utf8"));
      old.run("UPDATE notification_policy SET revision = 7, cat_reply = 0");
      old.run("INSERT INTO notifications (id, ordinal, semantic_key, kind, created_at, action_state) VALUES ('n1', 1, 'reply:1', 'reply', '2026-12-01T00:00:00.000Z', 'none')");
      old.run("UPDATE notification_counters SET val = 1 WHERE name = 'ordinal'");
      // Hangs off the notification with ON DELETE CASCADE: the table's rebuild must not reach it.
      old.run(
        `INSERT INTO notification_deliveries (delivery_id, receiver_id, channel, batch_key, upper_ordinal, click_ref, state, absolute_expires_at, created_at)
         VALUES ('d1', 'r1', 'push', 'b1', 1, 'c1', 'accepted', 2, 1)`,
      );
      old.run("INSERT INTO notification_delivery_items (delivery_id, notification_id) VALUES ('d1', 'n1')");
      old.close();

      const store = new Store({ filename: file });
      expect(store.getNotificationPolicy()).toMatchObject({ revision: 7, categories: { reply: false, mail: true } });
      expect(store.getNotification("n1")).toMatchObject({ kind: "reply" });
      expect(store.db.query("SELECT * FROM notification_delivery_items").all()).toHaveLength(1);
      expect(store.createNotification({ semantic_key: "mail:1", kind: "mail", mail_thread_id: "t1" }).kind).toBe("mail");
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a database from before your words were kept gets what its transcript still holds, once, and the ledger's triggers", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-quotes.sql"), "utf8"));
      old.close();
      // The shape comes up with the column and the triggers the ledger reads.
      let store = new Store({ filename: file });
      expect(store.db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((row) => row.name)).toContain("dormant_since");
      const triggers = store.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all().map((row) => row.name);
      expect(triggers).toEqual(
        expect.arrayContaining(["requirements_purge_only", "requirements_superseded_by_later", "tasks_dormant_ends", "user_quotes_follow_filing"]),
      );
      // So does the checks table, with what a check from your words keeps (ADR 0040 P3).
      expect(store.db.query<{ name: string }, []>("PRAGMA table_info(acceptance_checks)").all().map((row) => row.name)).toEqual(
        expect.arrayContaining(["origin", "measure", "quote_id", "bind_kind", "bind_glob"]),
      );

      // A transcript as a build before quotes left it: the same rows, and no quote of any of them.
      const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const direct = writer.direct_session.id;
      const line = store.postMessage(direct, { body: "写一份周报，别超过一页" });
      const turn = store.createTurn({ sessionId: direct, botId: writer.bot.id, triggerMessageId: line.id });
      const ask = store.insertMessage({ sessionId: direct, turnId: turn.id, kind: "ask", author: writer.bot.id, body: "发给谁？" });
      store.recordAskAnswer(ask.id, { selected: [], custom: "老板", answered_at: isoNow() });
      const delivery = store.insertMessage({ sessionId: direct, turnId: turn.id, kind: "bot", author: writer.bot.id, body: "写好了" });
      store.setTurnStatus(turn.id, "completed");
      // A batch of one annotation sent with nothing added: the line only names the Bot.
      const batch = store.insertMessage({ sessionId: direct, kind: "user", author: "user", body: "@Writer" });
      store.db.run(
        `INSERT INTO annotations (id, status, relpath, anchor_kind, anchor, content_sha256, target_message_id, target_session_id, target_turn_id, bot_id, session_id, message_id, body, created_at, updated_at)
         VALUES (?, 'open', 'report.md', 'text_range', '{}', ?, ?, ?, ?, ?, ?, ?, '第二段太长', ?, ?)`,
        [ulid(), "0".repeat(64), delivery.id, direct, turn.id, writer.bot.id, direct, batch.id, batch.created_at, batch.created_at],
      );
      store.db.run("DELETE FROM user_quotes");
      store.close();

      store = new Store({ filename: file });
      const kept = () => store.listQuotes().map((quote) => [quote.via, quote.body, quote.message_id, quote.task_id]);
      expect(kept()).toEqual([
        ["message", "写一份周报，别超过一页", line.id, turn.task_id!],
        ["ask_answer", "老板", ask.id, turn.task_id!],
        ["annotation", "第二段太长", batch.id, turn.task_id!],
      ]);
      store.close();

      // Kept from here on, so the next open copies nothing again.
      store = new Store({ filename: file });
      expect(kept()).toHaveLength(3);
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a failed spend rebuild rolls back and the next open still copies the old rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-spend-ledger.sql"), "utf8"));
      seedLegacySpend(old);
      const before = old.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM spend").get()!.n;
      expect(before).toBe(2);
      const renamed = old.run.bind(old);
      let dropped = false;
      old.run = ((sql: string, ...bindings: Parameters<Database["run"]> extends [string, ...infer R] ? R : never) => {
        if (sql.startsWith("DROP TABLE spend")) {
          dropped = true;
          throw new Error("interrupted after the copy");
        }
        return renamed(sql, ...bindings);
      }) as Database["run"];
      expect(() => migrateSchema(old)).toThrow("interrupted after the copy");
      expect(dropped).toBe(true);
      const stranded = old
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('spend', 'spend_ledger')")
        .all()
        .map((row) => row.name);
      expect(stranded).toEqual(["spend"]);
      expect(old.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM spend").get()!.n).toBe(before);
      old.close();

      const reopened = new Store({ filename: file });
      expect(reopened.listSpend({})).toHaveLength(before);
      const tables = reopened.db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('spend', 'spend_ledger')")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual(["spend"]);
      expect(reopened.db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'spend'").get()!.sql).toContain("kind TEXT NOT NULL");
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("acceptance_checks widens for 'continuity' without losing existing checks or their runs, and a continuity check then inserts", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-continuity-checks.sql"), "utf8"));
      const now = "2026-01-01T00:00:00.000Z";
      const botId = ulid();
      const sessionId = ulid();
      const messageId = ulid();
      const taskId = ulid();
      const checkId = ulid();
      const orphanCheckId = ulid();
      const runId = ulid();
      const openRunId = ulid();
      old.run(`INSERT INTO bots (id, name, duties, boundaries, created_at, updated_at) VALUES (?, 'Writer', 'write', 'none', ?, ?)`, [botId, now, now]);
      old.run(`INSERT INTO sessions (id, kind, name, created_at, updated_at) VALUES (?, 'direct', NULL, ?, ?)`, [sessionId, now, now]);
      old.run(
        `INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES (?, 'user', ?, NULL), (?, ?, ?, NULL)`,
        [sessionId, now, sessionId, botId, now],
      );
      old.run(`INSERT INTO messages (id, session_id, kind, author, body, created_at) VALUES (?, ?, 'user', 'user', 'hello', ?)`, [messageId, sessionId, now]);
      old.run(`INSERT INTO tasks (id, session_id, title, dir, brief, status, created_at) VALUES (?, ?, '写周报', 'work/x', 'hello', 'active', ?)`, [
        taskId,
        sessionId,
        now,
      ]);
      old.run(
        `INSERT INTO acceptance_checks
           (id, task_id, ticket_id, item, kind, path, pattern, negate, command, cwd, expect_exit, expect_stdout, timeout_sec, source, created_at, updated_at, defined_at, first_passed_at, removed_at)
         VALUES (?, ?, NULL, '交出 report.md', 'exists', 'report.md', NULL, 0, NULL, NULL, NULL, NULL, NULL, 'user', ?, ?, ?, ?, NULL)`,
        [checkId, taskId, now, now, now, now],
      );
      old.run(
        `INSERT INTO acceptance_check_runs (id, check_id, task_id, cause, started_at, finished_at, outcome, exit_code, detail, output)
         VALUES (?, ?, ?, 'user', ?, ?, 'pass', NULL, 'ok', NULL)`,
        [runId, checkId, taskId, now, now],
      );
      // A run still open when the old build stopped — the boot-time recovery sweep, not this
      // migration, is what closes these; the migration must still carry it across untouched.
      old.run(
        `INSERT INTO acceptance_check_runs (id, check_id, task_id, cause, started_at, finished_at, outcome, exit_code, detail, output)
         VALUES (?, ?, ?, 'settle', ?, NULL, NULL, NULL, '', NULL)`,
        [openRunId, checkId, taskId, now],
      );
      // A tombstoned check: gone from `listChecks`, but its own row and its run must still survive
      // the rebuild (the FK from acceptance_check_runs must not have cascaded on the DROP).
      const orphanRunId = ulid();
      old.run(
        `INSERT INTO acceptance_checks
           (id, task_id, ticket_id, item, kind, path, pattern, negate, command, cwd, expect_exit, expect_stdout, timeout_sec, source, created_at, updated_at, defined_at, first_passed_at, removed_at)
         VALUES (?, ?, NULL, '以前的检查', 'command', NULL, NULL, 0, 'true', NULL, 0, NULL, NULL, 'user', ?, ?, ?, NULL, ?)`,
        [orphanCheckId, taskId, now, now, now, now],
      );
      old.run(
        `INSERT INTO acceptance_check_runs (id, check_id, task_id, cause, started_at, finished_at, outcome, exit_code, detail, output)
         VALUES (?, ?, ?, 'user', ?, ?, 'fail', 1, 'no', NULL)`,
        [orphanRunId, orphanCheckId, taskId, now, now],
      );
      const shape = old.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'acceptance_checks'`).get()!.sql;
      expect(shape).not.toContain("'continuity'");
      old.close();

      const store = new Store({ filename: file });
      const widened = store.db.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'acceptance_checks'`).get()!.sql;
      expect(widened).toContain("'continuity'");
      // Every row and every run of both checks survived, untouched.
      expect(store.getCheck(checkId)).toMatchObject({ item: "交出 report.md", kind: "exists", last_run: { outcome: "pass" } });
      const runs = store.db.query<{ id: string }, [string]>(`SELECT id FROM acceptance_check_runs WHERE check_id = ? ORDER BY started_at, rowid`).all(checkId);
      expect(runs.map((row) => row.id)).toEqual([runId, openRunId]);
      const orphanRuns = store.db
        .query<{ id: string }, [string]>(`SELECT id FROM acceptance_check_runs WHERE check_id = ?`)
        .all(orphanCheckId);
      expect(orphanRuns.map((row) => row.id)).toEqual([orphanRunId]);
      // The FK is still live: deleting the plan still cascades to both checks and both their runs.
      store.db.run(`DELETE FROM tasks WHERE id = ?`, [taskId]);
      expect(store.db.query(`SELECT id FROM acceptance_checks WHERE id = ?`).get(checkId)).toBeNull();
      expect(store.db.query(`SELECT id FROM acceptance_check_runs WHERE check_id = ?`).get(checkId)).toBeNull();
      store.close();

      // Reopening is idempotent: the widen guard reads "already has 'continuity'" and skips the rebuild.
      const reopened = new Store({ filename: file });
      reopened.patchSettingsSync({ workspace_path: join(dir, "workspace") });
      const plan = reopened.openTask({ sessionId, title: "新的一件事" });
      const continuityCheck = reopened.createCheckByUser(plan.id, { item: "镜头连贯", kind: "continuity", command: "true" });
      expect(continuityCheck.kind).toBe("continuity");
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * A development build made `tasks` with `session_id NOT NULL` on a real machine before the column
   * shipped nullable, and `CREATE TABLE IF NOT EXISTS` kept that shape. Deleting a group sets its
   * plans' `session_id` to NULL, so no group that ever held a plan could be deleted there.
   */
  test("a tasks table with session_id NOT NULL is rebuilt nullable with every row kept, and a group with plans then deletes", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const seeded = new Store({ filename: file });
      seeded.patchSettingsSync({ workspace_path: join(dir, "workspace") });
      const a = seeded.createBot({ name: "Director", duties: "direct", boundaries: "none" });
      const b = seeded.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const group = seeded.createGroup({ name: "宣传片组", members: [a.bot.id, b.bot.id] });
      const plan = seeded.openTask({ sessionId: group.id, title: "宣传片" });
      const ticket = seeded.createTicket({ taskId: plan.id, title: "分镜" });
      const check = seeded.createCheckByUser(plan.id, { item: "交出 board.jpg", kind: "exists", path: "board.jpg" });
      // What you said is filed to the plan, so deleting the group keeps the plan and unlinks it:
      // the UPDATE that the NOT NULL column refused.
      const said = seeded.postMessage(group.id, { body: "做一支三十秒的宣传片" });
      seeded.db.run(`UPDATE messages SET task_id = ? WHERE id = ?`, [plan.id, said.id]);
      seeded.close();

      // Put the table back in the shape the development build left behind.
      const old = new Database(file, { strict: true });
      const shape = old.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'tasks'`).get()!.sql;
      const own = old.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'tasks' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all();
      old.run(`PRAGMA foreign_keys = OFF`);
      old.run(`PRAGMA legacy_alter_table = ON`);
      old.run(shape.replace(/^CREATE TABLE (?:IF NOT EXISTS )?tasks\b/, "CREATE TABLE tasks_old").replace(/session_id TEXT REFERENCES/, "session_id TEXT NOT NULL REFERENCES"));
      old.run(`INSERT INTO tasks_old SELECT * FROM tasks`);
      old.run(`DROP TABLE tasks`);
      old.run(`ALTER TABLE tasks_old RENAME TO tasks`);
      for (const { sql } of own) old.run(sql);
      expect(old.query<{ notnull: number }, []>(`SELECT "notnull" FROM pragma_table_info('tasks') WHERE name = 'session_id'`).get()!.notnull).toBe(1);
      old.close();

      const store = new Store({ filename: file });
      expect(store.db.query<{ notnull: number }, []>(`SELECT "notnull" FROM pragma_table_info('tasks') WHERE name = 'session_id'`).get()!.notnull).toBe(0);
      expect(store.getTask(plan.id)).toMatchObject({ title: "宣传片", session_id: group.id });
      expect(store.getCheck(check.id)).toMatchObject({ item: "交出 board.jpg" });
      const objects = store.db
        .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE tbl_name = 'tasks' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name`)
        .all()
        .map((row) => row.name);
      expect(objects).toEqual(own.map((row) => row.sql.match(/^CREATE (?:INDEX|TRIGGER)(?: IF NOT EXISTS)? (\w+)/)![1]!).sort());

      store.deleteSession(group.id, { eraseQuotes: false });
      // The plan stays, no longer in any conversation.
      expect(store.db.query<{ session_id: string | null }, [string]>(`SELECT session_id FROM tasks WHERE id = ?`).get(plan.id)).toEqual({ session_id: null });
      expect(store.db.query<{ id: string }, [string]>(`SELECT id FROM tickets WHERE id = ?`).get(ticket.id)).toEqual({ id: ticket.id });
      // Foreign keys are back on and nothing dangles: the plan's ticket still holds it in place.
      expect(store.db.query<{ foreign_keys: number }, []>(`PRAGMA foreign_keys`).get()).toEqual({ foreign_keys: 1 });
      expect(store.db.query(`PRAGMA foreign_key_check`).all()).toEqual([]);
      expect(() => store.db.run(`DELETE FROM tasks WHERE id = ?`, [plan.id])).toThrow(/FOREIGN KEY/);
      store.close();

      // Reopening finds the column nullable and leaves the table alone.
      const before = new Database(file, { strict: true });
      const rebuilt = before.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'tasks'`).get()!.sql;
      before.close();
      new Store({ filename: file }).close();
      const after = new Database(file, { strict: true });
      expect(after.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'tasks'`).get()!.sql).toBe(rebuilt);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("annotations from before project sessions took them (ADR 0095 decision 28)", () => {
  test("bot_id NOT NULL is rebuilt nullable with every row and index kept, and a project session's annotation then saves", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const seeded = new Store({ filename: file });
      seeded.patchSettingsSync({ workspace_path: join(dir, "workspace") });
      const writer = seeded.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const direct = writer.direct_session.id;
      const delivery = seeded.insertMessage({ sessionId: direct, kind: "bot", author: writer.bot.id, body: "写好了" });
      const now = isoNow();
      const insert = (id: string, botId: string | null) => `INSERT INTO annotations (id, status, relpath, file_key, anchor_kind, anchor, content_sha256, target_message_id, target_session_id, bot_id, session_id, body, created_at, updated_at)
        VALUES ('${id}', 'draft', 'report.md', 'report.md', 'media_time', '{"start_ms":1000}', '${"0".repeat(64)}', '${delivery.id}', '${direct}', ${botId === null ? "NULL" : `'${botId}'`}, '${direct}', '太快了', '${now}', '${now}')`;
      const kept = ulid();
      seeded.db.run(insert(kept, writer.bot.id));
      seeded.close();

      // Put the table back in the shape every earlier build made.
      const old = new Database(file, { strict: true });
      const shape = old.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'annotations'`).get()!.sql;
      const own = old.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE tbl_name = 'annotations' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all();
      old.run(`PRAGMA foreign_keys = OFF`);
      old.run(`PRAGMA legacy_alter_table = ON`);
      old.run(shape.replace(/^CREATE TABLE (?:IF NOT EXISTS )?annotations\b/, "CREATE TABLE annotations_old").replace(/bot_id TEXT REFERENCES/, "bot_id TEXT NOT NULL REFERENCES"));
      old.run(`INSERT INTO annotations_old SELECT * FROM annotations`);
      old.run(`DROP TABLE annotations`);
      old.run(`ALTER TABLE annotations_old RENAME TO annotations`);
      for (const { sql } of own) old.run(sql);
      expect(old.query<{ notnull: number }, []>(`SELECT "notnull" FROM pragma_table_info('annotations') WHERE name = 'bot_id'`).get()!.notnull).toBe(1);
      expect(() => old.run(insert(ulid(), null))).toThrow(/NOT NULL/);
      old.close();

      const store = new Store({ filename: file });
      expect(store.db.query<{ notnull: number }, []>(`SELECT "notnull" FROM pragma_table_info('annotations') WHERE name = 'bot_id'`).get()!.notnull).toBe(0);
      expect(store.getAnnotation(kept)).toMatchObject({ bot_id: writer.bot.id, body: "太快了", relpath: "report.md" });
      const objects = store.db
        .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE tbl_name = 'annotations' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name`)
        .all()
        .map((row) => row.name);
      expect(objects).toEqual(own.map((row) => row.sql.match(/^CREATE (?:INDEX|TRIGGER)(?: IF NOT EXISTS)? (\w+)/)![1]!).sort());
      store.db.run(insert(ulid(), null));
      expect(store.db.query<{ foreign_keys: number }, []>(`PRAGMA foreign_keys`).get()).toEqual({ foreign_keys: 1 });
      expect(store.db.query(`PRAGMA foreign_key_check`).all()).toEqual([]);
      store.close();

      // Reopening finds the column nullable and leaves the table alone.
      const before = new Database(file, { strict: true });
      const rebuilt = before.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'annotations'`).get()!.sql;
      before.close();
      new Store({ filename: file }).close();
      const after = new Database(file, { strict: true });
      expect(after.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'annotations'`).get()!.sql).toBe(rebuilt);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bots from before local agents besides Claude Code (ADR 0079)", () => {
  test("the runner and effort CHECKs go, every Bot and what points at it stays, and a Codex or Grok Bot then saves", () => {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-migrate-"));
    const file = join(dir, "state.sqlite");
    try {
      const old = new Database(file, { create: true, strict: true });
      old.exec(readFileSync(join(FIXTURES, "schema-pre-agent-runners.sql"), "utf8"));
      const now = "2026-10-01T00:00:00.000Z";
      old.run(`INSERT INTO bots (id, name, duties, boundaries, runner, agent_model, agent_effort, agent_config_dir, created_at, updated_at)
        VALUES ('bot-claude', 'Claude 写手', 'write', 'none', 'claude_code', 'sonnet', 'high', NULL, ?, ?)`, [now, now]);
      old.run(`INSERT INTO bots (id, name, duties, boundaries, created_at, updated_at) VALUES ('bot-plain', 'Plain', 'x', 'y', ?, ?)`, [now, now]);
      old.run(`INSERT INTO sessions (id, kind, name, last_read_at, created_at, updated_at) VALUES ('s-1', 'direct', NULL, ?, ?, ?)`, [now, now, now]);
      old.run(`INSERT INTO session_participants (session_id, member, joined_at, left_at) VALUES ('s-1', 'bot-claude', ?, NULL)`, [now]);
      old.run(`INSERT INTO profile_revisions (id, bot_id, name, duties, boundaries, avatar, actor, message_id, created_at)
        VALUES ('rev-1', 'bot-claude', 'Claude 写手', 'write', 'none', NULL, 'user', NULL, ?)`, [now]);
      expect(() => old.run(`UPDATE bots SET runner = 'codex' WHERE id = 'bot-plain'`)).toThrow(/CHECK/);
      old.close();

      const store = new Store({ filename: file });
      const shape = store.db.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'bots'`).get()!.sql;
      expect(shape).not.toMatch(/CHECK\s*\(\s*(runner|agent_effort)/);
      expect(store.getBot("bot-claude")).toMatchObject({ runner: "claude_code", agent_model: "sonnet", agent_effort: "high", agent_custom_id: null });
      expect(store.getBot("bot-plain")).toMatchObject({ runner: null });
      // The index that keeps live names unique came back with the table.
      expect(() => store.createBot({ name: "Plain", duties: "x", boundaries: "y" })).toThrow();
      const codex = store.createBot({ name: "Codex 写手", duties: "write", boundaries: "none", runner: "codex", agent_model: "gpt-5.6-luna", agent_effort: "xhigh" });
      expect(codex.bot).toMatchObject({ runner: "codex", agent_model: "gpt-5.6-luna", agent_effort: "xhigh" });
      expect(store.patchBot("bot-plain", { runner: "grok", agent_effort: "xhigh" })).toMatchObject({ runner: "grok", agent_effort: "xhigh" });
      expect(() => store.patchBot("bot-plain", { agent_effort: "max" })).toThrow(/low, medium, high, xhigh/);
      expect(store.db.query<{ foreign_keys: number }, []>(`PRAGMA foreign_keys`).get()).toEqual({ foreign_keys: 1 });
      expect(store.db.query(`PRAGMA foreign_key_check`).all()).toEqual([]);
      expect(() => store.db.run(`DELETE FROM bots WHERE id = 'bot-claude'`)).toThrow(/FOREIGN KEY/);
      store.close();

      // Reopening finds no CHECK to drop and leaves the table alone.
      const before = new Database(file, { strict: true });
      const rebuilt = before.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'bots'`).get()!.sql;
      before.close();
      new Store({ filename: file }).close();
      const after = new Database(file, { strict: true });
      expect(after.query<{ sql: string }, []>(`SELECT sql FROM sqlite_master WHERE name = 'bots'`).get()!.sql).toBe(rebuilt);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * An abandoned draft of ADR 0040 P4d left an `external_jobs` table in the user's database with
 * `id, request_id UNIQUE, args_digest, status, created_at, updated_at`. Plan dormancy only looked
 * for the table's name before reading `task_id` and `state` from it, so at engine level 2 every line
 * you sent failed with a SQLite error and was lost.
 */
describe("a stray draft external_jobs table", () => {
  // This build makes its own external_jobs at open (ADR 0047): a draft's shape takes its place first.
  const STRAY = `DROP TABLE IF EXISTS external_jobs; CREATE TABLE external_jobs (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    args_digest TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;

  function withDatabase(seed: (db: Database) => void, check: (store: Store, file: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), "real-bot-stray-jobs-"));
    const file = join(dir, "state.sqlite");
    try {
      new Store({ filename: file }).close();
      const old = new Database(file, { strict: true });
      seed(old);
      old.close();
      const store = new Store({ filename: file });
      try { check(store, file); } finally { store.close(); }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const tables = (store: Store) => store.db.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'external_jobs%' ORDER BY name").all().map((row) => row.name);

  test("an empty one is dropped at open, and a line filed at level 2 goes through", () => {
    withDatabase((db) => db.exec(STRAY), (store) => {
      // Set aside, and this build's own in its place: with the columns its readers use.
      expect(tables(store)).toEqual(["external_jobs"]);
      expect(store.db.query("SELECT name FROM pragma_table_info('external_jobs') WHERE name IN ('task_id', 'state') ORDER BY name").all()).toEqual([{ name: "state" }, { name: "task_id" }]);
      store.raiseEngineLevel(null);
      const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const line = store.postMessage(writer.direct_session.id, { body: "帮我写一份测试说明" });
      expect(() => store.updatePlanDormancy()).not.toThrow();
      expect(store.fileMessage(line.id).state).toBe("undetermined");
    });
  });

  test("one holding rows is renamed aside with every row, and reopening changes nothing more", () => {
    withDatabase((db) => {
      db.exec(STRAY);
      db.run("INSERT INTO external_jobs VALUES ('job-1', 'req-1', 'digest', 'pending', '2026-09-30', '2026-09-30')");
    }, (store, file) => {
      const [own, aside, ...rest] = tables(store);
      expect(rest).toEqual([]);
      expect(own).toBe("external_jobs");
      expect(aside).toMatch(/^external_jobs_draft_\d{14}$/);
      expect(store.db.query(`SELECT id, request_id, status FROM "${aside}"`).all()).toEqual([{ id: "job-1", request_id: "req-1", status: "pending" }]);
      store.close();
      const reopened = new Store({ filename: file });
      expect(tables(reopened)).toEqual(["external_jobs", aside!]);
      reopened.close();
    });
  });

  test("a reader checks the columns it needs, not the name, when the stray shape appears after open", () => {
    const store = new Store();
    try {
      store.db.exec(STRAY);
      store.raiseEngineLevel(null);
      const writer = store.createBot({ name: "Writer", duties: "write", boundaries: "none" });
      const plan = store.openTask({ sessionId: writer.direct_session.id, title: "旧事" });
      expect(() => store.updatePlanDormancy({ newTaskId: plan.id })).not.toThrow();
    } finally {
      store.close();
    }
  });
});
