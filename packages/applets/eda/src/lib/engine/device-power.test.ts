// PER-DEVICE DISSIPATION at an operating point.
//
// ══════════════════════════════════════════════════════════════════════════════════════════════════
// THE ANCHOR IS TELLEGEN'S THEOREM, which is not this code and not a model.
//
//   `sum_branches v_k i_k = 0` over ANY network, whatever the elements are. It follows from
//   Kirchhoff's two laws alone — KCL says the branch currents lie in the cut-set space, KVL says the
//   branch voltages lie in its orthogonal complement — so it holds for the DISCRETE system exactly,
//   not to some order. A complete accounting therefore balances to rounding, and an imbalance is
//   either an unconverged solve or something in `unaccounted` carrying real power.
//
// Plus one closed form per element, so a balanced-but-wrong accounting (every device off by the same
// factor) cannot pass: a divider's resistors dissipate `I^2 R` with `I = V/(R1+R2)`.
// ══════════════════════════════════════════════════════════════════════════════════════════════════

import { test } from "node:test";
import assert from "node:assert/strict";
import { circuitFromNetlist } from "./netlist-circuit";
import { GMIN_FLOOR, operatingPoint } from "./analysis";
import { deviceDissipation } from "./device-power";
import type { Netlist } from "../model/types";

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

function netlistOf(
  nets: [string, [string, string][]][],
  components: { ref: string; value: string }[],
): Netlist {
  return {
    nets: nets.map(([name, nodes], i) => ({
      name,
      code: i + 1,
      nodes: nodes.map(([ref, pin]) => ({ ref, pin })),
    })),
    components: components.map((c) => ({ ...c, footprint: "", libId: "", uuidPath: "" })),
  };
}

/** A 10 V source across a 4 ohm / 6 ohm divider — the regulator case in its simplest honest form. */
function divider(): Netlist {
  return netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "MID",
        [
          ["R1", "2"],
          ["R2", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["R2", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "R1", value: "4" },
      { ref: "R2", value: "6" },
    ],
  );
}

test("device power: every branch is accounted, and the accounting satisfies Tellegen", () => {
  const c = circuitFromNetlist(divider());
  const op = operatingPoint(c);
  const r = deviceDissipation(c, op.x);
  assert.deepEqual(r.unaccounted, [], "a divider has no device whose current the vector cannot carry");

  // THE CLOSED FORM: I = 10/(4+6) = 1 A, so R1 dissipates 4 W and R2 dissipates 6 W.
  const by = new Map(r.devices.map((d) => [d.ref, d.watts]));
  near(by.get("R1")!, 4, 1e-9, "R1 = I^2 R");
  near(by.get("R2")!, 6, 1e-9, "R2 = I^2 R");
  // AND THE SOURCE DELIVERS, which is what a NEGATIVE wattage means here. It is not clamped: a source
  // reported as dissipating would be a real statement about the circuit.
  near(by.get("V1")!, -10, 1e-9, "V1 delivers V*I");

  near(r.dissipatedW, 10, 1e-9, "total dissipated");
  near(r.deliveredW, 10, 1e-9, "total delivered");

  // ── TELLEGEN, AND THE ONE BRANCH THIS ACCOUNTING STRUCTURALLY CANNOT SEE ─────────────────────────
  //
  // The imbalance is NOT zero and the reason is exact rather than a tolerance. `assemble` adds `gmin`
  // — GMIN_FLOOR siemens — from every node to ground, and that conductance is not a `Device`: it is
  // put in by the assembler, so it carries real power and no entry of `devices` accounts for it. The
  // shortfall is therefore `gmin * sum_nodes v_i^2`, predicted here from the node voltages rather than
  // measured off the output.
  //
  // The FIRST version of this test asserted `< 1e-12` and failed at 1.36e-11. The CLAIM was wrong, not
  // the code, and it moved to where the limit actually is instead of the window being widened.
  const leakW = GMIN_FLOOR * (10 * 10 + 6 * 6); // VIN at 10 V, MID at 6 V, GND at 0
  near(
    r.imbalance,
    leakW / 10,
    1e-13,
    "the imbalance IS the gmin leakage, predicted from the node voltages",
  );
});

test("device power: a current source is accounted with the SAME sign convention as a voltage source", () => {
  // Both stamps put the current running from node a INTO the element and back out at node b, so both
  // absorb `(v_a - v_b) i`. Getting one of the two backwards balances nothing and Tellegen sees it.
  const n = netlistOf(
    [
      [
        "OUT",
        [
          ["I1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["I1", "2"],
          ["R1", "2"],
        ],
      ],
    ],
    [
      { ref: "I1", value: "2" },
      { ref: "R1", value: "3" },
    ],
  );
  const c = circuitFromNetlist(n);
  const op = operatingPoint(c);
  const r = deviceDissipation(c, op.x);
  const by = new Map(r.devices.map((d) => [d.ref, d.watts]));
  // I^2 R = 4 * 3 = 12 W in the resistor; the source delivers exactly that.
  near(by.get("R1")!, 12, 1e-9, "R1 = I^2 R");
  near(by.get("I1")!, -12, 1e-9, "I1 delivers");
  // The same gmin branch, at this circuit's own node voltages: OUT sits at I*R = 6 V.
  near(
    r.imbalance,
    (GMIN_FLOOR * 6 * 6) / 12,
    1e-14,
    "the imbalance IS the gmin leakage here too",
  );
});

test("device power: a device whose current the vector does not carry is UNACCOUNTED, not zero", () => {
  // A diode's terminal current is evaluated inside `stamp` from its own linearization; the MNA
  // solution does not carry it. Reporting 0 W would be a hole in the accounting wearing a
  // measurement's clothes — and Tellegen would then read as a defect in the solve rather than as the
  // missing branch it is.
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "MID",
        [
          ["R1", "2"],
          ["D1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["D1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "R1", value: "1k" },
      { ref: "D1", value: "1N4148" },
    ],
  );
  const c = circuitFromNetlist(n);
  const op = operatingPoint(c);
  const r = deviceDissipation(c, op.x);
  assert.deepEqual(
    r.unaccounted.map((u) => u.ref),
    ["D1"],
    "the diode must be named, not silently zeroed",
  );
  assert.match(r.unaccounted[0]!.reason, /not an unknown of this system/);
  // AND THE IMBALANCE SAYS SO. The diode really does dissipate ~0.6 V * 4.4 mA, so the accounting is
  // short by that much and the number is visible rather than absorbed.
  assert.ok(
    r.imbalance > 1e-3,
    `an unaccounted diode must show up in the balance, got ${r.imbalance}`,
  );
});

test("device power: a solution vector from a DIFFERENT circuit is REFUSED", () => {
  const a = circuitFromNetlist(divider());
  const b = circuitFromNetlist(divider());
  const opA = operatingPoint(a);
  assert.throws(
    () => deviceDissipation(b, opA.x),
    /not produced by this circuit/,
    "two builds of the same netlist are two allocations; a vector is meaningful for exactly one",
  );
});
