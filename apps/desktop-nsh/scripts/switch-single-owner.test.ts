/**
 * Every switch in the app goes through `src/ui/Switch.tsx` so motion, thumb shadow, focus ring,
 * reduced-motion handling and accessibility stay in one place. Importing `Switch` directly from
 * `nsh/base` anywhere else under `app/src` would fork its look and behaviour.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const app = resolve(import.meta.dir, "../app");
const ALLOWED = "src/ui/Switch.tsx";

const appPath = (file: string) => relative(app, file).split(sep).join("/");

function sources(): string[] {
  const out = [join(app, "App.tsx"), join(app, "Hosted.tsx")];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === ".nsh" || name === "node_modules") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if ((path.endsWith(".tsx") || path.endsWith(".ts")) && !path.endsWith(".test.tsx") && !path.endsWith(".test.ts")) {
        out.push(path);
      }
    }
  };
  walk(join(app, "src"));
  return out;
}

function directBaseSwitchImporters(): string[] {
  const found: string[] = [];
  for (const file of sources()) {
    const rel = appPath(file);
    if (rel === ALLOWED) continue;
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== "nsh/base") continue;
      const bindings = st.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      if (bindings.elements.some((el) => (el.propertyName ?? el.name).text === "Switch")) {
        found.push(rel);
      }
    }
  }
  return found;
}

test("only src/ui/Switch.tsx imports Switch from nsh/base", () => {
  expect(directBaseSwitchImporters()).toEqual([]);
});
