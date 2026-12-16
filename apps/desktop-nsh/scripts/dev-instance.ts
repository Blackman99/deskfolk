/**
 * The NSH dev build's own instance: a port, a data directory and a Keychain service of its own,
 * so the installed stable Deskfolk keeps 17890, its data and its credentials while this one is
 * debugged beside it. Nothing here may fall back to the stable instance's values.
 *
 * The one way to the stable instance is asking for it by name, `--stable-instance`: the NSH build
 * then runs as the one you use, on your own conversations, settings and remote access, in place of
 * the installed app rather than beside it.
 */
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  defaultAppDataDir,
  KEYCHAIN_SERVICE,
  LOCAL_API_BIND,
  LOCAL_API_DESCRIPTOR_NAME,
  LOCAL_API_PORT,
} from "../../../packages/protocol/src/index.ts";
import { pidAlive, readDescriptor } from "../../daemon/src/descriptor";

export const DEV_HOST = "127.0.0.1";
export const DEV_PORT = 17990;
export const DEV_BIND = `${DEV_HOST}:${DEV_PORT}`;
export const DEV_ORIGIN = `http://${DEV_BIND}`;

/** A Keychain service of its own: the stable one's legacy items must stay out of reach. */
export const DEV_KEYCHAIN_SERVICE = `${KEYCHAIN_SERVICE}.nsh-dev`;
export const DEV_BUNDLE_ID = "com.real-bot.desktop.nsh-dev";
export const DEV_APP_NAME = "Deskfolk Dev";

/**
 * The app's icon, the one every build wears (`scripts/app-icon` makes it), and its
 * name in a bundle's Resources (`CFBundleIconFile`; the shell also sets it on the Dock from there).
 */
export const APP_ICON = resolve(import.meta.dir, "../assets/icons/icon.icns");
export const APP_ICON_FILE = "icon.icns";

/** Puts the app icon in `app`'s Resources; true when it was missing or different. */
export function placeAppIcon(app: string, icon: string = APP_ICON): boolean {
  const resources = join(app, "Contents", "Resources");
  const target = join(resources, APP_ICON_FILE);
  const bytes = readFileSync(icon);
  try {
    if (readFileSync(target).equals(bytes)) return false;
  } catch {
    // Not there yet.
  }
  mkdirSync(resources, { recursive: true });
  writeFileSync(target, bytes);
  return true;
}

/**
 * Launch Services and the icon cache keep what they read when they first saw a bundle, and the
 * icon cache goes by the bundle directory's own mtime, which writing files inside it never moves:
 * a dev app first seen without an icon stayed blank (the 0.4.0 shell's `dev_bundle.rs` met this).
 * So the directory's time moves, then the bundle is registered again.
 */
export function registerAppIcon(app: string, now: Date = new Date()): void {
  utimesSync(app, now, now);
  spawnSync(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", app],
    { stdio: "ignore" },
  );
}

type Where = { platform?: string; env?: Record<string, string | undefined> };

/** The stable instance's directory on this platform (`defaultAppDataDir`). */
export function stableDataDir(home: string = homedir(), where: Where = {}): string {
  return defaultAppDataDir({ platform: where.platform ?? process.platform, env: where.env ?? process.env, home });
}

/** Beside the stable one, never it. */
export function devDataDir(home: string = homedir(), where: Where = {}): string {
  return `${stableDataDir(home, where)}-nsh-dev`;
}

export type DevInstance = { bind: string; port: number; dataDir: string; keychainService: string };

export function devInstance(home: string = homedir(), where: Where = {}): DevInstance {
  return { bind: DEV_BIND, port: DEV_PORT, dataDir: devDataDir(home, where), keychainService: DEV_KEYCHAIN_SERVICE };
}

/** `dev.ts` and `dev-runtime.ts` take this to run on the stable instance (`stableInstance`). */
export const STABLE_INSTANCE_FLAG = "--stable-instance";

/**
 * The stable instance itself: 17890, the standard data directory and the `com.real-bot.daemon`
 * Keychain service, as the installed app's runtime and a source `apps/daemon` run use them.
 */
export function stableInstance(home: string = homedir(), where: Where = {}): DevInstance {
  return { bind: LOCAL_API_BIND, port: LOCAL_API_PORT, dataDir: stableDataDir(home, where), keychainService: KEYCHAIN_SERVICE };
}

/** The stable instance when `argv` asks for it by name, the dev instance otherwise. */
export function chosenInstance(argv: string[] = process.argv, home: string = homedir(), where: Where = {}): DevInstance {
  return argv.includes(STABLE_INSTANCE_FLAG) ? stableInstance(home, where) : devInstance(home, where);
}

export function originOf(instance: DevInstance): string {
  return `http://${instance.bind}`;
}

/**
 * The installed app's runtime, when it is the one holding `dataDir` (its descriptor names a live
 * process run out of an `.app` bundle). The NSH build takes the stable instance only in its place:
 * a window of the NSH build on the installed app's runtime would meet a daemon a release behind.
 */
export function installedRuntime(dataDir: string): { pid: number; command: string } | undefined {
  let pid: number;
  try {
    pid = (JSON.parse(readFileSync(join(dataDir, LOCAL_API_DESCRIPTOR_NAME), "utf8")) as { pid?: unknown }).pid as number;
  } catch {
    return undefined;
  }
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === "win32") return undefined;
  const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  const command = ps.status === 0 ? ps.stdout.trim() : "";
  return isInstalledCommand(command) ? { pid, command } : undefined;
}

/** A process run out of an app bundle (`/Applications/Deskfolk.app/Contents/…`), not from source. */
export function isInstalledCommand(command: string): boolean {
  return /\.app\/Contents\//.test(command);
}

/** `dev.ts` takes this to stop the runtime already answering and start it again from source. */
export const RESTART_RUNTIME_FLAG = "--restart-runtime";

/** `dev.ts` takes this (or `DESKFOLK_LEAN=1`) to build the app as the release package does. */
export const LEAN_FLAG = "--lean";

/**
 * How `dev.ts` builds the app (`entry`, for the shell to load from `out`) and which file the shell
 * loads. Plain: the bundle as source, with its source map, so an error's stack names `src/…`
 * lines. Lean (`--lean`): what the release package ships, `nsh build --release` (minified bytecode
 * without debug information) and no map, which the shell would otherwise read in whole beside the
 * bundle. The window then holds about 47 MB less heap on a large history (ADR 0107 addendum 81),
 * and an error's stack has no source positions. A lean build goes to `stage` first and
 * {@link publishLeanBuild} moves it into `out`: built straight into `out`, the map `nsh build`
 * writes there could be read by a reload before it was removed.
 */
export function appBuildPlan(
  entry: string,
  out: string,
  lean: boolean,
  platform: NodeJS.Platform = process.platform,
): { args: string[]; bundle: string; stage: string; mapDir: string | null } {
  const stage = `${out}-stage`;
  if (!lean) {
    // Only `nsh-platform-macos` exposes `AppOptions::chunks` (NSH 0.8 and 0.10 alike); Linux and Windows
    // runners cannot load split chunks on demand, so keep their plain dev bundles single-file.
    const args = ["build", entry, "--out", stage];
    if (platform === "darwin") args.push("--split");
    return {
      args,
      bundle: join(out, "bundle.js"),
      stage,
      mapDir: `${out}-map`,
    };
  }
  return { args: ["build", entry, "--out", stage, "--release"], bundle: join(out, "bundle.nshc"), stage, mapDir: null };
}

/**
 * Publishes a plain (non-lean) split dev build from `stage` into `out`:
 * - moves `*.map` files into `mapDir` so `deskfolk-nsh` never reads multi-MB source maps into RAM
 *   while keeping full maps on disk for on-demand stack symbolication;
 * - copies all split JS chunks and assets into `out` before atomically renaming `bundle.js` last
 *   so `--watch` never reloads against half-written chunks;
 * - drops stale `*.nshc`, `*.map`, and removed chunk `*.js` files from `out`.
 */
export function publishDevBuild(stage: string, out: string, mapDir: string): void {
  mkdirSync(out, { recursive: true });
  mkdirSync(mapDir, { recursive: true });
  const stageEntries = readdirSync(stage);
  const keepJs = new Set(stageEntries.filter((name) => name.endsWith(".js")));
  for (const existing of readdirSync(out)) {
    if (existing.endsWith(".map") || existing.endsWith(".nshc") || (existing.endsWith(".js") && !keepJs.has(existing))) {
      rmSync(join(out, existing), { force: true });
    }
  }
  for (const existing of readdirSync(mapDir)) {
    if (existing.endsWith(".map")) rmSync(join(mapDir, existing), { force: true });
  }
  for (const name of stageEntries) {
    if (name.endsWith(".map")) {
      copyFileSync(join(stage, name), join(mapDir, name));
      continue;
    }
    if (name.endsWith(".nshc") || name === "bundle.js") continue;
    cpSync(join(stage, name), join(out, name), { recursive: true });
  }
  const next = join(out, "bundle.js.next");
  copyFileSync(join(stage, "bundle.js"), next);
  renameSync(next, join(out, "bundle.js"));
}

/**
 * Moves a lean build from `stage` into `out` without the source map or the source bundle, the
 * bytecode last and by rename: the shell watches `bundle.nshc`, so the files it reads beside it
 * are in place before it sees a new one, and it never sees a half-written one. A map or source
 * left in `out` by a plain build goes too.
 */
export function publishLeanBuild(stage: string, out: string): void {
  mkdirSync(out, { recursive: true });
  for (const existing of readdirSync(out)) {
    if (existing.endsWith(".js") || existing.endsWith(".map")) rmSync(join(out, existing), { force: true });
  }
  const files = readdirSync(stage).filter((name) => !name.endsWith(".map") && !name.endsWith(".js") && name !== "bundle.nshc");
  for (const name of files) cpSync(join(stage, name), join(out, name), { recursive: true });
  const next = join(out, "bundle.nshc.next");
  copyFileSync(join(stage, "bundle.nshc"), next);
  renameSync(next, join(out, "bundle.nshc"));
}

/**
 * Stops the runtime holding `instance` and returns its pid, so the start after it runs the current
 * source. It sends the window's own quit (`POST /v1/runtime/quit` with the token in
 * `local-api.json`; signals never reach a runtime on Windows), which marks its live turns
 * interrupted and removes that file, so the pid is read first. Then it waits for that process to
 * be gone: until then the port still answers, and the next start would take the old runtime for
 * its own and connect to it.
 */
export async function stopRuntime(instance: DevInstance, timeoutMs = 30_000): Promise<number> {
  const descriptor = readDescriptor(instance.dataDir);
  if (!descriptor) throw new Error(`no readable ${LOCAL_API_DESCRIPTOR_NAME} in ${instance.dataDir}; cannot ask the runtime to quit`);
  if (descriptor.port !== instance.port) {
    throw new Error(`${LOCAL_API_DESCRIPTOR_NAME} in ${instance.dataDir} names port ${descriptor.port}, not ${instance.port}; not stopping it`);
  }
  const res = await fetch(`${originOf(instance)}/v1/runtime/quit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${descriptor.token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status !== 204) throw new Error(`the runtime (pid ${descriptor.pid}) refused to quit: ${res.status}`);
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await Bun.sleep(100)) {
    if (!pidAlive(descriptor.pid)) return descriptor.pid;
  }
  throw new Error(`the runtime (pid ${descriptor.pid}) did not stop within ${Math.round(timeoutMs / 1000)} s after quit`);
}

/**
 * The relay host id the dev database shares with the stable one, if any: a dev directory seeded
 * from the stable database carries its relay registration but not its keys (those are a file in the
 * stable directory), so a dev runtime with remote on would knock at the relay as your Mac with
 * keys of its own.
 */
export function sharedRemoteHost(devDir: string, stableDir: string): string | undefined {
  const dev = remoteHostId(join(devDir, "state.sqlite"));
  return dev !== undefined && dev === remoteHostId(join(stableDir, "state.sqlite")) ? dev : undefined;
}

function remoteHostId(database: string): string | undefined {
  if (!existsSync(database)) return undefined;
  let db: Database | undefined;
  try {
    db = new Database(database, { readonly: true });
    return db.query<{ host_id: string }, []>("SELECT host_id FROM remote_host WHERE singleton = 1").get()?.host_id ?? undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Throws when any part of `instance` is the stable instance's. */
export function assertApartFromStable(instance: DevInstance, home: string = homedir(), where: Where = {}): void {
  if (instance.port === LOCAL_API_PORT || instance.bind === LOCAL_API_BIND) {
    throw new Error(`the dev instance must not use the stable port ${LOCAL_API_PORT}`);
  }
  if (resolve(instance.dataDir) === resolve(stableDataDir(home, where))) {
    throw new Error(`the dev instance must not use the stable data directory ${stableDataDir(home, where)}`);
  }
  if (instance.keychainService === KEYCHAIN_SERVICE) {
    throw new Error(`the dev instance must not use the stable Keychain service ${KEYCHAIN_SERVICE}`);
  }
}
