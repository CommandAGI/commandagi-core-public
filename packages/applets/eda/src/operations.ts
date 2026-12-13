/**
 * THE CIRCUIT EDITOR'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md).
 *
 * A board operation runs an engine over the board (the zone filler, the design rule check, the layout's placer and
 * router). What it takes is declared once, as the engine's options type in `lib/model/board-operations.ts`
 * (`FillOptions`, `DrcOptions` …) or `lib/layout/options.ts`; its JSON Schema is generated from that type
 * (`*.schemas.json`, scripts/workbench/schemas.mjs). The op panel's form, the agent tool (`pcb_<id>`, tools.ts) and the
 * Worker's handler all read it.
 *
 * Pure: no React. The api Worker runs an operation on the board it loaded; the editor runs it on its own board, each
 * edit one step of its history (`EdaOperationContext.edit`). The output operations (fabricate, plot) write their files
 * beside the board in the editor and return them to an agent.
 *
 * A schematic operation runs on the circuit the schematic declares (an analysis, a source's excitation, a new board,
 * a part's footprint, copper on CAD faces). What it takes is declared in the model module that performs it
 * (`model/schematic/operations.ts` names them all; `operations.schemas.json` beside it). Its agent tool is `sch_<id>`.
 */
import { defineOperation, defineTool, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import type { GraphNode, OpGraph } from "@commandagi/document/graph";
import schemas from "./lib/model/board-operations.schemas.json";
import sheetSchemas from "./model/schematic/operations.schemas.json";
import { analyzeSheet, editSourceExcitation, excitationOf, excitationOptions, sheetSources, type ExcitationOptions, type SheetAnalysis } from "./model/schematic/analysis";
import type { AssemblyRules } from "@commandagi/world/assembly-house.js";
import { guardedByAssembly } from "./model/assembly-rules";
import { assignFootprint, createBoard, type AssignFootprintOptions, type CreateBoardOptions } from "./model/schematic/board-authoring";
import { pinMap } from "./model/pin-map";
import { assignDriveFootprint, type LibraryFootprintOptions, type PinsOptions } from "./model/schematic/operations";
import { ercReport, type ErcOptions } from "./model/schematic/erc";
import { circuitLogistics, type LogisticsOptions } from "./model/logistics";
import { drcReport } from "./model/drc-report";
import { checkSurfaceBoard, readSurfaceStack, setSurfaceStack, type SurfaceCheckOptions, type SurfaceStackInput } from "./model/surface-authoring";
import { readParts } from "./model/circuit";
import {
  fabricateBoard,
  modelBoard,
  plotBoard,
  routeBoardDiffPair,
  tuneBoardTrack,
  withOfferOverride,
  type DiffPairOptions,
  type DrcOptions,
  type FabricateOptions,
  type FillOptions,
  type KicadExportOptions,
  type Model3dOptions,
  type OfferOverride,
  type OfferOverrideOptions,
  type OutputFile,
  type PlotOptions,
  type TuneLengthOptions,
} from "./lib/model/board-operations";
import { pathLength } from "./lib/engine/length-tune";
import { textOmissions } from "./lib/export/gerber";
import { fillZones } from "./lib/engine/zone-fill";
import { projectBoard, type DocumentBoard } from "./lib/model/board-view";
import { boardModelFiles } from "./lib/export/board-step";
import { LAYOUT_OPERATIONS } from "./lib/layout/operations";
import { kicadHandoff } from "./lib/layout/kicad";
import en from "../messages/en/editors.eda.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.eda";

/** What a board operation needs from where it runs: the editor's board and history, or the Worker's loaded board. */
export interface EdaOperationContext {
  /** Change the board as one step (the editor's undo history; the Worker saves the board after it). */
  edit<R>(label: string, change: (board: DocumentBoard) => R): R;
  /** Read the board, changing nothing stored. */
  read<R>(look: (board: DocumentBoard) => R): R;
  /** Write the files an output operation makes beside the board (the editor). The Worker returns them instead. */
  save?(files: OutputFile[]): void;
  /** The stem of the output files: the board's name without its extension. Absent: "board". */
  stem?: string;
  /** The board's file, by its path from the opened file's folder (a board in code): a check names it beside a line. */
  file?: string;
  /**
   * The text of a file that was read before the run (`edaOperationReads` names them), by its path from the board's
   * file or its address; null when it was not read. An operation runs in one step, so it reads no file itself.
   */
  text?(path: string): string | null;
  /** The copper layer the editor routes on: where a routing operation starts. */
  layer?: string;
  /** What the editor has selected: what an operation over one element opens with. */
  selected?: { kind: string; id: string };
}

export type EdaOperation = Operation<Params, EdaOperationContext, Record<string, unknown>>;

const group = (g: "checks" | "board" | "output") => `${ROOT}.pcbEditor.toolbar.groups.${g}`;
const options = (name: string) => rootSchema(OPTIONS, name);

function op<P extends object>(o: Omit<Operation<P, EdaOperationContext, Record<string, unknown>>, "label">): EdaOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as EdaOperation;
}

export const EDA_OPERATIONS: readonly EdaOperation[] = [
  op<DrcOptions>({
    id: "drc",
    icon: "ScanLine",
    group: group("checks"),
    readOnly: true,
    params: options("DrcOptions"),
    // Each violation names the code elements it is about (`elements`): the trace, via or pour, and a pad's component.
    // The board's code declares the check's severity and the findings it accepts (`model/declared-checks.ts`). The
    // report is `model/drc-report.ts`'s, which a host's check of a circuit also runs.
    run: (rules, ctx) => ctx.read((board) => ({ ...drcReport(board, rules, { file: ctx.file }) })),
  }),
  op<FillOptions>({
    id: "fillZones",
    icon: "PaintBucket",
    group: group("board"),
    params: options("FillOptions"),
    // A fill is derived from the board, never stored (board-operations.ts): it is drawn and plotted, not saved.
    run: (p, ctx) => ctx.read((board) => ({ ...fillZones(board, p) })),
  }),
  op<DiffPairOptions>({
    id: "diffPair",
    icon: "GitFork",
    group: group("board"),
    params: options("DiffPairOptions"),
    defaults: (ctx) => (ctx.layer ? { layer: ctx.layer } : {}),
    run: (p, ctx) => ctx.edit(`Diff pair ${p.net}/${p.pairNet}`, (board) => routeBoardDiffPair(board, p)),
  }),
  op<TuneLengthOptions>({
    id: "tuneLength",
    icon: "Waves",
    group: group("board"),
    params: options("TuneLengthOptions"),
    // The selected track, five millimetres longer than it is.
    defaults: (ctx) => {
      const id = ctx.selected?.kind === "track" ? ctx.selected.id : undefined;
      const track = id === undefined ? undefined : ctx.read((board) => board.tracks().find((t) => t.id === id));
      return track ? { track: track.id, length: Math.round((pathLength([...track.points]) + 5) * 100) / 100 } : {};
    },
    run: (p, ctx) => ctx.edit("Tune length", (board) => tuneBoardTrack(board, p)),
  }),
  op<FabricateOptions>({
    id: "fabricate",
    icon: "Factory",
    group: group("output"),
    readOnly: true,
    params: options("FabricateOptions"),
    run: (p, ctx) =>
      ctx.read((board) => {
        // The layers hold no text, only its strokes, and ODB++ and IPC-2581 are not written whole (textOmissions): the
        // run names what its files leave out.
        const omitted = [
          ...(p.gerber === false ? [] : textOmissions(board, "gerber")),
          ...(p.odbpp ? textOmissions(board, "odbpp") : []),
          ...(p.ipc2581 ? textOmissions(board, "ipc2581") : []),
        ];
        return { ...written(fabricateBoard(board, p, ctx.stem), ctx), ...(omitted.length ? { omitted } : {}) };
      }),
  }),
  op<PlotOptions>({
    id: "plot",
    icon: "Printer",
    group: group("output"),
    readOnly: true,
    params: options("PlotOptions"),
    run: (p, ctx) => ctx.read((board) => written(plotBoard(board, p, ctx.stem), ctx)),
  }),
  op<Model3dOptions>({
    id: "model3d",
    icon: "Box",
    group: group("output"),
    readOnly: true,
    params: options("Model3dOptions"),
    // The file, and for a STEP what it holds: each part as its own model or as a bounding body, and what is left out.
    run: (p, ctx) =>
      ctx.read((board) => {
        const made = modelBoard(board, p, ctx.stem, ctx.text);
        return { ...written(made.files, ctx), ...(made.report ?? {}) };
      }),
  }),
  op<KicadExportOptions>({
    id: "exportKicad",
    icon: "FolderOutput",
    group: group("output"),
    readOnly: true,
    params: options("KicadExportOptions"),
    // The board as a KiCad project beside it: an engineer opens <stem>.kicad_pro in KiCad.
    run: (p, ctx) =>
      ctx.read((board) => {
        const files = kicadHandoff(board.graph, ctx.stem ?? "board");
        if (!files) throw new Error("the circuit has no board yet: Create board first");
        const kept = p.schematic === false ? files.filter((f) => /\.kicad_(pcb|pro)$/.test(f.name) || f.name === "fp-lib-table") : files;
        return written(kept, ctx);
      }),
  }),
  // The layout loop's steps, driven by the board's constraint model (lib/layout/operations.ts).
  ...(LAYOUT_OPERATIONS as unknown as EdaOperation[]),
];

/**
 * The files an operation reads, each as the places it may be, in the order they are looked for (a path from the
 * board's file, or an address): where it runs reads each one's first place that has it, and gives the text as the
 * context's `text`. The 3D model reads the STEP file of each part's 3D model.
 */
export function edaOperationReads(op: Pick<EdaOperation, "id">, circuit: OpGraph): string[][] {
  if (op.id !== "model3d") return [];
  try {
    return boardModelFiles(projectBoard(circuit));
  } catch {
    // A board that cannot be read is refused by the operation itself, with the reason.
    return [];
  }
}

/** The files an output operation made: written beside the board where the editor runs it, and returned. */
function written(files: OutputFile[], ctx: EdaOperationContext): Record<string, unknown> {
  ctx.save?.(files);
  return { files };
}

export const edaOperation = (id: string): EdaOperation | undefined => EDA_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a board operation: `pcb_<id> { fileId, …its options }`. */
export const EDA_AGENT: AgentSurface = {
  prefix: "pcb",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" } },
    required: ["fileId"],
  },
  note: "Runs on the server over the circuit's board; an operation that changes the board writes it back.",
};

// ── the BOM quote's operation ─────────────────────────────────────────────────────────────────────────────────────

/** What the BOM panel gives its operation: the quote's overrides now, and the quote run again with a new set. */
export interface BomOperationContext {
  overrides: readonly OfferOverride[];
  requote(overrides: OfferOverride[]): Promise<void>;
}

/**
 * The BOM quote is the platform's (`/catalogs/quote`), and an override is one of its arguments. So this operation has
 * a panel and no agent tool of its own (`where: "panel"` below): an agent states `overrides` in its quote request.
 */
export const BOM_OPERATIONS = [
  defineOperation<OfferOverrideOptions, BomOperationContext, Promise<void>>({
    id: "overrideOffer",
    label: `${ROOT}.operations.overrideOffer.label`,
    icon: "Replace",
    group: `${ROOT}.operations.groups.bom`,
    params: options("OfferOverrideOptions"),
    run: (p, ctx) => ctx.requote(withOfferOverride(ctx.overrides, p)),
  }),
] as const;

// ── the schematic's operations ────────────────────────────────────────────────────────────────────────────────────

/** What a schematic operation needs from where it runs: the editor's circuit and history, or the Worker's circuit. */
export interface SheetOperationContext {
  /** The circuit now. */
  graph(): OpGraph;
  /** Change the circuit as one step (the editor's undo history; the Worker saves the circuit after it). */
  edit(change: (graph: OpGraph) => OpGraph): void;
  /** The text of a file by its path from the circuit's file (a footprint in the drive); null when it is absent. */
  readText?(path: string): Promise<string | null>;
  /** The file a declared node is in, by its path from the opened file's folder (a circuit in code); else absent. */
  fileOf?(node: GraphNode): string | undefined;
  /** The part the editor has chosen: what an operation over one part opens with. */
  part?: string;
  /** The source the editor has chosen: the one its excitation panel opens with. */
  source?: string;
  /** The assembly house's rules (setting `eda.assemblyHouse`); an edit that leaves a part outside them is refused. Absent: none apply. */
  assembly?: AssemblyRules | null;
}

export type SheetOperation = Operation<Params, SheetOperationContext, Record<string, unknown> | Promise<Record<string, unknown>>>;

const SHEET_OPTIONS = sheetSchemas as unknown as SchemaDocument;
const sheetGroup = (g: "checks" | "simulation" | "board" | "surface") => `${ROOT}.operations.groups.${g}`;

function sheetOp<P extends object>(o: Omit<Operation<P, SheetOperationContext, Record<string, unknown> | Promise<Record<string, unknown>>>, "label" | "params"> & { options: string }): SheetOperation {
  const { options: root, ...rest } = o;
  return defineOperation({ ...rest, params: rootSchema(SHEET_OPTIONS, root), label: `${ROOT}.operations.${o.id}.label` }) as unknown as SheetOperation;
}

/** The reference of a part (R1), for a result an agent reads. */
const refOf = (graph: OpGraph, id: string) => readParts(graph).find((p) => p.node.id === id)?.params.ref ?? id;

export const SHEET_OPERATIONS: readonly SheetOperation[] = [
  // The electrical rule check: this repository's rules over the netlist the circuit states (model/schematic/erc.ts).
  // The sheet's Run ERC button runs it; it has no form of its own.
  sheetOp<ErcOptions>({
    id: "erc",
    icon: "ShieldCheck",
    group: sheetGroup("checks"),
    readOnly: true,
    form: false,
    options: "ErcOptions",
    run: (p, ctx) => ercReport(ctx.graph(), p, ctx.fileOf),
  }),
  // The logistics checks the circuit declares (sourcing, process, assembly …) and its roll-up: cost at quantities and
  // the critical path (model/logistics.ts, docs/formats.md § logistics). The sheet's checks panel runs it beside the ERC.
  sheetOp<LogisticsOptions>({
    id: "logistics",
    icon: "Truck",
    group: sheetGroup("checks"),
    readOnly: true,
    form: false,
    options: "LogisticsOptions",
    run: (p, ctx) => ({ ...circuitLogistics(ctx.graph(), p) }),
  }),
  // The part's pins with the net on each and the GPIO its name says (model/pin-map.ts): the table a firmware takes its pins from.
  sheetOp<PinsOptions>({
    id: "pins",
    icon: "Cable",
    group: sheetGroup("checks"),
    readOnly: true,
    options: "PinsOptions",
    run: (p, ctx) => ({ ...pinMap(ctx.graph(), refOf(ctx.graph(), p.part)) }),
  }),
  sheetOp<SheetAnalysis>({
    id: "analyze",
    icon: "Activity",
    group: sheetGroup("simulation"),
    readOnly: true,
    options: "SheetAnalysis",
    run: (p, ctx) => ({ ...analyzeSheet(ctx.graph(), p) }),
  }),
  sheetOp<ExcitationOptions>({
    id: "excitation",
    icon: "AudioWaveform",
    group: sheetGroup("simulation"),
    options: "ExcitationOptions",
    when: (ctx) => sheetSources(ctx.graph()).length > 0,
    // The given source's excitation as it is (a call's, the panel's choice), else the selected source's, else the
    // first source's. Choosing another source in the panel shows its levels.
    defaults: (ctx, given) => {
      const graph = ctx.graph();
      const sources = sheetSources(graph);
      const id = [given?.source, ctx.source, sources[0]?.node.id].find((s) => s && sources.some((p) => p.node.id === s));
      return id ? excitationOptions(graph, id) : {};
    },
    defaultsFrom: ["source"],
    run: (p, ctx) => {
      ctx.edit((graph) => editSourceExcitation(graph, p.source, excitationOf(p)));
      return { source: refOf(ctx.graph(), p.source) };
    },
  }),
  sheetOp<CreateBoardOptions>({
    id: "createBoard",
    icon: "CircuitBoard",
    group: sheetGroup("board"),
    options: "CreateBoardOptions",
    when: (ctx) => !ctx.graph().nodes.board,
    run: (p, ctx) => {
      const { width = 40, height = 30 } = p;
      ctx.edit((graph) => createBoard(graph, width, height, p.coreThickness, p.copperThickness));
      return { width, height, thickness: p.coreThickness + 2 * p.copperThickness };
    },
  }),
  sheetOp<AssignFootprintOptions>({
    id: "assignFootprint",
    icon: "Cpu",
    group: sheetGroup("board"),
    options: "AssignFootprintOptions",
    run: (p, ctx) => {
      const footprint = p.footprint ?? "smd-0805";
      ctx.edit((graph) => guardedByAssembly(graph, ctx.assembly, refOf(graph, p.part), (g) => assignFootprint(g, p.part, footprint)));
      return { part: refOf(ctx.graph(), p.part), footprint };
    },
  }),
  sheetOp<LibraryFootprintOptions>({
    id: "libraryFootprint",
    icon: "Library",
    group: sheetGroup("board"),
    options: "LibraryFootprintOptions",
    when: (ctx) => !!ctx.readText,
    run: async (p, ctx) => {
      if (!ctx.readText) throw new Error("This circuit's folder cannot be read here.");
      const text = await ctx.readText(p.file.trim());
      if (text == null) throw new Error(`${p.file} was not found.`);
      ctx.edit((graph) => assignDriveFootprint(graph, p, text));
      return { part: refOf(ctx.graph(), p.part), file: p.file.trim() };
    },
  }),
  sheetOp<SurfaceStackInput>({
    id: "surfaceStack",
    icon: "Layers",
    group: sheetGroup("surface"),
    options: "SurfaceStackInput",
    defaults: (ctx) => readSurfaceStack(ctx.graph()) ?? {},
    run: (p, ctx) => {
      ctx.edit((graph) => setSurfaceStack(graph, p));
      return { thickness: p.substrateThicknessMm + p.copperThicknessMm };
    },
  }),
  sheetOp<SurfaceCheckOptions>({
    id: "surfaceCheck",
    icon: "ScanLine",
    group: sheetGroup("surface"),
    readOnly: true,
    options: "SurfaceCheckOptions",
    run: (p, ctx) => {
      const violations = checkSurfaceBoard(ctx.graph(), p.clearance ?? 0.2);
      return { count: violations.length, violations };
    },
  }),
];

export const sheetOperation = (id: string): SheetOperation | undefined => SHEET_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a schematic operation: `sch_<id> { fileId, …its options }`. */
export const SHEET_AGENT: AgentSurface = {
  prefix: "sch",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: EDA_AGENT.target,
  note: "Runs on the server over the circuit the schematic declares; an operation that changes the circuit writes it back.",
};

// ── the tools ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Each editor's modal tools: the PCB editor, the attached KiCad schematic, the schematic sheet, the board placement
// and the CAD faces. A tool's options are
// settings.json keys `eda.tools.<tool>.<option>`; an option of the open document (a net, a layer of this board, the
// text the next click places: `x-pick` or `x-document`) is held by the editor and is no setting.

const tool = (id: string, options: Record<string, JsonSchema>, extra: { icon?: string; shortcut?: string } = {}) =>
  defineTool({ app: "eda", id, label: `${ROOT}.tools.${id}.label`, ...extra, options: { type: "object", properties: options } });

const millimetres = (values: readonly number[], fallback: number): JsonSchema => ({ type: "number", enum: values, "x-unit": "mm", "x-widget": "select", default: fallback });
/** The snap grid of the board's tools. */
const PCB_GRID = millimetres([0.05, 0.1, 0.635, 1.27], 0.1);
/** The snap grid of the schematic's tools: KiCad's 50 and 100 mil. */
const SCH_GRID = millimetres([1.27, 2.54], 1.27);
const NET: JsonSchema = { type: "string", "x-pick": "net", default: "" };

/** The track widths the Track tool offers, in millimetres. */
export const TRACK_WIDTHS: readonly number[] = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.8, 1];
/**
 * The widths the Track tool offers on a net whose class asks for `classWidth` mm: the class width and every wider
 * choice. A narrower width is not offered, for the class would overrule it (decided 2026-10-24); a width typed by hand
 * is still overruled, and the options bar says so.
 */
export const trackWidthsFor = (classWidth: number | undefined): number[] =>
  classWidth === undefined ? [...TRACK_WIDTHS] : [...new Set([classWidth, ...TRACK_WIDTHS.filter((w) => w > classWidth)])].sort((a, b) => a - b);

/** The board editor's tools. */
export const PCB_TOOLS = {
  select: tool("select", { grid: PCB_GRID }, { icon: "MousePointer2" }),
  move: tool("move", { grid: PCB_GRID }, { icon: "Move", shortcut: "M" }),
  track: tool(
    "track",
    {
      layer: { type: "string", "x-pick": "layer", default: "F.Cu" },
      net: NET,
      width: millimetres(TRACK_WIDTHS, 0.2),
      // The angles a drawn track takes (`/` steps through them while routing).
      angle: { type: "string", enum: ["90", "45", "free", "arc"], default: "90" },
      // Push other copper aside while routing instead of stopping at it.
      shove: { type: "boolean", default: false },
      grid: PCB_GRID,
    },
    { icon: "Route", shortcut: "X" },
  ),
  via: tool("via", { net: NET, grid: PCB_GRID }, { icon: "CircleDot", shortcut: "V" }),
  // A copper zone (KiCad's zone, the board code's `<pour>`): each click is a corner of its outline. Its clearance
  // and priority are the zone's own settings, written with it as KiCad's zone forms.
  zone: tool(
    "zone",
    {
      layer: { type: "string", "x-pick": "layer", default: "F.Cu" },
      net: NET,
      clearance: { type: "number", "x-unit": "mm", minimum: 0, "x-step": 0.05, default: 0.3 },
      priority: { type: "integer", minimum: 0, "x-document": true, default: 0 },
      grid: PCB_GRID,
    },
    { icon: "Pentagon" },
  ),
  footprint: tool("footprint", { grid: PCB_GRID }, { icon: "Cpu" }),
  line: tool(
    "line",
    {
      layer: { type: "string", "x-pick": "layer", default: "Edge.Cuts" },
      width: { type: "number", "x-unit": "mm", exclusiveMinimum: 0, "x-step": 0.05, default: 0.15 },
      grid: PCB_GRID,
    },
    { icon: "PenLine" },
  ),
  text: tool(
    "text",
    {
      layer: { type: "string", "x-pick": "layer", default: "F.SilkS" },
      text: { type: "string", "x-document": true, default: "" },
      size: { type: "number", "x-unit": "mm", exclusiveMinimum: 0, "x-step": 0.1, default: 1 },
      grid: PCB_GRID,
    },
    { icon: "Type" },
  ),
  dimension: tool("dimension", { grid: PCB_GRID }, { icon: "PencilRuler" }),
  measure: tool("measure", {}, { icon: "Ruler" }),
  delete: tool("delete", {}, { icon: "Trash2" }),
};

/** The attached KiCad schematic's tools. */
export const SCH_TOOLS = {
  select: tool("sch-select", { grid: SCH_GRID }, { icon: "MousePointer2" }),
  wire: tool("sch-wire", { grid: SCH_GRID }, { icon: "Spline" }),
  label: tool("sch-label", { name: { type: "string", "x-document": true, default: "" }, grid: SCH_GRID }, { icon: "Tag" }),
  junction: tool("sch-junction", { grid: SCH_GRID }, { icon: "CircleDot" }),
  symbol: tool("sch-symbol", { symbol: { type: "string", "x-pick": "symbol", default: "" }, grid: SCH_GRID }, { icon: "Cpu" }),
  power: tool(
    "sch-power",
    { net: { type: "string", enum: ["GND", "+3V3", "+5V", "VCC", "+12V"], "x-widget": "select", default: "GND" }, grid: SCH_GRID },
    { icon: "Zap" },
  ),
  delete: tool("sch-delete", {}, { icon: "Trash2" }),
};

/** The schematic sheet's tools (KiCad's schematic keys where it has one). A gesture lands on a pin: no grid. */
export const SHEET_TOOLS = {
  select: tool("sheet-select", {}, { icon: "MousePointer2", shortcut: "Escape" }),
  wire: tool("sheet-wire", {}, { icon: "Spline", shortcut: "W" }),
  junction: tool("sheet-junction", {}, { icon: "GitCommitHorizontal", shortcut: "J" }),
  symbol: tool(
    "sheet-symbol",
    { part: { type: "string", "x-pick": "part", default: "" }, unit: { type: "integer", "x-document": true, minimum: 1, default: 1 } },
    { icon: "Component", shortcut: "A" },
  ),
  netlabel: tool("sheet-netlabel", { name: { type: "string", "x-document": true, default: "" } }, { icon: "Tag", shortcut: "L" }),
  pan: tool("sheet-pan", {}, { icon: "Hand" }),
};

const PART: JsonSchema = { type: "string", "x-pick": "part", default: "" };
/** A quarter turn of the part the next click places. */
const QUARTER_TURNS: JsonSchema = { type: "number", enum: [0, 90, 180, 270], "x-unit": "°", "x-document": true, default: 0 };

/** The board placement's tool (the schematic's "Place on board"): each click puts the chosen part on the board. */
export const PLACEMENT_TOOLS = {
  place: tool(
    "board-place",
    { part: PART, rotation: QUARTER_TURNS, side: { type: "string", enum: ["top", "bottom"], "x-document": true, default: "top" } },
    { icon: "Cpu" },
  ),
};

/** The tools of copper on CAD faces (the Surfaces view). */
export const SURFACE_TOOLS = {
  faces: tool("surface-faces", {}, { icon: "BoxSelect" }),
  place: tool("surface-place", { part: PART, rotation: { type: "number", "x-unit": "°", "x-document": true, default: 0 } }, { icon: "Cpu" }),
  route: tool("surface-route", { width: { type: "number", "x-unit": "mm", exclusiveMinimum: 0, "x-step": 0.05, default: 0.25 } }, { icon: "Route" }),
};

export const EDA_TOOLS = [
  ...Object.values(PCB_TOOLS),
  ...Object.values(SCH_TOOLS),
  ...Object.values(SHEET_TOOLS),
  ...Object.values(PLACEMENT_TOOLS),
  ...Object.values(SURFACE_TOOLS),
];

/**
 * What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations): the
 * board's operations and the schematic's, each with its own agent surface, and the BOM quote's (a panel only); the
 * tools are the app's.
 */
export const DECLARED = [
  { operations: EDA_OPERATIONS, tools: EDA_TOOLS, agent: EDA_AGENT },
  { operations: SHEET_OPERATIONS, tools: [], agent: SHEET_AGENT },
  { operations: BOM_OPERATIONS, tools: [], agent: EDA_AGENT, where: "panel" },
];
