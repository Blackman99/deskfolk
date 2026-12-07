import { describe, expect, test } from "bun:test";
import { LIVE_PAGE_NODE_CATALOG } from "./live-page-catalog.ts";
import { LIVE_PAGE_ICONS } from "./live-page-enums.ts";
import { parseLivePageText } from "./live-pages.ts";

/** Datasets the catalog's examples read. */
const DATA = {
  items: { rows: [{ id: "1", name: "甲" }] },
  weekly: { rows: [{ id: "mon", day: "周一", done: 4, failed: 1 }] },
  orders: { rows: [{ id: "o1", customer: "A", status: "已付", amount: 12.5 }] },
  todo: { rows: [{ id: "t1", title: "写文档", owner: "我", state: "完成" }] },
  tasks: { rows: [{ id: "k1", title: "画图", owner: "我", stage: "待办" }] },
  releases: { rows: [{ id: "r1", name: "v3.2", day: "2026-12-10" }] },
  org: { rows: [{ id: "a", name: "总部", parent: null }, { id: "b", name: "一组", parent: "a" }] },
};

const page = (layout: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ deskfolk_page: 1, title: "示例", data: DATA, layout, ...extra });

describe("the node catalog (ADR 0120 addendum 2)", () => {
  test("every type is listed once", () => {
    const types = LIVE_PAGE_NODE_CATALOG.map((s) => s.type);
    expect(new Set(types).size).toBe(types.length);
  });

  for (const spec of LIVE_PAGE_NODE_CATALOG) {
    test(`${spec.type}: its example passes the strict reading with no warnings`, () => {
      const layout = spec.type === "fields" ? { type: "split", list: { type: "list", id: "pick", data: "items", title: "name" }, detail: spec.example } : spec.example;
      const res = parseLivePageText(page(layout), { strictNodeTypes: true });
      if (!res.ok) throw new Error(JSON.stringify(res.problems, null, 2));
      expect(res.warnings).toEqual([]);
    });
  }

  test("all examples together make one valid page", () => {
    const children = LIVE_PAGE_NODE_CATALOG.filter((s) => s.type !== "fields" && s.type !== "split").map((s) => s.example);
    const res = parseLivePageText(page({ type: "stack", children }), { strictNodeTypes: true });
    if (!res.ok) throw new Error(JSON.stringify(res.problems, null, 2));
  });

  test("the page head: subtitle, icon, status, meta, time, refresh and actions", () => {
    const res = parseLivePageText(
      page(
        { type: "text", markdown: "x" },
        {
          subtitle: "一句话",
          icon: "gauge",
          status: { label: "进行中", tone: "warn" },
          meta: [{ label: "来源", value: "生产库" }],
          updated_at: "2026-12-07T13:27:00Z",
          refresh: "刷新这个页面",
          actions: [{ do: "copy", text: "x", label: "复制" }],
        },
      ),
      { strictNodeTypes: true },
    );
    if (!res.ok) throw new Error(JSON.stringify(res.problems));
    expect(res.warnings).toEqual([]);
    expect(res.page.icon).toBe("gauge");
    expect(res.page.status).toEqual({ label: "进行中", tone: "warn" });
    expect(res.page.meta).toEqual([{ label: "来源", value: "生产库" }]);
    expect(res.page.refresh).toBe("刷新这个页面");
    expect(res.page.actions?.length).toBe(1);
  });

  test("an unknown icon, step state, chart kind or form input falls back in the app and fails strictly", () => {
    const raw = page(
      {
        type: "stack",
        children: [
          { type: "steps", items: [{ title: "a", state: "dreaming" }] },
          { type: "chart", kind: "radar", data: "weekly", x: "day", y: "done" },
          { type: "form", id: "f", fields: [{ id: "x", label: "X", input: "hologram" }] },
        ],
      },
      { icon: "unicorn" },
    );
    const strict = parseLivePageText(raw, { strictNodeTypes: true });
    expect(strict.ok).toBe(false);
    const lenient = parseLivePageText(raw, { lenient: true });
    if (!lenient.ok || lenient.page.layout.type !== "stack") throw new Error("lenient failed");
    expect(lenient.page.icon).toBeUndefined();
    const [steps, chart, form] = lenient.page.layout.children;
    expect(steps).toEqual({ type: "steps", items: [{ title: "a" }] });
    expect(chart?.type === "chart" && chart.kind).toBe("bar");
    expect(chart?.type === "chart" && chart.y).toEqual(["done"]);
    expect(form?.type === "form" && form.fields[0]?.input).toBe("text");
  });

  test("a chart's y may be one field or several; a donut warns past the first", () => {
    const res = parseLivePageText(page({ type: "chart", kind: "donut", data: "weekly", x: "day", y: ["done", "failed"] }), { strictNodeTypes: true });
    if (!res.ok) throw new Error(JSON.stringify(res.problems));
    expect(res.warnings.map((w) => w.code)).toEqual(["donut_one_series"]);
  });

  test("forms: choices need options, ids are unique, templates name real fields", () => {
    const res = parseLivePageText(
      page({
        type: "form",
        id: "f",
        fields: [
          { id: "a", label: "A", input: "select" },
          { id: "a", label: "B", input: "text" },
        ],
        actions: [{ do: "quote_to_composer", template: "{form.a} {form.zzz}" }],
      }),
      { strictNodeTypes: true },
    );
    expect(res.ok).toBe(false);
    const codes = new Set([...res.problems, ...res.warnings].map((p) => p.code));
    expect(codes.has("missing_options")).toBe(true);
    expect(codes.has("duplicate_field_id")).toBe(true);
    expect(codes.has("unknown_form_field")).toBe(true);
  });

  test("paths stay inside the page's folder; datasets must be declared; ids are unique across blocks", () => {
    const res = parseLivePageText(
      page({
        type: "stack",
        children: [
          { type: "image", path: "../secret.png" },
          { type: "chart", kind: "line", data: "nope", x: "a", y: "b" },
          { type: "board", id: "dup", data: "tasks", column: "stage", title: "title" },
          { type: "tree", id: "dup", data: "org", parent: "parent", title: "name" },
        ],
      }),
      { strictNodeTypes: true },
    );
    expect(res.ok).toBe(false);
    const codes = new Set(res.problems.map((p) => p.code));
    for (const code of ["invalid_path", "unknown_dataset", "duplicate_node_id"]) expect(codes.has(code)).toBe(true);
  });

  test("filters take a control; columns take a unit and a hint; sections a hint", () => {
    const res = parseLivePageText(
      page({
        type: "section",
        title: "S",
        hint: "说明",
        children: [
          {
            type: "table",
            id: "t",
            data: "orders",
            filters: [{ field: "status", label: "状态", as: "segmented" }],
            columns: [{ field: "amount", title: "金额", as: "currency", unit: "¥", hint: "含税" }],
          },
        ],
      }),
      { strictNodeTypes: true },
    );
    if (!res.ok) throw new Error(JSON.stringify(res.problems));
    expect(res.warnings).toEqual([]);
  });

  test("every icon the protocol offers is a plain name", () => {
    for (const icon of LIVE_PAGE_ICONS) expect(icon).toMatch(/^[a-z]+$/);
  });
});
