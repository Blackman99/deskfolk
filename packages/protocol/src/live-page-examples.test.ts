import { describe, expect, test } from "bun:test";
import { LIVE_PAGE_EXAMPLES } from "./live-page-examples.ts";
import { LIVE_PAGE_LIMITS, parseLivePageText } from "./live-pages.ts";

describe("reference live pages (ADR 0120 addendum 2)", () => {
  test("there are four: an inventory, a comparison, a ledger and a checklist", () => {
    expect(LIVE_PAGE_EXAMPLES.map((e) => e.id)).toEqual(["inventory", "comparison", "ledger", "checklist"]);
  });

  for (const example of LIVE_PAGE_EXAMPLES) {
    test(`${example.id} passes the daemon's strict reading with no warnings, inside every limit`, () => {
      const text = JSON.stringify(example.page);
      expect(new TextEncoder().encode(text).length).toBeLessThan(LIVE_PAGE_LIMITS.maxPageBytes);
      const res = parseLivePageText(text, { strictNodeTypes: true });
      if (!res.ok) throw new Error(JSON.stringify(res.problems, null, 2));
      expect(res.warnings).toEqual([]);
      expect(res.stats.nodes).toBeLessThanOrEqual(LIVE_PAGE_LIMITS.maxNodes);
      expect(res.stats.maxDepth).toBeLessThanOrEqual(LIVE_PAGE_LIMITS.maxDepth);
    });
  }

  test("the ledger is 200 rows by 12 columns, the same on every build", () => {
    const ledger = LIVE_PAGE_EXAMPLES.find((e) => e.id === "ledger")!.page as {
      data: { checks: { rows: { id: string; score: number }[] } };
      layout: { children: { type: string; columns?: unknown[] }[] };
    };
    expect(ledger.data.checks.rows).toHaveLength(200);
    expect(ledger.layout.children.at(-1)?.columns).toHaveLength(12);
    const again = LIVE_PAGE_EXAMPLES.find((e) => e.id === "ledger")!.page;
    expect(JSON.stringify(again)).toBe(JSON.stringify(ledger));
  });
});
