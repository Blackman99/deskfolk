/**
 * Compiles this platform's native resources into `apps/desktop-nsh/build/native/`, the directory
 * `package.ts` copies into the app's bundle (or installer, or package) whole. The target is
 * `--target <triple>` (or `DESKFOLK_TARGET_TRIPLE`), this host's own when neither is given.
 *
 * macOS: the Swift runtime helper, pty helper and credentials library (built by `swift build`),
 * the remote screen's WebRTC helper (`apps/rtc-helper`, built by Cargo), plus the daemon
 * (`bun build --compile`) — all five get `codesign`'d, the daemon with the entitlements
 * the credential runtime needs, and `verifyNativeMinimum` checks every one was actually built for
 * the advertised macOS minimum. Windows has no notion of any of that: WebView2 doesn't gate a
 * credential runtime behind a signed helper the way Keychain access groups do, so there is no
 * Swift helper, no `codesign`, no minimum-OS check — just the daemon, the ConPTY helper
 * (`apps/conpty-helper`) and the remote screen's WebRTC helper, both built by Cargo, copied in
 * as-is (and signed with the release's sign command when there is one). Linux is smaller still:
 * the daemon and the same pty helper crate's forkpty backend; no remote screen helper, since
 * remote access is not there yet on Linux, and nothing to sign.
 *
 * The planning functions below (`resolveTriple`, `familyFor`, `daemonBuildPlan`, `conptyBuildPlan`,
 * `rtcBuildPlan`) are pure — no I/O — so a test can exercise the Windows and Linux branches without
 * those machines, Cargo, or a built `conpty-helper`. Only the `import.meta.main` block actually
 * spawns anything.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { minimumMacOS, verifyNativeMinimum } from "./native-package";

export type Family = "darwin" | "windows" | "linux";

export function familyFor(triple: string): Family {
  if (triple.endsWith("-pc-windows-msvc")) return "windows";
  if (triple.endsWith("-apple-darwin")) return "darwin";
  if (triple.endsWith("-unknown-linux-gnu")) return "linux";
  throw new Error(`Native packaging supports macOS, Windows and Linux (glibc) triples only, got: ${triple}`);
}

/**
 * A `--target <triple>` argument wins, then `DESKFOLK_TARGET_TRIPLE`; otherwise this host's
 * default triple for its own OS and CPU architecture: macOS, Windows or Linux.
 */
export function resolveTriple(
  env: Record<string, string | undefined>,
  platform: string,
  arch: string,
  argv: string[] = [],
): string {
  const flag = argv.indexOf("--target");
  const fromArgs = flag === -1 ? undefined : argv[flag + 1]?.trim();
  if (flag !== -1 && !fromArgs) throw new Error("--target needs a triple");
  const explicit = fromArgs || env.DESKFOLK_TARGET_TRIPLE?.trim();
  if (explicit) return explicit;
  if (platform === "win32") {
    return arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  if (platform === "linux") {
    return arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  return arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
}

function bunArch(triple: string): "arm64" | "x64" {
  return triple.startsWith("aarch64") ? "arm64" : "x64";
}

const BUN_COMPILE_FLAGS = [
  "--compile-exec-argv=--smol",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-tsconfig",
  "--no-compile-autoload-package-json",
];

export interface DaemonBuildPlan {
  /** argv for `Bun.spawn`, run with `cwd` at the repo root. */
  args: string[];
  outfile: string;
}

/**
 * The `bun build --compile` invocation for the daemon. Same embed flags on every platform; Windows
 * additionally stamps executable metadata Explorer and Task Manager show — title and description,
 * not `--windows-hide-console`, because the window spawns the daemon with `CREATE_NO_WINDOW`
 * itself and a compiled-in hidden console would fight that.
 */
export function daemonBuildPlan(triple: string, nativeDir: string): DaemonBuildPlan {
  const family = familyFor(triple);
  const arch = bunArch(triple);
  const outfile = resolve(nativeDir, family === "windows" ? "real-bot-daemon.exe" : "real-bot-daemon");
  const args = [
    "bun",
    "build",
    "--compile",
    `--target=bun-${family}-${arch}`,
    ...BUN_COMPILE_FLAGS,
    ...(family === "windows"
      ? [
          "--windows-title=Deskfolk Daemon",
          "--windows-description=Deskfolk background daemon",
          "--windows-icon=apps/desktop-nsh/assets/icons/icon.ico",
        ]
      : []),
    "apps/daemon/src/main.ts",
    // A Worker the daemon starts is only inside the executable when it is an entrypoint too: without
    // it a `matches` check could not load its regex worker and read every pattern as broken.
    "apps/daemon/src/acceptance-match-worker.ts",
    "--outfile",
    outfile,
  ];
  return { args, outfile };
}

export interface ConptyBuildPlan {
  manifestPath: string;
  /** argv for `Bun.spawn`, run with `cwd` at the repo root. */
  args: string[];
  /** Where Cargo writes the binary, relative to the repo root. */
  builtPath: string;
  /** Where it's copied to in the native resource directory. */
  destPath: string;
}

export interface RtcBuildPlan {
  /** argv for `Bun.spawn`, run with `cwd` at the repo root. */
  args: string[];
  /** Where Cargo writes the binary, relative to the repo root. */
  builtPath: string;
  destPath: string;
  /** On macOS, Cargo's own reading of the deployment target, so the binary carries the advertised minimum. */
  env: Record<string, string>;
}

/**
 * Builds the remote screen's WebRTC helper (`apps/rtc-helper`) for `triple`: on macOS at the
 * advertised `minimum`, on Windows as `real-bot-rtc.exe`.
 */
export function rtcBuildPlan(triple: string, nativeDir: string, minimum?: string): RtcBuildPlan {
  const manifestPath = "apps/rtc-helper/Cargo.toml";
  const name = familyFor(triple) === "windows" ? "real-bot-rtc.exe" : "real-bot-rtc";
  return {
    args: ["cargo", "build", "--release", "--locked", "--manifest-path", manifestPath, "--target", triple],
    builtPath: `apps/rtc-helper/target/${triple}/release/${name}`,
    destPath: resolve(nativeDir, name),
    env: minimum ? { MACOSX_DEPLOYMENT_TARGET: minimum } : {},
  };
}

export interface VtShmBuildPlan {
  /** argv for `Bun.spawn`, run with `cwd` at the repo root. */
  args: string[];
  builtPath: string;
  destPath: string;
  env: Record<string, string>;
}

/**
 * Builds the shared-memory VT library (`deskfolk-vt-shm`) for `triple` and places it beside the
 * compiled daemon so `terminal-screen-native.ts` loads it instead of falling back to `@xterm/headless`.
 */
export function vtShmBuildPlan(triple: string, nativeDir: string, minimum?: string): VtShmBuildPlan {
  const family = familyFor(triple);
  const name = family === "darwin"
    ? "libdeskfolk_vt_shm.dylib"
    : family === "windows"
      ? "deskfolk_vt_shm.dll"
      : "libdeskfolk_vt_shm.so";
  return {
    args: ["cargo", "build", "--release", "--locked", "--manifest-path", "apps/desktop-nsh/Cargo.toml", "-p", "deskfolk-vt-shm", "--target", triple],
    builtPath: `apps/desktop-nsh/target/${triple}/release/${name}`,
    destPath: resolve(nativeDir, name),
    env: minimum ? { MACOSX_DEPLOYMENT_TARGET: minimum } : {},
  };
}

/**
 * Builds the terminal helper (`apps/conpty-helper`: ConPTY on Windows, forkpty on Linux) for
 * `triple` and places it beside the daemon.
 */
export function conptyBuildPlan(triple: string, nativeDir: string): ConptyBuildPlan {
  const manifestPath = "apps/conpty-helper/Cargo.toml";
  const name = familyFor(triple) === "windows" ? "real-bot-pty.exe" : "real-bot-pty";
  return {
    manifestPath,
    args: ["cargo", "build", "--release", "--manifest-path", manifestPath, "--target", triple],
    // Left relative on purpose: `resolve` here would anchor it to the cwd this script runs in
    // (wherever it was started), not the repo root the caller joins it onto.
    builtPath: `apps/conpty-helper/target/${triple}/release/${name}`,
    destPath: resolve(nativeDir, name),
  };
}

async function run(root: string, args: string[], env?: Record<string, string>): Promise<void> {
  const child = Bun.spawn(args, { cwd: root, stdout: "inherit", stderr: "inherit", ...(env ? { env: { ...process.env, ...env } } : {}) });
  if ((await child.exited) !== 0) throw new Error(`Native build failed: ${args[0]}`);
}

async function runCapture(root: string, args: string[]): Promise<string> {
  const child = Bun.spawn(args, { cwd: root, stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`Native build failed: ${args[0]}`);
  return text.trim();
}

async function buildDarwin(root: string, triple: string, output: string): Promise<void> {
  const arch = triple.startsWith("aarch64") ? "arm64" : "x86_64";
  const macTriple = `${arch}-apple-macosx${minimumMacOS}`;

  for (const product of ["real-bot-runtime-helper", "real-bot-pty", "real-bot-screen", "RemoteCredentials"]) {
    await run(root, ["swift", "build", "--package-path", "apps/runtime-helper", "-c", "release", "--triple", macTriple, "--product", product]);
  }
  const bin = await runCapture(root, ["swift", "build", "--package-path", "apps/runtime-helper", "-c", "release", "--triple", macTriple, "--show-bin-path"]);
  for (const name of ["real-bot-runtime-helper", "real-bot-pty", "real-bot-screen", "libRemoteCredentials.dylib"]) {
    await copyFile(resolve(bin, name), resolve(output, name));
  }

  const rtc = rtcBuildPlan(triple, output, minimumMacOS);
  await run(root, rtc.args, rtc.env);
  await copyFile(resolve(root, rtc.builtPath), rtc.destPath);

  const vt = vtShmBuildPlan(triple, output, minimumMacOS);
  await run(root, vt.args, vt.env);
  await copyFile(resolve(root, vt.builtPath), vt.destPath);

  const { args } = daemonBuildPlan(triple, output);
  await run(root, args);

  await verifyNativeMinimum(output);

  // Stock Bun is not a sealed credential principal. Never grant it the remote access group here.
  const identity = process.env.APPLE_SIGNING_IDENTITY ?? "-";
  for (const [file, id] of [
    ["real-bot-runtime-helper", "com.real-bot.runtime-helper"],
    // Signed like the rest, but it carries no access group: a pty is not a credential principal.
    ["real-bot-pty", "com.real-bot.pty"],
    // The remote screen's hardware capture/encoder: no entitlements, spawned after RFB sign-in.
    ["real-bot-screen", "com.real-bot.screen"],
    // The remote screen's direct path: no entitlements, and it only ever dials Screen Sharing.
    ["real-bot-rtc", "com.real-bot.rtc"],
    ["libRemoteCredentials.dylib", "com.real-bot.remote-credentials"],
    ["libdeskfolk_vt_shm.dylib", "com.real-bot.vt-shm"],
    ["real-bot-daemon", "com.real-bot.daemon"],
  ]) {
    const args = ["codesign", "--force", "--sign", identity, "--identifier", id!, "--options", "runtime"];
    // Notarization rejects a Developer ID signature without a secure timestamp; ad-hoc cannot carry one.
    if (identity !== "-") args.push("--timestamp");
    if (file === "real-bot-daemon") args.push("--entitlements", resolve(import.meta.dir, "../assets/daemon-entitlements.plist"));
    args.push(resolve(output, file!));
    await run(root, args);
  }
  console.log(`Native resources built in ${output}; remote credentials remain disabled (G-pack not verified).`);
}

/**
 * The argv that signs one Windows binary with `command`, spelled the way the
 * release's sign command string is written: split on single spaces, `%1` standing for the file. One
 * value then signs everything — `package.ts` the app exe and the installer, this script the daemon,
 * the pty helper and the WebRTC helper.
 */
export function windowsSignArgv(command: string, file: string): string[] {
  const argv = command.split(" ").filter(Boolean).map((arg) => arg.replaceAll("%1", file));
  if (argv.length === 0 || !command.includes("%1")) {
    throw new Error("REAL_BOT_WINDOWS_SIGN_COMMAND must name a command with %1 where the file goes");
  }
  return argv;
}

async function buildWindows(root: string, triple: string, output: string): Promise<void> {
  const { args: daemonArgs, outfile: daemon } = daemonBuildPlan(triple, output);
  await run(root, daemonArgs);

  const conpty = conptyBuildPlan(triple, output);
  await run(root, conpty.args);
  await copyFile(resolve(root, conpty.builtPath), conpty.destPath);

  const rtc = rtcBuildPlan(triple, output);
  await run(root, rtc.args);
  await copyFile(resolve(root, rtc.builtPath), rtc.destPath);

  const vt = vtShmBuildPlan(triple, output);
  await run(root, vt.args);
  await copyFile(resolve(root, vt.builtPath), vt.destPath);

  // The release workflow sets this only when signing is configured; see release.yml.
  const sign = process.env.REAL_BOT_WINDOWS_SIGN_COMMAND?.trim();
  if (sign) {
    for (const file of [daemon, conpty.destPath, rtc.destPath, vt.destPath]) await run(root, windowsSignArgv(sign, file));
    console.log(`Native resources built and signed in ${output}.`);
  } else {
    console.log(`Native resources built in ${output} (unsigned: no REAL_BOT_WINDOWS_SIGN_COMMAND).`);
  }
}

async function buildLinux(root: string, triple: string, output: string): Promise<void> {
  const { args: daemonArgs } = daemonBuildPlan(triple, output);
  await run(root, daemonArgs);

  const pty = conptyBuildPlan(triple, output);
  await run(root, pty.args);
  await copyFile(resolve(root, pty.builtPath), pty.destPath);

  const rtc = rtcBuildPlan(triple, output);
  await run(root, rtc.args);
  await copyFile(resolve(root, rtc.builtPath), rtc.destPath);

  const vt = vtShmBuildPlan(triple, output);
  await run(root, vt.args);
  await copyFile(resolve(root, vt.builtPath), vt.destPath);
  console.log(`Native resources built in ${output}.`);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../../..");
  const triple = resolveTriple(process.env, process.platform, process.arch, process.argv.slice(2));
  const output = resolve(root, "apps/desktop-nsh/build/native");
  await mkdir(output, { recursive: true });

  const family = familyFor(triple);
  if (family === "darwin") {
    await buildDarwin(root, triple, output);
  } else if (family === "windows") {
    await buildWindows(root, triple, output);
  } else {
    await buildLinux(root, triple, output);
  }
}
