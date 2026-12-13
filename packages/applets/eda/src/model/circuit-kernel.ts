/**
 * THE CIRCUIT SOLVE — a netlist, its DC operating point and the watts each device turns into heat, run directly on
 * the applet's own MNA engine (`lib/engine/`). It used to be registered as the `circuit` family on old commandagi's
 * sim-core solver seam; that seam is gone (wave G), and what the seam checked on the way in is checked here: the
 * `electrically-short` precondition, a REFUSAL naming the failing clause rather than a lumped answer to a
 * distributed problem.
 *
 * `solve` is the DC operating point; an AC sweep is `acNetworkFromNetlist` + `solveAcAt` over the same netlist. There
 * is no per-tick `advance`: `analysis.ts`'s transient is a run-to-completion integrator.
 */
import { requirePrecondition, type Precondition } from "@commandagi/3d-core/precondition";
import { ELECTRICALLY_SHORT } from "../lib/engine/parasitics";
import { operatingPoint, type OperatingPoint } from "../lib/engine/analysis";
import { circuitFromNetlist, type ConvertedCircuit } from "../lib/engine/netlist-circuit";
import { deviceDissipation, type DissipationReport } from "../lib/engine/device-power";
import type { Netlist } from "../lib/model/types";

/** THE ALGORITHM, NAMED: which algorithm produced a number, not which physics. */
export const CIRCUIT_METHOD =
  "modified nodal analysis over a lumped R/L/C + semiconductor network: the DC operating point by " +
  "Newton-Raphson with Berkeley `pnjlim` device limiting, then gmin stepping, then source stepping, " +
  "each seeding the next and THROWING rather than reporting an unconverged point; LU with " +
  "DIAGONAL-FIRST partial pivoting (textbook Markowitz destroys an MNA matrix's diagonal dominance), " +
  "dense below 200 unknowns and sparse above; AC by complex MNA linearized about that operating " +
  "point, one factorization per frequency. NOT a field solve: the network is a LUMPED description and " +
  "the geometry reaches it only as extracted R/L/C, which is what the `electrically-short` " +
  "precondition is about. NOT a transient here either — that is a run-to-completion job";

/** What must hold before a lumped circuit solve may answer. */
export const CIRCUIT_PRECONDITION: Precondition = [ELECTRICALLY_SHORT];

/** What a circuit solve produced. */
export interface CircuitAnswer {
  operating: OperatingPoint;
  circuit: ConvertedCircuit;
  /** Per-device power at that operating point, and what the accounting could not state. */
  dissipation: DissipationReport;
}

/**
 * The DC operating point of `netlist` and each device's dissipation there. `electricalLength` (wavelengths) is the
 * precondition's one fact, required: an absent fact is a refusal, never an assumption. Throws with the failing
 * clause when the design is not electrically short, and when Newton does not converge.
 */
export function solveCircuit(
  netlist: Netlist,
  electricalLength: number,
  opts: { tolerance?: number; maxIterations?: number } = {},
): CircuitAnswer {
  if (netlist.nets.length === 0)
    throw new Error(
      `the circuit carries no nets. A netlist with no connectivity has nothing to solve, and a thermal field fed by ` +
        `an empty circuit would be a field over no source at all.`,
    );
  requirePrecondition("lumped modified nodal analysis", CIRCUIT_PRECONDITION, { electricalLength });
  const circuit = circuitFromNetlist(netlist);
  const operating = operatingPoint(circuit, {
    ...(opts.tolerance !== undefined ? { reltol: Math.max(opts.tolerance, Number.EPSILON) } : {}),
    ...(opts.maxIterations !== undefined ? { maxIterations: Math.max(1, opts.maxIterations) } : {}),
  });
  return { operating, circuit, dissipation: deviceDissipation(circuit, operating.x) };
}
