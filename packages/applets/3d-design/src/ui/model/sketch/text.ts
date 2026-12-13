/**
 * Text-outline support: convert glyph outlines into closed 2D contours that can be inserted into a
 * sketch and extruded into solids.
 *
 * The font parsing and the curve flattening are `@commandagi/2d-core`'s. This file used to carry
 * `opentype.js` plus its own cubic and quadratic tessellators — a second font stack in a repo whose
 * 2D substrate already parses TrueType `glyf` and CFF Type 2 charstrings with no dependency at all,
 * and whose `flattenSubPath` picks its step count from the curve rather than using a fixed eight for
 * everything from a comma to a capital O.
 *
 * What is genuinely CAD and stays: the Y FLIP (font space is y-down, sketch space is y-up mm) and the
 * WINDING that survives it. A glyph's outer contour and its holes are distinguished only by winding
 * direction, so command order is preserved end to end — reversing a contour here turns the counter of
 * an 'o' into a second disc.
 */
import { parseFont, glyphPath, type ParsedFont } from "@commandagi/2d-core/text";
import { flattenSubPath } from "@commandagi/2d-core/2d/geometry";
import type { Vec2 } from "../../kernel/geom";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import { insertPoint, insertLine } from "./edit";
import { loadSketchFont } from "./fonts";
import { newSketchId } from "@commandagi/2d-core/sketch";
import { makeSketchRecords } from "./makers";

/**
 * How finely a curve is flattened, in FONT UNITS at the size being extruded.
 *
 * A tolerance rather than a step count: `flattenSubPath` spends segments where the curve actually
 * bends, so a straight-ish shoulder costs two points and a tight counter costs a dozen. The fixed
 * eight-per-curve this replaced spent the same on both, which under-resolved small round letters and
 * over-resolved everything else — and every point becomes a sketch point and a constraint.
 */
const FLATTEN_TOLERANCE_FRACTION = 0.004;

/** Module-level cache so repeated loads of the same font reuse one fetch. */
let cachedUrl: string | null = null;
let cachedFont: Promise<ParsedFont> | null = null;

/**
 * Fetch and parse a TTF (with no URL, the default bundled typeface). The promise is cached per-URL so repeated calls reuse the in-flight or
 * resolved font. Throws a clear Error if the fetch or the parse fails — a font that will not parse is
 * refused BY NAME by the substrate's parser (WOFF, CFF2 variable fonts, bitmap-only faces and the
 * cmap formats it does not read all say which they are), and that message is passed through rather
 * than flattened into "could not load".
 */
export function loadFont(url?: string): Promise<ParsedFont> {
  // No URL: the default of the typefaces this package ships (./fonts.ts); nothing is fetched from a CDN.
  if (url === undefined) return loadSketchFont();
  if (cachedFont && cachedUrl === url) return cachedFont;
  cachedUrl = url;
  cachedFont = (async () => {
    let buffer: ArrayBuffer;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      buffer = await res.arrayBuffer();
    } catch (err) {
      // Reset cache so a later call can retry.
      cachedFont = null;
      cachedUrl = null;
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to load font from ${url}: ${msg}`);
    }
    try {
      return parseFont(new Uint8Array(buffer));
    } catch (err) {
      cachedFont = null;
      cachedUrl = null;
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to parse font from ${url}: ${msg}`);
    }
  })();
  return cachedFont;
}

/**
 * Convert `text` at `size` into an array of CLOSED contours: `Vec2[]` in sketch units, baseline at
 * y = 0, left edge at x = 0, y UP.
 *
 * Advances come from the font's own `advances` table in design units, scaled by `size / unitsPerEm` —
 * the same arithmetic `glyphPath` uses, so a glyph's outline and the pen position that follows it
 * cannot disagree. No kerning: a sketch this becomes a solid, and pair adjustments would make the
 * extruded geometry depend on a table the sketch does not record.
 */
export function textToContours(font: ParsedFont, text: string, size: number): Vec2[][] {
  const contours: Vec2[][] = [];
  const scale = size / font.unitsPerEm;
  const tolerance = Math.max(1e-6, size * FLATTEN_TOLERANCE_FRACTION);
  let penX = 0;

  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    const glyphId = font.cmap.map.get(cp);
    // A codepoint the face does not carry contributes NO geometry and no advance. Extruding .notdef
    // would put a rectangle in the solid, which reads as a design decision rather than a missing glyph.
    if (glyphId === undefined) continue;

    for (const sp of glyphPath(font, glyphId, size).subpaths) {
      const pts = flattenSubPath(sp, tolerance);
      // The flip is here and nowhere else: font space is y-down, sketch space is y-up.
      const contour: Vec2[] = pts.map((v) => [penX + v.x, -v.y] as Vec2);
      // `flattenSubPath` repeats the start point to close the ring; `insertTextIntoSketch` closes the
      // loop itself, so a duplicated final vertex would become a zero-length line and a degenerate
      // constraint.
      const n = contour.length;
      if (n >= 2) {
        const f = contour[0]!;
        const l = contour[n - 1]!;
        if (Math.abs(f[0] - l[0]) < 1e-6 && Math.abs(f[1] - l[1]) < 1e-6) contour.pop();
      }
      if (contour.length >= 3) contours.push(contour);
    }
    penX += (font.advances[glyphId] ?? 0) * scale;
  }

  return contours;
}

/**
 * Insert each contour into `sketch` as a closed loop of line segments. Points
 * are added in order and connected sequentially, with a final segment from the
 * last point back to the first. Mutates `sketch` in place.
 */
/** Shift all contours so their combined bounding box is centered on the origin. */
export function centerContours(contours: Vec2[][]): Vec2[][] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of contours) {
    for (const [x, y] of c) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return contours;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return contours.map((c) => c.map(([x, y]) => [x - cx, y - cy] as Vec2));
}

export function insertTextIntoSketch(sketch: Sketch, contours: Vec2[][]): void {
  for (const contour of contours) {
    if (contour.length < 3) continue;
    const ids = contour.map(([x, y]) => insertPoint(sketch, x, y));
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      // The indices are in range by construction; the guard is here because this file no longer
      // carries a `@ts-nocheck` banner, and silencing the checker with a non-null assertion would put
      // the banner back one expression at a time.
      if (a === undefined || b === undefined) continue;
      insertLine(sketch, a, b);
    }
  }
}

/** The outlines as a sketch of their own (an emboss's). */
export function textSketch(contours: Vec2[][]): Sketch {
  const sketch = emptySketch();
  insertTextIntoSketch(sketch, contours);
  return sketch;
}

/** What a text record needs to be put in a sketch: the words, the face, and where, how high and at what angle. */
export interface TextPlacement {
  text: string;
  font: string;
  /** The letter height, mm. */
  size: number;
  /** The baseline's start. */
  at: Vec2;
  /** The baseline's angle from the sketch's horizontal, radians. */
  angle?: number;
}

/**
 * A TEXT AS A RECORD of the sketch (`SketchText`): its anchor and along points and the construction baseline between
 * them, a size dimension on that baseline (the letter height, to type a new one), and its outlines at a letter height of
 * 1, which ./makers.ts places along the baseline on every rebuild. Its place and angle are those points', to dimension
 * as any other. Returns the record's id. `contours` are `textToContours(font, text, 1)`.
 */
export function putText(s: Sketch, p: TextPlacement, contours: Vec2[][]): string {
  if (!(p.size > 0)) throw new Error("a text's height is more than 0");
  if (!contours.length) throw new Error(`"${p.text}" has no outlines in this typeface`);
  const a = p.angle ?? 0;
  const anchor = insertPoint(s, p.at[0], p.at[1]);
  const along = insertPoint(s, p.at[0] + Math.cos(a) * p.size, p.at[1] + Math.sin(a) * p.size);
  const baseline = insertLine(s, anchor, along);
  (s.segments[baseline] as { construction?: boolean }).construction = true;
  const size = newSketchId("c");
  s.constraints[size] = { id: size, kind: "distance", entities: [anchor, along], value: p.size };
  s.constraintOrder.push(size);
  const id = newSketchId("text");
  s.texts = { ...(s.texts ?? {}), [id]: { id, text: p.text, font: p.font, anchor, along, contours: contours.map((c) => c.flatMap(([x, y]) => [round(x), round(y)])) } };
  s.textOrder = [...(s.textOrder ?? []), id];
  makeSketchRecords(s);
  return id;
}

/** A unit-height outline's coordinate, to a ten-thousandth of the height: what a file keeps of it. */
const round = (v: number) => Math.round(v * 1e4) / 1e4;
