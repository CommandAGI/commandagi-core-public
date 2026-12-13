// @commandagi/app-eda — EDA (KiCad PCB/schematic) pure engine barrel.
// Documents (parse/serialize), DRC/ERC/connectivity engines, and edit commands — everything the
// agent editor tools need WITHOUT the wasm/DOM-bound autoroute/zone-fill/spice/gerber/3d layers
// (those stay in the web editor).
// THE BOARD, AS THE DOCUMENT PROJECTS IT — what every board tool reads, and the operations over it.
export { projectBoard, DocumentBoard, NonPlanarBoardError } from "./lib/model/board-view";
export type {
  BoardView,
  RoutableBoard,
  FillableBoard,
  RouteSink,
  ZoneFillSink,
  PlacementSink,
} from "./lib/model/board-view";
export {
  addBoardTrack,
  addBoardVia,
  checkBoardRules,
  fabricateBoard,
  fillBoardZones,
  plotBoard,
} from "./lib/model/board-operations";
export type {
  BoardFillResult,
  FabricateOptions,
  OutputFile,
  PlotOptions,
  ZoneFill,
} from "./lib/model/board-operations";
// The board's one router (docs/eda-layout.md § routing).
export { routeLayout } from "./lib/layout/route";
export type { LayoutRouteOptions, LayoutRouteResult } from "./lib/layout/route";
export { SchDocument } from "./lib/model/sch-doc";
export { runDrc, DEFAULT_DRC_RULES } from "./lib/engine/drc";
export type { DrcRules } from "./lib/engine/drc";
export { runErc } from "./lib/engine/erc";
export { computeNetlist, netForPoint } from "./lib/engine/connectivity";
export * as schCommands from "./lib/edit/sch-commands";
// Isomorphic exporters shared by the web editor, the Worker, and the headless eda-eval service.
// SPICE deck generation (the native-ngspice runner tail lives in packages/applets/eda/eval) and the 3D board
// model (OBJ + STEP; headless 3D evaluation is provided by the shared 3d-design-eval / OCC service).
export { exportSpice, buildAnalysisCard } from "./lib/export/spice-netlist";
export type {
  SpiceOptions,
  SpiceResult,
  SpiceAnalysis,
  SpiceAnalysisParams,
} from "./lib/export/spice-netlist";
export { exportObj, boardStep, boardProfile, boardModelFiles } from "./lib/export/model3d";
export type { BoardStepOptions, BoardStepReport } from "./lib/export/model3d";
export {
  footprintModelReferences,
  modelImporterForSource,
  pcbToThreeDDocument,
  projectPcbToThreeD,
} from "./lib/model/board-3d-bridge";
export type {
  PcbModelReference,
  PcbModelTransform,
  PcbThreeDComponent,
  PcbThreeDProjection,
  PcbToThreeDOptions,
  ResolvedPcbModel,
  ThreeDModelImporter,
} from "./lib/model/board-3d-bridge";
export { makeCommand } from "./lib/edit/command";
export type { Command } from "./lib/edit/command";
export type { Pt } from "./lib/core/geometry";
