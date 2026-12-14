import {
  attachmentLinePaths,
  extensionOf,
  isLivePageFilename,
  looksLikeWorkspacePath,
  parseFileHref,
  stripWorkspaceHrefFragment,
  withoutAttachmentDeclarations,
} from "@real-bot/protocol";
import { hostSeparator, isAbsoluteHostPath, joinHostPath } from "../paths.ts";

export { extensionOf, parseFileHref };

export type ArtifactKind =
  | "image"
  | "svg"
  | "audio"
  | "video"
  | "pdf"
  | "word"
  | "spreadsheet"
  | "presentation"
  | "html"
  | "markdown"
  | "livepage"
  | "text"
  | "directory"
  | "file";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"]);
const AUDIO = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"]);
const VIDEO = new Set(["mp4", "webm", "mov", "m4v"]);
const HTML = new Set(["html", "htm"]);
const MARKDOWN = new Set(["md", "markdown"]);
const TEXT = new Set([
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
  "cpp",
  "cc",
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
]);

export const ARTIFACT_HREF_SCHEME = "artifact:";

/**
 * HTML preview iframe flags. `allow-scripts` is required for JS/CSS-driven
 * motion in single-file design HTML. Omit `allow-same-origin` so the frame
 * stays an opaque origin and cannot read the messenger page or local token.
 */
export const HTML_PREVIEW_SANDBOX = "allow-scripts allow-modals";

export function htmlPreviewBlob(source: string): Blob {
  return new Blob([source], { type: "text/html;charset=utf-8" });
}

/** Tell the preview document which scheme the messenger is using. */
export function injectHtmlPreviewColorScheme(source: string, scheme: "light" | "dark"): string {
  if (scheme !== "light" && scheme !== "dark") return source;
  const meta = `<meta name="color-scheme" content="${scheme}">`;
  let out = source;
  if (/<meta\s[^>]*name=["']color-scheme["'][^>]*>/i.test(out)) {
    out = out.replace(/<meta\s[^>]*name=["']color-scheme["'][^>]*>/i, meta);
  } else if (/<head[\s>]/i.test(out)) {
    out = out.replace(/<head([^>]*)>/i, `<head$1>${meta}`);
  } else if (/<html[\s>]/i.test(out)) {
    out = out.replace(/<html([^>]*)>/i, `<html$1><head>${meta}</head>`);
  } else {
    out = `<!DOCTYPE html><html><head>${meta}</head><body>${out}</body></html>`;
  }
  return out;
}

/** Nonce from the messenger document, if the host injected one into CSP. */
export function pageCspNonce(doc: Document | null | undefined = typeof document === "undefined" ? null : document): string | null {
  if (!doc) return null;
  for (const el of doc.querySelectorAll("script, style")) {
    const nonce = (el as HTMLElement).nonce || el.getAttribute("nonce");
    if (nonce) return nonce;
  }
  return null;
}

/**
 * Blob documents inherit the parent CSP. A host may put a nonce on script-src /
 * style-src, which disables `'unsafe-inline'`; then preview HTML must carry
 * the same nonce on its own script and style tags.
 */
export function injectHtmlPreviewNonce(source: string, nonce: string | null | undefined): string {
  const token = nonce?.trim();
  if (!token || /["'<>]/.test(token)) return source;
  const attr = ` nonce="${token}"`;
  return source
    .replace(/<script\b(?![^>]*\bnonce\s*=)/gi, `<script${attr}`)
    .replace(/<style\b(?![^>]*\bnonce\s*=)/gi, `<style${attr}`);
}

export function artifactKind(filename: string, opts: { isDir?: boolean } = {}): ArtifactKind {
  if (opts.isDir) return "directory";
  const ext = extensionOf(filename);
  if (IMAGE.has(ext)) return "image";
  if (ext === "svg") return "svg";
  if (AUDIO.has(ext)) return "audio";
  if (VIDEO.has(ext)) return "video";
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "word";
  if (ext === "xlsx") return "spreadsheet";
  if (ext === "pptx") return "presentation";
  if (HTML.has(ext)) return "html";
  if (MARKDOWN.has(ext)) return "markdown";
  if (isLivePageFilename(filename)) return "livepage";
  if (TEXT.has(ext)) return "text";
  const base = (filename.split(/[\\/]/).pop() ?? filename).toLowerCase();
  if (base === "dockerfile" || base === "makefile" || base.startsWith("makefile.")) return "text";
  return "file";
}

export function isRasterImageName(name: string): boolean {
  return IMAGE.has(extensionOf(name));
}

/** A picture looked at inside the message area: raster and SVG, never a directory. */
export function isInlineImageName(name: string, opts: { isDir?: boolean } = {}): boolean {
  if (opts.isDir) return false;
  const kind = artifactKind(name);
  return kind === "image" || kind === "svg";
}

/** Kinds the messenger can preview itself. Everything else uses the system opener. */
export function isInAppPreviewKind(kind: ArtifactKind): boolean {
  return (
    kind === "image" ||
    kind === "svg" ||
    kind === "audio" ||
    kind === "video" ||
    kind === "pdf" ||
    isOfficeKind(kind) ||
    kind === "html" ||
    kind === "markdown" ||
    kind === "livepage" ||
    kind === "text"
  );
}

export function isOfficeKind(kind: ArtifactKind): kind is "word" | "spreadsheet" | "presentation" {
  return kind === "word" || kind === "spreadsheet" || kind === "presentation";
}

export type ArtifactByteSource = "attachment" | "workspace";

/**
 * What the pane currently holds, so the same file is fetched once.
 *
 * The bytes behind a path do not change because the message that cited them left the loaded
 * transcript — but the byte source does: `attachment` while the owner is loaded, `workspace` once
 * it is not. Switching sessions or continuing an interrupted turn flips it, and reloading swaps the
 * object URL, which restarts a playing video. The path is what identifies the bytes; an attachment
 * only ever serves its own `workspace_relpath`.
 */
export function previewLoadKey(opts: {
  path: string;
  kind: ArtifactKind;
  source: ArtifactByteSource | null;
  attachmentId?: string | null;
}): string | null {
  if (!opts.source) return null;
  const path = opts.path.trim();
  if (path) return `${opts.kind}|path:${path}`;
  return opts.attachmentId ? `${opts.kind}|att:${opts.attachmentId}` : null;
}

/**
 * Stand-ins shaped like an attachment for a file no attachment row backs — one a message names
 * without attaching, or the file on screen that nothing listed. Their ids are made up, so asking
 * the attachment endpoint for one is a 404 that reads as "file is gone" for a file that is there.
 */
export function isPlaceholderAttachment(att: { id?: string } | null | undefined): boolean {
  return typeof att?.id === "string" && att.id.startsWith("virtual-");
}

/** Where the preview pane should fetch bytes. Chat links that never became attachments still live in the workspace. */
export function artifactByteSource(opts: {
  mode: "cited" | "workspace";
  relpath: string;
  attachment?: { id?: string; exists?: boolean; is_dir?: boolean } | null;
}): ArtifactByteSource | null {
  const path = opts.relpath.trim();
  if (!path) return null;
  if (opts.attachment?.is_dir) return null;
  if (opts.mode === "workspace") return "workspace";
  if (opts.attachment && opts.attachment.exists !== false && !isPlaceholderAttachment(opts.attachment)) return "attachment";
  return "workspace";
}

/** A file link: a workspace path, or one elsewhere on the Mac written absolute (`/Users/me/x`, `~/x`). */
export function looksLikeWorkspaceHref(href: string): boolean {
  const path = href.trim();
  if (path.startsWith("#") || path.startsWith("?")) return false;
  return looksLikeWorkspacePath(path);
}

/**
 * Resolves a Markdown link target to the file path it opens, or null when it is not a file link.
 * Accepts `artifact:` links, `file://` URLs, and workspace or host paths (stripping `#L…`, `:line`
 * locators, and `#section` anchors on known-extension files).
 */
export function parseWorkspaceHref(href: string): string | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("?")) return null;
  const artifact = parseArtifactHref(raw);
  if (artifact) return artifact;
  const file = parseFileHref(raw);
  if (file) return file;
  const stripped = stripWorkspaceHrefFragment(raw);
  if (looksLikeWorkspaceHref(stripped)) return stripped;
  return looksLikeWorkspaceHref(raw) ? raw : null;
}

export function artifactHref(path: string): string {
  return `${ARTIFACT_HREF_SCHEME}${encodeURIComponent(decodePercentPath(path))}`;
}

export function parseArtifactHref(href: string): string | null {
  const raw = href.trim();
  if (!raw.startsWith(ARTIFACT_HREF_SCHEME)) return null;
  const decoded = decodePercentPath(raw.slice(ARTIFACT_HREF_SCHEME.length));
  return decoded || null;
}

/** marked encodeURI's CJK hrefs before sanitize; encodeURIComponent then double-encodes. Undo until stable. */
function decodePercentPath(path: string): string {
  let current = path;
  for (let i = 0; i < 3; i++) {
    if (!/%[0-9A-Fa-f]{2}/.test(current)) break;
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

/**
 * A cited path that says where it is on the Mac itself — `/Users/me/x`, `~/x`, `C:\x` — rather
 * than a workspace path. The workspace bounds where Bots work, not what you can open, so such a
 * path opens wherever it is.
 */
export function isHostCitedPath(path: string): boolean {
  const trimmed = path.trim();
  return isAbsoluteHostPath(trimmed) || /^~[\\/]/.test(trimmed);
}

/**
 * Where a cited path sits on the Mac: a workspace path joined onto the root in the root's own
 * separator, an absolute one as written, one from `~` under the Mac's home once that is known.
 */
export function absWorkspacePath(root: string | null, path: string, home: string | null = null): string | null {
  const trimmed = path.trim();
  if (/^~[\\/]/.test(trimmed)) return home ? joinHostPath(home, trimmed.slice(2) || ".") : null;
  if (isAbsoluteHostPath(trimmed)) return trimmed;
  return root ? joinHostPath(root, trimmed) : null;
}

/** Whether a cited path is the workspace's: written relative, or absolute under its root. */
export function citedInWorkspace(root: string | null, path: string, home: string | null = null): boolean {
  if (!isHostCitedPath(path)) return true;
  const abs = absWorkspacePath(root, path, home);
  if (!root || !abs) return false;
  const sep = hostSeparator(root);
  const base = root.endsWith(sep) ? root.slice(0, -1) : root;
  return abs === base || abs.startsWith(`${base}${sep}`);
}

/** Where a terminal opened on a tree row starts: the folder itself, or the one a file sits in. */
export function terminalDirFor(root: string | null, path: string, kind: "file" | "dir", home: string | null = null): string | null {
  const abs = absWorkspacePath(root, path, home);
  if (!abs || kind === "dir") return abs;
  const at = Math.max(abs.lastIndexOf("/"), abs.lastIndexOf("\\"));
  if (at <= 0) return abs.slice(0, 1) === "/" ? "/" : abs;
  const parent = abs.slice(0, at);
  // `C:\x.md` sits in `C:\`, not in `C:`.
  return /^[A-Za-z]:$/.test(parent) ? `${parent}${abs[at]}` : parent;
}

export function bodyMentionsPath(body: string, path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  return body.includes(trimmed);
}

/** Turn known workspace paths in chat markdown into links; skip fenced code. */
export function linkifyWorkspacePaths(body: string, extraPaths: string[] = []): string {
  const extras = uniquePaths(extraPaths);
  const known = [...extras].sort((a, b) => b.length - a.length);
  const parts = splitFences(body);
  const linked = parts
    .map((part) => (part.fence ? part.text : linkifyOutsideFences(part.text, known)))
    .join("");
  return linked;
}

/**
 * The paths a message hands over with `附件：<path>` on its own line, plus the rows already stored.
 * Old messages kept those lines as prose because nothing attached them; the chip covers them.
 */
export function handedOverPaths(body: string, attached: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...attachmentLinePaths(body), ...attached]) {
    const path = raw.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

export { withoutAttachmentDeclarations };

function uniquePaths(paths: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const path = raw.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  return out;
}

function splitFences(body: string): Array<{ text: string; fence: boolean }> {
  const parts: Array<{ text: string; fence: boolean }> = [];
  const re = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
  let last = 0;
  for (const match of body.matchAll(re)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ text: body.slice(last, start), fence: false });
    parts.push({ text: match[0]!, fence: true });
    last = start + match[0]!.length;
  }
  if (last < body.length) parts.push({ text: body.slice(last), fence: false });
  if (parts.length === 0) parts.push({ text: body, fence: false });
  return parts;
}

function linkifyOutsideFences(text: string, known: string[]): string {
  const kept: string[] = [];
  const keep = (piece: string) => {
    kept.push(piece);
    return `\u0000L${kept.length - 1}\u0000`;
  };
  let next = text.replace(/\[(?:[^\]]*)\]\((?:<[^>]+>|[^)\s]+)\)/g, keep);
  // A code span is kept whole: one that is only a path becomes its link, any other — `cat src/a.ts` —
  // stays code, and no path inside it is linked.
  const cited = new Set<string>();
  next = next.replace(/`([^`\n]+)`/g, (full, inner: string) => {
    const path = inner.trim();
    if (!codeIsPath(path, known)) return keep(full);
    cited.add(path);
    return keep(pathLink(path));
  });
  for (const path of known) {
    if (!path || cited.has(path)) continue;
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![\\w./-])${escaped}(?![\\w./-])`, "g");
    next = next.replace(re, () => keep(pathLink(path)));
  }
  const restore = (piece: string): string =>
    piece.replace(/\u0000L(\d+)\u0000/g, (_, i: string) => restore(kept[Number(i)] ?? ""));
  return restore(next);
}

/** A code span names a path when it is shaped like one and is one word, `README.md` not `tail -3 README.md`, or a known path. */
function codeIsPath(code: string, known: string[]): boolean {
  return looksLikeWorkspaceHref(code) && (!/\s/.test(code) || known.includes(code));
}

/** A destination with a space only parses inside `<…>`. */
function pathLink(path: string): string {
  return `[${path}](${/\s/.test(path) ? `<${path}>` : path})`;
}

const SVG_EVENT_ATTR = /(?:[\s/])on[a-z][a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>/]*)/gi;
const SVG_UNSAFE_URL = /(?:xlink:href|href|src|values|to|from|begin|end)\s*=\s*(?:"\s*(?:javascript|data|vbscript):[^"]*"|'\s*(?:javascript|data|vbscript):[^']*'|(?:javascript|data|vbscript):[^\s>]+)/gi;

export function stripSvgActiveContent(svg: string): string {
  let previous = "";
  let next = svg;
  while (next !== previous) {
    previous = next;
    next = next
      .replace(/<script\b[\s\S]*?(?:<\/script\b[^>]*>|$)/gi, "")
      .replace(/<foreignObject\b[\s\S]*?(?:<\/foreignObject\b[^>]*>|$)/gi, "")
      .replace(SVG_EVENT_ATTR, " ")
      .replace(SVG_UNSAFE_URL, "");
  }
  const leftover = next.search(/<(?:script|foreignObject)\b/i);
  return leftover >= 0 ? next.slice(0, leftover) : next;
}

export async function svgDisplayBlob(source: Blob | string): Promise<Blob> {
  const raw = typeof source === "string" ? source : await source.text();
  return new Blob([stripSvgActiveContent(raw)], { type: "image/svg+xml" });
}

/**
 * How a text file's bytes were read: UTF-8, or GB18030 (which GBK and GB2312 are part of) when
 * they are not UTF-8, as for a novel saved on a Chinese Windows machine. `null` is neither, shown
 * with the characters it cannot read replaced. Only a UTF-8 file can be saved from here: saving
 * writes UTF-8, and would rewrite the others into another encoding, or lose what could not be read.
 */
export type TextEncoding = "utf-8" | "gb18030" | null;

export function decodeFileText(bytes: Uint8Array): { text: string; encoding: TextEncoding } {
  for (const encoding of ["utf-8", "gb18030"] as const) {
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
    } catch {
      // Not this encoding: try the next.
    }
  }
  return { text: new TextDecoder("utf-8").decode(bytes), encoding: null };
}

/**
 * Past this much text, a rendered Markdown or HTML view holds the window for seconds (a 4 MB
 * novel as Markdown, 5 s; the 13 MB one as HTML, 94 s) and a phone far longer, so the file opens
 * as source, which the editor shows at once whatever the size.
 */
export const RENDER_TEXT_LIMIT = 500_000;

/**
 * Whether the rendered view would lay out more text than {@link RENDER_TEXT_LIMIT}. An HTML page
 * counts only what it shows: a report carrying megabytes of chart script renders as fast as a
 * small one.
 */
export function tooLargeToRender(kind: ArtifactKind, text: string): boolean {
  if (text.length <= RENDER_TEXT_LIMIT) return false;
  if (kind === "markdown") return true;
  if (kind !== "html") return false;
  const shown = text.replace(/<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->|<[^>]*>/gi, "");
  return shown.length > RENDER_TEXT_LIMIT;
}
