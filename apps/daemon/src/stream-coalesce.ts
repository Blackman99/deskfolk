/**
 * Leading + trailing coalescer for high-frequency streaming partial updates (ADR 0122).
 *
 * - First push in a quiet window flushes immediately (0 ms added TTFT).
 * - Rapid subsequent pushes within `intervalMs` overwrite a single pending value and schedule one
 *   trailing flush.
 * - Non-partial transitions call `takePending(key)` (to merge into their own single write) or
 *   `cancel(key)` (when clearing `partial: null` or ending a run) so ordering is preserved and no
 *   stale timer fires after completion.
 */
export const PARTIAL_FLUSH_MS = 120;

/** Max streamed `turns.partial_text` code points persisted/broadcast per chunk; `live.partial` keeps full text. */
export const BOT_PARTIAL_MAX = 8_000;

/**
 * Keeps the trailing `max` Unicode code points of `text`, prefixed with `…` when truncated.
 * Preserves live tail updates for replies longer than `max` without splitting UTF-16 surrogate pairs.
 */
export function clipTailCodePoints(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let count = 0;
  let idx = text.length;
  while (idx > 0 && count < max) {
    idx -= 1;
    const code = text.charCodeAt(idx);
    if (code >= 0xdc00 && code <= 0xdfff && idx > 0) {
      const prev = text.charCodeAt(idx - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) idx -= 1;
    }
    count += 1;
  }
  return idx === 0 ? text : `…${text.slice(idx)}`;
}

type Slot<V> = {
  lastFlushAt: number;
  hasPending: boolean;
  pending: V | undefined;
  timer: ReturnType<typeof setTimeout> | null;
};

export class PartialCoalescer<K, V> {
  private readonly slots = new Map<K, Slot<V>>();

  constructor(
    private readonly emit: (key: K, value: V) => void,
    private readonly intervalMs: number = PARTIAL_FLUSH_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  push(key: K, value: V): void {
    const t = this.now();
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { lastFlushAt: -Infinity, hasPending: false, pending: undefined, timer: null };
      this.slots.set(key, slot);
    }
    const elapsed = t - slot.lastFlushAt;
    if (elapsed >= this.intervalMs && slot.timer === null) {
      slot.lastFlushAt = t;
      slot.hasPending = false;
      slot.pending = undefined;
      this.emit(key, value);
      return;
    }
    slot.hasPending = true;
    slot.pending = value;
    if (slot.timer === null) {
      const wait = Math.max(0, this.intervalMs - elapsed);
      slot.timer = setTimeout(() => this.fire(key), wait);
      slot.timer.unref?.();
    }
  }

  /** Returns and clears any coalesced pending value without firing `emit`, for merging into another write. */
  takePending(key: K): { found: true; value: V } | { found: false } {
    const slot = this.slots.get(key);
    if (!slot) return { found: false };
    if (slot.timer !== null) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    if (!slot.hasPending) return { found: false };
    const value = slot.pending as V;
    slot.hasPending = false;
    slot.pending = undefined;
    slot.lastFlushAt = this.now();
    return { found: true, value };
  }

  /** Synchronously emits any pending value for `key` and clears its timer. */
  flush(key: K): void {
    const taken = this.takePending(key);
    if (taken.found) this.emit(key, taken.value);
  }

  /** Drops any pending update and cancels the timer for `key`. */
  cancel(key: K): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.timer !== null) clearTimeout(slot.timer);
    this.slots.delete(key);
  }

  /** Drops all pending updates and cancels every timer. */
  cancelAll(): void {
    for (const slot of this.slots.values()) {
      if (slot.timer !== null) clearTimeout(slot.timer);
    }
    this.slots.clear();
  }

  private fire(key: K): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    slot.timer = null;
    if (!slot.hasPending) return;
    const value = slot.pending as V;
    slot.hasPending = false;
    slot.pending = undefined;
    slot.lastFlushAt = this.now();
    this.emit(key, value);
  }
}
