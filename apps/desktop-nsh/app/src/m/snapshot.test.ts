import "../platform/install";
import { expect, test } from "nsh/test";
import { aHold } from "./test-fixtures.ts";
import { applyEvent, emptySnapshot, fromRuntimeSnapshot, messageById, messagesForSession } from "./snapshot.ts";

test("settings.changed replaces the GET-shaped settings, never a key", () => {
  const next = applyEvent(emptySnapshot(), {
    event: "settings.changed",
    occurred_at: "t",
    workspace_path: "/tmp/ws",
    endpoint_base_url: "https://api.example/v1",
    endpoint_key_set: true,
    endpoint_models: ["grok-4.5"],
    endpoint_model_catalog: [
      {
        name: "grok-4.5",
        price: null,
        thinking_levels: ["none", "low", "medium", "high"],
        strengths: [],
      },
    ],
    endpoint_default_model: "grok-4.5",
    default_provider_id: "p1",
    launch_at_login: true,
    locale: "en",
    theme: "dark",
    wizard_complete: true,
  });
  expect(next.settings.locale).toBe("en");
  expect(next.settings.theme).toBe("dark");
  expect(next.settings.endpoint_key_set).toBe(true);
  expect(JSON.stringify(next)).not.toContain("sk-");
});

test("bot.upsert with deleted_at drops the roster row", () => {
  const withBot = applyEvent(emptySnapshot(), {
    event: "bot.upsert",
    occurred_at: "t",
    id: "b1",
    name: "Writer",
    duties: "",
    boundaries: "",
    model: null,
    provider_id: null,
    archived_at: null,
    created_at: "t",
    updated_at: "t",
    deleted_at: null,
  });
  expect(withBot.bots).toHaveLength(1);
  const gone = applyEvent(withBot, {
    event: "bot.upsert",
    occurred_at: "t2",
    id: "b1",
    name: "Writer",
    duties: "",
    boundaries: "",
    model: null,
    provider_id: null,
    archived_at: null,
    created_at: "t",
    updated_at: "t2",
    deleted_at: "t2",
  });
  expect(gone.bots).toHaveLength(0);
});

test("session.upsert keeps last_read_at and unread_count unless the event carries them", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "group",
    name: "Brief",
    last_read_at: "t0",
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
    unread_count: 2,
  });
  const renamed = applyEvent(first, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "s1",
    kind: "group",
    name: "Brief 2",
    created_at: "t",
    updated_at: "t2",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  expect(renamed.sessions[0]?.last_read_at).toBe("t0");
  expect(renamed.sessions[0]?.unread_count).toBe(2);
});

test("session.upsert keeps waiting_on_you unless the event carries it", () => {
  const row = {
    event: "session.upsert" as const,
    occurred_at: "t",
    id: "s1",
    kind: "direct" as const,
    name: null,
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  };
  const waiting = applyEvent(emptySnapshot(), { ...row, waiting_on_you: "approval" });
  expect(waiting.sessions[0]?.waiting_on_you).toBe("approval");
  const older = applyEvent(waiting, { ...row, updated_at: "t2" });
  expect(older.sessions[0]?.waiting_on_you).toBe("approval");
  const answered = applyEvent(older, { ...row, updated_at: "t3", waiting_on_you: null });
  expect(answered.sessions[0]?.waiting_on_you).toBeNull();
});

test("session.upsert keeps notification_preference unless the event carries it", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "direct",
    name: null,
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
    notification_preference: { muted: true, revision: 2 },
  });
  const renamed = applyEvent(first, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "s1",
    kind: "direct",
    name: null,
    created_at: "t",
    updated_at: "t2",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  expect(renamed.sessions[0]?.notification_preference).toEqual({ muted: true, revision: 2 });
  const unmuted = applyEvent(renamed, {
    event: "session.upsert",
    occurred_at: "t3",
    id: "s1",
    kind: "direct",
    name: null,
    created_at: "t",
    updated_at: "t3",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
    notification_preference: { muted: false, revision: 3 },
  });
  expect(unmuted.sessions[0]?.notification_preference).toEqual({ muted: false, revision: 3 });
});

test("session.upsert preserves or updates archived_at", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "group",
    name: "Brief",
    archived_at: "t_arch",
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  expect(first.sessions[0]?.archived_at).toBe("t_arch");

  const restored = applyEvent(first, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "s1",
    kind: "group",
    name: "Brief",
    archived_at: null,
    created_at: "t",
    updated_at: "t2",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  expect(restored.sessions[0]?.archived_at).toBeNull();
});

test("session.upsert replaces by id", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "group",
    name: "Brief",
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  const renamed = applyEvent(first, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "s1",
    kind: "group",
    name: "Brief 2",
    created_at: "t",
    updated_at: "t2",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  expect(renamed.sessions).toHaveLength(1);
  expect(renamed.sessions[0]?.name).toBe("Brief 2");
});

test("session.upsert keeps an existing session in place instead of moving it to the end", () => {
  const participant = { member: "user", joined_at: "t", left_at: null };
  let snapshot = emptySnapshot();
  for (const id of ["s1", "s2", "s3"]) {
    snapshot = applyEvent(snapshot, {
      event: "session.upsert",
      occurred_at: "t",
      id,
      kind: "direct",
      name: null,
      created_at: "t",
      updated_at: "t",
      participants: [participant, { member: id, joined_at: "t", left_at: null }],
    });
  }
  const markedRead = applyEvent(snapshot, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "s1",
    kind: "direct",
    name: null,
    last_read_at: "t2",
    created_at: "t",
    updated_at: "t",
    participants: [participant, { member: "s1", joined_at: "t", left_at: null }],
    unread_count: 0,
  });
  expect(markedRead.sessions.map((session) => session.id)).toEqual(["s1", "s2", "s3"]);
  expect(markedRead.sessions[0]?.last_read_at).toBe("t2");
});

test("session.removed drops the session and related messages/turns", () => {
  let s = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "group",
    name: "Work",
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t",
    id: "m1",
    session_id: "s1",
    turn_id: null,
    parent_id: null,
    kind: "user",
    author: "user",
    body: "hi",
    source_turn_id: null,
    created_at: "t",
  });
  expect(s.sessions).toHaveLength(1);
  expect(s.messages).toHaveLength(1);

  const removed = applyEvent(s, {
    event: "session.removed",
    occurred_at: "t2",
    id: "s1",
  });
  expect(removed.sessions).toHaveLength(0);
  expect(removed.messages).toHaveLength(0);
});

test("session.removed for a session the snapshot never held hands back every key as it was", () => {
  const run = { id: "run-1", session_id: "s1" };
  const base = applyEvent(
    { ...emptySnapshot(), agentRuns: { s1: run } } as unknown as ReturnType<typeof emptySnapshot>,
    {
      event: "session.upsert",
      occurred_at: "t",
      id: "s1",
      kind: "group",
      name: "Work",
      created_at: "t",
      updated_at: "t",
      participants: [{ member: "user", joined_at: "t", left_at: null }],
    },
  );
  // A Bot's change names every hidden session at once; none of them is here.
  const after = applyEvent(base, { event: "session.removed", occurred_at: "t2", id: "hidden-direct" });
  for (const key of Object.keys(base) as (keyof typeof base)[]) expect(after[key]).toBe(base[key]);
  // The one it holds still goes, with its run.
  const removed = applyEvent(base, { event: "session.removed", occurred_at: "t2", id: "s1" });
  expect(removed.sessions).toHaveLength(0);
  expect(removed.agentRuns).toEqual({});
  expect(removed.messages).toBe(base.messages);
});

test("session.cleared clears messages and turns but keeps the session", () => {
  let s = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "group",
    name: "Work",
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
  });
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t",
    id: "m1",
    session_id: "s1",
    turn_id: null,
    parent_id: null,
    kind: "user",
    author: "user",
    body: "hi",
    source_turn_id: null,
    created_at: "t",
  });
  expect(s.messages).toHaveLength(1);

  const cleared = applyEvent(s, {
    event: "session.cleared",
    occurred_at: "t2",
    id: "s1",
  });
  expect(cleared.sessions).toHaveLength(1);
  expect(cleared.sessions[0]?.last_message).toBeNull();
  expect(cleared.sessions[0]?.unread_count).toBe(0);
  expect(cleared.messages).toHaveLength(0);
});

test("message.created from a bot increments unread_count", () => {
  let s = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "direct",
    name: null,
    last_read_at: "t0",
    created_at: "t",
    updated_at: "t",
    participants: [
      { member: "user", joined_at: "t", left_at: null },
      { member: "writer", joined_at: "t", left_at: null },
    ],
    unread_count: 0,
  });
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t1",
    id: "m1",
    session_id: "s1",
    turn_id: null,
    parent_id: null,
    kind: "bot",
    author: "writer",
    body: "done",
    source_turn_id: null,
    created_at: "t1",
    attachments: [],
    reactions: [],
  });
  expect(s.sessions[0]?.unread_count).toBe(1);
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t2",
    id: "m2",
    session_id: "s1",
    turn_id: null,
    parent_id: null,
    kind: "user",
    author: "user",
    body: "ok",
    source_turn_id: null,
    created_at: "t2",
    attachments: [],
    reactions: [],
  });
  expect(s.sessions[0]?.unread_count).toBe(1);
});

test("message.created profile_change is ignored", () => {
  let s = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "s1",
    kind: "direct",
    name: null,
    last_read_at: "t0",
    created_at: "t",
    updated_at: "t",
    participants: [
      { member: "user", joined_at: "t", left_at: null },
      { member: "writer", joined_at: "t", left_at: null },
    ],
    unread_count: 0,
  });
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t1",
    id: "p1",
    session_id: "s1",
    turn_id: null,
    parent_id: null,
    kind: "profile_change",
    author: "writer",
    body: "Writer\n\nwrite\n\nstay",
    source_turn_id: null,
    created_at: "t1",
    attachments: [],
    reactions: [],
  });
  expect(s.messages).toHaveLength(0);
  expect(s.sessions[0]?.unread_count).toBe(0);
  expect(s.sessions[0]?.last_message ?? null).toBeNull();
});

test("turn.token appends a delta onto that turn and never inserts a message", () => {
  const running = applyEvent(emptySnapshot(), {
    event: "turn.upsert",
    occurred_at: "t",
    id: "turn-1",
    session_id: "s1",
    bot_id: "writer",
    status: "running",
    trigger_message_id: "m1",
    last_activity_at: "t",
    created_at: "t",
    updated_at: "t",
    partial_text: "",
  });
  const hello = applyEvent(running, {
    event: "turn.token",
    occurred_at: "t1",
    turn_id: "turn-1",
    session_id: "s1",
    text: "hel",
  });
  const lo = applyEvent(hello, {
    event: "turn.token",
    occurred_at: "t2",
    turn_id: "turn-1",
    session_id: "s1",
    text: "lo",
  });
  expect(lo.turns[0]?.partial_text).toBe("hello");
  expect(lo.messages).toHaveLength(0);
});

test("ending a turn voids its pending approval across the transcript and session status", () => {
  for (const status of ["stopped", "redirected", "interrupted"] as const) {
    let snapshot = applyEvent(emptySnapshot(), {
      event: "approval.upsert", occurred_at: "t", id: "approval-1", turn_id: "turn-1",
      message_id: "m1", status: "pending", kind_key: "outside-write", summary: "Write",
      target: "/tmp/file", created_at: "t", resolved_at: null, requires_api_key: false,
    });
    snapshot = applyEvent(snapshot, {
      event: "approval.upsert", occurred_at: "t", id: "approval-2", turn_id: "turn-2",
      message_id: "m2", status: "pending", kind_key: "outside-write", summary: "Other write",
      target: "/tmp/other", created_at: "t", resolved_at: null, requires_api_key: false,
    });
    const next = applyEvent(snapshot, {
      event: "turn.upsert", occurred_at: "t2", id: "turn-1", session_id: "s1", bot_id: "writer",
      status, trigger_message_id: "trigger", last_activity_at: "t", created_at: "t", updated_at: "t2",
      partial_text: null,
    });
    expect(next.approvals[0]?.status).toBe("voided");
    expect(next.approvals[0]?.resolved_at).toBe("t2");
    expect(next.approvals[1]?.status).toBe("pending");
    expect(snapshot.approvals[0]?.status).toBe("pending");
  }
});

test("continuing from an interrupt stamps source_turn_id on the 中断 note", () => {
  let snapshot = applyEvent(emptySnapshot(), {
    event: "message.created",
    occurred_at: "t",
    id: "cut-1",
    session_id: "s1",
    turn_id: "turn-cut",
    parent_id: null,
    kind: "system",
    author: "writer",
    body: "中断",
    source_turn_id: null,
    created_at: "t",
    attachments: [],
    reactions: [],
  });
  snapshot = applyEvent(snapshot, {
    event: "turn.upsert",
    occurred_at: "t2",
    id: "turn-next",
    session_id: "s1",
    bot_id: "writer",
    status: "running",
    trigger_message_id: "cut-1",
    last_activity_at: "t2",
    created_at: "t2",
    updated_at: "t2",
    partial_text: null,
  });
  expect(snapshot.messages[0]?.source_turn_id).toBe("turn-next");
});

test("turn.token for an unknown turn is ignored", () => {
  const next = applyEvent(emptySnapshot(), {
    event: "turn.token",
    occurred_at: "t",
    turn_id: "missing",
    session_id: "s1",
    text: "nope",
  });
  expect(next.turns).toHaveLength(0);
  expect(next.messages).toHaveLength(0);
});

test("turn.upsert with accumulated partial_text replaces, completed clears it", () => {
  const running = applyEvent(emptySnapshot(), {
    event: "turn.upsert",
    occurred_at: "t",
    id: "turn-1",
    session_id: "s1",
    bot_id: "writer",
    status: "running",
    trigger_message_id: "m1",
    last_activity_at: "t",
    created_at: "t",
    updated_at: "t",
    partial_text: "hel",
  });
  const late = applyEvent(running, {
    event: "turn.upsert",
    occurred_at: "t2",
    id: "turn-1",
    session_id: "s1",
    bot_id: "writer",
    status: "running",
    trigger_message_id: "m1",
    last_activity_at: "t2",
    created_at: "t",
    updated_at: "t2",
    partial_text: "hello from writer",
  });
  expect(late.turns).toHaveLength(1);
  expect(late.turns[0]?.partial_text).toBe("hello from writer");
  const done = applyEvent(late, {
    event: "turn.upsert",
    occurred_at: "t3",
    id: "turn-1",
    session_id: "s1",
    bot_id: "writer",
    status: "completed",
    trigger_message_id: "m1",
    last_activity_at: "t3",
    created_at: "t",
    updated_at: "t3",
    partial_text: null,
  });
  expect(done.turns[0]?.status).toBe("completed");
  expect(done.turns[0]?.partial_text).toBeNull();
  expect(done.messages).toHaveLength(0);
});

test("mcp.upsert replaces by id; mcp.removed drops the row", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "mcp.upsert",
    occurred_at: "t",
    id: "m1",
    name: "probe",
    transport: "stdio",
    command: "bun",
    args: ["run", "fix.ts"],
    url: null,
    headers: [],
    auth_set: false,
    enabled: true,
    instructions: null,
    usage_note: null,
    tool_catalog: [],
    created_at: "t",
    updated_at: "t",
  });
  expect(first.mcpServers).toHaveLength(1);
  const renamed = applyEvent(first, {
    event: "mcp.upsert",
    occurred_at: "t2",
    id: "m1",
    name: "time",
    transport: "stdio",
    command: "bun",
    args: ["run", "fix.ts"],
    url: null,
    headers: [],
    auth_set: false,
    enabled: false,
    instructions: null,
    usage_note: null,
    tool_catalog: [],
    created_at: "t",
    updated_at: "t2",
  });
  expect(renamed.mcpServers).toHaveLength(1);
  expect(renamed.mcpServers[0]?.name).toBe("time");
  expect(renamed.mcpServers[0]?.enabled).toBe(false);
  const gone = applyEvent(renamed, {
    event: "mcp.removed",
    occurred_at: "t3",
    id: "m1",
  });
  expect(gone.mcpServers).toHaveLength(0);
});

test("skill.upsert replaces by id; skill.removed drops the row", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "skill.upsert",
    occurred_at: "t",
    id: "s1",
    bot_id: "b1",
    name: "commits",
    description: "when committing",
    body: "use conventional commits",
    uses: [],
    enabled: true,
    created_at: "t",
    updated_at: "t",
  });
  expect(first.skills).toHaveLength(1);
  const renamed = applyEvent(first, {
    event: "skill.upsert",
    occurred_at: "t2",
    id: "s1",
    bot_id: "b1",
    name: "git-commits",
    description: "when committing",
    body: "use conventional commits",
    uses: ["github"],
    enabled: false,
    created_at: "t",
    updated_at: "t2",
  });
  expect(renamed.skills).toHaveLength(1);
  expect(renamed.skills[0]?.name).toBe("git-commits");
  expect(renamed.skills[0]?.enabled).toBe(false);
  const gone = applyEvent(renamed, {
    event: "skill.removed",
    occurred_at: "t3",
    id: "s1",
  });
  expect(gone.skills).toHaveLength(0);
});

test("provider.upsert replaces by id; provider.removed drops the row", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "provider.upsert",
    occurred_at: "t",
    id: "p1",
    name: "OpenAI",
    base_url: "https://api.openai.com/v1",
    key_set: true,
    models: ["gpt-4o"],
    model_catalog: [
      {
        name: "gpt-4o",
        price: null,
        thinking_levels: ["none", "low", "medium", "high"],
        strengths: [],
      },
    ],
    default_model: "gpt-4o",
    created_at: "t",
    updated_at: "t",
  });
  expect(first.providers).toHaveLength(1);
  const renamed = applyEvent(first, {
    event: "provider.upsert",
    occurred_at: "t2",
    id: "p1",
    name: "CPA",
    base_url: "https://api.openai.com/v1",
    key_set: true,
    models: ["gpt-4o"],
    model_catalog: [
      {
        name: "gpt-4o",
        price: null,
        thinking_levels: ["none", "low", "medium", "high"],
        strengths: [],
      },
    ],
    default_model: "gpt-4o",
    created_at: "t",
    updated_at: "t2",
  });
  expect(renamed.providers).toHaveLength(1);
  expect(renamed.providers[0]?.name).toBe("CPA");
  const gone = applyEvent(renamed, {
    event: "provider.removed",
    occurred_at: "t3",
    id: "p1",
  });
  expect(gone.providers).toHaveLength(0);
});

test("judgement.started lands in the snapshot; created and ended drop it", () => {
  const started = applyEvent(emptySnapshot(), {
    event: "judgement.started",
    occurred_at: "t",
    id: "pj1",
    session_id: "s1",
    message_id: "m1",
    bot_id: "writer",
    created_at: "t",
  });
  expect(started.pendingJudgements).toEqual([
    {
      id: "pj1",
      session_id: "s1",
      message_id: "m1",
      bot_id: "writer",
      created_at: "t",
    },
  ]);
  const created = applyEvent(started, {
    event: "judgement.created",
    occurred_at: "t2",
    id: "j1",
    session_id: "s1",
    message_id: "m1",
    bot_id: "writer",
    decision: "join",
    reason: "duties",
    error: null,
    created_at: "t2",
  });
  expect(created.pendingJudgements).toEqual([]);
  expect(created.judgements).toHaveLength(1);

  const again = applyEvent(emptySnapshot(), {
    event: "judgement.started",
    occurred_at: "t",
    id: "pj2",
    session_id: "s1",
    message_id: "m1",
    bot_id: "researcher",
    created_at: "t",
  });
  const ended = applyEvent(again, {
    event: "judgement.ended",
    occurred_at: "t3",
    id: "pj2",
    session_id: "s1",
    message_id: "m1",
    bot_id: "researcher",
  });
  expect(ended.pendingJudgements).toEqual([]);
});

test("approval.upsert replaces the row so a pending card can leave pending", () => {
  const pending = applyEvent(emptySnapshot(), {
    event: "approval.upsert",
    occurred_at: "t",
    id: "a1",
    turn_id: "turn-1",
    message_id: "appr-1",
    status: "pending",
    kind_key: "outside-write",
    summary: "outside-write /tmp/x",
    target: "/tmp/x",
    created_at: "t",
    resolved_at: null,
    requires_api_key: false,
  });
  expect(pending.approvals).toHaveLength(1);
  expect(pending.approvals[0]?.status).toBe("pending");
  const allowed = applyEvent(pending, {
    event: "approval.upsert",
    occurred_at: "t2",
    id: "a1",
    turn_id: "turn-1",
    message_id: "appr-1",
    status: "allowed_once",
    kind_key: "outside-write",
    summary: "outside-write /tmp/x",
    target: "/tmp/x",
    created_at: "t",
    resolved_at: "t2",
    requires_api_key: false,
  });
  expect(allowed.approvals).toHaveLength(1);
  expect(allowed.approvals[0]?.status).toBe("allowed_once");
});

/**
 * A direct's source is what its entry point in the transcript hangs on. An event that leaves the
 * fields out — an archive, a rename — must not quietly cost the session its source.
 */
test("session.upsert keeps where a direct came from unless the event carries it", () => {
  const first = applyEvent(emptySnapshot(), {
    event: "session.upsert",
    occurred_at: "t",
    id: "d1",
    kind: "direct",
    name: null,
    origin_session_id: "sess-1",
    origin_message_id: "msg-1",
    created_at: "t",
    updated_at: "t",
    participants: [
      { member: "bot-1", joined_at: "t", left_at: null },
      { member: "bot-2", joined_at: "t", left_at: null },
    ],
  });
  expect(first.sessions[0]?.origin_session_id).toBe("sess-1");

  const archived = applyEvent(first, {
    event: "session.upsert",
    occurred_at: "t2",
    id: "d1",
    kind: "direct",
    name: null,
    archived_at: "t2",
    created_at: "t",
    updated_at: "t2",
    participants: [
      { member: "bot-1", joined_at: "t", left_at: null },
      { member: "bot-2", joined_at: "t", left_at: null },
    ],
  });
  expect(archived.sessions[0]?.origin_session_id).toBe("sess-1");
  expect(archived.sessions[0]?.origin_message_id).toBe("msg-1");

  const cleared = applyEvent(archived, {
    event: "session.upsert",
    occurred_at: "t3",
    id: "d1",
    kind: "direct",
    name: null,
    origin_session_id: "sess-1",
    origin_message_id: null,
    created_at: "t",
    updated_at: "t3",
    participants: [
      { member: "bot-1", joined_at: "t", left_at: null },
      { member: "bot-2", joined_at: "t", left_at: null },
    ],
  });
  expect(cleared.sessions[0]?.origin_message_id).toBeNull();
});

/** The pane is scanned for what a Bot just learned, so the newest memory sorts first. */
test("memory.upsert replaces by id and keeps the newest first", () => {
  const base = applyEvent(emptySnapshot(), {
    event: "memory.upsert",
    occurred_at: "t",
    id: "m-1",
    bot_id: "bot-1",
    subject: "旧的",
    body: "a",
    source_session_id: "sess-1",
    source_message_id: "msg-1",
    learning: null,
    enabled: true,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
  });
  const withNewer = applyEvent(base, {
    event: "memory.upsert",
    occurred_at: "t2",
    id: "m-2",
    bot_id: "bot-1",
    subject: "新的",
    body: "b",
    source_session_id: "sess-1",
    source_message_id: "msg-2",
    learning: null,
    enabled: true,
    created_at: "2026-09-19T00:00:00.000Z",
    updated_at: "2026-09-19T00:00:00.000Z",
  });
  expect(withNewer.memories.map((m) => m.id)).toEqual(["m-2", "m-1"]);

  const corrected = applyEvent(withNewer, {
    event: "memory.upsert",
    occurred_at: "t3",
    id: "m-1",
    bot_id: "bot-1",
    subject: "旧的",
    body: "改过了",
    source_session_id: "sess-1",
    source_message_id: "msg-1",
    learning: null,
    enabled: true,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-20T00:00:00.000Z",
  });
  expect(corrected.memories).toHaveLength(2);
  expect(corrected.memories[0]?.id).toBe("m-1");
  expect(corrected.memories[0]?.body).toBe("改过了");

  const gone = applyEvent(corrected, { event: "memory.removed", occurred_at: "t4", id: "m-1" });
  expect(gone.memories.map((m) => m.id)).toEqual(["m-2"]);
});

test("holds: the snapshot says whether stops can be made, and hold.upsert keeps the list of those in force", () => {
  const base = { event_instance_id: "a".repeat(32), watermark_seq: 0, settings: emptySnapshot().settings, bots: [], sessions: [], approvals: [], mcpServers: [], providers: [], skills: [], memories: [], routines: [] };
  expect(fromRuntimeSnapshot(base)).toMatchObject({ holds: [], holdsOn: false, turnInbox: false });
  expect(fromRuntimeSnapshot({ ...base, turnInbox: true }).turnInbox).toBe(true);
  const older = aHold({ id: "hold-0" });
  let snapshot = fromRuntimeSnapshot({ ...base, holds: [older] });
  expect(snapshot).toMatchObject({ holds: [older], holdsOn: true });
  const made = aHold({ id: "hold-1", scope: "global", scope_id: null });
  snapshot = applyEvent(snapshot, { event: "hold.upsert", occurred_at: "now", ...made });
  expect(snapshot.holds.map((hold) => hold.id)).toEqual(["hold-1", "hold-0"]);
  snapshot = applyEvent(snapshot, { event: "hold.upsert", occurred_at: "now", ...made, action: "cancel" });
  expect(snapshot.holds[0]!.action).toBe("cancel");
  snapshot = applyEvent(snapshot, { event: "hold.upsert", occurred_at: "now", ...older, lifted_at: "2026-09-19T03:00:00.000Z" });
  expect(snapshot.holds.map((hold) => hold.id)).toEqual(["hold-1"]);
});

test("the snapshot says whether your lines are taken in order and can be changed, and a change replaces the line (ADR 0063)", () => {
  const base = { event_instance_id: "a".repeat(32), watermark_seq: 0, settings: emptySnapshot().settings, bots: [], sessions: [], approvals: [], mcpServers: [], providers: [], skills: [], memories: [], routines: [] };
  expect(fromRuntimeSnapshot(base)).toMatchObject({ linesInOrder: false, messageEdits: false });
  let snapshot = fromRuntimeSnapshot({ ...base, linesInOrder: true, messageEdits: true });
  expect(snapshot).toMatchObject({ linesInOrder: true, messageEdits: true });
  const line = { id: "line-1", session_id: "s1", turn_id: null, parent_id: null, kind: "user" as const, author: "user", body: "片长 30 秒",
    source_turn_id: null, created_at: "t1", attachments: [], reactions: [] };
  snapshot = applyEvent(snapshot, { event: "message.created", occurred_at: "t1", ...line });
  snapshot = applyEvent(snapshot, { event: "message.upsert", occurred_at: "t2", ...line, body: "片长 45 秒", edited_at: "t2" });
  expect(snapshot.messages.filter((message) => message.id === "line-1")).toEqual([{ ...line, body: "片长 45 秒", edited_at: "t2" }]);
});

test("an event that changes no item of an array hands back the same array, so views keyed on it keep their work", () => {
  const message = { id: "m1", session_id: "s1", turn_id: null, parent_id: null, kind: "bot", author: "writer", body: "hi", source_turn_id: null, created_at: "t", attachments: [] };
  const session = { id: "s1", last_message: { ...message, id: "m0" } };
  const base = { ...emptySnapshot(), messages: [message], sessions: [session] } as unknown as ReturnType<typeof emptySnapshot>;
  // A turn's status changes and no interrupted note is under it: the messages are the same array.
  const turned = applyEvent(base, {
    event: "turn.upsert", occurred_at: "t", id: "turn-1", session_id: "s1", bot_id: "writer", status: "running",
    trigger_message_id: "m1", last_activity_at: "t", created_at: "t", updated_at: "t", partial_text: "",
  });
  expect(turned.messages).toBe(base.messages);
  // A message edited that is no session's last: the sessions are the same array.
  const edited = applyEvent(base, { event: "message.upsert", occurred_at: "t", ...message, body: "hi!" } as never);
  expect(edited.sessions).toBe(base.sessions);
  expect(edited.messages[0]?.body).toBe("hi!");
  // The session's last message edited: a new array with the new row.
  const last = applyEvent(base, { event: "message.upsert", occurred_at: "t", ...session.last_message, body: "edited" } as never);
  expect(last.sessions).not.toBe(base.sessions);
  expect(last.sessions[0]?.last_message?.body).toBe("edited");
});

test("a consultant's lines raise no unread, and its parent id survives an update that lacks it (ADR 0116)", () => {
  const upsert = (extra: Record<string, unknown>) => ({
    event: "session.upsert" as const,
    occurred_at: "t",
    id: "c1",
    kind: "project" as const,
    name: null,
    created_at: "t",
    updated_at: "t",
    participants: [{ member: "user", joined_at: "t", left_at: null }],
    unread_count: 0,
    ...extra,
  });
  let s = applyEvent(emptySnapshot(), upsert({ project_parent_id: "p1" }));
  s = applyEvent(s, upsert({}));
  expect(s.sessions[0]?.project_parent_id).toBe("p1");
  s = applyEvent(s, {
    event: "message.created",
    occurred_at: "t1",
    id: "m1",
    session_id: "c1",
    turn_id: null,
    parent_id: null,
    kind: "bot",
    author: "agent",
    body: "my view",
    source_turn_id: null,
    created_at: "t1",
    attachments: [],
    reactions: [],
  });
  expect(s.sessions[0]?.unread_count).toBe(0);
});

test("messagesForSession preserves array identity for untouched conversations across events", () => {
  const m1 = { id: "m1", session_id: "s1", turn_id: null, parent_id: null, kind: "bot", author: "writer", body: "one", source_turn_id: null, created_at: "t1", attachments: [], reactions: [] };
  const m2 = { id: "m2", session_id: "s2", turn_id: null, parent_id: null, kind: "bot", author: "writer", body: "two", source_turn_id: null, created_at: "t2", attachments: [], reactions: [] };
  let s = applyEvent(emptySnapshot(), { event: "message.created", occurred_at: "t1", ...m1 } as never);
  s = applyEvent(s, { event: "message.created", occurred_at: "t2", ...m2 } as never);
  const s1Before = messagesForSession(s.messages, "s1");
  const s2Before = messagesForSession(s.messages, "s2");
  expect(messageById(s.messages, "m1")?.body).toBe("one");

  // New message in s2 must not replace s1's bucket array identity.
  s = applyEvent(s, {
    event: "message.created", occurred_at: "t3", id: "m3", session_id: "s2", turn_id: null, parent_id: null,
    kind: "bot", author: "writer", body: "three", source_turn_id: null, created_at: "t3", attachments: [], reactions: [],
  } as never);
  expect(messagesForSession(s.messages, "s1")).toBe(s1Before);
  expect(messagesForSession(s.messages, "s2")).not.toBe(s2Before);
  expect(messagesForSession(s.messages, "s2")).toHaveLength(2);

  // Reaction in s2 leaves s1's bucket identity untouched.
  s = applyEvent(s, { event: "reaction.changed", occurred_at: "t4", op: "add", message_id: "m2", actor: "user", emoji: "👍" });
  expect(messagesForSession(s.messages, "s1")).toBe(s1Before);
  expect(messageById(s.messages, "m2")?.reactions).toHaveLength(1);

  // Clearing s2 leaves s1's bucket identity untouched.
  s = applyEvent(s, { event: "session.cleared", occurred_at: "t5", id: "s2" });
  expect(messagesForSession(s.messages, "s1")).toBe(s1Before);
  expect(messagesForSession(s.messages, "s2")).toHaveLength(0);
});

test("a long chain of events resolves like a full index: lookups, buckets, edits and the interrupt count stay right", () => {
  const line = (i: number, session: string) => ({
    id: `m-${i}`, session_id: session, turn_id: null, parent_id: null, kind: "bot" as const,
    author: "writer", body: `body ${i}`, source_turn_id: null, created_at: `t-${i}`,
    attachments: [], reactions: [],
  });
  // One unlinked 中断 note first, then 90 messages over two conversations — past both the depth a
  // read folds at and the one an event folds at, so every lookup below crosses several deltas.
  let s = applyEvent(emptySnapshot(), {
    event: "message.created", occurred_at: "t", id: "cut-1", session_id: "s1", turn_id: "turn-cut",
    parent_id: null, kind: "system", author: "writer", body: "中断", source_turn_id: null,
    created_at: "t0", attachments: [], reactions: [],
  });
  for (let i = 0; i < 90; i++) {
    s = applyEvent(s, { event: "message.created", occurred_at: "t", ...line(i, i % 2 === 0 ? "s1" : "s2") });
  }
  for (let i = 0; i < 90; i++) expect(messageById(s.messages, `m-${i}`)?.body).toBe(`body ${i}`);
  expect(messageById(s.messages, "m-missing")).toBeUndefined();
  expect(messagesForSession(s.messages, "s1")).toHaveLength(1 + 45);
  expect(messagesForSession(s.messages, "s2")).toHaveLength(45);
  expect(messagesForSession(s.messages, "s-none")).toHaveLength(0);

  // An edit reads the current row through the chain and is what both lookups then return.
  s = applyEvent(s, { event: "message.upsert", occurred_at: "t", ...line(3, "s2"), body: "edited" });
  expect(messageById(s.messages, "m-3")?.body).toBe("edited");
  expect(messagesForSession(s.messages, "s2").find((m) => m.id === "m-3")?.body).toBe("edited");
  expect(messagesForSession(s.messages, "s2")).toHaveLength(45);
  expect(messagesForSession(s.messages, "s1")).toHaveLength(1 + 45);

  // The interrupt count survived the chain: continuing stamps the note's source_turn_id.
  s = applyEvent(s, {
    event: "turn.upsert", occurred_at: "t2", id: "turn-next", session_id: "s1", bot_id: "writer",
    status: "running", trigger_message_id: "cut-1", last_activity_at: "t2", created_at: "t2",
    updated_at: "t2", partial_text: null,
  });
  expect(messageById(s.messages, "cut-1")?.source_turn_id).toBe("turn-next");

  // A reaction resolves the row through the chain as well.
  s = applyEvent(s, { event: "reaction.changed", occurred_at: "t3", op: "add", message_id: "m-2", actor: "user", emoji: "👍" });
  expect(messageById(s.messages, "m-2")?.reactions).toHaveLength(1);
  expect(messagesForSession(s.messages, "s1").find((m) => m.id === "m-2")?.reactions).toHaveLength(1);
});
