// The AC bridge, against the same closed forms ac.test.ts uses — now reached through a NETLIST.
//
// What is under test is not the arithmetic. `ac.ts` is already pinned to 1/(1+jwRC) and to the
// junction slope; what was unproven is that a netlist produces the same small-signal network, that its
// node numbering is the DC circuit's, and that a DC supply arrives switched off. The last one is the
// one that would otherwise pass every review: a 5 V rail left at 5 V drives the sweep with 5 V at
// every frequency and reports a "response" that is the supply's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { acNetworkFromNetlist } from "./netlist-ac";
import { operatingPoint } from "./analysis";
import {
  acSweep,
  complexAbs,
  complexDiv,
  magnitudeDb,
  phaseDegrees,
  portImpedance,
  thermalVoltage,
  transferFunction,
  type AcSweepSpec,
  type Complex,
} from "./ac";
import { Diode } from "./devices";
import { GROUND } from "./mna";
import type { Netlist } from "../model/types";

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);
const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);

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

/** V1 — R1 — OUT — C1 — GND. The textbook single-pole low-pass. */
const RC = netlistOf(
  [
    [
      "IN",
      [
        ["V1", "1"],
        ["R1", "1"],
      ],
    ],
    [
      "OUT",
      [
        ["R1", "2"],
        ["C1", "1"],
      ],
    ],
    [
      "GND",
      [
        ["V1", "2"],
        ["C1", "2"],
      ],
    ],
  ],
  [
    { ref: "V1", value: "5" },
    { ref: "R1", value: "1k" },
    { ref: "C1", value: "1u" },
  ],
);

const R_RC = 1e3;
const C_RC = 1e-6;
const FC = 1 / (2 * Math.PI * R_RC * C_RC);

test("a netlist sweeps as 1/(1+jwRC), through the small-signal network it produces", () => {
  const net = acNetworkFromNetlist(RC, { drive: { V1: { magnitude: 1 } } });
  assert.deepEqual(net.unsupported, [], "nothing was refused");
  const spec: AcSweepSpec = { kind: "decade", start: FC / 100, stop: FC * 100, points: 20 };
  const res = acSweep(net.devices, net.nodeCount, spec);
  const h = transferFunction(res, net.nodeIndex.get("OUT")!, net.nodeIndex.get("IN")!);
  for (const p of h) {
    const x = 2 * Math.PI * p.freq * R_RC * C_RC;
    const want: Complex = complexDiv({ re: 1, im: 0 }, { re: 1, im: x });
    rel(complexAbs(p.value), complexAbs(want), 1e-12, `|H| at ${p.freq} Hz`);
    near(p.phaseDeg, phaseDegrees(want), 1e-9, `phase at ${p.freq} Hz`);
  }
  // And the corner is where the datasheet says, to the digit.
  const atCorner = acSweep(net.devices, net.nodeCount, {
    kind: "linear",
    start: FC,
    stop: FC,
    points: 1,
  });
  const hc = transferFunction(atCorner, net.nodeIndex.get("OUT")!, net.nodeIndex.get("IN")!)[0]!;
  near(magnitudeDb(hc.value), -3.0102999566398121, 1e-9, "corner magnitude");
  near(hc.phaseDeg, -45, 1e-9, "corner phase");
});

test("MUST-FAIL CONTROL: an un-named supply is SWITCHED OFF, not left at its DC value", () => {
  // The failure this prevents is quiet and total. A 5 V rail left at 5 V drives the network with 5 V
  // at every swept frequency, so |H| comes out 5x too big everywhere and the shape is still perfect —
  // a Bode plot that looks right and is off by 14 dB.
  const off = acNetworkFromNetlist(RC, {}); // no drive at all
  const res = acSweep(off.devices, off.nodeCount, {
    kind: "decade",
    start: 10,
    stop: 1e4,
    points: 5,
  });
  for (const x of res.solutions)
    for (let i = 0; i < off.nodeCount; i++)
      near(complexAbs({ re: x[i * 2]!, im: x[i * 2 + 1]! }), 0, 1e-18, `node ${i} with no drive`);

  // With the drive named, the SAME netlist responds. So the zero above is the switch, not a break.
  const on = acNetworkFromNetlist(RC, { drive: { V1: { magnitude: 1 } } });
  const driven = acSweep(on.devices, on.nodeCount, { kind: "linear", start: 1, stop: 1, points: 1 });
  assert.ok(
    complexAbs({ re: driven.solutions[0]![0]!, im: driven.solutions[0]![1]! }) > 0.9,
    "the named source drives it",
  );
});

test("a drive naming something that is not an independent source THROWS", () => {
  // Otherwise it is a typo whose failure mode is a network with no excitation: the sweep runs, every
  // number is zero, and it reads as a broken circuit rather than a broken argument.
  assert.throws(
    () => acNetworkFromNetlist(RC, { drive: { R1: { magnitude: 1 } } }),
    /not an independent source/,
  );
  assert.throws(
    () => acNetworkFromNetlist(RC, { drive: { V9: { magnitude: 1 } } }),
    /not a part in this netlist/,
  );
});

// ── The nonlinear path ──────────────────────────────────────────────────────────────────────────────

/** V1 — R1 — anode, D1 to ground. About a milliamp, which is where the famous 26 ohms lives. */
const DIODE_BIAS = netlistOf(
  [
    [
      "VCC",
      [
        ["V1", "1"],
        ["R1", "1"],
      ],
    ],
    [
      "A",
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
    { ref: "R1", value: "4k3" },
    { ref: "D1", value: "1N4148" },
  ],
);

test("a diode linearizes about the DC bias the same netlist solves for", () => {
  // The anchor is Shockley's slope, computed here from the DC ANSWER and owing nothing to ac.ts:
  // g = (Id + Is)/(N·Vt). At a milliamp and room temperature that is the ~26 ohms every textbook
  // quotes. The AC network must show R1 in parallel with exactly that.
  const net = acNetworkFromNetlist(DIODE_BIAS, { temperature: 300 });
  assert.ok(net.bias, "a netlist with a nonlinear part is biased, and the solve happens in here");
  // `unsupported` is a report and a part can appear in it more than once — the DC conversion already
  // notes that the 1N4148's series resistance is fitted rather than published. What must NOT be there
  // is a refusal for want of a bias.
  assert.equal(
    net.unsupported.some((u) => u.ref === "D1" && /operating point/.test(u.reason)),
    false,
    "nothing is refused for want of a bias",
  );
  const op = { x: net.bias! };
  const anode = net.nodeIndex.get("A")!;
  const vd = op.x[anode]!;
  assert.ok(vd > 0.5 && vd < 0.8, `a 1N4148 at a milliamp sits at a diode drop, got ${vd}`);

  // The closed form, anchored on OHM'S LAW rather than on the diode equation. The current is read off
  // the resistor — (5 V − Vd)/4k3 — so the expected slope N·Vt/I owes nothing to the exponential this
  // is checking. For an ideal junction at a milliamp that is the famous 26 ohms; a 1N4148's N is about
  // 1.75, so it is about 45, and quoting the ideal number for a real part is how this test failed the
  // first time it ran.
  const d1 = net.dc.byRef.get("D1") as unknown as Diode;
  const idFromResistor = (5 - vd) / 4300;
  rel(idFromResistor, 1e-3, 0.15, "the bias really is about a milliamp");
  const expectedRd = (d1.n * thermalVoltage(300)) / idFromResistor;
  rel(expectedRd, 45, 0.15, "…so the slope is ~45 ohms, N times the ideal 26");

  // The bias is across the JUNCTION, and with RS > 0 that is not the terminal voltage. Using the
  // terminal voltage here disagrees by 1.3%, which is exactly small enough to have been dismissed as
  // tolerance — so the ohmic drop is named rather than absorbed.
  const vj = d1.junctionVoltage(op.x);
  assert.ok(vd - vj > 0, `RS drops ${((vd - vj) * 1e3).toFixed(1)} mV, so the junction sits lower`);
  const vt = d1.n * thermalVoltage(300);
  const id = d1.is * (Math.exp(vj / vt) - 1);
  const g = (id + d1.is) / vt;
  rel(1 / g, expectedRd, 5e-3, "the junction slope is N·Vt/I at the current the resistor sets");
  // The two-terminal element is the bulk resistance in series with the junction, and R1 is across it.
  const expected = 1 / (1 / (d1.rs + 1 / g) + 1 / 4300);

  // Look into the anode with the supply switched off. R1 to ground through a zeroed source, in
  // parallel with the junction slope.
  const z = portImpedance(net.devices, net.nodeCount, {
    kind: "linear",
    start: 1,
    stop: 1,
    points: 1,
  }, anode);
  rel(complexAbs(z.z[0]!), expected, 1e-6, "the port is R1 parallel with the junction slope");
});

test("a transistor is REPORTED as having no small-signal model, not stamped as an open", () => {
  // Silently omitting it would leave a circuit that solves — with the transistor as an open — and the
  // answer would be a real AC response of a circuit the user did not draw.
  const n = netlistOf(
    [
      [
        "VCC",
        [
          ["V1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "C",
        [
          ["R1", "2"],
          ["Q1", "1"],
        ],
      ],
      [
        "B",
        [
          ["R2", "2"],
          ["Q1", "2"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["Q1", "3"],
          ["R2", "1"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "R1", value: "1k" },
      { ref: "R2", value: "470k" },
      { ref: "Q1", value: "2N3904" },
    ],
  );
  const net = acNetworkFromNetlist(n, { drive: { V1: { magnitude: 1 } } });
  assert.ok(!net.byRef.has("Q1"), "no AC device was invented for it");
  const reasons = net.unsupported.filter((u) => u.ref === "Q1").map((u) => u.reason);
  assert.ok(reasons.length > 0, "and it is reported");
});

test("the AC network's node numbering IS the DC circuit's", () => {
  // Not "matches" — is. A nonlinear device indexes the operating-point vector by node number, so a
  // second numbering that agreed on every netlist anyone tested would fail on the first one whose nets
  // came back in a different order, and it would fail as a diode biased at a neighbour's voltage.
  const net = acNetworkFromNetlist(RC, { drive: { V1: { magnitude: 1 } } });
  assert.equal(net.nodeIndex, net.dc.nodeIndex, "the same map object, not a copy");
  assert.equal(net.nodeCount, net.dc.nodeCount);
  assert.equal(net.nodeIndex.get("GND"), GROUND);
});
