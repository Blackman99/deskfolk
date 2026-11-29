import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

const HL_MAIN = "id:git-ctx-wt-feat/nav-progress";
const HL_LINKED = "id:git-ctx-wt-feat/dart-integration";
const STEEZ_MAIN = "id:git-ctx-wt-feat/highlight-tags";
const STEEZ_LINKED = "id:git-ctx-wt-feat/all-chain-labels";

test("the repo/worktree picker draws several repositories as a tree whose repos fold and unfold", async () => {
  const app = await openStory("git-picker", { width: 900, height: 640 });
  await app.waitFor("id:git-context-popover", { timeout: 15_000 });
  await app.waitFor("id:git-ctx-repo-toggle-steez");
  expect(app.shows("id:git-ctx-repo-toggle-hl-social")).toBe(true);
  for (const row of [HL_MAIN, HL_LINKED, STEEZ_MAIN, STEEZ_LINKED]) expect(app.shows(row)).toBe(true);

  // Pressing a repository folds it in place: its worktrees go, the picker stays open, the count shows.
  await app.press("id:git-ctx-repo-toggle-steez");
  await app.waitUntil(() => !app.shows(STEEZ_MAIN));
  expect(app.shows(STEEZ_LINKED)).toBe(false);
  expect(app.shows("id:git-context-popover")).toBe(true);
  expect(app.shows(HL_MAIN)).toBe(true);
  expect(app.texts()).toContain("3");

  // Pressing it again unfolds it.
  await app.press("id:git-ctx-repo-toggle-steez");
  await app.waitFor(STEEZ_LINKED);

  // A worktree row still picks it.
  await app.press("text:feat/all-chain-labels");
  await app.waitUntil(() => app.texts().includes("picked steez .wt/steez-alltags"));
});

test("reopening the picker unfolds the repository being viewed and keeps the others as they were", async () => {
  const app = await openStory("git-picker", { width: 900, height: 640 });
  await app.waitFor("id:git-ctx-repo-toggle-steez", { timeout: 15_000 });

  await app.press("id:git-ctx-repo-toggle-hl-social");
  await app.press("id:git-ctx-repo-toggle-steez");
  await app.waitUntil(() => !app.shows(HL_MAIN) && !app.shows(STEEZ_MAIN));

  await app.press("id:git-picker-close");
  await app.waitUntil(() => !app.shows("id:git-context-popover"));
  await app.press("id:git-picker-open");
  await app.waitFor("id:git-context-popover");

  await app.waitFor(HL_MAIN);
  expect(app.shows(HL_LINKED)).toBe(true);
  expect(app.shows(STEEZ_MAIN)).toBe(false);
});

test("a single repository lists its worktrees without a root row", async () => {
  const app = await openStory("git-picker", { width: 900, height: 640 }, { single: true });
  await app.waitFor(HL_MAIN, { timeout: 15_000 });
  expect(app.shows(HL_LINKED)).toBe(true);
  expect(app.shows("id:git-ctx-repo-toggle-hl-social")).toBe(false);
});
