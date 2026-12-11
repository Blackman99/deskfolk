import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSymbolizer, parseSourceMap, resolvePosition } from "./sourcemap-symbolize";

test("parseSourceMap and resolvePosition decode VLQ segments to 1-based original locations", () => {
  // Line 1: genCol 0 -> src 0, line 1 (0-based 0), col 1 (0-based 0); genCol 10 -> src 0, line 5 (+4), col 3 (+2)
  // Line 2: genCol 4 (I=+4) -> src 1 (C=+1), origLine 1 (H=-3 -> 4-3=1, 1-based 2), origCol 0 (F=-2 -> 2-2=0, 1-based 1)
  const map = parseSourceMap(JSON.stringify({
    version: 3,
    sources: ["src/App.tsx", "src/ui/Chat.tsx"],
    mappings: "AAAA,UAIE;ICHF",
  }))!;
  expect(map).not.toBeNull();
  expect(resolvePosition(map, 1, 1)).toEqual({ source: "src/App.tsx", line: 1, column: 1 });
  expect(resolvePosition(map, 1, 12)).toEqual({ source: "src/App.tsx", line: 5, column: 3 });
  expect(resolvePosition(map, 2, 5)).toEqual({ source: "src/ui/Chat.tsx", line: 2, column: 1 });
  expect(resolvePosition(map, 99, 1)).toBeNull();
});

test("createSymbolizer annotates stack frames from mapDir and passes unrelated lines through", () => {
  const dir = mkdtempSync(join(tmpdir(), "sm-sym-"));
  try {
    writeFileSync(join(dir, "bundle.js.map"), JSON.stringify({
      version: 3,
      sources: ["src/ui/shell/Shell.tsx"],
      mappings: "AAAA;AACA",
    }));
    const sym = createSymbolizer(dir, 50);
    expect(sym.symbolizeLine("plain info line")).toBe("plain info line");
    expect(sym.symbolizeLine("    at render (bundle.js:2:1)")).toBe(
      "    at render (bundle.js:2:1 [src/ui/shell/Shell.tsx:2:1])",
    );
    expect(sym.symbolizeLine("    at missing (unknown.js:1:1)")).toBe("    at missing (unknown.js:1:1)");
    sym.clear();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
