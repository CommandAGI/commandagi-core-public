"use client";

/**
 * The tone curve (Photoshop's Curves, Lightroom's point curve): the histogram behind a square, the curve through its
 * points. Click to add a point, drag a point to move it, drag a middle point out of the box to remove it; a focused
 * point moves with the arrow keys (Shift ×10) and goes with Delete. One gesture is one `onCommit`.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { evalCurve, type Curve, type CurvePoint } from "../photo/adjust";
import { Histogram, type HistogramData } from "./Histogram";
import { useTranslations } from "../photo/messages";

const OUT = 0.12;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 1000) / 1000;

export function CurveEditor({
  curve,
  onChange,
  onCommit,
  histogram,
  channel,
  stroke = "currentColor",
}: {
  curve: Curve;
  onChange: (c: Curve) => void;
  onCommit?: (c: Curve) => void;
  histogram?: HistogramData | null;
  channel?: "r" | "g" | "b";
  stroke?: string;
}) {
  const t = useTranslations("editors.photo.studio");
  const box = useRef<SVGSVGElement>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const drag = useRef<{ index: number; pointer: number; points: CurvePoint[]; removed: boolean } | null>(null);
  const points = curve.points;

  const at = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height] as const;
  };
  /** The points with point `i` at (x, y), kept between its neighbours; the end points move only up and down. */
  const moved = (list: readonly CurvePoint[], i: number, x: number, y: number): CurvePoint[] => {
    const next = list.map((p) => [p[0], p[1]] as CurvePoint);
    const last = list.length - 1;
    const lo = i === 0 ? 0 : list[i - 1]![0] + 0.01, hi = i === last ? 1 : list[i + 1]![0] - 0.01;
    next[i] = [i === 0 ? list[0]![0] : i === last ? list[last]![0] : round(Math.min(hi, Math.max(lo, x))), round(clamp01(y))];
    return next;
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const [x, y] = at(e);
    let index = points.findIndex((p) => Math.hypot((p[0] - x) * 1.0, p[1] - y) < 0.05);
    let list: CurvePoint[] = points.map((p) => [p[0], p[1]] as CurvePoint);
    if (index < 0) {
      // A click on the curve's own line adds a point there; elsewhere, where the pointer is.
      const cx = clamp01(x);
      index = list.findIndex((p) => p[0] > cx);
      if (index <= 0) return;
      list.splice(index, 0, [round(cx), round(clamp01(Math.abs(evalCurve(curve, cx) - y) < 0.04 ? evalCurve(curve, cx) : y))]);
      onChange({ ...curve, points: list });
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { index, pointer: e.pointerId, points: list, removed: false };
    setFocus(index);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const [x, y] = at(e);
    const middle = d.index > 0 && d.index < d.points.length - 1;
    const out = middle && (x < -OUT || x > 1 + OUT || y < -OUT || y > 1 + OUT);
    d.removed = out;
    onChange({ ...curve, points: out ? d.points.filter((_, i) => i !== d.index) : moved(d.points, d.index, x, y) });
  };
  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (d.removed) setFocus(null);
    onCommit?.(curve);
  };
  const onKey = (i: number) => (e: KeyboardEvent<SVGCircleElement>) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const [x, y] = points[i]!;
    let next: CurvePoint[] | null = null;
    if (e.key === "ArrowUp") next = moved(points, i, x, y + step);
    else if (e.key === "ArrowDown") next = moved(points, i, x, y - step);
    else if (e.key === "ArrowLeft") next = moved(points, i, x - step, y);
    else if (e.key === "ArrowRight") next = moved(points, i, x + step, y);
    else if ((e.key === "Delete" || e.key === "Backspace") && i > 0 && i < points.length - 1) {
      next = points.filter((_, j) => j !== i);
      setFocus(null);
    }
    if (!next) return;
    e.preventDefault();
    const c = { ...curve, points: next };
    onChange(c);
    onCommit?.(c);
  };

  let d = "";
  for (let i = 0; i <= 64; i++) {
    const x = i / 64;
    d += `${i ? " L" : "M"}${(x * 100).toFixed(2)},${((1 - clamp01(evalCurve(curve, x))) * 100).toFixed(2)}`;
  }
  return (
    <div className="relative aspect-square w-full select-none" data-curve-editor="">
      {histogram !== undefined && (
        <Histogram data={histogram} channel={channel} className="text-text-soft pointer-events-none absolute inset-0 h-full w-full" />
      )}
      <svg
        ref={box}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="border-line absolute inset-0 h-full w-full touch-none overflow-visible border"
        role="group"
        aria-label={t("curve")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {[25, 50, 75].map((g) => (
          <g key={g} className="stroke-line" strokeWidth={0.4} vectorEffect="non-scaling-stroke">
            <line x1={g} y1={0} x2={g} y2={100} vectorEffect="non-scaling-stroke" />
            <line x1={0} y1={g} x2={100} y2={g} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        <line x1={0} y1={100} x2={100} y2={0} className="stroke-line-strong" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" stroke={stroke} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        {points.map(([x, y], i) => (
          <circle
            key={i}
            cx={x * 100}
            cy={(1 - y) * 100}
            r={2.2}
            tabIndex={0}
            role="slider"
            aria-label={t("curvePoint", { n: i + 1, input: Math.round(x * 255), output: Math.round(y * 255) })}
            aria-valuenow={Math.round(y * 255)}
            aria-valuemin={0}
            aria-valuemax={255}
            data-curve-point={i}
            onFocus={() => setFocus(i)}
            onKeyDown={onKey(i)}
            className={focus === i ? "fill-text stroke-accent outline-none" : "fill-panel stroke-text outline-none"}
            strokeWidth={1.2}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}
