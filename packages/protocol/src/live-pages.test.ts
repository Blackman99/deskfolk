import { describe, expect, test } from "bun:test";
import {
  LIVE_PAGE_LIMITS,
  interpolateLivePageTemplate,
  isLivePageFilename,
  isLivePageHtmlFilename,
  isSafeLivePageUrl,
  isSupportedLivePageFilename,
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
