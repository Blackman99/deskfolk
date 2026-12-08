/**
 * Reproducible performance & memory baseline for Deskfolk (synthetic or frozen DB copy).
 *
 * Runs strictly on an isolated temporary directory (never touches `:17890` or live data).
 * Note: reported process memory is this benchmark runner's Bun RSS/heap (`process.memoryUsage()`),
 * not the desktop GUI window's macOS `footprint`; client micro-benchmarks run in Bun, not QuickJS.
 *
 * Usage:
 *   bun apps/daemon/scripts/perf-baseline.ts [--messages 20000] [--sessions 30] [--json]
 *   bun apps/daemon/scripts/perf-baseline.ts --db /tmp/frozen-copy.sqlite [--json]
 */
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Store } from "../src/store";
import { memoryKeyStore } from "../src/store/shared";
import { EventStream } from "../src/session-events";
import { ulid, isoNow } from "../src/ids";
import * as snapshotMod from "../../desktop-nsh/app/src/m/snapshot";
import { composeTranscript, latestPreview } from "../../desktop-nsh/app/src/m/chat/transcript";
import * as sidebarPreviewsMod from "../../desktop-nsh/app/src/ui/sidebar/sidebar-previews";
import type { ClientEvent, RuntimeSnapshot } from "@real-bot/protocol";

const coalesceMod = await import("../src/stream-coalesce").catch(() => null);
const { applyEvent, fromRuntimeSnapshot } = snapshotMod;
const messagesForSession = "messagesForSession" in snapshotMod ? snapshotMod.messagesForSession : null;
const messagePreviewIndex = "messagePreviewIndex" in sidebarPreviewsMod ? sidebarPreviewsMod.messagePreviewIndex : null;
const runningTurnIndex = "runningTurnIndex" in sidebarPreviewsMod ? sidebarPreviewsMod.runningTurnIndex : null;
const previewFrom = "previewFrom" in sidebarPreviewsMod ? sidebarPreviewsMod.previewFrom : null;

function argStr(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1] ?? null;
}

function argNum(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const n = Number(process.argv[idx + 1]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const INPUT_DB = argStr("--db");
const MESSAGE_COUNT = argNum("--messages", 20_000);
const SESSION_COUNT = argNum("--sessions", 30);
const BOT_COUNT = argNum("--bots", 8);
const SKILLS_PER_BOT = 10;
const MEMORIES_PER_BOT = 20;
const WORKSPACE_FILES = 1_500;
const AS_JSON = process.argv.includes("--json");

function mb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function round(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}

function timeMany(iters: number, fn: () => void): { avgMs: number; p50Ms: number; p95Ms: number; totalMs: number } {
  const samples: number[] = [];
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const total = samples.reduce((a, b) => a + b, 0);
  return {
    avgMs: round(total / samples.length),
    p50Ms: round(samples[Math.floor(samples.length * 0.5)]!),
    p95Ms: round(samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]!),
    totalMs: round(total),
  };
}

const root = mkdtempSync(join(tmpdir(), "deskfolk-perf-baseline-"));
const dbPath = join(root, "deskfolk.sqlite");
const workspaceDir = join(root, "workspace");
mkdirSync(workspaceDir, { recursive: true });

try {
  let botIds: string[] = [];
  let sessionIds: string[] = [];
  let firstSessionId = "";
  let liveTurn: ReturnType<Store["createTurn"]>;
  let liveAgentRun: ReturnType<Store["createAgentRun"]>;
  let reopened: Store;
  let coldOpenMs = 0;
  let preMigrationDbSizeMB = 0;

  if (INPUT_DB) {
    copyFileSync(INPUT_DB, dbPath);
    preMigrationDbSizeMB = mb(Bun.file(dbPath).size);
    // Measure real cold open including first-time index & FTS5 migration on the frozen copy.
    const coldOpenStart = performance.now();
    reopened = new Store({ filename: dbPath, endpointKey: memoryKeyStore() });
    coldOpenMs = round(performance.now() - coldOpenStart);
    // Strip remote host / live procs inside the temporary copy only.
    try { reopened.db.run("DELETE FROM remote_host"); } catch { /* older schema */ }
    try { reopened.db.run("DELETE FROM live_procs"); } catch { /* older schema */ }

    const allSessions = reopened.listSessions();
    const allBots = reopened.listBots();
    botIds = allBots.map((b) => b.id);
    sessionIds = allSessions.map((s) => s.id);
    if (botIds.length === 0) {
      const created = reopened.createBot({ name: "BenchBot", duties: "bench", boundaries: "none" });
      botIds.push(created.bot.id);
      sessionIds.push(created.direct_session.id);
    }
    firstSessionId = allSessions.find((s) => s.last_message !== null)?.id ?? sessionIds[0]!;
    const msg = reopened.insertMessage({ sessionId: firstSessionId, kind: "user", author: "user", body: "benchmark probe" });
    liveTurn = reopened.createTurn({ sessionId: firstSessionId, botId: botIds[0]!, triggerMessageId: msg.id });
    const proj = allSessions.find((s) => s.kind === "project") ?? reopened.createProjectSession({ dir: workspaceDir, agent: "antigravity", configDir: null, locale: "zh" });
    liveAgentRun = reopened.createAgentRun(proj.id);
  } else {
    // Seed realistic workspace directory tree (~1,500 files across nested folders)
    for (let d = 0; d < 30; d++) {
      const sub = join(workspaceDir, `work/project-${String(d).padStart(2, "0")}/assets`);
      mkdirSync(sub, { recursive: true });
      for (let f = 0; f < Math.floor(WORKSPACE_FILES / 30); f++) {
        writeFileSync(join(sub, `doc-${f}-${d % 3 === 0 ? "report" : "notes"}.txt`), `workspace file ${d}-${f}\n`);
      }
    }
    const attDir = join(workspaceDir, "inbox");
    mkdirSync(attDir, { recursive: true });
    for (let a = 0; a < 50; a++) {
      writeFileSync(join(attDir, `sample-${a}.txt`), "x".repeat(1024));
    }

    // Create and seed DB using real Store schema + migrations
    const store = new Store({ filename: dbPath, endpointKey: memoryKeyStore() });
    store.raiseEngineLevel(null);
    store.patchSettingsSync({ workspace_path: workspaceDir });

    for (let i = 0; i < BOT_COUNT; i++) {
      const created = store.createBot({
        name: `Bot-${i}`,
        duties: `Handles domain ${i} engineering and performance reviews`,
        boundaries: `Does not modify external production hosts`,
      });
      const bot = created.bot;
      botIds.push(bot.id);
      sessionIds.push(created.direct_session.id);
      for (let s = 0; s < SKILLS_PER_BOT; s++) {
        store.createSkill({
          bot_id: bot.id,
          name: `skill-${i}-${s}`,
          description: `Procedure ${s} for Bot-${i}`,
          body: `# Skill ${i}-${s}\n` + `Detailed operational guidance line for performance baseline testing.\n`.repeat(60),
        });
      }
      for (let m = 0; m < MEMORIES_PER_BOT; m++) {
        store.rememberMemory({
          bot_id: bot.id,
          subject: `memory-${i}-${m}`,
          body: `Observed pattern ${m} during review of workflow ${i}.`,
        });
      }
    }

    // Create remaining sessions: group + project
    for (let i = sessionIds.length; i < SESSION_COUNT - 10; i++) {
      const g = store.createGroup({
        name: `Group-${i}`,
        members: [botIds[i % BOT_COUNT]!, botIds[(i + 1) % BOT_COUNT]!],
      });
      sessionIds.push(g.id);
    }
    const projectSessionIds: string[] = [];
    for (let i = sessionIds.length; i < SESSION_COUNT; i++) {
      const ps = store.createProjectSession({
        dir: workspaceDir,
        agent: "antigravity",
        configDir: null,
        locale: "zh",
      });
      sessionIds.push(ps.id);
      projectSessionIds.push(ps.id);
    }

    // Bulk insert realistic messages, attachments, reactions, notifications inside a single fast transaction
    const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);
    const insertMsg = store.db.prepare(
      `INSERT INTO messages (id, session_id, turn_id, parent_id, kind, author, body, created_at, message_seq)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
    );
    const insertAtt = store.db.prepare(
      `INSERT INTO attachments (id, message_id, workspace_relpath, original_filename, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertReact = store.db.prepare(
      `INSERT INTO reactions (message_id, actor, emoji, created_at) VALUES (?, ?, ?, ?)`,
    );
    const seqBySession = new Map<string, number>();
    const sampleBodies = [
      "这是一条关于系统整体性能优化、内存占用评估以及数据库索引调优的常规对话记录，包含足够的长度来模拟日常真实负载。",
      "Please review the SQLite query plan for listSessions and listMessages, especially under WAL mode with synchronous=FULL.",
      "已完成本轮检查：日志显示事件环在流式输出高峰期积压较多帧，建议排查是否触发了全员 resnapshot 并记录具体耗时。",
      "Here is the detailed diff summary for the NSH desktop reactive state layer, including QuickJS heap metrics and layout node counts.",
    ];
    const repeatedBlock = " ".repeat(0) + sampleBodies.join(" ") + " ";

    let latestUserMsgId = "";
    firstSessionId = sessionIds[0]!;
    store.db.transaction(() => {
      for (let i = 0; i < MESSAGE_COUNT; i++) {
        const sid = sessionIds[i % sessionIds.length]!;
        const seq = (seqBySession.get(sid) ?? 0) + 1;
        seqBySession.set(sid, seq);
        const id = ulid();
        const isUser = i % 3 === 0;
        const author = isUser ? "user" : botIds[i % botIds.length]!;
        const kind = isUser ? "user" : "bot";
        const ts = new Date(baseMs + i * 1000).toISOString();
        const body = `[#${i}] ${sampleBodies[i % sampleBodies.length]!} ${i % 17 === 0 ? repeatedBlock : ""}`;
        insertMsg.run(id, sid, kind, author, body, ts, seq);
        if (sid === firstSessionId && isUser) latestUserMsgId = id;
        // Add attachments & reactions to recent messages (so page 1 pagination exercises hydration heavily)
        if (i >= MESSAGE_COUNT - 1500) {
          if (i % 3 === 0) {
            const attIdx = i % 50;
            insertAtt.run(ulid(), id, `inbox/sample-${attIdx}.txt`, `sample-${attIdx}.txt`, ts);
          }
          if (i % 4 === 0) {
            insertReact.run(id, "user", "👍", ts);
          }
        }
      }
      // Clear temp event_changes produced by seeding
      store.db.run("DELETE FROM event_changes");
    })();

    // Seed 1 live turn & 1 live agent run for streaming benchmarks
    liveTurn = store.createTurn({
      sessionId: firstSessionId,
      botId: botIds[0]!,
      triggerMessageId: latestUserMsgId,
    });
    liveAgentRun = store.createAgentRun(projectSessionIds[0]!);

    // Close & measure cold open on disk
    store.close();
    preMigrationDbSizeMB = mb(Bun.file(dbPath).size);
    const coldOpenStart = performance.now();
    reopened = new Store({ filename: dbPath, endpointKey: memoryKeyStore() });
    coldOpenMs = round(performance.now() - coldOpenStart);
  }

  // Wire EventStream exactly like local-api.ts
  const eventStream = new EventStream();
  let publishedFrames = 0;
  let publishedBytes = 0;
  let resnapshotCount = 0;
  eventStream.subscribe((frame, serialized) => {
    publishedFrames++;
    publishedBytes += Buffer.byteLength(serialized);
    if (frame.type === "resnapshot") resnapshotCount++;
  });
  reopened.onCommit((ev) => eventStream.publish(ev));

  const memIdle = process.memoryUsage();

  // EXPLAIN QUERY PLAN checks (actual indexed & FTS queries used in production)
  const hasFts = reopened.db
    .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'`)
    .get() !== null;
  const plans = {
    listMessages: reopened.db
      .query<{ detail: string }, [string, number]>(
        `EXPLAIN QUERY PLAN SELECT * FROM messages WHERE session_id = ? AND kind != 'profile_change' AND COALESCE(bot_only, 0) = 0 ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(firstSessionId, 51)
      .map((r) => r.detail),
    sessionLastMsgSeek: reopened.db
      .query<{ detail: string }, [string]>(
        `EXPLAIN QUERY PLAN SELECT * FROM messages WHERE session_id = ? AND kind != 'profile_change' AND COALESCE(bot_only, 0) = 0 ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .all(firstSessionId)
      .map((r) => r.detail),
    unreadBySeqSeek: reopened.db
      .query<{ detail: string }, [string, number, string]>(
        `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages WHERE session_id = ? AND message_seq > ? AND kind != 'profile_change' AND COALESCE(bot_only, 0) = 0 AND author != ?`,
      )
      .all(firstSessionId, 10, "user")
      .map((r) => r.detail),
    ftsSearchTrigram: hasFts
      ? reopened.db
          .query<{ detail: string }, [string, number]>(
            `EXPLAIN QUERY PLAN SELECT m.id FROM messages_fts f JOIN messages m ON m.rowid = f.rowid WHERE messages_fts MATCH ? ORDER BY f.rowid DESC LIMIT ?`,
          )
          .all('"sqlite"', 201)
          .map((r) => r.detail)
      : ["(no messages_fts)"],
  };

  // B1: Small write (`touchTurn`) triggering committedEvents
  const b1TouchTurn = timeMany(40, () => {
    reopened.touchTurn(liveTurn.id);
  });

  // B2: Pure read (`getTurn`) overhead
  const b2GetTurn = timeMany(500, () => {
    reopened.getTurn(liveTurn.id);
  });

  // B3: listSessions()
  const b3ListSessions = timeMany(15, () => {
    reopened.listSessions();
  });

  // B4: listMessages(limit: 50) first page & cursor page
  let firstCursor: string | null = null;
  const b4ListMessagesPage1 = timeMany(20, () => {
    const res = reopened.listMessages(firstSessionId, { limit: 50 });
    firstCursor = res.next;
  });
  const b4ListMessagesPage2 = timeMany(20, () => {
    reopened.listMessages(firstSessionId, { limit: 50, cursor: firstCursor });
  });

  // B5: readSnapshot() + JSON size breakdown
  let snapshotObj: RuntimeSnapshot | null = null;
  const b5ReadSnapshot = timeMany(10, () => {
    const s = reopened.readSnapshot();
    snapshotObj = {
      ...s,
      ...eventStream.cursor(),
      notificationCapabilities: { inbox_v1: true, bounded_read_v1: true, pending_ask_v1: true, policy_v1: false, push_settings_v2: false },
    };
  });
  const snapshotJson = JSON.stringify(snapshotObj);
  const snapshotKeyBytes: Record<string, number> = {};
  for (const [k, v] of Object.entries(snapshotObj!)) {
    snapshotKeyBytes[k] = Buffer.byteLength(JSON.stringify(v));
  }

  // B6: search() on common Chinese char & English term
  let zhHits = 0;
  let zhBytes = 0;
  const b6SearchZh = timeMany(5, () => {
    const hits = reopened.search("的");
    zhHits = hits.length;
    zhBytes = Buffer.byteLength(JSON.stringify(hits));
  });
  let enHits = 0;
  const b6SearchEn = timeMany(5, () => {
    const hits = reopened.search("SQLite");
    enHits = hits.length;
  });
  const memAfterSearch = process.memoryUsage();

  // B7: Streaming storm simulation (300 chunks of 40 chars = 12 KB reply)
  publishedFrames = 0;
  publishedBytes = 0;
  resnapshotCount = 0;
  const CHUNKS = 300;
  const chunkText = "Streaming token chunk for benchmark 1234";
  let acc = "";
  const tBotStream0 = performance.now();
  for (let i = 0; i < CHUNKS; i++) {
    acc += chunkText;
    // Mirrors external-runner.ts: touchTurn + setTurnPartial per partial chunk
    reopened.touchTurn(liveTurn.id);
    reopened.setTurnPartial(liveTurn.id, acc);
  }
  const b7BotStreamMs = round(performance.now() - tBotStream0);
  const b7BotFrames = publishedFrames;
  const b7BotBytes = publishedBytes;
  const b7BotResnapshots = resnapshotCount;

  publishedFrames = 0;
  publishedBytes = 0;
  resnapshotCount = 0;
  let agyAcc = "";
  const tAgyStream0 = performance.now();
  for (let i = 0; i < CHUNKS; i++) {
    agyAcc += chunkText;
    reopened.updateAgentRun(liveAgentRun.id, { partial: agyAcc.slice(0, 4000) });
  }
  const b7AgyStreamMs = round(performance.now() - tAgyStream0);
  const b7AgyFrames = publishedFrames;
  const b7AgyBytes = publishedBytes;
  const b7AgyResnapshots = resnapshotCount;

  // B7b: Coalesced streaming at realistic 50 chunks/sec (20 ms/chunk over 6.0 s = 300 chunks,
  // 12,000 chars growing past BOT_PARTIAL_MAX = 8,000) using simulated clock so cadence is honest.
  let b7BotCoalesced: Record<string, unknown> | null = null;
  let b7AgyCoalesced: Record<string, unknown> | null = null;
  if (coalesceMod) {
    const { PartialCoalescer, BOT_PARTIAL_MAX, clipTailCodePoints, PARTIAL_FLUSH_MS } = coalesceMod;
    const CADENCE_MS = 20;
    const DURATION_SEC = (CHUNKS * CADENCE_MS) / 1000;

    publishedFrames = 0;
    publishedBytes = 0;
    resnapshotCount = 0;
    let fakeNow = 0;
    let botCommits = 0;
    let lastTouchAt = -Infinity;
    let lastEmittedOver8k = "";
    let tailUpdatesPast8k = 0;
    let botCoalesceAcc = "";
    const botCoalescer = new PartialCoalescer<string, string>(
      (turnId, partial) => {
        reopened.setTurnPartial(turnId, partial);
        botCommits += 1;
        if (botCoalesceAcc.length > BOT_PARTIAL_MAX) {
          if (partial !== lastEmittedOver8k) tailUpdatesPast8k += 1;
          lastEmittedOver8k = partial;
        }
      },
      PARTIAL_FLUSH_MS,
      () => fakeNow,
    );
    const tBotCoalesce0 = performance.now();
    for (let i = 0; i < CHUNKS; i++) {
      fakeNow = i * CADENCE_MS;
      botCoalesceAcc += `[${String(i).padStart(3, "0")}] ${chunkText.slice(6)}`;
      if (fakeNow - lastTouchAt >= 15_000) {
        reopened.touchTurn(liveTurn.id);
        botCommits += 1;
        lastTouchAt = fakeNow;
      }
      const next = clipTailCodePoints(botCoalesceAcc, BOT_PARTIAL_MAX);
      botCoalescer.push(liveTurn.id, next);
      // Simulate timer expiry once a full coalescing interval has elapsed on the fake clock.
      if (i > 0 && fakeNow % PARTIAL_FLUSH_MS === 0) botCoalescer.flush(liveTurn.id);
    }
    botCoalescer.flush(liveTurn.id);
    const b7BotCoalescedMs = round(performance.now() - tBotCoalesce0);
    b7BotCoalesced = {
      simulatedSec: DURATION_SEC,
      chunkCadenceMs: CADENCE_MS,
      cpuMs: b7BotCoalescedMs,
      commits: botCommits,
      commitsPerSec: round(botCommits / DURATION_SEC),
      frames: publishedFrames,
      framesPerSec: round(publishedFrames / DURATION_SEC),
      bytes: publishedBytes,
      tailUpdatesPast8000: tailUpdatesPast8k,
    };

    publishedFrames = 0;
    publishedBytes = 0;
    resnapshotCount = 0;
    fakeNow = 0;
    let agyCommits = 0;
    let agyCoalesceAcc = "";
    const agyCoalescer = new PartialCoalescer<string, string>(
      (runId, partial) => {
        reopened.updateAgentRun(runId, { partial });
        agyCommits += 1;
      },
      PARTIAL_FLUSH_MS,
      () => fakeNow,
    );
    const tAgyCoalesce0 = performance.now();
    for (let i = 0; i < CHUNKS; i++) {
      fakeNow = i * CADENCE_MS;
      agyCoalesceAcc += chunkText;
      agyCoalescer.push(liveAgentRun.id, agyCoalesceAcc.slice(0, 4000));
      if (i > 0 && fakeNow % PARTIAL_FLUSH_MS === 0) agyCoalescer.flush(liveAgentRun.id);
    }
    agyCoalescer.flush(liveAgentRun.id);
    const b7AgyCoalescedMs = round(performance.now() - tAgyCoalesce0);
    b7AgyCoalesced = {
      simulatedSec: DURATION_SEC,
      chunkCadenceMs: CADENCE_MS,
      cpuMs: b7AgyCoalescedMs,
      commits: agyCommits,
      commitsPerSec: round(agyCommits / DURATION_SEC),
      frames: publishedFrames,
      framesPerSec: round(publishedFrames / DURATION_SEC),
      bytes: publishedBytes,
    };
  }

  // B8: Desktop-NSH client state micro-benchmarks
  let clientSnap = fromRuntimeSnapshot(snapshotObj!);
  // Load 150 messages per session across 20 sessions = 3,000 messages in client snapshot
  const loadedMsgs = sessionIds.slice(0, 20).flatMap((sid) => reopened.listMessages(sid, { limit: 150 }).items);
  clientSnap = { ...clientSnap, messages: loadedMsgs };

  const b8ApplyEvents = timeMany(1, () => {
    let snap = clientSnap;
    for (let i = 0; i < 500; i++) {
      const sid = sessionIds[i % 20]!;
      const msgEv: ClientEvent = {
        event: "message.created",
        occurred_at: isoNow(),
        id: ulid(),
        session_id: sid,
        turn_id: null,
        parent_id: null,
        kind: "bot",
        author: botIds[0]!,
        body: "Live message body " + i,
        created_at: isoNow(),
        attachments: [],
        reactions: [],
      };
      snap = applyEvent(snap, msgEv);
      const turnEv: ClientEvent = {
        event: "turn.upsert",
        occurred_at: isoNow(),
        ...liveTurn,
        partial_text: "Partial " + i,
      };
      snap = applyEvent(snap, turnEv);
    }
  });

  const b8LatestPreview = timeMany(50, () => {
    for (const s of clientSnap.sessions) {
      latestPreview(clientSnap.messages, s.id, s, clientSnap.turns);
    }
  });

  const b8SplitPaneTranscript = timeMany(100, () => {
    composeTranscript(clientSnap.messages, clientSnap.turns, sessionIds[0]!, clientSnap.pendingJudgements);
    composeTranscript(clientSnap.messages, clientSnap.turns, sessionIds[1]!, clientSnap.pendingJudgements);
  });

  // Measure sidebar streaming preview cost (decoupled messagePreviewIndex + runningTurnIndex)
  // and untouched-pane stability across 200 events in another session.
  const b8SidebarStreaming100Turns = messagePreviewIndex && runningTurnIndex && previewFrom
    ? timeMany(100, () => {
        const mp = messagePreviewIndex(clientSnap.messages);
        const rt = runningTurnIndex([{ ...liveTurn, partial_text: "stream chunk" }]);
        for (const s of clientSnap.sessions) previewFrom(mp, rt, s, 400);
      })
    : null;
  let untouchedHits: number | null = null;
  if (messagesForSession && sessionIds.length >= 2) {
    untouchedHits = 0;
    let shardedSnap = clientSnap;
    const pane0Before = messagesForSession(shardedSnap.messages, sessionIds[0]!);
    for (let i = 0; i < 200; i++) {
      shardedSnap = applyEvent(shardedSnap, {
        event: "message.created",
        occurred_at: isoNow(),
        id: ulid(),
        session_id: sessionIds[1]!,
        turn_id: null,
        parent_id: null,
        kind: "bot",
        author: botIds[0]!,
        body: "Other session " + i,
        created_at: isoNow(),
        attachments: [],
        reactions: [],
      });
      if (messagesForSession(shardedSnap.messages, sessionIds[0]!) === pane0Before) untouchedHits++;
    }
  }

  const countOf = (table: string): number => {
    try {
      return reopened.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0;
    } catch {
      return 0;
    }
  };
  const actualScale = {
    source: INPUT_DB ? "frozen_db_copy" : "synthetic",
    messages: countOf("messages"),
    sessions: countOf("sessions"),
    bots: countOf("bots"),
    skills: countOf("skills"),
    memories: countOf("memories"),
    turns: countOf("turns"),
    workspaceFiles: INPUT_DB ? null : WORKSPACE_FILES,
    preMigrationDbSizeMB,
    dbSizeMB: mb(Bun.file(dbPath).size),
  };

  const memEnd = process.memoryUsage();
  reopened.close();

  const report = {
    scale: actualScale,
    coldOpenMs,
    benchmarks: {
      b1_touchTurn_write: b1TouchTurn,
      b2_getTurn_read: b2GetTurn,
      b3_listSessions: b3ListSessions,
      b4_listMessages_page1: b4ListMessagesPage1,
      b4_listMessages_page2: b4ListMessagesPage2,
      b5_readSnapshot: { ...b5ReadSnapshot, jsonBytes: Buffer.byteLength(snapshotJson), keyBytes: snapshotKeyBytes },
      b6_search_zh: { ...b6SearchZh, hits: zhHits, responseBytes: zhBytes },
      b6_search_en: { ...b6SearchEn, hits: enHits },
      b7_botStream_300chunks: { totalMs: b7BotStreamMs, avgChunkMs: round(b7BotStreamMs / CHUNKS), frames: b7BotFrames, bytes: b7BotBytes, resnapshots: b7BotResnapshots },
      b7_agyStream_300chunks: { totalMs: b7AgyStreamMs, avgChunkMs: round(b7AgyStreamMs / CHUNKS), frames: b7AgyFrames, bytes: b7AgyBytes, resnapshots: b7AgyResnapshots },
      b7_botStream_coalesced_50hz_6s: b7BotCoalesced,
      b7_agyStream_coalesced_50hz_6s: b7AgyCoalesced,
      b8_client_1000events_3000msgs: b8ApplyEvents,
      b8_client_latestPreview_30sessions: b8LatestPreview,
      b8_client_splitPaneTranscript_2panes: b8SplitPaneTranscript,
      b8_client_sidebarStreaming_100turns: b8SidebarStreaming100Turns,
      b8_client_untouchedPaneIdentityHits_200events: untouchedHits,
    },
    queryPlans: plans,
    memoryMB: {
      idle: { rss: mb(memIdle.rss), heapUsed: mb(memIdle.heapUsed), heapTotal: mb(memIdle.heapTotal) },
      afterSearch: { rss: mb(memAfterSearch.rss), heapUsed: mb(memAfterSearch.heapUsed), heapTotal: mb(memAfterSearch.heapTotal) },
      end: { rss: mb(memEnd.rss), heapUsed: mb(memEnd.heapUsed), heapTotal: mb(memEnd.heapTotal) },
    },
  };

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("=== Deskfolk Phase 0 Performance & Memory Baseline ===");
    console.log(JSON.stringify(report, null, 2));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
