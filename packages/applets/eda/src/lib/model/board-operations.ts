/**
 * THE BOARD OPERATIONS, ON THE DOCUMENT — the callers that close the loop this arc opened.
 *
 * ── WHY A MODEL WITH TESTS AND NO CALLER IS NOT A MIGRATION ───────────────────────────────────────
 *
 * `lib/model/board-view.ts` projects the document and the twelve tools read it, but until something
 * in the PRODUCT calls them that way the round trip is still what ships. This is that something: one
 * entry point per board operation, taking the circuit document and returning the document.
 *
 * KiCad text is crossed only when a person imports or exports a file, never by a board operation.
 *
 * ── AND A FILL IS NOT AN EDIT ─────────────────────────────────────────────────────────────────────
 *
 * {@link fillBoardZones} returns the document UNCHANGED and hands back the realised copper as a
 * value. That is not an omission: a fill is derived from the outline, the net, the clearances and
 * every other piece of copper on the board, so storing it would be a second account of the copper —
 * the one W5 measured at 23 `filled_polygon` forms and 1,398,928 bytes against four modelled points,
 * and dropped at the exchange boundary. KiCad's own format stores it and KiCad discards it on every
 * edit for exactly that reason. Anything that needs filled copper (the Gerber writer, the canvas)
 * asks for it, which is why {@link fabricateBoard} fills before it plots.
 *
 * PURE: a graph in, a graph and a report out. No IO.
 */

import { runDrc, type DrcRules } from "../engine/drc";
import { fillZones, type FillOptions, type FillReport } from "../engine/zone-fill";
import { exportGerbers } from "../export/gerber";
import { exportDrill } from "../export/excellon";
import { exportBom } from "../export/bom";
import { exportFabNotes } from "../export/fab-notes";
import { exportPickPlace } from "../export/pickplace";
import { exportJlcpcbBom, exportJlcpcbCpl, exportPcbwayBom } from "../export/assembly-files";
import { exportGerberJob } from "../export/gerber-job";
import { drillMapSvg } from "../export/drill-map";
import { exportIpc2581 } from "../export/ipc2581";
import { exportOdbpp } from "../export/odbpp";
import { plotPcbSvg } from "../export/plot-pcb";
import { exportObj } from "../export/model3d";
import { boardStep, type BoardStepReport } from "../export/board-step";
import { boardDesignRules } from "../layout/checks";
import type { ZoneSettings } from "./kicad-forms";
import type { Pt } from "../core/geometry";
import type { RuleViolation, ZoneView } from "./types";
import { projectBoard, type BoardView, type DocumentBoard, type RouteContact } from "./board-view";
import { routeDiffPair } from "../engine/diffpair";
import { meander, pathLength } from "../engine/length-tune";
import type { OpGraph } from "@commandagi/document/graph";
import { hasSheet } from "../../model/schematic/sheet";

/** Every rule, checked against the document's own board. Read-only. */
export function checkBoardRules(graph: OpGraph, rules?: Partial<DrcRules>): RuleViolation[] {
  return runDrc(projectBoard(graph), rules);
}

/** One zone's realised copper, on one layer. */
export interface ZoneFill {
  /** The `eda.conductor` node id of the pour. */
  zone: string;
  layer: string;
  pts: Pt[];
}

export interface BoardFillResult {
  report: FillReport;
  /** The realised copper, as a VALUE. The document is unchanged — see this module's header. */
  fills: ZoneFill[];
}

/**
 * FILL EVERY POUR, and return what the copper actually became.
 *
 * The document is not edited and none of this is stored. Callers that draw or plot copper pass the
 * board on rather than re-reading the file.
 */
export function fillBoardZones(graph: OpGraph, options: FillOptions = {}): BoardFillResult {
  const board = projectBoard(graph);
  const report = fillZones(board, options);
  return { report, fills: fillsOf(board.zones()) };
}

function fillsOf(zones: readonly ZoneView[]): ZoneFill[] {
  const out: ZoneFill[] = [];
  for (const zone of zones) {
    for (const filled of zone.filledPolygons) {
      out.push({ zone: zone.id, layer: filled.layer, pts: filled.pts });
    }
  }
  return out;
}

/**
 * ADD ONE TRACK, as a two-point run bound to the net it names, with the contacts its ends land on.
 *
 * The net must already EXIST. A track cannot bring a net into being by naming one: connectivity is
 * the `pins` fan-in of a net node and copper says nothing about it (L3), so `ensureNet` refuses a
 * name the document does not carry rather than minting an empty net that looks connected.
 */
export function addBoardTrack(
  graph: OpGraph,
  track: { points: readonly [Pt, Pt]; widthMm: number; layer: string; net?: string },
): { graph: OpGraph; net: number } {
  const board = projectBoard(graph);
  requireCopperLayer(board, track.layer);
  const net = track.net ? board.ensureNet(track.net) : 0;
  addLandedRun(board, track.points, track.widthMm, track.layer, net);
  return { graph: board.graph, net };
}

/** Add one via barrel through the copper layers it names. */
export function addBoardVia(
  graph: OpGraph,
  via: { at: Pt; size: number; drill: number; layers: string[]; net?: string },
): { graph: OpGraph; net: number } {
  const board = projectBoard(graph);
  for (const layer of via.layers) requireCopperLayer(board, layer);
  const net = via.net ? board.ensureNet(via.net) : 0;
  board.addVia(via.at, via.size, via.drill, via.layers, net);
  return { graph: board.graph, net };
}

function requireCopperLayer(board: DocumentBoard, layer: string): void {
  const copper = board.copperLayers();
  if (copper.includes(layer)) return;
  throw new Error(
    `"${layer}" is not a copper layer on this board. Copper can only be placed on a layer the board's ` +
      `layer table declares as copper; it has ${copper.length ? copper.join(", ") : "none"}.`,
  );
}

/** What choosing another offer for one line of a quoted BOM takes (its op panel: app-eda operations.ts). */
export interface OfferOverrideOptions {
  /** The BOM line whose offer changes. @pick bomLine */
  line: string;
  /** The offer that replaces the one the quote chose. @pick offer */
  offer: string;
  /**
   * Why this offer (an allocation, an approved vendor, a packaging). It is saved in the BOM lock for reviewers and
   * later builds.
   * @pattern \S
   */
  reason: string;
}

/** One override of a BOM quote, as the quote route takes it (`/catalogs/quote` `overrides`). */
export interface OfferOverride {
  lineId: string;
  offerId: string;
  reason: string;
}

/** The overrides of a quote after one more: a line has at most one. */
export function withOfferOverride(overrides: readonly OfferOverride[], o: OfferOverrideOptions): OfferOverride[] {
  return [...overrides.filter((held) => held.lineId !== o.line), { lineId: o.line, offerId: o.offer, reason: o.reason.trim() }];
}

/** A file an output operation makes: written beside the board by the editor, returned as text to an agent. */
export interface OutputFile {
  name: string;
  content: string;
  contentType?: string;
}

/** What fabrication writes: each output is a switch. */
export interface FabricateOptions {
  /** The Gerber layers (RS-274X), one file per layer. @default true */
  gerber?: boolean;
  /** The Excellon drill files. @default true */
  drill?: boolean;
  /** The bill of materials, as CSV. @default true */
  bom?: boolean;
  /** The pick-and-place positions, as CSV. @default true */
  pickplace?: boolean;
  /** The fab notes (`<stem>-fab.md`): the board's layers, thickness and copper, and its `<fab>`, when it states one. @default true */
  fabNotes?: boolean;
  /** The Gerber job file. @default false */
  gerberJob?: boolean;
  /** The drill map, as SVG. @default false */
  drillMap?: boolean;
  /** The board as IPC-2581 XML. @default false */
  ipc2581?: boolean;
  /** The board as ODB++. @default false */
  odbpp?: boolean;
  /** JLCPCB's assembly BOM and placement file (`<stem>-jlcpcb-bom.csv`, `<stem>-jlcpcb-cpl.csv`), in its documented columns. @default false */
  jlcpcb?: boolean;
  /** PCBWay's assembly BOM (`<stem>-pcbway-bom.csv`), in its documented columns. @default false */
  pcbway?: boolean;
}

/**
 * THE MANUFACTURING ARTIFACTS, PLOTTED FROM THE DOCUMENT. `stem` names the files (`<stem>-F_Cu.gbr`).
 *
 * **The zones are filled first, and that is not a convenience.** The document does not store a fill
 * (see the header), so plotting without one would emit every pour as an empty outline — a board that
 * fabricates with no ground plane, silently. KiCad refuses to plot against a stale fill for the same
 * reason; here there is no stale fill to refuse, only one that has not been computed yet.
 */
export function fabricateBoard(board: DocumentBoard, options: FabricateOptions = {}, stem = "board"): OutputFile[] {
  fillZones(board, {});
  const on = (k: keyof FabricateOptions, byDefault: boolean) => options[k] ?? byDefault;
  const named = (files: { name: string; content: string }[]) => files.map((f) => ({ name: f.name.replace(/^board/, stem), content: f.content }));
  const out: OutputFile[] = [];
  if (on("gerber", true)) out.push(...named(exportGerbers(board)));
  if (on("drill", true)) out.push(...named(exportDrill(board)));
  if (on("bom", true)) out.push({ name: `${stem}-bom.csv`, content: exportBom(board), contentType: "text/csv" });
  // What is ordered: the board's own facts and its <fab> (docs/formats.md § logistics); a board with no <fab> has none.
  const notes = exportFabNotes(board);
  if (notes && on("fabNotes", true)) out.push({ name: `${stem}-fab.md`, content: notes, contentType: "text/markdown" });
  if (on("pickplace", true)) out.push({ name: `${stem}-pos.csv`, content: exportPickPlace(board), contentType: "text/csv" });
  if (on("gerberJob", false)) out.push({ name: `${stem}.gbrjob`, content: exportGerberJob(board) });
  if (on("drillMap", false)) out.push({ name: `${stem}-drill-map.svg`, content: drillMapSvg(board), contentType: "image/svg+xml" });
  if (on("ipc2581", false)) out.push({ name: `${stem}.xml`, content: exportIpc2581(board), contentType: "application/xml" });
  if (on("odbpp", false)) out.push(...exportOdbpp(board).map((f) => ({ name: `${stem}-odb/${f.name}`, content: f.content })));
  if (on("jlcpcb", false)) {
    out.push({ name: `${stem}-jlcpcb-bom.csv`, content: exportJlcpcbBom(board), contentType: "text/csv" });
    out.push({ name: `${stem}-jlcpcb-cpl.csv`, content: exportJlcpcbCpl(board), contentType: "text/csv" });
  }
  if (on("pcbway", false)) out.push({ name: `${stem}-pcbway-bom.csv`, content: exportPcbwayBom(board), contentType: "text/csv" });
  if (!out.length) throw new Error("choose at least one output");
  return out;
}

/** What a board plot draws. */
export interface PlotOptions {
  /** The layers drawn (default: every copper, silkscreen and edge layer). @pick layer */
  layers?: string[];
  /** Draw on a dark background. @default true */
  dark?: boolean;
}

/** THE BOARD AS A VECTOR PLOT (SVG, physical millimetres), its pours filled as fabrication fills them. */
export function plotBoard(board: DocumentBoard, options: PlotOptions = {}, stem = "board"): OutputFile[] {
  fillZones(board, {});
  return [{ name: `${stem}.svg`, content: plotPcbSvg(board, options), contentType: "image/svg+xml" }];
}

/** What the KiCad hand-off writes beside the board (`lib/layout/kicad.ts` `kicadHandoff`). */
export interface KicadExportOptions {
  /** The schematic, its symbol library and the library tables beside the board and its project. @default true */
  schematic?: boolean;
}

/** What the board's 3D model is written as. */
export interface Model3dOptions {
  /**
   * The file: STEP (an assembly of solids: the board with its holes, and a body per part) or OBJ (a mesh of the
   * board without its holes, its pads and a box per part).
   * @default "step"
   */
  format?: "step" | "obj";
}

/**
 * THE BOARD AS A 3D MODEL beside the board: `<stem>.step` or `<stem>.obj`. `model` reads a part's 3D model file by
 * its path from the board's file (STEP only). The report is the STEP's: which body is a part's model and which is a
 * bounding body, and what the file leaves out.
 */
export function modelBoard(board: BoardView, options: Model3dOptions = {}, stem = "board", model?: (path: string) => string | null): { files: OutputFile[]; report?: BoardStepReport } {
  if (options.format === "obj") return { files: [{ name: `${stem}.obj`, content: exportObj(board), contentType: "model/obj" }] };
  const made = boardStep(board, { name: stem, ...(model ? { model } : {}) });
  return { files: [{ name: `${stem}.step`, content: made.text, contentType: "model/step" }], report: made.report };
}

// ── the board operations' options (app-eda operations.ts declares an operation over each) ──────────────────────────

/** What a design rule check takes: any rule given replaces the board's (else the defaults). */
export type DrcOptions = Partial<DrcRules>;
export type { FillOptions };

/** What differential pair routing takes. */
export interface DiffPairOptions {
  /** The first net of the pair. @pick net */
  net: string;
  /** The second net of the pair. @pick net */
  pairNet: string;
  /** The copper layer (default: the board's first copper layer). @pick layer */
  layer?: string;
  /** The track width (default: the wider of the two nets' rules, else 0.2). @unit mm @step 0.05 @exclusiveMinimum 0 */
  width?: number;
  /** The centre-to-centre spacing of the two tracks (default: width + 0.2). @unit mm @step 0.05 @exclusiveMinimum 0 */
  gap?: number;
}

/** What length tuning takes. */
export interface TuneLengthOptions {
  /** The track to lengthen. @pick track */
  track: string;
  /** The length it is to have. @unit mm @exclusiveMinimum 0 */
  length: number;
  /** How far the meanders swing out (default: up to 2). @unit mm @exclusiveMinimum 0 */
  amplitude?: number;
}

/**
 * What the two ends of a new run land on (a pad, a via, a point of a track of its net), as its contacts. A run on an
 * authored sheet's board is on a net only through what its ends land on: a run that names nothing has no net.
 */
export function endContacts(board: DocumentBoard, points: readonly Pt[], layer: string, net: number): RouteContact[] {
  const at = landing(board, layer, net);
  const out: RouteContact[] = [];
  const first = at(points[0]!);
  const last = points.length > 1 ? at(points[points.length - 1]!) : undefined;
  if (first) out.push({ point: 0, contact: first });
  if (last) out.push({ point: points.length - 1, contact: last });
  return out;
}

/** What a point of new copper of `net` on `layer` lands on: a pad, a via or a point of a track of that net there. */
function landing(board: DocumentBoard, layer: string, net: number): (p: Pt) => RouteContact["contact"] | undefined {
  const topology = board.routingTopology().points;
  return (p) => topology.find((t) => t.contact && t.net === net && t.layers.includes(layer) && Math.hypot(t.at.x - p.x, t.at.y - p.y) < 1e-6)?.contact;
}

/** What a zone takes beside its outline: its layer, its net by name, and its own settings. */
export interface ZoneOptions extends ZoneSettings {
  layer: string;
  net: string;
}

/**
 * ADD A ZONE. Each corner that lands on a pad, a via or a track point of the zone's net names it, as a track's ends
 * do. On a board whose schematic owns the nets a zone that lands on nothing is refused: it would have no net.
 */
export function addBoardZone(board: DocumentBoard, outline: readonly Pt[], options: ZoneOptions): string {
  requireCopperLayer(board, options.layer);
  const net = options.net ? board.ensureNet(options.net) : 0;
  const at = landing(board, options.layer, net);
  const contacts = outline.flatMap((p, point) => {
    const contact = at(p);
    return contact ? [{ point, contact }] : [];
  });
  if (!contacts.length && hasSheet(board.graph)) throw new TouchesNothingError();
  return board.addPour(outline, [options.layer], net, { clearance: options.clearance, priority: options.priority }, contacts);
}

/** A hand-laid piece of copper that lands on nothing, on a board whose schematic owns the nets: it would have no net. */
export class TouchesNothingError extends Error {
  constructor() {
    super("the copper touches nothing: on a board whose schematic owns the nets, a piece of copper starts or ends on a pad, a via or a track");
  }
}

/**
 * Add a run with the contacts its ends land on. On a board whose schematic owns the nets a run that lands on nothing
 * is refused: it would have no net, and the board's file could not be opened again.
 */
export function addLandedRun(board: DocumentBoard, points: readonly Pt[], width: number, layer: string, net: number): void {
  const contacts = endContacts(board, points, layer, net);
  if (!contacts.length && hasSheet(board.graph)) throw new TouchesNothingError();
  board.addRun(points, width, layer, net, contacts);
}

/** The two pads of a net farthest apart: the ends a pair's track joins. */
function padEnds(board: BoardView, net: number): { a: Pt; b: Pt } {
  const pads: Pt[] = [];
  for (const f of board.footprints()) for (const p of f.pads) if (p.net === net) pads.push({ x: p.at.x, y: p.at.y });
  if (pads.length < 2) throw new Error(`net ${board.netName(net) || net} has fewer than two pads`);
  let best = { a: pads[0]!, b: pads[1]!, d: -1 };
  for (let i = 0; i < pads.length; i++)
    for (let j = i + 1; j < pads.length; j++) {
      const d = Math.hypot(pads[i]!.x - pads[j]!.x, pads[i]!.y - pads[j]!.y);
      if (d > best.d) best = { a: pads[i]!, b: pads[j]!, d };
    }
  return best;
}

function netNumber(board: BoardView, name: string): number {
  for (const [n, net] of board.nets()) if (net === name) return n;
  throw new Error(`the board has no net ${JSON.stringify(name)}`);
}

/** ROUTE A DIFFERENTIAL PAIR: the first net with the router's path search, the second beside it at the gap. */
export function routeBoardDiffPair(board: DocumentBoard, options: DiffPairOptions) {
  const net1 = netNumber(board, options.net);
  const net2 = netNumber(board, options.pairNet);
  if (net1 === net2) throw new Error("a differential pair is two different nets");
  const p1 = padEnds(board, net1);
  const p2 = padEnds(board, net2);
  const classes = boardDesignRules(board.graph);
  const r1 = classes?.ruleForNet(options.net);
  const r2 = classes?.ruleForNet(options.pairNet);
  const width = options.width ?? Math.max(r1?.trackWidth ?? 0.2, r2?.trackWidth ?? 0.2);
  const layer = options.layer ?? board.copperLayers()[0] ?? "F.Cu";
  const res = routeDiffPair(board, p1.a, p1.b, p2.a, p2.b, {
    width,
    gap: options.gap,
    clearance: Math.max(r1?.clearance ?? 0.2, r2?.clearance ?? 0.2),
    layer,
    net1,
    net2,
  });
  if (!res.ok || res.pathA.length < 2 || res.pathB.length < 2) throw new Error(`no route for the pair ${options.net} / ${options.pairNet}`);
  addLandedRun(board, res.pathA, width, layer, net1);
  addLandedRun(board, res.pathB, width, layer, net2);
  return { routed: [options.net, options.pairNet], width, layer };
}

/** TUNE A TRACK'S LENGTH: meanders on its longest straight run until it is as long as asked. */
export function tuneBoardTrack(board: DocumentBoard, options: TuneLengthOptions) {
  const track = board.tracks().find((t) => t.id === options.track || t.node === options.track);
  if (!track) throw new Error(`the board has no track ${JSON.stringify(options.track)}`);
  const path: Pt[] = [{ ...track.points[0] }, { ...track.points[1] }];
  const before = pathLength(path);
  const tuned: Pt[] = meander(path, options.length, { amplitude: options.amplitude });
  if (tuned.length < 2) throw new Error("the track has no straight run to meander");
  board.removeElement(track.id);
  addLandedRun(board, tuned, track.widthMm, track.layer, track.net);
  return { before: Number(before.toFixed(3)), after: Number(pathLength(tuned).toFixed(3)) };
}
