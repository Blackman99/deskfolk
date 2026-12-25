import "../../platform/install";
import { expect, test } from "nsh/test";
import { aMessage, anAttachment } from "../test-fixtures.ts";
import { findAttachmentById, findAttachmentByPath, isOutsideProjectBundle, siblingsForPath } from "./artifact-lookup.ts";

test("findAttachmentByPath scans every message for a matching relpath", () => {
  const att = anAttachment({ id: "att-2", workspace_relpath: "outline/ep-12.md" });
  const messages = [
    aMessage({ id: "m1", attachments: [] }),
    aMessage({ id: "m2", attachments: [att] }),
  ];
  expect(findAttachmentByPath(messages, "outline/ep-12.md")).toBe(att);
  expect(findAttachmentByPath(messages, "missing.md")).toBeNull();
});

test("findAttachmentById scans every message for a matching id", () => {
  const att = anAttachment({ id: "att-9" });
  const messages = [aMessage({ id: "m1", attachments: [att] })];
  expect(findAttachmentById(messages, "att-9")).toBe(att);
  expect(findAttachmentById(messages, "att-missing")).toBeNull();
});

test("siblingsForPath, given the message it came from, returns what that message handed over", () => {
  const attA = anAttachment({ id: "a", workspace_relpath: "outline/ep-12.md" });
  const attB = anAttachment({ id: "b", workspace_relpath: "outline/ep-12-notes.md" });
  const owner = aMessage({ id: "m1", attachments: [attA, attB] });
  const messages = [owner];
  expect(siblingsForPath(messages, "outline/ep-12.md", attA, "m1")).toEqual([attA, attB]);
});

test("siblingsForPath synthesises a virtual sibling for a path named in the body but never uploaded", () => {
  const attA = anAttachment({ id: "a", workspace_relpath: "outline/ep-12.md" });
  const owner = aMessage({
    id: "m1",
    body: "附件：outline/ep-13.md",
    attachments: [attA],
  });
  const messages = [owner];
  const siblings = siblingsForPath(messages, "outline/ep-12.md", attA, "m1");
  // The line in the body comes first: handedOverPaths reads what the body names before what the
  // message already carries.
  expect(siblings.map((row) => row.workspace_relpath)).toEqual(["outline/ep-13.md", "outline/ep-12.md"]);
  const virtual = siblings.find((row) => row.workspace_relpath === "outline/ep-13.md")!;
  expect(virtual.id).toBe("virtual-m1-outline/ep-13.md");
  expect(virtual.message_id).toBe("m1");
});

test("siblingsForPath prefers the runtime's own preview siblings over an owning message's", () => {
  const owner = aMessage({ id: "m1", attachments: [anAttachment({ id: "a" })] });
  const previewSiblings = [anAttachment({ id: "z", workspace_relpath: "z.md" })];
  // No messageId, so the message-handoff branch never runs; previewSiblings wins outright.
  expect(siblingsForPath([owner], "z.md", undefined, null, previewSiblings)).toBe(previewSiblings);
});

test("siblingsForPath falls back to the attachment's own owning message when nothing else names one", () => {
  const att = anAttachment({ id: "a", workspace_relpath: "a.md", message_id: "m1" });
  const sibling = anAttachment({ id: "b", workspace_relpath: "b.md", message_id: "m1" });
  const owner = aMessage({ id: "m1", attachments: [att, sibling] });
  expect(siblingsForPath([owner], "a.md", att)).toEqual([att, sibling]);
});

test("siblingsForPath scans every message for one that names the path, then gives up with just the attachment", () => {
  const att = anAttachment({ id: "a", workspace_relpath: "a.md" });
  const carrier = aMessage({ id: "m2", attachments: [anAttachment({ id: "c", workspace_relpath: "a.md" })] });
  expect(siblingsForPath([aMessage({ id: "m1" }), carrier], "a.md")).toBe(carrier.attachments);
  expect(siblingsForPath([aMessage({ id: "m1" })], "a.md", att)).toEqual([att]);
  expect(siblingsForPath([aMessage({ id: "m1" })], "a.md")).toEqual([]);
});

test("isOutsideProjectBundle flags multi-file bundles and attached folders outside the project directory", () => {
  const a = anAttachment({ id: "a1", workspace_relpath: "inbox/one.png" });
  const b = anAttachment({ id: "a2", workspace_relpath: "inbox/two.png" });
  expect(isOutsideProjectBundle("/work/app", [a, b])).toBe(true);
  // A trailing stand-in or a missing sibling does not drop the bundle back to the project tree.
  expect(isOutsideProjectBundle("/work/app", [a, { ...b, exists: false }])).toBe(true);
  expect(isOutsideProjectBundle("/work/app", [a, b, anAttachment({ id: "virtual-preview-inbox/one.png", workspace_relpath: "inbox/one.png" })])).toBe(true);
  // An attached workspace folder outside the project also needs its cited tree.
  expect(isOutsideProjectBundle("/work/app", [anAttachment({ id: "d1", workspace_relpath: "docs/specs", is_dir: true })])).toBe(true);
  // Single files outside the project and virtual links keep the project's tree (ADR 0095 decision 29).
  expect(isOutsideProjectBundle("/work/app", [a])).toBe(false);
  expect(isOutsideProjectBundle("/work/app", [anAttachment({ id: "virtual-m1-~/Downloads/a.pdf", workspace_relpath: "~/Downloads/a.pdf" })])).toBe(false);
  expect(isOutsideProjectBundle("/work/app", [
    anAttachment({ id: "virtual-m1-~/Downloads/a.pdf", workspace_relpath: "~/Downloads/a.pdf" }),
    anAttachment({ id: "virtual-m1-~/Downloads/b.pdf", workspace_relpath: "~/Downloads/b.pdf" }),
  ])).toBe(false);
  // Sidebar "Open project folder" and files inside the project directory stay on the project tree.
  expect(isOutsideProjectBundle("/work/app", [anAttachment({ id: "virtual-project-/work/app", workspace_relpath: "/work/app", is_dir: true })])).toBe(false);
  expect(isOutsideProjectBundle("/work/app", [
    anAttachment({ id: "p1", workspace_relpath: "/work/app/src/a.ts" }),
    anAttachment({ id: "p2", workspace_relpath: "/work/app/src/b.ts" }),
  ])).toBe(false);
  expect(isOutsideProjectBundle(null, [a, b])).toBe(false);
});
