import { afterEach, expect, test } from "bun:test";
import { forgetStored } from "../storage.ts";
import {
  DEFAULT_LIVE_PAGE_AUTO_OPEN,
  claimLivePageAutoOpen,
  loadLivePageAutoOpen,
  saveLivePageAutoOpen,
  type LivePageAutoOpenMode,
} from "./livepage-auto-open.ts";

const STORAGE_KEY = "real-bot-livepage-auto-open";

afterEach(() => {
  forgetStored(STORAGE_KEY);
});

test("defaults to opening a focused new tab in the current pane", () => {
  expect(DEFAULT_LIVE_PAGE_AUTO_OPEN).toBe("tab");
  expect(loadLivePageAutoOpen()).toBe("tab");
});

test("saves and loads every valid auto-open mode, and falls back to the default on unknown values", () => {
  for (const mode of ["tab", "background", "side", "off"] as readonly LivePageAutoOpenMode[]) {
    saveLivePageAutoOpen(mode);
    expect(loadLivePageAutoOpen()).toBe(mode);
  }
  localStorage.setItem(STORAGE_KEY, "invalid-mode");
  expect(loadLivePageAutoOpen()).toBe("tab");
});

test("claimLivePageAutoOpen only fires once per record id", () => {
  const id = `lp-claim-${Date.now()}`;
  expect(claimLivePageAutoOpen(id)).toBe(true);
  expect(claimLivePageAutoOpen(id)).toBe(false);
});
