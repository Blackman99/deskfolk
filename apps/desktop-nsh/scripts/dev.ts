/**
 * One command for the NSH dev build, beside the installed stable Deskfolk:
 *
 *   bun apps/desktop-nsh/scripts/dev.ts [--schedule] [--seed-from-stable] [--restart-runtime]
 *   bun apps/desktop-nsh/scripts/dev.ts --stable-instance [--restart-runtime] [--lean]
 *
 * `--stable-instance` makes this the build you use: the same window, on the stable instance (your
 * conversations, settings and remote access on 17890; see dev-runtime.ts), in place of the installed
 * app, which must not be running.
 *
 * 1. The dev runtime (dev-runtime.ts) on 17990 with its own data directory, unless one already
 *    answers there. `--restart-runtime` stops that one first (its live turns end as interrupted),
 *    so `apps/daemon` edits take effect; the runtime started in its place is this script's.
 * 2. The shell (`cargo build`), wrapped in `build/Deskfolk Dev.app` so it has a bundle identity of
 *    its own (`com.real-bot.desktop.nsh-dev`): Notification Center needs one, and the stable app's
 *    permissions and window state stay apart.
 * 3. The app (`nsh build`), built again on every save under `app/`; the shell reloads it.
 *    `DESKFOLK_STORY=<name>` builds `Story.tsx` instead and opens that one screen (stories/index.ts).
 *    `--lean` (or `DESKFOLK_LEAN=1`) builds it as the release package does (`appBuildPlan`): the
 *    window holds 40–50 MB less, and an error's stack has no source positions.
 *
 * Quitting the shell stops what this script started, and only that.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LOCAL_API_NAME } from "../../../packages/protocol/src/index.ts";
import {
  APP_ICON_FILE,
  appBuildPlan,
  chosenInstance,
  DEV_APP_NAME,
  DEV_BUNDLE_ID,
  installedRuntime,
  LEAN_FLAG,
  originOf,
  placeAppIcon,
  publishDevBuild,
  publishLeanBuild,
  registerAppIcon,
  RESTART_RUNTIME_FLAG,
  STABLE_INSTANCE_FLAG,
  stopRuntime,
} from "./dev-instance";
import { ghosttyEnv } from "./ghostty";
import { nshCli } from "./nsh-cli";
import { createSymbolizer } from "./sourcemap-symbolize";
import { trimTargets } from "./trim-target";

const root = resolve(import.meta.dir, "..");
const repo = resolve(root, "../..");
const build = join(root, "build");
const story = process.env.DESKFOLK_STORY;
const appBuild = join(build, story ? "story" : "app");
const bundleApp = join(build, `${DEV_APP_NAME}.app`);
const mac = process.platform === "darwin";
// Only macOS wraps the shell in a .app (icon, Info.plist, notifications); elsewhere it runs as built.
const executable = mac
  ? join(bundleApp, "Contents", "MacOS", "deskfolk-nsh")
  : join(root, "target", "debug", process.platform === "win32" ? "deskfolk-nsh.exe" : "deskfolk-nsh");
trimTargets();
const nsh = nshCli({ build: true });
const cargo = process.env.CARGO ?? join(homedir(), ".cargo", "bin", "cargo");
const stable = process.argv.includes(STABLE_INSTANCE_FLAG);
const restart = process.argv.includes(RESTART_RUNTIME_FLAG);
const lean = process.argv.includes(LEAN_FLAG) || process.env.DESKFOLK_LEAN === "1";
const appPlan = appBuildPlan(story ? "Story.tsx" : "App.tsx", appBuild, lean);
const instance = chosenInstance();
const origin = originOf(instance);
const runtimeName = stable ? "stable-instance runtime" : "dev runtime";
const children: ChildProcess[] = [];

function run(command: string, args: string[], cwd: string, env?: Record<string, string>): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: env ? { ...process.env, ...env } : process.env });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status})`);
}

async function runtimeUp(): Promise<boolean> {
  try {
    const res = await fetch(`${origin}/v1/health`, { signal: AbortSignal.timeout(400) });
    const body = (await res.json()) as { ok?: unknown; name?: unknown };
    return body.ok === true && body.name === LOCAL_API_NAME;
  } catch {
    return false;
  }
}

function ptyHelper(): string | undefined {
  if (process.env.REAL_BOT_PTY_HELPER) return process.env.REAL_BOT_PTY_HELPER;
  for (const dir of [repo, join(homedir(), "my-projects", "real-bot")]) {
    for (const config of ["release", "debug"]) {
      if (!mac) {
        const path = join(dir, "apps/conpty-helper/target", config, process.platform === "win32" ? "real-bot-pty.exe" : "real-bot-pty");
        if (existsSync(path)) return path;
        continue;
      }
      for (const triple of ["", "arm64-apple-macosx"]) {
        const path = join(dir, "apps/runtime-helper/.build", triple, config, "real-bot-pty");
        if (existsSync(path)) return path;
      }
    }
  }
  return undefined;
}

async function startRuntime(): Promise<void> {
  const installed = stable ? installedRuntime(instance.dataDir) : undefined;
  if (installed) throw new Error(`the installed Deskfolk's runtime (pid ${installed.pid}) holds ${instance.dataDir}; quit Deskfolk first`);
  if (await runtimeUp()) {
    if (!restart) {
      console.log(`${runtimeName} already on ${origin}`);
      return;
    }
    const pid = await stopRuntime(instance);
    console.log(`stopped the ${runtimeName} (pid ${pid}) on ${origin}; starting it again from source`);
  }
  const args = ["--smol", join(root, "scripts", "dev-runtime.ts"), ...process.argv.slice(2).filter((arg) => arg !== RESTART_RUNTIME_FLAG && arg !== LEAN_FLAG)];
  const env: Record<string, string | undefined> = { ...process.env, FORCE_COLOR: "" };
  const helper = ptyHelper();
  if (helper) env.REAL_BOT_PTY_HELPER = helper;
  else console.warn(`no real-bot-pty build found; terminals will not open (${mac ? "swift build in apps/runtime-helper" : "cargo build --manifest-path apps/conpty-helper/Cargo.toml"})`);
  const child = spawn(process.execPath, args, { cwd: repo, stdio: "inherit", env });
  children.push(child);
  // A database a release behind migrates first (seconds on a large one).
  for (let i = 0; i < 240 && child.exitCode === null && !(await runtimeUp()); i++) await Bun.sleep(250);
  if (!(await runtimeUp())) throw new Error(`the ${runtimeName} did not come up`);
}

function buildShell(): void {
  // The terminal on Ghostty's emulator when Zig 0.15 and Ghostty's sources are at hand
  // (scripts/ghostty.ts), always with the same env; else on NSH's own.
  const ghostty = ghosttyEnv();
  if ("missing" in ghostty) console.log(`the terminal runs on NSH's own emulator: ${ghostty.missing}`);
  const features = "env" in ghostty ? ["--features", "ghostty"] : [];
  // Build `deskfolk-vt-shm` beside `deskfolk-nsh` so the daemon loads the shared-memory VT
  // backend instead of silently falling back to `@xterm/headless` + `GhosttyEmulator`.
  run(cargo, ["build", "-p", "deskfolk-nsh", "-p", "deskfolk-vt-shm", ...features], root, "env" in ghostty ? ghostty.env : undefined);
  if (!mac) return;
  mkdirSync(dirname(executable), { recursive: true });
  copyFileSync(join(root, "target", "debug", "deskfolk-nsh"), executable);
  const iconChanged = placeAppIcon(bundleApp);
  writeFileSync(join(bundleApp, "Contents", "Info.plist"), infoPlist());
  // Ad hoc, like `nsh package`: enough for this Mac's Notification Center. It seals the icon too.
  run("codesign", ["--force", "--sign", "-", bundleApp], root);
  if (iconChanged) registerAppIcon(bundleApp);
}

function infoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${DEV_BUNDLE_ID}</string>
  <key>CFBundleName</key><string>${DEV_APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>${DEV_APP_NAME}</string>
  <key>CFBundleExecutable</key><string>deskfolk-nsh</string>
  <key>CFBundleIconFile</key><string>${APP_ICON_FILE}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Voice input records what you say for the speech service you chose.</string>
  <key>NSLocalNetworkUsageDescription</key><string>Deskfolk connects your paired phone straight to this Mac's screen when both are on the same network.</string>
</dict>
</plist>
`;
}

const symbolizer = appPlan.mapDir ? createSymbolizer(appPlan.mapDir) : null;

function buildApp(): boolean {
  const result = spawnSync(nsh, appPlan.args, { cwd: join(root, "app"), stdio: "inherit" });
  if (result.status !== 0) return false;
  if (appPlan.mapDir) publishDevBuild(appPlan.stage, appBuild, appPlan.mapDir);
  else publishLeanBuild(appPlan.stage, appBuild);
  symbolizer?.clear();
  return true;
}

function watchApp(): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  watch(join(root, "app"), { recursive: true }, (_event, file) => {
    if (!file || file.startsWith(".nsh") || file.startsWith("build") || !/\.(tsx?|json)$/.test(file)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      buildApp();
    }, 80);
  });
}

function stopAll(): void {
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
}

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  process.on(signal, () => {
    stopAll();
    process.exit(code);
  });
}

buildShell();
await startRuntime();
if (!buildApp()) throw new Error("nsh build failed");
watchApp();
const shellArgs = ["--bundle", appPlan.bundle, "--data-dir", instance.dataDir, "--watch"];
if (stable) shellArgs.push(STABLE_INSTANCE_FLAG);
if (process.env.DESKFOLK_BACKGROUND === "1") shellArgs.push("--background");
if (process.env.DESKFOLK_SNAPSHOTS) shellArgs.push("--snapshots", process.env.DESKFOLK_SNAPSHOTS);
if (process.env.DESKFOLK_OPEN_SESSION) shellArgs.push("--open-session", process.env.DESKFOLK_OPEN_SESSION);
if (process.env.DESKFOLK_PANE) shellArgs.push("--pane", process.env.DESKFOLK_PANE);
if (process.env.DESKFOLK_PDF) shellArgs.push("--pdf", process.env.DESKFOLK_PDF);
if (process.env.DESKFOLK_FPS === "1") shellArgs.push("--fps");
if (process.env.DESKFOLK_SCROLL_PROBE === "1") shellArgs.push("--scroll-probe");
if (process.env.DESKFOLK_TERMINAL) shellArgs.push("--terminal", process.env.DESKFOLK_TERMINAL);
if (story) shellArgs.push("--story", story);
const shell = spawn(process.env.DESKFOLK_SHELL ?? executable, shellArgs, {
  cwd: root,
  stdio: symbolizer ? ["inherit", "inherit", "pipe"] : "inherit",
});
if (symbolizer && shell.stderr) {
  let pending = "";
  shell.stderr.setEncoding("utf8");
  shell.stderr.on("data", (chunk: string) => {
    pending += chunk;
    let nl: number;
    while ((nl = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      process.stderr.write(`${symbolizer.symbolizeLine(line)}\n`);
    }
  });
  shell.stderr.on("end", () => {
    if (pending) process.stderr.write(symbolizer.symbolizeLine(pending));
    symbolizer.clear();
  });
}
children.push(shell);
shell.on("exit", (code) => {
  stopAll();
  process.exit(code ?? 0);
});
