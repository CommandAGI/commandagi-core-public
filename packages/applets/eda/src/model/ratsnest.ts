/**
 * (c) — THE RATSNEST: the derived DIFFERENCE between schematic intent and PCB realisation.
 *
 * `@commandagi/app-3d-design/model/binding.ts` states the three-way split this module completes:
 *
 *     schematic       the NET RELATION — which pins are MEANT to be connected      AUTHORED INTENT
 *     PCB             the BINDING GRAPH — which pads are actually joined by copper REALISED
 *     ratsnest / DRC  the DIFFERENCE between them                                  DERIVED, never stored
 *
 * An unrouted net is intent with no realisation; a short is realisation with no intent. Neither is an
 * error class somebody invented — each is a NAMED DIFF, and a crosshair disappears the moment the
 * binding exists rather than when someone re-runs a check.
 *
 * ── WHY IT LIVES IN `app-eda` ───────────────────────────────────────────────────────────────────────
 *
 * The same argument `model/layer-planes.ts` makes: `app-eda` depends on `app-3d-design` and not the
 * reverse, so this is the only package that can see BOTH halves. A ratsnest in the 3D package could
 * not read a netlist without inverting the dependency or copying the type.
 *
 * ── THERE IS NO SECOND CONNECTIVITY DERIVATION HERE ─────────────────────────────────────────────────
 *
 * Grep this file for a distance, a tolerance or a quantization applied to COPPER and you will not find
 * one. Realisation is `realisedNets(doc)` — a union-find over DECLARED bindings, computed once, in the
 * package that owns it. Intent is the net nodes' own binding lists, read straight off the graph. This
 * module computes neither; it JOINS them and subtracts.
 *
 * 2026-10-22: A BOARD'S COPPER IS READ AS THE 2D RATSNEST, THE DRC AND THE ROUTER READ IT. When the circuit is a
 * board (it has a `board` node), the islands of `realisedNets` are joined by what `copperTopology` joins on that
 * board: copper joined where it is drawn (a `net=`-only track whose end lands in a pad) and what a pour's fill
 * covers. That is the board's one connectivity read, not a second one; without it the 3D view drew airwires the 2D
 * ratsnest, the DRC and the router do not (microfab EDA-03, EDA-06).
 *
 * The MST here is not connectivity either: it is the presentation of a difference that already exists.
 * WHICH islands an unrouted net has is decided entirely by `realisedNets`; the spanning tree only
 * chooses the shortest set of hops to DRAW between them, which is what "airwire" has always meant. The
 * one distance in this file is that drawing length, and no electrical question reads it.
 *
 * ── 2026-09-09: THE SECOND ONE IS GONE ──────────────────────────────────────────────────────────────
 *
 * Until this date the paragraph above was true of this FILE and false of this PACKAGE:
 * `src/lib/engine/ratsnest.ts` carried the eda-x engine's own ratsnest, `const COINCIDENT = 0.01` and
 * a union-find over pad, via and track endpoints within that tolerance — the pin-tip-coincidence
 * convention this arc exists to delete. It was live, imported by `ui/components/PcbEditor.tsx` and by
 * `lib/engine/autoroute.ts`, and it was what the 2D board editor drew.
 *
 * Connectivity is declared now: a KiCad board's coincidences are admitted ONCE, at the import
 * (`admitBoardContacts`, `model/conductor-bindings.ts`), and every board tool reads the declared
 * `doc.routingTopology()`. `lib/engine/drc.ts` carried an independently-tuned copy of the same fact
 * (`TOUCH = 0.01`, shape overlap rather than point coincidence) and it is gone too.
 *
 * ── THE CORRESPONDENCE IS DECLARED (L3, in the one place it could still have been a convention) ─────
 *
 * A diff needs a correspondence, and the two halves are two documents today. KiCad's is the reference
 * designator, matched by name across the files — the same shape as deriving connectivity from pin-tip
 * coincidence, and wrong in the same silent way when a designator is reused or renamed. So:
 *
 *   • which PLACEMENT realises which schematic part is `ComponentFootprint.part`, an explicit reference
 *     to the circuit part node. A placement with a footprint and no `part` is REPORTED by name
 *     ({@link RatsnestDiff.undeclared}) and contributes nothing, rather than being matched by `ref`;
 *   • which PADS one schematic pin corresponds to is the footprint's own `terminal`, which is the part
 *     naming its own pin on both sides. A through-hole pin declares a pad per layer under ONE terminal,
 *     and those pads are ONE intent terminal here — a fact about the correspondence, not a claim about
 *     copper. (`conductorOwnedPads` deliberately joins no component pads, because a resistor's two pads
 *     are not shorted; a single PIN's pads across layers are the same pin, and the footprint says so.)
 *
 * ── WHAT IT PRODUCES ────────────────────────────────────────────────────────────────────────────────
 *
 * W11's derived-annotation layer: {@link DerivedMarker}s that are owned by a producer, die when that
 * producer's inputs move, and cannot be written into the saved document at all. The markers are
 * anchored `topo` at the PAD's producer feature on purpose — that makes the anchor a dependency edge
 * (L2) that `DerivedAnnotationLayer.publish` checks against the producer's own closure, so a crosshair
 * pinned to geometry the producer never declared is refused rather than drawn.
 */

import { type OpGraph } from "@commandagi/document/graph";
import {
  DerivedAnnotationLayer,
  derivedMarker,
  type AnnotationProducer,
  type DerivedAnnotation,
  type DerivedMarker,
  type DerivedRead,
} from "@commandagi/3d-core/derived-annotations";
import { realisedNets } from "@commandagi/3d-core/binding";
import {
  CONDUCTOR_TYPES,
  TERMINAL_PRODUCER_TYPES,
  conductorOwnedPads,
  documentPads,
  type Pad,
  type PadId,
} from "@commandagi/3d-core/terminals";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { planePoint } from "@commandagi/3d-core/field-overlay";
import type { ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { boardParams, circuitSubstance, readNets, readParts } from "./circuit";
import { projectBoard } from "../lib/model/board-view";
import { copperTopology } from "../lib/engine/copper-topology";

import { wiresInto, literals } from "@commandagi/document/graph";
/** A feature id. `app-3d-design` keeps its `Id` alias module-private; it is a string. */
type Id = string;

/** The producer id every ratsnest annotation belongs to. One per document; a second would be two answers. */
export const RATSNEST_PRODUCER_ID = "eda.ratsnest";

/** A ratsnest could not be derived at all. Distinct from a diff that reports problems IN the design. */
export class RatsnestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RatsnestError";
  }
}

// ── What the schematic says ─────────────────────────────────────────────────────────────────────────

/** One (part, pin) the schematic places on a net. */
export interface IntentPin {
  /** The circuit part NODE id — what `ComponentFootprint.part` names. */
  part: string;
  /** The part's reference designator, for a sentence a human reads. */
  ref: string;
  /** The pin's printed number — the same string a `FootprintPad.terminal` carries. */
  pin: string;
  net: string;
}

/** An intent pin with no realisation at all, and the reason there is none. */
export interface UnrealisedPin extends IntentPin {
  reason: string;
}

/** Pads the copper joins whose schematic nets differ. Realisation with no intent. */
export interface RatsnestShort {
  pads: PadId[];
  /** The distinct intent nets found on one piece of copper, sorted. */
  nets: string[];
}

/** One hop still to route: the shortest set of them spans an unrouted net's islands. */
export interface RatsnestAirwire {
  net: string;
  from: PadId;
  to: PadId;
  lengthMm: number;
}

/** THE DIFF. Every field is intent minus realisation, or realisation minus intent, and says which. */
export interface RatsnestDiff {
  /** Hops still to route, sorted by net then by endpoint. */
  airwires: RatsnestAirwire[];
  /**
   * Nets with more than one realised pad, all of them already on one piece of copper.
   *
   * A net with exactly ONE realised pad is in neither this list nor {@link airwires}: there is nothing
   * to route it to. Whether a one-pin net is a defect is a question about the schematic (ERC), and
   * answering it here would be this module holding an opinion about intent rather than differencing it.
   */
  routedNets: string[];
  /** Intent that has no copper to compare against. */
  unrealised: UnrealisedPin[];
  /** Copper joining pads the schematic puts on different nets. */
  shorts: RatsnestShort[];
  /** Placements with a footprint that name no schematic part — the correspondence, refused by name. */
  undeclared: Id[];
  /** Pads no intent net names: copper that is not in the schematic at all. */
  unclaimed: PadId[];
  /**
   * CONDUCTORS THAT DECLARE NO BINDING AND OWN NO PADS — copper that realises nothing, in this model.
   *
   * Not a design defect and not a diff: it is a fact about the DOCUMENT that changes how every other
   * field of this diff must be read, and reporting it is the only thing standing between an honest
   * overlay and a very confident lie.
   *
   * Realisation here is `realisedNets`, a union-find over DECLARED bindings and nothing else (L3) —
   * there is no coincidence test, by design. A board IMPORTED from KiCad has no declared bindings at
   * all: its copper carries net NUMBERS, and a net number is a claim about intent, not a statement
   * that this segment touches that pad. Deriving bindings from equal net numbers would say a board is
   * routed whenever the designer said which net a stray track belongs to, which is precisely the
   * plausible-wrong-answer class this module exists to close — KiCad's own ratsnest does not do it
   * either.
   *
   * So on an imported board EVERY net is unrouted by this diff, correctly and uselessly, and a surface
   * that draws the crosshairs without saying so tells the user their finished board is empty. This is
   * how it says so. It empties itself the moment the copper carries bindings, which is what
   * `bindTraceEndpoint` writes and what W5/W7 make the import produce.
   */
  unbound: Id[];
}

// ── Geometry: a pad's world position, read off the plane it declares ───────────────────────────────

/**
 * A pad in world millimetres. Pure: the layer plane's own frame carries it, no kernel involved.
 *
 * BOTH HALVES ARE BORROWED RATHER THAN RE-DERIVED, and the first version of this function got both
 * wrong in the same way — by writing them out again:
 *
 *   • the arithmetic is `planePoint` from `@commandagi/app-3d-design/model/field-overlay`, which is
 *     `origin + u*a + v*b` — the same three lines this file used to carry. Two copies of one formula
 *     is the standing prohibition, and the concrete cost was not duplication but DIVERGENCE: they
 *     resolved the plane differently (see below) and so disagreed about where a board's copper layers
 *     live, which decided whether surface (c) ran at all.
 *   • the lookup is `documentPlane`, which is `model/datum-planes.ts`'s ONE answer to "what plane does
 *     this id name" — the resolved `datumPlane` FEATURES, then `doc.planes` as the base case. That
 *     ORDER is the load-bearing half and this comment had it backwards. W4's copper layer planes are
 *     features, so reading `doc.planes` alone reported every pad on a generated board as a dangling
 *     reference to a plane the document plainly holds; and reading it FIRST is worse, because a board
 *     that has been materialised once and then had its cross-section edited holds both entries under
 *     one id and the stale one wins. `model/pcb-mode-real-board.test.ts` drives exactly that document.
 */
export function padPoint(doc: ThreeDDocument, pad: Pad): Vec3 {
  const plane = documentPlane(doc, pad.plane);
  if (!plane)
    throw new RatsnestError(
      `pad "${pad.id}" is on copper layer "${pad.layer}", whose datum plane "${pad.plane}" is neither ` +
        `a named plane of this document nor a datum-plane feature in it. A crosshair placed at its ` +
        `remembered coordinates would sit in space and look exactly like one that is on the board.`,
    );
  return planePoint(plane, pad.at[0], pad.at[1]);
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// ── The correspondence ─────────────────────────────────────────────────────────────────────────────

/** Which placement realises which circuit part node, and what could not be answered. */
export interface PartCorrespondence {
  /** Circuit part node id → the placement feature that declares it. */
  placementOf: Map<string, Id>;
  /** Placements with a footprint and no declared `part`, sorted. */
  undeclared: Id[];
}

/**
 * Read the declared correspondence, REFUSING an ambiguous one.
 *
 * Two placements naming one schematic part is not a diff to report — it is a question with two answers,
 * and every net through that part would be diffed against whichever placement was visited first.
 */
export function partCorrespondence(doc: ThreeDDocument): PartCorrespondence {
  const placementOf = new Map<string, Id>();
  const undeclared: Id[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (feature?.type !== "externalPart" || !feature.footprint) continue;
    const part = feature.footprint.part;
    if (!part) {
      undeclared.push(id);
      continue;
    }
    const already = placementOf.get(part);
    if (already)
      throw new RatsnestError(
        `placements "${already}" and "${id}" both declare that they realise schematic part "${part}". ` +
          `Which copper a pin is meant to reach would then depend on which feature was visited first, ` +
          `so this is refused rather than resolved: one part is realised by one placement.`,
      );
    placementOf.set(part, id);
  }
  return { placementOf, undeclared };
}

// ── The diff ───────────────────────────────────────────────────────────────────────────────────────

/** A minimum spanning tree over points, as index pairs. Prim's — the airwires an unrouted net needs. */
function spanningHops(points: Vec3[]): { a: number; b: number; d: number }[] {
  const m = points.length;
  const out: { a: number; b: number; d: number }[] = [];
  if (m < 2) return out;
  const inTree = new Array<boolean>(m).fill(false);
  const best = new Array<number>(m).fill(Infinity);
  const from = new Array<number>(m).fill(-1);
  best[0] = 0;
  for (let it = 0; it < m; it++) {
    let u = -1;
    let bd = Infinity;
    for (let i = 0; i < m; i++)
      if (!inTree[i] && best[i]! < bd) {
        bd = best[i]!;
        u = i;
      }
    if (u === -1) break;
    inTree[u] = true;
    if (from[u]! !== -1) out.push({ a: from[u]!, b: u, d: best[u]! });
    for (let v = 0; v < m; v++)
      if (!inTree[v]) {
        const d = distance(points[u]!, points[v]!);
        if (d < best[v]!) {
          best[v] = d;
          from[v] = u;
        }
      }
  }
  return out;
}

/**
 * What the board's copper joins (`copperTopology`: declared bindings, copper joined where it is drawn, pour fills),
 * as an island per board pad id (`<part node>/<pin socket>`). Null when the circuit is not a board. It joins islands
 * and declares nothing: no binding is written, so a run that declares none is still `unbound`.
 */
function boardCopper(circuit: OpGraph): { islandOfPad: Map<string, number> } | null {
  if (!boardParams(circuit)) return null;
  const topology = copperTopology(projectBoard(circuit));
  const parent = topology.points.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  for (const [a, b] of topology.joins) {
    const pa = topology.points[a]!, pb = topology.points[b]!;
    if (pa.net <= 0 || pa.net !== pb.net) continue;
    parent[find(a)] = find(b);
  }
  const islandOfPad = new Map<string, number>();
  topology.points.forEach((point, i) => {
    if (point.contact?.kind === "pad" && point.net > 0) {
      const island = find(i), seen = islandOfPad.get(point.contact.id);
      // A through-hole pad's faces are one pad: its islands are one.
      if (seen === undefined) islandOfPad.set(point.contact.id, island);
      else parent[find(island)] = find(seen);
    }
  });
  for (const [pad, island] of islandOfPad) islandOfPad.set(pad, find(island));
  return { islandOfPad };
}

/**
 * INTENT MINUS REALISATION, and realisation minus intent.
 *
 * The realised half is `realisedNets(doc)` — computed once, in the package that owns bindings. The
 * intent half is the net nodes' own binding lists. Everything below is set arithmetic over the two.
 */
export function ratsnestDiff(circuit: OpGraph, doc: ThreeDDocument): RatsnestDiff {
  const { placementOf, undeclared } = partCorrespondence(doc);

  // Realisation: which piece of copper each pad is on, by the binding graph and nothing else.
  const islandOf = new Map<PadId, string>();
  for (const net of realisedNets(doc)) for (const pad of net.pads) islandOf.set(pad, net.id);

  const pads = documentPads(doc);

  // A board's copper joins islands the declared bindings leave apart (`boardCopper`).
  const copper = boardCopper(circuit);
  if (copper) {
    const partOfPlacement = new Map([...placementOf].map(([part, placement]) => [placement, part]));
    const pinIds = new Map(readParts(circuit).map((p) => [p.node.id, p.params.pins]));
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      let r = k;
      while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    const first = new Map<number, string>();
    for (const pad of pads) {
      if (pad.kind !== "component" || !pad.terminal) continue;
      const part = partOfPlacement.get(pad.producer);
      if (!part) continue;
      for (const pin of pinIds.get(part) ?? []) {
        if (pin.number !== pad.terminal) continue;
        const island = copper.islandOfPad.get(`${part}/${pin.id}`);
        if (island === undefined) continue;
        const mine = find(islandOf.get(pad.id) ?? pad.id);
        const theirs = first.get(island);
        if (theirs === undefined) first.set(island, mine);
        else if (find(theirs) !== mine) parent.set(mine, find(theirs));
      }
    }
    if (parent.size)
      for (const pad of pads) {
        const own = islandOf.get(pad.id) ?? pad.id, root = find(own);
        if (root !== own || islandOf.has(pad.id)) islandOf.set(pad.id, root);
      }
  }
  const padsByPin = new Map<string, Pad[]>();
  const pointOf = new Map<PadId, Vec3>();
  for (const pad of pads) {
    pointOf.set(pad.id, padPoint(doc, pad));
    if (pad.kind !== "component" || !pad.terminal) continue;
    const key = `${pad.producer} ${pad.terminal}`;
    const list = padsByPin.get(key);
    if (list) list.push(pad);
    else padsByPin.set(key, [pad]);
  }

  const parts = new Map(readParts(circuit).map((p) => [p.node.id, p]));
  const airwires: RatsnestAirwire[] = [];
  const routedNets: string[] = [];
  const unrealised: UnrealisedPin[] = [];
  /** Which intent net each pad is claimed by — the input to the SHORT half. */
  const intentOf = new Map<PadId, string>();

  for (const net of readNets(circuit)) {
    if (!net.name) continue;
    // Every pad this net's pins reach, grouped by the island the copper actually puts it on.
    const byIsland = new Map<string, Pad[]>();
    for (const binding of wiresInto(net.node, "pins")) {
      const part = parts.get(binding.node);
      if (!part || part.params.powerSymbol) continue;
      const pin = part.params.pins.find((p) => p.id === binding.port);
      if (!pin) continue;
      const intent: IntentPin = {
        part: part.node.id,
        ref: part.params.ref,
        pin: pin.number,
        net: net.name,
      };
      const placement = placementOf.get(part.node.id);
      if (!placement) {
        unrealised.push({
          ...intent,
          reason: `no placement in this document declares that it realises schematic part "${part.node.id}"`,
        });
        continue;
      }
      const pinPads = padsByPin.get(`${placement} ${pin.number}`);
      if (!pinPads || pinPads.length === 0) {
        unrealised.push({
          ...intent,
          reason:
            `placement "${placement}" realises "${part.node.id}" but its footprint declares no pad ` +
            `for terminal "${pin.number}"`,
        });
        continue;
      }
      for (const pad of pinPads) {
        intentOf.set(pad.id, net.name);
        const island = islandOf.get(pad.id) ?? pad.id;
        const list = byIsland.get(island);
        if (list) list.push(pad);
        else byIsland.set(island, [pad]);
      }
    }

    const islands = [...byIsland.keys()].sort();
    if (islands.length === 0) continue;
    if (islands.length === 1) {
      // A net with ONE realised TERMINAL is neither routed nor unrouted: there is nothing to connect it
      // to, and claiming it as routed would report a net that is missing something as a net that is
      // done. That is an ERC question about the schematic, not a difference between the two documents.
      //
      // TERMINALS, NOT PADS, and the difference is a whole class of board. A plated through-hole pin
      // declares a pad PER COPPER LAYER under one terminal — this module's own header says so — and
      // since `realisedNets` learned that its barrel joins them, counting pads reported every
      // single-pin through-hole net as ROUTED. Measured on `interf_u.kicad_pcb`: 40 `unconnected-(…)`
      // nets, each one pin, every one of them claimed as routed copper.
      const terminals = new Set(
        byIsland.get(islands[0]!)!.map((pad) => `${pad.producer} ${pad.terminal ?? pad.id}`),
      );
      if (terminals.size > 1) routedNets.push(net.name);
      continue;
    }
    // One representative pad per island — the lowest pad id, so the answer does not depend on order.
    const reps = islands.map(
      (island) =>
        byIsland
          .get(island)!
          .map((p) => p.id)
          .sort()[0]!,
    );
    const points = reps.map((id) => pointOf.get(id)!);
    for (const hop of spanningHops(points)) {
      const a = reps[hop.a]!;
      const b = reps[hop.b]!;
      airwires.push({ net: net.name, from: a < b ? a : b, to: a < b ? b : a, lengthMm: hop.d });
    }
  }

  // Realisation with no intent: one piece of copper carrying pads of two different schematic nets.
  const shorts: RatsnestShort[] = [];
  const byIsland = new Map<string, PadId[]>();
  const internal = new Set(pads.filter((p) => p.kind === "trace").map((p) => p.id));
  for (const [pad, island] of islandOf) {
    if (internal.has(pad)) continue;
    const list = byIsland.get(island);
    if (list) list.push(pad);
    else byIsland.set(island, [pad]);
  }
  for (const island of [...byIsland.keys()].sort()) {
    const members = byIsland.get(island)!.slice().sort();
    const nets = [
      ...new Set(members.map((p) => intentOf.get(p)).filter((n): n is string => !!n)),
    ].sort();
    if (nets.length > 1) shorts.push({ pads: members, nets });
  }

  const unclaimed = pads
    .filter((p) => p.kind !== "trace")
    .map((p) => p.id)
    .filter((id) => !intentOf.has(id))
    .sort();

  // Copper that joins nothing IN THIS MODEL: no declared binding, and no pads of its own (a barrel's
  // pads are joined by the barrel itself, so a via is never in this list). Read off the same feature
  // set the producer declares, so a document with no conductors at all reports an empty list rather
  // than a state.
  const unbound: Id[] = [];
  const incoming = new Set(
    Object.values(doc.features).flatMap((feature) =>
      "bindings" in feature
        ? (feature.bindings ?? [])
            .filter((binding) => feature.path.points.includes(binding.point))
            .map((binding) => binding.pad)
        : [],
    ),
  );
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature || !CONDUCTOR_TYPES.has(feature.type)) continue;
    const declared =
      "bindings" in feature
        ? (feature.bindings ?? []).filter((binding) => feature.path.points.includes(binding.point))
        : [];
    const owned = conductorOwnedPads(doc, feature);
    if (
      declared.length === 0 &&
      (feature.type === "pcbTrace"
        ? !owned.some((pad) => incoming.has(pad.id))
        : owned.length === 0)
    )
      unbound.push(id);
  }

  airwires.sort((x, y) =>
    x.net < y.net ? -1 : x.net > y.net ? 1 : x.from < y.from ? -1 : x.from > y.from ? 1 : 0,
  );
  return {
    airwires,
    routedNets: routedNets.sort(),
    unrealised: unrealised.sort((a, b) =>
      (a.net + a.ref + a.pin).localeCompare(b.net + b.ref + b.pin),
    ),
    shorts,
    undeclared,
    unclaimed,
    unbound,
  };
}

// ── The producer, and its annotations ──────────────────────────────────────────────────────────────

/**
 * WHAT THE RATSNEST READ, as W11's producer.
 *
 * Every terminal producer and every conductor — the two bands the diff is a function of. W11 takes the
 * ANCESTOR CLOSURE of these, so the sketches a run is drawn on and the datum planes those sketches sit
 * on are covered without being listed, and a stackup edit that moves a layer plane kills the overlay.
 */
export function ratsnestProducer(doc: ThreeDDocument): AnnotationProducer {
  const inputs: Id[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature) continue;
    if (TERMINAL_PRODUCER_TYPES.has(feature.type) || CONDUCTOR_TYPES.has(feature.type))
      inputs.push(id);
  }
  return { id: RATSNEST_PRODUCER_ID, label: "Ratsnest", inputs };
}

function markerAt(
  doc: ThreeDDocument,
  id: string,
  pad: Pad,
  text: string,
  glyph: DerivedMarker["glyph"],
  severity: "warning" | "error",
): DerivedMarker {
  return derivedMarker({
    id,
    producer: RATSNEST_PRODUCER_ID,
    // A `topo` anchor rather than a bare point: the pad's producer is then a declared dependency edge
    // that `publish` checks against the producer's closure (L2).
    anchor: {
      type: "topo",
      ref: {
        feature: pad.producer,
        kind: "vertex",
        signature: { point: padPoint(doc, pad) },
        label: pad.id,
      },
    },
    text,
    glyph,
    severity,
  });
}

/**
 * THE CROSSHAIRS: one per pad a route still has to reach, plus one per short.
 *
 * A pad that terminates several airwires gets ONE crosshair naming the count — the diff is per net and
 * the picture is per place, and drawing four coincident crosshairs on a ground pad would be four
 * pictures of one fact.
 */
export function ratsnestAnnotations(circuit: OpGraph, doc: ThreeDDocument): DerivedMarker[] {
  const diff = ratsnestDiff(circuit, doc);
  const pads = new Map(documentPads(doc).map((p) => [p.id, p]));
  const out: DerivedMarker[] = [];

  const hopsAt = new Map<PadId, string[]>();
  for (const wire of diff.airwires)
    for (const end of [wire.from, wire.to]) {
      const list = hopsAt.get(end);
      if (list) list.push(wire.net);
      else hopsAt.set(end, [wire.net]);
    }
  for (const id of [...hopsAt.keys()].sort()) {
    const pad = pads.get(id);
    if (!pad) continue;
    const hops = hopsAt.get(id)!;
    const nets = [...new Set(hops)].sort();
    out.push(
      markerAt(
        doc,
        `${RATSNEST_PRODUCER_ID}:unrouted:${id}`,
        pad,
        `${nets.join(", ")} — ${hops.length} connection${hops.length === 1 ? "" : "s"} still to route from this pad`,
        "crosshair",
        "warning",
      ),
    );
  }

  for (const short of diff.shorts) {
    const pad = pads.get(short.pads[0]!);
    if (!pad) continue;
    out.push(
      markerAt(
        doc,
        `${RATSNEST_PRODUCER_ID}:short:${short.pads[0]}`,
        pad,
        `copper joins ${short.pads.length} pads across ${short.nets.length} schematic nets ` +
          `(${short.nets.join(", ")}) — the schematic joins none of them`,
        "warning",
        "error",
      ),
    );
  }

  return out;
}

// ── The live overlay: republished when EITHER document moves ───────────────────────────────────────

/** What a refresh did, so a surface can say whether it is looking at a recomputation or a cached read. */
export interface RatsnestRefresh {
  read: DerivedRead;
  /** The diff this refresh computed, or `null` when nothing had moved and nothing was recomputed. */
  diff: RatsnestDiff | null;
  republished: boolean;
  /** Why it republished — for a status line, and for a test that has to prove the trigger. */
  reason: "first" | "stale" | "schematic-changed" | "producer-changed" | null;
}

/**
 * A LIVE RATSNEST OVER TWO DOCUMENTS.
 *
 * W11's staleness is a question about ONE document's graph, and it answers it exactly: when a trace, a
 * pad producer, a plane or a bound parameter moves, the overlay is dead and this republishes. But
 * intent lives in a SECOND document today, and no digest of the 3D document can see a wire being drawn in
 * the schematic. So there are three triggers and all of them are stated rather than hoped:
 *
 *   • the 3D half is W11's own `read` returning `stale` — not a second mechanism, the same one;
 *   • the schematic half is `circuitSubstance`, the existing fingerprint of everything in the circuit
 *     except where its nodes are DRAWN. Node positions are excluded there for a different reason (a
 *     save per drag frame) and the exclusion is exactly right here too: moving a symbol on a sheet
 *     changes no net;
 *   • the producer's own INPUT SET. Adding the first placement to an empty board changes what the
 *     ratsnest reads, and a digest taken over the old, smaller input set is fresh forever — the
 *     vanishing-overlay defect in reverse, and W11's mechanism cannot see it because the producer it
 *     is holding is the OLD one.
 *
 * When the schematic becomes a mode of the same 3D document (W13), the second and third triggers collapse
 * into the first and this class becomes `layer.read`.
 */
export class RatsnestOverlay {
  private substance: string | null = null;

  constructor(private readonly layer: DerivedAnnotationLayer) {}

  /** Recompute and republish IF anything either document says has moved; then read. */
  refresh(circuit: OpGraph, doc: ThreeDDocument): RatsnestRefresh {
    const producer = ratsnestProducer(doc);
    const substance = circuitSubstance(circuit);
    const before = this.layer.read(doc, RATSNEST_PRODUCER_ID);

    let reason: RatsnestRefresh["reason"] = null;
    if (!before) reason = "first";
    else if (before.status === "stale") reason = "stale";
    else if (this.substance !== substance) reason = "schematic-changed";
    else if (!sameInputs(before.producer.inputs, producer.inputs)) reason = "producer-changed";

    // `reason` is null only on the branch where `before` exists AND is fresh, so this narrowing is
    // the control flow rather than a cast.
    if (before && !reason) return { read: before, diff: null, republished: false, reason: null };

    const diff = ratsnestDiff(circuit, doc);
    this.layer.publish(doc, producer, ratsnestAnnotations(circuit, doc));
    this.substance = substance;
    return { read: this.layer.read(doc, RATSNEST_PRODUCER_ID)!, diff, republished: true, reason };
  }

  /** Read without recomputing — W11's own answer, including a tombstone's `stale`. */
  read(doc: ThreeDDocument): DerivedRead | undefined {
    return this.layer.read(doc, RATSNEST_PRODUCER_ID);
  }

  /** Forget this producer entirely. The fingerprint goes with it, so the next refresh is `first`. */
  drop(): void {
    this.layer.drop(RATSNEST_PRODUCER_ID);
    this.substance = null;
  }
}

function sameInputs(a: readonly Id[], b: readonly Id[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The annotations of a fresh read, or `[]` — the shape a viewer surface consumes. */
export function ratsnestMarkers(read: DerivedRead | undefined): readonly DerivedAnnotation[] {
  return read && read.status === "fresh" ? read.annotations : [];
}
