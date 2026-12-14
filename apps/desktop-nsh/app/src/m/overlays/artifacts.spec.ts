import { expect, test } from "bun:test";
import {
  absWorkspacePath,
  artifactByteSource,
  citedInWorkspace,
  decodeFileText,
  isHostCitedPath,
  artifactHref,
  artifactKind,
  bodyMentionsPath,
  htmlPreviewBlob,
  HTML_PREVIEW_SANDBOX,
  injectHtmlPreviewColorScheme,
  injectHtmlPreviewNonce,
  isInAppPreviewKind,
  isInlineImageName,
  previewLoadKey,
  pageCspNonce,
  handedOverPaths,
  linkifyWorkspacePaths,
  looksLikeWorkspaceHref,
  parseArtifactHref,
  parseWorkspaceHref,
  RENDER_TEXT_LIMIT,
  stripSvgActiveContent,
  terminalDirFor,
  tooLargeToRender,
} from "./artifacts.ts";

test("artifactKind maps extensions and directories", () => {
  expect(artifactKind("out/mock.png")).toBe("image");
  expect(artifactKind("icon.svg")).toBe("svg");
  expect(artifactKind("clip.mp4")).toBe("video");
  expect(artifactKind("note.md")).toBe("markdown");
  expect(artifactKind("todo/index.html")).toBe("html");
  expect(artifactKind("src/app.ts")).toBe("text");
  expect(artifactKind("Main.kt")).toBe("text");
  expect(artifactKind("Dockerfile")).toBe("text");
  expect(artifactKind("Makefile")).toBe("text");
  expect(artifactKind("deck.pptx")).toBe("presentation");
  expect(artifactKind("report.DOCX")).toBe("word");
  expect(artifactKind("data.xlsx")).toBe("spreadsheet");
  for (const file of ["old.doc", "old.xls", "old.ppt", "macro.docm", "macro.xlsm", "macro.pptm"]) {
    expect(artifactKind(file)).toBe("file");
  }
  for (const kind of ["word", "spreadsheet", "presentation"] as const) expect(isInAppPreviewKind(kind)).toBe(true);
  expect(artifactKind("src", { isDir: true })).toBe("directory");
  expect(isInAppPreviewKind("image")).toBe(true);
  expect(isInAppPreviewKind("pdf")).toBe(true);
  expect(isInAppPreviewKind("html")).toBe(true);
  expect(isInAppPreviewKind("text")).toBe(true);
  expect(isInAppPreviewKind("file")).toBe(false);
  expect(isInAppPreviewKind("directory")).toBe(false);
  expect(isInlineImageName("inbox/image-3.png")).toBe(true);
  expect(isInlineImageName("icon.SVG")).toBe(true);
  expect(isInlineImageName("clip.mp4")).toBe(false);
  expect(isInlineImageName("photos", { isDir: true })).toBe(false);
});

test("looksLikeWorkspaceHref accepts relative files and rejects urls", () => {
  expect(looksLikeWorkspaceHref("out/mock.png")).toBe(true);
  expect(looksLikeWorkspaceHref("report.md")).toBe(true);
  expect(looksLikeWorkspaceHref("https://example.com/spec")).toBe(false);
  // Elsewhere on the Mac is a file too; a route is not.
  expect(looksLikeWorkspaceHref("/Users/me/curio/index.html")).toBe(true);
  expect(looksLikeWorkspaceHref("~/my-projects/curio")).toBe(true);
  expect(looksLikeWorkspaceHref("file:///Users/me/curio/index.html#L10-L20")).toBe(true);
  expect(looksLikeWorkspaceHref("report.md:42")).toBe(true);
  expect(looksLikeWorkspaceHref("/sidebar")).toBe(false);
  expect(looksLikeWorkspaceHref("#heading")).toBe(false);
  expect(looksLikeWorkspaceHref("v1.2")).toBe(false);
});

test("parseWorkspaceHref resolves file:// URLs, line locators, and markdown heading anchors", () => {
  expect(parseWorkspaceHref("file:///Users/me/project/notes.md")).toBe("/Users/me/project/notes.md");
  expect(parseWorkspaceHref("file:///Users/me/project/notes.md#L10-L20")).toBe("/Users/me/project/notes.md");
  expect(parseWorkspaceHref("file:///Users/me/My%20Project/notes.md:42:5")).toBe("/Users/me/My Project/notes.md");
  expect(parseWorkspaceHref("file:///C:/Users/me/notes.md#L1")).toBe("C:\\Users\\me\\notes.md");
  expect(parseWorkspaceHref("src/app.ts:42:5")).toBe("src/app.ts");
  expect(parseWorkspaceHref("notes.md#L10-L20")).toBe("notes.md");
  expect(parseWorkspaceHref("docs/behavior.md#spend-cap")).toBe("docs/behavior.md");
  expect(parseWorkspaceHref("behavior.en.md#spend-cap")).toBe("behavior.en.md");
  expect(parseWorkspaceHref("docs/C#/guide.md")).toBe("docs/C#/guide.md");
  expect(parseWorkspaceHref("dir/issue#1.md")).toBe("dir/issue#1.md");
  expect(parseWorkspaceHref("#top")).toBeNull();
  expect(parseWorkspaceHref("https://example.com/a.md#L10")).toBeNull();
  expect(parseWorkspaceHref("file:///")).toBeNull();
});

test("artifact href round-trips a relative path", () => {
  const href = artifactHref("out/mock.png");
  expect(href.startsWith("artifact:")).toBe(true);
  expect(parseArtifactHref(href)).toBe("out/mock.png");
});

test("artifact href round-trips CJK paths and undoes marked double-encoding", () => {
  const path = "inbox/制片交接-转审片-v5.md";
  expect(parseArtifactHref(artifactHref(path))).toBe(path);
  expect(parseArtifactHref(artifactHref(encodeURI(path)))).toBe(path);
  const doubleEncoded = `artifact:${encodeURIComponent(encodeURI(path))}`;
  expect(parseArtifactHref(doubleEncoded)).toBe(path);
});

test("artifactByteSource never reads a made-up attachment id through the attachment endpoint", () => {
  for (const id of ["virtual-preview-shots/k_06.jpg", "virtual-m-1-shots/k_06.jpg"]) {
    expect(
      artifactByteSource({
        mode: "cited",
        relpath: "shots/k_06.jpg",
        attachment: { id, message_id: "m-1", workspace_relpath: "shots/k_06.jpg", original_filename: "k_06.jpg", created_at: "" },
      }),
    ).toBe("workspace");
  }
});

test("artifactByteSource loads uncited chat links from the workspace", () => {
  expect(
    artifactByteSource({
      mode: "cited",
      relpath: "inbox/gen/clip.mp4",
      attachment: {
        id: "att-1",
        message_id: "m-1",
        workspace_relpath: "inbox/gen/clip.mp4",
        original_filename: "clip.mp4",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    }),
  ).toBe("attachment");
  expect(
    artifactByteSource({
      mode: "cited",
      relpath: "inbox/gen/clip.mp4",
      attachment: null,
    }),
  ).toBe("workspace");
  expect(
    artifactByteSource({
      mode: "cited",
      relpath: "inbox/gen/clip.mp4",
      attachment: {
        id: "att-1",
        message_id: "m-1",
        workspace_relpath: "inbox/gen/clip.mp4",
        original_filename: "clip.mp4",
        created_at: "2026-01-01T00:00:00.000Z",
        exists: false,
      },
    }),
  ).toBe("workspace");
  expect(
    artifactByteSource({
      mode: "cited",
      relpath: "inbox/gen",
      attachment: {
        id: "att-1",
        message_id: "m-1",
        workspace_relpath: "inbox/gen",
        original_filename: "gen",
        created_at: "2026-01-01T00:00:00.000Z",
        is_dir: true,
      },
    }),
  ).toBeNull();
  expect(artifactByteSource({ mode: "workspace", relpath: "inbox/gen/clip.mp4" })).toBe("workspace");
  expect(artifactByteSource({ mode: "workspace", relpath: "" })).toBeNull();
});

test("absWorkspacePath joins inside the root and rejects escapes", () => {
  expect(absWorkspacePath("/Users/me/ws", "out/mock.png")).toBe("/Users/me/ws/out/mock.png");
  expect(absWorkspacePath("/Users/me/ws", "../secret.txt")).toBeNull();
  expect(absWorkspacePath("/Users/me/ws", "a/../../secret.txt")).toBeNull();
});

test("a path written absolute is where it says, and one from ~ waits for the Mac's home", () => {
  expect(absWorkspacePath("/Users/me/ws", "/etc/hosts")).toBe("/etc/hosts");
  expect(absWorkspacePath(null, "/Users/me/curio/index.html")).toBe("/Users/me/curio/index.html");
  expect(absWorkspacePath("/Users/me/ws", "~/my-projects/curio")).toBeNull();
  expect(absWorkspacePath("/Users/me/ws", "~/my-projects/curio", "/Users/me")).toBe("/Users/me/my-projects/curio");
  expect(absWorkspacePath(null, "out/mock.png")).toBeNull();
  expect(absWorkspacePath("C:\\ws", "D:\\notes\\a.md")).toBe("D:\\notes\\a.md");
  for (const path of ["/Users/me/x", "~/x", "C:\\x"]) expect([path, isHostCitedPath(path)]).toEqual([path, true]);
  for (const path of ["out/x", "~x", "x.md"]) expect([path, isHostCitedPath(path)]).toEqual([path, false]);
});

test("citedInWorkspace: relative paths and absolute ones under the root; the rest is elsewhere", () => {
  expect(citedInWorkspace("/Users/me/ws", "out/a.md")).toBe(true);
  expect(citedInWorkspace("/Users/me/ws", "/Users/me/ws/out/a.md")).toBe(true);
  expect(citedInWorkspace("/Users/me/ws/", "/Users/me/ws")).toBe(true);
  expect(citedInWorkspace("/Users/me/ws", "/Users/me/ws2/a.md")).toBe(false);
  expect(citedInWorkspace("/Users/me/ws", "/tmp/a.md")).toBe(false);
  expect(citedInWorkspace(null, "/tmp/a.md")).toBe(false);
  // Under ~ it is known once the home is.
  expect(citedInWorkspace("/Users/me/ws", "~/ws/a.md")).toBe(false);
  expect(citedInWorkspace("/Users/me/ws", "~/ws/a.md", "/Users/me")).toBe(true);
  expect(citedInWorkspace("C:\\ws", "C:\\ws\\a.md")).toBe(true);
});

test("absWorkspacePath joins a Windows root with backslashes", () => {
  expect(absWorkspacePath("C:\\Users\\me\\ws", "out/mock.png")).toBe("C:\\Users\\me\\ws\\out\\mock.png");
  expect(absWorkspacePath("C:\\Users\\me\\ws", "../secret.txt")).toBeNull();
});

test("terminalDirFor opens a folder in itself and a file in the folder that holds it", () => {
  expect(terminalDirFor("/Users/me/ws", "out/assets", "dir")).toBe("/Users/me/ws/out/assets");
  expect(terminalDirFor("/Users/me/ws/", "out/assets/logo.png", "file")).toBe("/Users/me/ws/out/assets");
  expect(terminalDirFor("/Users/me/ws", "README.md", "file")).toBe("/Users/me/ws");
  expect(terminalDirFor("/Users/me/ws", "../elsewhere", "dir")).toBeNull();
  expect(terminalDirFor("/Users/me/ws", "/Users/me/curio/index.html", "file")).toBe("/Users/me/curio");
  expect(terminalDirFor(null, "/Users/me/curio", "dir")).toBe("/Users/me/curio");
  expect(terminalDirFor(null, "/notes.md", "file")).toBe("/");
  expect(terminalDirFor(null, "~/curio/a.md", "file")).toBeNull();
  expect(terminalDirFor(null, "~/curio/a.md", "file", "/Users/me")).toBe("/Users/me/curio");
  expect(terminalDirFor(null, "C:\\notes.md", "file")).toBe("C:\\");
});

test("terminalDirFor joins onto a Windows root with backslashes", () => {
  expect(terminalDirFor("C:\\Users\\me\\ws", "out/assets/logo.png", "file")).toBe("C:\\Users\\me\\ws\\out\\assets");
});

test("handedOverPaths keeps a bare 附件： line and the stored rows", () => {
  const path = "BEACON_ZERO/assets/storyboards/EP01/C01_START.png";
  expect(handedOverPaths(`成果已归档。\n附件：${path}`, ["out/mock.png"])).toEqual([path, "out/mock.png"]);
  expect(handedOverPaths(`附件：${path}`, [path])).toEqual([path]);
});

test("linkifyWorkspacePaths and bodyMentionsPath", () => {
  expect(linkifyWorkspacePaths("写了 report.md", ["report.md"])).toBe("写了 [report.md](report.md)");
  expect(bodyMentionsPath("写了 [report.md](report.md)", "report.md")).toBe(true);
  expect(bodyMentionsPath("hello", "report.md")).toBe(false);
});

test("linkifyWorkspacePaths links a code span only when it is just a path", () => {
  expect(linkifyWorkspacePaths("跑 `cat src/a.ts`，看 `src/a.ts`")).toBe("跑 `cat src/a.ts`，看 [src/a.ts](src/a.ts)");
  expect(linkifyWorkspacePaths("跑 `open work/a.png` 和 work/a.png", ["work/a.png"])).toBe(
    "跑 `open work/a.png` 和 [work/a.png](work/a.png)",
  );
  expect(linkifyWorkspacePaths("看 `docs/My Notes.md`")).toBe("看 `docs/My Notes.md`");
  expect(linkifyWorkspacePaths("代码 `[x](y)` 照旧")).toBe("代码 `[x](y)` 照旧");
});

test("linkifyWorkspacePaths writes a known path with a space as a destination that parses", () => {
  const path = "docs/My Notes.md";
  expect(linkifyWorkspacePaths(`看 \`${path}\``, [path])).toBe(`看 [${path}](<${path}>)`);
  expect(linkifyWorkspacePaths(`看 ${path} 吧`, [path, "Notes.md"])).toBe(`看 [${path}](<${path}>) 吧`);
});



test("stripSvgActiveContent removes scripts and handlers", () => {
  const svg = `<svg><script>alert(1)</script><g onclick="alert(1)"><text>ok</text></g></svg>`;
  const cleaned = stripSvgActiveContent(svg);
  expect(cleaned).not.toContain("<script>");
  expect(cleaned).not.toContain("onclick");
  expect(cleaned).toContain("ok");
});

test("stripSvgActiveContent fails closed on unquoted and unclosed active content", () => {
  expect(stripSvgActiveContent("<svg/onload=alert(1)>").toLowerCase()).not.toContain("onload");
  expect(stripSvgActiveContent("<svg><script src=x>").toLowerCase()).not.toContain("<script");
  expect(stripSvgActiveContent("<svg><a href=javascript:alert(1)>x</a></svg>")).not.toContain("javascript:");
  expect(stripSvgActiveContent("<svg><foreignObject><div/></foreignObject></svg>").toLowerCase()).not.toContain("foreignobject");
  expect(stripSvgActiveContent(`<svg><animate attributeName="href" values="javascript:alert(1)" /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><set attributeName="href" to="javascript:alert(1)" /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><animate from="javascript:alert(1)" to="https://example.test" /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><animate values="data:text/html,alert(1)" /></svg>`)).not.toContain("data:");
  expect(stripSvgActiveContent(`<svg><set to="vbscript:alert(1)" /></svg>`)).not.toContain("vbscript:");
  expect(stripSvgActiveContent(`<svg><animate begin="javascript:alert(1)" /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><animate end="javascript:alert(1)" /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><set begin=javascript:alert(1) /></svg>`)).not.toContain("javascript:");
  expect(stripSvgActiveContent(`<svg><animate end="data:text/html,alert(1)" /></svg>`)).not.toContain("data:");
  expect(stripSvgActiveContent(`<svg><set begin="vbscript:alert(1)" /></svg>`)).not.toContain("vbscript:");
});

test("html preview sandbox runs scripts in an opaque origin", () => {
  expect(HTML_PREVIEW_SANDBOX.split(/\s+/)).toContain("allow-scripts");
  expect(HTML_PREVIEW_SANDBOX.split(/\s+/)).toContain("allow-modals");
  expect(HTML_PREVIEW_SANDBOX.split(/\s+/)).not.toContain("allow-same-origin");
  expect(htmlPreviewBlob("<h1>ok</h1>").type).toBe("text/html;charset=utf-8");
});

test("injectHtmlPreviewColorScheme stamps the messenger light or dark scheme", () => {
  const withHead = `<html><head><title>x</title></head><body></body></html>`;
  expect(injectHtmlPreviewColorScheme(withHead, "dark")).toContain(
    '<meta name="color-scheme" content="dark">',
  );
  const replaced = injectHtmlPreviewColorScheme(
    `<head><meta name="color-scheme" content="light"></head>`,
    "dark",
  );
  expect(replaced).toContain('content="dark"');
  expect(replaced).not.toContain('content="light"');
});

test("injectHtmlPreviewNonce stamps script and style tags for inherited CSP", () => {
  const html = `<style>.a{color:red}</style><script>1</script><script type="module">2</script><script nonce="keep">3</script>`;
  const out = injectHtmlPreviewNonce(html, "abc");
  expect(out).toContain('<style nonce="abc">');
  expect(out).toContain('<script nonce="abc">');
  expect(out).toContain('<script nonce="abc" type="module">');
  expect(out).toContain('<script nonce="keep">');
  expect(injectHtmlPreviewNonce(html, null)).toBe(html);
  expect(injectHtmlPreviewNonce(html, `ab"c`)).toBe(html);
});

test("pageCspNonce reads the IDL nonce", () => {
  const doc = {
    querySelectorAll() {
      return [{ nonce: "from-idl", getAttribute: () => null }];
    },
  } as unknown as Document;
  expect(pageCspNonce(doc)).toBe("from-idl");
  expect(pageCspNonce(null)).toBeNull();
});

/**
 * The bug: a playing video restarted whenever the citing message left the loaded transcript —
 * switching sessions, or continuing an interrupted turn. The file never changed; only the endpoint
 * that would serve it did.
 */
test("the preview load key ignores whether the citing message is still loaded", () => {
  const whileCited = previewLoadKey({
    path: "runs/clip.mp4",
    kind: "video",
    source: "attachment",
    attachmentId: "att-1",
  });
  const onceOrphaned = previewLoadKey({
    path: "runs/clip.mp4",
    kind: "video",
    source: "workspace",
    attachmentId: null,
  });
  expect(whileCited).toBe(onceOrphaned as string);
  // A second attachment citing the same file is still the same bytes.
  expect(
    previewLoadKey({ path: "runs/clip.mp4", kind: "video", source: "attachment", attachmentId: "att-2" }),
  ).toBe(whileCited as string);
});

test("another file, or another way of rendering it, is another load", () => {
  const clip = previewLoadKey({ path: "runs/clip.mp4", kind: "video", source: "workspace" });
  expect(previewLoadKey({ path: "runs/other.mp4", kind: "video", source: "workspace" })).not.toBe(clip);
  expect(previewLoadKey({ path: "runs/clip.mp4", kind: "text", source: "workspace" })).not.toBe(clip);
});

test("nothing to fetch has no key, and a pathless attachment keys on its id", () => {
  expect(previewLoadKey({ path: "runs/clip.mp4", kind: "video", source: null })).toBeNull();
  expect(previewLoadKey({ path: "  ", kind: "video", source: "attachment", attachmentId: null })).toBeNull();
  expect(previewLoadKey({ path: "", kind: "video", source: "attachment", attachmentId: "att-9" })).toBe(
    "video|att:att-9",
  );
});

test("a text file reads as UTF-8, else as GB18030, else with what cannot be read replaced", () => {
  expect(decodeFileText(new TextEncoder().encode("遮天 ok"))).toEqual({ text: "遮天 ok", encoding: "utf-8" });
  // 「遮天」 as a Chinese Windows machine saves it.
  expect(decodeFileText(Uint8Array.from([0xd5, 0xda, 0xcc, 0xec, 0x0d, 0x0a]))).toEqual({ text: "遮天\r\n", encoding: "gb18030" });
  expect(decodeFileText(Uint8Array.from([0x61, 0xff, 0x62]))).toEqual({ text: "a\uFFFDb", encoding: null });
});

test("Markdown past the limit, and HTML that shows that much text, are too large to render", () => {
  const long = "字".repeat(RENDER_TEXT_LIMIT + 1);
  expect(tooLargeToRender("markdown", long)).toBe(true);
  expect(tooLargeToRender("markdown", "字".repeat(RENDER_TEXT_LIMIT))).toBe(false);
  expect(tooLargeToRender("html", `<body><p>${long}</p></body>`)).toBe(true);
  // A report carrying megabytes of chart script shows a few words.
  const script = `<script>var data = "${"x".repeat(RENDER_TEXT_LIMIT * 4)}";</script>`;
  expect(tooLargeToRender("html", `<body><h1>报告</h1>${script}</body>`)).toBe(false);
  expect(tooLargeToRender("text", long)).toBe(false);
});
