"use client";
// @raw-canvas-ok: the live DRAG PREVIEW (a rubber band while a shape is being created) is
//   interaction chrome, not a document render — it exists for the ~200ms before the shape becomes a
//   graph node, and routing it through a scene compile would cost a full evaluate per pointer move.
//   Everything that renders the DOCUMENT goes through `./render.ts`.
// Draw — the 2D SUBSTRATE editor. The document is a UNIVERSAL OP-GRAPH (`@commandagi/app-draw/graph`) —
// THE source of truth — and this component projects it into two modes (vector / diagram) over the SAME
// graph (switching modes never forks it):
//   • a PAGE  = a terminal `composite` node; a LAYER = a `group` feeding it; CONTENT (shapes/text/brush/
//     image/connectors/sticky groups) = nodes wired into a layer group's `children`.
//   • Every tool is a GRAPH EDIT: pen/rect/ellipse/line → shape nodes, text → a `text` node + a textarea
//     overlay, sticky → a nested group, connectors → a `connector` bound to two nodes; select/move/scale
//     mutate node geometry params (hit-tested via the evaluated per-node `nodeBounds`). The canvas renders
//     the EVALUATED graph live.
//   • It RENDERS raster content (`brush-stroke`, `raster-layer`) that it no longer AUTHORS. Those ops are
//     document vocabulary — app-paint writes them, app-3d-design composes them, drawings hold
//     them — and the brush/airbrush/fill/eraser tools that used to create them here went with the `paint`
//     mode, because app-paint is the brush editor and one job wants one editor.
// A DRAWING IS CODE (`<name>.draw.tsx`, docs/formats.md § code as the source of truth): the file runs in the sandbox,
// its graph is the document, and each edit is written back into the file (`../code-source.ts`) when the gesture ends.
// A change to the file from elsewhere is read and drawn the same way. An image opened here (an `.svg`, a raster image)
// is an import: its first save writes `<stem>.draw.tsx` beside it, as the first edit of an empty file.
// State (graph + history) lives in `useDrawStore`; the renderer (render.ts) + graph edits (graphdoc.ts) are
// pure; per-mode toolsets are in modes.ts; the loader (loader.ts) imports images and reads the image files a drawing
// names. See docs/architecture/platform/EDITORS.md.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icons, cn, type DropMenuItem } from "@commandagi/ui";
import { CodeSourceBanners, FocusFrame } from "@commandagi/appkit-ui";
import { confirmSheet } from "@commandagi/appkit-ui";
import { SelectionPalette, resolveSelectionPalette, track } from "@commandagi/appkit-ui";
import { ImportNotice, type ToolMode } from "@commandagi/appkit-ui";
import {
  FillStrokeSwatches,
  KitIcon,
  NumberField,
  OptionField,
  OptionsBar,
  OptionsSeparator,
  SelectField,
  StatusBar,
  ToolSearch,
  useCommands,
  type Hint,
  type PaintTarget,
  type QuickAction,
  type StudioCommand,
  Inspector,
  InspectorSection,
  FieldRow,
  SliderRow,
  ownsKeys,
} from "@commandagi/appkit-ui/studio/creative";
import { BLENDS } from "./blendLabels.js";
import { pathData } from "../code-source.js";
import {
  ShellLibrary,
  useLibraryDrop,
  toastError,
} from "@commandagi/appkit-ui";
import { useEditorModes } from "@commandagi/appkit-ui";
import { usePublishEditorGraph } from "@commandagi/appkit-ui";
import { OpPanel, OperationPanelBody, ToolOptionsBar, useDeclaredCommands, useToolOptions, type Operation, type PickContext, type Tool } from "@commandagi/appkit-ui";
import { checkParams, initialParams } from "@commandagi/appkit-ui/operations/define";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import {
  DRAW_OPERATIONS,
  ERASER_TOOL,
  NETLABEL_TOOL,
  PAINTBRUSH_TOOL,
  POLYGON_TOOL,
  SKETCH_TOOL,
  STAR_TOOL,
  drawOperation,
  type DrawOperationContext,
} from "../operations.js";
import { eraseWith, paintParams, roundPt, roundSubpath, round2, shapesOf, type ExportOptions } from "../operate.js";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { usePublishDeixisPicker, regionHitsRect } from "@commandagi/appkit-ui/editorDeixis";
import { relativeFrom, type RefFileMeta } from "@commandagi/document/references";
import { NODE_ASSET_PARAM } from "@commandagi/document/package";

/** `rel` (relative to the document at `docPath`) as a path relative to the referring document's folder. */
function siblingOf(docPath: string, rel: string): string {
  const cut = docPath.lastIndexOf("/");
  return cut >= 0 ? `${docPath.slice(0, cut + 1)}${rel}` : rel;
}
import {
  createDrawGraph,
  evaluateDrawGraph,
  createDrawCtx,
  drawMeta,
  addDrawNode,
  listPages,
  addPage,
  removePage,
  movePage,
  renamePage,
  compositeId,
  drawRegistry,
  rectParams,
  ellipseParams,
  lineParams,
  textParams,
  drawDescriptor,
  rasterOf,
  type RasterValue,
  type DrawEvalResult,
  type DrawEvalCtx,
  type Draw2DValue,
  type Bounds,
} from "@commandagi/app-draw/graph";
import { surfaceFromBytes, surfaceToBytes } from "@commandagi/2d-core/image";
import {
  setLiterals,
  setDisabled,
  connect,
} from "@commandagi/document/graph/mutate";
import { type PackageRef, type InstanceResolver } from "@commandagi/document/graph";
import { isLink, linkOf, linkSrc, prepareLinks, type LinkCache, type LinkLoader, type LinkParam, type Links } from "@commandagi/app-draw/graph";
import { LinkSection } from "./panels/LinkSection.js";
import type { OpGraph, GraphNode } from "@commandagi/document/graph/types";
import {
  genNodeModelId,
  resolveGenNodeInputs,
  registerGenNodes,
  GEN_NODE_PROVENANCE_KEY,
  genOutputRecord,
} from "@commandagi/document/genmodels";
import type { Vec2 } from "@commandagi/app-draw/types";
import { useDrawStore } from "./store.js";
import { runInWorker } from "@commandagi/document/code";
import { codeSession } from "@commandagi/document/code/session";
import { saveUntitled } from "@commandagi/appkit-ui/codeSession";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { adoptDrawingIds, drawingMeaning, emptyDrawing, writeBackDrawing } from "../code-source.js";
import {
  addLayer,
  addShape,
  addConnector,
  addStickyGroup,
  setConnectorEndpoint,
  removeSubtree,
  duplicateSubtree,
  reorderChild,
  parentOf,
  listLayers,
  patchLayer,
  removeLayer,
  duplicatePage,
  normalizeLayers,
  resizePage,
  pageContentNodeIds,
  pageSize,
  pageBackground,
  nodeBoundsOf,
  topContentAt,
  connectorEndpoints,
  transformSubtree,
  snapshotParams,
  translateAff,
  scaleAff,
  groupNodes,
  ungroupNode,
  moveChildTo,
  replaceNode,
  nodeHit,
  makeClipGroup,
  releaseClipGroup,
  clipParts,
  makeCompound,
  compoundParts,
  expandCompound,
} from "./graphdoc.js";
import {
  createDrawSelectionPalette,
  paletteMax,
  type DrawAlignEdge,
  type DrawSelection,
} from "./selectionPalette.js";
import {
  anchorsInPolygon,
  anchorsInRect,
  anchorsOf,
  averageAnchors,
  convertAnchor,
  cutAt,
  deleteAnchor,
  dragAnchorHandles,
  fitPolyline,
  insertAnchor,
  insidePolygon,
  isSmooth,
  joinPaths,
  joinTwo,
  moveAnchor,
  moveAnchors,
  nearestOnPath,
  placedSubpaths,
  polylineSubpath,
  starPoints,
  strokeRegion,
  COMPOUND_OP,
  type PathShape,
  type PathfinderOp,
} from "./pathops.js";
import type { SubPath } from "@commandagi/app-draw/types";
import { paintPageInto, renderPagesPdf } from "./render.js";
import { clampZoom, fitZoom, toDocument } from "./viewport.js";
import { rasterPreviewDataUrl } from "./preview.js";
import { hydrateRasters, importDrawGraph, pixelFileOf, placeBitmapBesideCode } from "./loader.js";
import { pageToPng, pageToSvg, pageToWebp, download } from "./export.js";
import { TOOLS_BY_MODE, DEFAULT_TOOL, ALL_TOOLS, toolDef, type ToolId } from "./modes.js";
import { TOOL_GLYPHS } from "./toolGlyphs.js";
import { BRUSH_LIBRARY, brushOutline } from "./brush.js";
import { NO_SCHEMATIC_HOST, type SchematicGesture, type SchematicHost } from "../schematic/host.js";
import type { DrawModeId } from "@commandagi/app-draw";
import { LayersPanel } from "./panels/LayersPanel.js";
import { PagesPanel } from "./panels/PagesPanel.js";
import { KIND_KEYS, PropertiesPanel, paintOf } from "./panels/PropertiesPanel.js";
import { PATHFINDER_GLYPHS } from "./panels/glyphs.js";
import { LinkPicker } from "./panels/LinkPicker.js";
import { useTranslations } from "../messages.js";
import {
  SKETCH_NODE_TYPE,
  cloneSketch,
  pageToSketch,
  readSketch,
  sketchPlacement,
  sketchToPage,
  solveSketchNode,
} from "@commandagi/app-draw/graph";
import {
  deleteEntity,
  emptySketch,
  newSketchId,
  sketchFreedom,
  sketchProblems,
  sketchSegmentSamples,
  solveSketch,
  toggleConstruction,
  type Sketch,
  type SketchId,
} from "@commandagi/2d-core/sketch";
import {
  entityAt,
  movePoint,
  pickAt,
  sketchClick,
  sketchFinish,
  sketchPreview,
  type SketchGesture,
} from "./sketchTools.js";
import { useSketchSolver } from "./useSketchSolver.js";
import { SketchPanel, type SketchPanelSolve } from "./panels/SketchPanel.js";
import { installGeometryKernel } from "@commandagi/app-draw/graph";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";

import { literals, connectedBindings, isWire } from "@commandagi/document/graph";
// THE POLYGON KERNEL, INJECTED. Draw is published and must not depend on clipper; the editor is a host
// that can afford it, so it installs `@commandagi/polygon-core`'s kernel once, for every evaluation on
// the page — `clip` of vector content is then a real polygon intersection (graph/context.ts).
const GEOMETRY = registerClipperKernel(builtinGeometryOperators());
installGeometryKernel(GEOMETRY);

type Pt = Vec2;

/** Node types whose params include `fill` (`../graph/input-spec.ts`'s RECT/ELLIPSE/POLYGON/PATH/TEXT specs)
 *  — the whitelist the Selection Palette's Fill dropdown gates on (`DrawSelection.fillable`), so it is
 *  never offered for a connector (which has `stroke`, not `fill`), an image (raster pixels) or a group
 *  (structural, no paint of its own). */
const FILL_PARAM_TYPES = new Set(["rect", "ellipse", "polygon", "path", "text"]);
/** What the fill and stroke swatches paint: the shapes, and a compound (its own paint is what it draws). */
const PAINT_PARAM_TYPES = new Set([...FILL_PARAM_TYPES, "compound"]);

interface DragState {
  // "wire" is a SCHEMATIC BINDING drag and is deliberately NOT "create": a create drag builds a shape from two
  // points, and a wire is two BINDINGS with no geometry of its own. "sketch-point" drags one point of the OPEN
  // sketch; every frame is solved with that point held.
  kind:
    | "pan"
    | "create"
    | "move"
    | "scale"
    | "rotate"
    | "conn-endpoint"
    | "wire"
    | "sketch-point"
    | "anchor"
    | "pen"
    | "lasso"
    | "erase"
    | "marquee"
    | "rotate-view"
    | "artboard";
  start: Pt;
  cur?: Pt;
  last?: Pt;
  origin?: Pt;
  pts?: Pt[];
  tool?: ToolId;
  ids?: string[];
  base?: Map<string, Map<string, Record<string, unknown>>>;
  box?: Bounds;
  /** The box handle a scale drag holds: which side moves (-1 left/top, 0 none, 1 right/bottom). */
  handle?: { x: -1 | 0 | 1; y: -1 | 0 | 1 };
  end?: "from" | "to";
  /**
   * An anchor drag: which anchor or handle, and the path's subpaths when the drag began. `pull` draws symmetric
   * handles out of the anchor (Anchor Point); `group` is every picked anchor that moves with it; `convert` converts
   * the anchor when the press ends without a drag.
   */
  anchor?: { sub: number; index: number; part: "anchor" | "in" | "out" | "pull"; subpaths: SubPath[]; group?: AnchorPick[]; convert?: boolean };
  shift?: boolean;
  alt?: boolean;
  /** An artboard edge drag: the artboard's size and the view's pan when it began. */
  size?: { w: number; h: number };
  pan?: Pt;
  /** The selection's centre (rotate) and each node's rotation when the drag began. */
  pivot?: Pt;
  rotations?: Map<string, number>;
  centres?: Map<string, Pt>;
}

/** An anchor picked on a path: its subpath and its index there (`anchorsOf`'s numbering). */
type AnchorPick = { sub: number; index: number };
const samePick = (a: AnchorPick, b: AnchorPick) => a.sub === b.sub && a.index === b.index;
/** The node types whose outline direct selection and the anchor tools edit. */
const PATH_TYPES = new Set(["rect", "ellipse", "polygon", "path"]);
/**
 * The fill swatch a new shape starts with: a light grey. Type set in it would hardly show on a white artboard, so a new
 * line of type takes the ink of the stroke swatch until the fill swatch is changed.
 */
const SHAPE_FILL = "#d9d9d9";
/** The snap grid's pitch in document px, and the drag-built shapes whose corners take it. */
const GRID = 10;
const SNAPPED_SHAPES = new Set<string>(["rect", "ellipse", "polygon", "star", "line", "sticky", "connector"]);
/** One anchor of the pen's path in progress: where it is and its two handles (absent: a corner). */
interface PenAnchor {
  at: Pt;
  in?: Pt;
  out?: Pt;
}

/** The pen's anchors as one subpath (each segment a cubic when either end has a handle). */
function penSubpath(anchors: readonly PenAnchor[], closed: boolean): SubPath {
  const seg = (a: PenAnchor, b: PenAnchor) =>
    a.out || b.in ? { c1: a.out ?? a.at, c2: b.in ?? b.at, to: b.at } : { to: b.at };
  const segs = anchors.slice(1).map((b, i) => seg(anchors[i]!, b));
  if (closed && anchors.length > 2) segs.push(seg(anchors[anchors.length - 1]!, anchors[0]!));
  return { start: anchors[0]!.at, segs, closed };
}

/** Points the curvature tool clicked, as one smooth subpath through them (Catmull-Rom as cubics). */
function curvatureSubpath(pts: readonly Pt[], closed: boolean): SubPath {
  const n = pts.length;
  const at = (i: number) => (closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const segs = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    segs.push({
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      to: p2,
    });
  }
  return { start: pts[0]!, segs, closed };
}

/** The first shape inside a group, whose paint a Pathfinder result of the group takes. */
function firstLeaf(g: OpGraph, id: string): GraphNode | null {
  const n = g.nodes[id];
  if (!n) return null;
  if (n.type !== "group") return n;
  for (const b of connectedBindings(n, "children").reverse()) {
    const leaf = firstLeaf(g, b.node);
    if (leaf) return leaf;
  }
  return null;
}

/** The `[ ]` steps of a size: finer when small. */
const sizeStep = (v: number, dir: 1 | -1) => Math.max(1, Math.round(v + dir * Math.max(1, v * 0.15)));

/** A colour picked with the system picker, from a button that has none of its own (the context bar's chip). */
function pickColor(initial: string, onPick: (hex: string) => void) {
  const input = document.createElement("input");
  input.type = "color";
  input.value = /^#[0-9a-f]{6}$/i.test(initial) ? initial : "#000000";
  input.style.cssText = "position:fixed;opacity:0;pointer-events:none;left:50%;top:50%";
  document.body.appendChild(input);
  input.addEventListener("input", () => onPick(input.value));
  input.addEventListener("change", () => input.remove());
  input.addEventListener("blur", () => setTimeout(() => input.remove(), 0));
  input.click();
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
async function decodeNatural(
  blob: Blob,
): Promise<{ raster: RasterValue; w: number; h: number } | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const c = makeCanvas(bmp.width, bmp.height);
    // A scratch canvas that exists only to be read back; the hint must be on the FIRST getContext.
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height);
    return {
      raster: rasterOf(
        surfaceFromBytes(
          data.data,
          data.width,
          data.height,
          drawDescriptor(data.width, data.height),
        ),
      ),
      w: bmp.width,
      h: bmp.height,
    };
  } catch {
    return null;
  }
}
async function encodeRaster(r: RasterValue): Promise<Uint8Array> {
  const { width, height } = r.surface.descriptor.extent;
  const c = makeCanvas(width, height);
  c.getContext("2d")!.putImageData(new ImageData(surfaceToBytes(r.surface), width, height), 0, 0);
  const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

// ── Stable handles for the host node-graph dock ──────────────────────────────────────────────────
// Defined at MODULE level so the published editor-graph handle keeps a stable identity across renders.
/** Evaluate the Draw op-graph to its per-node output map for the node editor. */
const drawEvaluate = (g: OpGraph) => evaluateDrawGraph(g).outputs;
/** Socket previews render through `rasterPreviewDataUrl` — the one helper Paint publishes too, so the
 *  same graph previews identically whichever surface is open over it. */
const drawRasterPreview = rasterPreviewDataUrl;
/** A drawing whose source of truth is code, in TSX, JSX, Python or Rust. */
const CODE_DRAWING = /\.draw\.(tsx|jsx|py|rs)$/i;

/** A sketch node's sketch for the panel, or an empty one when the param is malformed (the evaluator
 *  reports that against the node; the panel is not the place to crash over it). */
function sketchOrEmpty(node: GraphNode): Sketch {
  try {
    return readSketch(literals(node).sketch);
  } catch {
    return emptySketch();
  }
}

export default function DrawEditor({
  fileId,
  url,
  fileName,
  fileType,
  canEdit: canEditProp,
  capability,
  importedFrom: importedFromProp,
  mode: modeHint,
  onRename,
  onExport,
  onExportFile,
  onClose,
  listFiles,
  readFileById,
  readSibling,
  writeSibling,
  watchFile,
  onOpenPart,
  dir,
  mountLibrary,
  refTo,
  runGenModel,
  genModels,
  schematicHost,
  untitled,
  onSave,
  nameDocument,
}: EditorSurfaceProps & {
  /**
   * WHO PERFORMS THE SCHEMATIC MODE'S BINDING GESTURES. Absent for an ordinary drawing, and its
   * absence is a REFUSAL rather than a disabled button — see ../schematic/host.ts.
   */
  schematicHost?: SchematicHost;
}) {
  const t = useTranslations("editors.draw.drawEditor");
  // Separate translator for ./modes.ts's tool names: those keys are registered under the "modes" area
  // (editors.draw.modes.tools.*, per that file's own doc comment), not under "drawEditor" — a second
  // `useTranslations` call is simplest way to reach a sibling namespace from the same component.
  const tTools = useTranslations("editors.draw.modes");
  const tSketch = useTranslations("editors.draw.sketch");
  const tActions = useTranslations("editors.draw.actions");
  const tProps = useTranslations("editors.draw.properties");
  const tOptions = useTranslations("editors.draw.options");
  const tCommands = useTranslations("editors.draw.commands");
  const tHints = useTranslations("editors.draw.hints");
  const tStatus = useTranslations("editors.draw.status");
  const tPanels = useTranslations("editors.draw.panels");
  // A DRAWING IN CODE: an edit the code cannot say is refused before it is taken (`admit`), the rest is written
  // into the file. `codeShown` is the graph the file put on screen (not an edit to write back).
  const codeFile = CODE_DRAWING.test(fileName);
  // A drawing in code is edited by writing the file itself, beside the document.
  const canEdit = canEditProp && (!codeFile || !!writeSibling);
  const codeStem = fileName.replace(CODE_DRAWING, "") || "Drawing";
  // The file's name now (a first save and a rename change it): the session reads and writes there, and stays.
  const named = useRef({ fileName, codeStem });
  named.current = { fileName, codeStem };
  // A new drawing is not a file yet: its edits are held in the session until its first save names it.
  const unnamed = useRef(!!untitled);
  if (!untitled) unnamed.current = false;
  const codeAdmit = useRef<((next: OpGraph) => string | null) | null>(null);
  const codeShown = useRef<OpGraph | null>(null);
  const codeFlush = useRef(false);
  const [codeBlocked, setCodeBlocked] = useState<string | null>(null);
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const store = useDrawStore(
    useMemo(() => normalizeLayers(createDrawGraph()), []),
    { admit: codeAdmit },
  );
  const session = useMemo(() => {
    if (!codeFile) return null;
    const decoder = new TextDecoder();
    const show = (g: OpGraph, opts: { clear?: boolean } = {}) => {
      codeShown.current = g;
      if (opts.clear) store.reset(g);
      else store.adopt(g);
    };
    return codeSession({
      read: async () => {
        if (unnamed.current) return "";
        const raw = await readSibling(named.current.fileName);
        return raw ? decoder.decode(raw) : null;
      },
      // Edits are taken only when the file can be written (`canEdit` below).
      write: async (text) => {
        if (!unnamed.current) await writeSibling!(named.current.fileName, text, "text/plain");
      },
      run: async (text) =>
        text.trim()
          ? (await runInWorker({ path: named.current.fileName, source: text, inputs: {} })).graph
          : emptyDrawing(named.current.codeStem),
      writeBack: (text, before, after) =>
        writeBackDrawing(text, before, after, named.current.codeStem, { language: sourceLanguage(named.current.fileName) ?? "tsx" }),
      adopt: adoptDrawingIds,
      same: (a, b) => drawingMeaning(a) === drawingMeaning(b),
      shown: () => store.ref.current,
      onDiffer: (g, edited) => {
        if (store.ref.current === edited) show(g);
      },
      onOutside: (g) => {
        // Another author's change: the history starts again (an undo would also take that change back).
        show(normalizeLayers(g), { clear: true });
        setCodeBlocked(null);
      },
      onRefused: (reason, edited, declared) => {
        setCodeBlocked(reason);
        if (declared && store.ref.current === edited) show(normalizeLayers(declared));
      },
      onProblem: setCodeProblem,
      ...(watchFile ? { watchFile } : {}),
    });
    // The session lives as long as the document is open here, whatever its file is named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeFile]);
  codeAdmit.current = session
    ? (next) => {
        const reason = session.refusal(next);
        if (reason) setCodeBlocked(reason);
        return reason;
      }
    : null;

  // Merge the creative-model registry as runnable GenNodes (image-output models — Draw lands rasters).
  // Registers into the module `drawRegistry` (idempotent) so both the palette AND drawEvaluate see them.
  const genRegistry = useMemo(
    () => registerGenNodes(drawRegistry, genModels ?? [], ["image"]),
    [genModels],
  );
  // `runNode` is defined below (it needs the raster refs/helpers); the publish call reads it via this ref.
  const runNodeRef = useRef<((node: GraphNode) => Promise<void>) | undefined>(undefined);

  // Publish a stable handle over the live op-graph so the host (EditorHost) can mount a
  // Blender-style node editor beside the canvas. Called unconditionally (React hooks rule).
  usePublishEditorGraph({
    id: `draw:${store.graph.id}`,
    title: "Draw",
    graph: store.graph,
    mutate: store.mutate,
    registry: genRegistry,
    evaluate: drawEvaluate,
    rasterPreview: drawRasterPreview,
    imageTypes: ["vector2d"],
    runNode: (node) => runNodeRef.current?.(node) ?? Promise.resolve(),
  });

  const graph = store.graph;
  const [loaded, setLoaded] = useState(false);
  const [importedFrom, setImportedFrom] = useState<string | null>(importedFromProp ?? null);
  const [saving, setSaving] = useState(false);

  // Draw opens in precision Vector mode. There is no filename that selects a different surface any
  // more: a painting (`.paint.tsx`) belongs to app-paint.
  const defaultMode: DrawModeId = "vector";
  const { mode, setMode } = useEditorModes<DrawModeId>("draw", {
    seed: modeHint,
    fallback: defaultMode,
  });
  const [tool, setTool] = useState<ToolId>(DEFAULT_TOOL[mode] ?? "select");
  // THE PAINT new shapes get, and that the swatches after the tool strip show (Illustrator's fill and stroke). With a
  // selection the swatches show and set ITS paint.
  const [fill, setFill] = useState<string | null>(SHAPE_FILL);
  const [stroke, setStroke] = useState<string | null>("#1f1f1f");
  const [strokeWidth, setStrokeWidth] = useState(2);
  const [paintTarget, setPaintTarget] = useState<PaintTarget>("fill");
  // The options of the tools (the options bar), declared in ../operations.ts and kept in settings.json.
  const [polygonOptions, setPolygonOption] = useToolOptions(POLYGON_TOOL);
  const [starOptions, setStarOption] = useToolOptions(STAR_TOOL);
  const [brushOptions, setBrushOption] = useToolOptions(PAINTBRUSH_TOOL);
  const [eraserOptions, setEraserOption] = useToolOptions(ERASER_TOOL);
  const [sketchOptions, setSketchOption] = useToolOptions(SKETCH_TOOL);
  const [netLabelOptions, setNetLabelOption] = useToolOptions(NETLABEL_TOOL);
  const sides = polygonOptions.sides;
  const { points: starTips, innerRadius: starRatio } = starOptions;
  const { brush: brushId, size: brushSize } = brushOptions;
  const eraserSize = eraserOptions.size;
  const sketchTool = sketchOptions.shape;
  const netLabelText = netLabelOptions.name;
  const setEraserSize = (f: (v: number) => number) => setEraserOption("size", f(eraserSize));
  const setBrushSize = (f: (v: number) => number) => setBrushOption("size", f(brushSize));
  const [rightTab, setRightTab] = useState<"properties" | "layers" | "artboards">("properties");
  const [viewRotation, setViewRotation] = useState(0);
  // Snap to grid (Illustrator's View > Snap to Grid, Ctrl+Shift+"): a new shape's corners, a pen's anchors, a text's
  // place and a move's distance land on the 10 px grid drawn over the artboard. A view setting: the file is unchanged.
  const [snapToGrid, setSnapToGrid] = useState(false);
  const snapPt = (p: Pt): Pt => (snapToGrid ? { x: Math.round(p.x / GRID) * GRID, y: Math.round(p.y / GRID) * GRID } : p);
  const [spaceHeld, setSpaceHeld] = useState(false);
  // The pen's path while it is being drawn: its anchors, each with optional handles. Nothing is in the document
  // until it is finished (Enter, a click on the first anchor, another tool).
  const [penDraft, setPenDraft] = useState<PenAnchor[] | null>(null);
  const [penCursor, setPenCursor] = useState<Pt | null>(null);
  // A lasso or eraser stroke in flight, drawn over the canvas.
  const [trail, setTrail] = useState<Pt[] | null>(null);
  // Direct selection: the anchors picked on the selected path (the handles show on the last one picked). The lasso
  // picks anchors too when it is taken up from direct selection with a path's anchors showing (Illustrator's Q).
  const [picked, setPicked] = useState<AnchorPick[]>([]);
  const [lassoAnchors, setLassoAnchors] = useState(false);
  // A marquee of anchors in flight (direct selection's drag on empty canvas).
  const [marquee, setMarquee] = useState<Bounds | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pt>({ x: 0, y: 0 });

  const [activeCompositeId, setActiveCompositeId] = useState<string>("");
  const [activeLayerId, setActiveLayerId] = useState<string>("");
  const [selection, setSelection] = useState<string[]>([]);
  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): the selected shapes ARE op-graph node ids, so an agent
  // hears "they mean node `rect-7` (Header card)" instead of "they gestured at a screen region".
  const describeShape = useCallback(
    (id: string) => {
      const n = store.ref.current.nodes?.[id] as
        | { type?: string; inputs?: Record<string, unknown> }
        | undefined;
      const name = typeof n?.inputs?.name === "string" ? n.inputs.name : undefined;
      return { node: id, label: name ?? n?.type ?? id, kind: n?.type ?? "shape" };
    },
    [store],
  );
  usePublishDeixisPicker(`draw:${fileId}`, (region) => {
    // TRUE region picking: the canvas has no DOM per shape, but the evaluated `nodeBounds` gives every
    // node's box in DOC space, and the page wrapper carries the zoom/pan transform — so doc→client is
    // just `wrapRect.left + x * zoom`. Circling shapes therefore reports exactly those shapes, even
    // ones that were never selected. Largest-first, matching the resolver's region semantics.
    const wrap = wrapRef.current;
    const bounds = resRef.current?.nodeBounds;
    if (wrap && bounds) {
      const r = wrap.getBoundingClientRect();
      const hits: { id: string; area: number }[] = [];
      for (const [id, b] of Object.entries(bounds)) {
        if (!b || !b.w || !b.h) continue;
        const rect = {
          left: r.left + b.x * zoom,
          top: r.top + b.y * zoom,
          width: b.w * zoom,
          height: b.h * zoom,
        };
        if (regionHitsRect(region, rect)) hits.push({ id, area: b.w * b.h });
      }
      if (hits.length)
        return hits
          .sort((a, b) => b.area - a.area)
          .slice(0, 32)
          .map((h) => describeShape(h.id));
    }
    return selection.map(describeShape);
  });
  const [patternTarget, setPatternTarget] = useState<string | null>(null);
  const [rasterTick, setRasterTick] = useState(0);
  const [textEdit, setTextEdit] = useState<{ id: string; created: boolean } | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const viewRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const rastersRef = useRef<Record<string, RasterValue>>({});
  // THE LINKED DRAWINGS (graph/link.ts): each file a `<link>` names is read and run before evaluation, which looks
  // it up synchronously (`resolverRef`). `linkCache` keeps what was read while the drawing is edited. The host tells
  // an editor only about changes of its own file, so a linked file is read again when the drawing is opened, when
  // the window gets the focus back, and on "Read again" in the link's Properties.
  const linksRef = useRef<Links>({ resolver: { get: () => undefined }, loaded: {}, missing: {}, unread: [] });
  const resolverRef = useRef<InstanceResolver<DrawEvalCtx>>(linksRef.current.resolver);
  const linkCache = useRef<LinkCache>(new Map());
  const [instTick, setInstTick] = useState(0);
  const [linksRead, setLinksRead] = useState(0);
  const drag = useRef<DragState | null>(null);
  const connectorStart = useRef<{ nodeId?: string; point: Pt } | null>(null);

  // ── SKETCH EDITING — a `sketch` node open for editing (../graph/sketch.ts, ./sketchTools.ts) ────────
  // At most one sketch is open. Its geometry is graphics' `Sketch`, every edit is graphics' own, and
  // every commit is solved by the page's one PlaneGCS (`@commandagi/gcs-core`) — loaded only once the
  // document holds a sketch or the sketch tool is armed, and never for a reader who cannot edit.
  const [sketchNodeId, setSketchNodeId] = useState<string | null>(null);
  const [sketchSel, setSketchSel] = useState<SketchId[]>([]);
  const [gesture, setGesture] = useState<SketchGesture | null>(null);
  const [sketchCursor, setSketchCursor] = useState<Pt | null>(null);
  const hasSketch = useMemo(
    () => Object.values(graph.nodes).some((n) => n.type === SKETCH_NODE_TYPE),
    [graph],
  );
  const solver = useSketchSolver(canEdit && (hasSketch || tool === "sketch"));
  const backend = solver.status === "ready" ? solver.backend : null;
  const sketchNode = sketchNodeId ? (graph.nodes[sketchNodeId] ?? null) : null;
  const openSketch = useMemo<Sketch | null>(() => {
    if (!sketchNode || sketchNode.type !== SKETCH_NODE_TYPE) return null;
    try {
      return readSketch(literals(sketchNode).sketch);
    } catch {
      return null;
    }
  }, [sketchNode]);
  // The node went away (deleted, undone): nothing is open any more.
  useEffect(() => {
    if (sketchNodeId && !openSketch) {
      setSketchNodeId(null);
      setGesture(null);
      setSketchSel([]);
    }
  }, [sketchNodeId, openSketch]);
  useEffect(() => {
    if (openSketch)
      setSketchSel((sel) => sel.filter((id) => openSketch.points[id] || openSketch.segments[id]));
  }, [openSketch]);
  // THE VERDICT IS DERIVED, not remembered: re-solving a copy of the committed sketch gives its status
  // and WHICH constraints conflict, so undo, redo or an agent's edit can never leave a stale "fully
  // defined" on screen.
  const sketchVerdict = useMemo<SketchPanelSolve | null>(() => {
    if (!openSketch || !backend) return null;
    try {
      const r = solveSketch(cloneSketch(openSketch), backend);
      return {
        status: r.status,
        dof: r.dof,
        conflicting: r.conflicting,
        redundant: r.redundant,
        problems: sketchProblems(openSketch),
      };
    } catch (e) {
      return {
        status: "inconsistent",
        dof: -1,
        conflicting: [],
        redundant: [],
        problems: [e instanceof Error ? e.message : String(e)],
      };
    }
  }, [openSketch, backend]);
  // What "fully defined" means for the SELECTION (graphics' `sketchFreedom`), not a constraint count.
  const selectionFree = useMemo<number | null>(() => {
    if (!openSketch || !backend || !sketchSel.length || !sketchVerdict) return null;
    if (sketchVerdict.status === "inconsistent" || sketchVerdict.conflicting.length) return null;
    const f = sketchFreedom(openSketch, backend, { entities: sketchSel });
    let free = 0;
    for (const n of f.free.values()) free = Math.max(free, n);
    return f.free.size ? free : null;
  }, [openSketch, backend, sketchSel, sketchVerdict]);

  // ── Pages / active page ─────────────────────────────────────────────────────────────────────────
  const pages = useMemo(() => listPages(graph), [graph]);
  const compId = useMemo(
    () =>
      pages.find((p) => p.compositeId === activeCompositeId)?.compositeId ??
      pages[0]?.compositeId ??
      compositeId(graph),
    [pages, activeCompositeId, graph],
  );
  const size = useMemo(() => pageSize(graph, compId), [graph, compId]);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const compIdRef = useRef(compId);
  compIdRef.current = compId;

  // ── Evaluate the active page ─────────────────────────────────────────────────────────────────────
  const res = useMemo<DrawEvalResult>(
    () =>
      evaluateDrawGraph(graph, {
        rasters: rastersRef.current,
        compositeId: compId,
        resolver: resolverRef.current,
      }),
    [graph, rasterTick, compId, instTick],
  );
  const resRef = useRef(res);
  resRef.current = res;

  // ── Load ────────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    // Another document: its linked drawings are read again.
    linkCache.current.clear();
    (async () => {
      let loadedGraph: OpGraph;
      let rasters: Record<string, RasterValue> = {};
      let from: string | null = null;
      try {
        if (session) {
          // Read through the sibling door, so the first write-back replaces the version read here.
          loadedGraph = normalizeLayers(await session.open());
          codeShown.current = loadedGraph;
        } else {
          // Not a drawing in code: an image opened in Draw, imported.
          const buf = await fetch(url).then((r) => r.arrayBuffer());
          const out = await importDrawGraph({
            bytes: new Uint8Array(buf),
            fileType,
            fileName,
            fetchBlob: () => fetch(url).then((r) => r.blob()),
          });
          loadedGraph = normalizeLayers(out.graph);
          rasters = out.rasters;
          from = out.importedFrom;
        }
      } catch (e) {
        loadedGraph = normalizeLayers(createDrawGraph());
        // A file that does not run opens empty with the reason said; its edits are refused until it runs.
        if (session) {
          setCodeProblem(e instanceof Error ? e.message : String(e));
          codeShown.current = loadedGraph;
        }
      }
      if (!alive) return;
      rastersRef.current = rasters;
      // An import's raster layer already holds the pixels of the image file it names.
      for (const id of Object.keys(rasters)) {
        const n = loadedGraph.nodes[id];
        if (n) fetchedLinks.current.add(`${id}:${pixelFileOf(n) ?? ""}`);
      }
      store.reset(loadedGraph);
      setImportedFrom((prev) => prev ?? from);
      const pgs = listPages(loadedGraph);
      const first = pgs[0];
      setActiveCompositeId(first?.compositeId ?? "");
      setActiveLayerId(listLayers(loadedGraph, first?.compositeId).at(0)?.id ?? "");
      fitTo({ w: first?.width ?? 1280, h: first?.height ?? 720 });
      // Resolve linked images now (re-resolves on open so edits to the source show up).
      await primeLinks(loadedGraph);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fileType]);

  // ── A drawing in code: each edit is written into the file when its gesture ends ───────────────────
  useEffect(() => {
    if (!session || !loaded || graph === codeShown.current) return;
    // A drag commits every frame; the file is written once, at pointer up.
    if (drag.current) {
      codeFlush.current = true;
      return;
    }
    session.write(graph);
    void session.settled().then(() => store.markSaved());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, loaded, session]);
  useEffect(() => (session && loaded ? session.watch() : undefined), [session, loaded]);

  // ── Keep active page / layer valid ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!loaded) return;
    const layers = listLayers(graph, compId);
    if (!activeLayerId || !layers.some((l) => l.id === activeLayerId))
      setActiveLayerId(layers[0]?.id ?? "");
  }, [graph, compId, loaded, activeLayerId]);
  useEffect(() => {
    setSelection((sel) => sel.filter((id) => !!graph.nodes[id]));
  }, [graph]);
  // Another artboard shows: what was selected on the last one is not on this one.
  useEffect(() => {
    setSelection([]);
    setPicked([]);
  }, [compId]);

  // ── Linked Drive files → inject pixels into rastersRef keyed by node id ──────────────────────────
  const fetchedLinks = useRef<Set<string>>(new Set());
  const primeLinks = useCallback(
    async (g: OpGraph) => {
      // The image files the drawing's pixels name, read beside it (a placed image, a raster layer), once per file.
      const held = new Set(
        Object.values(g.nodes)
          .filter((n) => fetchedLinks.current.has(`${n.id}:${pixelFileOf(n) ?? ""}`))
          .map((n) => n.id),
      );
      const files = await hydrateRasters(g, readSibling, held);
      for (const [id, rv] of Object.entries(files.rasters)) {
        rastersRef.current[id] = rv;
        fetchedLinks.current.add(`${id}:${pixelFileOf(g.nodes[id]!) ?? ""}`);
      }
      if (Object.keys(files.rasters).length) setRasterTick((n) => n + 1);
      if (!readFileById) return;
      const targets = Object.values(g.nodes).filter(
        (n) => n.type === "image" && (literals(n).src as { kind?: string })?.kind === "link",
      );
      await Promise.all(
        targets.map(async (n) => {
          const src = literals(n).src as { kind: "link"; fileId: string };
          const key = `${n.id}:${src.fileId}`;
          if (fetchedLinks.current.has(key) && rastersRef.current[n.id]) return;
          fetchedLinks.current.add(key);
          const buf = await readFileById(src.fileId).catch(() => null);
          if (!buf) return;
          const dec = await decodeNatural(new Blob([buf]));
          if (dec) rastersRef.current[n.id] = dec.raster;
        }),
      );
      setRasterTick((n) => n + 1);
    },
    [readFileById, readSibling],
  );
  useEffect(() => {
    if (loaded) void primeLinks(graph);
  }, [graph, loaded, primeLinks]);

  // ── Another drawing, read: its code run in the sandbox, its pixels read beside IT ─────────────────────
  // `bytes` are the `.draw.tsx`'s text; `refPath` is its path relative to this drawing's folder (its own images
  // are relative to its folder, not this one's). A file that is not a drawing in code is refused by name.
  const openDrawingCode = useCallback(
    async (bytes: Uint8Array, name: string, refPath?: string, inputs: Record<string, unknown> = {}): Promise<{ graph: OpGraph; rasters: Record<string, RasterValue>; params: Record<string, LinkParam> }> => {
      if (!CODE_DRAWING.test(name)) throw new Error(`${name} is not a drawing in code (.draw.tsx, .draw.py or .draw.rs)`);
      const text = new TextDecoder().decode(bytes);
      const ran = text.trim() ? await runInWorker({ path: name.split("/").pop() ?? name, source: text, inputs }) : null;
      const g = normalizeLayers(ran ? ran.graph : emptyDrawing(name));
      const read = (p: string) => readSibling(refPath ? siblingOf(refPath, p) : p);
      return { graph: g, rasters: (await hydrateRasters(g, read)).rasters, params: (ran?.params ?? {}) as Record<string, LinkParam> };
    },
    [readSibling],
  );

  // ── The linked drawings: each read, run with the values its link gives, and kept for the evaluator ───
  const loadLink = useCallback<LinkLoader>(
    async (ref, inputs, links) => {
      let bytes: Uint8Array | null = null;
      if (ref.path) {
        const buf = await readSibling(ref.path).catch(() => null);
        if (buf) bytes = new Uint8Array(buf);
      } else if (ref.assetPath) {
        bytes = await fetch(ref.assetPath)
          .then((r) => (r.ok ? r.arrayBuffer() : null))
          .then((b) => (b ? new Uint8Array(b) : null))
          .catch(() => null);
      }
      if (!bytes) return undefined;
      const out = await openDrawingCode(bytes, ref.path ?? ref.assetPath ?? "", ref.path, inputs).catch(() => null);
      if (!out) return undefined;
      const m = drawMeta(out.graph);
      return { graph: out.graph, ctx: createDrawCtx({ width: m.width, height: m.height, rasters: out.rasters, resolver: links, registry: drawRegistry }), params: out.params };
    },
    [readSibling, openDrawingCode],
  );
  // What the links name, and the values they give: the files are read again only when this changes.
  const linkedFiles = useMemo(
    () => JSON.stringify(Object.values(graph.nodes).filter(isLink).map((n) => [n.id, linkOf(n).ref, linkOf(n).inputs])),
    [graph],
  );
  // The loader reads through the host's functions, which are new at each render: the effect below follows what the
  // links name, not the loader's identity (it would load, draw and load again without end).
  const loadLinkRef = useRef(loadLink);
  loadLinkRef.current = loadLink;
  useEffect(() => {
    if (!loaded || linkedFiles === "[]") return;
    let alive = true;
    void prepareLinks(store.ref.current, (ref, inputs, links) => loadLinkRef.current(ref, inputs, links), { cache: linkCache.current }).then((links) => {
      if (!alive) return;
      linksRef.current = links;
      resolverRef.current = links.resolver;
      setInstTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
    // `store` is a new object at each render (its `ref` is the one graph): naming it would load the links at every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedFiles, loaded, linksRead]);
  const readLinksAgain = useCallback(() => {
    linkCache.current.clear();
    setLinksRead((n) => n + 1);
  }, []);
  // The moments a linked file may have changed in another editor: the window gets the focus back, or this pane is
  // shown again after another tab was in front.
  useEffect(() => {
    if (linkedFiles === "[]") return;
    window.addEventListener("focus", readLinksAgain);
    const root = wrapRef.current;
    let seen = true;
    const shownAgain = root && typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([e]) => {
          if (e?.isIntersecting && !seen) readLinksAgain();
          seen = !!e?.isIntersecting;
        })
      : null;
    if (root) shownAgain?.observe(root);
    return () => {
      window.removeEventListener("focus", readLinksAgain);
      shownAgain?.disconnect();
    };
  }, [linkedFiles, readLinksAgain]);

  // ── Commit helper (compute a next graph against the live ref, then commit) ───────────────────────
  const commit = useCallback(
    (next: OpGraph, coalesce?: string) =>
      store.mutate(() => next, coalesce ? { coalesce } : undefined),
    [store],
  );

  // ── Sketch commits: every sketch edit is solved before it lands ───────────────────────────────────
  const closeSketch = useCallback(() => {
    setSketchNodeId(null);
    setGesture(null);
    setSketchSel([]);
    setSketchCursor(null);
  }, []);
  const openSketchNode = useCallback((id: string) => {
    setSketchNodeId(id);
    setGesture(null);
    setSketchSel([]);
    setSelection([id]);
  }, []);
  /**
   * Commit `next` as node `nodeId`'s sketch, SOLVED when the solver is loaded. A drag frame the solver
   * cannot satisfy is not committed — the point stays where the last good frame put it. Before the
   * solver has loaded, a structural edit still lands, and the panel says the solve is pending; the
   * settle effect below solves it the moment the solver arrives.
   */
  const commitSketch = useCallback(
    (
      nodeId: string,
      next: Sketch,
      opts?: { base?: OpGraph; coalesce?: string; fixed?: ReadonlySet<SketchId>; drag?: boolean },
    ): boolean => {
      let g = setLiterals(opts?.base ?? store.ref.current, nodeId, { sketch: next });
      if (backend) {
        try {
          const out = solveSketchNode(g, nodeId, backend, opts?.fixed);
          if (opts?.drag && out.solve.result.status === "inconsistent") return false;
          g = out.graph;
        } catch (e) {
          if (opts?.drag) return false;
          toastError(
            t("toast.sketchSolveFailed", { message: e instanceof Error ? e.message : String(e) }),
          );
        }
      }
      commit(g, opts?.coalesce);
      return true;
    },
    [store, backend, commit, t],
  );
  // Once the solver arrives — or another sketch is opened — the open sketch is settled: an edit made
  // while the solver loaded, or one an agent made headless, lands solved.
  useEffect(() => {
    if (!sketchNodeId || !backend) return;
    const g = store.ref.current;
    const node = g.nodes[sketchNodeId];
    if (!node || node.type !== SKETCH_NODE_TYPE) return;
    try {
      const out = solveSketchNode(g, sketchNodeId, backend);
      const before = JSON.stringify(literals(node).sketch);
      if (JSON.stringify(literals(out.graph.nodes[sketchNodeId]).sketch) !== before)
        commit(out.graph, `sketch-settle-${sketchNodeId}`);
    } catch {
      /* the verdict memo above reports the failure in the panel */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchNodeId, backend]);
  /** Edit (a copy of) the open sketch, then commit it solved. */
  const editOpenSketch = (fn: (s: Sketch) => void, coalesce?: string) => {
    const id = sketchNodeId;
    const node = id ? store.ref.current.nodes[id] : null;
    if (!id || !node) return;
    const s = cloneSketch(readSketch(literals(node).sketch));
    fn(s);
    commitSketch(id, s, { coalesce });
  };

  // ── Repaint the evaluated page onto the viewport canvas ───────────────────────────────────────────
  const repaint = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const { w, h } = sizeRef.current;
    view.width = w;
    view.height = h;
    const ctx = view.getContext("2d")!;
    ctx.clearRect(0, 0, w, h);
    paintPageInto(ctx, store.ref.current, compIdRef.current, rastersRef.current, resolverRef.current, {
      skipId: textEdit?.id,
    });
  }, [store, textEdit]);

  useEffect(() => {
    if (loaded) repaint();
  }, [loaded, repaint, res, zoom, rasterTick, instTick]);

  // ── Coordinate mapping ───────────────────────────────────────────────────────────────────────────
  // The arithmetic lives in `./viewport.ts` over the shared typed spaces. A rotated view is turned back about the
  // artboard's centre first (the rotation is a view, never the document's).
  const toDoc = (e: { clientX: number; clientY: number }): Pt => {
    const v = viewRef.current!;
    if (!viewRotation) {
      const p = toDocument(e, v.getBoundingClientRect(), sizeRef.current);
      return { x: p.x, y: p.y };
    }
    const r = wrapRef.current!.getBoundingClientRect();
    const a = (-viewRotation * Math.PI) / 180;
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    return {
      x: sizeRef.current.w / 2 + (dx * Math.cos(a) - dy * Math.sin(a)) / zoom,
      y: sizeRef.current.h / 2 + (dx * Math.sin(a) + dy * Math.cos(a)) / zoom,
    };
  };
  /** A page point on the screen (the inverse of {@link toDoc}). */
  const toClient = (p: Pt): Pt => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return p;
    const a = (viewRotation * Math.PI) / 180;
    const ux = (p.x - sizeRef.current.w / 2) * zoom, uy = (p.y - sizeRef.current.h / 2) * zoom;
    return { x: r.left + r.width / 2 + ux * Math.cos(a) - uy * Math.sin(a), y: r.top + r.height / 2 + ux * Math.sin(a) + uy * Math.cos(a) };
  };
  /** A distance on the page that is `px` pixels on the screen. */
  const screen = (px: number) => px / zoom;

  // ── Paint: the swatches' colours, and the selection's when there is one ───────────────────────────
  const setPaint = (target: PaintTarget, hex: string | null) => {
    if (target === "fill") setFill(hex);
    else setStroke(hex);
    if (!selection.length) return;
    const fillable = selection.filter((id) => PAINT_PARAM_TYPES.has(graph.nodes[id]?.type ?? ""));
    if (!fillable.length) return;
    let g = store.ref.current;
    for (const id of fillable)
      g = setLiterals(
        g,
        id,
        target === "fill"
          ? { fill: hex ?? "none" }
          : hex
            ? { strokeColor: hex, strokeWidth: (literals(g.nodes[id]!).strokeWidth as number) || strokeWidth }
            : { strokeColor: undefined, strokeWidth: undefined },
      );
    commit(g, `paint-${target}-${selection.join(",")}`);
  };

  // ── Target layer for new content (creates one if the page is empty) ──────────────────────────────
  const withActiveLayer = (g: OpGraph): { graph: OpGraph; layerId: string; created: boolean } => {
    const layers = listLayers(g, compIdRef.current);
    if (activeLayerId && layers.some((l) => l.id === activeLayerId))
      return { graph: g, layerId: activeLayerId, created: false };
    if (layers[0]) return { graph: g, layerId: layers[0].id, created: false };
    const a = addLayer(g, compIdRef.current, t("defaults.layerName", { n: 1 }));
    return { graph: a.graph, layerId: a.id, created: true };
  };
  /** The paint a new filled shape takes from the swatches. */
  const shapePaint = () => ({
    fill: fill ?? "none",
    ...(stroke ? { strokeColor: stroke, strokeWidth } : {}),
  });
  /** The paint a new open path takes: the stroke (or the fill's colour when the stroke is none), no fill. */
  const linePaint = () => ({ fill: "none", strokeColor: stroke ?? fill ?? "#1f1f1f", strokeWidth: Math.max(0.5, strokeWidth) });

  // ── Pointer dispatch ─────────────────────────────────────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent) => {
    if (textEdit) commitTextEdit();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const dp = toDoc(e);
    if (tool === "hand" || spaceHeld || e.button === 1) {
      drag.current = { kind: "pan", start: { x: e.clientX, y: e.clientY }, origin: { ...pan } };
      return;
    }
    if (tool === "zoom") return zoomAt(dp, { x: e.clientX, y: e.clientY }, e.altKey ? 0.5 : 2);
    if (tool === "rotateView") {
      drag.current = { kind: "rotate-view", start: { x: e.clientX, y: e.clientY }, origin: { x: viewRotation, y: 0 } };
      return;
    }
    if (!canEdit || e.button !== 0) return;
    if (tool === "eyedropper") {
      // Sample through a 1×1 read-optimised canvas, never `getImageData` on the viewport itself: a readback on the
      // display canvas would put every repaint on the CPU to speed up a click.
      const probe = makeCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
      probe.drawImage(viewRef.current!, Math.floor(dp.x), Math.floor(dp.y), 1, 1, 0, 0, 1, 1);
      const px = probe.getImageData(0, 0, 1, 1).data;
      setPaint(paintTarget, `#${[px[0], px[1], px[2]].map((n) => (n ?? 0).toString(16).padStart(2, "0")).join("")}`);
      return;
    }
    // A SKETCH tool builds entities in the open sketch and never reaches the shape fallthrough; with a sketch open,
    // Select picks and drags ITS points and segments rather than page nodes.
    if (TOOL_BEHAVIOUR_OF(tool) === "sketch") return onSketchDown(dp);
    if (tool === "select" && sketchNodeId) return onSketchSelectDown(dp, e);
    if (tool === "select") return onSelectDown(dp, e);
    if (tool === "direct") return onDirectDown(dp, e);
    if (tool === "addAnchor" || tool === "deleteAnchor" || tool === "anchorPoint" || tool === "scissors") return onAnchorToolDown(dp);
    if (tool === "lasso" || tool === "eraser") {
      drag.current = { kind: tool === "lasso" ? "lasso" : "erase", start: dp, pts: [dp], shift: e.shiftKey };
      setTrail([dp]);
      return;
    }
    if (tool === "rotate") return onRotateDown(dp);
    if (tool === "pen" || tool === "curvature") return onPathDown(snapPt(dp));
    if (tool === "connector") return onConnectorDown(dp);
    if (tool === "text") {
      // The press must not move the focus: the text field it opens takes it, and the browser's default focus change
      // after the handler would take it away again (an empty new text is then removed).
      e.preventDefault();
      return onTextDown(snapPt(dp));
    }
    if (tool === "sticky") return onStickyDown(dp);
    // THE SCHEMATIC TOOLS ARE BINDING GESTURES AND NEVER FALL THROUGH TO `create` (./modes.ts; modes.test.ts fails
    // when a declared tool has no branch).
    if (TOOL_BEHAVIOUR_OF(tool) === "binding") return onSchematicDown(tool, dp);
    const at = SNAPPED_SHAPES.has(tool) ? snapPt(dp) : dp;
    drag.current = { kind: "create", start: at, cur: at, pts: [dp], tool, shift: e.shiftKey, alt: e.altKey };
    repaint();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (gesture && sketchNode) setSketchCursor(pageToSketch(sketchPlacement(literals(sketchNode)), toDoc(e)));
    if (penDraft) setPenCursor(toDoc(e));
    const d = drag.current;
    if (!d) return;
    if (d.kind === "pan") {
      const origin = d.origin ?? { x: 0, y: 0 };
      setPan({ x: origin.x + e.clientX - d.start.x, y: origin.y + e.clientY - d.start.y });
      return;
    }
    if (d.kind === "rotate-view") return onRotateViewDrag(d, e);
    if (d.kind === "artboard") return onArtboardDrag(d, e);
    const dp = toDoc(e);
    d.shift = e.shiftKey;
    d.alt = e.altKey;
    if (d.kind === "move") return onMoveDrag(dp);
    if (d.kind === "scale") return onScaleDrag(dp);
    if (d.kind === "rotate") return onRotateDrag(dp);
    if (d.kind === "anchor") {
      d.cur = dp;
      // An Anchor Point press converts on release; it pulls handles only once the pointer has moved.
      if (d.anchor?.convert && Math.hypot(dp.x - d.start.x, dp.y - d.start.y) <= screen(2)) return;
      return onAnchorDrag(dp);
    }
    if (d.kind === "marquee") {
      d.cur = dp;
      setMarquee(marqueeBox(d));
      return;
    }
    if (d.kind === "conn-endpoint") return onConnEndpointDrag(dp);
    if (d.kind === "sketch-point") return onSketchPointDrag(dp);
    if (d.kind === "pen") {
      // Dragging out of a new anchor pulls its handles: the out handle under the pointer, the in handle mirrored.
      setPenDraft((draft) => {
        if (!draft?.length) return draft;
        const last = draft[draft.length - 1]!;
        if (Math.hypot(dp.x - last.at.x, dp.y - last.at.y) < screen(2)) return draft;
        return [...draft.slice(0, -1), { at: last.at, out: dp, in: { x: 2 * last.at.x - dp.x, y: 2 * last.at.y - dp.y } }];
      });
      return;
    }
    if (d.kind === "lasso" || d.kind === "erase") {
      d.pts!.push(dp);
      setTrail([...d.pts!]);
      return;
    }
    if (d.kind === "create") {
      d.cur = SNAPPED_SHAPES.has(d.tool!) ? snapPt(dp) : dp;
      d.pts!.push(dp);
      drawCreatePreview(d);
    }
    // A WIRE DRAG CARRIES ITS SECOND POINT AND NOTHING ELSE: the wire does not exist until BOTH ends bind.
    if (d.kind === "wire") d.cur = dp;
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (session && codeFlush.current) {
      codeFlush.current = false;
      session.write(store.ref.current);
      void session.settled().then(() => store.markSaved());
    }
    if (!d) return;
    if (d.kind === "create") finishCreate(d);
    if (d.kind === "wire") finishWire(d);
    if (d.kind === "lasso") finishLasso(d);
    if (d.kind === "marquee") finishMarquee(d);
    if (d.kind === "anchor" && d.anchor?.part === "pull") finishAnchorPoint(d);
    if (d.kind === "erase") finishErase(d);
    if (d.kind === "lasso" || d.kind === "erase") setTrail(null);
    repaint();
  };

  /** The shape a create drag describes, with Shift (square, circle, 45° line) and Alt (from the centre). */
  const dragShape = (d: DragState): { from: Pt; to: Pt; c: Pt; r: number } => {
    let { start } = d;
    let cur = d.cur ?? start;
    if (d.shift && (d.tool === "rect" || d.tool === "ellipse")) {
      const s = Math.max(Math.abs(cur.x - start.x), Math.abs(cur.y - start.y));
      cur = { x: start.x + Math.sign(cur.x - start.x || 1) * s, y: start.y + Math.sign(cur.y - start.y || 1) * s };
    }
    if (d.shift && d.tool === "line") {
      const a = Math.round(Math.atan2(cur.y - start.y, cur.x - start.x) / (Math.PI / 4)) * (Math.PI / 4);
      const l = Math.hypot(cur.x - start.x, cur.y - start.y);
      cur = { x: start.x + Math.cos(a) * l, y: start.y + Math.sin(a) * l };
    }
    if (d.alt && (d.tool === "rect" || d.tool === "ellipse")) start = { x: 2 * start.x - cur.x, y: 2 * start.y - cur.y };
    return { from: start, to: cur, c: d.start, r: Math.hypot(cur.x - d.start.x, cur.y - d.start.y) };
  };

  const drawCreatePreview = (d: DragState) => {
    repaint();
    const view = viewRef.current;
    if (!view) return;
    const ctx = view.getContext("2d")!;
    ctx.save();
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = screen(1);
    const { from, to, c, r } = dragShape(d);
    ctx.beginPath();
    if (d.tool === "rect") ctx.rect(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y));
    else if (d.tool === "ellipse")
      ctx.ellipse((from.x + to.x) / 2, (from.y + to.y) / 2, Math.abs(to.x - from.x) / 2, Math.abs(to.y - from.y) / 2, 0, 0, Math.PI * 2);
    else if (d.tool === "polygon" || d.tool === "star") {
      const pts =
        d.tool === "star"
          ? starPoints(c, r, starTips, starRatio)
          : Array.from({ length: sides }, (_, i) => {
              const a = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
              return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
            });
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    } else if (d.tool === "line") {
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    } else if ((d.tool === "pencil" || d.tool === "paintbrush") && d.pts?.length) {
      ctx.strokeStyle = stroke ?? fill ?? "#1f1f1f";
      ctx.lineWidth = d.tool === "paintbrush" ? brushSize : Math.max(0.5, strokeWidth);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      d.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    }
    ctx.stroke();
    ctx.restore();
  };

  const finishCreate = (d: DragState) => {
    const { from, to, c, r } = dragShape(d);
    const base = withActiveLayer(store.ref.current);
    let added: { graph: OpGraph; id: string } | null = null;
    const add = (type: string, params: Record<string, unknown>) => addShape(base.graph, base.layerId, type, params, { x: 60, y: 60 });
    const w = round2(Math.abs(to.x - from.x)), h = round2(Math.abs(to.y - from.y));
    if (d.tool === "rect") {
      if (w < 2 && h < 2) return;
      added = add("rect", rectParams(round2(Math.min(from.x, to.x)), round2(Math.min(from.y, to.y)), w, h, shapePaint()));
    } else if (d.tool === "ellipse") {
      if (w < 2 && h < 2) return;
      added = add("ellipse", ellipseParams(round2((from.x + to.x) / 2), round2((from.y + to.y) / 2), round2(w / 2), round2(h / 2), shapePaint()));
    } else if (d.tool === "polygon") {
      if (r < 2) return;
      added = add("polygon", { sides, radius: round2(r), cx: round2(c.x), cy: round2(c.y), ...shapePaint() });
    } else if (d.tool === "star") {
      if (r < 2) return;
      added = add("path", { subpaths: [polylineSubpath(starPoints(c, r, starTips, starRatio).map(roundPt))], ...shapePaint() });
    } else if (d.tool === "line") {
      if (w < 1 && h < 1) return;
      added = add("path", { ...lineParams(from, to, linePaint()), fill: null });
    } else if (d.tool === "pencil") {
      const sp = d.pts && d.pts.length > 2 ? fitPolyline(d.pts, false, screen(1.5), (60 * Math.PI) / 180) : null;
      if (!sp) return;
      added = add("path", { subpaths: [roundSubpath(sp)], ...linePaint() });
    } else if (d.tool === "paintbrush") {
      // A brushed stroke is written as its outline: a filled path in the stroke colour, as Illustrator's Expand
      // Appearance gives it, so the code holds the shape and nothing has to know the brush to draw it.
      if (!d.pts || d.pts.length < 2) return;
      const lib = BRUSH_LIBRARY.find((b) => b.id === brushId) ?? BRUSH_LIBRARY[0]!;
      let subs: SubPath[];
      try {
        subs = brushOutline(GEOMETRY, d.pts, { ...lib.brush, size: brushSize });
      } catch (e) {
        return toastError(e instanceof Error ? e.message : String(e));
      }
      if (!subs.length) return;
      added = add("path", { subpaths: subs.map(roundSubpath), fill: stroke ?? fill ?? "#1f1f1f", strokeColor: undefined, strokeWidth: undefined });
    }
    if (!added) return;
    commit(added.graph);
    setSelection([added.id]);
  };

  // ── Rotate View (Shift+H): the view turns about the artboard's centre; the drawing never does ─────────
  const onRotateViewDrag = (d: DragState, e: React.PointerEvent) => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const turn = (Math.atan2(e.clientY - cy, e.clientX - cx) - Math.atan2(d.start.y - cy, d.start.x - cx)) * (180 / Math.PI);
    let deg = (d.origin?.x ?? 0) + turn;
    if (e.shiftKey) deg = Math.round(deg / 15) * 15;
    deg = ((((deg + 180) % 360) + 360) % 360) - 180;
    setViewRotation(Math.round(deg * 10) / 10);
  };

  // ── Artboard (Shift+O): drag the right or bottom edge to resize the artboard ──────────────────────────
  // An artboard's origin is its top-left corner (the code's x and y are measured from it), so its left and top edges
  // stay; the view moves by half the change, so the edge stays under the pointer while the page is centred.
  const onArtboardHandleDown = (e: React.PointerEvent, handle: { x: 0 | 1; y: 0 | 1 }) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { kind: "artboard", start: { x: e.clientX, y: e.clientY }, size: { ...sizeRef.current }, pan: { ...pan }, handle };
  };
  const onArtboardDrag = (d: DragState, e: React.PointerEvent) => {
    const a = (-viewRotation * Math.PI) / 180;
    const cx = e.clientX - d.start.x, cy = e.clientY - d.start.y;
    const dx = (cx * Math.cos(a) - cy * Math.sin(a)) / zoom, dy = (cx * Math.sin(a) + cy * Math.cos(a)) / zoom;
    const base = d.size!;
    let w = d.handle!.x ? Math.max(1, Math.round(base.w + dx)) : base.w;
    let h = d.handle!.y ? Math.max(1, Math.round(base.h + dy)) : base.h;
    if (e.shiftKey && d.handle!.x && d.handle!.y) {
      const k = Math.max(w / base.w, h / base.h);
      w = Math.max(1, Math.round(base.w * k));
      h = Math.max(1, Math.round(base.h * k));
    }
    commit(resizePage(store.ref.current, compIdRef.current, w, h), `artboard-${compIdRef.current}`);
    const ux = ((w - base.w) * zoom) / 2, uy = ((h - base.h) * zoom) / 2;
    const r = (viewRotation * Math.PI) / 180;
    setPan({ x: d.pan!.x + ux * Math.cos(r) - uy * Math.sin(r), y: d.pan!.y + ux * Math.sin(r) + uy * Math.cos(r) });
  };

  // ── Zoom ──────────────────────────────────────────────────────────────────────────────────────────
  // Zooming keeps the page point under the pointer where it was: the pan is corrected once the new zoom is laid out.
  const zoomAnchor = useRef<{ doc: Pt; client: Pt } | null>(null);
  const fitToWindow = () => fitTo(sizeRef.current);
  const zoomAt = (doc: Pt, client: Pt, factor: number) => {
    zoomAnchor.current = { doc, client };
    setZoom((z) => clampZoom(z * factor));
  };
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!a || !wrapRef.current) return;
    const now = toClient(a.doc);
    setPan((p) => ({ x: p.x + a.client.x - now.x, y: p.y + a.client.y - now.y }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  /** The artboard fitted to the canvas area, with its name's room above it. */
  const fitTo = (page: { w: number; h: number }) => {
    const el = scrollerRef.current;
    const width = Math.max(160, (el?.clientWidth ?? window.innerWidth - 400) - 96);
    const height = Math.max(160, (el?.clientHeight ?? window.innerHeight - 200) - 112);
    setZoom(fitZoom(page, { width, height }, 0));
    setPan({ x: 0, y: 0 });
  };
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // Ctrl+wheel (and a trackpad pinch) zooms about the pointer; a plain wheel scrolls.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomAt(toDoc(e), { x: e.clientX, y: e.clientY }, Math.exp(-e.deltaY * 0.0025));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  // ── Lasso and eraser ──────────────────────────────────────────────────────────────────────────────
  /** The page's top-level content a person can pick: visible, unlocked layers and objects. */
  const pickable = (): string[] =>
    listLayers(store.ref.current, compIdRef.current)
      .filter((l) => literals(l).visible !== false && literals(l).locked !== true)
      .flatMap((l) => connectedBindings(l, "children").map((b) => b.node))
      .filter((id) => {
        const n = store.ref.current.nodes[id];
        return !!n && !n.disabled && literals(n).locked !== true;
      });
  const finishLasso = (d: DragState) => {
    const loop = d.pts ?? [];
    if (loop.length < 3) return;
    if (lassoAnchors && directPath) return finishAnchorLasso(loop, !!d.shift);
    const hit = pickable().filter((id) => {
      const pts = shapesOf(resRef.current, store.ref.current, id).flatMap((s) => placedSubpaths(s).flatMap((sp) => [sp.start, ...sp.segs.map((g) => g.to)]));
      const b = nodeBoundsOf(resRef.current, store.ref.current, id);
      if (b) pts.push({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
      return pts.some((p) => insidePolygon(p, loop));
    });
    setSelection((sel) => (d.shift ? [...new Set([...sel, ...hit])] : hit));
  };
  const finishErase = (d: DragState) => {
    const pts = d.pts ?? [];
    if (pts.length < 2) return;
    let cut: ReturnType<typeof strokeRegion>;
    try {
      cut = strokeRegion(GEOMETRY, pts, eraserSize);
    } catch (e) {
      toastError(e instanceof Error ? e.message : String(e));
      return;
    }
    // Each piece the eraser leaves is its own path, as in Illustrator, in the erased shape's place; a compound stays live.
    const { graph: g, changed, refused } = eraseWith(GEOMETRY, store.ref.current, resRef.current, pickable(), cut);
    if (refused.length) toastError(t("toast.eraseCompoundRefused"));
    if (!changed) return;
    commit(g);
    setSelection([]);
  };

  // ── Pen and curvature ─────────────────────────────────────────────────────────────────────────────
  const onPathDown = (dp: Pt) => {
    const draft = penDraft ?? [];
    if (draft.length > 1 && Math.hypot(dp.x - draft[0]!.at.x, dp.y - draft[0]!.at.y) <= screen(8)) return finishPath(true);
    setPenDraft([...draft, { at: dp }]);
    setPenCursor(dp);
    if (tool === "pen") drag.current = { kind: "pen", start: dp };
  };
  /** The path being drawn becomes a path node; nothing happens with fewer than two anchors. */
  const finishPath = (closed: boolean) => {
    const draft = penDraft;
    setPenDraft(null);
    setPenCursor(null);
    if (!draft || draft.length < 2) return;
    const sp = tool === "curvature" ? curvatureSubpath(draft.map((a) => a.at), closed) : penSubpath(draft, closed);
    const base = withActiveLayer(store.ref.current);
    const added = addShape(base.graph, base.layerId, "path", { subpaths: [roundSubpath(sp)], ...(closed ? shapePaint() : linePaint()) }, { x: 60, y: 60 });
    commit(added.graph);
    setSelection([added.id]);
  };

  // ── Schematic binding gestures ───────────────────────────────────────────────────────────────────
  //
  // Every one of these ends in a REPORT. There is no path here that does nothing: a gesture either
  // names the node it produced or says which gesture failed and why, which is the same law
  // ../schematic/binding.ts states about an endpoint, carried up to the surface the user touches.
  const TOOL_BEHAVIOUR_OF = (id: ToolId): string => toolDef(id).behaviour;

  const reportGesture = (g: SchematicGesture) => {
    if (g.kind === "refused") {
      toastError(t("toast.schematicRefused", { reason: g.detail }));
      return;
    }
    setSelection([g.node]);
    repaint();
  };

  const onSchematicDown = (which: ToolId, dp: Pt) => {
    const host = schematicHost;
    if (!host) return reportGesture(NO_SCHEMATIC_HOST(which));
    switch (which) {
      case "wire":
        // A wire is the one two-ended gesture, so it is a DRAG. Both ends are resolved at the end of
        // it, together, because a half-bound wire is not a state the document holds.
        drag.current = { kind: "wire", start: dp, cur: dp };
        repaint();
        return;
      case "junction":
        return reportGesture(host.placeVertex(dp));
      case "symbol":
        return reportGesture(host.placeSymbol(dp));
      case "netlabel":
        return reportGesture(host.nameNet(dp, netLabelText));
      default:
        return reportGesture(NO_SCHEMATIC_HOST(which));
    }
  };

  const finishWire = (d: DragState) => {
    const host = schematicHost;
    if (!host) return reportGesture(NO_SCHEMATIC_HOST("wire"));
    reportGesture(host.connect(d.start, d.cur ?? d.start));
  };

  // ── Sketch gestures ───────────────────────────────────────────────────────────────────────────────
  //
  // Clicks go through the pure gesture machine (./sketchTools.ts); a step that makes geometry is committed
  // SOLVED (`commitSketch`). Picking works in the sketch's own coordinates, with a radius of eight SCREEN
  // pixels whatever the zoom and the sketch's unit.
  const sketchTol = (pxPerUnit: number) => 8 / (zoom * pxPerUnit);

  const onSketchDown = (dp: Pt) => {
    let g = store.ref.current;
    let id = sketchNodeId && g.nodes[sketchNodeId] ? sketchNodeId : null;
    if (!id) {
      // Clicking a sketch opens it; clicking anywhere else starts one whose origin is the click.
      const hit = topContentAt(g, resRef.current, compIdRef.current, dp);
      if (hit && g.nodes[hit.id]?.type === SKETCH_NODE_TYPE) return openSketchNode(hit.id);
      const base = withActiveLayer(g);
      const added = addShape(
        base.graph,
        base.layerId,
        SKETCH_NODE_TYPE,
        { x: dp.x, y: dp.y, strokeColor: stroke ?? "#111111" },
        { x: 60, y: 60 },
      );
      g = added.graph;
      id = added.id;
      openSketchNode(id);
    }
    const node = g.nodes[id]!;
    const pl = sketchPlacement(literals(node));
    const sk = readSketch(literals(node).sketch);
    const at = pageToSketch(pl, dp);
    const step = sketchClick(
      sk,
      id === sketchNodeId ? gesture : null,
      sketchTool,
      pickAt(sk, at, sketchTol(pl.pxPerUnit)),
    );
    setGesture(step.gesture);
    setSketchCursor(at);
    if (step.sketch) {
      commitSketch(id, step.sketch, { base: g });
      setSketchSel(step.created.filter((c) => step.sketch!.segments[c]));
    } else if (g !== store.ref.current) commit(g);
  };

  const onSketchSelectDown = (dp: Pt, e: React.PointerEvent) => {
    if (!sketchNode || !openSketch) return;
    const pl = sketchPlacement(literals(sketchNode));
    const hit = entityAt(openSketch, pageToSketch(pl, dp), sketchTol(pl.pxPerUnit));
    if (!hit) {
      if (!e.shiftKey) setSketchSel([]);
      return;
    }
    setSketchSel((sel) =>
      e.shiftKey ? (sel.includes(hit) ? sel.filter((x) => x !== hit) : [...sel, hit]) : [hit],
    );
    if (openSketch.points[hit]) drag.current = { kind: "sketch-point", start: dp, ids: [hit] };
  };

  const onSketchPointDrag = (dp: Pt) => {
    const d = drag.current!;
    const id = sketchNodeId;
    const node = id ? store.ref.current.nodes[id] : null;
    const pid = d.ids?.[0];
    // No solver, no drag: moving one point of a constrained sketch without re-solving would draw a
    // sketch that holds none of its constraints.
    if (!id || !node || !pid || !backend) return;
    const sk = readSketch(literals(node).sketch);
    if (!sk.points[pid] || sk.points[pid]!.fixed) return;
    const to = pageToSketch(sketchPlacement(literals(node)), dp);
    commitSketch(id, movePoint(sk, pid, to), {
      coalesce: `sketch-drag-${pid}`,
      fixed: new Set([pid]),
      drag: true,
    });
  };

  const finishGesture = () => {
    const id = sketchNodeId;
    const node = id ? store.ref.current.nodes[id] : null;
    const step = node ? sketchFinish(readSketch(literals(node).sketch), gesture) : null;
    setGesture(null);
    if (id && step?.sketch) {
      commitSketch(id, step.sketch);
      setSketchSel(step.created.filter((c) => step.sketch!.segments[c]));
    }
  };

  // ── Selection + move / scale ──────────────────────────────────────────────────────────────────────
  const onSelectDown = (dp: Pt, e: React.PointerEvent) => {
    const hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp, { tol: screen(4) });
    if (!hit) {
      if (!e.shiftKey) setSelection([]);
      return;
    }
    let ids = e.shiftKey
      ? selection.includes(hit.id)
        ? selection.filter((x) => x !== hit.id)
        : [...selection, hit.id]
      : selection.includes(hit.id)
        ? selection
        : [hit.id];
    let g = store.ref.current;
    // Alt+drag moves a copy, as in Illustrator.
    if (e.altKey && !e.shiftKey) {
      const copies: string[] = [];
      for (const id of ids) {
        const parent = parentOf(g, id);
        if (!parent) continue;
        const dup = duplicateSubtree(g, id, parent, 0, 0);
        g = dup.graph;
        copies.push(dup.id);
      }
      commit(g);
      ids = copies;
    }
    setSelection(ids);
    if (!ids.includes(hit.id) && !e.altKey) return;
    const base = new Map<string, Map<string, Record<string, unknown>>>();
    for (const id of ids) base.set(id, snapshotParams(g, id));
    drag.current = { kind: "move", start: dp, ids, base };
  };
  const onMoveDrag = (dp: Pt) => {
    const d = drag.current!;
    let dx = dp.x - d.start.x, dy = dp.y - d.start.y;
    if (snapToGrid) [dx, dy] = [Math.round(dx / GRID) * GRID, Math.round(dy / GRID) * GRID];
    // Shift keeps the move horizontal, vertical or diagonal.
    if (d.shift) {
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(dx, dy);
      dx = Math.cos(a) * l;
      dy = Math.sin(a) * l;
    }
    const aff = translateAff(round2(dx), round2(dy));
    let g = store.ref.current;
    for (const id of d.ids!) {
      const b = d.base!.get(id);
      if (b) g = transformSubtree(g, id, aff, b);
    }
    commit(g, "move-" + d.ids!.join(","));
  };
  /** A handle of the selection's box: the side or corner it moves. */
  const onScaleHandleDown = (e: React.PointerEvent, handle: { x: -1 | 0 | 1; y: -1 | 0 | 1 }) => {
    e.stopPropagation();
    if (!selBox) return;
    const base = new Map<string, Map<string, Record<string, unknown>>>();
    for (const id of selection) base.set(id, snapshotParams(store.ref.current, id));
    drag.current = { kind: "scale", start: toDoc(e), ids: [...selection], box: selBox, base, handle };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onScaleDrag = (dp: Pt) => {
    const d = drag.current!;
    const box = d.box!, hd = d.handle!;
    const span = (lo: number, size: number, side: -1 | 0 | 1, at: number) =>
      side === 1 ? { fixed: lo, k: (at - lo) / Math.max(1e-6, size) } : side === -1 ? { fixed: lo + size, k: (lo + size - at) / Math.max(1e-6, size) } : { fixed: lo, k: 1 };
    const sx = span(box.x, box.w, hd.x, dp.x), sy = span(box.y, box.h, hd.y, dp.y);
    let kx = Math.max(0.01, sx.k), ky = Math.max(0.01, sy.k);
    // Shift on a corner keeps the proportions.
    if (d.shift && hd.x && hd.y) kx = ky = Math.max(kx, ky);
    const aff = scaleAff(sx.fixed, sy.fixed, kx, ky);
    let g = store.ref.current;
    for (const id of d.ids!) {
      const b = d.base!.get(id);
      if (b) g = transformSubtree(g, id, aff, b);
    }
    commit(g, "scale-" + d.ids!.join(","));
  };

  // ── Rotate ────────────────────────────────────────────────────────────────────────────────────────
  // A rigid turn of the selection about its centre: every shape turns by the same angle and its centre turns about
  // the selection's. A group turns its shapes.
  const rotatable = (id: string): string[] => {
    const n = store.ref.current.nodes[id];
    if (!n) return [];
    if (n.type === "group" || n.type === "compound") return connectedBindings(n, "children").flatMap((b) => rotatable(b.node));
    return ["rect", "ellipse", "polygon", "path", "text", "image"].includes(n.type) ? [id] : [];
  };
  const onRotateDown = (dp: Pt) => {
    if (!selBox) return;
    const ids = [...new Set(selection.flatMap(rotatable))];
    if (!ids.length) return;
    const g = store.ref.current;
    const base = new Map<string, Map<string, Record<string, unknown>>>();
    const rotations = new Map<string, number>();
    const centres = new Map<string, Pt>();
    for (const id of ids) {
      base.set(id, snapshotParams(g, id));
      const b = nodeBoundsOf(resRef.current, g, id);
      if (b) centres.set(id, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
      rotations.set(id, typeof literals(g.nodes[id]!).rotation === "number" ? (literals(g.nodes[id]!).rotation as number) : 0);
    }
    drag.current = { kind: "rotate", start: dp, ids, base, rotations, centres, pivot: { x: selBox.x + selBox.w / 2, y: selBox.y + selBox.h / 2 } };
  };
  const onRotateDrag = (dp: Pt) => {
    const d = drag.current!;
    const c = d.pivot!;
    let delta = Math.atan2(dp.y - c.y, dp.x - c.x) - Math.atan2(d.start.y - c.y, d.start.x - c.x);
    if (d.shift) delta = Math.round(delta / (Math.PI / 12)) * (Math.PI / 12);
    const cos = Math.cos(delta), sin = Math.sin(delta);
    let g = store.ref.current;
    for (const id of d.ids!) {
      const b = d.base!.get(id)!;
      const o = d.centres!.get(id);
      const m = o ? { x: o.x - c.x, y: o.y - c.y } : { x: 0, y: 0 };
      // Restore the start, then move the shape's centre to where the turn takes it.
      g = transformSubtree(g, id, o ? translateAff(round2(c.x + m.x * cos - m.y * sin - o.x), round2(c.y + m.x * sin + m.y * cos - o.y)) : translateAff(0, 0), b);
      g = setLiterals(g, id, { rotation: Math.round(((d.rotations!.get(id) ?? 0) + delta) * 1e5) / 1e5 });
    }
    commit(g, "rotate-" + d.ids!.join(","));
  };

  // ── Anchors: direct selection, add, delete, convert, cut ──────────────────────────────────────────
  /** The tools that show the selected path's anchors and act on them. */
  const anchorTool = tool === "direct" || toolDef(tool).behaviour === "anchor" || (tool === "lasso" && lassoAnchors);
  /** The selected node's outline in page coordinates, when its anchors can show. */
  const directPath = useMemo(() => {
    if (!anchorTool || selection.length !== 1) return null;
    const id = selection[0]!;
    const n = graph.nodes[id];
    if (!n || !PATH_TYPES.has(n.type)) return null;
    const subs = shapesOf(res, graph, id).flatMap(placedSubpaths);
    return subs.length ? { id, subpaths: subs, anchors: anchorsOf(subs) } : null;
  }, [anchorTool, selection, graph, res]);
  useEffect(() => {
    if (!directPath) setPicked((p) => (p.length ? [] : p));
  }, [directPath]);
  /** A shape's outline as a path node it can be edited in: a live rectangle or ellipse becomes a path the moment an
   * anchor changes, as in Illustrator (its paint stays); a path keeps its node. */
  const asPathNode = (g: OpGraph, id: string, subpaths: SubPath[]): { graph: OpGraph; id: string } | null => {
    const n = g.nodes[id];
    if (!n) return null;
    if (n.type === "path" && !literals(n).rotation) return { graph: g, id };
    return replaceNode(g, id, "path", { ...paintParams(n), subpaths: subpaths.map(roundSubpath) });
  };
  /** Write `subpaths` as the path of node `id` (made a path first), select it and pick `picks`. */
  const writePath = (id: string, before: SubPath[], subpaths: SubPath[], picks: AnchorPick[] = [], coalesce?: string) => {
    const made = asPathNode(store.ref.current, id, before);
    if (!made) return;
    const g = subpaths.length ? setLiterals(made.graph, made.id, { subpaths: subpaths.map(roundSubpath), rotation: undefined }) : removeSubtree(made.graph, made.id);
    commit(g, coalesce);
    setSelection(subpaths.length ? [made.id] : []);
    setPicked(picks);
  };
  const near = (dp: Pt, p?: Pt, px = 6) => !!p && Math.hypot(p.x - dp.x, p.y - dp.y) <= screen(px);
  /** The path under the pointer for the anchor tools: the shown one, else the topmost shape that has an outline. */
  const pathAt = (dp: Pt): { id: string; subpaths: SubPath[] } | null => {
    if (directPath && (directPath.anchors.some((a) => near(dp, a.at)) || (nearestOnPath(directPath.subpaths, dp)?.dist ?? Infinity) <= screen(6)))
      return { id: directPath.id, subpaths: directPath.subpaths };
    let hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp, { tol: screen(6) })?.id ?? null;
    hit = hit ? innermostAt(hit, dp) : null;
    const n = hit ? store.ref.current.nodes[hit] : null;
    if (!n || !PATH_TYPES.has(n.type)) return null;
    const subpaths = shapesOf(resRef.current, store.ref.current, n.id).flatMap(placedSubpaths);
    return subpaths.length ? { id: n.id, subpaths } : null;
  };
  /** The shape under the pointer inside groups, clip groups and compounds (what direct selection picks). */
  const innermostAt = (id: string, dp: Pt): string => {
    let hit = id;
    for (;;) {
      const n = store.ref.current.nodes[hit];
      if (!n || (n.type !== "group" && n.type !== "clip" && n.type !== "compound")) return hit;
      const kids = n.type === "clip" ? clipParts(store.ref.current, n.id) : connectedBindings(n, "children").map((b) => b.node);
      const inner = [...kids].reverse().find((c) => nodeHit(store.ref.current, resRef.current, c, dp, screen(4)));
      if (!inner) return hit;
      hit = inner;
    }
  };
  const onDirectDown = (dp: Pt, e: React.PointerEvent) => {
    if (directPath) {
      const last = picked.length ? directPath.anchors.find((a) => a.sub === picked.at(-1)!.sub && a.index === picked.at(-1)!.index) : undefined;
      const part = last && near(dp, last.in) ? "in" : last && near(dp, last.out) ? "out" : null;
      const target = part ? last! : directPath.anchors.find((a) => near(dp, a.at));
      if (target) {
        const pick = { sub: target.sub, index: target.index };
        const isPicked = picked.some((p) => samePick(p, pick));
        // Shift+click adds an anchor to the picked ones, or takes it out.
        if (e.shiftKey && !part) {
          setPicked(isPicked ? picked.filter((p) => !samePick(p, pick)) : [...picked, pick]);
          return;
        }
        const made = asPathNode(store.ref.current, directPath.id, directPath.subpaths);
        if (!made) return;
        if (made.graph !== store.ref.current) {
          commit(made.graph, `direct-${made.id}`);
          setSelection([made.id]);
        }
        // A picked anchor drags every picked anchor with it; another one is picked alone.
        const group = !part && isPicked && picked.length > 1 ? picked : [pick];
        if (!isPicked || part) setPicked(part ? picked : [pick]);
        drag.current = { kind: "anchor", start: dp, ids: [made.id], anchor: { sub: target.sub, index: target.index, part: part ?? "anchor", subpaths: directPath.subpaths, group } };
        return;
      }
    }
    // Otherwise it picks the shape under the pointer, inside a group too, and drags it; on empty canvas it draws a
    // marquee that picks the anchors inside it.
    const top = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp, { tol: screen(4) });
    const hit = top ? innermostAt(top.id, dp) : null;
    if (!hit) {
      drag.current = { kind: "marquee", start: dp, cur: dp, shift: e.shiftKey };
      return;
    }
    if (!e.shiftKey) setPicked([]);
    setSelection([hit]);
    drag.current = { kind: "move", start: dp, ids: [hit], base: new Map([[hit, snapshotParams(store.ref.current, hit)]]) };
  };
  const onAnchorDrag = (dp: Pt) => {
    const d = drag.current!;
    const a = d.anchor!;
    const delta = { x: dp.x - d.start.x, y: dp.y - d.start.y };
    const subs =
      a.part === "pull"
        ? dragAnchorHandles(a.subpaths, a.sub, a.index, dp)
        : a.part === "anchor" && a.group && a.group.length > 1
          ? moveAnchors(a.subpaths, a.group, delta)
          : moveAnchor(a.subpaths, a.sub, a.index, a.part, delta);
    commit(setLiterals(store.ref.current, d.ids![0]!, { subpaths: subs.map(roundSubpath) }), `anchor-${d.ids![0]}`);
  };
  /** The marquee's rectangle, and at its end the anchors inside it (Shift adds to the picked ones). */
  const marqueeBox = (d: DragState): Bounds => {
    const c = d.cur ?? d.start;
    return { x: Math.min(d.start.x, c.x), y: Math.min(d.start.y, c.y), w: Math.abs(c.x - d.start.x), h: Math.abs(c.y - d.start.y) };
  };
  const finishMarquee = (d: DragState) => {
    setMarquee(null);
    const box = marqueeBox(d);
    if (box.w < screen(3) && box.h < screen(3)) {
      if (!d.shift) (setSelection([]), setPicked([]));
      return;
    }
    // The shown path's anchors; with none shown, the topmost path with anchors in the box.
    let target = directPath ? { id: directPath.id, subpaths: directPath.subpaths } : null;
    if (!target)
      for (const id of [...pickable()].reverse()) {
        const leaf = PATH_TYPES.has(store.ref.current.nodes[id]?.type ?? "") ? id : null;
        if (!leaf) continue;
        const subpaths = shapesOf(resRef.current, store.ref.current, leaf).flatMap(placedSubpaths);
        if (anchorsInRect(subpaths, box).length) {
          target = { id: leaf, subpaths };
          break;
        }
      }
    if (!target) {
      if (!d.shift) (setSelection([]), setPicked([]));
      return;
    }
    const inside = anchorsInRect(target.subpaths, box);
    setSelection([target.id]);
    setPicked((p) => (d.shift && directPath?.id === target!.id ? [...p.filter((x) => !inside.some((y) => samePick(x, y))), ...inside] : inside));
  };
  /** The lasso taken up from direct selection: the anchors of the shown path inside the loop. */
  const finishAnchorLasso = (loop: Pt[], shift: boolean) => {
    if (!directPath) return;
    const inside = anchorsInPolygon(directPath.subpaths, loop);
    setPicked((p) => (shift ? [...p.filter((x) => !inside.some((y) => samePick(x, y))), ...inside] : inside));
  };

  /** Add Anchor (+), Delete Anchor (−), Anchor Point (Shift+C) and Scissors (C): a click on a path's anchor or segment. */
  const onAnchorToolDown = (dp: Pt) => {
    const target = pathAt(dp);
    if (!target) return;
    const { id, subpaths } = target;
    const anchors = anchorsOf(subpaths);
    const onAnchor = anchors.find((a) => near(dp, a.at));
    const onSegment = nearestOnPath(subpaths, dp);
    const segHit = onSegment && onSegment.dist <= screen(6) ? onSegment : null;
    if (tool === "addAnchor") {
      if (!segHit) return setSelection([id]);
      const next = insertAnchor(subpaths, segHit.sub, segHit.seg, segHit.t);
      return writePath(id, subpaths, next, [{ sub: segHit.sub, index: segHit.seg + 1 }]);
    }
    if (tool === "deleteAnchor") {
      if (!onAnchor) return setSelection([id]);
      return writePath(id, subpaths, deleteAnchor(subpaths, onAnchor.sub, onAnchor.index));
    }
    if (tool === "anchorPoint") {
      // A handle of the picked anchor moves alone (it breaks the smooth pair); an anchor converts on a click and
      // pulls out handles on a drag.
      const last = picked.length ? anchors.find((a) => samePick(a, picked.at(-1)!)) : undefined;
      const part = directPath?.id === id && last && near(dp, last.in) ? "in" : directPath?.id === id && last && near(dp, last.out) ? "out" : null;
      if (!onAnchor && !part) return setSelection([id]);
      const made = asPathNode(store.ref.current, id, subpaths);
      if (!made) return;
      if (made.graph !== store.ref.current) commit(made.graph, `anchor-point-${made.id}`);
      setSelection([made.id]);
      const at = part ? last! : onAnchor!;
      setPicked([{ sub: at.sub, index: at.index }]);
      drag.current = { kind: "anchor", start: dp, ids: [made.id], anchor: { sub: at.sub, index: at.index, part: part ?? "pull", subpaths, convert: !part } };
      return;
    }
    if (tool === "scissors") {
      const at = onAnchor ? { index: onAnchor.index } : segHit ? { seg: segHit.seg, t: segHit.t } : null;
      const sub = onAnchor?.sub ?? segHit?.sub;
      if (!at || sub === undefined) return;
      cutPath(id, subpaths, sub, at);
    }
  };
  /** An Anchor Point click with no drag converts the anchor (smooth ↔ corner). */
  const finishAnchorPoint = (d: DragState) => {
    const a = d.anchor;
    if (!a?.convert || (d.cur && Math.hypot(d.cur.x - d.start.x, d.cur.y - d.start.y) > screen(2))) return;
    writePath(d.ids![0]!, a.subpaths, convertAnchor(a.subpaths, a.sub, a.index), [{ sub: a.sub, index: a.index }]);
  };
  /** Scissors: the path cut at an anchor or on a segment; a piece split off an open path becomes its own path. */
  const cutPath = (id: string, subpaths: SubPath[], sub: number, at: { index: number } | { seg: number; t: number }) => {
    const next = cutAt(subpaths, sub, at);
    if (pathData(next) === pathData(subpaths)) return;
    const made = asPathNode(store.ref.current, id, subpaths);
    if (!made) return;
    const n = made.graph.nodes[made.id]!;
    if (next.length > subpaths.length) {
      // An open subpath split in two: the second piece is a new path just above the first.
      const keep = next.filter((_, i) => i !== sub + 1), piece = next[sub + 1]!;
      let g = setLiterals(made.graph, made.id, { subpaths: keep.map(roundSubpath), rotation: undefined });
      const parent = parentOf(g, made.id);
      if (!parent) return;
      const order = connectedBindings(g.nodes[parent], "children").map((b) => b.node).reverse();
      const added = addShape(g, parent, "path", { ...paintParams(n), subpaths: [roundSubpath(piece)] }, { x: 60, y: 60 });
      g = moveChildTo(added.graph, parent, "children", added.id, order.indexOf(made.id));
      commit(g);
      setSelection([added.id]);
      setPicked([]);
      return;
    }
    writePath(made.id, subpaths, next);
  };
  /** The picked anchors of the shown path, for the commands. */
  const pickedOnPath = () => (directPath ? picked.filter((p) => directPath.anchors.some((a) => samePick(a, p))) : []);
  const convertPicked = () => {
    const picks = pickedOnPath();
    if (!directPath || !picks.length) return;
    const smooth = picks.every((p) => isSmooth(directPath.subpaths, p.sub, p.index));
    let subs: SubPath[] = directPath.subpaths;
    for (const p of picks) if (isSmooth(subs, p.sub, p.index) === smooth) subs = convertAnchor(subs, p.sub, p.index);
    writePath(directPath.id, directPath.subpaths, subs, picks);
  };
  const deletePickedAnchors = () => {
    const picks = pickedOnPath();
    if (!directPath || !picks.length) return;
    // Highest index first, so each deletion leaves the others' numbers as they were.
    let subs: SubPath[] = directPath.subpaths;
    for (const p of [...picks].sort((a, b) => b.sub - a.sub || b.index - a.index)) subs = deleteAnchor(subs, p.sub, p.index);
    writePath(directPath.id, directPath.subpaths, subs);
  };
  const averagePicked = (axis: "both" | "horizontal" | "vertical" = "both") => {
    const picks = pickedOnPath();
    if (!directPath || picks.length < 2) return;
    writePath(directPath.id, directPath.subpaths, averageAnchors(directPath.subpaths, picks, axis), picks);
  };
  const cutAtPicked = () => {
    const p = pickedOnPath();
    if (!directPath || p.length !== 1) return;
    cutPath(directPath.id, directPath.subpaths, p[0]!.sub, { index: p[0]!.index });
  };
  /** Join (Ctrl+J): two selected open paths become one, joined at their nearest ends; one open path closes. */
  const joinSelected = () => {
    const g = store.ref.current;
    const paths = selection.filter((id) => PATH_TYPES.has(g.nodes[id]?.type ?? ""));
    if (paths.length === 2) {
      const [a, b] = paths.map((id) => shapesOf(resRef.current, g, id).flatMap(placedSubpaths));
      if (a!.length !== 1 || b!.length !== 1 || a![0]!.closed || b![0]!.closed) return toastError(t("toast.joinOpenPaths"));
      const joined = joinTwo(a![0]!, b![0]!);
      const made = asPathNode(g, paths[0]!, a!);
      if (!made) return;
      commit(removeSubtree(setLiterals(made.graph, made.id, { subpaths: [roundSubpath(joined)], rotation: undefined }), paths[1]!));
      setSelection([made.id]);
      setPicked([]);
      return;
    }
    if (paths.length !== 1) return;
    const subs = shapesOf(resRef.current, g, paths[0]!).flatMap(placedSubpaths);
    const next = joinPaths(subs, pickedOnPath());
    if (pathData(next) !== pathData(subs)) writePath(paths[0]!, subs, next);
  };
  /** Whether Join applies: two open paths selected, or one path with an open subpath. */
  const canJoin = useMemo(() => {
    const open = (id: string) => {
      const subs = shapesOf(res, graph, id);
      return subs.length > 0 && subs.flatMap((s) => s.subpaths).some((sp) => !sp.closed);
    };
    const paths = selection.filter((id) => PATH_TYPES.has(graph.nodes[id]?.type ?? ""));
    return paths.length === selection.length && (paths.length === 1 || paths.length === 2) && paths.every(open);
  }, [selection, graph, res]);

  // ── Text ─────────────────────────────────────────────────────────────────────────────────────────
  const onTextDown = (dp: Pt) => {
    const hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp);
    if (hit && hit.type === "text") {
      setSelection([hit.id]);
      setTool("select");
      setTextEdit({ id: hit.id, created: false });
      return;
    }
    const { graph: g0, layerId } = withActiveLayer(store.ref.current);
    const { graph, id } = addShape(
      g0,
      layerId,
      "text",
      textParams("", dp.x, dp.y, { size: 24, fill: fill && fill !== SHAPE_FILL ? fill : (stroke ?? "#1f1f1f") }),
      { x: 60, y: 60 },
    );
    commit(graph);
    setSelection([id]);
    setTool("select");
    setTextEdit({ id, created: true });
  };
  const commitTextEdit = useCallback(() => {
    setTextEdit((te) => {
      if (!te) return null;
      const node = store.ref.current.nodes[te.id];
      if (
        te.created &&
        node &&
        node.type === "text" &&
        String(literals(node).text ?? "").trim() === ""
      ) {
        commit(removeSubtree(store.ref.current, te.id));
        setSelection((sel) => sel.filter((id) => id !== te.id));
      }
      return null;
    });
  }, [store, commit]);
  const onDoubleClick = (e: React.MouseEvent) => {
    if (!canEdit) return;
    if (sketchNodeId && gesture) return finishGesture();
    const hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, toDoc(e));
    if (hit && hit.type === "text") {
      setSelection([hit.id]);
      setTool("select");
      setTextEdit({ id: hit.id, created: false });
    }
    // Double-clicking a sketch opens it for editing, as double-clicking text opens the text.
    if (hit && hit.type === SKETCH_NODE_TYPE && hit.id !== sketchNodeId) openSketchNode(hit.id);
    // Double-clicking a compound selects the shape under the pointer inside it, which then moves and resizes alone.
    if (hit && hit.type === "compound") {
      const dp = toDoc(e);
      const inner = [...compoundParts(store.ref.current, hit.id)].reverse().find((c) => nodeHit(store.ref.current, resRef.current, c, dp, screen(4)));
      if (inner) setSelection([inner]);
    }
  };

  // ── Sticky note ───────────────────────────────────────────────────────────────────────────────────
  const onStickyDown = (dp: Pt) => {
    const { graph: g0, layerId } = withActiveLayer(store.ref.current);
    const rectP = rectParams(dp.x, dp.y, 160, 120, {
      fill: "#fde68a",
      strokeColor: "#d4b106",
      strokeWidth: 1,
    });
    rectP.rx = 8;
    const textP = textParams(t("defaults.stickyNoteText"), dp.x + 12, dp.y + 28, {
      size: 16,
      fill: "#713f12",
    });
    textP.w = 136;
    const { graph, id } = addStickyGroup(g0, layerId, rectP, textP);
    commit(graph);
    setSelection([id]);
    setTool("select");
  };

  // ── Connector (two-click) ─────────────────────────────────────────────────────────────────────────
  const onConnectorDown = (dp: Pt) => {
    const hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp, {
      shapesOnly: true,
    });
    if (!connectorStart.current) {
      connectorStart.current = { nodeId: hit?.id, point: dp };
      return;
    }
    const from = connectorStart.current;
    connectorStart.current = null;
    const { graph: g0, layerId } = withActiveLayer(store.ref.current);
    const { graph, id } = addConnector(g0, layerId, from.nodeId ?? null, hit?.id ?? null, {
      from: from.nodeId ? undefined : { dx: from.point.x, dy: from.point.y },
      to: hit ? undefined : { dx: dp.x, dy: dp.y },
      stroke: { paint: { kind: "solid", color: "#475569" }, width: 1.5 },
    });
    commit(graph);
    setSelection([id]);
  };
  const onConnEndpointDown = (e: React.PointerEvent, id: string, end: "from" | "to") => {
    e.stopPropagation();
    drag.current = { kind: "conn-endpoint", start: toDoc(e), ids: [id], end };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onConnEndpointDrag = (dp: Pt) => {
    const d = drag.current!;
    const hit = topContentAt(store.ref.current, resRef.current, compIdRef.current, dp, {
      shapesOnly: true,
    });
    commit(
      setConnectorEndpoint(
        store.ref.current,
        d.ids![0]!,
        d.end!,
        hit && hit.id !== d.ids![0] ? hit.id : null,
        hit ? undefined : dp,
      ),
      `conn-${d.ids![0]}-${d.end}`,
    );
  };

  // ── Layers (the Layers panel) ─────────────────────────────────────────────────────────────────────
  const isLayer = (id: string) => listLayers(store.ref.current, compId).some((l) => l.id === id);
  const onAddLayer = () => {
    const { graph, id } = addLayer(
      store.ref.current,
      compId,
      t("defaults.layerName", { n: listLayers(store.ref.current, compId).length + 1 }),
    );
    commit(graph);
    setActiveLayerId(id);
    setSelection([]);
  };
  /** Shown or hidden: a layer (or a group) by its `visible`; a shape by being disabled, which its code says. */
  const onVisibleChange = (id: string, visible: boolean) => {
    const g = store.ref.current;
    const n = g.nodes[id];
    if (!n) return;
    commit(n.type === "group" ? setLiterals(g, id, { visible }) : setDisabled(g, id, !visible));
  };
  const onLockedChange = (id: string, locked: boolean) => {
    commit(setLiterals(store.ref.current, id, { locked: locked ? true : undefined }));
    if (locked) setSelection((sel) => sel.filter((x) => x !== id));
  };
  const onMoveInLayers = (id: string, index: number) => {
    const g = store.ref.current;
    if (isLayer(id)) return commit(moveChildTo(g, compId, "layers", id, index));
    const parent = parentOf(g, id);
    if (parent) commit(moveChildTo(g, parent, "children", id, index));
  };
  const onRenameInLayers = (id: string, name: string) => {
    const g = store.ref.current;
    const n = g.nodes[id];
    if (!n) return;
    // A layer and a group carry their name as an input; a shape as its label.
    commit(n.type === "group" ? setLiterals(g, id, { name }) : { ...g, nodes: { ...g.nodes, [id]: { ...n, label: name } } });
  };
  const onSelectInLayers = (ids: string[]) => {
    const layer = ids.find(isLayer);
    if (layer) setActiveLayerId(layer);
    setSelection(ids);
  };
  const onDeleteInLayers = () => {
    const layers = selection.filter(isLayer);
    if (!layers.length) return deleteSelected();
    let g = store.ref.current;
    for (const id of layers) if (listLayers(g, compId).length > 1) g = removeLayer(g, id);
    for (const id of selection.filter((x) => !layers.includes(x))) g = removeSubtree(g, id);
    commit(g);
    setSelection([]);
  };

  // ── Pages ─────────────────────────────────────────────────────────────────────────────────────────
  const onAddPage = () => {
    const { graph, compositeId: cid } = addPage(store.ref.current, {
      width: size.w,
      height: size.h,
      name: tStatus("artboardN", { n: listPages(store.ref.current).length + 1 }),
    });
    const g2 = normalizeLayers(graph);
    commit(g2);
    setActiveCompositeId(cid);
    setActiveLayerId(listLayers(g2, cid).at(0)?.id ?? "");
  };
  const onDuplicatePage = (pageId: string) => {
    const { graph } = duplicatePage(store.ref.current, pageId);
    commit(graph);
  };
  const onDeletePage = (pageId: string) => {
    if (listPages(store.ref.current).length <= 1) return;
    const g = removePage(store.ref.current, pageId);
    commit(g);
    const next = listPages(g)[0];
    if (next && !listPages(g).some((p) => p.compositeId === compId)) {
      setActiveCompositeId(next.compositeId);
      setActiveLayerId(listLayers(g, next.compositeId).at(0)?.id ?? "");
    }
  };
  const onMovePage = (pageId: string, dir: -1 | 1) => {
    const idx = listPages(store.ref.current).findIndex((p) => p.id === pageId);
    commit(movePage(store.ref.current, pageId, idx + dir));
  };

  // ── Selection / inspector ops ─────────────────────────────────────────────────────────────────────
  const selectedNodes = useMemo(() => selection.map((id) => graph.nodes[id]).filter((n): n is GraphNode => !!n), [graph, selection]);
  const selectedNode: GraphNode | null = selectedNodes.length === 1 ? selectedNodes[0]! : null;
  /** The selection's box: the union of its objects' boxes. */
  const selBox = useMemo(() => {
    let out: Bounds | null = null;
    for (const id of selection) {
      const b = nodeBoundsOf(res, graph, id);
      if (!b) continue;
      if (!out) out = { ...b };
      else {
        const x = Math.min(out.x, b.x), y = Math.min(out.y, b.y);
        out = { x, y, w: Math.max(out.x + out.w, b.x + b.w) - x, h: Math.max(out.y + out.h, b.y + b.h) - y };
      }
    }
    return out;
  }, [selection, res, graph]);
  /** Set inputs on every selected node; `coalesce` folds a slider's moves into one undo step. */
  const patchSelected = (patch: Record<string, unknown>, coalesce = true) => {
    if (!selection.length) return;
    let g = store.ref.current;
    for (const id of selection) g = setLiterals(g, id, patch);
    commit(g, coalesce ? `patch-${Object.keys(patch).join(",")}-${selection.join(",")}` : undefined);
  };
  /** Move or resize the selection's box to `box` (Properties' X, Y, W, H). */
  const boxSelected = (box: Partial<Bounds>) => {
    if (!selBox || !selection.length) return;
    const target = { ...selBox, ...box };
    const sx = target.w / Math.max(1e-6, selBox.w), sy = target.h / Math.max(1e-6, selBox.h);
    const aff = { sx, sy, tx: target.x - selBox.x * sx, ty: target.y - selBox.y * sy };
    let g = store.ref.current;
    for (const id of selection) g = transformSubtree(g, id, aff, snapshotParams(g, id));
    commit(g, `box-${selection.join(",")}`);
  };
  const rotateSelectedTo = (deg: number) => {
    if (!selectedNode) return;
    commit(setLiterals(store.ref.current, selectedNode.id, { rotation: Math.round(((deg * Math.PI) / 180) * 1e5) / 1e5 }), `rotate-${selectedNode.id}`);
  };
  // Reorders EVERY selected node within its OWN parent.
  const zSelected = (dir: "front" | "back" | "up" | "down") => {
    if (!selection.length) return;
    let g = store.ref.current;
    for (const id of selection) {
      const parent = parentOf(g, id);
      if (parent) g = reorderChild(g, parent, id, dir);
    }
    commit(g);
  };
  const deleteSelected = useCallback(() => {
    if (!selection.length) return;
    // ON A SHEET, DELETE IS THE HOST'S: a schematic's nodes are in the document the `SchematicHost` writes, not in
    // Draw's op-graph, so `removeSubtree` would be a silent no-op there. With no host attached the mode refuses by
    // name (NO_SCHEMATIC_HOST): the mode is real, the document is just not one that holds nets.
    if (mode === "schematic") {
      const host = schematicHost;
      if (!host) return reportGesture(NO_SCHEMATIC_HOST("delete"));
      for (const id of selection) {
        const g = host.remove(id);
        if (g.kind === "refused") return reportGesture(g);
      }
      setSelection([]);
      repaint();
      return;
    }
    let g = store.ref.current;
    for (const id of selection) g = removeSubtree(g, id);
    commit(g);
    setSelection([]);
  }, [selection, store, commit, mode, schematicHost, reportGesture, repaint]);
  const duplicateSelected = () => {
    if (!selection.length) return;
    let g = store.ref.current;
    const newIds: string[] = [];
    for (const id of selection) {
      const parent = parentOf(g, id);
      if (!parent) continue;
      const dup = duplicateSubtree(g, id, parent, 16, 16);
      g = dup.graph;
      newIds.push(dup.id);
    }
    if (!newIds.length) return;
    commit(g);
    setSelection(newIds);
  };
  const groupSelected = useCallback(() => {
    if (selection.length < 2) return;
    const result = groupNodes(store.ref.current, selection, t("defaults.groupName"));
    if (!result) {
      toastError(t("toast.groupDifferentLayers"));
      return;
    }
    commit(result.graph);
    setSelection([result.id]);
  }, [selection, store, commit, t]);
  const ungroupSelected = () => {
    if (!selectedNode || selectedNode.type !== "group") return;
    const out = ungroupNode(store.ref.current, selectedNode.id);
    if (!out) return;
    commit(out.graph);
    setSelection(out.ids);
  };
  const lockSelected = () => {
    const locked = selectedNodes.every((n) => literals(n).locked === true);
    let g = store.ref.current;
    for (const id of selection) g = setLiterals(g, id, { locked: locked ? undefined : true });
    commit(g);
    if (!locked) setSelection([]);
  };
  /** The selected objects, back to front, as the path operations take them. */
  const shapesBackToFront = (): { id: string; shapes: PathShape[] }[] => {
    const g = store.ref.current;
    const order = pageContentNodeIds(g, compIdRef.current);
    return [...selection]
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map((id) => ({ id, shapes: shapesOf(resRef.current, g, id) }));
  };
  // PATHFINDER, as Illustrator's panel, live: the selected shapes become one compound (`<compound op>`) in the place of
  // the front-most of them. The shapes stay, each one selectable and editable, and the compound draws their result in
  // the kept shape's paint (the front-most; the back-most for Minus Front). With one compound selected, a button
  // changes its operation. Expand makes a compound one path.
  const pathfinderSelected = (op: PathfinderOp) => {
    const g0 = store.ref.current;
    if (selectedNode?.type === "compound" && selection.length === 1) {
      commit(setLiterals(g0, selectedNode.id, { op: COMPOUND_OP[op] }));
      return;
    }
    const items = shapesBackToFront();
    if (items.length < 2 || items.some((x) => !x.shapes.length)) return toastError(t("toast.pathfinderShapes"));
    const keep = op === "minusFront" ? items[0]! : items[items.length - 1]!;
    const made = makeCompound(g0, items.map((x) => x.id), COMPOUND_OP[op]);
    if (!made) return toastError(t("toast.compoundDifferentLayers"));
    const paintFrom = g0.nodes[keep.id]!;
    const { opacity: _opacity, ...paint } = paintParams(paintFrom.type === "group" ? firstLeaf(g0, paintFrom.id) ?? paintFrom : paintFrom);
    commit(setLiterals(made.graph, made.id, paint));
    setSelection([made.id]);
  };
  const expandSelected = () => {
    let g = store.ref.current;
    const ids: string[] = [];
    for (const id of selection) {
      const out = g.nodes[id]?.type === "compound" ? expandCompound(g, resRef.current, id, roundSubpath) : null;
      if (out) {
        g = out.graph;
        ids.push(out.id);
      }
    }
    if (!ids.length) return;
    commit(g);
    setSelection(ids);
  };
  // CLIPPING MASKS (Ctrl+7, Alt+Ctrl+7): the top object clips the others; the code holds them as a `<clip>`.
  const makeClipSelected = () => {
    const g = store.ref.current;
    const parent = selection.length ? parentOf(g, selection[0]!) : null;
    const order = parent ? connectedBindings(g.nodes[parent], "children").map((b) => b.node) : [];
    const top = [...selection].sort((a, b) => order.indexOf(a) - order.indexOf(b)).at(-1);
    if (selection.length < 2 || !top) return;
    if (g.nodes[top]?.type === "text" || g.nodes[top]?.type === "group") return toastError(t("toast.clipMaskShape"));
    const out = makeClipGroup(g, selection, t("defaults.groupName"));
    if (!out) return toastError(t("toast.groupDifferentLayers"));
    commit(out.graph);
    setSelection([out.id]);
  };
  const releaseClipSelected = () => {
    if (!selectedNode || selectedNode.type !== "clip") return;
    const out = releaseClipGroup(store.ref.current, selectedNode.id);
    if (!out) return;
    commit(out.graph);
    setSelection(out.ids);
  };
  // THE OPERATIONS (../operations.ts): Offset Path, Simplify, Distribute and Export open their panel, from the palette,
  // the quick actions, the Properties panel and the menu alike. One panel at a time.
  const [activeOp, setActiveOp] = useState<{ op: Operation<any, DrawOperationContext, unknown>; values?: Record<string, unknown> } | null>(null);
  const openOp = useCallback((op: Operation<any, DrawOperationContext, unknown> | undefined, values?: Record<string, unknown>) => {
    if (!op) return;
    setActiveOp({ op, ...(values ? { values } : {}) });
    // Insert drawing with no drawing yet: its chooser opens at once (the panel's "Choose…" opens it again).
    if (op.id === "insertDrawing" && !values?.drawing) setDrawingPicker(true);
  }, []);
  const opCtxRef = useRef<DrawOperationContext | null>(null);
  const offsetSelected = () => openOp(drawOperation("offsetPath"));
  const simplifySelected = () => openOp(drawOperation("simplify"));
  /** A rectangle, ellipse or polygon as a path with the same outline and paint. */
  const convertSelectedToPath = () => {
    let g = store.ref.current;
    const ids: string[] = [];
    for (const n of selectedNodes) {
      if (!["rect", "ellipse", "polygon"].includes(n.type)) continue;
      const subs = shapesOf(resRef.current, g, n.id).flatMap(placedSubpaths);
      const out = replaceNode(g, n.id, "path", { ...paintParams(n), subpaths: subs.map(roundSubpath) });
      if (!out) continue;
      g = out.graph;
      ids.push(out.id);
    }
    if (!ids.length) return;
    commit(g);
    setSelection(ids);
  };
  // ALIGN and DISTRIBUTE are operations. An align button is one click: the Align operation with the edge it names and
  // the rest as its panel would open (to the selection's box; one object to its artboard). "Align to…" opens the panel.
  const alignSelected = (edge: DrawAlignEdge) => {
    const op = drawOperation("align")!;
    const ctx = opCtxRef.current;
    if (!ctx || !selection.length) return;
    op.run(checkParams(op, { ...initialParams(op, ctx, { nodes: [...selection] }), edge }).params, ctx);
  };
  const distributeSelected = (axis: "h" | "v") => openOp(drawOperation("distribute"), { axis: axis === "h" ? "horizontal" : "vertical" });

  // ── Pattern fill — decode a picked image into a hidden holder node; reference it by id from the fill ──
  const applyPatternFile = useCallback(
    async (shapeId: string, meta: RefFileMeta) => {
      if (!readFileById) return;
      const buf = await readFileById(meta.id).catch(() => null);
      if (!buf) return;
      const dec = await decodeNatural(new Blob([buf]));
      if (!dec) return;
      // A hidden (unwired) embedded image node OWNS the pattern pixels so they round-trip via the asset system.
      const holder = addDrawNode(
        store.ref.current,
        "image",
        { src: { kind: "embed" } },
        { x: 60, y: 60 },
      );
      rastersRef.current[holder.id] = dec.raster;
      const g = setLiterals(holder.graph, shapeId, {
        fill: { kind: "pattern", assetId: holder.id, scale: 1, opacity: 1 },
      });
      commit(g);
      setRasterTick((n) => n + 1);
    },
    [readFileById, commit, store],
  );
  const importBitmap = async (file: File) => {
    const dec = await decodeNatural(file);
    if (!dec) return;
    const { w: pw, h: ph } = sizeRef.current;
    // fit the bitmap onto a fresh page-sized raster layer
    const c = makeCanvas(pw, ph);
    const tmp = makeCanvas(dec.w, dec.h);
    tmp
      .getContext("2d")!
      .putImageData(new ImageData(surfaceToBytes(dec.raster.surface), dec.w, dec.h), 0, 0);
    const ratio = Math.min(pw / dec.w, ph / dec.h);
    const dw = dec.w * ratio;
    const dh = dec.h * ratio;
    // Drawn once and read back once: a read-optimised scratch canvas (hint on the first getContext).
    const cctx = c.getContext("2d", { willReadFrequently: true })!;
    cctx.drawImage(tmp, (pw - dw) / 2, (ph - dh) / 2, dw, dh);
    const layer = addLayer(store.ref.current, compId, file.name || t("defaults.imageLayerName"));
    const { graph, id } = addShape(layer.graph, layer.id, "raster-layer", {}, { x: 60, y: 60 });
    const placed = cctx.getImageData(0, 0, pw, ph);
    let next = graph;
    // A drawing in code names its picture, never its pixels: the bitmap is written beside the code first (the paint
    // editor writes a placed picture the same way), and the raster layer names that file.
    if (codeFile && writeSibling) {
      const beside = placeBitmapBesideCode(graph, id, named.current.codeStem, { data: placed.data, width: pw, height: ph });
      try {
        await writeSibling(beside.file, beside.bytes, "image/png");
      } catch {
        toastError(t("toast.saveAsFailed", { name: beside.file }));
        return;
      }
      next = beside.graph;
    }
    rastersRef.current[id] = rasterOf(
      surfaceFromBytes(placed.data, pw, ph, drawDescriptor(pw, ph)),
    );
    commit(next);
    setActiveLayerId(layer.id);
    setRasterTick((n) => n + 1);
  };

  // ── Linked Drive files (references) ──────────────────────────────────────────────────────────────
  const [linkPicker, setLinkPicker] = useState(false);
  // A separate picker for the LIVE-linked drawing path (restricted to drawings in code).
  const [drawingPicker, setDrawingPicker] = useState(false);
  /**
   * Place an image by its ref (a path from this drawing's folder, or an address on another drive): a linked `image`
   * node whose `src` names the ref in the drawing's code. Never a copy. `at` is the page point of its centre (a drop),
   * else the page's centre.
   */
  const placeImageRef = useCallback(
    async (ref: string, at?: Pt) => {
      const buf = await readSibling(ref).catch(() => null);
      const { w: pw, h: ph } = sizeRef.current;
      let nw = Math.min(pw, 320);
      let nh = Math.min(ph, 240);
      let raster: RasterValue | null = null;
      if (buf) {
        const dec = await decodeNatural(new Blob([buf]));
        if (dec) {
          raster = dec.raster;
          const ratio = Math.min((pw * 0.6) / dec.w, (ph * 0.6) / dec.h, 1);
          nw = Math.max(1, Math.round(dec.w * ratio));
          nh = Math.max(1, Math.round(dec.h * ratio));
        }
      }
      const c = at ?? { x: pw / 2, y: ph / 2 };
      const { graph: g0, layerId } = withActiveLayer(store.ref.current);
      const { graph, id } = addShape(
        g0,
        layerId,
        "image",
        {
          x: Math.round(c.x - nw / 2),
          y: Math.round(c.y - nh / 2),
          w: nw,
          h: nh,
          // The image file, by its ref from this drawing: what a drawing in code names (`src`).
          [NODE_ASSET_PARAM]: { kind: "file", $file: ref },
        },
        { x: 60, y: 60 },
      );
      if (raster) rastersRef.current[id] = raster;
      fetchedLinks.current.add(`${id}:${pixelFileOf(graph.nodes[id]!) ?? ""}`);
      commit(graph);
      setSelection([id]);
      setRasterTick((n) => n + 1);
      setTool("select");
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readSibling, mode, setMode],
  );
  const insertLinkedFile = useCallback(
    (meta: RefFileMeta) => placeImageRef(relativeFrom(dir, meta.path ? `${meta.path}/${meta.name}` : meta.name)),
    [placeImageRef, dir],
  );

  // Encode a WIRED upstream Draw node's output as a PNG data URI (so a native raster/vector node can feed a
  // GenNode input — Draw raster → upscale/edit/bg-remove). Full-res for rasters; preview render for vectors.
  const encodeNativeInput = useCallback(
    async (nodeId: string, port: string): Promise<string | null> => {
      const g = store.ref.current;
      const evalOut = evaluateDrawGraph(g, {
        rasters: rastersRef.current,
        compositeId: compIdRef.current,
        resolver: resolverRef.current,
      }).outputs;
      const val = evalOut[nodeId]?.[port] as Draw2DValue | undefined;
      if (!val) return null;
      if ((val as { kind?: string }).kind === "raster") {
        const bytes = await encodeRaster(val as RasterValue);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return `data:image/png;base64,${btoa(bin)}`;
      }
      return drawRasterPreview(val) ?? null;
    },
    [store],
  );

  // Run a GenNode: generate via the model, then LAND the image as a native `image` node (pixels injected
  // into the raster side-channel; `src:{kind:"link"}` so it re-hydrates on reopen). Bakes the fileId onto
  // the gen node too (provenance + downstream chaining). Mirrors `insertLinkedFile`.
  const runNode = useCallback(
    async (node: GraphNode) => {
      const modelId = genNodeModelId(node.type);
      if (!modelId || !runGenModel) return;
      const inputs = await resolveGenNodeInputs(
        node,
        store.ref.current,
        genRegistry,
        (id) => readFileById?.(id) ?? Promise.resolve(null),
        encodeNativeInput,
      );
      const res = await runGenModel({
        modelId,
        inputs: inputs as Record<string, string | number | boolean | undefined>,
      });
      if (!res) return;
      const buf = readFileById ? await readFileById(res.file.id).catch(() => null) : null;
      const dec = buf ? await decodeNatural(new Blob([buf])) : null;
      const { w: pw, h: ph } = sizeRef.current;
      let nw = Math.min(pw, 320);
      let nh = Math.min(ph, 240);
      if (dec) {
        const ratio = Math.min((pw * 0.6) / dec.w, (ph * 0.6) / dec.h, 1);
        nw = Math.max(1, Math.round(dec.w * ratio));
        nh = Math.max(1, Math.round(dec.h * ratio));
      }
      const { graph: g0, layerId } = withActiveLayer(store.ref.current);
      const { graph: g1, id } = addShape(
        g0,
        layerId,
        "image",
        {
          x: Math.round((pw - nw) / 2),
          y: Math.round((ph - nh) / 2),
          w: nw,
          h: nh,
          src: { kind: "link", fileId: res.file.id },
        },
        { x: 60, y: 60 },
      );
      if (dec) rastersRef.current[id] = dec.raster;
      fetchedLinks.current.add(`${id}:${res.file.id}`);
      // Bake the output ref onto the gen node in the SAME commit.
      const g2 = setLiterals(g1, node.id, { [GEN_NODE_PROVENANCE_KEY]: genOutputRecord(res.file.id) });
      commit(g2);
      setSelection([id]);
      setRasterTick((n) => n + 1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runGenModel, readFileById, genRegistry, store, encodeNativeInput],
  );
  runNodeRef.current = runNode;

  const convertImageSource = useCallback(
    (to: "embed" | "link") => {
      if (!selectedNode || selectedNode.type !== "image") return;
      const src = literals(selectedNode).src as { kind?: string } | undefined;
      if (to === "link") {
        if (src?.kind !== "link") setLinkPicker(true);
        return;
      }
      // link → embed: the injected pixels become a self-contained asset (saved from rastersRef on save).
      if (src?.kind !== "link") return;
      commit(setLiterals(store.ref.current, selectedNode.id, { src: { kind: "embed" } }));
    },
    [selectedNode, store, commit],
  );

  // Fetch a nested drawing's code from a PackageRef (Drive `fileId` via `readFileById`, or a bundled/URL
  // `assetPath` via fetch) — the common front door for both the merge and the live-link insert paths.
  const refBytes = useCallback(
    async (ref: PackageRef): Promise<Uint8Array | null> => {
      if (ref.path) {
        const buf = await readSibling(ref.path).catch(() => null);
        return buf ? new Uint8Array(buf) : null;
      }
      if (ref.assetPath) {
        return await fetch(ref.assetPath)
          .then((r) => r.arrayBuffer())
          .then((b) => new Uint8Array(b))
          .catch(() => null);
      }
      return null;
    },
    [readFileById],
  );

  // ── INSERT DRAWING (the operation, ../operate.ts insertDrawingOf) ────────────────────────────────────────────────
  // The asset library and the file chooser both end here: the operation's panel opens with the drawing they chose.
  const openInsertDrawing = useCallback((ref: PackageRef) => openOp(drawOperation("insertDrawing"), { drawing: ref.path ?? ref.assetPath ?? "" }), [openOp]);

  // ── THE LIBRARY (docs/regions.md § the library): the files of `library.folders` that a drawing takes. A tile dropped
  // on the canvas, or Enter on it, places the file by its ref: an image as a linked image, a drawing in code through
  // the insert-drawing operation. ──
  const LIBRARY_ACCEPTS = [".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".draw.tsx"];
  const refOf = useCallback((address: string) => (refTo ? refTo(address) : address), [refTo]);
  const placeFromLibrary = useCallback(
    (address: string, at?: Pt) => {
      if (!canEdit) return;
      const ref = refOf(address);
      if (/\.draw\.tsx$/i.test(address)) openInsertDrawing({ path: ref });
      else void placeImageRef(ref, at);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canEdit, refOf, openInsertDrawing, placeImageRef],
  );
  const libraryDrop = useLibraryDrop((address, e) => placeFromLibrary(address, toDoc(e)), canEdit);
  const leftPanels = useMemo(
    () => [
      {
        id: "library",
        label: tPanels("library"),
        content: (
          <ShellLibrary
            mount={mountLibrary}
            accepts={LIBRARY_ACCEPTS}
            onInsert={(address) => placeFromLibrary(address)}
            hide={(address) => refOf(address) === fileName}
            unavailable={tPanels("libraryUnavailable")}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mountLibrary, placeFromLibrary, refOf, fileName, tPanels],
  );

  // ── Save / export ────────────────────────────────────────────────────────────────────────────────
  const save = useCallback(async () => {
    setSaving(true);
    // A drawing in code is written as each edit is made: saving waits for those writes. A new one is named now.
    if (session) {
      await session.settled();
      if (unnamed.current) {
        const given = await saveUntitled(session, { fileName, saveNew: (text) => onSave(text, "text/plain"), nameNew: nameDocument }).catch((e) => {
          toastError(e instanceof Error ? e.message : String(e));
          return null;
        });
        if (!given) return setSaving(false);
        unnamed.current = false;
        named.current = { fileName: given, codeStem: given.replace(CODE_DRAWING, "") || "Drawing" };
      }
      store.markSaved();
      setSaving(false);
      return;
    }
    // An import: the first save writes a drawing in code beside the image, and never over it. It is the first edit
    // of an empty `.draw.tsx`, so what code cannot say (pixels in no file) is refused by name and nothing is written.
    try {
      if (!onExportFile) throw new Error(t("toast.importNeedsHost"));
      const stem = fileName.replace(/\.[^.]+$/, "") || "Drawing";
      const siblings = await listFiles?.("folder").catch(() => []);
      const taken = new Set((siblings ?? []).map((f) => f.name.toLowerCase()));
      let name = `${stem}.draw.tsx`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} ${n}.draw.tsx`;
      const codeStemOf = name.replace(CODE_DRAWING, "");
      const written = writeBackDrawing("", emptyDrawing(codeStemOf), store.ref.current, codeStemOf);
      if (written.kind === "refused") throw new Error(written.reason);
      const created = await onExportFile(written.text, name, "text/plain");
      if (!created) throw new Error(t("toast.saveAsFailed", { name }));
      store.markSaved();
      onOpenPart?.(created.id, "draw");
      onClose();
    } catch (e) {
      toastError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [store, fileName, session, onExportFile, listFiles, onOpenPart, onClose, onSave, nameDocument, t]);

  /**
   * The Export operation's files, each written beside the drawing (downloaded where the drawing has no folder). One
   * artboard is named by the drawing; each of all of them by the drawing and the artboard (Illustrator's Use
   * Artboards). A PDF is one file whose pages are the artboards chosen.
   */
  const exportPages = (p: ExportOptions): { files: string[] } => {
    const g = store.ref.current;
    const all = listPages(g);
    const stem = fileName.replace(/\.[^.]+$/, "").replace(/\.draw$/, "");
    const chosen = p.artboards === "all" ? all.map((page, i) => ({ page, i })) : [{ page: all[p.page - 1], i: p.page - 1 }];
    if (chosen.some((c) => !c.page)) throw new Error(tStatus("artboardN", { n: p.page }));
    const beside = (data: string | Uint8Array, name: string, mime: string) =>
      void onExport(data, name, mime).catch(() =>
        typeof data === "string" ? download(data, name, mime) : download(URL.createObjectURL(new Blob([data as BlobPart], { type: mime })), name),
      );
    if (p.format === "pdf") {
      const name = `${stem}.pdf`;
      beside(renderPagesPdf(g, chosen.map((c) => c.page!.compositeId), rastersRef.current, resolverRef.current, { title: stem }).bytes, name, "application/pdf");
      return { files: [name] };
    }
    const files = chosen.map(({ page, i }) => {
      const name = p.artboards === "all" ? `${stem}-${(page!.name || tStatus("artboardN", { n: i + 1 })).replace(/[\\/:*?"<>|]+/g, "-")}.${p.format}` : `${stem}.${p.format}`;
      if (p.format === "png") {
        const url = pageToPng(g, page!.compositeId, rastersRef.current, p.scale, resolverRef.current);
        beside(Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)), name, "image/png");
      } else if (p.format === "webp") beside(pageToWebp(g, page!.compositeId, rastersRef.current, p.scale, resolverRef.current), name, "image/webp");
      else beside(pageToSvg(g, page!.compositeId, rastersRef.current, resolverRef.current), name, "image/svg+xml");
      return name;
    });
    return { files };
  };
  const exportPagesRef = useRef(exportPages);
  exportPagesRef.current = exportPages;
  const opCtx = useMemo<DrawOperationContext>(
    () => ({
      graph: () => store.ref.current,
      evaluate: (comp) =>
        comp === compIdRef.current
          ? resRef.current
          : evaluateDrawGraph(store.ref.current, { rasters: rastersRef.current, compositeId: comp, resolver: resolverRef.current }),
      geometry: GEOMETRY,
      commit: (g, select) => {
        commit(g);
        if (select) setSelection([...select]);
      },
      selection: () => selection,
      activePage: () => Math.max(0, listPages(store.ref.current).findIndex((p) => p.compositeId === compIdRef.current)),
      exportPages: (p) => exportPagesRef.current(p),
      openDrawing: async (ref) => {
        const name = ref.path ?? ref.assetPath ?? "";
        const bytes = await refBytes(ref);
        if (!bytes) throw new Error(t("toast.couldntOpen", { name }));
        return openDrawingCode(bytes, name, ref.path);
      },
      placed: (layer, rasters) => {
        Object.assign(rastersRef.current, rasters);
        setActiveLayerId(layer);
        setRasterTick((n) => n + 1);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, commit, selection, refBytes, openDrawingCode],
  );
  opCtxRef.current = opCtx;
  // A picked node is the selection now; a node reads as the Layers panel names it.
  const nodeName = (id: string) => {
    const n = store.ref.current.nodes[id];
    if (!n) return id;
    const p = literals(n);
    return (typeof n.label === "string" && n.label) || (typeof p.name === "string" && p.name) || `<${tProps(`kinds.${KIND_KEYS[n.type] ?? "object"}`)}>`;
  };
  const opPick: PickContext = {
    node: {
      value: (multiple) => (multiple ? (selection.length ? [...selection] : undefined) : selection[0]),
      describe: (v) => (Array.isArray(v) ? v.map((id) => nodeName(String(id))).join(", ") : nodeName(String(v))),
    },
    // A drawing is chosen in the folder's file chooser, which opens the panel again with the drawing chosen; the
    // chooser answers nothing to the field it was opened from.
    drawing: {
      value: () => undefined,
      describe: (v) => String(v).split("/").pop() ?? String(v),
      ...(listFiles
        ? {
            choose: async () => {
              setDrawingPicker(true);
              return undefined;
            },
          }
        : {}),
    },
  };
  const tFull = useFullKeys("");
  const declaredCommands = useDeclaredCommands({ operations: DRAW_OPERATIONS, ctx: opCtx, open: openOp });
  const opPanel = activeOp ? (
    <OpPanel
      id={activeOp.op.id}
      button={false}
      open
      onOpenChange={(o) => !o && setActiveOp(null)}
      label={tFull(activeOp.op.label)}
      render={(close) => <OperationPanelBody key={`${activeOp.op.id}:${JSON.stringify(activeOp.values ?? {})}`} op={activeOp.op} ctx={opCtx} pick={opPick} values={activeOp.values} onDone={close} />}
    />
  ) : null;

  // ── The tool strip ────────────────────────────────────────────────────────────────────────────────
  // A drawing (and a diagram) has the vector tools; a schematic sheet its binding tools. A tool of the other set
  // chosen from Ctrl+K moves the editor to that mode, as `?mode=schematic` seeds it.
  // A reader who cannot edit gets the tools that work for them: the hand and the zoom.
  const railTools = useMemo(
    () => (TOOLS_BY_MODE[mode] ?? TOOLS_BY_MODE.vector).filter((td) => canEdit || td.section === "navigate"),
    [mode, canEdit],
  );
  const toolModes = useMemo<ToolMode[]>(() => {
    const mk = (td: (typeof ALL_TOOLS)[number]): ToolMode => ({
      id: td.id,
      label: tTools(`tools.${td.toolKey}`),
      glyph: TOOL_GLYPHS[td.id],
      shortcut: td.shortcut,
      section: td.section,
    });
    return railTools
      .filter((td) => !td.behind)
      .map((td) => {
        const behind = railTools.filter((x) => x.behind === td.id).map(mk);
        return { ...mk(td), ...(behind.length ? { flyout: behind } : {}) };
      });
  }, [railTools, tTools]);
  useEffect(() => {
    if (!canEdit && toolDef(tool).section !== "navigate") setTool("hand");
  }, [canEdit, tool]);
  const toolGroups = useMemo(
    () => ({
      select: tTools("groups.select"),
      shapes: tTools("groups.shapes"),
      draw: tTools("groups.draw"),
      modify: tTools("groups.modify"),
      type: tTools("groups.type"),
      navigate: tTools("groups.navigate"),
      color: tTools("groups.color"),
      schematic: tTools("groups.schematic"),
    }),
    [tTools],
  );
  const selectTool = useCallback(
    (id: string) => {
      const next = id as ToolId;
      if (!(TOOLS_BY_MODE[mode] ?? []).some((td) => td.id === next)) {
        const owner = (Object.keys(TOOLS_BY_MODE) as DrawModeId[]).find((m) => TOOLS_BY_MODE[m].some((td) => td.id === next));
        if (owner) setMode(owner);
      }
      connectorStart.current = null;
      setGesture(null);
      // The lasso taken up from direct selection, with a path's anchors showing, picks anchors (Illustrator's Q).
      setLassoAnchors(next === "lasso" && (tool === "direct" || (tool === "lasso" && lassoAnchors)) && !!directPath);
      if (next !== "direct" && toolDef(next).behaviour !== "anchor" && next !== "lasso") setPicked([]);
      // A path being drawn is finished by leaving its tool, as in Illustrator.
      if (penDraft && next !== tool) finishPath(false);
      // A sketch stays open for Select (to pick its entities) and the hand; any other tool closes it.
      if (next !== "sketch" && next !== "select" && next !== "hand") closeSketch();
      setTool(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, setMode, closeSketch, penDraft, tool, lassoAnchors, directPath],
  );

  // ── Keyboard ─────────────────────────────────────────────────────────────────────────────────────
  // Tool keys and the menu's commands are the command set's (`commands` below); these are the editing keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl && (targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA" || targetEl.tagName === "SELECT" || targetEl.isContentEditable)) return;
      if (!rootRef.current || !ownsKeys(rootRef.current)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " " && !e.repeat) {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      if (penDraft && (e.key === "Enter" || e.key === "Escape")) {
        e.preventDefault();
        finishPath(false);
        return;
      }
      if (sketchNodeId) {
        // With a sketch open, Enter finishes a gesture, Escape cancels it (or closes the sketch), and Delete removes
        // the selected ENTITIES, not the sketch node.
        if (e.key === "Enter") {
          e.preventDefault();
          finishGesture();
          return;
        }
        if (e.key === "Escape") {
          if (gesture) setGesture(null);
          else closeSketch();
          return;
        }
        if ((e.key === "Delete" || e.key === "Backspace") && sketchSel.length) {
          e.preventDefault();
          const ids = sketchSel;
          editOpenSketch((s) => {
            for (const id of ids) deleteEntity(s, id);
          });
          setSketchSel([]);
          return;
        }
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        // Picked anchors go, not their path (Illustrator).
        if (directPath && pickedOnPath().length) deletePickedAnchors();
        else deleteSelected();
        return;
      }
      if (e.key === "Escape" && tool === "rotateView") {
        setViewRotation(0);
        return;
      }
      if (e.key === "Escape") {
        connectorStart.current = null;
        setSelection([]);
        setPicked([]);
        return;
      }
      // Arrows nudge the selection a pixel, ten with Shift.
      const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (nudge && selection.length) {
        e.preventDefault();
        const k = e.shiftKey ? 10 : 1;
        let g = store.ref.current;
        for (const id of selection) g = transformSubtree(g, id, translateAff(nudge[0]! * k, nudge[1]! * k), snapshotParams(g, id));
        commit(g, `nudge-${selection.join(",")}`);
        return;
      }
      if (e.key === "[" || e.key === "]") {
        const dir = e.key === "]" ? 1 : -1;
        if (tool === "eraser") setEraserSize((v) => Math.min(400, sizeStep(v, dir)));
        else if (tool === "paintbrush") setBrushSize((v) => Math.min(400, sizeStep(v, dir)));
        else setStrokeWidth((v) => Math.min(200, Math.max(0.5, sizeStep(v, dir))));
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") setSpaceHeld(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
    // The handlers read the open sketch, the pen's path and the selection, so the listener is re-bound with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, deleteSelected, sketchNodeId, gesture, sketchSel, closeSketch, penDraft, selection, tool, directPath, picked]);

  const requestClose = async () => {
    if (
      store.dirty &&
      !(await confirmSheet({
        title: t("dialog.discardTitle"),
        body: t("dialog.discardBody"),
        confirmLabel: t("dialog.discardConfirm"),
        danger: true,
      }))
    )
      return;
    onClose();
  };

  // ── The context bar (the kit's SelectionPalette, under the selection) ─────────────────────────────
  // It anchors to the selection box's own element, so zoom, pan and a rotated view are already in its rect.
  const selFrameRef = useRef<HTMLDivElement | null>(null);
  const [paletteAnchor, setPaletteAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const recomputePaletteAnchor = useCallback(() => {
    const el = selFrameRef.current;
    if (!el) return setPaletteAnchor(null);
    const r = el.getBoundingClientRect();
    setPaletteAnchor({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, []);
  useLayoutEffect(() => {
    recomputePaletteAnchor();
  }, [selBox, zoom, pan.x, pan.y, viewRotation, tool, recomputePaletteAnchor]);
  useEffect(() => {
    if (!selection.length) return;
    window.addEventListener("scroll", recomputePaletteAnchor, true);
    window.addEventListener("resize", recomputePaletteAnchor);
    return () => {
      window.removeEventListener("scroll", recomputePaletteAnchor, true);
      window.removeEventListener("resize", recomputePaletteAnchor);
    };
  }, [selection, recomputePaletteAnchor]);

  const anchorPicks = directPath ? picked.filter((p) => directPath.anchors.some((a) => samePick(a, p))) : [];
  const drawSelection: DrawSelection | null = useMemo(() => {
    if (!selectedNodes.length || mode === "schematic") return null;
    if (directPath && anchorPicks.length) {
      const subs = directPath.subpaths;
      const isEnd = (p: AnchorPick) => !subs[p.sub]!.closed && (p.index === 0 || p.index === subs[p.sub]!.segs.length);
      return {
        kind: "anchors",
        count: anchorPicks.length,
        smooth: anchorPicks.every((p) => isSmooth(subs, p.sub, p.index)),
        cut: anchorPicks.length === 1 && !isEnd(anchorPicks[0]!),
        join: (anchorPicks.length === 2 && anchorPicks.every(isEnd)) || (anchorPicks.length <= 1 && canJoin),
      };
    }
    const g = store.ref.current;
    const parents = new Set(selectedNodes.map((n) => parentOf(g, n.id)));
    const fills = selectedNodes.map((n) => paintOf(literals(n).fill));
    const first = fills[0];
    return {
      kind: "shape",
      count: selectedNodes.length,
      path: selectedNodes.length === 1 && selectedNodes[0]!.type === "path",
      shapes: selectedNodes.every((n) => ["rect", "ellipse", "polygon", "path", "group", "compound"].includes(n.type)),
      group: selectedNodes.length === 1 && selectedNodes[0]!.type === "group",
      compound: selectedNodes.length === 1 && selectedNodes[0]!.type === "compound",
      fillable: selectedNodes.every((n) => PAINT_PARAM_TYPES.has(n.type)),
      fill: first?.kind === "solid" && fills.every((f) => f.kind === "solid" && f.color === first.color) ? first.color : undefined,
      locked: selectedNodes.every((n) => literals(n).locked === true),
      clip: selectedNodes.length >= 2 && parents.size === 1,
      clipGroup: selectedNodes.length === 1 && selectedNodes[0]!.type === "clip",
      join: canJoin,
    };
    // The picks are read from the path shown with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNodes, mode, directPath, picked, canJoin]);

  /** The selection as objects (not anchors), for what applies to whole shapes. */
  const shapeSel = drawSelection?.kind === "shape" ? drawSelection : null;
  const selectionPaletteSource = useMemo(
    () =>
      createDrawSelectionPalette({
        labels: {
          offsetPath: tActions("offsetPath"),
          simplify: tActions("simplify"),
          duplicate: tActions("duplicate"),
          fill: tActions("fill"),
          lock: tActions("lock"),
          unlock: tActions("unlock"),
          group: tActions("group"),
          ungroup: tActions("ungroup"),
          arrange: tActions("arrange"),
          toFront: tActions("toFront"),
          forward: tActions("forward"),
          backward: tActions("backward"),
          toBack: tActions("toBack"),
          align: tActions("align"),
          alignLeft: tProps("alignEdge.left"),
          alignCenterH: tProps("alignEdge.centerH"),
          alignRight: tProps("alignEdge.right"),
          alignTop: tProps("alignEdge.top"),
          alignMiddleV: tProps("alignEdge.middleV"),
          alignBottom: tProps("alignEdge.bottom"),
          unite: tProps("pathfinder.unite"),
          minusFront: tProps("pathfinder.minusFront"),
          intersect: tProps("pathfinder.intersect"),
          exclude: tProps("pathfinder.exclude"),
          delete: tActions("delete"),
          makeClip: tActions("makeClip"),
          releaseClip: tActions("releaseClip"),
          expand: tProps("pathfinder.expand"),
          join: tActions("join"),
          average: tActions("average"),
          toCorner: tActions("toCorner"),
          toSmooth: tActions("toSmooth"),
          cutAtAnchor: tActions("cutAtAnchor"),
          deleteAnchor: tActions("deleteAnchor"),
        },
        glyphs: {
          offsetPath: <KitIcon.OffsetPath size={14} />,
          simplify: TOOL_GLYPHS.curvature,
          unite: PATHFINDER_GLYPHS.unite,
          minusFront: PATHFINDER_GLYPHS.minusFront,
          expand: PATHFINDER_GLYPHS.expand,
          lock: <KitIcon.Lock size={14} />,
          convert: TOOL_GLYPHS.anchorPoint,
          cut: TOOL_GLYPHS.scissors,
          average: AVERAGE_GLYPH,
          fill: (hex) => (
            <span
              aria-hidden
              className="border-line-strong block h-4 w-4 rounded-[2px] border"
              style={{ background: hex ?? "repeating-linear-gradient(45deg, var(--panel-3) 0 3px, var(--panel) 3px 6px)" }}
            />
          ),
        },
        onOffsetPath: () => offsetSelected(),
        onSimplify: simplifySelected,
        onDuplicate: duplicateSelected,
        onFill: () => pickColor(shapeSel?.fill ?? fill ?? "#000000", (hex) => setPaint("fill", hex)),
        onLock: lockSelected,
        onGroup: groupSelected,
        onUngroup: ungroupSelected,
        onZ: zSelected,
        onAlign: alignSelected,
        onPathfinder: pathfinderSelected,
        onDelete: deleteSelected,
        onMakeClip: makeClipSelected,
        onReleaseClip: releaseClipSelected,
        onExpand: expandSelected,
        onJoin: joinSelected,
        onAverage: () => averagePicked(),
        onConvertAnchors: convertPicked,
        onCutAtAnchor: cutAtPicked,
        onDeleteAnchors: deletePickedAnchors,
      }),
    // The handlers close over the selection; the source is rebuilt with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tActions, tProps, drawSelection, selection, graph, fill, picked],
  );
  const selectionPaletteActions = useMemo(
    () => resolveSelectionPalette(selectionPaletteSource, drawSelection),
    [selectionPaletteSource, drawSelection],
  );
  const selectionPaletteKind = drawSelection?.kind;
  useEffect(() => {
    if (selectionPaletteKind) track("selection_made", { editorId: "draw", kind: selectionPaletteKind });
  }, [selectionPaletteKind]);

  const connEndpts = useMemo(() => {
    if (selection.length !== 1) return null;
    const node = graph.nodes[selection[0]!];
    if (!node || node.type !== "connector") return null;
    const ep = connectorEndpoints(res, node.id);
    return ep ? { id: node.id, ...ep } : null;
  }, [selection, graph, res]);

  const linkBadges = useMemo(() => {
    const out: { id: string; box: Bounds }[] = [];
    for (const id of pageContentNodeIds(graph, compId)) {
      const n = graph.nodes[id];
      if (!n || n.type !== "image" || (literals(n).src as { kind?: string })?.kind !== "link")
        continue;
      const box = nodeBoundsOf(res, graph, id);
      if (box) out.push({ id, box });
    }
    return out;
  }, [graph, compId, res]);

  const editingText = useMemo(() => {
    if (!textEdit) return null;
    const n = graph.nodes[textEdit.id];
    return n && n.type === "text" ? n : null;
  }, [textEdit, graph]);
  useEffect(() => {
    if (textEdit && !editingText) setTextEdit(null);
  }, [textEdit, editingText]);
  useEffect(() => {
    if (!textEdit) return;
    const ta = textAreaRef.current;
    if (!ta) return;
    ta.focus();
    const len = ta.value.length;
    try {
      ta.setSelectionRange(len, len);
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textEdit?.id]);

  // ── UI ──────────────────────────────────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement | null>(null);

  const page = pages.find((p) => p.compositeId === compId);
  const pageIndex = Math.max(0, pages.findIndex((p) => p.compositeId === compId));
  // A drawing with one page holds no page list, so its artboard is named by the drawing, else numbered.
  const pageName =
    (drawMeta(graph).pages?.length ? page?.name : undefined) ||
    (typeof graph.meta?.name === "string" && graph.meta.name) ||
    tStatus("artboardN", { n: pageIndex + 1 });
  // THE OPTIONS BAR: the active tool's settings, one row over the canvas. The stroke weight belongs to every
  // drawing tool; with a selection it shows and sets the selection's.
  const selectionWeight = selectedNodes.find((n) => typeof literals(n).strokeWidth === "number");
  const weight = selectionWeight ? (literals(selectionWeight).strokeWidth as number) : strokeWidth;
  const setWeight = (v: number, coalesce: boolean) => {
    const w = Math.max(0, Math.round(v * 10) / 10);
    setStrokeWidth(Math.max(0.5, w));
    if (selectedNodes.some((n) => ["rect", "ellipse", "polygon", "path"].includes(n.type))) patchSelected({ strokeWidth: w }, coalesce);
  };
  const drawingTool = ["select", "direct", "lasso", "rect", "ellipse", "polygon", "star", "line", "pen", "curvature", "pencil", "rotate"].includes(tool);
  // A tool declared with options (../operations.ts) draws them with ToolOptionsBar; what follows them inspects the
  // document (the artboard's name and size, the weight of the selection) and is the editor's own.
  const declaredTool: { tool: Tool<any>; value: object; set: (option: string, value: unknown) => void } | null =
    tool === "polygon" ? { tool: POLYGON_TOOL, value: polygonOptions, set: setPolygonOption as (o: string, v: unknown) => void }
    : tool === "star" ? { tool: STAR_TOOL, value: starOptions, set: setStarOption as (o: string, v: unknown) => void }
    : tool === "paintbrush" ? { tool: PAINTBRUSH_TOOL, value: brushOptions, set: setBrushOption as (o: string, v: unknown) => void }
    : tool === "eraser" ? { tool: ERASER_TOOL, value: eraserOptions, set: setEraserOption as (o: string, v: unknown) => void }
    : tool === "netlabel" ? { tool: NETLABEL_TOOL, value: netLabelOptions, set: setNetLabelOption as (o: string, v: unknown) => void }
    : tool === "sketch"
      ? {
          tool: SKETCH_TOOL,
          value: sketchOptions,
          set: (o: string, v: unknown) => {
            setSketchOption(o as "shape", v);
            setGesture(null);
          },
        }
      : null;
  const toolExtras = (
    <>
      {tool === "artboard" && (
        <>
          <OptionField label={tOptions("name")}>
            <input
              type="text"
              key={compId}
              defaultValue={pageName}
              aria-label={tOptions("name")}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                e.stopPropagation();
              }}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v && v !== pageName) commit(renamePage(store.ref.current, compId, v));
              }}
              className="border-line focus:border-accent text-text h-6 w-32 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
            />
          </OptionField>
          <OptionField label={tProps("fields.w")}>
            <NumberField value={size.w} min={1} unit="px" width={64} aria-label={tProps("fields.w")} onChange={(w) => commit(resizePage(store.ref.current, compId, Math.max(1, Math.round(w)), size.h), "artboard-w")} />
          </OptionField>
          <OptionField label={tProps("fields.h")}>
            <NumberField value={size.h} min={1} unit="px" width={64} aria-label={tProps("fields.h")} onChange={(h) => commit(resizePage(store.ref.current, compId, size.w, Math.max(1, Math.round(h))), "artboard-h")} />
          </OptionField>
          <OptionsSeparator />
          <button type="button" onClick={onAddPage} className="border-line hover:bg-panel-3 h-6 rounded-full border px-3 text-[11.5px]" data-new-artboard="">
            {tOptions("newArtboard")}
          </button>
          {pages.length > 1 && (
            <button type="button" onClick={() => page && onDeletePage(page.id)} className="text-text-soft hover:bg-panel-3 h-6 rounded-full px-2 text-[11.5px]">
              {tOptions("deleteArtboard")}
            </button>
          )}
        </>
      )}
      {sketchNodeId && (
        <button type="button" onClick={closeSketch} className="border-line hover:bg-panel-3 h-6 rounded-full border px-3 text-[11.5px]">
          {tSketch("done")}
        </button>
      )}
      {drawingTool && declaredTool && <OptionsSeparator />}
      {drawingTool && (
        <OptionField label={tOptions("weight")}>
          <NumberField value={weight} min={0} max={200} step={0.5} precision={1} unit="px" onChange={(v) => setWeight(v, true)} onCommit={(v) => setWeight(v, true)} width={60} aria-label={tOptions("weight")} />
        </OptionField>
      )}
    </>
  );
  const toolbar = !canEdit ? null : declaredTool ? (
    <ToolOptionsBar tool={declaredTool.tool} value={declaredTool.value} onChange={declaredTool.set}>
      {toolExtras}
    </ToolOptionsBar>
  ) : (
    <OptionsBar label={tTools(`tools.${toolDef(tool).toolKey}`)}>{toolExtras}</OptionsBar>
  );

  // THE COMMANDS: every tool and action, once — Ctrl+K finds them, their keys run them, the shell's palette lists them.
  const commandList = useMemo<StudioCommand[]>(() => {
    const groupOf = (section: string) => tTools(`groups.${section}`);
    const tools: StudioCommand[] = ALL_TOOLS.map((td) => ({
      id: `tool.${td.id}`,
      label: tTools(`tools.${td.toolKey}`),
      group: groupOf(td.section),
      // A key belongs to the tools on the strip now; the other mode's tools are reached by name.
      ...(td.shortcut && railTools.includes(td) ? { shortcut: td.shortcut } : {}),
      icon: TOOL_GLYPHS[td.id],
      enabled: canEdit || td.section === "navigate",
      run: () => selectTool(td.id),
    }));
    const object = tCommands("groups.object"), view = tCommands("groups.view"), file = tCommands("groups.file");
    const sel = selection.length > 0, two = selection.length > 1, editable = canEdit;
    const act = (id: string, label: string, group: string, run: () => void, enabled = true, shortcut?: string): StudioCommand => ({
      id,
      label,
      group,
      run,
      enabled: editable && enabled,
      ...(shortcut ? { shortcut } : {}),
    });
    return [
      ...tools,
      act("select.all", tCommands("selectAll"), object, () => setSelection(pickable()), true, "Mod+A"),
      act("object.group", tActions("group"), object, groupSelected, two, "Mod+G"),
      act("object.ungroup", tActions("ungroup"), object, ungroupSelected, selectedNode?.type === "group", "Mod+Shift+G"),
      act("object.duplicate", tActions("duplicate"), object, duplicateSelected, sel),
      act("object.lock", tActions("lock"), object, lockSelected, sel, "Mod+2"),
      act("object.front", tActions("toFront"), object, () => zSelected("front"), sel),
      act("object.forward", tActions("forward"), object, () => zSelected("up"), sel, "Mod+]"),
      act("object.backward", tActions("backward"), object, () => zSelected("down"), sel, "Mod+["),
      act("object.back", tActions("toBack"), object, () => zSelected("back"), sel),
      act("path.convert", tActions("convertToPath"), object, convertSelectedToPath, selectedNodes.some((n) => ["rect", "ellipse", "polygon"].includes(n.type))),
      ...(["unite", "minusFront", "intersect", "exclude"] as const).map((op) =>
        act(`pathfinder.${op}`, tProps(`pathfinder.${op}`), tProps("sections.pathfinder"), () => pathfinderSelected(op), (two && !!shapeSel?.shapes) || !!shapeSel?.compound),
      ),
      act("pathfinder.expand", tProps("pathfinder.expand"), tProps("sections.pathfinder"), expandSelected, selectedNodes.some((n) => n.type === "compound")),
      ...(["left", "centerH", "right", "top", "middleV", "bottom"] as const).map((e) =>
        act(`align.${e}`, tProps(`alignEdge.${e}`), tProps("sections.align"), () => alignSelected(e), sel),
      ),
      act("object.makeClip", tActions("makeClip"), object, makeClipSelected, !!shapeSel?.clip, "Mod+7"),
      act("object.releaseClip", tActions("releaseClip"), object, releaseClipSelected, !!shapeSel?.clipGroup, "Mod+Alt+7"),
      act("path.join", tActions("join"), object, joinSelected, canJoin, "Mod+J"),
      act("path.average", tActions("average"), object, () => averagePicked(), anchorPicks.length > 1, "Mod+Alt+J"),
      act("path.averageH", tActions("averageHorizontal"), object, () => averagePicked("horizontal"), anchorPicks.length > 1),
      act("path.averageV", tActions("averageVertical"), object, () => averagePicked("vertical"), anchorPicks.length > 1),
      act("path.convertAnchors", drawSelection?.kind === "anchors" && drawSelection.smooth ? tActions("toCorner") : tActions("toSmooth"), object, convertPicked, anchorPicks.length > 0),
      act("path.cutAtAnchor", tActions("cutAtAnchor"), object, cutAtPicked, drawSelection?.kind === "anchors" && drawSelection.cut),
      act("artboard.new", tOptions("newArtboard"), view, onAddPage),
      act("paint.swap", tCommands("swapFillStroke"), tTools("groups.color"), () => (setFill(stroke), setStroke(fill))),
      act("paint.default", tCommands("defaultFillStroke"), tTools("groups.color"), () => (setFill("#ffffff"), setStroke("#000000"))),
      { id: "view.zoomIn", label: tCommands("zoomIn"), group: view, shortcut: "Mod+=", run: () => setZoom((z) => clampZoom(z * 1.25)) },
      { id: "view.zoomOut", label: tCommands("zoomOut"), group: view, shortcut: "Mod+-", run: () => setZoom((z) => clampZoom(z / 1.25)) },
      { id: "view.fit", label: tCommands("fitArtboard"), group: view, shortcut: "Mod+0", run: fitToWindow },
      { id: "view.actual", label: tCommands("actualSize"), group: view, shortcut: "Mod+1", run: () => (setZoom(1), setPan({ x: 0, y: 0 })) },
      { id: "view.rotateReset", label: tCommands("resetRotation"), group: view, enabled: viewRotation !== 0, run: () => setViewRotation(0) },
      { id: "view.snapToGrid", label: tCommands("snapToGrid"), group: view, shortcut: 'Mod+Shift+"', run: () => setSnapToGrid((on) => !on) },
      ...(canEdit && listFiles
        ? [
            { id: "file.insertLinked", label: t("menu.insertLinkedFile"), group: file, run: () => setLinkPicker(true) },
          ]
        : []),
      // The operations' entries open their panels; an operation that writes needs a person who can edit.
      ...declaredCommands.map((c) => (DRAW_OPERATIONS.find((o) => `operation.${o.id}` === c.id)?.readOnly ? c : { ...c, enabled: canEdit && c.enabled !== false })),
    ];
    // Rebuilt with what the commands read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tTools, tCommands, tActions, tProps, tOptions, railTools, canEdit, selection, selectedNodes, drawSelection, fill, stroke, viewRotation, listFiles, selectTool, canJoin, picked, pages, declaredCommands]);
  const commands = useCommands(commandList, { scope: rootRef });

  const menu: DropMenuItem[] = [];
  if (canEdit && listFiles)
    menu.push({ label: t("menu.insertLinkedFile"), icon: <Icons.Share />, onSelect: () => setLinkPicker(true) });
  if (canEdit && listFiles)
    menu.push({ label: tFull(drawOperation("insertDrawing")!.label), icon: <Icons.Layers />, onSelect: () => openOp(drawOperation("insertDrawing")) });
  menu.push({ label: tFull(drawOperation("export")!.label), icon: <Icons.FileText />, onSelect: () => openOp(drawOperation("export")) });

  // A selected link, in Properties: the file it names, and the parameters that drawing declares with the values this
  // link gives them (a value is the link's `inputs` attribute in the code).
  const linkPanel = (() => {
    if (!selectedNode || selection.length !== 1 || !isLink(selectedNode)) return null;
    const { ref, inputs } = linkOf(selectedNode);
    const linked = linksRef.current.loaded[selectedNode.id];
    const params = Object.entries(linked?.params ?? {})
      .map(([name, p]) => ({ name, value: inputs[name] ?? p.default, ...(p.unit ? { unit: p.unit } : {}), ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.step !== undefined ? { step: p.step } : {}) }))
      .filter((p): p is typeof p & { value: number } => typeof p.value === "number" && Number.isFinite(p.value));
    const id = selectedNode.id;
    return (
      <LinkSection
        src={linkSrc(ref)}
        missing={!linked && id in linksRef.current.missing}
        params={params}
        canEdit={canEdit}
        onParam={(name, value) => commit(setLiterals(store.ref.current, id, { inputs: { ...linkOf(store.ref.current.nodes[id]!).inputs, [name]: value } }), `link-${id}-${name}`)}
        onReadAgain={readLinksAgain}
      />
    );
  })();

  // A sketch node gets the sketch panel; everything else Properties.
  const panelSketchId = sketchNodeId ?? (selectedNode?.type === SKETCH_NODE_TYPE ? selectedNode.id : null);
  const panelSketchNode = panelSketchId ? (graph.nodes[panelSketchId] ?? null) : null;
  const quickActions: QuickAction[] = [];
  if (canEdit && selectedNodes.length) {
    if (shapeSel?.shapes && selectedNodes.length === 1) quickActions.push({ id: "offset-path", label: tActions("offsetPath"), icon: <KitIcon.OffsetPath />, run: () => offsetSelected() });
    if (shapeSel?.path) quickActions.push({ id: "simplify", label: tActions("simplify"), icon: TOOL_GLYPHS.curvature, run: simplifySelected });
    if (selectedNodes.some((n) => ["rect", "ellipse", "polygon"].includes(n.type)))
      quickActions.push({ id: "convert-to-path", label: tActions("convertToPath"), icon: <KitIcon.ToPath />, run: convertSelectedToPath });
    if (selectedNodes.length > 1) quickActions.push({ id: "group", label: tActions("group"), icon: <KitIcon.Group />, run: groupSelected });
    if (selectedNode?.type === "group" && !listLayers(graph, compId).some((l) => l.id === selectedNode.id))
      quickActions.push({ id: "ungroup", label: tActions("ungroup"), icon: <KitIcon.Ungroup />, run: ungroupSelected });
    quickActions.push({ id: "duplicate", label: tActions("duplicate"), icon: <KitIcon.Duplicate />, run: duplicateSelected });
    quickActions.push({ id: "front", label: tActions("toFront"), icon: <KitIcon.BringToFront />, run: () => zSelected("front") });
    if (listFiles && selectedNodes.every((n) => ["rect", "ellipse", "polygon", "path"].includes(n.type)))
      quickActions.push({ id: "pattern", label: tActions("patternFill"), icon: <KitIcon.Pattern />, run: () => selectedNode && setPatternTarget(selectedNode.id) });
    if (selectedNode?.type === "image" && readFileById) {
      const linked = (literals(selectedNode).src as { kind?: string } | undefined)?.kind === "link";
      quickActions.push({ id: "image-source", label: linked ? tActions("embedImage") : tActions("linkImage"), icon: linked ? <KitIcon.Embed /> : <KitIcon.Link />, run: () => convertImageSource(linked ? "embed" : "link") });
    }
  }
  const layerSelected = selectedNode && listLayers(graph, compId).some((l) => l.id === selectedNode.id) ? selectedNode : null;
  const right = !canEdit ? undefined : rightTab === "layers" ? (
    <LayersPanel
      graph={graph}
      res={res}
      compId={compId}
      selected={selection}
      onSelect={onSelectInLayers}
      onVisibleChange={onVisibleChange}
      onLockedChange={onLockedChange}
      onMove={onMoveInLayers}
      onRename={onRenameInLayers}
      onAddLayer={onAddLayer}
      onDelete={onDeleteInLayers}
    />
  ) : rightTab === "artboards" && pages.length > 1 ? (
    <PagesPanel
      graph={graph}
      pages={pages}
      rasters={rastersRef.current}
      resolver={resolverRef.current}
      activeCompositeId={compId}
      tick={rasterTick + instTick}
      onSelect={(cid) => {
        setActiveCompositeId(cid);
        setActiveLayerId(listLayers(graph, cid).at(0)?.id ?? "");
      }}
      onAdd={onAddPage}
      onDuplicate={onDuplicatePage}
      onDelete={onDeletePage}
      onMove={onMovePage}
    />
  ) : panelSketchNode ? (
    <SketchPanel
      params={literals(panelSketchNode)}
      sketch={
        openSketch && panelSketchId === sketchNodeId ? openSketch : sketchOrEmpty(panelSketchNode)
      }
      editing={panelSketchId === sketchNodeId}
      subTool={tool === "sketch" ? sketchTool : null}
      selection={sketchSel}
      solver={solver}
      solve={sketchVerdict}
      selectionFree={selectionFree}
      onEdit={() => openSketchNode(panelSketchNode.id)}
      onDone={closeSketch}
      onPatchParams={(patch) =>
        commit(
          setLiterals(store.ref.current, panelSketchNode.id, patch),
          `sketch-params-${panelSketchNode.id}`,
        )
      }
      onApply={(p) =>
        editOpenSketch((s) => {
          const id = newSketchId("c");
          s.constraints[id] = {
            id,
            kind: p.kind,
            entities: p.entities,
            ...(p.value !== undefined ? { value: p.value } : {}),
          };
          s.constraintOrder.push(id);
        })
      }
      onSetValue={(id, v) =>
        editOpenSketch((s) => {
          const c = s.constraints[id];
          if (c) c.value = v;
        })
      }
      onToggleReference={(id) =>
        editOpenSketch((s) => {
          const c = s.constraints[id];
          if (!c) return;
          if (c.reference) delete c.reference;
          else c.reference = true;
        })
      }
      onRemove={(ids) => {
        editOpenSketch((s) => {
          for (const id of ids) deleteEntity(s, id);
        });
        setSketchSel((sel) => sel.filter((x) => !ids.includes(x)));
      }}
      onToggleConstruction={(ids) => editOpenSketch((s) => toggleConstruction(s, ids))}
      onToggleFixed={(ids) =>
        editOpenSketch((s) => {
          const all = ids.every((id) => s.points[id]?.fixed);
          for (const id of ids) {
            const p = s.points[id];
            if (p) p.fixed = !all;
          }
        })
      }
      onSelect={setSketchSel}
    />
  ) : layerSelected ? (
    <LayerProperties
      layer={layerSelected}
      onPatch={(patch, coalesce) => commit(patchLayer(store.ref.current, layerSelected.id, patch), coalesce ? `layer-${layerSelected.id}` : undefined)}
    />
  ) : (
    <PropertiesPanel
      nodes={selectedNodes}
      bounds={selBox}
      doc={{ w: size.w, h: size.h, background: (pageBackground(graph, compId) as string | undefined) ?? null }}
      onDoc={(patch) => {
        let g = store.ref.current;
        if (patch.w !== undefined || patch.h !== undefined) g = resizePage(g, compId, patch.w ?? size.w, patch.h ?? size.h);
        if ("background" in patch) g = setLiterals(g, compId, { background: patch.background ?? undefined });
        commit(g, "doc");
      }}
      selectionExtra={linkPanel}
      onPatch={(p) => patchSelected(p, true)}
      onCommitPatch={(p) => patchSelected(p, false)}
      onBox={boxSelected}
      onRotate={rotateSelectedTo}
      onAlign={alignSelected}
      onDistribute={distributeSelected}
      onAlignTo={() => openOp(drawOperation("align"))}
      onPathfinder={pathfinderSelected}
      onExpand={expandSelected}
      quickActions={quickActions}
    />
  );
  const rightTabs = canEdit
    ? [
        { id: "properties", label: tPanels("properties"), icon: "sliders" },
        { id: "layers", label: tPanels("layers"), icon: "layers" },
        ...(pages.length > 1 ? [{ id: "artboards", label: tPanels("artboards"), icon: "grid" }] : []),
      ]
    : undefined;

  // THE STATUS BAR: zoom, the view's rotation, the artboard navigator, the tool and what the pointer does now.
  const hintKey = directPath && tool === "direct" ? "directOnPath" : tool === "lasso" && lassoAnchors ? "lassoAnchors" : penDraft ? `${tool}Drawing` : tool;
  const hints = useMemo(() => hintsOf(tHints(`tools.${hintKey}`)), [tHints, hintKey]);
  const status = (
    <StatusBar
      zoom={{ value: zoom, onChange: (z) => setZoom(clampZoom(z)), onFit: fitToWindow, presets: [0.25, 0.5, 1, 2, 4, 8] }}
      navigator={{
        index: pageIndex + 1,
        count: pages.length,
        label: tStatus("artboard"),
        onChange: (i) => {
          const p = pages[i - 1];
          if (!p) return;
          setActiveCompositeId(p.compositeId);
          setActiveLayerId(listLayers(graph, p.compositeId).at(0)?.id ?? "");
        },
      }}
      hints={hints}
      facts={[`${size.w} × ${size.h} px`]}
    >
      <SelectField
        label={tStatus("viewRotation")}
        value={String(viewRotation)}
        options={[...new Set([-90, -45, 0, 45, 90, 180, viewRotation])].sort((a, b) => a - b).map((d) => ({ value: String(d), label: `${d}°` }))}
        onChange={(v) => setViewRotation(Number(v))}
        className="h-5 w-[64px] font-mono"
      />
      <button
        type="button"
        aria-pressed={snapToGrid}
        aria-label={tCommands("snapToGrid")}
        title={`${tCommands("snapToGrid")} (Ctrl+Shift+")`}
        data-snap-to-grid=""
        onClick={() => setSnapToGrid((on) => !on)}
        className={cn("grid h-5 w-5 shrink-0 place-items-center rounded", snapToGrid ? "bg-accent/20 text-accent" : "text-text-soft hover:text-text")}
      >
        <svg viewBox="0 0 24 24" width={13} height={13} fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
          <path d="M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" />
        </svg>
      </button>
      <span className="text-text-soft shrink-0" data-tool-name="">
        {tTools(`tools.${toolDef(tool).toolKey}`)}
      </span>
    </StatusBar>
  );

  const handles: { x: -1 | 0 | 1; y: -1 | 0 | 1; cursor: string }[] = [
    { x: -1, y: -1, cursor: "nwse-resize" },
    { x: 0, y: -1, cursor: "ns-resize" },
    { x: 1, y: -1, cursor: "nesw-resize" },
    { x: 1, y: 0, cursor: "ew-resize" },
    { x: 1, y: 1, cursor: "nwse-resize" },
    { x: 0, y: 1, cursor: "ns-resize" },
    { x: -1, y: 1, cursor: "nesw-resize" },
    { x: -1, y: 0, cursor: "ew-resize" },
  ];
  const showBox = canEdit && !!selBox && !sketchNodeId && !textEdit && !["pen", "curvature", "lasso", "eraser", "hand", "zoom", "eyedropper", "paintbrush", "rotateView", "artboard", "addAnchor", "deleteAnchor", "anchorPoint", "scissors"].includes(tool);
  const px = 1 / zoom;
  const cursor =
    tool === "hand" || tool === "rotateView" || spaceHeld
      ? "cursor-grab"
      : tool === "zoom"
        ? "cursor-zoom-in"
        : tool === "eyedropper"
          ? "cursor-copy"
          : tool === "select" || tool === "direct" || tool === "lasso"
            ? "cursor-default"
            : tool === "text"
              ? "cursor-text"
              : "cursor-crosshair";

  return (
    <div ref={rootRef} className="relative h-full w-full" data-op-root="">
      {opPanel}
      <FocusFrame
        fileName={fileName}
        kind="Draw"
        leftPanels={leftPanels}
        right={right}
        rightTabs={rightTabs}
        rightActiveTab={rightTab}
        onRightTabChange={(id) => setRightTab(id as typeof rightTab)}
        onExit={requestClose}
        onRename={canEdit ? onRename : undefined}
        onSave={canEdit ? () => void save() : undefined}
        saveState={saving ? "saving" : store.dirty ? "idle" : "saved"}
        canSave={canEdit}
        modes={toolModes}
        activeMode={tool}
        onModeChange={selectTool}
        modeGroups={toolGroups}
        modeFoot={
          canEdit ? (
            <FillStrokeSwatches
              fill={shapeSel?.fillable ? (shapeSel.fill ?? (selectedNode ? paintOf(literals(selectedNode).fill).kind === "none" ? null : fill : fill)) : fill}
              stroke={selectedNode && typeof literals(selectedNode).strokeColor === "string" ? (literals(selectedNode).strokeColor as string) : selectedNode && FILL_PARAM_TYPES.has(selectedNode.type) ? null : stroke}
              active={paintTarget}
              onActiveChange={setPaintTarget}
              onFill={(hex) => setPaint("fill", hex)}
              onStroke={(hex) => setPaint("stroke", hex)}
              onSwap={() => {
                const f = fill, s2 = stroke;
                setFill(s2);
                setStroke(f);
                if (selection.length) {
                  let g = store.ref.current;
                  for (const n of selectedNodes) {
                    if (!["rect", "ellipse", "polygon", "path"].includes(n.type)) continue;
                    const p = literals(n);
                    const nf = typeof p.strokeColor === "string" && p.strokeColor ? p.strokeColor : "none";
                    const ns = paintOf(p.fill);
                    g = setLiterals(g, n.id, ns.kind === "solid" ? { fill: nf, strokeColor: ns.color, strokeWidth: (p.strokeWidth as number) || strokeWidth } : { fill: nf, strokeColor: undefined, strokeWidth: undefined });
                  }
                  commit(g);
                }
              }}
              onReset={() => {
                setPaint("fill", "#ffffff");
                setPaint("stroke", "#000000");
              }}
            />
          ) : undefined
        }
        onUndo={canEdit ? () => store.undo() : undefined}
        onRedo={canEdit ? () => store.redo() : undefined}
        canUndo={canEdit && store.canUndo}
        canRedo={canEdit && store.canRedo}
        toolbar={toolbar}
        status={status}
        menu={menu}
      >
        <div className="flex h-full min-h-0 w-full flex-col">
          <ImportNotice capability={capability} importedFrom={importedFrom ?? undefined} native=".draw.tsx" />
          {codeFile && (
            <CodeSourceBanners
              file={fileName}
              problem={codeProblem}
              blocked={codeBlocked}
              {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
              onDismissProblem={() => setCodeProblem(null)}
              onDismissBlocked={() => setCodeBlocked(null)}
            />
          )}
          <div ref={scrollerRef} className="cagi-scroll bg-panel-2/40 min-h-0 flex-1 overflow-auto" data-draw-canvas="" onDragOver={libraryDrop.onDragOver} onDrop={libraryDrop.onDrop}>
            <div className="grid min-h-full w-max min-w-full place-items-center p-10">
              {page && (
                <div
                  ref={wrapRef}
                  className="relative"
                  style={{
                    width: size.w * zoom,
                    height: size.h * zoom,
                    transform: `translate(${pan.x}px, ${pan.y}px)${viewRotation ? ` rotate(${viewRotation}deg)` : ""}`,
                  }}
                >
                  {/* The artboard's name over its top-left corner, as Illustrator labels artboards. */}
                  <div className="text-text-soft pointer-events-none absolute bottom-full left-0 mb-1 max-w-full truncate text-[11px]" data-artboard-name="">
                    {pageName}
                  </div>
                  <canvas
                    ref={viewRef}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerLeave={() => {
                      setPenCursor(null);
                      if (drag.current?.kind !== "pen") onPointerUp();
                    }}
                    onDoubleClick={onDoubleClick}
                    className={cn("block h-full w-full touch-none shadow-[0_0_0_1px_var(--line-strong),0_2px_10px_rgba(0,0,0,0.25)]", cursor)}
                    style={{ backgroundColor: "#fff" }}
                  />
                  {snapToGrid && (
                    <div
                      aria-hidden
                      data-draw-grid=""
                      className="pointer-events-none absolute inset-0"
                      style={{
                        backgroundImage: "linear-gradient(to right, rgba(80,120,200,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(80,120,200,0.18) 1px, transparent 1px)",
                        backgroundSize: `${GRID * zoom}px ${GRID * zoom}px`,
                      }}
                    />
                  )}
                  <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox={`0 0 ${size.w} ${size.h}`}>
                    {/* Each selected object's outline when several are selected (the box is their union). */}
                    {showBox &&
                      selection.length > 1 &&
                      selection.map((id) => {
                        const b = nodeBoundsOf(res, graph, id);
                        return b ? <rect key={id} x={b.x} y={b.y} width={b.w} height={b.h} fill="none" stroke="var(--accent)" strokeOpacity={0.55} strokeWidth={px} /> : null;
                      })}
                    {/* Direct selection: the path, its anchors (squares) and the picked anchor's handles. */}
                    {directPath && (
                      <g>
                        <path d={pathData(directPath.subpaths)} fill="none" stroke="var(--accent)" strokeWidth={px} />
                        {directPath.anchors.map((a) => {
                          const on = picked.some((p) => samePick(p, a));
                          return (
                            <g key={`${a.sub}-${a.index}`}>
                              {on &&
                                [a.in, a.out].map((hnd, i) =>
                                  hnd ? (
                                    <g key={i}>
                                      <line x1={a.at.x} y1={a.at.y} x2={hnd.x} y2={hnd.y} stroke="var(--accent)" strokeWidth={px} />
                                      <circle cx={hnd.x} cy={hnd.y} r={3 * px} fill="var(--accent)" />
                                    </g>
                                  ) : null,
                                )}
                              <rect
                                x={a.at.x - 3.5 * px}
                                y={a.at.y - 3.5 * px}
                                width={7 * px}
                                height={7 * px}
                                fill={on ? "var(--accent)" : "#fff"}
                                stroke="var(--accent)"
                                strokeWidth={px}
                                shapeRendering="crispEdges"
                                data-anchor={`${a.sub}:${a.index}`}
                                data-picked={on ? "" : undefined}
                              />
                            </g>
                          );
                        })}
                      </g>
                    )}
                    {/* The pen's path in progress, the segment to the pointer, and the last anchor's handles. */}
                    {penDraft && penDraft.length > 0 && (
                      <g data-pen-draft="">
                        {penDraft.length > 1 && (
                          <path
                            d={pathData([tool === "curvature" ? curvatureSubpath(penDraft.map((a) => a.at), false) : penSubpath(penDraft, false)])}
                            fill="none"
                            stroke="var(--accent)"
                            strokeWidth={px * 1.5}
                          />
                        )}
                        {penCursor && (
                          <line
                            x1={penDraft[penDraft.length - 1]!.at.x}
                            y1={penDraft[penDraft.length - 1]!.at.y}
                            x2={penCursor.x}
                            y2={penCursor.y}
                            stroke="var(--accent)"
                            strokeWidth={px}
                            strokeDasharray={`${4 * px} ${3 * px}`}
                          />
                        )}
                        {penDraft.map((a, i) => (
                          <g key={i}>
                            {i === penDraft.length - 1 &&
                              [a.in, a.out].map((hnd, k) =>
                                hnd ? (
                                  <g key={k}>
                                    <line x1={a.at.x} y1={a.at.y} x2={hnd.x} y2={hnd.y} stroke="var(--accent)" strokeWidth={px} />
                                    <circle cx={hnd.x} cy={hnd.y} r={3 * px} fill="var(--accent)" />
                                  </g>
                                ) : null,
                              )}
                            <rect x={a.at.x - 3.5 * px} y={a.at.y - 3.5 * px} width={7 * px} height={7 * px} fill={i === 0 ? "var(--accent)" : "#fff"} stroke="var(--accent)" strokeWidth={px} shapeRendering="crispEdges" />
                          </g>
                        ))}
                      </g>
                    )}
                    {marquee && (
                      <rect data-marquee="" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} fill="var(--accent)" fillOpacity={0.06} stroke="var(--accent)" strokeWidth={px} strokeDasharray={`${4 * px} ${3 * px}`} />
                    )}
                    {trail && trail.length > 1 && (
                      <polyline
                        points={trail.map((p) => `${p.x},${p.y}`).join(" ")}
                        fill={tool === "lasso" ? "var(--accent)" : "none"}
                        fillOpacity={0.06}
                        stroke={tool === "lasso" ? "var(--accent)" : "rgba(229,72,77,0.45)"}
                        strokeWidth={tool === "lasso" ? px : eraserSize}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={tool === "lasso" ? `${4 * px} ${3 * px}` : undefined}
                      />
                    )}
                  </svg>
                  {/* The selection's box, with its eight handles (scale; Shift on a corner keeps proportions). */}
                  {showBox && selBox && (
                    <div
                      ref={selFrameRef}
                      data-selection-box=""
                      className="border-accent pointer-events-none absolute border"
                      style={{ left: selBox.x * zoom, top: selBox.y * zoom, width: selBox.w * zoom, height: selBox.h * zoom }}
                    >
                      {tool === "select" &&
                        !selectedNodes.some((n) => n.type === "connector") &&
                        handles.map((hd) => (
                          <div
                            key={`${hd.x},${hd.y}`}
                            data-handle={`${hd.x},${hd.y}`}
                            onPointerDown={(e) => onScaleHandleDown(e, { x: hd.x, y: hd.y })}
                            onPointerMove={onPointerMove}
                            onPointerUp={onPointerUp}
                            className="border-accent pointer-events-auto absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 border bg-white"
                            style={{ left: `${((hd.x + 1) / 2) * 100}%`, top: `${((hd.y + 1) / 2) * 100}%`, cursor: hd.cursor }}
                          />
                        ))}
                    </div>
                  )}
                  {/* The Artboard tool's handles: the right edge, the bottom edge and their corner. */}
                  {canEdit &&
                    tool === "artboard" &&
                    ([
                      { x: 1, y: 0, cursor: "ew-resize" },
                      { x: 0, y: 1, cursor: "ns-resize" },
                      { x: 1, y: 1, cursor: "nwse-resize" },
                    ] as const).map((hd) => (
                      <div
                        key={`${hd.x},${hd.y}`}
                        data-artboard-handle={`${hd.x},${hd.y}`}
                        onPointerDown={(e) => onArtboardHandleDown(e, { x: hd.x, y: hd.y })}
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        className="border-accent pointer-events-auto absolute z-10 h-[9px] w-[9px] -translate-x-1/2 -translate-y-1/2 border bg-white"
                        style={{ left: hd.x ? "100%" : "50%", top: hd.y ? "100%" : "50%", cursor: hd.cursor }}
                      />
                    ))}
                  {canEdit && tool === "artboard" && <div aria-hidden className="ring-accent pointer-events-none absolute inset-0 ring-1" />}
                  {canEdit && tool === "select" && connEndpts && (
                    <>
                      <div
                        onPointerDown={(e) => onConnEndpointDown(e, connEndpts.id, "from")}
                        className="border-accent bg-bg pointer-events-auto absolute z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2"
                        style={{ left: connEndpts.a.x * zoom, top: connEndpts.a.y * zoom }}
                      />
                      <div
                        onPointerDown={(e) => onConnEndpointDown(e, connEndpts.id, "to")}
                        className="border-accent bg-bg pointer-events-auto absolute z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2"
                        style={{ left: connEndpts.b.x * zoom, top: connEndpts.b.y * zoom }}
                      />
                    </>
                  )}
                  {canEdit &&
                    editingText &&
                    (() => {
                      const tn = editingText;
                      const tx = typeof literals(tn).x === "number" ? (literals(tn).x as number) : 0;
                      const ty = typeof literals(tn).y === "number" ? (literals(tn).y as number) : 0;
                      const fsize =
                        typeof literals(tn).size === "number" ? (literals(tn).size as number) : 48;
                      const family =
                        typeof literals(tn).family === "string"
                          ? (literals(tn).family as string)
                          : "system-ui, sans-serif";
                      const align =
                        typeof literals(tn).align === "string" ? (literals(tn).align as string) : "left";
                      const tw =
                        typeof literals(tn).w === "number" ? (literals(tn).w as number) : undefined;
                      const value =
                        typeof literals(tn).text === "string" ? (literals(tn).text as string) : "";
                      const tp = literals(tn);
                      const lh = typeof tp.leading === "number" ? (tp.leading as number) : 1.2 * fsize;
                      const pxOf = (k: string) => (typeof tp[k] === "number" ? (tp[k] as number) : 0);
                      const ascent = fsize * 0.82;
                      const css = `translate(${(tx * zoom).toFixed(2)}px, ${((ty - ascent) * zoom).toFixed(2)}px) scale(${zoom})`;
                      const fillColor =
                        typeof literals(tn).fill === "string" ? (literals(tn).fill as string) : "#111111";
                      return (
                        <textarea
                          ref={textAreaRef}
                          value={value}
                          onChange={(e) => patchSelected({ text: e.target.value })}
                          onBlur={commitTextEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              commitTextEdit();
                              return;
                            }
                            e.stopPropagation();
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          spellCheck={false}
                          wrap={tw ? "soft" : "off"}
                          className="ring-accent/60 absolute left-0 top-0 resize-none overflow-hidden whitespace-pre border-none bg-transparent p-0 outline-none ring-2"
                          style={{
                            transform: css,
                            transformOrigin: "top left",
                            width: tw
                              ? `${tw}px`
                              : `${Math.max(24, value.length ? value.length * fsize * 0.62 : fsize * 4)}px`,
                            minHeight: `${lh}px`,
                            height: `${Math.max(1, value.split("\n").length) * lh}px`,
                            fontFamily: family,
                            fontSize: `${fsize}px`,
                            lineHeight: `${lh}px`,
                            letterSpacing: `${pxOf("tracking") / 1000}em`,
                            fontKerning: tp.kerning === "none" ? "none" : "auto",
                            paddingLeft: `${pxOf("indentLeft")}px`,
                            paddingRight: `${pxOf("indentRight")}px`,
                            textIndent: `${pxOf("indentFirst")}px`,
                            textAlign: align as "left" | "center" | "right",
                            color: fillColor,
                            caretColor: fillColor,
                          }}
                        />
                      );
                    })()}
                  {canEdit &&
                    sketchNode &&
                    openSketch &&
                    (() => {
                      // THE OPEN SKETCH'S EDITING CHROME — points, selection, conflicts and the rubber
                      // band. The drawing itself is the document's (graphics' sketchToScene2D, in the
                      // canvas below); this is interaction state, in page units, one screen pixel = 1/zoom.
                      const pl = sketchPlacement(literals(sketchNode));
                      const toPage = (p: Pt) => sketchToPage(pl, p);
                      const poly = (pts: Pt[]) =>
                        pts.map((p) => toPage(p)).map((q) => `${q.x},${q.y}`).join(" ");
                      const px = 1 / zoom;
                      const selected = new Set(sketchSel);
                      const conflictEntities = new Set(
                        (sketchVerdict?.conflicting ?? []).flatMap(
                          (cid) => openSketch.constraints[cid]?.entities ?? [],
                        ),
                      );
                      return (
                        <svg
                          aria-hidden
                          className="text-accent pointer-events-none absolute inset-0 h-full w-full"
                          viewBox={`0 0 ${size.w} ${size.h}`}
                        >
                          {openSketch.segmentOrder.map((sid) =>
                            selected.has(sid) || conflictEntities.has(sid) ? (
                              <polyline
                                key={`seg-${sid}`}
                                points={poly(sketchSegmentSamples(openSketch, sid))}
                                fill="none"
                                stroke="currentColor"
                                className={conflictEntities.has(sid) ? "text-bad" : undefined}
                                strokeWidth={3 * px}
                                strokeOpacity={0.6}
                              />
                            ) : null,
                          )}
                          {openSketch.pointOrder.map((pid) => {
                            const p = openSketch.points[pid];
                            if (!p) return null;
                            const q = toPage(p);
                            return (
                              <circle
                                key={`pt-${pid}`}
                                cx={q.x}
                                cy={q.y}
                                r={(selected.has(pid) ? 5 : 3.5) * px}
                                fill="currentColor"
                                fillOpacity={p.fixed || selected.has(pid) ? 1 : 0.25}
                                stroke="currentColor"
                                strokeWidth={px}
                              />
                            );
                          })}
                          {sketchCursor &&
                            sketchPreview(gesture, sketchCursor).map((pts, i) => (
                              <polyline
                                key={`pv-${i}`}
                                points={poly(pts)}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={1.5 * px}
                                strokeDasharray={`${4 * px} ${3 * px}`}
                              />
                            ))}
                        </svg>
                      );
                    })()}
                  {linkBadges.map(({ id, box }) => (
                    <div
                      key={`link-${id}`}
                      className="rounded-pill bg-accent/90 text-accent-on shadow-xs pointer-events-none absolute z-[5] flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-medium"
                      style={{ left: box.x * zoom + 3, top: box.y * zoom + 3 }}
                    >
                      <Icons.Share className="h-2.5 w-2.5" />
                      {t("badge.linked")}
                    </div>
                  ))}
                  {connectorStart.current && <div className="ring-accent/40 pointer-events-none absolute inset-0 ring-1" />}
                </div>
              )}
            </div>
          </div>
        </div>
        <ToolSearch commands={commands} />
      </FocusFrame>
      {canEdit && !sketchNodeId && ["select", "direct", "rect", "ellipse", "polygon", "star", "line", "pencil", "paintbrush", "pen", "curvature", "addAnchor", "deleteAnchor", "anchorPoint", "scissors"].includes(tool) && !penDraft && (
        <SelectionPalette
          actions={selectionPaletteActions}
          anchorRect={paletteAnchor}
          editorId="draw"
          selectionKind={drawSelection?.kind ?? ""}
          labelled
          side="below"
          max={paletteMax(drawSelection)}
        />
      )}
      {linkPicker && listFiles && (
        <LinkPicker
          open={linkPicker}
          selfId={fileId}
          listFiles={listFiles}
          onClose={() => setLinkPicker(false)}
          onPick={(meta) => void insertLinkedFile(meta)}
        />
      )}
      {drawingPicker && listFiles && (
        <LinkPicker
          open={drawingPicker}
          selfId={fileId}
          listFiles={listFiles}
          title={tFull(drawOperation("insertDrawing")!.label)}
          accept={(m) => CODE_DRAWING.test(m.name)}
          onClose={() => setDrawingPicker(false)}
          onPick={(meta) => openInsertDrawing({ path: relativeFrom(dir, meta.path ? `${meta.path}/${meta.name}` : meta.name) })}
        />
      )}
      {patternTarget && listFiles && (
        <LinkPicker
          open={!!patternTarget}
          selfId={fileId}
          listFiles={listFiles}
          onClose={() => setPatternTarget(null)}
          onPick={(meta) => {
            const id = patternTarget;
            setPatternTarget(null);
            if (id) void applyPatternFile(id, meta);
          }}
        />
      )}
    </div>
  );
}

/** Average: anchors drawn together to one point. */
const AVERAGE_GLYPH = (
  <svg viewBox="0 0 16 16" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" aria-hidden>
    <path d="M2.5 3.5 7 7.2M13.5 3.5 9 7.2M2.5 12.5 7 8.8M13.5 12.5 9 8.8" />
    <rect x="6.6" y="6.6" width="2.8" height="2.8" fill="currentColor" />
  </svg>
);

/** A tool's hint line from its catalog sentence: "**Click** an anchor to select it | **Drag** to move". */
function hintsOf(text: string): Hint[] {
  return text
    .split(" | ")
    .map((part) => {
      const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(part.trim());
      return m ? { keys: m[1]!, text: m[2]!.replace(/\*\*/g, "") } : { keys: "", text: part.trim().replace(/\*\*/g, "") };
    })
    .filter((h) => h.keys || h.text);
}

/** A selected layer's own settings: its opacity and blend mode. */
function LayerProperties({ layer, onPatch }: { layer: GraphNode; onPatch: (patch: Record<string, unknown>, coalesce: boolean) => void }) {
  const t = useTranslations("editors.draw.properties");
  const tBlend = useTranslations("editors.draw.layersPanel");
  const p = literals(layer);
  const opacity = Math.round((typeof p.opacity === "number" ? p.opacity : 1) * 100);
  return (
    <Inspector label={t("label")}>
      <div className="text-text-soft px-3 pb-1 pt-2.5 text-[11px]">{t("kinds.layer")}</div>
      <InspectorSection title={t("sections.appearance")} id="appearance">
        <FieldRow label={t("fields.blend")}>
          <SelectField
            label={t("fields.blend")}
            value={typeof p.blend === "string" ? p.blend : "source-over"}
            options={BLENDS.map((b) => ({ value: b.v, label: tBlend(`blends.${b.key}`) }))}
            onChange={(blend) => onPatch({ blend }, false)}
          />
        </FieldRow>
        <SliderRow label={t("fields.opacity")} value={opacity} min={0} max={100} unit="%" defaultValue={100} onChange={(v) => onPatch({ opacity: v / 100 }, true)} onCommit={(v) => onPatch({ opacity: v / 100 }, false)} />
      </InspectorSection>
    </Inspector>
  );
}
