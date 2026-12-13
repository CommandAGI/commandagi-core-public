// THE 3D DOCUMENT IS ITS GRAPH (wave K, docs/formats.md § the 3D document's body).
//
// What a `.3d.tsx` declares is one op graph — `{ id, nodes, meta? }`, the shape every graph document has
// (`@commandagi/document/graph`) — with no domain state beside it. This module is the one mapping between
// that graph and the 3D editor's and kernel's in-memory {@link ThreeDDocument}, which is a PROJECTION of
// the graph (GRAPH.md's invariant: the graph is the source of truth, the domain model a view of it).
//
//   • every FEATURE is a node: `type` = the feature type, `label` = its name, `disabled` = suppressed,
//     `error` = its error, and `inputs` = every other field, as literals;
//   • every DATUM PLANE is a node of type `plane` (`label` = its name, `inputs` = origin, normal, xAxis, builtin);
//   • every PARAMETER is a graph input (the built-in `input` op, `graph/inputs.ts`): node id = the name,
//     `value`, `unit`, `min`, `max`, `step`, `comment`. A binding whose field is a whole top-level port of
//     its target is a WIRE on that port, `{ wire: { node: <param>, port: "value" }, value: <literal kept> }`.
//     A dot-path binding (`size.2`, `transform.x`) cannot be a wire — a wire takes a whole port — so it is
//     written on the input node, in its `drives` port: `[{ target, field }]`, in the order it was bound. So
//     is a binding a wire cannot express at all (a target that is not a node, a field the node keeps outside
//     its ports). Two parameters binding one port is refused: a port holds one wire.
//   • the rest of the document is DOCUMENT-SLOT nodes, one per field, `id` = the field's name and `type` =
//     `3d.<field>`: `environment`, `assembly`, `sceneConstraints`, `dynamics`, `animation`, `optimization`,
//     `standardParts` and `bodyMeta` (objects) hold their fields as ports; `decals`, `annotations`,
//     `armatures`, `skins`, `fabrication` (lists), the stage graph `graph`, and any field 3D does not know (a
//     world's `worldObservations`) hold the whole value in their `value` port. The stage graph is ONE node
//     (`graph`, type `3d.graph`) holding that OpGraph whole: it has its own op registry (groups, levels,
//     solvers, couplings, outputs) and names features by id in its settings, so merging its nodes into the
//     feature map would mix two registries in one map for every reader to split again;
//   • how the document is VIEWED is the graph's `meta`: `name`, `units`, `presentation` (the left-hand list's
//     arrangement — evaluation never reads it), `semanticVisibility` (tags, visibility groups, selection
//     sets) and `isAssembly` (which mode the editor opens it in).
//   • a feature that reads the body set and names no `consumes` follows every body-producing feature written
//     before it: the reader writes that edge into the document (`feature-graph.ts` `withWrittenBodyState`), so a
//     file states body state by the order of its elements and the document in memory states it by edges.
//
// An id used twice — a feature and a plane, a parameter and a feature, a slot and either — is refused,
// naming both (except a plane that is a `datumPlane` feature's materialisation, which is not written). `threeDFromGraph` refuses a body without
// `nodes`.
//
// Pure: no DOM, no kernel.

import { DRIVES_PORT, isWire, type GraphNode, type OpGraph } from "@commandagi/document/graph";
export { DRIVES_PORT };
import { withWrittenBodyState } from "./feature-graph";
import type { ParamBinding, Parameter, ParameterMap } from "./parameters";
import { rigidTurn } from "./placement";
import type { DatumPlane, Feature, ThreeDDocument } from "./types";

/** The node type of a datum plane. */
export const PLANE_NODE = "plane";
/** The node type of a graph input (a parameter) — the built-in `input` op. */
export const INPUT_NODE = "input";
/** A document slot's node type is this prefix plus the slot's node id. */
export const SLOT_PREFIX = "3d.";

/** Document fields that are the graph's own id, its nodes, or its `meta` — never a slot node. */
const DOC_FIELDS = new Set(["id", "planes", "features", "parameters"]);
/** Document fields that are how it is viewed: the graph's `meta`. */
export const VIEW_FIELDS = ["name", "units", "presentation", "semanticVisibility", "isAssembly"] as const;

/**
 * THE DOCUMENT'S OWN FIELDS — the ones that are a slot node of its graph — in the document's order: everything that
 * is not the graph itself ({@link DOC_FIELDS}) or how the document is viewed ({@link VIEW_FIELDS}). `bodyMeta` is
 * empty until a body has metadata, and an empty one is no slot.
 */
export function slotFieldsOf(doc: ThreeDDocument): string[] {
  const out: string[] = [];
  for (const [field, value] of Object.entries(doc)) {
    if (DOC_FIELDS.has(field) || (VIEW_FIELDS as readonly string[]).includes(field) || value === undefined) continue;
    if (field === "bodyMeta" && isPlainObject(value) && Object.keys(value).length === 0) continue;
    out.push(field);
  }
  return out;
}

/**
 * A PARAMETER AND A DOCUMENT FIELD ARE ONE NAME SPACE — both are node ids, and a node id is used once — so the first
 * parameter whose name is also a field of the document, or null.
 *
 * {@link threeDToGraph} refuses such a document (it cannot be a graph); the editor asks this when a field is added, so
 * the refusal comes at the edit that makes the clash, naming the parameter to rename, rather than at the next save.
 */
export function parameterFieldClash(doc: ThreeDDocument): { parameter: string; field: string } | null {
  const fields = new Set(slotFieldsOf(doc));
  for (const name of Object.keys(doc.parameters ?? {})) if (fields.has(name)) return { parameter: name, field: name };
  return null;
}
/** Slots whose value is an object: each field is a port. */
export const OBJECT_SLOTS = [
  "environment",
  "assembly",
  "sceneConstraints",
  "dynamics",
  "animation",
  "optimization",
  "standardParts",
  "bodyMeta",
] as const;
/** Feature fields kept outside its ports. */
const FEATURE_OWN = new Set(["id", "name", "type", "suppressed", "error"]);
/** Plane fields kept outside its ports. */
const PLANE_OWN = new Set(["id", "name"]);
const PARAM_PORTS = ["expression", "unit", "comment", "min", "max", "step", "tolerance"] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

class Ids {
  private readonly owner = new Map<string, string>();
  claim(id: string, what: string): void {
    const prev = this.owner.get(id);
    if (prev) throw new Error(`3D document: the id "${id}" is both ${prev} and ${what}; a node id is used once`);
    this.owner.set(id, what);
  }
}

function noWireLiteral(where: string, value: unknown): void {
  if (isWire(value)) throw new Error(`3D document: ${where} holds a value shaped like a wire ({ wire: { node, port } })`);
}

/** Code-feature fields that are ports of their own; every other port is one of the file's `inputs`. */
const CODE_FIELDS = new Set(["source", "host", "consumes"]);

/**
 * A feature's ports: every field but its own (id, name, type, suppressed, error). A `code` feature is the
 * graph's code node (docs/formats.md § code nodes): `source` and each of its `inputs` is a port.
 */
function featurePorts(id: string, f: Record<string, unknown>): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    if (FEATURE_OWN.has(k)) continue;
    if (f.type === "code" && k === "inputs") continue;
    if (f.type === "code" && !CODE_FIELDS.has(k)) {
      throw new Error(`3D document: code feature "${id}" has the field "${k}"; a code feature has source, inputs, host and consumes`);
    }
    noWireLiteral(`feature "${id}".${k}`, v);
    inputs[k] = v;
  }
  if (f.type === "code" && f.inputs !== undefined) {
    if (!isPlainObject(f.inputs)) throw new Error(`3D document: code feature "${id}"'s inputs are not an object`);
    for (const [k, v] of Object.entries(f.inputs)) {
      if (CODE_FIELDS.has(k)) throw new Error(`3D document: code feature "${id}" has an input named "${k}", which is its own port`);
      noWireLiteral(`feature "${id}".inputs.${k}`, v);
      inputs[k] = v;
    }
  }
  return inputs;
}

/** The port a binding's field is on, or `null` when it is not a whole port (a dot path, a field kept outside). */
function portOfField(node: GraphNode, field: string): string | null {
  if (node.type === "code") {
    if (CODE_FIELDS.has(field)) return field;
    const rest = field.startsWith("inputs.") ? field.slice("inputs.".length) : null;
    return rest && !rest.includes(".") && !CODE_FIELDS.has(rest) ? rest : null;
  }
  if (field.includes(".")) return null;
  return (node.type === PLANE_NODE ? PLANE_OWN : FEATURE_OWN).has(field) ? null : field;
}

/** The field a port holds (the inverse of {@link portOfField}). */
function fieldOfPort(node: GraphNode, port: string): string {
  return node.type === "code" && !CODE_FIELDS.has(port) ? `inputs.${port}` : port;
}

/**
 * The document as its graph — what a `.3d.tsx` declares. Features are written in id order (so the same document
 * always writes the same text), parameters in their own order, then planes, then the slots.
 */
export function threeDToGraph(doc: ThreeDDocument): OpGraph {
  const src = JSON.parse(JSON.stringify(doc)) as Record<string, any>;
  const ids = new Ids();
  const params = (src.parameters ?? {}) as ParameterMap;
  const features = (src.features ?? {}) as Record<string, Feature>;
  // A plane under the id of a `datumPlane` feature is that feature's MATERIALISATION (`withResolvedDatumPlanes`,
  // which a board's layer stack runs): the feature is the authority and the plane is derived from it, so it is not
  // written — the reader re-derives it. Any other plane sharing a node's id is a clash.
  const planes = Object.fromEntries(
    Object.entries((src.planes ?? {}) as Record<string, DatumPlane>).filter(
      ([id]) => (features[id] as { type?: string } | undefined)?.type !== "datumPlane",
    ),
  ) as Record<string, DatumPlane>;

  for (const name of Object.keys(params)) ids.claim(name, `parameter "${name}"`);
  for (const id of Object.keys(planes)) ids.claim(id, `plane "${id}"`);
  for (const id of Object.keys(features)) ids.claim(id, `feature "${id}"`);

  const planeNodes: Record<string, GraphNode> = {};
  for (const [id, plane] of Object.entries(planes)) {
    const inputs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(plane)) {
      if (PLANE_OWN.has(k)) continue;
      noWireLiteral(`plane "${id}".${k}`, v);
      inputs[k] = v;
    }
    planeNodes[id] = { id, type: PLANE_NODE, ...(typeof plane.name === "string" ? { label: plane.name } : {}), inputs };
  }

  const featureNodes: Record<string, GraphNode> = {};
  // In the document's order: the order of the file is the order of the build among features that do not depend on
  // each other (`evaluationOrder`), so the graph a service is sent keeps it.
  for (const id of Object.keys(features)) {
    const f = features[id] as unknown as Record<string, unknown>;
    if (!f) continue;
    if (typeof f.type !== "string" || !f.type) throw new Error(`3D document: feature "${id}" has no type`);
    if (f.type === PLANE_NODE || f.type === INPUT_NODE || f.type.startsWith(SLOT_PREFIX)) {
      throw new Error(`3D document: feature "${id}" has the type "${f.type}", which is a document node's type`);
    }
    const inputs = featurePorts(id, f);
    featureNodes[id] = {
      id,
      type: f.type,
      ...(typeof f.name === "string" ? { label: f.name } : {}),
      ...(typeof f.suppressed === "boolean" ? { disabled: f.suppressed } : {}),
      ...(typeof f.error === "string" ? { error: f.error } : {}),
      inputs,
    };
  }

  // Parameters → input nodes; each whole-port binding → a wire on its target's port.
  const inputNodes: Record<string, GraphNode> = {};
  const wiredBy = new Map<string, string>();
  for (const [name, p] of Object.entries(params)) {
    const inputs: Record<string, unknown> = { value: p.value };
    for (const k of PARAM_PORTS) if (p[k] !== undefined) inputs[k] = p[k];
    const drives: ParamBinding[] = [];
    for (const b of p.bindings ?? []) {
      const target = featureNodes[b.target] ?? planeNodes[b.target];
      const port = target ? portOfField(target, b.field) : null;
      if (!target || port === null) {
        drives.push({ target: b.target, field: b.field });
        continue;
      }
      const key = `${b.target}\u0000${port}`;
      const prev = wiredBy.get(key);
      if (prev !== undefined) {
        throw new Error(
          `3D document: parameters "${prev}" and "${name}" both drive ${b.target}.${b.field}; a port holds one wire`,
        );
      }
      wiredBy.set(key, name);
      const literal = target.inputs[port];
      target.inputs[port] =
        literal === undefined ? { wire: { node: name, port: "value" } } : { wire: { node: name, port: "value" }, value: literal };
    }
    if (drives.length) inputs[DRIVES_PORT] = drives;
    inputNodes[name] = { id: name, type: INPUT_NODE, label: name, inputs };
  }

  // Everything else on the document: a view field → meta; a slot → one node.
  const meta: Record<string, unknown> = {};
  for (const field of VIEW_FIELDS) if (src[field] !== undefined) meta[field] = src[field];
  const slotNodes: Record<string, GraphNode> = {};
  for (const field of slotFieldsOf(src as ThreeDDocument)) {
    const value = src[field];
    const id = field;
    ids.claim(id, `the document's ${field}`);
    let inputs: Record<string, unknown>;
    if ((OBJECT_SLOTS as readonly string[]).includes(field)) {
      if (!isPlainObject(value)) throw new Error(`3D document: the document's ${field} is not an object`);
      inputs = { ...value };
    } else inputs = { value };
    for (const [k, v] of Object.entries(inputs)) noWireLiteral(`the document's ${field}.${k}`, v);
    slotNodes[id] = { id, type: `${SLOT_PREFIX}${id}`, inputs };
  }

  const graph: OpGraph = {
    id: typeof src.id === "string" ? src.id : "",
    nodes: { ...inputNodes, ...planeNodes, ...featureNodes, ...slotNodes },
  };
  if (Object.keys(meta).length) graph.meta = meta;
  return graph;
}

/** Whether a 3D document's body is a graph (`{ id, nodes }`). */
export function isGraphBody(body: unknown): body is OpGraph {
  return isPlainObject(body) && isPlainObject((body as { nodes?: unknown }).nodes);
}

/**
 * The document a graph body describes — the in-memory projection the editor and kernel work on. The
 * inverse of {@link threeDToGraph}, modulo documented normalizations: features come back in the graph's order, and
 * a parameter's `bindings` list its wires first (in node, then port, order) and its `drives` after.
 */
export function threeDFromGraph(body: unknown): ThreeDDocument {
  if (!isGraphBody(body)) {
    throw new Error(
      "3D document: the body is not a graph ({ id, nodes }); a 3D document is its op graph (docs/formats.md § the 3D document's body)",
    );
  }
  const graph = JSON.parse(JSON.stringify(body)) as OpGraph;
  const doc: Record<string, any> = { id: graph.id };
  for (const [k, v] of Object.entries(graph.meta ?? {})) doc[k] = v;
  const planes: Record<string, DatumPlane> = {};
  const features: Record<string, Feature> = {};
  const parameters: ParameterMap = {};

  // Wires back to literals, each one a binding of the input it comes from.
  const bindings = new Map<string, ParamBinding[]>();
  for (const [key, node] of Object.entries(graph.nodes)) {
    if (!node || node.id !== key) throw new Error(`3D document: the node under "${key}" has the id "${node?.id}"`);
    if (typeof node.type !== "string") throw new Error(`3D document: the node "${key}" has no type`);
    if (!isPlainObject(node.inputs)) node.inputs = {};
    if (node.type === INPUT_NODE || node.type.startsWith(SLOT_PREFIX)) continue;
    for (const [port, v] of Object.entries(node.inputs)) {
      if (!isWire(v)) continue;
      const from = graph.nodes[v.wire.node];
      if (from?.type !== INPUT_NODE || v.wire.port !== "value") {
        throw new Error(
          `3D document: ${key}.${port} is wired to ${v.wire.node}.${v.wire.port}; a 3D document's wires come from its inputs' "value"`,
        );
      }
      if (v.value === undefined) delete node.inputs[port];
      else node.inputs[port] = v.value;
      const list = bindings.get(from.id) ?? [];
      list.push({ target: key, field: fieldOfPort(node, port) });
      bindings.set(from.id, list);
    }
  }

  for (const [key, node] of Object.entries(graph.nodes)) {
    if (node.type === INPUT_NODE) {
      const p: Parameter = { name: key, value: node.inputs.value as number };
      for (const k of PARAM_PORTS) if (node.inputs[k] !== undefined) (p as any)[k] = node.inputs[k];
      const drives = node.inputs[DRIVES_PORT];
      // Wires in the order of their nodes' ids (then ports): the nodes are in the file's order, which says nothing of a
      // parameter's bindings.
      const wired = (bindings.get(key) ?? []).slice().sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
      const list = [...wired, ...(Array.isArray(drives) ? (drives as ParamBinding[]) : [])];
      if (list.length) p.bindings = list.map((b) => ({ target: b.target, field: b.field }));
      parameters[key] = p;
      continue;
    }
    if (node.type.startsWith(SLOT_PREFIX)) {
      const id = node.type.slice(SLOT_PREFIX.length);
      if (id !== key) throw new Error(`3D document: the ${node.type} node has the id "${key}", not "${id}"`);
      const field = id;
      if (field in doc) throw new Error(`3D document: the document's ${field} is written twice`);
      if ((OBJECT_SLOTS as readonly string[]).includes(field)) doc[field] = { ...node.inputs };
      else doc[field] = node.inputs.value;
      continue;
    }
    const own: Record<string, unknown> = { id: key };
    if (node.label !== undefined) own.name = node.label;
    if (node.type === PLANE_NODE) {
      planes[key] = { ...own, ...node.inputs } as unknown as DatumPlane;
      continue;
    }
    own.type = node.type;
    if (node.disabled !== undefined) own.suppressed = node.disabled;
    if (node.error !== undefined) own.error = node.error;
    if (node.type === "code") {
      const fields: Record<string, unknown> = {};
      const inputs: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node.inputs)) (CODE_FIELDS.has(k) ? fields : inputs)[k] = v;
      features[key] = { ...own, ...fields, ...(Object.keys(inputs).length ? { inputs } : {}) } as unknown as Feature;
    } else features[key] = { ...own, ...node.inputs } as unknown as Feature;
  }

  // A placement turns a part and never scales it (CORE-64, ./placement.ts rigidTurn).
  for (const f of Object.values(features)) {
    if (f.type !== "externalPart") continue;
    if (f.placement) f.placement = rigidTurn(f.placement, `${f.id} placement`);
    if (f.localPlacement) f.localPlacement = rigidTurn(f.localPlacement, `${f.id} localPlacement`);
    if (f.moves) f.moves = f.moves.map((m) => (m?.placement ? { ...m, placement: rigidTurn(m.placement, `${f.id} moves ${m.body}`) } : m));
  }
  doc.planes = planes;
  doc.features = features;
  doc.parameters = parameters;
  if (!doc.bodyMeta) doc.bodyMeta = {};
  return withWrittenBodyState(doc as ThreeDDocument);
}
