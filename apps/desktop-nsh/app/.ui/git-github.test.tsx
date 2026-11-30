import { expect, test } from "nsh/test";
import { openStory } from "./fixture";

const DETAIL = "id:git-github-detail";
const FAILED = "读取详情失败，稍后再试";
const has = (texts: string[], part: string) => texts.some((t) => t.includes(part));

async function openIssues(params: Record<string, unknown> = {}, width = 1100) {
  const app = await openStory("git-github", { width, height: 720 }, params);
  await app.waitFor("id:git-gh-kind-issues", { timeout: 15_000 });
  await app.press("id:git-gh-kind-issues");
  await app.waitFor("id:git-gh-issue-339");
  return app;
}

test("pressing a row marks it and shows its header at once, and the body when it comes", async () => {
  const app = await openIssues();
  const tint = app.viewStyle("id:git-gh-kind-issues")!.backgroundColor;

  await app.press("id:git-gh-issue-339");
  // Nothing has answered yet: the row and the header follow the press, not the request.
  expect(app.texts()).toContain("pending 1 calls 1");
  expect(app.viewStyle("id:git-gh-issue-339")!.backgroundColor).toBe(tint);
  expect(app.shows(`${DETAIL} >> text:Handle navbar item click dynamically`)).toBe(true);
  expect(has(app.texts(), "Body of #339")).toBe(false);

  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));
  expect(has(app.texts(), "Comment on #339")).toBe(true);
});

test("a later press wins over an earlier answer that lands after it", async () => {
  const app = await openIssues();
  const tint = app.viewStyle("id:git-gh-kind-issues")!.backgroundColor;

  await app.press("id:git-gh-issue-339");
  await app.press("id:git-gh-issue-334");
  expect(app.viewStyle("id:git-gh-issue-334")!.backgroundColor).toBe(tint);
  expect(app.viewStyle("id:git-gh-issue-339")!.backgroundColor).not.toBe(tint);
  expect(app.shows(`${DETAIL} >> text:More examples needed`)).toBe(true);

  // Release answers newest first, so #339's answer lands last.
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #334"));
  await app.wait(50);
  expect(has(app.texts(), "Body of #339")).toBe(false);
  expect(app.shows(`${DETAIL} >> text:More examples needed`)).toBe(true);
});

test("a request that fails says so and keeps the row marked", async () => {
  const app = await openIssues();
  const tint = app.viewStyle("id:git-gh-kind-issues")!.backgroundColor;

  await app.press("id:git-gh-issue-310");
  await app.press("id:gh-story-fail");
  await app.waitUntil(() => app.texts().includes(FAILED));
  expect(app.viewStyle("id:git-gh-issue-310")!.backgroundColor).toBe(tint);
  expect(app.shows(`${DETAIL} >> text:Code Block Component`)).toBe(true);
});

test("an item read before shows at once when pressed again", async () => {
  const app = await openIssues();

  await app.press("id:git-gh-issue-339");
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));
  await app.press("id:git-gh-issue-334");
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #334"));

  await app.press("id:git-gh-issue-339");
  // Shown from what was read, before the request made to refresh it has answered.
  expect(has(app.texts(), "Body of #339")).toBe(true);
  expect(has(app.texts(), "Body of #334")).toBe(false);
  await app.press("id:gh-story-release");
  await app.wait(50);
  expect(has(app.texts(), "Body of #339")).toBe(true);
});

test("a body still on its way says so only once it takes a while", async () => {
  const app = await openIssues();

  await app.press("id:git-gh-issue-339");
  expect(app.texts()).not.toContain("正在加载…");
  await app.waitUntil(() => app.texts().includes("正在加载…"));
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));
  expect(app.texts()).not.toContain("正在加载…");
});

test("resting the mouse on a row reads its detail, and the press joins that read", async () => {
  const app = await openIssues();

  await app.hover("id:git-gh-issue-334");
  await app.waitUntil(() => app.texts().includes("pending 1 calls 1"));
  await app.press("id:git-gh-issue-334");
  expect(app.texts()).toContain("pending 1 calls 1");
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #334"));
});

test("on a remote link a press drops the read before it, and reads nothing ahead or again", async () => {
  const app = await openIssues({ remote: true });

  // One request at a time: the earlier press's read leaves the line.
  await app.press("id:git-gh-issue-339");
  await app.press("id:git-gh-issue-334");
  expect(app.texts()).toContain("pending 1 calls 2");
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #334"));

  // Resting the mouse reads nothing.
  await app.hover("id:git-gh-issue-310");
  await app.wait(300);
  expect(app.texts()).toContain("pending 0 calls 2");

  // An item read before shows as it was, without a refresh.
  await app.press("id:git-gh-issue-339");
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));
  await app.press("id:git-gh-issue-334");
  expect(has(app.texts(), "Body of #334")).toBe(true);
  expect(app.texts()).toContain("pending 0 calls 3");
});

test("a picture on GitHub shows in the body, read by the runtime, with the text after it", async () => {
  const app = await openIssues({ instant: true });

  await app.press("id:git-gh-issue-487");
  await app.waitFor("id:md-web-image");
  expect(app.shows(`${DETAIL} >> id:md-web-image`)).toBe(true);
  expect(has(app.texts(), "Reproduction")).toBe(true);
  expect(has(app.texts(), "After the pictures.")).toBe(true);
  // Both pictures were asked of the runtime; none was left loading.
  await app.waitFor("id:md-web-image-failed");
  expect(app.shows("id:md-web-image-loading")).toBe(false);
  expect(app.texts()).toContain("images 2");
});

test("a picture the runtime will not read is a line that says so, not an empty box", async () => {
  const app = await openIssues({ instant: true });

  await app.press("id:git-gh-issue-487");
  await app.waitFor("id:md-web-image-failed");
  expect(app.shows("id:md-web-image-failed >> text:a chart · 图片未能显示，点按在浏览器中打开")).toBe(true);
  expect(app.shows("id:md-web-image-loading")).toBe(false);
});

test("pictures read once show at once when the issue is opened again", async () => {
  const app = await openIssues({ instant: true });

  await app.press("id:git-gh-issue-487");
  await app.waitFor("id:md-web-image");
  await app.waitFor("id:md-web-image-failed");
  const asked = app.texts().find((t) => t.startsWith("images "));
  await app.press("id:git-gh-issue-339");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));
  await app.press("id:git-gh-issue-487");
  await app.waitFor("id:md-web-image");
  // The GitHub picture comes from what was read; only the refused one is asked again.
  expect(app.texts().find((t) => t.startsWith("images "))).toBe(`images ${Number(asked!.slice(7)) + 1}`);
});

test("on the phone's page a drill-in shows the pressed item, never the one read before", async () => {
  const app = await openIssues({ narrow: true }, 420);

  await app.press("id:git-gh-issue-339");
  await app.waitFor(DETAIL);
  expect(app.shows("id:git-gh-list-pane")).toBe(false);
  expect(app.shows(`${DETAIL} >> text:Handle navbar item click dynamically`)).toBe(true);
  await app.press("id:gh-story-release");
  await app.waitUntil(() => has(app.texts(), "Body of #339"));

  await app.press("id:git-gh-detail-back");
  await app.waitFor("id:git-gh-issue-334");
  await app.press("id:git-gh-issue-334");
  await app.waitFor(DETAIL);
  expect(app.shows(`${DETAIL} >> text:More examples needed`)).toBe(true);
  expect(has(app.texts(), "Body of #339")).toBe(false);
});
