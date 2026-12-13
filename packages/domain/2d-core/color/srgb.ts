// THE sRGB TRANSFER FUNCTIONS — the exact piecewise curve, not the 2.2-gamma approximation.
//
// A 2.2 power curve is close enough for a thumbnail but wrong where it matters: the true sRGB curve has
// a LINEAR toe below 0.04045 (encoded), and that toe is what keeps deep shadows from crushing when an
// editor pulls exposure up in linear light and encodes back. Every editor that does light-linear work
// (Photo's exposure adjustment, a future physically-lit render) must decode/encode through these, not a
// hand-rolled `pow(v, 2.2)`, or its results will disagree with what a browser or Photoshop shows for the
// same document.

/** Clamp to the buffer's nominal range. The only clamp most pipelines need — values are otherwise
 *  allowed out of 0..1 in flight (a highlight lifted past 1, pulled back by a later adjustment). */
export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** sRGB transfer function, encoded → linear light. The exact piecewise curve, not the 2.2 approximation:
 *  the linear toe is what keeps deep shadows from crushing when exposure is pulled up. */
export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Linear light → sRGB-encoded. Inverse of {@link srgbToLinear}. */
export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * Rec. 709 luma of an sRGB-encoded pixel — the weighting every "how bright is this" question in an
 * editor uses (the non-separable blend modes, black-and-white mixing, a luminosity mask, a histogram's
 * value channel), so they cannot disagree with each other about what grey is.
 */
export function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
