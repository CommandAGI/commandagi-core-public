/**
 * The lens scene compilers. One entry per lens kind, keyed by the id the `.vizx` and the lens registry
 * already use, so a caller that has a document has a compiler without a second lookup table.
 */
export * from "./contract.js";
export {
  compileSeriesScene,
  parseSeries,
  seriesBounds,
  fmtNum,
  shortT,
  type SeriesPoint,
} from "./series.js";
export { compileChordScene, chordLayout, chordRadius, parseChord, type ChordData, type ChordGroup } from "./chord.js";
export {
  compileGraphScene,
  edgeStrokeStyle,
  glyphFor,
  glyphPath,
  graphPositions,
  nodeRadius,
  parseCamera,
  parseGraph,
  parsePins,
  shadeFor,
  DIRECTED_FAMILIES,
  FAMILY_STYLE,
  KIND_GLYPH,
  MODALITY_SHADE,
  type EdgeLineStyle,
  type Glyph,
  type GraphCamera,
  type GraphLensData,
  type GraphLensEdge,
  type GraphLensNode,
} from "./graph.js";
export {
  hash01,
  layoutGraph,
  positionsOf,
  seedLayout,
  seedPositions,
  stepLayout,
  CENTER,
  DAMP,
  DEFAULT_TICKS,
  REPULSION,
  REST,
  SPRING,
  type LayoutEdgeRef,
  type LayoutGraph,
  type LayoutNodeRef,
  type LayoutNodeState,
  type LayoutOptions,
  type LayoutPoint,
  type LayoutState,
  type SeedOptions,
  type StepOptions,
} from "./graph-layout.js";
export {
  compileFlowScene,
  flowLayers,
  flowLayout,
  flowNaturalHeight,
  parseFlow,
  NODE_W as FLOW_NODE_W,
  type FlowBox,
  type FlowData,
  type FlowLayers,
  type FlowLink,
  type FlowNode,
  type FlowRibbon,
} from "./flow.js";
export {
  compileMatrixScene,
  matrixLayout,
  matrixRange,
  matrixRatio,
  parseMatrix,
  type MatrixData,
  type MatrixLayout,
  type MatrixRange,
} from "./matrix.js";
export {
  compileRadialScene,
  parseRadial,
  radialAngle,
  radialRadius,
  DEFAULT_THRESHOLD as RADIAL_DEFAULT_THRESHOLD,
  type RadialData,
} from "./radial.js";
export {
  compileTimelineScene,
  parseEventDate,
  parseTimeline,
  shortDate,
  timelineContentWidth,
  timelinePositions,
  DEFAULT_HEIGHT as TIMELINE_DEFAULT_HEIGHT,
  type TimelineData,
  type TimelineEvent,
} from "./timeline.js";
export {
  compileTreemapScene,
  fmtTreemapValue,
  nodeValue,
  parseTree,
  squarify,
  treemapHeight,
  treemapLayout,
  type TreeNode,
  type TreemapTile,
} from "./treemap.js";

import type { LensSceneCompiler } from "./contract.js";
import { compileSeriesScene } from "./series.js";
import { compileChordScene } from "./chord.js";
import { compileFlowScene } from "./flow.js";
import { compileGraphScene } from "./graph.js";
import { compileMatrixScene } from "./matrix.js";
import { compileRadialScene } from "./radial.js";
import { compileTimelineScene } from "./timeline.js";
import { compileTreemapScene } from "./treemap.js";

/** Every lens that has a portable compiler. A kind absent here has NOT been migrated — the caller
 *  falls back to its interactive renderer and there is no headless path for it yet, which is a fact
 *  worth being able to read off this object rather than discovering at render time.
 *
 *  All eight are here. `graph` was the last, and it arrived once its force simulation was lifted out
 *  of the animation loop into `graph-layout.ts` — where it turned out to have been deterministic all
 *  along — so its picture is a function of `(document, pins)` like every other lens's is of its
 *  document. */
export const LENS_SCENE_COMPILERS: Readonly<Record<string, LensSceneCompiler>> = {
  series: compileSeriesScene,
  chord: compileChordScene,
  flow: compileFlowScene,
  graph: compileGraphScene,
  matrix: compileMatrixScene,
  radial: compileRadialScene,
  timeline: compileTimelineScene,
  treemap: compileTreemapScene,
};
