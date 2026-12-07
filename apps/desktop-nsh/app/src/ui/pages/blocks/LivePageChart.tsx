/**
 * The `chart` block of a live page (ADR 0120, addendum 2): bars (grouped or stacked), lines and a
 * donut over one dataset, drawn on a `Canvas`; the labels, legend and readout are views around it.
 * Pressing (or, on a desktop, pointing at) a category reads its figures out under the plot. The
 * geometry lives in `m/pages/livepage-chart.ts`. Also `Sparkline`, the tiny line of a metric card.
 */
import { Canvas, computed, effect, signal, Text, token, View, type CanvasRenderingContext2D } from "nsh";
import type { LivePageChartNode, LivePageTone } from "@real-bot/protocol";
import {
  LABEL_MAX_CHARS,
  barBoxes,
  categoryBand,
  chartScale,
  clipLabel,
  donutSlices,
  extractChartData,
  formatChartNumber,
  labelPx,
  linePoints,
  plotRect,
  thinLabelIndexes,
  valueY,
  MAX_CHART_CATEGORIES,
  type ChartScale,
} from "../../../m/pages/livepage-chart.ts";
import { runtime } from "../../../runtime";
import type { LivePageBlockProps } from "./block-ctx";

const WORDS = {
  zh: {
    empty: "暂无数据",
    loading: "正在读取数据…",
    truncated: `只画了前 ${MAX_CHART_CATEGORIES} 项`,
    hint: "点按图形查看数值",
    total: "合计",
    plot: "图表",
  },
  en: {
    empty: "No data",
    loading: "Loading data…",
    truncated: `Only the first ${MAX_CHART_CATEGORIES} are drawn`,
    hint: "Press the chart to read its values",
    total: "Total",
    plot: "Chart",
  },
} as const;

const HEIGHTS = { sm: 140, md: 220, lg: 320 } as const;

/** The series colours in order: the same palette the ledger's trend uses. */
const PALETTE = ["brand", "purple", "ok", "warn", "danger", "muted-light"] as const;

function paletteColor(index: number): string {
  return String(token(PALETTE[index % PALETTE.length]!));
}

function toneColor(tone: LivePageTone): string {
  switch (tone) {
    case "ok":
      return String(token("ok"));
    case "warn":
      return String(token("warn"));
    case "danger":
      return String(token("danger"));
    case "info":
    case "accent":
      return String(token("brand"));
    default:
      return String(token("ink-muted"));
  }
}

/** A series' (or, where there is one series or a donut, a category's) colour: its tone, else the palette. */
function colorFor(tones: Readonly<Record<string, LivePageTone>> | undefined, name: string, paletteIndex: number): string {
  const tone = tones?.[name] ?? tones?.[name.toLowerCase()];
  return tone ? toneColor(tone) : paletteColor(paletteIndex);
}

/** A value as the readout writes it: as it is, at most two decimals. */
function exact(value: number): string {
  return String(Number(value.toFixed(2)));
}

const PAD_TOP = 8;
const PAD_BOTTOM = 20;
const PAD_RIGHT = 8;

export function LivePageChart(props: LivePageBlockProps<LivePageChartNode>) {
  const words = () => (runtime.snapshot.settings.locale === "en" ? WORDS.en : WORDS.zh);
  const state = () => props.ctx.dataset(props.node.data);
  const data = computed(() => extractChartData(state()?.rows ?? [], props.node.x, props.node.y ?? []));
  const kind = () => props.node.kind;
  const plotHeight = () => HEIGHTS[props.node.height ?? "md"] ?? HEIGHTS.md;
  const width = () => Math.max(0, Math.floor(props.width()));
  const selected = signal<number | null>(null);

  /** New rows or a new shape make a different chart: the old selection is not still there. */
  effect(() => {
    void data().rowCount;
    void kind();
    if (selected() !== null && selected()! >= data().categories.length) selected.set(null);
  });

  const colour = (series: number, category: number): string => {
    const d = data();
    // One series (or a donut) can be toned per category; otherwise per series.
    if (kind() === "donut") return colorFor(props.node.tones, d.categories[category] ?? "", category);
    const byCategory = d.series.length === 1 ? props.node.tones?.[d.categories[category] ?? ""] : undefined;
    if (byCategory) return toneColor(byCategory);
    return colorFor(props.node.tones, d.series[series]?.name ?? "", series);
  };

  const scale = computed<ChartScale>(() => chartScale(data(), kind() === "line" ? "line" : "bar", !!props.node.stacked));
  const padLeft = () => Math.min(64, Math.max(...scale().ticks.map((t) => formatChartNumber(t).length), 1) * 6.5 + 10);
  const pad = () => ({ left: padLeft(), right: PAD_RIGHT, top: PAD_TOP, bottom: PAD_BOTTOM });
  const rect = () => plotRect(width(), plotHeight(), pad());
  const labelIdx = () => thinLabelIndexes(data().categories, rect().w);

  const readout = computed(() => {
    const i = selected();
    const d = data();
    if (i === null || i >= d.categories.length) return null;
    const head = d.categories[i]!;
    if (kind() === "donut") {
      const { slices } = donutSlices(d.series[0]?.values ?? []);
      const s = slices[i];
      return s ? `${head} · ${exact(s.value)} · ${s.percent}%` : head;
    }
    return [head, ...d.series.map((s) => `${s.name} ${exact(s.values[i] ?? 0)}`)].join(" · ");
  });

  function drawCartesian(cx: CanvasRenderingContext2D): void {
    const d = data();
    const sc = scale();
    const r = rect();
    const sel = selected();
    cx.lineWidth = 1;
    for (const tick of sc.ticks) {
      const y = Math.round(valueY(tick, sc, r)) + 0.5;
      cx.strokeStyle = String(token(tick === 0 ? "line" : "line-subtle"));
      cx.beginPath();
      cx.moveTo(r.x, y);
      cx.lineTo(r.x + r.w, y);
      cx.stroke();
    }
    if (d.categories.length === 0) return;
    if (kind() === "bar") {
      for (const box of barBoxes(d, sc, r, !!props.node.stacked)) {
        if (box.h <= 0) continue;
        cx.globalAlpha = sel !== null && sel !== box.category ? 0.45 : 1;
        cx.fillStyle = colour(box.series, box.category);
        cx.beginPath();
        cx.roundRect(box.x, box.y, box.w, Math.max(1, box.h), props.node.stacked ? 0 : [2, 2, 0, 0]);
        cx.fill();
      }
      cx.globalAlpha = 1;
      return;
    }
    const points = linePoints(d, sc, r);
    d.series.forEach((_, si) => {
      const mine = points.filter((p) => p.series === si);
      cx.strokeStyle = colour(si, 0);
      cx.lineWidth = 2;
      cx.lineJoin = "round";
      cx.lineCap = "round";
      cx.beginPath();
      mine.forEach((p, i) => (i === 0 ? cx.moveTo(p.x, p.y) : cx.lineTo(p.x, p.y)));
      cx.stroke();
      const small = mine.length > 30 ? 1.5 : 2.5;
      for (const p of mine) {
        const active = sel === p.category;
        cx.fillStyle = String(token("pane"));
        cx.beginPath();
        cx.arc(p.x, p.y, (active ? 4.5 : small) + 1, 0, Math.PI * 2);
        cx.fill();
        cx.fillStyle = colour(si, p.category);
        cx.beginPath();
        cx.arc(p.x, p.y, active ? 4 : small, 0, Math.PI * 2);
        cx.fill();
      }
    });
    if (sel !== null) {
      const x = categoryBand(sel, d.categories.length, r).cx;
      cx.globalAlpha = 0.5;
      cx.strokeStyle = String(token("line"));
      cx.lineWidth = 1;
      cx.beginPath();
      cx.moveTo(Math.round(x) + 0.5, r.y);
      cx.lineTo(Math.round(x) + 0.5, r.y + r.h);
      cx.stroke();
      cx.globalAlpha = 1;
    }
  }

  const donutSize = () => Math.max(0, Math.min(width(), plotHeight()));
  const donut = computed(() => donutSlices(data().series[0]?.values ?? []));

  function drawDonut(cx: CanvasRenderingContext2D, size: number): void {
    const { slices, total } = donut();
    const sel = selected();
    const stroke = Math.max(8, size * 0.17);
    const radius = (size - stroke) / 2 - 1;
    const c = size / 2;
    cx.lineWidth = stroke;
    cx.lineCap = "butt";
    cx.strokeStyle = String(token("line"));
    cx.beginPath();
    cx.arc(c, c, radius, 0, Math.PI * 2);
    cx.stroke();
    if (total <= 0) return;
    for (const s of slices) {
      if (s.value <= 0) continue;
      cx.globalAlpha = sel !== null && sel !== s.index ? 0.45 : 1;
      cx.strokeStyle = colour(0, s.index);
      cx.beginPath();
      // A full circle has equal start and end angles once wrapped; stop a hair short.
      cx.arc(c, c, radius, s.start - Math.PI / 2, Math.min(s.end, Math.PI * 2 - 0.001) - Math.PI / 2);
      cx.stroke();
    }
    cx.globalAlpha = 1;
  }

  const select = (i: number) => selected.set(i);

  const swatch = (color: string) => <View class="w-[8px] h-[8px] rounded-[2px] shrink-0" style={{ backgroundColor: color }} />;

  const cartesian = () => {
    const d = data();
    const r = rect();
    const sc = scale();
    return (
      <View class="relative" style={{ width: width(), height: plotHeight() + 0 }} accessibilityLabel={props.node.title ?? words().plot} role="group">
        <Canvas accessible={false} style={{ position: "absolute", left: 0, top: 0, width: width(), height: plotHeight(), pointerEvents: "none" }} draw={(cx) => drawCartesian(cx)} />
        {sc.ticks.map((tick) => (
          <Text
            accessible={false}
            class="absolute text-[11px] leading-[12px] text-ink-muted text-right"
            style={{ left: 0, width: padLeft() - 6, top: valueY(tick, sc, r) - 6 }}
          >
            {formatChartNumber(tick)}
          </Text>
        ))}
        {labelIdx().map((i) => {
          const band = categoryBand(i, d.categories.length, r);
          const w = Math.min(labelPx(clipLabel(d.categories[i]!, LABEL_MAX_CHARS)) + 8, Math.max(band.w * 2, 40));
          const left = Math.min(Math.max(0, band.cx - w / 2), Math.max(0, width() - w));
          return (
            <Text accessible={false} class="absolute text-[11px] leading-[12px] text-ink-muted text-center line-clamp-1" style={{ left, width: w, top: r.y + r.h + 6 }}>
              {clipLabel(d.categories[i]!, LABEL_MAX_CHARS)}
            </Text>
          );
        })}
        {d.categories.map((name, i) => {
          const band = categoryBand(i, d.categories.length, r);
          return (
            <View
              testID={`livepage-chart-hit-${props.pathKey}-${i}`}
              role="button"
              accessibilityLabel={name}
              onPress={() => select(i)}
              onMouseEnter={() => select(i)}
              class="cursor-pointer absolute"
              style={{ left: band.x, width: band.w, top: 0, height: r.y + r.h }}
            />
          );
        })}
      </View>
    );
  };

  const ring = () => {
    const size = donutSize();
    const { total } = donut();
    return (
      <View class="items-center" style={{ width: width(), height: size }}>
        <View class="relative items-center justify-center" style={{ width: size, height: size }} accessibilityLabel={props.node.title ?? words().plot} role="group">
          <Canvas accessible={false} style={{ position: "absolute", left: 0, top: 0, width: size, height: size, pointerEvents: "none" }} draw={(cx) => drawDonut(cx, size)} />
          <View accessible={false} class="items-center">
            <Text class="text-[15px] font-semibold leading-[18px] text-ink">{formatChartNumber(total)}</Text>
            <Text class="text-[11px] leading-[13px] text-ink-muted">{words().total}</Text>
          </View>
        </View>
      </View>
    );
  };

  const legend = () => {
    const d = data();
    if (kind() === "donut") {
      const { slices } = donut();
      return d.categories.map((name, i) => (
        <View
          testID={`livepage-chart-legend-${props.pathKey}-${i}`}
          role="button"
          accessibilityLabel={name}
          accessibilityState={{ selected: selected() === i }}
          onPress={() => select(i)}
          onMouseEnter={() => select(i)}
          class={`cursor-pointer select-none flex-row items-center gap-[6px] min-w-0 rounded-(--radius-card-sm) px-1 py-[2px] ${selected() === i ? "bg-line-subtle" : "hover:bg-line-subtle"}`}
        >
          {swatch(colour(0, i))}
          <Text class="shrink text-[12px] text-ink-secondary line-clamp-1">{name}</Text>
          <Text class="text-[12px] text-ink shrink-0">{`${exact(slices[i]?.value ?? 0)} · ${slices[i]?.percent ?? 0}%`}</Text>
        </View>
      ));
    }
    return d.series.map((s, i) => (
      <View testID={`livepage-chart-legend-${props.pathKey}-${i}`} class="flex-row items-center gap-[6px] min-w-0">
        {swatch(colour(i, 0))}
        <Text class="shrink text-[12px] text-ink-secondary line-clamp-1">{s.name}</Text>
      </View>
    ));
  };

  return (
    <View testID={`livepage-chart-${props.pathKey}`} class="gap-2 min-w-0 max-w-full">
      {() => (props.node.title ? <Text class="text-[13px] font-semibold text-ink">{props.node.title}</Text> : null)}
      {() => {
        const s = state();
        if (data().categories.length === 0) {
          const loading = !s || (s.loading && s.rows.length === 0);
          return <Text class="text-[12px] text-ink-muted">{s?.error && !loading ? s.error : loading ? words().loading : words().empty}</Text>;
        }
        return (
          <View class="gap-2 min-w-0">
            {kind() === "donut" ? ring() : cartesian()}
            <View class="flex-row flex-wrap gap-x-4 gap-y-1">{legend()}</View>
            <Text testID={`livepage-chart-readout-${props.pathKey}`} class={`text-[12px] leading-[16px] ${readout() ? "text-ink-secondary" : "text-ink-muted"}`}>
              {readout() ?? words().hint}
            </Text>
            {data().truncated ? <Text class="text-[11px] text-ink-muted">{words().truncated}</Text> : null}
          </View>
        );
      }}
    </View>
  );
}

/** A tiny line for a metric card: the values scaled into the box, a soft dot at the last one. */
export function Sparkline(props: { values: number[]; tone?: LivePageTone; width: number; height: number }) {
  return (
    <Canvas
      accessible={false}
      style={{ width: props.width, height: props.height, pointerEvents: "none" }}
      draw={(cx) => {
        const values = props.values.filter((v) => Number.isFinite(v));
        if (values.length === 0) return;
        const inset = 3;
        const w = props.width - inset * 2;
        const h = props.height - inset * 2;
        const lo = Math.min(...values);
        const hi = Math.max(...values);
        const span = hi - lo;
        const xAt = (i: number) => inset + (values.length === 1 ? w / 2 : (i / (values.length - 1)) * w);
        const yAt = (v: number) => inset + (span === 0 ? h / 2 : h - ((v - lo) / span) * h);
        const color = toneColor(props.tone ?? "neutral");
        cx.strokeStyle = color;
        cx.lineWidth = 1.5;
        cx.lineJoin = "round";
        cx.lineCap = "round";
        cx.beginPath();
        values.forEach((v, i) => (i === 0 ? cx.moveTo(xAt(i), yAt(v)) : cx.lineTo(xAt(i), yAt(v))));
        cx.stroke();
        const lx = xAt(values.length - 1);
        const ly = yAt(values[values.length - 1]!);
        cx.fillStyle = color;
        cx.globalAlpha = 0.25;
        cx.beginPath();
        cx.arc(lx, ly, 4, 0, Math.PI * 2);
        cx.fill();
        cx.globalAlpha = 1;
        cx.beginPath();
        cx.arc(lx, ly, 2, 0, Math.PI * 2);
        cx.fill();
      }}
    />
  );
}
