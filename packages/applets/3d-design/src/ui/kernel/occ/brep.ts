/**
 * OCCT's BRep text (`BRepTools::Write`), read and written here for the exact geometry the kernel's facade does not
 * hand over: the frame of a circle or a plane, a cone's apex, a B-spline surface's control net, and the
 * constructions it has no call for (an edge on a surface by its pcurve, an arc or an ellipse with a chosen frame, a
 * rational Bezier). The facade writes geometry at 17 significant digits (`toBREP`), so what is read here is the
 * kernel's own numbers; locations are written at 15 (`TopTools_LocationSet::Write`).
 *
 * The format is OCCT's (`GeomTools_CurveSet`, `GeomTools_Curve2dSet`, `GeomTools_SurfaceSet`, `TopTools_LocationSet`,
 * `BRepTools_ShapeSet`, OCCT 8.0.1). A TShape is referred to by `count − index + 1`, and a composite location is the
 * product, read in order, of `datum^power · result`.
 */
import type { Vec3 } from "../geom";

/** A rigid (or scaled) placement: rows of a 3×4 matrix [r00 r01 r02 tx, r10 r11 r12 ty, r20 r21 r22 tz]. */
export type Trsf = number[];

export type Curve3 =
  | { kind: "line"; p: Vec3; d: Vec3 }
  | { kind: "circle"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r: number }
  | { kind: "ellipse"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r1: number; r2: number }
  | { kind: "parabola"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; focal: number }
  | { kind: "hyperbola"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r1: number; r2: number }
  | { kind: "bezier"; degree: number; poles: Vec3[]; weights?: number[] }
  | {
      kind: "bspline";
      degree: number;
      periodic: boolean;
      poles: Vec3[];
      weights?: number[];
      knots: number[];
      multiplicities: number[];
    }
  | { kind: "trimmed"; u1: number; u2: number; basis: Curve3 }
  | { kind: "offset"; offset: number; d: Vec3; basis: Curve3 };

export type Surface =
  | { kind: "plane"; p: Vec3; n: Vec3; x: Vec3; y: Vec3 }
  | { kind: "cylinder"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r: number }
  | { kind: "cone"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r: number; angle: number }
  | { kind: "sphere"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r: number }
  | { kind: "torus"; p: Vec3; n: Vec3; x: Vec3; y: Vec3; r1: number; r2: number }
  | { kind: "extrusion"; d: Vec3; basis: Curve3 }
  | { kind: "revolution"; p: Vec3; d: Vec3; basis: Curve3 }
  | { kind: "bezier"; uDegree: number; vDegree: number; poles: Vec3[][]; weights?: number[][] }
  | {
      kind: "bspline";
      uDegree: number;
      vDegree: number;
      uPeriodic: boolean;
      vPeriodic: boolean;
      poles: Vec3[][];
      weights?: number[][];
      uKnots: number[];
      uMultiplicities: number[];
      vKnots: number[];
      vMultiplicities: number[];
    }
  | { kind: "trimmed"; u1: number; u2: number; v1: number; v2: number; basis: Surface }
  | { kind: "offset"; offset: number; basis: Surface };

type Vec2 = [number, number];

/** A 2D curve: a pcurve, in its surface's (u, v). */
export type Curve2 =
  | { kind: "line"; p: Vec2; d: Vec2 }
  | { kind: "circle"; p: Vec2; x: Vec2; y: Vec2; r: number }
  | { kind: "ellipse"; p: Vec2; x: Vec2; y: Vec2; r1: number; r2: number }
  | { kind: "parabola"; p: Vec2; x: Vec2; y: Vec2; focal: number }
  | { kind: "hyperbola"; p: Vec2; x: Vec2; y: Vec2; r1: number; r2: number }
  | { kind: "bezier"; degree: number; poles: Vec2[]; weights?: number[] }
  | { kind: "bspline"; degree: number; periodic: boolean; poles: Vec2[]; weights?: number[]; knots: number[]; multiplicities: number[] }
  | { kind: "trimmed"; u1: number; u2: number; basis: Curve2 }
  | { kind: "offset"; offset: number; basis: Curve2 };

// ── reading ─────────────────────────────────────────────────────────────────────────────────────────────────────

class Tokens {
  private at = 0;
  constructor(private readonly items: string[]) {}
  word(): string {
    const w = this.items[this.at++];
    if (w === undefined) throw new Error("BRep text ended early");
    return w;
  }
  num(): number {
    const w = this.word();
    const n = Number(w);
    if (!Number.isFinite(n)) throw new Error(`BRep text: expected a number, read "${w}"`);
    return n;
  }
  int(): number {
    return Math.trunc(this.num());
  }
  vec(): Vec3 {
    return [this.num(), this.num(), this.num()];
  }
  vec2(): [number, number] {
    return [this.num(), this.num()];
  }
}

/** The text between `header` and the next section, as tokens (a regularity is glued to its number: "2C0"). */
function section(text: string, header: string, next: string[]): Tokens {
  const start = text.indexOf(`\n${header} `);
  if (start < 0) return new Tokens([]);
  let end = text.length;
  for (const h of next) {
    const at = text.indexOf(`\n${h} `, start + 1);
    if (at >= 0 && at < end) end = at;
  }
  const body = text.slice(start + header.length + 2, end);
  return new Tokens(body.replace(/(\d)([CG][0-9N])/g, "$1 $2").split(/\s+/).filter(Boolean));
}

const IDENTITY: Trsf = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export function multiply(a: Trsf, b: Trsf): Trsf {
  const out = new Array<number>(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++)
      out[r * 4 + c] = a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]!;
    out[r * 4 + 3] = a[r * 4]! * b[3]! + a[r * 4 + 1]! * b[7]! + a[r * 4 + 2]! * b[11]! + a[r * 4 + 3]!;
  }
  return out;
}

function invert(t: Trsf): Trsf {
  const [a, b, c, , d, e, f, , g, h, i] = t as [number, number, number, number, number, number, number, number, number, number, number];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const m = [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
  const tx = t[3]!, ty = t[7]!, tz = t[11]!;
  return [
    m[0]!, m[1]!, m[2]!, -(m[0]! * tx + m[1]! * ty + m[2]! * tz),
    m[3]!, m[4]!, m[5]!, -(m[3]! * tx + m[4]! * ty + m[5]! * tz),
    m[6]!, m[7]!, m[8]!, -(m[6]! * tx + m[7]! * ty + m[8]! * tz),
  ];
}

function power(t: Trsf, p: number): Trsf {
  let base = p < 0 ? invert(t) : t;
  let out = IDENTITY;
  for (let k = 0; k < Math.abs(p); k++) out = multiply(out, base);
  return out;
}

function readLocations(text: string): Trsf[] {
  const tk = section(text, "Locations", ["Curve2ds"]);
  const n = text.includes("\nLocations ") ? tk.int() : 0;
  const list: Trsf[] = [];
  for (let i = 0; i < n; i++) {
    const type = tk.int();
    if (type === 1) {
      const m: number[] = [];
      for (let k = 0; k < 12; k++) m.push(tk.num());
      list.push(m);
    } else {
      let l = tk.int();
      let acc = IDENTITY;
      while (l !== 0) {
        const p = tk.int();
        acc = multiply(power(list[l - 1]!, p), acc);
        l = tk.int();
      }
      list.push(acc);
    }
  }
  return list;
}

function readCurve3(tk: Tokens): Curve3 {
  const type = tk.int();
  switch (type) {
    case 1:
      return { kind: "line", p: tk.vec(), d: tk.vec() };
    case 2:
      return { kind: "circle", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r: tk.num() };
    case 3:
      return { kind: "ellipse", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r1: tk.num(), r2: tk.num() };
    case 4:
      return { kind: "parabola", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), focal: tk.num() };
    case 5:
      return { kind: "hyperbola", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r1: tk.num(), r2: tk.num() };
    case 6: {
      const rational = tk.int() === 1;
      const degree = tk.int();
      const poles: Vec3[] = [];
      const weights: number[] = [];
      for (let i = 0; i <= degree; i++) {
        poles.push(tk.vec());
        if (rational) weights.push(tk.num());
      }
      return { kind: "bezier", degree, poles, weights: rational ? weights : undefined };
    }
    case 7: {
      const rational = tk.int() === 1;
      const periodic = tk.int() === 1;
      const degree = tk.int();
      const nPoles = tk.int();
      const nKnots = tk.int();
      const poles: Vec3[] = [];
      const weights: number[] = [];
      for (let i = 0; i < nPoles; i++) {
        poles.push(tk.vec());
        if (rational) weights.push(tk.num());
      }
      const knots: number[] = [];
      const multiplicities: number[] = [];
      for (let i = 0; i < nKnots; i++) {
        knots.push(tk.num());
        multiplicities.push(tk.int());
      }
      return { kind: "bspline", degree, periodic, poles, weights: rational ? weights : undefined, knots, multiplicities };
    }
    case 8: {
      const u1 = tk.num();
      const u2 = tk.num();
      return { kind: "trimmed", u1, u2, basis: readCurve3(tk) };
    }
    case 9: {
      const offset = tk.num();
      const d = tk.vec();
      return { kind: "offset", offset, d, basis: readCurve3(tk) };
    }
    default:
      throw new Error(`BRep text: unknown curve type ${type}`);
  }
}

function readSurface(tk: Tokens): Surface {
  const type = tk.int();
  switch (type) {
    case 1:
      return { kind: "plane", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec() };
    case 2:
      return { kind: "cylinder", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r: tk.num() };
    case 3:
      return { kind: "cone", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r: tk.num(), angle: tk.num() };
    case 4:
      return { kind: "sphere", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r: tk.num() };
    case 5:
      return { kind: "torus", p: tk.vec(), n: tk.vec(), x: tk.vec(), y: tk.vec(), r1: tk.num(), r2: tk.num() };
    case 6: {
      const d = tk.vec();
      return { kind: "extrusion", d, basis: readCurve3(tk) };
    }
    case 7: {
      const p = tk.vec();
      const d = tk.vec();
      return { kind: "revolution", p, d, basis: readCurve3(tk) };
    }
    case 8: {
      const uRational = tk.int() === 1;
      const vRational = tk.int() === 1;
      const uDegree = tk.int();
      const vDegree = tk.int();
      const rational = uRational || vRational;
      const poles: Vec3[][] = [];
      const weights: number[][] = [];
      for (let i = 0; i <= uDegree; i++) {
        const row: Vec3[] = [];
        const wrow: number[] = [];
        for (let j = 0; j <= vDegree; j++) {
          row.push(tk.vec());
          if (rational) wrow.push(tk.num());
        }
        poles.push(row);
        weights.push(wrow);
      }
      return { kind: "bezier", uDegree, vDegree, poles, weights: rational ? weights : undefined };
    }
    case 9: {
      const uRational = tk.int() === 1;
      const vRational = tk.int() === 1;
      const uPeriodic = tk.int() === 1;
      const vPeriodic = tk.int() === 1;
      const uDegree = tk.int();
      const vDegree = tk.int();
      const nu = tk.int();
      const nv = tk.int();
      const nuk = tk.int();
      const nvk = tk.int();
      const rational = uRational || vRational;
      const poles: Vec3[][] = [];
      const weights: number[][] = [];
      for (let i = 0; i < nu; i++) {
        const row: Vec3[] = [];
        const wrow: number[] = [];
        for (let j = 0; j < nv; j++) {
          row.push(tk.vec());
          if (rational) wrow.push(tk.num());
        }
        poles.push(row);
        weights.push(wrow);
      }
      const uKnots: number[] = [], uMultiplicities: number[] = [];
      for (let i = 0; i < nuk; i++) {
        uKnots.push(tk.num());
        uMultiplicities.push(tk.int());
      }
      const vKnots: number[] = [], vMultiplicities: number[] = [];
      for (let i = 0; i < nvk; i++) {
        vKnots.push(tk.num());
        vMultiplicities.push(tk.int());
      }
      return {
        kind: "bspline", uDegree, vDegree, uPeriodic, vPeriodic, poles, weights: rational ? weights : undefined,
        uKnots, uMultiplicities, vKnots, vMultiplicities,
      };
    }
    case 10: {
      const u1 = tk.num(), u2 = tk.num(), v1 = tk.num(), v2 = tk.num();
      return { kind: "trimmed", u1, u2, v1, v2, basis: readSurface(tk) };
    }
    case 11: {
      const offset = tk.num();
      return { kind: "offset", offset, basis: readSurface(tk) };
    }
    default:
      throw new Error(`BRep text: unknown surface type ${type}`);
  }
}

function readCurve2(tk: Tokens): Curve2 {
  const type = tk.int();
  switch (type) {
    case 1:
      return { kind: "line", p: tk.vec2(), d: tk.vec2() };
    case 2:
      return { kind: "circle", p: tk.vec2(), x: tk.vec2(), y: tk.vec2(), r: tk.num() };
    case 3:
      return { kind: "ellipse", p: tk.vec2(), x: tk.vec2(), y: tk.vec2(), r1: tk.num(), r2: tk.num() };
    case 4:
      return { kind: "parabola", p: tk.vec2(), x: tk.vec2(), y: tk.vec2(), focal: tk.num() };
    case 5:
      return { kind: "hyperbola", p: tk.vec2(), x: tk.vec2(), y: tk.vec2(), r1: tk.num(), r2: tk.num() };
    case 6: {
      const rational = tk.int() === 1;
      const degree = tk.int();
      const poles: Vec2[] = [];
      const weights: number[] = [];
      for (let i = 0; i <= degree; i++) {
        poles.push(tk.vec2());
        if (rational) weights.push(tk.num());
      }
      return { kind: "bezier", degree, poles, weights: rational ? weights : undefined };
    }
    case 7: {
      const rational = tk.int() === 1;
      const periodic = tk.int() === 1;
      const degree = tk.int();
      const nPoles = tk.int();
      const nKnots = tk.int();
      const poles: Vec2[] = [];
      const weights: number[] = [];
      for (let i = 0; i < nPoles; i++) {
        poles.push(tk.vec2());
        if (rational) weights.push(tk.num());
      }
      const knots: number[] = [];
      const multiplicities: number[] = [];
      for (let i = 0; i < nKnots; i++) {
        knots.push(tk.num());
        multiplicities.push(tk.int());
      }
      return { kind: "bspline", degree, periodic, poles, weights: rational ? weights : undefined, knots, multiplicities };
    }
    case 8: {
      const u1 = tk.num();
      const u2 = tk.num();
      return { kind: "trimmed", u1, u2, basis: readCurve2(tk) };
    }
    case 9: {
      const offset = tk.num();
      return { kind: "offset", offset, basis: readCurve2(tk) };
    }
    default:
      throw new Error(`BRep text: unknown 2D curve type ${type}`);
  }
}

/** Everything a BRep text holds that geometry is read from: locations, curves, pcurves, surfaces and the shapes. */
export interface BrepDocument {
  locations: Trsf[];
  curves2d: Curve2[];
  curves: Curve3[];
  surfaces: Surface[];
  records: ShapeRecord[];
  root: ShapeRef;
  /** The record a reference names. */
  record(ref: ShapeRef): ShapeRecord;
  /** A location by its index (0: none). */
  location(index: number): Trsf;
}

export function parseBrep(text: string): BrepDocument {
  const locations = readLocations(text);
  const { records, root } = readShapes(text);
  return {
    locations,
    curves2d: readCount(text, "Curve2ds", ["Curves"], readCurve2),
    curves: readCount(text, "Curves", CURVES_NEXT, readCurve3),
    surfaces: readCount(text, "Surfaces", SURFACES_NEXT, readSurface),
    records,
    root,
    record: (ref) => records[records.length - ref.index]!,
    location: (index) => at(locations, index),
  };
}

function readCount<T>(text: string, header: string, next: string[], read: (tk: Tokens) => T): T[] {
  if (!text.includes(`\n${header} `)) return [];
  const tk = section(text, header, next);
  const n = tk.int();
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(read(tk));
  return out;
}

/** A reference to a TShape: its orientation (+ - i e), its index (count − position + 1) and its location index. */
export interface ShapeRef {
  orientation: string;
  index: number;
  location: number;
}

export interface ShapeRecord {
  type: string;
  /** Face: [surface index, location index]. Edge: its 3D curve [curve index, location index, first, last]. */
  surface?: [number, number];
  curve?: [number, number, number, number];
  /** Edge: its curves on surfaces (a seam has two, `c2d` for the forward edge and `c2d2` for the reversed one). */
  pcurves?: { c2d: number; c2d2?: number; surface: number; location: number; first: number; last: number }[];
  degenerated?: boolean;
  subs?: ShapeRef[];
}

const SHAPE_TYPES = new Set(["Ve", "Ed", "Wi", "Fa", "Sh", "So", "CS", "Co"]);

function readShapes(text: string): { records: ShapeRecord[]; root: { orientation: string; index: number; location: number } } {
  const at = text.indexOf("\nTShapes ");
  if (at < 0) throw new Error("BRep text has no TShapes");
  const tk = new Tokens(text.slice(at + 9).replace(/(\d)([CG][0-9N])/g, "$1 $2").split(/\s+/).filter(Boolean));
  const n = tk.int();
  const records: ShapeRecord[] = [];
  for (let i = 0; i < n; i++) {
    const type = tk.word();
    if (!SHAPE_TYPES.has(type)) throw new Error(`BRep text: unknown shape "${type}"`);
    const record: ShapeRecord = { type };
    if (type === "Ve") {
      tk.num();
      tk.vec();
      for (;;) {
        tk.num();
        const rep = tk.int();
        if (rep === 0) break;
        if (rep === 1) (tk.int(), tk.int());
        else if (rep === 2) (tk.int(), tk.int(), tk.int());
        else if (rep === 3) (tk.num(), tk.int(), tk.int());
        else throw new Error(`BRep text: unknown vertex representation ${rep}`);
      }
    } else if (type === "Ed") {
      tk.num();
      tk.int();
      tk.int();
      record.degenerated = tk.int() === 1;
      for (;;) {
        const rep = tk.int();
        if (rep === 0) break;
        if (rep === 1) {
          const c = tk.int(), l = tk.int(), f = tk.num(), s = tk.num();
          record.curve = [c, l, f, s];
        } else if (rep === 2) {
          const c2d = tk.int(), surface = tk.int(), location = tk.int(), first = tk.num(), last = tk.num();
          (record.pcurves ??= []).push({ c2d, surface, location, first, last });
        } else if (rep === 3) {
          const c2d = tk.int(), c2d2 = tk.int();
          tk.word();
          const surface = tk.int(), location = tk.int(), first = tk.num(), last = tk.num();
          (record.pcurves ??= []).push({ c2d, c2d2, surface, location, first, last });
        }
        else if (rep === 4) (tk.word(), tk.int(), tk.int(), tk.int(), tk.int());
        else if (rep === 5) (tk.int(), tk.int());
        else if (rep === 6) (tk.int(), tk.int(), tk.int());
        else if (rep === 7) (tk.int(), tk.int(), tk.int(), tk.int());
        else throw new Error(`BRep text: unknown edge representation ${rep}`);
      }
    } else if (type === "Fa") {
      tk.int();
      tk.num();
      record.surface = [tk.int(), tk.int()];
    }
    // The flags (seven 0/1 digits). A face with a triangulation writes "2 <index>" before them.
    let flags = tk.word();
    if (type === "Fa" && flags === "2") {
      tk.int();
      flags = tk.word();
    }
    if (!/^[01]{7}$/.test(flags)) throw new Error(`BRep text: expected the flags of a ${type}, read "${flags}"`);
    record.subs = [];
    for (let w = tk.word(); w !== "*"; w = tk.word()) record.subs.push({ orientation: w[0]!, index: Number(w.slice(1)), location: tk.int() });
    records.push(record);
  }
  const ref = tk.word();
  return { records, root: { orientation: ref[0]!, index: Number(ref.slice(1)), location: tk.int() } };
}

const at = (list: Trsf[], index: number): Trsf => (index === 0 ? IDENTITY : list[index - 1]!);

export function applyPoint(t: Trsf, p: Vec3): Vec3 {
  return [
    t[0]! * p[0] + t[1]! * p[1] + t[2]! * p[2] + t[3]!,
    t[4]! * p[0] + t[5]! * p[1] + t[6]! * p[2] + t[7]!,
    t[8]! * p[0] + t[9]! * p[1] + t[10]! * p[2] + t[11]!,
  ];
}

function applyDir(t: Trsf, d: Vec3): Vec3 {
  const v: Vec3 = [
    t[0]! * d[0] + t[1]! * d[1] + t[2]! * d[2],
    t[4]! * d[0] + t[5]! * d[1] + t[6]! * d[2],
    t[8]! * d[0] + t[9]! * d[1] + t[10]! * d[2],
  ];
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : v;
}

/** The trsf's length scale (1 for a placement). */
function scaleOf(t: Trsf): number {
  return Math.hypot(t[0]!, t[4]!, t[8]!);
}

const isIdentity = (t: Trsf) => t.every((v, i) => v === IDENTITY[i]);

export function moveCurve(c: Curve3, t: Trsf): Curve3 {
  if (isIdentity(t)) return c;
  const s = scaleOf(t);
  switch (c.kind) {
    case "line":
      return { kind: "line", p: applyPoint(t, c.p), d: applyDir(t, c.d) };
    case "circle":
      return { ...c, p: applyPoint(t, c.p), n: applyDir(t, c.n), x: applyDir(t, c.x), y: applyDir(t, c.y), r: c.r * s };
    case "ellipse":
    case "hyperbola":
      return { ...c, p: applyPoint(t, c.p), n: applyDir(t, c.n), x: applyDir(t, c.x), y: applyDir(t, c.y), r1: c.r1 * s, r2: c.r2 * s };
    case "parabola":
      return { ...c, p: applyPoint(t, c.p), n: applyDir(t, c.n), x: applyDir(t, c.x), y: applyDir(t, c.y), focal: c.focal * s };
    case "bezier":
    case "bspline":
      return { ...c, poles: c.poles.map((p) => applyPoint(t, p)) };
    case "trimmed":
      return { ...c, basis: moveCurve(c.basis, t) };
    case "offset":
      return { ...c, offset: c.offset * s, d: applyDir(t, c.d), basis: moveCurve(c.basis, t) };
  }
}

export function moveSurface(f: Surface, t: Trsf): Surface {
  if (isIdentity(t)) return f;
  const s = scaleOf(t);
  const frame = <T extends { p: Vec3; n: Vec3; x: Vec3; y: Vec3 }>(g: T): T => ({
    ...g, p: applyPoint(t, g.p), n: applyDir(t, g.n), x: applyDir(t, g.x), y: applyDir(t, g.y),
  });
  switch (f.kind) {
    case "plane":
      return frame(f);
    case "cylinder":
    case "sphere":
      return { ...frame(f), r: f.r * s };
    case "cone":
      return { ...frame(f), r: f.r * s };
    case "torus":
      return { ...frame(f), r1: f.r1 * s, r2: f.r2 * s };
    case "extrusion":
      return { ...f, d: applyDir(t, f.d), basis: moveCurve(f.basis, t) };
    case "revolution":
      return { ...f, p: applyPoint(t, f.p), d: applyDir(t, f.d), basis: moveCurve(f.basis, t) };
    case "bezier":
    case "bspline":
      return { ...f, poles: f.poles.map((row) => row.map((p) => applyPoint(t, p))) };
    case "trimmed":
      return { ...f, basis: moveSurface(f.basis, t) };
    case "offset":
      return { ...f, offset: f.offset * s, basis: moveSurface(f.basis, t) };
  }
}

const CURVES_NEXT = ["Polygon3D", "PolygonOnTriangulations", "Surfaces", "Triangulations", "TShapes"];
const SURFACES_NEXT = ["Triangulations", "TShapes"];

/** The 3D curve of the BRep text's root edge, placed in the world, with the edge's range; null when it has none. */
export function edgeCurveOf(text: string): { curve: Curve3; first: number; last: number; degenerated: boolean } | null {
  const locations = readLocations(text);
  const { records, root } = readShapes(text);
  const edge = records[records.length - root.index];
  if (!edge || edge.type !== "Ed") throw new Error("the BRep text's root is not an edge");
  if (!edge.curve) return null;
  const curves = readCurve3sOf(text);
  const [ci, li, first, last] = edge.curve;
  const placed = multiply(at(locations, root.location), at(locations, li));
  return { curve: moveCurve(curves[ci - 1]!, placed), first, last, degenerated: !!edge.degenerated };
}

function readCurve3sOf(text: string): Curve3[] {
  return readCount(text, "Curves", CURVES_NEXT, readCurve3);
}

/** The surface of the BRep text's root face, placed in the world, and whether the face is reversed. */
export function faceSurfaceOf(text: string): { surface: Surface; reversed: boolean } {
  const locations = readLocations(text);
  const { records, root } = readShapes(text);
  const face = records[records.length - root.index];
  if (!face || face.type !== "Fa" || !face.surface) throw new Error("the BRep text's root is not a face with a surface");
  const surfaces = readCount(text, "Surfaces", SURFACES_NEXT, readSurface);
  const [si, li] = face.surface;
  const placed = multiply(at(locations, root.location), at(locations, li));
  return { surface: moveSurface(surfaces[si - 1]!, placed), reversed: root.orientation === "-" };
}

/** A curve with its trimming taken off (what OCCT's adaptors read through). */
export function basisCurve(c: Curve3): Curve3 {
  return c.kind === "trimmed" ? basisCurve(c.basis) : c;
}

/** A surface with its rectangular trimming taken off (what OCCT's adaptors read through). */
export function basisSurface(f: Surface): Surface {
  return f.kind === "trimmed" ? basisSurface(f.basis) : f;
}

// ── writing ─────────────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: number) => (Object.is(v, -0) ? "0" : String(v));
const vec = (v: readonly number[]) => v.map(num).join(" ");

function writeCurve3(c: Curve3): string {
  switch (c.kind) {
    case "line":
      return `1 ${vec(c.p)} ${vec(c.d)}`;
    case "circle":
      return `2 ${vec(c.p)} ${vec(c.n)} ${vec(c.x)} ${vec(c.y)} ${num(c.r)}`;
    case "ellipse":
      return `3 ${vec(c.p)} ${vec(c.n)} ${vec(c.x)} ${vec(c.y)} ${num(c.r1)} ${num(c.r2)}`;
    case "bezier":
      return `6 ${c.weights ? 1 : 0} ${c.degree} ${c.poles.map((p, i) => vec(p) + (c.weights ? ` ${num(c.weights[i]!)}` : "")).join(" ")}`;
    case "bspline": {
      const rational = !!c.weights;
      const poles = c.poles.map((p, i) => vec(p) + (rational ? ` ${num(c.weights![i]!)}` : "")).join(" ");
      const knots = c.knots.map((k, i) => `${num(k)} ${c.multiplicities[i]}`).join(" ");
      return `7 ${rational ? 1 : 0} ${c.periodic ? 1 : 0} ${c.degree} ${c.poles.length} ${c.knots.length} ${poles} ${knots}`;
    }
    case "trimmed":
      return `8 ${num(c.u1)} ${num(c.u2)}\n${writeCurve3(c.basis)}`;
    case "offset":
      return `9 ${num(c.offset)} ${vec(c.d)}\n${writeCurve3(c.basis)}`;
    default:
      throw new Error(`the BRep writer has no ${c.kind} curve`);
  }
}

function writeSurface(f: Surface): string {
  switch (f.kind) {
    case "plane":
      return `1 ${vec(f.p)} ${vec(f.n)} ${vec(f.x)} ${vec(f.y)}`;
    case "cylinder":
      return `2 ${vec(f.p)} ${vec(f.n)} ${vec(f.x)} ${vec(f.y)} ${num(f.r)}`;
    case "cone":
      return `3 ${vec(f.p)} ${vec(f.n)} ${vec(f.x)} ${vec(f.y)} ${num(f.r)} ${num(f.angle)}`;
    case "sphere":
      return `4 ${vec(f.p)} ${vec(f.n)} ${vec(f.x)} ${vec(f.y)} ${num(f.r)}`;
    case "torus":
      return `5 ${vec(f.p)} ${vec(f.n)} ${vec(f.x)} ${vec(f.y)} ${num(f.r1)} ${num(f.r2)}`;
    case "extrusion":
      return `6 ${vec(f.d)}\n${writeCurve3(f.basis)}`;
    case "revolution":
      return `7 ${vec(f.p)} ${vec(f.d)}\n${writeCurve3(f.basis)}`;
    case "bezier": {
      const r = f.weights ? 1 : 0;
      const poles = f.poles.flatMap((row, i) => row.map((p, j) => vec(p) + (f.weights ? ` ${num(f.weights[i]![j]!)}` : ""))).join(" ");
      return `8 ${r} ${r} ${f.uDegree} ${f.vDegree} ${poles}`;
    }
    case "bspline": {
      // GeomTools_SurfaceSet: rational flags, periodic flags, degrees, pole counts, knot counts, the poles row by row
      // (u, then v) each with its weight when rational, then the u knots and the v knots with their multiplicities.
      const r = f.weights ? 1 : 0;
      const poles = f.poles.flatMap((row, i) => row.map((p, j) => vec(p) + (f.weights ? ` ${num(f.weights[i]![j]!)}` : ""))).join(" ");
      const knots = (k: number[], m: number[]) => k.map((x, i) => `${num(x)} ${m[i]}`).join(" ");
      return `9 ${r} ${r} ${f.uPeriodic ? 1 : 0} ${f.vPeriodic ? 1 : 0} ${f.uDegree} ${f.vDegree} ${f.poles.length} ${f.poles[0]!.length} ${f.uKnots.length} ${f.vKnots.length} ${poles} ${knots(f.uKnots, f.uMultiplicities)} ${knots(f.vKnots, f.vMultiplicities)}`;
    }
    case "trimmed":
      return `10 ${num(f.u1)} ${num(f.u2)} ${num(f.v1)} ${num(f.v2)}\n${writeSurface(f.basis)}`;
    case "offset":
      return `11 ${num(f.offset)}\n${writeSurface(f.basis)}`;
    default:
      throw new Error(`the BRep writer has no ${(f as { kind: string }).kind} surface`);
  }
}

/** An edge of a BRep document: a 3D curve, or a pcurve (a 2D line) on a surface; between two vertices. */
export type EdgeSpec =
  | { curve: Curve3; first: number; last: number; from: number; to: number }
  | { pcurve: { p: [number, number]; d: [number, number] }; surface: number; first: number; last: number; from: number; to: number };

/**
 * A BRep document of vertices, edges, wires and at most one face, for `fromBREP`. Vertices are points; an edge names
 * its two vertices by index (the same index twice closes it); a wire lists edge indices in order; the face lies on
 * `surfaces[face.surface]` and is bounded by the wires (the first is its outer boundary). The root is the face when
 * there is one, else the last wire, else the last edge.
 */
export function writeBrep(doc: {
  surfaces?: Surface[];
  vertices: Vec3[];
  edges: EdgeSpec[];
  wires?: number[][];
  face?: { surface: number; wires: number[] };
}): string {
  const curves: string[] = [];
  const curves2d: string[] = [];
  const surfaces = (doc.surfaces ?? []).map(writeSurface);
  // TShapes are written leaves first; a reference is `count − index + 1` (1-based index in this list).
  const shapes: string[] = [];
  const vertexAt = doc.vertices.map((p) => {
    shapes.push(`Ve\n1e-07\n${vec(p)}\n0 0\n\n0101101\n*`);
    return shapes.length;
  });
  const edgeAt = doc.edges.map((e) => {
    let rep: string;
    if ("curve" in e) {
      curves.push(writeCurve3(e.curve));
      rep = `1  ${curves.length} 0 ${num(e.first)} ${num(e.last)}`;
    } else {
      curves2d.push(`1 ${vec(e.pcurve.p)} ${vec(e.pcurve.d)}`);
      rep = `2  ${curves2d.length} ${e.surface + 1} 0 ${num(e.first)} ${num(e.last)}`;
    }
    shapes.push({ rep, from: vertexAt[e.from]!, to: vertexAt[e.to]! } as never);
    return shapes.length;
  });
  const wireAt = (doc.wires ?? []).map((w) => {
    shapes.push({ wire: w.map((i) => edgeAt[i]!) } as never);
    return shapes.length;
  });
  if (doc.face) shapes.push({ face: doc.face } as never);
  const count = shapes.length;
  const ref = (index: number) => count - index + 1;
  const text = shapes.map((s) => {
    if (typeof s === "string") return s;
    const r = s as unknown as { rep?: string; from?: number; to?: number; wire?: number[]; face?: { surface: number; wires: number[] } };
    if (r.rep) return `Ed\n 1e-07 1 1 0\n${r.rep}\n0\n\n0101000\n+${ref(r.from!)} 0 -${ref(r.to!)} 0 *`;
    if (r.wire) return `Wi\n\n0101100\n${r.wire.map((e) => `+${ref(e)} 0`).join(" ")} *`;
    return `Fa\n0  1e-07 ${r.face!.surface + 1} 0\n\n0101000\n${r.face!.wires.map((w) => `+${ref(wireAt[w]!)} 0`).join(" ")} *`;
  });
  return [
    "",
    "CASCADE Topology V3, (c) Open Cascade",
    "Locations 0",
    `Curve2ds ${curves2d.length}`,
    ...curves2d,
    `Curves ${curves.length}`,
    ...curves,
    "Polygon3D 0",
    "PolygonOnTriangulations 0",
    `Surfaces ${surfaces.length}`,
    ...surfaces,
    "Triangulations 0",
    "",
    `TShapes ${count}`,
    ...text,
    "",
    "+1 0",
    "",
  ].join("\n");
}
