import { describe, expect, test } from "bun:test";
import { LIVE_PAGE_NODE_CATALOG } from "./live-page-catalog.ts";
import { LIVE_PAGE_GUIDE_TOPICS, describeLivePageFormat } from "./live-page-guide.ts";

describe("describe_page's guide (ADR 0120 addendum 2)", () => {
  for (const lang of ["zh", "en"] as const) {
    test(`${lang}: every topic has text; the default is the overview with the design rules`, () => {
      for (const topic of LIVE_PAGE_GUIDE_TOPICS) expect(describeLivePageFormat({ topic, lang }).length).toBeGreaterThan(200);
      const first = describeLivePageFormat({ lang });
      expect(first).toContain("show_page");
      expect(first).toContain("priority");
    });

    test(`${lang}: the node list names every block with its example`, () => {
      const nodes = describeLivePageFormat({ topic: "nodes", lang });
      for (const spec of LIVE_PAGE_NODE_CATALOG) {
        expect(nodes).toContain(`## ${spec.type} —`);
        expect(nodes).toContain(JSON.stringify(spec.example));
      }
    });

    test(`${lang}: a block name is a topic; an unknown topic lists the right ones`, () => {
      expect(describeLivePageFormat({ topic: "chart", lang })).toContain("## chart —");
      expect(describeLivePageFormat({ topic: "Form", lang })).toContain("{form.");
      expect(describeLivePageFormat({ topic: "nonsense", lang })).toContain("overview");
    });
  }

  test("the examples are trimmed: a 200-row ledger shows two rows", () => {
    const text = describeLivePageFormat({ topic: "examples", lang: "en" });
    expect(text).toContain("## ledger");
    expect(text.length).toBeLessThan(40_000);
    expect(text).not.toContain('"L003"');
  });

  test("everything at once stays a reasonable read", () => {
    expect(describeLivePageFormat({ topic: "all", lang: "zh" }).length).toBeLessThan(60_000);
  });
});
