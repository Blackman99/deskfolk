import { describe, expect, test } from "bun:test";
import {
  attachmentLinePaths,
  extensionOf,
  looksLikeHostAbsolutePath,
  looksLikeWorkspacePath,
  normalizeCitedPath,
  parseFileHref,
  stripPathLineSuffix,
  stripWorkspaceHrefFragment,
  withoutAttachmentDeclarations,
} from "./cited-path.ts";

describe("looksLikeWorkspacePath", () => {
  test("accepts slash paths and known extensions", () => {
    expect(looksLikeWorkspacePath("out/mock.png")).toBe(true);
    expect(looksLikeWorkspacePath("src/app.ts")).toBe(true);
    expect(looksLikeWorkspacePath("report.md")).toBe(true);
    expect(looksLikeWorkspacePath("notes.markdown")).toBe(true);
    expect(looksLikeWorkspacePath("./notes/a.txt")).toBe(true);
    expect(looksLikeWorkspacePath("src/ui/Home.svelte")).toBe(true);
  });

  test("rejects bare words, versions, urls, and mentions", () => {
    expect(looksLikeWorkspacePath("v1.2")).toBe(false);
    expect(looksLikeWorkspacePath("hello")).toBe(false);
    expect(looksLikeWorkspacePath("https://example.com/spec")).toBe(false);
    expect(looksLikeWorkspacePath("mailto:a@b.c")).toBe(false);
    expect(looksLikeWorkspacePath("artifact:out/a.png")).toBe(false);
    expect(looksLikeWorkspacePath("@开发")).toBe(false);
  });

  test("a POSIX absolute path or one from ~ is a path, wherever it is; routes, templates and regexes are not", () => {
    for (const path of ["/Users/me/curio/index.html", "/Users/me/curio", "/tmp/out/", "~/my-projects/curio", "~/a.md"]) {
      expect([path, looksLikeWorkspacePath(path)]).toEqual([path, true]);
    }
    for (const path of ["/sidebar", "/api/v1/tasks/{task_id}", "/\\s+/g", "//cdn.example/x.js", "/", "/a b/c"]) {
      expect([path, looksLikeWorkspacePath(path)]).toEqual([path, false]);
    }
  });
});

describe("normalizeCitedPath", () => {
  test("strips angle brackets and a leading ./", () => {
    expect(normalizeCitedPath(" <out/a.png> ")).toBe("out/a.png");
    expect(normalizeCitedPath("./notes/a.txt")).toBe("notes/a.txt");
    expect(normalizeCitedPath("")).toBeNull();
  });

  test("a relative path with Windows separators is the same workspace path with slashes", () => {
    expect(normalizeCitedPath("src\\foo.ts")).toBe("src/foo.ts");
    expect(normalizeCitedPath(".\\notes\\a.txt")).toBe("notes/a.txt");
    expect(normalizeCitedPath("..\\x\\y.csv")).toBe("../x/y.csv");
    expect(normalizeCitedPath("<work\\周报 v2\\out.md>")).toBe("work/周报 v2/out.md");
    expect(normalizeCitedPath("src/ui\\Home.svelte")).toBe("src/ui/Home.svelte");
    expect(normalizeCitedPath("src\\components\\")).toBe("src/components/");
  });

  test("a Windows host path, and backslashes that are not separators, stay as written", () => {
    expect(normalizeCitedPath("C:\\Users\\me\\ws\\a.csv")).toBe("C:\\Users\\me\\ws\\a.csv");
    expect(normalizeCitedPath("C:/Users/me/ws/a.csv")).toBe("C:/Users/me/ws/a.csv");
    expect(normalizeCitedPath("\\\\server\\share\\a.csv")).toBe("\\\\server\\share\\a.csv");
    expect(normalizeCitedPath("\\d+")).toBe("\\d+");
    expect(normalizeCitedPath("a \\ b")).toBe("a \\ b");
    expect(normalizeCitedPath("a\\\\b")).toBe("a\\\\b");
    expect(normalizeCitedPath("artifact:out\\a.png")).toBe("artifact:out\\a.png");
  });
});

describe("Windows paths in citations", () => {
  test("a backslashed relative path looks like a path with a known suffix or a leading .\\", () => {
    expect(looksLikeWorkspacePath("src\\foo.ts")).toBe(true);
    expect(looksLikeWorkspacePath("a\\b.csv")).toBe(true);
    expect(looksLikeWorkspacePath(".\\build")).toBe(true);
    expect(looksLikeWorkspacePath("..\\docs")).toBe(true);
    // A registry key, an escape, a regex: text.
    expect(looksLikeWorkspacePath("HKCU\\Software\\Deskfolk")).toBe(false);
    expect(looksLikeWorkspacePath("a\\n")).toBe(false);
    expect(looksLikeWorkspacePath("\\d+")).toBe(false);
    expect(looksLikeWorkspacePath("\\\\n")).toBe(false);
  });

  test("a Windows host path is a host path, with or without a suffix", () => {
    for (const path of ["C:\\x\\y.csv", "C:\\Users\\me\\ws", "C:/Users/me/ws", "\\\\server\\share\\dir"]) {
      expect([path, looksLikeWorkspacePath(path), looksLikeHostAbsolutePath(path)]).toEqual([path, true, true]);
    }
    expect(looksLikeHostAbsolutePath("/Users/me/ws")).toBe(true);
    for (const path of ["src\\foo.ts", "src/foo.ts", "~/x", "\\x", "C:", "C:x", "\\\\server"]) {
      expect([path, looksLikeHostAbsolutePath(path)]).toEqual([path, false]);
    }
  });

  test("the attachment line shape takes backslashed paths too", () => {
    expect(attachmentLinePaths("附件：out\\mock.png")).toEqual(["out/mock.png"]);
  });
});

describe("attachmentLinePaths", () => {
  test("collects paths written the way the transcript writes an attachment", () => {
    const body = [
      "成果已归档。",
      "附件：BEACON_ZERO/assets/storyboards/EP01/C01_START.png",
      "- 附件: BEACON_ZERO/assets/storyboards/EP01/C01_END.png",
      "附件：https://example.com/a.png",
      "正文里提到附件：但不是单独一行 out/skip.png",
    ].join("\n");
    expect(attachmentLinePaths(body)).toEqual([
      "BEACON_ZERO/assets/storyboards/EP01/C01_START.png",
      "BEACON_ZERO/assets/storyboards/EP01/C01_END.png",
    ]);
  });

  test("leaves an already-linkified handoff line alone", () => {
    const path = "out/mock.png";
    expect(attachmentLinePaths(`附件：[${path}](${path})`)).toEqual([]);
  });
});

describe("withoutAttachmentDeclarations", () => {
  test("drops raw and linkified handoff lines and keeps the report", () => {
    const path = "BEACON_ZERO/assets/storyboards/EP01/C01_START.png";
    const body = [`成果已归档。`, `附件：${path}`, `附件：[out/mock.png](out/mock.png)`, ``, `请复核。`].join("\n");
    expect(withoutAttachmentDeclarations(body)).toBe("成果已归档。\n\n请复核。");
  });
});

describe("extensionOf", () => {
  test("returns the lowercased suffix after the last dot", () => {
    expect(extensionOf("Main.KT")).toBe("kt");
    expect(extensionOf("out/mock.png")).toBe("png");
    expect(extensionOf("Makefile")).toBe("");
    expect(extensionOf(".gitignore")).toBe("");
  });
});

describe("parseFileHref and line suffixes", () => {
  test("parses POSIX, localhost, Windows, UNC, percent-encoded, and anchored file:// URLs", () => {
    expect(parseFileHref("file:///Users/me/project/notes.md")).toBe("/Users/me/project/notes.md");
    expect(parseFileHref("file:///Users/me/project/notes.md#L10-L20")).toBe("/Users/me/project/notes.md");
    expect(parseFileHref("file:///Users/me/project/notes.md#L10")).toBe("/Users/me/project/notes.md");
    expect(parseFileHref("file:///Users/me/project/notes.md:42:5")).toBe("/Users/me/project/notes.md");
    expect(parseFileHref("file:///Users/me/project/notes.md?raw=1#L10")).toBe("/Users/me/project/notes.md");
    expect(parseFileHref("FILE://localhost/Users/me/Desktop/%E5%91%A8%E6%8A%A5%20draft.md#L1-L5")).toBe(
      "/Users/me/Desktop/周报 draft.md",
    );
    expect(parseFileHref("<file:///Users/me/My Project/notes.md#L10>")).toBe("/Users/me/My Project/notes.md");
    expect(parseFileHref("file:///Users/me/C%23/notes.md#L10-L20")).toBe("/Users/me/C#/notes.md");
    expect(parseFileHref("file:///C:/Users/me/project/notes.md#L10-L20")).toBe("C:\\Users\\me\\project\\notes.md");
    expect(parseFileHref("file:///C%3A/Users/me/notes.md:12")).toBe("C:\\Users\\me\\notes.md");
    expect(parseFileHref("file://server/share/a%20b.txt")).toBe("\\\\server\\share\\a b.txt");
    expect(parseFileHref("file:///Users/me/100%_done.md")).toBe("/Users/me/100%_done.md");
  });

  test("rejects malformed, root-only, control-char, and non-file URLs", () => {
    for (const bad of [
      "file://",
      "file:///",
      "file://localhost",
      "file://localhost/",
      "file://server/",
      "file:////Users/me/a.md",
      "file:///C:",
      "file:///tmp/%00a.md",
      "https://example.com/a.md",
      "/Users/me/a.md",
    ]) {
      expect([bad, parseFileHref(bad)]).toEqual([bad, null]);
    }
  });

  test("strips line and column suffixes without touching bare locators or directories", () => {
    expect(stripPathLineSuffix("src/app.ts:42")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts:42:5")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts:42-50")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts:42:5-50:10")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts#L10")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts#L10-L20")).toBe("src/app.ts");
    expect(stripPathLineSuffix("src/app.ts#l10c5-l20c10")).toBe("src/app.ts");
    expect(stripPathLineSuffix("C:\\Users\\me\\notes.md:42")).toBe("C:\\Users\\me\\notes.md");
    expect(stripPathLineSuffix(":42")).toBe(":42");
    expect(stripPathLineSuffix("#L10")).toBe("#L10");
    expect(stripPathLineSuffix("/tmp/:42")).toBe("/tmp/:42");
  });

  test("strips heading fragments on known-extension files without corrupting C# or issue#1.md", () => {
    expect(stripWorkspaceHrefFragment("docs/behavior.md#spend-cap")).toBe("docs/behavior.md");
    expect(stripWorkspaceHrefFragment("behavior.en.md#spend-cap")).toBe("behavior.en.md");
    expect(stripWorkspaceHrefFragment("docs/C#/guide.md")).toBe("docs/C#/guide.md");
    expect(stripWorkspaceHrefFragment("dir/issue#1.md")).toBe("dir/issue#1.md");
    expect(stripWorkspaceHrefFragment("https://example.com/a.md#L10")).toBe("https://example.com/a.md#L10");
  });

  test("looksLikeWorkspacePath and normalizeCitedPath accept file:// URLs and line-suffixed paths", () => {
    expect(looksLikeWorkspacePath("file:///Users/me/My%20Project/notes.md#L10-L20")).toBe(true);
    expect(normalizeCitedPath("file:///Users/me/My%20Project/notes.md#L10-L20")).toBe("/Users/me/My Project/notes.md");
    expect(looksLikeWorkspacePath("notes.md:42")).toBe(true);
    expect(normalizeCitedPath("notes.md:42")).toBe("notes.md");
    expect(looksLikeWorkspacePath("notes.md#L10-L20")).toBe(true);
    expect(normalizeCitedPath("src\\foo.ts:42")).toBe("src/foo.ts");
    expect(looksLikeWorkspacePath("src\\foo.ts:42")).toBe(true);
    expect(looksLikeWorkspacePath("localhost:3000")).toBe(false);
    expect(looksLikeWorkspacePath("12:30")).toBe(false);
    expect(looksLikeWorkspacePath("v1.2:3")).toBe(false);
    expect(looksLikeWorkspacePath("file:///")).toBe(false);
  });
});
