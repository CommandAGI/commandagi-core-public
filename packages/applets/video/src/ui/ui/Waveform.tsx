// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
"use client";
import React, { useEffect, useRef } from "react";

interface Props {
  peaks: Float32Array;
  width: number;
  height: number;
  color: string;
  /** Fraction of the source [0..1] where this clip begins. */
  startFrac: number;
  /** Fraction of the source [0..1] where this clip ends. */
  endFrac: number;
}

/** Renders a slice of a precomputed peak array into a canvas. */
export function Waveform({
  peaks,
  width,
  height,
  color,
  startFrac,
  endFrac,
}: Props): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;

    const n = peaks.length;
    const from = Math.floor(startFrac * n);
    const to = Math.max(from + 1, Math.floor(endFrac * n));
    const span = to - from;
    const mid = h / 2;

    for (let x = 0; x < w; x++) {
      const i0 = from + Math.floor((x / w) * span);
      const i1 = from + Math.floor(((x + 1) / w) * span);
      let peak = 0;
      for (let i = i0; i < Math.max(i0 + 1, i1) && i < n; i++) {
        if (peaks[i] > peak) peak = peaks[i];
      }
      const barH = Math.max(1, peak * (h - 2));
      ctx.fillRect(x, mid - barH / 2, 1, barH);
    }
  }, [peaks, width, height, color, startFrac, endFrac]);

  return <canvas ref={ref} className="waveform" style={{ width, height }} />;
}
