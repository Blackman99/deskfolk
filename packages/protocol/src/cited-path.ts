/**
 * Workspace-relative paths a Bot may cite as artifacts. Not a preview-kind enum:
 * the messenger still classifies image / markdown / generic file for the pane.
 */

/** Filename suffixes that make a bare `report.md` look like a path (slash-less names otherwise do not). */
export const WORKSPACE_PATH_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "svg",
  "mp3",
  "wav",
  "m4a",
  "aac",
  "ogg",
  "flac",
  "opus",
  "mp4",
  "webm",
  "mov",
  "m4v",
  "pdf",
  "html",
  "htm",
  "md",
  "markdown",
  "txt",
  "csv",
  "tsv",
  "log",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "svelte",
  "vue",
  "py",
  "pyi",
  "rs",
  "go",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "hh",
  "cs",
  "php",
  "rb",
  "swift",
  "dart",
  "scala",
  "lua",
  "r",
  "pl",
  "pm",
  "hs",
  "ex",
  "exs",
  "erl",
  "hrl",
  "clj",
  "cljs",
  "zig",
  "nim",
  "json",
  "jsonc",
  "json5",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "xml",
  "css",
  "scss",
  "less",
  "sql",
  "graphql",
  "gql",
  "proto",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "bat",
  "cmd",
  "diff",
  "patch",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "tf",
  "tfvars",
  "hcl",
  "mk",
  "docx",
  "xlsx",
  "pptx",
  "doc",
  "xls",
  "ppt",
  "psd",
  "ai",
  "sketch",
  "fig",
  "xd",
  "zip",
  "tar",
  "gz",
  "tgz",
  "7z",
  "glb",
  "gltf",
  "obj",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "sqlite",
  "db",
] as const;

const KNOWN_EXT = new Set<string>(WORKSPACE_PATH_EXTENSIONS);

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** `C:\x`, `C:/x`, `\\server\share\x`: a Windows host path. A share needs both names, so `\\n` is not one. */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/\s]+)/;

/**
 * An absolute path on some host: `/x` on a Mac, `C:\x`, `C:/x` or `\\server\share\x` on Windows.
 * Such a path is cited as written, never read from the workspace root.
 */
export function looksLikeHostAbsolutePath(path: string): boolean {
  return path.startsWith("/") || WINDOWS_ABSOLUTE.test(path);
}

/**
 * `src\foo.ts` or `.\notes\a.md`: a relative path written with Windows separators, which is the
 * same workspace path as with slashes. Each name is a real one (no empty, padded or reserved
 * characters), so `\n` or `a \ b` in prose is not taken for a path.
 */
function isBackslashRelative(path: string): boolean {
  if (!path.includes("\\") || /^[\\/]/.test(path) || /[:*?"<>|\t\r\n]/.test(path)) return false;
  const names = path.split(/[\\/]/);
  if (names.at(-1) === "") names.pop();
  return names.every((name) => name.length > 0 && name.trim() === name);
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const HASH_LINE_SUFFIX = /#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i;
const COLON_LINE_SUFFIX = /:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/;

function citedAsWritten(raw: string): string {
  const path = raw.trim();
  return path.startsWith("<") && path.endsWith(">") ? path.slice(1, -1).trim() : path;
}

function decodeUriSafe(s: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(s)) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function stripColonLineSuffix(path: string): string {
  const match = COLON_LINE_SUFFIX.exec(path);
  if (!match) return path;
  const base = path.slice(0, match.index);
  if (!base || base.endsWith("/") || base.endsWith("\\")) return path;
  return base;
}

/**
 * Strips a trailing line/column locator from a cited file path: `#L10`, `#L10-L20`, `#L10C5-L20C10`,
 * `:42`, `:42:5`, `:42-50`, `:42:5-50:10`. Leaves bare locators and directory-ending paths untouched.
 */
export function stripPathLineSuffix(path: string): string {
  const hash = HASH_LINE_SUFFIX.exec(path);
  if (hash) {
    const base = path.slice(0, hash.index);
    if (base && !base.endsWith("/") && !base.endsWith("\\")) return base;
  }
  return stripColonLineSuffix(path);
}

/**
 * Strips a trailing locator (`#L…`, `:line`) or Markdown heading anchor (`#section` on a file with
 * a known extension) from a workspace/host link href so the preview opens the underlying file.
 */
export function stripWorkspaceHrefFragment(path: string): string {
  if (hasScheme(path)) return path;
  const stripped = stripPathLineSuffix(path);
  if (stripped !== path) return stripped;
  const hash = path.indexOf("#");
  if (hash > 0) {
    const base = path.slice(0, hash);
    const frag = path.slice(hash + 1);
    if (frag && !frag.includes("/") && !frag.includes("\\")) {
      const ext = extensionOf(base);
      if (ext && KNOWN_EXT.has(ext)) return base;
    }
  }
  return path;
}

/**
 * A `file://` URL as a host absolute path: `file:///Users/me/a.md#L10-L20` → `/Users/me/a.md`,
 * `file://localhost/Users/me/a%20b.md` → `/Users/me/a b.md`, `file:///C:/Users/me/a.md` →
 * `C:\Users\me\a.md`, `file://server/share/a.txt` → `\\server\share\a.txt`. Fragments (`#…`),
 * queries (`?…`) and trailing `:line[:col]` locators are stripped so links like Antigravity's
 * open the file they name.
 */
export function parseFileHref(raw: string): string | null {
  const s = citedAsWritten(raw);
  if (s.length < 8 || s.slice(0, 7).toLowerCase() !== "file://") return null;
  let rest = s.slice(7);
  const hash = rest.indexOf("#");
  const query = rest.indexOf("?");
  const cut = hash === -1 ? query : query === -1 ? hash : Math.min(hash, query);
  if (cut !== -1) rest = rest.slice(0, cut);
  const slash = rest.indexOf("/");
  if (slash === -1) return null;
  const host = rest.slice(0, slash);
  const decoded = stripColonLineSuffix(decodeUriSafe(rest.slice(slash)));
  if (CONTROL_CHARS.test(host) || CONTROL_CHARS.test(decoded)) return null;
  if (host === "" || host.toLowerCase() === "localhost") {
    if (/^\/[A-Za-z]:[\\/]/.test(decoded)) {
      return decoded.slice(1).replace(/\//g, "\\");
    }
    if (/^\/[A-Za-z]:$/.test(decoded) || decoded.startsWith("//")) return null;
    if (!decoded.split("/").some(Boolean)) return null;
    return decoded;
  }
  if (/[\s:\\/?#]/.test(host)) return null;
  if (!decoded.split("/").some(Boolean)) return null;
  return `\\\\${host}${decoded.replace(/\//g, "\\")}`;
}

export function normalizeCitedPath(raw: string): string | null {
  const file = parseFileHref(raw);
  if (file) return file;
  let path = citedAsWritten(raw);
  if (!hasScheme(path)) path = stripPathLineSuffix(path);
  if (!looksLikeHostAbsolutePath(path) && isBackslashRelative(path)) path = path.replace(/\\/g, "/");
  if (path.startsWith("./")) path = path.slice(2);
  if (!path || path === ".") return path === "." ? "." : null;
  return path;
}

function hasScheme(path: string): boolean {
  return /^(https?:|mailto:|javascript:|data:|artifact:|bot:)/i.test(path) || path.includes("://");
}

/**
 * `/Users/me/site/index.html`, `/tmp/out/`: a POSIX absolute path, which can name a place outside
 * the workspace as well as in it. A route (`/sidebar`), a template (`/tasks/{id}`), a regex
 * (`/\s+/g`) or a `//` comment is not one: it takes two names at least, and no pattern characters.
 */
function looksLikePosixAbsolutePath(path: string): boolean {
  if (path.startsWith("//") || /[\\{}<>*?|\s]/.test(path)) return false;
  return path.split("/").filter(Boolean).length >= 2;
}

/**
 * True for a relative workspace path: has a slash, or a known filename suffix; and for a host
 * absolute path, Windows or POSIX (including `file://` URLs and paths with `#L…` / `:line`
 * locators). Backslashes alone only count with a known suffix or a leading `.\` / `..\`, so a
 * registry key or an escape in prose stays text.
 */
export function looksLikeWorkspacePath(raw: string): boolean {
  if (parseFileHref(raw) !== null) return true;
  const path = normalizeCitedPath(raw);
  if (!path) return false;
  if (hasScheme(path)) return false;
  if (path.startsWith("@")) return false;
  if (WINDOWS_ABSOLUTE.test(path)) return true;
  if (path.startsWith("/")) return looksLikePosixAbsolutePath(path);
  const ext = extensionOf(path);
  const known = Boolean(ext) && KNOWN_EXT.has(ext);
  const written = citedAsWritten(raw);
  if (!written.includes("/") && written.includes("\\")) return known || /^\.\.?\\/.test(written);
  return path.includes("/") || known;
}

/**
 * The transcript line the runtime itself writes for a file it handed over:
 * `附件：inbox/notes.pdf`. A Bot that copies that shape back is handing files over the same way.
 * A line already turned into a markdown link (`附件：[path](path)`) is not this shape.
 */
const ATTACHMENT_LINE = /(?:^|\n)[ \t]*(?:[-*][ \t]+)?附件[：:][ \t]*(`[^`\n]+`|[^\s[\]]+)/g;

/** A display line that is only an attachment handoff, raw or already linkified. */
const ATTACHMENT_DECLARATION = /^[ \t]*(?:[-*][ \t]+)?附件[：:][ \t]*(?:`[^`\n]+`|[^\s[\]]+|\[(?:[^\]]*)\]\([^)\s]+\))[ \t]*$/;

/** Paths named on their own line as `附件：<path>`, the shape transcript serialization uses. */
export function attachmentLinePaths(body: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(ATTACHMENT_LINE)) {
    let token = (match[1] ?? "").trim();
    if (token.startsWith("`") && token.endsWith("`") && token.length >= 2) token = token.slice(1, -1);
    const path = normalizeCitedPath(token);
    if (!path || (parseFileHref(token) === null && !looksLikeWorkspacePath(path)) || seen.has(path)) continue;
    seen.add(path);
    found.push(path);
  }
  return found;
}

/** Drop lines whose only content is an attachment handoff, so the chip can stand in for them. */
export function withoutAttachmentDeclarations(body: string): string {
  const kept = body.split("\n").filter((line) => !ATTACHMENT_DECLARATION.test(line));
  return kept.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}
