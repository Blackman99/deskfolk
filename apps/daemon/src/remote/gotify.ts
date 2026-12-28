/**
 * Self-hosted Gotify outbound push delivery.
 *
 * Delivers detailed notifications (Bot/session title, status, short excerpt) directly from the
 * execution host to the user's own Gotify server over HTTPS, with a `client::notification` click
 * URL pointing straight at the relevant conversation (`<relay_origin>/?s=<session_id>`) or email
 * thread (`<relay_origin>/?o=mail&k=<thread_id>`).
 */
import {
  USER_MEMBER,
  type ClientEvent,
  type GotifyTestResponse,
  type NotificationItem,
  type NotificationKind,
} from "@real-bot/protocol";
import { getProxyForUrl } from "proxy-from-env";
import { HttpError } from "../errors";
import { ulid } from "../ids";
import { truncateCodePoints } from "../notification-policy";
import {
  BATCH_ITEM_LIMIT,
  BATCHING_WINDOW_MS,
  DELIVERY_ABSOLUTE_DEADLINE_MS,
  isQuietHoursActive,
  MAX_DELIVERY_ATTEMPTS,
  nextQuietHoursEndMs,
} from "../notifications";
import type { Store } from "../store";
import { GOTIFY_RECEIVER_ID } from "../store/gotify";

export const GOTIFY_SEND_INTERVAL_MS = 10_000;
export const GOTIFY_TEST_RATE_LIMIT_MS = 10_000;
export const GOTIFY_REQUEST_TIMEOUT_MS = 10_000;
const GOTIFY_CHANNEL = "gotify" as const;

export type GotifyFetch = (
  input: string | URL,
  init?: RequestInit & { proxy?: string },
) => Promise<Response>;

export type GotifyPushServiceOptions = {
  store: Store;
  fetch?: GotifyFetch;
  now?: () => number;
};

type GotifyDeliveryRow = {
  delivery_id: string;
  batch_key: string;
  state: string;
  attempt: number;
  absolute_expires_at: number;
  next_attempt_at: number | null;
};

export type GotifyMessagePayload = {
  title: string;
  message: string;
  priority: number;
  extras?: {
    "client::notification": {
      click: { url: string };
    };
  };
};

function kindRank(kind: NotificationKind): number {
  if (kind === "approval") return 1;
  if (kind === "ask") return 2;
  if (kind === "failure" || kind === "interrupted") return 3;
  return 4;
}

function priorityForKind(kind: NotificationKind): number {
  if (kind === "approval" || kind === "ask") return 8;
  if (kind === "failure" || kind === "interrupted") return 6;
  return 5;
}

export function pickPrimaryNotification(items: readonly NotificationItem[]): NotificationItem {
  return [...items].sort((a, b) => {
    const rankDiff = kindRank(a.kind) - kindRank(b.kind);
    if (rankDiff !== 0) return rankDiff;
    return b.ordinal - a.ordinal;
  })[0]!;
}

/**
 * Resolves the deep-link URL for a notification's target.
 * - Mail notifications jump straight to their email thread (`/?o=mail&k=<thread_id>`), or Mail (`/?o=mail`)
 *   if no valid thread id is attached. Reuses `k` so it passes the relay edge's `s|o|b|a|k` query rule.
 * - Bot↔Bot direct sessions are not top-level sidebar items, so they jump to their `origin_session_id`
 *   when one exists; regular direct, group and project sessions open straight via `/?s=<session_id>`.
 */
export function resolveGotifyClickUrl(
  store: Store,
  target:
    | Pick<NotificationItem, "kind" | "session_id" | "target">
    | string
    | null
    | undefined,
  relayOrigin: string | null,
): string | null {
  if (!relayOrigin) return null;
  const base = relayOrigin.replace(/\/+$/, "");
  if (target && typeof target === "object") {
    const mailThreadId = target.target?.mail_thread_id?.trim() || null;
    if (mailThreadId && /^[0-9A-Za-z._-]+$/.test(mailThreadId)) {
      return `${base}/?o=mail&k=${encodeURIComponent(mailThreadId)}`;
    }
    if (target.kind === "mail") {
      return `${base}/?o=mail`;
    }
  }
  const sessionId = typeof target === "string" ? target : target?.session_id;
  if (!sessionId) return `${base}/`;
  let targetSessionId = sessionId;
  const session = store.db
    .query<{ kind: string; origin_session_id: string | null }, [string]>(
      "SELECT kind, origin_session_id FROM sessions WHERE id = ?",
    )
    .get(sessionId);
  if (session?.kind === "direct" && session.origin_session_id) {
    const userPresent = Boolean(
      store.db
        .query("SELECT 1 FROM session_participants WHERE session_id = ? AND member = ? AND left_at IS NULL")
        .get(sessionId, USER_MEMBER),
    );
    if (!userPresent) {
      targetSessionId = session.origin_session_id;
    }
  }
  return `${base}/?s=${encodeURIComponent(targetSessionId)}`;
}

export function renderGotifyPayload(
  store: Store,
  items: readonly NotificationItem[],
  relayOrigin: string | null,
): GotifyMessagePayload {
  const primary = pickPrimaryNotification(items);
  const title = truncateCodePoints(primary.display.title || "Deskfolk", 80);
  const summary = truncateCodePoints(primary.display.summary || "有待处理事项，打开查看", 140);
  const message = items.length > 1 ? `${summary}（等 ${items.length} 项）` : summary;
  const clickUrl = resolveGotifyClickUrl(store, primary, relayOrigin);
  return {
    title,
    message,
    priority: priorityForKind(primary.kind),
    ...(clickUrl ? { extras: { "client::notification": { click: { url: clickUrl } } } } : {}),
  };
}

function renderTestPayload(relayOrigin: string | null): GotifyMessagePayload {
  const clickUrl = relayOrigin ? `${relayOrigin.replace(/\/+$/, "")}/` : null;
  return {
    title: "Deskfolk",
    message: "这是一条 Gotify 测试通知",
    priority: 5,
    ...(clickUrl ? { extras: { "client::notification": { click: { url: clickUrl } } } } : {}),
  };
}

export class GotifyPushService {
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDueAt: number | undefined;
  private inFlight: AbortController | undefined;
  private lastTestAt = 0;
  private closed = false;

  constructor(private readonly options: GotifyPushServiceOptions) {}

  now(): number {
    return this.options.now?.() ?? Date.now();
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    this.inFlight?.abort("closed");
    this.inFlight = undefined;
  }

  abortPending(): void {
    this.clearTimers();
    this.inFlight?.abort("config_changed");
    this.inFlight = undefined;
    this.options.store.db.run(
      `UPDATE notification_deliveries SET state = 'suppressed', next_attempt_at = NULL
       WHERE receiver_id = ? AND channel = ? AND state IN ('pending', 'retry_wait', 'unknown')`,
      [GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL],
    );
  }

  private clearTimers(): void {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = undefined;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.retryDueAt = undefined;
  }

  recoverScheduled(): void {
    if (this.closed) return;
    const now = this.now();
    this.reconcileDeliveries(now);
    const config = this.options.store.getGotifyConfig();
    if (!config.enabled || !config.server_url) return;
    const row = this.options.store.db
      .query<{ next_attempt_at: number | null }, [string, string, number]>(
        `SELECT next_attempt_at FROM notification_deliveries
         WHERE receiver_id = ? AND channel = ? AND state IN ('pending', 'retry_wait', 'unknown')
           AND absolute_expires_at > ?
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL, now);
    if (!row) return;
    const devRow = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID);
    const due = Math.max(now, row.next_attempt_at ?? now, devRow?.next_send_at ?? now);
    this.scheduleRetryAt(due);
  }

  notify(event: ClientEvent): void {
    if (this.closed) return;
    if (event.event !== "notification.upsert") return;
    const config = this.options.store.getGotifyConfig();
    if (!config.enabled || !config.server_url) return;
    if (this.batchTimer) return;
    this.batchTimer = setTimeout(() => {
      this.batchTimer = undefined;
      void this.flush().catch(() => undefined);
    }, BATCHING_WINDOW_MS);
  }

  async flush(): Promise<void> {
    if (this.closed) return;
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = undefined;
    }
    await this.deliverPending(true);
  }

  async test(): Promise<GotifyTestResponse> {
    const now = this.now();
    const config = await this.options.store.getGotifyConfigHydrated();
    if (!config.server_url) {
      throw new HttpError(409, "gotify_not_configured", "Gotify server URL is required before sending a test");
    }
    const token = await this.options.store.getGotifyToken();
    if (!token) {
      throw new HttpError(409, "gotify_token_required", "Gotify app token is required before sending a test");
    }
    if (now - this.lastTestAt < GOTIFY_TEST_RATE_LIMIT_MS) {
      throw new HttpError(429, "rate_limited", "test notification rate limited to once per 10 seconds");
    }
    this.lastTestAt = now;

    const payload = renderTestPayload(config.relay_origin);
    const outcome = await this.postMessage(config.server_url, token, payload, false);
    if (outcome.ok) {
      this.options.store.setGotifyDiagnostics("accepted");
      return { ok: true, status: "accepted" };
    }
    const errorCode = outcome.aborted ? "aborted" : outcome.errorCode;
    this.options.store.setGotifyDiagnostics(errorCode);
    if (errorCode === "auth_failed") {
      throw new HttpError(401, "gotify_auth_failed", "Gotify rejected the app token");
    }
    if (errorCode === "timeout") {
      throw new HttpError(504, "timeout", "Gotify server request timed out");
    }
    throw new HttpError(502, errorCode, `Gotify request failed (${errorCode})`);
  }

  private scheduleRetryAt(at: number): void {
    if (this.closed) return;
    const now = this.now();
    const due = Math.max(at, now);
    if (this.retryDueAt !== undefined && this.retryDueAt <= due && this.retryDueAt > now && this.retryTimer) {
      return;
    }
    this.retryDueAt = due;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = Math.max(1, due - now);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.retryDueAt = undefined;
      void this.deliverPending().catch(() => undefined);
    }, delay);
  }

  private reconcileDeliveries(now: number): void {
    this.options.store.db.run(
      `UPDATE notification_deliveries SET state = 'expired', error_code = 'expired', next_attempt_at = NULL
       WHERE receiver_id = ? AND channel = ? AND state IN ('pending', 'retry_wait', 'unknown')
         AND absolute_expires_at <= ?`,
      [GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL, now],
    );
    const stranded = this.options.store.db
      .query<GotifyDeliveryRow, [string, string]>(
        `SELECT delivery_id, batch_key, state, attempt, absolute_expires_at, next_attempt_at
         FROM notification_deliveries
         WHERE receiver_id = ? AND channel = ? AND state = 'claimed'`,
      )
      .all(GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL);
    for (const row of stranded) {
      if (this.inFlight) continue;
      if (now >= row.absolute_expires_at || row.attempt + 1 >= MAX_DELIVERY_ATTEMPTS) {
        this.options.store.db.run(
          "UPDATE notification_deliveries SET state = ?, error_code = 'unknown' WHERE delivery_id = ? AND state = 'claimed'",
          [now >= row.absolute_expires_at ? "expired" : "unknown", row.delivery_id],
        );
        continue;
      }
      const nextSend = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)?.next_send_at ?? now;
      this.options.store.db.run(
        `UPDATE notification_deliveries
         SET state = 'unknown', error_code = 'unknown', next_attempt_at = ?
         WHERE delivery_id = ? AND state = 'claimed'`,
        [Math.max(now, nextSend), row.delivery_id],
      );
    }
  }

  private ensureDeviceRow(): void {
    const existing = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID);
    if (existing) return;
    const maxOrdinal =
      this.options.store.db
        .query<{ max_ord: number | null }, []>("SELECT MAX(ordinal) as max_ord FROM notifications")
        .get()?.max_ord ?? 0;
    this.options.store.db.run(
      `INSERT OR IGNORE INTO notification_devices (receiver_id, revision, enabled, sound, preview, badge, push_generation, planned_ordinal)
       VALUES (?, 1, 1, 'default', 'reply_excerpt', 0, 1, ?)`,
      [GOTIFY_RECEIVER_ID, maxOrdinal],
    );
  }

  private loadDueDelivery(now: number): GotifyDeliveryRow | null {
    return (
      this.options.store.db
        .query<GotifyDeliveryRow, [string, string, number]>(
          `SELECT delivery_id, batch_key, state, attempt, absolute_expires_at, next_attempt_at
           FROM notification_deliveries
           WHERE receiver_id = ? AND channel = ? AND state IN ('pending', 'retry_wait', 'unknown')
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL, now) ?? null
    );
  }

  private activeBatch(): GotifyDeliveryRow | null {
    return (
      this.options.store.db
        .query<GotifyDeliveryRow, [string, string]>(
          `SELECT delivery_id, batch_key, state, attempt, absolute_expires_at, next_attempt_at
           FROM notification_deliveries
           WHERE receiver_id = ? AND channel = ? AND state IN ('pending', 'retry_wait', 'claimed', 'unknown')
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL) ?? null
    );
  }

  private selectCandidates(now: number, skipBatchWindow: boolean): { items: NotificationItem[]; nextCheckAt: number | null } {
    this.ensureDeviceRow();
    const devRow = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)!;
    const policy = this.options.store.getNotificationPolicy();
    const plannedOrdinal = devRow.planned_ordinal;

    const rows = this.options.store.db
      .query<
        { id: string; ordinal: number; kind: NotificationKind; session_id: string | null; created_at: string; read_at: string | null; action_state: string },
        [number, number]
      >(
        `SELECT id, ordinal, kind, session_id, created_at, read_at, action_state
         FROM notifications
         WHERE ordinal > ? AND (read_at IS NULL OR action_state = 'open')
         ORDER BY ordinal ASC
         LIMIT ?`,
      )
      .all(plannedOrdinal, BATCH_ITEM_LIMIT);

    const items: NotificationItem[] = [];
    let watermark = plannedOrdinal;
    let minDeferredOrdinal = Infinity;
    let nextCheckAt: number | null = null;

    for (const row of rows) {
      if (!policy.categories[row.kind]) {
        if (minDeferredOrdinal === Infinity) watermark = row.ordinal;
        continue;
      }
      if ((row.kind === "reply" || row.kind === "routine_result") && row.session_id) {
        if (this.options.store.getSessionNotificationPreference(row.session_id).muted) {
          if (minDeferredOrdinal === Infinity) watermark = row.ordinal;
          continue;
        }
      }
      const createdMs = Date.parse(row.created_at);
      if (!skipBatchWindow && Number.isFinite(createdMs) && now - createdMs < BATCHING_WINDOW_MS) {
        minDeferredOrdinal = Math.min(minDeferredOrdinal, row.ordinal);
        nextCheckAt = createdMs + BATCHING_WINDOW_MS;
        break;
      }
      if (row.action_state === "none" && Number.isFinite(createdMs) && now - createdMs > DELIVERY_ABSOLUTE_DEADLINE_MS) {
        if (minDeferredOrdinal === Infinity) watermark = row.ordinal;
        continue;
      }
      const hydrated = this.options.store.getNotification(row.id);
      if (hydrated) items.push(hydrated);
    }

    if (items.length === 0) {
      const targetOrdinal =
        minDeferredOrdinal < Infinity ? Math.min(watermark, minDeferredOrdinal - 1) : watermark;
      if (targetOrdinal > plannedOrdinal) {
        this.options.store.db.run(
          "UPDATE notification_devices SET planned_ordinal = ? WHERE receiver_id = ? AND planned_ordinal < ?",
          [targetOrdinal, GOTIFY_RECEIVER_ID, targetOrdinal],
        );
      }
    }

    return { items, nextCheckAt };
  }

  private loadEligibleDeliveryItems(deliveryId: string): NotificationItem[] {
    const policy = this.options.store.getNotificationPolicy();
    const rows = this.options.store.db
      .query<{ id: string; kind: NotificationKind; session_id: string | null; read_at: string | null; action_state: string }, [string]>(
        `SELECT n.id, n.kind, n.session_id, n.read_at, n.action_state
         FROM notification_delivery_items di
         JOIN notifications n ON n.id = di.notification_id
         WHERE di.delivery_id = ?`,
      )
      .all(deliveryId);
    const eligible: NotificationItem[] = [];
    for (const row of rows) {
      if (!policy.categories[row.kind]) continue;
      if ((row.kind === "reply" || row.kind === "routine_result") && row.session_id) {
        if (this.options.store.getSessionNotificationPreference(row.session_id).muted) continue;
      }
      if (row.read_at !== null && row.action_state !== "open") continue;
      const item = this.options.store.getNotification(row.id);
      if (item) eligible.push(item);
    }
    return eligible;
  }

  private async deliverPending(skipBatchWindow = false): Promise<void> {
    if (this.closed || this.inFlight) return;
    const now = this.now();
    this.reconcileDeliveries(now);

    const config = await this.options.store.getGotifyConfigHydrated();
    if (!config.enabled || !config.server_url) return;
    const token = await this.options.store.getGotifyToken();
    if (!token) {
      this.options.store.setGotifyDiagnostics("token_missing");
      return;
    }

    this.ensureDeviceRow();
    const devRow = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)!;
    if (devRow.last_attempt_at && now < (devRow.next_send_at ?? 0)) {
      this.scheduleRetryAt(devRow.next_send_at ?? now);
      return;
    }

    const policy = this.options.store.getNotificationPolicy();
    if (isQuietHoursActive(policy, new Date(now))) {
      const quietEnd = nextQuietHoursEndMs(policy, new Date(now));
      if (quietEnd) this.scheduleRetryAt(quietEnd);
      return;
    }

    let delivery = this.loadDueDelivery(now);
    if (!delivery) {
      const existing = this.activeBatch();
      if (existing) {
        if (existing.next_attempt_at) this.scheduleRetryAt(existing.next_attempt_at);
        return;
      }
      const { items, nextCheckAt } = this.selectCandidates(now, skipBatchWindow);
      if (items.length === 0) {
        if (nextCheckAt) this.scheduleRetryAt(nextCheckAt);
        return;
      }
      const deliveryId = ulid();
      const absExpiresAt = now + DELIVERY_ABSOLUTE_DEADLINE_MS;
      const maxOrdinal = Math.max(...items.map((item) => item.ordinal));
      const batchKey = `batch:${deliveryId}`;
      this.options.store.transaction(() => {
        this.options.store.db.run(
          `INSERT INTO notification_deliveries (
            delivery_id, receiver_id, channel, batch_key, upper_ordinal, click_ref,
            state, attempt, next_attempt_at, absolute_expires_at, claim_token,
            claim_expires_at, push_generation, trust_generation, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, NULL, NULL, 1, 1, ?)`,
          [deliveryId, GOTIFY_RECEIVER_ID, GOTIFY_CHANNEL, batchKey, maxOrdinal, ulid(), now, absExpiresAt, now],
        );
        for (const item of items) {
          this.options.store.db.run(
            "INSERT OR IGNORE INTO notification_delivery_items (delivery_id, notification_id) VALUES (?, ?)",
            [deliveryId, item.id],
          );
        }
        this.options.store.db.run(
          "UPDATE notification_devices SET planned_ordinal = ? WHERE receiver_id = ? AND planned_ordinal < ?",
          [maxOrdinal, GOTIFY_RECEIVER_ID, maxOrdinal],
        );
      });
      delivery = {
        delivery_id: deliveryId,
        batch_key: batchKey,
        state: "pending",
        attempt: 0,
        absolute_expires_at: absExpiresAt,
        next_attempt_at: now,
      };
    }

    if (now > delivery.absolute_expires_at) {
      this.options.store.db.run(
        "UPDATE notification_deliveries SET state = 'expired', error_code = 'expired' WHERE delivery_id = ? AND state IN ('pending', 'retry_wait', 'unknown')",
        [delivery.delivery_id],
      );
      return;
    }

    const eligibleItems = this.loadEligibleDeliveryItems(delivery.delivery_id);
    if (eligibleItems.length === 0) {
      this.options.store.db.run(
        "UPDATE notification_deliveries SET state = 'suppressed' WHERE delivery_id = ? AND state IN ('pending', 'retry_wait', 'unknown')",
        [delivery.delivery_id],
      );
      return;
    }

    const slot = this.options.store.db.run(
      `UPDATE notification_devices SET last_attempt_at = ?, next_send_at = ?
       WHERE receiver_id = ? AND (last_attempt_at IS NULL OR ? >= next_send_at)`,
      [now, now + GOTIFY_SEND_INTERVAL_MS, GOTIFY_RECEIVER_ID, now],
    );
    if (slot.changes === 0) {
      this.scheduleRetryAt(this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)?.next_send_at ?? now);
      return;
    }

    const claimed = this.options.store.db.run(
      "UPDATE notification_deliveries SET state = 'claimed' WHERE delivery_id = ? AND state IN ('pending', 'retry_wait', 'unknown')",
      [delivery.delivery_id],
    );
    if (claimed.changes === 0) return;

    const payload = renderGotifyPayload(this.options.store, eligibleItems, config.relay_origin);
    const outcome = await this.postMessage(config.server_url, token, payload);
    const postNow = this.now();

    if (outcome.aborted) {
      this.options.store.db.run(
        "UPDATE notification_deliveries SET state = 'failed', error_code = 'aborted', next_attempt_at = NULL WHERE delivery_id = ? AND state = 'claimed'",
        [delivery.delivery_id],
      );
      return;
    }

    if (outcome.ok) {
      this.options.store.transaction(() => {
        this.options.store.db.run(
          "UPDATE notification_deliveries SET state = 'accepted', attempt = attempt + 1, error_code = NULL, next_attempt_at = NULL WHERE delivery_id = ? AND state = 'claimed'",
          [delivery.delivery_id],
        );
        this.options.store.setGotifyDiagnostics("accepted");
      });
      // Check if more notifications arrived while this batch was in flight.
      const pendingMore = this.options.store.db
        .query<{ one: number }, [number]>(
          "SELECT 1 AS one FROM notifications WHERE ordinal > ? AND (read_at IS NULL OR action_state = 'open') LIMIT 1",
        )
        .get(this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)?.planned_ordinal ?? 0);
      if (pendingMore) {
        const nextSlot = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID)?.next_send_at ?? postNow;
        this.scheduleRetryAt(nextSlot);
      }
      return;
    }

    this.options.store.setGotifyDiagnostics(outcome.errorCode);
    if (!outcome.retryable) {
      this.options.store.db.run(
        "UPDATE notification_deliveries SET state = 'failed', attempt = attempt + 1, error_code = ?, next_attempt_at = NULL WHERE delivery_id = ? AND state = 'claimed'",
        [outcome.errorCode, delivery.delivery_id],
      );
      return;
    }

    const nextAttempt = delivery.attempt + 1;
    const backoff = outcome.retryAfterMs ?? (nextAttempt === 1 ? 5_000 : 20_000);
    const postDev = this.options.store.getNotificationDeviceRow(GOTIFY_RECEIVER_ID);
    const nextAttemptAt = Math.max(postNow + backoff, postDev?.next_send_at ?? postNow);
    const exhausted = nextAttempt >= MAX_DELIVERY_ATTEMPTS || nextAttemptAt > delivery.absolute_expires_at;
    this.options.store.db.run(
      `UPDATE notification_deliveries
       SET state = ?, attempt = ?, error_code = ?, next_attempt_at = ?
       WHERE delivery_id = ? AND state = 'claimed'`,
      [exhausted ? "failed" : "retry_wait", nextAttempt, outcome.errorCode, exhausted ? null : nextAttemptAt, delivery.delivery_id],
    );
    if (!exhausted) {
      this.scheduleRetryAt(nextAttemptAt);
    }
  }

  private async postMessage(
    serverUrl: string,
    token: string,
    payload: GotifyMessagePayload,
    trackInFlight = true,
  ): Promise<
    | { ok: true; aborted?: false }
    | { ok: false; aborted: true }
    | { ok: false; aborted?: false; errorCode: string; retryable: boolean; retryAfterMs?: number }
  > {
    const endpoint = `${serverUrl.replace(/\/+$/, "")}/message`;
    const controller = new AbortController();
    if (trackInFlight) this.inFlight = controller;
    const timeoutId = setTimeout(() => controller.abort("timeout"), GOTIFY_REQUEST_TIMEOUT_MS);
    try {
      const fetchFn: GotifyFetch = this.options.fetch ?? ((input, init) => fetch(input, init));
      const proxy = this.options.fetch ? undefined : (getProxyForUrl(endpoint) || undefined);
      const response = await fetchFn(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Gotify-Key": token,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
        ...(proxy ? { proxy } : {}),
      });
      if (response.status >= 200 && response.status < 300) {
        return { ok: true };
      }
      if (response.status === 401 || response.status === 403) {
        return { ok: false, errorCode: "auth_failed", retryable: false };
      }
      if (response.status === 429) {
        const header = response.headers.get("Retry-After");
        const seconds = header ? Number(header) : NaN;
        const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 5_000;
        return { ok: false, errorCode: "http_429", retryable: true, retryAfterMs };
      }
      if (response.status >= 500) {
        return { ok: false, errorCode: `http_${response.status}`, retryable: true };
      }
      return { ok: false, errorCode: `http_${response.status}`, retryable: false };
    } catch (error) {
      const reason = controller.signal.reason;
      if (reason === "closed" || reason === "config_changed") {
        return { ok: false, aborted: true };
      }
      if (reason === "timeout" || (error instanceof Error && error.name === "AbortError")) {
        return { ok: false, errorCode: "timeout", retryable: true };
      }
      return { ok: false, errorCode: "network_error", retryable: true };
    } finally {
      clearTimeout(timeoutId);
      if (trackInFlight && this.inFlight === controller) {
        this.inFlight = undefined;
      }
    }
  }
}
