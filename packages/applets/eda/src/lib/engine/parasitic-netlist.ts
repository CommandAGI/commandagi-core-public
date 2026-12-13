/**
 * SPLICING PARASITICS INTO A NETLIST — where simulating the schematic becomes simulating the BOARD.
 *
 * ── WHY THIS OPERATES ON THE NETLIST AND NOT ON THE CIRCUIT ─────────────────────────────────────────
 *
 * The first version of this module spliced a built `Circuit`: it added series R and L between new
 * interior nodes and returned a bigger circuit. It solved, the resistances were right, and it changed
 * NOTHING — because every component's pins were still attached to the net's original node, so the
 * ladder hung off the side as a stub with no current in it. The load saw 5.000000 V through a track
 * that was supposedly dropping 97 mV.
 *
 * The reason is structural, not a slip. A parasitic does not ADD to a net, it CUTS one: the pins that
 * were all at one potential must be redistributed along the copper. A pin can be moved between nets —
 * a netlist is data. A built device's terminals are fixed at construction and cannot be moved at all.
 * So the splice has to happen upstream of `circuitFromNetlist`, and the output is a NETLIST.
 *
 * ── THE TOPOLOGY IS THE TRACK GRAPH, NOT A LADDER ───────────────────────────────────────────────────
 *
 * Copper is not a chain. A net fanning out from a via to four pins is a star; a bus with stubs is a
 * tree. So the model is the graph the geometry actually describes: every distinct track ENDPOINT
 * becomes an interior net, every track becomes a series element between the two endpoints it joins,
 * and every pin attaches to the endpoint it physically sits on.
 *
 * That gets stars, tees and chains right for the same reason — it is not modelling any of them, it is
 * reproducing the copper.
 *
 * ── PIN POSITIONS ARE REQUIRED, AND A NET WITHOUT THEM IS REFUSED ───────────────────────────────────
 *
 * A netlist says which pins are on a net; it does not say WHERE. Without that, a pin cannot be placed
 * on the graph, and placing it arbitrarily is worse than not splicing: it produces a specific,
 * plausible IR drop that is an artifact of which pin happened to be listed first. So a net whose pins
 * are not all located is left as an equipotential and REPORTED.
 *
 * ── THE INVARIANT WORTH ASSERTING ───────────────────────────────────────────────────────────────────
 *
 * Zero every extracted parasitic and the answer must come back EXACTLY to the unspliced one. That is
 * what says this is a refinement of the schematic rather than a different circuit, and it is the test
 * a plausible-but-wrong splice fails.
 *
 * ── HONEST LIMITS ───────────────────────────────────────────────────────────────────────────────────
 *
 * A copper POUR has no graph — a plane is a 2-D conductor whose correct treatment is a mesh, which is
 * a field solve. Arcs are not extracted. Mutual inductance between neighbouring tracks couples two
 * different nets, so it is not a series element on either and needs coupled inductors the netlist has
 * no way to express. All three are reported rather than approximated.
 *
 * ── SHUNT CAPACITANCE TO THE PLANE: THE FAR TERMINAL IS DERIVED, NOT GUESSED ────────────────────────
 *
 * This one used to be in the list above, and the reason it was is worth keeping: the extraction gives
 * a capacitance to "the reference plane", which is a LAYER, and a capacitor needs a NET. Wiring it to
 * ground would be a guess, and the guess is wrong on exactly the boards where it matters — a split
 * plane, an analogue island, a supply pour that is not ground at all.
 *
 * It is not a guess when the copper says so. A plane is a zone, a zone belongs to a net, and a zone
 * has a layer. So the reference plane's net is the net whose zone covers `referencePlaneLayer` — read
 * off the board rather than assumed. If NO net pours that layer, or several do (a split plane), the
 * capacitance is reported unspliced exactly as before, with the reason naming the nets it found.
 *
 * The topology is a PI MODEL: half the segment's capacitance at each end. A distributed capacitance
 * lumped entirely at one end would load that end twice over and the other not at all, which is
 * asymmetric in a way the copper is not — and the asymmetry shows up as a direction-dependent delay,
 * which is the sort of wrong answer that looks like a result.
 *
 * PURE: names and topology. No DOM, no IO.
 */

import { dist } from "../core/geometry";
import type { LayerStack } from "../../model/layer-stack";
import type { Pt2 } from "../../model/circuit";
import { conductorToBoardPoint, type LoweredConductor } from "../../model/conductor-lowering";
import type { ConductorPlan } from "@commandagi/3d-core/conductor";
import { segmentLength, type ChainSegment } from "@commandagi/2d-core/geometry/values";
import type { Netlist, NetlistNet } from "../model/types";
import { findCouplings, type CoupledSegment, type UnmodelledCoupling } from "./coupled-lines";
import { planarRunFacts } from "@commandagi/3d-core/unwrap";
import { flattenChain } from "@commandagi/2d-core/geometry/values";
import {
  extractTrack,
  extractVia,
  type Assumptions,
  type ConductorCrossSection,
  type Extracted,
  type PlanarClaim,
} from "./parasitics";

/** Where a pin physically sits, so it can be placed on the copper graph. */
export interface PinLocation {
  ref: string;
  pin: string;
  atMm: Pt2;
  /** Copper layers this physical terminal occupies; *.Cu joins all touched layers. */
  layers?: readonly string[];
}

/**
 * A net's copper and the locations of the pins on it.
 *
 * The copper arrives as LOWERED CONDUCTORS — the same plans the 3D rebuild builds bodies from — not
 * as a private geometry list. So the centreline this reads is `route`'s own output, an arc's length
 * is `r·θ` rather than a chord sum, and a conductor whose body could not be planned arrives carrying
 * the REFUSAL that says why instead of arriving as a shorter list.
 */
export interface NetCopper {
  net: string;
  conductors: readonly LoweredConductor[];
  /** Every pin on this net, located. A net with any pin missing is refused — see the header. */
  pins: readonly PinLocation[];
}

/** A net left as an equipotential, and why. Never silently skipped. */
export interface UnsplicedNet {
  net: string;
  reason: string;
}

/** Which net pours the reference plane, and how that was decided. */
export interface ReferencePlane {
  /** The net the shunt capacitance was wired to, or `null` when it could not be identified. */
  net: string | null;
  /** The sentence explaining the choice — or the refusal. Always present, in both outcomes. */
  reason: string;
  /**
   * EVERY net found pouring the reference layer, which is what distinguishes the two `null` cases.
   *
   * `net: null` means "no pour at all" AND "several nets pour it", and those are different facts with
   * different consequences: with no pour the caller's own `referencePlaneLayer` declaration stands, and
   * with SEVERAL the plane is SPLIT — which is not a missing far terminal for one capacitor, it is a
   * planar closed form whose return path is a field question. `extractTrack`'s `reference-plane` clause
   * reads exactly this.
   */
  pouring: readonly string[];
}

/**
 * The net whose zone covers `layer`, read off the copper.
 *
 * REFUSES on a tie. Several nets pouring one layer is a split plane, and a split plane is exactly the
 * board where wiring every trace's capacitance to one of them is wrong — the trace over the analogue
 * island returns through the analogue island. There is no majority rule here and no largest-zone rule,
 * because zone AREA is not in this data and inventing a tiebreak would be inventing an answer.
 */
export function referencePlaneNet(copper: readonly NetCopper[], layer: string): ReferencePlane {
  const pouring: string[] = [];
  for (const { net, conductors } of copper) {
    // A POUR STATES ITS LAYERS. This used to reach into a zone's verbatim s-expression and read
    // `(layer …)` or `(layers …)` — the extraction engine parsing an exchange format, because the
    // document had no model for a pour. It has one now, so this is a field read.
    const onLayer = conductors.some(
      (c) => c.source.kind === "pour" && c.source.layers.includes(layer),
    );
    if (onLayer) pouring.push(net);
  }
  if (pouring.length === 1)
    return { net: pouring[0]!, reason: `"${pouring[0]}" pours ${layer}`, pouring };
  if (pouring.length === 0)
    return {
      net: null,
      pouring,
      reason:
        `no net pours ${layer}, so the far terminal of every trace's shunt capacitance is unknown. ` +
        `Wiring it to ground would be a guess, and it is the wrong guess on any board whose plane is ` +
        `a supply rather than ground.`,
    };
  return {
    net: null,
    pouring,
    reason:
      `${pouring.length} nets pour ${layer} (${pouring.slice(0, 4).join(", ")}${pouring.length > 4 ? ", …" : ""}) — ` +
      `a SPLIT PLANE. Which one a trace returns through depends on where the trace runs, which is a ` +
      `field question. No tiebreak is applied, because zone area is not a reason.`,
  };
}

/** One emitted series inductor, and everything the crosstalk pass needs to pair it. */
interface EmittedInductor {
  ref: string;
  /** The nets the WINDING spans — pin 1 and pin 2 of the emitted `L`. */
  windingFrom: string;
  windingTo: string;
  /** The nets the SEGMENT spans, which is where a coupling capacitor belongs. */
  outerFrom: string;
  outerTo: string;
  segment: CoupledSegment;
}

/** A modelled crosstalk pair, as it reached the netlist. */
export interface SplicedCoupling {
  /** The `KM_*` component that replaced the two separate inductors. */
  ref: string;
  nets: [string, string];
  segments: [string, string];
  overlapMm: number;
  spacingMm: number;
  gapMm: number;
  mutualH: number;
  coupling: number;
  capacitanceF: number;
}

export interface SpliceResult {
  /** The rewritten netlist: interior nets added, pins redistributed, parasitic components inserted. */
  netlist: Netlist;
  /** Every parasitic extracted, by the net it came from. */
  added: ReadonlyMap<string, Extracted[]>;
  unspliced: UnsplicedNet[];
  /** Totals, for a one-line sanity read. */
  totals: { resistanceOhm: number; inductanceH: number; capacitanceF: number };
  /** Shunt capacitance computed but NOT spliced, by net. Empty when the plane net was identified. */
  unsplicedCapacitanceF: ReadonlyMap<string, number>;
  /** Which net the shunt capacitance was wired to, and why. Never silent either way. */
  referencePlane: ReferencePlane;
  /** Coupled pairs that were modelled, strongest first. */
  couplings: SplicedCoupling[];
  /** Pairs found and NOT modelled — too far apart, unphysical, or beaten by a stronger aggressor. */
  unmodelledCouplings: UnmodelledCoupling[];
  /** Shunt capacitance actually spliced, by net. */
  splicedCapacitanceF: ReadonlyMap<string, number>;
  /**
   * EVERY PARASITIC COMPONENT THIS SPLICE MINTED, and the net whose copper it is.
   *
   * Recorded HERE because here is where the reference designator is minted. The alternative — parsing
   * `R_<net>_<seq>` back apart in a consumer — is a second account of a naming scheme, and it is
   * ambiguous the moment a net name contains an underscore, which net names routinely do (`VCC_3V3`).
   *
   * The consumer is the thermal route: a parasitic element's I²R is the COPPER's, so its watts belong
   * in the substrate AT THAT NET'S OWN COPPER EXTENT rather than smeared over the whole slab. Without
   * this map there is no way to ask which net a watt came from.
   */
  parasiticNets: ReadonlyMap<string, string>;
}

export interface SpliceOptions {
  /** The frequency the extraction is done at. Skin effect, and nothing else, depends on it. */
  frequencyHz: number;
  referencePlaneLayer: string;
  assumptions?: Assumptions;
  /**
   * Series elements below these are dropped rather than inserted.
   *
   * Not an optimization. A 1 µΩ resistor beside a 1 kΩ one changes no answer, costs a node and a row
   * in every factorization, and makes the matrix worse conditioned for having it. Stated so a caller
   * who wants every element can set them to zero, and so nobody wonders why a segment vanished.
   */
  minResistanceOhm?: number;
  minInductanceH?: number;
  /** Endpoints closer than this are the SAME point. Board coordinates are in mm. */
  weldToleranceMm?: number;
  /**
   * How far apart two runs may be, in TRACK WIDTHS, and still be modelled as a coupled pair.
   *
   * In widths because that is the variable the conformal map is a function of. See coupled-lines.ts;
   * past this the pair is reported rather than given a number the formula cannot support.
   */
  maxSpacingWidths?: number;
}

const DEFAULTS = { minResistanceOhm: 1e-9, minInductanceH: 1e-15, weldToleranceMm: 1e-4 };

/**
 * DOES THIS CONDUCTOR LIE IN ONE PLANE — asked of the GEOMETRY, through the distortion field.
 *
 * `PLANAR_CROSS_SECTION`'s `coplanar` clause has always been there and has always refused; what it
 * lacked was a SOURCE for the fact it reads. This is it, and it is `planarRunFacts` — W16's derivation
 * over the atlas the designer is drawing in, which admits a run only when every point of it (not
 * every vertex of it) is on a chart that is FLAT and all of those charts are the SAME plane.
 *
 * IT WAS `plan.mount.kind === "plane"` UNTIL NOW, and that is a proxy rather than a measurement. It
 * is right about a datum plane and wrong in both directions about an atlas: it refuses a run confined
 * to ONE FLAT FACE of a moulded part, which really does have a constant cross-section and really is
 * admissible; and it would admit anything else that ever became a "plane" mount. `planarRunFacts` is
 * three conjuncts — vanishing curvature, a length-preserving map, and a constant normal — none of
 * which a mount KIND can express. Its own test file has exercised it across the package boundary
 * since W16; what it did not have was a production caller, which is the shape REMEDIATION.md §0 names.
 *
 * A DATUM PLANE ANSWERS `true` WITHOUT CONSULTING ANYTHING, and that is not the proxy coming back: a
 * plane's charts are itself, and building a one-chart atlas per conductor to ask a question whose
 * answer is the definition of a plane would cost a developability proof and a distortion field per
 * trace on a board that has 816 of them.
 */
function conductorCoplanar(plan: ConductorPlan): boolean {
  if (plan.mount.kind === "plane") return true;
  const curves = plan.centrelines.map((c) =>
    flattenChain(c).map((v) => [v.x, v.y] as [number, number]),
  );
  return planarRunFacts(plan.mount.domain, curves).coplanar === true;
}

/** Append a pin to a net by name, refusing loudly rather than dropping it on a miss. */
function push(
  byName: ReadonlyMap<string, NetlistNet>,
  net: string,
  node: NetlistNet["nodes"][number],
): void {
  const n = byName.get(net);
  if (!n)
    throw new Error(
      `crosstalk splicing wanted to attach ${node.ref} pin ${node.pin} to net "${net}", which is not ` +
        `in the assembled netlist. A pin on a net that does not exist leaves the device floating, ` +
        `which simulates as no coupling at all.`,
    );
  n.nodes.push(node);
}

/**
 * The effective permittivity of the first extracted track.
 *
 * One number for the whole board, which is a real approximation and is stated as one: coplanar
 * coupling depends on the medium around the pair, and two tracks on different outer layers of an
 * asymmetric stack do not see the same one. `findCouplings` already refuses pairs on different layers,
 * so the error this can make is bounded by how much two same-layer tracks over different sub-stacks
 * differ — which on a symmetric board is nothing.
 */
function firstEpsEff(added: ReadonlyMap<string, Extracted[]>): number | undefined {
  for (const list of added.values())
    for (const e of list) if (e.epsEff !== undefined) return e.epsEff;
  return undefined;
}

/**
 * Splice each net's copper into the netlist, replacing equipotential nets with the graph of their
 * tracks.
 *
 * Returns a NEW netlist; the input is not mutated, because a half-spliced netlist that threw partway
 * through would be worse than one that never started.
 */
export function spliceParasitics(
  netlist: Netlist,
  copper: readonly NetCopper[],
  stack: LayerStack,
  options: SpliceOptions,
): SpliceResult {
  const o = { ...DEFAULTS, ...options };
  if (!Number.isFinite(o.weldToleranceMm) || o.weldToleranceMm <= 0)
    throw new Error("The weld tolerance must be a positive, finite distance in millimetres.");
  const added = new Map<string, Extracted[]>();
  /** ref → the net whose copper this parasitic element is. Filled where the ref is minted. */
  const parasiticNets = new Map<string, string>();
  const unspliced: UnsplicedNet[] = [];
  const unsplicedCapacitanceF = new Map<string, number>();
  const splicedCapacitanceF = new Map<string, number>();
  const totals = { resistanceOhm: 0, inductanceH: 0, capacitanceF: 0 };

  // The far terminal of every shunt capacitor, decided once for the whole board because it is a
  // property of the stack and the pours, not of a net.
  const referencePlane = referencePlaneNet(copper, options.referencePlaneLayer);
  // WHAT THIS CONVERTER KNOWS about every conductor it is about to hand to a planar closed form, stated
  // rather than defaulted. `extractTrack` used to read `claim.coplanar ?? true` from a claim this call
  // site never passed, so both clauses could only fail when a test passed `false` by hand — the
  // precondition-INERT state one level up from the one the clause list was written to end.
  const planarClaim: PlanarClaim = {
    // A DERIVATION FROM THE TYPE, and the caller that holds the geometry is the one entitled to make
    // it: a `TrackSegment` is two 2D points on ONE named layer of a planar stack, so it lies in one
    // plane at a fixed height. This is the line that changes the day a track is a 3D curve on a moulded
    // surface, and the extraction then refuses instead of answering.
    coplanar: true,
    // MEASURED, off the pours. Several nets pouring the reference layer is a SPLIT PLANE: which one a
    // trace returns through depends on where the trace runs, which is a field question, and a lumped
    // extraction over it is confidently wrong rather than coarse. One net (or none, in which case the
    // caller's own `referencePlaneLayer` declaration is the statement) is continuous as far as this
    // data can see; voids within a single pour remain unmodelled and are named as such.
    referencePlaneContinuous: referencePlane.pouring.length <= 1,
  };
  // Shunt capacitance accumulated per (net name → farads), added after the nets are assembled so a
  // capacitor can name the plane's net without depending on the order the nets were processed in.
  const shuntAtNet = new Map<string, number>();

  const byName = new Map(netlist.nets.map((n) => [n.name, n]));
  // Nets that get rebuilt, keyed by original name → the replacement nets.
  const replacements = new Map<string, NetlistNet[]>();
  const newComponents: Netlist["components"] = [];
  /** Pin 2 of every shunt capacitor, to be appended to the reference plane's net once it is known. */
  const planePins: NetlistNet["nodes"] = [];
  /** Every emitted series inductor, for the crosstalk pass that runs after all nets are laid out. */
  const inductors: EmittedInductor[] = [];
  let nextCode = Math.max(0, ...netlist.nets.map((n) => n.code)) + 1;

  for (const { net, conductors, pins } of copper) {
    const original = byName.get(net);
    if (!original) {
      unspliced.push({ net, reason: "this net is not in the netlist" });
      continue;
    }
    const pours = conductors.filter((c) => c.source.kind === "pour");
    if (pours.length > 0) {
      unspliced.push({
        net,
        reason: `carries ${pours.length} copper pour(s). A plane is a 2-D conductor with no track graph — its honest treatment is a mesh, which is a field solve.`,
      });
      continue;
    }
    // A CONDUCTOR THAT COULD NOT BE PLANNED CARRIES ITS OWN REASON, and the net is refused with it
    // rather than spliced from a shorter list. A graph missing an edge is not a smaller graph.
    const unplanned = conductors.find((c) => c.refusal !== undefined);
    if (unplanned) {
      unspliced.push({ net, reason: unplanned.refusal! });
      continue;
    }
    if (
      conductors.some((c) =>
        c.plan?.centrelines.some((chain) => chain.segments.some((piece) => piece.kind === "arc")),
      )
    ) {
      unspliced.push({
        net,
        reason:
          "Circular copper has an exact body, but the straight-track RLC extraction has no declared curvature model or validity bound. Geometry admission does not establish electrical admissibility.",
      });
      continue;
    }
    const runs = conductors.filter((c) => c.plan !== undefined);
    const barrels = conductors.filter((c) => c.barrels !== undefined);
    if (runs.length === 0 && barrels.length === 0) continue; // nothing to splice; the net stays as it is

    // Every pin on the net must be located, or the graph cannot be built honestly.
    const located = new Map(pins.map((p) => [`${p.ref}.${p.pin}`, p]));
    const missing = original.nodes.filter((n) => !located.has(`${n.ref}.${n.pin}`));
    if (missing.length > 0) {
      unspliced.push({
        net,
        reason:
          `${missing.length} pin(s) have no location (${missing
            .slice(0, 3)
            .map((m) => `${m.ref}.${m.pin}`)
            .join(", ")}` +
          `${missing.length > 3 ? ", …" : ""}). A pin placed arbitrarily produces a specific, plausible ` +
          `IR drop that is an artifact of which pin was listed first.`,
      });
      continue;
    }

    // ── Build the track graph ──────────────────────────────────────────────────────────────────
    const vertexPoint: Pt2[] = [];
    const vertexLayer: string[] = [];
    const parent: number[] = [];
    const root = (index: number): number => {
      while (parent[index] !== index) index = parent[index]!;
      return index;
    };
    // Cells only bound the search. Membership is measured with the same Euclidean distance as
    // pin attachment, never inferred from a rounded key. Keep every endpoint so a later endpoint
    // can join two existing connected components independent of conductor enumeration order.
    const buckets = new Map<string, number[]>();
    const vertex = (p: Pt2, layer: string): number => {
      const idx = vertexPoint.length;
      vertexPoint.push(p);
      vertexLayer.push(layer);
      parent.push(idx);
      const x = Math.floor(p.x / o.weldToleranceMm);
      const y = Math.floor(p.y / o.weldToleranceMm);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const other of buckets.get(`${layer}:${x + dx},${y + dy}`) ?? []) {
            if (dist(p, vertexPoint[other]!) <= o.weldToleranceMm) {
              const a = root(idx);
              const b = root(other);
              parent[Math.max(a, b)] = Math.min(a, b);
            }
          }
        }
      }
      const key = `${layer}:${x},${y}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push(idx);
      buckets.set(key, bucket);
      return idx;
    };

    interface Edge {
      a: number;
      b: number;
      extracted: Extracted;
      kind: "track" | "via";
    }
    const edges: Edge[] = [];
    /**
     * The CENTRELINE PIECE an edge came from, for the crosstalk pass that pairs parallel runs.
     *
     * The piece itself, not a copy of its two ends: there is one account of where the copper runs and
     * `findCouplings` reads the same value `extractTrack` measured. Storing `{start, end, width,
     * layer}` here would have re-created the copper quartet inside the extraction stack, one file
     * over from the type W5 deleted — `scripts/checks/check-copper-representation.mjs` caught exactly that.
     */
    const trackOfEdge = new Map<Edge, { piece: ChainSegment; widthMm: number; layer: string }>();
    let failed: string | null = null;

    for (const run of runs) {
      const plan = run.plan!;
      // THE CENTRELINE IS `route`'s OWN OUTPUT, not the authored points. A 45° run between two points
      // is two or three legs plus a corner, and extracting the straight line between its ends would
      // report a shorter conductor than the copper actually is.
      const width = run.source.kind === "run" ? run.source.widthMm : 0;
      // WHAT THIS CONDUCTOR DECLARES ITS COPPER IS, read off the body the lowering produced rather
      // than re-derived from the layer stack. `extractTrack` used to resolve resistivity from
      // `layer.material?.conductivity`, so the trace's own `ConductorElectrical` block was WRITE-ONLY
      // and the extraction computed with a different number — a 40 % error stamped on every lowered
      // conductor could not be seen by any test.
      const electrical = plan.bodyMeta.electrical;
      if (!electrical)
        throw new Error(
          `conductor "${run.id}" produced a body that declares no electrical properties, so there is ` +
            `no conductivity to extract R from. A conductor states its own copper; a value invented ` +
            `here would be believed.`,
        );
      // MEASURED FROM THE GEOMETRY THE DESIGNER IS WORKING IN, once per conductor. See
      // {@link conductorCoplanar}.
      const coplanar = conductorCoplanar(plan);
      for (const centreline of plan.centrelines) {
        if (failed) break;
        for (const piece of centreline.segments) {
          const cross: ConductorCrossSection = {
            // `segmentLength` is exact over arcs — `r·θ`, never a chord sum.
            lengthMm: segmentLength(piece),
            widthMm: width,
            layer: plan.layer,
            electrical,
          };
          try {
            const extracted = extractTrack(
              cross,
              stack,
              o.referencePlaneLayer,
              o.frequencyHz,
              o.assumptions,
              { ...planarClaim, coplanar },
            );
            const edge: Edge = {
              a: vertex(conductorToBoardPoint(run.source, piece.from), plan.layer),
              b: vertex(conductorToBoardPoint(run.source, piece.to), plan.layer),
              extracted,
              kind: "track",
            };
            edges.push(edge);
            trackOfEdge.set(edge, { piece, widthMm: width, layer: plan.layer });
          } catch (err) {
            // A graph missing an edge is not a smaller graph, it is a disconnected one. Roll the whole
            // net back rather than splicing a partial graph that silently omits a length of copper
            // while reporting a plausible smaller resistance.
            failed = err instanceof Error ? err.message : String(err);
            break;
          }
        }
      }
      if (failed) break;
    }
    if (failed) {
      unspliced.push({ net, reason: failed });
      continue;
    }

    for (const barrel of barrels) {
      const source = barrel.source;
      if (source.kind !== "via") continue;
      const plan = barrel.barrels!;
      try {
        // A via joins distinct layer vertices at its actual lowered axis. The old XY-only weld
        // shorted those layers first, then added a dangling branch whose resistance carried no load.
        if (plan.layers.length !== 2)
          throw new Error(
            "A barrel with more than two declared electrical taps needs a distributed via model; this two-terminal extraction cannot invent tap impedances.",
          );
        for (const body of plan.barrels) {
          const at = conductorToBoardPoint(source, { x: body.at[0], y: body.at[1] });
          const electrical = plan.bodyMeta.electrical;
          if (!electrical) throw new Error("The lowered via states no electrical material.");
          const extracted = extractVia(
            { drillMm: body.drillMm, sizeMm: body.padDiameterMm, lengthMm: body.lengthMm },
            stack,
            o.frequencyHz,
            {
              ...o.assumptions,
              resistivity: o.assumptions?.resistivity ?? 1 / electrical.conductivitySPerM,
            },
          );
          edges.push({
            a: vertex(at, plan.layers[0]!),
            b: vertex(at, plan.layers[1]!),
            extracted,
            kind: "via",
          });
        }
      } catch (err) {
        failed = err instanceof Error ? err.message : String(err);
        unspliced.push({ net, reason: failed });
        break;
      }
    }
    if (failed) continue;

    // ── Place pins on the graph ────────────────────────────────────────────────────────────────
    // Coincident XY alone does not connect layers. Explicit multilayer terminals (including plated
    // through-hole pads) do: the lumped pin is one ideal electrical terminal across its own pads.
    const pinVertex = new Map<string, number>();
    let orphan: string | null = null;
    for (const node of original.nodes) {
      const loc = located.get(`${node.ref}.${node.pin}`)!;
      const candidates = vertexPoint.flatMap((point, index) => {
        if (loc.layers && !loc.layers.includes("*.Cu") && !loc.layers.includes(vertexLayer[index]!))
          return [];
        return dist(loc.atMm, point) <= o.weldToleranceMm ? [index] : [];
      });
      if (candidates.length === 0) {
        orphan = `${node.ref}.${node.pin}: copper does not reach this pin on its declared layer within ${o.weldToleranceMm} mm`;
        break;
      }
      if (!loc.layers && new Set(candidates.map(root)).size > 1) {
        orphan = `${node.ref}.${node.pin}: its copper layer is ambiguous; state which layer the pin occupies`;
        break;
      }
      const anchor = Math.min(...candidates.map(root));
      for (const candidate of candidates) parent[root(candidate)] = anchor;
      pinVertex.set(`${node.ref}.${node.pin}`, anchor);
    }
    if (orphan) {
      unspliced.push({ net, reason: orphan });
      continue;
    }
    for (const edge of edges) {
      edge.a = root(edge.a);
      edge.b = root(edge.b);
    }
    for (const [pin, index] of pinVertex) pinVertex.set(pin, root(index));
    // Refuse the whole net before emitting anything if the authored copper has disconnected pieces.
    const reached = new Set<number>();
    const pending = [root(0)];
    while (pending.length) {
      const current = pending.pop()!;
      if (reached.has(current)) continue;
      reached.add(current);
      for (const edge of edges) {
        if (edge.a === current && !reached.has(edge.b)) pending.push(edge.b);
        if (edge.b === current && !reached.has(edge.a)) pending.push(edge.a);
      }
    }
    if (vertexPoint.some((_, index) => !reached.has(root(index)))) {
      unspliced.push({
        net,
        reason:
          "The copper is disconnected across its declared layers; a same-XY crossing is not a via.",
      });
      continue;
    }

    // ── Emit ───────────────────────────────────────────────────────────────────────────────────
    // One net per vertex. The vertex a pin sits on keeps the ORIGINAL net's name when it is the first
    // one, so a consumer asking for the net by name still finds it — and `farEndNets` names the rest.
    const netNameFor = (v: number) => (v === 0 ? net : `${net}#${v}`);
    const nodesPerVertex = new Map<number, NetlistNet["nodes"]>();
    for (const node of original.nodes) {
      const v = pinVertex.get(`${node.ref}.${node.pin}`)!;
      const list = nodesPerVertex.get(v) ?? [];
      list.push(node);
      nodesPerVertex.set(v, list);
    }

    const parts: Extracted[] = [];
    const replacementNets = new Map<number, NetlistNet>();
    const netFor = (v: number): NetlistNet => {
      let n = replacementNets.get(v);
      if (!n) {
        n = {
          name: netNameFor(v),
          code: v === 0 ? original.code : nextCode++,
          nodes: [...(nodesPerVertex.get(v) ?? [])],
        };
        replacementNets.set(v, n);
      }
      return n;
    };
    // Make sure every vertex that holds a pin exists even if no edge touches it.
    for (const v of nodesPerVertex.keys()) netFor(v);

    // Vertex → the shunt capacitance the pi model puts there. Filled during emit, wired afterwards,
    // because the net a vertex ends up on can still be WELDED to another one below.
    const shuntAtVertex = new Map<number, number>();
    const shunt = (v: number, f: number) => {
      if (f > 0) shuntAtVertex.set(v, (shuntAtVertex.get(v) ?? 0) + f);
    };

    /**
     * Remember an emitted inductor so the crosstalk pass can find its partner later.
     *
     * The pairing cannot happen inside this loop: the two halves of a coupled pair are on DIFFERENT
     * nets, and each net is processed in its own iteration. So the geometry and the two nets each
     * winding spans are recorded, and the pairing runs once every net has been laid out.
     *
     * A segment whose inductance fell below the threshold is NOT recorded, and that is right rather
     * than a gap: an inductance too small to model has a mutual term smaller still.
     */
    const recordInductor = (
      lref: string,
      edge: { a: number; b: number; extracted: Extracted; kind: "track" | "via" },
      windingFrom: string,
      windingTo: string,
      inductanceH: number,
    ): void => {
      if (edge.kind !== "track") return; // a via's field is a barrel, not a coplanar run
      const geo = trackOfEdge.get(edge);
      if (!geo) return;
      inductors.push({
        ref: lref,
        windingFrom,
        windingTo,
        outerFrom: netNameFor(edge.a),
        outerTo: netNameFor(edge.b),
        segment: {
          net,
          id: lref,
          piece: geo.piece,
          widthMm: geo.widthMm,
          layer: geo.layer,
          inductanceH,
          capacitanceF: edge.extracted.capacitanceF,
          // A track with no plane between it and the reference layer never got here — extractTrack
          // throws first — so a missing height means a via, which recordInductor already excluded.
          heightM: edge.extracted.heightM ?? 0,
        },
      });
    };

    let seq = 0;
    for (const edge of edges) {
      const e = edge.extracted;
      parts.push(e);
      totals.capacitanceF += e.capacitanceF;
      // Half at each end. A via's capacitance is to the barrel's surroundings and the same split
      // applies; a via with no plane extracts zero and contributes nothing either way.
      shunt(edge.a, e.capacitanceF / 2);
      shunt(edge.b, e.capacitanceF / 2);
      const useR = e.resistanceOhm >= o.minResistanceOhm;
      const useL = e.inductanceH >= o.minInductanceH;
      if (!useR && !useL) {
        // Below threshold: weld the two vertices into one net rather than leaving a break.
        const from = netFor(edge.a);
        const to = netFor(edge.b);
        if (from !== to) {
          from.nodes.push(...to.nodes);
          to.nodes.length = 0;
          replacementNets.set(edge.b, from);
        }
        continue;
      }
      seq++;
      const tag = edge.kind === "via" ? "v" : "";
      let upstream = netFor(edge.a);
      if (useR && useL) {
        const midName = `${net}#${tag}${seq}m`;
        const mid: NetlistNet = { name: midName, code: nextCode++, nodes: [] };
        const ref = `R_${net}_${tag}${seq}`;
        parasiticNets.set(ref, net);
        upstream.nodes.push({ ref, pin: "1" });
        mid.nodes.push({ ref, pin: "2" });
        newComponents.push({
          ref,
          value: String(e.resistanceOhm),
          footprint: "",
          libId: "parasitic",
          uuidPath: "",
        });
        const lref = `L_${net}_${tag}${seq}`;
        parasiticNets.set(lref, net);
        mid.nodes.push({ ref: lref, pin: "1" });
        netFor(edge.b).nodes.push({ ref: lref, pin: "2" });
        newComponents.push({
          ref: lref,
          value: String(e.inductanceH),
          footprint: "",
          libId: "parasitic",
          uuidPath: "",
        });
        recordInductor(lref, edge, midName, netNameFor(edge.b), e.inductanceH);
        replacementNets.set(-1 - seq, mid); // interior mid-nets get negative keys so they never collide
      } else {
        const ref = `${useR ? "R" : "L"}_${net}_${tag}${seq}`;
        parasiticNets.set(ref, net);
        upstream.nodes.push({ ref, pin: "1" });
        netFor(edge.b).nodes.push({ ref, pin: "2" });
        newComponents.push({
          ref,
          value: String(useR ? e.resistanceOhm : e.inductanceH),
          footprint: "",
          libId: "parasitic",
          uuidPath: "",
        });
        if (!useR) recordInductor(ref, edge, netNameFor(edge.a), netNameFor(edge.b), e.inductanceH);
      }
      totals.resistanceOhm += useR ? e.resistanceOhm : 0;
      totals.inductanceH += useL ? e.inductanceH : 0;
    }

    // ── Shunt capacitance to the plane ─────────────────────────────────────────────────────────
    const totalShunt = parts.reduce((a, p) => a + p.capacitanceF, 0);
    if (totalShunt > 0) {
      if (referencePlane.net === null || net === referencePlane.net) {
        // The plane's own copper has no capacitance TO itself, so its extraction is reported rather
        // than wired to a short across zero volts.
        unsplicedCapacitanceF.set(net, totalShunt);
      } else {
        let cseq = 0;
        for (const [v, f] of shuntAtVertex) {
          if (!(f > 0)) continue;
          const from = netFor(v); // resolves through any weld that happened during emit
          const ref = `C_${net}_${++cseq}`;
          parasiticNets.set(ref, net);
          from.nodes.push({ ref, pin: "1" });
          newComponents.push({
            ref,
            value: String(f),
            footprint: "",
            libId: "parasitic",
            uuidPath: "",
          });
          // Pin 2 lands on the plane's net, which is assembled below.
          shuntAtNet.set(referencePlane.net, (shuntAtNet.get(referencePlane.net) ?? 0) + f);
          planePins.push({ ref, pin: "2" });
        }
        splicedCapacitanceF.set(net, totalShunt);
      }
    }

    const netsForThis = [...new Set(replacementNets.values())].filter((n) => n.nodes.length > 0);
    replacements.set(net, netsForThis);
    added.set(net, parts);
  }

  // ── Assemble the rewritten netlist ────────────────────────────────────────────────────────────
  const nets: NetlistNet[] = [];
  for (const n of netlist.nets) {
    const repl = replacements.get(n.name);
    if (repl) nets.push(...repl);
    else nets.push(n);
  }

  // ── Crosstalk ─────────────────────────────────────────────────────────────────────────────────
  // This runs LAST, and it has to: the two halves of a coupled pair are on different nets, and a net
  // is laid out in its own pass. Everything below rewrites the assembled netlist rather than adding
  // to it, because a mutual term is not an extra element — it REPLACES the two independent inductors
  // with one four-terminal device that carries both self terms and the coupling.
  const couplings: SplicedCoupling[] = [];
  const unmodelledCouplings: UnmodelledCoupling[] = [];
  {
    const byName = new Map(nets.map((n) => [n.name, n]));
    const epsEff = firstEpsEff(added);
    if (inductors.length > 1 && epsEff !== undefined) {
      const found = findCouplings(
        inductors.map((i) => i.segment),
        {
          epsEff,
          ...(options.maxSpacingWidths === undefined
            ? {}
            : { maxSpacingWidths: options.maxSpacingWidths }),
        },
      );
      unmodelledCouplings.push(...found.unmodelled);
      const byRef = new Map(inductors.map((i) => [i.ref, i]));
      let cseq = 0;
      for (const c of found.couplings) {
        const ia = byRef.get(c.a.id);
        const ib = byRef.get(c.b.id);
        if (!ia || !ib) continue;
        // Drop the two standalone inductors: their self-inductance moves INTO the coupled device.
        // Leaving them would double every self term while adding the mutual, which produces a
        // network that solves and whose every impedance is twice what the copper has.
        const dropped = new Set([ia.ref, ib.ref]);
        for (const n of nets) n.nodes = n.nodes.filter((x) => !dropped.has(x.ref));
        for (let i = newComponents.length - 1; i >= 0; i--)
          if (dropped.has(newComponents[i]!.ref)) newComponents.splice(i, 1);

        const ref = `KM_${++cseq}`;
        // Pins 1,2 are winding one and 3,4 winding two, each in the direction current flows along its
        // segment — which is what makes the SIGN of `coupling` mean what the geometry said.
        push(byName, ia.windingFrom, { ref, pin: "1" });
        push(byName, ia.windingTo, { ref, pin: "2" });
        push(byName, ib.windingFrom, { ref, pin: "3" });
        push(byName, ib.windingTo, { ref, pin: "4" });
        newComponents.push({
          ref,
          value: JSON.stringify({
            l1: ia.segment.inductanceH,
            l2: ib.segment.inductanceH,
            k: c.coupling,
          }),
          footprint: "",
          libId: "parasitic",
          uuidPath: "",
        });

        // The coupling capacitance as a PI model over the shared run: half at each end pair. Which
        // ends pair up is the run direction — antiparallel segments have their starts at opposite
        // ends of the overlap, and joining start-to-start there would put the capacitor diagonally
        // across the pair and give it a delay it does not have.
        const half = c.capacitanceF / 2;
        if (half > 0) {
          const farA = c.parallel ? ib.outerFrom : ib.outerTo;
          const farB = c.parallel ? ib.outerTo : ib.outerFrom;
          for (const [x, y] of [
            [ia.outerFrom, farA],
            [ia.outerTo, farB],
          ] as const) {
            const cref = `CX_${cseq}_${x === ia.outerFrom ? 1 : 2}`;
            push(byName, x, { ref: cref, pin: "1" });
            push(byName, y, { ref: cref, pin: "2" });
            newComponents.push({
              ref: cref,
              value: String(half),
              footprint: "",
              libId: "parasitic",
              uuidPath: "",
            });
          }
        }

        couplings.push({
          ref,
          nets: [c.a.net, c.b.net],
          segments: [c.a.id, c.b.id],
          overlapMm: c.overlapM * 1e3,
          spacingMm: c.spacingM * 1e3,
          gapMm: c.gapM * 1e3,
          mutualH: c.mutualH,
          coupling: c.coupling,
          capacitanceF: c.capacitanceF,
        });
      }
    } else if (inductors.length > 1) {
      unmodelledCouplings.push({
        a: "*",
        b: "*",
        reason:
          "no effective permittivity was extracted, so the coupling capacitance between two coplanar " +
          "tracks cannot be computed. That happens when every net was refused before extraction ran.",
      });
    }
  }

  if (planePins.length > 0) {
    // The plane's net is never spliced (it is a pour, and a pour has no track graph), so it survives
    // under its own name and is the one net every shunt capacitor can reliably reach.
    const plane = nets.find((n) => n.name === referencePlane.net);
    if (!plane)
      throw new Error(
        `the reference plane net "${referencePlane.net}" was identified from the copper but is not in ` +
          `the netlist. A capacitor with one terminal on a net that does not exist would leave every ` +
          `shunt floating, which reads as a working board with no capacitance at all.`,
      );
    plane.nodes.push(...planePins);
  }

  return {
    netlist: { nets, components: [...netlist.components, ...newComponents] },
    added,
    unspliced,
    totals,
    unsplicedCapacitanceF,
    referencePlane,
    splicedCapacitanceF,
    parasiticNets,
    couplings,
    unmodelledCouplings,
  };
}

/**
 * The nets a spliced net became, in creation order. The first is the original name.
 *
 * A consumer measuring an IR drop needs BOTH ends, and after splicing they are different nets. Reading
 * only the original name gives the near end and reports no drop at all.
 */
export function splicedNets(result: SpliceResult, net: string): string[] {
  return result.netlist.nets.map((n) => n.name).filter((n) => n === net || n.startsWith(`${net}#`));
}
