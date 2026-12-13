/**
 * The glance renderer (docs/optimization.md § rendering): a short text drawn as the reader meets it, by our own 2D
 * renderer (2d-core's reference backend, real glyph outlines from Liberation Sans in the repository) into a PNG. A
 * sign is drawn at the pixel size the eye resolves at its distance (optimize.js glancePixels: one pixel per
 * arcminute), so a comprehension judge sees it as blurred as a reader does; a post is drawn at its feed size.
 *
 * Deterministic: the same text and format give the same bytes (the reference backend is the conformance suite's).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutText } from "../../domain/2d-core/text/layout.ts";
import { fontFileMetricsProvider, parseFont } from "../../domain/2d-core/text/fontFile.ts";
import { emptyScene, pathNode, solid, textNode } from "../../domain/2d-core/2d/scene.ts";
import { pathFromRect } from "../../domain/2d-core/2d/geometry.ts";
import { DRAFT_POLICY } from "../../domain/2d-core/2d/runtime.ts";
import { renderSceneToSurface } from "../../domain/2d-core/2d/backends/reference.ts";
import { encodePng } from "../../domain/2d-core/image/codec/png.ts";
import { rectOfSize } from "../../domain/2d-core/image/region.ts";
import { defaultDescriptor, withExtent } from "../../domain/2d-core/image/surface.ts";

const FONT_FILE = fileURLToPath(new URL("../../applets/paint/fonts/LiberationSans-Bold.ttf", import.meta.url));
export const GLANCE_FONT = "Liberation Sans Bold";
let provider: ReturnType<typeof fontFileMetricsProvider> | null = null;
let parsed: ReturnType<typeof parseFont> | null = null;
let family = "";
function fontProvider() {
  if (!provider) {
    parsed = parseFont(new Uint8Array(readFileSync(FONT_FILE)));
    family = parsed.family;
    provider = fontFileMetricsProvider(parsed);
  }
  return provider;
}

/**
 * The characters of `text` the face has no glyph for (white space aside). A render of them is not the text: the
 * runner never shows it to a judge (Liberation Sans has Latin, Greek and Cyrillic, and no Chinese).
 */
export function missingGlyphs(text: string): string[] {
  fontProvider();
  return [...new Set([...String(text)].filter((ch) => !/\s/.test(ch) && !parsed!.cmap.map.get(ch.codePointAt(0)!)))];
}

const rgb = (hex: string): [number, number, number, number] => {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};

export interface GlanceFormat {
  seconds: number;
  distanceM: number;
  letterHeightMm: number;
  foreground: string;
  background: string;
}

/**
 * The text's layout in millimetres on the sign: lines as the text's own line breaks give them, a cap height of
 * `letterHeightMm` (Liberation Sans's cap height is 0.729 em), a margin of one letter height.
 */
export function signLayout(text: string, format: GlanceFormat) {
  const em = format.letterHeightMm / 0.729;
  const lines = String(text).split("\n");
  const plan = layoutText(
    {
      runs: [{ text: lines.join("\n"), style: { font: { family: family || GLANCE_FONT, weight: 700, style: "normal" }, sizePx: em, color: rgb(format.foreground) } }],
      align: "center",
      direction: "ltr",
      verticalAlign: "top",
      overflow: "visible",
    } as never,
    { provider: fontProvider() } as never,
  ) as any;
  const textW = Math.max(...(plan.lines ?? []).map((l: any) => l.width ?? 0), em);
  const textH = plan.height ?? lines.length * em * 1.2;
  const margin = format.letterHeightMm;
  return { plan, em, widthMm: textW + 2 * margin, heightMm: textH + 2 * margin, margin, textW, textH };
}

/** A PNG of the text at `width` x `height` pixels (the sign's whole face scaled into it). */
export function renderGlance(text: string, format: GlanceFormat, pixels?: { width: number; height: number }) {
  const lay = signLayout(text, format);
  const W = pixels?.width ?? Math.round(lay.widthMm);
  const scale = W / lay.widthMm;
  const H = pixels?.height ?? Math.max(1, Math.round(lay.heightMm * scale));
  const scene = emptyScene({ x: 0, y: 0, width: lay.widthMm, height: lay.heightMm }) as any;
  scene.unit = "px";
  scene.background = solid(rgb(format.background));
  scene.nodes.push(pathNode("face", pathFromRect({ x: 0, y: 0, width: lay.widthMm, height: lay.heightMm }), { fill: solid(rgb(format.background)) }));
  scene.nodes.push(textNode("text", lay.plan, { x: lay.margin, y: lay.margin }, { fill: solid(rgb(format.foreground)) }));
  const result = renderSceneToSurface(
    scene,
    { region: rectOfSize(lay.widthMm, lay.heightMm), scale, target: withExtent(defaultDescriptor(0, 0), 0, 0), policy: DRAFT_POLICY } as never,
    { image: () => null } as never,
  ) as any;
  return { png: encodePng(result.surface), width: result.surface.width ?? W, height: result.surface.height ?? H, widthMm: lay.widthMm, heightMm: lay.heightMm, font: GLANCE_FONT, renderer: "2d-core reference" };
}
