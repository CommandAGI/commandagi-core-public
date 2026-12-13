// UNWRAPPED SKETCH PLANES — a curved surface flattened into a 2D domain you can sketch in.
//
// > Jacob: "another big thing is sketch planes that UNWRAP onto a 2d plane. this is increadibly
// > important when we want to sketch onto curved surfaces. it shold support not only classic 1D
// > unwrapping which you might already find useful for FFC design but also 2D curved surface
// > unwrapping with legit warping and seam identification/insertion."
//
// Four files, and each one exists because of a different law:
//
//   surface.ts     the intrinsic geometry. GAUSS'S THEOREMA EGREGIUM decides what can be flattened at
//                  all, so developability is COMPUTED from the second fundamental form and never
//                  looked up from a surface's name.
//   chart.ts       one patch and its closed-form flattening, stored on the b-rep's own (u,v). A chart
//                  carrying sampled geometry is refused, because a mesh-stored unwrap makes the
//                  manufactured part depend on a render setting.
//   domain.ts      the ATLAS. An identification says "these two edges are one curve on the part"; the
//                  layout uses a spanning tree of them and everything left over IS a seam. A stitch
//                  that cannot bind is refused (L3), with the mathematics quoted.
//   distortion.ts  what a non-isometric map does to lengths, angles and areas — a FIELD, because
//                  distortion is not uniform and one number is the lie.
//   map.ts         project in, lift back out. A seam crossing is ONE conductor; a lift that splits
//                  there gives the design an open circuit nobody drew.
//   fit.ts         PHASE 2: LSCM over a triangle SCAFFOLD, fitted back onto the b-rep's own (u,v) and
//                  the scaffold thrown away. A doubly-curved patch gets a CONFORMAL map — angles
//                  preserved, area paid — because a theorem says it cannot have both.
//   facts.ts       the distortion field as W2's precondition input. No new clause, no policy table.
//   orientation.ts WHICH SIDE the material is on. A chart's normal is `Su x Sv` and therefore a fact
//                  about its PARAMETERIZATION, not about the part — the bevel's top face and the
//                  fillet it stitches to have opposite normals along their shared edge. So the side
//                  is the ANCHOR's, propagated across the identifications, exactly as the flat
//                  domain's absolute coordinates already are.
//
// See `docs/architecture/platform/EDA_IN_3D.md` §5.3 and the two decision notes it links.

export type {
  ConicalSurface,
  CylindricalSurface,
  DevelopabilityVerdict,
  FirstForm,
  ParamRect,
  PlanarSurface,
  SphericalSurface,
  SurfaceDerivatives,
  SurfaceFrame,
  ToroidalSurface,
  UnwrapSurface,
} from "./surface";
export {
  DEVELOPABLE_TOLERANCE,
  areaElement,
  firstFundamentalForm,
  gaussianCurvature,
  invertSurface,
  isDevelopable,
  orthonormalFrame,
  patchArea,
  surfaceDerivatives,
  surfaceNormal,
  surfacePeriods,
  surfacePoint,
  totalAbsoluteCurvature,
  v3,
} from "./surface";

export type {
  ChartEdge,
  ChartPlacement,
  ChartSample,
  FittedChartMap,
  UnwrapChart,
} from "./chart";
export {
  IDENTITY_PLACEMENT,
  bernstein,
  chartMapIsAffine,
  bernsteinDerivative,
  chartLocal,
  chartLocalJacobian,
  domainToLocal,
  domainToParam,
  edgeDomainAt,
  edgeParamAt,
  edgePoint3D,
  localToDomain,
  localToParam,
  paramToDomain,
  rectContains,
  sampleChart,
  tryDomainToParam,
  tryLocalToParam,
} from "./chart";

export type { FitOptions, Scaffold, ScaffoldVertex } from "./fit";
export { buildScaffold, fitConformalMap, solveLscm } from "./fit";

export {
  BARREL_HEIGHT,
  BARREL_RADIUS,
  BEVEL_FOOT,
  BEVEL_LENGTH,
  BEVEL_RADIUS,
  BEVEL_TOP,
  BEVEL_WEB,
  CHANNEL_FACE,
  CHANNEL_LENGTH,
  CHANNEL_RADIUS,
  CONE_HALF_ANGLE,
  CONE_HEIGHT,
  CONE_RADIUS,
  CONE_SPAN,
  DOME_RADIUS,
  STRETCH_FACTOR,
  barrelAtlas,
  barrelSpec,
  bevelAtlas,
  bevelSpec,
  channelAtlas,
  channelSpec,
  coneAtlas,
  coneSpec,
  conformalDomeAtlas,
  conformalDomeSpec,
  domeAtlas,
  domeSpec,
  fittedCylinderChart,
  stretchedPlaneChart,
  stretchedPlaneSpec,
  tubeAtlas,
  tubeSpec,
} from "./fixtures";

export type { DistortionField, DistortionSample } from "./distortion";
export { ISOMETRY_TOLERANCE, distortionAt, distortionField } from "./distortion";

export type {
  ChartDistortionSummary,
  UnwrapDomain,
  UnwrapDomainSpec,
  UnwrapIdentification,
} from "./domain";
export {
  assertParametricOnly,
  buildUnwrapDomain,
  chartAtDomainPoint,
  chartsAtDomainPoint,
  summarizeDistortion,
} from "./domain";

export type {
  DomainCrossing,
  LengthMeasurement,
  LiftedConductor,
  LiftedNet,
  LiftedPath,
  LiftedPoint,
  LiftedVertex,
  ProjectedPoint,
} from "./map";
export { JOIN_TOLERANCE, liftPath, liftPoint, liftedNet, measurePath, projectPoint } from "./map";

export { planarRunFacts } from "./facts";

export type { MaterialSide } from "./orientation";
export { atlasSides } from "./orientation";

export type { PlanarTrim, PlanarTrimSegment } from "./trim";
