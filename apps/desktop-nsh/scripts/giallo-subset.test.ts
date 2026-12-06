import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { KEEP, SOFT, SUBSET_LIST, THEMES } from "./giallo-subset";

test("the committed cut dump was written from these lists (run scripts/giallo-subset.ts after changing them)", () => {
  const list = JSON.parse(readFileSync(SUBSET_LIST, "utf8")) as { keep: string[]; soft: string[]; themes: string[]; grammars: string[] };
  expect(list.keep).toEqual(KEEP);
  expect(list.soft).toEqual(SOFT);
  expect(list.themes).toEqual(THEMES);
  for (const name of KEEP) expect(list.grammars).toContain(name);
});
