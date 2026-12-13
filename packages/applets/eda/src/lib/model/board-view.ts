import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
import { newUuid } from "../core/uuid";
import { contactCopperLayers, routeContactTerminals } from "../../model/conductor-bindings";
import { flattenChain } from "@commandagi/2d-core/geometry/values";
import { routeLegs, type RoutingRule } from "@commandagi/2d-core/geometry/route";
import { drawnJoins, type PadFace, type RunFace, type ViaFace } from "./drawn-contacts";
/**
 * THE BOARD — the circuit document as the board every PCB tool reads and the PCB editor edits.
 *
 * There is one board model. KiCad text is an import and an export at the edges
 * (`model/kicad-import.ts`, `model/kicad-export.ts`), crossed when a person imports or exports a
 * file, and never on an internal operation. A `.kicad_pcb` cannot express a conductor on an unwrapped
 * surface, so an edit loop through KiCad text could not keep a multi-surface trace.
 *
 * Nothing here re-derives connectivity: a pad's net and a conductor's net are read off the BINDINGS
 * `model/circuit.ts` states (`documentNetlist` for pins, `conductorNets` for copper), and there is no
 * geometric coincidence test in this file. Two pads at the same point are two nets unless a binding
 * says otherwise.
 *
 * PURE: a graph in, views and new graphs out. No DOM, no IO.
 */

import {
  type GraphNode,
  type OpGraph,
  type PortBinding,
} from "@commandagi/document/graph";
import {
  COPPER_PORT,
  CONDUCTOR_NODE_TYPE,
  NET_NODE_TYPE,
  boardNode,
  boardParams,
  conductorMountKind,
  conductorNets,
  isPartType,
  netCodes,
  partParams,
  partTypeFor,
  kicadReference,
  readConductors,
  readNets,
  readParts,
  schematicFieldTest,
  footprintFieldsOf,
  FOOTPRINT_FIELDS,
  uniqueSlugId,
  withFootprintForms,
  type EdaConductor,
  type EdaPad,
  type EdaPartParams,
} from "../../model/circuit";
import { hasSheet } from "../../model/schematic/sheet";
import { head, strOf } from "../core/sexpr";
import {
  dist,
  extend,
  extendPt,
  emptyBox,
  isValidBox,
  rotate,
  type Box,
  type Pt,
} from "../core/geometry";
import { boardMarginsOf, flipFootprintTexts, marginsOf, padZoneOf, propertiesFromForms, propertyTexts, withField, zoneSettingForms, zoneSettingsOf, type FabMargins, type PadZone, type ZoneSettings } from "./kicad-forms";
import {
  assertBoardArtworkNormalized,
  projectBoardArtwork,
  type BoardArtwork,
} from "../../model/board-graphics";
import type {
  ArcTrackView,
  FootprintView,
  GraphicView,
  LayerDef,
  MountKind,
  PadView,
  TextView,
  TrackView,
  ViaView,
  ZoneView,
} from "./types";

import { wiresInto, literals, setVariadicBindings, variadicInputs } from "@commandagi/document/graph";
/** WHAT A BOARD TOOL READS: the read side of {@link DocumentBoard}. */
export interface BoardView {
  /** Electrical topology, read from DECLARED bindings — a conductor's own `terminals`. */
  routingTopology(): RoutingTopology;
  /** Overall finished thickness, mm. */
  readonly thickness: number;
  layers(): LayerDef[];
  copperLayers(): string[];
  /** Net code → net name. Code 0 is KiCad's "no net" and is never in the map. */
  nets(): Map<number, string>;
  netName(code: number): string;
  footprints(): FootprintView[];
  tracks(): TrackView[];
  arcs(): ArcTrackView[];
  vias(): ViaView[];
  zones(): ZoneView[];
  graphics(): GraphicView[];
  footprintGraphics(): GraphicView[];
  texts(): TextView[];
  bbox(): Box;
}

/**
 * WHERE A ZONE FILL GOES.
 *
 * A fill is DERIVED — from the outline, the net, the clearances and every other piece of copper —
 * so a renamed net or a moved track makes it wrong. The `.kicad_pcb` FORMAT stores it anyway (and
 * KiCad discards it on edit for that reason); the native document does not, which is what W5 settled
 * when it dropped `filled_polygon` at the exchange boundary.
 *
 * So the filler hands its result back to the board it read, which HOLDS it beside the projection where
 * the renderer, the Gerber writer and DRC read it, until the zone is removed.
 */
export interface ZoneFillSink {
  recordZoneFill(zoneId: string, filled: { layer: string; pts: Pt[] }[]): void;
}

/**
 * WHERE NEW COPPER GOES: `eda.conductor` nodes, bound to the net's `copper` fan-in.
 *
 * A ROUTED CONNECTION IS ONE RUN, not a list of segments, which is why {@link addRun} takes the whole
 * polyline. The exporter decomposes it into KiCad `segment` forms at the edge.
 */
/** Exact element identity selected by a routing consumer, independent of its screen coordinates. */
export type BoardContact =
  | { kind: "pad" | "via"; id: string }
  | { kind: "run"; id: string; point: string };
export interface RouteContact {
  point: number;
  contact: BoardContact;
}
export interface RoutingTopology {
  points: {
    at: Pt;
    contact?: BoardContact;
    layers: string[];
    net: number;
    /** A run point can hold one outgoing declaration; incoming junctions remain unrestricted. */
    acceptsContact?: boolean;
  }[];
  joins: [number, number][];
}

export interface RouteSink {
  /** Declare selected contacts on existing copper. */
  declareRunContacts?(id: string, contacts: readonly RouteContact[]): void;
  addRun(
    points: readonly Pt[],
    width: number,
    layer: string,
    net: number,
    contacts?: readonly RouteContact[],
    rule?: RoutingRule,
  ): void;
  /** Add a via barrel through `layers`; the answer is its id, which a run's end names to land on it. */
  addVia(at: Pt, size: number, drill: number, layers: string[], net: number): string;
  /** RIP UP one conductor node, by id. Returns whether it was there. */
  removeConductor(id: string): boolean;
}

/** Where an optimiser's placement goes, addressed by {@link FootprintView.id}. */
export interface PlacementSink {
  setFootprintPlacement(id: string, x: number, y: number, rot: number): void;
}

/** A board that can be both read and routed. */
export type RoutableBoard = BoardView & RouteSink;
/** A board that can be both read and filled. */
export type FillableBoard = BoardView & ZoneFillSink;

// ── the projection ───────────────────────────────────────────────────────────────────────────────

/**
 * THE DOCUMENT AS A BOARD — read and edited.
 *
 * The views are projected from {@link DocumentBoard.graph}. Every edit writes the graph (the value a
 * caller saves) and keeps the views in step, in place, so a caller holding a view list sees the edit.
 * Edits address elements by {@link ElementIdentity.id}.
 */
export class DocumentBoard implements BoardView, ZoneFillSink, RouteSink, PlacementSink {
  /** The document, carrying every edit made through this board. */
  graph: OpGraph;
  /**
   * Parts the document holds that are NOT on the board, by reference designator.
   *
   * A real, holdable state — an unplaced part is a part nobody has put down yet — and it is REPORTED
   * rather than silently dropped or given an invented origin at (0, 0). `exportKicadPcb` refuses such
   * a document outright, because a `.kicad_pcb` footprint has coordinates or it is not a footprint.
   */
  readonly unplaced: string[] = [];

  private layerDefs: LayerDef[] = [];
  private netByCode = new Map<number, string>();
  private codeOfNet = new Map<string, number>();
  private readonly fps: FootprintView[] = [];
  private readonly trackList: TrackView[] = [];
  private readonly arcList: ArcTrackView[] = [];
  private readonly viaList: ViaView[] = [];
  private readonly zoneList: ZoneView[] = [];
  private readonly boardGraphics: GraphicView[] = [];
  private readonly fpGraphics: GraphicView[] = [];
  private readonly textList: TextView[] = [];
  /** Realised zone fills, by zone id. Derived; held beside the projection, never in the document. */
  private readonly fills = new Map<string, { layer: string; pts: Pt[] }[]>();
  private box: Box | null = null;

  constructor(graph: OpGraph) {
    this.graph = graph;
    this.project();
  }

  /** Overall finished thickness, mm. */
  get thickness(): number {
    return boardParams(this.graph)?.thicknessMm ?? DEFAULT_BOARD_THICKNESS_MM;
  }

  /** Replace the document (an undo, a redo, an edit made elsewhere) and project it again. */
  setGraph(graph: OpGraph): void {
    this.graph = graph;
    this.project();
  }

  /** A second board over the same document. Edits to one do not reach the other. */
  clone(): DocumentBoard {
    const copy = new DocumentBoard(this.graph);
    for (const [id, filled] of this.fills) copy.recordZoneFill(id, filled);
    return copy;
  }

  private project(): void {
    const graph = this.graph;
    assertBoardArtworkNormalized(graph);
    const board = boardParams(graph);
    this.layerDefs = board?.layers ?? [];

    this.codeOfNet = netCodes(graph);
    this.netByCode = new Map();
    for (const [name, code] of this.codeOfNet) this.netByCode.set(code, name);

    // WHICH NET EACH PIN IS ON — read off the `pins` bindings, the ONE account of connectivity.
    const netOfPin = new Map<string, string>();
    const parts = readParts(graph);
    const refOf = new Map<string, string>();
    for (const part of parts) refOf.set(part.node.id, part.params.ref);
    for (const net of readNets(graph)) {
      if (!net.name) continue;
      for (const binding of wiresInto(net.node, "pins")) {
        if (!refOf.has(binding.node)) continue;
        netOfPin.set(`${binding.node}\u0000${binding.port}`, net.name);
      }
    }

    for (const list of [
      this.fps,
      this.unplaced,
      this.fpGraphics,
      this.boardGraphics,
      this.textList,
      this.trackList,
      this.arcList,
      this.viaList,
      this.zoneList,
    ] as unknown[][])
      list.length = 0;

    const boardMargins = boardMarginsOf(board?.foreign);
    const fpTexts: TextView[] = [];
    for (const part of parts) {
      if (part.params.powerSymbol) continue;
      if (!part.params.placement) {
        this.unplaced.push(part.params.ref);
        continue;
      }
      const view = footprintViewOf(part.node.id, part.params, netOfPin, this.codeOfNet, boardMargins);
      this.fps.push(view);
      const artwork = placedFootprintArtwork(view.id, part.params, { x: view.at.x, y: view.at.y, rot: view.rot });
      this.fpGraphics.push(...artwork.graphics);
      fpTexts.push(...artwork.texts);
    }

    const artwork = projectBoardArtwork(board?.boardArtwork, "", boardNode(graph)?.id ?? "");
    this.boardGraphics.push(...artwork.graphics);
    this.textList.push(...artwork.texts, ...fpTexts);

    const netOfConductor = conductorNets(graph);
    const conductorIds = new Set<string>();
    for (const conductor of readConductors(graph)) {
      conductorIds.add(conductor.node.id);
      const name = netOfConductor.get(conductor.node.id) ?? "";
      const code = name ? (this.codeOfNet.get(name) ?? 0) : 0;
      this.push(conductor.node.id, conductor.params, name, code);
    }
    for (const id of [...this.fills.keys()]) if (!conductorIds.has(id)) this.fills.delete(id);
    this.box = null;
  }

  /** One conductor node, as the element views the tools read. A run of n points is n-1 tracks. */
  private push(id: string, conductor: EdaConductor, netName: string, net: number): void {
    const mount = conductorMountKind(conductor);
    switch (conductor.kind) {
      case "run": {
        // A RUN IS A POLYLINE and a track is one leg of it, which is the same decomposition
        // `kicad-export`'s `conductorForms` performs — a two-point run is exactly one track.
        // Each leg is its copper as `routeLegs` lays it under the run's rule: the one shape the views draw, DRC
        // checks and the Gerber and KiCad writers emit (the 3D board's `route` op runs the same function).
        const routed = routeLegs(conductor.points, { rule: conductor.rule });
        for (let i = 0; i + 1 < conductor.points.length; i++) {
          const a = conductor.points[i]!, b = conductor.points[i + 1]!;
          this.trackList.push({
            id: conductor.points.length === 2 ? id : `${id}#${i}`,
            node: id,
            points: [a, b],
            rule: conductor.rule,
            route: routed[i]!,
            widthMm: conductor.widthMm,
            layer: conductor.layer,
            net,
            uuid: conductor.uuid ?? "",
            mount,
          });
        }
        return;
      }
      case "arc": {
        const [start, mid, end] = conductor.points;
        this.arcList.push({
          id,
          node: id,
          points: [start, mid, end],
          widthMm: conductor.widthMm,
          layer: conductor.layer,
          net,
          uuid: conductor.uuid ?? "",
          mount,
        });
        return;
      }
      case "via": {
        this.viaList.push({
          id,
          node: id,
          at: conductor.points[0],
          size: conductor.padDiameterMm,
          drill: conductor.drillMm,
          layers: [...conductor.layers],
          net,
          uuid: conductor.uuid ?? "",
          mount,
        });
        return;
      }
      case "pour": {
        this.zoneList.push({
          id,
          node: id,
          net,
          netName,
          layers: [...conductor.layers],
          outline: conductor.points.map((p) => ({ ...p })),
          priority: 0,
          ...zoneSettingsOf(conductor.foreign),
          // EMPTY UNTIL A FILL RUNS. The fill result is derived and the document does not store it —
          // see {@link ZoneFillSink}.
          filledPolygons: this.fills.get(id) ?? [],
          mount,
        });
        return;
      }
    }
  }

  layers(): LayerDef[] {
    return this.layerDefs;
  }
  copperLayers(): string[] {
    return this.layerDefs.filter((l) => l.name.endsWith(".Cu")).map((l) => l.name);
  }
  nets(): Map<number, string> {
    return new Map(this.netByCode);
  }
  netName(code: number): string {
    return this.netByCode.get(code) ?? "";
  }
  footprints(): FootprintView[] {
    return this.fps;
  }
  tracks(): TrackView[] {
    return this.trackList;
  }
  arcs(): ArcTrackView[] {
    return this.arcList;
  }
  vias(): ViaView[] {
    return this.viaList;
  }
  zones(): ZoneView[] {
    return this.zoneList;
  }
  graphics(): GraphicView[] {
    return this.boardGraphics;
  }
  footprintGraphics(): GraphicView[] {
    return this.fpGraphics;
  }
  texts(): TextView[] {
    return this.textList;
  }
  bbox(): Box {
    return (this.box ??= boardBbox(this));
  }

  // ── writes ─────────────────────────────────────────────────────────────────────────────────────

  routingTopology(): RoutingTopology {
    const points: RoutingTopology["points"] = [];
    const joins: RoutingTopology["joins"] = [];
    const key = (c: BoardContact, layer: string) =>
      JSON.stringify([c.kind, c.id, c.kind === "run" ? c.point : null, layer]);
    const indices = new Map<string, number>();
    const padFaces: PadFace[] = [], viaFaces: ViaFace[] = [], runFaces: RunFace[] = [];
    const put = (at: Pt, contact: BoardContact | undefined, layers: string[], net: number) => {
      const index = points.length;
      points.push({ at, contact, layers, net });
      if (contact) for (const layer of layers) indices.set(key(contact, layer), index);
      return index;
    };
    for (const fp of this.fps)
      for (const pad of fp.pads) {
        const layers = contactCopperLayers(this, "pad", pad.layers);
        const faces = pad.padType === "thru_hole" ? [layers] : layers.map((layer) => [layer]);
        for (const face of faces.length ? faces : [[]])
          padFaces.push({ index: put(pad.at, { kind: "pad", id: pad.id }, face, pad.net), layers: face, net: pad.net, pad });
      }
    for (const via of this.viaList) {
      const layers = contactCopperLayers(this, "via", via.layers);
      viaFaces.push({ index: put(via.at, { kind: "via", id: via.id }, layers, via.net), layers, net: via.net, at: via.at, radius: via.size / 2 });
    }
    const nets = conductorNets(this.graph);
    const conductors = readConductors(this.graph);
    for (const conductor of conductors) {
      const p = conductor.params;
      if (p.kind !== "run" && p.kind !== "arc") continue;
      let line: readonly Pt[] = p.points;
      if (p.kind === "arc") {
        const arc = arcThroughThreePoints(p.points);
        if ("kind" in arc) throw new Error(`${arc.code}: ${arc.detail}`);
        line = flattenChain(arc, 0.01);
      }
      const namedPoints = p.points.flatMap((point) => (point.id === undefined ? [] : [point.id]));
      if (new Set(namedPoints).size !== namedPoints.length)
        throw new Error(`Conductor "${conductor.node.id}" has ambiguous run point identities.`);
      const net = this.codeOfNet.get(nets.get(conductor.node.id) ?? "") ?? 0;
      let first: number | undefined;
      const runIndices: number[] = [];
      p.points.forEach((at, point) => {
        const index = put(
          at,
          { kind: "run", id: conductor.node.id, point: at.id ?? `unidentified:${point}` },
          this.copperLayers().includes(p.layer) ? [p.layer] : [],
          net,
        );
        points[index]!.acceptsContact = !(p.terminals ?? []).some((terminal) =>
          terminal.pointId ? terminal.pointId === at.id : terminal.point === point,
        );
        runIndices.push(index);
        if (first === undefined) first = index;
        else joins.push([first, index]);
      });
      // A track's anchors are its points; an arc's are its two ends (its middle point only says its bulge).
      const anchors = p.kind === "arc" ? [runIndices[0]!, runIndices[runIndices.length - 1]!] : runIndices;
      runFaces.push({ indices: runIndices, anchors, layer: p.layer, net, halfWidth: p.widthMm / 2, line });
    }
    // A via plated into a pad joins the pad on every copper layer both reach.
    for (const conductor of conductors) {
      const p = conductor.params;
      if (p.kind !== "via") continue;
      for (const pad of p.pads ?? []) {
        const part = readParts(this.graph).find((candidate) => candidate.params.ref === pad.ref);
        const padId = `${part?.node.id}/${pad.pin}`;
        for (const layer of contactCopperLayers(this, "via", p.layers)) {
          const a = indices.get(key({ kind: "via", id: conductor.node.id }, layer));
          const b = indices.get(key({ kind: "pad", id: padId }, layer));
          if (a !== undefined && b !== undefined) joins.push([a, b]);
        }
      }
    }
    for (const conductor of conductors) {
      const p = conductor.params;
      if (p.kind !== "run" && p.kind !== "arc") continue;
      const contacts = this.declaredContacts(p);
      const net = this.codeOfNet.get(nets.get(conductor.node.id) ?? "") ?? 0;
      // A pad or via terminal whose end no longer lands on what it names (its part was moved, in the editor or in the
      // code) joins nothing: the pin is unconnected, and DRC names it. The terminal stays in the document as written.
      // A junction with another run names that run's point by identity, so a stale one is an error, not a gap.
      routeContactTerminals(this.graph, this, p.points, p.layer, net, contacts.filter((c) => c.contact.kind === "run"));
      const landed = contacts.filter((c) => {
        if (c.contact.kind === "run") return true;
        try {
          routeContactTerminals(this.graph, this, p.points, p.layer, net, [c]);
          return true;
        } catch {
          return false;
        }
      });
      for (const c of landed) {
        const a = indices.get(
          key(
            {
              kind: "run",
              id: conductor.node.id,
              point: p.points[c.point]?.id ?? `unidentified:${c.point}`,
            },
            p.layer,
          ),
        );
        const b = indices.get(key(c.contact, p.layer));
        if (a !== undefined && b !== undefined) joins.push([a, b]);
      }
    }
    // A pour is one piece of copper on each of its layers: it joins what its corners land on. A terminal whose corner
    // no longer lands on what it names joins nothing, as a run's does. What its fill covers joins it too
    // (`lib/engine/copper-topology.ts`, which fills it).
    for (const conductor of conductors) {
      const p = conductor.params;
      if (p.kind !== "pour") continue;
      const net = this.codeOfNet.get(nets.get(conductor.node.id) ?? "") ?? 0;
      for (const layer of p.layers) {
        let first: number | undefined;
        for (const t of p.terminals ?? []) {
          const contact: BoardContact =
            "run" in t
              ? { kind: "run", id: t.run, point: t.runPoint }
              : "via" in t
                ? { kind: "via", id: t.via }
                : { kind: "pad", id: `${readParts(this.graph).find((part) => part.params.ref === t.ref)?.node.id}/${t.pin}` };
          try {
            routeContactTerminals(this.graph, this, p.points, layer, net, [{ point: t.point, contact }]);
          } catch {
            continue;
          }
          const index = indices.get(key(contact, layer));
          if (index === undefined) continue;
          if (first === undefined) first = index;
          else joins.push([first, index]);
        }
      }
    }
    // Copper joins where it is drawn too (`drawnJoins`): a point in a pad, on a via or on a track of its net.
    joins.push(...drawnJoins((i) => points[i]!.at, padFaces, viaFaces, runFaces));
    return { points, joins };
  }

  /** The contacts a run or an arc declares: what each end names (a pad by `ref > pin`, a via, a point of another run). */
  private declaredContacts(p: Extract<EdaConductor, { kind: "run" | "arc" }>): RouteContact[] {
    return (p.terminals ?? []).map((t) => ({
      point: t.pointId ? p.points.findIndex((pt) => pt.id === t.pointId) : t.point,
      contact:
        "run" in t
          ? { kind: "run" as const, id: t.run, point: t.runPoint }
          : "via" in t
            ? { kind: "via" as const, id: t.via }
            : {
                kind: "pad" as const,
                id: `${readParts(this.graph).find((part) => part.params.ref === t.ref)?.node.id}/${t.pin}`,
              },
    }));
  }

  /**
   * The ends of copper that NAME a pad or a via they do not reach any more (its part was moved, in the editor or in
   * the code), where each end is, so the board can draw it broken (decided 2026-10-24: the board shows what DRC says,
   * where it is). The terminal stays in the document as written; the end joins nothing.
   */
  brokenEnds(): { conductor: string; at: Pt; layer: string; names: string }[] {
    const out: { conductor: string; at: Pt; layer: string; names: string }[] = [];
    const nets = conductorNets(this.graph);
    for (const conductor of readConductors(this.graph)) {
      const p = conductor.params;
      if (p.kind !== "run" && p.kind !== "arc") continue;
      const net = this.codeOfNet.get(nets.get(conductor.node.id) ?? "") ?? 0;
      for (const c of this.declaredContacts(p)) {
        if (c.contact.kind === "run") continue;
        try {
          routeContactTerminals(this.graph, this, p.points, p.layer, net, [c]);
        } catch {
          const at = p.points[c.point];
          if (at) out.push({ conductor: conductor.node.id, at: { x: at.x, y: at.y }, layer: p.layer, names: c.contact.id });
        }
      }
    }
    return out;
  }

  declareRunContacts(id: string, contacts: readonly RouteContact[]): void {
    const node = this.graph.nodes[id];
    const p = readConductors(this.graph).find((c) => c.node.id === id)?.params;
    if (!node || (p?.kind !== "run" && p?.kind !== "arc"))
      throw new Error(`No native run "${id}" to bind.`);
    if (
      contacts.some(
        ({ point }) =>
          !p.points[point]?.id ||
          p.points.filter((candidate) => candidate.id === p.points[point]!.id).length !== 1,
      )
    )
      throw new Error("A declared source contact requires one stable run point identity.");
    if (contacts.some((c) => c.contact.kind === "run" && c.contact.id === id))
      throw new Error("A run cannot declare a junction to itself.");
    const reaches = (target: string, seen = new Set<string>()): boolean => {
      if (target === id) return true;
      if (seen.has(target)) return false;
      seen.add(target);
      const source = readConductors(this.graph).find((c) => c.node.id === target)?.params;
      return (
        (source?.kind === "run" || source?.kind === "arc") &&
        (source.terminals ?? []).some((t) => "run" in t && reaches(t.run, seen))
      );
    };
    if (contacts.some((c) => c.contact.kind === "run" && reaches(c.contact.id)))
      throw new Error("A run junction would create a dependency cycle.");
    const net = this.codeOfNet.get(conductorNets(this.graph).get(id) ?? "") ?? 0;
    const terminals = routeContactTerminals(this.graph, this, p.points, p.layer, net, contacts).map(
      (t) => ({ ...t, pointId: p.points[t.point]?.id }),
    );
    const prior = p.terminals ?? [];
    if (
      terminals.some((t) =>
        prior.some(
          (old) =>
            (old.pointId ? p.points.findIndex((point) => point.id === old.pointId) : old.point) ===
            t.point,
        ),
      )
    )
      throw new Error("A run point already has a declared contact.");
    this.graph = {
      ...this.graph,
      nodes: {
        ...this.graph.nodes,
        [id]: {
          ...node,
          inputs: {
            ...node.inputs,
            terminals: [...prior, ...terminals],
            ...(p.kind === "run"
              ? {
                  segmentUuids:
                    p.segmentUuids ??
                    (p.points.length === 2 && p.uuid
                      ? [p.uuid]
                      : p.points.slice(1).map(() => newUuid())),
                }
              : { uuid: p.uuid ?? newUuid() }),
          },
        },
      },
    };
  }

  recordZoneFill(zoneId: string, filled: { layer: string; pts: Pt[] }[]): void {
    const zone = this.zoneList.find((z) => z.id === zoneId);
    if (!zone) {
      throw new Error(
        `there is no zone "${zoneId}" on this board, so a fill result cannot be recorded against it. ` +
          `A fill is addressed to the conductor node it was computed for.`,
      );
    }
    // NOT WRITTEN TO THE GRAPH, DELIBERATELY. The realised fill is a derivation of the whole board and
    // storing it would be a second account of the copper — the exact thing W5 dropped at the exchange
    // boundary after measuring 23 `filled_polygon` forms (1,398,928 bytes) against 4 modelled points.
    zone.filledPolygons = filled;
    this.fills.set(zoneId, filled);
  }

  ensureNet(name: string): number {
    if (name === "") return 0;
    const existing = this.codeOfNet.get(name);
    if (existing !== undefined) return existing;
    throw new Error(
      `this document has no net called "${name}". A net is a NODE with pin bindings — the one account ` +
        `of what is connected to what — so copper cannot bring one into existence by naming it. Add ` +
        `the net to the circuit first.`,
    );
  }

  /** `rule` is the angles the run's legs take between its points (the track tool's angle); a router's copper is "any". */
  addRun(
    points: readonly Pt[],
    width: number,
    layer: string,
    net: number,
    contacts: readonly RouteContact[] = [],
    rule: RoutingRule = "any",
  ): string {
    if (points.length < 2) {
      throw new Error(
        `a run needs at least two points; ${points.length} were given. A one-point run is not a ` +
          `shorter trace, it is a trace nobody drew.`,
      );
    }
    const terminals = routeContactTerminals(this.graph, this, points, layer, net, contacts);
    return this.mint(
      {
        kind: "run",
        terminals: terminals.map((t) => ({ ...t, pointId: `p${t.point}` })),
        segmentUuids: points.slice(1).map(() => newUuid()),
        points: points.map((p, i) => ({ x: p.x, y: p.y, id: `p${i}` })),
        widthMm: width,
        layer,
        rule,
      },
      net,
    );
  }

  /**
   * Add a zone: a closed outline of copper on `layers`, with its own settings as KiCad's zone forms. `contacts` say
   * what its corners land on (a pad, a via, a point of a track); on a board whose schematic owns the nets they are
   * what puts the zone on its net.
   */
  addPour(
    points: readonly Pt[],
    layers: readonly string[],
    net: number,
    settings: ZoneSettings = {},
    contacts: readonly RouteContact[] = [],
  ): string {
    if (points.length < 3) throw new Error(`a zone needs at least three corners; ${points.length} were given.`);
    const copper = this.copperLayers();
    if (!layers.length || layers.some((layer) => !copper.includes(layer)))
      throw new Error(`a zone is on copper layers of this board (${copper.join(", ")}); ${layers.join(", ") || "none"} was given.`);
    for (const [name, value] of [["clearance", settings.clearance], ["priority", settings.priority]] as const)
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new Error(`a zone's ${name} is zero or more.`);
    const terminals = routeContactTerminals(this.graph, this, points, layers[0]!, net, contacts);
    const forms = zoneSettingForms(settings);
    return this.mint(
      {
        kind: "pour",
        points: points.map((p) => ({ x: p.x, y: p.y })),
        layers: [...layers],
        ...(terminals.length ? { terminals } : {}),
        uuid: newUuid(),
        ...(forms.length ? { foreign: forms } : {}),
      },
      net,
    );
  }

  addArc(
    points: readonly [Pt, Pt, Pt],
    width: number,
    layer: string,
    net: number,
    contacts: readonly RouteContact[] = [],
  ): string {
    const arc = arcThroughThreePoints(points);
    if ("kind" in arc) throw new Error(`${arc.code}: ${arc.detail}`);
    if (!Number.isFinite(width) || width <= 0 || !this.copperLayers().includes(layer))
      throw new Error("An arc requires positive finite width and a declared copper layer.");
    const terminals = routeContactTerminals(this.graph, this, points, layer, net, contacts);
    return this.mint(
      {
        kind: "arc",
        uuid: newUuid(),
        points: [
          { ...points[0], id: "p0" },
          { ...points[1], id: "p1" },
          { ...points[2], id: "p2" },
        ],
        widthMm: width,
        layer,
        terminals: terminals.map((t) => ({ ...t, pointId: `p${t.point}` })),
      },
      net,
    );
  }

  addVia(at: Pt, size: number, drill: number, layers: string[], net: number): string {
    return this.mint(
      {
        kind: "via",
        uuid: newUuid(),
        points: [{ ...at }],
        drillMm: drill,
        padDiameterMm: size,
        layers: [...layers],
      },
      net,
    );
  }

  /**
   * A NEW PIECE OF COPPER: an `eda.conductor` node, bound to its net's `copper` fan-in.
   *
   * The binding is what puts the conductor on the net — a reference, therefore a dependency edge
   * (L2). Copper on NO net is representable by the ABSENCE of that edge rather than by a sentinel,
   * which is why `net === 0` mints the node and binds nothing.
   */
  private mint(conductor: EdaConductor, net: number): string {
    const id = freshConductorId(this.graph);
    const node: GraphNode = {
      id,
      type: CONDUCTOR_NODE_TYPE,
      label: conductorLabelOf(conductor),
      inputs: { ...conductor } as unknown as Record<string, unknown>,
    };
    this.graph = { ...this.graph, nodes: { ...this.graph.nodes, [id]: node } };
    const name = net === 0 ? "" : this.netName(net);
    // An authored sheet has no stored net nodes: its wires say what is connected, and a conductor's
    // net is read off the terminals it declares (`conductorNets`).
    if (name && !hasSheet(this.graph)) {
      const netNode = Object.values(this.graph.nodes).find(
        (n) => n.type === "eda.net" && (n.label ?? "").trim() === name,
      );
      if (!netNode) {
        throw new Error(
          `net ${net} ("${name}") has no node in this document, so a conductor cannot be bound to it.`,
        );
      }
      const copper: PortBinding[] = [
        ...wiresInto(netNode, COPPER_PORT),
        { node: id, port: COPPER_PORT },
      ];
      this.graph = {
        ...this.graph,
        nodes: {
          ...this.graph.nodes,
          [netNode.id]: setVariadicBindings(this.graph, netNode.id, COPPER_PORT, copper).nodes[netNode.id]!,
        },
      };
    }
    this.push(id, conductor, name, net);
    this.box = null;
    return id;
  }

  /**
   * RIP UP one conductor: the node goes, and so does the `copper` binding that put it on a net.
   *
   * Both, or neither. A binding left pointing at a node that no longer exists is a dangling edge, and
   * `conductorNets` would report a net realised by copper that is not there.
   */
  removeConductor(id: string): boolean {
    const node = this.graph.nodes[id];
    if (!node || node.type !== CONDUCTOR_NODE_TYPE) return false;
    const nodes: Record<string, GraphNode> = {};
    for (const [key, n] of Object.entries(this.graph.nodes)) {
      if (key === id) continue;
      const copper = wiresInto(n, COPPER_PORT);
      if (n.type === "eda.net" && copper.some((b) => b.node === id)) {
        const kept = copper.filter((b) => b.node !== id);
        const inputs = Object.fromEntries(
          Object.entries(n.inputs).filter(([k]) => !k.startsWith(COPPER_PORT + ".")),
        );
        nodes[key] = { ...n, inputs: { ...inputs, ...variadicInputs(COPPER_PORT, kept) } };
      } else nodes[key] = n;
    }
    this.graph = { ...this.graph, nodes };
    this.fills.delete(id);
    drop(this.trackList, id);
    drop(this.arcList, id);
    drop(this.viaList, id);
    drop(this.zoneList, id);
    this.box = null;
    return true;
  }

  setFootprintPlacement(id: string, x: number, y: number, rot: number): void {
    const node = this.graph.nodes[id];
    if (!node) {
      throw new Error(`there is no part "${id}" in this document to place.`);
    }
    const params = literals(node) as unknown as EdaPartParams;
    const side = params.placement?.side ?? "top";
    this.graph = {
      ...this.graph,
      nodes: {
        ...this.graph.nodes,
        [id]: { ...node, inputs: { ...node?.inputs, placement: { x, y, rot, side } } },
      },
    };
    const view = this.fps.find((f) => f.id === id);
    if (view) {
      // Pads are stored footprint-LOCALLY; only their absolute projection moves with the part, and a
      // pad's own rotation is stored absolutely (KiCad's convention), so the part's rotation delta is
      // what moves it. Re-deriving the absolute pad from the local one is the same arithmetic the
      // projection performed in the first place, not a second convention.
      const dRot = rot - view.rot;
      for (const pad of view.pads) {
        const r = rotate(pad.local, rot);
        pad.at = { x: x + r.x, y: y + r.y };
        pad.rot = pad.rot + dRot;
      }
      view.at = { x, y };
      view.rot = rot;
    }
    // Graphic and text coordinates are derived from the same changed footprint placement as pads.
    // Refresh them on the live view too; a new projection must not be needed to see a moved legend.
    this.fpGraphics.length = 0;
    this.textList.length = 0;
    this.textList.push(
      ...projectBoardArtwork(boardParams(this.graph)?.boardArtwork, "", boardNode(this.graph)?.id ?? "")
        .texts,
    );
    for (const part of readParts(this.graph)) {
      const placement = part.params.placement;
      if (!placement) continue;
      const artwork = placedFootprintArtwork(part.node.id, part.params, placement);
      this.fpGraphics.push(...artwork.graphics);
      this.textList.push(...artwork.texts);
    }
    this.box = null;
  }

  // ── edits by id ────────────────────────────────────────────────────────────────────────────────

  /** Move a placed part to (x, y), with `rot` or its present rotation. */
  setFootprintPos(id: string, x: number, y: number, rot?: number): void {
    this.setFootprintPlacement(id, x, y, rot ?? this.footprint(id).rot);
  }

  moveFootprint(id: string, dx: number, dy: number): void {
    const f = this.footprint(id);
    this.setFootprintPlacement(id, f.at.x + dx, f.at.y + dy, f.rot);
  }

  rotateFootprint(id: string, deltaDeg: number): void {
    const f = this.footprint(id);
    this.setFootprintPlacement(id, f.at.x, f.at.y, (((f.rot + deltaDeg) % 360) + 360) % 360);
  }

  /**
   * PUT A PART ON THE OTHER SIDE: mirrored about its own vertical axis, every `F.` layer swapped for
   * its `B.` layer and back. Flipping twice is the identity.
   */
  flipFootprint(id: string): void {
    const { params } = this.part(id);
    const placement = params.placement;
    if (!placement) throw new Error(`part "${params.ref}" is not on the board, so it has no side.`);
    // KiCad's flip: the footprint mirrored in its own frame and its angle negated, so it turns the other way.
    this.writePart(id, {
      ...mirroredFootprint(params),
      placement: { ...placement, rot: (360 - placement.rot) % 360, side: placement.side === "top" ? "bottom" : "top" },
    });
  }

  /**
   * SET A PART PROPERTY. `Reference` and `Value` are the part's own fields; any other name is a
   * footprint `property` the part carries (an MPN, a manufacturer). An empty value removes it.
   */
  setFootprintProperty(id: string, name: string, value: string): void {
    const { params } = this.part(id);
    const v = value.trim();
    if (name === "Reference") return this.writePart(id, { ...params, ref: v });
    if (name === "Value") return this.writePart(id, { ...params, value: v });
    if (!v && !(params.foreign ?? []).some((f) => head(f) === "property" && strOf(f.items[1]) === name)) return;
    // A field set here is the part's own, as a schematic field is (a BOM identity): the record of what its footprint
    // gave loses that name, so a save writes it with the part, not into the footprint's library file. A KiCad board
    // brought in has no record yet: every field it has is its footprint's until then.
    const { [name]: _given, ...footprintGave } = footprintFieldsOf(this.part(id).node);
    this.writePart(id, { ...params, foreign: withField(params.foreign, name, v) }, { [FOOTPRINT_FIELDS]: footprintGave });
  }

  /**
   * PUT ONE PAD ON A NET (code 0: on no net), by rebinding its pin in the nets' `pins` fan-in — the
   * one account of what is connected. A circuit whose connectivity is an authored schematic sheet is
   * refused: its wires decide, and the board cannot overrule them.
   */
  setPadNet(padId: string, code: number): void {
    const cut = padId.indexOf("/");
    const partId = padId.slice(0, cut);
    const pin = padId.slice(cut + 1);
    const { params } = this.part(partId);
    if (!params.pins.some((p) => p.id === pin))
      throw new Error(`part "${params.ref}" has no pin "${pin}".`);
    if (hasSheet(this.graph))
      throw new Error(
        `this circuit's connectivity is its schematic sheet, so a pad's net is changed by wiring the ` +
          `sheet, not on the board.`,
      );
    const name = code === 0 ? "" : this.netName(code);
    if (code !== 0 && !name) throw new Error(`there is no net ${code} on this board.`);
    let graph = this.graph;
    for (const net of Object.values(this.graph.nodes)) {
      if (net.type !== NET_NODE_TYPE) continue;
      const pins = wiresInto(net, "pins");
      const has = pins.some((b) => b.node === partId && b.port === pin);
      const wants = name !== "" && (net.label ?? "").trim() === name;
      if (has === wants) continue;
      const next = wants
        ? [...pins, { node: partId, port: pin }]
        : pins.filter((b) => !(b.node === partId && b.port === pin));
      graph = setVariadicBindings(graph, net.id, "pins", next);
    }
    this.setGraph(graph);
  }

  /** Move the two ends of one track. A leg of a longer run moves the run's two points it joins. */
  /** Set the routing rule of the run that holds `trackId`. Its points stay; its legs re-route under the rule. */
  setRunRule(trackId: string, rule: RoutingRule): void {
    const { id } = legOf(trackId);
    const node = this.graph.nodes[id];
    const run = node?.type === CONDUCTOR_NODE_TYPE ? (literals(node) as EdaConductor) : null;
    if (!node || run?.kind !== "run") throw new Error(`there is no track "${trackId}" on this board.`);
    if (run.rule !== rule) this.writeNode(id, { ...node.inputs, rule });
  }

  setTrackEndpoints(trackId: string, points: readonly [Pt, Pt]): void {
    const { id, leg } = legOf(trackId);
    const node = this.graph.nodes[id];
    const run = node?.type === CONDUCTOR_NODE_TYPE ? (literals(node) as EdaConductor) : null;
    if (!node || run?.kind !== "run" || leg + 1 >= run.points.length)
      throw new Error(`there is no track "${trackId}" on this board.`);
    const next = run.points.map((p) => ({ ...p }));
    next[leg] = { ...next[leg]!, x: points[0].x, y: points[0].y };
    next[leg + 1] = { ...next[leg + 1]!, x: points[1].x, y: points[1].y };
    this.writeNode(id, { ...node.inputs, points: next });
  }

  /**
   * WHICH ENDS OF ONE TRACK HOLD STILL when its copper is pushed aside: an end of its run, a point a terminal names, or
   * a point another run lands on. A corner inside a run moves, and its other leg follows.
   */
  heldTrackEnds(trackId: string): [boolean, boolean] {
    const { id, leg } = legOf(trackId);
    const node = this.graph.nodes[id];
    const run = node?.type === CONDUCTOR_NODE_TYPE ? (literals(node) as EdaConductor) : null;
    if (!run || run.kind !== "run" || leg + 1 >= run.points.length)
      throw new Error(`there is no track "${trackId}" on this board.`);
    const named = new Set<number>();
    for (const t of run.terminals ?? []) {
      const at = t.pointId ? run.points.findIndex((p) => p.id === t.pointId) : t.point;
      named.add(at);
    }
    const landed = new Set<string>();
    for (const c of readConductors(this.graph))
      for (const t of (c.params as { terminals?: { run?: string; runPoint?: string }[] }).terminals ?? [])
        if (t.run === id && t.runPoint) landed.add(t.runPoint);
    const held = (i: number) =>
      i === 0 || i === run.points.length - 1 || named.has(i) || landed.has(run.points[i]!.id ?? "");
    return [held(leg), held(leg + 1)];
  }

  /**
   * BEND ONE TRACK: its leg becomes the polyline `points`, whose first and last points are the leg's ends. Terminals
   * and junctions keep the points they name; each new leg gets its own KiCad identity.
   */
  bendTrack(trackId: string, points: readonly Pt[]): void {
    const { id, leg } = legOf(trackId);
    const node = this.graph.nodes[id];
    const run = node?.type === CONDUCTOR_NODE_TYPE ? (literals(node) as EdaConductor) : null;
    if (!node || run?.kind !== "run" || leg + 1 >= run.points.length || points.length < 2)
      throw new Error(`there is no track "${trackId}" on this board.`);
    const taken = new Set(run.points.map((p) => p.id).filter(Boolean));
    let n = run.points.length;
    const inner = points.slice(1, -1).map((p) => {
      while (taken.has(`p${n}`)) n++;
      taken.add(`p${n}`);
      return { x: p.x, y: p.y, id: `p${n}` };
    });
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const next = [
      ...run.points.slice(0, leg),
      { ...run.points[leg]!, x: first.x, y: first.y },
      ...inner,
      { ...run.points[leg + 1]!, x: last.x, y: last.y },
      ...run.points.slice(leg + 2),
    ];
    const terminals = (run.terminals ?? []).map((t) => (t.point > leg ? { ...t, point: t.point + inner.length } : t));
    this.writeNode(id, {
      ...node.inputs,
      points: next,
      ...(run.terminals ? { terminals } : {}),
      ...(run.segmentUuids
        ? {
            segmentUuids: [
              ...run.segmentUuids.slice(0, leg + 1),
              ...inner.map(() => newUuid()),
              ...run.segmentUuids.slice(leg + 1),
            ],
          }
        : {}),
    });
  }

  /**
   * REMOVE ONE ELEMENT, by id. A conductor goes with its net binding. A leg of a longer run splits the
   * run. A part that is on the schematic leaves the board (it becomes unplaced); a part that is only
   * on the board leaves the circuit. A graphic, a text or a dimension leaves its artwork. Returns
   * whether something was removed; a pad is part of its footprint and is not removed alone.
   */
  removeElement(id: string): boolean {
    const node = this.graph.nodes[id];
    if (node?.type === CONDUCTOR_NODE_TYPE) return this.removeConductor(id);
    if (node && isPartType(node.type)) {
      this.removePart(id);
      return true;
    }
    const leg = /^(.*)#(\d+)$/.exec(id);
    if (leg && this.graph.nodes[leg[1]!]?.type === CONDUCTOR_NODE_TYPE)
      return this.removeLeg(leg[1]!, Number(leg[2]));
    return this.removeArtwork(id);
  }

  /** Add a part made from a library footprint (`model/kicad-import.ts` `footprintPart`). Returns its id. */
  addFootprint(params: EdaPartParams): string {
    const id = uniqueSlugId(`part_${params.ref}`, "part", new Set(Object.keys(this.graph.nodes)));
    this.setGraph({
      ...this.graph,
      nodes: {
        ...this.graph.nodes,
        [id]: {
          id,
          type: partTypeFor(params.pins),
          label: params.ref,
          inputs: { ...params } as unknown as Record<string, unknown>,
        },
      },
    });
    return id;
  }

  /**
   * PUT AN UNPLACED PART ON THE BOARD with a library footprint: each pin takes the pad of the same
   * number, a pad no pin has becomes an unconnected pin, and the footprint's artwork comes with it.
   */
  placePart(id: string, footprint: EdaPartParams, at: Pt): void {
    const { params } = this.part(id);
    const padOf = new Map(footprint.pins.map((p) => [p.number, p.pad]));
    const pins = params.pins.map((pin) =>
      padOf.get(pin.number) ? { ...pin, pad: padOf.get(pin.number) } : pin,
    );
    const taken = new Set(pins.map((p) => p.id));
    for (const pin of footprint.pins) {
      if (params.pins.some((p) => p.number === pin.number)) continue;
      const pinId = uniqueSlugId(pin.id, `p${pins.length + 1}`, taken);
      taken.add(pinId);
      pins.push({ ...pin, id: pinId });
    }
    const placed: EdaPartParams = {
      ...params,
      pins,
      ...(footprint.footprint ? { footprint: footprint.footprint } : {}),
      ...(footprint.attr ? { attr: footprint.attr } : {}),
      ...(footprint.boardArtwork ? { boardArtwork: footprint.boardArtwork } : {}),
      placement: { x: at.x, y: at.y, rot: 0, side: "top" },
    };
    const node = this.graph.nodes[id]!;
    // The footprint's forms under the part's own fields (its MPN stays the schematic's).
    const next = withFootprintForms(node, placed as unknown as Record<string, unknown>, footprint.foreign ?? (params.foreign ?? []).filter((f) => !schematicFieldTest(node)(f)));
    this.setGraph({ ...this.graph, nodes: { ...this.graph.nodes, [id]: { ...next, type: partTypeFor(pins), label: params.ref } } });
  }

  /** A board graphic line. Returns its id. */
  addGraphicLine(points: readonly [Pt, Pt], width: number, layer: string): string {
    const id = newUuid();
    const artwork = this.boardArtwork();
    this.writeBoardArtwork({
      ...artwork,
      graphics: [
        ...artwork.graphics,
        { id, kind: "line", points: [{ ...points[0] }, { ...points[1] }], widthMm: width, layer },
      ],
    });
    return id;
  }

  /** A board text. Returns its id. */
  addGraphicText(text: string, at: Pt, layer: string, size = 1, thickness = 0.15): string {
    const id = newUuid();
    const artwork = this.boardArtwork();
    this.writeBoardArtwork({
      ...artwork,
      texts: [
        ...artwork.texts,
        { id, text, at: { x: at.x, y: at.y }, rot: 0, layer, size, sizeX: size, thickness, kind: "user" },
      ],
    });
    return id;
  }

  /** An aligned dimension from `start` to `end`. Returns its id. */
  addDimension(start: Pt, end: Pt, layer: string): string {
    const id = newUuid();
    const artwork = this.boardArtwork();
    this.writeBoardArtwork({
      ...artwork,
      dimensions: [
        ...(artwork.dimensions ?? []),
        {
          id,
          points: [{ x: start.x, y: start.y }, { x: end.x, y: end.y }],
          height: 0,
          layer,
          widthMm: 0.2,
          textSize: 1,
        },
      ],
    });
    return id;
  }

  /** Set the finished board thickness, mm. */
  setThickness(mm: number): void {
    if (!Number.isFinite(mm) || mm <= 0) throw new Error("board thickness must be a positive number");
    const node = this.boardNodeOrThrow();
    this.writeNode(node.id, { ...node.inputs, thicknessMm: mm });
  }

  /**
   * SET HOW MANY COPPER LAYERS THE BOARD HAS: F.Cu, In1.Cu … In(n-2).Cu, B.Cu. Every non-copper layer
   * stays. The ordinals follow the board's own numbering: KiCad 9 numbers B.Cu 2 and inner layers
   * 4, 6, …; earlier KiCad numbers B.Cu 31 and inner layers 1, 2, ….
   */
  setCopperLayerCount(count: number): void {
    if (!Number.isInteger(count) || count < 2 || count % 2)
      throw new Error("a board has an even number of copper layers, at least two");
    const node = this.boardNodeOrThrow();
    const kicad9 = this.layerDefs.find((l) => l.name === "B.Cu")?.ordinal === 2;
    const copper: LayerDef[] = [{ ordinal: 0, name: "F.Cu", type: "signal" }];
    for (let i = 1; i <= count - 2; i++)
      copper.push({ ordinal: kicad9 ? 2 + 2 * i : i, name: `In${i}.Cu`, type: "signal" });
    copper.push({ ordinal: kicad9 ? 2 : 31, name: "B.Cu", type: "signal" });
    const others = this.layerDefs.filter((l) => !l.name.endsWith(".Cu"));
    this.writeNode(node.id, { ...node.inputs, layers: [...copper, ...others] });
  }

  // ── module-private writes ────────────────────────────────────────────────────────────────────────

  private footprint(id: string): FootprintView {
    const f = this.fps.find((fp) => fp.id === id);
    if (!f) throw new Error(`there is no part "${id}" on this board.`);
    return f;
  }

  private part(id: string): { node: GraphNode; params: EdaPartParams } {
    const node = this.graph.nodes[id];
    if (!node || !isPartType(node.type)) throw new Error(`there is no part "${id}" in this circuit.`);
    return { node, params: partParams(node) };
  }

  /** A part's params are its inputs, and its type follows its pins (`partTypeFor`). */
  private writePart(id: string, params: EdaPartParams, meta?: Record<string, unknown>): void {
    const node = this.graph.nodes[id]!;
    this.setGraph({
      ...this.graph,
      nodes: {
        ...this.graph.nodes,
        [id]: {
          ...node,
          type: partTypeFor(params.pins),
          label: params.ref,
          inputs: { ...params } as unknown as Record<string, unknown>,
          ...(meta ? { meta: { ...(node.meta ?? {}), ...meta } } : {}),
        },
      },
    });
  }

  private writeNode(id: string, inputs: Record<string, unknown>): void {
    const node = this.graph.nodes[id]!;
    this.setGraph({ ...this.graph, nodes: { ...this.graph.nodes, [id]: { ...node, inputs } } });
  }

  private boardNodeOrThrow(): GraphNode {
    const node = boardNode(this.graph);
    if (!node) throw new Error("this circuit has no board yet.");
    return node;
  }

  private boardArtwork(): BoardArtwork {
    return (
      (literals(this.boardNodeOrThrow()).boardArtwork as BoardArtwork | undefined) ?? {
        graphics: [],
        texts: [],
      }
    );
  }

  private writeBoardArtwork(artwork: BoardArtwork): void {
    const node = this.boardNodeOrThrow();
    this.writeNode(node.id, { ...node.inputs, boardArtwork: artwork });
  }

  /**
   * A part that is on the schematic leaves the board; one that is only on the board leaves the
   * circuit with its pin bindings. Refused while copper declares a contact on one of its pads: the
   * copper would name a pad that is not there.
   */
  private removePart(id: string): void {
    const { params } = this.part(id);
    const bound = readConductors(this.graph).filter((c) =>
      [
        ...((c.params as { terminals?: { ref?: string }[] }).terminals ?? []),
        ...((c.params as { pads?: { ref: string }[] }).pads ?? []),
      ].some((t) => t.ref === params.ref),
    );
    if (bound.length)
      throw new Error(
        `copper (${bound.map((c) => c.node.id).join(", ")}) declares a contact on a pad of ` +
          `${params.ref}. Remove that copper first.`,
      );
    if (params.symbol !== undefined || params.pins.some((p) => p.sym)) {
      const { placement: _, ...rest } = params;
      this.writePart(id, rest);
      return;
    }
    let graph = this.graph;
    for (const net of Object.values(this.graph.nodes)) {
      if (net.type !== NET_NODE_TYPE) continue;
      const pins = wiresInto(net, "pins");
      if (!pins.some((b) => b.node === id)) continue;
      graph = setVariadicBindings(graph, net.id, "pins", pins.filter((b) => b.node !== id));
    }
    const { [id]: _removed, ...nodes } = graph.nodes;
    this.setGraph({ ...graph, nodes });
  }

  /**
   * REMOVE ONE LEG OF A RUN: the run splits at it. The piece before the leg keeps the run's id; the
   * piece after it is a new run on the same net. A piece of one point is no copper and goes. Refused
   * when another run's junction names a point that would move to the new run.
   */
  private removeLeg(id: string, leg: number): boolean {
    const node = this.graph.nodes[id]!;
    const run = literals(node) as EdaConductor;
    if (run.kind !== "run" || leg + 1 >= run.points.length) return false;
    type Terminal = { point: number; pointId?: string };
    const indexOf = (t: Terminal) =>
      t.pointId ? run.points.findIndex((p) => p.id === t.pointId) : t.point;
    const piece = (from: number, to: number): EdaConductor | null => {
      if (to - from < 1) return null;
      return {
        ...run,
        points: run.points.slice(from, to + 1),
        terminals: ((run.terminals ?? []) as Terminal[])
          .filter((t) => indexOf(t) >= from && indexOf(t) <= to)
          .map((t) => ({ ...t, point: indexOf(t) - from })) as typeof run.terminals,
        ...(run.segmentUuids ? { segmentUuids: run.segmentUuids.slice(from, to) } : {}),
      };
    };
    const before = piece(0, leg);
    const after = piece(leg + 1, run.points.length - 1);
    const moving = new Set(run.points.slice(leg + 1).map((p) => p.id).filter(Boolean));
    const junctions = readConductors(this.graph).filter((c) =>
      ((c.params as { terminals?: { run?: string; runPoint?: string }[] }).terminals ?? []).some(
        (t) => t.run === id && moving.has(t.runPoint),
      ),
    );
    if (after && before && junctions.length)
      throw new Error(
        `run ${junctions.map((c) => c.node.id).join(", ")} joins a point of "${id}" after this leg. ` +
          `Remove that junction first.`,
      );
    const net = this.codeOfNet.get(conductorNets(this.graph).get(id) ?? "") ?? 0;
    if (!before) {
      if (!after) return this.removeConductor(id);
      this.writeNode(id, { ...node.inputs, ...after } as Record<string, unknown>);
      return true;
    }
    this.writeNode(id, { ...node.inputs, ...before } as Record<string, unknown>);
    if (after) {
      this.mint(after, net);
      this.setGraph(this.graph);
    }
    return true;
  }

  /** Remove a graphic, a text or a dimension from the board's or a part's artwork. */
  private removeArtwork(id: string): boolean {
    const slash = id.indexOf("/");
    const owner = slash > 0 ? this.graph.nodes[id.slice(0, slash)] : undefined;
    const onPart = !!owner && isPartType(owner.type);
    const local = onPart ? id.slice(slash + 1) : id;
    const base = local.replace(/#(from|to|text)$/, "");
    const art = onPart
      ? partParams(owner!).boardArtwork
      : boardNode(this.graph)
        ? this.boardArtwork()
        : undefined;
    if (!art) return false;
    const next: BoardArtwork = {
      ...art,
      graphics: art.graphics.filter((g) => g.id !== local),
      texts: art.texts.filter((t) => t.id !== local),
      ...(art.dimensions ? { dimensions: art.dimensions.filter((d) => d.id !== base) } : {}),
    };
    const removed =
      next.graphics.length + next.texts.length + (next.dimensions?.length ?? 0) <
      art.graphics.length + art.texts.length + (art.dimensions?.length ?? 0);
    if (!removed) return false;
    if (onPart) this.writePart(owner!.id, { ...partParams(owner!), boardArtwork: next });
    else this.writeBoardArtwork(next);
    return true;
  }
}

/** Remove every element a conductor node produced — a run is several tracks, so this is by node. */
function drop(list: { node: string }[], id: string): void {
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.node === id) list.splice(i, 1);
}

/** The finished thickness a board with no stated one is drawn at. KiCad's own default. */
export const DEFAULT_BOARD_THICKNESS_MM = 1.6;

/** THE ONE PROJECTION: a circuit document as the board every PCB tool reads. */
export function projectBoard(graph: OpGraph): DocumentBoard {
  return new DocumentBoard(graph);
}

// ── shared derivations ───────────────────────────────────────────────────────────────────────────

/**
 * The board's extent: its `Edge.Cuts` outline when it has one, else everything drawn on it.
 *
 * A board with no geometry at
 * all gets a ±10 mm window so a viewer has something to frame — the one place a number is invented,
 * and it is invented for a CAMERA rather than for geometry.
 */
export function boardBbox(view: BoardView): Box {
  const b = emptyBox();
  const consume = (g: GraphicView): void => {
    switch (g.kind) {
      case "line":
      case "rect":
      case "arc":
        for (const p of g.points) extendPt(b, p);
        return;
      case "circle": {
        const [centre, rim] = g.points;
        const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
        extend(b, centre.x - r, centre.y - r);
        extend(b, centre.x + r, centre.y + r);
        return;
      }
      case "poly":
        for (const p of g.points) extendPt(b, p);
        return;
    }
  };
  const graphics = view.graphics();
  const edges = graphics.filter((g) => g.layer === "Edge.Cuts");
  if (edges.length) edges.forEach(consume);
  else {
    graphics.forEach(consume);
    for (const t of view.tracks()) {
      for (const p of t.points) extendPt(b, p);
    }
    for (const f of view.footprints()) {
      extendPt(b, f.at);
      for (const p of f.pads) extendPt(b, p.at);
    }
  }
  if (!isValidBox(b)) return { minX: -10, minY: -10, maxX: 10, maxY: 10 };
  return b;
}

/**
 * EVERY ELEMENT ON A MOUNT A PLANAR TOOL CANNOT READ. MODULE-PRIVATE: {@link refuseNonPlanar} is the
 * door, and a per-element enumerator whose only outside references would be tests is a well-tested
 * pure function nothing calls.
 *
 * A run drawn on an unwrapped curved surface has its points in the atlas's flat coordinates, so a
 * clearance, a Gerber aperture or an A* grid computed from them is an answer about a picture rather
 * than about the part. Named, never clamped, and never silently treated as planar.
 */
function nonPlanarElements(view: BoardView): { id: string; what: string; mount: MountKind }[] {
  const out: { id: string; what: string; mount: MountKind }[] = [];
  const take = (what: string) => (e: { id: string; mount: MountKind }) => {
    if (e.mount !== "plane") out.push({ id: e.id, what, mount: e.mount });
  };
  view.tracks().forEach(take("track"));
  view.arcs().forEach(take("arc"));
  view.vias().forEach(take("via"));
  view.zones().forEach(take("zone"));
  return out;
}

/**
 * REFUSE A BOARD A PLANAR TOOL CANNOT ANSWER FOR, naming every element and its mount.
 *
 * There is no third outcome. A tool either handles the mount or says which conductor it cannot handle
 * — the difference between this migration and a rename.
 */
export function refuseNonPlanar(view: BoardView, tool: string): void {
  const bad = nonPlanarElements(view);
  if (bad.length === 0) return;
  const named = bad.map((e) => `${e.what} "${e.id}" (mount: ${e.mount})`).join(", ");
  throw new NonPlanarBoardError(
    `${tool} works in the board plane, and this board has ${bad.length} conductor element(s) on an ` +
      `unwrapped curved surface: ${named}. Their points are coordinates in a flattened atlas, not ` +
      `board millimetres, so a clearance, an aperture or a routing grid computed from them would be ` +
      `an answer about the flattened picture rather than about the part. Treating them as flat is the ` +
      `one thing this must not do.`,
    bad,
  );
}

export class NonPlanarBoardError extends Error {
  readonly elements: { id: string; what: string; mount: MountKind }[];
  constructor(message: string, elements: { id: string; what: string; mount: MountKind }[]) {
    super(message);
    this.name = "NonPlanarBoardError";
    this.elements = elements;
  }
}

// ── module-private ───────────────────────────────────────────────────────────────────────────────

/**
 * A placed footprint's drawings and texts on the board. A part holds each text's angle in its footprint; the
 * footprint's angle is added here, once.
 */
function placedFootprintArtwork(id: string, part: EdaPartParams, place: { x: number; y: number; rot: number }): { graphics: GraphicView[]; texts: TextView[] } {
  const fields = { reference: kicadReference(part), value: part.value };
  const artwork = projectBoardArtwork(part.boardArtwork, `${id}/`, id, place, fields);
  // A KiCad 8 footprint keeps its reference and value as properties, each on a layer: they are drawn too.
  propertyTexts(part.foreign ?? [], fields).forEach((t, i) => {
    const r = rotate(t.at, place.rot);
    artwork.texts.push({ ...t, id: `${id}/property:${i}`, node: id, at: { x: place.x + r.x, y: place.y + r.y }, rot: t.rot + place.rot });
  });
  return artwork;
}

/**
 * A FOOTPRINT ON THE OTHER SIDE, in its own frame, as a KiCad board file holds a bottom footprint: mirrored about its
 * own X axis (Y negated, a pad's angle negated, a text turned to 180° minus its angle), every `F.` layer of its pads
 * (copper, paste, mask) and of its artwork (silk, courtyard, fab) swapped for its `B.` layer and back. KiCad then
 * compares the footprint with its library copy (`lib_footprint_mismatch`) and finds it the same. The part's side and
 * angle are the caller's. Twice is the identity.
 */
export function mirroredFootprint(params: EdaPartParams): EdaPartParams {
  const flip = (layer: string) =>
    layer.startsWith("F.") ? `B.${layer.slice(2)}` : layer.startsWith("B.") ? `F.${layer.slice(2)}` : layer;
  const mirror = <P extends { y: number }>(p: P): P => ({ ...p, y: 0 - p.y });
  const turned = (rot: number) => (((180 - rot) % 360) + 360) % 360;
  const pins = params.pins.map((pin) =>
    pin.pad
      ? {
          ...pin,
          pad: {
            ...pin.pad,
            at: {
              ...mirror(pin.pad.at),
              ...(pin.pad.at.rot !== undefined ? { rot: 0 - pin.pad.at.rot } : {}),
            },
            layers: pin.pad.layers.map(flip),
          },
        }
      : pin,
  );
  const art = params.boardArtwork;
  const boardArtwork: BoardArtwork | undefined = art && {
    ...art,
    graphics: art.graphics.map(
      (g) => ({ ...g, points: g.points.map(mirror), layer: flip(g.layer) }) as typeof g,
    ),
    texts: art.texts.map((t) => ({ ...t, at: mirror(t.at), rot: turned(t.rot), layer: flip(t.layer) })),
  };
  const foreign = params.foreign && flipFootprintTexts(params.foreign);
  return { ...params, pins, ...(boardArtwork ? { boardArtwork } : {}), ...(foreign ? { foreign } : {}) };
}

function footprintViewOf(
  id: string,
  part: EdaPartParams,
  netOfPin: ReadonlyMap<string, string>,
  codeOf: ReadonlyMap<string, number>,
  boardMargins: FabMargins = {},
): FootprintView {
  const placement = part.placement!;
  const foreign = part.foreign ?? [];
  const carried = propertiesFromForms(foreign);
  const at = { x: placement.x, y: placement.y };
  const pads: PadView[] = [];
  const margins = { ...boardMargins, ...marginsOf(foreign) };
  for (const pin of part.pins) {
    if (!pin.pad) continue;
    pads.push(padViewOf(id, pin.id, pin.number, pin.pad, at, placement.rot, netOfPin, codeOf, margins, padZoneOf(foreign)));
  }
  return {
    id,
    node: id,
    uuid: part.uuid ?? "",
    libId: part.footprint ?? "",
    ref: part.ref,
    value: part.value ?? carried.value,
    properties: carried.properties,
    layer: placement.side === "bottom" ? "B.Cu" : "F.Cu",
    at,
    rot: placement.rot,
    ...(part.uuid ? { path: `/${part.uuid}` } : {}),
    pads,
    attr: part.attr ?? [],
    foreign,
  };
}

function padViewOf(
  partId: string,
  pinId: string,
  number: string,
  pad: EdaPad,
  at: Pt,
  rot: number,
  netOfPin: ReadonlyMap<string, string>,
  codeOf: ReadonlyMap<string, number>,
  footprintMargins: FabMargins = {},
  footprintZone: PadZone = {},
): PadView {
  const local = { x: pad.at.x, y: pad.at.y };
  const margins = { ...footprintMargins, ...marginsOf(pad.foreign) };
  // How a zone joins the pad: the pad's own word, else its footprint's (KiCad's order), else the zone's.
  const zone = { ...footprintZone, ...padZoneOf(pad.foreign) };
  const r = rotate(local, rot);
  const netName = netOfPin.get(`${partId}\u0000${pinId}`) ?? "";
  return {
    id: `${partId}/${pinId}`,
    node: partId,
    footprint: partId,
    number,
    padType: pad.type,
    shape: pad.shape,
    at: { x: at.x + r.x, y: at.y + r.y },
    local,
    rot: rot + (pad.at.rot ?? 0),
    size: { w: pad.size.w, h: pad.size.h },
    ...(pad.drill ? { drill: { ...pad.drill } } : {}),
    layers: [...pad.layers],
    net: netName ? (codeOf.get(netName) ?? 0) : 0,
    netName,
    ...(pad.roundrectRatio !== undefined ? { roundrectRatio: pad.roundrectRatio } : {}),
    ...(margins.mask !== undefined ? { maskMargin: margins.mask } : {}),
    ...(margins.paste !== undefined ? { pasteMargin: margins.paste } : {}),
    ...(margins.pasteRatio !== undefined ? { pasteRatio: margins.pasteRatio } : {}),
    ...(zone.connect || zone.thermalGap !== undefined || zone.thermalBridge !== undefined || zone.thermalAngle !== undefined ? { zone } : {}),
  };
}

/** The next free `cu_<n>` id. Deterministic, and it never reuses an id a saved reference may name. */
function freshConductorId(graph: OpGraph): string {
  let max = 0;
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== CONDUCTOR_NODE_TYPE) continue;
    const m = /^cu_(\d+)$/.exec(node.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  for (let n = max + 1; ; n++) {
    const id = `cu_${n}`;
    if (!graph.nodes[id]) return id;
  }
}

function conductorLabelOf(conductor: EdaConductor): string {
  switch (conductor.kind) {
    case "run":
      return `Run ${conductor.layer}`;
    case "arc":
      return `Arc ${conductor.layer}`;
    case "via":
      return `Via ${conductor.layers.join("-")}`;
    case "pour":
      return `Pour ${conductor.layers.join("-")}`;
  }
}

/** A track id names a whole two-point run, or leg `i` of a longer run as `<run>#<i>`. */
function legOf(trackId: string): { id: string; leg: number } {
  const m = /^(.*)#(\d+)$/.exec(trackId);
  return m ? { id: m[1]!, leg: Number(m[2]) } : { id: trackId, leg: 0 };
}
