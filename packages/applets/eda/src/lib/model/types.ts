// THE BOARD ELEMENT VIEWS — what the PCB tools and the PCB editor read.
//
// They are a view over the DOCUMENT (`model/circuit.ts`'s `eda.conductor` nodes, parts, nets and layer
// table), projected by the ONE module `./board-view.ts`. KiCad text reaches them only through the
// importer (`model/kicad-import.ts`), at the edge, and leaves only through the exporter.
//
// `id` names the element: in a selection, a report, a refusal, a DRC violation or a fill result, and it
// is what an edit is addressed to. `node` is the document node the element is part of (a conductor, a
// part, the board): a run of n points is n-1 tracks with n-1 ids and one node.
//
// `mount` travels. A conductor drawn on an unwrapped curved surface is not a flat trace in another
// frame, and every board tool that cannot handle one refuses, naming the element and the mount.

import type { Pt } from "../core/geometry";
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";
import type { SList } from "../core/sexpr";

/**
 * WHERE AN ELEMENT'S 2D DOMAIN LIVES.
 *
 * `plane` — the copper layer's own datum plane. Every ordinary PCB, and the only thing a `.kicad_pcb`
 * can express.
 *
 * `unwrap` — an UNWRAPPED CURVED SURFACE: the element's points are coordinates in a flattened atlas,
 * not board millimetres, and the map back onto the part is the atlas's lift. A distance measured in
 * these coordinates is the FLAT ruler's, which on a non-isometric unwrap is not the distance on the
 * part — the plausible-wrong-answer a theorem guarantees.
 */
export type MountKind = "plane" | "unwrap";

/** The identity every board element carries. */
export interface ElementIdentity {
  /** Stable string identity of the element. What a selection and an edit name. */
  id: string;
  /** The id of the document node the element is part of. */
  node: string;
}

// ---- PCB element views ----

export interface PadView extends ElementIdentity {
  /** The owning footprint's {@link FootprintView.id}. */
  footprint: string;
  number: string;
  padType: string; // smd | thru_hole | np_thru_hole | connect
  shape: string; // rect | circle | oval | roundrect | custom | trapezoid
  at: Pt; // absolute (board) coords
  local: Pt; // footprint-local coords
  rot: number; // absolute rotation
  size: { w: number; h: number };
  drill?: { w: number; h: number; oval: boolean };
  layers: string[];
  net: number;
  netName: string;
  roundrectRatio?: number;
  /** Solder mask opening past the copper, mm: the pad's, else its footprint's, else the board's (KiCad's default 0). */
  maskMargin?: number;
  /** Paste stencil past the copper, mm, and as a share of the pad's size on each axis (the same order of rules). */
  pasteMargin?: number;
  pasteRatio?: number;
  /** How a zone of its net joins it, when the pad or its footprint says so (KiCad's `zone_connect`, its own relief). */
  zone?: import("./kicad-forms").PadZone;
}

export interface FootprintView extends ElementIdentity {
  uuid: string;
  libId: string;
  ref: string;
  value: string;
  /** KiCad footprint properties, including durable BOM identity fields such as IPN/Manufacturer/MPN. */
  properties?: Record<string, string>;
  layer: string; // F.Cu or B.Cu
  at: Pt;
  rot: number;
  path?: string; // sheet path linking to schematic symbol
  pads: PadView[];
  attr: string[];
  /**
   * Footprint sub-forms the native model does not describe — `(model …)`, properties — carried
   * verbatim on the part (`EdaPartParams.foreign`), so nothing has to reach back into a file for them.
   */
  foreign: SList[];
}

/**
 * ONE LEG OF COPPER — the projection of a single segment of an `eda.conductor` run.
 *
 * **It carries `points`, `widthMm`, `layer` and `mount`, which is the document's OWN vocabulary
 * ({@link EdaConductor}'s `run` arm), and it carries them for the reason the whole arc exists.**
 * `{ start, end, width, layer }` is the shape the planar extraction stack was built on, and the
 * reason that stack could never express a conformal conductor is that the assumption — *copper is
 * two 2D endpoints against a reference plane* — was written into the TYPE, so every consumer
 * inherited it whether or not the geometry supported it. A view is not exempt from that: it is what
 * DRC, the router, the zone filler, the canvas, the Gerber writer and the 3D render actually read,
 * so a view spelled as the quartet re-teaches every one of them the assumption.
 *
 * A centreline is a list of points; a width is applied to it by an offset WITHIN the plane; the
 * plane is named by `layer` and may not be a plane at all, which is what `mount` says. The document
 * spells that `points` / `widthMm` / `layer` / `mount`, and so does this.
 *
 * `scripts/checks/check-copper-representation.mjs` rule 2 fails the build if the quartet returns.
 */
export interface TrackView extends ElementIdentity {
  /** The leg's two ends, in the mount's own coordinates. A run of n points projects n-1 of these. */
  points: readonly [Pt, Pt];
  /** The run's routing rule: the angles its legs take between its points (the board file's `<trace rule>`). */
  rule: RoutingRule;
  /**
   * The leg as its copper lies: its two ends and the corners `routeLegs` puts between them under `rule` (the 3D
   * board's `route` op runs the same function). A leg its rule already allows is its two ends. The views, DRC and
   * every fabrication output read this, never `points`, as the copper.
   */
  route: readonly Pt[];
  /** Finished width in mm — the 1D→2D offset, an extrusion WITHIN the plane. */
  widthMm: number;
  layer: string;
  net: number;
  uuid: string;
  mount: MountKind;
}

/** The straight pieces of a track's copper: its `route`, pairwise. A leg its rule allows is one piece. */
export function trackPieces(track: Pick<TrackView, "route">): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  for (let i = 0; i + 1 < track.route.length; i++) out.push([track.route[i]!, track.route[i + 1]!]);
  return out;
}

export interface ArcTrackView extends ElementIdentity {
  /** Exactly three: start, a point ON the arc, end — {@link EdaConductor}'s `arc` arm, verbatim. */
  points: readonly [Pt, Pt, Pt];
  /** Finished width in mm — the 1D→2D offset, an extrusion WITHIN the plane. */
  widthMm: number;
  layer: string;
  net: number;
  uuid: string;
  mount: MountKind;
}

export interface ViaView extends ElementIdentity {
  at: Pt;
  size: number;
  drill: number;
  layers: string[];
  net: number;
  uuid: string;
  mount: MountKind;
}

export interface ZoneView extends ElementIdentity {
  net: number;
  netName: string;
  layers: string[];
  outline: Pt[];
  /** The gap its fill keeps from copper of other nets, when the zone says one (`ZoneSettings`). */
  clearance?: number;
  /** How it joins pads of its net, the least width of its copper, its thermal relief, when the zone says them (`ZoneSettings`). */
  connect?: import("./kicad-forms").ZoneConnect;
  minThickness?: number;
  thermalGap?: number;
  thermalBridge?: number;
  /** Where two zones of different nets overlap, the one of the higher priority is filled. */
  priority: number;
  /**
   * The zone's REALISED copper.
   *
   * DERIVED, never authored: it is a function of the outline, the net, the clearances and every other
   * piece of copper on the board, so a renamed net or a moved track makes it wrong. A `.kicad_pcb`
   * stores it (and KiCad discards it on edit for exactly that reason); the native document does NOT,
   * and `filled_polygon` is dropped at the exchange boundary. So this is empty until a fill runs, and
   * the fill hands its result back to the board it read ({@link ZoneFillSink}).
   */
  filledPolygons: { layer: string; pts: Pt[] }[];
  mount: MountKind;
}

/**
 * A STROKED GRAPHIC — silkscreen, courtyard, fabrication notes and the `Edge.Cuts` outline.
 *
 * **Not copper**, and it still speaks `points`. Two reasons, and the second is the load-bearing one.
 * A graphic is a path with a stroke, exactly as a run is: `poly` already carried its geometry as a
 * point list while `line`/`arc`/`rect` carried theirs as named corners, so a consumer switching on
 * `kind` had two vocabularies for one idea and `graphicSegments` had to translate between them.
 * And a shape matcher cannot tell a silkscreen line from a trace — nor should it have to, because
 * the point of the law is that NO declaration teaches the planar-endpoint assumption, and a
 * silkscreen line that spells it is exactly where the next renderer will copy it from.
 *
 * `points` means, per `kind`: `line` two ends; `arc` start, a point ON the arc, end; `circle` the
 * centre and a point on the rim; `rect` two opposite corners; `poly` the corners in order.
 */
export type GraphicView = ElementIdentity &
  (
    | { kind: "line"; points: readonly [Pt, Pt]; widthMm: number; layer: string }
    | { kind: "arc"; points: readonly [Pt, Pt, Pt]; widthMm: number; layer: string }
    | {
        kind: "circle";
        /** The centre, then a point on the rim. */
        points: readonly [Pt, Pt];
        widthMm: number;
        layer: string;
        filled: boolean;
      }
    | {
        kind: "rect";
        /** Two opposite corners. */
        points: readonly [Pt, Pt];
        widthMm: number;
        layer: string;
        filled: boolean;
      }
    | { kind: "poly"; points: Pt[]; widthMm: number; layer: string; filled: boolean }
  );

export interface TextView extends ElementIdentity {
  text: string;
  at: Pt;
  rot: number;
  layer: string;
  size: number;
  thickness: number;
  kind: string;
  /** Character width, mm, when it is not the height (KiCad's second font size). */
  sizeX?: number;
  /** KiCad's `justify`: centred on `at` unless it says otherwise. */
  justify?: { h?: "left" | "center" | "right"; v?: "top" | "center" | "bottom" };
  /** Drawn mirrored (KiCad's `justify mirror`), as bottom-side text is. */
  mirror?: boolean;
  /** Not drawn (KiCad's `hide`). */
  hidden?: boolean;
  /** A footprint's text: turned to read upright, as KiCad draws it. */
  keepUpright?: boolean;
}

export interface LayerDef {
  ordinal: number;
  name: string;
  type: string;
  userName?: string;
}

// ---- DRC / ERC results (shared shape) ----
export interface RuleViolation {
  severity: "error" | "warning";
  rule: string;
  message: string;
  at?: Pt;
  items?: string[];
  /** A design rule: the document nodes the violation is about (a conductor, a pad's part), one per item; for
   *  `unconnected`, the elements at the ends of each connection it leaves open. */
  nodes?: string[];
  /** An electrical rule, and `unconnected`: the net it is on. */
  net?: string;
  /** An electrical rule, and `unconnected`: the pins it is about, each by its part's reference and its pin number. */
  pins?: { ref: string; pin: string; name?: string; type?: string }[];
}

// ---- Netlist (output of connectivity) ----
/** An explicitly authored vendor macro instance. Keys name card formals; values name native pin IDs. */
export interface SpiceInstanceBinding {
  id: string;
  model: string;
  terminals: Record<string, string>;
}

export interface NetlistNode {
  ref: string; // component reference (R1, U3…)
  pin: string; // pin number
  pinId?: string; // exact native socket identity for declared vendor bindings
  pinName?: string;
  pinType?: string;
  uuidPath?: string; // sheet path of the symbol
}
export interface NetlistNet {
  name: string;
  code: number;
  nodes: NetlistNode[];
}
export interface Netlist {
  nets: NetlistNet[];
  components: {
    ref: string;
    value: string;
    footprint: string;
    libId: string;
    uuidPath: string;
    spiceInstances?: readonly SpiceInstanceBinding[];
  }[];
}
