/**
 * OpenCascade.js WASM bindings.
 */

export type {
  OccApi,
  MeshData,
  ShapeHandle,
  FaceHandle,
  EdgeHandle,
  VertexHandle,
  ProjectionResult,
  ProjectedEdge2D,
  ProjectedEdgeType,
  // Edge type detection
  EdgeType,
  EdgeGeometryData,
  EdgeLineData,
  EdgeCircleData,
  EdgeArcData,
  EdgeEllipseData,
  EdgeSplineData,
  EdgeOtherData,
  // Face type detection
  FaceType,
  FaceGeometryData,
  FacePlaneData,
  FaceCylinderData,
  FaceConeData,
  FaceSphereData,
  FaceTorusData,
  FaceSplineData,
  FaceOtherData,
  // Ray casting (for conformal projection)
  RayCastHit,
  // Offset and conformal coating operations
  OffsetJoinMode,
  PipeShellOptions,
  DrapeResult,
} from "./api";

// The editor's thread speaks `OccApi` through an observation (`./payload.ts`); the kernel itself (OCCT 8, occt-wasm)
// runs in the 3D service and in the page's kernel worker (docs/local-platform.md § kernels).
export type { WasmLoadProgress } from "../progress";

// The OCC API over one occt-wasm kernel.
export { OccApiImpl } from "./impl";
