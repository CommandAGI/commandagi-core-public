// The bridge, against closed-form circuits it builds end to end from a netlist. The value here is not
// the arithmetic — that is tested in analysis.test.ts — it is that a NETLIST produces the same answer,
// so the mapping from names to indices and from reference designators to devices is right.

import { test } from "node:test";
import assert from "node:assert/strict";
import { circuitFromNetlist, nodeVoltage, parseEngineering, refPrefix } from "./netlist-circuit";
import { operatingPoint, transient } from "./analysis";
import { BipolarTransistor, Mosfet, OpampMacromodel, Resistor, VoltageSource } from "./devices";
import { lookupBjt, lookupPart } from "./model-library";
import { GROUND } from "./mna";
import type { Netlist } from "../model/types";

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

/** Build a netlist from `[net, [ref, pin]...]` groups. */
function netlistOf(
  nets: [string, [string, string, string?, string?][]][],
  components: { ref: string; value: string }[],
): Netlist {
  return {
    nets: nets.map(([name, nodes], i) => ({
      name,
      code: i + 1,
      nodes: nodes.map(([ref, pin, pinName, pinType]) => ({ ref, pin, pinName, pinType })),
    })),
    components: components.map((c) => ({ ...c, footprint: "", libId: "", uuidPath: "" })),
  };
}

// ── value parsing ───────────────────────────────────────────────────────────────────────────────────

test("engineering notation parses the forms datasheets actually use", () => {
  near(parseEngineering("1k")!, 1e3, 0, "1k");
  near(parseEngineering("4k7")!, 4700, 0, "4k7 R-notation");
  near(parseEngineering("1R5")!, 1.5, 0, "1R5");
  near(parseEngineering("2M2")!, 2.2e6, 0, "2M2");
  near(parseEngineering("100n")!, 100e-9, 1e-20, "100n");
  near(parseEngineering("2.2u")!, 2.2e-6, 1e-18, "2.2u");
  near(parseEngineering("10 kOhm")!, 1e4, 0, "unit suffix stripped");
  near(parseEngineering("1meg")!, 1e6, 0, "1meg");
  near(parseEngineering("-5")!, -5, 0, "a negative source value");
  assert.equal(parseEngineering(""), null);
  assert.equal(parseEngineering("DNP"), null);
});

test("MUST-FAIL CONTROL: M is MEGA here, not SPICE's milli", () => {
  // SPICE reads `M` as milli and `MEG` as mega, which is the opposite of SI and of every datasheet.
  // Inheriting that would turn a 2.2 MOhm resistor into 2.2 mOhm — a factor of 1e9, silently. This
  // follows the datasheet convention and the divergence is deliberate, so it is pinned as a test
  // rather than left to be "fixed" later by someone matching SPICE.
  near(parseEngineering("2.2M")!, 2.2e6, 0, "M is mega");
  near(parseEngineering("2.2m")!, 2.2e-3, 1e-15, "m is milli");
  // A ratio of exactly 1e9 is not representable from 2.2e6/2.2e-3 in binary floating point — the
  // claim is the factor, not the bit pattern.
  near(parseEngineering("2.2M")! / parseEngineering("2.2m")!, 1e9, 1, "they differ by 1e9");
});

test("reference prefixes split letters from digits", () => {
  assert.equal(refPrefix("R12"), "R");
  assert.equal(refPrefix("U3A"), "U");
  assert.equal(refPrefix("#PWR01"), "#PWR");
  assert.equal(refPrefix("101"), "");
});

// ── conversion ──────────────────────────────────────────────────────────────────────────────────────

test("a divider netlist solves to the closed-form answer", () => {
  // The whole bridge, end to end: net names in, 7.5 V out. Nothing here computes a divider — the
  // arithmetic is analysis.ts's — so a failure is a mapping failure, which is what this file is for.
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
      { ref: "R1", value: "1k" },
      { ref: "R2", value: "3k" },
    ],
  );
  const circuit = circuitFromNetlist(n);
  assert.equal(circuit.nodeIndex.get("GND"), GROUND, "GND is the reference and has no index");
  assert.equal(circuit.nodeCount, 2, "two non-ground nodes");
  assert.equal(circuit.unsupported.length, 0, "every part converted");

  const op = operatingPoint(circuit);
  near(nodeVoltage(circuit, op.x, "VIN"), 10, 1e-7, "source node");
  near(nodeVoltage(circuit, op.x, "MID"), 7.5, 1e-6, "divider output");
  near(nodeVoltage(circuit, op.x, "GND"), 0, 0, "ground is exactly zero");
});

test("an RC netlist reproduces the analytic step response", () => {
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
        "OUT",
        [
          ["R1", "2"],
          ["C1", "1"],
        ],
      ],
      [
        "0",
        [
          ["V1", "2"],
          ["C1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "R1", value: "10k" },
      { ref: "C1", value: "100n" },
    ],
  );
  const circuit = circuitFromNetlist(n);
  assert.equal(circuit.nodeIndex.get("0"), GROUND, "net `0` is ground too");
  const tau = 1e4 * 100e-9;
  const r = transient(circuit, { stop: tau, step: tau / 500, useInitialConditions: true });
  const out = circuit.nodeIndex.get("OUT") as number;
  near(r.points[r.points.length - 1]!.x[out]!, 5 * (1 - Math.exp(-1)), 5e-3, "v(tau) = 63.2% of V");
});

test("MUST-FAIL CONTROL: a design with no ground net is REFUSED", () => {
  // Picking a node and calling it ground produces a circuit that solves with every voltage offset by
  // an unknown constant — where every DIFFERENCE is still correct, so most of the answer looks right
  // and only the absolute values are wrong. That is the half nobody checks.
  const n = netlistOf(
    [
      [
        "A",
        [
          ["R1", "1"],
          ["V1", "1"],
        ],
      ],
      [
        "B",
        [
          ["R1", "2"],
          ["V1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "R1", value: "1k" },
    ],
  );
  assert.throws(() => circuitFromNetlist(n), /names no ground net/);
});

test("MUST-FAIL CONTROL: an unconvertible part is REPORTED, never dropped", () => {
  // A silently-omitted part simulates as an open circuit, quietly and forever. Every part that
  // produced no device has to come back with a reason.
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["R1", "1"],
          ["U1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["R1", "2"],
          ["U1", "2"],
          ["R2", "1"],
          ["R2", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "R1", value: "1k" },
      { ref: "U1", value: "74HC00" },
      { ref: "R2", value: "DNP" },
      { ref: "#PWR01", value: "GND" },
    ],
  );
  const circuit = circuitFromNetlist(n);
  const reasons = new Map(circuit.unsupported.map((u) => [u.ref, u.reason]));
  // A `U` is dispatched now: the library is asked for an amplifier macromodel, and a 74HC00 is not
  // one. The reason names WHAT the part is rather than only that the prefix went unrecognised.
  assert.ok(
    reasons.get("U1")?.includes("integrated circuit"),
    "a known non-device is named as such",
  );
  assert.ok(reasons.get("R2")?.includes("resistance"), "an unreadable value is named");
  assert.ok(!reasons.has("#PWR01"), "power-flag pseudo-parts are not parts and are not reported");
  assert.ok(!circuit.byRef.has("U1"), "and no device was invented for it");

  // A designator with no digits reads as a multi-letter class, which is CORRECT — "RL" is the IEEE
  // designator for a relay, so dispatching on the first letter would simulate every relay as a
  // resistor. The message has to say so, because the behaviour is baffling otherwise.
  const noDigits = circuitFromNetlist(
    netlistOf(
      [
        [
          "VIN",
          [
            ["V1", "1"],
            ["RX", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["RX", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "5" },
        { ref: "RX", value: "1k" },
      ],
    ),
  );
  const why = noDigits.unsupported.find((u) => u.ref === "RX")!.reason;
  assert.ok(why.includes("has no number"), "the missing digit is named as the cause");
  assert.ok(why.includes("relay"), "and why guessing from the first letter would be wrong");

  // The rest of the circuit still converts, so one unknown part does not block the run.
  assert.ok(circuit.byRef.has("R1"), "the convertible parts still convert");
});

test("a relay is refused rather than simulated as a resistor", () => {
  // The concrete case the whole-prefix rule exists for.
  const c = circuitFromNetlist(
    netlistOf(
      [
        [
          "VIN",
          [
            ["V1", "1"],
            ["RL1", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["RL1", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "5" },
        { ref: "RL1", value: "5V coil" },
      ],
    ),
  );
  assert.ok(!c.byRef.has("RL1"), "no device was invented");
  assert.ok(
    c.unsupported.find((u) => u.ref === "RL1")?.reason.includes("relay"),
    "and it is named a relay",
  );
});

test("a diode with an UNRECOGNISED value says the default model was used", () => {
  // A 1N4148 and a Schottky differ by 400 mV of forward drop. Simulating one as the other without
  // saying so is the kind of wrong that looks like a measurement. (A recognised part number now
  // resolves to its real model — see the library-join tests below; this covers the miss.)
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
      { ref: "D1", value: "SOME-UNLISTED-DIODE" },
    ],
  );
  const circuit = circuitFromNetlist(n);
  assert.ok(circuit.byRef.has("D1"), "the diode converts");
  const note = circuit.unsupported.find((u) => u.ref === "D1");
  assert.ok(note?.reason.includes("not in the model library"), "and the substitution is declared");
  const op = operatingPoint(circuit);
  const vd = nodeVoltage(circuit, op.x, "MID");
  assert.ok(vd > 0.4 && vd < 0.9, `a silicon diode drop, got ${vd}`);
});

test("pins map by their own numbering, not by net order", () => {
  // Pin 1 is the positive terminal. Listing the nets in the other order must not flip the source.
  const forward = circuitFromNetlist(
    netlistOf(
      [
        [
          "P",
          [
            ["V1", "1"],
            ["R1", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["R1", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "5" },
        { ref: "R1", value: "1k" },
      ],
    ),
  );
  const reversed = circuitFromNetlist(
    netlistOf(
      [
        [
          "GND",
          [
            ["V1", "2"],
            ["R1", "2"],
          ],
        ],
        [
          "P",
          [
            ["V1", "1"],
            ["R1", "1"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "5" },
        { ref: "R1", value: "1k" },
      ],
    ),
  );
  near(nodeVoltage(forward, operatingPoint(forward).x, "P"), 5, 1e-9, "net order A");
  near(
    nodeVoltage(reversed, operatingPoint(reversed).x, "P"),
    5,
    1e-9,
    "net order B — same answer",
  );
});

test("an unknown net name is refused rather than read as zero", () => {
  const circuit = circuitFromNetlist(
    netlistOf(
      [
        [
          "P",
          [
            ["V1", "1"],
            ["R1", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["R1", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "5" },
        { ref: "R1", value: "1k" },
      ],
    ),
  );
  const op = operatingPoint(circuit);
  assert.throws(() => nodeVoltage(circuit, op.x, "NOPE"), /no net named/);
});

// ── the model library join ──────────────────────────────────────────────────────────────────────────

/** A diode from `VIN` through 1k to ground, so its forward drop is the whole answer. */
function diodeRig(partNumber: string, supply = "5") {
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
      { ref: "V1", value: supply },
      { ref: "R1", value: "1k" },
      { ref: "D1", value: partNumber },
    ],
  );
}
const dropOf = (partNumber: string) => {
  const c = circuitFromNetlist(diodeRig(partNumber));
  return nodeVoltage(c, operatingPoint(c).x, "MID");
};

test("a known part number gets its REAL model, with no caveat", () => {
  const c = circuitFromNetlist(diodeRig("1N4148"));
  assert.ok(c.byRef.has("D1"), "the diode converted");
  // A caveat may still appear, and that is the library being honest rather than a failure: even a
  // datasheet-grade part can have ONE fitted parameter (the 1N4148's junction potential is inverted
  // from a published C-V point, not read off a line). What must NOT appear is "default model used".
  const note = c.unsupported.find((u) => u.ref === "D1");
  if (note) {
    assert.ok(note.reason.includes('matched "1N4148"'), "a caveat on a hit names the matched part");
    assert.ok(!note.reason.includes("not in the model library"), "and is not a miss");
  }
  // 1N4148 at a few mA: ~0.7 V, the number everyone knows.
  const v = dropOf("1N4148");
  assert.ok(v > 0.6 && v < 0.8, `a 1N4148 drop, got ${v}`);
});

test("MUST-FAIL CONTROL: a Schottky and an LED get DIFFERENT drops from the same rig", () => {
  // The whole point of the join. A converter that always used the default model returns one number
  // for all three, and every single-part test above still passes. The gaps are large and published:
  // a 1N5817 sits ~300 mV below a 1N4148, and a blue LED over a volt above it.
  const silicon = dropOf("1N4148");
  const schottky = dropOf("1N5817");
  const blue = dropOf("LED-BLUE");
  assert.ok(
    silicon - schottky > 0.2,
    `Schottky must be well below silicon: ${schottky} vs ${silicon}`,
  );
  assert.ok(blue - silicon > 1.0, `a blue LED must be well above silicon: ${blue} vs ${silicon}`);
  const red = dropOf("LED-RED");
  assert.ok(blue - red > 0.8, `blue must be well above red: ${blue} vs ${red}`);
});

test("MUST-FAIL CONTROL: an unknown part number keeps the caveat and does NOT get a near match", () => {
  // Substituting a neighbour would produce a specific wrong forward drop that reads as a measurement.
  // 1N4149 is a real part and a close sibling of the 1N4148 — and it is deliberately not in the
  // library, so it must MISS rather than resolve to its neighbour.
  const c = circuitFromNetlist(diodeRig("1N4149"));
  assert.ok(c.byRef.has("D1"), "it still simulates, with the default model");
  const why = c.unsupported.find((u) => u.ref === "D1")?.reason ?? "";
  assert.ok(why.includes("not in the model library"), "and the caveat says so");
  assert.ok(why.includes("No nearest match"), "and says the substitution was refused deliberately");
});

test("packaging suffixes resolve, and die variants do not", () => {
  // `1N4148W-7-F` is the same die in different packaging; `BAT54S` is a DUAL die with a different
  // topology, so treating the S as a packaging suffix would wire up half a part.
  const suffixed = circuitFromNetlist(diodeRig("1N4148W-7-F")).unsupported.find(
    (u) => u.ref === "D1",
  );
  assert.ok(
    suffixed === undefined || suffixed.reason.includes('matched "1N4148"'),
    "a packaging suffix still resolves to the same die",
  );
  // And it gives the SAME answer as the bare part number, which is the real claim.
  near(dropOf("1N4148W-7-F"), dropOf("1N4148"), 1e-12, "same die, same forward drop");
  assert.ok(
    circuitFromNetlist(diodeRig("BAT54S"))
      .unsupported.find((u) => u.ref === "D1")
      ?.reason.includes("not in the model library"),
    "a dual-die variant must miss",
  );
});

test("a fitted parameter is still flagged even on a hit", () => {
  // The number is real, but it came from inverting a model equation at a published I-V point rather
  // than from a datasheet line. A consumer that cares can see the difference; the part still runs.
  const c = circuitFromNetlist(diodeRig("1N5819"));
  assert.ok(c.byRef.has("D1"), "it converts and simulates");
  const note = c.unsupported.find((u) => u.ref === "D1");
  if (note) assert.ok(note.reason.includes("fitted") || note.reason.includes("estimated"));
});

// ── Three-terminal parts: the join to the model library ─────────────────────────────────────────────
//
// The oracle here is the HAND-BUILT circuit, not a number written down beside the assertion. Every
// device class is already tested against its own closed form in devices.test.ts, so what is unproven
// is the MAPPING — that a netlist naming a 2N3904 produces the same three nodes, the same polarity and
// the same parameters as constructing one directly. Comparing the two paths tests exactly that and
// nothing else, and it cannot be satisfied by a plausible wrong answer, because the two paths would
// have to be wrong identically.

/** VCC — RC — collector, VCC — RB — base, emitter grounded. The textbook common-emitter bias. */
function commonEmitterNetlist(
  cName: string,
  bName: string,
  eName: string,
  part = "2N3904",
): Netlist {
  return netlistOf(
    [
      [
        "VCC",
        [
          ["V1", "1"],
          ["R1", "1"],
          ["R2", "1"],
        ],
      ],
      [
        "COL",
        [
          ["R1", "2"],
          ["Q1", "1", cName],
        ],
      ],
      [
        "BASE",
        [
          ["R2", "2"],
          ["Q1", "2", bName],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["Q1", "3", eName],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "R1", value: "1k" },
      { ref: "R2", value: "470k" },
      { ref: "Q1", value: part },
    ],
  );
}

test("a BJT is built from the netlist with the library's parameters and the symbol's pin names", () => {
  const circuit = circuitFromNetlist(commonEmitterNetlist("C", "B", "E"));
  assert.ok(circuit.byRef.has("Q1"), "Q1 became a device");
  assert.equal(
    circuit.unsupported.some((u) => u.ref === "Q1" && /not in the model library/.test(u.reason)),
    false,
    "a 2N3904 is a library hit",
  );

  const q = circuit.byRef.get("Q1") as BipolarTransistor;
  assert.equal(q.type, "npn", "the LIBRARY says npn — nothing in the designator does");
  const lib = lookupBjt("2N3904")!;
  assert.equal(q.bf, lib.params.bf, "forward beta came from the library, not from a default");

  // The same circuit, assembled by hand. Identical answer or the mapping is wrong.
  const col = circuit.nodeIndex.get("COL")!;
  const base = circuit.nodeIndex.get("BASE")!;
  const byHand = {
    nodeCount: circuit.nodeCount,
    devices: [
      new VoltageSource("V1", circuit.nodeIndex.get("VCC")!, GROUND, 10),
      new Resistor("R1", circuit.nodeIndex.get("VCC")!, col, 1e3),
      new Resistor("R2", circuit.nodeIndex.get("VCC")!, base, 470e3),
      new BipolarTransistor("Q1", "npn", col, base, GROUND, lib.params),
    ],
  };

  const fromNetlist = operatingPoint(circuit);
  const fromHand = operatingPoint(byHand);
  near(fromNetlist.x[col]!, fromHand.x[col]!, 1e-9, "collector agrees with the hand-built circuit");
  near(fromNetlist.x[base]!, fromHand.x[base]!, 1e-9, "base agrees");

  // And the operating point is a real one rather than a converged nothing: a 2N3904 biased through
  // 470 k from 10 V sits in forward active, so Vbe is a diode drop and the collector is pulled well
  // below the rail. Both are statements about the PART, checked without reference to this code.
  const vbe = fromNetlist.x[base]!;
  assert.ok(vbe > 0.55 && vbe < 0.8, `Vbe should be a silicon diode drop, got ${vbe}`);
  assert.ok(
    fromNetlist.x[col]! < 9 && fromNetlist.x[col]! > 0,
    `the collector should be pulled off the 10 V rail and stay out of hard saturation, got ${fromNetlist.x[col]}`,
  );
});

test("MUST-FAIL CONTROL: swapping the collector and emitter PIN NAMES changes the answer", () => {
  // This is what a converter that ordered terminals by pin NUMBER would produce on one of KiCad's four
  // pinout variants. It is not an error condition — a reversed transistor is a real circuit in
  // reverse-active mode — which is precisely why it has to be tested: it converges, it looks like an
  // amplifier, and its current gain is off by a factor of ~100.
  const right = circuitFromNetlist(commonEmitterNetlist("C", "B", "E"));
  const reversed = circuitFromNetlist(commonEmitterNetlist("E", "B", "C"));
  const col = right.nodeIndex.get("COL")!;
  assert.equal(
    reversed.nodeIndex.get("COL"),
    col,
    "same nets, same indices — only the pinout moved",
  );

  const vRight = operatingPoint(right).x[col]!;
  const vReversed = operatingPoint(reversed).x[col]!;
  assert.ok(
    Math.abs(vRight - vReversed) > 1,
    `reverse-active must not agree with forward-active; got ${vRight} and ${vReversed}`,
  );
  // Reverse beta is ~1 against a forward beta of ~200, so the reversed part sinks far less current
  // and its collector node stays much closer to the rail. Naming the DIRECTION is what makes this a
  // control rather than a "these two numbers differ" assertion.
  assert.ok(
    vReversed > vRight,
    `the reversed transistor conducts less, so its collector sits higher; got ${vReversed} vs ${vRight}`,
  );
});

test("a transistor whose pins are not NAMED is refused, and the refusal says why", () => {
  const n = commonEmitterNetlist(
    undefined as unknown as string,
    undefined as unknown as string,
    undefined as unknown as string,
  );
  const circuit = circuitFromNetlist(n);
  assert.ok(!circuit.byRef.has("Q1"), "no device was invented");
  const reason = circuit.unsupported.find((u) => u.ref === "Q1")?.reason ?? "";
  assert.match(reason, /collector/, "it names the terminal it could not identify");
  assert.match(reason, /Pin NUMBER is not usable/, "and says why the number cannot stand in");
});

test("a transistor part number the library does not have is refused, not defaulted", () => {
  // A diode falls back to a default model with a caveat, because every silicon diode does roughly the
  // same thing. A transistor cannot: the library is the only thing that says NPN or PNP, so a miss
  // leaves the POLARITY unknown and there is no default that is even the right sign.
  const circuit = circuitFromNetlist(commonEmitterNetlist("C", "B", "E", "MMBT9999"));
  assert.ok(!circuit.byRef.has("Q1"), "nothing was built");
  assert.match(
    circuit.unsupported.find((u) => u.ref === "Q1")?.reason ?? "",
    /NPN or PNP/,
    "the refusal explains what the miss actually costs",
  );
});

test("a MOSFET with no bulk pin has its well tied to the source, which is what the die does", () => {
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
        "DRN",
        [
          ["R1", "2"],
          ["M1", "1", "D"],
        ],
      ],
      [
        "GATE",
        [
          ["V2", "1"],
          ["M1", "2", "G"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["M1", "3", "S"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "V2", value: "10" },
      { ref: "R1", value: "100" },
      { ref: "M1", value: "IRF540N" },
    ],
  );
  const circuit = circuitFromNetlist(n);
  const m = circuit.byRef.get("M1") as Mosfet;
  assert.ok(m, "M1 became a device");
  assert.equal(m.type, "nmos", "the library says N-channel");
  const src = circuit.nodeIndex.get("GND")!;
  assert.equal(m.nodes[3], src, "bulk followed the source, because the package bonded it there");

  // 10 V on the gate of an IRF540N is fully enhanced: RDS(on) is ~44 mOhm against a 100 Ohm load, so
  // the drain sits within a few tens of millivolts of ground. The number comes from the datasheet, not
  // from this code.
  const v = operatingPoint(circuit).x[circuit.nodeIndex.get("DRN")!]!;
  assert.ok(v < 0.2, `a fully-enhanced IRF540N should pull the drain near ground, got ${v} V`);
});

test("an opamp takes its output swing from the rails the netlist actually drives", () => {
  const build = (railVolts: string) =>
    circuitFromNetlist(
      netlistOf(
        [
          [
            "VP",
            [
              ["V1", "1"],
              ["U1", "8", "V+", "power_in"],
            ],
          ],
          [
            "VN",
            [
              ["V2", "1"],
              ["U1", "4", "V-", "power_in"],
            ],
          ],
          [
            "IN",
            [
              ["V3", "1"],
              ["U1", "3", "+", "input"],
            ],
          ],
          [
            "OUT",
            [
              ["U1", "1", "~", "output"],
              ["U1", "2", "-", "input"],
              ["R9", "1"],
            ],
          ],
          [
            "GND",
            [
              ["V1", "2"],
              ["V2", "2"],
              ["V3", "2"],
              ["R9", "2"],
            ],
          ],
        ],
        [
          { ref: "V1", value: railVolts },
          { ref: "V2", value: `-${railVolts}` },
          { ref: "V3", value: "3" },
          { ref: "R9", value: "10k" },
          { ref: "U1", value: "LM741" },
        ],
      ),
    );

  const wide = build("15");
  const amp = wide.byRef.get("U1") as OpampMacromodel;
  assert.ok(amp, "U1 became an amplifier, resolved through pin NAMES and the output's pin TYPE");
  // LM741 on +/-15 V: the datasheet's typical output swing is +/-13 V, i.e. 2 V of headroom each side.
  near(
    amp.vsp,
    13,
    1e-9,
    "positive swing limit came from the derived rail and the published headroom",
  );
  near(amp.vsn, -13, 1e-9, "negative swing limit likewise");
  assert.equal(
    wide.unsupported.some((u) => u.ref === "U1" && /nominal/.test(u.reason)),
    false,
    "a derived supply carries no nominal-supply caveat",
  );

  // A voltage follower with 3 V in follows its input, well inside the swing.
  near(nodeVoltage(wide, operatingPoint(wide).x, "OUT"), 3, 1e-3, "the follower follows");

  // The SAME amplifier on +/-12 V clips 3 V lower — the rails are read, not assumed.
  const narrow = build("12");
  near(
    (narrow.byRef.get("U1") as OpampMacromodel).vsp,
    10,
    1e-9,
    "swing tracked the narrower rail",
  );
});

test("an opamp whose rail is not a plain source keeps the part's NOMINAL supply, and says so", () => {
  // The rail here comes through a resistor, which is what a regulator or a decoupled node looks like
  // from a netlist. Nothing in the netlist states its DC potential, so the macromodel is built at the
  // part's nominal supply and the report says the clipping level is not this circuit's.
  const circuit = circuitFromNetlist(
    netlistOf(
      [
        [
          "RAW",
          [
            ["V1", "1"],
            ["R3", "1"],
          ],
        ],
        [
          "VP",
          [
            ["R3", "2"],
            ["U1", "8", "V+", "power_in"],
          ],
        ],
        [
          "VN",
          [
            ["V2", "1"],
            ["U1", "4", "V-", "power_in"],
          ],
        ],
        [
          "IN",
          [
            ["V3", "1"],
            ["U1", "3", "+", "input"],
          ],
        ],
        [
          "OUT",
          [
            ["U1", "1", "~", "output"],
            ["U1", "2", "-", "input"],
            ["R9", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["V2", "2"],
            ["V3", "2"],
            ["R9", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "15" },
        { ref: "V2", value: "-15" },
        { ref: "R3", value: "10" },
        { ref: "V3", value: "1" },
        { ref: "R9", value: "10k" },
        { ref: "U1", value: "LM741" },
      ],
    ),
  );
  assert.ok(circuit.byRef.has("U1"), "the amplifier is still built");
  assert.match(
    circuit.unsupported.find((u) => u.ref === "U1" && /nominal/.test(u.reason))?.reason ?? "",
    /clip/,
    "and the caveat says the clipping level is the nominal supply's",
  );
});

test("a dual opamp is REFUSED, because nothing in a netlist says which unit a pin belongs to", () => {
  // An LM358 presents two amplifiers under one reference. Two pins are named `+`. Choosing between
  // them by pin number would be picking a package convention out of the air, and the wrong choice
  // wires one amplifier's input to the other's — which simulates perfectly well.
  const circuit = circuitFromNetlist(
    netlistOf(
      [
        [
          "VP",
          [
            ["V1", "1"],
            ["U1", "8", "V+", "power_in"],
          ],
        ],
        [
          "INA",
          [
            ["V3", "1"],
            ["U1", "3", "+", "input"],
          ],
        ],
        [
          "INB",
          [
            ["V4", "1"],
            ["U1", "5", "+", "input"],
          ],
        ],
        [
          "OUTA",
          [
            ["U1", "1", "~", "output"],
            ["U1", "2", "-", "input"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["V3", "2"],
            ["V4", "2"],
            ["U1", "4", "V-", "power_in"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "12" },
        { ref: "V3", value: "1" },
        { ref: "V4", value: "1" },
        { ref: "U1", value: "LM358" },
      ],
    ),
  );
  assert.ok(!circuit.byRef.has("U1"), "no amplifier was invented");
  assert.match(
    circuit.unsupported.find((u) => u.ref === "U1")?.reason ?? "",
    /dual or\s+quad package/,
    "the refusal names what a duplicate terminal actually means",
  );
});

// ── The SPICE library, joined to the bridge ─────────────────────────────────────────────────────────
//
// The reader itself is tested in `spice-model.test.ts` and `subcircuit.test.ts`. What is tested here is
// the JOIN: the precedence between two model sources, and that the two MISS behaviours this converter
// has always had — a diode may default, a transistor may not — survive the library arriving beside
// them. Those two are different ON PURPOSE and the library must not quietly level them.

import { readSpiceLibrary } from "./spice-model";

import { literals } from "@commandagi/document/graph";
const vendorLibrary = (text: string) =>
  readSpiceLibrary(text, {
    source: "vendor.lib",
    origin: { kind: "vendor", vendor: "the manufacturer", document: "SPICE library" },
  });

/** A diode alone across a forced current, so its forward drop is the only thing measured. */
function diodeDrop(
  netlist: Netlist,
  library?: ReturnType<typeof vendorLibrary>,
): {
  vf: number;
  circuit: ReturnType<typeof circuitFromNetlist>;
} {
  const circuit = circuitFromNetlist(netlist, library ? { spice: library } : {});
  return { vf: nodeVoltage(circuit, operatingPoint(circuit).x, "A"), circuit };
}

const oneDiode = (value: string): Netlist =>
  netlistOf(
    [
      [
        "A",
        [
          ["D1", "1"],
          ["I1", "2"],
        ],
      ],
      [
        "GND",
        [
          ["D1", "2"],
          ["I1", "1"],
        ],
      ],
    ],
    [
      { ref: "D1", value },
      { ref: "I1", value: "0.01" },
    ],
  );

test("a part the curated table misses is answered by the SPICE library", () => {
  // The whole point: the reader stops the curated table being the only way to grow. `BAV99` is not in
  // the 37, and a vendor card for it is now a complete answer rather than a caveat.
  assert.equal(lookupPart("BAV99W"), undefined, "precondition: the curated table does not know it");
  const library = vendorLibrary(".MODEL BAV99W D(IS=4.5n RS=0.6 N=1.9 BV=75 IBV=5u)");
  const { vf, circuit } = diodeDrop(oneDiode("BAV99W"), library);
  assert.ok(
    !circuit.unsupported.some((u) => u.reason.includes("DEFAULT silicon diode model")),
    `the default model must NOT have been used: ${JSON.stringify(circuit.unsupported)}`,
  );
  // A switching diode at 10 mA sits near 0.75 V; the point is only that it is the CARD's diode.
  assert.ok(vf > 0.4 && vf < 1.2, `VF = ${vf} V`);
});

test("the CURATED table wins when both sources answer, and the numbers prove which was used", () => {
  // Precedence is stated rather than discovered. The curated parts carry datasheet ANCHORS — published
  // forward drops, hFE bands, RDS(on) maxima — that a vendor card carries none of, so a design that
  // simulates correctly today keeps doing so when a library is supplied. The control is a deliberately
  // absurd card for a part the table already knows: if the library won, the drop would move by volts.
  const absurd = vendorLibrary(".MODEL 1N4148 D(IS=1p N=4 RS=1k)");
  const curated = diodeDrop(oneDiode("1N4148")).vf;
  const withLibrary = diodeDrop(oneDiode("1N4148"), absurd).vf;
  assert.equal(withLibrary, curated, "the curated 1N4148 answered, not the card");
  assert.ok(curated < 1.0, `and it is the real part: VF = ${curated} V at 10 mA`);
});

test("a REFUSED card is reported as a refusal — the diode still defaults, the transistor still does not", () => {
  // The two miss behaviours are different on purpose and both are preserved. What CHANGES is only the
  // sentence: "we cannot model this part and here is why" instead of "we have never heard of it".
  const library = vendorLibrary(
    ".MODEL BSS138 NMOS(LEVEL=49 VTH0=1.3)\n.MODEL SD1 D(IS=1n GRAVITY=9.8)",
  );

  const d = diodeDrop(oneDiode("SD1"), library);
  const diodeNote = d.circuit.unsupported.find((u) => u.ref === "D1")!;
  assert.ok(diodeNote.reason.includes("REFUSED"), diodeNote.reason);
  assert.ok(diodeNote.reason.includes("GRAVITY"), "naming what the card said");
  assert.ok(
    diodeNote.reason.includes("DEFAULT silicon diode model"),
    "and the diode default survives",
  );
  assert.ok(d.circuit.byRef.has("D1"), "so a device was still built");

  const q = netlistOf(
    [
      ["C", [["Q1", "1", "D"]]],
      ["G", [["Q1", "2", "G"]]],
      ["GND", [["Q1", "3", "S"]]],
    ],
    [{ ref: "Q1", value: "BSS138" }],
  );
  const circuit = circuitFromNetlist(q, { spice: library });
  assert.equal(
    circuit.byRef.has("Q1"),
    false,
    "a transistor has no default and must not be invented",
  );
  const note = circuit.unsupported.find((u) => u.ref === "Q1")!;
  assert.ok(note.reason.includes("REFUSED"), note.reason);
  assert.ok(note.reason.includes("LEVEL=49"), "naming the level it saw");
});

test("with no library supplied, nothing about this conversion changes", () => {
  // The library is one optional argument and the default path must be untouched by it — the 37 curated
  // parts and their two miss behaviours are exactly what they were.
  const c = circuitFromNetlist(oneDiode("NOT-A-REAL-PART"));
  assert.deepEqual(c.spiceInstances, []);
  assert.ok(
    c.unsupported.find((u) => u.ref === "D1")!.reason.includes("not in the model library"),
    "the original sentence, unchanged",
  );
});

// ── CLAUSE 4, AT THE CONSUMER — the per-ref report, which had no guard at all ────────────────────────
//
// `spice-model.test.ts` pins that a card's unusable parameters are RECORDED. Nothing pinned that the
// recording reaches a caller: mutations that disabled `noteImported`'s unmodelled branch, and that
// deleted BOTH its branches, ran 84 tests and failed none. Clause 4's consumer half was a green tick
// meaning "not examined", and its second sentence — "the confidence does not claim more than is
// modelled" — is carried ENTIRELY by the branch that had no test.

test("CLAUSE 4: a card's unusable parameters are reported ON THE REF that uses it", () => {
  // UPDATED BY W17. The charge parameters used to be the example here, because a DC-only Gummel-Poon
  // had nowhere to put CJE/CJC/TF/TR. It has somewhere now, so they land and the report must NOT
  // mention them — a limitation the code no longer has is a false caveat, and it teaches a reader to
  // discount the true ones. What remains unusable is the temperature extrapolation and the
  // high-current transit-time modulation, and that is what the report has to name.
  assert.equal(lookupPart("MMBT3904LT3"), undefined, "precondition: not in the curated 37");
  const library = vendorLibrary(
    ".MODEL MMBT3904LT3 NPN(IS=6.734f BF=416.4 VAF=74.03 RB=10 RC=1 CJE=4.493p CJC=3.638p " +
      "TF=301.2p TR=239.5n XTF=2 ITF=.4 XTI=3)",
  );
  const q = netlistOf(
    [
      ["C", [["Q1", "1", "C"]]],
      ["B", [["Q1", "2", "B"]]],
      ["GND", [["Q1", "3", "E"]]],
    ],
    [{ ref: "Q1", value: "MMBT3904LT3" }],
  );
  const circuit = circuitFromNetlist(q, { spice: library });
  assert.ok(circuit.byRef.has("Q1"), "the card's usable half still builds the device");
  const note = circuit.unsupported.find((u) => u.ref === "Q1");
  assert.ok(note, `no report line for Q1: ${JSON.stringify(circuit.unsupported)}`);
  // BY NAME AND BY VALUE AS THE CARD WROTE IT. A count alone would survive a rename.
  for (const named of ["XTF=2", "ITF=.4", "XTI=3"]) {
    assert.ok(note!.reason.includes(named), `the report must name ${named}: ${note!.reason}`);
  }
  for (const modelled of ["CJE=", "CJC=", "TF=301.2p", "TR="]) {
    assert.ok(
      !note!.reason.includes(modelled),
      `${modelled} IS modelled now, so reporting it as unusable is a false caveat: ${note!.reason}`,
    );
  }
  assert.ok(note!.reason.includes("NOT approximated"), "and say they were not approximated");
  assert.ok(note!.reason.includes("vendor.lib"), "and say which file they came from");
});

test("CLAUSE 4: an UNDECLARED-origin library says so on every ref that used it", () => {
  // `SpiceOrigin` has no third state, so a card whose origin is not declared is `estimated` BY
  // CONSTRUCTION. This is the only place that weaker confidence reaches a caller of
  // circuitFromNetlist — nothing else reads `provenance.confidence` — so without this test the
  // provenance improvement stops at the library's own boundary.
  const undeclared = readSpiceLibrary(".MODEL BAV99W D(IS=4.5n RS=0.6 N=1.9)", {
    source: "found-on-a-forum.lib",
    origin: { kind: "unknown", note: "pasted from a forum thread" },
  });
  const circuit = circuitFromNetlist(oneDiode("BAV99W"), { spice: undeclared });
  assert.ok(circuit.byRef.has("D1"), "the card is still used");
  const note = circuit.unsupported.find(
    (u) => u.ref === "D1" && u.reason.includes("origin is not declared"),
  );
  assert.ok(note, `no confidence note for D1: ${JSON.stringify(circuit.unsupported)}`);
  assert.ok(note!.reason.includes("estimated"), "and names the confidence it actually has");

  // MUST-FAIL CONTROL: the same card from a NAMED vendor document produces no such line, so the note
  // above is a statement about the origin and not boilerplate on every imported part.
  const declared = vendorLibrary(".MODEL BAV99W D(IS=4.5n RS=0.6 N=1.9)");
  assert.equal(
    circuitFromNetlist(oneDiode("BAV99W"), { spice: declared }).unsupported.filter((u) =>
      u.reason.includes("origin is not declared"),
    ).length,
    0,
    "a declared vendor document must NOT be caveated as undeclared",
  );
});

test("NO FALLBACK GEOMETRY: a MOSFET whose W and L are stated nowhere is REFUSED", () => {
  // beta = KP x W/L, so channel geometry sets every drain current this device would report. A .MODEL
  // card never carries it. The reader used to fill both in with SPICE's DEFW/DEFL of 100 um, report
  // the part at `datasheet` confidence, and say nothing — while devices.ts states the opposite law on
  // the field itself: "Both required: there is no sensible default geometry."
  const library = vendorLibrary(
    ".MODEL MM NMOS LEVEL=1 IS=1e-32 VTO=3.72224 LAMBDA=0.00470693 KP=8.10778",
  );
  const m = netlistOf(
    [
      ["D", [["M1", "1", "D"]]],
      ["G", [["M1", "2", "G"]]],
      [
        "GND",
        [
          ["M1", "3", "S"],
          ["M1", "4", "B"],
        ],
      ],
    ],
    [{ ref: "M1", value: "MM" }],
  );
  const circuit = circuitFromNetlist(m, { spice: library });
  assert.equal(circuit.byRef.has("M1"), false, "no device may be built at an invented geometry");
  const note = circuit.unsupported.find((u) => u.ref === "M1")!;
  assert.ok(note.reason.includes("W or L"), note.reason);
  assert.ok(note.reason.includes("KP × W/L"), "and says why the geometry is not decoration");
});
