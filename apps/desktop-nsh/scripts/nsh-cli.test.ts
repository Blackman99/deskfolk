import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isHuacnleeCargo, keepOnlyCli, NSH_PATCHES, nshCacheKey, nshCliBuildEnv, nshCliPath, nshPatches, nshTag, nshVersion } from "./nsh-cli";

const root = resolve(import.meta.dir, "..");

/** The section's own header line (a comment may name it too). */
const PATCH_HEADER = /^\[patch\.crates-io\]$/m;

/** The `nsh-*` crates `[patch.crates-io]` takes from `vendor/` (`vendor/README.md`). */
function vendoredCrates(manifest: string): string[] {
  const patch = manifest.split(PATCH_HEADER)[1] ?? "";
  return patch.split("\n").map((line) => line.match(/^(nsh-[a-z-]+)\s*=/)?.[1]).filter((name): name is string => Boolean(name));
}

describe("the NSH the shell and the CLI come from", () => {
  test("every nsh crate is the same NSH release from crates.io, asked for exactly", () => {
    const version = nshVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const manifest = readFileSync(join(root, "Cargo.toml"), "utf8");
    const [deps = "", patch = ""] = manifest.split(PATCH_HEADER);
    const lines = deps.split("\n").filter((l) => /^nsh-[a-z-]+\s*=/.test(l.trim()));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(new RegExp(`^nsh-[a-z-]+ = (\\{ version = )?"=${version.replaceAll(".", "\\.")}"`));
      expect(line).not.toMatch(/\b(git|path|rev|branch|tag)\s*=/);
    }
    // The one way around the release: `[patch.crates-io]` at the end, each entry a copy of that same
    // release under `vendor/` with a change of ours (`vendor/README.md`).
    expect(deps).not.toMatch(/^\[patch/m);
    expect(patch).not.toMatch(/^\[/m);
    for (const name of vendoredCrates(manifest)) {
      expect(patch).toContain(`${name} = { path = "vendor/${name}" }`);
      const copy = readFileSync(join(root, "vendor", name, "Cargo.toml"), "utf8");
      expect(copy).toMatch(new RegExp(`^version = "${version.replaceAll(".", "\\.")}"$`, "m"));
    }
  });

  test("the version is read whether the crate's line is a string or a table", () => {
    const dir = mkdtempSync(join(tmpdir(), "nsh-cli-"));
    try {
      const manifest = join(dir, "Cargo.toml");
      writeFileSync(manifest, '[workspace.dependencies]\nnsh-core = "=1.2.3"\n');
      expect(nshVersion(manifest)).toBe("1.2.3");
      writeFileSync(manifest, '[workspace.dependencies]\nnsh-core = { version = "=1.2.3", default-features = false }\n');
      expect(nshVersion(manifest)).toBe("1.2.3");
      // A range would let Cargo.lock and the CLI drift apart.
      writeFileSync(manifest, '[workspace.dependencies]\nnsh-core = "1.2.3"\n');
      expect(() => nshVersion(manifest)).toThrow();
      expect(nshTag("1.2.3")).toBe("v1.2.3");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the crates' manifests ask for nsh through the workspace, never a version of their own", () => {
    for (const crate of ["host", "app/native", "app/pdf", "native/terminal", "native/pdf"]) {
      const manifest = readFileSync(join(root, crate, "Cargo.toml"), "utf8");
      for (const line of manifest.split("\n").filter((l) => /^nsh-[a-z-]+\s*[=.]/.test(l.trim()))) {
        // Features of their own are theirs to ask for (app/native: `term`); the source never is.
        expect(line.trim()).toMatch(/^nsh-[a-z-]+(\.workspace = true| = \{ workspace = true, features = \[[^\]]*\] \})$/);
      }
    }
  });

  test("Cargo.lock resolves every nsh crate to that release on crates.io, and only to it", () => {
    const version = nshVersion();
    const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
    const vendored = new Set(vendoredCrates(readFileSync(join(root, "Cargo.toml"), "utf8")));
    const resolved = new Set<string>();
    const copies: string[] = [];
    for (const block of lock.split("[[package]]")) {
      const name = block.match(/name = "(nsh-[a-z-]+)"/)?.[1];
      if (!name) continue;
      const at = `${block.match(/version = "([^"]+)"/)?.[1]} ${block.match(/source = "([^"]+)"/)?.[1] ?? "(none)"}`;
      // A vendored copy is a path crate: no source, and the same version.
      if (vendored.has(name)) copies.push(`${name} ${at}`);
      else resolved.add(at);
    }
    expect([...resolved]).toEqual([`${version} registry+https://github.com/rust-lang/crates.io-index`]);
    expect(copies.sort()).toEqual([...vendored].sort().map((name) => `${name} ${version} (none)`));
  });

  test("the CLI is looked for in the cache under the release's tag, and its patches' digest", () => {
    expect(nshTag()).toBe(`v${nshVersion()}`);
    expect(nshCacheKey()).toStartWith(nshTag());
    expect(nshCliPath("v1.2.3")).toContain(join("v1.2.3", "source", "target", "release"));
  });

  test("patches are kept for the pinned release only: a bump drops them or carries them on by hand", () => {
    const dirs = existsSync(NSH_PATCHES) ? readdirSync(NSH_PATCHES).filter((name) => !name.startsWith(".")) : [];
    expect(dirs.filter((name) => name !== nshTag())).toEqual([]);
    for (const patch of nshPatches()) {
      const text = readFileSync(patch, "utf8");
      // Each says which upstream commit it is, before the diff.
      expect(text.slice(0, text.indexOf("diff --git"))).toMatch(/longbridge\/nsh [0-9a-f]{10}/);
    }
  });

  test("a release without patches is keyed by its tag; patches add a digest that follows their text", () => {
    const dir = mkdtempSync(join(tmpdir(), "nsh-patches-"));
    try {
      expect(nshPatches("v1.2.3", dir)).toEqual([]);
      expect(nshCacheKey("v1.2.3", [])).toBe("v1.2.3");
      mkdirSync(join(dir, "v1.2.3"));
      writeFileSync(join(dir, "v1.2.3", "0002-b.patch"), "b");
      writeFileSync(join(dir, "v1.2.3", "0001-a.patch"), "a");
      writeFileSync(join(dir, "v1.2.3", "notes.md"), "not a patch");
      const patches = nshPatches("v1.2.3", dir);
      expect(patches.map((p) => p.slice(dir.length + 1))).toEqual([join("v1.2.3", "0001-a.patch"), join("v1.2.3", "0002-b.patch")]);
      const key = nshCacheKey("v1.2.3", patches);
      expect(key).toMatch(/^v1\.2\.3-p[0-9a-f]{10}$/);
      writeFileSync(join(dir, "v1.2.3", "0002-b.patch"), "b, changed");
      expect(nshCacheKey("v1.2.3", patches)).not.toBe(key);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("after the build, the checkout's target keeps the CLI alone", () => {
    const source = mkdtempSync(join(tmpdir(), "nsh-cli-"));
    try {
      const target = join(source, "target");
      for (const dir of ["release/deps", "release/build/x", "release/.fingerprint", "release/incremental", "debug"]) {
        mkdirSync(join(target, dir), { recursive: true });
      }
      for (const name of ["nsh", "nsh.exe", "nsh.pdb", "nsh.d", ".cargo-lock", "deps/libnsh_core-0123.rlib"]) {
        writeFileSync(join(target, "release", name), "x");
      }
      writeFileSync(join(target, "CACHEDIR.TAG"), "x");
      writeFileSync(join(source, "Cargo.toml"), "x");
      keepOnlyCli(source);
      expect(readdirSync(target)).toEqual(["release"]);
      expect(readdirSync(join(target, "release")).sort()).toEqual(["nsh", "nsh.exe", "nsh.pdb"]);
      expect(readdirSync(source).sort()).toEqual(["Cargo.toml", "target"]);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });

  test("detects huacnlee/cargo and omits CARGO_TARGET_DIR only for it", () => {
    expect(
      isHuacnleeCargo("cargo", () => "cargo 1.102.0 (b5c018a28 2026-12-01) (huacnlee/cargo 0.103.0-2, https://huacnlee.github.io/cargo/)\n"),
    ).toBe(true);
    expect(isHuacnleeCargo("cargo", () => "cargo 1.99.1 (5f94df478 2026-08-27)\n")).toBe(false);
    expect(isHuacnleeCargo("cargo", () => null)).toBe(false);

    const stock = nshCliBuildEnv("/tmp/nsh", { PATH: "/bin", CARGO_TARGET_DIR: "/elsewhere" }, false);
    expect(stock.CARGO_TARGET_DIR).toBe(join("/tmp/nsh", "target"));
    const fork = nshCliBuildEnv("/tmp/nsh", { PATH: "/bin", CARGO_TARGET_DIR: "/elsewhere" }, true);
    expect("CARGO_TARGET_DIR" in fork).toBe(false);
    expect(fork.PATH).toBe("/bin");
  });
});
