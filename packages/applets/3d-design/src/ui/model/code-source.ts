/**
 * A 3D DOCUMENT WHOSE SOURCE OF TRUTH IS CODE — the edits the 3D editor makes, written back into the `.3d.tsx`,
 * `.3d.py` or `.3d.rs` that declares the document (docs/formats.md § code as the source of truth: a 3D document in code).
 *
 * The file runs in the sandbox and declares the 3D document's graph (the SDK's `threed` module): one node per feature,
 * plane, parameter and slot, each carrying `meta.source`, the element it came from and the span of each attribute; a
 * sketch's points, segments and constraints, and the bodies, are listed by key in `meta.sources`. The editor works on
 * the document (`ThreeDDocument`). `writeBackThreeD` compares the document the file declared with the edited
 * one, entity by entity, by id (a feature, a sketch's point, segment or constraint, a parameter, a plane, a body, an
 * item of a list such as a joint or an annotation, a slot), and says each difference to the general write-back (`@commandagi/document/code/write-back` SourceEdits),
 * which writes it in the file's language as the smallest text edit: a changed field rewrites that attribute's literal
 * (or adds it), a new entity is a new element beside its kind, a removed one loses its lines. Nothing else in the
 * file changes.
 *
 * What it refuses, by name, at the place of the edit — it never rewrites code it would break:
 *   - a feature the SDK would refuse when it reads the file again ("Dish's angle: must be at most 6.283185307179586"):
 *     a new or changed feature is checked against its type's schema (the SDK's own check and sentence) before it is
 *     written, so no edit leaves a file that cannot be opened.
 *   - an attribute whose value is an expression ("Extrude1's distance is computed by `depth * 2` in line 6"): the file
 *     computes it, so a literal would silently replace the computation. Change the expression in the code instead.
 *   - an element that runs more than once (a `.map`): an edit to one of its entities would change the others.
 *   - an entity that is not an element of the file, a change of a segment's kind, a new order of the feature list
 *     (the list's order is the order of the elements).
 *   - of an entity a shared helper made (`meta.helper`, `@commandagi/document/code/helper-calls`): anything but a
 *     number that one literal of the helper's call alone sets, in proportion (`writeHelperNumber` writes that one). A
 *     traced run (`meta.helper.numbers`) finds that literal anywhere in the file, through its own functions and loops.
 *     A drag or a turn of a part a loop makes is written into the numbers that move the whole part, or, as the person
 *     chooses, into a number other parts share or a local offset of the part (`writePartMove`, `turnPart`).
 *     An attribute a Python or Rust element computes is written into the number of the file that sets it, as a
 *     helper's, when the run traced the file's numbers (`meta.numbers`, `writeTracedAttribute`).
 *
 * A part in the SDK's call form (`part("…", () => …)`) declares a graph of its own shape: `./part-calls.ts` writes it.
 *
 * The built-in planes (plane_xy, plane_xz, plane_yz) are not elements: the root's `builtinPlanes` lists the ones the
 * document has when it is not all three. A feature of a type the kernel does not know is `<feature type="…">`
 * (`feature(type=…)`, `feature().type_(…)`).
 *
 * Not written, because they are derived, not authored: a feature's rebuild `error`, a sketch's `solveStatus` and `dof`,
 * the planes a `datumPlane` feature materialises, the order arrays (the order of the child elements), `presentation.order`.
 * The left-hand list's groups and its rollback marker are written (`<part groups rollback>`).
 *
 * An image or a large array is never written into the code: the caller hands `written`, the edited document with
 * each one named as its data file (`./data-files.ts` writeThreeD).
 *
 * PURE: text and documents in, text or a refusal out.
 */

import { canonical, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { isPathRef } from "@commandagi/document/package";
import { codeSource, refuse } from "@commandagi/document/code/source";
import { tagName, type ElementSource, type SourceElement } from "@commandagi/document/code/source-map";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { HelperFeed, HelperSource, LocalNumber } from "@commandagi/document/code/helper-calls";
import type { GraphNumbers } from "@commandagi/document/code/language-numbers";
import { solveNumbers } from "@commandagi/document/code/number-solve";
import { apply3, cross, dot3, motionOf, norm3, quatMatrix, quatTurn, turnCentre, type Motion, type Vec3 } from "@commandagi/document/code/part-motion";
import { CodeRefusal, SourceEdits, writeBack, type CodeFile, type NewElement, type SourceOptions, type WriteBack } from "@commandagi/document/code/write-back";
import { threeDFromGraph } from "@commandagi/3d-core/graph-body";
import { isPartGraph, threeDFromPartGraph } from "@commandagi/3d-core/part-graph";
import { writeBackPartCalls } from "./part-calls";
import { presentationOrder } from "@commandagi/3d-core/feature-graph";
import { basePlanes } from "@commandagi/3d-core/document";
import { normalizeEnvironment } from "@commandagi/3d-core/environment";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { THREED_FEATURES, THREED_LISTS } from "commandagi/src/design/threed";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import { describeIssue, validate } from "commandagi/src/design/schema";
import { sizedHole, tappedHole } from "@commandagi/3d-core/hole-sizes";

export type { WriteBack } from "@commandagi/document/code/write-back";

/** A `.3d.tsx`, `.3d.jsx`, `.3d.py` or `.3d.rs`: a 3D document whose source of truth is code. */
export const CODE_THREED = /\.3d\.(tsx|jsx|py|rs)$/i;

/** The kinds of element a 3D document in code holds, in the order a written file lists them. */
const ROOT_KINDS = ["parameter", "plane", "feature", "body", "fastener", "tactile", "item", "assemble", "library", "product", "unit", "capture", "mate", "joint", "contact", "sheet", "check", "accept", "permitted", "annotation", "view", "slot"] as const;
/**
 * The lists the document holds whose items are elements (`<joint>` of `dynamics.joints`, the annotations), one row per
 * list from the SDK's table: the kind of its items, and whether each item's tag is its `type` (`<note>`, `<datumFeature>`
 * … of `annotations`).
 */
const LIST_KINDS = [
  ...new Map(Object.entries(THREED_LISTS).map(([tag, l]) => [`${l.node}.${l.port}`, { kind: (l.kind ?? tag) as (typeof ROOT_KINDS)[number], typed: !!l.kind, node: l.node, port: l.port }])).values(),
];
/** The list a document holds for one of {@link LIST_KINDS}, or none. */
function listOf(doc: ThreeDDocument, list: { node: string; port: string }): Record<string, unknown>[] {
  const held = (doc as unknown as Record<string, unknown>)[list.node];
  const items = list.port === "value" ? held : (held as Record<string, unknown> | undefined)?.[list.port];
  return Array.isArray(items) ? (items as Record<string, unknown>[]) : [];
}
const SKETCH_KINDS = ["point", "segment", "constraint", "projection", "equation", "text"] as const;
type Kind = (typeof ROOT_KINDS)[number] | (typeof SKETCH_KINDS)[number] | "root";

/** Fields of a feature that are derived (a rebuild's error) or are its tag. */
const FEATURE_SKIP = new Set(["type", "error"]);
/** Fields of a sketch that are its child elements or derived (the solver's last result). */
const SKETCH_OWN = new Set(["points", "segments", "constraints", "projections", "equations", "texts", "pointOrder", "segmentOrder", "constraintOrder", "projectionOrder", "equationOrder", "textOrder", "solveStatus", "dof"]);
/** Document fields that are not slots: the graph, its view (`meta`), or an element of their own. */
const NOT_SLOTS = new Set(["id", "name", "units", "planes", "features", "parameters", "presentation", "isAssembly", "bodyMeta", "semanticVisibility", "annotations"]);

/** One element the document means: its tag and the attributes it has, keyed by what it is. */
interface Entity {
  key: string;
  kind: Kind;
  tag: string;
  /** The sketch a point, segment, constraint or projection belongs to. */
  owner?: string;
  attrs: Record<string, unknown>;
  label: string;
}

const BUILTIN = Object.keys(basePlanes());
const defaultPlane = (id: string, plane: unknown) => BUILTIN.includes(id) && canonical(plane) === canonical(basePlanes()[id]);
/** A feature type the SDK reads as its own tag (`commandagi/design` THREED_FEATURES); any other is `<feature type>`. */
export const OWN_TAGS: ReadonlySet<string> = new Set(THREED_FEATURES);

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** What a document means, element by element (`feature:extrude1`, `point:sketch1/p1`, `parameter:depth`, …). */
export function entities(doc: ThreeDDocument): Map<string, Entity> {
  const out = new Map<string, Entity>();
  const add = (e: Entity) => out.set(e.key, e);
  const root: Record<string, unknown> = { name: doc.name };
  if (doc.semanticVisibility !== undefined) root.semanticVisibility = doc.semanticVisibility;
  // The left-hand list's groups and rollback marker are the root's (`<part groups rollback>`), naming features that are.
  const groups = (doc.presentation?.groups ?? [])
    .map((g) => ({ id: g.id, name: g.name, members: g.members.filter((m) => doc.features[m]), ...(g.collapsed ? { collapsed: true } : {}) }))
    .filter((g) => g.members.length);
  if (groups.length) root.groups = groups;
  const rollback = doc.presentation?.rollback;
  if (rollback && doc.features[rollback]) root.rollback = rollback;
  const builtins = BUILTIN.filter((id) => doc.planes?.[id]);
  if (builtins.length < BUILTIN.length) root.builtinPlanes = builtins;
  add({ key: "root", kind: "root", tag: doc.isAssembly ? "assembly" : "part", attrs: root, label: "the document" });
  for (const [name, p] of Object.entries(doc.parameters ?? {})) {
    const { name: _n, bindings, ...rest } = p as unknown as Record<string, unknown>;
    add({ key: `parameter:${name}`, kind: "parameter", tag: "parameter", attrs: defined({ name, ...rest, bindings: Array.isArray(bindings) && bindings.length ? bindings : undefined }), label: `parameter ${name}` });
  }
  for (const [id, plane] of Object.entries(doc.planes ?? {})) {
    // A plane under a `datumPlane` feature's id is that feature's materialisation (graph-body.ts): never written.
    if (doc.features[id]?.type === "datumPlane") continue;
    // A built-in plane as every document has it is no element (the root's `builtinPlanes` says which there are).
    if (defaultPlane(id, plane)) continue;
    add({ key: `plane:${id}`, kind: "plane", tag: "plane", attrs: defined({ ...(plane as unknown as Record<string, unknown>) }), label: `plane ${plane.name ?? id}` });
  }
  for (const [id, f] of Object.entries(doc.features)) {
    const attrs: Record<string, unknown> = {};
    // A hole that names a standard size is written with that size's numbers: the file never disagrees with itself.
    const sized = f.type === "hole" && f.size ? sizedHoleOrAsIs(f) : f;
    // A tapped hole is written with its thread's tap drill as its diameter, as the rebuild drills it.
    const said = sized.type === "hole" && sized.style === "tapped" && sized.thread ? tappedHoleOrAsIs(sized) : sized;
    for (const [k, v] of Object.entries(said as unknown as Record<string, unknown>)) {
      if (FEATURE_SKIP.has(k) || v === undefined) continue;
      if (k === "suppressed" && v === false) continue;
      if (f.type === "sketch" && k === "sketch") continue;
      attrs[k] = v;
    }
    const own = OWN_TAGS.has(f.type);
    add({ key: `feature:${id}`, kind: "feature", tag: own ? f.type : "feature", attrs: own ? attrs : { type: f.type, ...attrs }, label: f.name || id });
    if (f.type !== "sketch") continue;
    const sketch = (f as Extract<Feature, { type: "sketch" }>).sketch as unknown as Record<string, Record<string, Record<string, unknown>> | undefined>;
    for (const k of Object.keys(sketch)) if (!SKETCH_OWN.has(k)) attrs[`sketch.${k}`] = (sketch as Record<string, unknown>)[k];
    // What the model or a record makes (a projection's output, an equation curve's spline, a text's outlines; their
    // `from` names the maker) is made again from the maker on every rebuild: the file holds the maker only.
    const entry = (kind: Kind, group: string, tagOf: (e: Record<string, unknown>) => string, drop: string[] = []) => {
      for (const [eid, e] of Object.entries(sketch[group] ?? {})) {
        if ((kind === "point" || kind === "segment") && e.from != null) continue;
        const a = defined(Object.fromEntries(Object.entries(e).filter(([k]) => !drop.includes(k))));
        add({ key: `${kind}:${id}/${eid}`, kind, tag: tagOf(e), owner: id, attrs: a, label: `${f.name || id}'s ${kind} ${eid}` });
      }
    };
    entry("point", "points", () => "point");
    entry("segment", "segments", (e) => String(e.type), ["type"]);
    entry("constraint", "constraints", () => "constraint");
    entry("projection", "projections", () => "projection");
    entry("equation", "equations", () => "equation");
    entry("text", "texts", () => "text");
  }
  for (const [id, meta] of Object.entries(doc.bodyMeta ?? {}))
    add({ key: `body:${id}`, kind: "body", tag: "body", attrs: defined({ id, ...(meta as unknown as Record<string, unknown>) }), label: `body ${id}` });
  for (const list of LIST_KINDS)
    for (const item of listOf(doc, list)) {
      const { kind } = list;
      if (!list.typed) {
        add({ key: `${kind}:${item.id}`, kind, tag: kind, attrs: defined({ ...item }), label: `${kind} ${item.id}` });
        continue;
      }
      // An annotation's tag is its type (`<linearDimension>`): its attributes are its other fields.
      const { type, ...rest } = item;
      add({ key: `${kind}:${item.id}`, kind, tag: String(type), attrs: defined({ id: item.id, ...rest }), label: `${kind} ${item.id}` });
    }
  for (const [field, value] of Object.entries(doc as unknown as Record<string, unknown>)) {
    if (NOT_SLOTS.has(field) || value === undefined) continue;
    // The editor gives every document the default environment: that is the absence of one.
    if (field === "environment" && canonical(normalizeEnvironment(value as never)) === canonical(normalizeEnvironment(undefined))) continue;
    // A list that has its own elements (`<mate>`, `<joint>`, `<sheet>`) is not in its field's slot. A field that
    // holds nothing else writes no slot.
    const lists = LIST_KINDS.filter((l) => l.node === field);
    if (lists.some((l) => l.port === "value")) continue;
    let said = value;
    if (lists.length && value && typeof value === "object" && !Array.isArray(value)) {
      const rest = { ...(value as Record<string, unknown>) };
      for (const l of lists) delete rest[l.port];
      if (!Object.keys(rest).length) continue;
      said = rest;
    }
    add({ key: `slot:${field}`, kind: "slot", tag: "slot", attrs: { name: field, value: said }, label: `the document's ${field}` });
  }
  return out;
}

/** A tapped hole with its thread's tap drill; as it is when its thread is not in the tables (the rebuild says so). */
function tappedHoleOrAsIs<T extends { style?: string; thread?: string; diameter?: number }>(hole: T): T {
  try {
    return tappedHole(hole);
  } catch {
    return hole;
  }
}

/** A hole with its size's numbers; as it is when its size names nothing (the rebuild says so on the feature). */
function sizedHoleOrAsIs<T extends { size?: string }>(hole: T): T {
  try {
    return sizedHole(hole);
  } catch {
    return hole;
  }
}

/** Fields the code does not write (derived), which the SDK's check therefore never sees. */
const DERIVED_SKETCH = ["solveStatus", "dof"];

/**
 * Why the SDK would refuse feature `id` of `doc` when it reads it from the file, or null: the feature as its element
 * says it, checked against its type's schema with the SDK's own check (`declareThreeD` checkFeature).
 */
export function featureRefusal(doc: ThreeDDocument, id: string): string | null {
  const f = doc.features[id];
  const def = f && THREED_SCHEMA.roots[f.type];
  if (!f || !def) return null;
  const { error: _e, ...said } = JSON.parse(JSON.stringify(f)) as Record<string, unknown>;
  if (f.type === "sketch" && said.sketch && typeof said.sketch === "object") for (const k of DERIVED_SKETCH) delete (said.sketch as Record<string, unknown>)[k];
  const issues = validate({ $ref: `#/$defs/${def}` }, said, THREED_SCHEMA.$defs);
  return issues.length ? issues.map(describeIssue).join("; ") : null;
}

/** What a document means, as one comparable value (the round trip's invariant: a written file declares the edit). */
export function threeDMeaning(doc: ThreeDDocument): string {
  // A field set to `undefined` is no field: the code writes nothing for it (JSON drops it the same way).
  return canonical([...entities(doc).values()].map((e) => [e.key, e.tag, canonical(JSON.parse(JSON.stringify(e.attrs)))]).sort((a, b) => a[0]!.localeCompare(b[0]!)));
}

/** The graph a file's run declared, without where each node was written. */
export function bodyOfGraph(graph: OpGraph): OpGraph {
  const { meta: _m, ...shape } = graph;
  const nodes = Object.fromEntries(Object.entries(graph.nodes).map(([id, n]) => [id, stripMeta(n)]));
  const meta = Object.fromEntries(Object.entries(graph.meta ?? {}).filter(([k]) => k !== "source" && k !== "sources" && k !== "sourceMap" && k !== "numbers"));
  return { ...shape, nodes, ...(Object.keys(meta).length ? { meta } : {}) };
}

/** The document a file's run declared (a data file it names stays a `{ $file }` reference). */
export function documentOfGraph(graph: OpGraph): ThreeDDocument {
  const body = bodyOfGraph(graph);
  return isPartGraph(body) ? threeDFromPartGraph(body) : threeDFromGraph(body);
}

/** Whether a value names a data file somewhere in it (`{ $file }`: a mesh's numbers, an image). */
export function namesFile(v: unknown, depth = 0): string | null {
  if (!v || typeof v !== "object" || depth > 12) return null;
  if (isPathRef(v)) return v.$file;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const f = namesFile(x, depth + 1);
    if (f) return f;
  }
  return null;
}
const stripMeta = (n: GraphNode): GraphNode => {
  const { meta: _m, ...rest } = n;
  return rest as GraphNode;
};

/** The document an empty file declares: its name and the built-in planes (its first edit writes the file). */
export function emptyThreeD(name: string): ThreeDDocument {
  return { id: `3d-${name.replace(/[^A-Za-z0-9_.-]+/g, "_").toLowerCase()}`, name, units: "mm", planes: basePlanes(), features: {}, parameters: {}, bodyMeta: {} };
}

/** Where each entity was written: its element's source, from the graph the file's run declared. */
export function entitySources(graph: OpGraph): Map<string, ElementSource> {
  const out = new Map<string, ElementSource>();
  for (const node of Object.values(graph.nodes)) {
    const own = node.meta?.source as ElementSource | undefined;
    const many = (node.meta?.sources ?? {}) as Record<string, ElementSource>;
    const kind = node.type === "input" ? "parameter" : node.type === "plane" ? "plane" : node.type.startsWith("3d.") ? "slot" : "feature";
    if (node.type === "3d.bodyMeta") {
      for (const [id, src] of Object.entries(many)) out.set(`body:${id}`, src);
      continue;
    }
    if (own) out.set(`${kind}:${node.id}`, own);
    // A document field's node lists the elements of its own kind by their key (`joint:<id>`, `mate:<id>`).
    if (kind === "slot") {
      for (const [k, src] of Object.entries(many)) out.set(k, src);
      continue;
    }
    for (const [k, src] of Object.entries(many)) {
      const [entity, eid] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
      out.set(`${entity}:${node.id}/${eid}`, src);
    }
  }
  return out;
}

/** What made each entity a shared helper made (`@commandagi/document/code/helper-calls`), keyed as `entitySources`. */
export function entityHelpers(graph: OpGraph): Map<string, HelperSource> {
  const out = new Map<string, HelperSource>();
  for (const node of Object.values(graph.nodes)) {
    const own = node.meta?.helper as HelperSource | undefined;
    const many = (node.meta?.helperSources ?? {}) as Record<string, HelperSource>;
    const kind = node.type === "input" ? "parameter" : node.type === "plane" ? "plane" : node.type.startsWith("3d.") ? "slot" : "feature";
    if (node.type === "3d.bodyMeta") {
      for (const [id, src] of Object.entries(many)) out.set(`body:${id}`, src);
      continue;
    }
    if (own) out.set(`${kind}:${node.id}`, own);
    for (const [k, src] of Object.entries(many)) {
      const [entity, eid] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
      out.set(kind === "slot" ? k : `${entity}:${node.id}/${eid}`, src);
    }
  }
  return out;
}

const isVector = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= 4 && v.every((x) => typeof x === "number");
/** A value of a prop as a refusal names it: the centre's x (`center.0`), a revolve's axis point a's x (`axis.a.0`). */
const keyName = (key: string) => key.replace(/\.([0-2])$/, (_, j: string) => ` ${"xyz"[Number(j)]}`).replace(/\./g, " ");

/** The call that made an entity, for a refusal: `C.features` of ./csg.tsx in line 552. */
const madeBy = (h: HelperSource) => ({ callee: h.callee, module: h.module, line: h.line });

/** The fields of a feature or a plane that are points of the part: a move of the part moves them by as much. */
const POSITIONS = ["center", "origin", "axis.a", "axis.b"];

/** A changed number of an entity a helper made: its key in the trace (`radius`, `center.0`), its words, from → to. */
interface NumberEdit {
  key: string;
  name: string;
  from: number;
  to: number;
}

/** What a helper's numbers are written with: the edits, the parts a number's elements are, the person's choice. */
interface HelperContext {
  e: SourceEdits;
  parts: (ids: string[]) => string[];
  /** The person chose to change every part a shared number sets (`WriteChoice` "changeAll"). */
  changeAll: boolean;
  /** The person chose to move only the dragged part, by a local offset (`WriteChoice` offset). */
  offset: boolean;
  /** The shared numbers written so far, by their start: each part it sets asks for it (an undo of a change of all). */
  shared: Map<number, number>;
}

const written = (value: number, change: number) => Number((value + change).toPrecision(12));

/**
 * Write a number of an entity a helper made into the literal of the helper's call that sets it (the run traced which
 * literal moves it, and at what rate), or refuse by name: what computes it, the helper that makes it, a call that runs
 * more than once, a literal that sets other values too (offered to change all of them).
 */
function writeHelperNumber(c: HelperContext, h: HelperSource, what: string, edit: NumberEdit, at?: string): void {
  const { key, name, from, to } = edit;
  const feeds = h.feeds[key] ?? [];
  const literals = feeds.filter((f): f is Extract<HelperFeed, { literal: true }> => f.literal);
  const usable = literals.find((f) => f.alone && f.rate);
  // The file's own numbers were traced (`meta.helper.numbers`): a number that sets this value and others is named with
  // the parts it sets, however often the call ran; numbers that set it together are named.
  const own = literals.find((f) => f.own);
  if (own && !own.alone) {
    if (c.changeAll && own.rate) {
      const value = written(own.value, (to - from) / own.rate);
      if (c.shared.get(own.start) === value) return;
      c.shared.set(own.start, value);
      return c.e.replaceLiteral(own, what, value, at);
    }
    const parts = c.parts(own.moves ?? []);
    throw refuse("numberShared", { what, name, value: own.value, line: own.line, count: own.touches, parts: parts.join(", ") }, at, own.rate ? { kind: "changeAll", parts } : undefined);
  }
  const together = feeds.find((f): f is Extract<HelperFeed, { together: unknown[] }> => !f.literal && !!f.together);
  if (together && !own) throw refuse("numbersTogether", { what, name, count: together.count, numbers: together.together.map((n) => `the ${n.value} in line ${n.line}`).join(", ") }, at);
  if (literals.length && !own && h.evaluations > 1) throw refuse("loop", { what, tag: `call of ${h.callee}`, line: h.line, times: h.evaluations }, at);
  if (usable) return c.e.replaceLiteral(usable, what, written(usable.value, (to - from) / usable.rate!), at);
  const alone = literals.find((f) => f.alone);
  if (alone) throw refuse("helperNotProportional", { what, name, value: alone.value, line: alone.line }, at);
  if (literals.length) throw refuse("helperShared", { what, name, value: literals[0]!.value, line: literals[0]!.line, count: literals[0]!.touches }, at);
  const computed = feeds.find((f): f is Extract<HelperFeed, { expr: string }> => !f.literal && !f.together);
  if (computed) throw refuse("helperComputed", { what, name, ...madeBy(h), expr: computed.expr }, at);
  if (h.computed.length) throw refuse("helperComputed", { what, name, ...madeBy(h), expr: h.computed.join(", ") }, at);
  throw refuse("helperInside", { what, name, ...madeBy(h) }, at);
}

/** A traced number the editor may change for an edit of the elements `markers`: one that moves only them. */
const solvable = (n: LocalNumber, markers: ReadonlySet<number>) => n.made.every((m) => markers.has(m));

/** Write each literal's change the solve found (a change of 0 leaves it). */
function writeSolved(c: HelperContext, columns: readonly LocalNumber[], changes: readonly number[], what: string, at?: string): void {
  columns.forEach((n, k) => {
    if (changes[k]) c.e.replaceLiteral(n, what, written(n.value, changes[k]!), at);
  });
}

/**
 * Write the changed numbers of one entity a helper made. A value one number alone sets is written into it. Else the
 * numbers that move only this element solve the edit together (`number-solve.ts`): the edited values move, its other
 * values stay (a box's height changes and its centre stays). Else each value is refused by what sets it.
 */
function writeHelperNumbers(c: HelperContext, h: HelperSource, what: string, edits: readonly NumberEdit[], at?: string): void {
  const alone = (x: NumberEdit) => (h.feeds[x.key] ?? []).some((f) => f.literal && f.alone && f.rate);
  if (!edits.every(alone) && h.marker !== undefined && h.local) {
    const columns = h.local.filter((n) => solvable(n, new Set([h.marker!])));
    const solved = solveNumbers(columns, Object.fromEntries(edits.map((x) => [x.key, x.to - x.from])));
    if (solved.kind === "solved") return writeSolved(c, columns, solved.changes, what, at);
    // A number other elements share that alone sets the one edited value is offered to change every part it sets.
    const shared = edits.length === 1 && (h.feeds[edits[0]!.key] ?? []).some((f) => f.literal && f.own && !f.alone && (f.moves?.length ?? 0) > 1);
    if (solved.kind === "unkept" && !shared) throw refuse("numbersKept", { what, name: edits.map((x) => x.name).join(", "), kept: solved.rows.map(keyName).join(", ") }, at);
  }
  for (const x of edits) writeHelperNumber(c, h, what, x, at);
}

/**
 * The node of a Python or Rust file's graph an entity is, and the path of its attribute `k` in that node's inputs
 * (`./language-numbers.ts` graphSnapshot): a feature's field, a sketch entity's field, a parameter's value.
 */
function nodePath(en: Entity, k: string): [string, string] | null {
  const id = en.key.slice(en.key.indexOf(":") + 1);
  if (en.kind === "feature") return [id, k];
  if (en.kind === "parameter") return [id, k];
  const group = { point: "points", segment: "segments", constraint: "constraints", projection: "projections" }[en.kind as string];
  if (group && en.owner) return [en.owner, `sketch.${group}.${id.slice(en.owner.length + 1)}.${k}`];
  return null;
}

/**
 * Write an attribute a Python or Rust element computes from the file's own numbers into the number that sets it, as a
 * helper's number is written (`writeHelperNumbers`): the graph's trace (`meta.numbers`, `./language-numbers.ts`) says
 * which number moves it, alone or with others. False when the attribute is a literal, or the trace has nothing for it
 * (the engine then refuses it as the expression it is).
 */
function writeTracedAttribute(c: HelperContext, graph: OpGraph, en: Entity, k: string, from: unknown, to: unknown, src: ElementSource | undefined, at?: string): boolean {
  const traced = graph.meta?.numbers as GraphNumbers | undefined;
  const attr = src?.props[k] ?? src?.props[k.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`)];
  if (!traced || !src || !attr || attr.literal) return false;
  const place = nodePath(en, k);
  const marker = place ? traced.nodes.indexOf(place[0]) : -1;
  if (!place || marker < 0) return false;
  const edits: NumberEdit[] = [];
  if (typeof from === "number" && typeof to === "number") edits.push({ key: place[1], name: k, from, to });
  else if (isVector(from) && isVector(to) && from.length === to.length)
    from.forEach((x, j) => x !== to[j] && edits.push({ key: `${place[1]}.${j}`, name: keyName(`${k}.${j}`), from: x, to: to[j]! }));
  if (!edits.length) return false;
  const { numbers, nodes, record } = traced;
  const feeds: Record<string, HelperFeed[]> = {};
  for (const x of edits) {
    const set = record.sets[marker]?.[x.key];
    if (!set) continue;
    if ("one" in set) {
      const n = numbers[set.one], moved = record.moves[set.one];
      if (n && moved) feeds[x.key] = [{ literal: true, own: true, start: n.start, end: n.end, line: n.line, value: n.value, rate: set.rate, alone: moved.touches === 1, touches: moved.touches, moves: moved.made.slice(0, 24).map((m) => nodes[m]!) }];
    } else {
      const together = set.together.flatMap((i) => (numbers[i] ? [{ value: numbers[i]!.value, line: numbers[i]!.line }] : []));
      if (together.length) feeds[x.key] = [{ literal: false, together, count: set.count, line: together[0]!.line }];
    }
  }
  // A node holds several entities (a sketch, its points): a number that alone sets the value but also others of the
  // node is offered to change all of them, not solved against them.
  const one = Object.values(feeds).some((f) => f[0]?.literal);
  const local: LocalNumber[] = one ? [] : Object.entries(record.rates?.[marker] ?? {}).flatMap(([i, rates]) => {
    const n = numbers[Number(i)], moved = record.moves[Number(i)];
    return n && moved ? [{ start: n.start, end: n.end, line: n.line, value: n.value, made: moved.made, rates }] : [];
  });
  if (!Object.keys(feeds).length && !local.length) return false;
  const h: HelperSource = { callee: src.tag, module: "", line: attr.line, start: src.start, end: src.end, evaluations: src.evaluations, computed: [attr.expr ?? ""], numbers: true, marker, feeds, ...(local.length ? { local } : {}) };
  writeHelperNumbers(c, h, en.label, edits, at);
  return true;
}

/** A drag of a body whose element writes no transform: its move, and its turn about `pivot` when it turned (no scale). */
interface PartEdit {
  /** Where the pivot goes, less where it was: the whole move when the part did not turn. */
  by: Vec3;
  turn?: { R: number[][]; axis: Vec3; angle: number; pivot: Vec3; position: Vec3 };
}

/** The drag `b` → `a` of a body, when only its transform changed and it did not scale; else null. */
function partEdit(b: Entity, a: Entity): PartEdit | null {
  const keys = [...new Set([...Object.keys(b.attrs), ...Object.keys(a.attrs)])].filter((k) => canonical(b.attrs[k] ?? null) !== canonical(a.attrs[k] ?? null));
  const t = a.attrs.transform as { position?: number[]; quaternion?: number[]; scale?: number; pivot?: number[] } | undefined;
  if (keys.length !== 1 || keys[0] !== "transform" || b.attrs.transform !== undefined || !t?.position || !t.pivot) return null;
  if (Math.abs((t.scale ?? 1) - 1) > 1e-9) return null;
  const position = t.position.slice(0, 3) as Vec3, pivot = t.pivot.slice(0, 3) as Vec3;
  const by = [0, 1, 2].map((k) => position[k]! - pivot[k]!) as Vec3;
  const turn = quatTurn(t.quaternion ?? [0, 0, 0, 1]);
  if (!turn || Math.abs(turn.angle) <= 1e-9) return { by };
  return { by, turn: { R: quatMatrix(t.quaternion!), axis: turn.axis, angle: turn.angle, pivot, position } };
}

/** A traced number that moves a part: its literal, its rates on each element of the part, and how it moves the part. */
interface PartNumber {
  n: LocalNumber;
  rates: Map<string, Record<string, number>>;
  /** It moves only the part's elements. */
  own: boolean;
  /** How many elements it moves. */
  count: number;
  motion: Motion | null;
}

/** A number the file names: an object's value (`upperArm: 147`) or a declared name's (`const W = 60`), not an operand. */
const named = (text: string, n: LocalNumber) => /(^|[{,(\s])[A-Za-z_$][\w$]*\s*[:=]\s*-?$/.test(text.slice(text.lastIndexOf("\n", n.start - 1) + 1, n.start)) && /^\s*[,;}\n]/.test(text.slice(n.end, n.end + 2) || "\n");

/**
 * The numbers that move a part (its elements `members`, keyed as `entityHelpers`), each fitted to a rigid motion. The
 * first is what the editor writes: a number the file names (a table's length, a declared size) before an operand, then
 * the most specific (it moves the fewest elements), then as the file writes them.
 */
function partNumbers(text: string, members: readonly [string, HelperSource][], markers: ReadonlySet<number>, was: Map<string, Entity>): PartNumber[] {
  const byStart = new Map<number, PartNumber>();
  for (const [key, h] of members)
    for (const n of [...(h.local ?? []), ...(h.far ?? [])]) {
      const p = byStart.get(n.start) ?? byStart.set(n.start, { n, rates: new Map(), own: n.made.length > 0 && solvable(n, markers), count: n.count ?? n.made.length, motion: null }).get(n.start)!;
      p.rates.set(key, n.rates);
    }
  for (const p of byStart.values()) {
    const m = motionOf(members.map(([key]) => ({ props: (was.get(key)?.attrs ?? {}) as Record<string, unknown>, rates: p.rates.get(key) ?? {} })), !!p.n.curved);
    // A turn is an angle's: a number whose two ways differ (a sine). A straight number that fits a turn moves a round
    // part along a line the fit cannot tell from a turn about its own axis. A move is a straight number's: one whose
    // two ways differ (a divisor, `(x0 + x1) / 2`'s 2; a length under a root) moves the part otherwise further away.
    p.motion = m && (norm3(m.w) ? p.n.curved : !p.n.curved) ? m : null;
  }
  const name = new Map([...byStart.values()].map((p) => [p, named(text, p.n) ? 0 : 1]));
  return [...byStart.values()].sort((a, b) => name.get(a)! - name.get(b)! || a.count - b.count || a.n.start - b.n.start);
}

/**
 * Of `candidates` (numbers that move the part rigidly, `rate` their move per unit), the changes that move it by `by`:
 * one number when one moves it that way (the first, the most specific), else one of each direction solved together.
 * Null: none does.
 */
function solveMove(candidates: readonly { n: LocalNumber; rate: Vec3 }[], by: Vec3): { n: LocalNumber; change: number }[] | null {
  if (!norm3(by)) return [];
  for (const c of candidates) {
    const r = norm3(c.rate);
    if (r && norm3(cross(c.rate, by)) <= 1e-9 * r * norm3(by)) return [{ n: c.n, change: dot3(by, c.rate) / (r * r) }];
  }
  const kept: { n: LocalNumber; rate: Vec3 }[] = [];
  for (const c of candidates) if (norm3(c.rate) && !kept.some((k) => norm3(cross(k.rate, c.rate)) <= 1e-9 * norm3(k.rate) * norm3(c.rate))) kept.push(c);
  const solved = solveNumbers(kept.map((k) => ({ rates: { x: k.rate[0], y: k.rate[1], z: k.rate[2] } })), { x: by[0], y: by[1], z: by[2] });
  return solved.kind === "solved" ? kept.flatMap((k, i) => (solved.changes[i] ? [{ n: k.n, change: solved.changes[i]! }] : [])) : null;
}

/**
 * An angle's rate (radians per unit) as the file writes angles: a degree, or a radian, each way. Null: neither (a
 * number that scales an angle, as the 180 of `deg * Math.PI / 180` does, is not one).
 */
function angleRate(rate: number): number | null {
  for (const unit of [Math.PI / 180, 1]) if (Math.abs(Math.abs(rate) - unit) <= 2e-3 * unit) return Math.sign(rate) * unit;
  return null;
}

/** The parts a number moves (any of `starts`), by name. */
function partsMoving(helpers: Map<string, HelperSource>, starts: ReadonlySet<number>, parts: (ids: string[]) => string[]): string[] {
  const ids = [...helpers].filter(([, h]) => [...(h.local ?? []), ...(h.far ?? [])].some((n) => starts.has(n.start))).flatMap(([k]) => (k.startsWith("feature:") ? [k.slice("feature:".length)] : []));
  return parts(ids);
}

/**
 * Write a drag of a part a loop's `<body>` makes (the elements one run of a helper's call made) into the file's numbers.
 * A move: the numbers that place only its elements, solved so every point moves by the move and every other value stays;
 * else a number that moves the whole part and other parts too, when the person chose to change all of them, or a local
 * offset for this part only (`writeOffset`), when they chose that. A turn: `turnPart`. False when nothing of the file
 * moves it so; a choice is refused with what the editor may offer.
 */
function writePartMove(c: HelperContext, helpers: Map<string, HelperSource>, was: Map<string, Entity>, body: string, edit: PartEdit, what: string): boolean {
  const own = helpers.get(`feature:${body}`);
  if (!own?.group) return false;
  const members = [...helpers].filter(([, h]) => h.group === own.group && h.marker !== undefined);
  const markers = new Set(members.map(([, h]) => h.marker!));
  if (edit.turn) return turnPart(c, helpers, members, markers, was, body, edit, what);
  // Each number that moves only this part's elements: its rate on each value of each, by `<entity> <value>`.
  const columns = new Map<number, { n: LocalNumber; rates: Record<string, number> }>();
  for (const [key, h] of members)
    for (const n of h.local ?? []) {
      if (!solvable(n, markers)) continue;
      const col = columns.get(n.start) ?? columns.set(n.start, { n, rates: {} }).get(n.start)!;
      for (const [prop, r] of Object.entries(n.rates)) col.rates[`${key} ${prop}`] = r;
    }
  const targets: Record<string, number> = {};
  for (const [key] of members) {
    const en = was.get(key);
    for (const path of POSITIONS) {
      const v = path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), en?.attrs);
      if (isVector(v) && v.length === 3) edit.by.forEach((d, j) => (targets[`${key} ${path}.${j}`] = d));
    }
  }
  const list = [...columns.values()];
  const solved = solveNumbers(list, targets);
  if (solved.kind === "solved") {
    writeSolved(c, list.map((x) => x.n), solved.changes, what);
    return true;
  }
  // Numbers that move the whole part as one: its own first, then those other parts share.
  const numbers = partNumbers(c.e.source, members, markers, was).filter((p) => p.motion && !norm3(p.motion.w));
  const moves = (of: PartNumber[]) => solveMove(of.map((p) => ({ n: p.n, rate: p.motion!.v })), edit.by);
  const mine = moves(numbers.filter((p) => p.own));
  if (mine) {
    for (const { n, change } of mine) c.e.replaceLiteral(n, what, written(n.value, change));
    return true;
  }
  const shared = moves(numbers);
  const offset = offsetAt(c, own, body);
  if (shared && c.changeAll) {
    for (const { n, change } of shared) c.e.replaceLiteral(n, what, written(n.value, change));
    return true;
  }
  if (offset && c.offset) {
    writeOffset(c, offset, body, edit.by);
    return true;
  }
  if (shared) {
    const parts = partsMoving(helpers, new Set(shared.map((x) => x.n.start)), c.parts);
    const first = shared[0]!.n;
    throw refuse("partShared", { what, value: first.value, line: first.line, count: parts.length, parts: parts.join(", ") }, body, { kind: "changeAll", parts, ...(offset ? { offset: true } : {}) });
  }
  if (offset) throw refuse("partComputed", { what, callee: own.callee, line: own.line }, body, { kind: "offset", parts: [] });
  return false;
}

/**
 * Write a turn of a part into the angle of the file that turns it: a number whose two ways differ (a sine) and that
 * turns every element of the part about one axis parallel to the turn's, the most specific first. Its change is the
 * turn's angle in its unit (degrees as the file writes them). The number turns the part about the axis the file turns
 * it about; the rest of the drag (where the pivot goes) is a move, written into the numbers that move only the part,
 * each at its rate along the turned frame when it acts inside the turn (`number-probe.ts` turnPairs).
 */
function turnPart(c: HelperContext, helpers: Map<string, HelperSource>, members: readonly [string, HelperSource][], markers: ReadonlySet<number>, was: Map<string, Entity>, body: string, edit: PartEdit, what: string): boolean {
  const t = edit.turn!;
  const numbers = partNumbers(c.e.source, members, markers, was);
  // The part's own angle before one other parts share (a phase every blade adds): the joint solve of an angle two
  // numbers set together writes the one that turns only this part.
  const turn = numbers
    .flatMap((p) => {
      const w = p.motion?.w;
      if (!w || !norm3(w) || norm3(cross(w, t.axis)) > 2e-3 * norm3(w)) return [];
      const rate = angleRate(dot3(w, t.axis));
      return rate ? [{ p, rate }] : [];
    })
    .sort((a, b) => Number(b.p.own) - Number(a.p.own))
    .at(0);
  if (!turn) throw refuse("turnNoNumber", { what });
  const { p, rate } = turn;
  const offset = offsetAt(c, members.find(([k]) => k === `feature:${body}`)?.[1] ?? members[0]![1], body);
  // The number turns the part about its own axis through `at`; the pivot is to go to `position`: the rest is a move.
  const at = turnCentre(p.motion!);
  const back = [0, 1, 2].map((k) => t.pivot[k]! - at[k]!);
  const turned = apply3(t.R, back);
  const d = [0, 1, 2].map((k) => edit.by[k]! + back[k]! - turned[k]!) as Vec3;
  const moves: { n: LocalNumber; change: number }[] = [];
  let rest: Vec3 | null = null;
  // (The turn's axis is fitted to rates the probe rounds to 1e-6 mm: closer than 1e-4 of the part's size is on it.)
  if (norm3(d) > 1e-4 * Math.max(1, norm3(t.pivot), norm3(at))) {
    const inside = new Set(p.n.inside ?? []), after = new Set(p.n.after ?? []);
    const placed = numbers.flatMap((q) => {
      if (!q.own || !q.motion || norm3(q.motion.w) || q === p) return [];
      if (inside.has(q.n.start)) return [{ n: q.n, rate: apply3(t.R, q.motion.v) }];
      return after.has(q.n.start) ? [{ n: q.n, rate: q.motion.v }] : [];
    });
    const solved = solveMove(placed, d);
    // Else the rest of the drag may be the part's own offset, outside every turn of the file.
    if (!solved && !(offset && c.offset)) throw refuse("turnAxis", { what, value: p.n.value, line: p.n.line, at: at.map((x) => Number(x.toFixed(3))).join(", ") }, body, offset ? { kind: "offset", parts: [] } : undefined);
    if (solved) moves.push(...solved);
    else rest = d;
  }
  if (!p.own && !c.changeAll) {
    const parts = partsMoving(helpers, new Set([p.n.start]), c.parts);
    throw refuse("turnShared", { what, value: p.n.value, line: p.n.line, count: parts.length, parts: parts.join(", ") }, undefined, { kind: "changeAll", parts });
  }
  c.e.replaceLiteral(p.n, what, written(p.n.value, t.angle / rate));
  for (const { n, change } of moves) c.e.replaceLiteral(n, what, written(n.value, change));
  if (rest) writeOffset(c, offset!, body, rest);
  return true;
}

/**
 * Where a local offset of one part is written: the helper's call that makes the part (`C.features(tree, id, name)`), its
 * argument that names the part (`id`, whose value is the body's id), and a `move` of the same module the file already
 * calls (`C.move`). Null when the file has no such call, argument or move.
 */
function offsetAt(c: HelperContext, h: HelperSource, body: string): { call: HelperSource; key: string; move: string } | null {
  const language = c.e.file.language;
  if (!h.key || h.key.value !== body || (language !== "tsx" && language !== "jsx")) return null;
  const object = /^([A-Za-z_$][\w$]*)\./.exec(h.callee)?.[1];
  const move = object ? `${object}.move` : "move";
  const calls = c.e.source.split(`${move}(`).length - 1;
  return calls > 0 ? { call: h, key: h.key.expr, move } : null;
}

/** The table of local offsets a file holds, and the function that moves a part by its row. */
const OFFSETS = "MOVED";
const OFFSET_FN = "moved";

/**
 * Write a local offset of one part, in the file's style: a table of offsets by body (`const MOVED = { forearm: [0, 0, 1] };`)
 * before the top-level statement that makes the parts, a function that moves a part by its row, and the call that makes
 * the parts given each part through it (`C.features(moved(id, tree), id, name)`). A second part adds its row; a part
 * moved again adds to its row.
 */
function writeOffset(c: HelperContext, at: { call: HelperSource; key: string; move: string }, body: string, by: Vec3): void {
  const text = c.e.source;
  const row = (v: readonly number[]) => `[${v.map((x) => Number(x.toPrecision(12)) || 0).join(", ")}]`;
  const name = /^[A-Za-z_$][\w$]*$/.test(body) ? body : JSON.stringify(body);
  const head = `const ${OFFSETS} = {`;
  const tableAt = text.split("\n").reduce((found, line, i, all) => (found < 0 && line.startsWith(head) && line.endsWith("};") ? all.slice(0, i).join("\n").length + (i ? 1 : 0) : found), -1);
  if (tableAt >= 0) {
    const start = tableAt + head.length, close = text.indexOf("};", start);
    const inner = text.slice(start, close);
    const rows = inner.trim() ? inner.trim().split(/\],\s*/).map((r) => r.replace(/\]$/, "")) : [];
    const parsed = rows.map((r) => {
      const [k, v] = [r.slice(0, r.indexOf(":")).trim(), r.slice(r.indexOf("[") + 1)];
      return [k, v.split(",").map(Number)] as [string, number[]];
    });
    const mine = parsed.find(([k]) => k === name);
    if (mine) mine[1] = [0, 1, 2].map((k) => (mine[1][k] ?? 0) + by[k]!);
    else parsed.push([name, by]);
    c.e.write({ start, end: close, text: ` ${parsed.map(([k, v]) => `${k}: ${row(v)}`).join(", ")} ` });
    return;
  }
  // The top-level statement the call is in: the table goes before it and its comment.
  const lines = text.slice(0, at.call.start).split("\n");
  let i = lines.length - 1;
  while (i > 0 && !/^(export\s+)?(default\s+)?(function|const|let|var|class)\b/.test(lines[i]!)) i--;
  while (i > 0 && /^\s*(\/\/|\/\*|\*)/.test(lines[i - 1]!)) i--;
  const before = lines.slice(0, i).join("\n").length + (i ? 1 : 0);
  c.e.write({
    start: before,
    end: before,
    text: `// Parts moved from where the file's numbers place them, by body: an offset in mm each (the 3D editor writes a drag here).\n${head} ${name}: ${row(by)} };\nconst ${OFFSET_FN} = (id, tree) => (${OFFSETS}[id] ? ${at.move}(${OFFSETS}[id], tree) : tree);\n\n`,
  });
  // The call takes each part through it: its first argument.
  const open = text.indexOf("(", at.call.start + at.call.callee.length);
  let depth = 0, k = open + 1;
  for (; k < at.call.end; k++) {
    const ch = text[k]!;
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) {
      if (!depth) break;
      depth--;
    } else if (ch === "," && !depth) break;
  }
  const first = text.slice(open + 1, k);
  const lead = first.length - first.trimStart().length, tail = first.length - first.trimEnd().length;
  c.e.write({ start: open + 1 + lead, end: k - tail, text: `${OFFSET_FN}(${at.key}, ${first.trim()})` });
}

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the document
 * the file's text declared, `graph` the run that declared it (its nodes' `meta.source` name elements of `text`);
 * `after` is the document after the edit. `name` titles a file that was empty. `file` is the file's language and, for
 * Python and Rust, its run's map (the graph's `meta.sourceMap` when absent). A refusal's `at` is the feature.
 */
export function writeBackThreeD(text: string, graph: OpGraph, before: ThreeDDocument, after: ThreeDDocument, name = "Part", written: ThreeDDocument = after, file: ThreeDCodeFile = {}): WriteBack {
  const calls: boolean = isPartGraph(graph);
  if (calls) return writeBackPartCalls(text, graph, before, after, file);
  const opts: SourceOptions = { language: file.language, map: file.map ?? graph.meta?.sourceMap, signatures: SIGNATURES.threed, module: "threed" };
  return writeBack(() => write(text, graph, before, after, name, written, opts, { changeAll: !!file.changeAll, offset: !!file.offset }));
}

/**
 * The file a 3D edit is written into, and the person's choice: change every part a shared number sets, or move only the
 * dragged part by a local offset.
 */
export interface ThreeDCodeFile extends CodeFile {
  changeAll?: boolean;
  offset?: boolean;
}

/**
 * `written` is `after` as the code says it: each image and large array named as the data file that holds it
 * (`./data-files.ts`). What changed is found on the documents themselves; what is written is taken from `written`.
 */
function write(text: string, graph: OpGraph, before: ThreeDDocument, after: ThreeDDocument, name: string, written: ThreeDDocument, opts: SourceOptions, choice: { changeAll: boolean; offset: boolean }): string {
  const was = entities(before);
  const now = entities(after);
  const say = written === after ? now : entities(written);
  const sources = entitySources(graph);
  const featureOf = (e: Entity) => (e.kind === "feature" ? e.key.slice("feature:".length) : e.owner);

  // A new or changed feature must be one the SDK reads: the file is never left with an element its reader refuses.
  const touched = new Set<string>();
  for (const [key, a] of now) {
    const b = was.get(key);
    const id = featureOf(a);
    if (id && (!b || b.tag !== a.tag || canonical(JSON.parse(JSON.stringify(b.attrs))) !== canonical(JSON.parse(JSON.stringify(a.attrs))))) touched.add(id);
  }
  for (const [key, b] of was) if (!now.has(key) && b.owner && now.has(`feature:${b.owner}`)) touched.add(b.owner);
  for (const id of touched) {
    const why = featureRefusal(written, id);
    if (why) throw refuse("threeFeatureIssue", { name: after.features[id]?.name || id, issue: why }, id);
  }
  // So must a new or changed item of a list (`<joint>`, `<accept>`, `<fastener>`, an annotation …): its definition's check.
  for (const [key, a] of now) {
    const list = THREED_LISTS[a.tag];
    const b = was.get(key);
    if (!list || (list.kind ?? a.tag) !== a.kind || (b && b.tag === a.tag && canonical(JSON.parse(JSON.stringify(b.attrs))) === canonical(JSON.parse(JSON.stringify(a.attrs))))) continue;
    const said = JSON.parse(JSON.stringify(a.attrs)) as Record<string, unknown>;
    const issues = validate({ $ref: `#/$defs/${list.def}` }, list.kind ? { type: a.tag, ...said } : said, THREED_SCHEMA.$defs);
    if (issues.length) throw refuse("threeFeatureIssue", { name: a.label, issue: issues.map(describeIssue).join("; ") });
  }

  // The list's order is the order of the feature elements: a reorder in the list is not written.
  const common = (doc: ThreeDDocument) => presentationOrder(doc).filter((id) => before.features[id] && after.features[id]);
  if (canonical(common(before)) !== canonical(common(after)) && sources.size)
    throw refuse("threeOrder");

  // New elements, each beside the last element of its kind in its parent (a new sketch brings its entities with it).
  const added = [...now.values()].filter((a) => !was.has(a.key) && !(a.owner && !was.has(`feature:${a.owner}`)));
  // An empty file is written whole by its first edit, whatever the edit (a rename alone included).
  if (!text.trim()) return skeleton(written, say, name, opts);

  const e = new SourceEdits(text, opts);
  const language = e.file.language;
  const root = e.elements.find((el) => el.parent === null && (el.tag === tagName(language, "part") || el.tag === tagName(language, "assembly"))) ?? null;
  if (!root && added.length) throw refuse("threeRootMissing", { part: e.file.label("part"), assembly: e.file.label("assembly") });
  const rootSource: ElementSource | undefined = root ? { element: root.index, tag: root.tag, line: root.line, column: root.column, start: root.start, end: root.end, evaluations: 1, props: {} } : undefined;
  const srcOf = (en: Entity) => (en.kind === "root" ? rootSource : sources.get(en.key));
  // An entity a shared helper made (or one inside a sketch it made) is no element of the file: only a number its call
  // writes as a literal is edited, and the rest is refused naming the call.
  const helpers = entityHelpers(graph);
  const helperOf = (en: Entity) => (srcOf(en) ? undefined : (helpers.get(en.key) ?? (en.owner ? helpers.get(`feature:${en.owner}`) : undefined)));
  // The parts a number sets, by the bodies of the features it moves (a feature acts on the body it consumes).
  // A sketch's entity (`p1`) or the plane a sketch is drawn on is no part: the part it is drawn for is named.
  const partsOf = (ids: string[]) => {
    const names = ids.flatMap((id) => {
      const body = (before.features[id] as { consumes?: string[] } | undefined)?.consumes?.[0] ?? id;
      const n = before.bodyMeta?.[body]?.name ?? before.features[body]?.name;
      return n ? [n] : [];
    });
    return [...new Set(names.length ? names : ids)];
  };
  const ctx: HelperContext = { e, parts: partsOf, ...choice, shared: new Map() };
  const helperMade = (en: Entity, h: HelperSource): never => {
    throw refuse("helperMade", { what: en.label, ...madeBy(h) }, featureOf(en));
  };
  const elementOf = (en: Entity) => {
    const h = helperOf(en);
    return h ? helperMade(en, h) : e.element(srcOf(en), en.label, featureOf(en));
  };

  for (const [key, b] of was) {
    const a = now.get(key);
    const h = helperOf(b);
    if (!a) {
      // A sketch's entities go with it.
      if (b.owner && !now.has(`feature:${b.owner}`)) continue;
      if (h) helperMade(b, h);
      e.remove(srcOf(b), b.label, featureOf(b));
      continue;
    }
    if (h && a.tag === b.tag) {
      const edits: NumberEdit[] = [];
      for (const k of new Set([...Object.keys(b.attrs), ...Object.keys(a.attrs)])) {
        const from = b.attrs[k], to = a.attrs[k];
        if (canonical(from ?? null) === canonical(to ?? null)) continue;
        // A feature's number, or a point of a sketch the helper drew (a hole's centre in hardware/modules/CAD-solids/cad/solids.tsx).
        if ((b.kind === "feature" || b.kind === "point") && typeof from === "number" && typeof to === "number") {
          edits.push({ key: k, name: k, from, to });
          continue;
        }
        // A moved centre: each changed coordinate the file's numbers' trace followed is a number of its own.
        const coords = b.kind === "feature" && h.numbers && isVector(from) && isVector(to) && from.length === to.length ? from.flatMap((x, j) => (x === to[j] ? [] : [j])) : [];
        if (!coords.length) helperMade(b, h);
        for (const j of coords) edits.push({ key: `${k}.${j}`, name: keyName(`${k}.${j}`), from: (from as number[])[j]!, to: (to as number[])[j]! });
      }
      if (edits.length) writeHelperNumbers(ctx, h, b.label, edits, featureOf(b));
      continue;
    }
    // A part's drag: its body runs in a loop, so its place is written into the numbers that place its elements alone.
    if (b.kind === "body" && a.tag === b.tag && (srcOf(b)?.evaluations ?? 1) > 1) {
      const edit = partEdit(b, a);
      if (edit && writePartMove(ctx, helpers, was, b.key.slice("body:".length), edit, b.label)) continue;
    }
    if (a.tag !== b.tag) {
      // A part that places a file becomes an assembly (the Library's "Link a part…" on a part): the root is renamed.
      if (b.kind === "root") {
        if (!root) throw refuse("threeRootMissing", { part: e.file.label("part"), assembly: e.file.label("assembly") });
        e.renameTag(rootSource, b.label, a.tag);
      } else throw refuse("threeTagChanged", { what: b.label, from: e.file.label(b.tag), to: e.file.label(a.tag) }, featureOf(b));
    }
    const keys = new Set([...Object.keys(b.attrs), ...Object.keys(a.attrs)]);
    for (const k of keys) {
      if (canonical(a.attrs[k] ?? null) === canonical(b.attrs[k] ?? null)) continue;
      if (k.startsWith("sketch.")) throw refuse("threeSketchProp", { what: b.label, prop: k }, featureOf(b));
      if (b.kind === "slot" && k === "name") throw refuse("threeFieldChanged", { what: b.label }, featureOf(b));
      // An attribute a Python or Rust element computes from the file's own numbers: written into the number that sets it.
      if (writeTracedAttribute(ctx, graph, b, k, b.attrs[k], a.attrs[k], srcOf(b), featureOf(b))) continue;
      e.setProp(srcOf(b), b.label, k, say.get(key)?.attrs[k], featureOf(b));
    }
  }
  if (!added.length || !root) return e.text();

  const byParent = new Map<SourceElement, Entity[]>();
  for (const a of added) {
    if (a.kind === "root") continue;
    const parent = a.owner ? elementOf(was.get(`feature:${a.owner}`)!) : root;
    byParent.set(parent, [...(byParent.get(parent) ?? []), a]);
  }
  const keyOfElement = new Map<number, Entity>();
  for (const en of was.values()) {
    const src = sources.get(en.key);
    if (src) keyOfElement.set(src.element, en);
  }
  for (const [parent, list] of byParent) {
    const kinds: readonly Kind[] = parent === root ? ROOT_KINDS : SKETCH_KINDS;
    const children = e.childrenOf(parent);
    const kindOf = (el: SourceElement): Kind | null => keyOfElement.get(el.index)?.kind ?? null;
    for (const kind of kinds) {
      const mine = list.filter((a) => a.kind === kind);
      if (!mine.length) continue;
      const ki = kinds.indexOf(kind);
      const anchor = [...kinds.slice(0, ki + 1)].reverse().map((k) => children.filter((el) => kindOf(el) === k).at(-1)).find(Boolean) ?? null;
      const later = anchor ? null : children.find((el) => { const k = kindOf(el); return k !== null && kinds.indexOf(k) > ki; });
      for (const a of mine) {
        const item = newElement(say.get(a.key)!, say, written);
        if (later) e.insertBefore(later, item);
        else e.insert(parent, anchor, item);
      }
    }
  }
  return e.text();
}

/** An entity as a new element (a sketch with its entities as children). */
function newElement(e: Entity, all: Map<string, Entity>, doc: ThreeDDocument): NewElement {
  const props = Object.entries(e.attrs);
  if (e.kind !== "feature" || e.tag !== "sketch") return { tag: e.tag, props };
  const id = e.key.slice("feature:".length);
  const sketch = (doc.features[id] as Extract<Feature, { type: "sketch" }>).sketch as unknown as Record<string, string[] | undefined>;
  const ordered = (kind: Kind, order: string, group: string) => {
    const ids = sketch[order] || Object.keys((sketch as unknown as Record<string, Record<string, unknown>>)[group] ?? {});
    return ids.map((eid) => all.get(`${kind}:${id}/${eid}`)).filter((x): x is Entity => !!x);
  };
  const children = [...ordered("point", "pointOrder", "points"), ...ordered("segment", "segmentOrder", "segments"), ...ordered("constraint", "constraintOrder", "constraints"), ...ordered("projection", "projectionOrder", "projections"), ...ordered("equation", "equationOrder", "equations"), ...ordered("text", "textOrder", "texts")];
  return { tag: e.tag, props, children: children.map((c) => newElement(c, all, doc)) };
}

/** A file that was empty, as the document it now declares. */
function skeleton(doc: ThreeDDocument, all: Map<string, Entity>, fallback: string, opts: SourceOptions): string {
  const root = all.get("root")!;
  const name = typeof root.attrs.name === "string" && root.attrs.name ? root.attrs.name : fallback;
  const order = (k: Kind) => ROOT_KINDS.indexOf(k as (typeof ROOT_KINDS)[number]);
  const features = presentationOrder(doc);
  const top = [...all.values()]
    .filter((e) => e.kind !== "root" && !e.owner)
    .sort((a, b) => order(a.kind) - order(b.kind) || (a.kind === "feature" ? features.indexOf(a.key.slice(8)) - features.indexOf(b.key.slice(8)) : 0));
  const file = codeSource(opts.language ?? "tsx", "", opts);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  const element: NewElement = { tag: root.tag, props: Object.entries({ ...root.attrs, name }), children: top.map((e) => newElement(e, all, doc)) };
  return file.file(element, [`${name}: a 3D ${doc.isAssembly ? "assembly" : "part"} in code. The 3D editor writes each edit to this file; edit it here as well.`]);
}
