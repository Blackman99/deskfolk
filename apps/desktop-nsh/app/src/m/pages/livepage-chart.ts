/**
 * The geometry of a live page's `chart` block (ADR 0120, addendum 2): rows and a node in, numbers
 * out. Nothing here draws or reads the app; `LivePageChart.tsx` paints what these return.
 */

/** A row as a dataset keeps it: field name to scalar. */
export type ChartRow = Record<string, unknown>;

/** At most this many categories are drawn; the rest are left off and noted. */
export const MAX_CHART_CATEGORIES = 60;

export type ChartSeries = { name: string; values: number[] };

export type ChartData = {
  /** The x field of each drawn row, as text, in row order. */
  categories: string[];
  /** One series per y field, each as long as `categories`. */
  series: ChartSeries[];
  /** True when there were more rows than are drawn. */
  truncated: boolean;
  /** How many rows the dataset had. */
  rowCount: number;
};

/** A cell as a number: numbers as they are, numeric text parsed, everything else 0. */
export function chartNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.replace(/,/g, ""));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function categoryText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export function extractChartData(rows: readonly ChartRow[], x: string, y: readonly string[]): ChartData {
  const drawn = rows.slice(0, MAX_CHART_CATEGORIES);
  return {
    categories: drawn.map((row) => categoryText(row[x])),
    series: y.map((name) => ({ name, values: drawn.map((row) => chartNumber(row[name])) })),
    truncated: rows.length > MAX_CHART_CATEGORIES,
    rowCount: rows.length,
  };
}

export type ChartScale = { min: number; max: number; ticks: number[] };

function cleanNumber(n: number): number {
  return Number(n.toPrecision(12));
}

/**
 * Round tick values covering `lo`..`hi`, three to five of them. A zero-based scale (bars) always
 * starts at 0 (or lower when a value is negative); otherwise it hugs the data.
 */
export function niceScale(lo: number, hi: number, zeroBased: boolean): ChartScale {
  let min = Number.isFinite(lo) ? lo : 0;
  let max = Number.isFinite(hi) ? hi : 0;
  if (min > max) [min, max] = [max, min];
  if (zeroBased) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (max === min) {
    if (max === 0) max = 1;
    else {
      // One distinct value: open the scale around it (from zero for bars).
      const pad = Math.abs(max) * 0.5;
      if (zeroBased) {
        if (max > 0) max += pad;
        else min -= pad;
      } else {
        min -= pad;
        max += pad;
      }
    }
  }
  const range = max - min;
  const magnitude = Math.pow(10, Math.floor(Math.log10(range / 4)));
  let best: ChartScale | null = null;
  for (const factor of [1, 2, 5, 10, 20, 50, 100]) {
    const step = magnitude * factor;
    const first = Math.floor(min / step + 1e-9);
    const last = Math.ceil(max / step - 1e-9);
    const count = last - first + 1;
    if (count <= 5) {
      const ticks: number[] = [];
      for (let i = first; i <= last; i++) ticks.push(cleanNumber(i * step));
      best = { min: ticks[0]!, max: ticks[ticks.length - 1]!, ticks };
      break;
    }
  }
  // Unreachable in practice (the widest step covers any range in two ticks), kept for the type.
  return best ?? { min, max, ticks: [min, max] };
}

/** The scale a chart's values want: bars from zero, lines around the data. */
export function chartScale(data: ChartData, kind: "bar" | "line", stacked: boolean): ChartScale {
  const all: number[] = [];
  if (kind === "bar" && stacked) {
    all.push(...stackedTotals(data.series, data.categories.length), ...stackedNegatives(data.series, data.categories.length));
  } else {
    for (const s of data.series) all.push(...s.values);
  }
  if (all.length === 0) return niceScale(0, 1, true);
  return niceScale(Math.min(...all), Math.max(...all), kind === "bar");
}

/** The height of each stacked bar's positive part. Negative values are stacked downward apart (`stackedNegatives`). */
export function stackedTotals(series: readonly ChartSeries[], count: number): number[] {
  return Array.from({ length: count }, (_, i) => series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0));
}

/** The depth of each stacked bar's negative part, as a value at or below 0. */
export function stackedNegatives(series: readonly ChartSeries[], count: number): number[] {
  return Array.from({ length: count }, (_, i) => series.reduce((sum, s) => sum + Math.min(0, s.values[i] ?? 0), 0));
}

export type Padding = { left: number; right: number; top: number; bottom: number };
export type Rect = { x: number; y: number; w: number; h: number };

export function plotRect(width: number, height: number, pad: Padding): Rect {
  return { x: pad.left, y: pad.top, w: Math.max(0, width - pad.left - pad.right), h: Math.max(0, height - pad.top - pad.bottom) };
}

/** The y of a value on a scale inside a rect (the scale's max at the rect's top). */
export function valueY(value: number, scale: ChartScale, rect: Rect): number {
  const span = scale.max - scale.min || 1;
  return rect.y + rect.h - ((value - scale.min) / span) * rect.h;
}

/** The band each category owns across the plot: its left edge and width. */
export function categoryBand(index: number, count: number, rect: Rect): { x: number; w: number; cx: number } {
  const w = count > 0 ? rect.w / count : rect.w;
  return { x: rect.x + index * w, w, cx: rect.x + index * w + w / 2 };
}

export type BarBox = { category: number; series: number; value: number; x: number; y: number; w: number; h: number };

const MAX_BAR_WIDTH = 28;
const GROUP_FILL = 0.72;
const BAR_GAP = 2;

/**
 * One box per category and series: side by side inside the category's band, or (stacked) one column
 * with each series on top of the last, positives upward from zero and negatives downward.
 */
export function barBoxes(data: ChartData, scale: ChartScale, rect: Rect, stacked: boolean): BarBox[] {
  const count = data.categories.length;
  const seriesCount = data.series.length;
  const boxes: BarBox[] = [];
  if (count === 0 || seriesCount === 0) return boxes;
  const zeroY = valueY(0, scale, rect);
  for (let c = 0; c < count; c++) {
    const band = categoryBand(c, count, rect);
    const groupW = band.w * GROUP_FILL;
    if (stacked) {
      const w = Math.min(MAX_BAR_WIDTH * 1.5, groupW);
      const x = band.cx - w / 2;
      let up = 0;
      let down = 0;
      data.series.forEach((s, si) => {
        const v = s.values[c] ?? 0;
        let y0: number;
        let y1: number;
        if (v >= 0) {
          y0 = valueY(up, scale, rect);
          up += v;
          y1 = valueY(up, scale, rect);
        } else {
          y0 = valueY(down, scale, rect);
          down += v;
          y1 = valueY(down, scale, rect);
        }
        boxes.push({ category: c, series: si, value: v, x, w, y: Math.min(y0, y1), h: Math.abs(y1 - y0) });
      });
    } else {
      const gaps = BAR_GAP * (seriesCount - 1);
      const w = Math.max(1, Math.min(MAX_BAR_WIDTH, (groupW - gaps) / seriesCount));
      const total = w * seriesCount + gaps;
      const left = band.cx - total / 2;
      data.series.forEach((s, si) => {
        const v = s.values[c] ?? 0;
        const y = valueY(v, scale, rect);
        boxes.push({ category: c, series: si, value: v, x: left + si * (w + BAR_GAP), w, y: Math.min(y, zeroY), h: Math.abs(zeroY - y) });
      });
    }
  }
  return boxes;
}

export type PointDot = { category: number; series: number; value: number; x: number; y: number };

/** One point per category and series, at the centre of the category's band (so it lines up with the labels). */
export function linePoints(data: ChartData, scale: ChartScale, rect: Rect): PointDot[] {
  const count = data.categories.length;
  const points: PointDot[] = [];
  data.series.forEach((s, si) => {
    for (let c = 0; c < count; c++) {
      const v = s.values[c] ?? 0;
      points.push({ category: c, series: si, value: v, x: categoryBand(c, count, rect).cx, y: valueY(v, scale, rect) });
    }
  });
  return points;
}

export type DonutSlice = {
  index: number;
  value: number;
  /** 0..1 of the total. */
  fraction: number;
  /** Whole percent; the slices of a non-empty donut add up to 100 (largest remainder). */
  percent: number;
  /** Radians, clockwise from the top; `end` > `start`. */
  start: number;
  end: number;
};

/** Slices of the first series: negative and non-numeric values count as 0. */
export function donutSlices(values: readonly number[]): { slices: DonutSlice[]; total: number } {
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = clean.reduce((a, b) => a + b, 0);
  const exact = clean.map((v) => (total > 0 ? (v / total) * 100 : 0));
  const percents = exact.map(Math.floor);
  let left = total > 0 ? 100 - percents.reduce((a, b) => a + b, 0) : 0;
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).filter(({ i }) => clean[i]! > 0).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && order.length > 0; k = (k + 1) % order.length, left--) percents[order[k]!.i]!++;
  let angle = 0;
  const slices = clean.map((value, index) => {
    const fraction = total > 0 ? value / total : 0;
    const start = angle;
    angle += fraction * Math.PI * 2;
    return { index, value, fraction, percent: percents[index]!, start, end: angle };
  });
  return { slices, total };
}

/** Which slice an angle (radians clockwise from the top) falls in, or -1. */
export function sliceAt(slices: readonly DonutSlice[], angle: number): number {
  const a = ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return slices.findIndex((s) => s.value > 0 && a >= s.start && a < s.end);
}

/** Pixels a label of `text` takes at 11px: about 7 per character, whatever the script. */
export function labelPx(text: string): number {
  return [...text].length * 7;
}

/** A label cut to at most `max` characters with an ellipsis. */
export function clipLabel(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, Math.max(1, max - 1)).join("") + "…";
}

const LABEL_MAX_CHARS = 10;
const LABEL_GAP = 10;

/**
 * The categories that get an x label: every n-th, with n the least that keeps the widest (clipped)
 * label and a gap inside n bands. The first is always labelled.
 */
export function thinLabelIndexes(labels: readonly string[], plotWidth: number): number[] {
  const count = labels.length;
  if (count === 0) return [];
  const widest = Math.max(...labels.map((l) => labelPx(clipLabel(l, LABEL_MAX_CHARS))));
  const band = plotWidth / count;
  const every = band <= 0 ? count : Math.max(1, Math.ceil((widest + LABEL_GAP) / band));
  const out: number[] = [];
  for (let i = 0; i < count; i += every) out.push(i);
  return out;
}

export { LABEL_MAX_CHARS };

/** A value as an axis or readout figure: thousands as k/M, small numbers trimmed. */
export function formatChartNumber(value: number): string {
  const abs = Math.abs(value);
  const trim = (n: number, digits: number) => String(Number(n.toFixed(digits)));
  if (abs >= 1e9) return `${trim(value / 1e9, 2)}B`;
  if (abs >= 1e6) return `${trim(value / 1e6, 2)}M`;
  if (abs >= 1e4) return `${trim(value / 1e3, 1)}k`;
  if (abs >= 100) return trim(value, 0);
  return trim(value, 2);
}
