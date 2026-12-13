/**
 * A STEP ASSEMBLY OF PRISMS AND PLACED MODELS (ISO 10303-21 text, the AP214 schema), written in plain TypeScript.
 *
 * The board's 3D export is an assembly: one product for the assembly, one for each body under it, each occurrence
 * named. A body here is a prism: a profile in the XY plane (an outer loop and the loops of its holes), extruded
 * between two heights. A loop is lines and circular arcs, so a drilled hole is a true cylinder and a slot is two
 * planes and two half cylinders. A placed model is another STEP file's entities, taken whole with their ids moved,
 * and one occurrence of its root product under the assembly.
 *
 * Pure: text in, text out. Every data line ends with `;` (a line that does not is a syntax failure in every reader).
 */

export interface P2 {
  x: number;
  y: number;
}

/** One piece of a loop, from `a` to `b`: straight, or a circular arc about `centre` (counter-clockwise or not). */
export type ProfileSegment =
  | { kind: "line"; a: P2; b: P2 }
  | { kind: "arc"; a: P2; b: P2; centre: P2; radius: number; ccw: boolean };

/** A closed loop: each segment starts where the one before it ends, and the last ends where the first starts. */
export type ProfileLoop = ProfileSegment[];

/** A prism: `outer` with `holes` cut through it, from `z0` up to `z1`. */
export interface StepPrism {
  /** The product's name, and its occurrence's in the assembly. */
  name: string;
  outer: ProfileLoop;
  holes: ProfileLoop[];
  z0: number;
  z1: number;
}

/** Where a model sits in the assembly: an origin and two directions (STEP's AXIS2_PLACEMENT_3D). */
export interface StepPlacement {
  origin: [number, number, number];
  /** The model's Z axis, in the assembly. */
  axis: [number, number, number];
  /** The model's X axis, in the assembly. */
  refDirection: [number, number, number];
}

/** Another STEP file placed in the assembly. */
export interface StepModel {
  /** The occurrence's name (the part's reference). */
  name: string;
  text: string;
  placement: StepPlacement;
}

const TWO_PI = 2 * Math.PI;
const turn = (a: number) => ((a % TWO_PI) + TWO_PI) % TWO_PI;

/** The angle an arc sweeps, more than 0 and at most a full turn. */
function sweepOf(s: Extract<ProfileSegment, { kind: "arc" }>): number {
  const a0 = Math.atan2(s.a.y - s.centre.y, s.a.x - s.centre.x);
  const a1 = Math.atan2(s.b.y - s.centre.y, s.b.x - s.centre.x);
  return turn(s.ccw ? a1 - a0 : a0 - a1) || TWO_PI;
}

/** The area a loop encloses, exactly (arcs as arcs): more than 0 when it runs counter-clockwise. */
export function loopArea(loop: ProfileLoop): number {
  let area = 0;
  for (const s of loop) {
    area += (s.a.x * s.b.y - s.b.x * s.a.y) / 2;
    if (s.kind === "arc") {
      const sweep = sweepOf(s);
      const segment = (s.radius * s.radius * (sweep - Math.sin(sweep))) / 2;
      area += s.ccw ? segment : -segment;
    }
  }
  return area;
}

/** The same loop run the other way. */
export function reversedLoop(loop: ProfileLoop): ProfileLoop {
  return [...loop].reverse().map((s) => (s.kind === "line" ? { kind: "line", a: s.b, b: s.a } : { ...s, a: s.b, b: s.a, ccw: !s.ccw }));
}

/** The loop as a polygon: an arc as chords at most `chord` long (for a test of what is inside, never for the solid). */
export function loopPolygon(loop: ProfileLoop, chord = 0.1): P2[] {
  const out: P2[] = [];
  for (const s of loop) {
    out.push(s.a);
    if (s.kind !== "arc") continue;
    const sweep = sweepOf(s);
    const steps = Math.max(2, Math.ceil((sweep * s.radius) / chord));
    const a0 = Math.atan2(s.a.y - s.centre.y, s.a.x - s.centre.x);
    for (let i = 1; i < steps; i++) {
      const a = a0 + ((s.ccw ? sweep : -sweep) * i) / steps;
      out.push({ x: s.centre.x + s.radius * Math.cos(a), y: s.centre.y + s.radius * Math.sin(a) });
    }
  }
  return out;
}

/** A rectangle's loop, counter-clockwise, from its four corners in order. */
export function polygonLoop(points: readonly P2[]): ProfileLoop {
  return points.map((a, i) => ({ kind: "line" as const, a, b: points[(i + 1) % points.length]! }));
}

/** A round hole's loop: two half circles. */
export function circleLoop(centre: P2, radius: number): ProfileLoop {
  const east = { x: centre.x + radius, y: centre.y }, west = { x: centre.x - radius, y: centre.y };
  return [
    { kind: "arc", a: east, b: west, centre, radius, ccw: true },
    { kind: "arc", a: west, b: east, centre, radius, ccw: true },
  ];
}

/** A slot's loop: the round ends at `centre` ± `half`, `radius` wide on each side. */
export function slotLoop(centre: P2, half: P2, radius: number): ProfileLoop {
  const length = Math.hypot(half.x, half.y);
  if (length < 1e-9) return circleLoop(centre, radius);
  const n = { x: (-half.y / length) * radius, y: (half.x / length) * radius };
  const far = { x: centre.x + half.x, y: centre.y + half.y }, near = { x: centre.x - half.x, y: centre.y - half.y };
  const p1 = { x: near.x - n.x, y: near.y - n.y }, p2 = { x: far.x - n.x, y: far.y - n.y };
  const p3 = { x: far.x + n.x, y: far.y + n.y }, p4 = { x: near.x + n.x, y: near.y + n.y };
  return [
    { kind: "line", a: p1, b: p2 },
    { kind: "arc", a: p2, b: p3, centre: far, radius, ccw: true },
    { kind: "line", a: p3, b: p4 },
    { kind: "arc", a: p4, b: p1, centre: near, radius, ccw: true },
  ];
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A real as Part 21 writes it: a decimal point always, `E` for an exponent. */
function real(v: number): string {
  if (!Number.isFinite(v)) throw new Error("a STEP real is a finite number");
  if (Object.is(v, -0) || Math.abs(v) < 1e-12) return "0.";
  let s = String(Number(v.toPrecision(15)));
  const e = s.indexOf("e");
  let mantissa = e < 0 ? s : s.slice(0, e);
  if (!mantissa.includes(".")) mantissa += ".";
  s = e < 0 ? mantissa : `${mantissa}E${s.slice(e + 1).replace("+", "")}`;
  return s;
}

/** A string as Part 21 writes it: `'` and `\` doubled, a character outside printable ASCII as `\X2\` or `\X4\` hex. */
export function stepString(text: string): string {
  let out = "'";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (ch === "'") out += "''";
    else if (ch === "\\") out += "\\\\";
    else if (code >= 32 && code <= 126) out += ch;
    else if (code <= 0xffff) out += `\\X2\\${code.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
    else out += `\\X4\\${code.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
  }
  return `${out}'`;
}

class Entities {
  readonly lines: string[] = [];
  private n = 0;
  add(body: string): number {
    this.lines.push(`#${++this.n}=${body};`);
    return this.n;
  }
  /** Ids `first + 1 … first + count` for entities another file brings. */
  reserve(count: number): number {
    const first = this.n;
    this.n += count;
    return first;
  }
  point(x: number, y: number, z: number): number {
    return this.add(`CARTESIAN_POINT('',(${real(x)},${real(y)},${real(z)}))`);
  }
  direction(x: number, y: number, z: number): number {
    const l = Math.hypot(x, y, z) || 1;
    return this.add(`DIRECTION('',(${real(x / l)},${real(y / l)},${real(z / l)}))`);
  }
  axis(origin: [number, number, number], axis: [number, number, number], ref: [number, number, number]): number {
    return this.add(`AXIS2_PLACEMENT_3D('',#${this.point(...origin)},#${this.direction(...axis)},#${this.direction(...ref)})`);
  }
}

// ── a prism as a solid ────────────────────────────────────────────────────────────────────────────────────────────

/** The edges and vertices of one loop at both heights. */
interface LoopEdges {
  loop: ProfileLoop;
  bottom: number[];
  top: number[];
  /** The vertical edge at each segment's start, from the bottom up. */
  vertical: number[];
}

function loopEdges(e: Entities, loop: ProfileLoop, z0: number, z1: number): LoopEdges {
  const ring = (z: number) => loop.map((s) => e.add(`VERTEX_POINT('',#${e.point(s.a.x, s.a.y, z)})`));
  const vb = ring(z0), vt = ring(z1);
  const curve = (s: ProfileSegment, z: number): number => {
    if (s.kind === "line") {
      const d = e.direction(s.b.x - s.a.x, s.b.y - s.a.y, 0);
      return e.add(`LINE('',#${e.point(s.a.x, s.a.y, z)},#${e.add(`VECTOR('',#${d},1.)`)})`);
    }
    // A circle runs counter-clockwise about its axis: a clockwise arc is a circle about -Z.
    return e.add(`CIRCLE('',#${e.axis([s.centre.x, s.centre.y, z], [0, 0, s.ccw ? 1 : -1], [1, 0, 0])},${real(s.radius)})`);
  };
  const next = (i: number) => (i + 1) % loop.length;
  const up = e.direction(0, 0, 1);
  return {
    loop,
    bottom: loop.map((s, i) => e.add(`EDGE_CURVE('',#${vb[i]},#${vb[next(i)]},#${curve(s, z0)},.T.)`)),
    top: loop.map((s, i) => e.add(`EDGE_CURVE('',#${vt[i]},#${vt[next(i)]},#${curve(s, z1)},.T.)`)),
    vertical: loop.map((s, i) => e.add(`EDGE_CURVE('',#${vb[i]},#${vt[i]},#${e.add(`LINE('',#${e.point(s.a.x, s.a.y, z0)},#${e.add(`VECTOR('',#${up},1.)`)})`)},.T.)`)),
  };
}

/** The solid of a prism (a MANIFOLD_SOLID_BREP). The outer loop runs counter-clockwise, each hole clockwise. */
function prismSolid(e: Entities, prism: StepPrism): number {
  if (!(prism.z1 > prism.z0)) throw new Error(`${prism.name}: a prism has a height`);
  const outer = loopArea(prism.outer) > 0 ? prism.outer : reversedLoop(prism.outer);
  const holes = prism.holes.map((h) => (loopArea(h) < 0 ? h : reversedLoop(h)));
  const loops = [outer, ...holes].map((l) => loopEdges(e, l, prism.z0, prism.z1));
  const oriented = (edge: number, forward: boolean) => e.add(`ORIENTED_EDGE('',*,*,#${edge},${forward ? ".T." : ".F."})`);
  const bound = (edges: number[], isOuter: boolean) => e.add(`${isOuter ? "FACE_OUTER_BOUND" : "FACE_BOUND"}('',#${e.add(`EDGE_LOOP('',(${edges.map((x) => `#${x}`).join(",")}))`)},.T.)`);
  const faces: number[] = [];
  const origin = outer[0]!.a;
  // The top (normal +Z): each loop as it runs. The bottom (normal -Z): each loop the other way.
  const top = loops.map((l, i) => bound(l.top.map((edge) => oriented(edge, true)), i === 0));
  faces.push(e.add(`ADVANCED_FACE('',(${top.map((b) => `#${b}`).join(",")}),#${e.add(`PLANE('',#${e.axis([origin.x, origin.y, prism.z1], [0, 0, 1], [1, 0, 0])})`)},.T.)`));
  const bottom = loops.map((l, i) => bound([...l.bottom].reverse().map((edge) => oriented(edge, false)), i === 0));
  faces.push(e.add(`ADVANCED_FACE('',(${bottom.map((b) => `#${b}`).join(",")}),#${e.add(`PLANE('',#${e.axis([origin.x, origin.y, prism.z0], [0, 0, -1], [1, 0, 0])})`)},.T.)`));
  // A wall per segment. Outside the solid is on the right of the way the loop runs, for the outer loop and for a hole.
  for (const l of loops) {
    l.loop.forEach((s, i) => {
      const j = (i + 1) % l.loop.length;
      const wall = bound([oriented(l.bottom[i]!, true), oriented(l.vertical[j]!, true), oriented(l.top[i]!, false), oriented(l.vertical[i]!, false)], true);
      if (s.kind === "line") {
        const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
        faces.push(e.add(`ADVANCED_FACE('',(#${wall}),#${e.add(`PLANE('',#${e.axis([s.a.x, s.a.y, prism.z0], [dy, -dx, 0], [0, 0, 1])})`)},.T.)`));
      } else {
        // A cylinder's own normal points away from its axis: that is outside the solid for a counter-clockwise arc.
        const surface = e.add(`CYLINDRICAL_SURFACE('',#${e.axis([s.centre.x, s.centre.y, prism.z0], [0, 0, 1], [1, 0, 0])},${real(s.radius)})`);
        faces.push(e.add(`ADVANCED_FACE('',(#${wall}),#${surface},${s.ccw ? ".T." : ".F."})`));
      }
    });
  }
  return e.add(`MANIFOLD_SOLID_BREP(${stepString(prism.name)},#${e.add(`CLOSED_SHELL('',(${faces.map((f) => `#${f}`).join(",")}))`)})`);
}

// ── another STEP file's entities ──────────────────────────────────────────────────────────────────────────────────

interface ForeignEntity {
  id: number;
  body: string;
}

/** The statements of a Part 21 text, comments left out; a `;` inside a string does not end one. */
function statements(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (ch === "'") {
      // A string runs to its closing quote; a doubled quote is a quote inside it.
      let j = i + 1;
      while (j < text.length && (text[j] !== "'" || text[j + 1] === "'")) j += text[j] === "'" ? 2 : 1;
      current += text.slice(i, j + 1);
      i = j;
    } else if (ch === ";") {
      out.push(current.trim());
      current = "";
    } else current += ch;
  }
  return out;
}

/** Each `#id` outside a string, through `change`. */
function mapRefs(body: string, change: (id: number) => number): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === "'") {
      let j = i + 1;
      while (j < body.length && (body[j] !== "'" || body[j + 1] === "'")) j += body[j] === "'" ? 2 : 1;
      out += body.slice(i, j + 1);
      i = j;
    } else if (ch === "#") {
      let j = i + 1;
      while (j < body.length && body[j]! >= "0" && body[j]! <= "9") j++;
      out += j > i + 1 ? `#${change(Number(body.slice(i + 1, j)))}` : ch;
      i = j - 1;
    } else out += ch;
  }
  return out;
}

const refsOf = (body: string): number[] => {
  const out: number[] = [];
  mapRefs(body, (id) => (out.push(id), id));
  return out;
};
const typeOf = (body: string) => /^([A-Z0-9_]+)\s*\(/.exec(body)?.[1] ?? "";

/**
 * The entities of a STEP file's data section, and its root: the one product definition that no assembly uses as a
 * part, with the representation of its shape. Throws an error that says why the file cannot be placed.
 */
function readModel(text: string): { entities: ForeignEntity[]; definition: number; representation: number } {
  const all = statements(text);
  const start = all.indexOf("DATA");
  if (!/^ISO-10303-21$/.test(all[0] ?? "") || start < 0) throw new Error("it is not a STEP file");
  const entities: ForeignEntity[] = [];
  for (let i = start + 1; i < all.length && all[i] !== "ENDSEC"; i++) {
    const m = /^#(\d+)\s*=\s*([\s\S]+)$/.exec(all[i]!);
    if (!m) throw new Error(`its data has a line that is not an entity (${all[i]!.slice(0, 40)})`);
    entities.push({ id: Number(m[1]), body: m[2]! });
  }
  const byId = new Map(entities.map((x) => [x.id, x.body]));
  const used = new Set<number>();
  for (const x of entities) if (typeOf(x.body) === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") used.add(refsOf(x.body)[1]!);
  const roots: { definition: number; representation: number }[] = [];
  for (const x of entities) {
    if (typeOf(x.body) !== "SHAPE_DEFINITION_REPRESENTATION") continue;
    const [shape, representation] = refsOf(x.body);
    const definition = shape === undefined ? undefined : refsOf(byId.get(shape) ?? "")[0];
    if (definition === undefined || representation === undefined) continue;
    if (!/^PRODUCT_DEFINITION(_WITH_ASSOCIATED_DOCUMENTS)?$/.test(typeOf(byId.get(definition) ?? "")) || used.has(definition)) continue;
    roots.push({ definition, representation });
  }
  if (roots.length !== 1) throw new Error(roots.length ? `it holds ${roots.length} products at its top, not one` : "it holds no product with a shape");
  return { entities, ...roots[0]! };
}

// ── the assembly ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface StepAssembly {
  text: string;
  /** The models that were not placed, each with the reason (the file is not a STEP file, it has no one root product). */
  refused: { name: string; reason: string }[];
}

/**
 * The assembly `name` of `prisms` and `models`, as STEP text. Each prism is in the assembly's own coordinates
 * (millimetres); each model is placed by its `placement`. A model that cannot be placed is in `refused` and is not
 * in the file.
 */
export function stepAssembly(name: string, prisms: readonly StepPrism[], models: readonly StepModel[] = []): StepAssembly {
  const e = new Entities();
  const application = e.add(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  e.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${application})`);
  const productContext = e.add(`PRODUCT_CONTEXT('',#${application},'mechanical')`);
  const definitionContext = e.add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${application},'design')`);
  const millimetre = e.add(`( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )`);
  const radian = e.add(`( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )`);
  const steradian = e.add(`( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() )`);
  const uncertainty = e.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#${millimetre},'distance_accuracy_value','confusion accuracy')`);
  const context = e.add(
    `( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${millimetre},#${radian},#${steradian})) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY') )`,
  );

  // A product's id is its name, made different from every other in the file.
  const ids = new Set<string>();
  const products: number[] = [];
  const product = (title: string): { definition: number; shape: number } => {
    let id = title;
    for (let n = 2; ids.has(id); n++) id = `${title} ${n}`;
    ids.add(id);
    const p = e.add(`PRODUCT(${stepString(id)},${stepString(title)},'',(#${productContext}))`);
    products.push(p);
    const formation = e.add(`PRODUCT_DEFINITION_FORMATION('','',#${p})`);
    const definition = e.add(`PRODUCT_DEFINITION('design','',#${formation},#${definitionContext})`);
    return { definition, shape: e.add(`PRODUCT_DEFINITION_SHAPE('','',#${definition})`) };
  };
  const IDENTITY: StepPlacement = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] };
  const place = (p: StepPlacement) => e.axis(p.origin, p.axis, p.refDirection);

  const root = product(name);
  const rootOrigin = place(IDENTITY);
  // The occurrences: what is used, its representation, where, under which name.
  const occurrences: { definition: number; representation: number; placement: number; name: string }[] = [];

  for (const prism of prisms) {
    const part = product(prism.name);
    const representation = e.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${place(IDENTITY)},#${prismSolid(e, prism)}),#${context})`);
    e.add(`SHAPE_DEFINITION_REPRESENTATION(#${part.shape},#${representation})`);
    occurrences.push({ definition: part.definition, representation, placement: place(IDENTITY), name: prism.name });
  }

  const refused: StepAssembly["refused"] = [];
  for (const model of models) {
    let read: ReturnType<typeof readModel>;
    try {
      read = readModel(model.text);
    } catch (error) {
      refused.push({ name: model.name, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    // Its entities keep their order; each id becomes the next free one here.
    const first = e.reserve(read.entities.length);
    const moved = new Map(read.entities.map((x, i) => [x.id, first + i + 1]));
    const to = (id: number) => {
      const next = moved.get(id);
      if (next === undefined) throw new Error(`it names #${id}, which it does not hold`);
      return next;
    };
    try {
      const lines = read.entities.map((x) => `#${to(x.id)}=${mapRefs(x.body, to)};`);
      e.lines.push(...lines);
    } catch (error) {
      // The reserved ids stay unused: a gap in the numbering is allowed.
      refused.push({ name: model.name, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    occurrences.push({ definition: to(read.definition), representation: to(read.representation), placement: place(model.placement), name: model.name });
  }

  const rootRepresentation = e.add(`SHAPE_REPRESENTATION('',(#${[rootOrigin, ...occurrences.map((o) => o.placement)].join(",#")}),#${context})`);
  e.add(`SHAPE_DEFINITION_REPRESENTATION(#${root.shape},#${rootRepresentation})`);
  occurrences.forEach((o, i) => {
    const usage = e.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE(${stepString(String(i + 1))},${stepString(o.name)},'',#${root.definition},#${o.definition},$)`);
    const placed = e.add(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',#${usage})`);
    const transformation = e.add(`ITEM_DEFINED_TRANSFORMATION('','',#${rootOrigin},#${o.placement})`);
    const relationship = e.add(
      `( REPRESENTATION_RELATIONSHIP('','',#${o.representation},#${rootRepresentation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${transformation}) SHAPE_REPRESENTATION_RELATIONSHIP() )`,
    );
    e.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${relationship},#${placed})`);
  });
  e.add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#${products.join(",#")}))`);

  const header = [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION((${stepString(`${name}: a circuit board and the bodies of its parts`)}),'2;1');`,
    `FILE_NAME(${stepString(`${name}.step`)},'',(''),(''),'@commandagi/app-eda model3d','@commandagi/app-eda model3d','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
  ];
  return { text: `${header.join("\n")}\n${e.lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`, refused };
}
