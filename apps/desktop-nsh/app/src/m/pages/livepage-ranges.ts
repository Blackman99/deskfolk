/**
 * The ranges a list's `date_range` and `range` filters hold (ADR 0120, addendum 2): read from the
 * window's live page state, ready for `filterAndSortRows`. Apart from the filter bar's controls, so
 * the list reads them without loading the pickers the controls draw with.
 */
import type { LivePageFilterSpec } from "@real-bot/protocol";
import { rangeKey } from "./livepage-forms.ts";
import { blockValueOf } from "./livepage-state.svelte.ts";

export type StoredRange = { from?: string | number; to?: string | number };

export const readRange = (pageKey: string, nodeId: string, field: string): StoredRange => {
  const v = blockValueOf<unknown>(pageKey, rangeKey(nodeId, field), undefined);
  return v && typeof v === "object" ? (v as StoredRange) : {};
};

/** The ranges the user set for a list's `date_range` and `range` filters, by field, ready for `filterAndSortRows`. */
export function activeRanges(
  pageKey: string,
  nodeId: string,
  filters: readonly LivePageFilterSpec[] | undefined,
): Record<string, StoredRange> {
  const out: Record<string, StoredRange> = {};
  for (const spec of filters ?? []) {
    if (spec.as !== "date_range" && spec.as !== "range") continue;
    const r = readRange(pageKey, nodeId, spec.field);
    const clean: StoredRange = {};
    if (r.from !== undefined && r.from !== "") clean.from = r.from;
    if (r.to !== undefined && r.to !== "") clean.to = r.to;
    if (clean.from !== undefined || clean.to !== undefined) out[spec.field] = clean;
  }
  return out;
}

