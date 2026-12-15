import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClientEvent } from "@real-bot/protocol";
import { Store } from "./index";
import { confirmGroupLead } from "./group-leads";

const dirs: string[] = [];
const stores: Store[] = [];

function createStore(): { store: Store; events: ClientEvent[] } {
  const dir = mkdtempSync(join(tmpdir(), "real-bot-events-eq-"));
  dirs.push(dir);
  const events: ClientEvent[] = [];
  const store = new Store({ filename: join(dir, "state.sqlite") });
  store.onCommit((event) => events.push(event));
  stores.push(store);
  return { store, events };
}

afterEach(() => {
  while (stores.length) stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("scoped committedEvents equivalence against full store reads", () => {
  test("every emitted entity upsert matches fresh full list reads and scopes session.upsert to affected sessions", async () => {
    const { store, events } = createStore();
    const { bot: botA, direct_session: directA } = store.createBot({ name: "Alpha", duties: "write", boundaries: "none" });
    const { bot: botB, direct_session: directB } = store.createBot({ name: "Beta", duties: "review", boundaries: "none" });
    const { bot: botC } = store.createBot({ name: "Gamma", duties: "ops", boundaries: "none" });
    const group = store.createGroup({ name: "Team", members: [botA.id, botB.id] });

    const takeEvents = () => events.splice(0, events.length);
    const assertSessionsMatchFull = (batch: ClientEvent[]) => {
      const fullById = new Map(store.listSessions().map((s) => [s.id, s]));
      for (const e of batch) {
        if (e.event === "session.upsert") {
          const { event: _ev, occurred_at: _at, ...summary } = e;
          expect(summary).toEqual(fullById.get(summary.id)!);
        }
      }
    };

    takeEvents();

    // 1. Inserting a message in directA emits session.upsert ONLY for directA, matching full listSessions().
    const msgA = store.insertMessage({ sessionId: directA.id, kind: "user", author: "user", body: "hello alpha" });
    const batch1 = takeEvents();
    const upserted1 = batch1.filter((e) => e.event === "session.upsert").map((e) => e.id);
    expect(upserted1).toEqual([directA.id]);
    assertSessionsMatchFull(batch1);

    // 2. Creating a turn and touching it does NOT emit unrelated sessions; turn + session match full reads.
    const turnA = store.createTurn({ sessionId: directA.id, botId: botA.id, triggerMessageId: msgA.id });
    assertSessionsMatchFull(takeEvents());

    store.touchTurn(turnA.id);
    const batchTouch = takeEvents();
    expect(batchTouch.filter((e) => e.event === "session.upsert")).toHaveLength(0);

    store.setTurnPartial(turnA.id, "streaming reply");
    const batchPartial = takeEvents();
    expect(batchPartial.filter((e) => e.event === "session.upsert")).toHaveLength(0);

    // 3. Skill / memory / routine / MCP mutations emit exact single-row payloads matching list*(), with zero session scans.
    const skill = store.createSkill({ bot_id: botA.id, name: "triage", description: "sort bugs", body: "steps" });
    const batchSkill = takeEvents();
    expect(batchSkill.filter((e) => e.event === "session.upsert")).toHaveLength(0);
    const skillEvent = batchSkill.find((e) => e.event === "skill.upsert");
    expect(skillEvent).toBeDefined();
    if (skillEvent?.event === "skill.upsert") {
      const { event: _ev, occurred_at: _at, ...rest } = skillEvent;
      // The event and the snapshot carry the skill without its body; the editor reads that apart.
      const { body: _body, ...listed } = store.listSkills(botA.id).find((s) => s.id === skill.id)!;
      expect(rest).toEqual(listed);
    }

    const memory = store.rememberMemory({ bot_id: botA.id, subject: "style", body: "be concise" });
    const batchMem = takeEvents();
    expect(batchMem.filter((e) => e.event === "session.upsert")).toHaveLength(0);
    const memEvent = batchMem.find((e) => e.event === "memory.upsert");
    expect(memEvent).toBeDefined();
    if (memEvent?.event === "memory.upsert") {
      const { event: _ev, occurred_at: _at, ...rest } = memEvent;
      expect(rest).toEqual(store.listMemories(botA.id).find((m) => m.id === memory.id)!);
    }

    const routine = store.createRoutine({ bot_id: botA.id, title: "Daily", instruction: "summarize", schedule: { kind: "daily", time: "09:00" } });
    const batchRoutine = takeEvents();
    expect(batchRoutine.filter((e) => e.event === "session.upsert")).toHaveLength(0);
    const routineEvent = batchRoutine.find((e) => e.event === "routine.upsert");
    expect(routineEvent).toBeDefined();
    if (routineEvent?.event === "routine.upsert") {
      const { event: _ev, occurred_at: _at, ...rest } = routineEvent;
      expect(rest).toEqual(store.listRoutines().find((r) => r.id === routine.id)!);
    }

    const mcp = await store.createMcpServer({ name: "docs", transport: "stdio", command: "echo", args: [] });
    const batchMcp = takeEvents();
    expect(batchMcp.filter((e) => e.event === "session.upsert")).toHaveLength(0);
    const mcpEvent = batchMcp.find((e) => e.event === "mcp.upsert");
    expect(mcpEvent).toBeDefined();
    if (mcpEvent?.event === "mcp.upsert") {
      const { event: _ev, occurred_at: _at, ...rest } = mcpEvent;
      expect(rest).toEqual(store.listMcpServers().find((m) => m.id === mcp.id)!);
    }

    // 4. Notification creation refreshes only the affected session and matches full listSessions().
    store.createNotification({
      semantic_key: `test:${msgA.id}`,
      kind: "ask",
      session_id: directA.id,
      message_id: msgA.id,
      turn_id: turnA.id,
      action_state: "open",
    });
    const batchNotif = takeEvents();
    expect(batchNotif.filter((e) => e.event === "session.upsert").map((e) => e.id)).toEqual([directA.id]);
    assertSessionsMatchFull(batchNotif);

    // 5. Group lead update refreshes the group session and matches full listSessions().
    store.transaction(() => confirmGroupLead(store, group.id, botB.id));
    const batchLead = takeEvents();
    expect(batchLead.filter((e) => e.event === "session.upsert").map((e) => e.id)).toEqual([group.id]);
    expect(batchLead.some((e) => e.event === "group_lead.changed" && e.session_id === group.id)).toBe(true);
    assertSessionsMatchFull(batchLead);

    // 6. Clearing directB affects only directB, matching full listSessions().
    store.insertMessage({ sessionId: directB.id, kind: "user", author: "user", body: "temp" });
    takeEvents();
    store.clearSessionMessages(directB.id);
    const batchClear = takeEvents();
    expect(batchClear.filter((e) => e.event === "session.upsert").map((e) => e.id)).toEqual([directB.id]);
    assertSessionsMatchFull(batchClear);

    // 7. Deleting botC removes its direct session cleanly and any emitted session.upsert matches full listSessions().
    store.deleteBot(botC.id);
    const batchDel = takeEvents();
    assertSessionsMatchFull(batchDel);
  });
});
