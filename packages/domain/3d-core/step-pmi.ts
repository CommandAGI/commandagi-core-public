/**
 * PMI IN A STEP FILE (docs/engineering.md § PMI in STEP): a document's tolerances, datums and surface finishes written
 * into the STEP file of its rebuild as AP242 semantic PMI (ISO 10303-242), and read back from one.
 *
 * The kernel writes the geometry and the products (`./step-structure.ts`); it has no GD&T writer. So this file reads
 * the written text, finds the face each annotation is on, and adds the PMI entities after the geometry, in the forms
 * the CAx-IF recommended practices for semantic PMI give (the same forms OCCT's own writer makes):
 *
 *   a datum feature        DATUM_FEATURE on the face, its DATUM (the letter) by a SHAPE_ASPECT_RELATIONSHIP
 *   a feature control      `<characteristic>_TOLERANCE` on a SHAPE_ASPECT of the face, its datums a DATUM_SYSTEM of
 *   frame                  DATUM_REFERENCE_COMPARTMENTs; MMC and LMC a GEOMETRIC_TOLERANCE_WITH_MODIFIERS; a Ø zone a
 *                          TOLERANCE_ZONE of the form 'cylindrical or circular'
 *   a dimension, a hole    DIMENSIONAL_SIZE ('diameter', 'radius') or DIMENSIONAL_LOCATION ('linear distance') with
 *                          its nominal in a SHAPE_DIMENSION_REPRESENTATION; its tolerance a PLUS_MINUS_TOLERANCE of a
 *                          TOLERANCE_VALUE (deviations) or of a LIMITS_AND_FITS (an ISO 286 class)
 *   a surface finish       a PROPERTY_DEFINITION of a SHAPE_ASPECT of the face, represented by a
 *                          SURFACE_TEXTURE_REPRESENTATION: Ra, the material-removal requirement and the process
 *
 * Each shape aspect names its face by a GEOMETRIC_ITEM_SPECIFIC_USAGE of the ADVANCED_FACE. A face is found as a TopoRef
 * is resolved: the face nearest the anchor's point, in every placement of every part of the file. An annotation that
 * is on no face of the file (off the exported bodies, between two parts) is not written, and is named with the reason.
 * Each entity carries the annotation's id as its name, so reading the file back gives the same ids.
 *
 * Not written, because AP242 has no semantic place for them: where a label stands (`textAt`, leaders), notes, angular
 * dimensions and the RFS modifier (`S`: the default of both standards, so a frame without one reads the same).
 *
 * Pure: no kernel. Reading parses the file's DATA section (ISO 10303-21) itself.
 */
import { anchorPoint, mainAnchor, type Anchor, type AnchorGroup, type Annotation, type DatumReference, type DatumTarget, type FeatureControlFrame, type GdtCharacteristic, type SupplementalShape, type ValueFormats } from "./annotations";
import type { Vec3 } from "./kernel/geom";
import type { HoleObservation } from "./observation";
import { IDENTITY34, inverse34, multiply34, type Matrix34 } from "./step-structure";
import { decode, fileMillimetres, is, isValidationProperty, itemsOf, refList, supplementalShapes, type PmiRecord, type Shape } from "./step-pmi-schema";
import { classDeviations, type DimensionTolerance } from "./tolerances";

// ── ISO 10303-21: the DATA section as entities ──────────────────────────────────────────────────────────────────

/** A parameter of an entity: a number, a string, a reference, an enumeration, a typed value, a list, `$` (null), `*`. */
export type StepValue = number | string | null | { ref: number } | { enum: string } | { typed: string; value: StepValue } | { derived: true } | StepValue[];

/** An entity instance: one partial entity for a simple instance, several for a complex one `( A() B() )`. */
export interface StepEntity {
  id: number;
  parts: { type: string; args: StepValue[] }[];
}

/** The entities of a STEP file's DATA section, by instance number. */
export function parseStepEntities(text: string): Map<number, StepEntity> {
  const out = new Map<number, StepEntity>();
  const data = dataSection(text);
  if (!data) return out;
  for (const statement of statements(text.slice(data.start, data.end))) {
    const m = /^\s*#(\d+)\s*=\s*/.exec(statement);
    if (!m) continue;
    const p = new Params(statement, m[0].length);
    try {
      out.set(Number(m[1]), { id: Number(m[1]), parts: p.instance() });
    } catch {
      // An instance this parser cannot read is left out; nothing of the PMI depends on one it does not know.
    }
  }
  return out;
}

function dataSection(text: string): { start: number; end: number } | null {
  const data = /\bDATA\s*(\([^)]*\))?\s*;/.exec(text);
  if (!data) return null;
  const start = data.index + data[0].length;
  const end = text.lastIndexOf("ENDSEC");
  return end > start ? { start, end } : null;
}

/** The statements of a section, each without its `;`: split outside strings and comments. */
function statements(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      for (i++; i < text.length; i++) if (text[i] === "'") { if (text[i + 1] === "'") i++; else break; }
    } else if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? text.length : close + 1;
    } else if (c === ";") {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return out;
}

class Params {
  constructor(
    private s: string,
    private i: number,
  ) {}
  private ws() {
    while (this.i < this.s.length) {
      if (/\s/.test(this.s[this.i]!)) this.i++;
      else if (this.s.startsWith("/*", this.i)) {
        const close = this.s.indexOf("*/", this.i + 2);
        this.i = close < 0 ? this.s.length : close + 2;
      } else break;
    }
  }
  private keyword(): string {
    this.ws();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.s.slice(this.i, this.i + 200));
    if (!m) throw new Error(`a keyword at ${this.i}`);
    this.i += m[0].length;
    return m[0].toUpperCase();
  }
  private expect(c: string) {
    this.ws();
    if (this.s[this.i] !== c) throw new Error(`${c} at ${this.i}`);
    this.i++;
  }
  instance(): StepEntity["parts"] {
    this.ws();
    if (this.s[this.i] === "(") {
      this.i++;
      const parts: StepEntity["parts"] = [];
      for (;;) {
        this.ws();
        if (this.s[this.i] === ")") return parts;
        const type = this.keyword();
        parts.push({ type, args: this.list() });
      }
    }
    const type = this.keyword();
    return [{ type, args: this.list() }];
  }
  private list(): StepValue[] {
    this.expect("(");
    const out: StepValue[] = [];
    this.ws();
    if (this.s[this.i] === ")") {
      this.i++;
      return out;
    }
    for (;;) {
      out.push(this.value());
      this.ws();
      const c = this.s[this.i++];
      if (c === ")") return out;
      if (c !== ",") throw new Error(`, or ) at ${this.i - 1}`);
    }
  }
  private value(): StepValue {
    this.ws();
    const c = this.s[this.i]!;
    if (c === "#") {
      const m = /^#(\d+)/.exec(this.s.slice(this.i, this.i + 24))!;
      this.i += m[0].length;
      return { ref: Number(m[1]) };
    }
    if (c === "'") {
      let out = "";
      for (this.i++; this.i < this.s.length; this.i++) {
        if (this.s[this.i] === "'") {
          if (this.s[this.i + 1] === "'") {
            out += "'";
            this.i++;
          } else break;
        } else out += this.s[this.i];
      }
      this.i++;
      return decodeString(out);
    }
    if (c === "$") return this.i++, null;
    if (c === "*") return this.i++, { derived: true };
    if (c === ".") {
      const close = this.s.indexOf(".", this.i + 1);
      const name = this.s.slice(this.i + 1, close);
      this.i = close + 1;
      return { enum: name.toUpperCase() };
    }
    if (c === "(") return this.list();
    if (c === '"') {
      const close = this.s.indexOf('"', this.i + 1);
      const bits = this.s.slice(this.i + 1, close);
      this.i = close + 1;
      return bits;
    }
    const num = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(this.s.slice(this.i, this.i + 40));
    if (num) {
      this.i += num[0].length;
      return Number(num[0]);
    }
    const type = this.keyword();
    const args = this.list();
    return { typed: type, value: args.length === 1 ? args[0]! : args };
  }
}

/** A STEP string's text: `\X2\…\X0\` (UTF-16 hex), `\X\hh` (ISO 8859-1) and `\\` decoded. */
function decodeString(raw: string): string {
  // ISO 10303-21: a string may be broken across lines; the line breaks are not part of it.
  return raw
    .replace(/\r?\n/g, "")
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex: string) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => parseInt(h, 16))))
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\\/g, "\\");
}

/** Text as a STEP string's contents (ISO 10303-21 § 6.4.3): `'` doubled, `\` doubled, anything outside ASCII as `\X2\`. */
export function encodeStepString(text: string): string {
  let out = "";
  let wide = "";
  const flush = () => {
    if (wide) out += `\\X2\\${wide}\\X0\\`;
    wide = "";
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      flush();
      out += text[i] === "'" ? "''" : text[i] === "\\" ? "\\\\" : text[i];
    } else wide += code.toString(16).toUpperCase().padStart(4, "0");
  }
  flush();
  return out;
}

// ── the model: parts, their faces, where each part is ──────────────────────────────────────────────────────────

const ref = (v: StepValue | undefined): number | undefined => (v && typeof v === "object" && "ref" in v ? v.ref : undefined);
const refs = (v: StepValue | undefined): number[] => (Array.isArray(v) ? v.flatMap((x) => (ref(x) === undefined ? [] : [ref(x)!])) : ref(v) === undefined ? [] : [ref(v)!]);
const str = (v: StepValue | undefined): string => (typeof v === "string" ? v : "");
const num = (v: StepValue | undefined): number | undefined => {
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && "typed" in v) return num(v.value);
  return undefined;
};
const enumOf = (v: StepValue | undefined): string | undefined => (v && typeof v === "object" && "enum" in v ? v.enum : undefined);

export type Surface =
  | { kind: "plane"; o: Vec3; z: Vec3 }
  | { kind: "cylinder"; o: Vec3; z: Vec3; r: number }
  | { kind: "cone"; o: Vec3; z: Vec3; r: number; angle: number }
  | { kind: "sphere"; o: Vec3; r: number }
  | { kind: "other" };

export interface Face {
  id: number;
  /** The representation that holds the face's solid: a GEOMETRIC_ITEM_SPECIFIC_USAGE's used representation. */
  rep: number;
  /** The PRODUCT_DEFINITION_SHAPE of the part. */
  pds: number;
  surface: Surface;
  /** The face's sense: its outward normal is the surface's (`true`) or the opposite. */
  sense: boolean;
  /** Corners of the box of its boundary (its vertices, and each circle of an edge whole). */
  min: Vec3;
  max: Vec3;
  /** The box of its boundary itself: its vertices and each arc's extreme points within its sweep. */
  box: { min: Vec3; max: Vec3 };
  vertices: Vec3[];
  /** Its boundary's loops as points (each arc sampled). */
  loops: Vec3[][];
  /** Its edges (EDGE_CURVE), each as points along it from one end to the other. */
  edges: { id: number; points: Vec3[] }[];
  /** A point on the face: the middle of the first straight edge of its outer bound, else a vertex of it. */
  onFace?: Vec3;
  /**
   * Its centre as the kernel gives a face's (its surface's centre of mass), where the boundary tells it: a plane's (its
   * loops as polygons, arcs sampled), a whole cylinder's (on its axis, halfway along it).
   */
  centre?: Vec3;
}

/** The centroid of a planar face: its outer loop's area less its holes', each loop a polygon in the plane. */
function planeCentroid(s: { o: Vec3; z: Vec3 }, loops: Vec3[][]): Vec3 | undefined {
  const x = unit(Math.abs(s.z[0]) < 0.9 ? cross([1, 0, 0], s.z) : cross([0, 1, 0], s.z));
  const y = cross(s.z, x);
  const parts = loops
    .filter((l) => l.length >= 3)
    .map((l) => {
      const p = l.map((v) => [dot(sub(v, s.o), x), dot(sub(v, s.o), y)] as const);
      let A = 0;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < p.length; i++) {
        const [x0, y0] = p[i]!;
        const [x1, y1] = p[(i + 1) % p.length]!;
        const c = x0 * y1 - x1 * y0;
        A += c;
        cx += (x0 + x1) * c;
        cy += (y0 + y1) * c;
      }
      A /= 2;
      return { area: Math.abs(A), c: Math.abs(A) > 1e-12 ? ([cx / (6 * A), cy / (6 * A)] as const) : ([0, 0] as const) };
    })
    .sort((a, b) => b.area - a.area);
  if (!parts.length || parts[0]!.area < 1e-12) return undefined;
  const [first, ...holes] = parts;
  const area = first!.area - holes.reduce((t, h) => t + h.area, 0);
  if (!(area > 1e-12)) return undefined;
  const u = (first!.area * first!.c[0] - holes.reduce((t, h) => t + h.area * h.c[0], 0)) / area;
  const v = (first!.area * first!.c[1] - holes.reduce((t, h) => t + h.area * h.c[1], 0)) / area;
  return add(s.o, add(scale(x, u), scale(y, v)));
}

/** A whole cylinder's centre: on its axis, halfway along the face. */
function cylinderCentre(s: { o: Vec3; z: Vec3 }, vertices: Vec3[]): Vec3 {
  const h = vertices.map((v) => dot(sub(v, s.o), s.z));
  return add(s.o, scale(s.z, (Math.min(...h) + Math.max(...h)) / 2));
}

export interface Part {
  /** Its PRODUCT's name. */
  name: string;
  pds: number;
  /** Its shape representation, the one its PRODUCT_DEFINITION_SHAPE is represented by. */
  rep: number;
  faces: Face[];
  /** Each placement of the part in the root's frame. */
  placements: Matrix34[];
  /** The context of its geometry and the length unit (mm) of the file. */
  context?: number;
}

export interface StepModel {
  entities: Map<number, StepEntity>;
  parts: Part[];
  /** The file's millimetre: a LENGTH_UNIT of SI_UNIT(.MILLI.,.METRE.). */
  mm?: number;
  /** Millimetres in one of each length unit the file names. */
  unitScale: Map<number, number>;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 0 ? scale(a, 1 / l) : [0, 0, 1];
};
const apply = (m: Matrix34, p: Vec3): Vec3 => [0, 1, 2].map((r) => m[r * 4]! * p[0] + m[r * 4 + 1]! * p[1] + m[r * 4 + 2]! * p[2] + m[r * 4 + 3]!) as Vec3;
const turn = (m: Matrix34, v: Vec3): Vec3 => [0, 1, 2].map((r) => m[r * 4]! * v[0] + m[r * 4 + 1]! * v[1] + m[r * 4 + 2]! * v[2]) as Vec3;

/** Read the parts of a STEP file, their faces and their placements in the root's frame. */
export function stepModel(text: string): StepModel {
  const entities = parseStepEntities(text);
  const get = (id: number | undefined) => (id === undefined ? undefined : entities.get(id));
  const type = (id: number | undefined) => get(id)?.parts[0]?.type;
  const args = (id: number | undefined, t?: string) => {
    const e = get(id);
    if (!e) return undefined;
    return (t ? e.parts.find((p) => p.type === t) : e.parts[0])?.args;
  };
  const point = (id: number | undefined): Vec3 => {
    const a = args(id, "CARTESIAN_POINT")?.[1];
    return Array.isArray(a) ? ([0, 1, 2].map((i) => num(a[i]) ?? 0) as Vec3) : [0, 0, 0];
  };
  const direction = (id: number | undefined, fallback: Vec3): Vec3 => {
    const a = args(id, "DIRECTION")?.[1];
    return Array.isArray(a) ? unit([0, 1, 2].map((i) => num(a[i]) ?? 0) as Vec3) : fallback;
  };
  const axis = (id: number | undefined) => {
    const a = args(id, "AXIS2_PLACEMENT_3D");
    const o = point(ref(a?.[1]));
    const z = direction(ref(a?.[2]), [0, 0, 1]);
    let x = direction(ref(a?.[3]), Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    x = unit(sub(x, scale(z, dot(x, z))));
    return { o, z, x };
  };
  const axisMatrix = (id: number | undefined): Matrix34 => {
    const { o, z, x } = axis(id);
    const y = cross(z, x);
    return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];
  };
  const surface = (id: number | undefined): Surface => {
    const t = type(id);
    const a = args(id);
    if (t === "PLANE") {
      const { o, z } = axis(ref(a?.[1]));
      return { kind: "plane", o, z };
    }
    if (t === "CYLINDRICAL_SURFACE") return { kind: "cylinder", ...axis(ref(a?.[1])), r: num(a?.[2]) ?? 0 };
    if (t === "CONICAL_SURFACE") return { kind: "cone", ...axis(ref(a?.[1])), r: num(a?.[2]) ?? 0, angle: num(a?.[3]) ?? 0 };
    if (t === "SPHERICAL_SURFACE") return { kind: "sphere", o: axis(ref(a?.[1])).o, r: num(a?.[2]) ?? 0 };
    return { kind: "other" };
  };

  // Length units: the file's millimetre, and each unit's size in millimetres.
  const unitScale = new Map<number, number>();
  let mm: number | undefined;
  for (const e of entities.values()) {
    if (!e.parts.some((p) => p.type === "LENGTH_UNIT")) continue;
    const si = e.parts.find((p) => p.type === "SI_UNIT");
    if (si) {
      const prefix = enumOf(si.args[0]);
      const s = prefix === "MILLI" ? 1 : prefix === "MICRO" ? 1e-3 : prefix === "CENTI" ? 10 : prefix === "DECI" ? 100 : prefix === "KILO" ? 1e6 : prefix === "NANO" ? 1e-6 : 1000;
      unitScale.set(e.id, s);
      if (prefix === "MILLI" && enumOf(si.args[1]) === "METRE" && mm === undefined) mm = e.id;
      continue;
    }
    const conv = e.parts.find((p) => p.type === "CONVERSION_BASED_UNIT");
    if (conv) {
      const name = str(conv.args[0]).toLowerCase();
      unitScale.set(e.id, name.startsWith("inch") ? 25.4 : name.startsWith("foot") ? 304.8 : 1);
    }
  }

  // Faces of a representation: its solids' shells' faces, and those of every representation it is related to
  // without a transformation (OCCT's SHAPE_REPRESENTATION beside its ADVANCED_BREP_SHAPE_REPRESENTATION).
  const related = new Map<number, number[]>();
  for (const e of entities.values()) {
    if (e.parts.length !== 1 || e.parts[0]!.type !== "SHAPE_REPRESENTATION_RELATIONSHIP") continue;
    const [r1, r2] = [ref(e.parts[0]!.args[2]), ref(e.parts[0]!.args[3])];
    if (r1 === undefined || r2 === undefined) continue;
    related.set(r1, [...(related.get(r1) ?? []), r2]);
    related.set(r2, [...(related.get(r2) ?? []), r1]);
  }
  const facesOfItem = (id: number, depth = 0): number[] => {
    const t = type(id);
    const a = args(id) ?? [];
    if (t === "ADVANCED_FACE" || t === "FACE_SURFACE") return [id];
    if (depth > 4) return [];
    if (t === "MANIFOLD_SOLID_BREP" || t === "FACETED_BREP") return refs(a[1]).flatMap((s) => facesOfItem(s, depth + 1));
    if (t === "BREP_WITH_VOIDS") return [...refs(a[1]), ...refs(a[2])].flatMap((s) => facesOfItem(s, depth + 1));
    if (t === "CLOSED_SHELL" || t === "OPEN_SHELL") return refs(a[1]).flatMap((s) => facesOfItem(s, depth + 1));
    if (t === "ORIENTED_CLOSED_SHELL") return refs(a[2]).flatMap((s) => facesOfItem(s, depth + 1));
    if (t === "SHELL_BASED_SURFACE_MODEL") return refs(a[1]).flatMap((s) => facesOfItem(s, depth + 1));
    return [];
  };
  const repsOf = (rep: number) => [rep, ...(related.get(rep) ?? [])];

  const vertexPoint = (id: number | undefined) => point(ref(args(id, "VERTEX_POINT")?.[1]));
  const faceInfo = (id: number, rep: number, pds: number): Face => {
    const a = args(id) ?? [];
    const vertices: Vec3[] = [];
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    const grow = (p: Vec3, r = 0) => {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, p[k]! - r);
        hi[k] = Math.max(hi[k]!, p[k]! + r);
      }
    };
    const tlo: Vec3 = [Infinity, Infinity, Infinity];
    const thi: Vec3 = [-Infinity, -Infinity, -Infinity];
    const tight = (p: Vec3) => {
      for (let k = 0; k < 3; k++) {
        tlo[k] = Math.min(tlo[k]!, p[k]!);
        thi[k] = Math.max(thi[k]!, p[k]!);
      }
    };
    let onFace: Vec3 | undefined;
    let fullCircle = false;
    const edges: { id: number; points: Vec3[] }[] = [];
    const loops: Vec3[][] = [];
    const bounds = refs(a[1]);
    const outer = bounds.find((b) => type(b) === "FACE_OUTER_BOUND") ?? bounds[0];
    // The tight box is of the face's own boundary, the same whoever wrote the file: a seam (an edge the face uses twice,
    // which one writer adds to a sphere and another does not), a degenerate edge and a vertex loop (a pole) are left out.
    const uses = new Map<number, number>();
    for (const bound of bounds) for (const oe of refs(args(ref(args(bound)?.[1]))?.[1])) uses.set(ref(args(oe)?.[3]) ?? -1, (uses.get(ref(args(oe)?.[3]) ?? -1) ?? 0) + 1);
    for (const bound of bounds) {
      const loop = ref(args(bound)?.[1]);
      const lt = type(loop);
      if (lt === "VERTEX_LOOP") {
        const p = vertexPoint(ref(args(loop)?.[1]));
        vertices.push(p);
        grow(p);
        continue;
      }
      const polygon: Vec3[] = [];
      for (const oe of refs(args(loop)?.[1])) {
        const forward = enumOf(args(oe)?.[4]) !== "F";
        const edge = ref(args(oe)?.[3]);
        const ea = args(edge) ?? [];
        const ends = [vertexPoint(ref(ea[1])), vertexPoint(ref(ea[2]))] as [Vec3, Vec3];
        let curve = ref(ea[3]);
        // A SURFACE_CURVE or SEAM_CURVE wraps the curve in space, its first attribute after the name.
        if (type(curve) === "SURFACE_CURVE" || type(curve) === "SEAM_CURVE") curve = ref(args(curve)?.[1]);
        const closedCurve = type(curve) === "CIRCLE" || type(curve) === "ELLIPSE";
        const own = (uses.get(edge ?? -1) ?? 0) < 2 && (closedCurve || len(sub(ends[0], ends[1])) > 1e-9);
        for (const p of ends) {
          vertices.push(p);
          grow(p);
          if (own) tight(p);
        }
        if (bound === outer && !onFace && type(curve) === "LINE") onFace = scale(add(ends[0], ends[1]), 0.5);
        const ct = type(curve);
        if (ct === "CIRCLE" || ct === "ELLIPSE") {
          const ca = args(curve) ?? [];
          grow(axis(ref(ca[1])).o, Math.max(num(ca[2]) ?? 0, num(ca[3]) ?? 0));
        }
        if (ct === "CIRCLE") {
          // The arc as points, along the circle's sense from its start to its end (ISO 10303-42: an EDGE_CURVE of
          // same_sense .T. runs as its curve does), traversed backward for an ORIENTED_EDGE of orientation .F.
          const ca = args(curve) ?? [];
          const c = axis(ref(ca[1]));
          const r = num(ca[2]) ?? 0;
          const y = cross(c.z, c.x);
          const at = (p: Vec3) => Math.atan2(dot(sub(p, c.o), y), dot(sub(p, c.o), c.x));
          const sameSense = enumOf(ea[4]) !== "F";
          const t0 = at(ends[0]);
          const full = len(sub(ends[0], ends[1])) < 1e-9;
          if (full) fullCircle = true;
          let sweep = sameSense ? at(ends[1]) - t0 : t0 - at(ends[1]);
          while (sweep <= 1e-12) sweep += 2 * Math.PI;
          if (full) sweep = 2 * Math.PI;
          const dir = sameSense ? 1 : -1;
          for (let k = 0; k < 3 && own; k++)
            for (const base of [Math.atan2(y[k]!, c.x[k]!), Math.atan2(y[k]!, c.x[k]!) + Math.PI]) {
              let along = (base - t0) * dir;
              along = ((along % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
              if (along <= sweep + 1e-12) tight(add(c.o, add(scale(c.x, r * Math.cos(base)), scale(y, r * Math.sin(base)))));
            }
          const n = Math.max(2, Math.ceil((sweep / (2 * Math.PI)) * 64));
          const pts: Vec3[] = [];
          for (let k = 0; k < n; k++) {
            const t = t0 + dir * sweep * (k / n);
            pts.push(add(c.o, add(scale(c.x, r * Math.cos(t)), scale(y, r * Math.sin(t)))));
          }
          if (forward) polygon.push(...pts);
          else polygon.push(...[...pts, ends[1]].reverse().slice(0, -1));
          if (edge !== undefined) edges.push({ id: edge, points: [...pts, ends[1]] });
        } else {
          polygon.push(forward ? ends[0] : ends[1]);
          if (edge !== undefined) edges.push({ id: edge, points: ends });
        }
      }
      loops.push(polygon);
    }
    if (!vertices.length) grow([0, 0, 0]);
    if (!vertices.length) tight([0, 0, 0]);
    const s = surface(ref(a[2]));
    const centre = s.kind === "plane" ? planeCentroid(s, loops) : s.kind === "cylinder" && fullCircle ? cylinderCentre(s, vertices) : undefined;
    return { id, rep, pds, surface: s, sense: enumOf(a[3]) !== "F", min: lo, max: hi, box: { min: tlo, max: thi }, vertices, loops, edges, ...(onFace ? { onFace } : {}), ...(centre ? { centre } : {}) };
  };

  // Products: each PRODUCT_DEFINITION's shape and representation; the assembly's NEXT_ASSEMBLY_USAGE_OCCURRENCEs and
  // where each places its part (CONTEXT_DEPENDENT_SHAPE_REPRESENTATION).
  const pdsOfDefinition = new Map<number, number>();
  const repOfPds = new Map<number, number>();
  for (const e of entities.values()) {
    const p = e.parts[0]!;
    if (e.parts.length === 1 && p.type === "PRODUCT_DEFINITION_SHAPE") {
      const d = ref(p.args[2]);
      if (d !== undefined && !pdsOfDefinition.has(d)) pdsOfDefinition.set(d, e.id);
    }
    if (e.parts.length === 1 && p.type === "SHAPE_DEFINITION_REPRESENTATION") {
      const [d, r] = [ref(p.args[0]), ref(p.args[1])];
      if (d !== undefined && r !== undefined && !repOfPds.has(d)) repOfPds.set(d, r);
    }
  }
  const usages: { nauo: number; parent: number; child: number }[] = [];
  const placementOf = new Map<number, Matrix34>();
  for (const e of entities.values()) {
    const p = e.parts[0]!;
    if (p.type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const [parent, child] = [ref(p.args[3]), ref(p.args[4])];
      if (parent !== undefined && child !== undefined) usages.push({ nauo: e.id, parent, child });
    }
  }
  for (const e of entities.values()) {
    if (e.parts[0]!.type !== "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") continue;
    const rel = get(ref(e.parts[0]!.args[0]));
    const nauo = ref(args(ref(e.parts[0]!.args[1]), "PRODUCT_DEFINITION_SHAPE")?.[2]);
    const usage = usages.find((u) => u.nauo === nauo);
    if (!rel || !usage) continue;
    const rr = rel.parts.find((p) => p.type === "REPRESENTATION_RELATIONSHIP")?.args ?? [];
    const idt = ref(rel.parts.find((p) => p.type === "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")?.args[0]);
    const ta = args(idt, "ITEM_DEFINED_TRANSFORMATION");
    if (!ta) continue;
    // ISO 10303-43: rep_1's items are placed in rep_2 so that transform_item_1 lies on transform_item_2.
    const a1 = axisMatrix(ref(ta[2]));
    const a2 = axisMatrix(ref(ta[3]));
    const childRep = repOfPds.get(pdsOfDefinition.get(usage.child) ?? -1);
    const childIsFirst = ref(rr[2]) === childRep;
    placementOf.set(usage.nauo, childIsFirst ? multiply34(a2, inverse34(a1)) : multiply34(a1, inverse34(a2)));
  }
  const children = new Set(usages.map((u) => u.child));
  const placementsOf = (pd: number, seen = new Set<number>()): Matrix34[] => {
    if (seen.has(pd)) return [];
    const up = usages.filter((u) => u.child === pd);
    if (!up.length) return [IDENTITY34];
    const next = new Set(seen).add(pd);
    return up.flatMap((u) => placementsOf(u.parent, next).map((m) => multiply34(m, placementOf.get(u.nauo) ?? IDENTITY34)));
  };

  const parts: Part[] = [];
  for (const [pd, pds] of pdsOfDefinition) {
    if (type(pd) !== "PRODUCT_DEFINITION" && !get(pd)?.parts.some((p) => p.type === "PRODUCT_DEFINITION")) continue;
    const rep = repOfPds.get(pds);
    if (rep === undefined) continue;
    const faces: Face[] = [];
    for (const r of repsOf(rep)) for (const item of refs(args(r)?.[1])) for (const f of facesOfItem(item)) faces.push(faceInfo(f, r, pds));
    if (!faces.length && usages.some((u) => u.parent === pd)) continue;
    const formation = ref(args(pd, "PRODUCT_DEFINITION")?.[2]);
    const name = str(args(ref(args(formation)?.[2]), "PRODUCT")?.[1]);
    parts.push({ name, pds, rep, faces, placements: children.has(pd) || usages.some((u) => u.parent === pd) ? placementsOf(pd) : [IDENTITY34], context: ref(args(faces[0]?.rep ?? rep)?.[2]) });
  }
  return { entities, parts, ...(mm !== undefined ? { mm } : {}), unitScale };
}

// ── where an annotation is: the face nearest its point ────────────────────────────────────────────────────────

/** How far (mm) a point may be from the face it names: a point a rebuild captured on the face, or its centre. */
const ON_FACE = 0.01;

/** The distance from a point to a face's surface, and the face's outward normal there. */
function surfaceDistance(f: Face, p: Vec3): { d: number; n?: Vec3 } {
  const s = f.surface;
  const sign = f.sense ? 1 : -1;
  if (s.kind === "plane") return { d: Math.abs(dot(sub(p, s.o), s.z)), n: scale(s.z, sign) };
  if (s.kind === "cylinder") {
    const v = sub(p, s.o);
    const radial = sub(v, scale(s.z, dot(v, s.z)));
    const rho = len(radial);
    // A face's centre lies on its cylinder's axis: that names the cylinder too.
    return { d: rho < 1e-9 ? 0 : Math.abs(rho - s.r), ...(rho > 1e-9 ? { n: scale(unit(radial), sign) } : {}) };
  }
  if (s.kind === "sphere") {
    const v = sub(p, s.o);
    return { d: Math.abs(len(v) - s.r), n: scale(unit(v), sign) };
  }
  if (s.kind === "cone") {
    const v = sub(p, s.o);
    const h = dot(v, s.z);
    const rho = len(sub(v, scale(s.z, h)));
    const radial = sub(v, scale(s.z, h));
    const n = rho > 1e-9 ? unit(sub(scale(unit(radial), Math.cos(s.angle)), scale(s.z, Math.sin(s.angle)))) : undefined;
    return { d: Math.abs(rho - (s.r + h * Math.tan(s.angle))) * Math.cos(s.angle), ...(n ? { n: scale(n, sign) } : {}) };
  }
  return { d: 0 };
}

function boxDistance(f: Face, p: Vec3): number {
  // A plane lies in the box of its boundary; a curved face may not (a dome's pole is above its rim): its box grows by
  // each whole circle of its edges.
  const [lo, hi] = f.surface.kind === "plane" ? [f.box.min, f.box.max] : [f.min, f.max];
  let d2 = 0;
  for (let k = 0; k < 3; k++) {
    const out = Math.max(lo[k]! - p[k]!, 0, p[k]! - hi[k]!);
    d2 += out * out;
  }
  return Math.sqrt(d2);
}

interface Hit {
  part: Part;
  face: Face;
  /** The placement of the part the point was found in. */
  placement: Matrix34;
}

/** Two faces of one surface kind with one boundary box: one face twice (two solids of a file that share it). */
function sameFace(a: Face, b: Face): boolean {
  if (a.surface.kind !== b.surface.kind || a.sense !== b.sense) return false;
  return [0, 1, 2].every((k) => Math.abs(a.box.min[k]! - b.box.min[k]!) < 1e-9 && Math.abs(a.box.max[k]! - b.box.max[k]!) < 1e-9);
}

/** The face of the file nearest a point of the root's frame, within {@link ON_FACE}; a normal tells touching faces apart. */
function faceAt(model: StepModel, p: Vec3, normal?: Vec3, box?: { min: Vec3; max: Vec3 }): Hit | { ambiguous: [number, number] } | null {
  const within = ON_FACE + 1e-6 * len(p);
  const near: (Hit & { d: number; dn: number; dc: number; db: number })[] = [];
  for (const part of model.parts)
    for (const placement of part.placements) {
      const back = inverse34(placement);
      const q = apply(back, p);
      const nq = normal ? unit(turn(back, normal)) : undefined;
      for (const face of part.faces) {
        const s = surfaceDistance(face, q);
        const d = s.d + boxDistance(face, q);
        if (d > within) continue;
        const dn = nq && s.n ? 1 - dot(nq, s.n) : 1;
        const db = box ? Math.max(...[0, 1, 2].flatMap((k) => [Math.abs(face.box.min[k]! - apply(back, box.min)[k]!), Math.abs(face.box.max[k]! - apply(back, box.max)[k]!)])) : 0;
        near.push({ part, face, placement, d, dn, dc: len(sub(q, scale(add(face.box.min, face.box.max), 0.5))), db });
      }
    }
  if (!near.length) return null;
  // A point with no normal (a point anchor) on the edge of two faces names neither. A face ref (a normal) names the face
  // its normal agrees with, then the one whose box is centred nearest it.
  const order = (a: (typeof near)[number], b: (typeof near)[number]) => (normal || box ? a.db - b.db || a.dn - b.dn || a.dc - b.dc : a.d - b.d);
  near.sort((a, b) => (Math.abs(a.d - b.d) > 1e-7 && (!normal || Math.abs(a.dn - b.dn) < 1e-6) ? a.d - b.d : order(a, b)));
  const [best, second] = near;
  if (second && second.face !== best!.face && !sameFace(best!.face, second.face)) {
    const tie = normal || box ? Math.abs(second.db - best!.db) < 1e-6 && Math.abs(second.dn - best!.dn) < 1e-6 && Math.abs(second.dc - best!.dc) < 1e-6 : Math.abs(second.d - best!.d) <= 1e-7 || Math.abs(second.dn - best!.dn) < 1e-6;
    if (tie) return { ambiguous: [best!.face.id, second.face.id] };
  }
  return best!;
}

/** The cylindrical face of radius `r` whose axis passes through `centre` (along `axis`, when given). */
function cylinderAt(model: StepModel, centre: Vec3, r: number, axis?: Vec3, product?: string): Hit | { ambiguous: [number, number] } | null {
  let best: (Hit & { d: number }) | null = null;
  let second: { face: Face; d: number } | null = null;
  for (const part of model.parts.filter((p) => product === undefined || p.name === product))
    for (const placement of part.placements) {
      const back = inverse34(placement);
      const q = apply(back, centre);
      const aq = axis ? unit(turn(back, axis)) : undefined;
      for (const face of part.faces) {
        const s = face.surface;
        if (s.kind !== "cylinder") continue;
        if (aq && Math.abs(dot(aq, s.z)) < 1 - 1e-6) continue;
        const v = sub(q, s.o);
        const h = dot(v, s.z);
        const rho = len(sub(v, scale(s.z, h)));
        // Along the axis, the centre is within the face's extent (it may stand on the face's end).
        const ends = face.vertices.map((x) => dot(sub(x, s.o), s.z));
        const beyond = ends.length ? Math.max(Math.min(...ends) - h, 0, h - Math.max(...ends)) : 0;
        const d = rho + Math.abs(s.r - r) + beyond;
        if (!best || d < best.d) {
          if (best && best.face !== face) second = best;
          best = { part, face, placement, d };
        } else if (face !== best.face && (!second || d < second.d)) second = { face, d };
      }
    }
  const within = ON_FACE + 1e-6 * len(centre);
  if (!best || best.d > within) return null;
  // Two coaxial cylinders of one radius about the point (a ring in its bore): the point names neither.
  if (second && second.d <= within) return { ambiguous: [best.face.id, second.face.id] };
  return best;
}

// ── writing ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What the PMI is read from: the document's annotations and the holes its rebuild drilled. */
export interface PmiSource {
  annotations?: readonly Annotation[];
  holes?: readonly HoleObservation[];
}

export interface PmiWritten {
  /** The STEP file with the PMI, its schema AP242's; the file as given when nothing was written. */
  text: string;
  /** The id of each annotation (a hole's `<feature>#<n>`) written. */
  written: string[];
  /** What was not written, and why. */
  unplaced: { id: string; reason: string }[];
}

const CHARACTERISTIC_ENTITY: Record<GdtCharacteristic, string> = {
  straightness: "STRAIGHTNESS_TOLERANCE",
  flatness: "FLATNESS_TOLERANCE",
  circularity: "ROUNDNESS_TOLERANCE",
  cylindricity: "CYLINDRICITY_TOLERANCE",
  profileLine: "LINE_PROFILE_TOLERANCE",
  profileSurface: "SURFACE_PROFILE_TOLERANCE",
  angularity: "ANGULARITY_TOLERANCE",
  perpendicularity: "PERPENDICULARITY_TOLERANCE",
  parallelism: "PARALLELISM_TOLERANCE",
  position: "POSITION_TOLERANCE",
  concentricity: "CONCENTRICITY_TOLERANCE",
  symmetry: "SYMMETRY_TOLERANCE",
  circularRunout: "CIRCULAR_RUNOUT_TOLERANCE",
  totalRunout: "TOTAL_RUNOUT_TOLERANCE",
};
const ENTITY_CHARACTERISTIC = new Map<string, GdtCharacteristic>(Object.entries(CHARACTERISTIC_ENTITY).map(([k, v]) => [v, k as GdtCharacteristic] as const));
/** The tolerances AP242 makes subtypes of geometric_tolerance_with_datum_reference: their datum system is an attribute. */
const WITH_DATUM: ReadonlySet<GdtCharacteristic> = new Set(["angularity", "perpendicularity", "parallelism", "concentricity", "symmetry", "circularRunout", "totalRunout"]);
const MATERIAL: Record<"M" | "L", string> = { M: "MAXIMUM_MATERIAL_REQUIREMENT", L: "LEAST_MATERIAL_REQUIREMENT" };
const ISO286 = /^(A|B|CD|C|D|EF|E|FG|F|G|H|JS|J|K|M|N|P|R|S|T|U|V|X|Y|ZA|ZB|ZC|Z)(01|0|1[0-8]|[1-9])$/i;
const AP242_SCHEMA = "AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }";
/** The AP242 types of a shape aspect of each group kind, the leaf first (each a subtype of the next). */
const GROUP_TYPES: Record<string, string[]> = {
  "": [],
  composite: ["COMPOSITE_SHAPE_ASPECT"],
  pattern: ["COMPOSITE_GROUP_SHAPE_ASPECT", "COMPOSITE_SHAPE_ASPECT"],
  allAround: ["ALL_AROUND_SHAPE_ASPECT", "CONTINUOUS_SHAPE_ASPECT", "COMPOSITE_SHAPE_ASPECT"],
  between: ["BETWEEN_SHAPE_ASPECT", "CONTINUOUS_SHAPE_ASPECT", "COMPOSITE_SHAPE_ASPECT"],
  centre: ["CENTRE_OF_SYMMETRY", "DERIVED_SHAPE_ASPECT"],
};
const GROUP_KIND = new Map<string, AnchorGroup["kind"]>([
  ["COMPOSITE_GROUP_SHAPE_ASPECT", "pattern"],
  ["ALL_AROUND_SHAPE_ASPECT", "allAround"],
  ["BETWEEN_SHAPE_ASPECT", "between"],
  ["CENTRE_OF_SYMMETRY", "centre"],
  ["COMPOSITE_SHAPE_ASPECT", "composite"],
]);
/** Shape aspect types the reader and writer know: their group kind, a datum feature, a datum target, a size. */
const ASPECT_TYPES = new Set(["SHAPE_ASPECT", "DATUM_FEATURE", "DATUM_TARGET", "PLACED_DATUM_TARGET_FEATURE", "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE", "CONTINUOUS_SHAPE_ASPECT", "DERIVED_SHAPE_ASPECT", ...GROUP_KIND.keys()]);

/** A REAL as ISO 10303-21 writes one: always with a point. */
function real(x: number): string {
  if (!Number.isFinite(x)) return "0.";
  const s = String(Object.is(x, -0) ? 0 : x);
  if (/e/i.test(s)) {
    const [m, e] = s.split(/e/i);
    return `${m!.includes(".") ? m : `${m}.`}E${e}`;
  }
  return s.includes(".") ? s : `${s}.`;
}
const q = (s: string) => `'${encodeStepString(s)}'`;
const list = (ids: readonly number[]) => `(${ids.map((i) => `#${i}`).join(",")})`;
/** A complex instance: its partial entities in alphabetical order (ISO 10303-21 § 11.2.5.3). */
const complex = (partials: string[]) => `( ${[...partials].sort().join(" ")} )`;
const SDR = "SHAPE_DIMENSION_REPRESENTATION";

/** Add the PMI of `source` to a STEP file of its rebuild. */
export function writeStepPmi(step: string, source: PmiSource, opts: { productOf?: (body: string) => string | undefined } = {}): PmiWritten {
  const model = stepModel(step);
  const fileMm = fileMillimetres(model);
  const toFile = (p: Vec3): Vec3 => scale(p, 1 / fileMm);
  const written: string[] = [];
  const unplaced: PmiWritten["unplaced"] = [];
  const lines: string[] = [];
  let next = Math.max(0, ...model.entities.keys()) + 1;
  const emit = (body: string) => {
    const id = next++;
    lines.push(`#${id}=${body};`);
    return id;
  };
  let mm = model.mm;
  const mmRef = () => (mm ??= emit("( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )"));
  let um: number | undefined;
  const umRef = () => (um ??= emit("( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MICRO.,.METRE.) )"));
  let rad = [...model.entities.values()].find((e) => e.parts.some((p) => p.type === "PLANE_ANGLE_UNIT") && e.parts.some((p) => p.type === "SI_UNIT" && enumOf(p.args[1]) === "RADIAN" && p.args[0] === null))?.id;
  const radRef = () => (rad ??= emit("( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )"));
  const firstPart = model.parts[0];
  const contextOf = (part: Part | undefined) => part?.context ?? ref(model.entities.get(part?.rep ?? -1)?.parts[0]?.args[2]) ?? 0;
  const annotations = source.annotations ?? [];
  const byId = new Map(annotations.map((a) => [a.id, a] as const));

  /** A measure: its value, its unit, how it is written (`ValueFormats`), and its name as a representation item. */
  const measure = (value: number, kind: "LENGTH_MEASURE" | "PLANE_ANGLE_MEASURE", f?: { format?: string; qualifier?: string }, name?: string) => {
    const unit = kind === "LENGTH_MEASURE" ? mmRef() : radRef();
    const withUnit = kind === "LENGTH_MEASURE" ? "LENGTH_MEASURE_WITH_UNIT" : "PLANE_ANGLE_MEASURE_WITH_UNIT";
    const v = `${kind}(${real(round(value))})`;
    if (!f?.format && !f?.qualifier && name === undefined) return emit(`${withUnit}(${v},#${unit})`);
    const qualifiers = [...(f?.format ? [emit(`VALUE_FORMAT_TYPE_QUALIFIER(${q(f.format)})`)] : []), ...(f?.qualifier ? [emit(`TYPE_QUALIFIER(${q(f.qualifier)})`)] : [])];
    return emit(complex([`${withUnit}()`, "MEASURE_REPRESENTATION_ITEM()", `MEASURE_WITH_UNIT(${v},#${unit})`, ...(qualifiers.length ? [`QUALIFIED_REPRESENTATION_ITEM(${list(qualifiers)})`] : []), `REPRESENTATION_ITEM(${q(name ?? "")})`]));
  };

  // ── where an anchor is: the item it names, and its shape aspect ──
  let supplementalRep: number | undefined;
  const supplementalItems: number[] = [];
  const supRep = () => (supplementalRep ??= next++);
  const shapeItem = (s: SupplementalShape): number => {
    const point = (p: Vec3) => emit(`CARTESIAN_POINT('',(${toFile(p).map(real).join(",")}))`);
    const direction = (d: Vec3) => emit(`DIRECTION('',(${unit(d).map(real).join(",")}))`);
    if (s.kind === "point") return point(s.at);
    if (s.kind === "line") {
      const [a, b] = [point(s.from), point(s.to)];
      const length = len(sub(s.to, s.from)) / fileMm;
      const line = emit(`LINE('',#${a},#${emit(`VECTOR('',#${direction(sub(s.to, s.from))},${real(round(length))})`)})`);
      return emit(`TRIMMED_CURVE('',#${line},(#${a}),(#${b}),.T.,.CARTESIAN.)`);
    }
    if (s.kind === "circle") {
      const n = unit(s.normal);
      const x = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const circle = emit(`CIRCLE('',#${emit(`AXIS2_PLACEMENT_3D('',#${point(s.center)},#${direction(n)},#${direction(x)})`)},${real(round(s.radius / fileMm))})`);
      if (!s.from || !s.to) return circle;
      return emit(`TRIMMED_CURVE('',#${circle},(#${point(s.from)}),(#${point(s.to)}),.T.,.CARTESIAN.)`);
    }
    if (s.kind === "axes") return emit(`AXIS2_PLACEMENT_3D('',#${point(s.origin)},#${direction(s.axis)},#${direction(s.refDirection)})`);
    return emit(`GEOMETRIC_CURVE_SET('',${list(s.of.map(shapeItem))})`);
  };
  /** The item a single anchor names, and the representation that holds it; else why not. */
  const itemOf = (a: Anchor): { part: Part | undefined; item: number; rep: number } | string => {
    if (a.type === "geometry") {
      const item = shapeItem(a.shape);
      supplementalItems.push(item);
      return { part: firstPart, item, rep: supRep() };
    }
    if (a.type === "point" || (a.type === "topo" && a.ref.kind === "face")) {
      const { p, n, box } = a.type === "point" ? { p: a.at, n: undefined, box: undefined } : { p: a.ref.signature.point, n: a.ref.signature.normal, box: a.ref.signature.box };
      const hit = faceAt(model, toFile(p), n, box ? { min: toFile(box.min), max: toFile(box.max) } : undefined);
      if (hit && "ambiguous" in hit) return `(${p.map((v) => +v.toFixed(3)).join(", ")}) is on the edge of two faces (#${hit.ambiguous[0]}, #${hit.ambiguous[1]}): anchor it on one face (a face ref with its normal)`;
      if (!hit) return `no face of the file at (${p.map((v) => +v.toFixed(3)).join(", ")})`;
      return { part: hit.part, item: hit.face.id, rep: hit.face.rep };
    }
    if (a.type === "topo") {
      const p = a.ref.signature.point;
      const hit = a.ref.kind === "edge" ? edgeAt(model, toFile(p), a.ref.signature.length !== undefined ? a.ref.signature.length / fileMm : undefined) : vertexAt(model, toFile(p));
      if (!hit) return `no ${a.ref.kind} of the file at (${p.map((v) => +v.toFixed(3)).join(", ")})`;
      if ("ambiguous" in hit) return `(${p.map((v) => +v.toFixed(3)).join(", ")}) is on two ${a.ref.kind}s (#${hit.ambiguous[0]}, #${hit.ambiguous[1]})`;
      return hit;
    }
    return "a group or another annotation's feature is no single item";
  };

  const aspects = new Map<string, { sa: number; part: Part | undefined }>();
  const datums = new Map<string, number>();
  const datum = (pds: number, letter: string) => {
    const key = `${pds} ${letter}`;
    let d = datums.get(key);
    if (d === undefined) datums.set(key, (d = emit(`DATUM('','',#${pds},.F.,${q(letter)})`)));
    return d;
  };
  /**
   * The shape aspect of an anchor, written once for equal anchors (a hole one size, two tolerances and a note name is one
   * shape aspect). `as`: the types and attributes of an annotation's own shape aspect (a datum feature, a target).
   */
  const aspectOf = (a: Anchor, owner: string, as?: { types: string[]; leaf: (pds: number, self: number) => string; name: string }): { sa: number; part: Part | undefined } | string => {
    if (a.type === "part") return firstPart ? { sa: firstPart.pds, part: firstPart } : "the file has no part";
    if (a.type === "of") {
      const target = byId.get(a.id);
      if (!target) return `it names annotation ${a.id}, which the document does not have`;
      const own = ownAspects.get(a.id);
      if (own) return own;
      const main = mainAnchor(target);
      return main && main.type !== "of" ? aspectOf(main, owner) : `annotation ${a.id} is on no feature of its own`;
    }
    // Equal anchors are one shape aspect whatever order their fields were written in (code reads back in its own order).
    const key = sortedJson(a);
    if (!as) {
      const known = aspects.get(key);
      if (known) return known;
    }
    const kind = a.type === "group" ? (a.kind ?? "") : "";
    const items = a.type === "group" ? (a.items ?? []) : [a];
    const placed: { part: Part | undefined; item: number; rep: number }[] = [];
    for (const i of items) {
      const p = itemOf(i);
      if (typeof p === "string") return p;
      placed.push(p);
    }
    const members: { sa: number; part: Part | undefined }[] = [];
    for (const m of a.type === "group" ? (a.of ?? []) : []) {
      const s = aspectOf(m, owner);
      if (typeof s === "string") return s;
      members.push(s);
    }
    const part = placed[0]?.part ?? members[0]?.part ?? firstPart;
    const pds = part?.pds ?? 0;
    const types = [...(GROUP_TYPES[kind] ?? []), ...(as?.types ?? [])];
    const self = next;
    let sa: number;
    if (as) {
      const groupTypes = GROUP_TYPES[kind] ?? [];
      if (!groupTypes.length) sa = emit(as.leaf(pds, self));
      else if (as.types[0] === "DATUM_FEATURE") sa = emit(complex([...groupTypes.map((t) => `${t}()`), "DATUM_FEATURE()", `SHAPE_ASPECT(${q(as.name)},'',#${pds},.T.)`]));
      else return `a ${as.types[0]} on a ${kind} feature is not written`;
    } else if (!types.length) sa = emit(`SHAPE_ASPECT(${q(owner)},'',#${pds},.T.)`);
    // One leaf type: a simple instance (its supertypes' attributes are the shape aspect's). Named for the annotation
    // that writes it first (OCCT's reader joins a finish to its face by that name).
    else sa = emit(`${types[0]}(${q(owner)},'',#${pds},.T.)`);
    for (const p of placed) emit(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#${sa},#${p.rep},#${p.item})`);
    for (const m of members) emit(`${kind === "centre" ? "SHAPE_ASPECT_DERIVING_RELATIONSHIP" : "SHAPE_ASPECT_RELATIONSHIP"}('',$,#${sa},#${m.sa})`);
    const out = { sa, part };
    if (!as) aspects.set(key, out);
    return out;
  };
  /** GEOMETRIC_ITEM_SPECIFIC_USAGEs of `sa` for each item an anchor names (one, or a group's items); else why not. */
  const usagesOf = (sa: number, a: Anchor): string | undefined => {
    const items = a.type === "group" ? (a.items ?? []) : [a];
    for (const i of items) {
      const p = itemOf(i);
      if (typeof p === "string") return p;
      emit(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#${sa},#${p.rep},#${p.item})`);
    }
    return undefined;
  };
  const datumItemsWritten = new Set<number>();
  const datumWithItems = (pds: number, letter: string, on: Anchor | undefined, owner: string) => {
    const d = datum(pds, letter);
    if (on && !datumItemsWritten.has(d)) {
      datumItemsWritten.add(d);
      const err = usagesOf(d, on);
      if (err) refuse(owner, `what datum ${letter} names: ${err}`);
    }
    return d;
  };
  /** The shape aspects that are an annotation's own: a datum feature, a datum target, a size that is a datum feature. */
  const ownAspects = new Map<string, { sa: number; part: Part | undefined }>();
  const refuse = (id: string, reason: string) => void unplaced.push({ id, reason });

  // Datum features, datum targets and the sizes that are datum features first: other annotations name them.
  for (const a of annotations) {
    if (a.type === "datumFeature") {
      const at = aspectOf(a.anchor, a.id, { types: ["DATUM_FEATURE"], name: a.id, leaf: (pds) => `DATUM_FEATURE(${q(a.id)},'',#${pds},.T.)` });
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      ownAspects.set(a.id, at);
      emit(`SHAPE_ASPECT_RELATIONSHIP('',$,#${at.sa},#${datumWithItems(at.part?.pds ?? 0, a.letter, a.datumOn, a.id)})`);
      written.push(a.id);
    } else if (a.type === "datumTarget") {
      const placedShape = a.placed?.shape;
      const leafType = a.placed ? "PLACED_DATUM_TARGET_FEATURE" : "DATUM_TARGET";
      const anchor: Anchor = a.anchor ?? { type: "group" };
      const at = aspectOf(anchor, a.id, { types: [leafType], name: a.id, leaf: (pds) => `${leafType}(${q(a.id)},${placedShape ? q(placedShape) : "''"},#${pds},.T.,${q(a.target)})` });
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      ownAspects.set(a.id, at);
      emit(`SHAPE_ASPECT_RELATIONSHIP('',$,#${at.sa},#${datumWithItems(at.part?.pds ?? 0, a.letter, a.datumOn, a.id)})`);
      if (a.placed) {
        const pl = a.placed;
        const axes = emit(`AXIS2_PLACEMENT_3D('orientation',#${emit(`CARTESIAN_POINT('',(${toFile(pl.origin).map(real).join(",")}))`)},#${emit(`DIRECTION('',(${unit(pl.axis).map(real).join(",")}))`)},#${emit(`DIRECTION('',(${unit(pl.refDirection).map(real).join(",")}))`)})`);
        const sizes = Object.entries(pl.sizes ?? {}).map(([name, v]) => measure(v, "LENGTH_MEASURE", undefined, name));
        const pd = emit(`PROPERTY_DEFINITION('','',#${at.sa})`);
        emit(`SHAPE_DEFINITION_REPRESENTATION(#${pd},#${emit(`SHAPE_REPRESENTATION_WITH_PARAMETERS('',${list([axes, ...sizes])},#${contextOf(at.part)})`)})`);
      }
      if (a.on) {
        const on = aspectOf(a.on, a.id);
        if (typeof on === "string") refuse(a.id, `its feature: ${on}`);
        else emit(`FEATURE_FOR_DATUM_TARGET_RELATIONSHIP('',$,#${on.sa},#${at.sa})`);
      }
      written.push(a.id);
    } else if ((a.type === "radialDimension" || a.type === "sizeDimension") && a.datum) {
      const name = a.type === "radialDimension" ? `${a.spherical ? "spherical " : ""}${a.measure}` : a.measure;
      const of = a.of;
      if (!of) {
        refuse(a.id, "a size that is a datum feature names its feature (`of`)");
        continue;
      }
      const at = aspectOf(of, a.id, { types: ["DIMENSIONAL_SIZE_WITH_DATUM_FEATURE"], name: a.id, leaf: (pds, self) => `DIMENSIONAL_SIZE_WITH_DATUM_FEATURE(${q(a.id)},'',#${pds},.T.,#${self},${q(name)})` });
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      ownAspects.set(a.id, at);
      emit(`SHAPE_ASPECT_RELATIONSHIP('',$,#${at.sa},#${datum(at.part?.pds ?? 0, a.datum)})`);
      const value = a.type === "radialDimension" ? (a.value ?? 0) * (a.measure === "diameter" ? 2 : 1) : a.value;
      writeValue(a, at.sa, at.part, value, "LENGTH_MEASURE");
      written.push(a.id);
    }
  }

  const frames = new Map<string, number>();
  for (const a of annotations) {
    if (a.type === "featureControlFrame") {
      const entity = CHARACTERISTIC_ENTITY[a.characteristic];
      if (!entity || !(a.tolerance >= 0)) {
        refuse(a.id, !entity ? `${JSON.stringify(a.characteristic)} is not a geometric characteristic` : `the tolerance ${a.tolerance} is below 0`);
        continue;
      }
      const refsOf = a.datums ?? [];
      if (WITH_DATUM.has(a.characteristic) && !refsOf.length) {
        refuse(a.id, `${a.characteristic} needs a datum (AP242 makes it a tolerance with a datum system)`);
        continue;
      }
      const at = aspectOf(a.anchor, a.id);
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      const pds = at.part?.pds ?? 0;
      const mag = measure(a.tolerance, "LENGTH_MEASURE", a.formats?.tolerance);
      let system: number | undefined;
      if (refsOf.length) {
        const modifiersOf = (d: DatumReference) => {
          const mods = [...(d.modifier === "M" || d.modifier === "L" ? [MATERIAL[d.modifier]] : []), ...(d.modifiers ?? []).map((m) => m.toUpperCase())];
          return mods.length ? `(${mods.map((m) => `SIMPLE_DATUM_REFERENCE_MODIFIER(.${m}.)`).join(",")})` : "$";
        };
        const compartments = refsOf.map((d) => {
          const common = d.common ?? (d.letter.includes("-") ? d.letter.split("-").map((letter) => ({ letter })) : undefined);
          if (!common) return emit(`DATUM_REFERENCE_COMPARTMENT('','',#${pds},.F.,#${datum(pds, d.letter)},${modifiersOf(d)})`);
          const elements = common.map((c) => emit(`DATUM_REFERENCE_ELEMENT('','',#${pds},.F.,#${datum(pds, c.letter)},${modifiersOf(c)})`));
          return emit(`DATUM_REFERENCE_COMPARTMENT('','',#${pds},.F.,COMMON_DATUM_LIST(${list(elements)}),${modifiersOf({ ...d, common: undefined, letter: "" })})`);
        });
        system = emit(`DATUM_SYSTEM('','',#${pds},.F.,${list(compartments)})`);
        if (a.datumFrame) {
          const err = usagesOf(system, a.datumFrame);
          if (err) refuse(a.id, `its datum system's placement: ${err}`);
        }
      }
      const mods = [...(a.modifier === "M" || a.modifier === "L" ? [MATERIAL[a.modifier]] : []), ...(a.modifiers ?? []).map((m) => m.toUpperCase())];
      const partials: string[] = [];
      if (system !== undefined) partials.push(`GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#${system}))`);
      if (mods.length || a.maximum !== undefined) partials.push(`GEOMETRIC_TOLERANCE_WITH_MODIFIERS((${mods.map((m) => `.${m}.`).join(",")}))`);
      if (a.maximum !== undefined) partials.push(`GEOMETRIC_TOLERANCE_WITH_MAXIMUM_TOLERANCE(#${measure(a.maximum, "LENGTH_MEASURE", a.formats?.maximum)})`);
      if (a.perUnit) {
        partials.push(`GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT(#${measure(a.perUnit.size, "LENGTH_MEASURE", a.formats?.perUnit)})`);
        if (a.perUnit.area) partials.push(`GEOMETRIC_TOLERANCE_WITH_DEFINED_AREA_UNIT(.${a.perUnit.area.toUpperCase()}.,${a.perUnit.second !== undefined ? `#${measure(a.perUnit.second, "LENGTH_MEASURE", a.formats?.second)}` : "$"})`);
      }
      if (a.unequal !== undefined) partials.push(`UNEQUALLY_DISPOSED_GEOMETRIC_TOLERANCE(#${measure(a.unequal, "LENGTH_MEASURE", a.formats?.unequal)})`);
      let tol: number;
      if (!partials.length || (partials.length === 1 && system !== undefined && WITH_DATUM.has(a.characteristic)))
        tol = emit(`${entity}(${q(a.id)},'',#${mag},#${at.sa}${system !== undefined ? `,(#${system})` : ""})`);
      else tol = emit(complex([`GEOMETRIC_TOLERANCE(${q(a.id)},'',#${mag},#${at.sa})`, ...partials, `${entity}()`]));
      frames.set(a.id, tol);
      const form = a.diameterZone ? "cylindrical or circular" : a.zone;
      if (a.projected && !form) refuse(a.id, "a projected zone is a zone of a form: give `zone` or `diameterZone`");
      if (form) {
        const zone = emit(`TOLERANCE_ZONE('','',#${pds},.F.,(#${tol}),#${emit(`TOLERANCE_ZONE_FORM(${q(form)})`)})`);
        if (a.runoutZone) {
          const angle = a.runoutZone.angle;
          emit(`RUNOUT_ZONE_DEFINITION(#${zone},(),${angle !== undefined ? `#${emit(`RUNOUT_ZONE_ORIENTATION(#${measure(angle, "PLANE_ANGLE_MEASURE")})`)}` : "$"})`);
        }
        if (a.projected) {
          const from = a.projected.from ? aspectOf(a.projected.from, a.id) : undefined;
          if (typeof from === "string") refuse(a.id, `its projected zone's end: ${from}`);
          else emit(`PROJECTED_ZONE_DEFINITION(#${zone},(),${from ? `#${from.sa}` : "$"},#${measure(a.projected.length, "LENGTH_MEASURE", a.formats?.projected)})`);
        }
      }
      written.push(a.id);
    } else if (a.type === "surfaceFinish") {
      const at = aspectOf(a.anchor, a.id);
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      const prop = emit(`PROPERTY_DEFINITION('surface texture','',#${at.sa})`);
      const items = [
        ...(a.roughness !== undefined ? [emit(`MEASURE_REPRESENTATION_ITEM('Ra',LENGTH_MEASURE(${real(a.roughness)}),#${umRef()})`)] : []),
        emit(`DESCRIPTIVE_REPRESENTATION_ITEM('material removal',${q(a.requirement ?? "any")})`),
        ...(a.process ? [emit(`DESCRIPTIVE_REPRESENTATION_ITEM('manufacturing method',${q(a.process)})`)] : []),
      ];
      const rep = emit(`SURFACE_TEXTURE_REPRESENTATION(${q(a.id)},${list(items)},#${contextOf(at.part)})`);
      emit(`PROPERTY_DEFINITION_REPRESENTATION(#${prop},#${rep})`);
      written.push(a.id);
    } else if (a.type === "note") {
      // A drawing's note (no `property`) is presentation: not written.
      if (a.property === undefined) continue;
      const at = aspectOf(a.anchor, a.id);
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      const pd = emit(`PROPERTY_DEFINITION(${q(a.property)},'',#${at.sa})`);
      const textLines = (a.oneItem ? [a.text] : a.text.split("\n")).map((l, i) => emit(`DESCRIPTIVE_REPRESENTATION_ITEM(${q(a.lineNames?.[i] ?? "")},${q(l)})`));
      emit(`PROPERTY_DEFINITION_REPRESENTATION(#${pd},#${emit(`REPRESENTATION('',${list(textLines)},#${contextOf(at.part)})`)})`);
      written.push(a.id);
    } else if ((a.type === "radialDimension" || a.type === "sizeDimension") && !a.datum) {
      let at: { sa: number; part: Part | undefined } | string;
      let value: number;
      if (a.type === "sizeDimension") {
        at = aspectOf(a.of, a.id);
        value = a.value;
      } else if (a.of) {
        at = aspectOf(a.of, a.id);
        value = (a.value ?? (a.rim ? len(sub(anchorPoint(a.rim), anchorPoint(a.center))) : 0)) * (a.measure === "diameter" ? 2 : 1);
      } else {
        const found = radialCylinder(a);
        if (typeof found === "string") {
          refuse(a.id, found);
          continue;
        }
        at = aspectOf({ type: "topo", ref: { kind: "face", signature: { point: scale(found.point, fileMm) } } }, a.id);
        value = found.size;
      }
      if (typeof at === "string") {
        refuse(a.id, at);
        continue;
      }
      const angular = a.type === "sizeDimension" && a.angleSelection !== undefined;
      const name = a.type === "radialDimension" ? `${a.spherical ? "spherical " : ""}${a.measure}` : a.measure;
      const dim = emit(angular ? `ANGULAR_SIZE(#${at.sa},${q(name)},.${a.angleSelection!.toUpperCase()}.)` : `DIMENSIONAL_SIZE(#${at.sa},${q(name)})`);
      writeValue(a, dim, at.part, value, angular ? "PLANE_ANGLE_MEASURE" : "LENGTH_MEASURE");
      written.push(a.id);
    } else if (a.type === "linearDimension" || (a.type === "angularDimension" && a.value !== undefined)) {
      const [sa, sb] = [aspectOf(a.a, a.id), aspectOf(a.b, a.id)];
      if (typeof sa === "string" || typeof sb === "string") {
        refuse(a.id, typeof sa === "string" ? sa : (sb as string));
        continue;
      }
      if (sa.part && sb.part && sa.part.pds !== sb.part.pds) {
        refuse(a.id, "its two ends are on two parts: AP242 dimensions one part's features");
        continue;
      }
      if (a.type === "angularDimension") {
        const dim = emit(`ANGULAR_LOCATION('angle',$,#${sa.sa},#${sb.sa},.${(a.angleSelection ?? "equal").toUpperCase()}.)`);
        writeValue(a, dim, sa.part, a.value!, "PLANE_ANGLE_MEASURE");
      } else {
        const d = sub(anchorPoint(a.b), anchorPoint(a.a));
        const value = a.value ?? (a.axis ? Math.abs(d["xyz".indexOf(a.axis)]!) : len(d));
        const dim = emit(`${a.directed ? "DIRECTED_DIMENSIONAL_LOCATION" : "DIMENSIONAL_LOCATION"}(${q(a.measure ?? "linear distance")},${a.axis ? q(`along ${a.axis}`) : "$"},#${sa.sa},#${sb.sa})`);
        writeValue(a, dim, sa.part, value, "LENGTH_MEASURE");
      }
      written.push(a.id);
    }
  }
  for (const a of annotations) {
    if (a.type !== "featureControlFrame" || !a.segmentOf) continue;
    const [upper, lower] = [frames.get(a.segmentOf.to), frames.get(a.id)];
    if (upper === undefined || lower === undefined) {
      refuse(a.id, `it is a segment of frame ${a.segmentOf.to}, which was not written`);
      continue;
    }
    emit(`GEOMETRIC_TOLERANCE_RELATIONSHIP(${q(a.segmentOf.relation)},'',#${upper},#${lower})`);
  }

  for (const hole of source.holes ?? []) {
    if (!hole.tolerance) continue;
    hole.centres.forEach((centre, i) => {
      const id = `${hole.feature}#${i + 1}`;
      const found = cylinderAt(model, toFile(centre), hole.diameter / 2 / fileMm, hole.axis, opts.productOf?.(hole.body));
      const hit = found && "ambiguous" in found ? null : found;
      if (!hit) {
        const where = `Ø${hole.diameter} at (${centre.map((v) => +v.toFixed(3)).join(", ")})`;
        refuse(id, found ? `two cylindrical faces of ${where}` : `no cylindrical face of ${where}`);
        return;
      }
      const sa = emit(`SHAPE_ASPECT('','',#${hit.part.pds},.T.)`);
      emit(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#${sa},#${hit.face.rep},#${hit.face.id})`);
      const dim = emit(`DIMENSIONAL_SIZE(#${sa},'diameter')`);
      writeValue({ id, tolerance: hole.tolerance }, dim, hit.part, hole.diameter, "LENGTH_MEASURE");
      written.push(id);
    });
  }

  /** The cylinder a radial dimension with no `of` sizes, found from its centre and rim (a document's own dimension). */
  function radialCylinder(a: Extract<Annotation, { type: "radialDimension" }>): { point: Vec3; size: number } | string {
    const centre = anchorPoint(a.center);
    const rimAt = a.rim ? anchorPoint(a.rim) : undefined;
    const r = rimAt ? len(sub(rimAt, centre)) : a.value;
    if (!(r !== undefined && r > 0)) return "a radial dimension with no rim and no value measures nothing";
    const rimNormal = a.rim?.type === "topo" ? a.rim.ref.signature.normal : undefined;
    const onRim = rimAt ? faceAt(model, toFile(rimAt), rimNormal) : null;
    const found = (onRim && !("ambiguous" in onRim) && onRim.face.surface.kind === "cylinder" ? onRim : null) ?? cylinderAt(model, toFile(centre), r / fileMm);
    if (found && "ambiguous" in found) return `two cylindrical faces of radius ${+r.toFixed(4)} about (${centre.map((v) => +v.toFixed(3)).join(", ")}) (#${found.ambiguous[0]}, #${found.ambiguous[1]}): anchor the rim on one face (a face ref with its normal)`;
    if (!found) return `no cylindrical face of radius ${+r.toFixed(4)} about (${centre.map((v) => +v.toFixed(3)).join(", ")})`;
    return { point: apply(found.placement, facePoint(found.face)), size: a.measure === "diameter" ? 2 * r : r };
  }

  /** A dimension's representation (its nominal, limits and notes) and its plus-minus tolerance. */
  function writeValue(a: { id: string; tolerance?: DimensionTolerance; limits?: boolean; fit?: { zone: string; source: string; form?: string; grade?: string }; notes?: string[]; modifiers?: string[]; noValue?: boolean; formats?: ValueFormats }, dim: number, part: Part | undefined, value: number, kind: "LENGTH_MEASURE" | "PLANE_ANGLE_MEASURE") {
    const t = a.tolerance;
    const items = a.noValue ? [] : [measure(value, kind, a.formats?.value, "nominal value")];
    let range: number | undefined;
    const cls = t?.class?.trim();
    if (a.limits && t?.upper !== undefined && t.lower !== undefined) {
      items.push(measure(value + t.upper, kind, a.formats?.upper, "upper limit"));
      items.push(measure(value + t.lower, kind, a.formats?.lower, "lower limit"));
    } else if (t?.basic) items.push(emit("DESCRIPTIVE_REPRESENTATION_ITEM('dimensional note','basic')"));
    else if (cls && ISO286.test(cls)) {
      const [, letters, grade] = ISO286.exec(cls)!;
      const hole = letters === letters!.toUpperCase();
      range = emit(`LIMITS_AND_FITS(${q(a.fit?.form ?? letters!)},${q(a.fit?.zone ?? (hole ? "hole" : "shaft"))},${q(a.fit?.grade ?? grade!)},${q(a.fit?.source ?? "ISO 286-1")})`);
    } else if (cls) {
      // A class AP242 has no entity for (ISO 2768-1, ISO 492): its deviations at this size, and the class by name.
      const d = classDeviations(cls, value);
      if (!("error" in d)) range = emit(`TOLERANCE_VALUE(#${measure(d.lower, kind)},#${measure(d.upper, kind)})`);
      items.push(emit(`DESCRIPTIVE_REPRESENTATION_ITEM('tolerance class',${q(cls)})`));
    } else if (t?.upper !== undefined && t.lower !== undefined) range = emit(`TOLERANCE_VALUE(#${measure(t.lower, kind, a.formats?.lower)},#${measure(t.upper, kind, a.formats?.upper)})`);
    for (const n of a.notes ?? []) items.push(emit(`DESCRIPTIVE_REPRESENTATION_ITEM('dimensional note',${q(n)})`));
    if (a.modifiers?.length) {
      const set = a.modifiers.map((n) => emit(`DESCRIPTIVE_REPRESENTATION_ITEM('dimensional note',${q(n)})`));
      items.push(emit(`COMPOUND_REPRESENTATION_ITEM('',SET_REPRESENTATION_ITEM(${list(set)}))`));
    }
    if (items.length) emit(`DIMENSIONAL_CHARACTERISTIC_REPRESENTATION(#${dim},#${emit(`${SDR}(${q(a.id)},${list(items)},#${contextOf(part)})`)})`);
    if (range !== undefined) emit(`PLUS_MINUS_TOLERANCE(#${range},#${dim})`);
  }

  if (supplementalRep !== undefined && firstPart) {
    lines.push(`#${supplementalRep}=CONSTRUCTIVE_GEOMETRY_REPRESENTATION('supplemental geometry',${list(supplementalItems)},#${contextOf(firstPart)});`);
    emit(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP('supplemental geometry','',#${firstPart.rep},#${supplementalRep})`);
  }
  if (!lines.length) return { text: step, written, unplaced };
  const end = step.lastIndexOf("ENDSEC");
  let text = `${step.slice(0, end)}${lines.join("\n")}\n${step.slice(end)}`;
  // The file's schema is AP242's: semantic PMI is AP242's (AP214's application protocol has no datum system).
  text = text
    .replace(/FILE_SCHEMA\s*\(\s*\([\s\S]*?\)\s*\)\s*;/, `FILE_SCHEMA(('${AP242_SCHEMA}'));`)
    .replace(/APPLICATION_PROTOCOL_DEFINITION\(\s*'international standard'\s*,\s*'[^']*'\s*,\s*\d+\s*,/, "APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2014,")
    .replace(/APPLICATION_CONTEXT\(\s*'core data for automotive mechanical design processes'\s*\)/, "APPLICATION_CONTEXT('managed model based 3d engineering')");
  return { text, written, unplaced };
}

const sortedJson = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(sortedJson).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortedJson((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);

/** To a nanometre, -0 as 0. */
const round = (v: number) => Math.round(v * 1e9) / 1e9 + 0;

/** The edge of the file nearest a point of the root's frame, within {@link ON_FACE}. */
function edgeAt(model: StepModel, p: Vec3, length?: number): { part: Part; item: number; rep: number } | { ambiguous: [number, number] } | null {
  const hits = new Map<number, { part: Part; rep: number; d: number; dl?: number; points?: Vec3[] }>();
  for (const part of model.parts)
    for (const placement of part.placements) {
      const qp = apply(inverse34(placement), p);
      for (const face of part.faces)
        for (const edge of face.edges) {
          let d = Infinity;
          for (let i = 0; i + 1 < edge.points.length; i++) d = Math.min(d, segmentDistance(qp, edge.points[i]!, edge.points[i + 1]!));
          if (edge.points.length === 1) d = len(sub(qp, edge.points[0]!));
          const known = hits.get(edge.id);
          const dl = length === undefined ? undefined : Math.abs(polylineLength(edge.points) - length);
          if (!known || d < known.d) hits.set(edge.id, { part, rep: face.rep, d, points: edge.points, ...(dl !== undefined ? { dl } : {}) });
        }
    }
  // An arc is sampled: a point of it is within the sampling's chord error of the samples of the same arc reversed.
  return nearestOf(hits, 0.05 + 1e-6 * len(p));
}

/** The vertex of the file at a point of the root's frame, within {@link ON_FACE}. */
function vertexAt(model: StepModel, p: Vec3): { part: Part; item: number; rep: number } | { ambiguous: [number, number] } | null {
  const hits = new Map<number, { part: Part; rep: number; d: number }>();
  for (const part of model.parts)
    for (const placement of part.placements) {
      const qp = apply(inverse34(placement), p);
      for (const face of part.faces)
        for (const edge of face.edges) {
          const ea = model.entities.get(edge.id)?.parts[0]?.args ?? [];
          for (const [k, v] of [ref(ea[1]), ref(ea[2])].entries()) {
            if (v === undefined) continue;
            const at = k === 0 ? edge.points[0]! : edge.points[edge.points.length - 1]!;
            const d = len(sub(qp, at));
            const known = hits.get(v);
            if (!known || d < known.d) hits.set(v, { part, rep: face.rep, d });
          }
        }
    }
  return nearestOf(hits, ON_FACE + 1e-6 * len(p));
}

function nearestOf(hits: Map<number, { part: Part; rep: number; d: number; dl?: number; points?: Vec3[] }>, within: number): { part: Part; item: number; rep: number } | { ambiguous: [number, number] } | null {
  // Nearest first; at equal distance (two coincident edges), the one whose length is nearest the ref's.
  const near = [...hits].filter(([, h]) => h.d <= within).sort((a, b) => (Math.abs(a[1].d - b[1].d) < 1e-7 ? (a[1].dl ?? 0) - (b[1].dl ?? 0) : a[1].d - b[1].d));
  if (!near.length) return null;
  // Two edges of the same points (two solids of a file that share one) are one edge twice: the first.
  const same = (a?: Vec3[], b?: Vec3[]) => !!a && !!b && a.length === b.length && (a.every((p, i) => len(sub(p, b[i]!)) < 1e-9) || a.every((p, i) => len(sub(p, b[b.length - 1 - i]!)) < 1e-9));
  if (near.length > 1 && near[1]![1].d - near[0]![1].d < 1e-7 && Math.abs((near[1]![1].dl ?? 0) - (near[0]![1].dl ?? 0)) < 1e-6 && !same(near[0]![1].points, near[1]![1].points)) return { ambiguous: [near[0]![0], near[1]![0]] };
  return { part: near[0]![1].part, item: near[0]![0], rep: near[0]![1].rep };
}

function polylineLength(points: Vec3[]): number {
  let l = 0;
  for (let i = 0; i + 1 < points.length; i++) l += len(sub(points[i + 1]!, points[i]!));
  return l;
}

function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return len(sub(p, add(a, scale(ab, t))));
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The annotations a STEP file's semantic PMI states (docs/engineering.md § PMI in STEP), each on the faces, edges or
 * supplemental geometry its shape aspect names, in millimetres in the root's frame. `unread`: each PMI construct found
 * and not read, named with its entity and why. A construct is read whole or not at all.
 */
export function readStepPmi(step: string): { annotations: Annotation[]; unread: string[] } {
  const model = stepModel(step);
  const E = model.entities;
  const mmScale = fileMillimetres(model);
  const rec = new Map<number, PmiRecord>();
  const R = (id: number | undefined): PmiRecord | undefined => {
    if (id === undefined) return undefined;
    let r = rec.get(id);
    if (!r) {
      const e = E.get(id);
      if (!e) return undefined;
      rec.set(id, (r = decode(e)));
    }
    return r;
  };
  const faceById = new Map<number, { face: Face; part: Part }>();
  const edgeById = new Map<number, { points: Vec3[]; part: Part }>();
  for (const part of model.parts)
    for (const face of part.faces) {
      faceById.set(face.id, { face, part });
      for (const edge of face.edges) if (!edgeById.has(edge.id)) edgeById.set(edge.id, { points: edge.points, part });
    }
  const shapes = supplementalShapes(E, mmScale);
  const toMm = (part: Part | undefined, p: Vec3): Vec3 => apply(part?.placements[0] ?? IDENTITY34, p).map((v) => round(v * mmScale)) as Vec3;

  // What refers to what.
  const usages = new Map<number, number[]>();
  const related = new Map<number, number[]>();
  const deriving = new Map<number, number[]>();
  const featureOfTarget = new Map<number, number>();
  const zonesOf = new Map<number, number[]>();
  const zoneDefinitions = new Map<number, number[]>();
  const segments = new Map<number, { upper: number; relation: string }>();
  const representationOf = new Map<number, number[]>();
  const rangeOf = new Map<number, number>();
  const propertiesOf = new Map<number, number[]>();
  const pdRepresentation = new Map<number, number>();
  const push = (m: Map<number, number[]>, k: number | undefined, v: number) => k !== undefined && m.set(k, [...(m.get(k) ?? []), v]);
  for (const e of E.values()) {
    const r = R(e.id)!;
    const a = r.attrs;
    if (is(r, "ITEM_IDENTIFIED_REPRESENTATION_USAGE")) for (const i of itemsOf(a.identified_item)) push(usages, ref(a.definition), i);
    else if (r.types.length === 1 && r.types[0] === "SHAPE_ASPECT_RELATIONSHIP") push(related, ref(a.relating_shape_aspect), ref(a.related_shape_aspect) ?? -1);
    else if (r.types.length === 1 && r.types[0] === "SHAPE_ASPECT_DERIVING_RELATIONSHIP") push(deriving, ref(a.relating_shape_aspect), ref(a.related_shape_aspect) ?? -1);
    else if (r.types.length === 1 && r.types[0] === "FEATURE_FOR_DATUM_TARGET_RELATIONSHIP") featureOfTarget.set(ref(a.related_shape_aspect) ?? -1, ref(a.relating_shape_aspect) ?? -1);
    else if (is(r, "TOLERANCE_ZONE")) for (const t of refList(a.defining_tolerance)) push(zonesOf, t, e.id);
    else if (is(r, "TOLERANCE_ZONE_DEFINITION")) push(zoneDefinitions, ref(a.zone), e.id);
    else if (is(r, "GEOMETRIC_TOLERANCE_RELATIONSHIP")) segments.set(ref(a.related_geometric_tolerance) ?? -1, { upper: ref(a.relating_geometric_tolerance) ?? -1, relation: str(a.name) });
    else if (is(r, "DIMENSIONAL_CHARACTERISTIC_REPRESENTATION")) push(representationOf, ref(a.dimension), ref(a.representation) ?? -1);
    else if (is(r, "PLUS_MINUS_TOLERANCE")) rangeOf.set(ref(a.toleranced_dimension) ?? -1, ref(a.range) ?? -1);
    else if (is(r, "PROPERTY_DEFINITION")) push(propertiesOf, ref(a.definition), e.id);
    else if (is(r, "PROPERTY_DEFINITION_REPRESENTATION")) pdRepresentation.set(ref(a.definition) ?? -1, ref(a.used_representation) ?? -1);
  }

  const unread: string[] = [];
  const annotations: Annotation[] = [];
  const ids = new Set<string>();
  const idOf = new Map<number, string>();
  /** An annotation's id from the entity's name: letters, digits, `_ . -` (the SDK's ids), unique. */
  const idFor = (entity: number, ...names: string[]) => {
    const known = idOf.get(entity);
    if (known) return known;
    const raw = names.find((n) => n && n.trim()) ?? "";
    let id = raw.trim().replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^[_.]+|[_.]+$/g, "") || `pmi_${entity}`;
    if (ids.has(id)) {
      let n = 2;
      while (ids.has(`${id}_${n}`)) n++;
      id = `${id}_${n}`;
    }
    ids.add(id);
    idOf.set(entity, id);
    return id;
  };
  const what = (id: number) => `#${id} ${R(id)?.types.join("+")}`;
  class Refused extends Error {}
  const refuse = (msg: string): never => {
    throw new Refused(msg);
  };
  const typesOf = (r: PmiRecord) => r.types.filter((t) => t !== "SHAPE_ASPECT");

  // The shape aspects that are annotations of their own: other annotations name them by `of`.
  const ownAspect = (r: PmiRecord) => is(r, "DATUM_FEATURE") || is(r, "DATUM_TARGET") || is(r, "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE");
  const ownIdOf = (r: PmiRecord) => idFor(r.id, str(r.attrs.name));

  /** The anchor of the item a usage names: a face, an edge, a vertex, or supplemental geometry. */
  const itemAnchor = (item: number): Anchor => {
    const f = faceById.get(item);
    if (f) {
      // A ref names its face in its own file: where its point and normal name another face too (a face inside a
      // coplanar one), it carries its box.
      const placement = f.part.placements[0] ?? IDENTITY34;
      const names = (sig: { point: Vec3; normal?: Vec3; box?: { min: Vec3; max: Vec3 } }) => {
        const hit = faceAt(model, scale(sig.point, 1 / mmScale), sig.normal, sig.box ? { min: scale(sig.box.min, 1 / mmScale), max: scale(sig.box.max, 1 / mmScale) } : undefined);
        return !!hit && !("ambiguous" in hit) && (hit.face.id === item || sameFace(hit.face, f.face));
      };
      // Its centre first (where a drawing resolves a face ref), else a point inside it.
      const centred = faceAnchor({ face: f.face, placement }, mmScale, faceCentre(f.face));
      if (names(centred.ref.signature)) return centred;
      const a = faceAnchor({ face: f.face, placement }, mmScale);
      if (names(a.ref.signature)) return a;
      const corners = [f.face.box.min, f.face.box.max].map((c) => rootPoint(placement, c, mmScale));
      const box = { min: [0, 1, 2].map((k) => Math.min(corners[0]![k]!, corners[1]![k]!)) as Vec3, max: [0, 1, 2].map((k) => Math.max(corners[0]![k]!, corners[1]![k]!)) as Vec3 };
      const boxed = { ...a.ref.signature, box };
      if (!names(boxed)) refuse(`${what(item)}: no point, normal and box of it name it alone among the faces of the file`);
      return { type: "topo", ref: { kind: "face", signature: boxed } };
    }
    const e = edgeById.get(item);
    if (e) {
      const mid = polylineMiddle(e.points);
      return { type: "topo", ref: { kind: "edge", signature: { point: toMm(e.part, mid), length: round(polylineLength(e.points) * mmScale) } } };
    }
    const t = R(item)?.types[0];
    if (t === "VERTEX_POINT") {
      const p = shapes(ref(E.get(item)?.parts[0]?.args[1]) ?? -1);
      if (p?.kind === "point") return { type: "topo", ref: { kind: "vertex", signature: { point: p.at.map(round) as Vec3 } } };
    }
    const s = shapes(item);
    if (s) return { type: "geometry", shape: roundShape(s) };
    return refuse(`${what(item)}: a shape aspect names it, and it is no face, edge, vertex or supplemental point, line or circle`);
  };

  /** The anchor of a shape aspect: one item, a group of items and members, or another annotation's feature. */
  const anchorOf = (sa: number | undefined, self = false): Anchor => {
    const r = R(sa);
    if (r && r.types.length === 1 && r.types[0] === "PRODUCT_DEFINITION_SHAPE") return { type: "part" };
    if (!r || !is(r, "SHAPE_ASPECT")) return refuse(`${sa === undefined ? "$" : what(sa)}: no shape aspect`);
    if (!self && ownAspect(r)) return { type: "of", id: ownIdOf(r) };
    const unknown = r.types.filter((t) => !ASPECT_TYPES.has(t));
    if (unknown.length) refuse(`${what(r.id)}: ${unknown.join(", ")} is not read`);
    const kinds = r.types.map((t) => GROUP_KIND.get(t)).filter(Boolean);
    const kind = r.types.includes("COMPOSITE_GROUP_SHAPE_ASPECT") ? "pattern" : r.types.includes("ALL_AROUND_SHAPE_ASPECT") ? "allAround" : r.types.includes("BETWEEN_SHAPE_ASPECT") ? "between" : kinds[0];
    if (r.types.some((t) => t === "CONTINUOUS_SHAPE_ASPECT") && kind !== "allAround" && kind !== "between") refuse(`${what(r.id)}: a continuous feature is not read`);
    if (r.types.includes("DERIVED_SHAPE_ASPECT") && kind !== "centre") refuse(`${what(r.id)}: a derived shape aspect other than a centre of symmetry is not read`);
    const items = (usages.get(r.id) ?? []).map(itemAnchor);
    const members = [...(related.get(r.id) ?? [])].filter((m) => !is(R(m)!, "DATUM")).map((m) => anchorOf(m));
    const derived = (deriving.get(r.id) ?? []).map((m) => anchorOf(m));
    if (derived.length && kind !== "centre") refuse(`${what(r.id)}: a SHAPE_ASPECT_DERIVING_RELATIONSHIP names it, and it is no centre of symmetry`);
    const of = kind === "centre" ? derived : members;
    if (kind === "centre" && members.length) refuse(`${what(r.id)}: a centre of symmetry made of features is not read`);
    if (!kind && !of.length && items.length === 1) return items[0]!;
    return { type: "group", ...(kind ? { kind } : {}), ...(items.length ? { items } : {}), ...(of.length ? { of } : {}) };
  };

  /** A measure's value in mm (or rad), and how it is written. */
  const valueOf = (id: number | undefined): { value: number; f?: { format?: string; qualifier?: string }; name: string; angle: boolean } => {
    const r = R(id);
    if (!r) return refuse(`${id === undefined ? "$" : `#${id}`}: no measure`);
    const v = r.attrs.value_component;
    const raw = num(v);
    const u = ref(r.attrs.unit_component);
    if (raw === undefined || u === undefined) return refuse(`${what(r.id)}: a measure with no value or no unit`);
    const lengthScale = model.unitScale.get(u);
    const angleScale = unitAngle(E, u);
    if (lengthScale === undefined && angleScale === undefined) refuse(`${what(r.id)}: its unit #${u} is no length or plane angle unit`);
    const f: { format?: string; qualifier?: string } = {};
    for (const qid of refList(r.attrs.qualifiers)) {
      const qr = R(qid)!;
      if (qr.types[0] === "VALUE_FORMAT_TYPE_QUALIFIER") f.format = str(qr.attrs.format_type);
      else if (qr.types[0] === "TYPE_QUALIFIER") f.qualifier = str(qr.attrs.name);
      else refuse(`${what(qid)}: a qualifier of a measure is not read`);
    }
    return { value: round(raw * (lengthScale ?? angleScale!)), ...(f.format || f.qualifier ? { f } : {}), name: str(r.attrs.name), angle: lengthScale === undefined };
  };

  const consumed = new Set<number>();
  const take = (id: number, read: () => Annotation | Annotation[] | void) => {
    try {
      const out = read();
      for (const a of Array.isArray(out) ? out : out ? [out] : []) annotations.push(a);
      consumed.add(id);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      unread.push(e.message);
      consumed.add(id);
    }
  };
  const datumOf = new Map<number, number>();
  const letterOf = (sa: number) => {
    const datums = (related.get(sa) ?? []).map((d) => R(d)!).filter((d) => is(d, "DATUM"));
    if (datums.length !== 1) return refuse(`${what(sa)}: ${datums.length ? "it makes several datums" : "no datum names it"}`);
    datumOf.set(sa, datums[0]!.id);
    return str(datums[0]!.attrs.identification);
  };

  // Datum features, datum targets.
  for (const e of E.values()) {
    const r = R(e.id)!;
    if (is(r, "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE")) continue;
    if (is(r, "DATUM_FEATURE"))
      take(e.id, () => {
        const letter = letterOf(e.id);
        return { id: ownIdOf(r), type: "datumFeature", letter, anchor: anchorOf(e.id, true) };
      });
    else if (is(r, "DATUM_TARGET"))
      take(e.id, () => {
        const letter = letterOf(e.id);
        const placed = is(r, "PLACED_DATUM_TARGET_FEATURE");
        const target: DatumTarget = { id: ownIdOf(r), type: "datumTarget", letter, target: str(r.attrs.target_id) };
        if ((usages.get(e.id) ?? []).length || (related.get(e.id) ?? []).some((m) => !is(R(m)!, "DATUM"))) target.anchor = anchorOf(e.id, true);
        if (placed) {
          const pds = (propertiesOf.get(e.id) ?? []).filter((p) => !/validation property/.test(str(R(p)!.attrs.name)));
          const shape = pds.map((p) => R(shapeRepOf(p))).find((x) => x && x.types.includes("SHAPE_REPRESENTATION_WITH_PARAMETERS"));
          if (!shape) refuse(`${what(e.id)}: a placed datum target with no SHAPE_REPRESENTATION_WITH_PARAMETERS`);
          let axes: Extract<Shape, { kind: "axes" }> | undefined;
          const sizes: Record<string, number> = {};
          for (const i of refList(shape!.attrs.items)) {
            const s = shapes(i);
            if (s?.kind === "axes") axes = s;
            else {
              const m = valueOf(i);
              if (m.angle || !m.name) refuse(`${what(i)}: a datum target's parameter is a named length`);
              sizes[m.name] = m.value;
            }
          }
          if (!axes) refuse(`${what(e.id)}: a placed datum target with no placement`);
          target.placed = { shape: str(r.attrs.description), origin: axes!.origin.map(round) as Vec3, axis: axes!.axis.map(round) as Vec3, refDirection: axes!.refDirection.map(round) as Vec3, ...(Object.keys(sizes).length ? { sizes } : {}) };
        }
        const feature = featureOfTarget.get(e.id);
        if (feature !== undefined) target.on = anchorOf(feature);
        return target;
      });
  }

  // What a DATUM names itself goes with the first datum feature or target that makes it.
  for (const [d, items] of usages) {
    const r = R(d);
    if (!r || !r.types.includes("DATUM")) continue;
    const owner = [...datumOf].find(([, datum]) => datum === d)?.[0];
    const ann = owner === undefined ? undefined : annotations.find((a) => a.id === idOf.get(owner));
    if (!ann || (ann.type !== "datumFeature" && ann.type !== "datumTarget")) {
      unread.push(`${what(d)}: it names geometry, and no datum feature or target that makes it was read`);
      continue;
    }
    try {
      ann.datumOn = items.length === 1 ? itemAnchor(items[0]!) : { type: "group", items: items.map(itemAnchor) };
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      unread.push(err.message);
    }
  }

  // Tolerances.
  for (const e of E.values()) {
    const r = R(e.id)!;
    if (!is(r, "GEOMETRIC_TOLERANCE")) continue;
    take(e.id, () => {
      const kinds = r.types.map((t) => ENTITY_CHARACTERISTIC.get(t)).filter(Boolean);
      if (kinds.length !== 1) refuse(`${what(e.id)}: ${kinds.length ? "two characteristics" : "a characteristic that is not read"}`);
      const known = new Set(["GEOMETRIC_TOLERANCE", "GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", "GEOMETRIC_TOLERANCE_WITH_MODIFIERS", "GEOMETRIC_TOLERANCE_WITH_MAXIMUM_TOLERANCE", "GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT", "GEOMETRIC_TOLERANCE_WITH_DEFINED_AREA_UNIT", "UNEQUALLY_DISPOSED_GEOMETRIC_TOLERANCE", ...ENTITY_CHARACTERISTIC.keys()]);
      const other = r.types.filter((t) => !known.has(t));
      if (other.length) refuse(`${what(e.id)}: ${other.join(", ")} is not read`);
      const a = r.attrs;
      const magnitude = valueOf(ref(a.magnitude));
      const frame: FeatureControlFrame = { id: idFor(e.id, str(a.name)), type: "featureControlFrame", characteristic: kinds[0]!, tolerance: magnitude.value, anchor: anchorOf(ref(a.toleranced_shape_aspect)) };
      const formats: ValueFormats = {};
      if (magnitude.f) formats.tolerance = magnitude.f;
      const systems = refList(a.datum_system);
      if (systems.length > 1) refuse(`${what(e.id)}: two datum systems`);
      if (systems.length) {
        const ds = R(systems[0])!;
        if (!is(ds, "DATUM_SYSTEM")) refuse(`${what(e.id)}: its datum reference ${what(ds.id)} is no DATUM_SYSTEM (AP242 edition 1's DATUM_REFERENCE is not read)`);
        frame.datums = refList(ds.attrs.constituents).map((c) => datumReference(c));
        const placed = usages.get(ds.id) ?? [];
        if (placed.length) frame.datumFrame = placed.length === 1 ? itemAnchor(placed[0]!) : { type: "group", items: placed.map(itemAnchor) };
      }
      const mods = Array.isArray(a.modifiers) ? a.modifiers.map((m) => enumOf(m) ?? "") : [];
      const material = mods.filter((m) => m === MATERIAL.M || m === MATERIAL.L);
      if (material.length > 1) refuse(`${what(e.id)}: both MMC and LMC`);
      if (material[0]) frame.modifier = material[0] === MATERIAL.M ? "M" : "L";
      const rest = mods.filter((m) => !material.includes(m)).map((m) => m.toLowerCase());
      if (rest.length) frame.modifiers = rest;
      if (a.maximum_upper_tolerance !== undefined) {
        const m = valueOf(ref(a.maximum_upper_tolerance));
        frame.maximum = m.value;
        if (m.f) formats.maximum = m.f;
      }
      if (a.unit_size !== undefined) {
        const m = valueOf(ref(a.unit_size));
        frame.perUnit = { size: m.value };
        if (m.f) formats.perUnit = m.f;
        if (a.area_type !== undefined) {
          frame.perUnit.area = (enumOf(a.area_type) ?? "").toLowerCase() as "square";
          if (a.second_unit_size !== null && a.second_unit_size !== undefined) {
            const m2 = valueOf(ref(a.second_unit_size));
            frame.perUnit.second = m2.value;
            if (m2.f) formats.second = m2.f;
          }
        }
      }
      if (a.displacement !== undefined) {
        const m = valueOf(ref(a.displacement));
        frame.unequal = m.value;
        if (m.f) formats.unequal = m.f;
      }
      const zones = zonesOf.get(e.id) ?? [];
      if (zones.length > 1) refuse(`${what(e.id)}: two tolerance zones`);
      if (zones.length) {
        const z = R(zones[0])!;
        if (refList(z.attrs.defining_tolerance).length !== 1) refuse(`${what(z.id)}: a zone of several tolerances is not read`);
        const form = str(R(ref(z.attrs.form))?.attrs.name);
        if (form === "cylindrical or circular") frame.diameterZone = true;
        else frame.zone = form;
        for (const zd of zoneDefinitions.get(z.id) ?? []) {
          const d = R(zd)!;
          if (d.types.length === 1 && d.types[0] === "RUNOUT_ZONE_DEFINITION") {
            if (refList(d.attrs.boundaries).length) refuse(`${what(zd)}: a runout zone with boundaries is not read`);
            // OCCT 8 writes it with its zone and boundaries only, its orientation an entity nothing names.
            const o = R(ref(d.attrs.orientation));
            frame.runoutZone = o ? { angle: valueOf(ref(o.attrs.angle)).value } : {};
            consumed.add(zd);
            continue;
          }
          if (!d.types.includes("PROJECTED_ZONE_DEFINITION") || d.types.length !== 1) refuse(`${what(zd)} is not read`);
          if (refList(d.attrs.boundaries).length) refuse(`${what(zd)}: a projected zone with boundaries is not read`);
          const m = valueOf(ref(d.attrs.projected_length));
          const end = ref(d.attrs.projection_end);
          frame.projected = { length: m.value, ...(end !== undefined ? { from: anchorOf(end) } : {}) };
          if (m.f) formats.projected = m.f;
        }
      }
      const seg = segments.get(e.id);
      if (seg) frame.segmentOf = { to: idFor(seg.upper, str(R(seg.upper)?.attrs.name)), relation: seg.relation };
      if (Object.keys(formats).length) frame.formats = formats;
      return frame;
    });
  }

  // Dimensions.
  for (const e of E.values()) {
    const r = R(e.id)!;
    const size = is(r, "DIMENSIONAL_SIZE");
    if (!size && !is(r, "DIMENSIONAL_LOCATION")) continue;
    take(e.id, () => {
      const other = r.types.filter((t) => !["DIMENSIONAL_SIZE", "ANGULAR_SIZE", "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE", "DIMENSIONAL_LOCATION", "DIRECTED_DIMENSIONAL_LOCATION", "ANGULAR_LOCATION"].includes(t));
      if (other.length || r.types.length !== 1) refuse(`${what(e.id)}: ${other.join(", ") || "a complex dimension"} is not read`);
      const t = r.types[0]!;
      const reps = representationOf.get(e.id) ?? [];
      if (reps.length > 1) refuse(`${what(e.id)}: two representations`);
      const rep = R(reps[0]);
      const stated = statedOf(e.id, rep);
      const name = t === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE" ? str(r.attrs.size_name) : str(r.attrs.name);
      const id = idFor(e.id, t === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE" ? str(r.attrs.name) : "", str(rep?.attrs.name));
      const value = stated.nominal ?? 0;
      const { nominal: _n, ...stated_ } = stated;
      const rest = { ...stated_, ...(stated.nominal === undefined ? { noValue: true } : {}) };
      if (size) {
        const ofAspect = t === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE" ? e.id : ref(r.attrs.applies_to);
        const of = anchorOf(ofAspect, t === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE");
        const datum = t === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE" ? letterOf(e.id) : undefined;
        const radial = /^(spherical )?(diameter|radius)$/.exec(name);
        if (t !== "ANGULAR_SIZE" && radial) {
          const measure = radial[2] as "diameter" | "radius";
          const r0 = measure === "diameter" ? value / 2 : value;
          const ends = radialEnds(ofAspect);
          return { id, type: "radialDimension", measure, ...(radial[1] ? { spherical: true } : {}), of, ...(datum ? { datum } : {}), center: { type: "point", at: ends.center }, ...(ends.rim ? { rim: { type: "point", at: ends.rim } } : {}), value: round(r0), ...rest };
        }
        if (t === "ANGULAR_SIZE") return { id, type: "sizeDimension", measure: name, of, value, angleSelection: (enumOf(r.attrs.angle_selection) ?? "EQUAL").toLowerCase() as "equal", ...(datum ? { datum } : {}), ...rest };
        return { id, type: "sizeDimension", measure: name, of, value, ...(datum ? { datum } : {}), ...rest };
      }
      const [a, b] = [anchorOf(ref(r.attrs.relating_shape_aspect)), anchorOf(ref(r.attrs.related_shape_aspect))];
      if (t === "ANGULAR_LOCATION") {
        if (name !== "angle") refuse(`${what(e.id)}: an angular location named ${JSON.stringify(name)} is not read`);
        return { id, type: "angularDimension", a, b, value, angleSelection: (enumOf(r.attrs.angle_selection) ?? "EQUAL").toLowerCase() as "equal", ...rest };
      }
      const along = /^along ([xyz])$/i.exec(str(r.attrs.description))?.[1]?.toLowerCase() as "x" | "y" | "z" | undefined;
      return { id, type: "linearDimension", a, b, value, ...(along ? { axis: along } : {}), ...(t === "DIRECTED_DIMENSIONAL_LOCATION" ? { directed: true } : {}), ...(name !== "linear distance" ? { measure: name } : {}), ...rest };
    });
  }

  // Notes and surface finishes: the properties of shape aspects.
  for (const e of E.values()) {
    const r = R(e.id)!;
    if (!is(r, "PROPERTY_DEFINITION")) continue;
    const owner = R(ref(r.attrs.definition));
    if (!owner || !is(owner, "SHAPE_ASPECT") || is(owner, "PLACED_DATUM_TARGET_FEATURE") || isValidationProperty(str(r.attrs.name))) continue;
    const rep = R(pdRepresentation.get(e.id));
    if (!rep) continue;
    if (is(rep, "SURFACE_TEXTURE_REPRESENTATION"))
      take(rep.id, () => {
        let roughness: number | undefined;
        let requirement: "any" | "required" | "prohibited" | undefined;
        let process: string | undefined;
        for (const i of refList(rep.attrs.items)) {
          const ir = R(i)!;
          if (ir.types.includes("MEASURE_REPRESENTATION_ITEM") && /^ra$/i.test(str(ir.attrs.name))) {
            const v = num(ir.attrs.value_component);
            const u = ref(ir.attrs.unit_component);
            if (v !== undefined) roughness = round((v * (u !== undefined ? (model.unitScale.get(u) ?? 1e-3) : 1e-3)) / 1e-3);
          } else if (ir.types[0] === "DESCRIPTIVE_REPRESENTATION_ITEM" && str(ir.attrs.name) === "material removal") {
            const v = str(ir.attrs.description);
            if (v !== "any" && v !== "required" && v !== "prohibited") refuse(`${what(i)}: material removal ${JSON.stringify(v)}`);
            requirement = v as "any";
          } else if (ir.types[0] === "DESCRIPTIVE_REPRESENTATION_ITEM" && str(ir.attrs.name) === "manufacturing method") process = str(ir.attrs.description);
          else refuse(`${what(i)}: a surface texture's ${JSON.stringify(str(ir.attrs.name))} is not read`);
        }
        return { id: idFor(rep.id, str(rep.attrs.name), str(owner.attrs.name)), type: "surfaceFinish", ...(roughness !== undefined ? { roughness } : {}), ...(requirement ? { requirement } : {}), ...(process ? { process } : {}), anchor: anchorOf(owner.id) };
      });
    else {
      const items = refList(rep.attrs.items).map((i) => R(i)!);
      if (!items.some((i) => i.types[0] === "DESCRIPTIVE_REPRESENTATION_ITEM")) continue;
      take(e.id, () => {
        const other = items.find((i) => i.types.length !== 1 || i.types[0] !== "DESCRIPTIVE_REPRESENTATION_ITEM");
        if (other) refuse(`${what(e.id)}: a note with ${other.types.join("+")} (${what(other.id)}) is not read`);
        const lines = items.map((i) => str(i.attrs.description));
        const names = items.map((i) => str(i.attrs.name));
        const broken = lines.some((l) => l.includes("\n"));
        if (broken && lines.length > 1) refuse(`${what(e.id)}: a note of several items with a line break in one is not read`);
        // Its lines, one DESCRIPTIVE_REPRESENTATION_ITEM each, as the lines of its text.
        return { id: idFor(e.id, str(owner.attrs.name) ? `${str(owner.attrs.name)}.note` : ""), type: "note", text: lines.join("\n"), anchor: anchorOf(owner.id), property: str(r.attrs.name), ...(names.some(Boolean) ? { lineNames: names } : {}), ...(broken ? { oneItem: true } : {}) };
      });
    }
  }

  // Geometry named by what the reader does not read: named, not dropped.
  for (const [sa, items] of usages) {
    const r = R(sa);
    if (!r || !items.length) continue;
    if (["DATUM", "DATUM_SYSTEM"].some((t) => r.types.includes(t)) || is(r, "SHAPE_ASPECT") && r.types.every((t) => ASPECT_TYPES.has(t))) continue;
    unread.push(`${what(sa)}: it names geometry (${items.length} item${items.length > 1 ? "s" : ""}), which is not read`);
  }
  // Each PMI entity left: named, not guessed.
  for (const e of E.values()) {
    if (consumed.has(e.id) || unread.some((u) => u.startsWith(`#${e.id} `))) continue;
    const r = R(e.id)!;
    if (["DATUM_REFERENCE_MODIFIER_WITH_VALUE", "DIMENSIONAL_LOCATION_WITH_PATH", "DIMENSIONAL_SIZE_WITH_PATH", "RUNOUT_ZONE_DEFINITION", "CONTINUOUS_SHAPE_ASPECT", "TOLERANCE_ZONE_WITH_DATUM"].some((t) => r.types.includes(t))) unread.push(`${what(e.id)} is not read`);
  }
  return { annotations, unread };

  /** Where a drawing shows a size of a round feature: its first cylinder's axis and a point of that cylinder. */
  function radialEnds(sa: number | undefined, seen = new Set<number>()): { center: Vec3; rim?: Vec3 } {
    const faces: number[] = [];
    const walk = (x: number | undefined) => {
      if (x === undefined || seen.has(x)) return;
      seen.add(x);
      faces.push(...(usages.get(x) ?? []));
      for (const m of [...(related.get(x) ?? []), ...(deriving.get(x) ?? [])]) walk(m);
    };
    walk(sa);
    for (const id of faces) {
      const f = faceById.get(id);
      if (!f || (f.face.surface.kind !== "cylinder" && f.face.surface.kind !== "sphere")) continue;
      const s = f.face.surface;
      const rim = facePoint(f.face);
      const centre = s.kind === "cylinder" ? add(s.o, scale(s.z, dot(sub(rim, s.o), s.z))) : s.o;
      return { center: toMm(f.part, centre), rim: toMm(f.part, rim) };
    }
    const first = faces.map((id) => faceById.get(id)).find(Boolean);
    return { center: first ? toMm(first.part, facePoint(first.face)) : [0, 0, 0] };
  }

  function shapeRepOf(pd: number): number | undefined {
    for (const x of E.values()) {
      const p = x.parts[0]!;
      if (x.parts.length === 1 && p.type === "SHAPE_DEFINITION_REPRESENTATION" && ref(p.args[0]) === pd) return ref(p.args[1]);
    }
    return undefined;
  }

  function datumReference(c: number): DatumReference {
    const r = R(c)!;
    if (!is(r, "GENERAL_DATUM_REFERENCE")) return refuse(`${what(c)}: a datum system's member is no DATUM_REFERENCE_COMPARTMENT`);
    const out: DatumReference = { letter: "" };
    const mods = (Array.isArray(r.attrs.modifiers) ? r.attrs.modifiers : []).map((m) => {
      const v = m && typeof m === "object" && !Array.isArray(m) && "typed" in m ? (m.typed === "SIMPLE_DATUM_REFERENCE_MODIFIER" ? m.value : refuse(`${what(c)}: a datum modifier ${m.typed} is not read`)) : m;
      if (ref(v) !== undefined) refuse(`${what(c)}: a datum reference modifier with a value is not read`);
      return enumOf(v) ?? "";
    });
    const material = mods.filter((m) => m === MATERIAL.M || m === MATERIAL.L);
    if (material[0]) out.modifier = material[0] === MATERIAL.M ? "M" : "L";
    const rest = mods.filter((m) => !material.includes(m)).map((m) => m.toLowerCase());
    if (rest.length) out.modifiers = rest;
    const base = r.attrs.base;
    if (base && typeof base === "object" && !Array.isArray(base) && "typed" in base) {
      if (base.typed !== "COMMON_DATUM_LIST") refuse(`${what(c)}: a datum base ${base.typed} is not read`);
      const elements = refList(base.value).map((x) => datumReference(x));
      out.letter = elements.map((x) => x.letter).join("-");
      if (elements.some((x) => x.modifier || x.modifiers)) out.common = elements;
      return out;
    }
    const d = R(ref(base));
    if (!d || !is(d, "DATUM")) return refuse(`${what(c)}: its base is no DATUM`);
    out.letter = str(d.attrs.identification);
    return out;
  }

  /** What a dimension's representation and plus-minus tolerance state. */
  function statedOf(dim: number, rep: PmiRecord | undefined) {
    const out: { nominal?: number; tolerance?: DimensionTolerance; limits?: boolean; fit?: { zone: string; source: string; form?: string; grade?: string }; notes?: string[]; modifiers?: string[]; formats?: ValueFormats } = {};
    const formats: ValueFormats = {};
    let upperLimit: number | undefined, lowerLimit: number | undefined;
    for (const i of refList(rep?.attrs.items)) {
      const ir = R(i)!;
      if (ir.types.includes("MEASURE_REPRESENTATION_ITEM") || is(ir, "MEASURE_WITH_UNIT")) {
        const m = valueOf(i);
        const field = m.name === "nominal value" ? "value" : m.name === "upper limit" ? "upper" : m.name === "lower limit" ? "lower" : refuse(`${what(i)}: a dimension's ${JSON.stringify(m.name)} is not read`);
        if (field === "value") out.nominal = m.value;
        else if (field === "upper") upperLimit = m.value;
        else lowerLimit = m.value;
        if (m.f) formats[field] = m.f;
      } else if (ir.types[0] === "DESCRIPTIVE_REPRESENTATION_ITEM" && ir.types.length === 1) {
        const [n, d] = [str(ir.attrs.name), str(ir.attrs.description)];
        if (n === "dimensional note" && d === "basic") out.tolerance = { basic: true };
        else if (n === "dimensional note") (out.notes ??= []).push(d);
        else if (n === "tolerance class") out.tolerance = { class: d };
        else refuse(`${what(i)}: a dimension's ${JSON.stringify(n)} ${JSON.stringify(d)} is not read`);
      } else if (ir.types[0] === "COMPOUND_REPRESENTATION_ITEM" && ir.types.length === 1) {
        const set = ir.attrs.item_element;
        const members = set && typeof set === "object" && !Array.isArray(set) && "typed" in set && set.typed === "SET_REPRESENTATION_ITEM" ? refList(set.value) : refuse(`${what(i)}: a compound item that is no set is not read`);
        for (const m of members) {
          const mr = R(m)!;
          if (mr.types[0] !== "DESCRIPTIVE_REPRESENTATION_ITEM" || str(mr.attrs.name) !== "dimensional note") refuse(`${what(m)}: a dimension modifier that is no dimensional note is not read`);
          (out.modifiers ??= []).push(str(mr.attrs.description));
        }
      } else refuse(`${what(i)}: a dimension's ${ir.types.join("+")} is not read`);
    }
    if ((upperLimit === undefined) !== (lowerLimit === undefined)) refuse(`#${dim}: one limit without the other`);
    if (upperLimit !== undefined && out.nominal !== undefined) {
      out.tolerance = { upper: round(upperLimit - out.nominal), lower: round(lowerLimit! - out.nominal) };
      out.limits = true;
    }
    const range = R(rangeOf.get(dim));
    if (range) {
      // A class AP242 has no entity for is written with its deviations at the size: the class is what it states.
      if (out.tolerance?.class && range.types[0] === "TOLERANCE_VALUE") {
        if (Object.keys(formats).length) out.formats = formats;
        return out;
      }
      if (out.limits || out.tolerance) refuse(`#${dim}: a plus-minus tolerance and limits or a class`);
      if (range.types[0] === "LIMITS_AND_FITS") {
        const form = str(range.attrs.form_variance);
        const [zone, grade, source] = [str(range.attrs.zone_variance), str(range.attrs.grade), str(range.attrs.source)];
        const hole = /hole/i.test(zone) || (!/shaft/i.test(zone) && form === form.toUpperCase());
        const cls = `${hole ? form.toUpperCase() : form.toLowerCase()}${grade}`;
        out.tolerance = { class: cls };
        // What the file wrote, where it is not what the class gives (`G6` all in the form variance, no grade).
        const split = ISO286.exec(cls);
        const plain = !!split && split[1] === form && split[2] === grade;
        if (zone !== (hole ? "hole" : "shaft") || source !== "ISO 286-1" || !plain) out.fit = { zone, source, ...(plain ? {} : { form, grade }) };
      } else if (range.types[0] === "TOLERANCE_VALUE") {
        const [lo, up] = [valueOf(ref(range.attrs.lower_bound)), valueOf(ref(range.attrs.upper_bound))];
        out.tolerance = { upper: up.value, lower: lo.value };
        if (lo.f) formats.lower = lo.f;
        if (up.f) formats.upper = up.f;
      } else refuse(`${what(range.id)}: a tolerance range is not read`);
    }
    if (Object.keys(formats).length) out.formats = formats;
    return out;
  }
}

function unitAngle(E: Map<number, StepEntity>, u: number): number | undefined {
  const e = E.get(u);
  if (!e?.parts.some((p) => p.type === "PLANE_ANGLE_UNIT")) return undefined;
  if (e.parts.some((p) => p.type === "SI_UNIT")) return 1;
  const conv = e.parts.find((p) => p.type === "CONVERSION_BASED_UNIT");
  return conv && /deg/i.test(str(conv.args[0])) ? Math.PI / 180 : 1;
}

/** A point of an edge away from its ends: a line's middle, an arc's middle sample (on the arc itself). */
function polylineMiddle(points: Vec3[]): Vec3 {
  if (points.length < 2) return points[0] ?? [0, 0, 0];
  if (points.length === 2) return scale(add(points[0]!, points[1]!), 0.5);
  return points[Math.floor(points.length / 2)]!;
}

function roundShape(s: Shape): SupplementalShape {
  const r = (p: Vec3) => p.map(round) as Vec3;
  if (s.kind === "axes") return { kind: "axes", origin: r(s.origin), axis: r(s.axis), refDirection: r(s.refDirection) };
  if (s.kind === "point") return { kind: "point", at: r(s.at) };
  if (s.kind === "line") return { kind: "line", from: r(s.from), to: r(s.to) };
  if (s.kind === "circle") return { kind: "circle", center: r(s.center), normal: r(s.normal), radius: round(s.radius), ...(s.from && s.to ? { from: r(s.from), to: r(s.to) } : {}) };
  return { kind: "curves", of: s.of.map(roundShape) };
}

function rootPoint(placement: Matrix34, p: Vec3, mm = 1): Vec3 {
  return apply(placement, p).map((v) => round(v * mm)) as Vec3;
}

/**
 * The point a face's ref is read back at: its centre, as a rebuild's face ref holds it, where the boundary tells it (a
 * drawing resolves a face ref to the face whose centre is nearest); else a point on the face.
 */
function faceCentre(f: Face): Vec3 {
  return f.centre ?? facePoint(f);
}

/**
 * A point on a face. A plane's: the middle of a straight edge of its outer bound (its boundary's centre may be in a
 * hole); the plane's normal tells it from the face beside it. Any other surface's: its boundary's centre, moved onto it.
 */
function facePoint(f: Face): Vec3 {
  if (f.surface.kind === "plane") return nearestOnSurface(f, f.onFace ?? f.vertices[0] ?? f.min);
  // The centre of its boundary's samples: its vertices' centre may lie on a seam two half-cylinders share.
  const pts = f.loops.flat().length ? f.loops.flat() : f.vertices;
  const c = pts.length ? scale(pts.reduce(add, [0, 0, 0] as Vec3), 1 / pts.length) : f.min;
  return nearestOnSurface(f, c);
}

/**
 * A point inside a face, away from its boundary, where the face's ref is written so the face is found again in another
 * file of the same geometry: a plane's centroid when it is inside the face, else a point just inside the middle of an
 * edge of it; a cylinder's, a sphere's or a cone's on the surface halfway along it, off its seam; any other surface's,
 * its box's centre (the face is told from its neighbours by its box).
 */
function interiorPoint(f: Face): Vec3 {
  const s = f.surface;
  const size = len(sub(f.box.max, f.box.min)) || 1;
  if (s.kind === "plane") {
    const x = unit(Math.abs(s.z[0]) < 0.9 ? cross([1, 0, 0], s.z) : cross([0, 1, 0], s.z));
    const y = cross(s.z, x);
    const flat = f.loops.map((l) => l.map((v) => [dot(sub(v, s.o), x), dot(sub(v, s.o), y)] as [number, number]));
    const inside = (p: Vec3) => {
      const [u, v] = [dot(sub(p, s.o), x), dot(sub(p, s.o), y)];
      let odd = false;
      for (const loop of flat)
        for (let i = 0; i < loop.length; i++) {
          const [a, b] = [loop[i]!, loop[(i + 1) % loop.length]!];
          if (a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
        }
      return odd;
    };
    if (f.centre && inside(f.centre)) return f.centre;
    // The middle of each straight piece of the outer loop, moved inward by a hundredth of the face's size.
    const outer = f.loops[0] ?? [];
    for (let i = 0; i < outer.length; i++) {
      const [a, b] = [outer[i]!, outer[(i + 1) % outer.length]!];
      const m = scale(add(a, b), 0.5);
      const across = unit(cross(s.z, sub(b, a)));
      for (const sign of [1, -1]) {
        const p = add(m, scale(across, sign * 0.01 * size));
        if (inside(p)) return nearestOnSurface(f, p);
      }
    }
    return nearestOnSurface(f, f.onFace ?? f.vertices[0] ?? f.min);
  }
  const pts = f.loops.flat();
  if (s.kind === "cylinder" || s.kind === "cone" || s.kind === "sphere") {
    const c = pts.length ? scale(pts.reduce(add, [0, 0, 0] as Vec3), 1 / pts.length) : f.min;
    const axis = s.kind === "sphere" ? undefined : s.z;
    const foot = axis ? add(s.o, scale(axis, dot(sub(c, s.o), axis))) : s.o;
    let dir = sub(c, foot);
    // Its boundary's centre on the axis (a whole cylinder): the direction of the boundary point farthest from its vertices.
    if (len(dir) < 0.3 * (("r" in s ? s.r : 0) || size)) {
      let best = pts[0] ?? c;
      let far = -1;
      for (const p of pts) {
        const d = Math.min(...f.vertices.map((v) => len(sub(v, p))), Infinity);
        if (d > far) [far, best] = [d, p];
      }
      const bf = axis ? add(s.o, scale(axis, dot(sub(best, s.o), axis))) : s.o;
      dir = sub(best, bf);
    }
    dir = unit(axis ? sub(dir, scale(axis, dot(dir, axis))) : dir);
    if (s.kind === "sphere") {
      // A cap's rim is centred on the sphere's centre (a hemisphere): its pole, the side of the rim's plane its box is on.
      if (len(sub(c, s.o)) < 0.3 * s.r && pts.length >= 3) {
        let n: Vec3 = [0, 0, 0];
        for (let i = 0; i < pts.length; i++) n = add(n, cross(pts[i]!, pts[(i + 1) % pts.length]!));
        if (len(n) > 1e-12) {
          const nn = unit(n);
          const mid = scale(add(f.box.min, f.box.max), 0.5);
          return add(s.o, scale(nn, dot(sub(mid, s.o), nn) >= 0 ? s.r : -s.r));
        }
      }
      return add(s.o, scale(dir, s.r));
    }
    const h = dot(sub(foot, s.o), s.z);
    const r = s.kind === "cylinder" ? s.r : s.r + h * Math.tan(s.angle);
    return add(add(s.o, scale(s.z, h)), scale(dir, r));
  }
  return scale(add(f.box.min, f.box.max), 0.5);
}

function nearestOnSurface(f: Face, p: Vec3): Vec3 {
  const s = f.surface;
  if (s.kind === "plane") return sub(p, scale(s.z, dot(sub(p, s.o), s.z)));
  if (s.kind === "cylinder" || s.kind === "sphere") {
    const centre = s.kind === "cylinder" ? add(s.o, scale(s.z, dot(sub(p, s.o), s.z))) : s.o;
    const radial = sub(p, centre);
    // A point on the axis: any point of the face's boundary gives the side.
    const dir = len(radial) > 1e-9 ? unit(radial) : unit(sub(f.vertices[0] ?? add(centre, [s.r, 0, 0]), centre));
    return add(centre, scale(dir, s.r));
  }
  return p;
}

function signatureAt(f: Face, placement: Matrix34, at: Vec3, mm: number): { point: Vec3; normal?: Vec3 } {
  const n = surfaceDistance(f, apply(inverse34(placement), scale(at, 1 / mm))).n;
  return { point: at, ...(n ? { normal: unit(turn(placement, n)).map((v) => round(v)) as Vec3 } : {}) };
}

/** A face's ref read from a STEP file: a point inside it, and its normal there when its surface gives one. */
function faceAnchor(at: { face: Face; placement: Matrix34 }, mm = 1, point = interiorPoint(at.face)): { type: "topo"; ref: { kind: "face"; signature: { point: Vec3; normal?: Vec3; box?: { min: Vec3; max: Vec3 } } } } {
  const signature = signatureAt(at.face, at.placement, rootPoint(at.placement, point, mm), mm);
  if (at.face.surface.kind !== "other") return { type: "topo", ref: { kind: "face", signature } };
  // A freeform face: its point is its box's centre, so its box tells it from a neighbour of the same centre.
  const corners = [at.face.box.min, at.face.box.max].map((c) => rootPoint(at.placement, c, mm));
  const box = { min: [0, 1, 2].map((k) => Math.min(corners[0]![k]!, corners[1]![k]!)) as Vec3, max: [0, 1, 2].map((k) => Math.max(corners[0]![k]!, corners[1]![k]!)) as Vec3 };
  return { type: "topo", ref: { kind: "face", signature: { ...signature, box } } };
}

/**
 * A document with the PMI of a STEP file it imports added to its annotations: each read annotation under its id in the
 * file, or that id with a number when the document already has one (and each `of` and `segmentOf` that names it).
 */
export function withStepPmi<T extends { annotations?: Annotation[] }>(doc: T, step: string): T {
  return importStepPmi(doc, step).doc;
}

/** {@link withStepPmi}, and what of the file's PMI was not read (each construct by name). */
export function importStepPmi<T extends { annotations?: Annotation[] }>(doc: T, step: string): { doc: T; unread: string[] } {
  const { annotations: read, unread } = readStepPmi(step);
  if (!read.length) return { doc, unread };
  const taken = new Set((doc.annotations ?? []).map((a) => a.id));
  const renamed = new Map<string, string>();
  for (const a of read) {
    let id = a.id;
    for (let n = 2; taken.has(id); n++) id = `${a.id}_${n}`;
    taken.add(id);
    if (id !== a.id) renamed.set(a.id, id);
  }
  const added = renamed.size ? (JSON.parse(JSON.stringify(read), (k, v) => ((k === "id" || k === "to") && typeof v === "string" && renamed.has(v) ? renamed.get(v) : v)) as Annotation[]) : read;
  return { doc: { ...doc, annotations: [...(doc.annotations ?? []), ...added] }, unread };
}
