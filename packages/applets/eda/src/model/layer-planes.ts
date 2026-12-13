// THE GENERATOR — a layer stack becomes datum planes and layer tag groups, and nothing else changes.
//
// ── WHAT WAS MISSING, AND WHAT WAS NOT ─────────────────────────────────────────────────────────────
//
// `layer-stack.ts` already carries thickness and role per layer. `@commandagi/app-3d-design` already
// carries `DatumPlaneFeature { base, offset }` — an ordinary, constrainable, sketchable plane — and a
// complete semantic tag system: hierarchy, colour, category, and/or queries, membership by feature /
// body / mesh triangle / topology, a panel and an overlay. NONE of that is rebuilt here. This file is
// the DERIVATION that was missing between them, and it is deliberately small.
//
// Adding a layer to the stack adds its plane and its tag. There is no table anywhere keyed by layer
// name, no second tag mechanism, and no per-layer registration to keep in step.
//
// ── WHERE THIS LIVES, AND WHY IT IS NOT IN `app-3d-design` ─────────────────────────────────────────
//
// The W4 brief puts "the generator" in `packages/applets/3d-design`. It cannot go there: `app-eda`
// depends on `app-3d-design` and not the reverse, so a generator in the 3D package could not read a
// `LayerStack` without inverting the dependency or copying the type. The generator needs BOTH halves,
// and `app-eda` is the only package that can see both. Nothing new is required in `app-3d-design`.
//
// ── THE FOUR RULES ────────────────────────────────────────────────────────────────────────────────
//
// 1. DERIVED AND IDEMPOTENT. Ids are a deterministic function of the stack id and the layer name, so
//    re-running on an unchanged stack changes nothing, and a layer that leaves the stack takes its
//    plane and its group with it. There is no "generated" flag to keep honest — the id IS the claim,
//    which is why the namespace has to be unambiguous; see {@link layerNamespace}.
// 2. ONLY A CONDUCTOR GETS A PLANE. A plane is somewhere a conductor can live; a prepreg is not. A
//    silkscreen still gets a TAG, because artwork is authored on it and "hide the silkscreen" is a
//    real request — see {@link TAGGED_ROLES}, which says exactly which roles and why.
// 3. THE OFFSET IS THE STACK'S OWN ACCUMULATED THICKNESS, from the datum conductor
//    ({@link datumElevations}). Never a nominal spacing, and a stack that cannot state it REFUSES,
//    naming the layer. Where the datum conductor sits in the DOCUMENT is a number the caller states
//    ({@link LayerPlaneOptions.datumOffsetMm}) rather than a meaning attached to a plane by prose.
// 4. ORDER AND COLOUR COME FROM THE STACK. The familiar PCB layer list — ordered top to bottom,
//    colour-coded, eye icons — is a RENDERING IDIOM over the tag groups ({@link pcbLayerRows}). The
//    ordering is computed from the cross-section on every read and is stored on the tag tree NOWHERE,
//    because a presentation order that becomes a second source of truth is the same defect one level
//    down from the one that deleted `ThreeDDocument.order`. The colour is `model/layer-color.ts`,
//    which is the ONE answer this package has to "what colour is this layer" — this file used to
//    carry a second one, and the 2D canvas and the 3D layer list drew the same board's F.Cu in two
//    different reds.

import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";

/** A feature id. `app-3d-design` keeps its `Id` alias module-private; it is a string. */
type Id = string;
import { featureDescendants } from "@commandagi/3d-core/feature-graph";
import {
  addSemanticGroup,
  assignFeatureToGroup,
  emptySemanticVisibility,
  removeSemanticGroup,
  updateSemanticGroup,
  type SemanticGroupMembership,
  type SemanticVisibilityState,
} from "@commandagi/3d-core/visibility-groups";
import { layerColor, type CrossSectionPosition } from "./layer-color";
import {
  datumElevations,
  undatumableReason,
  type LayerStack,
  type StackLayerRole,
} from "./layer-stack";

// ── Which layers get what ──────────────────────────────────────────────────────────────────────────

/**
 * A PLANE is somewhere a conductor can live, so exactly one role earns one.
 *
 * A four-entry stack does not yield four planes because it has four entries; a prepreg is bulk, and a
 * datum plane in the middle of it would be a place to draw copper that cannot exist.
 */
const PLANE_ROLES: ReadonlySet<StackLayerRole> = new Set<StackLayerRole>(["conductor"]);

/**
 * A TAG GROUP is for a layer ARTWORK IS AUTHORED ON — which is a wider set than the planes, and the
 * brief asks for the choice to be made deliberately rather than by counting entries.
 *
 * In: `conductor` (copper, metal levels), `mask` and `silkscreen` and `paste` (a designer draws
 * openings, legends and stencil apertures on all three, and "hide the silkscreen" is the single most
 * common thing a PCB layer list is used for), `via` (a via level carries the vias themselves, so
 * "hide the buried vias" has a subject), and `poly` / `implant` (in a PDK these are DRAWN mask levels,
 * not bulk — the same request in the IC domain).
 *
 * Out: `dielectric`, `substrate`, `finish`. Nothing is authored on them. They are what the drawn
 * layers are separated BY, they are why the offsets are what they are, and giving them a visibility
 * tag would offer to hide something no membership can ever point at.
 */
const TAGGED_ROLES: ReadonlySet<StackLayerRole> = new Set<StackLayerRole>([
  "conductor",
  "mask",
  "silkscreen",
  "paste",
  "via",
  "poly",
  "implant",
]);

// ── Ids: a reserved namespace, so ownership needs no flag ──────────────────────────────────────────

const ID_UNSAFE = /[^A-Za-z0-9]+/g;

/**
 * One id segment. `F.Cu` → `F_Cu`. Collisions between two LAYER names are REFUSED rather than
 * silently merged ({@link derivedLayers}).
 *
 * Note the property the delimiter below depends on: every run of non-alphanumerics collapses to ONE
 * underscore and the ends are stripped, so a segment can never contain `__` and can never begin or
 * end with `_`.
 */
function segment(raw: string): string {
  return raw.replace(ID_UNSAFE, "_").replace(/^_+|_+$/g, "");
}

/**
 * `__` — the one delimiter, and it is a double underscore ON PURPOSE.
 *
 * Ownership is a prefix test and it is the WHOLE mechanism for idempotence, overwrite and removal, so
 * a prefix that can be ambiguous is a mechanism that deletes the wrong document's planes. With a
 * single `_`, a stack whose id is `a` owned every id belonging to a stack whose id is `a_b`:
 * regenerating the first would find `layer_a_b_M1_plane` owned-and-not-wanted, and DELETE it. A
 * segment can never contain `__`, so with this delimiter `layer__a` is not a prefix of `layer__a_b`
 * at a boundary and the two namespaces are disjoint.
 *
 * What a delimiter cannot fix is two stack ids that segment to the SAME string (`a.b` and `a_b`).
 * That is caught where it can be: {@link generateLayerPlanes} refuses when the namespace it is about
 * to write into is already claimed by a differently-named stack.
 */
const NS_SEP = "__";

/**
 * The prefix every id this generator owns begins with. A feature or group id under it is DERIVED, and
 * the generator will overwrite or delete it; nothing else may author into this namespace.
 */
function layerNamespace(stack: LayerStack): string {
  return `layer${NS_SEP}${segment(stack.id)}`;
}

/** The group that parents every layer group — one toggle for the whole cross-section. */
function stackGroupId(stack: LayerStack): string {
  return layerNamespace(stack);
}

/** The tag group for one layer. Deterministic, so re-running the generator finds its own work. */
function layerGroupId(stack: LayerStack, layerName: string): string {
  return `${layerNamespace(stack)}${NS_SEP}${segment(layerName)}`;
}

/** The datum-plane FEATURE for one layer. Conductors only. */
function layerPlaneId(stack: LayerStack, layerName: string): string {
  return `${layerGroupId(stack, layerName)}${NS_SEP}plane`;
}

/** `true` when `id` is inside this stack's reserved namespace — the whole ownership test. */
function ownsId(stack: LayerStack, id: string): boolean {
  const ns = layerNamespace(stack);
  return id === ns || id.startsWith(`${ns}${NS_SEP}`);
}

// ── The derivation ─────────────────────────────────────────────────────────────────────────────────

/**
 * Where a layer sits in the cross-section and what colour that makes it — the half of the derivation
 * that needs NO thickness, so it is total and never refuses.
 *
 * This is what an editor's layer list reads to order and colour the layers a board draws on, and it
 * exists so that ordering is derived from the stack in ONE place: the 2D canvas's overlay list and the
 * 3D tab's layer list are two renderings of this, not two orderings of one board.
 */
export interface LayerPosition {
  name: string;
  role: StackLayerRole;
  /** Position in the cross-section, TOP FIRST. This is the layer list's order, and it lives here. */
  index: number;
  /** Position among the CONDUCTOR layers, top first; `-1` for a layer that is not one. */
  conductorIndex: number;
  color: string;
}

/** Everything the stack implies about one layer. Computed; stored nowhere. */
export interface DerivedLayer extends LayerPosition {
  /**
   * Millimetres from the datum conductor's bottom face to this layer's bottom face. This is measured
   * inside the CROSS-SECTION; where the cross-section sits in a document is
   * {@link LayerPlaneOptions.datumOffsetMm}.
   */
  offsetMm: number | null;
  /** The tag group, or `null` for a role nothing is authored on ({@link TAGGED_ROLES}). */
  groupId: string | null;
  /** The datum plane, or `null` for a layer no conductor can live in ({@link PLANE_ROLES}). */
  planeId: string | null;
}

/** A stack this generator refuses, with the layers the refusal is ABOUT. */
export class LayerStackRefusal extends Error {
  readonly stackId: string;
  readonly layers: string[];
  constructor(message: string, stackId: string, layers: string[]) {
    super(message);
    this.name = "LayerStackRefusal";
    this.stackId = stackId;
    this.layers = layers;
  }
}

/**
 * Every layer's position and colour, top first. Total: a stack that states no thickness at all still
 * has a cross-section ORDER, and a layer list must be able to render it.
 */
export function layerPositions(stack: LayerStack): LayerPosition[] {
  const conductorCount = stack.layers.filter((l) => l.role === "conductor").length;
  let conductorIndex = -1;
  return stack.layers.map((layer, index) => {
    if (layer.role === "conductor") conductorIndex++;
    const mine = layer.role === "conductor" ? conductorIndex : -1;
    const cross: CrossSectionPosition = {
      role: layer.role,
      conductorIndex: mine,
      conductorCount,
    };
    return {
      name: layer.name,
      role: layer.role,
      index,
      conductorIndex: mine,
      color: layerColor(layer.name, cross),
    };
  });
}

/**
 * What the stack implies, layer by layer, top first — or a refusal naming what is missing.
 *
 * Refuses on: a stack with no layers, a stack with no conductor, two layers of the same name (the
 * name is the join key every planar thing uses, so two of them make the join ambiguous), two names
 * that collide once made id-safe, and a conductor whose offset from the datum cannot be derived
 * because a thickness between them is unstated.
 */
export function derivedLayers(stack: LayerStack): DerivedLayer[] {
  const why = undatumableReason(stack);
  if (why) {
    const silent = stack.layers.filter((l) => l.thickness === undefined).map((l) => l.name);
    throw new LayerStackRefusal(why, stack.id, silent);
  }

  const byName = new Map<string, number>();
  for (const l of stack.layers) byName.set(l.name, (byName.get(l.name) ?? 0) + 1);
  const duplicated = [...byName].filter(([, n]) => n > 1).map(([name]) => name);
  if (duplicated.length) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" declares ${duplicated.join(", ")} more than once. A ` +
        `layer name is the join key between the cross-section and the planar geometry drawn on it, so ` +
        `two layers of one name make that join ambiguous and there is no correct plane to generate.`,
      stack.id,
      duplicated,
    );
  }

  const bySegment = new Map<string, string[]>();
  for (const l of stack.layers) {
    const key = segment(l.name);
    bySegment.set(key, [...(bySegment.get(key) ?? []), l.name]);
  }
  const collided = [...bySegment.values()].filter((names) => names.length > 1);
  if (collided.length) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" has layer names that collide once made id-safe: ` +
        `${collided.map((names) => names.join(" / ")).join("; ")}. Every character outside [A-Za-z0-9] ` +
        `becomes "_", so these would generate the same plane and the same tag group. Renamed, not merged.`,
      stack.id,
      collided.flat(),
    );
  }

  const elevations = datumElevations(stack);
  return layerPositions(stack).map((position) => ({
    ...position,
    offsetMm: elevations[position.index]!.offsetMm,
    groupId: TAGGED_ROLES.has(position.role) ? layerGroupId(stack, position.name) : null,
    planeId: PLANE_ROLES.has(position.role) ? layerPlaneId(stack, position.name) : null,
  }));
}

// ── Generating into a document ─────────────────────────────────────────────────────────────────────

export interface LayerPlaneOptions {
  /**
   * The plane every generated layer plane is an offset FROM. An ordinary plane in this document, and
   * nothing more is claimed about it — see `datumOffsetMm`.
   */
  base: Id;
  /**
   * How far ABOVE `base`, in millimetres, the DATUM CONDUCTOR'S BOTTOM FACE sits.
   *
   * This number exists because the alternative was a sentence. `base` used to be documented as
   * "meaning" the datum conductor's bottom face — a precondition written in prose, checked by
   * nothing, and false at the one production call site, where the plane passed was the builtin XY at
   * the bottom of the substrate slab and every generated plane was therefore misplaced by one foil
   * thickness. A specialised method must prove its precondition (L4); a claim about what a plane
   * MEANS cannot be proven, and an offset the caller states can be composed, tested and measured
   * against the geometry it has to be coplanar with.
   */
  datumOffsetMm: number;
}

export interface LayerPlaneGeneration {
  doc: ThreeDDocument;
  /** Every layer of the stack, top first, with what it implies. */
  layers: DerivedLayer[];
  /** Plane feature ids this run created or refreshed, top first. */
  planeIds: string[];
  /** Tag group ids this run created or refreshed — the stack group first, then the layers. */
  groupIds: string[];
  /** Plane features removed because their layer left the stack. */
  removedPlaneIds: string[];
  /** Tag groups removed because their layer left the stack. */
  removedGroupIds: string[];
}

/** What a membership points AT, for a refusal that has to name it. */
function membershipSubject(membership: SemanticGroupMembership): string {
  const target = membership.target;
  switch (target.kind) {
    case "feature":
      return target.featureId;
    case "body":
      return target.bodyId;
    case "meshTriangles":
      return `${target.featureId} (${target.triangles.length} triangles)`;
    case "topology":
      return `${target.featureId} (${target.refs.length} topology refs)`;
  }
}

/**
 * Reconcile a document's layer planes and layer tag groups against the stack.
 *
 * Pure and total: it returns a new document and mutates nothing. Running it twice on an unchanged
 * stack returns a deep-equal document, so it is safe to run on every stack edit, and there is nothing
 * to keep in step by hand.
 *
 * The one thing it will not do quietly is drop what a departing layer was carrying. A layer is bound
 * to two different ways and BOTH are references (L2):
 *
 *   • a feature that DESCENDS FROM ITS PLANE — a sketch drawn on the layer, and everything built on
 *     that sketch;
 *   • a feature TAGGED INTO ITS GROUP — which is how every body the PCB projection authors is bound
 *     to its layer, since a mesh body references no plane at all.
 *
 * The second used to be a silent drop: `removeSemanticGroup` filters the memberships out and returns,
 * and `danglingReferences` cannot see it because it walks feature dependencies and never reads
 * `semanticVisibility`. So the refusal that existed covered the case the tests constructed and missed
 * the case the product creates on every real board. Both refuse now, by name.
 */
export function generateLayerPlanes(
  doc: ThreeDDocument,
  stack: LayerStack,
  options: LayerPlaneOptions,
): LayerPlaneGeneration {
  const layers = derivedLayers(stack);

  const baseIsNamed = !!doc.planes?.[options.base];
  const baseIsDatum = doc.features[options.base]?.type === "datumPlane";
  if (!baseIsNamed && !baseIsDatum) {
    throw new LayerStackRefusal(
      `the document "${doc.name}" has no plane "${options.base}" to offset the ${stack.domain} stack ` +
        `"${stack.id}" from. Every generated plane is an offset from it and it must already exist; ` +
        `this is refused rather than defaulted to a builtin, because a stack silently anchored to XY ` +
        `would put every layer in the wrong place and look right.`,
      stack.id,
      [options.base],
    );
  }
  if (!Number.isFinite(options.datumOffsetMm)) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" was given no finite datumOffsetMm, so where its datum ` +
        `conductor sits relative to "${options.base}" is unstated. That is the one number connecting ` +
        `the cross-section to this document's own origin, and it is refused rather than assumed to be ` +
        `zero — an assumed zero is exactly the prose precondition this parameter replaced.`,
      stack.id,
      [options.base],
    );
  }

  const semanticIn: SemanticVisibilityState = doc.semanticVisibility ?? emptySemanticVisibility();
  const rootId = stackGroupId(stack);

  // ── The namespace must not already belong to a DIFFERENT stack ──
  //
  // Two stack ids that segment to one string (`a.b` and `a_b`) share a namespace, and the delimiter
  // cannot separate them. The root group carries the stack's own id as its name, so the document can
  // say who claimed it — and a claim by someone else is refused rather than overwritten, because
  // overwriting would delete that stack's planes and groups without naming anything.
  const claimed = semanticIn.groups[rootId];
  if (claimed && claimed.name !== stack.id) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" would generate into the namespace "${rootId}", which ` +
        `the stack "${claimed.name}" already holds in this document. Two stack ids that differ only ` +
        `outside [A-Za-z0-9] produce one namespace, and regenerating would delete that stack's planes ` +
        `and groups. Rename one of them — they are not merged.`,
      stack.id,
      [claimed.name],
    );
  }

  const wantedPlanes = new Map<string, DerivedLayer>();
  const wantedGroups = new Map<string, DerivedLayer>();
  for (const layer of layers) {
    if (layer.planeId) wantedPlanes.set(layer.planeId, layer);
    if (layer.groupId) wantedGroups.set(layer.groupId, layer);
  }

  // ── Everything that would be removed, and everything still bound to it, BEFORE anything is applied ──
  const removedPlaneIds: string[] = [];
  const boundPlanes: { layerId: string; features: string[] }[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    if (!ownsId(stack, id) || wantedPlanes.has(id)) continue;
    if (doc.features[id]!.type !== "datumPlane") continue;
    const dependents = [...featureDescendants(doc, id)].sort();
    if (dependents.length) boundPlanes.push({ layerId: id, features: dependents });
    removedPlaneIds.push(id);
  }

  const removedGroupIds: string[] = [];
  const boundGroups: { groupId: string; members: string[] }[] = [];
  for (const id of Object.keys(semanticIn.groups).sort()) {
    if (!ownsId(stack, id) || wantedGroups.has(id) || id === rootId) continue;
    const members = semanticIn.memberships
      .filter((membership) => membership.groupId === id)
      .map(membershipSubject)
      .sort();
    if (members.length) boundGroups.push({ groupId: id, members });
    removedGroupIds.push(id);
  }

  if (boundPlanes.length) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" no longer declares ` +
        `${boundPlanes.map((b) => `"${b.layerId}"`).join(", ")}, but ` +
        boundPlanes
          .map((b) => `${b.layerId} is still referenced by ${b.features.join(", ")}`)
          .join("; ") +
        `. Removing the layer would leave those features pointing at a plane that is not there. Move ` +
        `or delete them first — a dangling reference is named here rather than dropped silently.`,
      stack.id,
      boundPlanes.map((b) => b.layerId),
    );
  }
  if (boundGroups.length) {
    throw new LayerStackRefusal(
      `the ${stack.domain} stack "${stack.id}" no longer declares ` +
        `${boundGroups.map((b) => `"${b.groupId}"`).join(", ")}, but ` +
        boundGroups
          .map((b) => `${b.groupId} is still the layer of ${b.members.join(", ")}`)
          .join("; ") +
        `. A membership is a reference: removing the group would leave that geometry in the document ` +
        `belonging to no layer, and nothing downstream would ever report it — ` +
        `\`danglingReferences\` walks feature dependencies and never reads the tag tree. Retag or ` +
        `delete it first.`,
      stack.id,
      boundGroups.map((b) => b.groupId),
    );
  }

  const features: Record<Id, Feature> = { ...doc.features };
  for (const id of removedPlaneIds) delete features[id];

  let semantic = semanticIn;
  for (const id of removedGroupIds) semantic = removeSemanticGroup(semantic, id);

  // ── The stack's own group, so the whole cross-section has one toggle ──
  if (!semantic.groups[rootId]) {
    semantic = addSemanticGroup(semantic, { id: rootId, name: stack.id, category: "Layer stack" });
  }
  semantic = updateSemanticGroup(semantic, rootId, { name: stack.id, category: "Layer stack" });

  // ── The layers, top first ──
  const planeIds: string[] = [];
  const groupIds: string[] = [rootId];
  for (const layer of layers) {
    if (layer.groupId) {
      if (!semantic.groups[layer.groupId]) {
        semantic = addSemanticGroup(semantic, {
          id: layer.groupId,
          name: layer.name,
          parentId: rootId,
        });
      }
      // The eye is a VIEW state and survives; the name, colour, category and parent are DERIVED and
      // are rewritten, because the stack is the only account of them. Nothing else is written: the
      // group carries exactly these four derived fields plus its id and its eye, and a fifth would be
      // a second account of something the stack already states.
      semantic = updateSemanticGroup(semantic, layer.groupId, {
        name: layer.name,
        color: layer.color,
        category: layer.role,
        parentId: rootId,
      });
      groupIds.push(layer.groupId);
    }
    if (layer.planeId) {
      features[layer.planeId] = {
        id: layer.planeId,
        name: layer.name,
        type: "datumPlane",
        base: options.base,
        offset: options.datumOffsetMm + layer.offsetMm!,
      };
      planeIds.push(layer.planeId);
    }
  }

  return {
    doc: { ...doc, features, semanticVisibility: semantic },
    layers,
    planeIds,
    groupIds,
    removedPlaneIds,
    removedGroupIds,
  };
}

// ── Authoring on a layer ───────────────────────────────────────────────────────────────────────────

// NO `layerPlaneRef` HELPER. A sketch drawn on a layer sits on `{ type: "datum", plane: <the layer's
// planeId> }` — an ORDINARY `PlaneRef`, which is the whole point: nothing about a generated plane may
// be special-cased downstream. A helper that wrapped that object literal would have had no production
// caller until W3b/W7 authors on these planes, and a well-tested function nothing calls is the shape
// this repo has a guard against. `derivedLayers` already says which layers have a plane and which do
// not, so the refusal it would have carried is available without it.

/**
 * Tag a feature onto its layer's group — THE door membership goes through.
 *
 * Called at the moment the conductor is authored, in the same step that creates it, so membership
 * cannot lag the document. It is deliberately not a sweep over the geometry: a tag group that is
 * correct only after a rebuild is a cache that reads as fresh.
 */
export function assignFeatureToLayer(
  doc: ThreeDDocument,
  stack: LayerStack,
  layerName: string,
  featureId: Id,
): ThreeDDocument {
  const layer = derivedLayers(stack).find((l) => l.name === layerName);
  if (!layer) {
    throw new LayerStackRefusal(
      `cannot tag "${featureId}": the ${stack.domain} stack "${stack.id}" declares no layer ` +
        `"${layerName}".`,
      stack.id,
      [layerName],
    );
  }
  if (!layer.groupId) {
    throw new LayerStackRefusal(
      `cannot tag "${featureId}" onto layer "${layerName}": it is a ${layer.role}, and nothing is ` +
        `authored on one, so it has no tag group to join.`,
      stack.id,
      [layerName],
    );
  }
  if (!doc.features[featureId]) {
    throw new LayerStackRefusal(
      `cannot tag "${featureId}" onto layer "${layerName}": the document "${doc.name}" has no such ` +
        `feature. A membership is a reference, and a reference must bind.`,
      stack.id,
      [layerName],
    );
  }
  const state = doc.semanticVisibility ?? emptySemanticVisibility();
  if (!state.groups[layer.groupId]) {
    throw new LayerStackRefusal(
      `cannot tag "${featureId}" onto layer "${layerName}": the document has no group ` +
        `"${layer.groupId}". Run generateLayerPlanes first — the groups are derived from the stack.`,
      stack.id,
      [layerName],
    );
  }
  return {
    ...doc,
    semanticVisibility: assignFeatureToGroup(state, layer.groupId, featureId),
  };
}

/** Set a layer's eye state. A VIEW preference on the tag group — the stack never carries it. */
export function setLayerVisible(
  doc: ThreeDDocument,
  stack: LayerStack,
  layerName: string,
  visible: boolean,
): ThreeDDocument {
  const groupId = layerGroupId(stack, layerName);
  const state = doc.semanticVisibility ?? emptySemanticVisibility();
  if (!state.groups[groupId]) {
    throw new LayerStackRefusal(
      `cannot set visibility for layer "${layerName}": the document "${doc.name}" has no group ` +
        `"${groupId}".`,
      stack.id,
      [layerName],
    );
  }
  return { ...doc, semanticVisibility: updateSemanticGroup(state, groupId, { visible }) };
}

// ── The PCB layer list: a rendering idiom over the tag groups ──────────────────────────────────────

/** One row of the familiar PCB layer list. */
export interface PcbLayerRow {
  name: string;
  role: StackLayerRole;
  /** Top-first position, straight from the cross-section. */
  index: number;
  /** Millimetres above the datum conductor, or `null` for a layer whose offset the stack cannot fix. */
  offsetMm: number | null;
  color: string;
  groupId: string;
  /** `false` when the generator has not run against this document yet. */
  generated: boolean;
  /** The eye. `true` unless the group, or the stack group above it, is toggled off. */
  visible: boolean;
  /** How many features carry this layer's tag. */
  memberCount: number;
  /** `true` when this layer has a datum plane a sketch can be drawn on. */
  sketchable: boolean;
}

/**
 * The layer list, top of the stack first.
 *
 * ORDER AND COLOUR COME FROM `stack`; IDENTITY AND EYE STATE COME FROM THE TAG TREE. Nothing here
 * reads an order off `state.groups`, and the generator writes none: a tag tree is a set with a
 * hierarchy, and the moment a list position lived on it there would be two accounts of one fact.
 */
export function pcbLayerRows(
  stack: LayerStack,
  state: SemanticVisibilityState | undefined,
): PcbLayerRow[] {
  const semantic = state ?? emptySemanticVisibility();
  const rootHidden = semantic.groups[stackGroupId(stack)]?.visible === false;
  const counts = new Map<string, number>();
  for (const membership of semantic.memberships) {
    counts.set(membership.groupId, (counts.get(membership.groupId) ?? 0) + 1);
  }
  const rows: PcbLayerRow[] = [];
  for (const layer of derivedLayers(stack)) {
    if (!layer.groupId) continue;
    const group = semantic.groups[layer.groupId];
    rows.push({
      name: layer.name,
      role: layer.role,
      index: layer.index,
      offsetMm: layer.offsetMm,
      color: layer.color,
      groupId: layer.groupId,
      generated: !!group,
      visible: !rootHidden && group?.visible !== false,
      memberCount: counts.get(layer.groupId) ?? 0,
      sketchable: !!layer.planeId,
    });
  }
  return rows;
}
