// THE FEATURE GRAPH → THE NODE DOCK'S `OpGraph`. TWO VIEWS OF ONE MODEL.
//
// This file used to say the opposite, and the sentence is worth quoting because the inversion is the
// whole point of the change: "keeping the FEATURE DOC the single source of truth (the op-graph is a
// projection, never the store)". The feature doc had a `features` Record and an `order` ARRAY, and the
// array was read by the rebuild — so a total sequence was authoritative over a structure that is a DAG.
//
// `order` is gone (`../../model/feature-graph.ts`). A 3D document is a graph: nodes are features, edges are
// the references between them, and BOTH the Onshape-style left-hand list and this node dock are
// projections of it. Neither can change an edge by being rearranged.
//
// Three things follow, and each one was impossible before:
//
//   • **Independent features have no relative order.** Nothing here consults a stored sequence, so
//     moving two unrelated features past each other in the list changes no binding and no output.
//   • **Fan-in is a fan-in.** A node consuming several sketches is several bindings on one port, not
//     one feature holding an array — and `loft`'s profiles, `combine`'s operands and a multi-planar
//     trace are all that shape.
//   • **A reference is refused at AUTHORING time when it would close a loop**, naming the path. A body
//     built from a sketch cannot be projected back into that sketch, and the old projection only
//     avoided that by filtering bindings to features EARLIER IN `order` — i.e. by the thing that has
//     been deleted.
//
//   • {@link featureDocToOpGraph}  — the graph as the dock draws it: one node per feature, every
//     dependency from `featureDependencies` as a binding, and `meta.x` from TOPOLOGICAL DEPTH. The x
//     coordinate is now a consequence of the graph rather than a cause of anything; it used to be
//     seeded from the `order` index and read back to re-derive `order`, which is how canvas position
//     became load-bearing.
//   • {@link create3DFeatureRegistry} — a synthetic `OpRegistry` (one `OpDef` per feature TYPE) giving the
//     node UI its ports, add-menu categories, and header colors. `evaluate` is a NO-OP: the real rebuild is
//     the OpenCASCADE WASM kernel; the node view never re-runs it (previews degrade — expected + correct
//     for 3D, whose geometry is a kernel artifact, not a pure op-graph value). A graph whose evaluation
//     is delegated to a kernel is still a graph.
//   • {@link applyOpGraphEdit}     — an edit to the graph, applied to the document.
//
// ── What round-trips vs. what is a faithful no-op ──────────────────────────────────────────────────────
// 3D's edges are TYPED REFERENCES — a profile from a sketch, a face selection captured off a rebuilt
// body, the body state a boolean consumes — not free rewires of arbitrary values. So the edit surface is
// the domain's, and it is wider than it was:
//
//   • setParams   → `updateFeature` (a feature param edit: extrude distance, fillet radius, pattern count).
//   • setDisabled → `updateFeature { suppressed }` (suppress / unsuppress).
//   • removeNode  → `removeFeature` (delete a feature).
//   • connect / disconnect on a REFERENCE port → the ref field it names: `profile` (→ ProfileRef.sketch),
//                   `path`, `seed` (→ seedFeature), `basePlane` (→ datumPlane.base).
//   • connect / disconnect on `on` / `base` → `feature.consumes`, the BODY-STATE edge. This is new, and
//                   it is what replaced `moveNode`: the thing a drag used to express indirectly (put this
//                   after that, so it cuts it) is now stated directly as an edge.
//   • addNode     → PARAM_SYNTHESIZABLE_TYPES (box / cylinder / sphere / cone / makeHuman) and dropped
//                   `gen:<modelId>` nodes — the ones a flat canvas can fully specify.
//
// **`moveNode` is GONE.** There is no `reorderByX`: dragging a node sideways is a layout gesture and
// means nothing to the document. Rearranging the left-hand LIST is `movePresentation`, which writes
// `doc.presentation` and refuses, naming the dependency, when the arrangement would misdescribe the graph.
//
// Everything else is a DELIBERATE, honest no-op — NOT a stub to fill in later, but the truthful edge of the
// domain. Re-wiring a topology port (`refs`) is a no-op: a face/edge binding is a signature captured off a
// specific rebuilt body and cannot be re-derived from a bare node connection. `addNode` of a fillet / hole /
// pattern is a no-op (they need edges / faces / a seed picked in the 3D viewport). This faithful subset IS
// the full 3D projection; we never pretend the graph supports free rewiring it doesn't.

import {
  connectedBindings,
  createOpRegistry,
  isWire,
  literalOf,
  literals,
  variadicPortId,
  wire,
  wireOf,
  wiresOf,
  type GraphNode,
  type OpDef,
  type OpGraph,
  type OpRegistry,
  type Port,
  type PortType,
  type Wire,
} from "@commandagi/document/graph";
import type {
  BooleanMode,
  Feature,
  FeatureType,
  GenerateFeature,
  PlaneRef,
  ProfileRef,
  ThreeDDocument,
  TopoRef,
  Vec3,
} from "@commandagi/3d-core/types";
import { addFeature, removeFeature, updateFeature } from "@commandagi/3d-core/document";
import {
  assertReferenceLegal,
  consumesBodyState,
  featureDependencies,
  presentationOrder,
  sketchDependencies,
} from "@commandagi/3d-core/feature-graph";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import {
  genNodeOpDefs,
  genNodeType,
  genNodeModelId,
  GEN_NODE_PROVENANCE_KEY,
  genNodeRecord,
  type GenModelSpec,
} from "@commandagi/document/genmodels";
import { createMakeHumanFeature } from "@commandagi/3d-core/makehuman/feature";
import { NEUTRAL_MACRO_PARAMETERS, type MacroParameters } from "@commandagi/3d-core/makehuman/macro";
import { applyStageEdit, isStageNode, mergeStageNodes, registerStageOps } from "./stage-projection";

// ── Feature-type taxonomy: category (add-menu grouping + header color) + output port type ────────────────

/** Every feature `type` the projection knows — one `OpDef` is registered per entry. */
const ALL_FEATURE_TYPES: FeatureType[] = [
  "sketch",
  "curve",
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "coil",
  "rib",
  "box",
  "cylinder",
  "sphere",
  "cone",
  "makeHuman",
  "import",
  "externalPart",
  "fillet",
  "chamfer",
  "shell",
  "draft",
  "hole",
  "thread",
  "offsetFaces",
  "thicken",
  "split",
  "scale",
  "dome",
  "wrapText",
  "deleteFace",
  "fullRound",
  "sheetMetal",
  "sheetCorner",
  "sheetConvert",
  "sheetRefold",
  "sheetBase",
  "sheetFlange",
  "sheetHem",
  "sheetFold",
  "sheetForm",
  "unfold",
  "frameMember",
  "endCap",
  "copyBody",
  "transform",
  "datumPlane",
  "linearPattern",
  "circularPattern",
  "pathPattern",
  "mirror",
  "combine",
  "subdivBody",
  "meshBody",
  "meshModifier",
  "pointCloud",
  "gaussianSplat",
  "skeleton",
  "volume",
  "molecule",
  "graph",
  // Bands ② and ④ of a PCB graph. They are ORDINARY nodes in the dock for the same reason they are
  // ordinary bodies in the rebuild: there is no copper geometry type to special-case.
  "pcbTrace",
  "copperPour",
  "generateVia",
  "platedHole",
];

/**
 * THE MESH PRIMITIVES — and ONLY the mesh primitives. A box, a cylinder, a sphere, a cone.
 *
 * A body used to sit in this set and it does not belong: the set was named for an ONTOLOGY ("what is a
 * primitive solid") while being used for a MECHANISM ("what can the dock synthesize from params
 * alone"), and the two are not the same question. A body is a domain entity that happens to be
 * parameter-synthesizable; putting it here said it was the same kind of thing as a cube. Keep this set
 * closed — no exceptions, and no "it's convenient" additions. Anything anatomical goes below.
 */
const MESH_PRIMITIVE_TYPES = new Set<FeatureType>(["box", "cylinder", "sphere", "cone"]);

/**
 * Parameter-synthesizable ANATOMICAL features. Its own set because a body is not a solid primitive —
 * see `bio/structures.ts` for the anatomy the platform actually models, which is a different object
 * again (117 named structures with representation ladders, none of which is this mesh).
 */
const ANATOMY_PRIMITIVE_TYPES = new Set<FeatureType>(["makeHuman"]);

/**
 * The MECHANISM the two sets above feed: everything an `addNode` in the dock can fully synthesize with
 * no ref and no selection. This is a capability predicate, not a claim about what anything IS — which
 * is precisely the distinction that collapsed when one set answered both.
 */
const PARAM_SYNTHESIZABLE_TYPES = new Set<FeatureType>([
  ...MESH_PRIMITIVE_TYPES,
  ...ANATOMY_PRIMITIVE_TYPES,
  "meshModifier",
]);

/**
 * The body-producing set is NOT restated here. It lives once, in `../../model/feature-graph.ts`
 * (`BODY_PRODUCING_TYPES`), where the body-state edge is captured. It was here to find "the previous
 * solid" for a synthetic timeline edge; that edge is now on the document.
 */

/** Node category → drives the add-menu grouping + header color in the dock. */
function categoryOf(type: FeatureType): string {
  switch (type) {
    case "sketch":
    case "curve":
      return "sketch";
    case "datumPlane":
      return "datum";
    case "extrude":
    case "revolve":
    case "sweep":
    case "loft":
    case "coil":
    case "rib":
    case "box":
    case "cylinder":
    case "sphere":
    case "cone":
    case "import":
    case "externalPart":
    case "sheetBase":
    case "frameMember":
      return "solid";
    case "fillet":
    case "chamfer":
    case "shell":
    case "draft":
    case "hole":
    case "thread":
    case "offsetFaces":
    case "thicken":
    case "split":
    case "scale":
    case "dome":
    case "wrapText":
    case "deleteFace":
    case "fullRound":
    case "sheetFlange":
    case "sheetHem":
    case "sheetFold":
    case "sheetForm":
    case "sheetConvert":
    case "sheetRefold":
    case "unfold":
    case "endCap":
    case "copyBody":
    case "transform":
      return "modify";
    case "combine":
      return "boolean";
    case "linearPattern":
    case "circularPattern":
    case "pathPattern":
    case "mirror":
      return "pattern";
    case "subdivBody":
    case "meshBody":
    case "meshModifier":
    case "makeHuman":
      return "mesh";
    case "pointCloud":
    case "gaussianSplat":
    case "skeleton":
    case "volume":
    case "molecule":
    case "graph":
      return "reality";
    case "pcbTrace":
    case "copperPour":
    case "generateVia":
    case "platedHole":
      // ONE category, because the four bands are a PRESENTATION grouping and the graph already knows
      // the ordering: a trace is a descendant of every producer it binds to, by construction.
      return "conductor";
    default:
      return "feature";
  }
}

/** The value tag a feature emits on its (single) output port. */
function outputTypeOf(type: FeatureType): PortType {
  switch (type) {
    case "sketch":
    case "curve":
      return "profile";
    case "datumPlane":
      return "plane";
    case "subdivBody":
    case "meshBody":
    case "meshModifier":
    case "makeHuman":
      return "mesh";
    case "pointCloud":
    case "gaussianSplat":
    case "skeleton":
    case "volume":
    case "molecule":
    case "graph":
      return "reality";
    default:
      return "solid";
  }
}

// ── Ports. Static per TYPE (so the UI shows consistent slots); projection fills the bindings per NODE. ────

const PORT = {
  mesh: {id:"mesh",name:"Mesh",type:"mesh" as PortType},
  target: {id:"target",name:"Target",type:"mesh" as PortType},
  profile: { id: "profile", name: "Profile", type: "profile" as PortType },
  profiles: { id: "profiles", name: "Profiles", type: "profile" as PortType },
  path: { id: "path", name: "Path", type: "profile" as PortType },
  base: { id: "base", name: "Base", type: "solid" as PortType },
  seed: { id: "seed", name: "Seed", type: "solid" as PortType },
  on: { id: "on", name: "On body", type: "solid" as PortType },
  basePlane: { id: "basePlane", name: "Base plane", type: "plane" as PortType },
  /**
   * THE CATCH-ALL REFERENCE PORT — every dependency the typed ports above do not claim: a fillet's
   * captured edges, a hole's face, a revolve's axis sketch, a sketch's pins and live projections.
   *
   * It exists so the projection is LOSSLESS. Without it, a real edge — and the pin/projection edges
   * are the ones EDA leans on hardest — would be in the document, drive evaluation order, and be
   * invisible in the dock, which is how a picture starts disagreeing with the model. It is drawn and
   * never written: a signature-matched topology handle cannot be re-derived from a bare wire.
   */
  refs: { id: "refs", name: "References", type: "any" as PortType },
} satisfies Record<string, Port>;

/** Declared INPUT ports for a feature type (matches what {@link featureInputs} may fill). */
function typedInputPortsFor(type: FeatureType): Port[] {
  switch (type) {
    case "meshModifier": return [PORT.mesh,PORT.target];
    case "sketch":
      return [PORT.on];
    case "extrude":
    case "revolve":
    case "coil":
    case "rib":
    case "sheetBase":
    case "frameMember":
      return [PORT.profile, PORT.base];
    case "sweep":
      return [PORT.profile, PORT.path, PORT.base];
    case "loft":
      return [PORT.profiles, PORT.base];
    case "box":
    case "cylinder":
    case "sphere":
    case "cone":
    case "import":
    case "externalPart":
      return [PORT.base];
    case "fillet":
    case "chamfer":
    case "shell":
    case "draft":
    case "hole":
    case "thread":
    case "offsetFaces":
    case "dome":
    case "wrapText":
    case "deleteFace":
    case "fullRound":
    case "sheetFlange":
    case "sheetHem":
    case "sheetConvert":
    case "sheetRefold":
    case "endCap":
    case "thicken":
    case "unfold":
    case "split":
      return [PORT.on];
    case "sheetFold":
    case "sheetForm":
      return [PORT.profile, PORT.on];
    case "combine":
      return [PORT.on];
    case "scale":
      return [PORT.seed, PORT.on];
    case "transform":
    case "linearPattern":
    case "circularPattern":
    case "mirror":
      return [PORT.seed];
    case "pathPattern":
      return [PORT.seed, PORT.path];
    case "datumPlane":
      return [PORT.basePlane];
    case "pcbTrace":
    case "copperPour":
      // `path` is the 0D rung — the sketch whose points this run passes through. It is `PORT.path`
      // rather than `PORT.profile` because a trace consumes POINTS, not a closed region.
      return [PORT.path];
    case "generateVia":
    case "platedHole":
      return [PORT.path];
    default:
      // meshBody / subdivBody / copyBody / reality primitives — no typed feature-ref inputs.
      return [];
  }
}

/**
 * Types whose features can carry NO reference at all: the parameter-only body (`makeHuman`), the two
 * mesh cages, and the six captured/reality primitives. They get no `refs` port, because a port that is
 * always empty is a port that teaches the reader something false about the domain.
 *
 * Everything else gets one. `featureGraphPortsAreComplete` in the test file holds this set to the
 * model rather than to this list: a type here whose features CAN depend on something would hide a real
 * edge from the dock while the rebuild still obeyed it.
 */
const REFERENCE_FREE_TYPES = new Set<FeatureType>([
  "makeHuman",
  "meshBody",
  "subdivBody",
  "pointCloud",
  "gaussianSplat",
  "skeleton",
  "volume",
  "molecule",
  "graph",
]);

/** Every INPUT port a feature type shows — the typed ones, plus {@link PORT.refs} where it can be used. */
function inputPortsFor(type: FeatureType): Port[] {
  const typed = typedInputPortsFor(type);
  return REFERENCE_FREE_TYPES.has(type) ? typed : [...typed, PORT.refs];
}

// ── Params: everything scalar/small on a feature that the node UI can show + edit. Refs become inputs;
//    bulky geometry arrays stay on the feature doc (never projected — the doc is the source of truth). ────

const STRUCT_KEYS = new Set(["id", "type", "name", "suppressed", "error"]);
/** Fields turned into INPUT bindings (or otherwise structural refs) — excluded from `params`. */
const REF_KEYS = new Set([
  "guide",
  "profile",
  "profiles",
  "path",
  "seedFeature",
  "sketch",
  "edges",
  "faces",
  "face",
  "edge",
  "upToFace",
  "plane",
  "axis",
  "base",
]);
/** Bulky geometry arrays — excluded from `params` (they live on the doc; the node dock never edits them). */
const BULKY_KEYS = new Set([
  "positions",
  "indices",
  "normals",
  "colors",
  "scales",
  "rotations",
  "sh",
  "controlPoints",
  "data",
  "nodePositions",
  "nodeSizes",
  "nodeColors",
  "nodeGroups",
  "edgeWeights",
  "elements",
  "bonds",
  "bondOrders",
  "chains",
  "cell",
  "parents",
  "radii",
  "nodeTypes",
]);

function paramsOf(feature: Feature): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(feature)) {
    if (STRUCT_KEYS.has(k) || REF_KEYS.has(k) || BULKY_KEYS.has(k) ||
        (feature.type === "meshModifier" && (k === "input" || k === "target"))) continue;
    params[k] = v;
  }
  return params;
}

// ── Input-binding extraction — the REAL edges, from `featureDependencies`. ───────────────────────────────

function bindTo(node: string): Wire {
  return wire(node, "out");
}

/** The ports a feature takes MANY upstreams on: channel sets (`on.1 … on.N`), one wire per channel. */
const CHANNEL_PORTS = new Set(["profiles", "on", "base", "refs"]);

/** One channel set's ports, one per upstream feature id, in order. */
function channels(port: string, ids: readonly string[]): GraphNode["inputs"] {
  const out: GraphNode["inputs"] = {};
  ids.forEach((id, i) => (out[variadicPortId(port, i + 1)] = bindTo(id)));
  return out;
}

/**
 * Build the `inputs` map for one feature — one binding per dependency, keyed by the port that owns it.
 *
 * TWO THINGS ARE GONE FROM HERE, and they were the same defect. There is no `orderIndexOf`: a binding
 * is no longer filtered to features "earlier in `order`", because there is no `order` and a reference
 * makes its target an ancestor by construction. And there is no `prevSolid` fallback: "the previous
 * solid" was an edge the document did not state, invented per-projection from a list position. It is
 * now `feature.consumes`, captured once when the feature was authored — which is exactly why moving
 * something in the left-hand list cannot change what it cuts.
 *
 * Every dependency lands SOMEWHERE. The typed ports take the ones they own; {@link PORT.refs} takes the
 * rest, so the picture and the model agree. A dependency on a feature that no longer exists is dropped
 * here — it is a dangling reference, and `danglingReferences` is the question that reports it.
 */
function featureInputs(feature: Feature, doc: ThreeDDocument): GraphNode["inputs"] {
  const inputs: GraphNode["inputs"] = {};
  const has = (id: string | undefined | null): id is string => !!id && !!doc.features[id];
  const f = feature as unknown as Record<string, unknown>;
  const claimed = new Set<string>();
  const claim = (id: string | undefined | null): string | null => {
    if (!has(id)) return null;
    claimed.add(id);
    return id;
  };

  if(feature.type === "meshModifier") {
    const input=claim(feature.input),target=claim(feature.target);
    inputs[PORT.mesh.id]=input?bindTo(input):null;
    inputs[PORT.target.id]=target?bindTo(target):null;
  }

  // profile / profiles / path — ProfileRefs point at a sketch feature (rib.sketch is a bare Id).
  const profileRef = f.profile as ProfileRef | undefined;
  if (feature.type === "rib") {
    const to = claim(f.sketch as string);
    inputs[PORT.profile.id] = to ? bindTo(to) : null;
  } else if (profileRef && "sketch" in profileRef) {
    const to = claim(profileRef.sketch);
    inputs[PORT.profile.id] = to ? bindTo(to) : null;
  }
  const profiles = f.profiles as ProfileRef[] | undefined;
  if (Array.isArray(profiles)) {
    // FAN-IN, and it is the real thing rather than an array parameter: several sketches on one port,
    // with nothing holding the members in a list.
    Object.assign(
      inputs,
      channels(
        PORT.profiles.id,
        profiles.map((p) => claim(p?.sketch)).filter((id): id is string => !!id),
      ),
    );
  }
  // `path` on a sweep / path-pattern / pcbTrace; `at` on a via or a plated hole. Same reference shape
  // (`{sketch, …}`) and the same port: the 0D rung a conductor is placed by.
  // A sweep's path may be a curve in space instead (`{curve}`): the same port.
  // A placed file's `path` is the file's path (a string), not a reference.
  const pathRef = (f.path ?? f.at) as ProfileRef | { curve: string } | string | undefined;
  if (pathRef && typeof pathRef === "object" && ("sketch" in pathRef || "curve" in pathRef)) {
    const to = claim("sketch" in pathRef ? pathRef.sketch : pathRef.curve);
    inputs[PORT.path.id] = to ? bindTo(to) : null;
  }

  // seed — pattern / mirror / transform reference the feature they replicate.
  if ("seedFeature" in f) {
    const to = claim(f.seedFeature as string);
    inputs[PORT.seed.id] = to ? bindTo(to) : null;
  }

  // datum plane offset base (may be a builtin plane id, which is NOT a feature — then null).
  if (feature.type === "datumPlane") {
    const to = claim(f.base as string);
    inputs[PORT.basePlane.id] = to ? bindTo(to) : null;
  }

  const ports = new Set(typedInputPortsFor(feature.type).map((p) => p.id));
  // THE BODY-STATE EDGE, stated by the document rather than guessed from a position. `on` is what a
  // modifier acts on; `base` is what a boolean combines into. Both read `consumes`, because both are
  // the same question ("which bodies does this see") asked of different feature families.
  const consumes = Array.isArray(f.consumes) ? (f.consumes as string[]) : [];
  const bodyState = consumes.map((id) => claim(id)).filter((id): id is string => !!id);
  if (feature.type === "sketch") {
    // A SKETCH's `on` port is the bodies it FOLLOWS — its pins and its live projections. That is the
    // one thing "On body" can honestly mean for a sketch, and drawing it is what makes the ambient
    // projected context visible in the dock instead of hidden two levels down inside the sketch.
    const followed = sketchDependencies((feature as unknown as { sketch: Sketch }).sketch)
      .map((id) => claim(id))
      .filter((id): id is string => !!id);
    Object.assign(inputs, channels(PORT.on.id, followed.sort()));
  } else if (ports.has(PORT.on.id)) Object.assign(inputs, channels(PORT.on.id, bodyState));
  if (ports.has(PORT.base.id)) {
    const op = f.operation as BooleanMode | undefined;
    Object.assign(inputs, channels(PORT.base.id, op && op !== "new" ? bodyState : []));
  }

  // Everything else the feature depends on — captured topology, a revolve's axis sketch, a sketch's
  // pins and live projections. Drawn so the dock is not missing edges the rebuild obeys.
  if (!REFERENCE_FREE_TYPES.has(feature.type)) {
    const rest = featureDependencies(feature).filter((id) => has(id) && !claimed.has(id));
    Object.assign(inputs, channels(PORT.refs.id, rest.sort()));
  }
  return inputs;
}

// ── Projection: feature graph → OpGraph ──────────────────────────────────────────────────────────────────

const LANE = 140;
const SLOT = 200;

/**
 * Longest-path depth per node — the layout the dock uses for x.
 *
 * A CONSEQUENCE of the graph, not a cause of anything. The old projection seeded `meta.x` from the
 * `order` index and then re-derived `order` by sorting on it, which made a canvas coordinate part of
 * the document model. Nothing reads x back now.
 */
function depths(doc: ThreeDDocument, ids: readonly string[]): Map<string, number> {
  const deps = new Map<string, string[]>();
  for (const id of ids) {
    const feature = doc.features[id];
    deps.set(id, feature ? featureDependencies(feature).filter((d) => !!doc.features[d]) : []);
  }
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const of = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a cycle: authoring refuses these; a stored one must not hang the dock
    visiting.add(id);
    let d = 0;
    for (const dep of deps.get(id) ?? []) d = Math.max(d, of(dep) + 1);
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const id of ids) of(id);
  return depth;
}

/**
 * Project the feature graph into an `OpGraph`: one {@link GraphNode} per feature (id = feature id,
 * type = feature type), every dependency as an input binding, `suppressed` → `disabled`, and a layout
 * derived from topological depth. Terminal `outputs` = the features nothing else references.
 *
 * Cheap enough to run every render (bulky geometry arrays are referenced, never copied); memoize on
 * `doc` identity at the call site.
 */
export function featureDocToOpGraph(doc: ThreeDDocument): OpGraph {
  // Presentation order decides only WHERE THINGS ARE DRAWN when several nodes share a depth. It cannot
  // reach a binding, and no evaluation path is downstream of this call.
  const ids = presentationOrder(doc);
  const depth = depths(doc, ids);
  const rowAt = new Map<number, number>();

  const nodes: Record<string, GraphNode> = {};
  const referenced = new Set<string>();

  ids.forEach((id, presentationIndex) => {
    const feature = doc.features[id];
    if (!feature) return;
    const d = depth.get(id) ?? 0;
    const row = rowAt.get(d) ?? 0;
    rowAt.set(d, row + 1);

    // A `generate` feature projects as a `gen:<modelId>` GenNode (ports from the merged gen OpDef); its
    // wired inputs come from `refs` (inputKey → upstream featureId), its scalar params + baked output ride
    // in `params`. Bypasses the FeatureType helpers (its type isn't a FeatureType).
    if (feature.type === "generate") {
      const gf = feature as GenerateFeature;
      // One map: scalar settings (and an inline-uploaded pin file) as literals, a wired pin as its wire.
      const genInputs: GraphNode["inputs"] = {
        modelId: gf.modelId,
        ...gf.params,
        ...(gf.provenance ? { [GEN_NODE_PROVENANCE_KEY]: gf.provenance } : {}),
      };
      for (const [key, ref] of Object.entries(gf.refs ?? {})) {
        const live = ref && doc.features[ref] ? ref : null;
        if (live) {
          genInputs[key] = bindTo(live);
          referenced.add(live);
        }
      }
      nodes[id] = {
        id,
        type: genNodeType(gf.modelId),
        label: gf.name,
        inputs: genInputs,
        ...(feature.suppressed ? { disabled: true } : {}),
        ...(feature.error ? { error: feature.error } : {}),
        meta: {
          x: d * SLOT,
          y: row * LANE,
          depth: d,
          presentationIndex,
          category: "Generate",
        },
      };
      return;
    }

    const inputs = featureInputs(feature, doc);
    for (const value of Object.values(inputs)) if (isWire(value)) referenced.add(value.wire.node);
    const category = categoryOf(feature.type);
    nodes[id] = {
      id,
      type: feature.type,
      label: feature.name,
      inputs: { ...paramsOf(feature), ...inputs },
      ...(feature.suppressed ? { disabled: true } : {}),
      ...(feature.error ? { error: feature.error } : {}),
      meta: {
        x: d * SLOT,
        y: row * LANE,
        depth: d,
        presentationIndex,
        category,
      },
    };
  });

  // Terminal outputs = features nothing downstream references (the result bodies).
  const outputs = ids.filter((id) => nodes[id] && !referenced.has(id));

  // The DAG does not stop at the last solid: append the document's STAGE GRAPH (group → resolution →
  // solver stages → output) so the dock shows where the geometry actually goes. That is a DIFFERENT
  // graph living on `doc.graph`, and this file must never conflate the two. See ./stage-projection.
  return mergeStageNodes(
    { id: `cad:${doc.id}`, nodes, outputs, meta: { domain: "cad", name: doc.name } },
    doc,
  );
}

// ── The synthetic registry: one OpDef per feature TYPE (ports + category; evaluate is a NO-OP). ───────────

const OUT_PORT_NAME: Record<string, string> = {
  profile: "Profile",
  plane: "Plane",
  mesh: "Mesh",
  reality: "Data",
  solid: "Body",
};

function primitiveDefaultParams(type: FeatureType): Record<string, unknown> {
  switch (type) {
    case "meshModifier": return {modifier: {kind: "displace", distance: 1}};
    case "box":
      return { center: [0, 0, 0], size: [20, 20, 20], operation: "new" };
    case "cylinder":
      return { center: [0, 0, 0], axis: [0, 0, 1], radius: 10, height: 20, operation: "new" };
    case "sphere":
      return { center: [0, 0, 0], radius: 10, operation: "new" };
    case "cone":
      return {
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius1: 10,
        radius2: 0,
        height: 20,
        operation: "new",
      };
    case "makeHuman":
      // Every slider centred, ethnicity uniform — MakeHuman's own neutral, not a house preset. There is
      // no preset table here on purpose: the eleven numbers ARE the description of a body, and a named
      // preset would be a second, drifting spelling of a point in that space.
      return { ...NEUTRAL_MACRO_PARAMETERS };
    default:
      return {};
  }
}

/**
 * Build the 3D feature registry — MODULE-STABLE: create it once and reuse. Each {@link OpDef} describes a
 * feature type's ports + category so the node dock renders slots, groups the add-menu, and colors headers.
 * `evaluate` is a deliberate no-op passthrough: 3D's geometry is produced by the OpenCASCADE WASM kernel's
 * rebuild, NOT by re-running the op-graph, so the node view shows structure (not previews) — expected +
 * correct for the 3D instance.
 */
export function create3DFeatureRegistry(genModels: readonly GenModelSpec[] = []): OpRegistry {
  const registry = createOpRegistry();
  for (const type of ALL_FEATURE_TYPES) {
    const outType = outputTypeOf(type);
    const ports = inputPortsFor(type);
    const def: OpDef = {
      type,
      category: categoryOf(type),
      inputs: ports.filter((p) => !CHANNEL_PORTS.has(p.id)),
      variadic: ports
        .filter((p) => CHANNEL_PORTS.has(p.id))
        .map((p) => ({ id: p.id, name: p.name, type: p.type })),
      outputs: [{ id: "out", name: OUT_PORT_NAME[outType] ?? "Out", type: outType }],
      ...(PARAM_SYNTHESIZABLE_TYPES.has(type)
        ? { defaultInputs: () => primitiveDefaultParams(type) }
        : {}),
      evaluate: () => ({}), // no-op — the WASM kernel owns the real rebuild.
    };
    registry.register(def);
  }
  // Merge the creative-model registry as runnable GenNodes (`gen:<modelId>` — image→splat, text→3D, …).
  // Their async Run lands a splat/mesh feature via the dock's `runNode` (see FeatureGraphDock).
  for (const def of genNodeOpDefs(genModels)) registry.register(def);
  // …and the STAGE node types (group / resolution / solver / couple / source / output), so the add-menu
  // can build the downstream half of the graph, not just the geometry half.
  registerStageOps(registry);
  return registry;
}

// ── Reverse map: op-graph edit → feature-doc edit (the FEATURE DOC stays the source of truth). ────────────

function shallowEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === "object") return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

/** Convert an ADDED param-synthesizable node into a Feature; null for any type needing a selection. */
function primitiveFeatureFromNode(id: string, node: GraphNode): Feature | null {
  if (!PARAM_SYNTHESIZABLE_TYPES.has(node.type as FeatureType)) return null;
  const p = { ...primitiveDefaultParams(node.type as FeatureType), ...literals(node) };
  const name = node.label ?? node.type;
  const operation = (p.operation as BooleanMode) ?? "new";
  const center = (p.center as Vec3) ?? [0, 0, 0];
  switch (node.type) {
    case "meshModifier": {
      const input = wireOf(node, "mesh"), target = wireOf(node, "target");
      return {id, name, type: "meshModifier", input: input ? input.node : "", target: target ? target.node : undefined, modifier: p.modifier as import("@commandagi/3d-core/mesh-modifiers").MeshModifierSpec};
    }
    case "box":
      return { id, name, type: "box", center, size: (p.size as Vec3) ?? [20, 20, 20], operation };
    case "cylinder":
      return {
        id,
        name,
        type: "cylinder",
        center,
        axis: (p.axis as Vec3) ?? [0, 0, 1],
        radius: (p.radius as number) ?? 10,
        height: (p.height as number) ?? 20,
        operation,
      };
    case "sphere":
      return { id, name, type: "sphere", center, radius: (p.radius as number) ?? 10, operation };
    case "cone":
      return {
        id,
        name,
        type: "cone",
        center,
        axis: (p.axis as Vec3) ?? [0, 0, 1],
        radius1: (p.radius1 as number) ?? 10,
        radius2: (p.radius2 as number) ?? 0,
        height: (p.height as number) ?? 20,
        operation,
      };
    case "makeHuman":
      return createMakeHumanFeature({
        id,
        name,
        params: p as unknown as Partial<MacroParameters>,
      });
    default:
      return null;
  }
}

/** Convert an ADDED `gen:<modelId>` node into a `GenerateFeature`; null if it isn't a gen node. Scalar
 *  params + wired refs come off the node; the node's output record travels with the feature, so a
 *  projection round trip does not turn a pinned result into an unpinned one. */
function generateFeatureFromNode(id: string, node: GraphNode): GenerateFeature | null {
  const modelId = genNodeModelId(node.type);
  if (!modelId) return null;
  const params: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(literals(node)))
    if (k !== "modelId" && k !== GEN_NODE_PROVENANCE_KEY) params[k] = v;
  const refs: Record<string, string> = {};
  for (const { port, wire: up } of wiresOf(node)) refs[port] = up.node;
  const provenance = genNodeRecord(node);
  return {
    id,
    name: node.label ?? modelId,
    type: "generate",
    modelId,
    params,
    ...(Object.keys(refs).length ? { refs } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

/** Param/ref diff for a `generate` feature — scalar param edits go INTO `feature.params` (nested),
 *  the output record → `feature.provenance`, and changed input bindings → `feature.refs`. */
function generatePatch(
  before: GraphNode,
  after: GraphNode,
  feature: GenerateFeature,
): Partial<GenerateFeature> {
  const patch: Partial<GenerateFeature> = {};
  const changedParams: Record<string, unknown> = {};
  const was = literals(before);
  for (const [k, v] of Object.entries(literals(after))) {
    if (k === "modelId" || k === GEN_NODE_PROVENANCE_KEY) continue;
    if (!shallowEqual(v, was[k])) changedParams[k] = v;
  }
  if (Object.keys(changedParams).length) patch.params = { ...feature.params, ...changedParams };
  const out = genNodeRecord(after);
  if (out && !shallowEqual(out, feature.provenance)) patch.provenance = out;
  // Ref reconnections: any input pin whose binding changed to a concrete existing feature.
  const refs: Record<string, string> = { ...(feature.refs ?? {}) };
  let refsChanged = false;
  for (const { port: key, wire: up } of wiresOf(after)) {
    const prev = wireOf(before, key);
    if (up.node !== prev?.node) {
      refs[key] = up.node;
      refsChanged = true;
    }
  }
  if (refsChanged) patch.refs = refs;
  return patch;
}

/**
 * Reference-port reconnections that map onto a feature's ref fields, and the BODY-STATE port.
 *
 * Every repoint is checked for a cycle FIRST, against the document as it stands, and refused with the
 * path named ({@link FeatureCycleError}). That is the authoring-time guarantee: an illegal reference
 * cannot be written, so the rebuild never has to report one as "that body does not exist".
 */
function refPatch(before: GraphNode, after: GraphNode, doc: ThreeDDocument): Partial<Feature> {
  const patch: Record<string, unknown> = {};
  const feature = doc.features[after.id];
  if (!feature) return patch;
  const single = (port: string): string | null | undefined => {
    const v = wireOf(after, port);
    const p = wireOf(before, port);
    // Only act when the wire CHANGED to a concrete, existing feature (disconnect → no-op).
    const to = v?.node;
    if (!to || to === p?.node || !doc.features[to]) return undefined;
    assertReferenceLegal(doc, after.id, to);
    return to;
  };

  if(feature.type === "meshModifier") {
    for(const [field,port] of [["input",PORT.mesh.id],["target",PORT.target.id]] as const) {
      const value=wireOf(after,port),previous=wireOf(before,port);
      if(JSON.stringify(value)===JSON.stringify(previous)) continue;
      if(value?.node) {
        if(!doc.features[value.node]) throw new Error("mesh modifier source is missing");
        assertReferenceLegal(doc,after.id,value.node);
        patch[field]=value.node;
      } else patch[field]=field === "input" ? "" : undefined;
    }
  }
  const f = feature as unknown as Record<string, unknown>;
  const profileTo = single(PORT.profile.id);
  if (profileTo) {
    if (feature.type === "rib") patch.sketch = profileTo;
    else if (f.profile) patch.profile = { ...(f.profile as ProfileRef), sketch: profileTo };
  }
  const pathTo = single(PORT.path.id);
  // A sweep's path names what is wired to it: a curve feature by `curve`, a sketch by `sketch`.
  if (pathTo && f.path) {
    const was = f.path as ProfileRef | { curve: string };
    patch.path =
      feature.type === "sweep" && doc.features[pathTo]?.type === "curve"
        ? { curve: pathTo }
        : { ...("sketch" in was ? was : {}), sketch: pathTo };
  }
  const seedTo = single(PORT.seed.id);
  if (seedTo && "seedFeature" in f) patch.seedFeature = seedTo;
  const baseTo = single(PORT.basePlane.id);
  if (baseTo && feature.type === "datumPlane") patch.base = baseTo;

  // THE BODY-STATE EDGE. `on` and `base` are the same question of two feature families, so they are
  // read as one set; a disconnect here is meaningful (it narrows what this feature sees) and is
  // therefore honoured, which is the one place the old "disconnect is a no-op" rule was wrong rather
  // than merely conservative.
  if (consumesBodyState(feature)) {
    const wired = (port: string): string[] | null => {
      const list = connectedBindings(after, port).map((b) => b.node);
      const was = connectedBindings(before, port).map((b) => b.node);
      if (list.length === was.length && list.every((id, i) => id === was[i])) return null;
      return list;
    };
    const next = wired(PORT.on.id) ?? wired(PORT.base.id);
    if (next) {
      const live = next.filter((id) => !!doc.features[id]);
      for (const to of live) assertReferenceLegal(doc, after.id, to);
      patch.consumes = live;
    }
  }
  return patch as Partial<Feature>;
}

/**
 * Apply an op-graph edit back onto the feature doc — PURE (returns a new `ThreeDDocument`, or the same one
 * when nothing meaningful changed). Diffs the edited graph (`after`) against the current projection
 * (`before`) and translates the diff into `document.ts` helper calls. See the file header for the exact
 * round-trip vs. no-op matrix. The store wires this into `usePublishEditorGraph`'s `mutate` as
 * `store.commitDoc(applyOpGraphEdit(doc, before, fn(before)))` — one undoable commit, one rebuild.
 */
export function applyOpGraphEdit(
  doc: ThreeDDocument,
  before: OpGraph,
  after: OpGraph,
): ThreeDDocument {
  let next = doc;

  // Removals — a node dropped from the graph deletes its feature.
  for (const id of Object.keys(before.nodes)) {
    if (!after.nodes[id] && next.features[id]) next = removeFeature(next, id);
  }

  // Additions — only parameter-only primitives (box/cylinder/sphere/cone) can be synthesized; every other
  // feature type needs a geometric selection the flat node graph can't express, so it's a no-op.
  for (const id of Object.keys(after.nodes)) {
    if (before.nodes[id] || next.features[id]) continue;
    const node = after.nodes[id];
    if (isStageNode(node)) continue; // a stage node is routing, not geometry — applyStageEdit owns it.
    // A dropped-in GenNode (`gen:<modelId>`) → a `generate` feature; else a parameter-only primitive.
    const feature =
      node && (generateFeatureFromNode(id, node) ?? primitiveFeatureFromNode(id, node));
    if (feature) next = addFeature(next, feature);
  }

  // Per surviving node: param edits, suppress toggle, and reference-port reconnections.
  for (const id of Object.keys(after.nodes)) {
    const b = before.nodes[id];
    const a = after.nodes[id];
    if (!a || !b || !next.features[id]) continue;

    const existing = next.features[id]!;
    // `generate` features nest their scalar params + refs — route through the dedicated diff.
    if (existing.type === "generate") {
      const patch = generatePatch(b, a, existing as GenerateFeature);
      if (!!a.disabled !== !!b.disabled) patch.suppressed = !!a.disabled;
      if (Object.keys(patch).length) next = updateFeature(next, id, patch as Partial<Feature>);
      continue;
    }

    const patch: Record<string, unknown> = {};
    const was = literals(b);
    for (const [k, v] of Object.entries(literals(a))) {
      if (!shallowEqual(v, was[k])) patch[k] = v;
    }
    if (!!a.disabled !== !!b.disabled) patch.suppressed = !!a.disabled;
    Object.assign(patch, refPatch(b, a, next));

    if (Object.keys(patch).length) next = updateFeature(next, id, patch as Partial<Feature>);
  }

  // NO `moveNode`. `reorderByX` used to re-derive `order` by sorting on each node's canvas x — which
  // made a layout coordinate part of the document, and made a drag in the dock a semantic edit with no
  // way to refuse an illegal one. Rearranging the left-hand LIST is `movePresentation`; dragging a node
  // sideways is now what it looks like, a layout gesture, and means nothing here.
  // The downstream half — group membership, resolution routing, solver order, output taps — lands on
  // `doc.graph`. Returns the doc untouched when the stage half didn't change.
  next = applyStageEdit(next, before, after);
  return next;
}
