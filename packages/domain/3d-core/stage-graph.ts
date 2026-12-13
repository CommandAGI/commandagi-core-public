// THE STAGE GRAPH, AS A 3D DOCUMENT MEANS IT — the domain half, and nothing else.
//
// The stage graph itself is not 3D. Its ladders, its representation kinds, its node registry and its plan
// compiler describe a structure — WHAT things are here, HOW each is described, WHAT governs them, WHAT is
// exchanged, WHAT leaves — that Draw, Video, Music, EDA and the geo studio all compile through as much as
// 3D does. It lives in `@commandagi/document/stage`; read `stage/graph.ts` there for the model and the
// argument behind every node type.
//
// What is left here is exactly what names a `ThreeDDocument`, and it is three things:
//
//   featureReader      the {@link import("@commandagi/document/stage").FeatureReader} over this
//                      document's feature map — the ONE place that knows a `meshBody` is described as a
//                      `mesh` and an extrude as a `brep`. The substrate declares that it needs an id
//                      resolved and is handed this; it does not, and must not, contain it.
//   defaultStageGraph  the stage graph a document IMPLIES when it has no authored one — the single
//                      reading of the flat `DynamicsSpec` (`activation` + `bindings` + `sources`).
//   documentStageGraph / documentStagePlan
//                      the authored graph when there is one, otherwise the implied one, compiled.
//
// PURE: no kernel, no DOM, no solver runtime.

import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import { activationOf } from "./phase.js";
import {
  CONTINUUM_FAMILIES,
  sourceKindsRead,
  sourceKindsWaking,
} from "./dynamics.js";
import {
  stage,
  stageGraph,
  stagePlan,
  resetStageIds,
  type BundleMember,
  type FeatureReader,
  type Representation,
  type ReprKind,
  type StageCtx,
  type StagePlan,
} from "@commandagi/document/stage";
import type { DynamicsSolver, ThreeDDocument } from "./types";
import type { Id } from "./ids";

/**
 * HOW A 3D FEATURE DESCRIBES ITSELF — the one fact the substrate deliberately does not know.
 *
 * A feature lifts to a single part-scale representation whose {@link ReprKind} is read off its `type`: a
 * tessellated body is a `mesh`, a molecule is `atoms`, a scan is a `volume`, a splat or point cloud is
 * `particles`, a centerline/skeleton is `medial`, and everything the op-tree produced exactly is a `brep`.
 * That mapping is a statement about THIS document format and nothing else, which is precisely why it is
 * handed to an evaluation ({@link StageCtx.features}) rather than compiled into the stage substrate: an
 * EDA schematic, a body atlas and a geo trial answer the same question differently, and a substrate
 * holding one of those answers would work for one domain.
 *
 * WHY `part` AND NOT `organ` — `organ` was this constant's rung until 2026-09-09, unexamined, on the
 * shared ladder's biological half. A lifted CAD feature is not tissue and is not an organ: it is the
 * body a mechanical kernel resolves, and `part` is that rung's own name in
 * `MECHANICAL` (old sim-core's scales, deleted in wave G) — the ladder `organ` sat beside without ever
 * being a member of. `rigid`, the native kernel that actually serves this document format, is honest at
 * `part` (its declared rungs are `CONTINUUM_BODY` (the same), which
 * spans the whole mechanical ladder), so the choice changes nothing about what resolves — it changes the
 * name to the one the rung already had. See
 * docs/records/questions/2026-08-30-a-rover-part-lifts-to-the-organ-rung.md for the question this answers.
 *
 * `null` for an id this document does not contain — the `group` node skips it, exactly as it always has.
 */
export function featureReader(doc: ThreeDDocument): FeatureReader {
  return (id: string): BundleMember | null => {
    const f = doc.features[id as Id];
    if (!f) return null;
    const kind: ReprKind =
      f.type === "meshBody" ||
      f.type === "meshModifier" ||
      f.type === "subdivBody" ||
      f.type === "makeHuman" ||
      f.type === "import"
        ? "mesh"
        : f.type === "molecule"
          ? "atoms"
          : f.type === "volume"
            ? "volume"
            : f.type === "pointCloud" || f.type === "gaussianSplat"
              ? "particles"
              : f.type === "graph" || f.type === "skeleton"
                ? "medial"
                : "brep";
    const active: Representation = { level: "part", kind, feature: id };
    return { id, name: f.name, representations: [active] };
  };
}

/** The evaluation context a 3D document's stage graph needs. One helper, so no call site forgets it. */
export function documentStageCtx(doc: ThreeDDocument): StageCtx {
  return { features: featureReader(doc) };
}

// ── The default graph: what a document with no authored routing means ────────────────────────────────

/** Construction geometry — never a bundle member (it is scaffolding for the op-tree, not a thing). */
const NON_MEMBER = new Set([
  "sketch",
  "sketchLine",
  "datum",
  "datumPlane",
  "datumAxis",
  "edge",
  "face",
]);

/** Members that carry no collidable SURFACE — excluded from the auto-built collider group. */
const NON_COLLIDABLE = new Set([
  ...NON_MEMBER,
  // A rod is its own family's member (every rod feature), never a rigid body's.
  "rod",
  "molecule",
  "graph",
  "points",
  "pointCloud",
  "gaussianSplat",
  "skeleton",
]);

/**
 * The families that take a COLLIDER GROUP — the ones that transport something over surfaces they do not
 * themselves integrate. Everything else collides through its own member set.
 *
 * Written down once, because it is the condition on BOTH halves of one decision: whether the collider
 * group is wired into a stage, and whether it is built at all. Two copies of that condition is how the
 * graph ended up drawing an empty, unwired "Collidable surfaces" box for a molecular document.
 */
const COLLIDER_CONSUMERS = new Set<DynamicsSolver>(["fluid", "particles"]);

/**
 * THE VIEWPORT EXIT — the tap, and the tessellation that feeds it.
 *
 * Two nodes rather than one, and this is the whole reason `materialize` exists. A 3D document's members
 * are `brep` (whatever the op-tree produced exactly); a viewport eats triangles. Until now that step was
 * invisible: `rebuild()` tessellated off to the side and the graph drew a scene it did not produce, so
 * the most expensive operation in the document — and the one that has to run somewhere other than a
 * phone — appeared nowhere in the routing.
 *
 * Both of the tap's ports are wired, deliberately. `in` carries the bundle unchanged, so the tap still
 * reports what each member IS and at what scale; `materialized` carries the same members re-described as
 * mesh. A viewport handed only triangles cannot say what it is looking at, and one handed only b-reps has
 * nothing to draw.
 *
 * RESTRICTED TO THE EXACT MEMBERS, and that restriction is load-bearing rather than an optimisation.
 * `materialize` reuses a member already described in the target kind, so an imported mesh costs nothing
 * either way — but a point cloud, a gaussian splat, a scan volume, a molecule and a centerline graph are
 * NOT meshes and would each be handed to a tessellator. The viewport has its own renderer for every one
 * of them; coercing them into triangles would destroy exactly what makes them worth having, and would
 * do it silently, since a tessellator asked for the impossible fails per member rather than loudly.
 *
 * So only the `brep` members are named ({@link exactFeatures}), and everything else flows to the tap
 * described as what it is. A document made entirely of non-exact features therefore materializes nothing
 * — which is precisely the case `ThreeDScene` hand-checks today to skip the 63 MB kernel download, now
 * falling out of the graph rather than being a second condition written beside it.
 *
 * Written ONCE and used by both exits from {@link defaultStageGraph}, because the two differ only in what
 * feeds them. Emitting the tap twice is how the dynamics and no-dynamics paths would drift.
 */
function viewportTap(head: string, exact: Id[]): GraphNode[] {
  const tessellate = stage.materialize(
    { kind: "mesh", members: exact },
    [head],
    "Tessellate",
    "materialize_view",
  );
  return [
    tessellate,
    stage.output({ role: "viewport" }, [head], "Viewport", "out_viewport", {
      materialized: [tessellate.id],
    }),
  ];
}

/**
 * The features this document describes EXACTLY — the ones a viewport cannot draw without tessellating.
 *
 * Read back off {@link featureReader} rather than from a second list of feature types, so there is
 * exactly ONE statement in this file of which types are exact surfaces. A second copy would be a table
 * that has to be updated twice, and the failure mode of forgetting is silent: a new exact type would
 * reach the viewport as an untessellated b-rep and simply not appear.
 */
function exactFeatures(doc: ThreeDDocument, ids: readonly Id[]): Id[] {
  const read = featureReader(doc);
  return ids.filter((id) => read(id)?.representations[0]?.kind === "brep");
}

/**
 * Materialize the stage graph a document IMPLIES when it has no authored one: every solid-like feature
 * into one group, one `solver` node per engaged family chained in the canonical order, and one viewport
 * output. This is the single place the flat `DynamicsSpec` (`activation` + `bindings` + `sources`) is
 * read — so there is exactly ONE derivation of "which solver runs on what", and authoring a real graph
 * simply replaces this one rather than competing with it.
 *
 * Per-family membership follows the bindings; a family that is engaged with no explicit binding takes
 * every solid-like feature (`rigid`) or every molecule (`molecular`), matching what the runtime already
 * does today.
 */
/**
 * Canonical order — the chain each stage passes the bundle along, and the families this graph can
 * emit at all. At module scope because engagement is now derived from it: a family absent here has no
 * stage to be engaged INTO, so asking whether it is activated would be asking about nothing.
 */
const ORDER: DynamicsSolver[] = [
  "constraint",
  "rigid",
  "soft",
  "cloth",
  "rod",
  "particles",
  "fluid",
  // The families the removed `field` became on 2026-09-03, READ FROM THE KERNEL'S OWN LIST rather than
  // spelled out again — `CONTINUUM_FAMILIES` is frozen and ordered by registration, and a fifth one
  // added there would otherwise reach this graph only when somebody remembered.
  //
  // `reaction` is filtered OUT, and that is the one editorial decision here: it was already a family of
  // this engine before the split, and the CAD document still has no way to author a reaction stage. It
  // is excluded for the same reason it always was, not because the list forgot it.
  ...CONTINUUM_FAMILIES.filter((f) => f !== "reaction"),
  "em",
  "molecular",
  "physiology",
];

export function defaultStageGraph(doc: ThreeDDocument): OpGraph {
  resetStageIds();
  const dyn = doc.dynamics;
  const nodes: GraphNode[] = [];

  const everything = Object.values(doc.features)
    .filter((f) => !NON_MEMBER.has(f.type))
    .map((f) => f.id);
  const solidLike = Object.values(doc.features)
    .filter((f) => !NON_COLLIDABLE.has(f.type))
    .map((f) => f.id);

  const all = stage.group({ features: everything }, [], "All bodies", "group_all");
  nodes.push(all);

  if (!dyn) {
    nodes.push(...viewportTap(all.id, exactFeatures(doc, everything)));
    return stageGraph(`stage:${doc.id}`, nodes);
  }

  // ── ENGAGEMENT IS READ THROUGH `activationOf`, NOT OFF THE RAW FIELD ────────────────────────────
  //
  // `dyn.activation` is a SPARSE override map and the default lives in `activationOf`
  // (`sim-core/phase.ts`): every family but `constraint` defaults to `"simulation"`. Reading the raw
  // object meant an unset family read as NOT ENGAGED here, while the runtime and `compileSimSpec`
  // both read the same field through the accessor and got the opposite answer.
  //
  // The cost was the commonest 3D document there is. A 3D document carrying `dynamics: { gravity, ground }`
  // and no explicit activation or binding — which is what the falling-box fixture and most authored
  // scenes are — compiled to a graph with ZERO stages, while `SimWorld` simulated it perfectly well
  // through its unplanned path. So the stage plan was not an advisory second description of that run;
  // there was no description at all, and anything switching from `SimRuntime` to `PlannedTrial`
  // silently stopped simulating. Measured: a box at z=500mm fell 0.0mm through the plan against
  // -780mm through the runtime.
  //
  // This function's own header already claimed to be "the single place the flat DynamicsSpec is read
  // — so there is exactly ONE derivation of which solver runs on what". It was reading a field whose
  // default it did not own, which is how that claim was false.
  const engaged = new Set<DynamicsSolver>();
  for (const fam of ORDER) if (activationOf(dyn, fam) !== "off") engaged.add(fam);
  for (const b of dyn.bindings ?? []) if (b.enabled !== false) engaged.add(b.solver);

  const boundTo = (solver: DynamicsSolver): Id[] =>
    (dyn.bindings ?? [])
      .filter((b) => b.solver === solver && b.enabled !== false)
      .map((b) => b.feature);

  /** The members a family governs: its explicit bindings, else the fallback its family implies. */
  const membersFor = (solver: DynamicsSolver): Id[] => {
    const bound = boundTo(solver);
    if (bound.length > 0) return bound;
    if (solver === "rigid") return solidLike;
    if (solver === "rod") return Object.values(doc.features).filter((f) => f.type === "rod").map((f) => f.id);
    if (solver === "molecular") {
      return Object.values(doc.features)
        .filter((f) => f.type === "molecule")
        .map((f) => f.id);
    }
    if (solver === "constraint") {
      const set = new Set<Id>();
      for (const m of doc.assembly?.mates ?? []) {
        set.add(m.a);
        set.add(m.b);
      }
      return [...set];
    }
    return [];
  };

  /**
   * The emitter kinds wired into a family's `sources` port — READ FROM `@commandagi/sim-core/dynamics`,
   * which is the one place the emitter vocabulary and the family vocabulary are related.
   *
   * This was four hand-written rows restating `field.ts`'s own private table (`thermal -> [heat]`,
   * `scalar-transport -> [heat, reactant, wind]`, …), joined to it by nothing. A third copy of a
   * relation that had already been written twice: a wired emitter list that drifts from the kernel's
   * silently feeds a family an emitter it does not read, or withholds one it does, and both answers
   * stay smooth.
   *
   * `fluid` stays local because it is not in that table and does not belong in it: the emitter kind and
   * the family are the SAME WORD there, so there is no relation to state — what this branch adds is that
   * `particles` also flows over a fluid emitter, which is a fact about this editor's stage wiring.
   */
  const sourceKindsFor = (solver: DynamicsSolver): readonly string[] => {
    const declared = sourceKindsRead(solver);
    if (declared.length > 0) return declared;
    if (COLLIDER_CONSUMERS.has(solver)) return ["fluid"];
    return [];
  };

  /**
   * The emitter kinds that, ALONE, ASK FOR a family — a strict subset of what it reads, and the reason
   * the two are separate calls.
   *
   * A stage is emitted when the document ASKED for it, and reading the wider set here made a document
   * with one heat source emit BOTH a `thermal` and a `scalar-transport` stage over the same domain —
   * two grids and two rendered volumes for a document that named neither. `SimWorld`'s own
   * `familyIsAsked` makes exactly this distinction; this graph is the plan-side statement of the same
   * run and must not disagree with it.
   */
  const askingKindsFor = (solver: DynamicsSolver): readonly string[] => {
    const declared = sourceKindsWaking(solver);
    if (declared.length > 0) return declared;
    if (COLLIDER_CONSUMERS.has(solver)) return ["fluid"];
    return [];
  };
  const hasEnabledSource = (kind: string): boolean =>
    (dyn.sources ?? []).some((src) => src.enabled !== false && src.kind === kind);

  // The collidable subset — what fluid/particles flow over. Molecules, graphs and point clouds are
  // members of the scene but have no surface to collide against, so they are not in it.
  //
  // BUILT ONLY IF SOMETHING CONSUMES IT. A graph is the one surface whose job is showing what the
  // document actually is, and a node that is wired to nothing is that surface asserting a fact about the
  // scene which is not true — worse still for a molecular document, where `NON_COLLIDABLE` also makes it
  // EMPTY, so the dock drew "Collidable surfaces" next to "All bodies" representing nothing at all.
  // Emitting it whenever `solidLike` is non-empty would be the same lie with a less obvious symptom: an
  // unconsumed collider group still claims a role in the scene that no stage gave it.
  // WHICH STAGES WILL ACTUALLY BE EMITTED — resolved before the collider group is decided, because
  // that group's existence is supposed to follow from a real consumer and an engaged family is not
  // yet one. A stage governing no members and wired to no source is skipped below (the runtime skips
  // it too, as `no-members`), so counting it here would rebuild exactly the orphan node this guard
  // was written to prevent: a molecular-only document engages `fluid` by default, `fluid` consumes
  // colliders, and nothing would have consumed the group.
  const emitted = ORDER.filter((solver) => {
    if (!engaged.has(solver)) return false;
    return membersFor(solver).length > 0 || askingKindsFor(solver).some(hasEnabledSource);
  });
  const needsColliders = emitted.some((s) => COLLIDER_CONSUMERS.has(s));
  const colliderGroup = needsColliders
    ? stage.group({ features: solidLike }, [], "Collidable surfaces", "group_colliders")
    : null;
  if (colliderGroup) nodes.push(colliderGroup);

  const sourceNodes = new Map<string, string[]>();
  for (const src of (dyn.sources ?? []).filter((s) => s.enabled !== false)) {
    const n = stage.source(src, src.id, `src_${src.id}`);
    nodes.push(n);
    sourceNodes.set(src.kind, [...(sourceNodes.get(src.kind) ?? []), n.id]);
  }
  const sourcesOf = (...kinds: string[]): string[] =>
    kinds.flatMap((k) => sourceNodes.get(k) ?? []);

  let head = all.id;
  for (const solver of emitted) {
    const members = membersFor(solver);
    const extra: { colliders?: string[]; sources?: string[] } = {};
    if (COLLIDER_CONSUMERS.has(solver)) {
      // `colliderGroup` is non-null exactly here — `needsColliders` is this same predicate over the
      // same `emitted` list this loop walks.
      if (colliderGroup) extra.colliders = [colliderGroup.id];
    }
    const kinds = sourceKindsFor(solver);
    if (kinds.length) extra.sources = sourcesOf(...kinds);
    // The bundle flows THROUGH each family in canonical order; `members` names the subset this stage
    // governs, so a downstream stage still sees every body rather than only the previous one's.
    const s = stage.solver({ solver, members }, [head], extra, undefined, `solver_${solver}`);
    nodes.push(s);
    head = s.id;
  }

  nodes.push(...viewportTap(head, exactFeatures(doc, everything)));
  return stageGraph(`stage:${doc.id}`, nodes);
}

/** The document's stage graph — the authored one when present, otherwise the one it implies. */
export function documentStageGraph(doc: ThreeDDocument): OpGraph {
  return doc.graph ?? defaultStageGraph(doc);
}

/** Compile the document straight to its plan — the entry point the runtime and the UI both call. */
export function documentStagePlan(doc: ThreeDDocument): StagePlan {
  return stagePlan(documentStageGraph(doc), documentStageCtx(doc));
}
