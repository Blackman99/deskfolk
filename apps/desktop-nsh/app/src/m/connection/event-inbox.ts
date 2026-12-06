/**
 * What comes off the event socket waits here a moment and is applied together (ADR 0107 addendum
 * 86). Every event used to be applied the moment its frame arrived, each one a round of every
 * derived value and every row that reads the snapshot: about 10 ms an event in a window with a few
 * conversations open. With Bots at work that is tens of events a second, and NSH's engine handles
 * every message already queued before it commits a frame, runs a timer or collects garbage: once
 * the events took longer than the time between them, it never got there. The window stopped
 * drawing while its queued changes grew by 13 MB a second, to more than a gigabyte, and the buffers
 * that finally carried them kept that size.
 *
 * Now a frame is only read and checked against the cursor as it comes (`EventSync` stays exact, a
 * gap still drops the link at once), and what it carries waits for the next turn of the engine:
 * every event and stream frame that came by then is applied in its order, in one `batch`, so what
 * reads the snapshot runs once for all of them.
 */
import { batch } from "nsh";

/** How long the first frame waits for others: about a display frame. */
export const INBOX_MS = 16;

export class EventInbox {
  private items: Array<() => void> = [];
  private owner: object | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * `current(owner)`: whether that link is still the one whose frames apply. `fail` hears what a
   * frame threw; by default it is thrown again on a turn of its own, so it surfaces as an uncaught
   * error without stopping whoever flushed (a connection's reset flushes before it reads the cursor).
   */
  constructor(
    private readonly current: (owner: object) => boolean,
    private readonly delayMs: number = INBOX_MS,
    private readonly fail: (error: unknown) => void = (error) => {
      setTimeout(() => {
        throw error;
      }, 0);
    },
  ) {}

  /** How many frames wait. */
  get size(): number {
    return this.items.length;
  }

  /** Queues what a frame of `owner`'s link does; what another link left goes first. */
  push(owner: object, apply: () => void): void {
    if (this.owner !== owner) this.flush();
    this.owner = owner;
    this.items.push(apply);
    this.timer ??= setTimeout(() => this.flush(), this.delayMs);
  }

  /**
   * Applies what waits, in the order it came, as one batch; nothing when its link has gone. Called
   * by the timer, and by whatever is about to read the cursor or the snapshot as caught up: what
   * waits counts as received.
   */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const items = this.items;
    const owner = this.owner;
    this.items = [];
    this.owner = null;
    if (items.length === 0 || owner === null || !this.current(owner)) return;
    // One frame that throws does not take the rest with it, nor the caller; each error is reported.
    batch(() => {
      for (const apply of items) {
        try {
          apply();
        } catch (error) {
          this.fail(error);
        }
      }
    });
  }
}
