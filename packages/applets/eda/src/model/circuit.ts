// THE CIRCUIT, AS THE NODE GRAPH IT IS — the native circuit document.
//
// ── What changed, and why it dissolved three problems at once ────────────────────────────────────────
//
// A circuit used to BE KiCad s-expressions: the container carried `schematic.kicad_sch` /
// `board.kicad_pcb` as text entries and the editor read and wrote those. Every hard problem in this area
// came from that one fact:
//
//   • the node graph had to be a read-only PROJECTION, because s-expressions have no total inverse;
//   • editing it needed a modal warning that the schematic would stop agreeing with the board;
//   • connectivity was stored TWICE — the schematic as geometry, the board as pad fields — and the editor
//     had to pick which one to believe.
//
// All three are gone once KiCad is an IMPORT rather than the format. The native document is the op-graph
// (`@commandagi/document/graph`), exactly as a drawing, a video and a song are: nodes carry params, an
// edge is an input binding, and the container writes one file per node. There is ONE account of what is
// wired to what — the net nodes' bindings — and writing it is a graph mutation, not a text rewrite.
//
// ── The node types, and what is domain-specific about them ──────────────────────────────────────────
//
//   `eda.part.<sig>`  a part. Its PINS are its output ports, so one type exists per pin signature (an
//                     `OpDef` declares ports per type). Params carry what a part IS: reference, value,
//                     footprint/symbol library ids, its placement on the board, and its pads' geometry.
//   `eda.net`         a net. Its one input is a FAN-IN of the pins sitting on it — that binding list is
//                     the netlist, and nothing else in the document states connectivity. Its params
//                     carry the copper routed for it.
//   `eda.board`       the board itself: its layer table, its thickness, and the forms an import carried
//                     verbatim. Its `stack` input is where a cross-section is wired in.
//   `eda.stack`       the cross-section (`./layer-stack`) — A SHAPE WITH NO VALUES. A design without one
//                     simply has no such node, and reports that its solid is not derivable.
//   `eda.masks`       an IC mask layout (`./stage-graph`'s `MaskLayout`) at the `die` rung.
//
// Only the params are domain-specific. The graph, the ports, the bindings, the container and the
// dirty-rebuild are the shared substrate.
//
// PURE: types + arithmetic + graph construction. No DOM, no parsing, no IO.

import type { BoardArtwork } from "./board-graphics";
import {
  createOpRegistry,
  settingsFrom,
  variadicInputs,
  wire,
  type GraphNode,
  type OpDef,
  type OpGraph,
  type OpRegistry,
  type PortBinding,
} from "@commandagi/document/graph";
import {
  LABEL_PORT,
  PART_BODY_PORT,
  PART_PORT,
  SCH_JUNCTION_TYPE,
  SCH_LABEL_TYPE,
  SCH_WIRE_TYPE,
  VERTEX_PORT,
  WIRE_ENDS_PORT,
  hasSheet,
  isPlacementType,
  partOfPlacement,
  placementParams,
  sheetNets,
  sheetTopology,
  unitPins,
} from "./schematic/sheet";
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";
import type { UnwrapDomain } from "@commandagi/3d-core/unwrap";
import type { SList, SNode } from "../lib/core/sexpr";
import { fieldsOf, withField, withFields } from "../lib/model/kicad-forms";
import type { LayerDef, MountKind, Netlist, SpiceInstanceBinding } from "../lib/model/types";
import type { LayerStack } from "./layer-stack";
import type { MaskLayout } from "./stage-graph";

import { wiresInto, literals, CODE_META } from "@commandagi/document/graph";
/** The container `kind` tag for a circuit document. */
export const EDA_KIND = "eda";

/** The one value tag on every wire here: a pin sits on a net. There is no second kind of edge. */
export const NET_PORT = "net";
/** The port a cross-section arrives on. */
export const STACK_PORT = "stack";
/**
 * The port a net's COPPER arrives on — a fan-in of the conductor nodes that realise it.
 *
 * A SECOND port on `eda.net`, and the separation is the design: `pins` is the net RELATION (which
 * pins are MEANT to be connected — authored intent) and `copper` is what was actually laid down.
 * `documentNetlist` reads `pins` and nothing else, so adding copper to a board cannot change the
 * netlist, and the ratsnest is the difference between the two ports rather than a stored third thing.
 */
export const COPPER_PORT = "copper";

export const NET_NODE_TYPE = "eda.net";
export const BOARD_NODE_TYPE = "eda.board";
export const STACK_NODE_TYPE = "eda.stack";
export const MASKS_NODE_TYPE = "eda.masks";
export const SOURCE_NODE_TYPE = "eda.source";
export const CONDUCTOR_NODE_TYPE = "eda.conductor";
/** A wire soldered by hand from pad to pad (`<wire>`, the SDK's `BOARD_WIRE`): a rod, drawn in the board's 3D view. */
export const WIRE_NODE_TYPE = "eda.wire";
/** Part types are `eda.part.<hash of pin signature>` — see {@link partTypeFor}. */
export const PART_TYPE_PREFIX = "eda.part.";

/** Fixed ids for the singleton nodes, so a saved reference to one survives a rebuild. */
export const BOARD_NODE_ID = "board";
export const STACK_NODE_ID = "stack";
export const MASKS_NODE_ID = "masks";

// ── What a part is ───────────────────────────────────────────────────────────────────────────────────

/** One pad's physical geometry, in footprint-local coordinates. */
export interface EdaPad {
  /** `smd` | `thru_hole` | `np_thru_hole` | `connect`. */
  type: string;
  /** `rect` | `circle` | `oval` | `roundrect` | `custom` | `trapezoid`. */
  shape: string;
  at: { x: number; y: number; rot?: number };
  size: { w: number; h: number };
  drill?: { w: number; h: number; oval: boolean };
  layers: string[];
  roundrectRatio?: number;
  /**
   * Pad sub-forms the native model does not describe (custom `primitives`, `thermal_*`, `zone_connect`,
   * `solder_mask_margin`, …), carried VERBATIM as the lossless s-expression DOM so an import loses
   * nothing. Every tag that lands here is named in the import's {@link EdaImportReport}.
   */
  foreign?: SList[];
}

/**
 * THE SYMBOL HALF OF A PIN — where it is DRAWN on a schematic sheet, and which unit it belongs to.
 *
 * Exactly symmetrical with {@link EdaPad}, which is the FOOTPRINT half. One pin, two geometries, one
 * declaration: the part says where its pin 3 is on the board AND where it is on the sheet, and
 * neither is a second account of the other because they are different facts about the same pin.
 *
 * `unit` is the load-bearing field and it is not a display detail. A multi-unit part (a dual opamp, a
 * quad gate) is placed as SEVERAL symbols, one per unit, and EVERY UNIT IS DRAWN AT IDENTICAL LOCAL
 * COORDINATES. Flattening them — putting every unit's pins on every placement — is what shorted every
 * multi-unit part in this tree until 2026-09-02: an LM358's pin 3 (amp A's `+`) and pin 5 (amp B's
 * `+`) landed on one point at both placements, a union-find over pin tips merged them, and ERC
 * reported the engine's bug as the user's design error.
 *
 * `0` means COMMON TO EVERY UNIT — the rails of a dual opamp when the library draws them that way,
 * and the whole body of a two-terminal part (KiCad puts a resistor's pins in `R_0_1`). The obvious
 * filter `pin.unit === placement.unit` is WRONG for exactly that reason, and it is wrong in a way a
 * dual-opamp fixture cannot see: no LM358 pin is common, so such a test passes. `inSymbolBody` is the
 * one predicate, shared with the KiCad reader that first needed it.
 */
export interface EdaSymPin {
  /** Which unit of a multi-unit symbol this pin belongs to; 0 = common to every unit. */
  unit: number;
  /** Which De Morgan body style; 0 = common to both. */
  style: number;
  /** Where the pin ATTACHES to the body, in symbol-local millimetres (y-up, as libraries are drawn). */
  at: Pt2;
  /** The direction the pin points AWAY from the body, degrees. */
  rot: number;
  /** How far the pin extends from the body, mm. The connection point is that far along `rot`. */
  length: number;
  /** KiCad's electrical type (`input`, `output`, `power_in`, `passive`, `bidirectional`, …). */
  type?: string;
  /**
   * Drawn or not. A hidden pin is STILL A PIN and still has to be bound: KiCad's invisible power pins
   * connect themselves by NAME, which is the same class of defect as connecting by position, and this
   * model has no such rule. Hiding changes the picture and nothing else.
   */
  hide?: boolean;
}

/** One pin of one part: a socket the graph can wire, plus the pad it is on when the part is placed. */
export interface EdaPin {
  /** Socket id — unique within the part, and safe inside an edge id (no `::` / `->`). */
  id: string;
  /** The number printed on the part: `"1"`, `"A7"`. */
  number: string;
  /** What the symbol calls it (`VCC`), when a schematic said so. Display only. */
  name?: string;
  pad?: EdaPad;
  /** Where this pin is drawn on a SHEET, when the part carries a schematic symbol. */
  sym?: EdaSymPin;
  /**
   * A FURTHER PAD of the pin `padOf` (its socket id): a footprint with more pads of one number than the symbol has
   * pins of it (SOT-223's tab, a QFN's exposed pad, DPAK's tab). KiCad's rule: pads of one number are one net. Such a
   * socket has the pin's number, a pad and no symbol; it is on the net its pin is on (`readNets`), and it is the
   * board's, not the schematic's (`splitCircuit`). `""`: a library footprint's pad with no number (a paste window, a
   * mechanical pad), on no pin and no net.
   */
  padOf?: string;
}

/** Where a part sits on the board. ABSENT means it has not been placed yet — a real, holdable state. */
export interface EdaPlacement {
  x: number;
  y: number;
  rot: number;
  side: "top" | "bottom";
}

/** Authored Draw primitives for one symbol body. Coordinates are millimetres in local y-down space;
 * the Draw artboard origin is retained separately from the electrical symbol origin. */
export interface EdaSymbolArtwork {
  unit: number;
  style: number;
  origin: Pt2;
  graph: OpGraph;
}

/** `params` of an `eda.part.*` node. */
export interface EdaPartParams {
  /** Independent source drive, retained in the electrical schematic. */
  excitation?: import("./schematic/analysis").SourceExcitation;
  /** Explicit vendor model instances; a missing library must not silently select another model. */
  spiceInstances?: readonly SpiceInstanceBinding[];
  /** The pins left open on purpose, by pin number (a no-connect marker): the electrical rule check reads it. */
  noConnect?: readonly string[];
  /** Footprint-local native graphics and text, distinct from the electrical symbol. */
  boardArtwork?: BoardArtwork;
  /** Reference designator (`R1`), one part's own: no other part has it. Also the node's `label`. */
  ref: string;
  /**
   * KiCad's reference designator when it is not `ref`: a KiCad board can give two footprints one reference (the
   * `microwave` demo's four POLY), and a part's `ref` is its own, so the second is `POLY_2` with `reference: "POLY"`.
   * What is written to KiCad is `kicadReference` (docs/eda-authoring.md § a part's name and its KiCad reference).
   */
  reference?: string;
  value?: string;
  /** Footprint library id (`Resistor_SMD:R_0805_2012Metric`). */
  footprint?: string;
  /**
   * The `.pretty` folder (a KiCad footprint library) the footprint's `.kicad_mod` is in, by path relative to the
   * circuit's file, when it was assigned from a library in the drive or is declared in code by its ref.
   */
  footprintLibrary?: string;
  /** Schematic symbol library id (`Device:R`). */
  symbol?: string;
  /**
   * The `.kicad_sym` file the symbol is in, by path relative to the circuit's file, when the part was placed from a
   * library in the drive or is declared in code by its library ref (the pins, units and body are that library's).
   */
  library?: string;
  /** Imported/authored graphical bodies. Absent = unavailable; [] = known library with no body. */
  symbolArtwork?: EdaSymbolArtwork[];
  uuid?: string;
  pins: EdaPin[];
  placement?: EdaPlacement;
  /** Chart of the board's surface atlas that carries this footprint. */
  surfaceMount?: { chart: string };
  /** KiCad footprint attributes (`smd`, `through_hole`, `exclude_from_bom`, …). */
  attr?: string[];
  /** KiCad's lock on the footprint (`(footprint "X" locked …)`): a mouse does not move it. Absent is unlocked. */
  locked?: boolean;
  /**
   * How many placeable UNITS the symbol has. Absent or 1 is an ordinary single-unit part.
   *
   * This is a fact the LIBRARY knows and nothing else can derive: that an LM358 is two amplifiers
   * sharing one supply pair is not visible in a netlist, a footprint or a pin count. It is declared
   * for the same reason {@link powerSymbol} is — see there.
   */
  units?: number;
  /**
   * A POWER SYMBOL: its pin forces the net it lands on to be called {@link EdaPartParams.value}.
   *
   * Declared, never inferred from the reference designator or the library path. A library MISS is a
   * refusal here rather than a default, because this is one of the facts the library ALONE knows —
   * the same class as NPN versus PNP, where guessing produces a circuit that converges, looks like an
   * amplifier, and reports a gain of 3 instead of 200.
   */
  powerSymbol?: boolean;
  /**
   * KiCad forms the part carries as they are: its footprint's exchange data not modelled natively (models,
   * unsupported graphics, …) and its fields, the `property` forms of its engineering data (`fieldsOf`: part number,
   * maker, MPN, rating, free fields). A schematic in code states fields only; the board's footprint adds its own forms.
   */
  foreign?: SList[];
}

// ── What a conductor is ──────────────────────────────────────────────────────────────────────────────

export interface Pt2 {
  x: number;
  y: number;
}

/**
 * A CONDUCTOR — one piece of copper, as a NODE of its own.
 *
 * ── THERE IS NO COPPER GEOMETRY TYPE ──────────────────────────────────────────────────────────────
 *
 * This replaces `EdaCopper`, which was `tracks: {start, end, width, layer}[]` plus `arcs`, `vias`, and
 * `zones` RIDING AS VERBATIM KiCad `SList` s-expressions, hanging off a net's params: a flat 2D list
 * parallel to, and disconnected from, any solid. It was a private geometry format for one domain, and
 * three consequences followed from it.
 *
 *   1. A VIA WAS A SPECIAL ENTITY. It is a body joining two layer planes — a short cylinder of the
 *      same metal as the run — and here it is one `kind` of the same node.
 *   2. A ZONE WAS A SPECIAL ENTITY, and worse: it could not be modelled at all, because "an unfilled
 *      outline and a fill result are the same form" in KiCad. That is an EXCHANGE-FORMAT fact. It
 *      stays in `./kicad-import` and `./kicad-export`, which is the only code entitled to know it.
 *   3. MOLDED INTERCONNECT WAS INEXPRESSIBLE, and that is the one that matters. The planar extraction
 *      stack cannot express a conformal trace BECAUSE `{start, end, layer}` names a straight segment
 *      against a reference plane. Removing the representation removes the assumption: a RUN here is a
 *      polyline with an angle rule, which lowers through `route → offset → extrude` onto a datum
 *      plane OR onto a curved surface's unwrapped domain, by the same three rungs.
 *
 * ── AND THE NET IS AN EDGE, NOT A NESTING ────────────────────────────────────────────────────────
 *
 * Copper used to live INSIDE the net's params, so "which net is this on" was answered by where the
 * object was stored. It is a `copper` binding on the net node now — a reference, therefore a
 * dependency edge (L2) — which is what makes copper on NO net representable at all: a conductor node
 * nothing binds. `EdaBoardParams.copper` existed only to hold that case and is gone with it.
 *
 * `documentNetlist` is UNCHANGED and still reads `inputs.pins` alone. The intent netlist and the
 * realised copper are two different relations on purpose (see `3d-core/binding.ts`), and
 * the ratsnest is their difference.
 */
/**
 * WHICH TERMINAL ONE POINT OF A CONDUCTOR LANDS ON — DECLARED, never derived from where it is drawn.
 *
 * L3 says a snap must bind or be refused, and `@commandagi/app-3d-design`'s `bindTraceEndpoint` is
 * the one writer of that binding — but it takes a `PadId`, which is minted by the 3D PROJECTION and
 * cannot appear in a circuit document. So this is the circuit-side spelling of the same fact: a point index
 * plus the terminal it binds, in the document's own vocabulary (a part's reference designator and
 * one of its pin sockets, or another conductor's via barrel). `model/conductor-lowering.ts` resolves
 * it to a pad and goes through `bindTraceEndpoint`; nothing compares coordinates anywhere on the path.
 *
 * WITHOUT IT A ROUTED BOARD IS INDISTINGUISHABLE FROM AN EMPTY ONE, measured: `realisedNets` is a
 * union-find over declared bindings, the lowering wrote none, so every net of every circuit in this
 * repository read as unrouted however much copper it carried — which is exactly the state
 * {@link RatsnestDiff.unbound} was added to REPORT rather than to be the permanent answer.
 */
export type EdaConductorTerminal = { pointId?: string } &
  /** A pin of a placed part, by the same `(ref, pin socket)` pair {@link NetSpec.contacts} names. */
  (| { point: number; ref: string; pin: string }
    /** A via barrel's pad on THIS conductor's own layer, by the via's conductor node id. */
    | { point: number; via: string }
    /** An authored point of another straight or circular run, by conductor identity; never a nearby segment. */
    | { point: number; run: string; runPoint: string }
  );

/**
 * WHERE A CONDUCTOR'S 2D DOMAIN LIVES, when it is not the copper layer's own datum plane.
 *
 * ── ABSENCE IS THE ORDINARY CASE, AND IT IS A STATEMENT ────────────────────────────────────────────
 *
 * No `mount` means the run's points are BOARD MILLIMETRES on the layer's generated datum plane —
 * every PCB there has ever been, and the only thing a `.kicad_pcb` can express.
 *
 * A `mount` of kind `unwrap` means the points are coordinates in a FLATTENED ATLAS of a curved
 * surface (a moulded interconnect), and the map back onto the part is that atlas's lift. This is the
 * field W5's clause 4 had no producer for: `conductorPlan`'s unwrap arm existed and nothing in a
 * DOCUMENT could reach it, because a circuit conductor named copper LAYERS and a layer resolves to a
 * plane. It carries the domain INLINE, exactly as `app-3d-design`'s own `PlaneRef {type:"unwrap"}`
 * does, because an atlas is a value rather than a reference to one.
 *
 * ── AND IT IS WHY THE BOARD TOOLS HAD TO MOVE ─────────────────────────────────────────────────────
 *
 * A length, a clearance, a Gerber aperture or an A* grid computed from flat coordinates is an answer
 * about the flattened PICTURE, not about the part — the plausible-wrong-answer a theorem guarantees
 * on a non-isometric unwrap. So a planar tool refuses a board carrying one, naming the conductor and
 * the mount (`lib/model/board-view.ts`'s `refuseNonPlanar`), and the KiCad exporter refuses it too.
 * There is no third outcome where it is silently treated as flat.
 */
export type ConductorMount = { kind: "unwrap"; domain: UnwrapDomain };

export type EdaConductor =
  /** A RUN: an ordered polyline of copper, routed under an angle rule and given a width. */
  | {
      kind: "run";
      /** The authored points, in board millimetres. `route` emits MORE geometry than this. */
      points: (Pt2 & { id?: string })[];
      /** Finished width in mm — the 1D→2D offset, an extrusion WITHIN the plane. */
      widthMm: number;
      /** The copper layer it lies on. */
      layer: string;
      /** 45 / 90 / any, as a PROPERTY of the route op. Changing it re-routes; nothing is redrawn. */
      rule: RoutingRule;
      /** Absent = the layer's own datum plane. See {@link ConductorMount}. */
      mount?: ConductorMount;
      /** Which pads this run's points bind. See {@link EdaConductorTerminal}. */
      terminals?: EdaConductorTerminal[];
      /** Stable KiCad identities of this run's exchanged legs; geometry remains the native polyline. */
      segmentUuids?: string[];
      uuid?: string;
      /** The net it realises, named by the copper itself: only on a board whose schematic is an authored sheet. */
      net?: string;
      /** The KiCad forms and bare words a `segment` holds that this model does not read (`(locked yes)`, `locked`), carried verbatim. */
      foreign?: SNode[];
    }
  /**
   * A CIRCULAR ARC of copper — start, midpoint, end.
   *
   * The shared analytic centreline retains all three authored points and exact circular length.
   */
  | {
      kind: "arc";
      /** Exactly three: start, a point ON the arc, end. */
      points: [Pt2 & { id?: string }, Pt2 & { id?: string }, Pt2 & { id?: string }];
      terminals?: EdaConductorTerminal[];
      widthMm: number;
      layer: string;
      uuid?: string;
      /** The net it realises, named by the copper itself: only on a board whose schematic is an authored sheet. */
      net?: string;
      /** The KiCad forms and bare words an `arc` holds that this model does not read, carried verbatim. */
      foreign?: SNode[];
    }
  /** A BARREL: a body joining the copper layers it touches, at one point. */
  | {
      kind: "via";
      /** One point — the barrel's axis. */
      points: [Pt2];
      /** Finished hole diameter, mm. */
      drillMm: number;
      /** Outer diameter of the plated barrel and its annular pads, mm. */
      padDiameterMm: number;
      /** Every copper layer the barrel touches, outermost first. */
      layers: string[];
      /**
       * Pads the barrel is plated into (a via in a pad), by the `(ref, pin socket)` pair
       * {@link NetSpec.contacts} names. Declared, never inferred: a KiCad import admits them once.
       */
      pads?: { ref: string; pin: string }[];
      /**
       * A microvia (KiCad's `(via micro …)`): a laser-drilled hole between adjacent layers. Its layers cannot say so,
       * since a blind via can name the same two; absent, the kind (through, blind, buried) follows from the layers.
       */
      micro?: true;
      uuid?: string;
      /** The net it realises, named by the copper itself: only on a board whose schematic is an authored sheet. */
      net?: string;
      /** The KiCad forms and bare words a `via` holds that this model does not read (`(free yes)`, `tenting` …), carried verbatim. */
      foreign?: SNode[];
    }
  /** A POUR: a closed boundary, swept on the layer plane. Not a special entity, and not an `SList`. */
  | {
      kind: "pour";
      /** The boundary's corners, in board millimetres. */
      points: Pt2[];
      /** The copper layers it fills. A KiCad zone may name several. */
      layers: string[];
      /** Absent = the layer's own datum plane. See {@link ConductorMount}. */
      mount?: ConductorMount;
      /** Which pads this pour's boundary points bind. See {@link EdaConductorTerminal}. */
      terminals?: EdaConductorTerminal[];
      uuid?: string;
      /** The net it realises, named by the copper itself: only on a board whose schematic is an authored sheet. */
      net?: string;
      /**
       * The zone sub-forms the native model does not describe — fill SETTINGS: hatching, thermal
       * relief, `connect_pads`, `min_thickness`. Carried VERBATIM, exactly as {@link EdaPad.foreign}
       * and {@link EdaPartParams.foreign} are, and named in the import report.
       *
       * **THE FILL RESULT IS NOT HERE, and that is the difference between a leftover and a second
       * account of the copper.** This field said "and the FILLED POLYGONS a fill run produced" for a
       * day, and it was measured on the demo board: 23 `filled_polygon` forms holding 9,564 verbatim
       * `(xy …)` points — 1,398,928 bytes — against the FOUR modelled outline points beside them. A
       * fill result is DERIVED from the outline, the net, the clearances and every other copper on
       * the board, so a rename or a moved track makes it wrong; KiCad discards it on edit for that
       * reason and refuses DRC against a stale one. It is dropped at the exchange boundary and named
       * in {@link EdaImportReport.dropped}, and `scripts/checks/check-copper-representation.mjs` rule 6
       * fails the build if either half of that stops being true.
       *
       * What rides is an authoring INPUT the document does not model yet. What does not ride is an
       * OUTPUT of an engine — which is the same line `EdaCopper`'s deletion drew, one level down.
       */
      foreign?: SList[];
    };

/** `params` of an `eda.net` node. The net's NAME is the node's `label`. */
export interface EdaNetParams {
  /** The code KiCad assigned it, when the net came from a board. Re-derived on export when absent. */
  code?: number;
}

// ── What the board is ────────────────────────────────────────────────────────────────────────────────

/** `params` of the `eda.board` node. */
export interface EdaSurfaceMount {
  curvedTrims?: Record<
    string,
    { loops: import("@commandagi/3d-core/unwrap/trim").PlanarTrimSegment[][] }
  >;
  cadRef: string;
  domain: UnwrapDomain;
  /** Exact planar face boundary loops in chart parameter coordinates. */
  trims?: Record<string, [number, number][][]>;
}

export interface EdaBoardParams {
  surfaceMount?: EdaSurfaceMount;
  /** Board-coordinate native outline, layer graphics and text. */
  boardArtwork?: BoardArtwork;
  /** The KiCad file version an import came from, so an export re-emits a version KiCad accepts. */
  version?: number;
  generator?: string;
  /** The layer table — names, ordinals and types. The join key every planar thing uses. */
  layers: LayerDef[];
  /** Overall finished thickness in mm, when the document states one. NEVER defaulted. */
  thicknessMm?: number;
  /**
   * Top-level exchange forms not modelled natively: `setup`, `paper`, `title_block`, unsupported
   * graphics, `group`, `dimension`, `image`, `embedded_files`, … carried VERBATIM. Named in the report.
   */
  foreign?: SList[];
}

/** `params` of the `eda.stack` node — the cross-section, verbatim `LayerStack`. */
export type EdaStackParams = LayerStack;
/** `params` of the `eda.masks` node — a flattened GDSII mask layout. */
export type EdaMasksParams = MaskLayout;

// ── Attached foreign sources ─────────────────────────────────────────────────────────────────────────

/**
 * A WHOLE FOREIGN DOCUMENT the native model does not describe, carried verbatim as its own node.
 *
 * There is exactly one of these in practice and it is worth naming precisely: a KiCad SCHEMATIC's
 * connectivity is imported (it becomes the nets), but its DRAWING — the wires, junctions, labels, sheet
 * layout and symbol placement — is a picture the native document has no model for. Refusing the import
 * over it would refuse every schematic; dropping it would destroy the author's drawing. So it rides
 * intact as an attachment, is named in the {@link EdaImportReport}, and is what an export re-emits.
 *
 * The bytes live in `assets/source/<name>` in the container (PACKAGE.md case b) — the node file stays
 * small and the text is a blob, exactly as a Draw layer's pixels are.
 */
export type EdaSourceRole = "schematic" | "project" | "library" | "other";

export interface EdaSourceParams {
  /** The original file name, which is also its path under `assets/source/`. */
  name: string;
  /** The file in the drive that holds the text, by path relative to the circuit's schematic (a circuit in code names it). */
  file?: string;
  role: EdaSourceRole;
  mime?: string;
  /** The document's own text. Hoisted to an asset blob by the container adapter. */
  text: string;
}

// ── Ids ──────────────────────────────────────────────────────────────────────────────────────────────

/** Node and socket ids travel inside `edgeId` (`from::port->to::port`), so `:` and `>` cannot appear. */
const ID_SAFE = /[^A-Za-z0-9_.\-]+/g;

export function slugId(raw: string, fallback: string): string {
  const s = raw.replace(ID_SAFE, "_").replace(/^_+/, "");
  return s || fallback;
}

/** Sanitize, then de-duplicate — two nets whose names differ only in punctuation must not become one. */
export function uniqueSlugId(raw: string, fallback: string, taken: Set<string>): string {
  const base = slugId(raw, fallback);
  let out = base;
  for (let n = 2; taken.has(out); n++) out = `${base}_${n}`;
  taken.add(out);
  return out;
}

/** A pin's display name: the number, plus the symbol's name for it when it says something else. */
export function pinLabel(number: string, name: string | undefined): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed || trimmed === number || trimmed === "~") return number;
  return `${number} ${trimmed}`;
}

/** What a conductor is called in the node list — its kind and where it lies. */
function conductorLabel(conductor: EdaConductor): string {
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

/**
 * WHICH MOUNT A CONDUCTOR IS ON — the one derivation, read by every board tool.
 *
 * A `via` and an `arc` are always planar: a barrel joins layer PLANES, and circular runs are authored in board coordinates, so neither carries an unwrap mount.
 */
export function conductorMountKind(conductor: EdaConductor): MountKind {
  switch (conductor.kind) {
    case "run":
    case "pour":
      return conductor.mount ? conductor.mount.kind : "plane";
    case "arc":
    case "via":
      return "plane";
  }
}

/**
 * THE TYPE OF A PART IS ITS PIN SIGNATURE.
 *
 * An `OpDef` declares its ports per TYPE, so "a part" cannot be one node type — a two-pin resistor and a
 * 48-pin MCU do not have the same sockets. The type is therefore derived from the signature itself
 * (FNV-1a over `id\0label` per pin), which makes it DETERMINISTIC and STABLE: the same part shape always
 * gets the same type id, in this document and in every other one, so a saved node file means the same
 * thing when it is read back. Ordinal ids (`eda.part.1`, `.2`, …) could not survive that, because adding
 * a part would renumber everything after it.
 */
export function partTypeFor(pins: readonly EdaPin[]): string {
  const signature = pins.map((p) => `${p.id}\u0000${pinLabel(p.number, p.name)}`).join("");
  let h = 0x811c9dc5;
  for (let i = 0; i < signature.length; i++) {
    h ^= signature.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${PART_TYPE_PREFIX}${h.toString(16).padStart(8, "0")}`;
}

export function isPartType(type: string): boolean {
  return type.startsWith(PART_TYPE_PREFIX);
}

// ── Reading the graph ────────────────────────────────────────────────────────────────────────────────

export interface EdaPart {
  node: GraphNode;
  params: EdaPartParams;
}
export interface EdaNet {
  node: GraphNode;
  /** The net's name — the node's label. */
  name: string;
  params: EdaNetParams;
}

/** Every part in the document, in a stable order (by reference designator). */
export function readParts(graph: OpGraph): EdaPart[] {
  const out: EdaPart[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (!isPartType(node.type)) continue;
    out.push({ node, params: partParams(node) });
  }
  out.sort((a, b) => a.params.ref.localeCompare(b.params.ref));
  return out;
}

/**
 * WHOSE A PART'S FIELDS ARE. A part's fields (`fieldsOf`: its `property` forms other than its reference, value and
 * footprint) are the schematic's, as KiCad's symbol fields are, except those its footprint gave: `meta[FOOTPRINT_FIELDS]`
 * records them by name and value when a footprint is put on a schematic part (`withFootprintForms`), and a field that
 * still has that value is the footprint's. A part on a board with no record (a KiCad board brought in) has every field
 * from its footprint; a part with no board facts (a schematic alone) has its own.
 */
export const FOOTPRINT_FIELDS = "footprintFields";
// Not `footprint`: a library symbol's Footprint field names one on a part that is on no board yet.
const ON_BOARD_KEYS = ["surfaceMount", "placement", "footprintLibrary", "boardArtwork", "attr", "uuid", "locked"];

/** Of a part's carried forms, which say the schematic's fields: `(form) => true` for a field the schematic states. */
export function schematicFieldTest(node: GraphNode): (form: SList) => boolean {
  const params = literals(node) as Record<string, unknown>;
  const given = node.meta?.[FOOTPRINT_FIELDS] as Record<string, string> | undefined;
  const onBoard = ON_BOARD_KEYS.some((k) => params[k] !== undefined) || ((params.pins ?? []) as { pad?: unknown }[]).some((p) => p.pad !== undefined);
  // A part a code part declares (`component({ footprint, mpn })` in a `.circuit.ts`) states its pads and its fields in
  // one place, its code: its fields are the schematic's, not a footprint's.
  const declared = typeof node.meta?.[CODE_META] === "string";
  if (!given && onBoard && !declared) return () => false;
  return (form) => {
    const [name, value] = [...fieldsOf([form])][0] ?? [];
    return name !== undefined && given?.[name] !== value;
  };
}

/** The fields a part's footprint gave it (`FOOTPRINT_FIELDS`): its record, else each field that is not the schematic's. */
export function footprintFieldsOf(part: GraphNode): Record<string, string> {
  const given = part.meta?.[FOOTPRINT_FIELDS] as Record<string, string> | undefined;
  if (given) return given;
  const schematicField = schematicFieldTest(part);
  return Object.fromEntries(fieldsOf(((literals(part).foreign ?? []) as SList[]).filter((f) => !schematicField(f))));
}

/**
 * The part node `part` with `inputs` (its footprint put on it) and the footprint's forms under the schematic's fields
 * (KiCad's update of the board from the schematic): a field the schematic states replaces the footprint's of that
 * name, and what the footprint gave besides is recorded (`FOOTPRINT_FIELDS`).
 */
export function withFootprintForms(part: GraphNode, inputs: Record<string, unknown>, footprint: readonly SList[]): GraphNode {
  const fields = ((literals(part).foreign ?? []) as SList[]).filter(schematicFieldTest(part));
  const stated = fieldsOf(fields);
  const given = Object.fromEntries([...fieldsOf(footprint)].filter(([name]) => !stated.has(name)));
  const foreign = withFields(footprint, fields);
  const { foreign: _was, ...rest } = inputs;
  return { ...part, inputs: { ...rest, ...(foreign.length ? { foreign } : {}) }, meta: { ...(part.meta ?? {}), [FOOTPRINT_FIELDS]: given } };
}

/**
 * The circuit with field `name` of the part `ref` set to `value`, or removed by an empty value (a part's fields:
 * `fieldsOf`). The board view's `setFootprintProperty` writes a field the same way.
 */
export function setPartField(graph: OpGraph, ref: string, name: string, value: string): OpGraph {
  const part = readParts(graph).find((p) => p.params.ref === ref);
  if (!part) throw new Error(`there is no part ${ref}`);
  const foreign = withField(part.params.foreign, name, value.trim());
  const { foreign: _was, ...inputs } = part.node.inputs;
  return { ...graph, nodes: { ...graph.nodes, [part.node.id]: { ...part.node, inputs: { ...inputs, ...(foreign.length ? { foreign } : {}) } } } };
}

/** The reference designator KiCad reads for a part: its `reference` when it has one, else its `ref`. */
export function kicadReference(p: Pick<EdaPartParams, "ref" | "reference">): string {
  return p.reference ?? p.ref;
}

/** One part node's params, with the shape the rest of the package relies on. */
export function partParams(node: GraphNode): EdaPartParams {
  const p = literals(node) as Partial<EdaPartParams>;
  return {
    ...p,
    ref: p.ref ?? node.label ?? node.id,
    pins: Array.isArray(p.pins) ? p.pins : [],
  };
}

/**
 * EVERY NET IN THE DOCUMENT, in a stable order (by name) — and there is exactly ONE account of them.
 *
 * A document states its intent in one of two ways, never both:
 *
 *   • it was IMPORTED, so a `.kicad_sch`'s geometry was resolved into `eda.net` nodes ONCE, on the
 *     way in, by `lib/engine/connectivity`'s union-find. The drawing rides along as an
 *     `eda.source` attachment because the native model had nothing to say about it.
 *   • it has an AUTHORED SHEET (`./schematic/sheet.ts`), in which case the nets are the connected
 *     components of the sheet's binding graph — structural, exact, and never stored, so deleting a
 *     wire splits a net with nothing to keep in sync.
 *
 * Both are read straight off the graph and NEITHER tests a coincidence. What must not happen is a
 * document holding both, because that is two accounts of one fact with nothing reconciling them —
 * so it throws, naming the nets it found, rather than silently preferring one.
 *
 * Every consumer — `documentNetlist`, `wiredNets`, the ratsnest, the KiCad exporter, the SPICE
 * deck — goes through this function, which is why authoring a sheet needed no change in any of them.
 */
export function readNets(graph: OpGraph): EdaNet[] {
  const stored: EdaNet[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== NET_NODE_TYPE) continue;
    stored.push({ node, name: (node.label ?? "").trim(), params: literals(node) as EdaNetParams });
  }
  if (hasSheet(graph)) {
    if (stored.length > 0) {
      throw new Error(
        `this document has an authored schematic sheet AND ${stored.length} stored ${NET_NODE_TYPE} ` +
          `node(s) (${stored.map((n) => n.name || n.node.id).join(", ")}). Those are two accounts of ` +
          `one fact: the sheet's wires say what is connected, and the net nodes say it again. An ` +
          `imported document keeps its net nodes and its drawing as an attachment; an authored sheet ` +
          `keeps neither.`,
      );
    }
    return withFurtherPads(graph, sheetIntentNets(graph));
  }
  stored.sort((a, b) => a.name.localeCompare(b.name));
  return withFurtherPads(graph, stored);
}

/**
 * Each further pad (`EdaPin.padOf`) on the net its pin is on: KiCad's rule that pads of one number are one net. A
 * further pad a net already binds (a KiCad board states each pad's net) stays where it is.
 */
function withFurtherPads(graph: OpGraph, nets: EdaNet[]): EdaNet[] {
  const further: { part: string; pin: string; of: string }[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (!node.type.startsWith(PART_TYPE_PREFIX)) continue;
    for (const pin of (node.inputs.pins ?? []) as EdaPin[]) if (pin.padOf) further.push({ part: node.id, pin: pin.id, of: pin.padOf });
  }
  if (!further.length) return nets;
  const bound = new Map<string, number>();
  nets.forEach((net, i) => {
    for (const b of wiresInto(net.node, "pins")) bound.set(`${b.node}\u0000${b.port}`, i);
  });
  const add = new Map<number, PortBinding[]>();
  for (const f of further) {
    if (bound.has(`${f.part}\u0000${f.pin}`)) continue;
    const i = bound.get(`${f.part}\u0000${f.of}`);
    if (i === undefined) continue;
    add.set(i, [...(add.get(i) ?? []), { node: f.part, port: f.pin }]);
  }
  if (!add.size) return nets;
  return nets.map((net, i) => {
    const more = add.get(i);
    if (!more) return net;
    const node: GraphNode = { ...net.node, inputs: { ...net.node.inputs, ...variadicInputs("pins", [...wiresInto(net.node, "pins"), ...more]) } };
    return { ...net, node, params: literals(node) as EdaNetParams };
  });
}

/**
 * The sheet's connected components, in the same shape a stored `eda.net` node has.
 *
 * A synthesized node, not a stored one: its id is derived from the net's name so a reference to it
 * survives a rebuild, and its `pins` fan-in names the PART's socket — which is why two placements of
 * one part's unit-0 rail collapse to a single binding with no special case.
 */
function sheetIntentNets(graph: OpGraph): EdaNet[] {
  const parts = new Map(readParts(graph).map((p) => [p.node.id, p]));
  const taken = new Set<string>(Object.keys(graph.nodes));
  return sheetNets(sheetTopology(graph, parts)).map((net) => {
    // NO DEDUP HERE, AND THAT IS THE POINT. `sheetTopology` keys a pin on (part node, pin socket) and
    // pushes each key ONCE, so a unit-0 rail seen from three placements is one row before it ever
    // reaches this function. A second `seen` set here was two implementations of one rule, and the
    // consequence was worse than the duplication: the rails test asserting "it appears once, not once
    // per placement" was measuring THIS copy, so deleting the one in `sheetTopology` SURVIVED the
    // whole suite while `sheetNets(...).pins` — which the exporter, the ERC pass and any direct
    // consumer read — would have carried the rail once per placement.
    const bindings: PortBinding[] = net.pins.map((pin) => ({ node: pin.part, port: pin.socket }));
    const id = uniqueSlugId(`net_${net.name}`, `net_${net.code}`, taken);
    const node: GraphNode = {
      id,
      type: NET_NODE_TYPE,
      label: net.name,
      inputs: { code: net.code, ...variadicInputs("pins", bindings) },
    };
    return { node, name: net.name, params: literals(node) as EdaNetParams };
  });
}

export interface EdaConductorNode {
  node: GraphNode;
  params: EdaConductor;
}

/**
 * Every conductor in the document, in a stable order (by node id, NUMERICALLY).
 *
 * Stable BY ID rather than by position: a conductor's id is minted once, and the export writes copper
 * in this order, so a document that is edited and written back does not reshuffle the whole board.
 *
 * NUMERICALLY is the part that had to be measured. Plain `localeCompare` orders `cu_1, cu_10, cu_100,
 * cu_1000, cu_101, …`, so a board of 816 conductors came back out of `exportKicadPcb` in a completely
 * different order from the one it went in with, and `importKicad(exportKicadPcb(g))` was no longer
 * `g`: 841 of 1016 nodes held some other conductor's geometry. Nothing was LOST — an independent
 * parse (kiutils) counted the same 731 segments, 84 vias and 1 zone either way — but "native → KiCad
 * → native is identity" is the property that makes the KiCad-shaped views safe to run through the
 * seam, and it was false. `{ numeric: true }` in the fixed `"en"` locale is the whole fix.
 */
export function readConductors(graph: OpGraph): EdaConductorNode[] {
  const out: EdaConductorNode[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== CONDUCTOR_NODE_TYPE) continue;
    out.push({ node, params: literals(node) as unknown as EdaConductor });
  }
  out.sort((a, b) => a.node.id.localeCompare(b.node.id, "en", { numeric: true }));
  return out;
}

/**
 * WHICH NET EACH CONDUCTOR IS ON — read off the `copper` bindings, which are the only account of it.
 *
 * A conductor absent from this map is on NO net: net 0, real copper belonging to nothing. That is a
 * state the board format has and the document must be able to hold, and it is held by the ABSENCE of
 * an edge rather than by a sentinel.
 */
export function conductorNets(graph: OpGraph): Map<string, string> {
  // THE PRIMARY RELATION is a conductor's OWN declared {@link EdaConductorTerminal} list, the same
  // fact `bindTraceEndpoint` writes one level down. Until 2026-09-09 an IMPORTED document said this
  // ONLY on an `eda.net` node's `copper` fan-in instead — read straight off the file's own net-number
  // field and never reconciled against the terminals an authored sheet was already required to state.
  // `kicad-import.ts`'s `admitBoardContacts` is what closes that gap: every fresh import now admits
  // its own conductors' terminals from a coincidence test made once at the boundary,
  // net-code-matched against the file's own statement, and deletes the
  // fan-in for every conductor it successfully admitted — so a fully-resolved import states the
  // relation exactly once.
  //
  // The fan-in is still read here, as a FALLBACK for whatever terminals leave unnamed — an authored
  // sheet's conductor with no terminals at all is refused by name instead ({@link
  // terminalConductorNets}'s `strict` mode: an authored sheet is edited entirely through this
  // package's own writers, so a conductor with nothing binding it is a bug in a writer, and filing it
  // under net 0 on the next rebuild would delete a user's routing while reporting success). An
  // IMPORTED document can contain geometry admission genuinely could not resolve (a stray floating
  // stub, a 3-way junction with no via) or copper this function's OWN tests construct directly with a
  // fan-in and no terminals at all — for both, the file's own net-number statement is still the
  // honest answer, and it survives in the fan-in exactly where admission left it.
  //
  // The fallback is consulted at EVERY node `resolve` visits, not only the one a caller asked about:
  // a conductor whose only terminal points at ANOTHER bare conductor that itself has no terminals but
  // does have a fan-in entry (an authority `admitBoardContacts` chose for a run-to-run cluster, with
  // nothing pointing outward from it) must inherit that entry through the walk, or admission's own
  // canonical-authority choice would silently orphan every conductor that pointed at one.
  const conductors = readConductors(graph);
  if (hasSheet(graph)) {
    // An authored sheet stores no net nodes, so copper that names its net (`net="OUT"` on a via) says it on itself.
    const declared = new Map<string, string>();
    for (const c of conductors) if (typeof c.params.net === "string" && c.params.net) declared.set(c.node.id, c.params.net);
    return terminalConductorNets(graph, conductors, { strict: true, fallback: (id) => declared.get(id) });
  }
  const fanInNetOf = new Map<string, string>();
  for (const net of readNets(graph)) {
    if (!net.name) continue;
    for (const binding of wiresInto(net.node, COPPER_PORT)) fanInNetOf.set(binding.node, net.name);
  }
  return terminalConductorNets(graph, conductors, {
    strict: false,
    fallback: (id) => fanInNetOf.get(id),
  });
}

/**
 * WHICH NET EACH CONDUCTOR IS ON — read off the conductor's OWN declared terminals, the PRIMARY
 * account of the relation and, on an authored sheet, the only one that exists at all.
 *
 * On an AUTHORED SHEET this replaced a refusal that said the state was inexpressible: *"an authored
 * sheet stores no net nodes, so that relation has nowhere to live in this document"*, and it was
 * right about the mechanism it knew — an `eda.net` node's `copper` fan-in. It named the way out in
 * its own last sentence — *"route this circuit in the 3D board model, where a trace binds to PADS
 * directly and needs no net node to name"* — and {@link EdaConductorTerminal} is that binding written
 * where a circuit can hold it. So the derivation is not a relaxation of the rule: a conductor still
 * has to SAY what it touches, and — in `strict` mode — a conductor that says nothing is still refused
 * by name. In the LENIENT mode an import uses, it is omitted instead: still refused to GUESS, just
 * not refused to LOAD.
 *
 * A conductor whose terminals land on TWO intent nets is a SHORT, and there is no net to name it
 * with, in EITHER mode: picking either would be a nearest fit, and picking neither would write it to
 * net 0 — which the exporter renders as a stray track and a reader as clean copper. (The RATSNEST is
 * where a short is REPORTED, with both nets and every pad; this function is asked a question that has
 * no answer.)
 */
function terminalConductorNets(
  graph: OpGraph,
  conductors: readonly EdaConductorNode[],
  opts: {
    strict: boolean;
    /**
     * Consulted at EVERY node the walk visits, not only the one a caller asked about — see the
     * argument in `conductorNets`. Absent for a strict (authored-sheet) resolution, which has no
     * fan-in to fall back to at all.
     */
    fallback?: (id: string) => string | undefined;
  },
): Map<string, string> {
  const out = new Map<string, string>();
  if (conductors.length === 0) return out;
  const refOf = new Map<string, string>();
  for (const part of readParts(graph)) refOf.set(part.params.ref, part.node.id);
  /** `<part node>::<pin socket>` → net name. The sheet's own answer, synthesized per read. */
  const netOfPin = new Map<string, string>();
  for (const net of readNets(graph)) {
    if (!net.name) continue;
    for (const binding of wiresInto(net.node, "pins"))
      netOfPin.set(`${binding.node}::${binding.port}`, net.name);
  }
  /** A via barrel is ONE piece of metal, so whatever names it names every conductor it joins. */
  const byId = new Map(conductors.map((c) => [c.node.id, c]));
  // The walk from a conductor goes to each run or arc its terminals name, to every conductor bound to a via barrel it
  // names (the barrel itself declares no terminal), and to each run, arc or pour whose terminals name it. These indexes
  // hold the last two, read once: scanned per step, the walk was quadratic, and it runs for every run a route writes
  // back (the hub, 2026-11-14: 2,092 vias and 300 s of a 680 s `commandagi route` in this function).
  const viaUsers = new Map<string, EdaConductorNode[]>();
  const namedBy = new Map<string, EdaConductorNode[]>();
  const add = (m: Map<string, EdaConductorNode[]>, k: string, c: EdaConductorNode) => {
    const list = m.get(k);
    if (!list) m.set(k, [c]);
    else if (list[list.length - 1] !== c) list.push(c);
  };
  for (const c of conductors) {
    const p = c.params;
    if (p.kind === "via") continue;
    for (const t of p.terminals ?? []) {
      if ("via" in t) add(viaUsers, t.via, c);
      else if ("run" in t && (p.kind === "run" || p.kind === "arc" || p.kind === "pour")) add(namedBy, t.run, c);
    }
  }
  /** What one conductor names itself (its fan-in, its barrels' fan-ins, its pins' nets) and where the walk goes next. */
  const stepOf = (conductor: EdaConductorNode): { names: string[]; next: EdaConductorNode[] } => {
    const names: string[] = [], next: EdaConductorNode[] = [];
    const fb = opts.fallback?.(conductor.node.id);
    if (fb) names.push(fb);
    const source = conductor.params;
    const terminals = source.kind === "via" ? [] : (source.terminals ?? []);
    for (const terminal of terminals) {
      if ("run" in terminal) {
        const target = byId.get(terminal.run);
        if (target?.params.kind === "run" || target?.params.kind === "arc") next.push(target);
        continue;
      }
      if ("via" in terminal) {
        const barrel = byId.get(terminal.via);
        if (!barrel) continue;
        const barrelFb = opts.fallback?.(barrel.node.id);
        if (barrelFb) names.push(barrelFb);
        next.push(...(viaUsers.get(terminal.via) ?? []));
        continue;
      }
      const part = refOf.get(terminal.ref);
      if (!part) continue;
      const name = netOfPin.get(`${part}::${terminal.pin}`);
      if (name) names.push(name);
    }
    next.push(...(namedBy.get(conductor.node.id) ?? []));
    return { names, next };
  };
  // Every net the walk from a conductor reaches, for every conductor at once: the walk's graph is directed (a run that
  // names a pour does not reach it; the pour reaches the run), so its strongly connected components (Tarjan's, without
  // recursion: a ground net's copper is a chain thousands long) each take their own names and every component after them.
  const reached = new Map<string, ReadonlySet<string>>();
  const order = new Map<string, number>(), low = new Map<string, number>(), onStack = new Set<string>();
  const stack: EdaConductorNode[] = [];
  const steps = new Map<string, { names: string[]; next: EdaConductorNode[] }>();
  const resolve = (root: EdaConductorNode): ReadonlySet<string> => {
    const done = reached.get(root.node.id);
    if (done) return done;
    const frames: { c: EdaConductorNode; names: string[]; next: EdaConductorNode[]; i: number }[] = [];
    const open = (c: EdaConductorNode) => {
      order.set(c.node.id, order.size);
      low.set(c.node.id, order.get(c.node.id)!);
      stack.push(c);
      onStack.add(c.node.id);
      const step = stepOf(c);
      steps.set(c.node.id, step);
      frames.push({ c, ...step, i: 0 });
    };
    open(root);
    while (frames.length) {
      const f = frames[frames.length - 1]!;
      const id = f.c.node.id;
      if (f.i < f.next.length) {
        const w = f.next[f.i++]!;
        if (!order.has(w.node.id)) open(w);
        else if (onStack.has(w.node.id)) low.set(id, Math.min(low.get(id)!, order.get(w.node.id)!));
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.c.node.id, Math.min(low.get(parent.c.node.id)!, low.get(id)!));
      if (low.get(id) !== order.get(id)) continue;
      // `f.c` roots a component: pop it; its names are its members' own and those of every component they lead to
      // (each already complete, or a member of this one).
      const members: EdaConductorNode[] = [];
      for (;;) {
        const m = stack.pop()!;
        onStack.delete(m.node.id);
        members.push(m);
        if (m === f.c) break;
      }
      const nets = new Set<string>();
      for (const m of members) {
        const step = steps.get(m.node.id)!;
        steps.delete(m.node.id);
        for (const n of step.names) nets.add(n);
        for (const w of step.next) for (const n of reached.get(w.node.id) ?? []) nets.add(n);
      }
      for (const m of members) reached.set(m.node.id, nets);
    }
    return reached.get(root.node.id)!;
  };

  for (const conductor of conductors) {
    const source = conductor.params;
    if (source.kind === "via") {
      // A barrel's net is whatever it joins; it declares no terminal of its own. But it may still
      // have a fan-in entry of its own (nothing in `admitBoardContacts` ever strips a via's — a via
      // is a TARGET other conductors point at, never itself a source), and a caller asking about the
      // barrel directly is owed that answer rather than "ask what points at it instead".
      const fb = opts.fallback?.(conductor.node.id);
      if (fb) {
        out.set(conductor.node.id, fb);
        continue;
      }
      // With no fan-in (an authored sheet has none), the barrel is on the net of the pads it is plated into and of
      // the runs that land on it. One net names it; two are a short, which each of those runs reports for itself.
      const nets = new Set<string>();
      for (const pad of source.pads ?? []) {
        const name = netOfPin.get(`${refOf.get(pad.ref)}::${pad.pin}`);
        if (name) nets.add(name);
      }
      for (const other of viaUsers.get(conductor.node.id) ?? []) for (const name of resolve(other)) nets.add(name);
      if (nets.size === 1) out.set(conductor.node.id, [...nets][0]!);
      continue;
    }
    const declared = source.terminals ?? [];
    if (declared.length === 0) {
      const fb = opts.fallback?.(conductor.node.id);
      if (fb) {
        out.set(conductor.node.id, fb);
        continue;
      }
      if (opts.strict) {
        throw new Error(
          `conductor "${conductor.node.id}" declares no terminals, so which net it realises has ` +
            `nowhere to live in this document. The net→copper relation is the conductor's OWN ` +
            `\`terminals\` (a part's pin, a via barrel, or another conductor's point); there are no ` +
            `${NET_NODE_TYPE} nodes to carry a "${COPPER_PORT}" fan-in. Returning "no net" would ` +
            `write this copper to net 0 — a stray track to the exporter and clean copper to a reader ` +
            `— and the next rebuild would delete the board's routing while reporting that it updated ` +
            `the netlist.`,
        );
      }
      // Lenient (an imported document): admission genuinely could not resolve this conductor — a
      // stray floating stub, an ambiguous junction — and OMITTING it is the honest answer, the same
      // one `RatsnestDiff.unbound` gives for a net number the file states but nothing can bind.
      continue;
    }
    const nets = [...resolve(conductor)].sort();
    if (nets.length > 1) {
      throw new Error(
        `conductor "${conductor.node.id}" declares terminals on ${nets.length} different intent nets ` +
          `(${nets.join(", ")}). That is a SHORT, and there is no net to name it with: naming either ` +
          `would be a nearest fit and naming neither would file real copper under net 0. The ratsnest ` +
          `is where a short is reported, with both nets and every pad on the copper that joins them.`,
      );
    }
    if (nets[0]) out.set(conductor.node.id, nets[0]);
  }
  return out;
}

/**
 * THE CONDUCTOR ROSTER AND THE NET→COPPER RELATION, in the shape {@link buildCircuit} takes.
 *
 * Every rebuild of a document — a schematic re-import, a change of attached sources — goes through
 * `buildCircuit`, which preserves the conductor ids supplied here. Copper is not the schematic's to say anything about and
 * not an attachment's, so it must survive both, and this is the ONE place that carries it across. A
 * rebuild that forgot it would delete a board's routing while reporting that it updated the netlist.
 *
 * `copperByNet` reads `conductorNets(graph)`, which since 2026-09-09 tries a conductor's own
 * `terminals` FIRST and the `eda.net` `copper` fan-in only as a fallback — so a conductor `admitBoardContacts`
 * resolved at import carries this whole relation on its `terminals` already (returned unchanged as a
 * field of `literals(c)`, below) and a rebuilt `copperByNet` entry for it is a re-statement of the same
 * fact rather than a second one. It still matters for whatever a conductor's terminals leave unnamed.
 */
export function conductorSpecs(graph: OpGraph): {
  conductors: EdaConductor[];
  conductorIds: string[];
  copperByNet: Map<string, number[]>;
} {
  const nodes = readConductors(graph);
  const indexOf = new Map(nodes.map((c, i) => [c.node.id, i]));
  const copperByNet = new Map<string, number[]>();
  for (const [nodeId, net] of conductorNets(graph)) {
    const index = indexOf.get(nodeId);
    if (index === undefined) continue;
    const list = copperByNet.get(net) ?? [];
    list.push(index);
    copperByNet.set(net, list);
  }
  return {
    conductors: nodes.map((c) => c.params),
    conductorIds: nodes.map((c) => c.node.id),
    copperByNet,
  };
}

/** The board node, or null when the document has no board yet (a circuit that is only a schematic). */
export function boardNode(graph: OpGraph): GraphNode | null {
  for (const node of Object.values(graph.nodes)) if (node.type === BOARD_NODE_TYPE) return node;
  return null;
}

export function boardParams(graph: OpGraph): EdaBoardParams | null {
  const node = boardNode(graph);
  if (!node) return null;
  const p = literals(node) as Partial<EdaBoardParams>;
  return { ...p, layers: Array.isArray(p.layers) ? p.layers : [] };
}

/**
 * The cross-section, or null.
 *
 * Read through the BOARD'S `stack` INPUT rather than by scanning for a node of the right type: a stack
 * node that is not wired in is a cross-section the author has drafted and not adopted, and treating it
 * as adopted would place geometry in Z on the strength of a node nobody connected.
 */
export function stackOf(graph: OpGraph): LayerStack | null {
  const board = boardNode(graph);
  if (!board) return null;
  const bound = wiresInto(board, STACK_PORT)[0];
  if (!bound) return null;
  const node = graph.nodes[bound.node];
  if (!node || node.type !== STACK_NODE_TYPE) return null;
  return literals(node) as unknown as LayerStack;
}

/** The IC mask layout, or null. */
export function masksOf(graph: OpGraph): MaskLayout | null {
  for (const node of Object.values(graph.nodes)) {
    if (node.type === MASKS_NODE_TYPE) return literals(node) as unknown as MaskLayout;
  }
  return null;
}

/** Every attached foreign source, in a stable order (by name). */
export function readSources(graph: OpGraph): { node: GraphNode; params: EdaSourceParams }[] {
  const out: { node: GraphNode; params: EdaSourceParams }[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== SOURCE_NODE_TYPE) continue;
    const p = literals(node) as Partial<EdaSourceParams>;
    out.push({
      node,
      params: {
        name: p.name ?? node.id,
        role: p.role ?? "other",
        text: p.text ?? "",
        ...(p.mime ? { mime: p.mime } : {}),
        ...(p.file ? { file: p.file } : {}),
      },
    });
  }
  out.sort((a, b) => a.params.name.localeCompare(b.params.name));
  return out;
}

/** The one attached source in a given role, or null. Roles other than `library` are single by construction. */
export function sourceOf(graph: OpGraph, role: EdaSourceRole): EdaSourceParams | null {
  return readSources(graph).find((s) => s.params.role === role)?.params ?? null;
}

/** The document's own name / rung, carried in the graph meta (file meta, not circuit content). */
export function circuitMeta(graph: OpGraph): { name?: string; rung: "board" | "die" } {
  const meta = (graph.meta ?? {}) as { name?: unknown; rung?: unknown };
  return {
    ...(typeof meta.name === "string" ? { name: meta.name } : {}),
    rung: meta.rung === "die" ? "die" : "board",
  };
}

// ── The netlist the document states ──────────────────────────────────────────────────────────────────

/**
 * THE NETLIST, READ STRAIGHT OFF THE GRAPH.
 *
 * There is no derivation here and no second opinion to disagree with: the net nodes' bindings ARE the
 * connectivity. (`lib/engine/connectivity`'s `computeNetlist` still exists and still does the real work —
 * resolving a KiCad SCHEMATIC's geometry into nets — but that is now an IMPORTER's job, done once, on
 * the way in. See `./kicad-import`.)
 */
export function documentNetlist(graph: OpGraph): Netlist {
  const parts = readParts(graph);
  const byNodeId = new Map<string, EdaPart>();
  for (const part of parts) byNodeId.set(part.node.id, part);

  const nets = readNets(graph)
    .filter((net) => net.name !== "")
    .map((net, index) => {
      const nodes: Netlist["nets"][number]["nodes"] = [];
      for (const binding of wiresInto(net.node, "pins")) {
        const part = byNodeId.get(binding.node);
        if (!part) continue;
        const pin = part.params.pins.find((p) => p.id === binding.port);
        if (!pin) continue;
        nodes.push({
          ref: part.params.ref,
          pin: pin.number,
          ...(part.params.spiceInstances !== undefined ? { pinId: pin.id } : {}),
          ...(pin.name ? { pinName: pin.name } : {}),
          // The ELECTRICAL TYPE, carried because two consumers need it and neither can recover it:
          // ERC's output-vs-output rule, and `part-pins`' opamp arm — most KiCad amplifier symbols
          // leave the output pin named `~`, which is the symbol editor's "no name", so the TYPE is
          // what identifies it. Dropping it here made a real opamp unresolvable for a reason that
          // looked like a missing pin name.
          ...(pin.sym?.type ? { pinType: pin.sym.type } : {}),
          ...(part.params.uuid ? { uuidPath: `/${part.params.uuid}` } : {}),
        });
      }
      return { name: net.name, code: net.params.code ?? index + 1, nodes };
    });

  return {
    nets,
    components: parts.map((part) => ({
      ref: part.params.ref,
      value: part.params.value ?? "",
      footprint: part.params.footprint ?? "",
      libId: part.params.symbol ?? part.params.footprint ?? "",
      uuidPath: part.params.uuid ? `/${part.params.uuid}` : "",
      ...(part.params.spiceInstances !== undefined
        ? { spiceInstances: part.params.spiceInstances }
        : {}),
    })),
  };
}

/**
 * A netlist as a person reads it: the nets that join something, and each pin wired to nothing on its own list.
 *
 * A pin wired to nothing is a one-pin group with the name a tool makes for it (`Net-(R1-Pad1)`, KiCad's
 * `unconnected-(R1-Pad1)`). It is not a net anyone drew. A one-pin group the author named (a label, a power symbol)
 * stays a net. The netlist itself keeps every group, so the KiCad export still matches KiCad's.
 */
export function splitUnconnected<N extends { ref: string; pin: string }, T extends { name: string; nodes: N[] }>(
  nets: readonly T[],
): { nets: T[]; unconnected: N[] } {
  const out: { nets: T[]; unconnected: N[] } = { nets: [], unconnected: [] };
  for (const net of nets) {
    const only = net.nodes.length === 1 ? net.nodes[0]! : undefined;
    // KiCad puts the pin's name in when it has one: `unconnected-(U1-PA0-Pad3)`.
    const derived =
      only &&
      (net.name === `Net-(${only.ref}-Pad${only.pin})` ||
        (net.name.startsWith(`unconnected-(${only.ref}-`) && net.name.endsWith(`Pad${only.pin})`)));
    if (only && derived) out.unconnected.push(only);
    else out.nets.push(net);
  }
  out.unconnected.sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }) || a.pin.localeCompare(b.pin, "en", { numeric: true }));
  return out;
}

/**
 * NET NAME → THE CODE IT IS WRITTEN AND READ UNDER. ONE derivation, two consumers.
 *
 * KiCad identifies a net on a pad, a track and a zone by an integer, and the document carries the code
 * an import came in with (`EdaNetParams.code`) so a round trip is an identity rather than a
 * renumbering. Nets the node graph created have none, so a code is minted for them — the lowest free
 * one, deterministically, with 0 reserved for KiCad's "no net".
 *
 * The exporter and the board projection MUST agree about this, and before this function they each had
 * their own copy of the rule. Two answers to "which net is code 4" is exactly the class of defect this
 * package is removing one level up.
 */
export function netCodes(graph: OpGraph): Map<string, number> {
  const nets = readNets(graph).filter((n) => n.name !== "");
  const codeOf = new Map<string, number>();
  const used = new Set<number>([0]);
  for (const net of nets) {
    const code = net.params.code;
    if (code === undefined || used.has(code)) continue;
    codeOf.set(net.name, code);
    used.add(code);
  }
  let next = 1;
  for (const net of nets) {
    if (codeOf.has(net.name)) continue;
    while (used.has(next)) next++;
    codeOf.set(net.name, next);
    used.add(next);
  }
  return codeOf;
}

/** Every part's pins, keyed `ref` → (pin socket id → net name). Only WIRED pins appear. */
export function wiredNets(graph: OpGraph): Map<string, Map<string, string>> {
  const refOf = new Map<string, string>();
  for (const part of readParts(graph)) refOf.set(part.node.id, part.params.ref);
  const out = new Map<string, Map<string, string>>();
  for (const net of readNets(graph)) {
    if (!net.name) continue;
    for (const binding of wiresInto(net.node, "pins")) {
      const ref = refOf.get(binding.node);
      if (!ref) continue;
      let pins = out.get(ref);
      if (!pins) out.set(ref, (pins = new Map()));
      pins.set(binding.port, net.name);
    }
  }
  return out;
}

/**
 * A stable fingerprint of everything in the document EXCEPT where its nodes are drawn.
 *
 * Node positions live in `meta` and are part of the document like anything else — but a save per frame of
 * a drag is a Drive round trip per animation frame. So a drag updates the working copy and rides along
 * with the next real edit; a change to the circuit saves at once. This is the line between the two.
 */
export function circuitSubstance(graph: OpGraph): string {
  const rows: string[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    const { meta: _meta, ...rest } = node;
    rows.push(stableJson(rest));
  }
  return rows.join("\n");
}

/** JSON with object keys in sorted order, so two equal documents always produce equal text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Did an edit change the CIRCUIT, or only where the picture is drawn? */
export function circuitSubstanceChanged(before: OpGraph, after: OpGraph): boolean {
  return circuitSubstance(before) !== circuitSubstance(after);
}

// ── The registry ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The op registry for ONE document.
 *
 * Part types are per pin signature, so the registry cannot be a module constant — it is rebuilt from the
 * document's own parts. Every part node's type is registered by construction, which is what stops a node
 * rendering with no sockets and no wires.
 */
export function edaRegistry(graph: OpGraph): OpRegistry {
  const registry = createOpRegistry();

  registry.register({
    type: NET_NODE_TYPE,
    category: "Nets",
    inputs: [],
    // Channels, one per pin and one per conductor: a net is many things joined, each its own wire.
    variadic: [
      { id: "pins", name: "Pin", type: NET_PORT },
      { id: COPPER_PORT, name: "Copper", type: COPPER_PORT },
    ],
    outputs: [],
    defaultInputs: () => ({}),
    evaluate: () => ({}),
  } satisfies OpDef);

  registry.register({
    type: CONDUCTOR_NODE_TYPE,
    category: "Copper",
    inputs: [],
    // A conductor is a SOURCE, exactly as a part is: the net consumes it. That direction is what lets
    // one net own many conductors while each conductor belongs to at most one net.
    outputs: [{ id: COPPER_PORT, name: "Copper", type: COPPER_PORT }],
    // NO defaults. A conductor with no width, no layer and no points is not a smaller conductor; it is
    // a piece of copper nobody drew, and a plausible default would be believed.
    defaultInputs: () => ({ kind: "run", points: [], widthMm: 0, layer: "", rule: "any" }),
    evaluate: (_node, inputs) => ({ [COPPER_PORT]: settingsFrom(inputs) }),
  } satisfies OpDef);

  registry.register({
    type: BOARD_NODE_TYPE,
    category: "Board",
    inputs: [{ id: STACK_PORT, name: "Cross-section", type: "stack" }],
    outputs: [{ id: "board", name: "Board", type: "board" }],
    defaultInputs: () => ({ layers: [] }),
    evaluate: (_node, inputs) => ({ board: settingsFrom(inputs, [STACK_PORT]) }),
  } satisfies OpDef);

  registry.register({
    type: STACK_NODE_TYPE,
    category: "Board",
    inputs: [],
    outputs: [{ id: STACK_PORT, name: "Cross-section", type: "stack" }],
    // NO defaults: a cross-section is a shape with no values (see ./layer-stack). An empty stack reports
    // that the solid is not derivable; a stack pre-filled with a plausible copper weight would be believed.
    defaultInputs: () => ({ id: "stack", domain: "pcb", units: "mm", layers: [] }),
    evaluate: (_node, inputs) => ({ [STACK_PORT]: settingsFrom(inputs) }),
  } satisfies OpDef);

  registry.register({
    type: MASKS_NODE_TYPE,
    category: "Board",
    inputs: [],
    outputs: [{ id: "masks", name: "Masks", type: "planar" }],
    defaultInputs: () => ({ polygons: [], unitUmPerDb: 0 }),
    evaluate: (_node, inputs) => ({ masks: settingsFrom(inputs) }),
  } satisfies OpDef);

  registry.register({
    type: SOURCE_NODE_TYPE,
    category: "Sources",
    inputs: [],
    outputs: [{ id: "text", name: "Source", type: "text" }],
    defaultInputs: () => ({ name: "", role: "other", text: "" }),
    evaluate: (_node, inputs) => ({ text: (inputs as Partial<EdaSourceParams>).text ?? "" }),
  } satisfies OpDef);

  // ── the schematic sheet ────────────────────────────────────────────────────────────────────────
  // Four node types, and every connection on the sheet is a real edge between them. See
  // `./schematic/sheet.ts` for why the placement's OUTPUT PORTS being the unit's pins is where the
  // multi-unit correctness lives.
  registry.register({
    type: SCH_JUNCTION_TYPE,
    category: "Schematic",
    inputs: [],
    outputs: [{ id: VERTEX_PORT, name: "Vertex", type: NET_PORT }],
    defaultInputs: () => ({ at: { x: 0, y: 0 } }),
    evaluate: () => ({}),
  } satisfies OpDef);

  registry.register({
    type: SCH_WIRE_TYPE,
    category: "Schematic",
    // TWO CHANNELS, one per end: a wire with one end is a wire that is missing something.
    inputs: [],
    variadic: [{ id: WIRE_ENDS_PORT, name: "End", type: NET_PORT, min: 2, max: 2, count: 2 }],
    outputs: [],
    defaultInputs: () => ({}),
    evaluate: () => ({}),
  } satisfies OpDef);

  registry.register({
    type: SCH_LABEL_TYPE,
    category: "Schematic",
    inputs: [{ id: LABEL_PORT, name: "On", type: NET_PORT }],
    outputs: [],
    defaultInputs: () => ({ text: "" }),
    evaluate: () => ({}),
  } satisfies OpDef);

  const seen = new Set<string>();
  for (const part of readParts(graph)) {
    const type = part.node.type;
    if (seen.has(type)) continue;
    seen.add(type);
    const pins = part.params.pins;
    registry.register({
      type,
      category: "Parts",
      inputs: [],
      // A part is a SOURCE: its pins are outputs and the nets consume them. That direction is what keeps
      // two pins of one part on one net as two distinguishable wires — an edge is identified by its
      // endpoints' ports, so per-pin sockets have to be on the side that has per-pin identity.
      //
      // `@part` is one more output, and it is what makes "this symbol shows that part" a graph EDGE
      // rather than a string in params (L2). It cannot collide with a pin socket: `@` is outside the
      // id alphabet `slugId` produces, and `assertSocketsDoNotShadowPartPort` states it for ids that
      // arrived verbatim from an import.
      outputs: [
        ...pins.map((p) => ({ id: p.id, name: pinLabel(p.number, p.name), type: NET_PORT })),
        { id: PART_BODY_PORT, name: "Part", type: "part" },
      ],
      defaultInputs: () => ({ ref: "", pins: pins.map((p) => ({ ...p })) }),
      evaluate: (node) =>
        Object.fromEntries(pins.map((p) => [p.id, { ref: node.label ?? node.id, pin: p.number }])),
    } satisfies OpDef);
  }

  // A placement's type is the signature of the UNIT it shows, so two units of one part are two types
  // with two different port sets — registered from the placements the document actually holds,
  // exactly as part types are.
  const seenSymbols = new Set<string>();
  const partsById = new Map(readParts(graph).map((p) => [p.node.id, p]));
  for (const node of Object.values(graph.nodes)) {
    if (!isPlacementType(node.type) || seenSymbols.has(node.type)) continue;
    seenSymbols.add(node.type);
    const part = partOfPlacement(graph, node, partsById);
    const params = placementParams(node);
    const pins = part ? unitPins(part, params.unit, params.style) : [];
    registry.register({
      type: node.type,
      category: "Schematic",
      inputs: [{ id: PART_PORT, name: "Part", type: "part" }],
      outputs: pins.map((p) => ({ id: p.id, name: pinLabel(p.number, p.name), type: NET_PORT })),
      defaultInputs: () => ({ unit: 1, style: 1, at: { x: 0, y: 0 }, rot: 0, mirror: "" }),
      evaluate: () => ({}),
    } satisfies OpDef);
  }

  return registry;
}

// ── Building a document ──────────────────────────────────────────────────────────────────────────────

/** One part, as a caller describes it before it becomes a node. */
export interface PartSpec extends EdaPartParams {}
/** One net, as a caller describes it: a name, and the (partRef, pin socket id) pairs on it. */
export interface NetSpec {
  name: string;
  code?: number;
  contacts: { ref: string; pin: string }[];
  /**
   * The conductors this net's copper is made of — by INDEX into {@link CircuitSpec.conductors}.
   *
   * An index rather than an inline object because the same conductor is one node in the graph and a
   * net names it; inlining it here would let two nets hold two copies of one piece of metal.
   */
  copper?: number[];
}

export interface CircuitSpec {
  id: string;
  name?: string;
  rung?: "board" | "die";
  parts: PartSpec[];
  nets: NetSpec[];
  /**
   * Every conductor on the board, in one flat roster. A net names the ones it owns by index; the ones
   * NO net names are the board's net-0 copper, which is real content belonging to nothing.
   */
  conductors?: EdaConductor[];
  /** Existing native identities when rebuilding; references must not follow roster renumbering. */
  conductorIds?: string[];
  board?: EdaBoardParams | null;
  stack?: LayerStack | null;
  masks?: MaskLayout | null;
  /** Whole foreign documents carried verbatim — see {@link EdaSourceParams}. */
  sources?: EdaSourceParams[];
  /** Extra graph meta (import provenance, the import report) — file meta, not circuit content. */
  meta?: Record<string, unknown>;
}

/**
 * Assemble a circuit document from parts + nets + the board.
 *
 * The ONE place a graph is built, so node ids, part types and pin sockets are derived by one rule and
 * every reader can rely on them. A part with no placement is legal and stays legal — it is a part that
 * has not been put on the board yet, which the KiCad exporter (and only it) refuses to emit.
 */
export function buildCircuit(spec: CircuitSpec): OpGraph {
  const nodes: Record<string, GraphNode> = {};
  const taken = new Set<string>([BOARD_NODE_ID, STACK_NODE_ID, MASKS_NODE_ID]);
  const partNodeId = new Map<string, string>();

  for (const part of spec.parts) {
    const id = uniqueSlugId(`part_${part.ref}`, `part_${partNodeId.size + 1}`, taken);
    partNodeId.set(part.ref, id);
    nodes[id] = {
      id,
      type: partTypeFor(part.pins),
      label: part.ref,
      inputs: { ...part } as unknown as Record<string, unknown>,
    };
  }

  // CONDUCTORS FIRST, so a net can bind them. Rebuilds preserve prior native identities; new
  // conductors receive deterministic roster-based ids. Saved via references must not move when
  // another conductor is removed or a polyline is restored from its exchanged segments.
  if (spec.conductorIds && spec.conductorIds.length !== (spec.conductors?.length ?? 0))
    throw new Error("A conductor rebuild must preserve one identity per conductor.");
  const conductorNodeId: string[] = [];
  for (const [index, conductor] of (spec.conductors ?? []).entries()) {
    const priorId = spec.conductorIds?.[index];
    if (priorId !== undefined && (!priorId || taken.has(priorId)))
      throw new Error(`Conductor identity "${priorId}" is empty or conflicts with another node.`);
    const id = priorId ?? uniqueSlugId(`cu_${index + 1}`, `cu_${index + 1}`, taken);
    taken.add(id);
    conductorNodeId.push(id);
    nodes[id] = {
      id,
      type: CONDUCTOR_NODE_TYPE,
      label: conductorLabel(conductor),
      inputs: { ...conductor } as unknown as Record<string, unknown>,
    };
  }

  for (const net of spec.nets) {
    const id = uniqueSlugId(`net_${net.name}`, `net_${net.code ?? taken.size}`, taken);
    const bindings: PortBinding[] = [];
    for (const contact of net.contacts) {
      const node = partNodeId.get(contact.ref);
      if (!node) continue; // a net naming a part the roster never listed: drop the wire, not the net.
      bindings.push({ node, port: contact.pin });
    }
    const copper: PortBinding[] = [];
    for (const index of net.copper ?? []) {
      const node = conductorNodeId[index];
      // A net naming a conductor the roster never listed: drop the wire, not the net — the same rule
      // the contacts above follow, for the same reason.
      if (node) copper.push({ node, port: COPPER_PORT });
    }
    nodes[id] = {
      id,
      type: NET_NODE_TYPE,
      label: net.name,
      // Channels, one per pin and one per conductor — a net with one thing on it shows one channel.
      inputs: {
        ...(net.code !== undefined ? { code: net.code } : {}),
        ...variadicInputs("pins", bindings),
        ...variadicInputs(COPPER_PORT, copper),
      },
    };
  }

  for (const source of spec.sources ?? []) {
    const id = uniqueSlugId(`source_${source.name}`, `source_${taken.size}`, taken);
    nodes[id] = {
      id,
      type: SOURCE_NODE_TYPE,
      label: source.name,
      inputs: { ...source } as unknown as Record<string, unknown>,
    };
  }

  const outputs: string[] = [];
  if (spec.stack) {
    nodes[STACK_NODE_ID] = {
      id: STACK_NODE_ID,
      type: STACK_NODE_TYPE,
      label: spec.stack.process?.name ?? "Cross-section",
      inputs: spec.stack as unknown as Record<string, unknown>,
    };
  }
  if (spec.masks) {
    nodes[MASKS_NODE_ID] = {
      id: MASKS_NODE_ID,
      type: MASKS_NODE_TYPE,
      label: spec.masks.libName ?? "Masks",
      inputs: spec.masks as unknown as Record<string, unknown>,
    };
    outputs.push(MASKS_NODE_ID);
  }
  if (spec.board) {
    nodes[BOARD_NODE_ID] = {
      id: BOARD_NODE_ID,
      type: BOARD_NODE_TYPE,
      label: "Board",
      inputs: {
        ...(spec.board as unknown as Record<string, unknown>),
        [STACK_PORT]: spec.stack ? wire(STACK_NODE_ID, STACK_PORT) : null,
      },
    };
    outputs.unshift(BOARD_NODE_ID);
  }

  return {
    id: `eda:${spec.id}`,
    nodes,
    ...(outputs.length ? { outputs } : {}),
    meta: {
      // Read by the host adapter to look up per-domain declarations.
      domain: "eda",
      rung: spec.rung ?? "board",
      ...(spec.name ? { name: spec.name } : {}),
      ...(spec.meta ?? {}),
    },
  };
}

/**
 * A new, empty circuit: a board with the layer NAMES a KiCad board is built around, and nothing else.
 *
 * The layer table is a naming convention, not a physical claim — it says which planes exist, never how
 * thick or what they are made of. There is deliberately NO stack node and NO thickness: a fresh document
 * reports that its solid is not derivable until somebody authors a cross-section, which is the truth.
 */
export function blankCircuit(name = "Circuit"): OpGraph {
  return buildCircuit({
    id: "new",
    name,
    parts: [],
    nets: [],
    board: {
      layers: [
        { ordinal: 0, name: "F.Cu", type: "signal" },
        { ordinal: 31, name: "B.Cu", type: "signal" },
        // Back before front, which is not a style choice: KiCad's PCB_LAYER_ID assigns the BACK layer
        // the lower ordinal in every non-copper front/back pair (…B_Paste 34, F_Paste 35, B_SilkS 36,
        // F_SilkS 37, B_Mask 38, F_Mask 39…). See ./circuit.test.ts, which pins this against a verbatim
        // layer block from KiCad's own demo board rather than against anything in this package.
        { ordinal: 36, name: "B.SilkS", type: "user" },
        { ordinal: 37, name: "F.SilkS", type: "user" },
        { ordinal: 44, name: "Edge.Cuts", type: "user" },
      ],
    },
  });
}
