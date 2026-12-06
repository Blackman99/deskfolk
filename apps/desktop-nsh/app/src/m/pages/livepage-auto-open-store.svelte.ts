/**
 * Reactive local store for desktop live-page auto-open behaviour (ADR 0120).
 * Stays on this machine (never synced to the interface profile so a Bot cannot alter it).
 */
import { state } from "../../lib/reactive";
import {
  DEFAULT_LIVE_PAGE_AUTO_OPEN,
  loadLivePageAutoOpen,
  saveLivePageAutoOpen,
  type LivePageAutoOpenMode,
} from "./livepage-auto-open.ts";

class LivePageAutoOpenStore {
  #mode$s = state<LivePageAutoOpenMode>(loadLivePageAutoOpen());

  get mode(): LivePageAutoOpenMode {
    return this.#mode$s.get();
  }

  get isDefault(): boolean {
    return this.mode === DEFAULT_LIVE_PAGE_AUTO_OPEN;
  }

  set(mode: LivePageAutoOpenMode): void {
    if (this.mode === mode) return;
    this.#mode$s.set(mode);
    saveLivePageAutoOpen(mode);
  }

  reload(): void {
    this.#mode$s.set(loadLivePageAutoOpen());
  }
}

export const livePageAutoOpen = new LivePageAutoOpenStore();
