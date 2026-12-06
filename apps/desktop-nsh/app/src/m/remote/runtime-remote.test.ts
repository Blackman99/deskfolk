import "../../platform/install";
import { afterEach, expect, test } from "nsh/test";
import { snapshot } from "../../lib/reactive.ts";
import type { Message, RuntimeSnapshot } from "@real-bot/protocol";
import { base64url, generateIdentity, identityPublic, type RemoteRequest, type RemoteResponse } from "@real-bot/remote";
import { ApiError } from "../api.ts";
import { clearComposerDrafts } from "../chat/composer-drafts.ts";
import { MessengerRuntime, nextRemoteRetry } from "../runtime.svelte.ts";
import { emptySnapshot } from "../snapshot.ts";
import { RemoteApi, type DurablePendingRequest } from "./api.ts";
import { useEnrollmentDriver, type StoredEnrollment } from "./idb.ts";
import { enrollment as liveEnrollment, fakeHost, serveRemote } from "./test-host.ts";
import { aBot, aDirect, aMessage, anAgentRun, aProjectSession } from "../test-fixtures.ts";

const keys = generateIdentity();
const pub = identityPublic(keys);
const enrollment: StoredEnrollment = {
  v: 1,
  deviceId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  hostId: "01ARZ3NDEKTSV4RRFFQ69G5FAW",
  relayOrigin: "https://relay.example.test",
  relayId: "fixture",
  trustEpoch: 1,
  hostDhPublic: base64url(pub.dh),
  hostSigningPublic: base64url(pub.signing),
  dh: base64url(keys.dh),
  signing: base64url(keys.signing),
  enrollment: base64url(keys.enrollment),
  name: "Fixture",
};

const runtimes: MessengerRuntime[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.destroy();
  for (const restore of restores.splice(0)) restore();
  useEnrollmentDriver(null);
  clearComposerDrafts();
});

/** A Mac that answers the one read a connect needs, and nothing else it does not have. */
function hostAnswers(request: RemoteRequest): RemoteResponse {
  if (request.path === "/v1/snapshot") {
    const snapshot: RuntimeSnapshot = {
      ...emptySnapshot(),
      event_instance_id: "a".repeat(32),
      watermark_seq: 0,
    } as RuntimeSnapshot;
    return { v: 1, id: request.id, status: 200, body: snapshot };
  }
  return { v: 1, id: request.id, status: 404, body: { error: { code: "not_found", message: "no such route" } } };
}

/**
 * Clearing site data under a live page force-closes the IndexedDB connection, and every read
 * after that throws. The tick used to die on it: no enrollment left, no pairing screen either,
 * just "host unreachable" until the app was killed and reopened by hand.
 */
test("an enrollment read that throws leaves the page not enrolled and keeps the loop alive", async () => {
  useEnrollmentDriver({
    get: () => Promise.reject(new Error("InvalidStateError")),
    set: () => Promise.resolve(),
  });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  await (runtime as unknown as { tickRemote(): Promise<void> }).tickRemote();
  expect(runtime.enrolled).toBe(false);
  expect(runtime.hostUnreachable).toBe("host");
});

test("a tick that throws still leaves a timer behind", async () => {
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as {
    tick(): Promise<void>;
    pump(): void;
    stopped: boolean;
    timer?: ReturnType<typeof setTimeout>;
  };
  internals.stopped = false;
  internals.tick = () => Promise.reject(new Error("boom"));
  internals.pump();
  await Promise.resolve();
  await Promise.resolve();
  expect(internals.timer).toBeDefined();
});

test("chat send 503 request_unknown keeps the id across resetConnection/connectRemote", async () => {
  const calls: RemoteRequest[] = [];
  const rpc = async (request: RemoteRequest): Promise<RemoteResponse> => {
    calls.push(request);
    if (request.path.startsWith("/v1/requests/")) {
      return { v: 1, id: request.id, status: 201, body: { id: "msg" } };
    }
    throw new Error("socket closed");
  };
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const first = new RemoteApi(enrollment, { rpc });
  const bag = runtime as unknown as {
    api: RemoteApi | null;
    durablePending: DurablePendingRequest[];
  };
  bag.api = first;
  runtime.selectedId = "01ARZ3NDEKTSV4RRFFQ69G5FAY";
  runtime.draft = "hello";
  await runtime.send();
  expect(runtime.pendingMutation?.code).toBe("request_unknown");
  const originalId = runtime.pendingMutation!.id;
  expect(runtime.client).toBeNull();
  expect(snapshot(bag.durablePending)).toMatchObject([
    { id: originalId, method: "POST", path: "/v1/sessions/01ARZ3NDEKTSV4RRFFQ69G5FAY/messages" },
  ]);
  const second = new RemoteApi(enrollment, { rpc }, bag.durablePending);
  bag.api = second;
  expect(second.hasPendingRequest(originalId)).toBe(true);
  expect(await runtime.retryPendingMutation()).toBeNull();
  expect(runtime.pendingMutation).toBeNull();
  expect(calls.filter((row) => row.method === "POST" && row.path.endsWith("/messages"))).toHaveLength(1);
  expect(calls.filter((row) => row.path === `/v1/requests/${originalId}`)).toHaveLength(1);
  expect(calls.some((row) => row.method === "POST" && row.id !== originalId)).toBe(false);
});

test("chat send production ApiError 503 keeps the id across resetConnection/connectRemote", async () => {
  const calls: RemoteRequest[] = [];
  const rpc = async (request: RemoteRequest): Promise<RemoteResponse> => {
    calls.push(request);
    if (request.path.startsWith("/v1/requests/")) {
      return { v: 1, id: request.id, status: 201, body: { id: "msg" } };
    }
    throw new ApiError(503, "request_unknown", "result unknown; explicitly retry the original request", request.id);
  };
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const first = new RemoteApi(enrollment, { rpc });
  const bag = runtime as unknown as {
    api: RemoteApi | null;
    durablePending: DurablePendingRequest[];
  };
  bag.api = first;
  runtime.selectedId = "01ARZ3NDEKTSV4RRFFQ69G5FAY";
  runtime.draft = "hello";
  await runtime.send();
  expect(runtime.pendingMutation?.code).toBe("request_unknown");
  const originalId = runtime.pendingMutation!.id;
  expect(runtime.client).toBeNull();
  expect(snapshot(bag.durablePending)).toMatchObject([
    { id: originalId, method: "POST", path: "/v1/sessions/01ARZ3NDEKTSV4RRFFQ69G5FAY/messages" },
  ]);
  const second = new RemoteApi(enrollment, { rpc }, bag.durablePending);
  bag.api = second;
  expect(second.hasPendingRequest(originalId)).toBe(true);
  expect(snapshot(runtime.pendingMutation)).toEqual({ id: originalId, code: "request_unknown" });
  expect(await runtime.retryPendingMutation()).toBeNull();
  expect(runtime.pendingMutation).toBeNull();
  expect(calls.filter((row) => row.method === "POST" && row.path.endsWith("/messages"))).toHaveLength(1);
  expect(calls.filter((row) => row.path === `/v1/requests/${originalId}`)).toHaveLength(1);
  expect(calls.some((row) => row.method === "POST" && row.id !== originalId)).toBe(false);
});

test("reconnect attempts stay inside the relay's ten handshakes a minute", () => {
  // Worst case for the budget: every attempt fails, so the delay only grows.
  let delay = 1000;
  let elapsed = 0;
  let attempts = 0;
  while (elapsed < 60_000) {
    attempts += 1;
    elapsed += delay;
    delay = nextRemoteRetry(delay, () => 0); // shortest jitter: the most attempts possible
  }
  expect(attempts).toBeLessThanOrEqual(10);
});

test("the delay grows to a cap and jitter keeps devices from lining up", () => {
  expect(nextRemoteRetry(1000, () => 0.5)).toBe(2000);
  expect(nextRemoteRetry(16_000, () => 0.5)).toBe(20_000);
  expect(nextRemoteRetry(20_000, () => 0.5)).toBe(20_000);
  // Never over the cap, never a hot loop under it.
  for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
    const value = nextRemoteRetry(8000, () => r);
    expect(value).toBeGreaterThanOrEqual(8000 * 1.6);
    expect(value).toBeLessThanOrEqual(20_000);
  }
});

test("a connection that comes back resets the delay", async () => {
  useEnrollmentDriver({ get: () => Promise.resolve(null), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { remoteRetryMs: number; tickRemote(): Promise<void> };
  internals.remoteRetryMs = 16_000;
  await internals.tickRemote();
  expect(internals.remoteRetryMs).toBe(1000);
});

/**
 * The regression this file is named for. A phone loses the link — the relay closes it, the Mac
 * goes away, the radio changes network — and nothing was typed afterwards. The page used to go
 * on showing a live conversation until the next tap failed, and only then start reconnecting.
 */
test("a link that ends with nobody touching the page brings the page back by itself", async () => {
  const remote = serveRemote({ answer: hostAnswers });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { tickRemote(): Promise<void>; timer: ReturnType<typeof setTimeout> | null };

  await internals.tickRemote();
  expect(runtime.connection).toBe("connected");
  const first = runtime.client;

  // Nothing here is a user: the socket ends the way a network ends one.
  remote.sockets[0]!.drop();
  expect(runtime.connection).not.toBe("connected");
  expect(runtime.client).toBeNull();
  expect(internals.timer).not.toBeNull();

  // What that timer runs. The old page short-circuited here — it still believed it was connected.
  await internals.tickRemote();
  expect(runtime.connection).toBe("connected");
  expect(runtime.client).not.toBe(first);
  expect(remote.sockets).toHaveLength(2);
});

/**
 * Coming back — from a locked screen, a tunnel, a frozen tab — is worth an attempt, but the relay
 * allows ten handshakes a minute and refuses the rest of them. So a wake-up takes the delay the
 * loop already owes, and only a page that has been away longer than that tries at once.
 */
test("a wake-up brings the next attempt forward but never past the delay the loop owes", () => {
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { nextAttemptAt: number; reconnectNow(): void };
  runtime.connection = "disconnected";

  internals.nextAttemptAt = Date.now() + 20_000;
  internals.reconnectNow();
  expect(internals.nextAttemptAt - Date.now()).toBeGreaterThan(19_000);

  // Frozen for an hour: it owes nothing, so it goes now.
  internals.nextAttemptAt = Date.now() - 3_600_000;
  internals.reconnectNow();
  expect(internals.nextAttemptAt - Date.now()).toBeLessThanOrEqual(0);
  runtime.destroy();
});

/** A connected page has nothing to reconnect to, and a relay handshake is not free. */
test("a wake-up on a live link costs nothing", () => {
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { nextAttemptAt: number; reconnectNow(): void };
  runtime.connection = "connected";
  internals.nextAttemptAt = Date.now() + 999_000;
  internals.reconnectNow();
  expect(internals.nextAttemptAt - Date.now()).toBeGreaterThan(900_000);
});

const INSTANCE = "a".repeat(32);
const botEvent = (seq: number, id: string, name: string, instance = INSTANCE) => ({
  type: "event" as const,
  event_instance_id: instance,
  seq,
  payload: { event: "bot.upsert" as const, occurred_at: "2026-09-23T00:00:00.000Z", ...aBot({ id, name }), deleted_at: null },
});
const snapshotAt = (request: RemoteRequest, instance: string, watermark: number): RemoteResponse => ({
  v: 1, id: request.id, status: 200,
  body: { ...emptySnapshot(), event_instance_id: instance, watermark_seq: watermark } as unknown as RuntimeSnapshot,
});

/** The list on a phone that just loaded says what the Mac's does, with no chat opened and no run read. */
test("a phone that just loaded knows which project sessions are at work", async () => {
  const run = anAgentRun({ session_id: "proj-1", partial: "看过了" });
  const asked: string[] = [];
  const remote = serveRemote({
    ready: () => ({ event_instance_id: INSTANCE, watermark_seq: 0 }),
    answer: (request) => {
      asked.push(request.path);
      if (request.path !== "/v1/snapshot") return hostAnswers(request);
      return { v: 1, id: request.id, status: 200, body: { ...snapshotAt(request, INSTANCE, 0).body as RuntimeSnapshot, sessions: [aProjectSession({ id: "proj-1" })], liveAgentRuns: [run] } };
    },
  });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);

  await (runtime as unknown as { tickRemote(): Promise<void> }).tickRemote();

  expect(runtime.connection).toBe("connected");
  expect(snapshot(runtime.snapshot.agentRuns["proj-1"])).toEqual(run);
  expect(asked.filter((path) => path.startsWith("/v1/project-sessions"))).toEqual([]);
});

/**
 * A phone that slept comes back to the Mac it left. It used to pull the whole snapshot again —
 * 1.6 MB on a real roster — plus every open transcript; the events it missed are a few KB.
 */
test("a phone back on the same Mac replays what it missed instead of the snapshot", async () => {
  const asked: Array<{ link: number; path: string; query?: Record<string, string> }> = [];
  const remote: ReturnType<typeof serveRemote> = serveRemote({
    ready: (link) => ({ event_instance_id: INSTANCE, watermark_seq: link === 0 ? 0 : 2 }),
    answer: (request) => {
      asked.push({ link: remote.sockets.length - 1, path: request.path, query: request.query });
      if (request.path === "/v1/snapshot") return snapshotAt(request, INSTANCE, 0);
      if (request.path === "/v1/events/catchup") {
        return { v: 1, id: request.id, status: 200, body: {
          event_instance_id: INSTANCE, watermark_seq: 2, resnapshot: false, events: [botEvent(2, "bot-c", "C")],
        } };
      }
      return hostAnswers(request);
    },
  });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { tickRemote(): Promise<void> };

  await internals.tickRemote();
  expect(runtime.connection).toBe("connected");
  remote.hosts[0]!.event(botEvent(1, "bot-b", "B"));
  // Events wait a moment to be applied together (`connection/event-inbox.ts`).
  (runtime as unknown as { connectionLoop: { flushEvents(): void } }).connectionLoop.flushEvents();
  expect(snapshot(runtime.snapshot.bots.map((bot) => bot.name))).toEqual(["B"]);

  remote.sockets[0]!.drop();
  await internals.tickRemote();
  expect(runtime.connection).toBe("connected");
  const second = asked.filter((row) => row.link === 1);
  expect(second.map((row) => row.path)).toContain("/v1/events/catchup");
  expect(second.map((row) => row.path)).not.toContain("/v1/snapshot");
  expect(second.find((row) => row.path === "/v1/events/catchup")?.query).toEqual({ event_instance_id: INSTANCE, after_seq: "1" });
  expect(snapshot(runtime.snapshot.bots.map((bot) => bot.name).sort())).toEqual(["B", "C"]);
});

test("phone catchup installs the persisted work answer after sleep without a live ask or another answer POST", async () => {
  const message = aMessage({ kind: "system", author: "bot-1", turn_id: "ended-turn", control: { kind: "work_question", work_item_id: "work-1", task_id: "plan-1", ticket_id: null, question: "哪一版？", offer: [] } });
  const answered = { ...message, control: { kind: "work_question" as const, work_item_id: "work-1", task_id: "plan-1", ticket_id: null, question: "哪一版？", offer: [] as [], answer: { body: " 第二版\n🦊 ", at: "2026-10-01T02:00:00Z", user_action_id: "saved-action", inbox_seq: 9 } } };
  const calls: RemoteRequest[] = [];
  const remote = serveRemote({
    ready: (link) => ({ event_instance_id: INSTANCE, watermark_seq: link === 0 ? 0 : 1 }),
    answer: (request) => {
      calls.push(request);
      if (request.path === "/v1/snapshot") return { v: 1, id: request.id, status: 200, body: { ...emptySnapshot(), sessions: [aDirect({ last_message: message })], messages: [message], event_instance_id: INSTANCE, watermark_seq: 0 } };
      if (request.path === "/v1/events/catchup") return { v: 1, id: request.id, status: 200, body: { event_instance_id: INSTANCE, watermark_seq: 1, resnapshot: false, events: [{ type: "event", event_instance_id: INSTANCE, seq: 1, payload: { ...answered, event: "message.upsert", occurred_at: "2026-10-01T02:00:00Z" } }] } };
      return hostAnswers(request);
    },
  });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime(); runtimes.push(runtime);
  const reconnect = Reflect.get(runtime, "tickRemote");
  await reconnect.call(runtime);
  expect(snapshot(runtime.snapshot.messages)).toEqual([message]);
  remote.sockets[0]!.drop();
  await reconnect.call(runtime);
  expect(snapshot(runtime.snapshot.messages)).toEqual([answered]);
  expect(snapshot(runtime.snapshot.sessions[0]?.last_message)).toEqual(answered);
  expect(snapshot(runtime.snapshot.turns)).toEqual([]);
  expect(calls.filter((row) => row.path === "/v1/events/catchup")).toHaveLength(1);
  expect(calls.filter((row) => row.path === "/v1/snapshot")).toHaveLength(1);
  expect(calls.filter((row) => row.method === "POST" && row.path.startsWith("/v1/"))).toEqual([]);
});

/** A restarted Mac is another event instance: there is nothing to replay, so the snapshot it is. */
test("a Mac that restarted is read again from its snapshot", async () => {
  const other = "b".repeat(32);
  const asked: Array<{ link: number; path: string }> = [];
  const remote: ReturnType<typeof serveRemote> = serveRemote({
    ready: (link) => ({ event_instance_id: link === 0 ? INSTANCE : other, watermark_seq: 0 }),
    answer: (request) => {
      const link = remote.sockets.length - 1;
      asked.push({ link, path: request.path });
      if (request.path === "/v1/snapshot") return snapshotAt(request, link === 0 ? INSTANCE : other, 0);
      return hostAnswers(request);
    },
  });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  const internals = runtime as unknown as { tickRemote(): Promise<void> };

  await internals.tickRemote();
  remote.hosts[0]!.event(botEvent(1, "bot-b", "B"));
  remote.sockets[0]!.drop();
  await internals.tickRemote();
  expect(runtime.connection).toBe("connected");
  const second = asked.filter((row) => row.link === 1).map((row) => row.path);
  expect(second).toContain("/v1/snapshot");
  expect(second).not.toContain("/v1/events/catchup");
  // The restarted Mac's snapshot is the truth now, not what the page held before.
  expect(snapshot(runtime.snapshot.bots)).toEqual([]);
});

/**
 * A phone's link drops often, and a Mac it cannot resume from sends its snapshot again, which holds
 * each conversation's last line only. The conversation on screen shrank to that line until its
 * history was read again, and a reader scrolled back was dropped at the newest line. It keeps its
 * lines, those paged back included, and goes on paging from where it was.
 */
function linesOver(link: (n: number) => { page: Message[]; next: string | null }) {
  const lines = Array.from({ length: 9 }, (_, i) => aMessage({ id: `m${i + 1}`, session_id: "proj-1", body: `line ${i + 1}`, created_at: `2026-09-19T02:0${i + 1}:00.000Z` }));
  const other = "b".repeat(32);
  const heldAtRead: string[][] = [];
  let runtime: MessengerRuntime | null = null;
  const remote: ReturnType<typeof serveRemote> = serveRemote({
    ready: (n) => ({ event_instance_id: n === 0 ? INSTANCE : other, watermark_seq: 0 }),
    answer: (request) => {
      const n = remote.sockets.length - 1;
      const instance = n === 0 ? INSTANCE : other;
      const ok = (body: unknown): RemoteResponse => ({ v: 1, id: request.id, status: 200, body: body as never });
      if (request.path === "/v1/snapshot") {
        // The roster's row carries the newest line, which a Mac's first page starts with.
        return ok({ ...(snapshotAt(request, instance, 0).body as RuntimeSnapshot), sessions: [aProjectSession({ id: "proj-1", last_message: n === 0 ? lines[5] : link(n).page[0] })] });
      }
      if (request.path === "/v1/sessions/proj-1/snapshot") {
        heldAtRead.push(runtime!.snapshot.messages.filter((m) => m.session_id === "proj-1").map((m) => m.id).sort());
        const first = n === 0 ? { page: [lines[5]!, lines[4]!, lines[3]!], next: "c4" } : link(n);
        return ok({ session: { ...aProjectSession({ id: "proj-1" }), messages: { items: first.page, next: first.next }, turns: [] }, judgements: [], event_instance_id: instance, watermark_seq: 0 });
      }
      if (request.path === "/v1/sessions/proj-1/messages" && request.query?.cursor === "c4") return ok({ items: [lines[2]!, lines[1]!], next: "c2" });
      return hostAnswers(request);
    },
  });
  restores.push(remote.restore);
  useEnrollmentDriver({ get: () => Promise.resolve(liveEnrollment), set: () => Promise.resolve() });
  runtime = new MessengerRuntime();
  runtimes.push(runtime);
  return { lines, heldAtRead, remote, runtime };
}

async function settled(probe: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !probe(); i++) await new Promise((done) => setTimeout(done, 5));
}

const heldIds = (runtime: MessengerRuntime) => snapshot(runtime.snapshot.messages).filter((m) => m.session_id === "proj-1").map((m) => m.id).sort();

test("a link that comes back to a snapshot keeps the conversation on screen, lines paged back included", async () => {
  // Back on a restarted Mac: one line came meanwhile, and the first page reaches into what is held.
  const { lines, heldAtRead, remote, runtime } = linesOver(() => ({ page: [lines[6]!, lines[5]!, lines[4]!], next: "c5" }));
  const internals = runtime as unknown as { tickRemote(): Promise<void> };
  await internals.tickRemote();
  await runtime.selectSession("proj-1");
  await runtime.loadOlderMessages("proj-1");
  expect(heldIds(runtime)).toEqual(["m2", "m3", "m4", "m5", "m6"]);
  expect(runtime.sessionView("proj-1").messageNext).toBe("c2");

  remote.sockets[0]!.drop();
  await internals.tickRemote();
  await settled(() => heldAtRead.length === 2 && !runtime.sessionView("proj-1").historyLoading);
  expect(runtime.connection).toBe("connected");
  // While its history is read again, the conversation still holds what it showed.
  expect(heldAtRead[1]).toEqual(["m2", "m3", "m4", "m5", "m6"]);
  expect(heldIds(runtime)).toEqual(["m2", "m3", "m4", "m5", "m6", "m7"]);
  expect(runtime.sessionView("proj-1").messageNext).toBe("c2");
  expect(runtime.sessionView("proj-1").kept).toBe(undefined);
});

test("a first page that does not reach what is held after a link comes back replaces it", async () => {
  // More than a page came meanwhile: nothing held is known to follow on from it.
  const { lines, remote, runtime } = linesOver(() => ({ page: [lines[8]!, lines[7]!, lines[6]!], next: "c7" }));
  const internals = runtime as unknown as { tickRemote(): Promise<void> };
  await internals.tickRemote();
  await runtime.selectSession("proj-1");
  await runtime.loadOlderMessages("proj-1");
  remote.sockets[0]!.drop();
  await internals.tickRemote();
  await settled(() => heldIds(runtime).includes("m9") && !runtime.sessionView("proj-1").historyLoading);
  expect(heldIds(runtime)).toEqual(["m7", "m8", "m9"]);
  expect(runtime.sessionView("proj-1").messageNext).toBe("c7");
});

/**
 * A file to the file drop takes seconds over the relay, and the composer had nothing to show for
 * them. The conversation now carries how far its files have gone, from the link's own count.
 */
test("a remote send carries its upload's progress on the conversation until it lands", async () => {
  const bytes = new Uint8Array(96 * 1024).fill(7);
  const file = new File([bytes], "clip.mp4", { type: "video/mp4" });
  const relay = fakeHost({
    answer: (request) => {
      const declared = (request.body?.files as Array<{ filename: string; size: number; sha256: string }> | undefined)?.[0];
      if (!request.path.endsWith("/messages") || !declared) return null;
      return { v: 1, id: request.id, status: 202, body: { state: "upload_open" }, upload: { files: [{ ...declared, streamId: 1 }] } };
    },
  });
  // The upload's pace on a clock of the test's own, as transport.spec.ts paces it. On the wall clock
  // a runner slower than the pace (sealing a 32 KiB chunk took ~24 ms of its 36 ms on a fast Mac,
  // more on CI's macOS and Windows) never had to wait between chunks, so the poll below never ran
  // until the last one had left.
  const clock = { now: 1_000_000 };
  const api = new RemoteApi(liveEnrollment, {
    socketFactory: () => relay.socket as unknown as WebSocket,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
  });
  await api.connect(() => undefined);
  const runtime = new MessengerRuntime();
  runtimes.push(runtime);
  (runtime as unknown as { api: RemoteApi | null }).api = api;
  const view = runtime.sessionView("filedrop");

  const sending = runtime.send({ sessionId: "filedrop", attachments: [file] });
  const seen: number[] = [];
  for (let i = 0; i < 2000 && relay.chunks.at(-1)?.eof !== true; i++) {
    if (view.upload) seen.push(view.upload.loaded);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(view.sending).toBe(true);
  expect(snapshot(view.upload?.files)).toEqual([file]);
  expect(view.upload?.loaded).toBe(bytes.length);
  // Seen part of the way along, not only at the end.
  expect(seen.some((loaded) => loaded > 0 && loaded < bytes.length)).toBe(true);

  const [posted] = relay.requests.filter((request) => request.path.endsWith("/messages"));
  relay.respond({ v: 1, id: posted!.id, status: 201, body: { id: "msg-1", session_id: "filedrop", body: "" } });
  expect(await sending).toBe(true);
  expect(view.sending).toBe(false);
  expect(view.upload).toBeNull();
  api.close();
});
