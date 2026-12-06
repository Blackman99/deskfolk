/**
 * The code colours' grammars and themes the desktop app carries (`app/native/assets/giallo-subset.zst`):
 * giallo's built-in dump cut to the languages people paste most, with every theme. Loaded whole, the
 * built-in dump (about 220 grammars, 60 themes) held 25 MB in the window for as long as it ran; the
 * cut one holds 11 (ADR 0107 addendum 83). A block in another language makes the app read the whole
 * dump for a while (`app/native/src/highlight.rs`), so nothing loses its colours.
 *
 *   bun apps/desktop-nsh/scripts/giallo-subset.ts          # write the dump and its list
 *   bun apps/desktop-nsh/scripts/giallo-subset.ts --check  # fail when the committed list is not what this writes
 *
 * Run it again after bumping giallo (the dump is in giallo's own format) or changing the lists. It
 * copies the giallo crate the app's workspace resolves to a temporary folder, applies
 * `scripts/giallo-subset/subset.patch` there (EUPL-1.2, as giallo), and runs `scripts/giallo-subset/main.rs`
 * against it, offline. The app itself links the unmodified giallo and reads the file with its
 * `Registry::load`. The dump's bytes differ a little from run to run (giallo keeps some of a
 * grammar's links in a hash set), so `--check` compares the list of what it holds, not the bytes.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gialloDump } from "./phone-package";

const root = resolve(import.meta.dir, "..");
export const SUBSET_DUMP = join(root, "app", "native", "assets", "giallo-subset.zst");
export const SUBSET_LIST = join(root, "app", "native", "assets", "giallo-subset.json");

/** The languages kept, by giallo's grammar names; with each, whatever it includes. `plain` is giallo's own: a theme's colours are read through it. */
export const KEEP = [
  "plain", "rust", "typescript", "tsx", "javascript", "jsx", "python", "go", "java", "kotlin", "swift", "c", "cpp", "csharp",
  "objective-c", "ruby", "php", "perl", "lua", "r", "scala", "dart", "haskell", "elixir", "erlang", "zig", "groovy",
  "shellscript", "powershell", "bat", "json", "jsonc", "json5", "jsonl", "yaml", "toml", "ini", "xml", "html", "css",
  "scss", "less", "vue", "svelte", "graphql", "sql", "markdown", "diff", "docker", "make", "cmake", "dotenv",
  "terraform", "nix", "proto", "latex", "log", "regexp",
];

/** Grammars that do not pull in the languages of their fenced blocks and heredocs: those stay plain unless kept. */
export const SOFT = ["markdown", "ruby"];

/**
 * The themes kept, by name; none named keeps every one. All of them: together they take about 1 MB of
 * the cut dump's 11, and a theme your interface chose (`code_theme`) that was left out made the app
 * read the whole dump for as long as code showed.
 */
export const THEMES: string[] = [];

function run(command: string, args: string[], cwd?: string): string {
  const out = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PATH: `${join(homedir(), ".cargo", "bin")}:${process.env.PATH ?? ""}` },
  });
  if (out.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${out.status}):\n${out.stderr}${out.stdout}`);
  return out.stdout;
}

/** Writes the cut dump and its list into `out` (a folder); returns the list. */
export function writeSubset(out: string): { giallo: string; keep: string[]; soft: string[]; themes: string[]; grammars: string[] } {
  const crate = dirname(gialloDump());
  const version = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(crate, "Cargo.toml"), "utf8"))?.[1] ?? "?";
  const work = mkdtempSync(join(tmpdir(), "giallo-subset-"));
  try {
    cpSync(crate, join(work, "giallo"), { recursive: true });
    run("patch", ["-p1", "-i", join(root, "scripts", "giallo-subset", "subset.patch")], join(work, "giallo"));
    mkdirSync(join(work, "tool", "src"), { recursive: true });
    writeFileSync(
      join(work, "tool", "Cargo.toml"),
      `[package]\nname = "giallo-subset"\nversion = "0.0.0"\nedition = "2024"\npublish = false\n\n[dependencies]\ngiallo = { path = "../giallo", features = ["dump"] }\n\n[workspace]\n`,
    );
    cpSync(join(root, "scripts", "giallo-subset", "main.rs"), join(work, "tool", "src", "main.rs"));
    mkdirSync(out, { recursive: true });
    const dump = join(out, "giallo-subset.zst");
    const names = run(
      "cargo",
      ["run", "--quiet", "--release", "--offline", "--manifest-path", join(work, "tool", "Cargo.toml"), "--", dump, KEEP.join(","), SOFT.join(","), THEMES.join(",")],
    ).trim();
    const list = { giallo: version, keep: KEEP, soft: SOFT, themes: THEMES, grammars: names.split(",") };
    writeFileSync(join(out, "giallo-subset.json"), `${JSON.stringify(list, null, 2)}\n`);
    return list;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const out = check ? mkdtempSync(join(tmpdir(), "giallo-subset-out-")) : dirname(SUBSET_DUMP);
  const list = writeSubset(out);
  if (check) {
    const same = readFileSync(join(out, "giallo-subset.json"), "utf8") === readFileSync(SUBSET_LIST, "utf8");
    rmSync(out, { recursive: true, force: true });
    if (!same) {
      console.error("app/native/assets/giallo-subset.* is not what scripts/giallo-subset.ts writes: run it and commit the result");
      process.exit(1);
    }
    console.log("giallo subset up to date");
  } else {
    console.log(`giallo ${list.giallo}: ${list.grammars.length} grammars, ${list.themes.length} themes -> ${SUBSET_DUMP}`);
  }
}
