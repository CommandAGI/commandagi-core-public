/**
 * WHAT EACH DEVICE DISSIPATES AT AN OPERATING POINT — the number a thermal solve is fed, computed
 * from the circuit that produced the operating point and from nothing else.
 *
 * ── Why this exists, and why it refuses rather than estimating ──────────────────────────────────────
 *
 * A coupled electrothermal answer is only as good as its provenance: a regulator's watts have to be
 * the watts THIS circuit dissipates in THAT device, at THIS operating point. A number carried in from
 * a datasheet, or a total split evenly across the parts, produces a temperature field that is smooth,
 * plausible and about a different problem — and the conservation check downstream (`sum q dV` against
 * `sum phi I`) cannot see it, because it is a check on the TRANSFER and not on the source.
 *
 * So this computes power per device from `(circuit, x)` where the current is EXACT, and REFUSES BY NAME
 * for every device whose terminal current the MNA solution does not carry:
 *
 *   • A RESISTOR's power is `dV^2 / R` — the node voltages are in `x` and the conductance is the
 *     device's own parameter. Exact.
 *   • A VOLTAGE SOURCE's branch current IS an unknown of the system (that is what its extra row is
 *     for), so `P = -V * I` is exact too — negative when it delivers, which is what an independent
 *     source does.
 *   • A CURRENT SOURCE's current is its own parameter and the voltage across it is in `x`. Exact.
 *   • A DIODE, BJT, MOSFET or OPAMP linearizes about the operating point and its terminal current is
 *     NOT an unknown of the system — it is a function the device evaluates inside `stamp`, which the
 *     seam does not expose. There is no honest number here without a `power()` on the device
 *     contract, so these are reported as UNACCOUNTED with the reference designator.
 *
 * An unaccounted device is not zero watts. It is a hole in the accounting, and a caller feeding a
 * thermal solve must decide what to do about it rather than have a zero substituted for it silently.
 */

import { GROUND, type Index } from "./mna";
import { isOperatingPointOf, type Circuit } from "./analysis";
import { CurrentSource, Resistor, VoltageSource } from "./devices";
import { refPrefix, type ConvertedCircuit } from "./netlist-circuit";

/** One device's share of the dissipation, and what it is. */
export interface DevicePower {
  /** Reference designator. */
  ref: string;
  /**
   * Watts. POSITIVE means the device dissipates; NEGATIVE means it delivers, which is what an
   * independent source at a normal operating point does. It is not clamped: a source reported as
   * dissipating is a real and diagnostic statement about the circuit.
   */
  watts: number;
}

/** A device whose power this accounting cannot state, and why. */
export interface UnaccountedDevice {
  ref: string;
  reason: string;
}

export interface DissipationReport {
  /** Per-device power, in device order. */
  devices: DevicePower[];
  /** Devices whose terminal current the solution vector does not carry. */
  unaccounted: UnaccountedDevice[];
  /** Sum of the POSITIVE entries — what the circuit turns into heat. */
  dissipatedW: number;
  /** Sum of the NEGATIVE entries, negated — what the independent sources deliver. */
  deliveredW: number;
  /**
   * `|dissipatedW - deliveredW| / max(deliveredW, floor)` — TELLEGEN'S THEOREM AS A MEASUREMENT.
   *
   * The sum of `v_k i_k` over every branch of any network is exactly zero, whatever the elements are;
   * it follows from Kirchhoff's two laws alone and holds for the DISCRETE system as an identity. So a
   * complete accounting balances to rounding, and a non-zero imbalance means either the solve has not
   * converged or something in `unaccounted` is carrying real power. It is `1` — total disagreement —
   * when nothing is delivered, which is the honest reading of "there is nothing to compare against".
   */
  imbalance: number;
}

const NODE_V = (x: Float64Array, i: Index): number => (i === GROUND ? 0 : (x[i] ?? 0));

/**
 * Per-device dissipation at an operating point.
 *
 * `x` MUST be a solution of `circuit` — checked through `analysis.ts`'s own solution registry, not by
 * shape. A vector from a different build is not stale, it is meaningless: the unknowns are indexed by
 * one circuit's allocation, including internal nodes that only exist after that circuit was bound.
 *
 * ── THE SIGN CONVENTION, ONCE ───────────────────────────────────────────────────────────────────────
 *
 * Both independent sources stamp the SAME way: `stampVoltageSource` puts `+i` in node a's row and
 * `stampCurrentSource` puts `-i` in node a's right-hand side, and in this formulation a node row is
 * "current LEAVING = injected", so in both cases the current runs from node a INTO the element and
 * back out at node b. So both absorb `(v_a - v_b) * i`, and a source at a normal operating point
 * reports a NEGATIVE wattage because it is delivering. That is not clamped away: a source reported as
 * dissipating is a real statement about the circuit.
 */
export function deviceDissipation(circuit: ConvertedCircuit, x: Float64Array): DissipationReport {
  if (!isOperatingPointOf(circuit as Circuit, x))
    throw new Error(
      `deviceDissipation: the solution vector was not produced by this circuit. The unknowns are ` +
        `indexed by ONE circuit's allocation — including internal nodes that exist only after that ` +
        `circuit was bound — so a vector from another build does not index the same quantities. It ` +
        `would return numbers of the right magnitude for the wrong devices.`,
    );
  const devices: DevicePower[] = [];
  const unaccounted: UnaccountedDevice[] = [];
  for (const d of circuit.devices) {
    const nodes = d.nodes;
    const dv =
      nodes.length >= 2 ? NODE_V(x, nodes[0]!) - NODE_V(x, nodes[1]!) : Number.NaN;
    if (d instanceof Resistor) {
      devices.push({ ref: d.ref, watts: (dv * dv) / d.resistance });
      continue;
    }
    if (d instanceof CurrentSource) {
      devices.push({ ref: d.ref, watts: dv * d.dc });
      continue;
    }
    if (d instanceof VoltageSource) {
      devices.push({ ref: d.ref, watts: d.dc * (x[d.currentIndex()] ?? 0) });
      continue;
    }
    unaccounted.push({
      ref: d.ref,
      reason:
        `a "${refPrefix(d.ref)}" device's terminal current is not an unknown of this system — it is ` +
        `evaluated inside \`stamp\` from the linearization, which the seam does not publish. There is ` +
        `no honest wattage for it here, and a zero would be a hole in the accounting wearing a ` +
        `measurement's clothes.`,
    });
  }
  let dissipatedW = 0;
  let deliveredW = 0;
  for (const d of devices) {
    if (d.watts >= 0) dissipatedW += d.watts;
    else deliveredW -= d.watts;
  }
  return {
    devices,
    unaccounted,
    dissipatedW,
    deliveredW,
    imbalance:
      deliveredW > 0 ? Math.abs(dissipatedW - deliveredW) / deliveredW : dissipatedW > 0 ? 1 : 0,
  };
}
