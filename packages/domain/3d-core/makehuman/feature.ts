/**
 * THE `makeHuman` FEATURE — MakeHuman's macros as a document feature, rebuilt into a `meshBody`.
 *
 * IT MUST BE A `meshBody`, and that is a requirement rather than a preference. `Viewport.tsx:5395`
 * resolves skin weights by `meshBodyFeatureId` and **explicitly skips B-rep bodies** (their vertex order
 * is unstable across rebuilds), so a body that lands as anything else cannot be posed at all. Everything
 * this port exists for — the rig, the joints, the shipped skin weights — is downstream of that one fact.
 *
 * THE PARAMETERS ARE MakeHuman's MACROS, unchanged: gender / age / muscle / weight / height /
 * proportions / cupsize / firmness, each 0..1, plus the three-way ethnicity simplex. That is the SAME
 * shape `packages/applets/human-body`'s `generate` tool already takes, so the agent-facing contract keeps its
 * shape while the implementation stops being a Blender VM job. (It is a superset: the vm tool exposes
 * five sliders plus ethnicity; the other three were always there in the macro system underneath.)
 *
 * THE ORDER IS THE WHOLE THING. `buildHuman` morphs all 19,158 vertices, stands the body on the ground,
 * takes the 125 joint centroids, and only THEN slices to the 13,380-vertex body — because the joint cubes
 * live at indices 13,606–19,157 and the slice destroys them. See `joints.ts`; this module never
 * re-implements that sequence, it calls it.
 */

import type { Mat4, PosedBone, SkinWeights } from "../rig";
import { newId, type Id } from "../ids";
import type { MakeHumanFeature } from "../types";
import {
  addSemanticGroup,
  assignFeatureToGroup,
  type SemanticVisibilityGroup,
  type SemanticVisibilityState,
} from "../visibility-groups";

import { makeHumanCorpus } from "./corpus";
import { buildHuman, type MakeHumanBody } from "./human";
import { NEUTRAL_MACRO_PARAMETERS, RACE_TOKENS, type MacroParameters } from "./macro";
import { MACRO_AXES } from "./macro";
import { buildMakeHumanRig, type MakeHumanRig } from "./skeleton";
import {
  MAX_SUBDIVISION_LEVEL,
  makeHumanSubdivisionPlan,
  refineMakeHumanSurface,
  type MakeHumanSubdivisionPlan,
} from "./subdivision";
import {
  displaceThorax,
  fitThoraxRibs,
  type ThoraxRibModel,
  type ThoraxSpineBone,
  type ThoraxSpinePose,
} from "./ribs";
import { bindSkinWeights } from "./weights";

/** A rebuilt body, in the arrays a `meshBody` wants: interleaved xyz in millimetres, triangles. */
export interface MakeHumanMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  /** Authored texture UVs from `base.obj` — NOT the document's paint atlas, which the viewport unwraps itself. */
  readonly sourceUv: Float32Array;
  /** Base-mesh vertex per surface vertex: the join key per-vertex data (skin weights) travels on. */
  readonly sourceVertex: Uint32Array;
  /** The 125 joint centroids in millimetres, taken before the body slice. */
  readonly joints: MakeHumanBody["joints"];
  readonly statureMm: number;
  /**
   * The refinement plan when the feature declares `subdivision > 0`; absent otherwise.
   *
   * The fields above stay the CONTROL CAGE at every level — that is the point, not an omission. The cage
   * is what carries `sourceVertex`, so it is what the shipped skin weights bind to and what a pose
   * deforms; the refined surface is a projection of it, produced by
   * {@link refineMakeHumanSurface} from the posed cage. Skinning the cage and refining afterwards keeps
   * the deformation exact and skins 14,517 vertices instead of 218,586; refining first and skinning after
   * would low-pass the pose along with the shape.
   */
  readonly subdivision?: MakeHumanSubdivisionPlan;
}

/**
 * Clamp and complete a partial parameter set.
 *
 * Out-of-range values are CLAMPED here and rejected deeper in (`tentWeights` throws outside [0, 1]),
 * which is the right split: this function's job is to turn whatever a UI slider or an agent tool call
 * produced into a valid parameter set, while the solver's job is to refuse a set that reached it invalid.
 */
export function normalizeMakeHumanParameters(
  parameters: Partial<MacroParameters> = {},
): MacroParameters {
  const clamp = (value: number | undefined, fallback: number): number => {
    if (value === undefined) return fallback;
    if (!Number.isFinite(value)) throw new Error(`makeHuman parameter is ${value}`);
    return Math.min(1, Math.max(0, value));
  };
  const out = { ...NEUTRAL_MACRO_PARAMETERS } as MacroParameters;
  for (const axis of MACRO_AXES) out[axis.id] = clamp(parameters[axis.id], out[axis.id]);
  for (const token of RACE_TOKENS) out[token] = clamp(parameters[token], out[token]);
  // The ethnicity simplex is renormalised by `raceFactors`, but all-zero has no meaning to renormalise,
  // so it is rejected at the door rather than at rebuild time three screens away.
  if (out.african + out.asian + out.caucasian <= 0)
    throw new Error(
      "makeHuman ethnicity weights are all zero — a body has to be somewhere on the simplex",
    );
  return out;
}

/**
 * The refinement level a feature declares, validated.
 *
 * OFF BY DEFAULT, and that is a judgement about which body is the right one to hold: 13,378 quads is what
 * you pose, scrub and drag a slider on, and 214,048 is what you render. A non-integer or out-of-range
 * level THROWS rather than rounding — unlike a macro slider, which is a continuum where clamping is the
 * honest reading of "the user dragged too far", a level is a discrete choice and 1.5 is a caller bug.
 */
export function makeHumanSubdivisionLevel(feature: Pick<MakeHumanFeature, "subdivision">): number {
  const level = feature.subdivision;
  if (level === undefined || level === 0) return 0;
  if (!Number.isInteger(level) || level < 0 || level > MAX_SUBDIVISION_LEVEL)
    throw new Error(
      `makeHuman subdivision must be an integer 0..${MAX_SUBDIVISION_LEVEL}, got ${level}`,
    );
  return level;
}

/** Create a `makeHuman` feature. Parameters not given take the neutral value. */
export function createMakeHumanFeature(
  options: {
    id?: Id;
    name?: string;
    params?: Partial<MacroParameters>;
    subdivision?: number;
  } = {},
): MakeHumanFeature {
  const feature: MakeHumanFeature = {
    id: options.id ?? newId("feat"),
    name: options.name ?? "Human",
    type: "makeHuman",
    ...normalizeMakeHumanParameters(options.params),
  };
  if (options.subdivision === undefined || options.subdivision === 0) return feature;
  const subdivision = makeHumanSubdivisionLevel({ subdivision: options.subdivision });
  return { ...feature, subdivision };
}

/**
 * The semantic-visibility groups a whole-body surface can truthfully claim.
 *
 * THREE, not four. The parametric proxy seeded a fourth — `anatomy:external-genital` — whose member
 * triangles it generated from a parameter; the macro system has no such parameter and hm08's own
 * surface is anatomically neutral there, so the group would name nothing. Declaring an empty group
 * would be a claim about the mesh that the mesh does not support.
 *
 * No limb or digit membership is invented either: those become triangle selections when the surface
 * exposes stable region ranges, and hm08's face groups are UV/topology groups rather than anatomy.
 */
export const MAKEHUMAN_SEMANTIC_GROUPS: readonly SemanticVisibilityGroup[] = [
  { id: "anatomy:surface", name: "Surface", category: "Anatomy", color: "#86a8c7" },
  {
    id: "system:integumentary",
    name: "Integumentary system",
    parentId: "anatomy:surface",
    category: "System",
    color: "#d8a08c",
  },
  { id: "region:whole-body", name: "Whole body", category: "Region", color: "#9fc48d" },
] as const;

/** Register {@link MAKEHUMAN_SEMANTIC_GROUPS} and put this body in each of them. */
export function seedMakeHumanSemanticVisibility(
  state: SemanticVisibilityState | undefined,
  feature: Pick<MakeHumanFeature, "id">,
): SemanticVisibilityState {
  let next = state;
  for (const group of MAKEHUMAN_SEMANTIC_GROUPS) next = addSemanticGroup(next, group);
  for (const group of MAKEHUMAN_SEMANTIC_GROUPS)
    next = assignFeatureToGroup(next, group.id, feature.id);
  return next!;
}

/** The eleven macro numbers carried by a feature. */
export function makeHumanParameters(feature: MakeHumanFeature): MacroParameters {
  return normalizeMakeHumanParameters(feature);
}

/** Build the full body — surface, joints and stature — from the INSTALLED corpus. */
export function buildMakeHumanFeature(feature: MakeHumanFeature): MakeHumanBody {
  const corpus = makeHumanCorpus();
  return buildHuman(corpus.base, makeHumanParameters(feature), corpus.targetBytes);
}

/**
 * Rebuild a `makeHuman` feature into `meshBody` arrays.
 *
 * Float32 on the way out because that is what the viewport uploads; the whole morph and the joint
 * centroids happen in Float64 upstream, so the single narrowing is here at the boundary and never inside
 * an accumulation.
 */
export function makeHumanBodyMesh(feature: MakeHumanFeature): MakeHumanMesh {
  const body = buildMakeHumanFeature(feature);
  const positions = Float32Array.from(body.surface.positions);
  const indices = Uint32Array.from(body.surface.indices);
  const level = makeHumanSubdivisionLevel(feature);
  return {
    positions,
    normals: computeVertexNormals(positions, indices),
    indices,
    sourceUv: Float32Array.from(body.surface.uvs),
    sourceVertex: body.surface.sourceVertex,
    joints: body.joints,
    statureMm: body.statureMm,
    subdivision: level === 0 ? undefined : makeHumanSubdivisionPlan(makeHumanCorpus().base, level),
  };
}

/** A body surface ready to upload: interleaved positions, normals, uvs and triangles. */
export interface MakeHumanRenderMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly sourceUv: Float32Array;
}

/**
 * The RENDER POSITIONS for a body, at whatever pose its cage is currently in — refined, and carrying the
 * thorax detail channel when a rib model is supplied.
 *
 * `cagePositions` is the CAGE-resolution split surface — `mesh.positions` at rest, or the output of
 * `deform()` once the armature is posed. That argument is the whole contract: subdivision happens AFTER
 * skinning, every time, and a caller cannot accidentally get the other order because there is no
 * signature here that accepts a refined mesh.
 *
 * POSITIONS ALONE, split out of {@link makeHumanRenderMesh}, because the POSE LOOP calls this every frame
 * and throws normals away: the viewport writes the position attribute and then runs three.js's own
 * `computeVertexNormals()` on the live geometry, so recomputing them here over 428,096 triangles would be
 * pure waste. Splitting rather than duplicating is the point — the two guards below are the channel's
 * only refusals, and a per-frame path that re-implemented the sequence would be free to drift off them.
 *
 * At level 0 this is the cage itself, returned by identity rather than recomputed, so a consumer can call
 * it unconditionally instead of branching on whether the feature declared a level.
 */
export function makeHumanRenderPositions(
  mesh: MakeHumanMesh,
  cagePositions: ArrayLike<number> = mesh.positions,
  ribs?: ThoraxRibModel,
  spine?: ThoraxSpinePose,
): Float32Array {
  // A POSED CAGE WITH AN UNPOSED RIB CAGE IS REFUSED. The rib model is fitted to REST joint centroids,
  // so a caller who poses the cage and says nothing about the spine gets relief that stays where the
  // rest skeleton was while the skin walks off it — which on screen is not "the ribs did not follow",
  // it is ribs SLIDING UNDER THE SKIN, worse than having no ribs at all. The identity check is the
  // same one this function already branches on at level 0: `mesh.positions` IS the rest cage, and any
  // other array is a claim that something moved.
  if (ribs && cagePositions !== mesh.positions && !spine)
    throw new Error(
      "the thorax detail channel was given a cage that is not the rest cage and no spine chain: the " +
        "rib cage would stay at rest while the skin moves. Pass bindThoraxSpine(makeHumanThoraxSpine(…))",
    );
  // THE DETAIL CHANNEL IS ONLY OFFERED ON A REFINED SURFACE, and that is a refusal rather than an
  // omission. The corrugation has a 30 mm pitch, so Nyquist wants ~15 mm sampling and the cage's
  // anterior thorax is 14.67 mm at the MEDIAN and 23.48 mm at p90 — applying it there would alias most
  // of it away and report the leftover as anatomy, which is precisely the mistake `subdivision.ts`
  // exists to document. A caller that asks for ribs without refinement is asking for a measurement to
  // be destroyed on the way to the screen, so it throws instead.
  if (ribs && !mesh.subdivision)
    throw new Error(
      "the thorax detail channel needs a refined surface: the rib corrugation has a 30 mm pitch and " +
        "the cage samples the anterior thorax at 14.67 mm (p90 23.48 mm), which cannot carry it",
    );
  if (!mesh.subdivision)
    return cagePositions === mesh.positions ? mesh.positions : Float32Array.from(cagePositions);
  const surface = refineMakeHumanSurface(mesh.subdivision, cagePositions, mesh.sourceVertex);
  if (!ribs) return Float32Array.from(surface);
  // Fitted to THIS body's own thoracic joints, then applied to the surface that body currently has.
  // Nothing reads a macro parameter: a heavier body's skin is further from the same rib cage, and the
  // measured exponential does the rest. The joints are the REST centroids under a pose too — the model
  // stays in the rest frame and `spine` undoes the pose on the query, so re-fitting to posed joints
  // would be a second, contradictory binding.
  const fitted = fitThoraxRibs(ribs, new Map(mesh.joints.map((j) => [j.name, j.position])));
  return Float32Array.from(displaceThorax(fitted, surface, spine).positions);
}

/**
 * The surface to actually draw for a body: {@link makeHumanRenderPositions} plus the normals, triangles
 * and texture UVs that go with it.
 *
 * The normals come off the DISPLACED positions, because the detail channel's whole product is a change in
 * shading and normals taken before it would report the surface it replaced.
 */
export function makeHumanRenderMesh(
  mesh: MakeHumanMesh,
  cagePositions: ArrayLike<number> = mesh.positions,
  ribs?: ThoraxRibModel,
  spine?: ThoraxSpinePose,
): MakeHumanRenderMesh {
  const positions = makeHumanRenderPositions(mesh, cagePositions, ribs, spine);
  if (!mesh.subdivision)
    return {
      positions,
      // Identity, not equality: an unrefined REST body renders the array it was built with, so its
      // normals are already computed and re-deriving them would be the same arithmetic twice.
      normals:
        positions === mesh.positions ? mesh.normals : computeVertexNormals(positions, mesh.indices),
      indices: mesh.indices,
      sourceUv: mesh.sourceUv,
    };
  return {
    positions,
    normals: computeVertexNormals(positions, mesh.subdivision.indices),
    indices: mesh.subdivision.indices,
    sourceUv: Float32Array.from(mesh.subdivision.uvs),
  };
}

/**
 * The armature for a built body, in millimetres — bones, hierarchy, and roll off the declared planes.
 *
 * Built from the FULL morphed mesh the body retained, because the skeleton names vertices past the body
 * slice. See `skeleton.ts` for the derivation and the house bone vocabulary.
 */
export function makeHumanRig(body: MakeHumanBody): MakeHumanRig {
  const corpus = makeHumanCorpus();
  return buildMakeHumanRig(corpus.base, body.morphed, corpus.skeleton);
}

/**
 * The house spine, proximal-first — `spine` at the pelvis through `spine.5` at the neck.
 *
 * Named here rather than derived from the hierarchy because "which bones the thorax rides" is anatomy,
 * not topology: the chain from the pelvis to the neck is what a rib cage hangs off, and walking parents
 * from the clavicle would sweep in the shoulder as well. `skeleton.ts` renumbers MakeHuman's
 * distal-first `spine05…spine01` into these, so this order is craniocaudal by construction.
 */
export const MAKEHUMAN_SPINE_CHAIN: readonly string[] = [
  "spine",
  "spine.2",
  "spine.3",
  "spine.4",
  "spine.5",
];

/**
 * The spine chain of a rig, paired with what a pose does to it — the input {@link bindThoraxSpine} wants.
 *
 * `matrices` is `skinMatrices(rig.armature, pose)`, the SAME array `deform()` skins the cage with, so
 * the rib cage cannot ride a different transform from the skin over it. Passing anything else is how
 * the two drift, which is why this takes the matrices rather than the pose.
 */
export function makeHumanThoraxSpine(
  rig: MakeHumanRig,
  matrices: readonly Mat4[],
): ThoraxSpineBone[] {
  return makeHumanThoraxSpineFromBones(
    MAKEHUMAN_SPINE_CHAIN.map((name) => {
      const index = rig.boneIndex.get(name);
      if (index === undefined)
        throw new Error(`the rig has no ${name} bone to bind the rib cage to`);
      const bone = rig.armature.bones[index]!;
      const matrix = matrices[index];
      if (!matrix) throw new Error(`no skinning matrix for bone ${index} (${name})`);
      return { name, head: bone.head, tail: bone.tail, matrix };
    }),
  );
}

/**
 * The same chain, selected out of an ARBITRARY posed armature by the house bone names.
 *
 * This is the form the render path uses, because the viewport poses a body through whatever armature the
 * DOCUMENT binds to it — not through a `MakeHumanRig` object, which exists only inside a rebuild. The
 * selection stays by NAME rather than becoming a geometric search, and that is a measured choice rather
 * than a stylistic one: the obvious geometric derivation (take the bone nearest the rib cage's centroid
 * and walk contiguous parents and single children) returns `root → spine → spine.2 → spine.3 → spine.4`
 * on hm08's own rig — it picks up `root`, which is not a thoracic bone, and stops short of `spine.5`
 * because `spine.4` does not present a single contiguous child. A derivation that cannot reproduce the
 * chain §37 measured is not a cheaper way of getting the same answer, it is a different answer.
 *
 * So an armature WITHOUT the house spine throws. The alternative would be binding the rib cage to some
 * other chain and rendering it, and a rib cage riding the wrong bones is the exact failure the binding
 * exists to prevent: relief that slides under the skin instead of travelling with it.
 */
export function makeHumanThoraxSpineFromBones(bones: readonly PosedBone[]): ThoraxSpineBone[] {
  const byName = new Map(bones.map((bone) => [bone.name, bone]));
  return MAKEHUMAN_SPINE_CHAIN.map((name) => {
    const bone = byName.get(name);
    if (!bone)
      throw new Error(
        `the armature posing this body has no ${name} bone, so the thorax rib cage cannot be bound to ` +
          `it. A makeHuman body must be rigged with makeHumanRig(), whose spine is ` +
          `${MAKEHUMAN_SPINE_CHAIN.join(" → ")}`,
      );
    return { head: bone.head, tail: bone.tail, matrix: bone.matrix };
  });
}

/**
 * The skin weights for a built body, ready to become `SkinBinding.weights`.
 *
 * Stored rather than left to `computeAutoWeights`, and stored is SAFE here in a way it was not for the
 * parametric proxy: a `.target` only moves vertices, so topology is fixed under morphing and weights
 * computed once stay valid at every parameter setting. The proxy's `detail` parameter changed the vertex
 * COUNT, which is why weights were omitted there — that decision does not transfer and must not be
 * inherited. See `weights.ts` for what importing buys over auto-weighting.
 */
export function makeHumanSkinWeights(body: MakeHumanBody, rig: MakeHumanRig): SkinWeights {
  // `rig.sourceNames`, NOT `armature.bones[].name`. The weight file's groups are keyed by MakeHuman's
  // own bone names while the armature is keyed by the house vocabulary, and `SkinWeights.boneIndex`
  // indexes the bones array — so the parallel source-name array is exactly the join key, and passing
  // the house names would fail loudly on the first group rather than mis-binding quietly.
  return bindSkinWeights({
    weights: makeHumanCorpus().skinWeights,
    sourceVertex: body.surface.sourceVertex,
    boneNames: rig.sourceNames,
  });
}

/**
 * Area-weighted vertex normals over a triangle soup.
 *
 * Area-weighted rather than angle-weighted: the cross product is already the doubled area, so summing it
 * unnormalised gives the standard result for free, and the body's quads are split into two triangles of
 * unequal area where angle weighting would visibly favour the thinner one along the UV seams.
 */
function computeVertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 3;
    const b = indices[i + 1]! * 3;
    const c = indices[i + 2]! * 3;
    const abx = positions[b]! - positions[a]!;
    const aby = positions[b + 1]! - positions[a + 1]!;
    const abz = positions[b + 2]! - positions[a + 2]!;
    const acx = positions[c]! - positions[a]!;
    const acy = positions[c + 1]! - positions[a + 1]!;
    const acz = positions[c + 2]! - positions[a + 2]!;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const o of [a, b, c]) {
      normals[o] = normals[o]! + nx;
      normals[o + 1] = normals[o + 1]! + ny;
      normals[o + 2] = normals[o + 2]! + nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i]!;
    const y = normals[i + 1]!;
    const z = normals[i + 2]!;
    const length = Math.hypot(x, y, z);
    // A vertex with no area around it cannot have a normal, and inventing one hides a degenerate mesh.
    if (!(length > 0)) throw new Error(`surface vertex ${i / 3} has no incident triangle area`);
    normals[i] = x / length;
    normals[i + 1] = y / length;
    normals[i + 2] = z / length;
  }
  return normals;
}
