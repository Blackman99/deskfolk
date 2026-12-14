import "../../platform/install";
import { afterEach, expect, test } from "nsh/test";
import { forgetStored } from "../storage.ts";
import { loadLivePageAutoOpen } from "./livepage-auto-open.ts";
import { livePageAutoOpen } from "./livepage-auto-open-store.svelte.ts";

const STORAGE_KEY = "real-bot-livepage-auto-open";

afterEach(() => {
  forgetStored(STORAGE_KEY);
  livePageAutoOpen.reload();
});

test("store defaults to tab, persists changes, and reflects isDefault", () => {
  expect(livePageAutoOpen.mode).toBe("tab");
  expect(livePageAutoOpen.isDefault).toBe(true);

  livePageAutoOpen.set("background");
  expect(livePageAutoOpen.mode).toBe("background");
  expect(livePageAutoOpen.isDefault).toBe(false);
  expect(loadLivePageAutoOpen()).toBe("background");

  livePageAutoOpen.reload();
  expect(livePageAutoOpen.mode).toBe("background");

  livePageAutoOpen.set("tab");
  expect(livePageAutoOpen.mode).toBe("tab");
  expect(livePageAutoOpen.isDefault).toBe(true);
});
