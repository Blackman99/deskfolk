import { expect, test } from "bun:test";
import type { SessionSummary } from "@real-bot/protocol";
import { countsAsUnread, isSessionUnread, sessionUnreadCount, unreadBadge } from "./unread.ts";

test("selected session unread count is preserved (selected does not imply read)", () => {
  expect(isSessionUnread(3, true)).toBe(true);
  expect(isSessionUnread(3, false)).toBe(true);
  expect(isSessionUnread(0, false)).toBe(false);
  expect(isSessionUnread(undefined, false)).toBe(false);
});

test("unread badge caps at 99+", () => {
  expect(unreadBadge(1)).toBe("1");
  expect(unreadBadge(99)).toBe("99");
  expect(unreadBadge(100)).toBe("99+");
});

test("messages from others count as unread, including quote-replies", () => {
  expect(countsAsUnread({ parent_id: null, author: "writer" })).toBe(true);
  expect(countsAsUnread({ parent_id: null, author: "user" })).toBe(false);
  expect(countsAsUnread({ parent_id: "m1", author: "writer" })).toBe(true);
  expect(countsAsUnread({ parent_id: null, author: "writer", kind: "profile_change" })).toBe(false);
});

test("sessionUnreadCount prefers the stored count even for selected session", () => {
  const session = {
    id: "s1",
    unread_count: 4,
    last_read_at: "t0",
    last_message: {
      parent_id: null,
      author: "writer",
      created_at: "t1",
    } as SessionSummary["last_message"],
  };
  expect(sessionUnreadCount(session, "s1")).toBe(4);
  expect(sessionUnreadCount(session, "s2")).toBe(4);
});

test("sessionUnreadCount falls back to last_message vs last_read_at", () => {
  const session = {
    id: "s1",
    last_read_at: "t0",
    last_message: {
      parent_id: null,
      author: "writer",
      created_at: "t1",
    } as SessionSummary["last_message"],
  };
  expect(sessionUnreadCount(session, null)).toBe(1);
  expect(sessionUnreadCount({ ...session, last_read_at: "t2" }, null)).toBe(0);
});

test("sessionUnreadCount reads per-receiver counts for filedrop", () => {
  const drop = {
    id: "filedrop",
    unread_count: 0,
    unread_by_receiver: { desktop: 2, dev_phone: 0, dev_tablet: 5 },
    last_message: null,
  };
  expect(sessionUnreadCount(drop, "desktop")).toBe(2);
  expect(sessionUnreadCount(drop, null)).toBe(2);
  expect(sessionUnreadCount(drop, "dev_phone")).toBe(0);
  expect(sessionUnreadCount(drop, "dev_tablet")).toBe(5);
  expect(sessionUnreadCount(drop, "dev_new")).toBe(0);
});
