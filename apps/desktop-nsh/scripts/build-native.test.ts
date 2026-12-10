import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  conptyBuildPlan,
  rtcBuildPlan,
  vtShmBuildPlan,
  daemonBuildPlan,
  familyFor,
  resolveTriple,
  windowsSignArgv,
} from "./build-native.ts";

test("a Windows sign command is read as a command string: spaces, and %1 for the file", () => {
  const file = "C:\\repo\\apps\\desktop-nsh\\build\\native\\real-bot-daemon.exe";
  expect(windowsSignArgv("trusted-signing-cli -e https://eus.codesigning.azure.net -a acct -c profile -d Deskfolk %1", file)).toEqual([
    "trusted-signing-cli", "-e", "https://eus.codesigning.azure.net", "-a", "acct", "-c", "profile", "-d", "Deskfolk", file,
  ]);
  expect(windowsSignArgv("signtool sign /fd sha256  /f:%1", file)).toEqual(["signtool", "sign", "/fd", "sha256", `/f:${file}`]);
  expect(() => windowsSignArgv("signtool sign", file)).toThrow();
  expect(() => windowsSignArgv("   ", file)).toThrow();
});

const nativeDir = "/repo/apps/desktop-nsh/build/native";

test("familyFor recognizes the macOS, Windows and Linux (glibc) triples this project ships, and nothing else", () => {
  expect(familyFor("aarch64-apple-darwin")).toBe("darwin");
  expect(familyFor("x86_64-apple-darwin")).toBe("darwin");
  expect(familyFor("x86_64-pc-windows-msvc")).toBe("windows");
  expect(familyFor("aarch64-pc-windows-msvc")).toBe("windows");
  expect(familyFor("x86_64-unknown-linux-gnu")).toBe("linux");
  expect(familyFor("aarch64-unknown-linux-gnu")).toBe("linux");
  expect(() => familyFor("x86_64-unknown-linux-musl")).toThrow();
  expect(() => familyFor("armv7-linux-androideabi")).toThrow();
});

test("resolveTriple: --target wins over DESKFOLK_TARGET_TRIPLE, which wins over the host", () => {
  expect(resolveTriple({ DESKFOLK_TARGET_TRIPLE: "aarch64-pc-windows-msvc" }, "darwin", "arm64")).toBe(
    "aarch64-pc-windows-msvc",
  );
  expect(resolveTriple({ DESKFOLK_TARGET_TRIPLE: "aarch64-pc-windows-msvc" }, "darwin", "arm64", ["--target", "x86_64-apple-darwin"])).toBe(
    "x86_64-apple-darwin",
  );
  expect(() => resolveTriple({}, "darwin", "arm64", ["--target"])).toThrow();
});

test("resolveTriple falls back to this host's own OS and architecture, Windows included", () => {
  expect(resolveTriple({}, "win32", "x64")).toBe("x86_64-pc-windows-msvc");
  expect(resolveTriple({}, "win32", "arm64")).toBe("aarch64-pc-windows-msvc");
  expect(resolveTriple({}, "darwin", "x64")).toBe("x86_64-apple-darwin");
  expect(resolveTriple({}, "darwin", "arm64")).toBe("aarch64-apple-darwin");
  expect(resolveTriple({}, "linux", "x64")).toBe("x86_64-unknown-linux-gnu");
  expect(resolveTriple({}, "linux", "arm64")).toBe("aarch64-unknown-linux-gnu");
});

test("the Linux daemon compile targets bun-linux-*, with no Windows metadata and no .exe", () => {
  const { args, outfile } = daemonBuildPlan("x86_64-unknown-linux-gnu", nativeDir);
  expect(args).toContain("--target=bun-linux-x64");
  expect(args.some((arg) => arg.startsWith("--windows-"))).toBe(false);
  expect(outfile).toBe(resolve(nativeDir, "real-bot-daemon"));
  expect(daemonBuildPlan("aarch64-unknown-linux-gnu", nativeDir).args).toContain("--target=bun-linux-arm64");
});

test("the Linux pty helper is the same crate's forkpty build, with no .exe", () => {
  const plan = conptyBuildPlan("x86_64-unknown-linux-gnu", nativeDir);
  expect(plan.args).toEqual(["cargo", "build", "--release", "--manifest-path", "apps/conpty-helper/Cargo.toml", "--target", "x86_64-unknown-linux-gnu"]);
  expect(plan.builtPath).toBe("apps/conpty-helper/target/x86_64-unknown-linux-gnu/release/real-bot-pty");
  expect(plan.destPath).toBe(resolve(nativeDir, "real-bot-pty"));
});

test("the macOS daemon compile is unchanged: no Windows metadata flags, no .exe suffix", () => {
  const { args, outfile } = daemonBuildPlan("x86_64-apple-darwin", nativeDir);
  expect(args).toEqual([
    "bun",
    "build",
    "--compile",
    "--target=bun-darwin-x64",
    "--compile-exec-argv=--smol",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    "apps/daemon/src/main.ts",
    "apps/daemon/src/acceptance-match-worker.ts",
    "--outfile",
    resolve(nativeDir, "real-bot-daemon"),
  ]);
  expect(outfile).toBe(resolve(nativeDir, "real-bot-daemon"));
});

test("the arm64 macOS daemon compile targets bun-darwin-arm64", () => {
  const { args } = daemonBuildPlan("aarch64-apple-darwin", nativeDir);
  expect(args).toContain("--target=bun-darwin-arm64");
});

test("the Windows daemon compile targets bun-windows-*, stamps executable metadata, and outputs .exe", () => {
  const { args, outfile } = daemonBuildPlan("x86_64-pc-windows-msvc", nativeDir);
  expect(args).toContain("--target=bun-windows-x64");
  expect(args).toContain("--windows-title=Deskfolk Daemon");
  expect(args).toContain("--windows-description=Deskfolk background daemon");
  expect(args).toContain("--windows-icon=apps/desktop-nsh/assets/icons/icon.ico");
  expect(args).not.toContain("--windows-hide-console");
  expect(outfile).toBe(resolve(nativeDir, "real-bot-daemon.exe"));

  const arm = daemonBuildPlan("aarch64-pc-windows-msvc", nativeDir);
  expect(arm.args).toContain("--target=bun-windows-arm64");
});

test("the ConPTY helper is built for the requested triple and copied beside the daemon", () => {
  const plan = conptyBuildPlan("x86_64-pc-windows-msvc", nativeDir);
  expect(plan.manifestPath).toBe("apps/conpty-helper/Cargo.toml");
  expect(plan.args).toEqual([
    "cargo",
    "build",
    "--release",
    "--manifest-path",
    "apps/conpty-helper/Cargo.toml",
    "--target",
    "x86_64-pc-windows-msvc",
  ]);
  // Repo-relative, not resolved against whatever cwd the script happens to run in.
  expect(plan.builtPath).toBe("apps/conpty-helper/target/x86_64-pc-windows-msvc/release/real-bot-pty.exe");
  expect(plan.destPath).toBe(resolve(nativeDir, "real-bot-pty.exe"));
});

test("the remote screen's helper is built by Cargo for the macOS triple, at the advertised minimum", () => {
  const plan = rtcBuildPlan("aarch64-apple-darwin", nativeDir, "14.0");
  expect(plan.args).toEqual([
    "cargo",
    "build",
    "--release",
    "--locked",
    "--manifest-path",
    "apps/rtc-helper/Cargo.toml",
    "--target",
    "aarch64-apple-darwin",
  ]);
  expect(plan.builtPath).toBe("apps/rtc-helper/target/aarch64-apple-darwin/release/real-bot-rtc");
  expect(plan.destPath).toBe(resolve(nativeDir, "real-bot-rtc"));
  expect(plan.env).toEqual({ MACOSX_DEPLOYMENT_TARGET: "14.0" });
});

test("on Windows the remote screen's helper is an .exe beside the daemon, with no macOS minimum", () => {
  const plan = rtcBuildPlan("x86_64-pc-windows-msvc", nativeDir);
  expect(plan.args.slice(-2)).toEqual(["--target", "x86_64-pc-windows-msvc"]);
  expect(plan.builtPath).toBe("apps/rtc-helper/target/x86_64-pc-windows-msvc/release/real-bot-rtc.exe");
  expect(plan.destPath).toBe(resolve(nativeDir, "real-bot-rtc.exe"));
  expect(plan.env).toEqual({});
});

test("the release matrix packages every macOS triple the build script knows", () => {
  const workflow = readFileSync(resolve(import.meta.dir, "../../../.github/workflows/release.yml"), "utf8");
  const macTriples = [...workflow.matchAll(/- triple: (\S+-apple-darwin)/g)].map((match) => match[1]!).sort();
  expect(macTriples).toEqual(["aarch64-apple-darwin", "x86_64-apple-darwin"]);
  for (const triple of macTriples) {
    expect(familyFor(triple)).toBe("darwin");
    expect(daemonBuildPlan(triple, nativeDir).args.some((arg) => arg.startsWith("--target=bun-darwin-"))).toBe(true);
  }
  // The daemon is compiled for the target being packaged, not for whatever the runner happens to
  // be: package.ts hands the matrix's triple to build-native.ts.
  expect(workflow).toContain("package.ts --release --target ${{ matrix.triple }}");
  const packaging = readFileSync(resolve(import.meta.dir, "package.ts"), "utf8");
  expect(packaging).toContain('"--target", triple');
});
