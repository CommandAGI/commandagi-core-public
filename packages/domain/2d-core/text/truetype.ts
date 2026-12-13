/**
 * TRUETYPE OUTLINES — `cmap`, `loca` and `glyf`, turned into the geometry vocabulary this package uses.
 *
 * ## The one conversion that has to be exact
 *
 * TrueType contours are QUADRATIC B-splines; `2d/geometry`'s `Path` is cubic. That is not a reason to
 * sample: a quadratic is exactly representable as a cubic by DEGREE ELEVATION, with
 *
 *     C1 = P0 + 2/3 (Q - P0)      C2 = P2 + 2/3 (Q - P2)
 *
 * for control point `Q`. Every point of the resulting cubic is a point of the original quadratic —
 * there is no tolerance and no step count, so a glyph drawn at 8px and the same glyph drawn at 800px
 * are the same curve, and a flattening tolerance is applied once, later, by the rasterizer that
 * actually needs one. A sampled conversion would bake a resolution into the outline and make the
 * package's determinism claim quietly false at large sizes.
 *
 * The other TrueType peculiarity is that consecutive OFF-curve points imply an on-curve point at their
 * midpoint, and a contour may start on an off-curve point (in which case the start is either the last
 * point, if on-curve, or the midpoint of the first and last). Both are handled; both are why a naive
 * "move to the first point" reading produces glyphs that are subtly wrong on curves.
 *
 * ## Scope, stated rather than discovered
 *
 * `cmap` formats 0, 4, 6 and 12 — between them every font that maps Unicode. Formats 2 (high-byte CJK
 * legacy), 6-with-a-subheader, 8, 10, 13 and 14 (Unicode variation sequences) are REFUSED BY NAME; a
 * format-14 table is additionally ignorable, because it only ever ADDS variation-selector mappings on
 * top of a base subtable that is present anyway.
 *
 * `glyf` simple and COMPOSITE glyphs, including nested components, `ARGS_ARE_XY_VALUES` offsets and
 * all three transform forms (uniform scale, x/y scale, full 2x2). Composite POINT-MATCHING — the form
 * where the two arguments are point indices rather than a displacement — is refused by name: it needs
 * the parent's already-placed points including phantom points, and a wrong offset there moves a whole
 * accent to a plausible-looking wrong place, which is precisely the failure this package refuses to
 * ship. Hinting instructions are skipped, deliberately: they are a grid-fitting program for a specific
 * pixel grid, and this package draws outlines analytically.
 */

import { emptyPath, type Path, type SubPath, type Vec2 } from "../2d/geometry.js";
import { Reader, type SfntFont } from "./sfnt.js";

// ── cmap ──────────────────────────────────────────────────────────────────────────────────────────

export interface CmapSubtable {
  platformId: number;
  encodingId: number;
  format: number;
  /** Codepoint -> glyph id. Absent means .notdef, which is NOT the same as glyph 0 being correct. */
  map: Map<number, number>;
}

/**
 * Read the best Unicode `cmap` subtable in the font.
 *
 * Preference order, and the reason for it: (3,10) UCS-4 and (0,4/6) cover the astral planes; (3,1) and
 * (0,3) are BMP-only but universal; (3,0) is a SYMBOL encoding whose codepoints live at U+F000..U+F0FF
 * and is taken only when nothing else exists, with the F000 offset applied so a caller can still ask
 * for `'A'`. A (1,0) Macintosh Roman table is the last resort and covers only the low 256.
 */
export function readCmap(font: SfntFont): CmapSubtable {
  const rec = font.tables.get("cmap");
  if (!rec) throw new Error("corrupt font: no 'cmap' table (this font maps no characters at all)");
  const base = rec.offset;
  const r = new Reader(font.bytes, base);
  r.u16(); // version
  const numTables = r.u16();
  const candidates: Array<{ platformId: number; encodingId: number; offset: number; rank: number }> = [];
  for (let i = 0; i < numTables; i++) {
    const platformId = r.u16();
    const encodingId = r.u16();
    const offset = base + r.u32();
    const rank =
      platformId === 3 && encodingId === 10 ? 0
      : platformId === 0 && (encodingId === 4 || encodingId === 6) ? 1
      : platformId === 3 && encodingId === 1 ? 2
      : platformId === 0 ? 3
      : platformId === 3 && encodingId === 0 ? 4
      : platformId === 1 && encodingId === 0 ? 5
      : 9;
    candidates.push({ platformId, encodingId, offset, rank });
  }
  candidates.sort((a, b) => a.rank - b.rank);

  const refusals: string[] = [];
  for (const c of candidates) {
    if (c.rank === 9) continue;
    const format = new Reader(font.bytes, c.offset).u16();
    switch (format) {
      case 0:
      case 4:
      case 6:
      case 12:
        break;
      case 14:
        continue; // variation selectors, additive to a base subtable that is also present
      default:
        refusals.push(`(${c.platformId},${c.encodingId}) format ${format}`);
        continue;
    }
    const map = readCmapSubtable(font.bytes, c.offset, format);
    if (c.platformId === 3 && c.encodingId === 0) {
      // A symbol face maps its glyphs at U+F000 + code. Present it at the code a caller will ask for,
      // and keep the F000 form too, because a document may legitimately contain either.
      for (const [cp, gid] of [...map]) if (cp >= 0xf000 && cp <= 0xf0ff) map.set(cp - 0xf000, gid);
    }
    return { platformId: c.platformId, encodingId: c.encodingId, format, map };
  }
  throw new Error(
    `unsupported 'cmap': no subtable in a format this package reads (formats 0, 4, 6 and 12); saw ${refusals.join(", ") || "none"}`,
  );
}

function readCmapSubtable(bytes: Uint8Array, offset: number, format: number): Map<number, number> {
  const map = new Map<number, number>();
  const r = new Reader(bytes, offset);
  switch (format) {
    case 0: {
      r.skip(6); // format, length, language
      for (let cp = 0; cp < 256; cp++) {
        const gid = r.u8();
        if (gid) map.set(cp, gid);
      }
      return map;
    }
    case 4: {
      r.skip(6); // format, length, language
      const segCountX2 = r.u16();
      const segCount = segCountX2 >> 1;
      r.skip(6); // searchRange, entrySelector, rangeShift
      const endCodes: number[] = [];
      for (let i = 0; i < segCount; i++) endCodes.push(r.u16());
      r.u16(); // reservedPad
      const startCodes: number[] = [];
      for (let i = 0; i < segCount; i++) startCodes.push(r.u16());
      const idDeltas: number[] = [];
      for (let i = 0; i < segCount; i++) idDeltas.push(r.i16());
      const rangeOffsetsAt = r.position;
      const idRangeOffsets: number[] = [];
      for (let i = 0; i < segCount; i++) idRangeOffsets.push(r.u16());
      for (let i = 0; i < segCount; i++) {
        const start = startCodes[i]!;
        const end = endCodes[i]!;
        if (start === 0xffff) continue;
        const delta = idDeltas[i]!;
        const rangeOffset = idRangeOffsets[i]!;
        for (let cp = start; cp <= end && cp !== 0x10000; cp++) {
          let gid: number;
          if (rangeOffset === 0) {
            gid = (cp + delta) & 0xffff;
          } else {
            // The infamous self-relative pointer: it is measured from the idRangeOffset SLOT itself.
            const at = rangeOffsetsAt + i * 2 + rangeOffset + (cp - start) * 2;
            if (at + 1 >= bytes.length) continue;
            const g = (bytes[at]! << 8) | bytes[at + 1]!;
            gid = g === 0 ? 0 : (g + delta) & 0xffff;
          }
          if (gid) map.set(cp, gid);
        }
      }
      return map;
    }
    case 6: {
      r.skip(6); // format, length, language
      const first = r.u16();
      const count = r.u16();
      for (let i = 0; i < count; i++) {
        const gid = r.u16();
        if (gid) map.set(first + i, gid);
      }
      return map;
    }
    case 12: {
      r.skip(12); // format, reserved, length, language
      const nGroups = r.u32();
      for (let i = 0; i < nGroups; i++) {
        const startChar = r.u32();
        const endChar = r.u32();
        const startGid = r.u32();
        if (endChar < startChar || endChar - startChar > 0x110000)
          throw new Error("corrupt 'cmap' format 12: a group runs backwards or past Unicode");
        for (let cp = startChar; cp <= endChar; cp++) {
          const gid = startGid + (cp - startChar);
          if (gid) map.set(cp, gid);
        }
        // Unicode has 0x110000 codepoints, so a table with more mappings than that is describing
        // something other than Unicode and expanding it would exhaust memory rather than fail.
        if (map.size > 0x110000)
          throw new Error("corrupt 'cmap' format 12: more mappings than there are Unicode codepoints");
      }
      return map;
    }
    default:
      throw new Error(`unsupported 'cmap' subtable format ${format}`);
  }
}

// ── loca + glyf ───────────────────────────────────────────────────────────────────────────────────

/** Glyph offsets into `glyf`, already widened from the short form. */
export function readLoca(font: SfntFont): Uint32Array {
  const rec = font.tables.get("loca");
  if (!rec) throw new Error("corrupt TrueType font: no 'loca' table");
  const n = font.numGlyphs + 1;
  const out = new Uint32Array(n);
  const r = new Reader(font.bytes, rec.offset);
  if (font.head.indexToLocFormat === 0) {
    if (rec.length < n * 2) throw new Error("corrupt font: 'loca' is too short for numGlyphs");
    for (let i = 0; i < n; i++) out[i] = r.u16() * 2;
  } else {
    if (rec.length < n * 4) throw new Error("corrupt font: 'loca' is too short for numGlyphs");
    for (let i = 0; i < n; i++) out[i] = r.u32();
  }
  return out;
}

/** Flags in a simple glyph's per-point flag array. */
const ON_CURVE = 0x01;
const X_SHORT = 0x02;
const Y_SHORT = 0x04;
const REPEAT = 0x08;
const X_SAME_OR_POSITIVE = 0x10;
const Y_SAME_OR_POSITIVE = 0x20;

/** Flags in a composite glyph's component records. */
const ARG_1_AND_2_ARE_WORDS = 0x0001;
const ARGS_ARE_XY_VALUES = 0x0002;
const WE_HAVE_A_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;
const WE_HAVE_AN_X_AND_Y_SCALE = 0x0040;
const WE_HAVE_A_TWO_BY_TWO = 0x0080;
const SCALED_COMPONENT_OFFSET = 0x0800;

/** Reads `glyf` outlines in FONT UNITS, y-up, exactly as the font states them. */
export class GlyfOutlines {
  readonly numGlyphs: number;
  readonly unitsPerEm: number;
  private readonly bytes: Uint8Array;
  private readonly loca: Uint32Array;
  private readonly glyfOffset: number;
  private readonly glyfLength: number;
  private readonly cache = new Map<number, Path>();

  constructor(font: SfntFont) {
    const rec = font.tables.get("glyf");
    if (!rec) throw new Error("corrupt TrueType font: no 'glyf' table");
    this.bytes = font.bytes;
    this.loca = readLoca(font);
    this.glyfOffset = rec.offset;
    this.glyfLength = rec.length;
    this.numGlyphs = font.numGlyphs;
    this.unitsPerEm = font.head.unitsPerEm;
  }

  /** True when the glyph exists and has contours. A blank glyph (a space) is present and EMPTY. */
  has(glyphId: number): boolean {
    return glyphId >= 0 && glyphId < this.numGlyphs;
  }

  /** The glyph's outline in font units, y UP. Empty for a blank glyph, which is not an error. */
  path(glyphId: number): Path {
    const cached = this.cache.get(glyphId);
    if (cached) return cached;
    const built = this.build(glyphId, 0);
    this.cache.set(glyphId, built);
    return built;
  }

  private build(glyphId: number, depth: number): Path {
    if (depth > 8)
      throw new Error(`corrupt font: composite glyph nesting deeper than 8 at glyph ${glyphId}`);
    if (glyphId < 0 || glyphId >= this.numGlyphs) return emptyPath();
    const start = this.loca[glyphId]!;
    const end = this.loca[glyphId + 1]!;
    if (end <= start) return emptyPath(); // a legitimately blank glyph
    if (end > this.glyfLength)
      throw new Error(`corrupt font: glyph ${glyphId} runs past the end of 'glyf'`);
    const r = new Reader(this.bytes, this.glyfOffset + start);
    const numberOfContours = r.i16();
    r.skip(8); // xMin, yMin, xMax, yMax — derivable from the contours, and no parser should trust them
    return numberOfContours >= 0
      ? simpleGlyph(r, numberOfContours)
      : this.compositeGlyph(r, glyphId, depth);
  }

  private compositeGlyph(r: Reader, glyphId: number, depth: number): Path {
    const subpaths: SubPath[] = [];
    for (;;) {
      const flags = r.u16();
      const componentIndex = r.u16();
      let dx: number;
      let dy: number;
      if (flags & ARG_1_AND_2_ARE_WORDS) {
        dx = flags & ARGS_ARE_XY_VALUES ? r.i16() : r.u16();
        dy = flags & ARGS_ARE_XY_VALUES ? r.i16() : r.u16();
      } else {
        dx = flags & ARGS_ARE_XY_VALUES ? r.i8() : r.u8();
        dy = flags & ARGS_ARE_XY_VALUES ? r.i8() : r.u8();
      }
      if (!(flags & ARGS_ARE_XY_VALUES))
        throw new Error(
          `unsupported composite glyph ${glyphId}: it places component ${componentIndex} by POINT MATCHING (ARGS_ARE_XY_VALUES is clear), which this package does not resolve`,
        );

      let a = 1;
      let b = 0;
      let c = 0;
      let d = 1;
      if (flags & WE_HAVE_A_SCALE) {
        a = d = r.f2dot14();
      } else if (flags & WE_HAVE_AN_X_AND_Y_SCALE) {
        a = r.f2dot14();
        d = r.f2dot14();
      } else if (flags & WE_HAVE_A_TWO_BY_TWO) {
        a = r.f2dot14();
        b = r.f2dot14();
        c = r.f2dot14();
        d = r.f2dot14();
      }
      // SCALED_COMPONENT_OFFSET says the displacement is in the COMPONENT's space and must be
      // transformed with it. Its absence (and UNSCALED_COMPONENT_OFFSET) means the parent's space,
      // which is what almost every font means and what Windows does regardless.
      const [ox, oy] =
        flags & SCALED_COMPONENT_OFFSET ? [a * dx + c * dy, b * dx + d * dy] : [dx, dy];

      const sub = this.build(componentIndex, depth + 1);
      for (const sp of sub.subpaths) {
        subpaths.push({
          start: xform(sp.start, a, b, c, d, ox, oy),
          closed: sp.closed,
          segments: sp.segments.map((s) => ({
            to: xform(s.to, a, b, c, d, ox, oy),
            ...(s.c1 ? { c1: xform(s.c1, a, b, c, d, ox, oy) } : {}),
            ...(s.c2 ? { c2: xform(s.c2, a, b, c, d, ox, oy) } : {}),
          })),
        });
      }
      if (!(flags & MORE_COMPONENTS)) break;
    }
    return { subpaths };
  }
}

function xform(p: Vec2, a: number, b: number, c: number, d: number, e: number, f: number): Vec2 {
  return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
}

/** Read a simple glyph's contours and elevate every quadratic to its exact cubic. */
function simpleGlyph(r: Reader, numberOfContours: number): Path {
  const endPts: number[] = [];
  for (let i = 0; i < numberOfContours; i++) endPts.push(r.u16());
  const numPoints = numberOfContours > 0 ? endPts[numberOfContours - 1]! + 1 : 0;
  const instructionLength = r.u16();
  r.skip(instructionLength); // hinting: a grid-fitting program, and this package draws analytically

  const flags = new Uint8Array(numPoints);
  for (let i = 0; i < numPoints; ) {
    const f = r.u8();
    flags[i++] = f;
    if (f & REPEAT) {
      let n = r.u8();
      while (n-- > 0 && i < numPoints) flags[i++] = f;
    }
  }

  const xs = new Int32Array(numPoints);
  let x = 0;
  for (let i = 0; i < numPoints; i++) {
    const f = flags[i]!;
    if (f & X_SHORT) x += (f & X_SAME_OR_POSITIVE ? 1 : -1) * r.u8();
    else if (!(f & X_SAME_OR_POSITIVE)) x += r.i16();
    xs[i] = x;
  }
  const ys = new Int32Array(numPoints);
  let y = 0;
  for (let i = 0; i < numPoints; i++) {
    const f = flags[i]!;
    if (f & Y_SHORT) y += (f & Y_SAME_OR_POSITIVE ? 1 : -1) * r.u8();
    else if (!(f & Y_SAME_OR_POSITIVE)) y += r.i16();
    ys[i] = y;
  }

  const subpaths: SubPath[] = [];
  let from = 0;
  for (let ci = 0; ci < numberOfContours; ci++) {
    const to = endPts[ci]!;
    if (to < from) {
      from = to + 1;
      continue;
    }
    const sp = contourToSubPath(flags, xs, ys, from, to);
    if (sp) subpaths.push(sp);
    from = to + 1;
  }
  return { subpaths };
}

/**
 * One TrueType contour -> one closed subpath of exact cubics.
 *
 * The three rules that make this correct rather than nearly correct: two consecutive off-curve points
 * imply an on-curve point at their midpoint; a contour whose first point is off-curve starts at the
 * last on-curve point (or, if there is none, at the midpoint of the first and last, which is what an
 * all-off-curve contour — a circle drawn as four quadratics — means); and the contour always closes
 * back to its own start.
 */
function contourToSubPath(
  flags: Uint8Array,
  xs: Int32Array,
  ys: Int32Array,
  from: number,
  to: number,
): SubPath | null {
  const n = to - from + 1;
  if (n < 2) return null;
  const on = (i: number): boolean => (flags[from + ((i % n) + n) % n]! & ON_CURVE) !== 0;
  const pt = (i: number): Vec2 => {
    const k = from + (((i % n) + n) % n);
    return { x: xs[k]!, y: ys[k]! };
  };
  const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  // Where the pen starts, and which point index the walk begins at.
  let startPoint: Vec2;
  let first: number;
  if (on(0)) {
    startPoint = pt(0);
    first = 1;
  } else if (on(n - 1)) {
    startPoint = pt(n - 1);
    first = 0;
  } else {
    startPoint = mid(pt(n - 1), pt(0));
    first = 0;
  }

  const segments: SubPath["segments"] = [];
  let current = startPoint;
  let pendingControl: Vec2 | null = null;
  const quadTo = (control: Vec2, end: Vec2): void => {
    segments.push({
      c1: { x: current.x + (2 / 3) * (control.x - current.x), y: current.y + (2 / 3) * (control.y - current.y) },
      c2: { x: end.x + (2 / 3) * (control.x - end.x), y: end.y + (2 / 3) * (control.y - end.y) },
      to: end,
    });
    current = end;
  };

  for (let k = 0; k < n; k++) {
    const i = first + k;
    const p = pt(i);
    if (on(i)) {
      if (pendingControl) {
        quadTo(pendingControl, p);
        pendingControl = null;
      } else {
        segments.push({ to: p });
        current = p;
      }
      continue;
    }
    if (pendingControl) quadTo(pendingControl, mid(pendingControl, p));
    pendingControl = p;
  }
  if (pendingControl) quadTo(pendingControl, startPoint);

  if (!segments.length) return null;
  return { start: startPoint, segments, closed: true };
}
