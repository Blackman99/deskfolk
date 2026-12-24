import { getAgentRun } from "./project-sessions";
import { getLivePage } from "./live-pages";
import type { ClientEvent, Judgement, Locale, Spend } from "@real-bot/protocol";
import { defaultPlaybookId } from "./playbooks";
import { interfaceState } from "./interface";
import { isBotOnlyLine } from "./check-backs";
import { taskDetail } from "./plan-spec";
import { listCredentialOperations } from "./credentials";
import { findMcpServer } from "./mcp";
import { findMemory, withLearning as memoryWithLearning } from "./memories";
import { citedPathExists, getMessage } from "./messages";
import { FileProbe, getAnnotation, hasAnnotation } from "./annotations";
import { getNotification, getNotificationPolicy, getNotificationSummary } from "./notifications";
import { providersCached } from "./providers";
import { toRoutine } from "./routines";
import { listSessionsByIds } from "./sessions";
import { settingsCached } from "./settings";
import { findSkill, skillSummary, withLearning as skillWithLearning } from "./skills";
import { toApproval, toBot, type ApprovalRow, type BotRow, type RoutineRow, type StoreContext } from "./shared";
import { getTurn } from "./turns";
import { getHold } from "./holds";
import { getCallRun } from "./call-runs";
import { GATE_SETTING_KEYS } from "./schema-gate";
import { STEPS_SEEN_KEY } from "./playbooks";
import { groupLeadState } from "./group-leads";
import { getDelegationView } from "./delegation-view";
import { toTicket, type TicketRow } from "./tickets";

type Change = { entity: string; id: string; op: string; session_id: string | null };

/** TEMP triggers follow nested domain writes and roll back with the business transaction. */
export function installChangeJournal(ctx: StoreContext): void {
  ctx.db.exec(`CREATE TEMP TABLE event_changes (entity TEXT, id TEXT, op TEXT, session_id TEXT)`);
  const tables = ["settings", "bots", "sessions", "messages", "turns", "approvals", "mcp_servers", "providers", "skills", "memories", "routines", "spend", "judgements", "notifications", "annotations", "tasks", "tickets", "holds", "agent_runs", "live_pages"];
  for (const table of tables) {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      if (table === "spend" && op === "UPDATE") continue;
      const row = op === "DELETE" ? "OLD" : "NEW";
      const id = table === "settings" ? "'settings'" : `${row}.id`;
      // The version gate's rows are not settings anyone edits (see GATE_SETTING_KEYS), nor is the
      // bookmark of how far the steps after approvals have looked (ADR 0105).
      const when = table === "settings" ? ` WHEN ${row}.key NOT IN (${[...GATE_SETTING_KEYS, STEPS_SEEN_KEY].map((key) => `'${key}'`).join(", ")})` : "";
      // A ticket's "session" slot carries its plan, so a removed ticket can still say which board it left.
      const session = ["messages", "turns", "spend", "judgements", "notifications", "annotations", "tasks", "agent_runs", "live_pages"].includes(table)
        ? `${row}.session_id`
        : table === "tickets"
          ? `${row}.task_id`
          : "NULL";
      ctx.db.exec(`CREATE TEMP TRIGGER event_${table}_${op} AFTER ${op} ON main.${table}${when}
        BEGIN INSERT INTO event_changes VALUES ('${table}', ${id}, '${op}', ${session}); END`);
    }
  }
  // A spend row is only ever updated by a re-price, which rewrites many rows at once: one change, not one per row.
  ctx.db.exec(`CREATE TEMP TRIGGER event_spend_UPDATE AFTER UPDATE ON main.spend
    BEGIN INSERT INTO event_changes VALUES ('spend_repriced', 'spend', 'UPDATE', NULL); END`);
  ctx.db.exec(`CREATE TEMP TRIGGER event_settings_rev AFTER UPDATE ON main.request_meta
    WHEN OLD.settings_rev != NEW.settings_rev
    BEGIN INSERT INTO event_changes VALUES ('settings', 'settings', 'UPDATE', NULL); END`);
  ctx.db.exec(`CREATE TEMP TRIGGER event_notification_policy AFTER UPDATE ON main.notification_policy
    BEGIN INSERT INTO event_changes VALUES ('notification_policy', 'notification_policy', 'UPDATE', NULL); END`);
  for (const op of ["INSERT", "UPDATE", "DELETE"]) {
    const row = op === "DELETE" ? "OLD" : "NEW";
    ctx.db.exec(`CREATE TEMP TRIGGER event_pending_keys_${op} AFTER ${op} ON main.pending_keys
      BEGIN INSERT INTO event_changes VALUES ('pending_keys', ${row}.name, '${op}', NULL); END`);
  }
  for (const table of ["session_participants", "session_read_cursors", "attachments", "reactions"]) {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      const row = op === "DELETE" ? "OLD" : "NEW";
      const entity = table === "session_participants" || table === "session_read_cursors" ? "sessions" : "messages";
      const id = table === "session_participants" || table === "session_read_cursors" ? `${row}.session_id` : `${row}.message_id`;
      ctx.db.exec(`CREATE TEMP TRIGGER event_${table}_${op} AFTER ${op} ON main.${table}
        BEGIN INSERT INTO event_changes VALUES ('${entity}', ${id}, 'UPDATE', NULL); END`);
    }
  }
  // Acceptance checks have no event of their own: a change to either table is a change to the
  // plan that holds it, so `TaskDetail.checks` carries it through the plan's own `task.upsert`.
  for (const table of ["acceptance_checks", "acceptance_check_runs"]) {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      const row = op === "DELETE" ? "OLD" : "NEW";
      ctx.db.exec(`CREATE TEMP TRIGGER event_${table}_${op} AFTER ${op} ON main.${table}
        BEGIN INSERT INTO event_changes VALUES ('tasks', ${row}.task_id, 'UPDATE', ${row}.task_id); END`);
    }
  }
  // The requirements ledger has no event of its own either (ADR 0040 P3): an entry changing is a
  // change to the boards that show it — the plan it was said in, the plan or ticket it holds for,
  // and for one of a whole conversation, that conversation's open plans — carried by `task.upsert`
  // in `TaskDetail.requirements`. A standing entry reaches the others when they are next read.
  for (const op of ["INSERT", "UPDATE"]) {
    ctx.db.exec(`CREATE TEMP TRIGGER event_requirements_${op} AFTER ${op} ON main.requirements
      BEGIN
        INSERT INTO event_changes SELECT 'tasks', id, 'UPDATE', id FROM main.tasks
        WHERE id = NEW.origin_task_id
          OR (NEW.scope = 'plan' AND id = NEW.scope_id)
          OR (NEW.scope = 'ticket' AND id = (SELECT task_id FROM main.tickets WHERE tickets.id = NEW.scope_id))
          OR (NEW.scope = 'project' AND session_id = NEW.scope_id AND closed_at IS NULL);
      END`);
  }
  for (const op of ["INSERT", "DELETE"]) {
    const row = op === "DELETE" ? "OLD" : "NEW";
    ctx.db.exec(`CREATE TEMP TRIGGER event_requirement_exclusions_${op} AFTER ${op} ON main.requirement_exclusions
      BEGIN INSERT INTO event_changes VALUES ('tasks', ${row}.task_id, 'UPDATE', ${row}.task_id); END`);
  }
  // A retrospective has no event of its own either (ADR 0062): it is shown on its plan's board, so
  // one starting, ending or having a change taken back is a change to that plan.
  for (const op of ["INSERT", "UPDATE"]) {
    ctx.db.exec(`CREATE TEMP TRIGGER event_retrospectives_${op} AFTER ${op} ON main.retrospectives
      WHEN NEW.state <> 'skipped'
      BEGIN INSERT INTO event_changes VALUES ('tasks', NEW.task_id, 'UPDATE', NEW.task_id); END`);
  }
  // A use of one of the app's own calls (ADR 0083) is written once and never changed; pruning old
  // rows is no news to anyone, so only an insert is a change.
  ctx.db.exec(`CREATE TEMP TRIGGER event_call_runs_INSERT AFTER INSERT ON main.call_runs
    BEGIN INSERT INTO event_changes VALUES ('call_runs', NEW.id, 'INSERT', NEW.session_id); END`);
  // An engine (ADR 0085) changed, made or removed: one change to it, whatever the revision was.
  for (const op of ["INSERT", "UPDATE"]) {
    ctx.db.exec(`CREATE TEMP TRIGGER event_playbooks_${op} AFTER ${op} ON main.playbooks
      BEGIN INSERT INTO event_changes VALUES ('playbooks', NEW.id, '${op}', NULL); END`);
  }
  // Your interface profile (ADR 0106): any change to it or its history is one change to the whole.
  for (const table of ["interface_profile", "interface_revisions"]) {
    for (const op of ["INSERT", "UPDATE"]) {
      ctx.db.exec(`CREATE TEMP TRIGGER event_${table}_${op} AFTER ${op} ON main.${table}
        BEGIN INSERT INTO event_changes VALUES ('interface', 'interface', '${op}', NULL); END`);
    }
  }
  // Built-in prompts (ADR 0064) have no id column: an edit, a merge, a reset or a conflict marked is
  // one change to that prompt in that language.
  for (const table of ["prompt_overrides", "prompt_revisions"]) {
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      const row = op === "DELETE" ? "OLD" : "NEW";
      ctx.db.exec(`CREATE TEMP TRIGGER event_${table}_${op} AFTER ${op} ON main.${table}
        BEGIN INSERT INTO event_changes VALUES ('prompts', ${row}.prompt_id || ':' || ${row}.locale, '${op}', NULL); END`);
    }
  }
  // Handoffs and their event waits change independently of the thread's ordinary transcript.
  for (const op of ["INSERT", "UPDATE"]) {
    ctx.db.exec(`CREATE TEMP TRIGGER event_delegations_${op} AFTER ${op} ON main.delegations
      BEGIN
        INSERT INTO event_changes VALUES ('delegation', NEW.id, '${op}', NEW.thread_session_id);
        INSERT INTO event_changes VALUES ('tasks', NEW.task_id, 'UPDATE', NULL);
        INSERT INTO event_changes VALUES ('sessions', NEW.thread_session_id, 'UPDATE', NEW.thread_session_id);
      END`);
    ctx.db.exec(`CREATE TEMP TRIGGER event_delegation_wait_${op} AFTER ${op} ON main.check_backs
      WHEN NEW.kind = 'delegation_wait'
      BEGIN INSERT INTO event_changes SELECT 'delegation', id, 'UPDATE', thread_session_id FROM main.delegations
        WHERE id = json_extract(NEW.wait_spec, '$.ref'); END`);
    ctx.db.exec(`CREATE TEMP TRIGGER event_delegation_inbox_${op} AFTER ${op} ON main.inbox_items
      WHEN NEW.source IN ('delegation', 'delegation_reply')
      BEGIN INSERT INTO event_changes SELECT 'delegation', id, 'UPDATE', thread_session_id FROM main.delegations
        WHERE request_inbox_seq = NEW.seq OR result_inbox_seq = NEW.seq; END`);
  }
  // Confirmation eligibility changes independently of the flag: a departed/archived/deleted Bot
  // must disappear from every client's cached confirmation, without a noisy reload per message.
  ctx.db.exec(`CREATE TEMP TRIGGER event_group_lead_participant_UPDATE AFTER UPDATE ON main.session_participants
    WHEN OLD.is_lead <> NEW.is_lead OR (OLD.is_lead = 1 AND OLD.left_at IS NOT NEW.left_at)
    BEGIN INSERT INTO event_changes VALUES ('group_lead', NEW.session_id, 'UPDATE', NEW.session_id); END`);
  ctx.db.exec(`CREATE TEMP TRIGGER event_group_lead_participant_DELETE AFTER DELETE ON main.session_participants
    WHEN OLD.is_lead = 1
    BEGIN INSERT INTO event_changes VALUES ('group_lead', OLD.session_id, 'UPDATE', OLD.session_id); END`);
  ctx.db.exec(`CREATE TEMP TRIGGER event_group_lead_bot_UPDATE AFTER UPDATE ON main.bots
    WHEN OLD.deleted_at IS NOT NEW.deleted_at OR OLD.archived_at IS NOT NEW.archived_at
    BEGIN INSERT INTO event_changes SELECT 'group_lead', session_id, 'UPDATE', session_id
      FROM main.session_participants WHERE member = NEW.id AND is_lead = 1; END`);
  ctx.db.exec(`CREATE TEMP TRIGGER event_group_lead_INSERT AFTER INSERT ON main.work_events
    WHEN NEW.kind = 'group_lead.confirmed' AND NEW.session_id IS NOT NULL
    BEGIN INSERT INTO event_changes VALUES ('group_lead', NEW.session_id, 'UPDATE', NEW.session_id); END`);
  // Corrections are projected at commit from the authoritative message, including remote catch-up.
  ctx.db.exec(`CREATE TEMP TRIGGER event_work_attribution_INSERT AFTER INSERT ON main.work_events
    WHEN NEW.kind = 'attribution.changed'
    BEGIN
      INSERT INTO event_changes VALUES ('attribution', json_extract(NEW.payload, '$.message'), 'UPDATE', NEW.session_id);
      INSERT INTO event_changes SELECT 'tasks', json_extract(value, '$.taskId'), 'UPDATE', NULL
        FROM json_each(NEW.payload, '$.before') WHERE json_extract(value, '$.taskId') IS NOT NULL;
      INSERT INTO event_changes SELECT 'tasks', json_extract(value, '$.taskId'), 'UPDATE', NULL
        FROM json_each(NEW.payload, '$.after') WHERE json_extract(value, '$.taskId') IS NOT NULL;
    END`);
  // Nor has the inbox (ADR 0040 P4a): where a line of yours stands in a working Bot's inbox is part
  // of the line (`Message.delivery`), so each change to it is a `message.upsert` of that line.
  for (const op of ["INSERT", "UPDATE"]) {
    ctx.db.exec(`CREATE TEMP TRIGGER event_inbox_items_${op} AFTER ${op} ON main.inbox_items
      WHEN NEW.message_id IS NOT NULL AND NEW.source IN ('user', 'annotation')
      BEGIN INSERT INTO event_changes VALUES ('messages', NEW.message_id, 'UPDATE', NULL); END`);
  }
}

export function committedEvents(ctx: StoreContext): ClientEvent[] {
  const changes = ctx.db.query<Change, []>("SELECT * FROM event_changes ORDER BY rowid").all();
  ctx.db.run("DELETE FROM event_changes");
  if (!changes.length) return [];
  const occurred_at = new Date().toISOString();
  const out: ClientEvent[] = [];
  const unique = new Map<string, Change>();
  for (const change of changes) {
    unique.set(`${change.entity}:${change.id}`, change);
    if (change.entity === "pending_keys") {
      const match = /^(endpoint-api-key|mcp-auth):(.+)$/.exec(change.id);
      if (match) {
        const entity = match[1] === "endpoint-api-key" ? "providers" : "mcp_servers";
        if (ctx.db.query(`SELECT 1 FROM ${entity} WHERE id = ?`).get(match[2]!)) {
          unique.set(`${entity}:${match[2]}`, { ...change, entity, id: match[2]! });
        }
      }
      // `mail-auth:` / `mail-smime:` keys emit `credential_operations.changed` and are published via mail supervisor events.
    }
  }
  if (changes.some((change) => change.entity === "pending_keys")) {
    out.push({ event: "credential_operations.changed", occurred_at, items: listCredentialOperations(ctx) });
  }
  const cleared = new Set(changes.filter((c) => c.entity === "messages" && c.op === "DELETE").map((c) => c.session_id!));
  for (const id of cleared) out.push({ event: "session.cleared", occurred_at, id });
  // Only compute session summaries for conversations actually touched by this commit.
  const neededSessionIds = new Set<string>();
  const msgSessionIds = new Set<string>();
  const notifSessionIds = new Set<string>();
  const changedBotsSet = new Set<string>();
  for (const change of changes) {
    if (change.entity === "sessions" || change.entity === "group_lead") neededSessionIds.add(change.id);
    else if (change.entity === "notifications" && change.session_id) {
      neededSessionIds.add(change.session_id);
      notifSessionIds.add(change.session_id);
    } else if (change.entity === "messages" && change.session_id) {
      neededSessionIds.add(change.session_id);
      msgSessionIds.add(change.session_id);
    } else if (change.entity === "bots") {
      changedBotsSet.add(change.id);
    }
  }
  const deletedBotSessionIds: string[] = [];
  if (changedBotsSet.size > 0) {
    const changedBots = [...changedBotsSet];
    const marks = changedBots.map(() => "?").join(", ");
    const rows = ctx.db
      .query<{ session_id: string }, string[]>(
        `SELECT DISTINCT p.session_id FROM session_participants p JOIN bots b ON b.id = p.member
         WHERE b.deleted_at IS NOT NULL AND b.id IN (${marks})`,
      )
      .all(...changedBots);
    for (const row of rows) {
      deletedBotSessionIds.push(row.session_id);
      neededSessionIds.add(row.session_id);
    }
  }
  const sessions = neededSessionIds.size > 0 ? listSessionsByIds(ctx, neededSessionIds) : [];
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  // What waits on you in a conversation is on its row (`waiting_on_you`): a card put up, answered
  // or let go of changes the row too.
  for (const id of notifSessionIds) {
    if (!unique.has(`sessions:${id}`) && sessionById.has(id)) {
      unique.set(`sessions:${id}`, { entity: "sessions", id, op: "UPDATE", session_id: null });
    }
  }
  // One look at each annotated file per pass, however many of its annotations changed.
  let probe: FileProbe | undefined;
  for (const { entity, id, session_id } of unique.values()) {
    switch (entity) {
      case "settings": break;
      case "playbooks":
        out.push({ event: "playbook.changed", occurred_at, id, default_id: defaultPlaybookId(ctx) });
        break;
      case "interface":
        out.push({ event: "interface.changed", occurred_at, ...interfaceState(ctx) });
        break;
      case "prompts": {
        const at = id.lastIndexOf(":");
        out.push({ event: "prompt.changed", occurred_at, id: id.slice(0, at), locale: id.slice(at + 1) as Locale });
        break;
      }
      case "bots": {
        const row = ctx.db.query<BotRow, [string]>("SELECT * FROM bots WHERE id = ?").get(id);
        if (row) out.push({ event: "bot.upsert", occurred_at, ...toBot(row), deleted_at: row.deleted_at });
        break;
      }
      case "sessions": {
        const row = sessionById.get(id);
        out.push(row ? { event: "session.upsert", occurred_at, ...row } : { event: "session.removed", occurred_at, id });
        break;
      }
      case "delegation": {
        const delegation = getDelegationView(ctx, id);
        if (delegation) out.push({ event: "delegation.changed", occurred_at, ...delegation });
        break;
      }
      case "group_lead": {
        const session = sessionById.get(id);
        if (session && session.kind === "group") {
          out.push({ event: "group_lead.changed", occurred_at, ...groupLeadState(ctx, id) });
        }
        break;
      }
      case "attribution": {
        if (ctx.db.query("SELECT id FROM messages WHERE id = ?").get(id) && !isBotOnlyLine(ctx, id)) {
          const message = getMessage(ctx, id);
          out.push({ event: "attribution.changed", occurred_at, message_id: id, session_id: message.session_id,
            filing_state: message.filing_state ?? "none", filings: message.filings ?? [] });
        }
        break;
      }
      case "messages": {
        if (ctx.db.query("SELECT id FROM messages WHERE id = ?").get(id) && !isBotOnlyLine(ctx, id)) {
          const inserted = changes.some((change) => change.entity === "messages" && change.id === id && change.op === "INSERT");
          out.push({ event: inserted ? "message.created" : "message.upsert", occurred_at, ...getMessage(ctx, id) });
        }
        break;
      }
      case "turns": {
        if (ctx.db.query("SELECT id FROM turns WHERE id = ?").get(id)) out.push({ event: "turn.upsert", occurred_at, ...getTurn(ctx, id) });
        break;
      }
      // A project session's run (ADR 0095).
      case "agent_runs": {
        if (ctx.db.query("SELECT id FROM agent_runs WHERE id = ?").get(id)) out.push({ event: "agent_run.upsert", occurred_at, ...getAgentRun(ctx, id) });
        break;
      }
      case "live_pages": {
        const row = getLivePage(ctx, id);
        out.push(row ? { event: "live_page.upsert", occurred_at, ...row } : { event: "live_page.removed", occurred_at, id, session_id });
        break;
      }
      case "approvals": {
        const raw = ctx.db.query<ApprovalRow, [string]>("SELECT * FROM approvals WHERE id = ?").get(id);
        out.push(raw ? { event: "approval.upsert", occurred_at, ...toApproval(raw) } : { event: "approval.removed", occurred_at, id });
        break;
      }
      case "providers": {
        const row = providersCached(ctx).find((r) => r.id === id);
        out.push(row ? { event: "provider.upsert", occurred_at, ...row } : { event: "provider.removed", occurred_at, id });
        break;
      }
      case "mcp_servers": {
        const row = findMcpServer(ctx, id);
        out.push(row ? { event: "mcp.upsert", occurred_at, ...row } : { event: "mcp.removed", occurred_at, id });
        break;
      }
      case "skills": {
        const row = findSkill(ctx, id);
        out.push(row ? { event: "skill.upsert", occurred_at, ...skillSummary(skillWithLearning(ctx, row)) } : { event: "skill.removed", occurred_at, id });
        break;
      }
      case "memories": {
        const row = findMemory(ctx, id);
        out.push(row ? { event: "memory.upsert", occurred_at, ...memoryWithLearning(ctx, row) } : { event: "memory.removed", occurred_at, id });
        break;
      }
      case "routines": {
        const raw = ctx.db.query<RoutineRow, [string]>("SELECT * FROM routines WHERE id = ?").get(id);
        out.push(raw ? { event: "routine.upsert", occurred_at, ...toRoutine(raw) } : { event: "routine.removed", occurred_at, id });
        break;
      }
      case "spend": {
        const row = ctx.db.query<Spend, [string]>("SELECT * FROM spend WHERE id = ?").get(id);
        out.push(row ? { event: "spend.created", occurred_at, ...row } : { event: "spend.removed", occurred_at, id });
        break;
      }
      case "spend_repriced": {
        out.push({ event: "spend.repriced", occurred_at });
        break;
      }
      case "call_runs": {
        const run = getCallRun(ctx, id);
        if (run) {
          out.push({ event: "call_run.created", occurred_at, id: run.id, role: run.role, session_id: run.session_id,
            message_id: run.message_id, turn_id: run.turn_id, task_id: run.task_id });
        }
        break;
      }
      case "judgements": {
        const row = ctx.db.query<Judgement, [string]>("SELECT * FROM judgements WHERE id = ?").get(id);
        if (row) out.push({ event: "judgement.created", occurred_at, ...row });
        break;
      }
      case "annotations": {
        out.push(hasAnnotation(ctx, id) ? { event: "annotation.upsert", occurred_at, ...getAnnotation(ctx, id, (probe ??= new FileProbe(ctx))) } : { event: "annotation.removed", occurred_at, id });
        break;
      }
      case "notifications": {
        const item = getNotification(ctx, id);
        out.push(
          item
            ? { event: "notification.upsert", occurred_at, ...item }
            : { event: "notification.removed", occurred_at, id },
        );
        break;
      }
      case "tasks": {
        if (ctx.db.query("SELECT id FROM tasks WHERE id = ?").get(id)) {
          out.push({ event: "task.upsert", occurred_at, ...taskDetail(ctx, id, (path) => citedPathExists(ctx, path)) });
        } else {
          out.push({ event: "task.removed", occurred_at, id });
        }
        break;
      }
      case "holds": {
        // Never deleted, so a change is always one to publish.
        if (ctx.db.query("SELECT 1 FROM holds WHERE id = ?").get(id)) out.push({ event: "hold.upsert", occurred_at, ...getHold(ctx, id) });
        break;
      }
      case "tickets": {
        const row = ctx.db.query<TicketRow, [string]>("SELECT * FROM tickets WHERE id = ?").get(id);
        const change = unique.get(`tickets:${id}`);
        out.push(
          row
            ? { event: "ticket.upsert", occurred_at, ...toTicket(row) }
            : { event: "ticket.removed", occurred_at, id, task_id: change?.session_id ?? "" },
        );
        break;
      }
    }
  }
  // Archiving, restoring or deleting a Bot puts away or brings back what waits in its direct.
  if (changes.some((change) => change.entity === "notifications" || change.entity === "bots")) {
    out.push({ event: "notification.summary", occurred_at, summary: getNotificationSummary(ctx) });
  }
  if (changes.some((change) => change.entity === "notification_policy")) {
    out.push({ event: "notification_policy.changed", occurred_at, ...getNotificationPolicy(ctx) });
  }
  // Provider rows also determine default-model fields and wizard completion.
  if (changes.some((change) => change.entity === "settings" || change.entity === "providers")) {
    out.push({ event: "settings.changed", occurred_at, ...settingsCached(ctx) });
  }
  // Deleting a Bot hides its directs, its Bot↔Bot ones too, even though the session rows remain
  // (`listSessions`). Nothing else a Bot's row says hides a session, so only the sessions of a Bot
  // deleted in this change go: naming every hidden one sent the directs of each Bot ever deleted,
  // 151 on a long-used Mac, with every pick of a model.
  for (const id of deletedBotSessionIds) {
    if (!sessionById.has(id)) out.push({ event: "session.removed", occurred_at, id });
  }
  // A message insert may share its timestamp with the previous write, so touchSession can be a no-op.
  for (const session of sessions) {
    if (msgSessionIds.has(session.id) && !unique.has(`sessions:${session.id}`)) {
      out.push({ event: "session.upsert", occurred_at, ...session });
    }
  }
  return out;
}
