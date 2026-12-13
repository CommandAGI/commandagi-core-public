"use client";

/**
 * Levels (Photoshop): the histogram over the input bar with its black, grey and white handles, their values under it
 * (0–255, the grey as gamma), then the output bar with its two handles. A handle drags; its field takes a typed value.
 */

import { useRef, type PointerEvent, type ReactNode } from "react";
import { NumberField } from "@commandagi/appkit-ui/studio/creative";
import type { JsonSchema } from "@commandagi/appkit-ui/operations";
import type { Adjustment } from "../photo/adjust";
import { Histogram, type HistogramData } from "./Histogram";
import { useTranslations } from "../photo/messages";

type Levels = Extract<Adjustment, { type: "levels" }>;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Where the grey handle sits between black and white for a gamma (Photoshop's: gamma 1 is the middle). */
const greyAt = (l: Levels) => l.inBlack + (l.inWhite - l.inBlack) * Math.pow(0.5, l.gamma);
const gammaAt = (l: Levels, x: number, min: number, max: number) => {
  const f = clamp((x - l.inBlack) / Math.max(1e-6, l.inWhite - l.inBlack), 0.01, 0.99);
  return clamp(Math.log(f) / Math.log(0.5), min, max);
};
/** The least distance between the black and the white handle: the two never meet. */
const GAP = 0.02;
const GAMMA_STEP = 0.01;

export function LevelsEditor({
  levels,
  onChange,
  onCommit,
  histogram,
  bounds,
}: {
  levels: Levels;
  onChange: (l: Levels) => void;
  onCommit?: (l: Levels) => void;
  histogram: HistogramData | null;
  /** A field's schema in the Levels declaration: the handles and the fields stay inside its bounds. */
  bounds: (field: keyof Levels & string) => JsonSchema;
}) {
  const t = useTranslations("editors.photo.studio");
  const channel = levels.channel === "rgb" ? undefined : levels.channel;
  const set = (patch: Partial<Levels>) => ({ ...levels, ...patch });
  const v255 = (v: number) => Math.round(v * 255);
  const range = (field: keyof Levels & string): [number, number] => [bounds(field).minimum ?? 0, bounds(field).maximum ?? 1];
  const [inMin] = range("inBlack");
  const [, inMax] = range("inWhite");
  const [outBlackMin, outBlackMax] = range("outBlack");
  const [outWhiteMin, outWhiteMax] = range("outWhite");
  // Gamma is above its declared lower bound, by one step of its field.
  const gammaMin = (bounds("gamma").exclusiveMinimum ?? 0) + GAMMA_STEP;
  const gammaMax = bounds("gamma").maximum ?? 10;
  const field = (label: string, value: number, apply: (v: number) => Levels, opts: { min: number; max: number; step?: number; precision?: number }) => (
    <NumberField
      aria-label={label}
      value={value}
      min={opts.min}
      max={opts.max}
      step={opts.step ?? 1}
      precision={opts.precision ?? 0}
      width={48}
      onChange={(v) => onChange(apply(v))}
      onCommit={(v) => onCommit?.(apply(v))}
    />
  );
  return (
    <div className="flex flex-col gap-1.5" data-levels-editor="">
      <div className="border-line relative h-24 w-full border">
        <Histogram data={histogram} channel={channel} className="text-text-soft absolute inset-0 h-full w-full" />
      </div>
      <Bar
        label={t("inputLevels")}
        handles={[
          { id: "black", at: levels.inBlack, tone: "black", move: (x) => set({ inBlack: clamp(x, inMin, levels.inWhite - GAP) }) },
          { id: "grey", at: greyAt(levels), tone: "grey", move: (x) => set({ gamma: Number(gammaAt(levels, x, gammaMin, gammaMax).toFixed(2)) }) },
          { id: "white", at: levels.inWhite, tone: "white", move: (x) => set({ inWhite: clamp(x, levels.inBlack + GAP, inMax) }) },
        ]}
        onChange={onChange}
        onCommit={onCommit}
      />
      <div className="flex justify-between">
        {field(t("inputBlack"), v255(levels.inBlack), (v) => set({ inBlack: clamp(v / 255, inMin, levels.inWhite - GAP) }), { min: v255(inMin), max: v255(inMax - GAP) })}
        {field(t("gamma"), levels.gamma, (v) => set({ gamma: v }), { min: gammaMin, max: gammaMax, step: GAMMA_STEP, precision: 2 })}
        {field(t("inputWhite"), v255(levels.inWhite), (v) => set({ inWhite: clamp(v / 255, levels.inBlack + GAP, inMax) }), { min: v255(inMin + GAP), max: v255(inMax) })}
      </div>
      <div className="text-text-soft pt-1 text-[11.5px]">{t("outputLevels")}</div>
      <Bar
        label={t("outputLevels")}
        gradient
        handles={[
          { id: "black", at: levels.outBlack, tone: "black", move: (x) => set({ outBlack: clamp(x, outBlackMin, outBlackMax) }) },
          { id: "white", at: levels.outWhite, tone: "white", move: (x) => set({ outWhite: clamp(x, outWhiteMin, outWhiteMax) }) },
        ]}
        onChange={onChange}
        onCommit={onCommit}
      />
      <div className="flex justify-between">
        {field(t("outputBlack"), v255(levels.outBlack), (v) => set({ outBlack: clamp(v / 255, outBlackMin, outBlackMax) }), { min: v255(outBlackMin), max: v255(outBlackMax) })}
        {field(t("outputWhite"), v255(levels.outWhite), (v) => set({ outWhite: clamp(v / 255, outWhiteMin, outWhiteMax) }), { min: v255(outWhiteMin), max: v255(outWhiteMax) })}
      </div>
    </div>
  );
}

interface Handle {
  id: string;
  at: number;
  tone: "black" | "grey" | "white";
  move: (x: number) => Levels;
}

function Bar({ label, handles, gradient, onChange, onCommit }: { label: string; handles: Handle[]; gradient?: boolean; onChange: (l: Levels) => void; onCommit?: (l: Levels) => void }): ReactNode {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; pointer: number; last: Levels | null } | null>(null);
  const x = (e: { clientX: number }) => {
    const r = bar.current!.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const p = x(e);
    const handle = handles.reduce((a, b) => (Math.abs(b.at - p) < Math.abs(a.at - p) ? b : a));
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { handle, pointer: e.pointerId, last: null };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    d.last = d.handle.move(x(e));
    onChange(d.last);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (d.last) onCommit?.(d.last);
  };
  return (
    <div ref={bar} role="group" aria-label={label} className="relative h-3.5 w-full cursor-pointer touch-none" onPointerDown={down} onPointerMove={move} onPointerUp={up}>
      <span
        className="absolute inset-x-0 top-0 h-1.5 rounded-sm"
        style={{ background: gradient ? "linear-gradient(90deg, #000, #fff)" : "var(--line)" }}
      />
      {handles.map((h) => (
        <span
          key={h.id}
          aria-hidden
          data-level-handle={h.id}
          className="absolute top-1 -translate-x-1/2"
          style={{
            left: `${h.at * 100}%`,
            width: 0,
            height: 0,
            borderLeft: "5px solid transparent",
            borderRight: "5px solid transparent",
            borderBottom: `8px solid ${h.tone === "black" ? "#111" : h.tone === "grey" ? "#888" : "#f4f4f4"}`,
            filter: "drop-shadow(0 0 0.5px var(--text-soft))",
          }}
        />
      ))}
    </div>
  );
}
