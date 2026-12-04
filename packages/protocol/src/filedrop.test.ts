import { describe, expect, test } from "bun:test";
import {
  extractFileDropItems,
  extractFileDropUrls,
  FILEDROP_DESKTOP_RECEIVER,
  isFileDropImageAttachment,
  isPureFileDropUrlBody,
  matchesFileDropOrigin,
  messageMatchesFileDropFilter,
  normalizeOriginDevice,
  type Attachment,
  type Message,
} from "./index.ts";

function att(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: "att-1",
    message_id: "msg-1",
    workspace_relpath: "inbox/sample.png",
    original_filename: "sample.png",
    created_at: "2026-12-04T00:00:00.000Z",
    exists: true,
    ...overrides,
  };
}

function msg(overrides: Partial<Message> = {}): Message {
  return {
    id: "msg-1",
    session_id: "filedrop",
    turn_id: null,
    parent_id: null,
    kind: "user",
    author: "user",
    body: "",
    source_turn_id: null,
    created_at: "2026-12-04T00:00:00.000Z",
    attachments: [],
    reactions: [],
    ...overrides,
  };
}

describe("filedrop protocol helpers", () => {
  test("normalizes origin device ids", () => {
    expect(normalizeOriginDevice(undefined)).toBe(FILEDROP_DESKTOP_RECEIVER);
    expect(normalizeOriginDevice(null)).toBe(FILEDROP_DESKTOP_RECEIVER);
    expect(normalizeOriginDevice("")).toBe(FILEDROP_DESKTOP_RECEIVER);
    expect(normalizeOriginDevice("local")).toBe(FILEDROP_DESKTOP_RECEIVER);
    expect(normalizeOriginDevice("dev_abc")).toBe("dev_abc");
  });

  test("classifies raster images vs videos and files", () => {
    expect(isFileDropImageAttachment(att({ original_filename: "a.JPG", workspace_relpath: "inbox/a.JPG" }))).toBe(true);
    expect(isFileDropImageAttachment(att({ original_filename: "photo.heic", workspace_relpath: "inbox/photo.heic" }))).toBe(true);
    expect(isFileDropImageAttachment(att({ original_filename: "blob", workspace_relpath: "inbox/blob", mime: "image/webp" }))).toBe(true);
    expect(isFileDropImageAttachment(att({ original_filename: "icon.svg", workspace_relpath: "inbox/icon.svg", mime: "image/svg+xml" }))).toBe(false);
    expect(isFileDropImageAttachment(att({ original_filename: "clip.mp4", workspace_relpath: "inbox/clip.mp4", mime: "video/mp4" }))).toBe(false);
    expect(isFileDropImageAttachment(att({ original_filename: "doc.pdf", workspace_relpath: "inbox/doc.pdf", mime: "application/pdf" }))).toBe(false);
    expect(isFileDropImageAttachment(att({ original_filename: "pics", workspace_relpath: "inbox/pics", is_dir: true }))).toBe(false);
  });

  test("extracts urls and detects pure-url bodies", () => {
    expect(extractFileDropUrls("https://example.com/a")).toEqual(["https://example.com/a"]);
    expect(extractFileDropUrls("看看这个 (https://en.wikipedia.org/wiki/Foo_(bar))，很不错")).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
    ]);
    expect(extractFileDropUrls("https://a.com/1 https://a.com/1 https://b.com/2")).toEqual([
      "https://a.com/1",
      "https://b.com/2",
    ]);
    expect(isPureFileDropUrlBody("  https://example.com/path  ")).toBe(true);
    expect(isPureFileDropUrlBody("https://a.com\nhttps://b.com")).toBe(true);
    expect(isPureFileDropUrlBody("备注 https://example.com")).toBe(false);
    expect(isPureFileDropUrlBody("普通文字")).toBe(false);
  });

  test("matches origin filter cleanly including legacy null origin", () => {
    expect(matchesFileDropOrigin(null, undefined)).toBe(true);
    expect(matchesFileDropOrigin(null, "all")).toBe(true);
    expect(matchesFileDropOrigin(null, "desktop")).toBe(false);
    expect(matchesFileDropOrigin(null, "remote")).toBe(false);
    expect(matchesFileDropOrigin("desktop", "desktop")).toBe(true);
    expect(matchesFileDropOrigin("desktop", "remote")).toBe(false);
    expect(matchesFileDropOrigin("dev_phone", "remote")).toBe(true);
    expect(matchesFileDropOrigin("dev_phone", "dev_phone")).toBe(true);
    expect(matchesFileDropOrigin("dev_phone", "dev_other")).toBe(false);
  });

  test("extracts categorized items and deduplicates pure links from text", () => {
    const pureLink = msg({ id: "m1", body: "https://example.com/docs" });
    expect(extractFileDropItems(pureLink).map((i) => i.kind)).toEqual(["link"]);
    expect(messageMatchesFileDropFilter(pureLink, { category: "link" })).toBe(true);
    expect(messageMatchesFileDropFilter(pureLink, { category: "text" })).toBe(false);

    const mixed = msg({
      id: "m2",
      body: "发个报告 https://example.com/r",
      attachments: [
        att({ id: "a1", original_filename: "pic.png", workspace_relpath: "inbox/pic.png" }),
        att({ id: "a2", original_filename: "report.pdf", workspace_relpath: "inbox/report.pdf" }),
      ],
    });
    expect(extractFileDropItems(mixed).map((i) => i.kind)).toEqual(["image", "file", "link", "text"]);
    expect(extractFileDropItems(mixed, { category: "image" })).toHaveLength(1);
    expect(extractFileDropItems(mixed, { category: "file" })).toHaveLength(1);
    expect(extractFileDropItems(mixed, { category: "link" })[0]).toMatchObject({
      kind: "link",
      url: "https://example.com/r",
      host: "example.com",
      note: "发个报告 https://example.com/r",
    });
    expect(extractFileDropItems(mixed, { category: "text" })).toHaveLength(1);
    expect(extractFileDropItems(mixed, { q: "REPORT" }).map((i) => i.kind)).toEqual(["file"]);
    expect(messageMatchesFileDropFilter(mixed, { q: "REPORT", category: "file" })).toBe(true);
    expect(messageMatchesFileDropFilter(mixed, { q: "nope" })).toBe(false);
  });
});
