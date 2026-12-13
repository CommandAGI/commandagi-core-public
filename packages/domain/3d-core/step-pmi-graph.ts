/**
 * THE SEMANTIC PMI OF A STEP FILE AS A GRAPH (docs/engineering.md § PMI in STEP): what a round trip must keep.
 *
 * Each PMI entity is decoded by the attribute names AP242 gives it (ISO 10303-242 MIM; the CAx-IF recommended practices
 * for semantic PMI), so a simple instance and the complex instance of the same types read the same:
 * `PERPENDICULARITY_TOLERANCE('',$,#9,#7,(#5))` and `(GEOMETRIC_TOLERANCE('',$,#9,#7) GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#5)) PERPENDICULARITY_TOLERANCE())`
 * are one node. A node is its type names and its attributes, each reference replaced by the node it names, down to the
 * geometry: a face, an edge or a vertex is its key (its surface kind and the box of its boundary, in millimetres, in
 * the root's frame), never its instance number. What refers to a node and belongs to it is part of it: the faces a
 * shape aspect names (GEOMETRIC_ITEM_SPECIFIC_USAGE, ITEM_IDENTIFIED_REPRESENTATION_USAGE), the shape aspects a composite
 * is made of and the datum a datum feature makes (SHAPE_ASPECT_RELATIONSHIP), a shape aspect's properties (a surface
 * texture, a note, a datum target's shape), a tolerance's zone and its relationships, a dimension's representation and
 * its plus-minus tolerance.
 *
 * The graph is the sorted list of the root nodes: every geometric tolerance, dimension, datum feature, datum target and
 * shape aspect with a property. Two files carry the same semantic PMI when their graphs are equal.
 *
 * Not in the graph, because it is not semantic PMI or because a writer chooses it: names and descriptions of shape
 * aspects, tolerances, representations and item usages (a writer names them; free text), `product_definitional`, which
 * representation a usage names, the select wrapper of a datum reference modifier, POSITIVE_ before a measure's type,
 * GENERAL_PROPERTY_ASSOCIATIONs, presentation (annotation occurrences, draughting callouts, camera models,
 * DRAUGHTING_MODEL_ITEM_ASSOCIATION), validation properties (the CAx-IF geometric and PMI counts: `length of #12`,
 * `pmi validation property`), user-defined attributes, and the supplemental geometry a shape aspect carries as a
 * property (the geometry its usages name is in the graph). A property is in the graph when it is a note (descriptive
 * text), a surface texture or a placed datum target's shape.
 *
 * Pure: no kernel.
 */
import type { Vec3 } from "./kernel/geom";
import { stepModel, type Face, type StepEntity, type StepModel, type StepValue } from "./step-pmi";
import { decode, fileMillimetres, is, isA, isValidationProperty, itemsOf, refList, refOf, str, supplementalShapes, type PmiRecord, type Shape } from "./step-pmi-schema";

/** Attributes that are a writer's free text, and those a writer chooses. */
const FREE = new Set(["name", "description", "product_definitional", "of_shape", "context_of_items"]);
/** Names that state what a thing is: kept. */
const NAMED = ["TOLERANCE_ZONE_FORM", "DIMENSIONAL_SIZE", "DIMENSIONAL_LOCATION", "GEOMETRIC_TOLERANCE_RELATIONSHIP", "REPRESENTATION_ITEM", "TYPE_QUALIFIER", "PROPERTY_DEFINITION"];
const keepsName = (r: PmiRecord) => NAMED.some((t) => is(r, t)) && !is(r, "SHAPE_ASPECT") && !is(r, "GEOMETRIC_TOLERANCE") && !is(r, "COMPOUND_REPRESENTATION_ITEM");
/** A note's text, and a placed datum target's shape (its description: `point`, `line`, `circle` …), state what they are. */
const keepsDescription = (r: PmiRecord) => is(r, "DESCRIPTIVE_REPRESENTATION_ITEM") || is(r, "PLACED_DATUM_TARGET_FEATURE");

const ROOTS = ["GEOMETRIC_TOLERANCE", "DIMENSIONAL_SIZE", "DIMENSIONAL_LOCATION", "DATUM_FEATURE", "DATUM_TARGET"];

export interface PmiGraph {
  /** Each root node, canonical, sorted. */
  nodes: string[];
  /** The entity each node was read from, in the order of `nodes`. */
  roots: number[];
}

/** The semantic PMI of a STEP file as its graph (this file's header). */
export function pmiGraph(step: string, model: StepModel = stepModel(step)): PmiGraph {
  const E = model.entities;
  const rec = new Map<number, PmiRecord>();
  const R = (id: number) => {
    let r = rec.get(id);
    if (!r) {
      const e = E.get(id);
      if (!e) return undefined;
      rec.set(id, (r = decode(e)));
    }
    return r;
  };
  // Who refers to whom, for the relations that belong to the node they point at.
  const into = new Map<number, number[]>();
  // The geometry each shape aspect names, by any usage: one GEOMETRIC_ITEM_SPECIFIC_USAGE per item, or one
  // ITEM_IDENTIFIED_REPRESENTATION_USAGE of a set of them, say the same.
  const usedItems = new Map<number, number[]>();
  const link = (to: number | undefined, from: number) => to !== undefined && into.set(to, [...(into.get(to) ?? []), from]);
  const representationOf = new Map<number, number>();
  for (const e of E.values()) {
    const r = R(e.id)!;
    if (is(r, "PROPERTY_DEFINITION_REPRESENTATION")) {
      const [d, u] = [refOf(r.attrs.definition), refOf(r.attrs.used_representation)];
      if (d !== undefined && u !== undefined) representationOf.set(d, u);
    }
  }
  const pmiProperty = (pd: PmiRecord) => {
    const owner = R(refOf(pd.attrs.definition) ?? -1);
    if (!owner || !is(owner, "SHAPE_ASPECT") || isValidationProperty(str(pd.attrs.name))) return false;
    if (is(owner, "PLACED_DATUM_TARGET_FEATURE")) return !/validation property/.test(str(pd.attrs.name));
    const rep = R(representationOf.get(pd.id) ?? -1);
    if (!rep) return false;
    if (is(rep, "SURFACE_TEXTURE_REPRESENTATION")) return true;
    return refList(rep.attrs.items).some((i) => R(i)?.types.includes("DESCRIPTIVE_REPRESENTATION_ITEM"));
  };
  for (const e of E.values()) {
    const r = R(e.id)!;
    if (is(r, "ITEM_IDENTIFIED_REPRESENTATION_USAGE")) {
      const sa = refOf(r.attrs.definition);
      if (sa !== undefined) usedItems.set(sa, [...(usedItems.get(sa) ?? []), ...itemsOf(r.attrs.identified_item)]);
    } else if (r.types.length === 1 && ["SHAPE_ASPECT_RELATIONSHIP", "SHAPE_ASPECT_DERIVING_RELATIONSHIP"].includes(r.types[0]!)) link(refOf(r.attrs.relating_shape_aspect), e.id);
    // A datum target's feature belongs to the target.
    else if (r.types.length === 1 && r.types[0] === "FEATURE_FOR_DATUM_TARGET_RELATIONSHIP") link(refOf(r.attrs.related_shape_aspect), e.id);
    else if (is(r, "GEOMETRIC_TOLERANCE_RELATIONSHIP")) link(refOf(r.attrs.relating_geometric_tolerance), e.id);
    else if (is(r, "TOLERANCE_ZONE")) for (const t of refList(r.attrs.defining_tolerance)) link(t, e.id);
    else if (is(r, "TOLERANCE_ZONE_DEFINITION")) link(refOf(r.attrs.zone), e.id);
    else if (is(r, "DIMENSIONAL_CHARACTERISTIC_REPRESENTATION")) link(refOf(r.attrs.dimension), e.id);
    else if (is(r, "PLUS_MINUS_TOLERANCE")) link(refOf(r.attrs.toleranced_dimension), e.id);
    else if (is(r, "PROPERTY_DEFINITION") && pmiProperty(r)) link(refOf(r.attrs.definition), e.id);
    else if (is(r, "PROPERTY_DEFINITION_REPRESENTATION")) link(refOf(r.attrs.definition), e.id);
  }
  // Faces, edges and vertices by their key.
  const geometry = geometryKeys(model);
  const mm = fileMillimetres(model);
  const sup = supplementalShapes(E, mm);
  const supplemental = (id: number): string | undefined => {
    const s = sup(id);
    return s ? shapeKey(s) : undefined;
  };

  const canon = (v: StepValue, path: Set<number>, attr = ""): string => {
    if (v === null) return "$";
    if (typeof v === "number") return num(v);
    if (typeof v === "string") return JSON.stringify(v);
    if (Array.isArray(v)) {
      const items = v.map((x) => canon(x, path, attr));
      // Unordered by the schema: a set's members, and the items a usage or a representation names.
      if (["identified_item", "items", "modifiers", "defining_tolerance", "boundaries", "qualifiers", "datum_system"].includes(attr)) items.sort();
      return `[${items.join(",")}]`;
    }
    if ("enum" in v) return `.${v.enum}.`;
    if ("derived" in v) return "*";
    // A select's wrapper says nothing a bare value does not: SIMPLE_DATUM_REFERENCE_MODIFIER(.X.) is .X.
    if ("typed" in v) return v.typed === "SIMPLE_DATUM_REFERENCE_MODIFIER" ? canon(v.value, path, attr) : `${v.typed}(${canon(v.value, path, attr)})`;
    return node(v.ref, path, attr);
  };
  const node = (id: number, path: Set<number>, attr = ""): string => {
    const g = geometry.get(id) ?? supplemental(id);
    if (g) return g;
    const r = R(id);
    if (!r) return `#?`;
    if (path.has(id)) return `^${leaves(r).join("+")}`;
    if (r.types.includes("PRODUCT_DEFINITION_SHAPE")) return "pds";
    if (r.types.some((t) => ["NAMED_UNIT", "DERIVED_UNIT", "SI_UNIT", "CONVERSION_BASED_UNIT"].includes(t) || t.endsWith("_CONTEXT"))) return unitName(r);
    const next = new Set(path).add(id);
    // A measure's name says what it is among a representation's items (`nominal value`, `upper limit`), nowhere else.
    if (is(r, "MEASURE_WITH_UNIT") || r.types.includes("MEASURE_REPRESENTATION_ITEM")) return measure(r, next, attr === "items");
    const parts: string[] = [];
    for (const [k, v] of Object.entries(r.attrs)) {
      if (FREE.has(k) && !(k === "name" && keepsName(r)) && !(k === "description" && keepsDescription(r))) continue;
      if (k === "used_representation" && is(r, "ITEM_IDENTIFIED_REPRESENTATION_USAGE")) continue;
      // An optional text left out ($) says what an empty one says.
      parts.push(`${k}=${canon((k === "description" || k === "name") && v === null ? "" : v, next, k)}`);
    }
    const on = usedItems.get(id);
    if (on) parts.push(`on=[${on.map((i) => node(i, next)).sort().join(",")}]`);
    // A shape aspect's notes and finishes are roots of their own: under another root they would make two items on one
    // feature differ from the same items on two features of the same faces, which state the same.
    const owned = (into.get(id) ?? []).filter((u) => path.size === 0 || !is(R(u)!, "PROPERTY_DEFINITION")).map((u) => node(u, next)).sort();
    return `${leaves(r).join("+")}(${parts.join(";")})${owned.length ? `{${owned.join(",")}}` : ""}`;
  };
  const measure = (r: PmiRecord, path: Set<number>, named: boolean): string => {
    const v = r.attrs.value_component;
    const u = refOf(r.attrs.unit_component);
    const raw = v && typeof v === "object" && "typed" in v ? v.value : v;
    // A positive length is a length (writers choose either for a nominal value).
    const kind = (v && typeof v === "object" && "typed" in v ? v.typed : "").replace(/^POSITIVE_/, "");
    const scale = u === undefined ? undefined : model.unitScale.get(u);
    const angle = u === undefined ? undefined : angleScale(E, u);
    const value = typeof raw === "number" ? (scale !== undefined ? `${num(raw * scale)}mm` : angle !== undefined ? `${num(raw * angle)}rad` : `${num(raw)}${u === undefined ? "" : ` ${node(u, path)}`}`) : canon(raw ?? null, path);
    const name = named && "name" in r.attrs ? str(r.attrs.name) : "";
    const qualifiers = r.attrs.qualifiers === undefined ? "" : `;qualifiers=${canon(r.attrs.qualifiers, path, "qualifiers")}`;
    return `measure(${kind}${name ? ` ${JSON.stringify(name)}` : ""} ${value}${qualifiers})`;
  };

  const roots: { id: number; text: string }[] = [];
  for (const e of E.values()) {
    const r = R(e.id)!;
    const root = ROOTS.some((t) => is(r, t)) || (is(r, "SHAPE_ASPECT") && (into.get(e.id) ?? []).some((u) => is(R(u)!, "PROPERTY_DEFINITION")));
    if (!root) continue;
    roots.push({ id: e.id, text: node(e.id, new Set()) });
  }
  roots.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  return { nodes: roots.map((r) => r.text), roots: roots.map((r) => r.id) };
}

/** The nodes of `a` that are not in `b`, and of `b` not in `a` (as multisets). */
/** An instance's types without the supertypes of others: a complex instance may list them, a simple one implies them. */
const leaves = (r: PmiRecord) => r.types.filter((t) => !r.types.some((u) => u !== t && isA(u, t)));

export function graphDifference(a: PmiGraph, b: PmiGraph): { onlyA: string[]; onlyB: string[] } {
  const count = new Map<string, number>();
  for (const n of a.nodes) count.set(n, (count.get(n) ?? 0) + 1);
  const onlyB: string[] = [];
  for (const n of b.nodes) {
    const c = count.get(n) ?? 0;
    if (c > 0) count.set(n, c - 1);
    else onlyB.push(n);
  }
  const onlyA = [...count].flatMap(([n, c]) => Array<string>(c).fill(n));
  return { onlyA, onlyB };
}

const num = (v: number) => String(Math.round(v * 1e6) / 1e6 + 0);

function unitName(r: PmiRecord): string {
  if (r.types.includes("SI_UNIT")) return `unit(${r.types.filter((t) => t !== "SI_UNIT" && t !== "NAMED_UNIT").join("+")} ${JSON.stringify(Object.values(r.attrs).filter((v) => v && typeof v === "object" && "enum" in v))})`;
  return `unit(${r.types.join("+")})`;
}

/** Radians in one of a plane-angle unit, when `u` is one. */
function angleScale(E: Map<number, StepEntity>, u: number): number | undefined {
  const e = E.get(u);
  if (!e?.parts.some((p) => p.type === "PLANE_ANGLE_UNIT")) return undefined;
  if (e.parts.some((p) => p.type === "SI_UNIT")) return 1;
  const conv = e.parts.find((p) => p.type === "CONVERSION_BASED_UNIT");
  return conv && /deg/i.test(str(conv.args[0])) ? Math.PI / 180 : 1;
}

const dirKey = (v: Vec3) => {
  // A direction's sense does not matter to a line or a circle's plane.
  const i = [0, 1, 2].find((k) => Math.abs(v[k]!) > 1e-9) ?? 0;
  const s = v[i]! < 0 ? -1 : 1;
  return v.map((x) => grid(x * s, 4)).join(" ");
};

export function shapeKey(s: Shape): string {
  switch (s.kind) {
    case "point":
      return `point(${key(s.at)})`;
    case "line":
      return `line(${[key(s.from), key(s.to)].sort().join(" | ")})`;
    case "circle":
      return `circle(${key(s.center)} n ${dirKey(s.normal)} r ${grid(s.radius, 2)}${s.from && s.to ? ` ${[key(s.from), key(s.to)].sort().join(" | ")}` : ""})`;
    case "curves":
      return `curves(${s.of.map(shapeKey).sort().join(",")})`;
    case "axes":
      return `axes(${key(s.origin)} z ${s.axis.map((x) => grid(x, 4)).join(" ")} x ${s.refDirection.map((x) => grid(x, 4)).join(" ")})`;
  }
}

/**
 * A value on a grid of `step`, rounded first to a micrometre: two writers' float noise (an inch converted, 9.524999…
 * against 9.525000…) lands on one key, not on either side of a half.
 */
const grid = (v: number, digits: number) => (Math.round(Math.round(v * 1e6) / 10 ** (6 - digits)) / 10 ** digits + 0).toFixed(digits);
const key = (p: Vec3) => p.map((v) => grid(v, 2)).join(" ");

/** Each face's, edge's and vertex's key, in millimetres in the root's frame (its part's first placement). */
function geometryKeys(model: StepModel): Map<number, string> {
  const out = new Map<number, string>();
  const scale = fileMillimetres(model);
  const E = model.entities;
  for (const part of model.parts) {
    const m = part.placements[0];
    const place = (p: Vec3): Vec3 => {
      const q = m ? ([0, 1, 2].map((r) => m[r * 4]! * p[0] + m[r * 4 + 1]! * p[1] + m[r * 4 + 2]! * p[2] + m[r * 4 + 3]!) as Vec3) : p;
      return q.map((v) => v * scale) as Vec3;
    };
    for (const f of part.faces) out.set(f.id, faceKey(f, place));
  }
  const point = (id: number | undefined): Vec3 | undefined => {
    const v = id === undefined ? undefined : E.get(id);
    const a = v?.parts.find((p) => p.type === "CARTESIAN_POINT")?.args[1];
    return Array.isArray(a) ? (a.map((x) => (typeof x === "number" ? x * scale : 0)) as Vec3) : undefined;
  };
  for (const e of E.values()) {
    const p = e.parts[0]!;
    if (p.type === "VERTEX_POINT") {
      const at = point(refOf(p.args[1]));
      if (at) out.set(e.id, `vertex(${key(at)})`);
    } else if (p.type === "EDGE_CURVE") {
      const ends = [refOf(p.args[1]), refOf(p.args[2])].map((v) => point(refOf(E.get(v ?? -1)?.parts[0]?.args[1])));
      if (ends[0] && ends[1]) out.set(e.id, `edge(${[key(ends[0]), key(ends[1])].sort().join(" | ")})`);
    }
  }
  return out;
}

function faceKey(f: Face, place: (p: Vec3) => Vec3): string {
  const corners: Vec3[] = [];
  for (const x of [f.box.min[0], f.box.max[0]]) for (const y of [f.box.min[1], f.box.max[1]]) for (const z of [f.box.min[2], f.box.max[2]]) corners.push(place([x, y, z]));
  const lo = [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k]!))) as Vec3;
  const hi = [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k]!))) as Vec3;
  return `face(${f.surface.kind} ${key(lo)} .. ${key(hi)})`;
}

