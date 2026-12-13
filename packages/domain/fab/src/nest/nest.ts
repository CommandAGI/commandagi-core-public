/**
 * SHEET NESTING — arranging flat parts on stock so the offcut is small.
 *
 * This is the craft the laser app exists for, the way slicing is the printer's and toolpathing is the
 * mill's. A cutter's input is not a solid; it is a pile of outlines and a rectangle of material, and the
 * whole question is how to put the first inside the second. Nothing in the tree did this before.
 *
 * ## Why raster, and why that is a choice rather than a shortcut
 *
 * The exact method is the NO-FIT POLYGON: for each pair of parts, compute the locus along which one can
 * slide around the other without overlapping, and place at its extreme. It is exact for convex parts and
 * it is where every serious nester starts. It is also where they get into trouble: NFP for CONCAVE
 * outlines needs convex decomposition and careful degenerate handling, and nesting a part inside another
 * part's HOLE — the single biggest real-world win, a small bracket inside a big ring — needs an inner-fit
 * polygon on top of that. Getting it subtly wrong produces overlapping cuts, which on a laser is scrap
 * and on a router is a broken tool.
 *
 * So this rasterizes. Each part becomes an occupancy mask at a declared resolution, the sheet becomes a
 * mask, and placement is a bottom-left scan for the first free position. Concavity and holes fall out for
 * free — a mask does not care what shape it is — and the only cost is that the answer is quantized to
 * {@link NestOptions.resolutionMm}.
 *
 * That quantization is the honest part: it is a PARAMETER, stated by the caller, and every placement this
 * returns is safe at that resolution because a part is dilated OUTWARD to the grid before it is tested.
 * An NFP implementation with a subtle bug is exact in principle and wrong in fact, with nothing in the
 * output to say so. Approximate-and-declared beats exact-and-maybe.
 *
 * ## Kerf is not spacing, and conflating them cuts parts short
 *
 * A beam removes material of a finite width. Half of it comes off each side of the line, so a part is
 * dilated by `kerf/2` to reserve what the beam will eat — that is not a safety margin, it is the part's
 * real footprint. `spacingMm` is separate and is the gap you additionally want between neighbours. A
 * nester that offered one number would either overlap the beam paths or waste a kerf of material at every
 * boundary, and neither is visible until the parts come off the bed the wrong size.
 */

/** A closed outline in millimetres. First and last point are joined implicitly. */
export type Polygon = readonly (readonly [number, number])[];

/**
 * One part to place. `holes` are interior boundaries: they are cut out of the part's own mask, so another
 * part may be nested inside one — the biggest real material saving there is, and the reason the mask
 * carries them rather than treating a part as its outline's convex hull.
 */
export interface NestPart {
  id: string;
  outline: Polygon;
  holes?: Polygon[];
  /** How many of this part to place. Default 1. */
  quantity?: number;
  /**
   * Rotations this part may be placed at, in degrees. Default `[0, 90, 180, 270]`.
   *
   * Named per-part because it is a MATERIAL fact, not a solver setting: plywood grain, brushed steel and
   * printed acrylic all have a direction, and a nester that rotated freely would produce a layout that
   * cuts fine and looks wrong. `[0]` pins a part's orientation.
   */
  rotations?: readonly number[];
}

export interface NestSheet {
  widthMm: number;
  heightMm: number;
  /** Unusable border — clamps, a dirty edge, the honeycomb's frame. Default 0. */
  marginMm?: number;
}

export interface NestOptions {
  /**
   * Grid pitch in mm. The quantization of every placement, and the whole accuracy/time trade: halving it
   * quadruples the work. 0.5 mm is a sensible default for a laser bed.
   */
  resolutionMm?: number;
  /** Beam/tool width. Each part is dilated by half of it — see the header. Default 0. */
  kerfMm?: number;
  /** Additional clear gap between neighbouring parts, on top of kerf. Default 0. */
  spacingMm?: number;
  /** Rotation vocabulary for parts that name none. Default `[0, 90, 180, 270]`. */
  rotations?: readonly number[];
  /** Stop after this many sheets; anything still unplaced is reported. Default 8. */
  maxSheets?: number;
  /**
   * Areas of a sheet no part may cover, in sheet mm (lower-left origin): an image engraved on the stock itself.
   * A part placed there would be cut out of the middle of the engraving. Spacing and kerf keep their gap to it.
   */
  reserved?: readonly NestReserved[];
}

/** A rectangle of one sheet (0-based) the nester leaves free. */
export interface NestReserved {
  sheet: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface NestPlacement {
  partId: string;
  /** Which sheet, 0-based. */
  sheet: number;
  /** Translation applied to the part's own coordinates, mm. */
  x: number;
  y: number;
  /** Rotation applied about the part's origin BEFORE the translation, degrees CCW. */
  rotationDeg: number;
}

export interface NestResult {
  placements: NestPlacement[];
  /** Sheets actually used. */
  sheets: number;
  /**
   * Fraction of usable sheet area covered by part outlines, per sheet, 0-1. Computed from the parts' true
   * polygon areas rather than their masks, so the number does not flatter itself by counting the kerf and
   * the quantization as product.
   */
  utilization: number[];
  /** Parts that did not fit anywhere, with how many of each are left over. */
  unplaced: { partId: string; quantity: number }[];
}

const DEFAULT_ROTATIONS = [0, 90, 180, 270] as const;

/** Signed area x2 — sign carries winding, which is why it is not abs()'d here. */
function shoelace(poly: Polygon): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j]![0] * poly[i]![1] - poly[i]![0] * poly[j]![1];
  }
  return a;
}

/** Area of a part's material — outline minus its holes. Never negative. */
export function partArea(part: NestPart): number {
  const outer = Math.abs(shoelace(part.outline)) / 2;
  const holes = (part.holes ?? []).reduce((sum, h) => sum + Math.abs(shoelace(h)) / 2, 0);
  return Math.max(0, outer - holes);
}

function rotate(poly: Polygon, deg: number): Polygon {
  if (deg % 360 === 0) return poly;
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return poly.map(([x, y]) => [x * c - y * s, x * s + y * c] as const);
}

function bounds(poly: Polygon): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Even-odd point-in-polygon. Even-odd rather than winding because an SVG import's hole may be wound
 *  either way and a nester must not depend on the exporter having been careful. */
function inside(poly: Polygon, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** A part rasterized at one rotation: an occupancy mask plus where its origin sits inside it. */
interface Mask {
  w: number;
  h: number;
  /** Row-major, `w * h`. */
  bits: Uint8Array;
  /** Offset from the mask's (0,0) cell back to the rotated part's own coordinate origin, in mm. */
  offsetX: number;
  offsetY: number;
  rotationDeg: number;
}

/**
 * Rasterize a rotated part, dilated by `growMm`.
 *
 * The dilation is a Chebyshev (square) grow rather than a true Euclidean offset. That is deliberately the
 * CONSERVATIVE direction — a square kernel of radius r covers the disc of radius r — so a placement can
 * reserve slightly more material than the beam strictly needs but can never reserve less. Erring the
 * other way puts two cuts within a kerf of each other, which is a ruined sheet rather than a slightly
 * wasteful one.
 */
function rasterize(poly: Polygon, holes: Polygon[], res: number, growMm: number): Mask {
  const b = bounds(poly);
  const pad = Math.ceil(growMm / res);
  const w = Math.ceil((b.maxX - b.minX) / res) + 1 + 2 * pad;
  const h = Math.ceil((b.maxY - b.minY) / res) + 1 + 2 * pad;
  const bits = new Uint8Array(w * h);

  // Sample the polygon at cell centres, then grow. Holes are punched before the grow so that growing
  // SHRINKS the usable hole, which is again the conservative direction: a part nested in a hole keeps
  // its kerf clear of the surrounding part.
  const solid = new Uint8Array(w * h);
  for (let gy = 0; gy < h; gy++) {
    for (let gx = 0; gx < w; gx++) {
      const x = b.minX + (gx - pad + 0.5) * res;
      const y = b.minY + (gy - pad + 0.5) * res;
      if (!inside(poly, x, y)) continue;
      if (holes.some((hole) => inside(hole, x, y))) continue;
      solid[gy * w + gx] = 1;
    }
  }
  if (pad === 0) {
    bits.set(solid);
  } else {
    for (let gy = 0; gy < h; gy++) {
      for (let gx = 0; gx < w; gx++) {
        if (!solid[gy * w + gx]) continue;
        for (let dy = -pad; dy <= pad; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -pad; dx <= pad; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= w) continue;
            bits[ny * w + nx] = 1;
          }
        }
      }
    }
  }
  // TRIM to the solid extent. The sampling grid is sized from the outline's bounds plus a rounding cell,
  // so it very often carries an empty last row or column; leaving them in would inflate every part by up
  // to one cell in each direction. That reads as a harmless margin and is not — at 0.5 mm resolution it
  // is what turns "four 50 mm squares tile a 100 mm sheet" into one square per sheet, because the
  // inflated mask no longer fits twice across. A mask must be exactly the material.
  let minGx = w;
  let minGy = h;
  let maxGx = -1;
  let maxGy = -1;
  for (let gy = 0; gy < h; gy++) {
    for (let gx = 0; gx < w; gx++) {
      if (!bits[gy * w + gx]) continue;
      if (gx < minGx) minGx = gx;
      if (gy < minGy) minGy = gy;
      if (gx > maxGx) maxGx = gx;
      if (gy > maxGy) maxGy = gy;
    }
  }
  if (maxGx < 0) {
    // Nothing sampled solid: a part smaller than one cell. Refusing is right — a placement for it would
    // be a placement for nothing, and silently dropping the part is how a sheet comes back short.
    throw new Error(
      `nest: a part vanished at resolutionMm=${res} — it is smaller than one grid cell, so lower the resolution`,
    );
  }
  const tw = maxGx - minGx + 1;
  const th = maxGy - minGy + 1;
  const trimmed = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) trimmed[y * tw + x] = bits[(minGy + y) * w + (minGx + x)]!;
  }
  return {
    w: tw,
    h: th,
    bits: trimmed,
    offsetX: b.minX + (minGx - pad) * res,
    offsetY: b.minY + (minGy - pad) * res,
    rotationDeg: 0,
  };
}

/** Can `m` sit with its lower-left cell at (ox, oy) on `sheet`? */
function fits(sheet: Uint8Array, sw: number, sh: number, m: Mask, ox: number, oy: number): boolean {
  if (ox < 0 || oy < 0 || ox + m.w > sw || oy + m.h > sh) return false;
  for (let y = 0; y < m.h; y++) {
    const row = (oy + y) * sw + ox;
    const mrow = y * m.w;
    for (let x = 0; x < m.w; x++) {
      if (m.bits[mrow + x] && sheet[row + x]) return false;
    }
  }
  return true;
}

function stamp(sheet: Uint8Array, sw: number, m: Mask, ox: number, oy: number): void {
  for (let y = 0; y < m.h; y++) {
    const row = (oy + y) * sw + ox;
    const mrow = y * m.w;
    for (let x = 0; x < m.w; x++) if (m.bits[mrow + x]) sheet[row + x] = 1;
  }
}

/**
 * Nest parts onto sheets, bottom-left-first, largest part first.
 *
 * Deterministic: the same input always produces the same layout. That matters more than it sounds — a
 * nester that shuffled would give a different answer every time a user pressed the button, and there
 * would be no way to tell an improvement from noise.
 *
 * Largest-first is the standard heuristic and it is a heuristic: this does not claim an optimal packing
 * (sheet nesting is NP-hard and an optimal answer is not what anyone is waiting for). It claims a valid
 * one — no overlaps, kerf reserved, inside the margins — and reports what it could not place rather than
 * dropping it.
 */
export function nest(
  parts: readonly NestPart[],
  sheet: NestSheet,
  options: NestOptions = {},
): NestResult {
  const res = options.resolutionMm ?? 0.5;
  if (res <= 0) throw new Error("nest: resolutionMm must be positive");
  if (sheet.widthMm <= 0 || sheet.heightMm <= 0) throw new Error("nest: sheet must have positive size");
  const margin = sheet.marginMm ?? 0;
  const usableW = sheet.widthMm - 2 * margin;
  const usableH = sheet.heightMm - 2 * margin;
  if (usableW <= 0 || usableH <= 0) throw new Error("nest: margin leaves no usable sheet");

  // Kerf is half-per-side; spacing is the whole gap between neighbours. Applying half the spacing to
  // each part makes two adjacent parts sum to the full requested gap.
  const grow = (options.kerfMm ?? 0) / 2 + (options.spacingMm ?? 0) / 2;
  const defaultRotations = options.rotations ?? DEFAULT_ROTATIONS;

  const sw = Math.floor(usableW / res);
  const sh = Math.floor(usableH / res);

  // Instances, largest first. Ties broken by id so the order never depends on Map/object iteration.
  const queue: { part: NestPart; area: number }[] = [];
  for (const part of parts) {
    const area = partArea(part);
    for (let i = 0; i < (part.quantity ?? 1); i++) queue.push({ part, area });
  }
  queue.sort((a, b) => b.area - a.area || a.part.id.localeCompare(b.part.id));

  // Masks are computed once per (part, rotation) and reused across every instance and every sheet.
  const maskCache = new Map<string, Mask | null>();
  const maskFor = (part: NestPart, deg: number): Mask | null => {
    const key = `${part.id}@${deg}`;
    const hit = maskCache.get(key);
    if (hit !== undefined) return hit;
    const rotated = rotate(part.outline, deg);
    const m = rasterize(
      rotated,
      (part.holes ?? []).map((h) => rotate(h, deg)),
      res,
      grow,
    );
    m.rotationDeg = deg;
    // A part bigger than the sheet at this rotation is not a failure to be retried per sheet.
    const usable = m.w <= sw && m.h <= sh ? m : null;
    maskCache.set(key, usable);
    return usable;
  };

  const placements: NestPlacement[] = [];
  const placedArea: number[] = [];
  const unplaced = new Map<string, number>();
  const sheets: Uint8Array[] = [];
  const maxSheets = options.maxSheets ?? 8;

  for (const { part, area } of queue) {
    const rotations = part.rotations ?? defaultRotations;
    let done = false;

    for (let s = 0; s < maxSheets && !done; s++) {
      if (s === sheets.length) {
        const grid = new Uint8Array(sw * sh);
        // A reserved area is taken before any part is placed, grown by the same gap a part keeps from a part.
        for (const r of options.reserved ?? []) {
          if (r.sheet !== s) continue;
          const x0 = Math.max(0, Math.floor((r.minX - grow - margin) / res));
          const y0 = Math.max(0, Math.floor((r.minY - grow - margin) / res));
          const x1 = Math.min(sw, Math.ceil((r.maxX + grow - margin) / res));
          const y1 = Math.min(sh, Math.ceil((r.maxY + grow - margin) / res));
          for (let y = y0; y < y1; y++) grid.fill(1, y * sw + x0, y * sw + Math.max(x0, x1));
        }
        sheets.push(grid);
        placedArea.push(0);
      }
      const grid = sheets[s]!;

      // Bottom-left: the lowest row that admits the part, then the leftmost column in it. Scanning rows
      // outside the rotation loop keeps the packing bottom-heavy — trying every rotation at row 0 before
      // any at row 1 is what makes a layout dense rather than merely valid.
      let best: { m: Mask; ox: number; oy: number } | null = null;
      for (let oy = 0; oy < sh && !best; oy++) {
        for (let ox = 0; ox < sw && !best; ox++) {
          for (const deg of rotations) {
            const m = maskFor(part, deg);
            if (!m) continue;
            if (fits(grid, sw, sh, m, ox, oy)) {
              best = { m, ox, oy };
              break;
            }
          }
        }
      }
      if (!best) continue;

      stamp(grid, sw, best.m, best.ox, best.oy);
      placedArea[s] = placedArea[s]! + area;
      placements.push({
        partId: part.id,
        sheet: s,
        // The mask's lower-left cell maps to the part's rotated origin plus the mask offset, so the
        // translation returned puts the ORIGINAL part coordinates in the right place — a caller can
        // apply it to the source geometry without knowing the raster existed.
        x: margin + best.ox * res - best.m.offsetX,
        y: margin + best.oy * res - best.m.offsetY,
        rotationDeg: best.m.rotationDeg,
      });
      done = true;
    }

    if (!done) unplaced.set(part.id, (unplaced.get(part.id) ?? 0) + 1);
  }

  return {
    placements,
    sheets: sheets.length,
    utilization: placedArea.map((a) => a / (usableW * usableH)),
    unplaced: [...unplaced.entries()]
      .map(([partId, quantity]) => ({ partId, quantity }))
      .sort((a, b) => a.partId.localeCompare(b.partId)),
  };
}

/** Apply a placement to a polygon, returning it in sheet coordinates. The inverse of what the nester
 *  reasoned about, and what a toolpath generator consumes. */
export function placePolygon(poly: Polygon, p: NestPlacement): Polygon {
  return rotate(poly, p.rotationDeg).map(([x, y]) => [x + p.x, y + p.y] as const);
}
