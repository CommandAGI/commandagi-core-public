// @ts-nocheck
//
// GDSII (Calma Stream Format) importer — the lithography / IC-mask layout interchange format.
//
// GDSII is a BINARY, big-endian, record-oriented format. A file is a flat stream of records; each
// record is:
//   [ 2-byte length (big-endian, INCLUDES this 4-byte header) ]
//   [ 1-byte record type ]
//   [ 1-byte data type ]
//   [ (length - 4) bytes of payload ]
//
// Layout hierarchy: a LIBRARY (BGNLIB..ENDLIB) holds STRUCTUREs (cells; BGNSTR..ENDSTR). Each
// structure holds ELEMENTs: BOUNDARY (a filled polygon), PATH (a stroked centreline / wire), SREF
// (a placed instance of another structure), AREF (an array of instances). Elements carry LAYER,
// DATATYPE, XY (coordinate list in DB units), WIDTH, etc., and end with ENDEL.
//
// This module turns those 2D polygons into an extruded 3D triangle mesh (a `MeshBodyFeature`) so a
// chip layout drops straight into the 3D 3D editor — each GDS layer becomes its own Z slab.
//
// Pure, synchronous, dependency-free, type-only imports. No DOM / async / third-party deps.

import type { Feature, MeshBodyFeature } from "@commandagi/3d-core/types";
import { newId } from "@commandagi/3d-core/ids";

// ────────────────────────────────────────────────────────────────────────────
// Record types (hex) — the subset we care about.
// ────────────────────────────────────────────────────────────────────────────
const RT_HEADER = 0x00;
const RT_BGNLIB = 0x01;
const RT_LIBNAME = 0x02;
const RT_UNITS = 0x03;
const RT_ENDLIB = 0x04;
const RT_BGNSTR = 0x05;
const RT_STRNAME = 0x06;
const RT_ENDSTR = 0x07;
const RT_BOUNDARY = 0x08;
const RT_PATH = 0x09;
const RT_SREF = 0x0a;
const RT_AREF = 0x0b;
// const RT_TEXT = 0x0c;
const RT_LAYER = 0x0d;
const RT_DATATYPE = 0x0e;
const RT_WIDTH = 0x0f;
const RT_XY = 0x10;
const RT_ENDEL = 0x11;
const RT_SNAME = 0x12;
const RT_COLROW = 0x13;
const RT_STRANS = 0x1a;
const RT_MAG = 0x1b;
const RT_ANGLE = 0x1c;
// const RT_PATHTYPE = 0x21;

// Data types
const DT_NONE = 0;
const DT_INT2 = 2;
const DT_INT4 = 3;
const DT_REAL4 = 4;
const DT_REAL8 = 5;
const DT_ASCII = 6;

// ────────────────────────────────────────────────────────────────────────────
// GDSII 8-byte real decoder.
//
// NOT IEEE-754. Layout (big-endian, 8 bytes):
//   bit  63     : sign (1 = negative)
//   bits 62..56 : exponent, EXCESS-64, base 16   (i.e. value = mantissa * 16^(exp-64))
//   bits 55..0  : 56-bit mantissa, a fraction in [0,1) (the binary point sits left of bit 55)
//
// value = (sign ? -1 : 1) * mantissa/2^56 * 16^(exponent-64)
// ────────────────────────────────────────────────────────────────────────────
function readReal8(view: DataView, off: number): number {
  const b0 = view.getUint8(off);
  const sign = b0 & 0x80 ? -1 : 1;
  const exp = (b0 & 0x7f) - 64;
  // Assemble the 56-bit mantissa from the 7 remaining bytes (big-endian). Use float math to avoid
  // BigInt/32-bit-overflow issues: mantissa = sum(byte_i * 256^(position)).
  let mant = 0;
  for (let i = 1; i < 8; i++) {
    mant = mant * 256 + view.getUint8(off + i);
  }
  // mant is an integer in [0, 2^56). Fraction = mant / 2^56.
  const fraction = mant / 72057594037927936; // 2^56
  return sign * fraction * Math.pow(16, exp);
}

/** Encode a JS number as an 8-byte GDSII real into `view` at `off` (used by the self-test). */
export function writeReal8(view: DataView, off: number, value: number): void {
  let sign = 0;
  let v = value;
  if (v < 0) {
    sign = 0x80;
    v = -v;
  }
  if (v === 0) {
    for (let i = 0; i < 8; i++) view.setUint8(off + i, 0);
    return;
  }
  // Normalize so that fraction is in [1/16, 1): find exponent (base 16) such that v / 16^e in [1/16,1).
  let exp = 0;
  while (v >= 1) {
    v /= 16;
    exp++;
  }
  while (v < 1 / 16) {
    v *= 16;
    exp--;
  }
  // v is now the fraction in [1/16, 1). mantissa = fraction * 2^56.
  let mant = Math.round(v * 72057594037927936); // 2^56
  if (mant >= 72057594037927936) {
    mant = 72057594037927936 - 1;
  }
  const excessExp = exp + 64;
  view.setUint8(off, sign | (excessExp & 0x7f));
  // Write 7 mantissa bytes big-endian.
  for (let i = 6; i >= 0; i--) {
    view.setUint8(off + 1 + i, mant % 256);
    mant = Math.floor(mant / 256);
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Record walker.
// ────────────────────────────────────────────────────────────────────────────
interface GdsRecord {
  type: number;
  dataType: number;
  /** Byte offset of the payload (after the 4-byte header). */
  dataOff: number;
  /** Payload length in bytes. */
  dataLen: number;
}

function* walkRecords(view: DataView): Generator<GdsRecord> {
  const total = view.byteLength;
  let off = 0;
  while (off + 4 <= total) {
    const len = view.getUint16(off, false); // big-endian
    if (len < 4) break; // malformed / padding; stop cleanly
    const type = view.getUint8(off + 2);
    const dataType = view.getUint8(off + 3);
    const dataOff = off + 4;
    const dataLen = len - 4;
    if (dataOff + dataLen > total) break; // truncated
    yield { type, dataType, dataOff, dataLen };
    off += len;
    // Records are word (2-byte) aligned; a length can technically be odd but the stream stays even.
  }
}

function readInt2Array(view: DataView, off: number, len: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 2 <= len; i += 2) out.push(view.getInt16(off + i, false));
  return out;
}
function readInt4Array(view: DataView, off: number, len: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 4 <= len; i += 4) out.push(view.getInt32(off + i, false));
  return out;
}
function readAscii(view: DataView, off: number, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) {
    const c = view.getUint8(off + i);
    if (c === 0) break; // GDSII pads odd strings with a trailing NUL
    s += String.fromCharCode(c);
  }
  return s;
}

// ────────────────────────────────────────────────────────────────────────────
// Public types
// ────────────────────────────────────────────────────────────────────────────
export interface GdsPolygon {
  layer: number;
  datatype: number;
  /** Ring points in MICROMETERS. */
  points: [number, number][];
}

interface SrefPlacement {
  sname: string;
  x: number; // micrometers
  y: number;
  mag: number;
  angleDeg: number;
  mirrorX: boolean;
  // AREF grid
  cols?: number;
  rows?: number;
  // AREF: the XY record carries 3 points: origin, col-end, row-end (in DB units, converted → µm)
  colStep?: [number, number];
  rowStep?: [number, number];
}

interface GdsStructure {
  name: string;
  polygons: GdsPolygon[];
  refs: SrefPlacement[];
}

// ────────────────────────────────────────────────────────────────────────────
// parseGdsPolygons — walk the stream, collect BOUNDARY/PATH polygons, minimally
// flatten one level of SREF/AREF from the top structure.
// ────────────────────────────────────────────────────────────────────────────
export function parseGdsPolygons(buffer: ArrayBuffer): {
  polygons: GdsPolygon[];
  libName?: string;
  unitUmPerDb: number;
} {
  const view = new DataView(buffer);

  // Validate: the very first record must be HEADER (0x00).
  {
    const first = walkRecords(view).next().value as GdsRecord | undefined;
    if (!first || first.type !== RT_HEADER) {
      throw new Error("Not a GDSII file: first record is not HEADER (0x00).");
    }
  }

  let libName: string | undefined;
  // micronsPerDbUnit: the physical size of one DB unit, in microns. From UNITS' 2nd real (metres/DB)
  // × 1e6. Default assumes a common 1nm DB unit (1e-9 m → 1e-3 µm) if UNITS is missing.
  let micronsPerDbUnit = 1e-3;

  const structures: GdsStructure[] = [];
  let cur: GdsStructure | null = null;

  // Per-element accumulators.
  let elemKind: "boundary" | "path" | "sref" | "aref" | null = null;
  let elLayer = 0;
  let elDatatype = 0;
  let elWidth = 0; // DB units
  let elXY: number[] = []; // DB units, flat [x,y,x,y,...]
  let elSname = "";
  let elMag = 1;
  let elAngle = 0;
  let elMirror = false;
  let elCols = 0;
  let elRows = 0;

  const resetElem = () => {
    elemKind = null;
    elLayer = 0;
    elDatatype = 0;
    elWidth = 0;
    elXY = [];
    elSname = "";
    elMag = 1;
    elAngle = 0;
    elMirror = false;
    elCols = 0;
    elRows = 0;
  };

  const toUm = (dbCoords: number[]): [number, number][] => {
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < dbCoords.length; i += 2) {
      pts.push([dbCoords[i] * micronsPerDbUnit, dbCoords[i + 1] * micronsPerDbUnit]);
    }
    return pts;
  };

  const finishElem = () => {
    if (!cur) {
      resetElem();
      return;
    }
    switch (elemKind) {
      case "boundary": {
        const pts = toUm(elXY);
        if (pts.length >= 3) {
          cur.polygons.push({ layer: elLayer, datatype: elDatatype, points: pts });
        }
        break;
      }
      case "path": {
        const centre = toUm(elXY);
        const widthUm = Math.abs(elWidth) * micronsPerDbUnit;
        const poly = strokePath(centre, widthUm > 0 ? widthUm : micronsPerDbUnit);
        if (poly.length >= 3) {
          cur.polygons.push({ layer: elLayer, datatype: elDatatype, points: poly });
        }
        break;
      }
      case "sref": {
        const p = toUm(elXY);
        const origin = p[0] ?? [0, 0];
        cur.refs.push({
          sname: elSname,
          x: origin[0],
          y: origin[1],
          mag: elMag,
          angleDeg: elAngle,
          mirrorX: elMirror,
        });
        break;
      }
      case "aref": {
        const p = toUm(elXY); // origin, col-end, row-end (µm)
        const origin = p[0] ?? [0, 0];
        const colEnd = p[1] ?? origin;
        const rowEnd = p[2] ?? origin;
        const cols = elCols || 1;
        const rows = elRows || 1;
        const colStep: [number, number] =
          cols > 0 ? [(colEnd[0] - origin[0]) / cols, (colEnd[1] - origin[1]) / cols] : [0, 0];
        const rowStep: [number, number] =
          rows > 0 ? [(rowEnd[0] - origin[0]) / rows, (rowEnd[1] - origin[1]) / rows] : [0, 0];
        cur.refs.push({
          sname: elSname,
          x: origin[0],
          y: origin[1],
          mag: elMag,
          angleDeg: elAngle,
          mirrorX: elMirror,
          cols,
          rows,
          colStep,
          rowStep,
        });
        break;
      }
    }
    resetElem();
  };

  for (const rec of walkRecords(view)) {
    switch (rec.type) {
      case RT_HEADER:
      case RT_BGNLIB:
        break;
      case RT_LIBNAME:
        libName = readAscii(view, rec.dataOff, rec.dataLen);
        break;
      case RT_UNITS: {
        // Two 8-byte reals: [user-unit-in-user-units-per-db? , metres-per-db-unit].
        // Record 0 = user units per DB unit (dimensionless), Record 1 = metres per DB unit.
        if (rec.dataType === DT_REAL8 && rec.dataLen >= 16) {
          const metresPerDb = readReal8(view, rec.dataOff + 8);
          if (metresPerDb > 0 && isFinite(metresPerDb)) {
            micronsPerDbUnit = metresPerDb * 1e6;
          }
        }
        break;
      }
      case RT_BGNSTR:
        cur = { name: "", polygons: [], refs: [] };
        break;
      case RT_STRNAME:
        if (cur) cur.name = readAscii(view, rec.dataOff, rec.dataLen);
        break;
      case RT_ENDSTR:
        if (cur) structures.push(cur);
        cur = null;
        break;

      // Element starts
      case RT_BOUNDARY:
        finishElem(); // in case of a missing ENDEL
        elemKind = "boundary";
        break;
      case RT_PATH:
        finishElem();
        elemKind = "path";
        break;
      case RT_SREF:
        finishElem();
        elemKind = "sref";
        break;
      case RT_AREF:
        finishElem();
        elemKind = "aref";
        break;

      // Element attributes
      case RT_LAYER:
        elLayer = readInt2Array(view, rec.dataOff, rec.dataLen)[0] ?? 0;
        break;
      case RT_DATATYPE:
        elDatatype = readInt2Array(view, rec.dataOff, rec.dataLen)[0] ?? 0;
        break;
      case RT_WIDTH:
        elWidth = readInt4Array(view, rec.dataOff, rec.dataLen)[0] ?? 0;
        break;
      case RT_XY:
        elXY = readInt4Array(view, rec.dataOff, rec.dataLen);
        break;
      case RT_SNAME:
        elSname = readAscii(view, rec.dataOff, rec.dataLen);
        break;
      case RT_COLROW: {
        const cr = readInt2Array(view, rec.dataOff, rec.dataLen);
        elCols = cr[0] ?? 0;
        elRows = cr[1] ?? 0;
        break;
      }
      case RT_STRANS: {
        const flags = readInt2Array(view, rec.dataOff, rec.dataLen)[0] ?? 0;
        elMirror = (flags & 0x8000) !== 0; // bit 15 = reflect about X axis
        break;
      }
      case RT_MAG:
        if (rec.dataType === DT_REAL8) elMag = readReal8(view, rec.dataOff);
        break;
      case RT_ANGLE:
        if (rec.dataType === DT_REAL8) elAngle = readReal8(view, rec.dataOff);
        break;

      case RT_ENDEL:
        finishElem();
        break;
      case RT_ENDLIB:
        break;
      default:
        break;
    }
  }
  // Flush a trailing element if the stream ended without ENDEL.
  if (elemKind) finishElem();

  if (structures.length === 0) {
    throw new Error("GDSII contained no structures (cells).");
  }

  // Pick the top structure: prefer one that is NOT referenced by any other (a genuine top cell); if
  // ambiguous, use the last one defined (a common convention).
  const referenced = new Set<string>();
  for (const s of structures) for (const r of s.refs) referenced.add(r.sname);
  let top = structures.filter((s) => !referenced.has(s.name)).pop();
  if (!top) top = structures[structures.length - 1];

  const byName = new Map<string, GdsStructure>();
  for (const s of structures) byName.set(s.name, s);

  // Collect the top cell's own polygons, plus a ONE-LEVEL flatten of its SREF/AREF placements.
  const out: GdsPolygon[] = [...top.polygons];

  for (const ref of top.refs) {
    const child = byName.get(ref.sname);
    if (!child) continue; // nested ref to an unknown / deeper cell — skip (don't crash)
    // Compute the placement instances (AREF expands to a grid; SREF is one).
    const instances: [number, number][] = [];
    if (ref.cols && ref.rows && ref.colStep && ref.rowStep) {
      for (let c = 0; c < ref.cols; c++) {
        for (let r = 0; r < ref.rows; r++) {
          instances.push([
            ref.x + ref.colStep[0] * c + ref.rowStep[0] * r,
            ref.y + ref.colStep[1] * c + ref.rowStep[1] * r,
          ]);
        }
      }
    } else {
      instances.push([ref.x, ref.y]);
    }
    const rad = (ref.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const mag = ref.mag || 1;
    const mir = ref.mirrorX ? -1 : 1;
    for (const [ix, iy] of instances) {
      for (const poly of child.polygons) {
        const pts = poly.points.map(([px, py]): [number, number] => {
          // apply mag, mirror (about X → negate Y), rotation, then translate
          let x = px * mag;
          let y = py * mag * mir;
          const rx = x * cos - y * sin;
          const ry = x * sin + y * cos;
          return [rx + ix, ry + iy];
        });
        out.push({ layer: poly.layer, datatype: poly.datatype, points: pts });
      }
    }
  }

  return { polygons: out, libName, unitUmPerDb: micronsPerDbUnit };
}

// ────────────────────────────────────────────────────────────────────────────
// Path → polygon stroke (basic square-cap): offset the centreline by width/2 on
// each side and return the outline ring (forward side + reversed back side).
// ────────────────────────────────────────────────────────────────────────────
function strokePath(centre: [number, number][], width: number): [number, number][] {
  if (centre.length < 2) {
    // Degenerate: a dot → tiny square.
    if (centre.length === 1) {
      const [x, y] = centre[0];
      const h = width / 2;
      return [
        [x - h, y - h],
        [x + h, y - h],
        [x + h, y + h],
        [x - h, y + h],
      ];
    }
    return [];
  }
  const h = width / 2;
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < centre.length; i++) {
    // Segment direction: use the incoming/outgoing segment (average at interior joints).
    let dx = 0;
    let dy = 0;
    if (i > 0) {
      dx += centre[i][0] - centre[i - 1][0];
      dy += centre[i][1] - centre[i - 1][1];
    }
    if (i < centre.length - 1) {
      dx += centre[i + 1][0] - centre[i][0];
      dy += centre[i + 1][1] - centre[i][1];
    }
    const len = Math.hypot(dx, dy) || 1;
    // Normal = perpendicular to direction.
    const nx = -dy / len;
    const ny = dx / len;
    left.push([centre[i][0] + nx * h, centre[i][1] + ny * h]);
    right.push([centre[i][0] - nx * h, centre[i][1] - ny * h]);
  }
  // Outline = left forward, right backward.
  return [...left, ...right.reverse()];
}

// ────────────────────────────────────────────────────────────────────────────
// Ear-clipping triangulation for a simple polygon ring.
// Returns triangles as index triples into the input `ring`. Ensures CCW winding.
// ────────────────────────────────────────────────────────────────────────────
function signedArea(ring: [number, number][]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function triArea2(a: [number, number], b: [number, number], c: [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

function pointInTri(
  p: [number, number],
  a: [number, number],
  b: [number, number],
  c: [number, number],
): boolean {
  const d1 = triArea2(p, a, b);
  const d2 = triArea2(p, b, c);
  const d3 = triArea2(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Ear-clip a simple ring (CCW-normalized). Returns [] on failure/degenerate. */
function earClip(ringIn: [number, number][]): [number, number, number][] {
  const n0 = ringIn.length;
  if (n0 < 3) return [];
  // Drop a trailing duplicate closing point.
  let ring = ringIn.slice();
  if (
    ring.length > 1 &&
    Math.abs(ring[0][0] - ring[ring.length - 1][0]) < 1e-12 &&
    Math.abs(ring[0][1] - ring[ring.length - 1][1]) < 1e-12
  ) {
    ring = ring.slice(0, -1);
  }
  const n = ring.length;
  if (n < 3) return [];

  // Ensure CCW.
  const ccw = signedArea(ring) > 0;
  const idx: number[] = [];
  for (let i = 0; i < n; i++) idx.push(ccw ? i : n - 1 - i);

  const tris: [number, number, number][] = [];
  const V = idx.slice();
  let guard = 0;
  const maxGuard = V.length * V.length + 10;

  while (V.length > 3) {
    if (guard++ > maxGuard) return []; // give up (self-intersecting / bad ring)
    let earFound = false;
    const m = V.length;
    for (let i = 0; i < m; i++) {
      const i0 = V[(i + m - 1) % m];
      const i1 = V[i];
      const i2 = V[(i + 1) % m];
      const a = ring[i0];
      const b = ring[i1];
      const c = ring[i2];
      // Convex test (CCW → cross > 0).
      if (triArea2(a, b, c) <= 0) continue;
      // No other vertex inside.
      let contains = false;
      for (let j = 0; j < m; j++) {
        const vj = V[j];
        if (vj === i0 || vj === i1 || vj === i2) continue;
        if (pointInTri(ring[vj], a, b, c)) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      tris.push([i0, i1, i2]);
      V.splice(i, 1);
      earFound = true;
      break;
    }
    if (!earFound) return []; // no ear → not a simple polygon we can clip
  }
  if (V.length === 3) tris.push([V[0], V[1], V[2]]);
  return tris;
}

// ────────────────────────────────────────────────────────────────────────────
// gdsiiToMeshBody — extrude each layer's polygons into a Z slab and build a mesh.
// ────────────────────────────────────────────────────────────────────────────
const TARGET_MAX_MM = 120;
const MAX_TRIS = 2_000_000;

export function gdsiiToMeshBody(buffer: ArrayBuffer, name?: string): MeshBodyFeature {
  const { polygons, libName, unitUmPerDb } = parseGdsPolygons(buffer);
  if (polygons.length === 0) {
    throw new Error("GDSII produced no polygons to mesh.");
  }

  // Assign each distinct layer a slab index (sorted for determinism).
  const layers = Array.from(new Set(polygons.map((p) => p.layer))).sort((a, b) => a - b);
  const layerIndex = new Map<number, number>();
  layers.forEach((l, i) => layerIndex.set(l, i));

  // Z geometry in MICROMETERS (pre-scale). thickness ~0.5µm, gap so slabs stack visibly.
  const layerGapUm = 1.0;
  const thicknessUm = 0.5;

  const positions: number[] = [];
  const indices: number[] = [];
  let vbase = 0;
  let triCount = 0;

  // Track XY bbox in µm for uniform scaling at the end.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const poly of polygons) {
    if (triCount >= MAX_TRIS) break;
    const li = layerIndex.get(poly.layer) ?? 0;
    const z0 = li * layerGapUm;
    const z1 = z0 + thicknessUm;

    // Triangulate the ring (guarded).
    let tris: [number, number, number][];
    try {
      tris = earClip(poly.points);
    } catch {
      tris = [];
    }
    if (tris.length === 0) continue;

    // Deduped closing point handling: earClip may have used the ring minus a closing dup, but our
    // indices reference the original poly.points order (earClip indexes into the ORIGINAL ring it
    // received). We pass poly.points; the returned indices are valid into poly.points (minus the
    // possibly-dropped last dup, whose index earClip never emits). So use poly.points directly.
    const ring = poly.points;
    const nring = ring.length;

    // Update bbox.
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }

    // Emit bottom ring vertices [0..n), top ring vertices [n..2n).
    for (const [x, y] of ring) positions.push(x, y, z0);
    for (const [x, y] of ring) positions.push(x, y, z1);
    const bottom = vbase;
    const top = vbase + nring;

    // Bottom face (wind DOWN → reverse). Top face (wind UP).
    for (const [a, b, c] of tris) {
      if (triCount + 2 > MAX_TRIS) break;
      // top face, CCW as seen from +Z
      indices.push(top + a, top + b, top + c);
      // bottom face, reversed
      indices.push(bottom + a, bottom + c, bottom + b);
      triCount += 2;
    }

    // Side walls: quad per ring edge (i → i+1).
    for (let i = 0; i < nring; i++) {
      if (triCount + 2 > MAX_TRIS) break;
      const j = (i + 1) % nring;
      const b0 = bottom + i;
      const b1 = bottom + j;
      const t0 = top + i;
      const t1 = top + j;
      // Two triangles (outward-ish; normals recomputed anyway).
      indices.push(b0, b1, t1);
      indices.push(b0, t1, t0);
      triCount += 2;
    }

    vbase += nring * 2;
  }

  if (indices.length === 0) {
    throw new Error("GDSII polygons could not be triangulated into a mesh.");
  }

  // Uniform scale so the max XY dimension maps to ~TARGET_MAX_MM; Z scaled the same factor.
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const maxSpan = Math.max(spanX, spanY, 1e-6);
  const scale = TARGET_MAX_MM / maxSpan;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = (positions[i] - cx) * scale;
    positions[i + 1] = (positions[i + 1] - cy) * scale;
    positions[i + 2] = positions[i + 2] * scale;
  }

  const normals = computeNormals(positions, indices);

  return {
    id: newId("feat"),
    name: name ?? libName ?? "GDSII layout",
    type: "meshBody",
    positions,
    indices,
    normals,
    source: {
      prompt: `GDSII layout: ${libName ?? name ?? "unnamed"}`,
      fileId: undefined,
    },
  };
}

/** Per-vertex normals accumulated from face normals. */
function computeNormals(positions: number[], indices: number[]): number[] {
  const normals = new Array<number>(positions.length).fill(0);
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * 3;
    const ib = indices[t + 1] * 3;
    const ic = indices[t + 2] * 3;
    const ax = positions[ia];
    const ay = positions[ia + 1];
    const az = positions[ia + 2];
    const bx = positions[ib];
    const by = positions[ib + 1];
    const bz = positions[ib + 2];
    const cx = positions[ic];
    const cy = positions[ic + 1];
    const cz = positions[ic + 2];
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const idx of [ia, ib, ic]) {
      normals[idx] += nx;
      normals[idx + 1] += ny;
      normals[idx + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return normals;
}

// ────────────────────────────────────────────────────────────────────────────
// importGdsFile — dispatch on extension.
// ────────────────────────────────────────────────────────────────────────────
export function importGdsFile(name: string, buffer: ArrayBuffer): Feature | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".gds") || lower.endsWith(".gdsii") || lower.endsWith(".gds2")) {
    return gdsiiToMeshBody(buffer, name.replace(/\.[^.]+$/, ""));
  }
  return null;
}
