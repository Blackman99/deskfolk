/**
 * The `nsh` command line the scripts build and test with: the one built from the NSH release the
 * shell's crates ask for (`version = "=X.Y.Z"` of `nsh-core` in `apps/desktop-nsh/Cargo.toml`,
 * from crates.io). The bundle format and the engine must match, and the CLI writes the glue the
 * app's Rust crate is built with, so the CLI and the crates come from one release.
 *
 * It lives in a cache shared by every checkout (`~/.cache/deskfolk-nsh/<key>`, or
 * `DESKFOLK_NSH_CACHE`): a shallow clone of the release's tag (`v<version>` of NSH's repository)
 * and `cargo build --release --locked -p nsh-cli` in it, as NSH's own `install.sh --source` does,
 * but never linked into `~/.local/bin`, which other checkouts and other NSH versions use.
 * `NSH=<path>` still overrides it.
 *
 * Upstream fixes to the CLI that the release lacks are applied to that checkout before the build:
 * the patches in `scripts/nsh-patches/<tag>/`, in name order (each says which upstream commit it
 * is and why). The crates stay the release's; only the CLI changes. The cache's key is the tag,
 * plus a digest of the patches when there are any (`v0.8.0-p0123456789`), so a changed patch is
 * a new build, here and in CI.
 *
 * Once built, `source/target` keeps the CLI alone (see `keepOnlyCli`), and each use stamps
 * `<key>/last-used`, by which `trim-target.ts` removes the builds nothing has run for a while.
 *
 *   bun apps/desktop-nsh/scripts/nsh-cli.ts           builds it if missing, prints its path
 *   bun apps/desktop-nsh/scripts/nsh-cli.ts --check   prints its path, fails if it is not built
 *   bun apps/desktop-nsh/scripts/nsh-cli.ts --key     prints the cache's key (CI's, too)
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const REPOSITORY = "https://github.com/longbridge/nsh.git";
/** Upstream fixes to the CLI, one directory per release tag (`nshPatches`). */
export const NSH_PATCHES = join(root, "scripts", "nsh-patches");

/** The NSH release `Cargo.toml` asks for (`nsh-core = "=X.Y.Z"`, or `{ version = "=X.Y.Z", … }`). */
export function nshVersion(manifest = join(root, "Cargo.toml")): string {
  const text = readFileSync(manifest, "utf8");
  const line = text.split("\n").find((l) => /^nsh-core\s*=/.test(l.trim()));
  const version = line?.match(/=\s*(?:\{[^}]*version\s*=\s*)?"=(\d+\.\d+\.\d+)"/)?.[1];
  if (!version) throw new Error(`${manifest}: nsh-core asks for no exact release ("=X.Y.Z")`);
  return version;
}

/** The tag of NSH's repository that release was published from. */
export function nshTag(version = nshVersion()): string {
  return `v${version}`;
}

/** The patches applied to `tag`'s checkout before its CLI is built, in order. */
export function nshPatches(tag = nshTag(), dir = NSH_PATCHES): string[] {
  const own = join(dir, tag);
  if (!existsSync(own)) return [];
  return readdirSync(own)
    .filter((name) => name.endsWith(".patch"))
    .sort()
    .map((name) => join(own, name));
}

/** The cache's key for `tag`'s CLI: the tag, and a digest of its patches when there are any. */
export function nshCacheKey(tag = nshTag(), patches = nshPatches(tag)): string {
  if (patches.length === 0) return tag;
  const digest = createHash("sha256");
  for (const patch of patches) digest.update(`${basename(patch)}\0`).update(readFileSync(patch)).update("\0");
  return `${tag}-p${digest.digest("hex").slice(0, 10)}`;
}

/** The cache every NSH release's CLI is built in, one directory per key. */
export function nshCacheRoot(): string {
  return process.env.DESKFOLK_NSH_CACHE ?? join(homedir(), ".cache", "deskfolk-nsh");
}

function cacheDir(key: string): string {
  return join(nshCacheRoot(), key);
}

/** Where the CLI for `key` is once built. */
export function nshCliPath(key = nshCacheKey()): string {
  return join(cacheDir(key), "source", "target", "release", process.platform === "win32" ? "nsh.exe" : "nsh");
}

/** Stamps `key`'s CLI as used now; `trim-target.ts` keeps the builds used lately. */
function markUsed(key: string): void {
  try {
    writeFileSync(join(cacheDir(key), "last-used"), "");
  } catch {
    // A read-only cache still runs.
  }
}

/**
 * Removes all of `source/target` but the CLI and its symbols: the rest (about 2 GB a commit) is
 * what cargo compiled to link it, and nothing reads it afterwards. The desktop app's hosts and web
 * runtime build in the app's own workspace (`app/target`), not here; a command that does build in
 * this checkout has cargo compile what it needs again. CI saves this directory as its cache, too.
 */
export function keepOnlyCli(source: string): void {
  const target = join(source, "target");
  const release = join(target, "release");
  for (const entry of readdirSync(target)) {
    if (entry !== "release") rmSync(join(target, entry), { recursive: true, force: true });
  }
  for (const entry of readdirSync(release)) {
    if (!/^nsh(\.exe|\.pdb)?$/.test(entry)) rmSync(join(release, entry), { recursive: true, force: true });
  }
}

/**
 * `CARGO` when set, else rustup's `~/.cargo/bin/cargo` (this Mac's shells do not have it on PATH),
 * else whichever `cargo` is on PATH (a CI runner whose toolchain lives elsewhere).
 */
export function cargoPath(env: Record<string, string | undefined> = process.env, home = homedir()): string {
  if (env.CARGO) return env.CARGO;
  const rustup = join(home, ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
  return existsSync(rustup) ? rustup : "cargo";
}

function cargoVersion(bin: string): string | null {
  const result = spawnSync(bin, ["--version"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

/** Whether `cargo` is the `huacnlee/cargo` fork (shared targets in `~/.cargo/targets`, ignores `CARGO_TARGET_DIR`). */
export function isHuacnleeCargo(
  cargo = cargoPath(),
  versionOf: (bin: string) => string | null = cargoVersion,
): boolean {
  return /\bhuacnlee\/cargo\b/.test(versionOf(cargo) ?? "");
}

/**
 * Env for building `nsh-cli` in `source`: stock Cargo needs `CARGO_TARGET_DIR` pinned to
 * `source/target` so the binary lands where `nshCliPath` looks; `huacnlee/cargo` always writes
 * binaries to `./target` and warns if `CARGO_TARGET_DIR` is set, so strip it there.
 */
export function nshCliBuildEnv(
  source: string,
  base: Record<string, string | undefined> = process.env,
  huacnlee = isHuacnleeCargo(),
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  if (huacnlee) delete env.CARGO_TARGET_DIR;
  else env.CARGO_TARGET_DIR = join(source, "target");
  return env;
}

function run(command: string, args: string[], cwd?: string): void {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status ?? result.signal})`);
}

/** Clones `tag` (shallow), applies its patches and builds its CLI, unless it is there already. */
export function buildNshCli(tag = nshTag()): string {
  const patches = nshPatches(tag);
  const key = nshCacheKey(tag, patches);
  const bin = nshCliPath(key);
  if (existsSync(bin)) {
    markUsed(key);
    return bin;
  }
  const dir = cacheDir(key);
  const source = join(dir, "source");
  if (!existsSync(join(source, ".git"))) {
    // Fetched and patched in a scratch directory and moved into place, so a stopped clone or a
    // patch that failed is never taken for a checkout.
    const scratch = join(dir, "source.partial");
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    run("git", ["init", "--quiet"], scratch);
    run("git", ["remote", "add", "origin", REPOSITORY], scratch);
    run("git", ["fetch", "--quiet", "--depth", "1", "origin", `refs/tags/${tag}`], scratch);
    run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"], scratch);
    for (const patch of patches) run("git", ["apply", patch], scratch);
    renameSync(scratch, source);
  }
  const patched = patches.length ? ` with ${patches.length} upstream fix${patches.length === 1 ? "" : "es"} (scripts/nsh-patches/${tag})` : "";
  console.log(`nsh: building the CLI of NSH ${tag}${patched} in ${source} (once per NSH release; several minutes)`);
  const cargo = cargoPath();
  const result = spawnSync(cargo, ["build", "--release", "--locked", "-p", "nsh-cli"], {
    cwd: source,
    stdio: "inherit",
    env: nshCliBuildEnv(source, process.env, isHuacnleeCargo(cargo)),
  });
  if (result.status !== 0) throw new Error(`building nsh-cli at ${tag} with ${cargo} failed: ${result.error?.message ?? `exit ${result.status ?? result.signal}`}`);
  if (!existsSync(bin)) throw new Error(`no CLI at ${bin} after the build`);
  keepOnlyCli(source);
  markUsed(key);
  return bin;
}

/**
 * The CLI to run: `NSH` when set, else the pinned release's, built first when `build` is set and
 * it is missing.
 */
export function nshCli(options: { build?: boolean } = {}): string {
  if (process.env.NSH) return process.env.NSH;
  const key = nshCacheKey();
  const bin = nshCliPath(key);
  if (existsSync(bin)) {
    markUsed(key);
    return bin;
  }
  if (options.build) return buildNshCli();
  throw new Error(`no nsh CLI for NSH ${key}: run \`bun apps/desktop-nsh/scripts/nsh-cli.ts\` (or set NSH)`);
}

/** The directory the CLI is in, for a PATH entry. */
export function nshCliDir(options: { build?: boolean } = {}): string {
  return dirname(nshCli(options));
}

if (import.meta.main) {
  if (process.argv.includes("--key")) console.log(nshCacheKey());
  else console.log(process.argv.includes("--check") ? nshCli() : buildNshCli());
}
