// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
// @raw-canvas-ok: video SCOPES (waveform, vectorscope, histogram) — a MEASUREMENT of the frame drawn
//   for a colourist to read, not part of the document. It has no export path and no parity requirement.
"use client";
import React, { useEffect, useRef } from "react";
import { useTranslations } from "../../messages";

/**
 * Live video scopes — samples the program monitor each frame (throttled) and
 * renders a luma+RGB histogram, a luma waveform, and a chroma vectorscope.
 * Read-only; reads the WebGL preview canvas via drawImage into a scratch surface.
 *
 * The histogram/waveform/vectorscope are measurement instruments (like an audio
 * vectorscope): the RGB channel colors and dark signal backdrop are functional
 * data-viz, not app chrome, so they stay color-coded for legibility while grading.
 */
export function ScopesTab(): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const histRef = useRef<HTMLCanvasElement>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);
  const vecRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const SW = 240,
      SH = 135;
    const WAVE_ROWS = 120;
    const VEC = 160;
    const scratch = document.createElement("canvas");
    scratch.width = SW;
    scratch.height = SH;
    const sctx = scratch.getContext("2d", { willReadFrequently: true })!;
    let raf = 0;
    let last = 0;

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 66) return; // ~15 fps
      last = t;
      const pv = document.querySelector("canvas.preview-canvas") as HTMLCanvasElement | null;
      if (!pv || pv.width === 0) return;
      try {
        sctx.drawImage(pv, 0, 0, SW, SH);
      } catch {
        return;
      }
      const data = sctx.getImageData(0, 0, SW, SH).data;

      const rH = new Float32Array(256),
        gH = new Float32Array(256),
        bH = new Float32Array(256),
        lH = new Float32Array(256);
      const wave = new Uint32Array(SW * WAVE_ROWS);
      const vec = new Uint32Array(VEC * VEC);
      let sumU = 0,
        sumV = 0,
        count = 0;
      const VC = VEC / 2,
        VS = 110;

      for (let i = 0, px = 0; i < data.length; i += 4, px++) {
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2];
        rH[r]++;
        gH[g]++;
        bH[b]++;
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        lH[Math.min(255, lum | 0)]++;
        // waveform: column x, row by luma
        const x = px % SW;
        const wy = Math.min(WAVE_ROWS - 1, ((1 - lum / 255) * (WAVE_ROWS - 1)) | 0);
        wave[wy * SW + x]++;
        // vectorscope: YUV chroma
        const rn = r / 255,
          gn = g / 255,
          bn = b / 255;
        const u = -0.14713 * rn - 0.28886 * gn + 0.436 * bn;
        const v = 0.615 * rn - 0.51499 * gn - 0.10001 * bn;
        sumU += u;
        sumV += v;
        count++;
        const vx = (VC + u * VS) | 0;
        const vy = (VC - v * VS) | 0;
        if (vx >= 0 && vx < VEC && vy >= 0 && vy < VEC) vec[vy * VEC + vx]++;
      }

      drawHistogram(histRef.current, rH, gH, bH, lH);
      drawGrid(waveRef.current, wave, SW, WAVE_ROWS, 120, "wave");
      drawVectorscope(vecRef.current, vec, VEC);
      (window as unknown as { __veditScopeData?: unknown }).__veditScopeData = {
        luma: Array.from(lH),
        r: Array.from(rH),
        g: Array.from(gH),
        b: Array.from(bH),
        avgU: count ? sumU / count : 0,
        avgV: count ? sumV / count : 0,
      };
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="flex flex-col gap-2 pb-1">
      <figure className="m-0">
        <figcaption className="text-muted pb-1 text-[10.5px]">{t("histogram")}</figcaption>
        <canvas ref={histRef} className="block h-[90px] w-full bg-black" />
      </figure>
      <figure className="m-0">
        <figcaption className="text-muted pb-1 text-[10.5px]">{t("waveform")}</figcaption>
        <canvas ref={waveRef} className="block h-[90px] w-full bg-black" />
      </figure>
      <figure className="m-0">
        <figcaption className="text-muted pb-1 text-[10.5px]">{t("vectorscope")}</figcaption>
        <canvas ref={vecRef} className="mx-auto block aspect-square w-[160px] bg-black" />
      </figure>
    </div>
  );
}

function setupCanvas(
  cv: HTMLCanvasElement | null,
  h: number,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!cv) return null;
  const w = cv.clientWidth || 260;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = w * dpr;
  cv.height = h * dpr;
  cv.style.height = `${h}px`;
  const ctx = cv.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawHistogram(
  cv: HTMLCanvasElement | null,
  r: Float32Array,
  g: Float32Array,
  b: Float32Array,
  l: Float32Array,
): void {
  const s = setupCanvas(cv, 120);
  if (!s) return;
  const { ctx, w, h } = s;
  ctx.fillStyle = "#05070b";
  ctx.fillRect(0, 0, w, h);
  let max = 1;
  for (let i = 2; i < 254; i++) max = Math.max(max, r[i], g[i], b[i], l[i]);
  const plot = (arr: Float32Array, color: string, op: GlobalCompositeOperation) => {
    ctx.globalCompositeOperation = op;
    ctx.fillStyle = color;
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const bh = Math.min(h, (arr[i] / max) * h);
      ctx.fillRect(x, h - bh, Math.max(1, w / 256), bh);
    }
  };
  plot(r, "rgba(255,60,60,0.7)", "lighter");
  plot(g, "rgba(60,255,90,0.7)", "lighter");
  plot(b, "rgba(80,120,255,0.7)", "lighter");
  plot(l, "rgba(220,225,235,0.35)", "source-over");
  ctx.globalCompositeOperation = "source-over";
}

function drawGrid(
  cv: HTMLCanvasElement | null,
  grid: Uint32Array,
  cols: number,
  rows: number,
  hCss: number,
  kind: "wave",
): void {
  void kind;
  const s = setupCanvas(cv, hCss);
  if (!s) return;
  const { ctx, w, h } = s;
  let maxCount = 1;
  for (let i = 0; i < grid.length; i++) if (grid[i] > maxCount) maxCount = grid[i];
  const out = ctx.createImageData(cols, rows);
  for (let i = 0; i < grid.length; i++) {
    const val = Math.min(255, (grid[i] / maxCount) * 255 * 3);
    out.data[i * 4] = val * 0.5;
    out.data[i * 4 + 1] = val;
    out.data[i * 4 + 2] = val * 0.5;
    out.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement("canvas");
  tmp.width = cols;
  tmp.height = rows;
  tmp.getContext("2d")!.putImageData(out, 0, 0);
  ctx.fillStyle = "#05070b";
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, w, h);
}

function drawVectorscope(cv: HTMLCanvasElement | null, vec: Uint32Array, size: number): void {
  if (!cv) return;
  const w = cv.clientWidth || 200;
  const s = setupCanvas(cv, w); // square
  if (!s) return;
  const { ctx, h } = s;
  ctx.fillStyle = "#05070b";
  ctx.fillRect(0, 0, w, h);

  // Density scatter.
  let maxCount = 1;
  for (let i = 0; i < vec.length; i++) if (vec[i] > maxCount) maxCount = vec[i];
  const out = ctx.createImageData(size, size);
  for (let i = 0; i < vec.length; i++) {
    const val = Math.min(255, (vec[i] / maxCount) * 255 * 4);
    out.data[i * 4] = val;
    out.data[i * 4 + 1] = val * 0.85;
    out.data[i * 4 + 2] = val * 0.6;
    out.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement("canvas");
  tmp.width = size;
  tmp.height = size;
  tmp.getContext("2d")!.putImageData(out, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(tmp, 0, 0, w, h);
  ctx.globalCompositeOperation = "source-over";

  // Graticule: circle + crosshair + skin-tone line (~123°).
  const cx = w / 2,
    cy = h / 2,
    rad = Math.min(cx, cy) - 3;
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - rad, cy);
  ctx.lineTo(cx + rad, cy);
  ctx.moveTo(cx, cy - rad);
  ctx.lineTo(cx, cy + rad);
  ctx.stroke();
  ctx.strokeStyle = "rgba(245,215,110,0.4)";
  const a = (123 * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * rad, cy - Math.sin(a) * rad);
  ctx.stroke();
}
