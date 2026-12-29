/**
 * Keeps Bots and project-session agents out of what Deskfolk itself must not hand them (ADR 0125,
 * ADR 0126): the local API's bearer token (`local-api.json`), and the synced mail with its
 * attachments and S/MIME material. Named files of the data directory, not the directory: what you
 * attach to a conversation lives in its `inbox/`, and the logs and `state.sqlite` are read when you
 * have an agent look into the app itself.
 *
 * A path is judged by where it lands, links followed. A command is judged by the paths into the
 * data directory that can be read off its text, as the rules for the agents' own folders are
 * (`credentials.ts`): spelled out, or through `~` and `$HOME`. One that reaches the same files
 * another way (`cd` to a folder above, a glob higher up, a path built by a program) is not
 * recognised. This raises the bar; it is not a sandbox.
 */
import { realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import { APP_SUPPORT_DIRNAME } from "@real-bot/protocol";
import { isAbsoluteHostPath, isWithinPath, workspaceRelative } from "../../workspace-paths";
import { globPattern } from "./credentials";

export const APP_DATA_REFUSAL =
  "Deskfolk's local API token and the mail it keeps are off limits, and so is its data folder as a whole. Other files there (the logs, state.sqlite, inbox/) can be read: name each by its full path";

/** Files, each with what is written beside it (`mail.sqlite-wal`, `local-api.json.<pid>.tmp`). */
const PROTECTED_FILES = ["local-api.json", "mail.sqlite"] as const;

/** Folders, with everything in them. */
const PROTECTED_DIRS = ["mail-cache", "mail-smime", "dev-remote"] as const;

/** What a glob on a name in the data directory must not match. */
const PROTECTED_NAMES = [...PROTECTED_DIRS, ...PROTECTED_FILES, "mail.sqlite-wal", "mail.sqlite-shm", "local-api.json.tmp"];

/** Data directories of the runtimes running in this process, each with how many registered it. */
const registeredDataDirs = new Map<string, number>();

/** Adds a runtime's data directory to the ones guarded, wherever it is; returns how to take it out. */
export function registerAppDataDir(dir: string | null | undefined): () => void {
  const clean = typeof dir === "string" ? dir.trim() : "";
  if (!clean || clean === ":memory:") return () => {};
  const keys = new Set([normalizeDir(clean, process.platform)]);
  const real = realOf(clean);
  if (real !== null) keys.add(normalizeDir(real, process.platform));
  for (const key of keys) registeredDataDirs.set(key, (registeredDataDirs.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const key of keys) {
      const count = (registeredDataDirs.get(key) ?? 1) - 1;
      if (count <= 0) registeredDataDirs.delete(key);
      else registeredDataDirs.set(key, count);
    }
  };
}

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function normalizeDir(dir: string, platform: NodeJS.Platform): string {
  const p = platform === "win32" ? win32 : posix;
  return p.normalize(dir).replace(/[\\/]+$/, "");
}

/** Where the installed app, the development one and this process keep their data. */
function appDataRoots(home: string, platform: NodeJS.Platform): string[] {
  const dirs = new Set<string>();
  const add = (dir: string | null | undefined) => {
    const clean = typeof dir === "string" ? dir.trim() : "";
    if (clean && clean !== ":memory:") dirs.add(normalizeDir(clean, platform));
  };
  for (const name of [APP_SUPPORT_DIRNAME, `${APP_SUPPORT_DIRNAME}-dev`, `${APP_SUPPORT_DIRNAME}-nsh-dev`]) {
    if (platform === "win32") {
      const local = process.env.LOCALAPPDATA?.trim();
      if (local) add(`${local}\\${name}`);
      add(`${home}\\AppData\\Local\\${name}`);
    } else if (platform === "linux") {
      const xdg = process.env.XDG_DATA_HOME?.trim();
      if (xdg?.startsWith("/")) add(`${xdg}/${name}`);
      add(`${home}/.local/share/${name}`);
    } else {
      add(`${home}/Library/Application Support/${name}`);
    }
  }
  add(process.env.REAL_BOT_DATA_DIR);
  for (const dir of registeredDataDirs.keys()) add(dir);
  return [...dirs];
}

/** Names compare as the disk does: regardless of case but on Linux. */
function fold(text: string, platform: NodeJS.Platform): string {
  return platform === "linux" ? text : text.toLowerCase();
}

/** Whether the first name of a path under a data directory is a protected file's or folder's. */
function isProtectedName(name: string, platform: NodeJS.Platform): boolean {
  const own = fold(name, platform);
  return (PROTECTED_DIRS as readonly string[]).includes(own)
    || PROTECTED_FILES.some((file) => own === file || own.startsWith(`${file}-`) || own.startsWith(`${file}.`));
}

function lands(abs: string, roots: string[], platform: NodeJS.Platform): boolean {
  const path = fold(platform === "win32" ? win32.normalize(abs) : posix.resolve(abs), platform);
  return roots.some((dir) => {
    const root = fold(dir, platform);
    if (!isWithinPath(root, path, platform)) return false;
    const first = workspaceRelative(root, path, platform).split("/")[0] ?? "";
    // The folder itself: whatever lists, searches or copies it takes the protected files along.
    return first === "" || isProtectedName(first, platform);
  });
}

/** Whether a path is a data directory itself or a protected file in one, as named or through its links. */
export function isProtectedAppDataPath(
  abs: string, home: string, platform: NodeJS.Platform = process.platform, real: (path: string) => string | null = realOf,
): boolean {
  if (!isAbsoluteHostPath(abs, platform)) return false;
  const roots = appDataRoots(home, platform);
  if (lands(abs, roots, platform)) return true;
  const target = real(abs);
  return target !== null && target !== abs && lands(target, roots, platform);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** How a command may spell a data directory, as patterns; its blanks bare in quotes, or escaped. */
function rootSpellings(root: string, home: string, platform: NodeJS.Platform): string[] {
  const win = platform === "win32";
  const sep = win ? "[\\\\/]+" : "/+";
  const spelled = (path: string) => path.split(win ? /[\\/]+/ : /\/+/).filter(Boolean)
    .map((part) => escapeRegExp(part).replace(/ /g, "\\\\? ")).join(sep);
  const out: string[] = [];
  if (!win) out.push(`/${spelled(root)}`);
  else {
    out.push(spelled(root));
    const drive = /^([A-Za-z]):[\\/](.*)$/s.exec(root);
    if (drive) out.push(`[\\\\/]${drive[1]}${sep}${spelled(drive[2]!)}`);
    const local = win32.join(home, "AppData", "Local");
    if (isWithinPath(local, root, platform)) out.push(`(?:%LOCALAPPDATA%|\\$env:LOCALAPPDATA|\\$LOCALAPPDATA)${sep}${spelled(root.slice(local.length))}`);
  }
  if (root.length > home.length && isWithinPath(home, root, platform)) {
    const homes = win
      ? ["~", "\\$HOME", "\\$\\{HOME\\}", "%USERPROFILE%", "\\$env:USERPROFILE"]
      : ["~", "\\$HOME", "\\$\\{HOME\\}"];
    // `"$HOME"/Library/…`: a quote may close between the two.
    out.push(`(?:${homes.join("|")})["']?${sep}${spelled(root.slice(home.length))}`);
  }
  return out;
}

/** A name of a protected file or folder by itself, for a command that already runs beside them. */
const BARE_NAME = new RegExp(String.raw`(?:^|[\s'"\x60/\\=:(<])(?:${[...PROTECTED_DIRS, ...PROTECTED_FILES].map(escapeRegExp).join("|")})(?![A-Za-z0-9_])`, "i");
/** A `..` as a path's own part. */
const CLIMBS = /(?:^|[\\/\s'"=(])\.\.(?:[\\/\s'"`;|&)]|$)/;

/**
 * Whether what a command writes right after a data directory (`rest`) names only something there
 * that may be read: one name, by itself or under a folder, that is not protected and that no glob,
 * variable or `..` could turn into one that is.
 */
function namesOpenFile(rest: string, platform: NodeJS.Platform): boolean {
  const win = platform === "win32";
  const path = (win ? rest : rest.replace(/\\(.)/g, "$1")).replace(/["']/g, "").replace(/[.,:\]}]+$/, "");
  if (!(win ? /^[\\/]/ : /^\//).test(path)) return false;
  const parts = path.split(win ? /[\\/]+/ : /\/+/).filter((part) => part !== "" && part !== ".");
  // SQLite's `file:<path>?mode=ro`: the parameters are no part of the name.
  const first = parts[0]?.replace(/\?\w+=.*$/, "");
  if (!first || parts.includes("..") || /[$`{%]/.test(first)) return false;
  if (!/[*?[]/.test(first)) return !isProtectedName(first, platform);
  const glob = globPattern(fold(first, platform));
  return !PROTECTED_NAMES.some((name) => glob.test(name));
}

/**
 * Whether a command names a protected file of a data directory, or such a directory as a whole
 * (`cp -r`, `cd` there, the folder in a variable: what it reaches cannot be read off it); or, run
 * from inside one (`cwd`), could reach them by their bare names.
 */
export function touchesProtectedAppData(
  command: string, home: string, platform: NodeJS.Platform = process.platform, cwd?: string,
): boolean {
  const roots = appDataRoots(home, platform);
  if (cwd !== undefined && isAbsoluteHostPath(cwd, platform)) {
    if (lands(cwd, roots, platform)) return true;
    const inside = roots.some((root) => isWithinPath(fold(root, platform), fold(cwd, platform), platform));
    if (inside && (CLIMBS.test(command) || BARE_NAME.test(command))) return true;
  }
  // A path goes on past a quote that closes right before a slash: `"<folder>"/x`.
  const rest = String.raw`((?:["'](?=[\\/])|\\.|[^\s'"\x60;|&<>()\\]${platform === "win32" ? "|\\\\" : ""})*)`;
  for (const root of roots) {
    const mention = new RegExp(`(?:${rootSpellings(root, home, platform).join("|")})(?![A-Za-z0-9._-])${rest}`, platform === "linux" ? "g" : "gi");
    for (const match of command.matchAll(mention)) {
      if (!namesOpenFile(match[1] ?? "", platform)) return true;
      // Quoted, a path may go on past a blank: `"<folder>/inbox/a b/../../mail.sqlite"`.
      const after = command.slice(match.index + match[0].length).split(/[;|&\r\n]/, 1)[0]!;
      if (/^\s[^'"]*[\\/]\.\.(?:[\\/]|$)/.test(after)) return true;
    }
  }
  return false;
}
