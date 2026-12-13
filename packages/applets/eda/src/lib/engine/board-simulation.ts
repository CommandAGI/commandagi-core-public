/**
 * BOARD SIMULATION — the document-level entry point, and the one question this simulator answers that
 * a SPICE deck cannot.
 *
 * `eda_simulate` runs ngspice on the SCHEMATIC. That answers "does the circuit I drew work". This
 * answers a different question — "does the board I laid out work" — by extracting the copper's own R
 * and L, cutting each net into the graph its tracks actually form, and solving that. The two are not
 * competing implementations of one thing; they are two questions, and the second has no answer at all
 * without the geometry.
 *
 * ── WHERE PIN POSITIONS COME FROM, AND WHY THEY ARE NOT OPTIONAL ────────────────────────────────────
 *
 * Splicing needs to know WHERE each pin is, because a net's pins are what get redistributed along the
 * copper. The document has it: a part carries a `placement` (x, y, rotation, side) and each pin carries
 * a `pad` with an offset in the part's own frame. World position is the offset rotated by the
 * placement and translated to it — and mirrored in x when the part is on the bottom.
 *
 * A part with no `placement` has not been laid out yet. That is a real, holdable state (the model says
 * so explicitly), and it means its pins have no position — so every net touching it is left as an
 * equipotential and reported. An unplaced part is not a board.
 *
 * ── WHAT THIS REFUSES ───────────────────────────────────────────────────────────────────────────────
 *
 * The reference plane must be NAMED, not guessed. Capacitance and impedance both depend on which layer
 * the field returns through, and picking the nearest copper layer would silently produce a different
 * answer for a two-layer board than for a four-layer one with the same tracks.
 *
 * Everything else — pours, arcs, unlocated pins, unextractable segments — is refused per net by
 * `spliceParasitics` and arrives in the report rather than being absorbed.
 *
 * PURE: geometry and topology. No DOM, no IO.
 */

import type { OpGraph } from "@commandagi/document/graph/types";
import type { LayerStack } from "../../model/layer-stack";
import type { EdaPart, EdaPlacement, Pt2 } from "../../model/circuit";
import { conductorNets, documentNetlist, readNets, readParts } from "../../model/circuit";
import {
  boardPlaneDocument,
  lowerConductors,
  type LoweredConductor,
} from "../../model/conductor-lowering";
import type { Netlist } from "../model/types";
import { circuitFromNetlist, nodeVoltage, type ConvertedCircuit } from "./netlist-circuit";
import type { SpiceLibrary } from "./spice-model";
import {
  spliceParasitics,
  type NetCopper,
  type PinLocation,
  type SpliceOptions,
  type SpliceResult,
} from "./parasitic-netlist";
import { operatingPoint, transient, type OperatingPoint, type TransientResult } from "./analysis";
import { acNetworkFromNetlist, type AcBuildOptions, type AcNetwork } from "./netlist-ac";
import { complexAbs, portImpedance, zeroIndependentSources, type AcSweepSpec } from "./ac";

import { literals } from "@commandagi/document/graph";
/**
 * A pad's world position: rotate the pad's own offset by the part's rotation, translate to the part,
 * and mirror in x on the bottom side.
 *
 * The mirror is the part that is easy to get wrong and impossible to notice: a bottom-side part's pads
 * are laid out in the footprint's own frame as though seen from the top, so placing them without the
 * flip puts every bottom pin on the wrong side of its part. Tracks would then attach to the wrong pin
 * and the extracted network would be a different circuit that still solves.
 */
export function padWorldPosition(placement: EdaPlacement, padAt: Pt2): Pt2 {
  const mirrored = placement.side === "bottom" ? { x: -padAt.x, y: padAt.y } : padAt;
  const theta = ((placement.rot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return {
    x: placement.x + mirrored.x * cos - mirrored.y * sin,
    y: placement.y + mirrored.x * sin + mirrored.y * cos,
  };
}

/** Every located pin in the document, as `spliceParasitics` wants them. */
export function pinLocations(parts: readonly EdaPart[]): PinLocation[] {
  const out: PinLocation[] = [];
  for (const part of parts) {
    const placement = part.params.placement;
    if (!placement) continue; // not laid out — a real state, and it has no position
    for (const pin of part.params.pins) {
      if (!pin.pad) continue;
      out.push({
        ref: part.params.ref,
        pin: pin.number,
        atMm: padWorldPosition(placement, pin.pad.at),
        layers: pin.pad.layers,
      });
    }
  }
  return out;
}

export interface BoardAnalysisOptions extends Omit<SpliceOptions, "referencePlaneLayer"> {
  /**
   * Which copper layer the return current flows in.
   *
   * REQUIRED. Capacitance and impedance both depend on it, so guessing "the nearest copper layer"
   * would silently give a two-layer board and a four-layer board different answers for identical
   * tracks — and the difference would look like a result.
   */
  referencePlaneLayer: string;
  /**
   * A vendor SPICE library, so a part this board carries can come from a `.MODEL`/`.SUBCKT` card.
   *
   * This is how the reader in `./spice-model.ts` and `./subcircuit.ts` reaches a real document. Without
   * it the curated 37 parts are the only source and a `.SUBCKT` is a concept that never comes up —
   * which is exactly the state the reader exists to end: the unit of work was ONE hand-entered part
   * against a population of millions.
   *
   * Read the text with `readSpiceLibrary`, which is where the origin is DECLARED: a card from a named
   * vendor document is `datasheet` confidence by construction, and one whose origin is not declared is
   * `estimated`. There is no third state, so a caller cannot forget to say.
   */
  spice?: SpiceLibrary;
}

export interface BoardSimulation {
  /** The netlist as DRAWN — no parasitics. */
  schematic: Netlist;
  /** The netlist as BUILT — nets cut into their track graphs. */
  board: Netlist;
  splice: SpliceResult;
  /** The board circuit, ready to analyse. */
  circuit: ConvertedCircuit;
  /** Parts with no placement, so their nets could not be spliced. */
  unplaced: string[];
  /**
   * The copper each net carries, as the LOWERED conductors it was extracted from.
   *
   * Carried rather than recomputed because a consumer that needs to know WHERE a net's copper is —
   * the thermal route, which puts a parasitic's I²R into the substrate at that net's own extent — has
   * exactly two options: this value, or a second walk of the document. A second walk is a second
   * account of the net→copper relation, which this module has already paid for once (see the
   * `conductorNets` note in `simulateBoard`).
   */
  copper: readonly NetCopper[];
  /**
   * The library both circuits were built with, or undefined.
   *
   * Carried so `compareOperatingPoints` builds the SCHEMATIC circuit from the same sources the board
   * circuit used. Building one half with a vendor macromodel and the other with a curated stand-in
   * would make the DIFFERENCE — which is this module's entire deliverable — a comparison between two
   * different circuits rather than between two views of one.
   */
  spice?: SpiceLibrary;
}

/**
 * Build both circuits from a circuit op-graph: the schematic's and the board's.
 *
 * Both are returned because the interesting number is almost always the DIFFERENCE. A board voltage on
 * its own is just a number; the same node 94 mV lower than the schematic said is a finding.
 */
export function simulateBoard(
  graph: OpGraph,
  stack: LayerStack,
  options: BoardAnalysisOptions,
): BoardSimulation {
  const parts = readParts(graph);
  const schematic = documentNetlist(graph);
  const located = pinLocations(parts);
  const byRef = new Map<string, PinLocation[]>();
  for (const p of located) {
    const list = byRef.get(p.ref) ?? [];
    list.push(p);
    byRef.set(p.ref, list);
  }

  const unplaced = parts.filter((p) => !p.params.placement).map((p) => p.params.ref);

  // ── THE COPPER IS READ AS BODIES, THROUGH THE ONE LOWERING ────────────────────────────────────
  //
  // This used to read `literals(net).copper` — a flat `{start, end, width, layer}` list stored inside
  // the net. It reads the conductors the net BINDS now, lowered by `model/conductor-lowering.ts` into
  // the very features the 3D rebuild builds bodies from, so the centreline this extracts along is
  // `route`'s own output rather than a straight line between two authored points. A 45° run is two or
  // three legs plus a corner; extracting the chord would have reported a shorter conductor than the
  // copper is.
  //
  // The plans need the layer PLANES, so the stack is generated into a scratch document first. That
  // document is thrown away here — this function wants the plans, not the bodies — but it is the same
  // one `projectPcbToThreeD` keeps, which is what makes "the simulator and the viewer agree" a
  // property of the code rather than a hope.
  const scratch = boardPlaneDocument(stack);
  const lowered = lowerConductors(graph, {
    doc: scratch.doc,
    planeOf: scratch.planeOf,
    stack,
  });
  const byNode = new Map(lowered.map((c) => [c.id, c]));

  // ── THE NET→COPPER RELATION HAS ONE ACCOUNT, AND THIS USED TO READ THE WRONG HALF OF IT ─────────
  //
  // `netConductors(graph, netNode)` reads the `copper` fan-in of an `eda.net` NODE. That is one of the
  // TWO places the relation lives, and `conductorNets` — which is the complete account and says so in
  // its own docblock — is the other: *"On an IMPORTED document it is an `eda.net` node's `copper`
  // fan-in… On an AUTHORED SHEET there are no net nodes at all (the nets are synthesized per read by
  // `sheetIntentNets`)"*, so the binding is carried by each conductor's own TERMINALS instead.
  //
  // Measured on `Demos/Rail monitor.pcb.tsx`, the shipped demo: 25 of its 36 conductors are bound to a
  // net by `conductorNets`, and `netConductors` returned ZERO for all eight nets. So `simulateBoard`
  // spliced nothing, `splice.totals.resistanceOhm` was 0.000, `unspliced` was EMPTY — the honest
  // "this net was refused" channel never fired — and the board reported itself as having no copper
  // resistance at all. A confident, plausible, wrong answer with no test near it.
  //
  // `conductorNets` SUBSUMES `netConductors`, so this is one derivation replacing a partial view of
  // it rather than a second one.
  const netOfConductor = conductorNets(graph);
  const conductorsByNet = new Map<string, LoweredConductor[]>();
  for (const [nodeId, netName] of netOfConductor) {
    const one = byNode.get(nodeId);
    if (!one) continue;
    const list = conductorsByNet.get(netName) ?? [];
    list.push(one);
    conductorsByNet.set(netName, list);
  }

  const copper: NetCopper[] = [];
  // `readNets` is still consulted, and only for MEMBERSHIP: a schematic net this document does not
  // declare as a net node on an imported board is not a net of it.
  const netByName = new Map(readNets(graph).map((n) => [n.name, n]));
  for (const net of schematic.nets) {
    if (!netByName.has(net.name)) continue;
    const conductors = conductorsByNet.get(net.name) ?? [];
    if (conductors.length === 0) continue;
    const pins: PinLocation[] = [];
    for (const node of net.nodes) {
      const found = byRef.get(node.ref)?.find((p) => p.pin === node.pin);
      if (found) pins.push(found);
    }
    copper.push({ net: net.name, conductors, pins });
  }

  const splice = spliceParasitics(schematic, copper, stack, options);
  return {
    schematic,
    board: splice.netlist,
    splice,
    copper,
    circuit: circuitFromNetlist(splice.netlist, {
      ...(options.spice ? { spice: options.spice } : {}),
    }),
    unplaced,
    ...(options.spice ? { spice: options.spice } : {}),
  };
}

export interface NetComparison {
  net: string;
  /** What the schematic says this net sits at. */
  schematicV: number;
  /** The HIGHEST potential the net's copper reaches on the board (the source end). */
  boardMaxV: number;
  /** The LOWEST (the far end of the longest run). */
  boardMinV: number;
  /** boardMax − boardMin: the IR drop along this net's copper. Zero for an unspliced net. */
  dropV: number;
}

/**
 * Compare a schematic operating point with a board one, net by net.
 *
 * The drop is `max − min` over the nets a net became, which is the right reduction: a spliced net is a
 * graph, and its "voltage" is a range rather than a number. Reporting only the original name would
 * report the SOURCE end and therefore a drop of exactly zero — which is the failure mode this whole
 * module exists to expose, so it must not be the thing the report does.
 */
export function compareOperatingPoints(sim: BoardSimulation): NetComparison[] {
  const schematicCircuit = circuitFromNetlist(sim.schematic, {
    ...(sim.spice ? { spice: sim.spice } : {}),
  });
  const schematicX = operatingPoint(schematicCircuit).x;
  const boardX = operatingPoint(sim.circuit).x;

  const out: NetComparison[] = [];
  for (const net of sim.schematic.nets) {
    const pieces = sim.board.nets.filter(
      (n) => n.name === net.name || n.name.startsWith(`${net.name}#`),
    );
    if (pieces.length === 0) continue;
    const values = pieces.map((p) => nodeVoltage(sim.circuit, boardX, p.name));
    const boardMaxV = Math.max(...values);
    const boardMinV = Math.min(...values);
    out.push({
      net: net.name,
      schematicV: nodeVoltage(schematicCircuit, schematicX, net.name),
      boardMaxV,
      boardMinV,
      dropV: boardMaxV - boardMinV,
    });
  }
  return out;
}

/** Operating point of the board circuit. */
export function boardOperatingPoint(sim: BoardSimulation): OperatingPoint {
  return operatingPoint(sim.circuit);
}

/** Transient of the board circuit — where the extracted inductance actually shows up. */
export function boardTransient(
  sim: BoardSimulation,
  options: Parameters<typeof transient>[1],
): TransientResult {
  return transient(sim.circuit, options);
}

// ── The board in the frequency domain ───────────────────────────────────────────────────────────────
//
// A DC operating point cannot see the two things a laid-out board is most likely to be wrong about: the
// inductance of a supply track, and the capacitance to the plane. Both are stored energy, and stored
// energy is invisible at DC by definition — the extraction that computed them was, until now, feeding
// numbers into an analysis structurally incapable of using them.

export interface BoardAcOptions {
  /** Which sources are excited, by reference designator. Everything else is an AC short. */
  drive?: AcBuildOptions["drive"];
  temperature?: number;
}

export interface BoardAcNetworks {
  /** The small-signal network of the schematic, with no copper in it. */
  schematic: AcNetwork;
  /** The same circuit with the copper's R, L and C spliced in. */
  board: AcNetwork;
}

/**
 * Both small-signal networks, so the interesting number — the DIFFERENCE — is available.
 *
 * A board impedance on its own is a number. The same node's impedance rising 6 dB above what the
 * schematic said, at a frequency the schematic has no feature at, is a finding: it is the track's
 * inductance resonating with the plane capacitance, and it is the whole reason the extraction exists.
 */
export function boardAcNetworks(
  sim: BoardSimulation,
  options: BoardAcOptions = {},
): BoardAcNetworks {
  return {
    // The SAME library on both halves: the deliverable is the DIFFERENCE, and a difference measured
    // between a vendor macromodel and a curated stand-in is a comparison of two circuits.
    schematic: acNetworkFromNetlist(sim.schematic, {
      ...options,
      ...(sim.spice ? { spice: sim.spice } : {}),
    }),
    board: acNetworkFromNetlist(sim.board, {
      ...options,
      ...(sim.spice ? { spice: sim.spice } : {}),
    }),
  };
}

export interface NetImpedanceComparison {
  /** The net probed on the BOARD. May be a spliced name — `VBUS#3` is the far end of `VBUS`. */
  net: string;
  /** The net probed on the schematic: `net` with any `#…` suffix removed. */
  schematicNet: string;
  frequencies: readonly number[];
  /** |Z| looking into the net on the schematic, ohms. */
  schematicOhms: readonly number[];
  /** |Z| looking into the same net on the board. */
  boardOhms: readonly number[];
  /** The largest board impedance over the band, and where. This is the number with a spec against it. */
  worstBoardOhms: number;
  worstAtHz: number;
  /**
   * The largest board/schematic ratio in dB, or NULL when the schematic net has no impedance at all.
   *
   * That case is not an edge case, it is the common one: a node held by an ideal source has exactly
   * zero impedance on the schematic, so every ratio is infinite and the honest report is the board's
   * absolute ohms. Returning a large finite number there would put a measurement where there is none.
   */
  worstExcessDb: number | null;
}

/**
 * Impedance looking into one net, on the schematic and on the board, across a band.
 *
 * The probe is a net NAME, and after splicing a net is several nets — so the name may carry a `#`
 * suffix naming which end. That matters more here than at DC: the supply impedance a part sees is at
 * the part's OWN end of the copper, and the source end has, by construction, whatever impedance the
 * source has. `splicedNets` lists the pieces.
 *
 * Both networks are probed with their own drives switched off, which is the definition of an
 * impedance and not a modelling choice.
 */
export function compareNetImpedance(
  networks: BoardAcNetworks,
  net: string,
  sweep: AcSweepSpec,
): NetImpedanceComparison {
  const schematicNet = net.replace(/#.*$/, "");
  const probe = (n: AcNetwork, name: string): { f: readonly number[]; z: number[] } => {
    const node = n.nodeIndex.get(name);
    if (node === undefined) throw new Error(`no net named "${name}" in this network`);
    const r = portImpedance(zeroIndependentSources(n.devices), n.nodeCount, sweep, node);
    return { f: r.frequencies, z: r.z.map(complexAbs) };
  };
  const s = probe(networks.schematic, schematicNet);
  const b = probe(networks.board, net);

  let worstBoardOhms = -Infinity;
  let worstAtHz = 0;
  let worstExcessDb: number | null = null;
  for (let i = 0; i < b.f.length; i++) {
    if (b.z[i]! > worstBoardOhms) {
      worstBoardOhms = b.z[i]!;
      worstAtHz = b.f[i]!;
    }
    if (!(s.z[i]! > 0)) continue;
    const db = 20 * Math.log10(b.z[i]! / s.z[i]!);
    if (worstExcessDb === null || db > worstExcessDb) worstExcessDb = db;
  }
  return {
    net,
    schematicNet,
    frequencies: b.f,
    schematicOhms: s.z,
    boardOhms: b.z,
    worstBoardOhms: Number.isFinite(worstBoardOhms) ? worstBoardOhms : 0,
    worstAtHz,
    worstExcessDb,
  };
}
