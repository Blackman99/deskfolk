/**
 * Protects Deskfolk's own runtime state, local API bearer token, and mail storage from
 * direct file/shell access by Bots and project-session agents (ADR 0125 / ADR 0126).
 *
 * We intentionally protect specific entries inside the app data directory rather than the
 * entire directory, because user-uploaded chat attachments may live under `<dataDir>/inbox/`.
 */
import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import { APP_SUPPORT_DIRNAME } from "@real-bot/protocol";
import { isAbsoluteHostPath, isWithinPath, workspaceRelative } from "../../workspace-paths";

export const APP_DATA_REFUSAL =
  "Deskfolk's own runtime state, local API token, and mail storage are off limits";

/** Files whose exact name or prefixed sibling (e.g. `mail.sqlite-wal`, `local-api.json.*.tmp`) are protected. */
const PROTECTED_FILE_PREFIXES = ["local-api.json", "mail.sqlite"] as const;

/** Directories inside the app data dir whose entire subtree is protected. */
const PROTECTED_DIRS = ["mail-cache", "mail-smime", "dev-remote"] as const;

/** Active runtime data directories registered by running daemon instances in this process. */
const registeredDataDirs = new Map<string, number>();

export function registerAppDataDir(dir: string | null | undefined): () => void {
  const clean = typeof dir === "string" ? dir.trim() : "";
  if (!clean || clean === ":memory:") return () => {};
  const keys = new Set<string>([normalizeDir(clean, process.platform)]);
  try {
    if (existsSync(clean)) keys.add(normalizeDir(realpathSync(clean), process.platform));
  } catch {
    // ignore
  }
  for (const k of keys) registeredDataDirs.set(k, (registeredDataDirs.get(k) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const k of keys) {
      const count = (registeredDataDirs.get(k) ?? 1) - 1;
      if (count <= 0) registeredDataDirs.delete(k);
      else registeredDataDirs.set(k, count);
    }
  };
}

function normalizeDir(dir: string, platform: NodeJS.Platform): string {
  const p = platform === "win32" ? win32 : posix;
  return p.normalize(dir).replace(/[\\/]+$/, "");
}

function appDataRoots(home: string, platform: NodeJS.Platform, extraDirs: readonly string[] = []): string[] {
  const dirs = new Set<string>();
  const add = (d: string | null | undefined) => {
    const clean = typeof d === "string" ? d.trim() : "";
    if (clean && clean !== ":memory:") dirs.add(normalizeDir(clean, platform));
  };
  const names = [APP_SUPPORT_DIRNAME, `${APP_SUPPORT_DIRNAME}-dev`];
  if (platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    for (const n of names) {
      if (localAppData) add(`${localAppData}\\${n}`);
      add(`${home}\\AppData\\Local\\${n}`);
    }
  } else if (platform === "linux") {
    const xdg = process.env.XDG_DATA_HOME?.trim();
    for (const n of names) {
      if (xdg && xdg.startsWith("/")) add(`${xdg.replace(/\/+$/, "")}/${n}`);
      add(`${home}/.local/share/${n}`);
    }
  } else {
    for (const n of names) {
      add(`${home}/Library/Application Support/${n}`);
    }
  }
  add(process.env.REAL_BOT_DATA_DIR);
  for (const d of registeredDataDirs.keys()) add(d);
  for (const d of extraDirs) add(d);
  return [...dirs];
}

function matchesProtectedEntry(relPosix: string, caseInsensitive: boolean): boolean {
  const rel = caseInsensitive ? relPosix.toLowerCase() : relPosix;
  if (!rel || rel === ".") return false;
  const first = rel.split("/")[0] ?? "";
  if ((PROTECTED_DIRS as readonly string[]).includes(first)) return true;
  if (rel.includes("/")) return false;
  return PROTECTED_FILE_PREFIXES.some(
    (prefix) => first === prefix || first.startsWith(`${prefix}-`) || first.startsWith(`${prefix}.`),
  );
}

function checkAbsPath(abs: string, home: string, platform: NodeJS.Platform, extraDirs: readonly string[]): boolean {
  if (!isAbsoluteHostPath(abs, platform)) return false;
  const norm = platform === "win32" ? win32.normalize(abs) : posix.resolve(abs);
  const roots = appDataRoots(home, platform, extraDirs);
  for (const root of roots) {
    if (!isWithinPath(root, norm, platform)) continue;
    const rel = workspaceRelative(root, norm, platform).replace(/\\/g, "/");
    if (matchesProtectedEntry(rel, platform === "win32")) return true;
  }
  return false;
}

/**
 * True when `abs` (or its symlink target on disk) points to a protected entry inside Deskfolk's
 * data directory (`local-api.json`, `state.sqlite*`, `mail.sqlite*`, `mail-cache/`, `mail-smime/`, `dev-remote/`).
 * Allows `<dataDir>/inbox/` so user-uploaded attachments remain readable.
 */
export function isProtectedAppDataPath(
  abs: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
  extraDirs: readonly string[] = [],
): boolean {
  if (checkAbsPath(abs, home, platform, extraDirs)) return true;
  try {
    if (existsSync(abs)) {
      const real = realpathSync(abs);
      if (real !== abs && checkAbsPath(real, home, platform, extraDirs)) return true;
    }
  } catch {
    // non-existent or unreadable; lexical check already ran
  }
  return false;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function spelledPathWithSpaces(path: string, win: boolean): string {
  const sep = win ? "[\\\\/]+" : "/+";
  return path
    .split(win ? /[\\/]+/ : /\/+/)
    .filter(Boolean)
    .map((seg) => escapeRegExp(seg).replace(/ /g, "(?:\\\\ | )"))
    .join(sep);
}

function rootSpellings(root: string, home: string, platform: NodeJS.Platform): string[] {
  const win = platform === "win32";
  const sep = win ? "[\\\\/]+" : "/+";
  const prefixes: string[] = [];
  if (!win) prefixes.push(`/${spelledPathWithSpaces(root, false)}`);
  else {
    prefixes.push(spelledPathWithSpaces(root, true));
    const drive = /^([A-Za-z]):[\\/](.*)$/s.exec(root);
    if (drive) prefixes.push(`[\\\\/]${drive[1]}${sep}${spelledPathWithSpaces(drive[2]!, true)}`);
  }
  if (root.length > home.length && isWithinPath(home, root, platform)) {
    const rel = spelledPathWithSpaces(root.slice(home.length), win);
    const homes = win
      ? ["~", "\\$HOME", "\\$\\{HOME\\}", "%USERPROFILE%", "%LOCALAPPDATA%"]
      : ["~", "\\$HOME", "\\$\\{HOME\\}"];
    for (const h of homes) prefixes.push(`${h}${sep}${rel}`);
  }
  return prefixes;
}

const ENTRY_PATTERN = [
  ...PROTECTED_DIRS.map((d) => `${escapeRegExp(d)}(?:[\\\\/]|$|[\\s'"\`;|&<>()])`),
  ...PROTECTED_FILE_PREFIXES.map((f) => `${escapeRegExp(f)}(?:[-.][\\w.-]*)?(?:$|[\\s'"\`;|&<>()])`),
].join("|");

const BARE_PROTECTED_PATTERN = new RegExp(`(?:^|[\\s'"\`/\\\\=:(])(?:${ENTRY_PATTERN})`, "i");

/**
 * True when a shell command references a protected Deskfolk app data file/folder, either via
 * an explicit path into an app data root or while its `cwd` is already inside an app data root.
 */
export function touchesProtectedAppData(
  command: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
  extraDirs: readonly string[] = [],
  cwdAbs?: string,
): boolean {
  const win = platform === "win32";
  const sep = win ? "[\\\\/]+" : "/+";
  const roots = appDataRoots(home, platform, extraDirs);

  if (cwdAbs && isAbsoluteHostPath(cwdAbs, platform)) {
    const normCwd = win ? win32.normalize(cwdAbs) : posix.resolve(cwdAbs);
    for (const root of roots) {
      if (isWithinPath(root, normCwd, platform)) {
        const rel = workspaceRelative(root, normCwd, platform).replace(/\\/g, "/");
        if (matchesProtectedEntry(rel, win)) return true;
        if (BARE_PROTECTED_PATTERN.test(command)) return true;
      }
    }
  }

  for (const root of roots) {
    const spellings = rootSpellings(root, home, platform);
    // Match `<root>/<protected-entry>` or commands listing/reading `<root>` with protected names or wildcards
    const direct = new RegExp(`(?:${spellings.join("|")})${sep}(?:${ENTRY_PATTERN})`, win ? "i" : "");
    if (direct.test(command)) return true;
    // Also catch `cd <root> && cat local-api.json` or `cp -r <root> ...` when protected entries or wildcards are targeted,
    // while still permitting `<root>/inbox/...` and read-only inspection of `<root>/state.sqlite`.
    const mentionsRoot = new RegExp(`(?:${spellings.join("|")})(?![A-Za-z0-9._-])`, win ? "i" : "");
    if (mentionsRoot.test(command)) {
      const allowedOnly = new RegExp(
        `(?:${spellings.join("|")})${sep}(?:inbox(?:[\\\\/][^\\s'"\`;|&<>()]*)?|state\\.sqlite(?:-[\\w]+)?)(?:$|[\\s'"\`;|&<>()])`,
        win ? "gi" : "g",
      );
      const stripped = command.replace(allowedOnly, "ALLOWED_APP_PATH");
      if (mentionsRoot.test(stripped)) return true;
    }
  }
  return false;
}
