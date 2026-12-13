/**
 * ONE colour helper for the hand-rolled `<canvas>` widgets and identity glyphs in `deployments/platform/cloudflare/web-app-worker`.
 *
 * Everything hard here — reading a CSS string, weighting luma — belongs to `@commandagi/2d-core` and is
 * delegated to it. What stays is the web-chrome half: taking design tokens off `getComputedStyle` and
 * handing back a CSS string or a byte triple. That is deliberately NOT substrate work; the substrate
 * speaks `Rgba` and leaves stringification to a backend.
 *
 * `mix` is gone: the graph lens was its last caller and that lens blends in `Rgba` now, so keeping a
 * CSS-string blender alive for its own test to exercise would be exactly the orphan this repo has a
 * check for. What remains serves the identity glyphs and the two field views.
 *
 * This replaced seven private parsers across the components tree. Four (the three lenses + GraphCanvas)
 * read `#rgb`/`#rrggbb` and otherwise scraped the first three numbers out of the string, which mis-read
 * `rgb(0 0 0 / 50%)` — it took the `50` as blue — and answered `null` for every CSS named colour. Two
 * more (`physics/FieldSliceView`, `biology/BiologyTrialView`) carried a byte-identical copy of the same
 * scrape in two different per-app directories, which is the duplication `check-component-placement`
 * exists to stop.
 *
 * The three lenses have since left entirely: they compile to a `Scene2D` and the substrate does their
 * blending in `Rgba`, so they never stringify a colour at all. What is left here are the callers that
 * genuinely still hand a CSS string to a canvas or an `ImageData` loop.
 */

import { luma, parseCssColor } from "@commandagi/2d-core/color";

/** Strings we have already complained about, so an unreadable token warns once, not once per frame. */
const warned = new Set<string>();

function readToken(css: string): ReturnType<typeof parseCssColor> {
  const c = parseCssColor(css);
  if (!c && !warned.has(css)) {
    warned.add(css);
    console.warn(`[color] unreadable colour token ${JSON.stringify(css)}`);
  }
  return c;
}

/**
 * A design token as the 0..255 channels an `ImageData` loop wants. The `fallback` is the CALLER's
 * declared default for "this token did not compute" — a real case, since `--accent` resolves to another
 * token string in some cascades — so it is a stated value rather than an invented colour, and it is
 * returned only when the substrate says it cannot read the input.
 */
export function tokenChannels(
  value: string,
  fallback: readonly [number, number, number],
): [number, number, number] {
  const c = readToken(value);
  if (!c) return [fallback[0], fallback[1], fallback[2]];
  return [Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255)];
}

/** The same, in 0..1 — what a shader-ish float loop wants without dividing by 255 at every call site. */
export function tokenChannels01(
  value: string,
  fallback: readonly [number, number, number],
): [number, number, number] {
  const c = readToken(value);
  if (!c) return [fallback[0], fallback[1], fallback[2]];
  return [c[0], c[1], c[2]];
}

/** Pick a readable foreground (#fff or near-black) for a background colour, by Rec. 709 luma. Unreadable
 *  input gets the light foreground: it is the one that stays legible on the neutral panel a glyph falls
 *  back to when no theme colour is set. */
export function contrastOn(background: string): string {
  const c = readToken(background);
  if (!c) return "#ffffff";
  return luma(c[0], c[1], c[2]) > 0.6 ? "#0a0a09" : "#ffffff";
}
