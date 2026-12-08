import { state } from "../../lib/reactive";
import type { SearchHit } from "@real-bot/protocol";
import type { MessengerApi } from "../messenger-api.ts";
import type { Connection } from "../runtime.svelte.ts";

/**
 * What this sub-store reaches back into the runtime for, read at call time: the client and the
 * connection a search belongs to, and the highlight a jump to a hit leaves behind.
 */
export interface SearchStoreHost {
  readonly api: MessengerApi | null;
  readonly connection: Connection;
  readonly connectionSeq: number;
  setHighlightedMessage(messageId: string | null, sessionId?: string): void;
}

/**
 * The global search: the query, its hits and whether they are loading or failed, with the counter
 * that drops a reply to an older query or an older connection. `MessengerRuntime` forwards every
 * field and method here under the same names, and reaches back in through {@link SearchStoreHost}.
 */
export class SearchStore {
  constructor(private readonly host: SearchStoreHost) {}

  #searchQuery$s = state("");
	get searchQuery() { return this.#searchQuery$s.get(); }
	set searchQuery(value) { this.#searchQuery$s.set(value); }
  #searchHits$s = state<SearchHit[]>([]);
	get searchHits(): SearchHit[] { return this.#searchHits$s.get(); }
	set searchHits(value: SearchHit[]) { this.#searchHits$s.set(value); }
  #searchLoading$s = state(false);
	get searchLoading() { return this.#searchLoading$s.get(); }
	set searchLoading(value) { this.#searchLoading$s.set(value); }
  #searchError$s = state(false);
	get searchError() { return this.#searchError$s.get(); }
	set searchError(value) { this.#searchError$s.set(value); }
  #searchNext$s = state<string | null>(null);
	get searchNext() { return this.#searchNext$s.get(); }
	set searchNext(value) { this.#searchNext$s.set(value); }
  get searchHasMore(): boolean { return this.searchNext !== null; }
  #searchLoadingMore$s = state(false);
	get searchLoadingMore() { return this.#searchLoadingMore$s.get(); }
	set searchLoadingMore(value) { this.#searchLoadingMore$s.set(value); }
  searchSeq = 0;

  clearSearchHighlight(): void {
    this.host.setHighlightedMessage(null);
  }

  closeSearch(): void {
    this.searchQuery = "";
    this.searchHits = [];
    this.searchNext = null;
    this.searchLoading = false;
    this.searchLoadingMore = false;
    this.searchError = false;
    this.searchSeq++;
  }

  /** Clearing a query invalidates in-flight replies too; results belong to one connection. */
  async runSearch(q: string): Promise<void> {
    this.searchQuery = q;
    this.searchHits = [];
    this.searchNext = null;
    this.searchLoadingMore = false;
    this.searchError = false;
    const seq = ++this.searchSeq;
    const api = this.host.api;
    const connection = this.host.connectionSeq;
    const trimmed = q.trim();
    if (!api || this.host.connection !== "connected" || !trimmed) {
      this.searchLoading = false;
      return;
    }
    this.searchLoading = true;
    const current = () =>
      seq === this.searchSeq && this.host.api === api && this.host.connectionSeq === connection;
    try {
      const page = typeof api.searchPage === "function"
        ? await api.searchPage(trimmed)
        : { items: await api.search(trimmed), next: null };
      if (!current()) return;
      this.searchHits = page.items;
      this.searchNext = page.next ?? null;
      this.searchError = false;
    } catch {
      if (!current()) return;
      this.searchHits = [];
      this.searchNext = null;
      this.searchError = true;
    } finally {
      if (current()) this.searchLoading = false;
    }
  }

  /** Loads the next server page of message hits when the initial response was capped. */
  async loadMoreSearch(): Promise<void> {
    const cursor = this.searchNext;
    const api = this.host.api;
    const trimmed = this.searchQuery.trim();
    if (!cursor || !api || typeof api.searchPage !== "function" || this.host.connection !== "connected" || !trimmed || this.searchLoading || this.searchLoadingMore) {
      return;
    }
    const seq = this.searchSeq;
    const connection = this.host.connectionSeq;
    const current = () =>
      seq === this.searchSeq && this.host.api === api && this.host.connectionSeq === connection;
    this.searchLoadingMore = true;
    try {
      const page = await api.searchPage(trimmed, { cursor });
      if (!current()) return;
      const seen = new Set(this.searchHits.map((hit) => `${hit.kind}:${hit.id ?? hit.path ?? ""}`));
      const extra = page.items.filter((hit) => !seen.has(`${hit.kind}:${hit.id ?? hit.path ?? ""}`));
      if (extra.length > 0) this.searchHits = [...this.searchHits, ...extra];
      this.searchNext = page.next ?? null;
    } catch {
      // Keep already-loaded hits intact; user can retry scrolling / clicking Load more.
    } finally {
      if (current()) this.searchLoadingMore = false;
    }
  }
}
