/** What the event socket brings waits a moment and is applied together, in its order. */
import { computed, effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { EventInbox } from "./event-inbox.ts";

const link = {};
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("frames wait for the timer, then apply in the order they came", async () => {
  const seen: string[] = [];
  const inbox = new EventInbox(() => true, 5);
  inbox.push(link, () => seen.push("a"));
  inbox.push(link, () => seen.push("b"));
  inbox.push(link, () => seen.push("c"));
  expect(seen).toEqual([]);
  expect(inbox.size).toBe(3);
  await later(30);
  expect(seen).toEqual(["a", "b", "c"]);
  expect(inbox.size).toBe(0);
});

test("what reads the frames' writes runs once for all of them", () => {
  const count = signal(0);
  const doubled = computed(() => count() * 2);
  const runs: number[] = [];
  effect(() => {
    runs.push(doubled());
  });
  const before = runs.length;
  const inbox = new EventInbox(() => true);
  for (let i = 0; i < 10; i++) inbox.push(link, () => count.set(count() + 1));
  inbox.flush();
  expect(count()).toBe(10);
  expect(runs.length - before).toBe(1);
  expect(runs[runs.length - 1]).toBe(20);
});

test("a frame reads what the frames before it wrote", () => {
  const count = signal(0);
  const doubled = computed(() => count() * 2);
  const read: number[] = [];
  const inbox = new EventInbox(() => true);
  inbox.push(link, () => count.set(1));
  inbox.push(link, () => read.push(doubled()));
  inbox.push(link, () => count.set(2));
  inbox.push(link, () => read.push(doubled()));
  inbox.flush();
  expect(read).toEqual([2, 4]);
});

test("what a link that has gone left is dropped, and another link's frames push it out first", () => {
  const seen: string[] = [];
  let current: object = link;
  const inbox = new EventInbox((owner) => owner === current);
  inbox.push(link, () => seen.push("old"));
  current = {};
  inbox.flush();
  expect(seen).toEqual([]);

  const next = {};
  current = link;
  inbox.push(link, () => seen.push("first"));
  inbox.push(next, () => seen.push("second"));
  expect(seen).toEqual(["first"]);
  current = next;
  inbox.flush();
  expect(seen).toEqual(["first", "second"]);
});

test("a frame that throws takes neither the rest nor the caller with it; its error is reported", () => {
  const seen: string[] = [];
  const failed: string[] = [];
  const inbox = new EventInbox(() => true, 16, (error) => failed.push(String((error as Error).message)));
  inbox.push(link, () => seen.push("a"));
  inbox.push(link, () => {
    throw new Error("bad frame");
  });
  inbox.push(link, () => seen.push("c"));
  expect(() => inbox.flush()).not.toThrow();
  expect(seen).toEqual(["a", "c"]);
  expect(failed).toEqual(["bad frame"]);
});
