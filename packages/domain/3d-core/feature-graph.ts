/**
 * THE FEATURE GRAPH — the model. The left-hand feature list is a projection of it.
 *
 * A 3D document was once a `features` Record plus an `order` array, and the rebuild walked that array.
 * That made a total sequence the source of truth for a structure that is a DAG, with three
 * consequences that no amount of care inside a projection could fix:
 *
 *   1. Two features with no dependency between them were given an order anyway, so every reorder was
 *      a claim about a dependency that might not exist, and a real dependency violation was only
 *      caught by whether the rebuild happened to fail.
 *   2. Fan-in was unrepresentable: one op consuming several sketches had to be one feature holding a
 *      list, which is fan-in modelled as a parameter.
 *   3. "Prior" meant a list index, so a reference's validity depended on where a UI list had put it.
 *
 * Here "prior" means ANCESTOR, and because a reference IS an edge, referencing a body MAKES it an
 * ancestor. So reordering the presentation list cannot break a reference at all; the only failures
 * are DELETE and CYCLE, and both are named.
 *
 * ── The one thing this module exists to keep true ────────────────────────────────────────────────
 * **Evaluation may not read the presentation order.** {@link evaluationOrder} takes `doc.features`
 * and nothing else; it never touches `doc.presentation`. A "stable order" field the rebuild consults
 * is the defect, not the fix — it is the timeline back again under a new name. The tie-break is the
 * feature ID, which is intrinsic to the document and cannot be moved by a UI gesture.
 *
 * ── Where the edges come from ────────────────────────────────────────────────────────────────────
 * Three sources, and the third is the one a `featureInputs`-style top-level scan misses:
 *
 *   • DECLARED REFS — `profile`/`profiles`/`path`/`sketch`/`seedFeature`/`base`/`axis`, the topology
 *     selections (`edges`/`faces`/`face`/`edge`/`upToFace`/`plane`), and a `generate` node's `refs`.
 *   • BODY STATE — {@link Feature.consumes}. A modifier, a boolean and a whole-document `combine`
 *     read the body set their ancestors produced. A timeline supplied that implicitly as "whatever
 *     came before"; here it is captured ONCE, at authoring time, as an explicit edge.
 *   • NESTED SKETCH REFS — `sketch.points[].pin.target` and `sketch.projections[].feature`. These are
 *     real dependencies that live two levels down inside a `SketchFeature`, and they are exactly the
 *     ones EDA leans on hardest. Under the old model the projection stayed acyclic by filtering to
 *     features EARLIER IN `order` — i.e. by the very thing being deleted. Miss them and the DAG is
 *     silently wrong for pinned sketches.
 *
 * This module is kernel-free and UI-free on purpose: the rebuild, the agent tools, the api and the
 * headless eval all need to ask "what does this depend on" without a WASM kernel anywhere near them.
 */
import type { Id } from "./ids";
import { sketchPinDependencies } from "./sketch/pins";
import type { Sketch } from "./sketch/types";
import { isTopoSelector } from "./types";
import type {
  AxisRef,
  Feature,
  FeatureGroup,
  FeatureType,
  PlaneRef,
  PointRef,
  ProfileRef,
  ThreeDDocument,
  TopoQuery,
  TopoTarget,
} from "./types";

// ── Refusals. Both name what failed; neither is a nearest fit. ──────────────────────────────────

/** An edge that would close a loop. `path` runs from the offending feature back around to itself. */
export class FeatureCycleError extends Error {
  readonly path: Id[];
  constructor(path: Id[], names?: (id: Id) => string) {
    const label = (id: Id) => names?.(id) ?? id;
    super(
      `This reference would close a loop: ${path.map(label).join(" → ")}. ` +
        `A feature cannot depend on something that depends on it.`,
    );
    this.name = "FeatureCycleError";
    this.path = path;
  }
}

/**
 * A presentation move that would put a feature on the wrong side of a real dependency.
 *
 * The document is NOT changed by a refused move — the reference is intact and stays intact, because
 * a projection has no power to change edges. What is refused is the VIEW: a list that showed a
 * feature above something it consumes would be lying about the graph.
 */
export class FeatureOrderError extends Error {
  readonly feature: Id;
  readonly dependency: Id;
  /** `"before"`: the move would place `feature` before something it depends on. */
  readonly direction: "before" | "after";
  constructor(
    feature: Id,
    dependency: Id,
    direction: "before" | "after",
    names?: (id: Id) => string,
  ) {
    const label = (id: Id) => names?.(id) ?? id;
    super(
      direction === "before"
        ? `${label(feature)} cannot be shown above ${label(dependency)} — it depends on it.`
        : `${label(feature)} cannot be shown below ${label(dependency)} — that depends on it.`,
    );
    this.name = "FeatureOrderError";
    this.feature = feature;
    this.dependency = dependency;
    this.direction = direction;
  }
}

const nameOf =
  (doc: ThreeDDocument) =>
  (id: Id): string =>
    doc.features[id]?.name ?? id;

// ── What a feature IS, for the purposes of the graph ────────────────────────────────────────────

/** Feature types that PRODUCE or MODIFY a body — the ones a body-state consumer can be reading. */
export const BODY_PRODUCING_TYPES: ReadonlySet<FeatureType> = new Set<FeatureType>([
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
  "trimSurface",
  "untrimSurface",
  "extendSurface",
  "stitch",
  "replaceFace",
  "offsetSurface",
  "split",
  "scale",
  "dome",
  "wrapText",
  "deleteFace",
  "fullRound",
  "sheetBase",
  "sheetConvert",
  "sheetRefold",
  "sheetFlange",
  "sheetHem",
  "sheetFold",
  "sheetForm",
  "unfold",
  "frameMember",
  "endCap",
  "copyBody",
  "transform",
  "linearPattern",
  "circularPattern",
  "pathPattern",
  "mirror",
  "combine",
  "subdivBody",
  "meshBody",
  "meshModifier",
  // Band ④ and band ②: a conductor and a barrel are ORDINARY bodies. There is no copper geometry
  // type, so nothing downstream may special-case them.
  "pcbTrace",
  "copperPour",
  "generateVia",
  "platedHole",
]);

/**
 * Feature types that READ the body set their ancestors produced, regardless of what they declare.
 *
 * A fillet resolves its edges across the bodies that exist; a `combine` fuses all of them; a `scale`
 * scales every one. That read is a dependency on every one of those producers, and a document that
 * does not say so is a document whose evaluation order is decided by whatever list it was stored in.
 */
export const BODY_CONSUMING_TYPES: ReadonlySet<FeatureType> = new Set<FeatureType>([
  "fillet",
  "chamfer",
  "shell",
  "draft",
  "hole",
  "thread",
  "offsetFaces",
  "thicken",
  "trimSurface",
  "untrimSurface",
  "extendSurface",
  "stitch",
  "replaceFace",
  "offsetSurface",
  // A construction axis or point reads the bodies' edges and faces (its place is the rebuild's).
  "datumAxis",
  "datumPoint",
  "split",
  "scale",
  "dome",
  "wrapText",
  "deleteFace",
  "fullRound",
  "sheetConvert",
  "sheetRefold",
  "sheetFlange",
  "sheetHem",
  "sheetFold",
  "sheetForm",
  "unfold",
  "endCap",
  "combine",
  "copyBody",
  "mirror",
  // A plated hole DRILLS the board on its way to being a terminal — that read of the body set is a
  // real dependency. A via barrel plates a hole the board already has and consumes no body state.
  "platedHole",
  // A pattern's copies and a moved copy COMBINE into the bodies that exist: a pattern of a cut seed cuts every body
  // there is. The seed it names is one edge; the body set it reads is a second. Without it a pattern ran as soon as
  // its seed had, before a body written between the two.
  "linearPattern",
  "circularPattern",
  "pathPattern",
  "transform",
]);

/** Whether this feature contributes a body to the document's body set. */
export function producesBody(feature: Feature): boolean {
  return BODY_PRODUCING_TYPES.has(feature.type);
}

/**
 * Whether this feature reads the running body set — by TYPE, or because it is a boolean
 * (`operation` other than `"new"` fuses/cuts/intersects against what is already there).
 */
export function consumesBodyState(feature: Feature): boolean {
  if (BODY_CONSUMING_TYPES.has(feature.type)) return true;
  // A construction plane through edges, faces or corners reads the bodies; an offset or a midplane reads planes only.
  if (feature.type === "datumPlane") return !!feature.method && feature.method !== "offset" && feature.method !== "midplane";
  const op = (feature as unknown as Record<string, unknown>).operation;
  return typeof op === "string" && op !== "new" && op !== "union";
}

const PATTERN_TYPES: ReadonlySet<string> = new Set(["linearPattern", "circularPattern", "pathPattern"]);

/**
 * The bodies a feature that names no `consumes` acts on: `bodies` (the ones made before it). A pattern acts on what the
 * feature it repeats acts on, so a pattern of a cut of one body cuts that body only.
 */
export function defaultConsumes(feature: Feature, features: Record<Id, Feature | undefined>, bodies: readonly Id[]): Id[] {
  const seedId = PATTERN_TYPES.has(feature.type) ? (feature as { seedFeature?: Id }).seedFeature : undefined;
  const seed = seedId ? features[seedId] : undefined;
  return seed?.consumes?.length ? [...seed.consumes] : [...bodies];
}

/**
 * A DOCUMENT IN CODE STATES BODY STATE BY ITS ORDER. A feature that reads the body set and names no `consumes`
 * follows every body-producing feature written before it (`presentation.order`: the order of the file's elements).
 *
 * The reader of a document's graph calls this once (`graph-body.ts` `threeDFromGraph`), so the document in memory
 * holds each edge explicitly and {@link evaluationOrder} still reads `doc.features` and nothing else. Without it a
 * hand-written part evaluated in id order: a `hole` ran before the plate it drills and failed with "face not found".
 *
 * The walk is {@link presentationOrder} over the edges the file states, so an edge added here never closes a loop:
 * every added edge points backwards in an order that already satisfies the stated ones. A feature the file's order
 * does not list gets no edge. A feature that names `consumes` (also `[]`) keeps what it names.
 */
export function withWrittenBodyState(doc: ThreeDDocument): ThreeDDocument {
  const written = new Set(doc.presentation?.order ?? []);
  if (written.size === 0) return doc;
  const producers: Id[] = [];
  let features: Record<Id, Feature> | null = null;
  for (const id of presentationOrder(doc)) {
    const f = doc.features[id];
    if (!f) continue;
    if (consumesBodyState(f) && written.has(id) && f.consumes === undefined && producers.length) {
      features ??= { ...doc.features };
      features[id] = { ...f, consumes: defaultConsumes(f, features, producers) } as Feature;
    }
    if (producesBody(f)) producers.push(id);
  }
  return features ? { ...doc, features } : doc;
}

// ── Edge extraction ─────────────────────────────────────────────────────────────────────────────

function pushTopo(out: Set<Id>, ref: TopoTarget | undefined | null): void {
  if (isTopoSelector(ref)) pushQuery(out, ref.select);
  else if (ref?.feature) out.add(ref.feature);
}

/** A query names a feature where it asks what that feature made (`createdBy`), at any depth. */
function pushQuery(out: Set<Id>, q: TopoQuery | undefined | null): void {
  if (!q || typeof q !== "object") return;
  if (typeof q.createdBy === "string" && q.createdBy) out.add(q.createdBy);
  pushQuery(out, q.ofFace);
  pushQuery(out, q.not);
  if (Array.isArray(q.any)) for (const sub of q.any) pushQuery(out, sub);
}

function pushPlane(out: Set<Id>, plane: PlaneRef | undefined | null): void {
  if (plane && plane.type === "face") pushTopo(out, plane.ref);
  // A `{type:"datum"}` PlaneRef names a plane id. A DATUM-PLANE FEATURE has that id too, so it is an
  // edge; a builtin (XY/XZ/YZ) is not a feature and is filtered out by `featureEdges`.
  if (plane && plane.type === "datum") out.add(plane.plane);
  // An UNWRAP plane is an atlas over a SET of faces, and every one of those faces is a reference —
  // so it is a dependency edge, exactly like the single face a `{type:"face"}` sketch sits on. The
  // domain is carried inline for this reason: an id into a side table would be a reference
  // `featureDependencies` (which reads a feature and nothing else) could not see. A chart with no
  // `source` is a purely analytic surface nobody selected, and depends on nothing.
  if (plane && plane.type === "unwrap")
    for (const chart of plane.domain.charts) pushTopo(out, chart.source);
}

function pushAxis(out: Set<Id>, axis: AxisRef | undefined | null): void {
  if (!axis) return;
  if (axis.type === "sketchLine") out.add(axis.sketch);
  else if (axis.type === "edge") pushTopo(out, axis.ref);
  else if (axis.type === "datum") out.add(axis.axis);
}

function pushPoint(out: Set<Id>, point: PointRef | undefined | null): void {
  if (!point || typeof point !== "object") return;
  if (point.type === "datum") out.add(point.point);
  else if (point.type === "vertex") pushTopo(out, point.ref);
}

function pushProfile(out: Set<Id>, ref: ProfileRef | undefined | null): void {
  if (ref && typeof ref === "object" && typeof ref.sketch === "string") out.add(ref.sketch);
}

/**
 * The feature ids a SKETCH follows through its pins and live projections.
 *
 * Re-exported through this module rather than reached for directly, because the point of the arc is
 * that there is ONE place that answers "what does this depend on".
 */
export function sketchDependencies(sketch: Sketch): Id[] {
  return sketchPinDependencies(sketch);
}

/**
 * Every feature id `feature` depends on — the raw edge set, before any check that the targets exist.
 *
 * Deduplicated, and in no particular order: an edge set is a set. Callers that need determinism sort
 * it themselves (see {@link featureEdges}).
 */
export function featureDependencies(feature: Feature): Id[] {
  const out = new Set<Id>();
  const f = feature as unknown as Record<string, unknown>;

  // The explicit body-state edge — what a timeline supplied as "whatever came before".
  const consumes = f.consumes;
  if (Array.isArray(consumes)) for (const id of consumes) if (typeof id === "string") out.add(id);

  if(feature.type === "meshModifier") {
    if(typeof feature.input === "string" && feature.input) out.add(feature.input);
    if(typeof feature.target === "string" && feature.target) out.add(feature.target);
  }

  // Declared refs.
  pushProfile(out, f.profile as ProfileRef | undefined);
  if (Array.isArray(f.profiles)) for (const p of f.profiles as ProfileRef[]) pushProfile(out, p);
  pushProfile(out, f.path as ProfileRef | undefined);
  // A sweep along a curve in space names the curve feature; a sweep's guide is one too.
  const curvePath = f.path as { curve?: unknown } | undefined;
  if (curvePath && typeof curvePath.curve === "string" && curvePath.curve) out.add(curvePath.curve);
  if (feature.type === "sweep" && typeof f.guide === "string" && f.guide) out.add(f.guide);
  pushAxis(out, f.axis as AxisRef | undefined);
  pushAxis(out, f.rotateAxis as AxisRef | undefined);
  if (typeof f.seedFeature === "string" && f.seedFeature) out.add(f.seedFeature);
  // A CONDUCTOR PATH — `{sketch, points}` on a `pcbTrace`'s `path` (covered by `f.path` above) and on
  // a via's or plated hole's `at`. The 0D rung is a reference into a sketch, so it is an edge.
  pushProfile(out, f.at as ProfileRef | undefined);
  // COPPER LAYER PLANES. A conductor is drawn on a layer's datum plane and a barrel touches several;
  // each is a reference and therefore an edge, which is what makes the layer generator's planes
  // ancestors of everything laid out on them.
  const layer = f.layer as { plane?: unknown } | undefined;
  if (layer && typeof layer.plane === "string") out.add(layer.plane);
  if (Array.isArray(f.layers)) {
    for (const l of f.layers as { plane?: unknown }[]) if (l && typeof l.plane === "string") out.add(l.plane);
  }
  // A placed component's footprint names the planes its pads land on — the same edge, one level in.
  const footprint = f.footprint as { layers?: { plane?: unknown }[] } | undefined;
  if (footprint && Array.isArray(footprint.layers)) {
    for (const l of footprint.layers) if (l && typeof l.plane === "string") out.add(l.plane);
  }

  // `rib.sketch` is a bare feature id; `wrapText.sketch` is an inline Sketch — the type discriminates.
  if (typeof f.sketch === "string" && f.sketch) out.add(f.sketch);
  // `datumPlane.base` is a plane id (a datum-plane FEATURE, or a builtin that gets filtered out).
  if (feature.type === "datumPlane" && typeof f.base === "string") out.add(f.base);
  if (feature.type === "datumPlane" && typeof f.base2 === "string") out.add(f.base2);
  // Construction features: the points, the second edge and the second and third planes they go through.
  for (const k of ["point", "point2", "point3"]) pushPoint(out, f[k] as PointRef | undefined);
  pushTopo(out, f.edge2 as TopoTarget | undefined);
  pushPlane(out, f.plane2 as PlaneRef | undefined);
  pushPlane(out, f.plane3 as PlaneRef | undefined);
  // A surface tool's own planes (a trim's tool).
  pushPlane(out, f.tool as PlaneRef | undefined);

  // Topology selections — a signature-matched handle that also names the feature whose body holds it.
  if (Array.isArray(f.edges)) for (const e of f.edges as TopoTarget[]) pushTopo(out, e);
  if (Array.isArray(f.faces)) for (const c of f.faces as TopoTarget[]) pushTopo(out, c);
  pushTopo(out, f.face as TopoTarget | undefined);
  pushTopo(out, f.edge as TopoTarget | undefined);
  pushTopo(out, f.upToFace as TopoTarget | undefined);
  pushPlane(out, f.plane as PlaneRef | undefined);

  // A `generate` node's wired inputs.
  if (feature.type === "generate" && f.refs && typeof f.refs === "object") {
    for (const ref of Object.values(f.refs as Record<string, string>))
      if (typeof ref === "string" && ref) out.add(ref);
  }

  // THE NESTED HALF. `SketchPin.target.feature` and `SketchProjection.feature` are two levels down
  // inside a SketchFeature and are invisible to any top-level field scan. They are the dependencies
  // EDA leans on hardest, and the old projection stayed acyclic around them only by filtering on
  // `order` — the thing this module replaces.
  if (feature.type === "sketch") {
    for (const id of sketchDependencies((feature as unknown as { sketch: Sketch }).sketch))
      out.add(id);
  }

  out.delete(feature.id); // a self-edge is never information
  return [...out];
}

/**
 * The document's adjacency map: feature id → the ids it depends on, filtered to features that
 * actually EXIST and sorted so every derived order is deterministic.
 *
 * A dependency on something that is gone is a DANGLING reference, not an edge. It is dropped here
 * (there is nothing to order against) and reported by the rebuild, which is the only layer that can
 * say what the user lost. {@link danglingReferences} is the question asked directly.
 */
export function featureEdges(doc: ThreeDDocument): Map<Id, Id[]> {
  const edges = new Map<Id, Id[]>();
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature) continue;
    edges.set(
      id,
      featureDependencies(feature)
        .filter((dep) => !!doc.features[dep])
        .sort(),
    );
  }
  return edges;
}

/**
 * Every reference this document makes to a feature that is not in it — `{ from, missing }` pairs.
 *
 * A DATUM PLANE id is not a missing feature: a `{type:"datum"}` `PlaneRef` names a plane, which is a
 * `datumPlane` FEATURE when the user made one and one of the three base planes otherwise. Both are
 * references and both belong in the edge set; only the first is a feature, and `doc.planes` is what
 * separates them.
 */
export function danglingReferences(doc: ThreeDDocument): { from: Id; missing: Id }[] {
  const out: { from: Id; missing: Id }[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature) continue;
    for (const dep of featureDependencies(feature).sort())
      if (!doc.features[dep] && !doc.planes?.[dep]) out.push({ from: id, missing: dep });
  }
  return out;
}

// ── Order ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Kahn's algorithm over `edges`, taking the ready node that comes FIRST in `prefer` (then by id).
 *
 * `prefer` is how the presentation list expresses a saved arrangement without ever being able to
 * produce an inadmissible list: it steers the choice among nodes that are ALREADY ready, and a node
 * is only ready once every dependency of it has been emitted.
 */
function linearise(edges: Map<Id, Id[]>, prefer?: readonly Id[]): { order: Id[]; stuck: Id[] } {
  const rank = new Map<Id, number>();
  prefer?.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const remaining = new Map<Id, Set<Id>>();
  for (const [id, deps] of edges) remaining.set(id, new Set(deps));

  const order: Id[] = [];
  const emitted = new Set<Id>();
  const AFTER_EVERYTHING = Number.MAX_SAFE_INTEGER;
  for (;;) {
    let pick: Id | null = null;
    let pickRank = Infinity;
    for (const [id, deps] of remaining) {
      let ready = true;
      for (const dep of deps)
        if (!emitted.has(dep)) {
          ready = false;
          break;
        }
      if (!ready) continue;
      const r = rank.get(id) ?? AFTER_EVERYTHING;
      if (pick === null || r < pickRank || (r === pickRank && id < pick)) {
        pick = id;
        pickRank = r;
      }
    }
    if (pick === null) break;
    remaining.delete(pick);
    emitted.add(pick);
    order.push(pick);
  }
  return { order, stuck: [...remaining.keys()].sort() };
}

/**
 * THE ORDER EVALUATION USES. A topological linearisation of the dependency graph, tie-broken by the
 * order of `doc.features`: the order of the file (docs/formats.md § a 3D document as it is built).
 *
 * It reads `doc.features` and NOTHING ELSE — in particular not `doc.presentation`. That is the whole
 * invariant of L1: if the rebuild can see where a UI list put something, the list is the model
 * again. The file's order is intrinsic to the document (the graph keeps it), so two independent
 * features have a stable evaluation order that no presentation choice can influence: three placed
 * parts are built, listed and exported in the order the file places them.
 *
 * Features caught in a cycle are appended, in id order, AFTER everything that could be ordered — the
 * rebuild still runs them and still reports what they do, rather than the document vanishing. Ask
 * {@link findFeatureCycle} for the loop itself; authoring is supposed to have refused it already.
 */
export function evaluationOrder(doc: ThreeDDocument): Id[] {
  const { order, stuck } = linearise(featureEdges(doc), Object.keys(doc.features));
  return stuck.length ? [...order, ...stuck] : order;
}

/** The evaluation order as features, skipping ids the map does not hold. */
export function evaluationSequence(doc: ThreeDDocument): Feature[] {
  const out: Feature[] = [];
  for (const id of evaluationOrder(doc)) {
    const f = doc.features[id];
    if (f) out.push(f);
  }
  return out;
}

/**
 * THE ORDER THE LEFT-HAND LIST SHOWS. Also a topological linearisation — but steered by the saved
 * arrangement in `doc.presentation.order`, and by feature GROUPS.
 *
 * It is always admissible by construction, because the preference only chooses among features whose
 * dependencies have all been placed. So a saved arrangement that has gone stale (an edge was added
 * under it) degrades to "as close to what you asked for as the graph allows" rather than to a list
 * that lies about the graph.
 *
 * Grouping is what lets a PCB show its four bands — base objects, terminal producers, trace
 * sketches, conductors — as bands rather than as an accident of authoring sequence. A group is
 * expressed as a preference (its members adjacent), never as a constraint: a group whose members are
 * separated by a real dependency is shown split, because the dependency is the truth.
 */
export function presentationOrder(doc: ThreeDDocument): Id[] {
  const prefer = presentationPreference(doc);
  const { order, stuck } = linearise(featureEdges(doc), prefer);
  return stuck.length ? [...order, ...stuck] : order;
}

/**
 * The presentation preference list: the saved arrangement, expanded through groups, then the file's order for what
 * the arrangement does not name.
 */
function presentationPreference(doc: ThreeDDocument): Id[] {
  const saved = doc.presentation?.order ?? [];
  const groups = doc.presentation?.groups ?? [];
  if (groups.length === 0) return [...saved.filter((id) => !!doc.features[id]), ...Object.keys(doc.features)];

  const groupOf = new Map<Id, number>();
  groups.forEach((g, i) => {
    for (const m of g.members) if (!groupOf.has(m)) groupOf.set(m, i);
  });
  // Walk the saved arrangement; the first time a grouped member appears, pull its whole group in.
  const seen = new Set<Id>();
  const out: Id[] = [];
  const push = (id: Id) => {
    if (seen.has(id) || !doc.features[id]) return;
    seen.add(id);
    out.push(id);
  };
  const seq = [...saved, ...Object.keys(doc.features)];
  for (const id of seq) {
    const g = groupOf.get(id);
    if (g === undefined) push(id);
    else for (const m of groups[g]!.members) push(m);
  }
  // Any grouped member the arrangement never mentioned still belongs beside its peers.
  for (const g of groups) for (const m of g.members) push(m);
  return out;
}

/** The presentation order as features, skipping ids the map does not hold. */
export function featureList(doc: ThreeDDocument): Feature[] {
  const out: Feature[] = [];
  for (const id of presentationOrder(doc)) {
    const f = doc.features[id];
    if (f) out.push(f);
  }
  return out;
}

/** One contiguous run of {@link featureList}, and the presentation group it belongs to. */
export interface FeatureBand {
  /** The group, or `null` for features no group claims. */
  group: FeatureGroup | null;
  features: Feature[];
}

/**
 * {@link featureList}, CUT INTO THE BANDS A FEATURE LIST ACTUALLY DRAWS.
 *
 * `withPresentationGroups` keeps a group's members adjacent and `presentationOrder` linearises them,
 * but until this existed nothing turned that adjacency back into a HEADER: `ui/ui/FeatureTree.tsx`
 * emitted five hard-coded labels and never read `doc.presentation.groups`, so a document could carry
 * four bands and render as one undifferentiated list. W7/W8's clause 1 is "the four bands RENDER as
 * bands", and a writer with no reader does not meet it.
 *
 * A band whose members the graph SEPARATES comes back as two runs with the same group, deliberately:
 * `pcb-bands.ts` states that "a band whose members are separated by a real dependency is shown
 * SPLIT, because the dependency is the truth", and merging the runs here would hide exactly that.
 */
export function bandedFeatureList(doc: ThreeDDocument): FeatureBand[] {
  const groups = doc.presentation?.groups ?? [];
  const groupOf = new Map<Id, FeatureGroup>();
  for (const group of groups) for (const member of group.members) groupOf.set(member, group);
  const out: FeatureBand[] = [];
  for (const feature of featureList(doc)) {
    const group = groupOf.get(feature.id) ?? null;
    const last = out[out.length - 1];
    if (last && last.group === group) last.features.push(feature);
    else out.push({ group, features: [feature] });
  }
  return out;
}

// ── Ancestry, cycles, and the two refusals ──────────────────────────────────────────────────────

/** Every feature reachable by following `id`'s dependencies — what "prior to `id`" MEANS. */
export function featureAncestors(doc: ThreeDDocument, id: Id): Set<Id> {
  return ancestorsIn(featureEdges(doc), id);
}

/** `id`'s ancestors in a graph's edges (dependent → its dependencies). */
function ancestorsIn(edges: ReadonlyMap<Id, Iterable<Id>>, id: Id): Set<Id> {
  const seen = new Set<Id>();
  const stack = [...(edges.get(id) ?? [])];
  while (stack.length) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const dep of edges.get(next) ?? []) stack.push(dep);
  }
  return seen;
}

/** Every feature that (transitively) depends on `id` — what a delete would break. */
export function featureDescendants(doc: ThreeDDocument, id: Id): Set<Id> {
  const edges = featureEdges(doc);
  const dependents = new Map<Id, Id[]>();
  for (const [from, deps] of edges)
    for (const dep of deps) dependents.set(dep, [...(dependents.get(dep) ?? []), from]);
  const seen = new Set<Id>();
  const stack = [...(dependents.get(id) ?? [])];
  while (stack.length) {
    const next = stack.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const d of dependents.get(next) ?? []) stack.push(d);
  }
  return seen;
}

/** A path proving `from` already reaches `to`, or null. Used to name the loop an edge would close. */
function pathTo(edges: Map<Id, Id[]>, from: Id, to: Id): Id[] | null {
  const prev = new Map<Id, Id>();
  const seen = new Set<Id>([from]);
  const queue: Id[] = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === to && at !== from) break;
    for (const dep of edges.get(at) ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      prev.set(dep, at);
      if (dep === to) {
        const path = [to];
        let cur = to;
        while (prev.has(cur)) {
          cur = prev.get(cur)!;
          path.unshift(cur);
        }
        return path;
      }
      queue.push(dep);
    }
  }
  return null;
}

/**
 * The loop an edge `from → to` would close, or null when it is legal.
 *
 * THE QUESTION AUTHORING ASKS BEFORE IT WRITES. A body built from a sketch cannot be projected back
 * into that same sketch, and the user's mental model ("it's right there on screen") gives them no way
 * to see why — so the refusal has to name the path.
 */
export function referenceWouldCycle(doc: ThreeDDocument, from: Id, to: Id): Id[] | null {
  if (from === to) return [from, to];
  const back = pathTo(featureEdges(doc), to, from);
  return back ? [from, ...back] : null;
}

/** {@link referenceWouldCycle}, as a refusal. Throws {@link FeatureCycleError} naming the path. */
export function assertReferenceLegal(doc: ThreeDDocument, from: Id, to: Id): void {
  const cycle = referenceWouldCycle(doc, from, to);
  if (cycle) throw new FeatureCycleError(cycle, nameOf(doc));
}

/** A cycle already present in the document, or null. Authoring should have made this unreachable. */
export function findFeatureCycle(doc: ThreeDDocument): Id[] | null {
  const edges = featureEdges(doc);
  const { stuck } = linearise(edges);
  if (stuck.length === 0) return null;
  const start = stuck[0]!;
  for (const dep of edges.get(start) ?? []) {
    const back = pathTo(edges, dep, start);
    if (back) return [start, ...back];
  }
  return [start, start];
}

// ── Presentation edits ──────────────────────────────────────────────────────────────────────────

export interface PresentationBounds {
  /** The earliest index this feature may occupy, and the dependency that sets it (null when 0). */
  min: number;
  minBlockedBy: Id | null;
  /** The latest index this feature may occupy, and the dependent that sets it (null when last). */
  max: number;
  maxBlockedBy: Id | null;
}

/**
 * How far a feature may move in the presentation list, and WHAT stops it at each end.
 *
 * Note what this is not: a claim that moving further would break something. It cannot — a reference
 * is an edge and a list has no power over edges. It is a claim that a list showing the feature there
 * would be a list that does not describe this graph.
 */
export function presentationBounds(doc: ThreeDDocument, id: Id): PresentationBounds {
  const order = presentationOrder(doc);
  const at = order.indexOf(id);
  if (at < 0) return { min: 0, minBlockedBy: null, max: 0, maxBlockedBy: null };
  const ancestors = featureAncestors(doc, id);
  const descendants = featureDescendants(doc, id);
  // A move is "remove, then insert at k", so every bound is stated in the index space of the list
  // WITHOUT `id` in it — the same space `movePresentation` splices into.
  const rest = order.filter((f) => f !== id);
  let min = 0;
  let minBlockedBy: Id | null = null;
  let max = rest.length;
  let maxBlockedBy: Id | null = null;
  rest.forEach((other, i) => {
    if (ancestors.has(other) && i + 1 > min) {
      min = i + 1;
      minBlockedBy = other;
    }
    if (descendants.has(other) && i < max) {
      max = i;
      maxBlockedBy = other;
    }
  });
  if (max < min) max = min;
  return { min, minBlockedBy, max, maxBlockedBy };
}

/**
 * {@link presentationBounds}' `min` of every feature, in one pass: the order and the edges are made once, where a call
 * per feature makes them once per feature (the feature tree asks for each row; the exocortex helmet's 360 features took
 * the page's thread for 9 to 16 s of its first open). A feature not in the list is absent (its bound is 0).
 */
export function presentationMins(doc: ThreeDDocument): Map<Id, number> {
  const order = presentationOrder(doc), edges = featureEdges(doc);
  const at = new Map(order.map((id, i) => [id, i] as const));
  const out = new Map<Id, number>();
  for (const [own, id] of order.entries()) {
    let min = 0;
    // Each ancestor's index in the list without `id` (the index space presentationBounds states its bounds in).
    for (const a of ancestorsIn(edges, id)) {
      const j = at.get(a);
      if (j !== undefined && j !== own) min = Math.max(min, (j < own ? j : j - 1) + 1);
    }
    out.set(id, min);
  }
  return out;
}

/**
 * Move a feature in the PRESENTATION list. Refuses, naming the dependency, when the destination
 * would show it on the wrong side of a real edge.
 *
 * The document's edges are untouched either way — this writes `presentation.order` and nothing else.
 * That is the whole difference from the `order` array it replaces: this is a view preference, and a
 * refusal here is a refusal to draw a misleading picture, not a refusal to edit the model.
 */
export function movePresentation(doc: ThreeDDocument, id: Id, toIndex: number): ThreeDDocument {
  if (!doc.features[id]) return doc;
  const order = presentationOrder(doc);
  const rest = order.filter((f) => f !== id);
  const bounds = presentationBounds(doc, id);
  const target = Math.max(0, Math.min(toIndex, rest.length));
  if (target < bounds.min && bounds.minBlockedBy)
    throw new FeatureOrderError(id, bounds.minBlockedBy, "before", nameOf(doc));
  if (target > bounds.max && bounds.maxBlockedBy)
    throw new FeatureOrderError(id, bounds.maxBlockedBy, "after", nameOf(doc));
  rest.splice(target, 0, id);
  return withPresentationOrder(doc, rest);
}

/** Replace the saved arrangement wholesale (drag-and-drop, a band layout, an import). */
export function withPresentationOrder(doc: ThreeDDocument, order: readonly Id[]): ThreeDDocument {
  return { ...doc, presentation: { ...(doc.presentation ?? {}), order: [...order] } };
}

/** Record (or replace) the presentation groups — the four bands of a PCB, a sub-assembly, a band. */
export function withPresentationGroups(
  doc: ThreeDDocument,
  groups: readonly FeatureGroup[],
): ThreeDDocument {
  return { ...doc, presentation: { ...(doc.presentation ?? {}), groups: [...groups] } };
}

/**
 * GROUP FEATURES of the left-hand list under a name: the ids leave any group they were in, and the new group holds them
 * where the first of them is. A group left with no member is gone. → the document and the new group's id.
 */
export function groupFeatures(doc: ThreeDDocument, ids: readonly Id[], name: string): { doc: ThreeDDocument; id: Id } {
  const members = ids.filter((id) => doc.features[id]);
  if (members.length === 0) throw new Error("a group holds at least one feature");
  const taken = new Set((doc.presentation?.groups ?? []).map((g) => g.id));
  let n = 1;
  while (taken.has(`group${n}`)) n++;
  const id = `group${n}`;
  const rest = (doc.presentation?.groups ?? []).map((g) => ({ ...g, members: g.members.filter((m) => !members.includes(m)) })).filter((g) => g.members.length);
  return { doc: withPresentationGroups(doc, [...rest, { id, name, members }]), id };
}

/** The group taken away: its features stay where they are, in no group. */
export function ungroupFeatures(doc: ThreeDDocument, groupId: Id): ThreeDDocument {
  const groups = (doc.presentation?.groups ?? []).filter((g) => g.id !== groupId);
  if (groups.length) return withPresentationGroups(doc, groups);
  const { groups: _, ...presentation } = doc.presentation ?? {};
  return { ...doc, presentation };
}

/** A group's name or its folding changed. */
export function updateFeatureGroup(doc: ThreeDDocument, groupId: Id, patch: { name?: string; collapsed?: boolean }): ThreeDDocument {
  const groups = (doc.presentation?.groups ?? []).map((g) => {
    if (g.id !== groupId) return g;
    const { collapsed: _, ...rest } = { ...g, ...patch };
    return patch.collapsed ?? g.collapsed ? { ...rest, collapsed: true } : rest;
  });
  return withPresentationGroups(doc, groups);
}

// ── Authoring ───────────────────────────────────────────────────────────────────────────────────

/**
 * The body-state edge a feature gets when it is authored: every body-producing feature that exists
 * at that moment.
 *
 * Every one of them, not just the last, because the rebuild's booleans and modifiers really do read
 * the whole body set — a `combine` fuses all of them, a `cut` cuts all of them, a fillet resolves its
 * edges across all of them. Recording only "the previous solid" would leave the rest as ties the
 * evaluation order would have to break arbitrarily, and a result that depends on an arbitrary
 * tie-break is the timeline's defect wearing a graph's clothes.
 *
 * Captured ONCE, at authoring time. After that no list position can change it, which is why a
 * reorder cannot break a reference.
 */
export function bodyStateAt(doc: ThreeDDocument): Id[] {
  return Object.keys(doc.features)
    .filter((id) => {
      const f = doc.features[id];
      return !!f && producesBody(f);
    })
    .sort();
}
