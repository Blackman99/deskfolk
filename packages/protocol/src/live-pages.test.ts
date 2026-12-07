import { describe, expect, test } from "bun:test";
import {
  LIVE_PAGE_LIMITS,
  interpolateLivePageTemplate,
  isLivePageFilename,
  isLivePageHtmlFilename,
  isSafeLivePageUrl,
  isSupportedLivePageFilename,
  livePageTemplateFields,
  parseLivePageDatasetText,
  parseLivePageText,
  resolveLivePageRelativePath,
} from "./live-pages.ts";

describe("live-pages helpers", () => {
  test("recognizes *.page.json filenames", () => {
    expect(isLivePageFilename("release-audit.page.json")).toBe(true);
    expect(isLivePageFilename("reports/staging.PAGE.JSON")).toBe(true);
    expect(isLivePageFilename(".page.json")).toBe(false);
    expect(isLivePageFilename("data.json")).toBe(false);
    expect(isLivePageFilename("page.json")).toBe(false);
  });

  test("recognizes *.html live page filenames strictly (not .htm)", () => {
    expect(isLivePageHtmlFilename("calc.html")).toBe(true);
    expect(isLivePageHtmlFilename("reports/Interactive.HTML")).toBe(true);
    expect(isLivePageHtmlFilename(".html")).toBe(false);
    expect(isLivePageHtmlFilename("calc.htm")).toBe(false);
    expect(isLivePageHtmlFilename("calc.page.json")).toBe(false);
    expect(isSupportedLivePageFilename("calc.html")).toBe(false);
    expect(isSupportedLivePageFilename("calc.html", { allowHtml: true })).toBe(true);
    expect(isSupportedLivePageFilename("calc.htm", { allowHtml: true })).toBe(false);
    expect(isSupportedLivePageFilename("audit.page.json", { allowHtml: false })).toBe(true);
    expect(LIVE_PAGE_LIMITS.maxHtmlBytes).toBe(1024 * 1024);
  });

  test("resolves relative paths within the page directory and blocks traversal", () => {
    expect(resolveLivePageRelativePath("reports/audit.page.json", "rows.jsonl")).toBe("reports/rows.jsonl");
    expect(resolveLivePageRelativePath("reports/audit.page.json", "./sub/rows.json")).toBe("reports/sub/rows.json");
    expect(resolveLivePageRelativePath("reports/audit.page.json", "sub/../rows.json")).toBe("reports/rows.json");
    expect(resolveLivePageRelativePath("/Users/a/proj/audit.page.json", "data/items.json")).toBe("/Users/a/proj/data/items.json");
    expect(resolveLivePageRelativePath("audit.page.json", "items.json")).toBe("items.json");

    expect(resolveLivePageRelativePath("reports/audit.page.json", "../secret.json")).toBeNull();
    expect(resolveLivePageRelativePath("reports/audit.page.json", "/etc/passwd")).toBeNull();
    expect(resolveLivePageRelativePath("reports/audit.page.json", "C:\\Windows\\win.ini")).toBeNull();
    expect(resolveLivePageRelativePath("reports/audit.page.json", "https://example.com/a.json")).toBeNull();
    expect(resolveLivePageRelativePath("reports/audit.page.json", "")).toBeNull();
  });

  test("allows only http and https URLs", () => {
    expect(isSafeLivePageUrl("https://github.com/org/repo/pull/42")).toBe(true);
    expect(isSafeLivePageUrl("http://localhost:3000")).toBe(true);
    expect(isSafeLivePageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeLivePageUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeLivePageUrl("data:text/html,hi")).toBe(false);
  });

  test("interpolates row fields into quote templates safely", () => {
    expect(
      interpolateLivePageTemplate("请检查 #{pr} {title}（风险：{risk}）", {
        id: "f1",
        pr: 128,
        title: "支付重构",
        risk: "high",
      }),
    ).toBe("请检查 #128 支付重构（风险：high）");
    expect(interpolateLivePageTemplate("保留未知 {missing}", { id: "1" })).toBe("保留未知 {missing}");
  });

  test("fills {{field}} the same as {field}, both braces gone (ADR 0120 addendum 2)", () => {
    const row = { id: "1", repo: "deskfolk", file: "src/a.ts" };
    expect(interpolateLivePageTemplate("看一下 {{repo}} 的 {{ file }}", row)).toBe("看一下 deskfolk 的 src/a.ts");
    expect(interpolateLivePageTemplate("{repo}/{{file}}", row)).toBe("deskfolk/src/a.ts");
    expect(interpolateLivePageTemplate("未知 {{missing}}", row)).toBe("未知 {{missing}}");
    expect(livePageTemplateFields("{{repo}} {file} {repo}")).toEqual(["repo", "file"]);
  });
});

describe("parseLivePageText", () => {
  test("validates a realistic staging-vs-prod feature audit live page", () => {
    const doc = {
      deskfolk_page: 1,
      title: "测试环境未上生产功能点",
      note: "对比 tag v1.8.0..staging，2026-12-06 生成",
      data: {
        features: {
          rows: [
            { id: "f1", title: "新结算流程", module: "billing", risk: "high", pr: "https://github.com/o/r/pull/101", age_days: 9 },
            { id: "f2", title: "深色模式优化", module: "ui", risk: "low", pr: "https://github.com/o/r/pull/104", age_days: 2 },
          ],
        },
        commits: { file: "./commits.jsonl", key: "sha" },
      },
      layout: {
        type: "stack",
        children: [
          {
            type: "grid",
            columns: 3,
            children: [
              { type: "metric", label: "未上线功能", value: 2, tone: "accent" },
              { type: "metric", label: "高风险", value: 1, tone: "danger" },
              { type: "metric", label: "最长等待", value: "9 天", tone: "warn" },
            ],
          },
          {
            type: "split",
            list: {
              type: "table",
              id: "feature-table",
              data: "features",
              search: ["title", "module"],
              filters: [
                { field: "module", label: "模块", multi: true },
                { field: "risk", label: "风险" },
              ],
              sort: { field: "age_days", dir: "desc" },
              group_by: "module",
              select: "many",
              columns: [
                { field: "title", title: "功能点", sortable: true },
                { field: "module", title: "模块", as: "badge" },
                { field: "risk", title: "风险", as: "badge", tones: { high: "danger", low: "ok" } },
                { field: "age_days", title: "已等天数", as: "number", sortable: true },
              ],
              actions: [{ do: "quote_to_composer", label: "追问选中项", template: "- {title} ({module}, 风险:{risk})" }],
            },
            detail: {
              type: "stack",
              children: [
                {
                  type: "fields",
                  items: [
                    { label: "功能点", field: "title" },
                    { label: "模块", field: "module", as: "badge" },
                    { label: "PR 链接", field: "pr", as: "url" },
                  ],
                },
                {
                  type: "actions",
                  actions: [{ do: "open_url", field: "pr", label: "打开 PR" }],
                },
              ],
            },
          },
        ],
      },
    };

    const res = parseLivePageText(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.page.title).toBe("测试环境未上生产功能点");
    expect(res.stats.datasets).toBe(2);
    expect(res.stats.inlineRows).toBe(2);
    expect(res.stats.externalFiles).toEqual(["./commits.jsonl"]);
    expect(res.warnings).toEqual([]);
  });

  test("reports unsupported version clearly", () => {
    const res = parseLivePageText(JSON.stringify({ deskfolk_page: 2, title: "Future", layout: { type: "text", markdown: "hi" } }));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.unsupportedVersion).toBe(2);
    expect(res.problems[0]?.code).toBe("unsupported_version");
  });

  test("degrades unknown node types in lenient mode and rejects in strict mode", () => {
    const raw = JSON.stringify({
      deskfolk_page: 1,
      title: "Mixed",
      extraTop: 123,
      layout: {
        type: "stack",
        children: [
          { type: "text", markdown: "hello" },
          { type: "future_chart", x: 1 },
        ],
      },
    });
    const lenient = parseLivePageText(raw);
    expect(lenient.ok).toBe(true);
    if (lenient.ok) {
      expect(lenient.warnings.some((w) => w.code === "unknown_field")).toBe(true);
      expect(lenient.warnings.some((w) => w.code === "unknown_node_type")).toBe(true);
      expect(lenient.page.layout.type).toBe("stack");
      if (lenient.page.layout.type === "stack") {
        expect(lenient.page.layout.children[1]).toEqual({ type: "unknown", rawType: "future_chart" });
      }
    }

    const strict = parseLivePageText(raw, { strictNodeTypes: true });
    expect(strict.ok).toBe(false);
    if (!strict.ok) {
      expect(strict.problems.some((p) => p.code === "unknown_node_type")).toBe(true);
    }
  });

  test("rejects duplicate keys, unknown dataset refs, fields outside detail, traversal paths, and depth/node limits", () => {
    const bad = parseLivePageText(
      JSON.stringify({
        deskfolk_page: 1,
        title: "Bad",
        data: {
          a: { rows: [{ id: "1", v: "a" }, { id: "1", v: "b" }] },
          b: { file: "../outside.json" },
        },
        layout: {
          type: "stack",
          children: [
            { type: "fields", items: [{ label: "A", field: "v" }] },
            { type: "list", id: "l1", data: "missing", title: "v" },
          ],
        },
      }),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    const codes = new Set(bad.problems.map((p) => p.code));
    expect(codes.has("duplicate_row_key")).toBe(true);
    expect(codes.has("invalid_path")).toBe(true);
    expect(codes.has("fields_outside_detail")).toBe(true);
    expect(codes.has("unknown_dataset")).toBe(true);

    // Depth limit
    let deep: Record<string, unknown> = { type: "text", markdown: "leaf" };
    for (let i = 0; i < LIVE_PAGE_LIMITS.maxDepth + 1; i++) {
      deep = { type: "stack", children: [deep] };
    }
    const tooDeep = parseLivePageText(JSON.stringify({ deskfolk_page: 1, title: "Deep", layout: deep }));
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) {
      expect(tooDeep.problems.some((p) => p.code === "max_depth_exceeded")).toBe(true);
    }

    // Byte limit
    const tooBig = parseLivePageText("x".repeat(100), { maxBytes: 10 });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.problems[0]?.code).toBe("file_too_large");
    }
  });
});

describe("lenient reading (the app's, ADR 0120 addendum 2)", () => {
  const page = (layout: unknown, data: unknown = { items: { rows: [{ id: "a", v: "x" }] } }) =>
    JSON.stringify({ deskfolk_page: 1, title: "Newer", data, layout });

  test("an unknown tone, cell kind, select, sort or priority falls back with a warning, not a failed page", () => {
    const raw = page({
      type: "stack",
      children: [
        { type: "metric", label: "M", value: 1, tone: "sparkle" },
        {
          type: "table",
          id: "t",
          data: "items",
          select: "multi",
          sort: { field: "v", dir: "up" },
          columns: [
            { field: "v", title: "V", as: "hologram", tones: { x: "rainbow", y: "ok" }, priority: "lowest" },
          ],
        },
      ],
    });
    const strict = parseLivePageText(raw, { strictNodeTypes: true });
    expect(strict.ok).toBe(false);
    if (!strict.ok) {
      const codes = new Set(strict.problems.map((p) => p.code));
      for (const code of ["invalid_tone", "invalid_cell_kind", "invalid_select", "invalid_sort", "invalid_priority"]) {
        expect(codes.has(code)).toBe(true);
      }
    }

    const lenient = parseLivePageText(raw, { lenient: true });
    expect(lenient.ok).toBe(true);
    if (!lenient.ok || lenient.page.layout.type !== "stack") return;
    const [metric, table] = lenient.page.layout.children;
    expect(metric).toEqual({ type: "metric", label: "M", value: 1 });
    expect(table?.type).toBe("table");
    if (table?.type !== "table") return;
    expect(table.select).toBeUndefined();
    expect(table.sort).toBeUndefined();
    expect(table.columns[0]).toEqual({ field: "v", title: "V", tones: { y: "ok" } });
    expect(lenient.warnings.some((w) => w.code === "invalid_tone")).toBe(true);
  });

  test("unknown actions are dropped, and a row of only unknown actions is left out", () => {
    const raw = page({
      type: "stack",
      children: [
        { type: "text", markdown: "hi" },
        { type: "actions", actions: [{ do: "teleport" }, { do: "copy", text: "x", label: "复制" }] },
        { type: "actions", actions: [{ do: "teleport" }] },
      ],
    });
    expect(parseLivePageText(raw).ok).toBe(false);
    const lenient = parseLivePageText(raw, { lenient: true });
    expect(lenient.ok).toBe(true);
    if (!lenient.ok || lenient.page.layout.type !== "stack") return;
    expect(lenient.page.layout.children).toEqual([
      { type: "text", markdown: "hi" },
      { type: "actions", actions: [{ do: "copy", text: "x", label: "复制" }] },
    ]);
  });

  test("a block past the depth limit draws as one limit block; the rest of the page stays", () => {
    let deep: Record<string, unknown> = { type: "text", markdown: "leaf" };
    for (let i = 0; i < LIVE_PAGE_LIMITS.maxDepth; i++) deep = { type: "stack", children: [deep] };
    const raw = page({ type: "stack", children: [{ type: "text", markdown: "top" }, deep] });
    expect(parseLivePageText(raw).ok).toBe(false);
    const lenient = parseLivePageText(raw, { lenient: true });
    expect(lenient.ok).toBe(true);
    if (!lenient.ok) return;
    expect(JSON.stringify(lenient.page.layout)).toContain('"reason":"limit"');
    expect(JSON.stringify(lenient.page.layout)).toContain('"markdown":"top"');
  });

  test("past the node limit, only the first extra block stands in for the rest", () => {
    const children = Array.from({ length: LIVE_PAGE_LIMITS.maxNodes + 20 }, (_, i) => ({ type: "text", markdown: `n${i}` }));
    const lenient = parseLivePageText(page({ type: "stack", children }), { lenient: true });
    expect(lenient.ok).toBe(true);
    if (!lenient.ok || lenient.page.layout.type !== "stack") return;
    const kids = lenient.page.layout.children;
    expect(kids.filter((k) => k.type === "unknown")).toHaveLength(1);
    expect(kids.at(-1)).toEqual({ type: "unknown", rawType: "text", reason: "limit" });
  });

  test("a grid wider than 4 is taken to 4; too many columns or tabs keep the first ones", () => {
    const cols = Array.from({ length: LIVE_PAGE_LIMITS.maxColumns + 2 }, (_, i) => ({ field: `c${i}`, title: `C${i}` }));
    const tabs = Array.from({ length: LIVE_PAGE_LIMITS.maxTabs + 1 }, (_, i) => ({ title: `T${i}`, child: { type: "text", markdown: "x" } }));
    const raw = page({
      type: "stack",
      children: [
        { type: "grid", columns: 6, children: [{ type: "text", markdown: "a" }] },
        { type: "table", id: "t", data: "items", columns: cols },
        { type: "tabs", tabs },
      ],
    });
    expect(parseLivePageText(raw).ok).toBe(false);
    const lenient = parseLivePageText(raw, { lenient: true });
    expect(lenient.ok).toBe(true);
    if (!lenient.ok || lenient.page.layout.type !== "stack") return;
    const [grid, table, tabsNode] = lenient.page.layout.children;
    expect(grid?.type === "grid" && grid.columns).toBe(4);
    expect(table?.type === "table" && table.columns.length).toBe(LIVE_PAGE_LIMITS.maxColumns);
    expect(tabsNode?.type === "tabs" && tabsNode.tabs.length).toBe(LIVE_PAGE_LIMITS.maxTabs);
  });

  test("section and tabs ids and a column's low priority are kept", () => {
    const res = parseLivePageText(
      page({
        type: "stack",
        children: [
          { type: "section", id: "cfg", title: "配置", children: [{ type: "text", markdown: "x" }] },
          { type: "tabs", id: "detail", tabs: [{ title: "A", child: { type: "text", markdown: "a" } }] },
          { type: "table", id: "t", data: "items", columns: [{ field: "v", title: "V", priority: "low" }] },
        ],
      }),
      { strictNodeTypes: true },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || res.page.layout.type !== "stack") return;
    expect(res.warnings).toEqual([]);
    const [section, tabsNode, table] = res.page.layout.children;
    expect(section?.type === "section" && section.id).toBe("cfg");
    expect(tabsNode?.type === "tabs" && tabsNode.id).toBe("detail");
    expect(table?.type === "table" && table.columns[0]?.priority).toBe("low");
  });
});

describe("parseLivePageDatasetText", () => {
  test("parses json arrays and jsonl streams", () => {
    const jsonRes = parseLivePageDatasetText(JSON.stringify([{ id: "a", n: 1 }, { id: "b", n: 2 }]), "items.json");
    expect(jsonRes.ok).toBe(true);
    if (jsonRes.ok) expect(jsonRes.rows).toHaveLength(2);

    const jsonlRes = parseLivePageDatasetText('{"sha":"abc","msg":"one"}\n\n{"sha":"def","msg":"two"}\n', "commits.jsonl", { keyField: "sha" });
    expect(jsonlRes.ok).toBe(true);
    if (jsonlRes.ok) {
      expect(jsonlRes.keyField).toBe("sha");
      expect(jsonlRes.rows.map((r) => r.sha)).toEqual(["abc", "def"]);
    }
  });

  test("rejects unsupported extensions, nested objects, and missing keys", () => {
    expect(parseLivePageDatasetText("a,b\n1,2", "data.csv").ok).toBe(false);
    expect(parseLivePageDatasetText('{"id":"1","nested":{"a":1}}', "bad.jsonl").ok).toBe(false);
    expect(parseLivePageDatasetText('[{"name":"no-id"}]', "bad.json").ok).toBe(false);
  });
});
