/**
 * `<Input selectedRange={…}>` is a controlled selection prop: binding it without mirroring user
 * movement through `onSelectionChange` snaps the caret back on every reactive update (e.g.
 * `MessageEditor` once passed `selectedRange={{ start: props.value.length }}`, which pulled the
 * caret to the end on every keystroke). One-shot placement on open belongs in `ref` via
 * `node.setSelection(…)`.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const app = resolve(import.meta.dir, "../app");

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === ".nsh" || name === "node_modules" || name === "target") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith(".tsx")) out.push(path);
    }
  };
  walk(app);
  return out;
}

test("no Input binds selectedRange without onSelectionChange", () => {
  const bad: string[] = [];
  for (const path of sources()) {
    const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === "Input") {
        const names = node.attributes.properties.filter(ts.isJsxAttribute).map((a) => a.name.getText(sf));
        if (names.includes("selectedRange") && !names.includes("onSelectionChange")) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          bad.push(`${relative(app, path)}:${line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  expect(bad).toEqual([]);
});
