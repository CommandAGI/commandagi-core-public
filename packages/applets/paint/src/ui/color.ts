/**
 * PURE COLOR MATH — HSV ⇄ RGB ⇄ hex, over the same 0..1 straight-alpha RGB {@link ../brush.StrokeParams}
 * expects. No DOM, no React: this is what `ColorWheel.tsx` and `ColorPanel.tsx` render around, and what
 * `color.test.ts` exercises directly (the "obvious pure-logic seam" this package's UI can test without a
 * browser).
 *
 * `h` is degrees 0..360, `s`/`v` are 0..1. RGB channels are 0..1 (never 0..255) so a picked color plugs
 * straight into `StrokeParams.color` / `FillLayerParams.color` with no rescale at the call site.
 */

import { formatHex6, parseCssColor } from "@commandagi/2d-core/color";

export interface Hsv {
  h: number;
  s: number;
  v: number;
}

export type Rgb = readonly [number, number, number];

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** Wrap a hue into [0, 360). */
export function wrapHue(h: number): number {
  const m = h % 360;
  return m < 0 ? m + 360 : m;
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hue = wrapHue(h);
  const sat = clamp01(s);
  const val = clamp01(v);
  const c = val * sat;
  const hp = hue / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = val - c;
  return [r + m, g + m, b + m];
}

export function rgbToHsv([r, g, b]: Rgb): Hsv {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return { h: wrapHue(h), s: max === 0 ? 0 : d / max, v: max };
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${formatHex6([clamp01(r), clamp01(g), clamp01(b), 1])}`;
}

/** Reads the hex field. The `#` stays optional (people paste `c2704a`), but everything past that is the
 *  substrate's parser, so the field now also accepts `rgb()`, `hsl()` and the CSS colour names for free.
 *  Alpha is dropped: {@link Rgb} is opaque and this package's opacity is a separate brush parameter.
 *  Still `null` for anything unreadable, never a silent black — a wrong guess in a free-typed field is
 *  worse than refusing it. */
export function hexToRgb(hex: string): Rgb | null {
  const t = hex.trim();
  const c = parseCssColor(t) ?? (t.startsWith("#") ? null : parseCssColor(`#${t}`));
  return c ? [c[0], c[1], c[2]] : null;
}

export function rgbToRgb255([r, g, b]: Rgb): [number, number, number] {
  return [Math.round(clamp01(r) * 255), Math.round(clamp01(g) * 255), Math.round(clamp01(b) * 255)];
}
