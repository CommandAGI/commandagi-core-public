// @ts-nocheck — eda-x canvas interaction logic (routing/shove/diff-pair/box-select); predates our noUncheckedIndexedAccess.
// THE PCB EDITOR edits the circuit document's board (`lib/model/board-view.ts` `DocumentBoard`). Every
// edit is a new document; undo and redo restore the document before or after it.
"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useEdaViewDeixis } from "../deixis";
import { isEditableTarget, OpPanel, openOpPanel, Ribbon, RibbonButton, RibbonGroup, useTrackpadGestures } from "@commandagi/appkit-ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import {
  OperationPanelBody,
  ToolOptionsBar,
  useDeclaredCommands,
  useToolOptions,
  type PickContext,
} from "@commandagi/appkit-ui/operations";
import { FieldRow, IconAction, InspectorEmpty, InspectorSection, SegmentedField, SelectField, useCommands } from "@commandagi/appkit-ui/studio/creative";
import { createPortal } from "react-dom";
import { Menu } from "@commandagi/ui";
import { ROUTING_RULES, type RoutingRule } from "@commandagi/2d-core/geometry/route";
import {
  MousePointer2,
  Move,
  Route,
  CircleDot,
  Cpu,
  PenLine,
  Pentagon,
  Type,
  Ruler,
  PencilRuler,
  Trash2,
  RotateCw,
  FlipHorizontal2,
  Maximize2,
  ZoomIn,
  ZoomOut,
  Undo2,
  Redo2,
  ScanLine,
  PaintBucket,
  Workflow,
  GitFork,
  Waves,
  RefreshCw,
  Factory,
  Printer,
  Box,
  Gauge,
  ListChecks,
  LayoutGrid,
  Scissors,
  FolderOutput,
} from "lucide-react";
import { TrackAngleIcon } from "./route-icons";
import { EDA_OPERATIONS, PCB_TOOLS, trackWidthsFor, type EdaOperation, type EdaOperationContext } from "../../operations";
import { LayerOverlay, LayerToggle, type LayerGroup } from "@commandagi/appkit-ui/viewport";
import { DocumentBoard } from "../../lib/model/board-view";
import { addBoardZone, endContacts, TouchesNothingError } from "../../lib/model/board-operations";
import { hasSheet } from "../../model/schematic/sheet";
import { Pt, arcToPolyline } from "../../lib/core/geometry";
import { UndoStack, makeCommand } from "../../lib/edit/command";
import type { OpGraph } from "@commandagi/document/graph";
import { stackOf } from "../../model/circuit";
import { footprintPart } from "../../model/kicad-import";
import { DesignRules } from "../../lib/model/design-rules";
import { instantiateFootprint } from "../../lib/model/footprint-lib";
import { computeRatsnest } from "../../lib/engine/ratsnest";
import { RuleViolation } from "../../lib/model/types";
import { logisticsViolations } from "../../model/logistics";
import { shoveRoute, applyShove } from "../lib/engine/shove";
import { pathLength } from "../../lib/engine/length-tune";
import { placeUnplacedParts, unplacedFootprintIds } from "../lib/engine/place-parts";
import {
  listFootprintLibs,
  resolveFootprintMod,
  buildFootprintResolver,
  type ReadSibling,
} from "../lib/drive-libs";
import ComponentLibrary, { FOOTPRINT_DND_MIME } from "./ComponentLibrary";
import { libraryName, useLibraryDrop } from "@commandagi/appkit-ui";
import { asText, footprintOf } from "../lib/library-files";
import { assignLibraryFootprint } from "../../model/schematic/library-authoring";
import { builtinMod, type CatalogPart } from "../lib/libs/builtin-catalog";
import BomPanel from "./BomPanel";
import BodiesPanel from "./BodiesPanel";
import { supplierFields, supplierForms } from "./PartSuppliers";
import { exportBom } from "../../lib/export/bom";
import { constraintModel, removeConstraint, setConstraint } from "../../lib/layout/constraints";
import { withNetKindRule, type NetKindChange } from "../../lib/layout/net-kind-class";
import { boardDesignRules } from "../../lib/layout/checks";
import {
  drawPcb,
  layerPaintOrder,
  routeSegments,
  routingRuleOf,
  routePreviewPoints,
  roundCorner,
  ROUTE_ANGLES,
  PcbHitIndex,
  PcbRenderOpts,
  HitResult,
  RouteAngle,
  RoutePreview,
} from "../render/pcb-render";
import { View2D, bare, point } from "@commandagi/2d-core/2d/view";
import { layerColor, type CrossSectionPosition } from "@commandagi/app-eda/model/layer-color";
import { layerPositions } from "@commandagi/app-eda/model/layer-planes";
import { boardBBox } from "../render/pcb-bbox";
import { useTranslations } from "../../messages";
import type { CircuitMarks } from "@commandagi/world/design-diff.js";
import type { CircuitLinked } from "../lib/circuit-linked";

/** A layer's visibility before the person chooses: copper, the outline and the silkscreens. */
const shownByDefault = (layer: string) =>
  layer.endsWith(".Cu") || layer === "Edge.Cuts" || layer === "F.SilkS" || layer === "B.SilkS";

/** The view that shows the whole board (what it draws on the `visible` layers) in a `w` × `h` canvas. */
function fittedView(view: View2D, doc: Parameters<typeof boardBBox>[0], visible: Set<string>, w: number, h: number): View2D {
  const b = boardBBox(doc, visible);
  return view.fit(
    { x: b.minX, y: b.minY, width: Math.max(b.maxX - b.minX, 1), height: Math.max(b.maxY - b.minY, 1) },
    Math.min(w, h) * 0.06,
    Number.MAX_SAFE_INTEGER,
  );
}

/** Centre the board on a point, never zooming out below `minZoom` client px per millimetre. */
function centerOn(view: View2D, at: Pt, minZoom: number, wrap: HTMLElement): View2D {
  return new View2D({
    ...view.resize(wrap.clientWidth, wrap.clientHeight).state,
    zoom: Math.max(view.state.zoom, minZoom),
    center: { x: at.x, y: at.y },
  });
}

/** Zoom about the panel centre — what a toolbar button means, as opposed to zooming at the cursor. */
function zoomBy(view: View2D, factor: number): View2D {
  return view.zoomAt(point("client", view.state.width / 2, view.state.height / 2), factor, {
    min: 0.05,
    max: 5000,
  });
}

interface Props {
  /** The circuit document whose board this edits. */
  graph: OpGraph;
  /** The board file's name (with extension): the autosave key and the stem of exported files. */
  name: string;
  canEdit: boolean;
  /** Save the edited document. */
  onSave: (graph: OpGraph) => Promise<void>;
  /**
   * Each edit as it ends (a push, an undo, a redo), as the edited document. A board in code writes every edit back
   * into its file this way; a native board saves on Save.
   */
  onEdit?: (graph: OpGraph) => void;
  /**
   * Why `next` cannot be written into the code it changes, or null. The board's own store takes no edit the file
   * cannot say: it puts the board back, says the reason where the edit was made, and keeps its undo history — the
   * view is not remounted for a refusal.
   */
  admit?: (graph: OpGraph) => string | null;
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
  readSibling: ReadSibling;
  /** When provided, the engine's left (Layers/Objects) and right (Actions/…) side-panels render into
   *  these shell-supplied DOM nodes (the global sidebar tab + the right inspector dock) via portals,
   *  instead of inline beside the canvas — so EDA shares the universal rail. The distinction matters:
   *  `undefined` (prop absent) = truly standalone → render inline; `null` = hosted, but the slot isn't
   *  mounted right now (e.g. the inspector drawer is closed on a narrow viewport) → render nothing and
   *  wait for the portal target, rather than dumping the panel into the canvas. */
  leftTarget?: HTMLElement | null;
  rightTarget?: HTMLElement | null;
  /** Where the TOOL ROW goes when hosted: the FocusFrame tool row, which is the one strip inset out of
   *  the shell's pane gutters. Drawn inline (inside the full-bleed canvas) it had its palette under the
   *  left nav and its layer/net pickers under the right dock. Same `undefined` / `null` contract as the
   *  side-panel targets above. */
  toolbarTarget?: HTMLElement | null;
  /** Hand the editor's save fn up to the shell so the app-header Save can drive it, and the board's own take-back of
   *  an edit the code refused (see `discardLastEdit`). */
  onReady?: (api: { save: () => Promise<void>; discardLastEdit: () => void }) => void;
  /** The open circuit file's id (the BOM panel's). */
  fileId?: string;
  /** False when no account is signed in here (a signed-out visitor on a share link): the account's own services —
   *  its catalog connections — are not asked for (EditorSurfaceProps.accountServices). */
  accountServices?: boolean;
  /** Drive files in the project folder, used for private component-catalog discovery/import. */
  listFiles?: EditorSurfaceProps["listFiles"];
  /** What changed since the file's last commit, painted while the Changes tab shows (`ChangesPanel.tsx`). */
  changes?: CircuitMarks | null;
  /** The ref this board holds for a file at an address (EditorSurfaceProps.refTo): a dropped library tile is named by it. */
  refTo?: (address: string) => string;
  /** Set to this board's insert while it is the focused view: the library tab's Enter and double click. */
  libraryInsert?: { current: ((address: string) => void) | null };
  /** The tab's linked selection (docs/regions.md § linked selection): the footprint picked or pointed at, and the parts it names. */
  linked?: CircuitLinked;
}

/**
 * Render `node` into `target` (a shell dock/sidebar slot) when it's mounted. A `null` target means the
 * caller hosts this panel but its slot isn't currently in the DOM (closed drawer) → render nothing, so it
 * never reverts inline into the canvas. Only an *absent* (`undefined`) target means standalone → inline.
 */
const portal = (target: HTMLElement | null | undefined, node: React.ReactNode) =>
  target ? createPortal(node, target) : target === undefined ? node : null;

/** The board editor's tools, declared once (operations.ts `PCB_TOOLS`). */
type Tool = keyof typeof PCB_TOOLS;
const TOOL_ICONS: Record<Tool, typeof MousePointer2> = {
  select: MousePointer2,
  move: Move,
  track: Route,
  via: CircleDot,
  zone: Pentagon,
  footprint: Cpu,
  line: PenLine,
  text: Type,
  dimension: PencilRuler,
  measure: Ruler,
  delete: Trash2,
};
const OPERATION_ICONS: Record<string, typeof MousePointer2> = {
  drc: ScanLine,
  fillZones: PaintBucket,
  diffPair: GitFork,
  tuneLength: Waves,
  fabricate: Factory,
  plot: Printer,
  model3d: Box,
  exportKicad: FolderOutput,
  layoutScore: Gauge,
  checkLayout: ListChecks,
  constrain: Ruler,
  placeGroup: LayoutGrid,
  routeNets: Route,
  ripUp: Scissors,
  layout: Cpu,
};
const ANGLE_ICONS = Object.fromEntries(ROUTE_ANGLES.map((angle) => [angle, <TrackAngleIcon key={angle} angle={angle} />]));
/** A run's routing rule drawn as the track angle that draws it: "any" is the free angle's glyph. */
const RULE_ANGLE: Record<RoutingRule, RouteAngle> = { "45": "45", "90": "90", any: "free" };

interface Selection {
  kind: HitResult["kind"];
  /** The selected element's id. */
  id: string;
  net: number;
  label: string;
}

interface Toast {
  msg: string;
  kind: "info" | "error";
}

export default function PcbEditor({
  graph,
  name,
  canEdit,
  onSave,
  onEdit,
  admit,
  onExport,
  readSibling,
  leftTarget,
  rightTarget,
  toolbarTarget,
  onReady,
  fileId,
  accountServices = true,
  listFiles,
  changes = null,
  refTo,
  libraryInsert,
  linked,
}: Props) {
  const t = useTranslations("editors.eda.pcbEditor");
  const tf = useFullKeys("");
  // The board's own net classes (`<netclass>` in its code) are its one set of rules (docs/eda-layout.md). Read once
  // per board state: an edit makes a new graph.
  const rulesCache = useRef<{ graph: OpGraph | null; rules?: DesignRules; error: unknown }>({ graph: null, error: null });
  const boardRules = () => {
    const graph = docRef.current?.graph ?? null;
    if (rulesCache.current.graph !== graph) {
      try {
        rulesCache.current = { graph, rules: graph ? boardDesignRules(graph) : undefined, error: null };
      } catch (error) {
        rulesCache.current = { graph, rules: undefined, error };
      }
    }
    return rulesCache.current;
  };
  const checkedRules = () => {
    const { rules, error } = boardRules();
    if (error) throw error;
    return rules;
  };

  const shellRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  /** A document was loaded and its view is not fitted yet (`requestDraw` fits it once the canvas has a size). */
  const fitPending = useRef(false);

  const docRef = useRef<DocumentBoard | null>(null);
  const [renderCount, setRenderCount] = useState(0);
  const bump = useCallback(() => {
    setRenderCount((c) => c + 1);
    setDrcResults(null);
  }, []);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // The person's own layer choices; a layer they never chose is shown by `shownByDefault`. The visible set is computed
  // from the layers the board uses now, so a layer an edit adds (Lay out's first copper on a board that had none) is
  // drawn without a reload.
  const [layerChoice, setLayerChoice] = useState<Map<string, boolean>>(new Map());
  const [selectedNet, setSelectedNet] = useState<number | null>(null);
  const [netFilter, setNetFilter] = useState("");
  const [showFp, setShowFp] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [showText, setShowText] = useState(true);

  const [tool, setTool] = useState<Tool>("select");
  const [selection, setSelection] = useState<Selection | null>(null);
  /** The trace whose context menu is open, and where (client pixels). */
  const [traceMenu, setTraceMenu] = useState<{ x: number; y: number; track: string } | null>(null);
  const [multiSel, setMultiSel] = useState<Set<string>>(new Set());
  /** The reference of the footprint a hit is (or whose pad it is), or null. */
  const refOfHit = (hit: { kind: string; id: string } | null): string | null => {
    if (!hit || (hit.kind !== "footprint" && hit.kind !== "pad")) return null;
    const f = docRef.current?.footprints().find((fp) => (hit.kind === "footprint" ? fp.id === hit.id : fp.pads.some((p) => p.id === hit.id)));
    return f?.ref || null;
  };
  // A footprint (or a pad of one) picked here is said on the tab's linked selection, from the first pick on.
  const pickedRef = refOfHit(selection);
  const saidRef = useRef(pickedRef);
  useEffect(() => {
    if (saidRef.current === pickedRef) return;
    saidRef.current = pickedRef;
    linked?.pick(pickedRef);
  }, [pickedRef, linked]);

  // DEIXIS (SERVERLESS_OS §2g): the board view answers "what did they point at?" with what is actually
  // selected here — a footprint (by its silkscreen ref), the multi-selection, and the highlighted net.
  // The canvas has no DOM per object, so the live selection IS the resolvable handle.
  useEdaViewDeixis("pcb", () => {
    const out: { node?: string; path?: string; label?: string; kind?: string }[] = [];
    const ids = new Set<string>(multiSel);
    if (selection) ids.add(selection.id);
    const footprints = docRef.current?.footprints() ?? [];
    for (const id of ids) {
      const ref = footprints.find((f) => f.id === id)?.ref;
      if (ref)
        out.push({
          node: ref,
          label: selection?.label ?? ref,
          kind: selection?.kind ?? "footprint",
        });
    }
    if (selectedNet != null)
      out.push({ path: `net:${selectedNet}`, label: `net ${selectedNet}`, kind: "net" });
    return out;
  });
  const [cursorPos, setCursorPos] = useState<Pt | null>(null);
  const [boxScreen, setBoxScreen] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );
  const [fpLibs, setFpLibs] = useState<{ lib: string; footprints: string[] }[]>([]);
  const [fpQuery, setFpQuery] = useState("");
  const [fpSel, setFpSel] = useState<string | null>(null);
  const fpModCache = useRef<Map<string, string>>(new Map());
  const graphicsStart = useRef<Pt | null>(null);
  const [showRatsnest, setShowRatsnest] = useState(false);
  const airwiresRef = useRef<{ a: Pt; b: Pt }[]>([]);
  const brokenEndsRef = useRef<{ at: Pt }[]>([]);
  const measureStart = useRef<Pt | null>(null);
  const [measureInfo, setMeasureInfo] = useState<{ d: number; dx: number; dy: number } | null>(
    null,
  );
  const [findQuery, setFindQuery] = useState("");
  // Each tool's options (operations.ts PCB_TOOLS): settings.json `eda.tools.<tool>.<option>`, except what names a
  // thing of this board (a layer, a net, the text to place), which the editor holds.
  const toolState = {
    select: useToolOptions(PCB_TOOLS.select),
    move: useToolOptions(PCB_TOOLS.move),
    track: useToolOptions(PCB_TOOLS.track),
    via: useToolOptions(PCB_TOOLS.via),
    zone: useToolOptions(PCB_TOOLS.zone),
    footprint: useToolOptions(PCB_TOOLS.footprint),
    line: useToolOptions(PCB_TOOLS.line),
    text: useToolOptions(PCB_TOOLS.text),
    dimension: useToolOptions(PCB_TOOLS.dimension),
    measure: useToolOptions(PCB_TOOLS.measure),
    delete: useToolOptions(PCB_TOOLS.delete),
  } as Record<Tool, [Record<string, any>, (option: string, value: unknown) => void]>;
  const [trackOptions, setTrackOption] = toolState.track;
  const [toolOptions, setToolOption] = toolState[tool];
  const activeLayer: string = trackOptions.layer;
  const trackWidth: number = trackOptions.width;
  const routeAngle = trackOptions.angle as RouteAngle;
  const shoveMode: boolean = trackOptions.shove;
  /** The snap grid of the tool in hand (a tool that does not snap reads the select tool's). */
  const grid: number = toolOptions.grid ?? toolState.select[0].grid;
  const [routeInfo, setRouteInfo] = useState<{ len: number; ang: number } | null>(null);

  const [drcResults, setDrcResults] = useState<RuleViolation[] | null>(null);
  /** How many violations the last DRC found (the list holds the first 200). */
  const [drcCount, setDrcCount] = useState(0);
  const [drcOpen, setDrcOpen] = useState(false);
  const [drcSeverity, setDrcSeverity] = useState<"all" | "error" | "warning">("all");
  const [toast, setToast] = useState<Toast | null>(null);
  const [hoverLabel, setHoverLabel] = useState<{ x: number; y: number; text: string } | null>(null);

  // THE viewport. `View2D` owns pan/zoom/fit and the typed client<->document transforms; the private
  // `{ scale, ox, oy }` this editor used to carry (with its own sign conventions) is gone.
  const view = useRef<View2D>(new View2D({ ...View2D.of(1, 1).state, zoom: 10 }));
  // The pickable index for the CURRENT board revision — rebuilt when the document changes, because a
  // stale hit test is worse than a rebuild. Replaces a linear scan over every via, pad and track on
  // every mouse-move.
  const hitIndex = useRef<PcbHitIndex | null>(null);
  const drag = useRef<{ x: number; y: number; view: View2D } | null>(null);
  const fpDrag = useRef<{ id: string; startWorld: Pt; origAt: Pt; before: OpGraph } | null>(null);
  const boxSel = useRef<{ x0: number; y0: number; sx: number; sy: number } | null>(null);
  const groupDrag = useRef<{
    startWorld: Pt;
    items: { id: string; origAt: Pt }[];
    before: OpGraph;
  } | null>(null);
  const trackStart = useRef<Pt | null>(null);
  /** The zone tool's outline in progress: its corners so far, and where the next one would go. */
  const zonePts = useRef<Pt[]>([]);
  const zoneLive = useRef<Pt | null>(null);
  const routePts = useRef<Pt[]>([]);
  const routeLive = useRef<Pt[]>([]);
  /** How many points each undoable step of the route in progress added (a click of a corner is one step). */
  const routeSteps = useRef<number[]>([]);
  const routeSnapped = useRef<boolean>(false);
  const routeNet = useRef<number>(0);
  const routePosture = useRef<number>(0);
  const lastCursorWorld = useRef<Pt | null>(null);
  const raf = useRef<number | null>(null);

  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const admitRef = useRef(admit);
  admitRef.current = admit;
  const trackOptionsRef = useRef(trackOptions);
  trackOptionsRef.current = trackOptions;
  // The key handler closes an outline too, and it is bound once: it reads the zone tool's options as they are now.
  const zoneOptionsRef = useRef(toolState.zone[0]);
  zoneOptionsRef.current = toolState.zone[0];

  /** A net of this board by its name: 0 (no net) for "" or a name the board does not have. */
  const netNumberOf = (name: string): number => {
    if (!name) return 0;
    for (const [n, net] of docRef.current?.nets() ?? []) if (net === name) return n;
    return 0;
  };
  const netNameOf = (net: number): string => docRef.current?.netName(net) ?? "";
  /** The net a new track or via is on: the tool's Net option. */
  const activeNet = netNumberOf(tool === "via" ? toolState.via[0].net : trackOptions.net);
  /** The document last loaded or handed up: an edit hands up only a document that differs from it. */
  const handedUp = useRef<OpGraph | null>(null);
  /** The board is taking its own refused edit back: the document it lands on is not an edit to hand up. */
  const reverting = useRef(false);
  const undo = useRef<UndoStack | null>(null);
  if (!undo.current) {
    undo.current = new UndoStack(() => {
      setDrcResults(null);
      bump();
      if (reverting.current) return;
      const now = onEditRef.current && docRef.current?.graph;
      if (now && now !== handedUp.current) {
        handedUp.current = now;
        onEditRef.current!(now);
      }
    });
  }
  /** The editor it belongs to says the last edit was refused (the code cannot say it): the board takes it back
   *  itself, so the view and everything before the edit in its history stand — nothing is remounted. */
  const discardLastEdit = useCallback(() => {
    reverting.current = true;
    undo.current?.discard();
    reverting.current = false;
    if (docRef.current) handedUp.current = docRef.current.graph;
    bump();
  }, []);

  /**
   * ONE UNDOABLE EDIT: run `edit` on the board and record the document before and after it. A failed
   * edit leaves the board as it was and throws.
   */
  const commit = (label: string, edit: (doc: DocumentBoard) => void): boolean => {
    const doc = docRef.current;
    if (!doc) return false;
    const before = doc.graph;
    try {
      edit(doc);
    } catch (error) {
      doc.setGraph(before);
      throw error;
    }
    return record(label, before, doc.graph);
  };
  /** Record an edit already made: the document before it and after it. */
  const record = (label: string, before: OpGraph, after: OpGraph): boolean => {
    if (after === before) return false;
    // AN EDIT THE CODE CANNOT SAY IS NOT TAKEN: the board goes back to what it was, and its history stands (an edit
    // refused by remounting the view would lose it). The editor that supplies `admit` says the reason, with the file.
    if (admitRef.current?.(after)) {
      docRef.current?.setGraph(before);
      handedUp.current = before;
      bump();
      return false;
    }
    undo.current!.pushExecuted(
      makeCommand(
        label,
        () => docRef.current?.setGraph(after),
        () => docRef.current?.setGraph(before),
      ),
    );
    return true;
  };
  /** {@link commit}, with a failure shown rather than thrown. */
  const act = (label: string, edit: (doc: DocumentBoard) => void): boolean => {
    try {
      return commit(label, edit);
    } catch (error: any) {
      setToast({ msg: String(error?.message || error), kind: "error" });
      return false;
    }
  };

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const loadGraph = useCallback(
    (next: OpGraph, resetView: boolean) => {
      try {
        const doc = new DocumentBoard(next);
        docRef.current = doc;
        handedUp.current = next;
        setError(null);
        const cu = doc.copperLayers();
        if (cu.length && !cu.includes(trackOptionsRef.current.layer)) setTrackOption("layer", cu[0]);
        undo.current?.clear();
        setSelection(null);
        setDrcResults(null);
        // The view is fitted at the first draw that has the canvas and its size: a large board's render can commit
        // after the next frame, when the canvas is not there yet, and a fit then left the view where it was (the
        // board off the canvas, which looked blank).
        if (resetView) fitPending.current = true;
        bump();
      } catch (e: any) {
        setError(String(e?.message || e));
        docRef.current = null;
      }
    },
    [bump],
  );

  useEffect(() => {
    // Saving echoes the current document through props. It must not discard the
    // editing history or move the viewport; only a different document does that.
    if (docRef.current?.graph === graph) return;
    setLoading(true);
    setError(null);
    loadGraph(graph, true);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  useEffect(() => {
    if (loading || !docRef.current) return;
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem("kicad-crossprobe");
      if (raw) {
        const data = JSON.parse(raw);
        const ref: string | undefined = data?.ref;
        if (ref) {
          const fv = docRef.current.footprints().find((f) => f.ref === ref);
          if (fv) findFootprint(ref);
        }
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, name]);

  // Live cross-probe from the schematic: highlight the footprint the moment it's selected there (in
  // another tab/window), via the `storage` event on the shared `kicad-crossprobe` key.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== "kicad-crossprobe" || !e.newValue) return;
      try {
        const ref = JSON.parse(e.newValue)?.ref;
        const doc = docRef.current;
        if (ref && doc && doc.footprints().some((f) => f.ref === ref)) findFootprint(ref);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) return;
    const doc = docRef.current;
    if (!doc || selection?.kind !== "footprint") return;
    const fv = doc.footprints().find((f) => f.id === selection.id);
    if (!fv) return;
    try {
      window.localStorage.setItem(
        "kicad-crossprobe-pcb",
        JSON.stringify({ ref: fv.ref, ts: Date.now() }),
      );
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  // THE BOARD'S OWN CROSS-SECTION, when the document states one. Positioned by the one derivation
  // (`layerPositions`), so no ordering or colour of a PCB layer is computed a second time here.
  const crossSection = useMemo(() => {
    const doc = docRef.current;
    const placed = new Map<string, { index: number; cross: CrossSectionPosition }>();
    if (!doc) return placed;
    const stack = stackOf(doc.graph);
    if (!stack) return placed;
    const conductorCount = stack.layers.filter((l) => l.role === "conductor").length;
    for (const position of layerPositions(stack)) {
      placed.set(position.name, {
        index: position.index,
        cross: {
          role: position.role,
          conductorIndex: position.conductorIndex,
          conductorCount,
        },
      });
    }
    return placed;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRef.current, loading, renderCount]);

  const layerInfo = useMemo(() => {
    const doc = docRef.current;
    if (!doc) return [] as { name: string; count: number }[];
    const counts = new Map<string, number>();
    const bumpC = (l: string) => counts.set(l, (counts.get(l) || 0) + 1);
    doc.tracks().forEach((trk) => bumpC(trk.layer));
    doc.arcs().forEach((a) => bumpC(a.layer));
    doc.graphics().forEach((g) => bumpC(g.layer));
    doc.footprintGraphics().forEach((g) => bumpC(g.layer));
    doc.zones().forEach((z) => z.filledPolygons.forEach((f) => bumpC(f.layer)));
    doc.footprints().forEach((f) => f.pads.forEach((p) => p.layers.forEach((l) => bumpC(l))));
    // THE ORDER COMES FROM THE CROSS-SECTION when the board states one, so this list and the layer
    // list in the 3D tab are two renderings of ONE stack rather than two orderings of one board.
    // `layerPaintOrder` is this renderer's compositing key and was never a cross-section (it puts
    // every mask above every copper), so it orders only the layers a stackup does not place at all —
    // Edge.Cuts, the fabrication and courtyard layers, which have no position in Z.
    const cross = crossSection;
    const rank = (name: string) => {
      const placed = cross.get(name);
      // Stack layers first, top of the cross-section first; everything else below, by paint order.
      return placed ? placed.index : cross.size + (100 - layerPaintOrder(name));
    };
    return Array.from(counts.entries())
      .map(([n, count]) => ({ name: n, count }))
      .sort((a, b) => rank(a.name) - rank(b.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRef.current, loading, renderCount, crossSection]);

  const visible = useMemo(
    () => new Set(layerInfo.map((l) => l.name).filter((n) => layerChoice.get(n) ?? shownByDefault(n))),
    [layerInfo, layerChoice],
  );

  // The overlay's list: every layer the board actually USES, top of the stackup first, with its own
  // colour and object count. Read off the document, so a board that gains an inner layer gets a row
  // with no edit here — and the colour is `model/layer-color.ts`, the same one answer the 2D canvas
  // paints with and the 3D tab's layer list swatches with.
  const pcbLayerGroups = useMemo<LayerGroup[]>(
    () => [
      {
        id: "layers",
        items: layerInfo.map((l) => ({
          id: l.name,
          label: l.name,
          color: layerColor(l.name, crossSection.get(l.name)?.cross),
          meta: String(l.count),
        })),
      },
    ],
    [layerInfo, crossSection],
  );

  const stats = useMemo(() => {
    const doc = docRef.current;
    if (!doc) return null;
    const tracks = doc.tracks();
    let trackLength = 0;
    tracks.forEach(
      (trk) =>
        (trackLength += Math.hypot(
          trk.points[1].x - trk.points[0].x,
          trk.points[1].y - trk.points[0].y,
        )),
    );
    const b = doc.bbox();
    return {
      footprints: doc.footprints().length,
      pads: doc.footprints().reduce((n, f) => n + f.pads.length, 0),
      tracks: tracks.length,
      arcs: doc.arcs().length,
      vias: doc.vias().length,
      zones: doc.zones().length,
      nets: doc.nets().size,
      trackLength,
      thickness: doc.thickness,
      sizeX: b.maxX - b.minX,
      sizeY: b.maxY - b.minY,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRef.current, loading, renderCount]);

  const netList = useMemo(() => {
    const doc = docRef.current;
    if (!doc) return [] as { id: number; name: string }[];
    const arr = Array.from(doc.nets().entries())
      .filter(([id, nm]) => id !== 0 && nm)
      .map(([id, nm]) => ({ id, name: nm }));
    const f = netFilter.trim().toLowerCase();
    return (f ? arr.filter((n) => n.name.toLowerCase().includes(f)) : arr).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRef.current, netFilter, loading, renderCount]);

  const allNets = useMemo(() => {
    const doc = docRef.current;
    if (!doc) return [] as { id: number; name: string }[];
    // Net 0 is "no net", where a new track goes until a net is picked; the picker shows it, so what it shows is
    // what the tool draws on.
    const nets = Array.from(doc.nets().entries()).map(([id, nm]) => ({ id, name: nm }));
    return nets.some((n) => n.id === 0) ? nets : [{ id: 0, name: "" }, ...nets];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docRef.current, loading, renderCount]);

  const requestDraw = useCallback(() => {
    if (raf.current != null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      const canvas = canvasRef.current;
      const wrap = wrapRef.current;
      const doc = docRef.current;
      if (!canvas || !wrap || !doc) return;
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      view.current = view.current.resize(w, h, dpr);
      if (fitPending.current && w > 0 && h > 0) {
        fitPending.current = false;
        view.current = fittedView(view.current, doc, visible, w, h);
      }
      const selected = new Set<string>(multiSel);
      if (selection) selected.add(selection.id);
      const airwires = showRatsnest ? airwiresRef.current : null;
      let routePreview: RoutePreview | null = null;
      if (tool === "zone" && zonePts.current.length > 0) {
        routePreview = {
          pts: zonePts.current,
          live: zoneLive.current ? [zoneLive.current] : [],
          width: 0.1,
          layer: toolState.zone[0].layer,
          snapped: routeSnapped.current,
        };
      }
      if (tool === "track" && trackStart.current && routePts.current.length > 0) {
        routePreview = {
          pts: routePts.current,
          live: routeLive.current,
          width: Math.max(
            trackWidth,
            boardRules().rules?.trackWidthFor(doc.netName(routeNet.current) ?? "") ?? trackWidth,
          ),
          layer: activeLayer,
          snapped: routeSnapped.current,
        };
      }
      const opts: PcbRenderOpts = {
        visibleLayers: visible,
        selectedNet,
        selected,
        showFootprints: showFp,
        showZones,
        showText,
        routePreview,
        airwires,
        brokenEnds: brokenEndsRef.current,
        changes,
        linked: linked ? { picked: linked.picked, pointed: linked.pointed } : null,
      };
      drawPcb(ctx, doc, view.current, opts, w, h);
    });
  }, [
    changes,
    linked?.picked,
    linked?.pointed,
    visible,
    selectedNet,
    showFp,
    showZones,
    showText,
    selection,
    multiSel,
    tool,
    trackWidth,
    activeLayer,
    showRatsnest,
  ]);

  useEffect(() => {
    const doc = docRef.current;
    if (showRatsnest && doc) {
      try {
        airwiresRef.current = computeRatsnest(doc);
      } catch {
        airwiresRef.current = [];
      }
    } else {
      airwiresRef.current = [];
    }
    // The ends that name a pad they no longer reach are drawn broken, as DRC says them.
    try {
      brokenEndsRef.current = doc ? doc.brokenEnds() : [];
    } catch {
      brokenEndsRef.current = [];
    }
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRatsnest, renderCount]);

  useEffect(() => {
    // The pick index is a SNAPSHOT of one board revision. Every edit bumps `renderCount`, so dropping
    // it here is the single place that keeps picking and drawing looking at the same board.
    hitIndex.current = null;
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestDraw, loading, renderCount, docRef.current]);

  const fit = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const doc = docRef.current;
    if (!canvas || !wrap || !doc) return;
    view.current = fittedView(view.current.resize(wrap.clientWidth, wrap.clientHeight, window.devicePixelRatio || 1), doc, visible, wrap.clientWidth, wrap.clientHeight);
    requestDraw();
  }, [requestDraw, visible]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => requestDraw());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [requestDraw]);

  const screenToWorld = useCallback(
    (sx: number, sy: number): Pt => bare(view.current.toDocument(point("client", sx, sy))),
    [],
  );

  /** The pickable index, rebuilt on demand for the document currently in `docRef`. */
  const picks = useCallback((): PcbHitIndex | null => {
    const doc = docRef.current;
    if (!doc) return null;
    if (!hitIndex.current) hitIndex.current = new PcbHitIndex(doc);
    return hitIndex.current;
  }, []);

  /** A grab tolerance of `px` CLIENT pixels, expressed in board millimetres at this zoom. */
  const tol = useCallback((px: number): number => view.current.clientTolerance(px), []);

  const hitTest = useCallback(
    (world: Pt): HitResult | null => picks()?.hit(world, tol(6), visible) ?? null,
    [picks, tol, visible],
  );

  const snapTarget = useCallback(
    (world: Pt, layer?: string) => picks()?.snap(world, tol(8), layer) ?? null,
    [picks, tol],
  );

  const snap = useCallback(
    (p: Pt): Pt => ({ x: Math.round(p.x / grid) * grid, y: Math.round(p.y / grid) * grid }),
    [grid],
  );

  const localPt = (e: React.MouseEvent): { mx: number; my: number } => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { mx: e.clientX - rect.left, my: e.clientY - rect.top };
  };

  const finishRoute = useCallback(() => {
    trackStart.current = null;
    routePts.current = [];
    routeSteps.current = [];
    routeLive.current = [];
    routeSnapped.current = false;
    setRouteInfo(null);
    requestDraw();
  }, [requestDraw]);

  const cancelZone = useCallback(() => {
    zonePts.current = [];
    zoneLive.current = null;
    requestDraw();
  }, [requestDraw]);

  /** Close the outline in progress: the zone is added with the tool's options (operations.ts PCB_TOOLS.zone). */
  const finishZone = () => {
    // A double click gives its point twice.
    const pts = zonePts.current.filter((p, i, all) => i === 0 || p.x !== all[i - 1].x || p.y !== all[i - 1].y);
    cancelZone();
    if (pts.length < 3) return;
    const { layer, net, clearance, priority } = zoneOptionsRef.current;
    try {
      commit("Add zone", (d) => void addBoardZone(d, pts, { layer, net, clearance, priority }));
      setToast({ msg: t("toast.zoneAdded", { net: net || t("panel.selection.pad.noNet"), layer }), kind: "info" });
    } catch (error: any) {
      setToast({
        msg: error instanceof TouchesNothingError ? t("toast.zoneTouchesNothing", { net: net || t("panel.selection.pad.noNet") }) : String(error?.message || error),
        kind: "error",
      });
    }
  };

  const backspaceRoute = useCallback(() => {
    if (!trackStart.current || routePts.current.length < 2) {
      finishRoute();
      return;
    }
    undo.current!.undo();
    const pts = routePts.current.slice(0, -(routeSteps.current.pop() ?? 1));
    routePts.current = pts;
    trackStart.current = pts[pts.length - 1];
    requestDraw();
  }, [finishRoute, requestDraw]);

  const cycleRouteAngle = useCallback(() => {
    setTrackOption("angle", ROUTE_ANGLES[(ROUTE_ANGLES.indexOf(routeAngle) + 1) % ROUTE_ANGLES.length]);
  }, [routeAngle, setTrackOption]);

  // A route in progress follows a change of angle at once, as it follows a flipped corner.
  useEffect(() => {
    const w = lastCursorWorld.current;
    if (!trackStart.current || !w) return;
    routeLive.current = routePreviewPoints(trackStart.current, snap(w), routeAngle, routePosture.current);
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeAngle]);

  const togglePosture = useCallback(() => {
    routePosture.current ^= 1;
    const w = lastCursorWorld.current;
    if (trackStart.current && w) {
      const target = snap(w);
      routeLive.current = routePreviewPoints(
        trackStart.current,
        target,
        routeAngle,
        routePosture.current,
      );
      requestDraw();
    }
  }, [routeAngle, snap, requestDraw]);

  useTrackpadGestures(canvasRef, {
    onZoom(factor, cursor) {
      const el = canvasRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      view.current = view.current.zoomAt(
        point("client", cursor.clientX - rect.left, cursor.clientY - rect.top),
        factor,
        { min: 0.05, max: 5000 },
      );
      requestDraw();
    },
    onPan(dx, dy) {
      view.current = view.current.panBy(dx, dy);
      requestDraw();
    },
  });

  const routingRule = (net: number) => {
    const rules = checkedRules();
    const own = rules?.ruleForNet(docRef.current?.netName(net) ?? "");
    return {
      width: Math.max(trackWidth, own?.trackWidth ?? trackWidth),
      viaDiameter: own?.viaDiameter ?? 0.6,
      viaDrill: own?.viaDrill ?? 0.3,
      // The shove engine takes one clearance for all obstacles. The largest
      // declared class clearance is conservative for every encountered net.
      clearance: rules ? Math.max(...rules.classes.map((c) => c.clearance)) : 0.2,
    };
  };

  const onDown = (e: React.MouseEvent) => {
    if (e.button === 2) return;
    const doc = docRef.current;
    if (!doc) return;
    const { mx, my } = localPt(e);
    const world = screenToWorld(mx, my);
    // Read-only consumers may still select, inspect, pan and measure, but no canvas tool may alter the
    // in-memory board (which otherwise looked editable until Save eventually refused the write).
    if (!canEdit && tool !== "select" && tool !== "measure") return;

    if ((tool === "track" || tool === "via") && boardRules().error) {
      setToast({ msg: String(boardRules().error), kind: "error" });
      return;
    }
    if (tool === "track") {
      lastCursorWorld.current = world;
      const snapHit = snapTarget(world, activeLayer);
      if (!trackStart.current) {
        const startPt = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
        trackStart.current = startPt;
        routePts.current = [startPt];
        routeSteps.current = [];
        routeLive.current = [];
        routeNet.current = snapHit ? snapHit.net : activeNet;
        // A route started on a pad is on the pad's net, and the Net option says so.
        if (snapHit) setTrackOption("net", netNameOf(snapHit.net));
        return;
      }
      const rule = routingRule(routeNet.current);
      const target = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      if (shoveMode) {
        const from = trackStart.current;
        try {
          let res;
          commit(`Shove route`, (d) => {
            res = shoveRoute(d, from, target, {
              layer: activeLayer,
              width: rule.width,
              clearance: rule.clearance,
              net: routeNet.current,
            });
            applyShove(d, res, routeNet.current, rule.width, activeLayer);
          });
          const end = res.route[res.route.length - 1] ?? target;
          routePts.current = [...routePts.current, end];
          routeSteps.current.push(1);
          trackStart.current = end;
          if (!res.ok) setToast({ msg: t("toast.shoveConflict"), kind: "error" });
        } catch (err: any) {
          setToast({
            msg:
              err instanceof TouchesNothingError
                ? t("toast.trackTouchesNothing")
                : t("toast.shoveFailed", { message: err?.message || err }),
            kind: "error",
          });
        }
        routeLive.current = [];
        bump();
        if (snapHit) finishRoute();
        return;
      }
      const legs = routeSegments(trackStart.current, target, routeAngle, routePosture.current);
      const corner =
        routeAngle === "arc" && legs.length === 2
          ? roundCorner(trackStart.current, legs[0], legs[1])
          : null;
      // One click of a plain corner is ONE run with all its points: one element in the file, one undo step (decided
      // 2026-10-24). An arc corner is a leg, the arc and a leg, three elements; each is one step of the route.
      const steps: Pt[][] = corner
        ? [
            [trackStart.current, corner.start],
            [corner.start, corner.mid, corner.end],
            [corner.end, legs[1]],
          ]
        : [legs.reduce<Pt[]>((run, p) => (Math.hypot(p.x - run[run.length - 1].x, p.y - run[run.length - 1].y) < 1e-6 ? run : [...run, p]), [trackStart.current])];
      let prev = trackStart.current;
      for (const step of steps) {
        const end = step[step.length - 1];
        if (step.length < 2 || (step.length === 2 && Math.hypot(end.x - step[0].x, end.y - step[0].y) < 1e-6)) continue;
        const isArc = corner !== null && step.length === 3;
        const done = act(isArc ? "Add Arc" : "Add Track", (d) => {
          // Each piece names what its ends land on (a pad, a via, the end of the piece before it), so the copper
          // keeps its net when the board is saved and opened again.
          const net = routeNet.current;
          const contacts = endContacts(d, step, activeLayer, net);
          if (!contacts.length && hasSheet(d.graph)) throw new Error(t("toast.trackTouchesNothing"));
          if (isArc) d.addArc([step[0], step[1], step[2]], rule.width, activeLayer, net, contacts);
          else d.addRun(step, rule.width, activeLayer, net, contacts, routingRuleOf(routeAngle));
        });
        if (!done) break;
        // The points this step added: Backspace takes the whole step back (one undo).
        routePts.current = [...routePts.current, ...step.slice(1)];
        routeSteps.current.push(step.length - 1);
        prev = end;
      }
      trackStart.current = prev;
      routeLive.current = [];
      if (snapHit) finishRoute();
      return;
    }
    if (tool === "via") {
      const sp = snap(world);
      const layers = ["F.Cu", "B.Cu"];
      const rule = routingRule(activeNet);
      act("Add Via", (d) => d.addVia(sp, rule.viaDiameter, rule.viaDrill, layers, activeNet));
      return;
    }
    if (tool === "delete") {
      const hit = hitTest(world);
      if (hit && (hit.kind === "track" || hit.kind === "via" || hit.kind === "footprint" || hit.kind === "zone")) {
        act("Delete Element", (d) => d.removeElement(hit.id));
        setSelection(null);
      }
      return;
    }
    if (tool === "footprint") {
      placeFootprint(world);
      return;
    }
    if (tool === "zone") {
      const { layer, net } = zoneOptionsRef.current;
      const snapHit = snapTarget(world, layer);
      const pt = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      const pts = zonePts.current;
      // A click on the first corner closes the outline.
      if (pts.length >= 3 && Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y) <= tol(8)) {
        finishZone();
        return;
      }
      // A corner on a pad or a via names the zone's net while the Net option names none.
      if (snapHit && snapHit.net > 0 && !net) toolState.zone[1]("net", netNameOf(snapHit.net));
      zonePts.current = [...pts, pt];
      requestDraw();
      return;
    }
    if (tool === "line") {
      const { layer, width } = toolOptions;
      const snapHit = snapTarget(world, layer);
      const pt = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      if (graphicsStart.current) {
        const a = graphicsStart.current;
        act(`Draw line ${layer}`, (d) => d.addGraphicLine([a, pt], width, layer));
        graphicsStart.current = pt;
      } else {
        graphicsStart.current = pt;
      }
      requestDraw();
      return;
    }
    if (tool === "text") {
      // The text is the tool's option: type it in the options bar, then click where it goes.
      const { text, layer, size } = toolOptions;
      if (!text.trim()) {
        setToast({ msg: t("toast.textEmpty"), kind: "error" });
        return;
      }
      act("Add text", (d) => d.addGraphicText(text, snap(world), layer, size));
      return;
    }
    if (tool === "dimension") {
      const snapHit = snapTarget(world);
      const pt = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      if (graphicsStart.current) {
        const start = graphicsStart.current;
        act("Add dimension", (d) => d.addDimension(start, pt, "Dwgs.User"));
        graphicsStart.current = null;
      } else {
        graphicsStart.current = pt;
      }
      requestDraw();
      return;
    }
    if (tool === "measure") {
      const snapHit = snapTarget(world);
      const pt = snapHit ? { x: snapHit.x, y: snapHit.y } : world;
      if (measureStart.current) {
        const a = measureStart.current;
        setMeasureInfo({ d: Math.hypot(pt.x - a.x, pt.y - a.y), dx: pt.x - a.x, dy: pt.y - a.y });
        measureStart.current = null;
      } else {
        measureStart.current = pt;
        setMeasureInfo({ d: 0, dx: 0, dy: 0 });
      }
      return;
    }

    if (e.button === 1) {
      drag.current = { x: e.clientX, y: e.clientY, view: view.current };
      return;
    }

    const hit = hitTest(world);
    if (hit) {
      if (e.shiftKey && hit.kind === "footprint") {
        const next = new Set(multiSel);
        if (next.has(hit.id)) next.delete(hit.id);
        else next.add(hit.id);
        setMultiSel(next);
        setSelection({ kind: hit.kind, id: hit.id, net: hit.net, label: hit.label });
        requestDraw();
        return;
      }
      if (canEdit && hit.kind === "footprint" && multiSel.has(hit.id) && multiSel.size > 1) {
        const items = doc
          .footprints()
          .filter((f) => multiSel.has(f.id))
          .map((f) => ({ id: f.id, origAt: { x: f.at.x, y: f.at.y } }));
        groupDrag.current = { startWorld: world, items, before: doc.graph };
        setSelection({ kind: hit.kind, id: hit.id, net: hit.net, label: hit.label });
        return;
      }
      setSelection({ kind: hit.kind, id: hit.id, net: hit.net, label: hit.label });
      setMultiSel(hit.kind === "footprint" ? new Set([hit.id]) : new Set());
      if (hit.net >= 0) setSelectedNet(hit.net);
      if (canEdit && hit.kind === "footprint" && (tool === "move" || tool === "select")) {
        const fv = doc.footprints().find((f) => f.id === hit.id);
        if (fv)
          fpDrag.current = {
            id: hit.id,
            startWorld: world,
            origAt: { x: fv.at.x, y: fv.at.y },
            before: doc.graph,
          };
      }
      requestDraw();
      return;
    }
    setSelection(null);
    setSelectedNet(null);
    if (!e.shiftKey) setMultiSel(new Set());
    boxSel.current = { x0: world.x, y0: world.y, sx: e.clientX, sy: e.clientY };
  };

  const onMove = (e: React.MouseEvent) => {
    const doc = docRef.current;
    if (!doc) return;
    const { mx, my } = localPt(e);

    if (tool === "measure" && measureStart.current) {
      const world = screenToWorld(mx, my);
      const a = measureStart.current;
      setMeasureInfo({
        d: Math.hypot(world.x - a.x, world.y - a.y),
        dx: world.x - a.x,
        dy: world.y - a.y,
      });
      setCursorPos(world);
      return;
    }

    if (tool === "zone" && zonePts.current.length > 0) {
      const world = screenToWorld(mx, my);
      const snapHit = snapTarget(world, toolState.zone[0].layer);
      zoneLive.current = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      routeSnapped.current = !!snapHit;
      setCursorPos(world);
      requestDraw();
      return;
    }

    if (tool === "track" && trackStart.current) {
      const world = screenToWorld(mx, my);
      lastCursorWorld.current = world;
      const snapHit = snapTarget(world, activeLayer);
      const target = snapHit ? { x: snapHit.x, y: snapHit.y } : snap(world);
      routeSnapped.current = !!snapHit;
      const legs = routeSegments(trackStart.current, target, routeAngle, routePosture.current);
      routeLive.current = routePreviewPoints(
        trackStart.current,
        target,
        routeAngle,
        routePosture.current,
      );
      let len = 0;
      let prev = trackStart.current;
      for (const p of legs) {
        len += Math.hypot(p.x - prev.x, p.y - prev.y);
        prev = p;
      }
      const last = legs[legs.length - 1];
      const pen = legs.length > 1 ? legs[legs.length - 2] : trackStart.current;
      setRouteInfo({ len, ang: (Math.atan2(-(last.y - pen.y), last.x - pen.x) * 180) / Math.PI });
      requestDraw();
      return;
    }

    if (groupDrag.current) {
      const world = screenToWorld(mx, my);
      const dx = world.x - groupDrag.current.startWorld.x;
      const dy = world.y - groupDrag.current.startWorld.y;
      const gsnap = snap({ x: dx, y: dy });
      for (const it of groupDrag.current.items) {
        doc.setFootprintPos(it.id, it.origAt.x + gsnap.x, it.origAt.y + gsnap.y);
      }
      requestDraw();
      setHoverLabel(null);
      return;
    }
    if (boxSel.current) {
      const rect = canvasRef.current!.getBoundingClientRect();
      const x = Math.min(boxSel.current.sx - rect.left, mx);
      const y = Math.min(boxSel.current.sy - rect.top, my);
      setBoxScreen({
        x,
        y,
        w: Math.abs(mx - (boxSel.current.sx - rect.left)),
        h: Math.abs(my - (boxSel.current.sy - rect.top)),
      });
      setCursorPos(screenToWorld(mx, my));
      return;
    }

    if (fpDrag.current) {
      const world = screenToWorld(mx, my);
      const dx = world.x - fpDrag.current.startWorld.x;
      const dy = world.y - fpDrag.current.startWorld.y;
      const target = snap({ x: fpDrag.current.origAt.x + dx, y: fpDrag.current.origAt.y + dy });
      doc.setFootprintPos(fpDrag.current.id, target.x, target.y);
      requestDraw();
      setHoverLabel(null);
      return;
    }
    setCursorPos(screenToWorld(mx, my));
    if (drag.current) {
      view.current = drag.current.view.panBy(
        e.clientX - drag.current.x,
        e.clientY - drag.current.y,
      );
      requestDraw();
      setHoverLabel(null);
      return;
    }
    const world = screenToWorld(mx, my);
    const hit = hitTest(world);
    if (hit) setHoverLabel({ x: mx, y: my, text: hit.label });
    else if (hoverLabel) setHoverLabel(null);
    linked?.point(refOfHit(hit));
  };

  const onUp = (e: React.MouseEvent) => {
    const doc = docRef.current;
    if (boxSel.current && doc) {
      const b = boxSel.current;
      boxSel.current = null;
      setBoxScreen(null);
      const end = screenToWorld(localPt(e).mx, localPt(e).my);
      const minX = Math.min(b.x0, end.x),
        maxX = Math.max(b.x0, end.x);
      const minY = Math.min(b.y0, end.y),
        maxY = Math.max(b.y0, end.y);
      if (Math.abs(maxX - minX) < 0.05 && Math.abs(maxY - minY) < 0.05) {
        return;
      }
      const inside = (p: Pt) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
      const next = new Set<string>();
      for (const f of doc.footprints()) if (inside(f.at)) next.add(f.id);
      for (const v of doc.vias()) if (inside(v.at)) next.add(v.id);
      for (const trk of doc.tracks())
        if (inside(trk.points[0]) && inside(trk.points[1])) next.add(trk.id);
      setMultiSel(next);
      setSelection(null);
      requestDraw();
      return;
    }
    if (groupDrag.current && doc) {
      const g = groupDrag.current;
      groupDrag.current = null;
      if (!record(`Move ${g.items.length} footprints`, g.before, doc.graph)) requestDraw();
      return;
    }
    if (fpDrag.current && doc) {
      const fd = fpDrag.current;
      fpDrag.current = null;
      if (!record("Move Footprint", fd.before, doc.graph)) requestDraw();
    }
    drag.current = null;
  };

  const onLeave = () => {
    linked?.point(null);
    drag.current = null;
    setHoverLabel(null);
    if (fpDrag.current) {
      const doc = docRef.current;
      const fd = fpDrag.current;
      fpDrag.current = null;
      if (doc) record("Move Footprint", fd.before, doc.graph);
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (tool === "track" && trackStart.current) return finishRoute();
    if (tool === "zone" && zonePts.current.length) return finishZone();
    // A trace's own menu: its routing rule.
    const { mx, my } = localPt(e);
    const hit = hitTest(screenToWorld(mx, my));
    if (hit?.kind !== "track" || !docRef.current?.tracks().some((tr) => tr.id === hit.id)) return;
    setSelection({ kind: hit.kind, id: hit.id, net: hit.net, label: hit.label });
    setMultiSel(new Set());
    setTraceMenu({ x: e.clientX, y: e.clientY, track: hit.id });
  };
  const onDoubleClick = () => {
    if (tool === "track" && trackStart.current) finishRoute();
    if (tool === "zone" && zonePts.current.length) finishZone();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e)) return;
      const doc = docRef.current;
      if (e.key === "Escape") {
        if (trackStart.current) finishRoute();
        if (zonePts.current.length) cancelZone();
        graphicsStart.current = null;
        measureStart.current = null;
        setMeasureInfo(null);
        setSelection(null);
        setMultiSel(new Set());
        return;
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      // `/` steps through the track angles (KiCad's posture key); Space still flips the corner of the route.
      if (plain && e.key === "/") {
        e.preventDefault();
        cycleRouteAngle();
        return;
      }
      if (plain && e.key === "Home") {
        e.preventDefault();
        fit();
        return;
      }
      if (!canEdit) return;
      if (plain && !trackStart.current && !selection && multiSel.size === 0) {
        const key = e.key.toLowerCase();
        const chosen: Tool | null =
          key === "x" ? "track" : key === "m" ? "move" : key === "v" ? "via" : null;
        if (chosen) {
          e.preventDefault();
          chooseTool(chosen);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) undo.current!.redo();
        else undo.current!.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        undo.current!.redo();
        return;
      }
      if (tool === "zone" && zonePts.current.length) {
        if (e.key === "Enter") {
          e.preventDefault();
          finishZone();
          return;
        }
        if (e.key === "Backspace") {
          e.preventDefault();
          zonePts.current = zonePts.current.slice(0, -1);
          requestDraw();
          return;
        }
      }
      if (e.key === "Backspace" && tool === "track" && trackStart.current) {
        e.preventDefault();
        backspaceRoute();
        return;
      }
      if (e.key === " " && tool === "track" && trackStart.current) {
        e.preventDefault();
        togglePosture();
        return;
      }
      if (e.key.toLowerCase() === "v" && tool === "track" && trackStart.current && doc) {
        e.preventDefault();
        if (boardRules().error) {
          setToast({ msg: String(boardRules().error), kind: "error" });
          return;
        }
        const rule = routingRule(routeNet.current);
        const at = trackStart.current;
        act("Add Via", (d) =>
          d.addVia(at, rule.viaDiameter, rule.viaDrill, ["F.Cu", "B.Cu"], routeNet.current),
        );
        setTrackOption("layer", activeLayer === "F.Cu" ? "B.Cu" : "F.Cu");
        return;
      }
      if (doc && multiSel.size > 1) {
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          const ids = [...multiSel];
          act(`Delete ${ids.length} items`, (d) => ids.forEach((id) => d.removeElement(id)));
          setMultiSel(new Set());
          setSelection(null);
          return;
        }
        if (e.key.toLowerCase() === "r") {
          const fps = doc.footprints().filter((f) => multiSel.has(f.id));
          act(`Rotate ${fps.length} footprints`, (d) => fps.forEach((f) => d.rotateFootprint(f.id, 90)));
          return;
        }
      }
      if (!doc || !selection) return;
      if (selection.kind === "footprint") {
        if (e.key.toLowerCase() === "r") {
          act("Rotate Footprint", (d) => d.rotateFootprint(selection.id, 90));
          return;
        }
        if (e.key.toLowerCase() === "f") {
          act("Flip Footprint", (d) => d.flipFootprint(selection.id));
          return;
        }
        const step = grid;
        let dx = 0,
          dy = 0;
        if (e.key === "ArrowLeft") dx = -step;
        else if (e.key === "ArrowRight") dx = step;
        else if (e.key === "ArrowUp") dy = -step;
        else if (e.key === "ArrowDown") dy = step;
        if (dx !== 0 || dy !== 0) {
          e.preventDefault();
          const fv = doc.footprints().find((f) => f.id === selection.id);
          if (fv)
            act("Set Footprint Position", (d) =>
              d.setFootprintPos(selection.id, fv.at.x + dx, fv.at.y + dy),
            );
          return;
        }
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        act("Delete Element", (d) => d.removeElement(selection.id));
        setSelection(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    selection,
    multiSel,
    grid,
    requestDraw,
    tool,
    finishRoute,
    backspaceRoute,
    togglePosture,
    cycleRouteAngle,
    fit,
    canEdit,
    trackOptions,
  ]);

  // ---- footprint library: load sibling `.kicad_mod` libs once on mount (merged with the built-in
  // catalog in the component library panel, which is always visible) ----
  useEffect(() => {
    listFootprintLibs(readSibling)
      .then((libs) => setFpLibs(libs))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sibling footprints as catalog parts (mod resolved lazily on select/drag). Category inferred from
  // the KiCad-style name prefix; unknowns fall back to IC.
  const extraParts = useMemo<CatalogPart[]>(() => {
    const infer = (n: string): CatalogPart["category"] => {
      const s = n.toLowerCase();
      if (s.startsWith("r_") || s.startsWith("r-")) return "Resistor";
      if (s.startsWith("c_") || s.startsWith("cp_")) return "Capacitor";
      if (s.startsWith("l_")) return "Inductor";
      if (s.startsWith("led")) return "LED";
      if (s.startsWith("d_") || s.includes("diode")) return "Diode";
      if (s.includes("crystal") || s.includes("xtal")) return "Crystal";
      if (s.includes("mounting") || s.includes("hole") || s.includes("fiducial"))
        return "Mechanical";
      if (
        s.includes("header") ||
        s.includes("conn") ||
        s.includes("terminal") ||
        s.includes("usb") ||
        s.includes("jack")
      )
        return "Connector";
      if (s.includes("sot") || s.includes("to-") || s.includes("to92") || s.includes("to220"))
        return "Transistor";
      return "IC";
    };
    const smd = (n: string) =>
      /smd|soic|tssop|qfp|qfn|sot|0201|0402|0603|0805|1206|1210|2512|bga|lga/i.test(n);
    return fpLibs.flatMap((l) =>
      l.footprints.map((f) => ({
        id: `${l.lib}:${f}`,
        lib: l.lib,
        name: f,
        category: infer(f),
        tech: (smd(f) ? "SMD" : "THT") as CatalogPart["tech"],
        pins: 0,
        family: l.lib,
        keywords: [l.lib.toLowerCase(), f.toLowerCase()],
      })),
    );
  }, [fpLibs]);
  // Resolve a footprint id's .kicad_mod text into the cache: built-in catalog first (synchronous),
  // then a sibling Drive `.kicad_mod`. Returns the text if already cached (so drop can place at once).
  const prefetchMod = useCallback(
    (id: string): string | null => {
      if (fpModCache.current.has(id)) return fpModCache.current.get(id) ?? null;
      const b = builtinMod(id);
      if (b) {
        fpModCache.current.set(id, b);
        return b;
      }
      resolveFootprintMod(readSibling, id)
        .then((content) => {
          if (content) fpModCache.current.set(id, content);
        })
        .catch(() => {});
      return null;
    },
    [readSibling],
  );

  useEffect(() => {
    if (fpSel) prefetchMod(fpSel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fpSel]);

  const placeFootprintById = (id: string | null, world: Pt) => {
    const doc = docRef.current;
    if (!doc || !id) return;
    const mod = fpModCache.current.get(id) ?? prefetchMod(id);
    if (!mod) {
      setToast({ msg: t("toast.footprintLoading"), kind: "error" });
      return;
    }
    const prefix =
      (id.split(":")[1] || "FP")
        .replace(/[^A-Za-z]/g, "")
        .slice(0, 2)
        .toUpperCase() || "FP";
    const n = doc.footprints().filter((f) => f.ref.startsWith(prefix)).length + 1;
    try {
      const form = instantiateFootprint(mod, { ref: `${prefix}${n}`, at: snap(world), layer: "F.Cu" });
      commit(`Place ${id}`, (d) => d.addFootprint(footprintPart(form, d.layers())));
    } catch (e: any) {
      setToast({ msg: t("toast.placeFailed", { message: e?.message || e }), kind: "error" });
    }
  };

  const placeFootprint = (world: Pt) => placeFootprintById(fpSel, world);

  /**
   * A footprint dropped from the shell's library (docs/regions.md § the library) on a part of the board, else given to
   * the selected part (Enter, a double click): the part names it by its ref (`Lib:Name`) and its folder's ref, as a
   * footprint in the drive is named, so a board in code says it by ref (`assignLibraryFootprint`).
   */
  const footprintFromLibrary = async (address: string, client?: { clientX: number; clientY: number }) => {
    const doc = docRef.current;
    if (!canEdit || !doc) return;
    let target = selection?.kind === "footprint" ? selection.id : null;
    if (client && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const hit = hitTest(screenToWorld(client.clientX - rect.left, client.clientY - rect.top));
      target = hit?.kind === "footprint" ? hit.id : null;
    }
    if (!target) {
      setToast({ msg: t("toast.libraryDropOnPart", { name: libraryName(address) }), kind: "error" });
      return;
    }
    const ref = (a: string) => (refTo ? refTo(a) : a);
    const raw = await readSibling(ref(address)).catch(() => null);
    if (raw == null) {
      setToast({ msg: t("toast.libraryUnread", { ref: ref(address) }), kind: "error" });
      return;
    }
    const { footprint, folder } = footprintOf(address);
    const part = target;
    if (act(`Footprint ${footprint}`, (d) => d.setGraph(assignLibraryFootprint(d.graph, part, asText(raw), { footprint, library: ref(folder) }))))
      setSelection({ kind: "footprint", id: part, net: -1, label: footprint });
    bump();
  };
  const libraryDrop = useLibraryDrop((address, client) => void footprintFromLibrary(address, client), canEdit);
  if (libraryInsert) libraryInsert.current = (address) => void footprintFromLibrary(address);

  // Drag-and-drop from the component library: drop a part onto the board at the cursor.
  const onCanvasDragOver = (e: React.DragEvent) => {
    if (libraryDrop.onDragOver(e)) return;
    if (e.dataTransfer.types.includes(FOOTPRINT_DND_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };
  const onCanvasDrop = (e: React.DragEvent) => {
    if (libraryDrop.onDrop(e)) return;
    const id = e.dataTransfer.getData(FOOTPRINT_DND_MIME);
    if (!id) return;
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    placeFootprintById(id, world);
    setFpSel(id);
    bump();
  };

  // Stackup: rewrite the board's copper layers to `count` (2/4/6/8…) — F.Cu(0), In1..In(count-2), B.Cu(31)
  // — preserving all non-copper technical layers. Undoable.
  const setCopperLayerCount = (count: number) => {
    if (count < 2) return;
    act(`Set ${count} copper layers`, (d) => d.setCopperLayerCount(count));
  };

  const findFootprint = (q: string) => {
    const doc = docRef.current;
    const wrap = wrapRef.current;
    if (!doc || !wrap || !q.trim()) return;
    const ql = q.trim().toLowerCase();
    const fv =
      doc.footprints().find((f) => f.ref.toLowerCase() === ql) ||
      doc.footprints().find((f) => f.ref.toLowerCase().includes(ql));
    if (!fv) {
      setToast({ msg: t("toast.footprintNotFound", { query: q }), kind: "error" });
      return;
    }
    view.current = centerOn(view.current, fv.at, 25, wrap);
    setSelection({ kind: "footprint", id: fv.id, net: -1, label: `${fv.ref} ${fv.value}` });
    setMultiSel(new Set([fv.id]));
    requestDraw();
  };

  const doRotate = () => {
    if (selection?.kind === "footprint")
      act("Rotate Footprint", (d) => d.rotateFootprint(selection.id, 90));
  };
  const doFlip = () => {
    if (selection?.kind === "footprint") act("Flip Footprint", (d) => d.flipFootprint(selection.id));
  };
  const doDelete = () => {
    if (selection) {
      act("Delete Element", (d) => d.removeElement(selection.id));
      setSelection(null);
    }
  };

  const setSelectedPadNet = (code: number) => {
    if (selection?.kind !== "pad") return;
    act("Set Pad Net", (d) => d.setPadNet(selection.id, code));
  };

  /** The selected leg of a run (an arc has no routing rule). Read each render: a rule change keeps the selection. */
  const selectedTrack =
    selection?.kind === "track" ? (docRef.current?.tracks().find((tr) => tr.id === selection.id) ?? null) : null;
  const setRunRule = (track: string, rule: RoutingRule) => act("Set Routing Rule", (d) => d.setRunRule(track, rule));
  /** The three rules as icon buttons, the one the run keeps pressed. */
  const ruleButtons = (track: string, current: RoutingRule, after?: () => void) =>
    ROUTING_RULES.map((rule) => (
      <IconAction
        key={rule}
        label={t(`panel.selection.track.rules.${rule}`)}
        pressed={rule === current}
        disabled={!canEdit}
        data-rule={rule}
        onClick={() => {
          setRunRule(track, rule);
          after?.();
        }}
      >
        <TrackAngleIcon angle={RULE_ANGLE[rule]} size={14} />
      </IconAction>
    ));

  const selectedFp = useMemo(() => {
    const doc = docRef.current;
    if (!doc || selection?.kind !== "footprint") return null;
    return doc.footprints().find((f) => f.id === selection.id) || null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  const selectedPad = useMemo(() => {
    const doc = docRef.current;
    if (!doc || selection?.kind !== "pad") return null;
    for (const f of doc.footprints()) {
      const p = f.pads.find((pd) => pd.id === selection.id);
      if (p) return { fp: f, pad: p };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);


  const chooseTool = (id: Tool) => {
    setTool(id);
    finishRoute();
    cancelZone();
    graphicsStart.current = null;
  };

  // ── The board operations (operations.ts): one declaration each, its panel made from it, run here on this board
  // with this editor's history. The right panel's per-part conviction and per-net classes are the board's constraints,
  // which the placer and the router read beside their parameters.
  const opContext: EdaOperationContext = {
    edit: (label, change) => {
      let out: any;
      commit(label, (d) => {
        out = change(d);
      });
      return out;
    },
    read: (look) => look(docRef.current!),
    save: (files) => {
      void (async () => {
        try {
          for (const f of files) await onExport(f.content, f.name, f.contentType);
          setToast({ msg: t("toast.filesWritten", { count: files.length, name: files[0]?.name ?? "" }), kind: "info" });
        } catch (e: any) {
          setToast({ msg: t("toast.writeFailed", { message: e?.message || e }), kind: "error" });
        }
      })();
    },
    stem: name.replace(/\..*$/, ""),
    layer: activeLayer,
    selected: selection ? { kind: selection.kind, id: selection.id } : undefined,
  };

  /** What an operation's run says, shown where the person looks: the board, a toast, the DRC list. */
  const reportOperation = (id: string, r: Record<string, any>) => {
    bump();
    requestDraw();
    if (id === "drc") {
      setDrcResults(r.violations);
      setDrcCount(r.count);
      setDrcOpen(true);
      setToast({ msg: t("toast.drcResult", { count: r.count }), kind: r.count ? "error" : "info" });
    } else if (id === "fillZones") {
      const area = (r.perZone as { areaMm2: number }[]).reduce((sum, z) => sum + z.areaMm2, 0);
      setToast({ msg: t("toast.zonesFilled", { count: r.zonesFilled, area: area.toFixed(1) }), kind: "info" });
      requestDraw();
    }
    else if (id === "diffPair") setToast({ msg: t("toast.diffPairRouted", { net1: r.routed[0], net2: r.routed[1] }), kind: "info" });
    else if (id === "tuneLength") {
      setSelection(null);
      setToast({ msg: t("toast.tuned", { oldLen: r.before.toFixed(2), newLen: r.after.toFixed(2) }), kind: "info" });
    }
    // The layout's operations (lib/layout/operations.ts): what each found or did, in one line.
    else if (id === "layout")
      setToast(
        r.complete
          ? { msg: t("toast.laidOut", { drc: r.drcErrors, score: r.score }), kind: r.drcErrors ? "error" : "info" }
          : { msg: t("toast.layoutIncomplete", { count: r.unrouted.length }), kind: "error" },
      );
    else if (id === "layoutScore" || id === "checkLayout") {
      const failing = (r.checks as { pass: boolean; severity: string }[]).filter((c) => !c.pass && c.severity === "error").length;
      setToast({ msg: id === "layoutScore" ? t("toast.layoutScored", { total: r.total, failing }) : t("toast.layoutChecked", { failing }), kind: failing ? "error" : "info" });
    } else if (id === "routeNets")
      setToast(
        r.complete
          ? { msg: t("toast.netsRouted", { routed: r.routed.length, left: 0 }), kind: "info" }
          : {
              msg: t("toast.routeIncomplete", {
                routed: r.routed.length,
                count: r.unrouted.length,
                connections: (r.unrouted as { net: string; from: string; to: string }[]).map((u) => `${u.net} (${u.from} – ${u.to})`).join(", "),
              }),
              kind: "error",
            },
      );
    else if (id === "placeGroup") setToast({ msg: t("toast.groupPlaced", { count: r.placed.length }), kind: r.illegal.length ? "error" : "info" });
    else if (id === "ripUp") setToast({ msg: t("toast.rippedUp", { count: r.removed }), kind: "info" });
    else if (id === "constrain") setToast({ msg: t("toast.constrained"), kind: "info" });
  };
  const reportRef = useRef(reportOperation);
  reportRef.current = reportOperation;
  // The declared operations, each reporting its outcome here after its own run.
  const operations = useMemo(
    () =>
      EDA_OPERATIONS.map(
        (op): EdaOperation => ({
          ...op,
          run: (params, ctx) => {
            const result = op.run(params, ctx);
            reportRef.current(op.id, result);
            return result;
          },
        }),
      ),
    [],
  );

  // The board's checks run after each edit (docs/formats.md § design checks): the design rule check with the board's
  // <check severity> and <accept>s applied, and the logistics checks its circuit declares (docs/formats.md §
  // logistics), into the DRC list, with no button and no toast.
  const opContextRef = useRef(opContext);
  opContextRef.current = opContext;
  useEffect(() => {
    if (loading || error) return;
    const timer = setTimeout(() => {
      const drc = EDA_OPERATIONS.find((op) => op.id === "drc");
      if (!drc || !docRef.current) return;
      try {
        const r = drc.run({}, opContextRef.current) as { count: number; violations: RuleViolation[] };
        const logistics = logisticsViolations(docRef.current.graph);
        setDrcResults([...r.violations, ...logistics]);
        setDrcCount(r.count + logistics.filter((v) => !v.suppressedBy).length);
      } catch {
        // A board the rules cannot read yet keeps no list; the op panel's run says why.
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [renderCount, loading, error]);

  /** What an operation's picked fields can take from this editor: its selection, its layers, its nets. */
  const pickSources: PickContext = {
    net: {
      value: () => {
        const net = selection && selection.net > 0 ? selection.net : selectedNet;
        return net != null && net > 0 ? netNameOf(net) : undefined;
      },
      options: () => allNets.filter((n) => n.id !== 0 && n.name).map((n) => ({ value: n.name, label: n.name })),
    },
    layer: {
      // One layer: the routing layer. Several: the layers shown now.
      value: (multiple) => (multiple ? layerInfo.map((l) => l.name).filter((l) => visible.has(l)) : activeLayer),
      options: () => (docRef.current?.copperLayers() ?? []).map((l) => ({ value: l, label: l })),
    },
    track: {
      value: () => (selection?.kind === "track" ? selection.id : undefined),
      describe: (id) => {
        const trk = docRef.current?.tracks().find((x) => x.id === id);
        return trk ? `${netNameOf(trk.net) || t("panel.selection.pad.noNet")} · ${pathLength([...trk.points]).toFixed(2)} mm` : String(id);
      },
    },
    footprint: {
      value: () => {
        const refs = (docRef.current?.footprints() ?? []).filter((f) => multiSel.has(f.id)).map((f) => f.ref);
        return refs.length ? refs : undefined;
      },
      describe: (refs) => (Array.isArray(refs) ? refs.join(", ") : String(refs)),
    },
  };

  /**
   * A net's kind, criticality or current, written into the board file as the net's class of its kind (`Noisy`,
   * `Sensitive` …): a net joins one class per kind, not a class of its own (lib/layout/net-kind-class.ts).
   */
  const setNetRule = (net: number, change: NetKindChange) => {
    const name = netNameOf(net);
    if (!name) return;
    commit(t("panel.placementOptimizer.netEdit", { net: name }), (d) => {
      d.setGraph(withNetKindRule(d.graph, name, change));
    });
    bump();
    requestDraw();
  };
  /** A part's conviction: its own `<group>` (named after it), written into the board file; 0 removes the group. */
  const setConviction = (ref: string, conviction: number) => {
    commit(t("panel.placementOptimizer.convictionEdit", { ref }), (d) => {
      const own = constraintModel(d.graph).groups.find((g) => g.name === ref && g.parts.length === 1 && g.parts[0] === ref);
      if (conviction > 0) d.setGraph(setConstraint(d.graph, { ...(own ?? { constraint: "group", name: ref, parts: [ref] }), conviction }));
      else if (own) d.setGraph(removeConstraint(d.graph, "group", ref));
    });
    bump();
  };

  const commands = useDeclaredCommands<EdaOperationContext>({
    operations,
    tools: Object.values(PCB_TOOLS),
    ctx: opContext,
    open: (op) => void openOpPanel(shellRef.current, op.id),
    activate: (declared) => chooseTool(declared.id as Tool),
  });
  // The tools' keys stay this editor's own (X starts a track only when no route is in progress), so they are shown,
  // not bound.
  useCommands(
    commands.map((c) => ({ ...c, bind: false })),
    { scope: shellRef },
  );

  // ---- Put the parts the schematic added on the board, with their library footprints ----
  const updateFromSchAction = async () => {
    const doc = docRef.current;
    if (!doc) return;
    try {
      const resolver = await buildFootprintResolver(readSibling, unplacedFootprintIds(doc));
      let report;
      commit("Place parts", (d) => {
        report = placeUnplacedParts(d, resolver);
      });
      bump();
      const summary =
        t("toast.updateFromSchSummary", { added: report.placed.length }) +
        (report.unresolved.length
          ? t("toast.updateFromSchUnresolved", { count: report.unresolved.length })
          : "");
      setToast({
        msg: t("toast.updateFromSch", { summary }),
        kind: report.unresolved.length ? "error" : "info",
      });
    } catch (e: any) {
      setToast({
        msg: t("toast.updateFromSchFailed", { message: e?.message || e }),
        kind: "error",
      });
    }
  };

  // Total routed copper length (tracks + arcs) on a net — for the length readout in the selection panel.
  const netCopperLength = (net: number): number => {
    const doc = docRef.current;
    if (!doc || net < 0) return 0;
    let len = 0;
    for (const trk of doc.tracks()) if (trk.net === net) len += pathLength([...trk.points]);
    for (const a of doc.arcs())
      if (a.net === net) len += pathLength(arcToPolyline(a.points[0], a.points[1], a.points[2]));
    return len;
  };

  const saveAction = async () => {
    const doc = docRef.current;
    if (!doc) return;
    if (!canEdit) {
      setToast({ msg: t("toast.readOnly"), kind: "error" });
      return;
    }
    try {
      await onSave(doc.graph);
      setToast({ msg: t("toast.saved"), kind: "info" });
    } catch (e: any) {
      setToast({ msg: t("toast.saveFailed", { message: e?.message || e }), kind: "error" });
      throw e;
    }
  };

  // The shell keeps this handle across renaming and source updates. Resolve the
  // current writer when clicked, not the writer captured before the first save.
  const saveActionRef = useRef(saveAction);
  saveActionRef.current = saveAction;
  useEffect(() => {
    onReady?.({ save: () => saveActionRef.current(), discardLastEdit });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const panToViolation = (v: RuleViolation) => {
    if (!v.at) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    view.current = centerOn(view.current, v.at, 40, wrap);
    requestDraw();
  };

  const toggleLayer = (n: string) =>
    setLayerChoice((cur) => new Map(cur).set(n, !(cur.get(n) ?? shownByDefault(n))));

  if (error) {
    return (
      <div className="loading" style={{ color: "var(--red)" }}>
        {t("loadError", { message: error })}
      </div>
    );
  }
  if (loading || !docRef.current) {
    return <div className="loading">{t("loading")}</div>;
  }

  const copperLayers = docRef.current.copperLayers();
  // The board's constraint model: each net's class, criticality and current, each part's conviction.
  const layoutModel = constraintModel(docRef.current.graph);
  const netLayoutRule = (net: number) => layoutModel.rules.get(netNameOf(net));
  const netKindOf = (net: number): "normal" | "noisy" | "sensitive" => {
    const kind = netLayoutRule(net)?.kind;
    return kind === "noisy" || kind === "sensitive" ? kind : "normal";
  };
  const optimizerCounts = t("panel.placementOptimizer.counts", {
    nets: [...layoutModel.rules.values()].filter((r) => r.kind === "noisy" || r.kind === "sensitive").length,
    pinned: [...layoutModel.conviction.values()].filter((v) => v > 0).length,
  });
  const undoLbl = undo.current!.undoLabel();
  const redoLbl = undo.current!.redoLabel();

  // ── The active tool's options: its declaration's options bar, a line of the tool row under the ribbon. Each takes
  // effect on the next click. The line is there for every tool (empty for one with no options) and never wraps: the
  // tool row keeps one height, so the board under it does not move when the tool changes.
  // A net class wider than the chosen width wins (routingRule); the note beside the width says so. The net is the
  // route's once a route has started, else the picked net.
  const ruleNet = trackStart.current ? routeNet.current : activeNet;
  const netRule =
    tool === "track" && !boardRules().error
      ? boardRules().rules?.ruleForNet(docRef.current.netName(ruleNet) ?? "")
      : undefined;
  const boardLayers = docRef.current.layers().map((l) => ({ value: l.name, label: l.name }));
  const optionsBar = (
    <ToolOptionsBar
      tool={PCB_TOOLS[tool]}
      // The width list starts at the net's class width, and shows the width the class makes of a narrower choice.
      value={tool === "track" && netRule ? { ...toolOptions, width: Math.max(trackWidth, netRule.trackWidth) } : toolOptions}
      onChange={(option, v) => setToolOption(option, option === "width" ? Number(v) : v)}
      className="min-w-[36px]"
      icons={{ angle: ANGLE_ICONS }}
      choices={{
        // A track runs on copper; a line or a text goes on any layer of the board (Edge.Cuts, the silkscreen …).
        layer: tool === "track" || tool === "zone" ? copperLayers.map((l) => ({ value: l, label: l })) : boardLayers,
        ...(tool === "track" && netRule ? { width: trackWidthsFor(netRule.trackWidth).map((w) => ({ value: String(w), label: `${w} mm` })) } : {}),
        net: allNets.map((n) => ({ value: n.name, label: `${n.id} ${n.name || t("panel.selection.pad.noNet")}` })),
      }}
      notes={{
        width: netRule && netRule.trackWidth > trackWidth && (
          <span
            role="status"
            className="text-warn whitespace-nowrap"
            title={t("toolbar.ruleWidthTitle", {
              rule: netRule.name,
              net: docRef.current.netName(ruleNet) || t("panel.selection.pad.noNet"),
              width: netRule.trackWidth,
            })}
          >
            {t("toolbar.ruleWidth", { rule: netRule.name, width: netRule.trackWidth })}
          </span>
        ),
      }}
    />
  );
  /** An operation's panel, made from its declaration: with its ribbon button, or the editor's own copy with none. */
  const operationPanel = (op: EdaOperation, withButton: boolean) => {
    const Icon = OPERATION_ICONS[op.id] ?? Workflow;
    return (
      <OpPanel
        key={op.id}
        id={op.id}
        name={tf(op.label)}
        {...(withButton ? {} : { button: false as const })}
        label={
          <>
            <Icon size={16} />
            <span>{tf(op.label)}</span>
          </>
        }
        title={tf.raw(`${op.label.replace(/\.label$/, "")}.description`)}
        disabled={!canEdit && !op.readOnly}
        render={(close) => <OperationPanelBody op={op} ctx={opContext} pick={pickSources} onDone={close} />}
      />
    );
  };
  /** The ribbon button of each operation in `group`. */
  const operationGroup = (group: string) => operations.filter((op) => op.group === group).map((op) => operationPanel(op, true));

  return (
    <div className="viewer-shell" ref={shellRef}>
      {/* The editor's own copy of each operation's panel, before the tool row's: it draws the panel, so the palette
          opens an operation also while the tool row has moved its button into "More tools". */}
      <span hidden>{operations.map((op) => operationPanel(op, false))}</span>
      {/* ── The tool row. It lives in the SHELL's tool row when hosted (see `toolbarTarget`) — the one
           strip that is inset out of the pane gutters, so the palette can't sit under the left nav and
           the layer/net/grid pickers can't sit under the right dock. Standalone, it stays in flow here
           at the top of the editor's own column. ── */}
      {portal(
        toolbarTarget,
        <Ribbon tone="dense" overflow="menu">
          <RibbonGroup label={t("toolbar.groups.tools")}>
            {(Object.keys(PCB_TOOLS) as Tool[]).map((id) => {
              const Icon = TOOL_ICONS[id];
              return (
                <RibbonButton
                  key={id}
                  icon={<Icon size={16} />}
                  label={tf(PCB_TOOLS[id].label)}
                  shortcut={PCB_TOOLS[id].shortcut}
                  active={tool === id}
                  onClick={() => chooseTool(id)}
                />
              );
            })}
          </RibbonGroup>

          {/* The order is how often a person reaches for a group: the row's tail goes into "More tools" first. */}
          <RibbonGroup label={t("toolbar.groups.edit")}>
            <RibbonButton
              icon={<Undo2 size={16} />}
              label={t("toolbar.undo.label")}
              hint={undoLbl ? t("toolbar.undo.withLabel", { label: undoLbl }) : undefined}
              shortcut="Ctrl+Z"
              disabled={!undoLbl}
              onClick={() => undo.current!.undo()}
            />
            <RibbonButton
              icon={<Redo2 size={16} />}
              label={t("toolbar.redo.label")}
              shortcut="Ctrl+Y"
              disabled={!redoLbl}
              onClick={() => undo.current!.redo()}
            />
            <RibbonButton
              icon={<Maximize2 size={16} />}
              label={t("toolbar.fit.title")}
              shortcut="Home"
              onClick={fit}
            />
          </RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.checks")}>{operationGroup("editors.eda.pcbEditor.toolbar.groups.checks")}</RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.board")}>
            {operationGroup("editors.eda.pcbEditor.toolbar.groups.board")}
            <RibbonButton
              icon={<RefreshCw size={16} />}
              label={t("toolbar.updateFromSch.title")}
              onClick={updateFromSchAction}
            />
          </RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.output")}>{operationGroup("editors.eda.pcbEditor.toolbar.groups.output")}</RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.view")}>
            <input
              aria-label={t("toolbar.findPlaceholder")}
              style={{ width: 72 }}
              placeholder={t("toolbar.findPlaceholder")}
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && findFootprint(findQuery)}
            />
            <RibbonButton
              icon={<ZoomIn size={16} />}
              label={t("toolbar.zoomIn.title")}
              onClick={() => {
                view.current = zoomBy(view.current, 1.3);
                requestDraw();
              }}
            />
            <RibbonButton
              icon={<ZoomOut size={16} />}
              label={t("toolbar.zoomOut.title")}
              onClick={() => {
                view.current = zoomBy(view.current, 1 / 1.3);
                requestDraw();
              }}
            />
          </RibbonGroup>
        </Ribbon>,
      )}
      {portal(toolbarTarget, optionsBar)}

      <div className="viewer-body">
        {portal(
          leftTarget,
          <div className="side-panel left">
            <ComponentLibrary
              extraParts={extraParts}
              selectedId={fpSel}
              onSelect={(id) => {
                setFpSel(id);
                setTool("footprint");
              }}
              onPrefetch={prefetchMod}
            />
            <div className="panel-h">{t("panel.layers")}</div>
            <label className="stackup-row" title={t("panel.stackup.title")}>
              <span className="lname">{t("panel.stackup.label")}</span>
              <select
                value={docRef.current?.copperLayers().length ?? 2}
                disabled={!canEdit}
                onChange={(e) => setCopperLayerCount(Number(e.target.value))}
              >
                {[2, 4, 6, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            {/* The layer + object VISIBILITY rows used to sit here, thirty of them, in a rail that a
                2x2 split has no room for and that a second board pane could not have its own copy of.
                They are on the board now — the bottom-left overlay below — where the answer is next to
                the picture. What stays is the STACKUP, which is an edit to the document rather than a
                view of it, and belongs with the other document controls. */}
          </div>,
        )}

        <div className="viewer-canvas-wrap" ref={wrapRef}>
          {/* WHAT AM I LOOKING AT — the shared in-viewport overlay (@commandagi/appkit-ui/viewport),
              the same control the 3D editor wears. On the board rather than in a rail because a
              board designer flicks layers several times a minute while looking at the copper, and
              because in a 2x2 split each board pane needs its own answer.

              `isHidden` reads the LIVE set through the state updater, never the `visible` captured for
              this render: React does not re-render between two clicks in the same tick, so two quick
              ticks computed from one snapshot and the second discarded the first — switching five
              layers off left exactly one off. `toggleLayer` already reads it correctly; this passes
              the same discipline down. */}
          <LayerOverlay
            label={t("panel.layers")}
            groups={pcbLayerGroups}
            isHidden={(id) => !visible.has(id)}
            onToggle={toggleLayer}
            onSetAll={(hidden) =>
              setLayerChoice(new Map(layerInfo.map((l) => [l.name, !hidden])))
            }
            extras={
              <>
                <LayerToggle
                  on={showFp}
                  label={t("panel.objectRows.footprints")}
                  onToggle={() => setShowFp((v) => !v)}
                />
                <LayerToggle
                  on={showZones}
                  label={t("panel.objectRows.zoneFills")}
                  onToggle={() => setShowZones((v) => !v)}
                />
                <LayerToggle
                  on={showText}
                  label={t("panel.objectRows.text")}
                  onToggle={() => setShowText((v) => !v)}
                />
                <LayerToggle
                  on={showRatsnest}
                  label={t("panel.objectRows.ratsnest")}
                  onToggle={() => setShowRatsnest((v) => !v)}
                />
              </>
            }
          />
          <canvas
            ref={canvasRef}
            data-changes={changes ? Object.entries(changes.parts).map(([ref, c]) => `${ref}:${c}`).join(" ") : undefined}
            data-linked-parts={linked ? [...[...linked.picked].map((r) => `${r}:picked`), ...[...linked.pointed].filter((r) => !linked.picked.has(r)).map((r) => `${r}:pointed`)].join(" ") : undefined}
            onMouseDown={onDown}
            onMouseUp={onUp}
            onMouseMove={onMove}
            onMouseLeave={onLeave}
            onContextMenu={onContextMenu}
            onDoubleClick={onDoubleClick}
            onDragOver={onCanvasDragOver}
            onDrop={onCanvasDrop}
            style={{
              cursor: drag.current ? "grabbing" : "crosshair",
              width: "100%",
              height: "100%",
              display: "block",
            }}
          />
          {hoverLabel && (
            <div className="tooltip" style={{ left: hoverLabel.x + 14, top: hoverLabel.y + 12 }}>
              {hoverLabel.text}
            </div>
          )}
          {boxScreen && (
            <div
              style={{
                position: "absolute",
                left: boxScreen.x,
                top: boxScreen.y,
                width: boxScreen.w,
                height: boxScreen.h,
                border: "1px solid var(--accent)",
                background: "color-mix(in srgb, var(--accent) 12%, transparent)",
                pointerEvents: "none",
              }}
            />
          )}
          <div
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              height: 22,
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: "0 10px",
              fontFamily: "var(--mono)",
              fontSize: 11,
              color: "var(--text-dim)",
              background: "var(--bg-elev)",
              borderTop: "1px solid var(--border)",
              pointerEvents: "none",
            }}
          >
            <span>{t("statusBar.x", { value: cursorPos ? cursorPos.x.toFixed(3) : "—" })}</span>
            <span>{t("statusBar.y", { value: cursorPos ? cursorPos.y.toFixed(3) : "—" })}</span>
            <span>{t("statusBar.grid", { value: grid })}</span>
            <span>{t("statusBar.tool", { tool: tf(PCB_TOOLS[tool].label) })}</span>
            {multiSel.size > 0 && (
              <span style={{ color: "var(--accent)" }}>
                {t("statusBar.selectedCount", { count: multiSel.size })}
              </span>
            )}
          </div>
          {tool === "measure" && measureInfo && (
            <div className="tooltip" style={{ right: 12, bottom: 36, left: "auto", top: "auto" }}>
              {t("measure.info", {
                d: measureInfo.d.toFixed(3),
                dx: measureInfo.dx.toFixed(3),
                dy: measureInfo.dy.toFixed(3),
              })}
              {measureStart.current ? t("measure.clickEndPoint") : ""}
            </div>
          )}
          {tool === "track" && trackStart.current && routeInfo && (
            <div className="tooltip" style={{ right: 12, bottom: 36, left: "auto", top: "auto" }}>
              {t("routeTooltip.main", {
                len: routeInfo.len.toFixed(3),
                ang: routeInfo.ang.toFixed(0),
                angleMode: t(`routeTooltip.angleMode.${routeAngle}`),
                width: trackWidth,
              })}
              {routeSnapped.current ? t("routeTooltip.snap") : ""}
            </div>
          )}
          <div className="overlay-hint">
            {tool === "line" || tool === "text" || tool === "zone"
              ? t(`hints.${tool}`, { layer: toolOptions.layer })
              : tool === "track" || tool === "via" || tool === "footprint" || tool === "delete"
                ? t(`hints.${tool}`)
                : t("hints.select")}
          </div>
          {traceMenu && (
            <Menu
              open
              onClose={() => setTraceMenu(null)}
              anchor={{ kind: "point", x: traceMenu.x, y: traceMenu.y }}
              emptySubmenuLabel={null}
              width={140}
              items={[
                { label: "rule-heading", heading: t("panel.selection.track.rule") },
                {
                  label: "rule",
                  render: (
                    <div role="group" aria-label={t("panel.selection.track.rule")} data-testid="pcb-trace-menu-rule" style={{ display: "flex", gap: 4 }}>
                      {ruleButtons(
                        traceMenu.track,
                        docRef.current?.tracks().find((tr) => tr.id === traceMenu.track)?.rule ?? "any",
                        () => setTraceMenu(null),
                      )}
                    </div>
                  ),
                },
              ]}
            />
          )}
          {toast && (
            <div
              className="tooltip"
              style={{
                left: "50%",
                bottom: 16,
                top: "auto",
                transform: "translateX(-50%)",
                borderColor: toast.kind === "error" ? "var(--red)" : "var(--accent)",
              }}
            >
              {toast.msg}
            </div>
          )}
        </div>

        {portal(
          rightTarget,
          <div className="side-panel cagi-inspector eda-inspector">
            {/* What is selected first, then what DRC found, then the board; the optimizers and the BOM fold away.
                The board actions (DRC, route, fill …) are in the tool row; the selection's own act from its head. */}
            {tool === "footprint" && fpSel && (
              <InspectorEmpty>
                {t.rich("panel.placingHint", {
                  id: fpSel,
                  accent: (chunks) => <span style={{ color: "var(--accent)" }}>{chunks}</span>,
                })}
              </InspectorEmpty>
            )}

            <InspectorSection
              title={t("panel.selection.title")}
              id="selection"
              actions={
                selection && (
                  <>
                    {selectedFp && (
                      <>
                        <IconAction label={t("panel.selection.rotate90")} onClick={doRotate}>
                          <RotateCw size={14} />
                        </IconAction>
                        <IconAction label={t("panel.selection.flip")} onClick={doFlip}>
                          <FlipHorizontal2 size={14} />
                        </IconAction>
                      </>
                    )}
                    {(selectedFp || selection.kind === "track" || selection.kind === "via") && (
                      <IconAction label={t("panel.selection.delete")} onClick={doDelete} tone="danger">
                        <Trash2 size={14} />
                      </IconAction>
                    )}
                  </>
                )
              }
            >
              {!selection && <InspectorEmpty>{t("panel.selection.nothingSelected")}</InspectorEmpty>}
              {selectedFp && (
                <>
                  <div className="eda-inspector-name">
                    <b>{selectedFp.ref}</b> {selectedFp.value}
                  </div>
                  <div className="stat-list">
                    <Stat k={t("panel.selection.fields.library")} v={selectedFp.libId} />
                    <Stat k={t("panel.selection.fields.layer")} v={selectedFp.layer} />
                    <Stat k={t("panel.selection.fields.rotation")} v={`${selectedFp.rot}°`} />
                    <Stat
                      k={t("panel.selection.fields.position")}
                      v={`${selectedFp.at.x.toFixed(2)}, ${selectedFp.at.y.toFixed(2)}`}
                    />
                  </div>
                </>
              )}
              {selectedPad && (
                <>
                  <div className="eda-inspector-name">
                    <b>{selectedPad.fp.ref}</b>{" "}
                    {t("panel.selection.pad.number", { number: selectedPad.pad.number })}
                  </div>
                  <div className="stat-list">
                    <Stat
                      k={t("panel.selection.fields.shape")}
                      v={`${selectedPad.pad.shape} ${selectedPad.pad.size.w}×${selectedPad.pad.size.h} mm`}
                    />
                    <Stat
                      k={t("panel.selection.fields.layers")}
                      v={selectedPad.pad.layers.join(", ")}
                    />
                    {selectedPad.pad.net >= 0 && (
                      <Stat
                        k={t("panel.selection.fields.netLength")}
                        v={`${netCopperLength(selectedPad.pad.net).toFixed(2)} mm`}
                      />
                    )}
                  </div>
                  <label>
                    {t("panel.selection.pad.netLabel")}
                    <select
                      aria-label={t("panel.selection.pad.netAria")}
                      value={selectedPad.pad.net}
                      onChange={(e) => setSelectedPadNet(Number(e.target.value))}
                    >
                      {allNets.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.id} {n.name || t("panel.selection.pad.noNet")}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {selection && (selection.kind === "track" || selection.kind === "via") && (
                <>
                  <div className="eda-inspector-name">
                    <b>
                      {t(
                        selection.kind === "track"
                          ? "panel.selection.track.title"
                          : "panel.selection.via.title",
                      )}
                    </b>{" "}
                    <span className="muted">{selection.label}</span>
                  </div>
                  {selectedTrack && (
                    <div className="stat-list">
                      <Stat
                        k={t("panel.selection.track.rule")}
                        v={
                          <span role="group" aria-label={t("panel.selection.track.rule")} data-testid="pcb-track-rule" style={{ display: "inline-flex", gap: 2 }}>
                            {ruleButtons(selectedTrack.id, selectedTrack.rule)}
                          </span>
                        }
                      />
                    </div>
                  )}
                  {selection.kind === "track" && selection.net != null && selection.net >= 0 && (
                    <div className="stat-list">
                      <Stat
                        k={t("panel.selection.fields.netLength")}
                        v={`${netCopperLength(selection.net).toFixed(2)} mm`}
                      />
                    </div>
                  )}
                </>
              )}
            </InspectorSection>

            {drcResults && (
              <InspectorSection
                title={t("panel.drc.title", { count: drcCount })}
                id="drc"
                open={drcOpen}
                onOpenChange={setDrcOpen}
              >
                {(() => {
                  const errs = drcResults.filter((v) => v.severity === "error").length;
                  const warns = drcResults.filter((v) => v.severity === "warning").length;
                  const shown = drcResults.filter(
                    (v) => drcSeverity === "all" || v.severity === drcSeverity,
                  );
                  return (
                    <>
                      {drcResults.length > 0 && (
                        <div className="drc-filter">
                          <SegmentedField
                            label={t("panel.drc.title", { count: drcResults.length })}
                            value={drcSeverity}
                            onChange={setDrcSeverity}
                            options={(["all", "error", "warning"] as const).map((s) => ({
                              value: s,
                              label: t(`panel.drc.filter.${s}`, {
                                count: s === "all" ? drcResults.length : s === "error" ? errs : warns,
                              }),
                            }))}
                          />
                        </div>
                      )}
                      {shown.length === 0 && (
                        <InspectorEmpty>
                          {drcResults.length === 0
                            ? t("panel.drc.none")
                            : t("panel.drc.noneAtSeverity")}
                        </InspectorEmpty>
                      )}
                      <div className="eda-dock-list">
                        {shown.map((v, i) => (
                          <div
                            key={i}
                            className="net-item drc-item"
                            style={{ cursor: v.at ? "pointer" : "default" }}
                            onClick={() => panToViolation(v)}
                            title={v.message}
                          >
                            <span
                              style={{
                                color:
                                  v.severity === "error"
                                    ? "var(--red)"
                                    : v.severity === "suppressed"
                                      ? "var(--muted)"
                                      : "var(--warn, #b8860b)",
                              }}
                            >
                              [{t(`panel.drc.severity.${(v as { coveredSeverity?: string }).coveredSeverity ?? v.severity}`)}] {v.rule}
                            </span>
                            {(v as { suppressedBy?: string }).suppressedBy && (
                              <span className="muted"> {t("panel.drc.accepted", { id: (v as { suppressedBy?: string }).suppressedBy! })}</span>
                            )}
                            <div className="muted">{v.message}</div>
                          </div>
                        ))}
                      </div>
                    </>
                  );
                })()}
              </InspectorSection>
            )}

            <InspectorSection title={t("panel.board.title")} id="board">
              {stats && (
                <div className="stat-list">
                  <Stat k={t("panel.board.stats.size")} v={`${stats.sizeX.toFixed(1)}×${stats.sizeY.toFixed(1)} mm`} />
                  <Stat k={t("panel.board.stats.thickness")} v={`${stats.thickness} mm`} />
                  <Stat k={t("panel.board.stats.footprints")} v={stats.footprints} />
                  <Stat k={t("panel.board.stats.pads")} v={stats.pads} />
                  <Stat k={t("panel.board.stats.tracks")} v={stats.tracks} />
                  <Stat k={t("panel.board.stats.arcs")} v={stats.arcs} />
                  <Stat k={t("panel.board.stats.vias")} v={stats.vias} />
                  <Stat k={t("panel.board.stats.zones")} v={stats.zones} />
                  <Stat k={t("panel.board.stats.nets")} v={stats.nets} />
                  <Stat k={t("panel.board.stats.trackLength")} v={`${stats.trackLength.toFixed(1)} mm`} />
                </div>
              )}
            </InspectorSection>

            <InspectorSection title={t("panel.nets.title", { count: netList.length })} id="nets">
              <input
                className="eda-dock-filter"
                aria-label={t("panel.nets.filterPlaceholder")}
                placeholder={t("panel.nets.filterPlaceholder")}
                value={netFilter}
                onChange={(e) => setNetFilter(e.target.value)}
              />
              <div className="eda-dock-list">
                {netList.map((n) => (
                  <div
                    key={n.id}
                    className={`net-item ${selectedNet === n.id ? "active" : ""}`}
                    onClick={() => setSelectedNet((cur) => (cur === n.id ? null : n.id))}
                  >
                    <span>{n.name}</span>
                    <span className="muted">{n.id}</span>
                  </div>
                ))}
              </div>
            </InspectorSection>

            <InspectorSection title={t("panel.placementOptimizer.title")} id="layout-constraints" defaultOpen={false}>
              {selectedFp && (
                <label title={t("panel.placementOptimizer.convictionTitle")}>
                  <span>
                    {t("panel.placementOptimizer.convictionLabel", { ref: selectedFp.ref })}{" "}
                    {(layoutModel.conviction.get(selectedFp.ref) ?? 0).toFixed(1)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.1}
                    value={layoutModel.conviction.get(selectedFp.ref) ?? 0}
                    onChange={(e) => setConviction(selectedFp.ref, Number(e.target.value))}
                  />
                </label>
              )}
              {selectedNet != null && selectedNet >= 0 && (
                <>
                  <FieldRow label={t("panel.placementOptimizer.netEdit", { net: selectedNet })}>
                    <SelectField
                      className="eda-net-class"
                      label={t("panel.placementOptimizer.netEdit", { net: selectedNet })}
                      value={netKindOf(selectedNet)}
                      onChange={(c) => setNetRule(selectedNet, { kind: c === "normal" ? "signal" : c })}
                      options={(["normal", "noisy", "sensitive"] as const).map((c) => ({
                        value: c,
                        label: t(`panel.placementOptimizer.netClass.${c}`),
                      }))}
                    />
                  </FieldRow>
                  <label title={t("panel.placementOptimizer.criticalityTitle")}>
                    <span>
                      {t("panel.placementOptimizer.criticalityLabel")}{" "}
                      {(netLayoutRule(selectedNet)?.criticality ?? 0.5).toFixed(1)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={netLayoutRule(selectedNet)?.criticality ?? 0.5}
                      onChange={(e) => setNetRule(selectedNet, { criticality: Number(e.target.value) })}
                    />
                  </label>
                  {netKindOf(selectedNet) === "noisy" && (
                    <label title={t("panel.placementOptimizer.currentTitle")}>
                      {t("panel.placementOptimizer.currentLabel")}
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        value={netLayoutRule(selectedNet)?.current ?? 1}
                        onChange={(e) => Number(e.target.value) > 0 && setNetRule(selectedNet, { current: Number(e.target.value) })}
                      />
                    </label>
                  )}
                </>
              )}
              <div className="muted" title={t("panel.placementOptimizer.countsTitle")}>
                {optimizerCounts}
              </div>
            </InspectorSection>

            <InspectorSection title={t("panel.bom.title")} id="bom" defaultOpen={false}>
            <BomPanel
              accountServices={accountServices}
              opRoot={() => shellRef.current?.closest<HTMLElement>("[data-op-root]") ?? null}
              footprints={(docRef.current?.footprints() ?? []).map((f) => ({
                ref: f.ref,
                value: f.value,
                libId: f.libId,
                ipn: f.properties["CommandAGI IPN"],
                manufacturer: f.properties.Manufacturer,
                mpn: f.properties.MPN,
                properties: f.properties,
              }))}
              boardName={name}
              fileId={fileId}
              onExportCsv={() => {
                const d = docRef.current;
                if (!d) return;
                onExport(exportBom(d), `${name.replace(/\.[^.]+$/, "")}-bom.csv`, "text/csv");
                setToast({ msg: t("toast.bomCsvSaved"), kind: "info" });
              }}
              onExportArtifact={onExport}
              listFiles={listFiles}
              onSetIdentity={
                canEdit
                  ? (refs, identity) => {
                      const doc = docRef.current;
                      if (!doc || !canEdit) return;
                      const refSet = new Set(refs);
                      const targets = doc
                        .footprints()
                        .filter((footprint) => refSet.has(footprint.ref));
                      const before = targets.map((footprint) => ({
                        id: footprint.id,
                        ipn: footprint.properties["CommandAGI IPN"] ?? "",
                        manufacturer: footprint.properties.Manufacturer ?? "",
                        mpn: footprint.properties.MPN ?? "",
                      }));
                      act("Set BOM identity", (d) => {
                        for (const footprint of targets) {
                          d.setFootprintProperty(footprint.id, "CommandAGI IPN", identity.ipn);
                          d.setFootprintProperty(footprint.id, "Manufacturer", identity.manufacturer);
                          d.setFootprintProperty(footprint.id, "MPN", identity.mpn);
                        }
                      });
                      setToast({
                        msg: t("toast.bomIdentityUpdated", { refs: refs.join(", ") }),
                        kind: "info",
                      });
                    }
                  : undefined
              }
              onSetOffers={
                canEdit
                  ? (refs, offers, alternates, need) => {
                      const doc = docRef.current;
                      if (!doc || !canEdit) return;
                      const refSet = new Set(refs);
                      const targets = doc
                        .footprints()
                        .filter((footprint) => refSet.has(footprint.ref));
                      // A part states each offer as two fields, `<name> Part` and `<name> Terms` (docs/formats.md §
                      // logistics): every one of them is written as a whole, so a renamed supplier leaves no stale
                      // field, and the row's parts take one edit.
                      const next = new Map(supplierForms(offers, alternates, need));
                      // A part that already states these offers is not written again: a field left unchanged is no edit.
                      const changed = targets.filter((footprint) => {
                        const was = supplierFields(Object.entries(footprint.properties).map(([name, value]) => ({ name, value })));
                        return !(was.length === next.size && [...next].every(([name, value]) => footprint.properties[name] === value));
                      });
                      if (!changed.length) return;
                      act("Set BOM offers", (d) => {
                        for (const footprint of changed) {
                          const was = supplierFields(Object.entries(footprint.properties).map(([name, value]) => ({ name, value })));
                          for (const name of was) if (!next.has(name)) d.setFootprintProperty(footprint.id, name, "");
                          for (const [name, value] of next) d.setFootprintProperty(footprint.id, name, value);
                        }
                      });
                      setToast({
                        msg: t("toast.bomOffersUpdated", { refs: refs.join(", ") }),
                        kind: "info",
                      });
                    }
                  : undefined
              }
            />
            </InspectorSection>
            <BodiesPanel
              components={(docRef.current?.footprints() ?? [])
                .filter((f) => f.ref)
                .map((f) => ({ ref: f.ref, ...(f.properties["CommandAGI IPN"] ? { partNumber: f.properties["CommandAGI IPN"] } : {}) }))}
              readSibling={readSibling}
              listFiles={listFiles}
            />
          </div>,
        )}
      </div>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="stat-row">
      <span className="k">{k}</span>
      <span className="v">{v}</span>
    </div>
  );
}
