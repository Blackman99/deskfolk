import { expect, test } from "bun:test";
import { isNonReceiptPath } from "./index.ts";

/**
 * Both ends read this. If a client ever treats a terminal write as an ordinary mutation it will
 * hold a slot per `METHOD path` and refuse the second keystroke while the first is in flight —
 * which shows up as a terminal that silently drops every other character.
 */
test("terminal writes and model probes carry no receipt", () => {
  expect(isNonReceiptPath("/v1/models/probe")).toBe(true);
  expect(isNonReceiptPath("/v1/notification-presence")).toBe(true);
  expect(isNonReceiptPath("/v1/notifications/gotify/test")).toBe(true);
  expect(isNonReceiptPath("/v1/notifications/gotify-config")).toBe(false);
  expect(isNonReceiptPath("/v1/terminals")).toBe(true);
  expect(isNonReceiptPath("/v1/terminals/01J0000000000000000000000B/input")).toBe(true);
  expect(isNonReceiptPath("/v1/terminals/01J0000000000000000000000B/scrollback?from=42")).toBe(true);
});

/** Moving files to the Trash is not a row a receipt could commit with; asking twice trashes nothing twice. */
test("moving workspace files to the Trash carries no receipt", () => {
  expect(isNonReceiptPath("/v1/workspace/trash")).toBe(true);
  expect(isNonReceiptPath("/v1/workspace/trashcan")).toBe(false);
});

/** Copying dropped files may take a while, longer than a receipt's synchronous write may hold the daemon. */
test("copying dropped files into the workspace carries no receipt", () => {
  expect(isNonReceiptPath("/v1/workspace/import")).toBe(true);
  expect(isNonReceiptPath("/v1/workspace/imports")).toBe(false);
});

/** Moving rows of a file tree is files, as the Trash is: asked again, the sources are gone. */
test("moving files in the workspace carries no receipt", () => {
  expect(isNonReceiptPath("/v1/workspace/move")).toBe(true);
  expect(isNonReceiptPath("/v1/workspace/moves")).toBe(false);
});

/** A transcription stores nothing (ADR 0073); setting the speech endpoint up does. */
test("a transcription carries no receipt", () => {
  expect(isNonReceiptPath("/v1/speech/transcribe")).toBe(true);
  expect(isNonReceiptPath("/v1/speech")).toBe(false);
});

/** Your Claude Code is looked up again on each (ADR 0061); its path and account list are set whole. */
test("Claude Code's routes carry no receipt", () => {
  expect(isNonReceiptPath("/v1/runtime/claude-code/detect")).toBe(true);
  expect(isNonReceiptPath("/v1/runtime/claude-code/path")).toBe(true);
  expect(isNonReceiptPath("/v1/runtime/claude-code/accounts")).toBe(true);
  expect(isNonReceiptPath("/v1/runtime/quit")).toBe(false);
});

test("everything that writes a durable row still does", () => {
  for (const path of [
    "/v1/sessions/01J0000000000000000000000B/messages",
    "/v1/bots",
    "/v1/settings",
    "/v1/workspace/file",
    "/v1/terminalsomething",
  ]) {
    expect(isNonReceiptPath(path)).toBe(false);
  }
});

/** What a window found after applying your interface is kept in memory only (ADR 0106); a change to it is a record. */
test("a window's interface report carries no receipt", () => {
  expect(isNonReceiptPath("/v1/interface/window")).toBe(true);
  expect(isNonReceiptPath("/v1/interface")).toBe(false);
  expect(isNonReceiptPath("/v1/interface/revisions/01J0000000000000000000000B/undo")).toBe(false);
});

test("ephemeral mail OAuth flows carry no receipt while saved OAuth config does", () => {
  expect(isNonReceiptPath("/v1/mail/oauth/start")).toBe(true);
  expect(isNonReceiptPath("/v1/mail/oauth/cancel/01J0000000000000000000000B")).toBe(true);
  expect(isNonReceiptPath("/v1/mail/oauth/config")).toBe(false);
});
