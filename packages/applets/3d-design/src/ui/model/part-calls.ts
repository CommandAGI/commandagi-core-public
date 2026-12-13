/**
 * A 3D DOCUMENT IN THE SDK'S CALL FORM: AN EDIT WRITTEN INTO THE CALLS THAT DECLARED IT (docs/formats.md § code as the
 * source of truth: the SDK's call form). `part("Bracket", () => subtract(box({ size: [60, 40, 5] }), cylinder({ … })))`
 * declares the feature graph (`@commandagi/3d-core/part-graph`), each node keeping the call that made it. The two
 * documents are compared feature by feature, by id, and each changed field is written into the key the SDK reads it
 * from (`CALLS`), through the general write-back, so a number of a list changes alone and a key the call has not
 * written is added.
 *
 * A feature added is a new call, a feature removed takes its call, and a moved one its lines, in the file's own variables
 * (`@commandagi/document/code/call-structure`). A sketch's numbers are the literals of its builder's calls
 * (`./sketch-calls.ts`).
 *
 * What it refuses, by name and line: a value the file computes; a call that runs more than once; a field with no key of
 * its call (a boolean's operation, an edge's reference); a new feature with no call of the SDK; and anything outside the
 * features.
 *
 * PURE: text and documents in, text or a refusal out.
 */
import { canonical, type OpGraph } from "@commandagi/document/graph";
import { CallStructure, Written, type NewCall } from "@commandagi/document/code/call-structure";
import { refuse } from "@commandagi/document/code/source";
import { keptInOrder, sameValue, sameValueNear, SourceEdits, writeBack, type CodeFile, type WriteBack } from "@commandagi/document/code/write-back";
import { presentationOrder } from "@commandagi/3d-core/feature-graph";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument, TopoTarget } from "@commandagi/3d-core/types";
import { threeDMeaning } from "./code-source";
import { editSketchCalls, sketchDraw } from "./sketch-calls";

/** A call's key: its name, and the field's value as the call says it, when the SDK stores another unit or shape. */
type Key = string | { key: string; said(value: unknown): unknown };

const toDegrees = (v: unknown) => (typeof v === "number" ? Math.round(((v * 180) / Math.PI) * 1e9) / 1e9 : v);
const degrees: Key = { key: "angle", said: toDegrees };
const NAMED = { name: "name" } as const;
/** Each call of `commandagi/design`'s CAD: the feature's field → the key that sets it. */
const CALLS: Record<string, Record<string, Key>> = {
  box: { ...NAMED, center: "center", size: "size" },
  cylinder: { ...NAMED, center: "base", axis: "axis", radius: "radius", height: "height" },
  sphere: { ...NAMED, center: "center", radius: "radius" },
  cone: { ...NAMED, center: "base", axis: "axis", radius1: "radius1", radius2: "radius2", height: "height" },
  sketch: NAMED,
  extrude: { ...NAMED, distance: "distance", symmetric: "symmetric", reverse: "reverse" },
  revolve: { ...NAMED, angle: degrees },
  fillet: { ...NAMED, radius: "radius" },
  chamfer: { ...NAMED, distance: "distance" },
  shell: { ...NAMED, thickness: "thickness" },
  copy: { ...NAMED, translate: "translate" },
  linearPattern: { ...NAMED, direction: "direction", spacing: "spacing", count: "count", operation: "operation" },
  circularPattern: { ...NAMED, count: "count", angle: degrees, operation: "operation" },
  mirror: NAMED,
  hole: { name: "name", height: "depth", radius: { key: "diameter", said: (v) => (typeof v === "number" ? v * 2 : v) } },
};
/** What a feature holds that no edit changes: a rebuild's error. */
const DERIVED = new Set(["error"]);

/** The calls of a part that hand their target on, and those that hold a list of tools. */
const PASSING = new Set(["hole", "fillet", "chamfer", "shell"]);
const TOOLS = { union: { from: 1, emptied: true }, subtract: { from: 1, emptied: true }, intersect: { from: 1, emptied: true } };
/** A plane the SDK names, by the plane's id in the document. */
const PLANES: Record<string, string> = { plane_xy: "XY", plane_xz: "XZ", plane_yz: "YZ" };
const ZERO = [0, 0, 0];
const UP = [0, 0, 1];
const nonDefault = (v: unknown, blank: unknown) => (canonical(v ?? blank) === canonical(blank) ? undefined : v);
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

type Fields = Record<string, unknown>;
/** What each feature's fields a new call says; any other field set is refused by name. */
const SAID: Record<string, readonly string[]> = {
  box: ["size", "center", "operation"],
  cylinder: ["radius", "height", "center", "axis", "operation"],
  sphere: ["radius", "center", "operation"],
  cone: ["radius1", "radius2", "height", "center", "axis", "operation"],
  sketch: ["plane", "sketch"],
  extrude: ["profile", "distance", "symmetric", "reverse", "operation"],
  revolve: ["profile", "axis", "angle", "operation"],
  fillet: ["radius", "edges"],
  chamfer: ["distance", "edges"],
  shell: ["thickness", "faces"],
  hole: ["face", "positions", "diameter", "depth", "size"],
  transform: ["seedFeature", "translate"],
  linearPattern: ["seedFeature", "direction", "spacing", "count", "operation"],
  circularPattern: ["seedFeature", "axis", "count", "angle", "operation"],
  mirror: ["seedFeature", "plane", "keepOriginal"],
};
type ProfileRef = { sketch: string; regions?: (number | string)[] };
/** A profile's regions as the call's `regions` key says them: none is each outer loop, as an empty list is. */
const regionsOf = (p: ProfileRef | undefined) => (p?.regions?.length ? p.regions : undefined);
/** The calls whose first argument is a sketch and whose `regions` key picks its regions. */
const PROFILED = new Set(["extrude", "revolve"]);

/** What every feature holds that a call does not say: its identity and what the editor keeps beside it. */
const NOT_SAID = new Set(["id", "name", "type", "error", "consumes", "style"]);

/** Write the new feature `f` as a call after the builder's last one, or say why it has none. */
function addFeatureCall(calls: CallStructure, f: Feature, vars: Map<string, string>, py: boolean): void {
  const o = f as unknown as Fields;
  const what = f.name || f.id;
  const noKey = (name: string) => refuse("callNewField", { what, name, tag: f.type }, f.id);
  const said = SAID[f.type];
  if (!said) throw refuse("callNew", { what }, f.id);
  for (const [k, v] of Object.entries(o)) if (!said.includes(k) && !NOT_SAID.has(k) && v) throw noKey(k);
  if (f.type === "hole" && o.style !== "simple") throw noKey("style");
  const variable = (id: string) => {
    const name = vars.get(id);
    if (!name) throw refuse("callNoVariable", { what, other: id }, f.id);
    return new Written(name);
  };
  const operation = o.operation === "new" ? undefined : o.operation;
  const name = f.name || undefined;
  const add = (call: Omit<NewCall, "named">, how: { shapes?: boolean; solid?: boolean }) => vars.set(f.id, calls.add({ ...call, named: f.name || f.type }, how));
  const signature = (t: unknown, key: string) => {
    const s = (t as TopoTarget & { signature?: { point: number[]; normal?: number[]; dir?: number[] } }).signature;
    if (!s) throw noKey(key);
    return s;
  };
  const axisName = (axis: unknown, key: string) => {
    const a = axis as { type?: string; axis?: string };
    if (a?.type !== "datumAxis" || !a.axis) throw noKey(key);
    return a.axis;
  };
  const planeName = (plane: unknown) => {
    const p = plane as { type?: string; plane?: string };
    const named = p?.type === "datum" ? PLANES[String(p.plane)] : undefined;
    if (!named) throw noKey("plane");
    return named;
  };
  const edges = (list: unknown[]) => list.map((e) => {
    const s = signature(e, "edges");
    return py ? s.point : { at: s.point, ...(s.dir ? { dir: s.dir } : {}) };
  });
  switch (f.type) {
    case "box":
      return void add({ tag: "box", args: [], keys: { size: o.size, center: nonDefault(o.center, ZERO), operation, name } }, { solid: true });
    case "sphere":
      return void add({ tag: "sphere", args: [], keys: { radius: o.radius, center: nonDefault(o.center, ZERO), operation, name } }, { solid: true });
    case "cylinder":
      return void add({ tag: "cylinder", args: [], keys: { radius: o.radius, height: o.height, base: nonDefault(o.center, ZERO), axis: nonDefault(o.axis, UP), operation, name } }, { solid: true });
    case "cone":
      return void add({ tag: "cone", args: [], keys: { radius1: o.radius1, radius2: o.radius2, height: o.height, base: nonDefault(o.center, ZERO), axis: nonDefault(o.axis, UP), operation, name } }, { solid: true });
    case "sketch": {
      const draw = sketchDraw((o.sketch as Sketch), py);
      if (!draw) throw refuse("callSketchDraws", { what }, f.id);
      return void add({ tag: "sketch", args: [planeName(o.plane), new Written(draw)], keys: { name } }, {});
    }
    case "extrude": {
      const profile = o.profile as ProfileRef;
      return void add({ tag: "extrude", args: [variable(profile.sketch)], keys: { distance: o.distance, regions: regionsOf(profile), symmetric: o.symmetric || undefined, reverse: o.reverse || undefined, operation, name } }, { solid: true });
    }
    case "revolve": {
      const profile = o.profile as ProfileRef;
      return void add({ tag: "revolve", args: [variable(profile.sketch)], keys: { axis: axisName(o.axis, "axis"), angle: nonDefault(toDegrees(o.angle), 360), regions: regionsOf(profile), operation, name } }, { solid: true });
    }
    case "fillet":
      return void add({ tag: "fillet", args: [new Written(calls.body(what, f.id)), ...(py ? [o.radius, edges(o.edges as unknown[])] : [])], keys: py ? { name } : { radius: o.radius, edges: edges(o.edges as unknown[]), name } }, { shapes: true });
    case "chamfer":
      return void add({ tag: "chamfer", args: [new Written(calls.body(what, f.id)), ...(py ? [o.distance, edges(o.edges as unknown[])] : [])], keys: py ? { name } : { distance: o.distance, edges: edges(o.edges as unknown[]), name } }, { shapes: true });
    case "shell": {
      if (py) throw refuse("callNew", { what }, f.id);
      const open = (o.faces as unknown[]).map((t) => {
        const s = signature(t, "faces");
        return { at: s.point, normal: s.normal };
      });
      return void add({ tag: "shell", args: [new Written(calls.body(what, f.id))], keys: { thickness: o.thickness, open, name } }, { shapes: true });
    }
    case "hole": {
      const positions = o.positions as number[][] | undefined;
      if ((positions?.length ?? 1) !== 1) throw noKey("positions");
      const s = signature(o.face, "face");
      const normal = s.normal ?? UP;
      const place = positions?.[0] ?? s.point;
      // The SDK's hole starts where it is told; the editor's starts on the face, along its normal.
      const off = dot(place.map((v, i) => v - s.point[i]!), normal);
      const at = place.map((v, i) => Math.round((v - off * normal[i]!) * 1e9) / 1e9 + 0);
      return void add({ tag: "hole", args: [new Written(calls.body(what, f.id))], keys: { at, ...(o.size ? { size: o.size } : { diameter: o.diameter }), depth: o.depth, axis: nonDefault(normal, UP), name } }, { shapes: true });
    }
    case "transform":
      return void add({ tag: "copy", args: [variable(String(o.seedFeature))], keys: { translate: o.translate, name } }, {});
    case "linearPattern":
      return void add({ tag: "linearPattern", args: [variable(String(o.seedFeature))], keys: { direction: o.direction, spacing: o.spacing, count: o.count, operation, name } }, {});
    case "circularPattern":
      return void add({ tag: "circularPattern", args: [variable(String(o.seedFeature))], keys: { axis: axisName(o.axis, "axis"), count: o.count, angle: nonDefault(toDegrees(o.angle), 360), operation, name } }, {});
    case "mirror":
      if (o.keepOriginal === false) throw noKey("keepOriginal");
      return void add({ tag: "mirror", args: [variable(String(o.seedFeature)), ...(py ? [planeName(o.plane)] : [])], keys: py ? { name } : { plane: planeName(o.plane), name } }, {});
  }
}

/** The presentation with its feature order left out: the order is the calls' own. */
const arranged = (doc: ThreeDDocument): ThreeDDocument => {
  const { order: _order, ...rest } = doc.presentation ?? {};
  return { ...doc, presentation: Object.keys(rest).length ? rest : undefined } as ThreeDDocument;
};
/** Which features a list names, with those a removal took out. */
const remaining = (v: unknown, gone: ReadonlySet<string>) => (Array.isArray(v) ? v.filter((x) => !gone.has(x as string)) : v);

/** The edit `before` → `after` of the document `graph` declared, written into `text`, or why it cannot be. */
export function writeBackPartCalls(text: string, graph: OpGraph, before: ThreeDDocument, after: ThreeDDocument, file: CodeFile = {}): WriteBack {
  return writeBack(() => {
    const was = arranged(before), edited = arranged(after);
    if (threeDMeaning({ ...edited, features: was.features }) !== threeDMeaning(was)) throw refuse("callDocument");
    const language = file.language ?? "tsx";
    const edits = new SourceEdits(text, { language, map: file.map, calls: true });
    const calls = new CallStructure(edits, { language, map: file.map, roots: ["part", "assembly"], lists: TOOLS, passing: PASSING, notBodies: new Set(["sketch"]) });
    type Called = { element: number; tag: string; line: number };
    const sourceOf = (id: string) => graph.nodes[id]?.meta?.source as Called | undefined;
    const gone = new Set(Object.keys(before.features).filter((id) => !after.features[id]));
    for (const [id, was] of Object.entries(before.features)) {
      const now = after.features[id];
      const src = sourceOf(id);
      if (!now) {
        if (!src) throw refuse("notAnElement", { what: was.name }, id);
        calls.remove(edits.element(src, was.name, id), was.name, id);
        continue;
      }
      const old = was as unknown as Record<string, unknown>, next = now as unknown as Record<string, unknown>;
      for (const field of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (DERIVED.has(field) || (field === "sketch" ? sameValueNear : sameValue)(old[field], next[field])) continue;
        if (field === "consumes" && sameValue(remaining(old[field], gone), next[field])) continue;
        // A false flag says what an absent one says (the SDK leaves it out).
        if (!old[field] && !next[field] && canonical(old[field] ?? false) === canonical(next[field] ?? false)) continue;
        if (!src) throw refuse("notAnElement", { what: was.name }, id);
        if (field === "sketch") {
          editSketchCalls(edits, edits.element(src, was.name, id), was.name, old.sketch as Sketch, next.sketch as Sketch, id);
          continue;
        }
        // The profile's regions are the call's `regions` key; its sketch is the call's first argument, a variable.
        const op = old[field] as ProfileRef | undefined, np = next[field] as ProfileRef | undefined;
        if (field === "profile" && PROFILED.has(src.tag) && op?.sketch === np?.sketch) {
          edits.setValue(src, was.name, "regions", regionsOf(op), regionsOf(np), id);
          continue;
        }
        const key = CALLS[src.tag]?.[field];
        if (key === undefined) throw refuse("callField", { what: was.name, name: field, tag: src.tag, line: src.line }, id);
        const name = typeof key === "string" ? key : key.key;
        const said = typeof key === "string" ? (v: unknown) => v : key.said;
        edits.setValue(src, was.name, name, said(old[field]), said(next[field]), id);
      }
    }

    // What stayed but changed its place in the list: its lines move to after the feature it now follows.
    const stay = (d: ThreeDDocument) => presentationOrder(d).filter((id) => before.features[id] && after.features[id]);
    const a = stay(before), b = stay(after);
    const kept = keptInOrder(a, b);
    b.forEach((id, i) => {
      if (kept.has(id)) return;
      const src = sourceOf(id), name = before.features[id]!.name;
      if (!src) throw refuse("notAnElement", { what: name }, id);
      const prev = i ? sourceOf(b[i - 1]!) : undefined;
      calls.move(edits.element(src, name, id), prev ? edits.element(prev, before.features[b[i - 1]!]!.name, b[i - 1]) : null, name, id);
    });

    const added = presentationOrder(after).filter((id) => !before.features[id]);
    if (added.length) {
      const vars = new Map<string, string>();
      for (const id of Object.keys(before.features)) {
        const src = sourceOf(id);
        const el = src && edits.elements[src.element];
        const name = el ? calls.variableOf(el) : null;
        if (name) vars.set(id, name);
      }
      for (const id of added) addFeatureCall(calls, after.features[id]!, vars, language === "py");
    }
    calls.finish();
    return edits.text();
  });
}
