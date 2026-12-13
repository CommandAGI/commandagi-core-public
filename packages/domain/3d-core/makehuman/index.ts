/**
 * THE MAKEHUMAN PORT — one import point for the whole module.
 *
 * A body is `parameters → weighted target stack → morph over all 19,158 vertices → joint centroids →
 * body slice`. `buildHuman` is the composed form and the one that gets the ORDER right; the pieces are
 * exported beside it because the rig import needs the joint frame on its own.
 *
 * `feature.ts` is the document-facing end of that: a `makeHuman` feature carries the eleven macro numbers
 * and rebuilds into a `meshBody` (required — the viewport skips B-rep bodies when resolving skin), with
 * `corpus.ts` bridging the fetched assets into the synchronous rebuild. `weights.ts` imports MakeHuman's
 * own shipped per-vertex skin weights, which REPLACES `rig.ts`'s auto-weighting rather than tuning it.
 *
 * Read `provenance.ts` first if you are touching the data: the assets are CC0 and mirrored, the upstream
 * Python is AGPL/GPL and is not the source of any line here.
 *
 * `test-support.ts` is deliberately NOT re-exported — it reads the filesystem and belongs to the tests.
 */

export {
  BASEMESH_MAGIC,
  DM_TO_MM,
  SKINWEIGHTS_MAGIC,
  SKIN_WEIGHT_STEP,
  TARGET_DELTA_STEP_DM,
  TARGET_MAGIC,
  decodeBaseMesh,
  decodeSkinWeights,
  decodeTarget,
  encodeBaseMesh,
  encodeSkinWeights,
  encodeTarget,
  skinWeightRows,
  targetDeltas,
  type BaseMesh,
  type BaseMeshGroup,
  type PackedSkinWeights,
  type PackedTarget,
  type PackedWeightGroup,
  type SkinWeightRow,
  type TargetDelta,
} from "./format";

export {
  MACRO_AXES,
  NEUTRAL_MACRO_PARAMETERS,
  RACE_TOKENS,
  RESERVED_TOKENS,
  axisFactors,
  macroAxis,
  macroFactors,
  raceFactors,
  tentWeights,
  type MacroAxis,
  type MacroAxisId,
  type MacroFactor,
  type MacroKnot,
  type MacroParameters,
  type RaceToken,
  type SliderAxisId,
} from "./macro";

export {
  EXTERNAL_SEXUAL_ANATOMY_DIRS,
  MACRO_EXCLUSIONS,
  MACRO_FAMILIES,
  YOUTH_AGE_TOKENS,
  enumerateMacroTargets,
  parseTargetFactors,
  refuseYouthSexualAnatomy,
  solveMacroTargets,
  targetPath,
  violatesYouthNeutrality,
  type FamilyExclusion,
  type FamilySegment,
  type SolveOptions,
  type TargetFamily,
  type WeightedTarget,
} from "./targets";

export { feetOnGround, morphBaseMesh, sliceBody, type AppliedTarget } from "./morph";

export {
  JOINT_GROUP_PREFIX,
  jointCentroid,
  jointFrameMap,
  jointFrames,
  jointPosition,
  type JointFrame,
} from "./joints";

export { buildBodySurface, type BodySurface } from "./surface";

export {
  HOUSE_BONE_NAMES,
  boneId,
  buildMakeHumanRig,
  decodeSkeleton,
  houseBone,
  houseBoneName,
  maxJointVertex,
  type MakeHumanRig,
  type MakeHumanRigReport,
  type MakeHumanSkeleton,
  type SkeletonBoneDecl,
  type SkeletonJson,
} from "./skeleton";

export {
  GIRTH_SITES,
  LANDMARK_SITES,
  bodyGirths,
  girthAt,
  landmarkMap,
  landmarks,
  type BoneEnd,
  type Girth,
  type GirthSite,
  type Landmark,
  type LandmarkSite,
} from "./landmarks";

export {
  ANSUR2_COVERAGE_GAP,
  GIRTH_ANSUR_JOIN,
  ansur2Percentile,
  ansur2Stats,
  ansur2Variable,
  formatGirthScores,
  scoreGirths,
  type Ansur2Percentile,
  type Ansur2Sex,
  type Ansur2Verdict,
  type GirthAnsurJoin,
  type GirthAnsurMatch,
  type GirthAnsurUnmatched,
  type GirthScore,
} from "./ansur2";

export {
  ANSUR2_PERCENTILE_LEVELS,
  ANSUR2_SOURCE_SHA256,
  ANSUR2_VARIABLES,
  type Ansur2SexStats,
  type Ansur2Variable,
} from "./ansur2-reference";

export { applyResolvedTargets, bodyJointMap, buildHuman, type MakeHumanBody } from "./human";

export { TargetCache, resolveStack, type ObjectFetcher } from "./loader";

export {
  bindSkinWeights,
  deformingBoneNames,
  influenceCount,
  normalizeSkinWeights,
  type NormalizedSkinWeights,
} from "./weights";

export {
  hasMakeHumanCorpus,
  makeHumanCorpus,
  setMakeHumanCorpus,
  type MakeHumanCorpus,
} from "./corpus";

export {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  MAKEHUMAN_SEMANTIC_GROUPS,
  MAKEHUMAN_SPINE_CHAIN,
  makeHumanBodyMesh,
  makeHumanParameters,
  makeHumanRenderMesh,
  makeHumanRenderPositions,
  makeHumanRig,
  makeHumanSkinWeights,
  makeHumanThoraxSpine,
  makeHumanThoraxSpineFromBones,
  makeHumanSubdivisionLevel,
  normalizeMakeHumanParameters,
  seedMakeHumanSemanticVisibility,
  type MakeHumanMesh,
  type MakeHumanRenderMesh,
} from "./feature";

export {
  RIB_LABELS,
  THORAX_RIB_FORMAT,
  bindThoraxSpine,
  decodeThoraxRibs,
  displaceThorax,
  fitThoraxRibs,
  thoraxDetailAt,
  type ThoraxDetailSample,
  type ThoraxRib,
  type ThoraxRibModel,
  type ThoraxSpineBone,
  type ThoraxSpinePose,
} from "./ribs";

export {
  MAX_SUBDIVISION_LEVEL,
  bodyCagePositions,
  bodyCageQuads,
  makeHumanSubdivisionPlan,
  refineCage,
  refineMakeHumanSurface,
  refinedCageQuads,
  type MakeHumanSubdivisionPlan,
  type RefinementStencil,
} from "./subdivision";

export {
  MAKEHUMAN_R2_PREFIX,
  MAKEHUMAN_SOURCES,
  RIG_OBJECT_NAME,
  SKIN_WEIGHTS_OBJECT_NAME,
  rigObjectKey,
  skinWeightsObjectKey,
  targetObjectKey,
  type CorpusManifest,
  type CorpusSource,
  type MirroredObject,
  type Redistribution,
} from "./provenance";

export {
  RACE_SKIN_TONES,
  SKIN_BAKE_FILE,
  SKIN_BAKE_SHA256,
  SKIN_BAKE_SIZE,
  skinTone,
  type SkinTone,
} from "./skin";
