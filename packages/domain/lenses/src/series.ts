/**
 * The SERIES lens as a `Scene2D` — candlesticks where OHLC is present, a line for a plain value, and
 * a confidence band drawn as a filled envelope behind both.
 *
 * Every number that used to be a `ctx.` call is a scene node now, and the two consequences are the
 * reason for the exercise: the same chart can be drawn by Canvas2D in the browser, rasterized
 * deterministically for a thumbnail, and emitted as SVG for an export, from one description; and the
 * axis labels go through `layoutText`, so a `.vizx` places text the way every other document in the
 * platform does instead of by whatever `ctx.textAlign` happened to be set to.
 */

import {
  emptyScene,
  group,
  pathNode,
  type Scene2D,
  type SceneNode,
} from "@commandagi/2d-core/2d/scene";
import { pathFromEllipse, pathFromRect, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import { label, line, paint, polyline } from "./internal.js";
import type { LensCompileInput } from "./contract.js";

/** One time-indexed point. Aliases are resolved on the way in, so this shape is what the scene sees. */
export interface SeriesPoint {
  t: string;
  o?: number;
  h?: number;
  l?: number;
  c?: number;
  value?: number;
  lo?: number;
  hi?: number;
}

const PAD = { left: 40, right: 8, top: 8, bottom: 20 } as const;
const LABEL_PX = 10;
/** Every axis label is one line at {@link LABEL_PX}; the plan measures it, `label()` anchors it. */
const AXIS_LABEL = { sizePx: LABEL_PX } as const;

const num = (x: unknown): number | undefined => {
  const n = Number(x);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Read the several shapes callers actually send.
 *
 * Kept identical to the shape the renderer accepted, aliases included — this compiler REPLACES that
 * renderer, so narrowing what it reads would silently break saved `.vizx` documents rather than
 * refactoring them.
 */
export function parseSeries(data: unknown): SeriesPoint[] | null {
  if (!data) return null;
  const d = data as Record<string, unknown>;
  const raw = (Array.isArray(data) ? data : (d.points ?? d.series ?? d.data)) as unknown;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const pts: SeriesPoint[] = [];
  raw.forEach((item, i) => {
    if (item == null) return;
    if (typeof item === "number") {
      pts.push({ t: `${i}`, value: item });
      return;
    }
    const o = item as Record<string, unknown>;
    pts.push({
      t: o.t != null ? String(o.t) : o.date != null ? String(o.date) : o.x != null ? String(o.x) : `${i}`,
      o: num(o.o ?? o.open),
      h: num(o.h ?? o.high),
      l: num(o.l ?? o.low),
      c: num(o.c ?? o.close),
      value: num(o.value ?? o.v ?? o.y ?? o.mean),
      lo: num(o.lo ?? o.low_ci ?? o.lower ?? o.p10),
      hi: num(o.hi ?? o.high_ci ?? o.upper ?? o.p90),
    });
  });
  return pts.length ? pts : null;
}

/** The value range, padded by 8% so the extremes are not drawn on the frame. */
export function seriesBounds(pts: readonly SeriesPoint[]): { min: number; max: number } | null {
  let mn = Infinity;
  let mx = -Infinity;
  for (const p of pts)
    for (const v of [p.o, p.h, p.l, p.c, p.value, p.lo, p.hi]) {
      if (v == null) continue;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return null;
  // A flat series has no range to scale into, so give it one rather than dividing by zero.
  if (mn === mx) return { min: mn - 1 - Math.abs(mn) * 0.08, max: mx + 1 + Math.abs(mx) * 0.08 };
  const pad = (mx - mn) * 0.08;
  return { min: mn - pad, max: mx + pad };
}

/** Axis magnitudes, in the compact form a 40px gutter can hold. */
export function fmtNum(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (v / 1e3).toFixed(1) + "k";
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

/** An ISO timestamp becomes its date; anything else is truncated to fit. */
export function shortT(t: string): string {
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) return t.slice(0, 10);
  return t.length > 12 ? t.slice(0, 12) : t;
}

export function compileSeriesScene(input: LensCompileInput): Scene2D | null {
  const pts = parseSeries(input.data);
  if (!pts) return null;
  const bounds = seriesBounds(pts);
  if (!bounds) return null;

  const { width: w, height: h } = input.extent;
  const pal = input.palette;
  const plotW = w - PAD.left - PAD.right;
  const plotH = h - PAD.top - PAD.bottom;
  if (plotW <= 0 || plotH <= 0) return null;

  const n = pts.length;
  const yOf = (v: number): number => PAD.top + plotH * (1 - (v - bounds.min) / (bounds.max - bounds.min));
  const xOf = (i: number): number => PAD.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);

  const scene = emptyScene({ x: 0, y: 0, width: w, height: h });
  const nodes: SceneNode[] = [];

  // ── gridlines and value labels ───────────────────────────────────────────────────────────────────
  const grid: SceneNode[] = [];
  for (let g = 0; g <= 3; g++) {
    const val = bounds.min + ((bounds.max - bounds.min) * g) / 3;
    const y = yOf(val);
    grid.push(
      pathNode(`grid-${g}`, line({ x: PAD.left, y }, { x: w - PAD.right, y }), {
        stroke: { paint: paint(pal, "line"), width: 1 },
        opacity: 0.6,
      }),
    );
    grid.push(
      label(`ylab-${g}`, fmtNum(val), { x: PAD.left - 5, y }, "right", "middle", paint(pal, "muted"), AXIS_LABEL),
    );
  }
  nodes.push(group("grid", grid, { label: "axis" }));

  // ── confidence band ──────────────────────────────────────────────────────────────────────────────
  const showBand = input.spec?.band !== false && pts.some((p) => p.lo != null && p.hi != null);
  if (showBand) {
    const top: Vec2[] = [];
    const bottom: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (p?.hi != null) top.push({ x: xOf(i), y: yOf(p.hi) });
    }
    for (let i = n - 1; i >= 0; i--) {
      const p = pts[i];
      if (p?.lo != null) bottom.push({ x: xOf(i), y: yOf(p.lo) });
    }
    if (top.length + bottom.length >= 3) {
      nodes.push(
        pathNode("band", polyline([...top, ...bottom], true), {
          fill: paint(pal, "accent", 0.1),
          label: "confidence band",
        }),
      );
    }
  }

  // ── candlesticks ─────────────────────────────────────────────────────────────────────────────────
  const hasOHLC = pts.some((p) => p.o != null && p.c != null);
  if (hasOHLC) {
    const cw = Math.max(1.5, Math.min(10, (plotW / Math.max(1, n)) * 0.6));
    const candles: SceneNode[] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (!p || p.o == null || p.c == null) continue;
      const x = xOf(i);
      const up = p.c >= p.o;
      // The one place the house monochrome rule yields: an up candle and a down candle are semantic
      // status, which is exactly what `--good` and `--bad` are for.
      const stroke = { paint: paint(pal, up ? "good" : "bad"), width: 1 };
      if (p.h != null && p.l != null) {
        candles.push(pathNode(`wick-${i}`, line({ x, y: yOf(p.h) }, { x, y: yOf(p.l) }), { stroke }));
      }
      const yo = yOf(p.o);
      const yc = yOf(p.c);
      candles.push(
        pathNode(
          `body-${i}`,
          pathFromRect({ x: x - cw / 2, y: Math.min(yo, yc), width: cw, height: Math.max(1, Math.abs(yc - yo)) }),
          { fill: paint(pal, up ? "bg" : "bad"), stroke },
        ),
      );
    }
    nodes.push(group("candles", candles, { label: "candlesticks" }));
  }

  // ── the value line ───────────────────────────────────────────────────────────────────────────────
  const linePts: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (!p) continue;
    const v = p.value ?? (!hasOHLC ? p.c : undefined);
    if (v == null) continue;
    linePts.push({ x: xOf(i), y: yOf(v) });
  }
  if (linePts.length > 1) {
    nodes.push(
      pathNode("line", polyline(linePts), {
        stroke: { paint: paint(pal, "accent"), width: 1.6, join: "round", cap: "round" },
        label: "value",
      }),
    );
  }

  // ── hover and annotation markers ─────────────────────────────────────────────────────────────────
  const marked = new Set(input.interaction?.highlighted ?? []);
  if (input.interaction?.hover != null) marked.add(input.interaction.hover);
  const markers: SceneNode[] = [];
  for (const i of [...marked].sort((a, b) => a - b)) {
    const p = pts[i];
    if (!p) continue;
    const v = p.value ?? p.c ?? p.hi ?? p.o;
    if (v == null) continue;
    const x = xOf(i);
    markers.push(
      pathNode(`crosshair-${i}`, line({ x, y: PAD.top }, { x, y: PAD.top + plotH }), {
        stroke: { paint: paint(pal, "accent"), width: 1 },
        opacity: 0.3,
      }),
      pathNode(`dot-${i}`, pathFromEllipse(x, yOf(v), 3, 3), { fill: paint(pal, "accent") }),
    );
  }
  if (markers.length) nodes.push(group("markers", markers, { label: "selection" }));

  // ── time labels: first, middle, last ─────────────────────────────────────────────────────────────
  const xLabels: SceneNode[] = [];
  const at = (i: number, align: "left" | "center" | "right"): void => {
    const p = pts[i];
    if (!p) return;
    xLabels.push(
      label(`xlab-${i}`, shortT(p.t), { x: xOf(i), y: h - 4 }, align, "baseline", paint(pal, "muted"), AXIS_LABEL),
    );
  };
  if (n > 0) at(0, "left");
  if (n > 2) at(Math.floor(n / 2), "center");
  if (n > 1) at(n - 1, "right");
  if (xLabels.length) nodes.push(group("time-axis", xLabels, { label: "time axis" }));

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "series" };
  return scene;
}
