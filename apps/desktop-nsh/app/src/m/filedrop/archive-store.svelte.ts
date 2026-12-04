import {
  extractFileDropItems,
  type FileDropCategory,
  type FileDropItem,
  type Message,
} from "@real-bot/protocol";
import { state } from "../../lib/reactive";
import type { MessengerApi } from "../messenger-api.ts";
import { buildFileDropMessagesPath, type FileDropOriginTab } from "./archive-model.ts";

type MessagesPage = { items: Message[]; next?: string | null };

const PAGE_LIMIT = 50;
const MAX_EMPTY_PAGES = 6;

export type ArchiveQuery = {
  category: FileDropCategory;
  q: string;
  origin: FileDropOriginTab;
};

/**
 * Independent paginated store for the file-drop archive view. Kept separate from
 * `snapshot.messages` so sparse filtered pages never punch holes in the chat transcript window.
 */
export class FileDropArchiveStore {
  #messages$s = state<Message[]>([]);
  get messages(): Message[] { return this.#messages$s.get(); }
  set messages(value: Message[]) { this.#messages$s.set(value); }

  #loading$s = state(false);
  get loading(): boolean { return this.#loading$s.get(); }
  set loading(value: boolean) { this.#loading$s.set(value); }

  #loadingMore$s = state(false);
  get loadingMore(): boolean { return this.#loadingMore$s.get(); }
  set loadingMore(value: boolean) { this.#loadingMore$s.set(value); }

  #error$s = state<string | null>(null);
  get error(): string | null { return this.#error$s.get(); }
  set error(value: string | null) { this.#error$s.set(value); }

  #nextCursor$s = state<string | null>(null);
  get nextCursor(): string | null { return this.#nextCursor$s.get(); }
  set nextCursor(value: string | null) { this.#nextCursor$s.set(value); }

  #oldestScannedAt$s = state<string | null>(null);
  get oldestScannedAt(): string | null { return this.#oldestScannedAt$s.get(); }
  set oldestScannedAt(value: string | null) { this.#oldestScannedAt$s.set(value); }

  #query$s = state<ArchiveQuery>({ category: "all", q: "", origin: "all" });
  get query(): ArchiveQuery { return this.#query$s.get(); }
  set query(value: ArchiveQuery) { this.#query$s.set(value); }

  private requestSeq = 0;
  private abort: AbortController | null = null;
  private loadedKey = "";

  get items(): FileDropItem[] {
    const { category, q, origin } = this.query;
    const out: FileDropItem[] = [];
    for (const message of this.messages) {
      out.push(...extractFileDropItems(message, { category, q, origin }));
    }
    return out;
  }

  get hasMore(): boolean {
    return this.nextCursor !== null;
  }

  dispose(): void {
    this.abort?.abort();
    this.abort = null;
  }

  private keyOf(q: ArchiveQuery, serverFilter: boolean): string {
    return `${q.category}|${q.q.trim()}|${q.origin}|${serverFilter ? "1" : "0"}`;
  }

  async load(
    api: MessengerApi | null,
    nextQuery: ArchiveQuery,
    serverFilter: boolean,
    opts: { force?: boolean } = {},
  ): Promise<void> {
    this.query = nextQuery;
    if (!api) {
      this.abort?.abort();
      this.loading = false;
      this.loadingMore = false;
      return;
    }
    const key = this.keyOf(nextQuery, serverFilter);
    if (!opts.force && key === this.loadedKey && (this.messages.length > 0 || this.loading)) return;
    this.loadedKey = key;
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    const seq = ++this.requestSeq;
    this.loading = true;
    this.loadingMore = false;
    this.error = null;
    if (!opts.force) {
      this.messages = [];
      this.nextCursor = null;
      this.oldestScannedAt = null;
    }
    try {
      const collected: Message[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      let oldest: string | null = null;
      let rounds = 0;
      do {
        const path = buildFileDropMessagesPath({
          cursor,
          limit: PAGE_LIMIT,
          category: nextQuery.category,
          q: nextQuery.q,
          origin: nextQuery.origin,
          serverFilter,
        });
        const page = await api.get<MessagesPage>(path, ac.signal);
        if (ac.signal.aborted || seq !== this.requestSeq) return;
        for (const msg of page.items) {
          oldest = msg.created_at;
          if (seen.has(msg.id)) continue;
          seen.add(msg.id);
          if (extractFileDropItems(msg, nextQuery).length > 0) {
            collected.push(msg);
          }
        }
        cursor = page.next ?? null;
        if (cursor) {
          const ts = cursor.split("|")[0];
          if (ts) oldest = ts;
        }
        rounds += 1;
      } while (collected.length === 0 && cursor && rounds < MAX_EMPTY_PAGES);

      if (ac.signal.aborted || seq !== this.requestSeq) return;
      this.messages = collected;
      this.nextCursor = cursor;
      this.oldestScannedAt = oldest;
    } catch (err) {
      if (ac.signal.aborted || seq !== this.requestSeq) return;
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.requestSeq) this.loading = false;
    }
  }

  async loadMore(api: MessengerApi | null, serverFilter: boolean): Promise<void> {
    if (!api || this.loading || this.loadingMore || !this.nextCursor) return;
    const ac = new AbortController();
    this.abort = ac;
    const seq = ++this.requestSeq;
    const q = this.query;
    this.loadingMore = true;
    this.error = null;
    try {
      const seen = new Set(this.messages.map((m) => m.id));
      const added: Message[] = [];
      let cursor: string | null = this.nextCursor;
      let oldest: string | null = this.oldestScannedAt;
      let rounds = 0;
      do {
        const path = buildFileDropMessagesPath({
          cursor,
          limit: PAGE_LIMIT,
          category: q.category,
          q: q.q,
          origin: q.origin,
          serverFilter,
        });
        const page = await api.get<MessagesPage>(path, ac.signal);
        if (ac.signal.aborted || seq !== this.requestSeq) return;
        for (const msg of page.items) {
          oldest = msg.created_at;
          if (seen.has(msg.id)) continue;
          seen.add(msg.id);
          if (extractFileDropItems(msg, q).length > 0) {
            added.push(msg);
          }
        }
        cursor = page.next ?? null;
        if (cursor) {
          const ts = cursor.split("|")[0];
          if (ts) oldest = ts;
        }
        rounds += 1;
      } while (added.length === 0 && cursor && rounds < MAX_EMPTY_PAGES);

      if (ac.signal.aborted || seq !== this.requestSeq) return;
      if (added.length > 0) this.messages = [...this.messages, ...added];
      this.nextCursor = cursor;
      this.oldestScannedAt = oldest;
    } catch (err) {
      if (ac.signal.aborted || seq !== this.requestSeq) return;
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.requestSeq) this.loadingMore = false;
    }
  }
}
