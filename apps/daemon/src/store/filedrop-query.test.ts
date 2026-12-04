import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_DROP_SESSION_ID } from "@real-bot/protocol";
import { Store } from "./index";

describe("file-drop filtered query", () => {
  test("filters by category, q and origin, and pages sparse matches without skipping or duplicating", async () => {
    const ws = mkdtempSync(join(tmpdir(), "real-bot-fd-query-"));
    const store = new Store();
    try {
      await store.patchSettings({ workspace_path: ws });
      store.ensureFileDropSession();

      // Seed 12 mixed messages in order: some images, files, pure links, mixed text+link, plain text.
      const img1 = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "",
        origin_device: "dev_phone",
        attachments: [{ originalFilename: "shot-1.png", buffer: Buffer.from("png1") }],
      });
      const pdf1 = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "quarterly report",
        origin_device: "desktop",
        attachments: [{ originalFilename: "q4-report.pdf", buffer: Buffer.from("pdf") }],
      });
      const link1 = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "https://example.com/alpha",
        origin_device: "dev_phone",
      });
      const noteWithLink = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "看下这篇 https://example.com/beta",
        origin_device: "desktop",
      });
      for (let i = 0; i < 6; i++) {
        store.postMessage(FILE_DROP_SESSION_ID, {
          body: `filler note ${i}`,
          origin_device: i % 2 === 0 ? "desktop" : "dev_phone",
        });
      }
      const img2 = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "",
        origin_device: "desktop",
        attachments: [{ originalFilename: "shot-2.jpg", buffer: Buffer.from("jpg2") }],
      });
      const legacy = store.postMessage(FILE_DROP_SESSION_ID, {
        body: "legacy note without origin",
      });

      // Category: image
      expect(store.listFileDropMessages({ category: "image" }).items.map((m) => m.id)).toEqual([img2.id, img1.id]);

      // Category: file (pdf only, not images)
      expect(store.listFileDropMessages({ category: "file" }).items.map((m) => m.id)).toEqual([pdf1.id]);

      // Category: link (both pure link and note with link)
      expect(store.listFileDropMessages({ category: "link" }).items.map((m) => m.id)).toEqual([noteWithLink.id, link1.id]);

      // Category: text excludes pure link, keeps noteWithLink + fillers + pdf caption + legacy
      const textIds = store.listFileDropMessages({ category: "text" }).items.map((m) => m.id);
      expect(textIds).not.toContain(link1.id);
      expect(textIds).toContain(noteWithLink.id);
      expect(textIds).toContain(legacy.id);

      // Origin filter: remote excludes desktop and legacy
      const remoteImgs = store.listFileDropMessages({ category: "image", origin: "remote" });
      expect(remoteImgs.items.map((m) => m.id)).toEqual([img1.id]);
      expect(store.listFileDropMessages({ origin: "desktop" }).items.map((m) => m.id)).not.toContain(legacy.id);
      expect(store.listFileDropMessages({ origin: "all" }).items.map((m) => m.id)).toContain(legacy.id);

      // Query filter matches filename and body
      expect(store.listFileDropMessages({ q: "q4-report" }).items.map((m) => m.id)).toEqual([pdf1.id]);
      expect(store.listFileDropMessages({ q: "beta", category: "link" }).items.map((m) => m.id)).toEqual([noteWithLink.id]);

      // Sparse scan budget: force tiny scanBudget=2 and page until next === null, verifying no skips/dups.
      const collected: string[] = [];
      let cursor: string | null = null;
      let rounds = 0;
      do {
        const page = store.listFileDropMessages({ category: "image", limit: 1, cursor, scanBudget: 2 });
        collected.push(...page.items.map((m) => m.id));
        cursor = page.next;
        rounds++;
      } while (cursor && rounds < 20);
      expect(cursor).toBeNull();
      expect(collected).toEqual([img2.id, img1.id]);
    } finally {
      store.close();
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
