/**
 * LOCAL CONTRAST — Lightroom's Texture and Clarity, the two develop sliders that read a pixel's neighbourhood.
 *
 * Both compare a pixel's luminance with the luminance around it and push the difference: Clarity against a wide
 * neighbourhood (the midtone contrast of shapes), weighted to the midtones so it does not clip the ends; Texture
 * against a band of fine detail (a small blur minus a larger one), so skin and stone gain grain without the noise of
 * single pixels. The change is added to each channel alike, so the hue stays.
 *
 * The radii are fractions of the document's long edge, so the look is the same at any preview scale; `localReach`
 * says how far they read, in document pixels (the operator's `support`, so a tiled render inflates by it).
 */

import { luma } from "@commandagi/2d-core/color";

/** The radii (standard deviations, document pixels) Clarity and Texture read at. */
export function localRadii(extent: { width: number; height: number }): { clarity: number; textureFine: number; textureCoarse: number } {
  const long = Math.max(extent.width, extent.height);
  const coarse = Math.max(1.5, long * 0.0025);
  return { clarity: Math.max(3, long * 0.01), textureFine: coarse / 3, textureCoarse: coarse };
}

/** How far Texture and Clarity read, in document pixels (0 when both are at zero). */
export function localReach(texture: number, clarity: number, extent: { width: number; height: number }): number {
  if (!texture && !clarity) return 0;
  const r = localRadii(extent);
  return Math.ceil(3 * (clarity ? r.clarity : r.textureCoarse)) + 1;
}

/** A Gaussian of standard deviation `sigma`, as three box passes each way (within a few percent of the true one). */
export function blurChannel(a: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.3) return a;
  // Box widths whose three passes have variance sigma² (Kovesi).
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4));
  let src = Float32Array.from(a), tmp = new Float32Array(a.length);
  for (let i = 0; i < 3; i++) {
    const r = ((i < m ? wl : wl + 2) - 1) / 2;
    boxH(src, tmp, w, h, r);
    boxV(tmp, src, w, h, r);
  }
  return src;
}

function boxH(src: Float32Array, out: Float32Array, w: number, h: number, r: number): void {
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += x >= 0 && x < w ? src[row + x]! : 0;
    for (let x = 0; x < w; x++) {
      out[row + x] = acc / n;
      const add = x + r + 1, sub = x - r;
      if (add < w) acc += src[row + add]!;
      if (sub >= 0) acc -= src[row + sub]!;
    }
  }
}

function boxV(src: Float32Array, out: Float32Array, w: number, h: number, r: number): void {
  const n = 2 * r + 1;
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += y >= 0 && y < h ? src[y * w + x]! : 0;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      const add = y + r + 1, sub = y - r;
      if (add < h) acc += src[add * w + x]!;
      if (sub >= 0) acc -= src[sub * w + x]!;
    }
  }
}

/**
 * Texture and Clarity on straight-alpha float samples, in place. `texture` and `clarity` are -100..100; `scale` is device
 * pixels per document pixel. Transparent samples are left as they are and do not count in a neighbourhood.
 */
export function applyLocalContrast(data: Float32Array, w: number, h: number, texture: number, clarity: number, scale: number, extent: { width: number; height: number }): void {
  if (!texture && !clarity) return;
  const r = localRadii(extent);
  const n = w * h;
  const L = new Float32Array(n), A = new Float32Array(n), LA = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, Math.min(1, data[i * 4 + 3]!));
    A[i] = a;
    L[i] = luma(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    LA[i] = L[i]! * a;
  }
  // A neighbourhood's mean luminance, weighted by coverage (an edge does not pull in the transparent outside).
  const mean = (sigma: number) => {
    const num = blurChannel(LA, w, h, sigma * scale), den = blurChannel(A, w, h, sigma * scale);
    return num.map((v, i) => (den[i]! > 1e-6 ? v / den[i]! : L[i]!));
  };
  const delta = new Float32Array(n);
  if (clarity) {
    const wide = mean(r.clarity), k = (clarity / 100) * 0.8;
    for (let i = 0; i < n; i++) {
      const l = L[i]!, mid = 1 - (2 * l - 1) * (2 * l - 1);
      delta[i] = delta[i]! + (l - wide[i]!) * k * Math.max(0, mid);
    }
  }
  if (texture) {
    const fine = mean(r.textureFine), coarse = mean(r.textureCoarse), k = (texture / 100) * 1.5;
    for (let i = 0; i < n; i++) delta[i] = delta[i]! + (fine[i]! - coarse[i]!) * k;
  }
  for (let i = 0; i < n; i++) {
    if (A[i]! <= 0 || !delta[i]) continue;
    const d = delta[i]!;
    data[i * 4] = data[i * 4]! + d;
    data[i * 4 + 1] = data[i * 4 + 1]! + d;
    data[i * 4 + 2] = data[i * 4 + 2]! + d;
  }
}
