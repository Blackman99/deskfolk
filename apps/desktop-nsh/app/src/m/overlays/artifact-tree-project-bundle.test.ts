import "../../platform/install";
import { expect, test } from "nsh/test";
import type { Attachment } from "@real-bot/protocol";
import { state } from "../../lib/reactive.ts";
import { copyFor } from "../copy.ts";
import type { MessengerApi } from "../messenger-api.ts";
import { settle } from "../test-async.ts";
import { ArtifactTreeSource } from "./artifact-tree-source.svelte.ts";
import type { ArtifactTreeNode } from "./artifact-tree.ts";

const t = copyFor("zh");

const att = (id: string, path: string, extra: Partial<Attachment> = {}): Attachment =>
  ({ id, message_id: "m1", workspace_relpath: path, original_filename: path.split("/").pop() ?? path, created_at: "", ...extra }) as Attachment;

const paths = (nodes: readonly ArtifactTreeNode[]): string[] =>
  nodes.flatMap((node) => [node.path, ...paths(node.children ?? [])]);

test("a project session preview shows the cited tree for an inbox attachment bundle and keeps the project tree for single outside files", async () => {
  const siblings = state<Attachment[]>([att("a1", "inbox/shot-1.png"), att("a2", "inbox/shot-2.png")]);
  const relpath = state("inbox/shot-1.png");
  const listed: string[] = [];
  const api = {
    workspaceTree: async (dir: string) => {
      listed.push(dir);
      return { path: dir, items: [{ name: "src", path: "src", kind: "dir" as const }], truncated: false };
    },
  } as unknown as MessengerApi;

  const tree = new ArtifactTreeSource({
    api: () => api,
    mode: () => "cited",
    taskId: () => null,
    siblings: () => siblings.get(),
    workspacePath: () => "/ws",
    relpath: () => relpath.get(),
    dirty: () => false,
    t: () => t,
    onOpenTerminal: () => undefined,
    showGone: () => {},
    projectDir: () => "/work/app",
  });
  tree.watchWorkspace();
  await settle();

  // Multi-file inbox bundle: cited tree, not the project directory.
  expect(tree.projectRoot).toBeNull();
  expect(tree.lazy).toBe(false);
  expect(listed).toEqual([]);
  expect(paths(tree.tree)).toEqual(["inbox", "inbox/shot-1.png", "inbox/shot-2.png"]);

  // Clicking the second image in the bundle keeps the inbox tree.
  relpath.set("inbox/shot-2.png");
  await settle();
  expect(tree.projectRoot).toBeNull();
  expect(paths(tree.tree)).toEqual(["inbox", "inbox/shot-1.png", "inbox/shot-2.png"]);

  // Opening a single file from elsewhere (ADR 0095 decision 29) still shows the project tree.
  siblings.set([att("virtual-m2-~/Downloads/report.pdf", "~/Downloads/report.pdf")]);
  relpath.set("~/Downloads/report.pdf");
  await settle();
  expect(tree.projectRoot).toBe("/work/app");
  expect(tree.lazy).toBe(true);
  expect(listed).toContain("/work/app");
  expect(paths(tree.tree)).toEqual(["/work/app/src"]);

  // Returning to the inbox bundle switches back to the cited tree cleanly.
  siblings.set([att("a1", "inbox/shot-1.png"), att("a2", "inbox/shot-2.png")]);
  relpath.set("inbox/shot-1.png");
  await settle();
  expect(tree.projectRoot).toBeNull();
  expect(tree.lazy).toBe(false);
  expect(paths(tree.tree)).toEqual(["inbox", "inbox/shot-1.png", "inbox/shot-2.png"]);

  tree.destroy();
});
