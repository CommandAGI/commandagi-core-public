"use client";

// ChartView — a dependency-free SVG chart renderer: what a `<chart>` element draws (`chartData`, ../../elements.ts) as
// bar / line / area / scatter / pie. Monochrome + --accent only (status colors reserved); no charting library.
// ChartMode is the Chart view: the active sheet's charts by name, and the one that is shown.

import { useMemo } from "react";
import { fmtNumber } from "@commandagi/appkit-ui";
import { chartData, type ChartData } from "@commandagi/app-sheets/elements";
import { isGrid } from "@commandagi/app-sheets/document";
import type { ChartKind } from "@commandagi/app-sheets/types";
import type { WorkbookStore } from "../store";
import { useTranslations } from "../messages";
import { ElementNotice, ElementTabs } from "./elementChrome";

/** The Chart view: it shows a chart the sheet's code declares. A sheet with none offers Insert chart. */
export function ChartMode({ store, chartId, onSelect, onInsert, canInsert }: { store: WorkbookStore; chartId: string | null; onSelect: (id: string) => void; onInsert: () => void; canInsert: boolean }) {
  const t = useTranslations("editors.sheets.chartView");
  const sheet = store.activeSheet;
  const charts = isGrid(sheet) ? (sheet.charts ?? []) : [];
  const chart = charts.find((c) => c.id === chartId) ?? charts[0];
  const shown = useMemo(() => {
    if (!chart || !isGrid(sheet)) return null;
    try {
      return { data: chartData(store.wb, sheet, chart, { computed: store.computed }) };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) };
    }
  }, [chart, sheet, store.wb, store.computed]);
  if (!isGrid(sheet)) return <ElementNotice>{t("dataSheet")}</ElementNotice>;
  if (!chart || !shown) return <ElementNotice action={{ label: t("insert"), onClick: onInsert, disabled: !canInsert }}>{t("none", { sheet: sheet.name })}</ElementNotice>;
  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-chart-view={chart.name}>
      <ElementTabs label={t("charts")} items={charts} active={chart.id} onSelect={onSelect} />
      <div className="min-h-0 flex-1">{"problem" in shown ? <ElementNotice>{t("problem", { message: shown.problem ?? "" })}</ElementNotice> : <ChartView kind={chart.kind} data={shown.data} title={chart.title} />}</div>
    </div>
  );
}

const W = 720;
const H = 420;
const PAD = { top: 20, right: 24, bottom: 48, left: 56 };

export function ChartView({ kind, data, title }: { kind: ChartKind; data: ChartData; title?: string }) {
  const t = useTranslations("editors.sheets");
  const plot = useMemo(() => layout(data), [data]);
  if (!data.series.length || !data.labels.length) {
    return (
      <div className="text-muted grid h-full place-items-center text-sm">
        {t("chartView.needNumeric")}
      </div>
    );
  }
  return (
    <div className="flex h-full w-full flex-col items-center overflow-hidden p-3">
      {title && (
        <div data-chart-title="" className="text-text-strong shrink-0 pb-1 text-center text-[13px] font-semibold">
          {title}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="min-h-0 w-full max-w-full flex-1"
        role="img"
        aria-label={t(`chartAria.${kind}`)}
        data-chart-kind={kind}
        data-chart-series={data.series.map((s) => s.name).join(",")}
        data-chart-points={data.labels.length}
      >
        {kind === "pie" ? <Pie data={data} /> : <Cartesian kind={kind} data={data} plot={plot} />}
      </svg>
    </div>
  );
}

interface Plot {
  min: number;
  max: number;
  xs: number[];
  y: (v: number) => number;
  x: (i: number) => number;
  innerW: number;
  innerH: number;
}

function layout(data: ChartData): Plot {
  const all = data.series.flatMap((s) => s.values).filter((n) => Number.isFinite(n));
  let min = Math.min(0, ...all);
  let max = Math.max(0, ...all);
  if (min === max) max = min + 1;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const n = data.labels.length;
  const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - ((v - min) / (max - min)) * innerH;
  return { min, max, xs: data.labels.map((_, i) => x(i)), y, x, innerW, innerH };
}

function Cartesian({ kind, data, plot }: { kind: ChartKind; data: ChartData; plot: Plot }) {
  const { y, innerW, innerH } = plot;
  const baseline = y(Math.max(0, plot.min));
  const ticks = 4;
  const n = data.labels.length;
  return (
    <>
      {/* gridlines + y labels */}
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const v = plot.min + ((plot.max - plot.min) * i) / ticks;
        const yy = y(v);
        return (
          <g key={i}>
            <line
              x1={PAD.left}
              y1={yy}
              x2={PAD.left + innerW}
              y2={yy}
              stroke="var(--line)"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 8}
              y={yy + 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--muted)"
            >
              {fmtNum(v)}
            </text>
          </g>
        );
      })}
      {/* x labels */}
      {data.labels.map((lab, i) => (
        <text
          key={i}
          x={plot.x(i)}
          y={H - PAD.bottom + 16}
          textAnchor="middle"
          fontSize={11}
          fill="var(--muted)"
        >
          {truncate(lab)}
        </text>
      ))}
      {data.series.map((s, si) => {
        const opacity = 1 - si * 0.18;
        if (kind === "bar") {
          const groupW = (innerW / Math.max(1, n)) * 0.7;
          const barW = groupW / data.series.length;
          return s.values.map((v, i) => {
            const cx = plot.x(i) - groupW / 2 + si * barW;
            const top = y(Math.max(0, v));
            const bottom = y(Math.min(0, v));
            return (
              <rect
                key={`${si}-${i}`}
                x={cx}
                y={top}
                width={Math.max(1, barW - 1)}
                height={Math.max(0, bottom - top)}
                fill="var(--accent)"
                opacity={opacity}
              />
            );
          });
        }
        if (kind === "scatter") {
          return s.values.map((v, i) => (
            <circle
              key={`${si}-${i}`}
              cx={plot.x(i)}
              cy={y(v)}
              r={3.5}
              fill="var(--accent)"
              opacity={opacity}
            />
          ));
        }
        // line / area
        const pts = s.values.map((v, i) => `${plot.x(i)},${y(v)}`).join(" ");
        return (
          <g key={si}>
            {kind === "area" && (
              <polygon
                points={`${PAD.left},${baseline} ${pts} ${PAD.left + innerW},${baseline}`}
                fill="var(--accent)"
                opacity={0.12 * opacity}
              />
            )}
            <polyline
              points={pts}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              opacity={opacity}
            />
            {s.values.map((v, i) => (
              <circle
                key={i}
                cx={plot.x(i)}
                cy={y(v)}
                r={2.5}
                fill="var(--accent)"
                opacity={opacity}
              />
            ))}
          </g>
        );
      })}
    </>
  );
}

function Pie({ data }: { data: ChartData }) {
  // pie uses the FIRST series, one slice per label.
  const series = data.series[0];
  const vals = (series?.values ?? []).map((v) => Math.max(0, v));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  const cx = W / 2;
  const cy = H / 2 - 10;
  const r = 150;
  let angle = -Math.PI / 2;
  return (
    <>
      {vals.map((v, i) => {
        const frac = v / total;
        const a0 = angle;
        const a1 = angle + frac * Math.PI * 2;
        angle = a1;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const x0 = cx + r * Math.cos(a0);
        const y0 = cy + r * Math.sin(a0);
        const x1 = cx + r * Math.cos(a1);
        const y1 = cy + r * Math.sin(a1);
        const opacity = 1 - (i / Math.max(1, vals.length)) * 0.7;
        const lx = cx + r * 0.62 * Math.cos((a0 + a1) / 2);
        const ly = cy + r * 0.62 * Math.sin((a0 + a1) / 2);
        return (
          <g key={i}>
            <path
              d={`M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} Z`}
              fill="var(--accent)"
              opacity={opacity}
              stroke="var(--bg)"
              strokeWidth={1.5}
            />
            {frac > 0.04 && (
              <text x={lx} y={ly} textAnchor="middle" fontSize={11} fill="var(--accent-on)">
                {Math.round(frac * 100)}%
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

// Axis tick labels. BOTH branches go through the viewer's locale, not just the grouped one: a chart whose
// large labels read "1.234" (a German thousands separator) while its small labels read "0.5" (an ASCII
// decimal point) is inconsistent *within one axis*, and only the >= 1000 branch was a lint finding. The
// viewer arrives through the UI kit's injected host registry — app-sheet has no request of its own.
function fmtNum(n: number): string {
  if (Math.abs(n) >= 1000) return fmtNumber(n, "integer");
  return fmtNumber(Math.round(n * 100) / 100);
}
function truncate(s: string): string {
  return s.length > 10 ? s.slice(0, 9) + "…" : s;
}
