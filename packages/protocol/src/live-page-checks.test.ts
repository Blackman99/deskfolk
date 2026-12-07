import { describe, expect, test } from "bun:test";
import { checkLivePage, exampleForProblem } from "./live-page-checks.ts";
import type { LivePageFile, LivePageRow } from "./live-pages.ts";

const rows: LivePageRow[] = [
  { name: "a", status: "open", n: 1 },
  { name: "b", status: "done", n: 2 },
];

function page(layout: unknown, extra: Record<string, unknown> = {}): LivePageFile {
  return { deskfolk_page: 1, title: "t", layout, ...extra } as unknown as LivePageFile;
}
const data = { items: rows };
const codes = (ps: { code: string }[]) => ps.map((p) => p.code);

describe("checkLivePage: unknown_field", () => {
  test("table columns, filters, sort, group_by, search with pointers", () => {
    const p = page({
      type: "stack",
      children: [
        { type: "text", markdown: "x" },
        {
          type: "table",
          id: "t",
          data: "items",
          columns: [{ field: "name", title: "N" }, { field: "nope", title: "X" }],
          filters: [{ field: "bad1", label: "F" }],
          sort: { field: "bad2", dir: "asc" },
          group_by: "bad3",
          search: ["name", "bad4"],
        },
      ],
    });
    const out = checkLivePage(p, data);
    expect(out.map((o) => o.at)).toEqual([
      "/layout/children/1/search/1",
      "/layout/children/1/filters/0/field",
      "/layout/children/1/sort/field",
      "/layout/children/1/group_by",
      "/layout/children/1/columns/1/field",
    ].sort((a, b) => out.map((o) => o.at).indexOf(a) - out.map((o) => o.at).indexOf(b)));
    expect(out.every((o) => o.code === "unknown_field")).toBe(true);
    expect(out.find((o) => o.at.endsWith("columns/1/field"))!.message).toContain("name, status, n");
  });

  test("lists at most 8 known fields", () => {
    const wide = [Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, i]))];
    const out = checkLivePage(page({ type: "list", id: "l", data: "w", title: "zz" }), { w: wide });
    expect(out).toHaveLength(1);
    expect(out[0]!.message).toContain("f7");
    expect(out[0]!.message).not.toContain("f8,");
    expect(out[0]!.message).toContain("12 in all");
  });

  test("list, board, calendar, tree fields", () => {
    const out = checkLivePage(
      page({
        type: "stack",
        children: [
          { type: "list", id: "l", data: "items", title: "x1", subtitle: "x2", badges: [{ field: "x3" }] },
          { type: "board", id: "b", data: "items", column: "x4", title: "name" },
          { type: "calendar", id: "c", data: "items", date: "x5", title: "name" },
          { type: "tree", id: "t", data: "items", parent: "x6", title: "name" },
        ],
      }),
      data,
    );
    expect(out.map((o) => o.at)).toEqual([
      "/layout/children/0/title",
      "/layout/children/0/subtitle",
      "/layout/children/0/badges/0/field",
      "/layout/children/1/column",
      "/layout/children/2/date",
      "/layout/children/3/parent",
    ]);
  });

  test("chart x and y", () => {
    const out = checkLivePage(page({ type: "chart", kind: "bar", data: "items", x: "name", y: ["n", "q"] }), data);
    expect(out.map((o) => o.at)).toEqual(["/layout/y/1"].map((s) => s.replace("/layout/y", "/layout/y")));
    expect(checkLivePage(page({ type: "chart", kind: "bar", data: "items", x: "zz", y: ["n"] }), data)[0]!.at).toBe("/layout/x");
  });

  test("tabs and accordion pointers", () => {
    const tbl = { type: "list", id: "l", data: "items", title: "bad" };
    const out = checkLivePage(
      page({ type: "tabs", tabs: [{ title: "a", child: { type: "accordion", items: [{ title: "i", child: tbl }] } }] }),
      data,
    );
    expect(out[0]!.at).toBe("/layout/tabs/0/child/items/0/child/title");
  });

  test("split detail fields and actions check against the list's dataset", () => {
    const out = checkLivePage(
      page({
        type: "split",
        list: { type: "list", id: "l", data: "items", title: "name" },
        detail: {
          type: "stack",
          children: [
            { type: "fields", items: [{ label: "N", field: "name" }, { label: "Q", field: "q" }] },
            { type: "actions", actions: [{ do: "quote_to_composer", template: "{name} {missing} {form.x}" }, { do: "copy", field: "zip" }] },
          ],
        },
      }),
      data,
    );
    expect(out.map((o) => o.at)).toEqual([
      "/layout/detail/children/0/items/1/field",
      "/layout/detail/children/1/actions/0/template",
      "/layout/detail/children/1/actions/1/field",
    ]);
    expect(out[1]!.message).toContain("missing");
  });

  test("actions on a linked node: template fields and field", () => {
    const out = checkLivePage(
      page({
        type: "table",
        id: "t",
        data: "items",
        columns: [{ field: "name", title: "N" }],
        actions: [{ do: "open_file", field: "path" }, { do: "quote_to_composer", template: "ok {name} {ghost}" }, { do: "open_url", url: "https://x/{status}" }],
      }),
      data,
    );
    expect(out.map((o) => o.at)).toEqual(["/layout/actions/0/field", "/layout/actions/1/template"]);
  });

  test("form.* names are skipped, actions outside any dataset are not field-checked", () => {
    const out = checkLivePage(
      page(
        { type: "form", id: "f", fields: [{ id: "a", label: "A", input: "text" }], actions: [{ do: "copy", text: "{form.a} {other}" }] },
        { actions: [{ do: "quote_to_composer", template: "go {x}" }] },
      ),
      data,
    );
    expect(out).toEqual([]);
  });

  test("null, empty and missing datasets skip field checks", () => {
    const node = { type: "list", id: "l", data: "items", title: "zz" };
    expect(checkLivePage(page(node), { items: null })).toEqual([]);
    expect(checkLivePage(page(node), { items: [] })).toEqual([]);
    expect(checkLivePage(page(node), {})).toEqual([]);
  });

  test("known fields come from the first 200 rows only", () => {
    const many: LivePageRow[] = Array.from({ length: 200 }, () => ({ a: 1 }));
    many.push({ a: 1, late: 2 });
    const out = checkLivePage(page({ type: "list", id: "l", data: "m", title: "late" }), { m: many });
    expect(codes(out)).toEqual(["unknown_field"]);
    const ok = checkLivePage(page({ type: "list", id: "l", data: "m", title: "a" }), { m: [{ a: 1 }, { a: 2, b: 3 }] });
    expect(ok).toEqual([]);
    const union = checkLivePage(page({ type: "list", id: "l", data: "m", title: "b" }), { m: [{ a: 1 }, { a: 2, b: 3 }] });
    expect(union).toEqual([]);
  });
});

describe("checkLivePage: unknown_tone_value", () => {
  test("column tones and badge tones", () => {
    const out = checkLivePage(
      page({
        type: "stack",
        children: [
          { type: "table", id: "t", data: "items", columns: [{ field: "status", title: "S", as: "badge", tones: { 已付: "ok", 待付: "warn" } }] },
          { type: "table", id: "t2", data: "items", columns: [{ field: "status", title: "S", as: "badge", tones: { open: "ok" } }] },
          { type: "list", id: "l", data: "items", title: "name", badges: [{ field: "status", tones: { x: "ok" } }] },
        ],
      }),
      data,
    );
    expect(out.map((o) => [o.code, o.at])).toEqual([
      ["unknown_tone_value", "/layout/children/0/columns/0/tones"],
      ["unknown_tone_value", "/layout/children/2/badges/0/tones"],
    ]);
    expect(out[0]!.message).toContain("open, done");
  });

  test("skipped when rows unknown or the field is unknown", () => {
    const col = { type: "table", id: "t", data: "items", columns: [{ field: "status", title: "S", tones: { z: "ok" } }] };
    expect(checkLivePage(page(col), { items: null })).toEqual([]);
    const bad = { type: "table", id: "t", data: "items", columns: [{ field: "nope", title: "S", tones: { z: "ok" } }] };
    expect(codes(checkLivePage(page(bad), data))).toEqual(["unknown_field"]);
  });

  test("lists at most 5 values", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ s: `v${i}` }));
    const out = checkLivePage(page({ type: "table", id: "t", data: "m", columns: [{ field: "s", title: "S", tones: { z: "ok" } }] }), { m: many });
    expect(out[0]!.message).toContain("v4");
    expect(out[0]!.message).not.toContain("v5");
  });
});

describe("checkLivePage: double_braces", () => {
  test("flags {{x}} and still checks the field", () => {
    const out = checkLivePage(
      page({ type: "actions", actions: [{ do: "copy", text: "{{a}}" }] }, { actions: [{ do: "quote_to_composer", template: "{{x}} and {y}" }] }),
      data,
    );
    expect(out.map((o) => [o.code, o.at])).toEqual([
      ["double_braces", "/actions/0/template"],
      ["double_braces", "/layout/actions/0/text"],
    ]);
  });

  test("in a split detail both double_braces and unknown_field", () => {
    const out = checkLivePage(
      page({
        type: "split",
        list: { type: "list", id: "l", data: "items", title: "name" },
        detail: { type: "actions", actions: [{ do: "quote_to_composer", template: "{{nope}}" }] },
      }),
      data,
    );
    expect(codes(out).sort()).toEqual(["double_braces", "unknown_field"]);
  });
});

describe("checkLivePage: design hints", () => {
  const cols = (n: number, low = false) =>
    Array.from({ length: n }, (_, i) => ({ field: "name", title: `c${i}`, ...(low && i === n - 1 ? { priority: "low" } : {}) }));

  test("wide table without low-priority columns", () => {
    const out = checkLivePage(page({ type: "table", id: "t", data: "items", columns: cols(10) }), data);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ code: "design_hint", at: "/layout/columns" });
    expect(out[0]!.message).toContain("10 columns");
    expect(checkLivePage(page({ type: "table", id: "t", data: "items", columns: cols(10, true) }), data)).toEqual([]);
    expect(checkLivePage(page({ type: "table", id: "t", data: "items", columns: cols(8) }), data)).toEqual([]);
  });

  test("long metric value, also in metrics items", () => {
    const out = checkLivePage(
      page({
        type: "stack",
        children: [
          { type: "metric", label: "A", value: "this is far too long" },
          { type: "metric", label: "A", value: "short" },
          { type: "metrics", items: [{ label: "B", value: 1 }, { label: "C", value: "0123456789abc" }] },
        ],
      }),
      {},
    );
    expect(out.map((o) => o.at)).toEqual(["/layout/children/0/value", "/layout/children/2/items/1/value"]);
  });

  test("row with 5+ metrics", () => {
    const m = (i: number) => ({ type: "metric", label: `m${i}`, value: i });
    expect(codes(checkLivePage(page({ type: "row", children: [1, 2, 3, 4, 5].map(m) }), {}))).toEqual(["design_hint"]);
    expect(checkLivePage(page({ type: "row", children: [1, 2, 3, 4].map(m) }), {})).toEqual([]);
  });

  test("long text block", () => {
    const out = checkLivePage(page({ type: "text", markdown: "x".repeat(3001) }), {});
    expect(out[0]).toMatchObject({ code: "design_hint", at: "/layout/markdown" });
    expect(checkLivePage(page({ type: "text", markdown: "x".repeat(3000) }), {})).toEqual([]);
  });

  test("chart categories and donut slices", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ k: `c${i}`, v: i }));
    const bar = checkLivePage(page({ type: "chart", kind: "bar", data: "m", x: "k", y: ["v"] }), { m: many(61) });
    expect(bar).toHaveLength(1);
    expect(bar[0]!.message).toContain("61");
    expect(checkLivePage(page({ type: "chart", kind: "bar", data: "m", x: "k", y: ["v"] }), { m: many(60) })).toEqual([]);
    const donut = checkLivePage(page({ type: "chart", kind: "donut", data: "m", x: "k", y: ["v"] }), { m: many(9) });
    expect(donut).toHaveLength(1);
    expect(donut[0]!.message).toContain("donut");
    expect(checkLivePage(page({ type: "chart", kind: "donut", data: "m", x: "k", y: ["v"] }), { m: many(8) })).toEqual([]);
    expect(checkLivePage(page({ type: "chart", kind: "donut", data: "m", x: "k", y: ["v"] }), { m: null })).toEqual([]);
  });
});

describe("exampleForProblem", () => {
  const raw = {
    deskfolk_page: 1,
    layout: { type: "stack", children: [{ type: "text", markdown: "x" }, { type: "table", id: "t", data: "d", columns: [{ field: "a" }] }] },
  };

  test("the deepest catalogued node on the path", () => {
    expect(exampleForProblem(raw, "/layout/children/1/columns/0/title")?.type).toBe("table");
    expect(exampleForProblem(raw, "/layout/children/0/markdown")?.type).toBe("text");
    expect(exampleForProblem(raw, "/layout/children/5")?.type).toBe("stack");
    expect(exampleForProblem(raw, "/layout")?.type).toBe("stack");
  });

  test("returns a copy of the catalog example", () => {
    const a = exampleForProblem(raw, "/layout/children/0")!;
    a.example.markdown = "changed";
    expect((exampleForProblem(raw, "/layout/children/0")!.example as { markdown: string }).markdown).not.toBe("changed");
  });

  test("null when there is no node on the path", () => {
    expect(exampleForProblem(raw, "/title")).toBeNull();
    expect(exampleForProblem(raw, "")).toBeNull();
    expect(exampleForProblem({ layout: { type: "bogus" } }, "/layout")).toBeNull();
    expect(exampleForProblem("nope", "/layout")).toBeNull();
  });

  test("unescapes ~0 and ~1", () => {
    expect(exampleForProblem({ a: { "b/c": { type: "divider" } } }, "/a/b~1c")?.type).toBe("divider");
  });
});
