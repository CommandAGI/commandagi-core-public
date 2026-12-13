// `.SUBCKT` — real vendor subcircuits, expanded, and the one defect this must never reproduce.
//
// ── THE MUST-NOT-HAPPEN ─────────────────────────────────────────────────────────────────────────────
//
// TWO INSTANCES SHARING AN INTERNAL NODE ARE SHORTED TOGETHER. That is the dual-opamp defect arriving
// by a second road: `connectivity.ts` placed every unit's pins at every instance and both amplifiers
// came out wired output-to-output, and the netlist, the SPICE deck, the ratsnest, the board extraction
// and both renderers inherited it without refusing anything, for eleven days.
//
// So the control here is ELECTRICAL, not structural: two instances of a divider driven at 10 V and 2 V
// read 5 V and 1 V when their midpoints are separate and 3 V and 3 V when they are one node. Three
// volts is a perfectly good answer to a different circuit, which is exactly why a structural assertion
// alone would not be enough — a reader could rename nodes and still bind them wrongly.
//
// ── THE ANCHORS ─────────────────────────────────────────────────────────────────────────────────────
//
//   * the LM358 Boyle macromodel as its manufacturer publishes it, POLY sources and all;
//   * International Rectifier's published IRF540 subcircuit, measured against the IRF540 data sheet's
//     RDS(on) MAXIMUM of 0.077 ohm at VGS = 10 V, ID = 17 A — a published limit, not this code's output;
//   * closed-form divider voltages, which are arithmetic on paper.
//
// DETERMINISTIC: no Math.random, no timing.

import test from "node:test";
import assert from "node:assert/strict";
import { readSpiceLibrary, type SpiceOrigin } from "./spice-model";
import { flattenSubcircuits } from "./subcircuit";
import { circuitFromNetlist, nodeVoltage } from "./netlist-circuit";
import { lookupPart } from "./model-library";
import { operatingPoint } from "./analysis";
import type { Netlist } from "../model/types";
import { reopenEda } from "../../model/reopen.test-util";

const VENDOR: SpiceOrigin = {
  kind: "vendor",
  vendor: "the manufacturer",
  document: "SPICE library",
};
const lib = (text: string) => readSpiceLibrary(text, { source: "vendor.lib", origin: VENDOR });

/** Build a netlist from `[net, [ref, pin, pinName?]...]` groups — the same shape the bridge's tests use. */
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

/** Which instance an expanded ref belongs to: `R2@U1` → `U1`, a top-level ref → `""`. */
/**
 * The net an expanded element's pin sits on, DISCOVERED from the netlist rather than spelled.
 *
 * This matters for the shared-node controls below. Reading a midpoint by writing `"X1/mid"` would make
 * those tests fail on a renaming change with "no net named X1/mid" — a naming complaint, when what
 * they are there to catch is two dividers wired into one. Asking the netlist which net the pin is on
 * keeps the failure electrical: the same node comes back twice and it reads the wrong voltage.
 */
function netAt(netlist: Netlist, ref: string, pin: string): string {
  const found = netlist.nets.find((net) => net.nodes.some((n) => n.ref === ref && n.pin === pin));
  assert.ok(found, `no net carries ${ref} pin ${pin}`);
  return found!.name;
}

const near = (a: number, b: number, tol: number, what: string): void =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

const instanceOf = (ref: string): string => {
  const at = ref.indexOf("@");
  return at < 0 ? "" : ref.slice(at + 1);
};

// ── The vendor cards ────────────────────────────────────────────────────────────────────────────────

/**
 * The LM358's Boyle macromodel, in the form its manufacturer publishes it: the connection comment
 * block, the element names, the node numbering, the internal `.MODEL` cards and — the part that
 * matters — the two POLY sources. Every vendor opamp subcircuit is a Boyle model, so a reader that
 * cannot take this shape cannot take any published opamp at all.
 *
 * Both POLYs are DEGREE ONE (a constant and one coefficient per input), which is a sum of linear
 * sources and nothing this kernel cannot build.
 *
 * WHAT THE TESTS BELOW CERTIFY, precisely: that this SHAPE expands, that two instances of it are two
 * circuits, and that each behaves as an amplifier in feedback to within the LM358's own published
 * input offset voltage. They do NOT certify every coefficient against TI's document — that would be a
 * claim about a transcription rather than about this reader, and the reader is what is under test.
 */
const LM358 = `
* LM358 OPERATIONAL AMPLIFIER "MACROMODEL" SUBCIRCUIT
* CONNECTIONS:      NON-INVERTING INPUT
*                    | INVERTING INPUT
*                    |  |  POSITIVE POWER SUPPLY
*                    |  |  |  NEGATIVE POWER SUPPLY
*                    |  |  |  |  OUTPUT
*                    |  |  |  |  |
.SUBCKT LM358        1  2  3  4  5
  C1   11 12 2.887E-12
  C2    6  7 30.00E-12
  DC    5 53 DX
  DE   54  5 DX
  DLP  90 91 DX
  DLN  92 90 DX
  DP    4  3 DX
  EGND 99  0 POLY(2) (3,0) (4,0) 0 .5 .5
  FB    7 99 POLY(5) VB VC VE VLP VLN 0 15.91E6 -20E6 20E6 20E6 -20E6
  GA    6  0 11 12 188.5E-6
  GCM   0  6 10 99 59.61E-9
  IEE   3 10 DC 15.09E-6
  HLIM 90  0 VLIM 1K
  Q1   11  2 13 QX
  Q2   12  1 14 QX
  R2    6  9 100.0E3
  RC1   4 11 5.305E3
  RC2   4 12 5.305E3
  RE1  13 10 1.845E3
  RE2  14 10 1.845E3
  REE  10 99 13.25E6
  RO1   8  5 50
  RO2   7 99 100
  RP    3  4 9.088E3
  VB    9  0 DC 0
  VC    3 53 DC 1.500
  VE   54  4 DC .65
  VLIM  7  8 DC 0
  VLP  91  0 DC 40
  VLN   0 92 DC 40
.MODEL DX D(IS=800.0E-18)
.MODEL QX PNP(IS=800.0E-18 BF=250)
.ENDS
`;

/**
 * International Rectifier's IRF540 subcircuit — the DC half of it.
 *
 * A power MOSFET does not ship as a `.MODEL`; it ships as a MODULE, because the part's on-resistance
 * is the channel plus the package and its body diode is a separate device. That is the whole reason
 * `.SUBCKT` is the half of this reader that buys anything.
 *
 * The vendor's full card carries a dv/dt network of capacitors and current-controlled sources on top
 * of this, which contributes nothing at DC; it is left out here so the measurement is unambiguous
 * about what it is measuring. Every element that carries the drain current is present.
 */
const IRF540 = `
.SUBCKT IRF540 1 2 3
* TERMINALS: D G S
M1 9 7 8 8 MM L=100u W=100u
.MODEL MM NMOS LEVEL=1 IS=1e-32
+VTO=3.72224 LAMBDA=0.00470693 KP=8.10778
+CGSO=1.53245e-05 CGDO=1e-11
RS 8 3 0.00909091
D1 3 1 MD
.MODEL MD D IS=1e-32 RS=0.0219217 N=1 BV=100
+IBV=0.00025 EG=1 XTI=1 TT=1e-07
+CJO=1.55779e-09 VJ=1.72778 M=0.9 FC=0.5
RDS 3 1 1e+07
RD 9 1 0.0175
RG 2 7 5.86
.ENDS
`;

/** A divider, so the shared-node control is a closed form rather than a macromodel's opinion. */
const DIVIDER = `
.SUBCKT DIV 1 2
R1 1 mid 1k
R2 mid 2 1k
.ENDS
`;

// ── Clause 2: a real vendor opamp expands TWICE and the halves do not touch ──────────────────────────

test("the LM358 macromodel expands with nothing refused", () => {
  const library = lib(LM358);
  assert.equal(library.problems.length, 0, `problems: ${JSON.stringify(library.problems)}`);
  const definition = library.subcircuits.get("LM358")!;
  assert.deepEqual([...definition.formals], ["1", "2", "3", "4", "5"]);
  assert.equal(
    definition.models.size,
    2,
    "DX and QX are scoped to the subcircuit, as SPICE scopes them",
  );

  const n = netlistOf(
    [
      ["IN", [["U1", "1"]]],
      [
        "FB",
        [
          ["U1", "2"],
          ["U1", "5"],
        ],
      ],
      ["VCC", [["U1", "3"]]],
      ["VEE", [["U1", "4"]]],
      ["GND", []],
    ],
    [{ ref: "U1", value: "LM358" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, [], "a real vendor macromodel must expand, not be refused");
  assert.equal(flat.instances.length, 1);
  assert.ok(flat.instances[0]!.components >= 30, "the whole body arrived");
  assert.equal(
    flat.netlist.components.some((c) => c.ref === "U1"),
    false,
    "and U1 itself is gone",
  );
});

test("CLAUSE 2 — two LM358 instances share their EXTERNAL nets and NO internal node", () => {
  // Two amplifiers under one part number is a `.SUBCKT` instantiated twice, which is what the format
  // has always said it is. The must-not-happen is the two halves shorting.
  const library = lib(LM358);
  const n = netlistOf(
    [
      ["INA", [["U1", "1"]]],
      [
        "OUTA",
        [
          ["U1", "2"],
          ["U1", "5"],
        ],
      ],
      ["INB", [["U2", "1"]]],
      [
        "OUTB",
        [
          ["U2", "2"],
          ["U2", "5"],
        ],
      ],
      [
        "VCC",
        [
          ["U1", "3"],
          ["U2", "3"],
        ],
      ],
      [
        "VEE",
        [
          ["U1", "4"],
          ["U2", "4"],
        ],
      ],
      ["GND", []],
    ],
    [
      { ref: "U1", value: "LM358" },
      { ref: "U2", value: "LM358" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, []);

  const a = flat.netlist.nets.filter((net) => net.name.startsWith("U1/")).map((net) => net.name);
  const b = flat.netlist.nets.filter((net) => net.name.startsWith("U2/")).map((net) => net.name);
  assert.ok(a.length >= 10, `U1 must have its own internal nodes; got ${a.length}`);
  assert.equal(a.length, b.length, "and the two instances have the same number of them");
  for (const name of a) assert.ok(!b.includes(name), `${name} is shared between the two instances`);

  // The direct statement of the must-not-happen: no net carries devices from BOTH instances unless it
  // is one of the five terminals the design actually joined.
  const external = new Set(["VCC", "VEE", "GND"]);
  for (const net of flat.netlist.nets) {
    const owners = new Set(net.nodes.map((node) => instanceOf(node.ref)).filter((o) => o !== ""));
    if (owners.size <= 1) continue;
    assert.ok(
      external.has(net.name),
      `net "${net.name}" joins ${[...owners].join(" and ")} — the two halves are shorted through it`,
    );
  }

  // And every expanded reference is unique, so no device is silently replaced by another.
  const refs = flat.netlist.components.map((c) => c.ref);
  assert.equal(new Set(refs).size, refs.length, "an expanded reference is claimed twice");
});

test("CLAUSE 2, THE REAL PART — two LM358 halves each buffer their OWN input", () => {
  // The whole dual-opamp item, deleted as an item. Two amplifiers under one part number are one
  // `.SUBCKT` instantiated twice, and each half here follows its own input to within the LM358's own
  // published input offset voltage (VIO = 7 mV max at 25 °C, TI LM358 data sheet) while the other half
  // sits 3 V away. Shorted internal nodes cannot produce that: two outputs wired together cannot
  // simultaneously be at +2 V and at -1 V.
  const library = lib(LM358);
  const n = netlistOf(
    [
      [
        "INA",
        [
          ["V1", "1"],
          ["U1", "1"],
        ],
      ],
      [
        "OUTA",
        [
          ["U1", "2"],
          ["U1", "5"],
        ],
      ],
      [
        "INB",
        [
          ["V2", "1"],
          ["U2", "1"],
        ],
      ],
      [
        "OUTB",
        [
          ["U2", "2"],
          ["U2", "5"],
        ],
      ],
      [
        "VCC",
        [
          ["V3", "1"],
          ["U1", "3"],
          ["U2", "3"],
        ],
      ],
      [
        "VEE",
        [
          ["V4", "1"],
          ["U1", "4"],
          ["U2", "4"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["V3", "2"],
          ["V4", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "2" },
      { ref: "V2", value: "-1" },
      { ref: "V3", value: "15" },
      { ref: "V4", value: "-15" },
      { ref: "U1", value: "LM358" },
      { ref: "U2", value: "LM358" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  const failures = circuit.unsupported.filter(
    (u) =>
      !u.reason.includes("names BOTH the curated part") &&
      /could not|refus|not in the model library/i.test(u.reason),
  );
  assert.deepEqual(failures, [], "every element of both instances had to build");
  assert.equal(circuit.spiceInstances.length, 2);
  // The curated table ALSO answers for LM358, and TI's own subcircuit was used instead — see the
  // precedence test below. The substitution is reported on both refs; it is not a failure, and this
  // is where the two are told apart.
  assert.equal(
    circuit.unsupported.filter((u) => u.reason.includes("names BOTH the curated part")).length,
    2,
    "the substitution is stated on every ref it happened to",
  );
  const x = operatingPoint(circuit).x;
  near(nodeVoltage(circuit, x, "OUTA"), 2, 7e-3, "the first half buffers +2 V");
  near(nodeVoltage(circuit, x, "OUTB"), -1, 7e-3, "the second half buffers -1 V");
});

test("CLAUSE 2, ELECTRICALLY — two instances driven differently read differently", () => {
  // The structural check above can be satisfied by a reader that renames nodes and still binds them
  // wrongly. This one cannot: with separate midpoints the answers are 5 V and 1 V; with ONE shared
  // midpoint the two dividers parallel and both read 3 V, which is a perfectly good answer to a
  // circuit nobody drew.
  const library = lib(DIVIDER);
  const n = netlistOf(
    [
      [
        "INA",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "INB",
        [
          ["V2", "1"],
          ["X2", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
          ["X1", "2"],
          ["X2", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "V2", value: "2" },
      { ref: "X1", value: "DIV" },
      { ref: "X2", value: "DIV" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.deepEqual(circuit.unsupported, []);
  const flat = flattenSubcircuits(n, library);
  // R1's second pin IS the midpoint. Found from the netlist, not spelled — see `netAt`.
  const midA = netAt(flat.netlist, "R1@X1", "2");
  const midB = netAt(flat.netlist, "R1@X2", "2");
  const x = operatingPoint(circuit).x;
  // The VOLTAGES come first on purpose: they are what says this is a different circuit. One shared
  // midpoint parallels the two dividers and both read 3 V — a perfectly good answer nobody asked for.
  // The tolerance is the solver's, not the claim's; the gap being caught is 2 V wide.
  near(nodeVoltage(circuit, x, midA), 5, 1e-6, "X1's midpoint halves 10 V");
  near(nodeVoltage(circuit, x, midB), 1, 1e-6, "X2's midpoint halves 2 V");
  assert.notEqual(
    midA,
    midB,
    "the two instances' midpoints are ONE node: the dividers are shorted",
  );
});

// ── Node scoping: `0` is global and NOTHING else is ──────────────────────────────────────────────────

test("node 0 inside a subcircuit is the design's ground, and only node 0 is", () => {
  const library = lib(`
.SUBCKT SHUNT 1
R1 1 0 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      ["GND", [["V1", "2"]]],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "X1", value: "SHUNT" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  const r1 = flat.netlist.nets.find((net) => net.name === "GND")!;
  assert.ok(
    r1.nodes.some((node) => node.ref === "R1@X1"),
    "the subcircuit's node 0 bound to the design's ground net",
  );
  assert.equal(
    flat.netlist.nets.some((net) => net.name === "X1/0"),
    false,
    "node 0 must never be renamed per instance",
  );
});

test("an internal node named GND does NOT become the reference — ground.ts matches by PREFIX", () => {
  // `isGroundNet` answers true for anything starting with `gnd`, which is right for a schematic
  // (GNDA, GNDPWR) and would be catastrophic here. It is the whole reason internal nodes are renamed
  // `<path>/<node>` and never `<node>@<path>`.
  const library = lib(`
.SUBCKT LOCAL 1 2
R1 1 GND 1k
R2 GND 2 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["X1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "X1", value: "LOCAL" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  const flat = flattenSubcircuits(n, library);
  const internal = netAt(flat.netlist, "R1@X1", "2");
  assert.notEqual(internal, "GND", "the subcircuit's own GND became the design's ground net");
  const x = operatingPoint(circuit).x;
  // If it had been read as the reference the divider would read 0 V there; it is an ordinary internal
  // node and reads half the supply.
  near(
    nodeVoltage(circuit, x, internal),
    5,
    1e-6,
    "an internal node called GND is an ordinary node",
  );
  assert.equal(nodeVoltage(circuit, x, "GND"), 0, "and the DESIGN's ground is still the reference");
});

// ── The formal-to-actual mapping ────────────────────────────────────────────────────────────────────

test("positional formals need pins numbered 1..N, and anything else is refused with what it saw", () => {
  const library = lib(DIVIDER);
  // A KiCad symbol numbers its pins by PACKAGE position; here they are 3 and 7, which line up with
  // nothing. Joining them by sort order would be the guess part-pins.ts already refuses.
  const n = netlistOf(
    [
      ["VIN", [["X1", "3"]]],
      ["GND", [["X1", "7"]]],
    ],
    [{ ref: "X1", value: "DIV" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  const reason = flat.refusals[0]!.reason;
  assert.ok(reason.includes("POSITION"), reason);
  assert.ok(reason.includes("3:"), "and it quotes the pins it actually saw");
  assert.equal(flat.netlist, n, "an instance that cannot be expanded is left exactly as it was");
});

test("a pin count that does not match the terminal count is refused, not truncated", () => {
  const library = lib(LM358);
  // A KiCad LM358 symbol carries eight pins for two amplifiers; the card declares five terminals for
  // one. Mapping the first five would connect an amplifier to the wrong half of the package.
  const n = netlistOf(
    [
      [
        "A",
        [
          ["U1", "1"],
          ["U1", "2"],
          ["U1", "3"],
          ["U1", "4"],
        ],
      ],
      [
        "B",
        [
          ["U1", "5"],
          ["U1", "6"],
          ["U1", "7"],
          ["U1", "8"],
        ],
      ],
    ],
    [{ ref: "U1", value: "LM358" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  assert.ok(flat.refusals[0]!.reason.includes("8 connected pins"));
  assert.ok(flat.refusals[0]!.reason.includes("5 terminals"));
});

test("a card that NAMES its terminals is matched by name, which is what part-pins.ts already does", () => {
  const library = lib(`
.SUBCKT SHUNTPAIR IN OUT
R1 IN OUT 1k
R2 OUT 0 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "7", "IN"],
        ],
      ],
      ["MID", [["X1", "2", "OUT"]]],
      ["GND", [["V1", "2"]]],
    ],
    [
      { ref: "V1", value: "6" },
      { ref: "X1", value: "SHUNTPAIR" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.deepEqual(circuit.unsupported, []);
  const x = operatingPoint(circuit).x;
  // Pin 7 is IN and pin 2 is OUT, so the numbers say nothing and the names say everything.
  near(nodeVoltage(circuit, x, "MID"), 3, 1e-6, "pin 7 is IN and pin 2 is OUT");
});

test("formals that mix numbers and names leave no rule that answers, so they are refused", () => {
  const library = lib(`
.SUBCKT MIXED 1 OUT
R1 1 OUT 1k
.ENDS
`);
  const n = netlistOf(
    [
      ["A", [["X1", "1"]]],
      ["B", [["X1", "2", "OUT"]]],
    ],
    [{ ref: "X1", value: "MIXED" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  assert.ok(flat.refusals[0]!.reason.includes("mixes positional and named"));
});

// ── Clause 1 + 2 together: a vendor MOSFET MODULE against its data sheet ─────────────────────────────

test("the IRF540 subcircuit holds the data sheet's RDS(on) MAXIMUM at 17 A, VGS = 10 V", () => {
  // International Rectifier IRF540: RDS(on) = 0.077 ohm MAXIMUM at ID = 17 A, VGS = 10 V. The number
  // is a published limit and the model must land under it — and not absurdly under it, because a
  // channel resistance with the package resistance dropped would.
  const library = lib(IRF540);
  const n = netlistOf(
    [
      [
        "D",
        [
          ["X1", "1"],
          ["I1", "2"],
        ],
      ],
      [
        "G",
        [
          ["X1", "2"],
          ["V1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["X1", "3"],
          ["I1", "1"],
          ["V1", "2"],
        ],
      ],
    ],
    [
      { ref: "X1", value: "IRF540" },
      { ref: "V1", value: "10" },
      { ref: "I1", value: "17" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  const notes = circuit.unsupported.map((u) => `${u.ref}: ${u.reason}`);
  assert.ok(
    !notes.some((t) => /could not|refus|not in the model library/i.test(t)),
    `nothing may have failed to build: ${notes.join(" | ")}`,
  );
  const x = operatingPoint(circuit).x;
  const rds = Math.abs(nodeVoltage(circuit, x, "D")) / 17;
  assert.ok(rds <= 0.077, `RDS(on) = ${rds} ohm, ABOVE the published 0.077 ohm maximum`);
  assert.ok(
    rds >= 0.03,
    `RDS(on) = ${rds} ohm, which is below the package resistance the card states`,
  );
});

test("the IRF540 module's own W and L come from its INSTANCE line, not from the card", () => {
  const library = lib(IRF540);
  const n = netlistOf(
    [
      ["D", [["X1", "1"]]],
      ["G", [["X1", "2"]]],
      ["GND", [["X1", "3"]]],
    ],
    [{ ref: "X1", value: "IRF540" }],
  );
  const flat = flattenSubcircuits(n, library);
  const channel = flat.channelGeometry.get("M1@X1");
  near(channel!.w!, 100e-6, 1e-18, "W=100u off the instance line");
  near(channel!.l!, 100e-6, 1e-18, "L=100u off the instance line");
});

test("`RL` inside a subcircuit body is a RESISTOR, and `RL1` on a schematic is still a RELAY", () => {
  // The same two letters in two languages. Reading the element letter without knowing which language
  // it is written in is the relay-as-resistor defect, and the expansion's own element map is what
  // answers it — never a guess from the ref.
  const library = lib(`
.SUBCKT LOAD 1 2
RL 1 2 500
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
          ["RL1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["X1", "2"],
          ["RL1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "X1", value: "LOAD" },
      { ref: "RL1", value: "5V coil" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.ok(circuit.byRef.has("RL@X1"), "the subcircuit's RL is a resistor and was built");
  assert.ok(!circuit.byRef.has("RL1"), "and the schematic's RL1 is still refused as a relay");
  assert.ok(
    circuit.unsupported.find((u) => u.ref === "RL1")?.reason.includes("relay"),
    "naming it",
  );
});

// ── POLY ────────────────────────────────────────────────────────────────────────────────────────────

test("a degree-one POLY is a sum of linear sources and expands into exactly that", () => {
  // `EGND 99 0 POLY(2) (3,0) (4,0) 0 .5 .5` off the LM358 card: v(99) = 0.5*v(3) + 0.5*v(4), the
  // mid-supply reference every Boyle model builds. Two VCVS in series, telescoping.
  const library = lib(`
.SUBCKT MIDPOINT 1 2 3
EGND 3 0 POLY(2) (1,0) (2,0) 0 .5 .5
RL 3 0 1MEG
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VP",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "VN",
        [
          ["V2", "1"],
          ["X1", "2"],
        ],
      ],
      ["MID", [["X1", "3"]]],
      [
        "GND",
        [
          ["V1", "2"],
          ["V2", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "12" },
      { ref: "V2", value: "-4" },
      { ref: "X1", value: "MIDPOINT" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.deepEqual(circuit.unsupported, []);
  const x = operatingPoint(circuit).x;
  // 0.5*12 + 0.5*(-4) = 4 V, on paper.
  assert.ok(Math.abs(nodeVoltage(circuit, x, "MID") - 4) < 1e-9);
});

test("a POLY with second-order terms is REFUSED naming the coefficient count", () => {
  // Truncating it to the linear part would leave a limiter that no longer limits, which converges.
  const library = lib(`
.SUBCKT SQUARER 1 2
G1 2 0 POLY(1) (1,0) 0 1 1
R1 2 0 1k
.ENDS
`);
  const n = netlistOf(
    [
      ["A", [["X1", "1"]]],
      ["B", [["X1", "2"]]],
    ],
    [{ ref: "X1", value: "SQUARER" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  const reason = flat.refusals[0]!.reason;
  assert.ok(reason.includes("POLY(1) with 3 coefficients"), reason);
  assert.ok(reason.includes("second-order"), "and says what the extra coefficients are");
});

// ── Nesting, cycles and depth ───────────────────────────────────────────────────────────────────────

test("a nested subcircuit expands with its own path, and its nodes stay its own", () => {
  const library = lib(`
.SUBCKT INNER 1 2
R1 1 mid 1k
R2 mid 2 1k
.ENDS
.SUBCKT OUTER 1 2
X1 1 2 INNER
X2 1 2 INNER
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["XA", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["XA", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "8" },
      { ref: "XA", value: "OUTER" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, []);
  const names = flat.netlist.nets.map((net) => net.name).sort();
  // UPPER CASE: SPICE node names are case-insensitive, so `mid` and `MID` are one node and the
  // renaming folds the token. See the case-folding tests below for what that prevents.
  assert.ok(names.includes("XA/X1/MID"), `nested path missing from ${names.join(", ")}`);
  assert.ok(names.includes("XA/X2/MID"), "and the second nested instance has its own");
  const refs = flat.netlist.components.map((c) => c.ref).sort();
  assert.ok(refs.includes("R1@XA/X1") && refs.includes("R1@XA/X2"));
});

test("a subcircuit that instantiates itself has no finite expansion and is refused by name", () => {
  const library = lib(`
.SUBCKT LOOP 1 2
X1 1 2 LOOP
.ENDS
`);
  const n = netlistOf(
    [
      ["A", [["X1", "1"]]],
      ["B", [["X1", "2"]]],
    ],
    [{ ref: "X1", value: "LOOP" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  assert.ok(flat.refusals[0]!.reason.includes("instantiates itself"));
});

// ── Partial expansion is never an answer ────────────────────────────────────────────────────────────

test("one unreadable line refuses the WHOLE instance — a body understood in part is another circuit", () => {
  const library = lib(`
.SUBCKT HALF 1 2
R1 1 mid 1k
T1 mid 0 2 0 Z0=50 TD=1n
R2 mid 2 1k
.ENDS
`);
  const n = netlistOf(
    [
      ["A", [["X1", "1"]]],
      ["B", [["X1", "2"]]],
    ],
    [{ ref: "X1", value: "HALF" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  assert.ok(flat.refusals[0]!.reason.includes("transmission line"));
  assert.equal(
    flat.netlist.components.some((c) => c.ref === "R1@X1"),
    false,
    "and NOTHING from the body was kept",
  );
});

test("a .SUBCKT closed by the wrong name is refused: its extent would be a guess", () => {
  const library = lib(`
.SUBCKT ALPHA 1 2
R1 1 2 1k
.ENDS BETA
`);
  assert.equal(library.subcircuits.size, 0);
  assert.equal(library.problems.length, 1);
  assert.ok(library.problems[0]!.reason.includes(".ENDS BETA"));
});

test("a PARAMETERISED subcircuit is refused rather than expanded at its defaults", () => {
  const library = lib(`
.SUBCKT RDIV 1 2 PARAMS: R=1k
R1 1 2 {R}
.ENDS
`);
  const found = library.refused.get("RDIV");
  assert.ok(found, "the definition is remembered under its own name");
  assert.ok(found!.reason.includes("PARAMETERISED"));
  assert.equal(library.subcircuits.size, 0);
});

// ── CLAUSE 3, AT THE DEVICE — the multiplier table reaching a resistor ───────────────────────────────
//
// Clause 3 was met at the LEXER and not in the shipped reader, and the gap is the whole reason these
// tests exist. `subcircuit.ts` CHECKED a body's value with `parseSpiceNumber` (SPICE: `M` is milli) and
// then emitted the raw token, which `netlist-circuit.ts` re-read with `parseEngineering` (datasheet:
// `M` is mega). Every existing fixture happened to use `1k`, `1MEG` or a plain integer — the spellings
// where the two parsers agree — so a 10⁹ error sat in the one path the package exists for and every
// guard was green. The measurements below are made ON A BUILT CIRCUIT, because that is where the number
// is wrong, and the expectations are arithmetic on paper.

test("CLAUSE 3, AT THE DEVICE: a body's `1M` is one MILLI-ohm, and the divider says so", () => {
  // 10 V across 1 mOhm + 1 Ohm. V(mid) = 10 x 1/(1 + 1e-3) = 9.990009990... V.
  // Read with the DATASHEET convention it would be 10 x 1/(1 + 1e6) = 1.0e-5 V — the two answers are a
  // factor of 10^9 apart, which is why this is asserted electrically and not on a parser's return.
  const library = lib(`
.SUBCKT SHUNT 1 2
R1 1 mid 1M
R2 mid 2 1
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["X1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "X1", value: "SHUNT" },
    ],
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.deepEqual(
    circuit.unsupported,
    [],
    "nothing may be refused: every value here is legal SPICE",
  );
  const flat = flattenSubcircuits(n, library);
  const mid = netAt(flat.netlist, "R1@X1", "2");
  const v = nodeVoltage(circuit, operatingPoint(circuit).x, mid);
  near(v, 10 / (1 + 1e-3), 1e-9, "SPICE's 1M is one milli-ohm");
  // MUST-FAIL CONTROL: the answer the datasheet parser would have given, named so a regression cannot
  // pass by widening a tolerance.
  assert.ok(
    Math.abs(v - 10 / (1 + 1e6)) > 1,
    `V(mid) = ${v} V is the MEGA reading — the two number languages have been crossed`,
  );
});

test("CLAUSE 3, AT THE DEVICE: every published multiplier survives the flatten path", () => {
  // The table, written out from the SPICE3f5 / ngspice manual §2.1 rather than read back out of
  // SPICE_MULTIPLIERS — the same direction spice-syntax.test.ts anchors in, applied one layer up where
  // the value actually becomes a resistance.
  const published: [string, number][] = [
    ["1T", 1e12],
    ["1G", 1e9],
    ["1MEG", 1e6],
    ["1K", 1e3],
    ["1", 1],
    ["1MIL", 25.4e-6],
    ["1M", 1e-3],
    ["1U", 1e-6],
    ["1N", 1e-9],
    ["1P", 1e-12],
    ["1F", 1e-15],
    // Case-insensitive, and trailing unit text is defined as meaningless — so these are legal values
    // that `parseEngineering` returns NULL for, which used to become "could not read a positive
    // resistance" on a line the vendor wrote correctly.
    ["1meg", 1e6],
    ["10MOHM", 1e-2],
    ["5mil", 5 * 25.4e-6],
    ["1ms", 1e-3],
    ["2.2kohm", 2200],
  ];
  for (const [written, expected] of published) {
    const library = lib(`.SUBCKT ONE 1 2\nRA 1 2 ${written}\n.ENDS\n`);
    const n = netlistOf(
      [
        [
          "VIN",
          [
            ["V1", "1"],
            ["X1", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["X1", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "1" },
        { ref: "X1", value: "ONE" },
      ],
    );
    const flat = flattenSubcircuits(n, library);
    assert.deepEqual(flat.refusals, [], `${written} is legal SPICE and must not be refused`);
    assert.equal(flat.spiceValues.get("RA@X1"), expected, `${written} must read as ${expected}`);
    const circuit = circuitFromNetlist(n, { spice: library });
    assert.deepEqual(
      circuit.unsupported,
      [],
      `${written} must reach the device without a conversion complaint`,
    );
  }
});

test("MUST-FAIL CONTROL: a body's value that is not a number at all refuses the instance", () => {
  // The `parseSpiceNumber(value) === null` check had no guard, so removing it left a subcircuit body's
  // values unchecked entirely. `Resistor` would then be constructed from NaN, or from whatever the
  // other parser made of the word.
  for (const bad of ["fred", "{RVAL}", "silicon"]) {
    const library = lib(`.SUBCKT BAD 1 2\nRA 1 2 ${bad}\n.ENDS\n`);
    const n = netlistOf(
      [
        [
          "VIN",
          [
            ["V1", "1"],
            ["X1", "1"],
          ],
        ],
        [
          "GND",
          [
            ["V1", "2"],
            ["X1", "2"],
          ],
        ],
      ],
      [
        { ref: "V1", value: "1" },
        { ref: "X1", value: "BAD" },
      ],
    );
    const flat = flattenSubcircuits(n, library);
    assert.equal(flat.refusals.length, 1, `"${bad}" must refuse the whole instance`);
    assert.ok(
      flat.refusals[0]!.reason.includes(`non-numeric value "${bad}"`),
      flat.refusals[0]!.reason,
    );
    assert.equal(
      flat.netlist.components.some((c) => c.ref === "RA@X1"),
      false,
      "and nothing from that body may be built",
    );
  }
});

// ── CLAUSE 2's NAMED FAILURE CLASS: node names are CASE-INSENSITIVE ──────────────────────────────────

test("CLAUSE 2: a body that writes a formal in lower case is still BOUND to it", () => {
  // SPICE node names are case-insensitive. Binding verbatim renamed `in`/`out` to internal nodes, left
  // the instance floating with an EMPTY refusal list, and the divider read the wrong voltage — "a
  // circuit that solves and is a different circuit", produced silently.
  const library = lib(`
.SUBCKT SH IN OUT
R3 in out 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1", "IN"],
        ],
      ],
      [
        "MID",
        [
          ["X1", "2", "OUT"],
          ["R9", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["R9", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "X1", value: "SH" },
      { ref: "R9", value: "1k" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, []);
  assert.deepEqual(
    flat.netlist.nets.map((net) => net.name).filter((name) => name.startsWith("X1/")),
    [],
    "a bound formal must never become an internal node",
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  // Two equal resistors across 10 V: the midpoint is 5 V. Unbound, R3 hangs on its own nodes, R9 is
  // the only thing on MID, and MID reads 10 V — which solves and is a different circuit.
  near(
    nodeVoltage(circuit, operatingPoint(circuit).x, "MID"),
    5,
    1e-6,
    "the instance is in the divider",
  );
});

test("CLAUSE 2: `Mid` and `MID` inside one body are ONE node, and the divider proves it", () => {
  const library = lib(`
.SUBCKT DIV2 1 2
R1 1 Mid 1k
R2 MID 2 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["X1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "X1", value: "DIV2" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  const internal = flat.netlist.nets
    .map((net) => net.name)
    .filter((name) => name.startsWith("X1/"));
  assert.equal(internal.length, 1, `two spellings of one node became ${internal.join(", ")}`);
  const circuit = circuitFromNetlist(n, { spice: library });
  near(
    nodeVoltage(circuit, operatingPoint(circuit).x, internal[0]!),
    5,
    1e-6,
    "one midpoint between two equal resistors",
  );
});

// ── A FORMAL THE BODY NEVER REACHES ─────────────────────────────────────────────────────────────────

test("a terminal the body never references is REFUSED, not left as a silent open", () => {
  // `mapFormals` refuses the mirror of this by name — "a terminal with no pin is a node the model
  // floats". Read from the other end it is worse: the design's net loses its only node when the
  // instance is replaced, ends up with ZERO nodes, and reads exactly 0 V.
  const library = lib(`
.SUBCKT PART 1 2 3
R1 1 2 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["X1", "2"],
        ],
      ],
      [
        "NC",
        [
          ["X1", "3"],
          ["R9", "1"],
        ],
      ],
      ["NC2", [["R9", "2"]]],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "X1", value: "PART" },
      { ref: "R9", value: "1k" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.refusals.length, 1);
  assert.ok(flat.refusals[0]!.reason.includes('the terminal "3"'), flat.refusals[0]!.reason);
  assert.ok(flat.refusals[0]!.reason.includes("connect to nothing"), "and says what goes wrong");
  assert.equal(flat.instances.length, 0, "an instance is expanded whole or not at all");
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.ok(
    circuit.unsupported.some((u) => u.ref === "X1" && u.reason.includes('the terminal "3"')),
    "and the refusal reaches the converter's report",
  );
});

// ── GROUND IS NEVER INVENTED ────────────────────────────────────────────────────────────────────────

test("a design that names no ground is refused WITH a library exactly as it is without one", () => {
  // `?? "0"` used to stand in flattenSubcircuits. `isGroundNet("0")` is TRUE, so the invented net —
  // built out of a vendor part's own internal reference node — became the MNA reference and the design
  // solved with every voltage offset by an unknown constant. Supplying a library must not disarm a
  // refusal the converter already makes.
  const library = lib(`
.SUBCKT SRC 1 2
R1 1 0 1k
R2 0 2 1k
.ENDS
`);
  const n = netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["X1", "1"],
        ],
      ],
      [
        "RETURN",
        [
          ["V1", "2"],
          ["X1", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "5" },
      { ref: "X1", value: "SRC" },
    ],
  );
  assert.throws(
    () => circuitFromNetlist(n),
    /names no ground net/,
    "precondition: refused without one",
  );
  assert.throws(
    () => circuitFromNetlist(n, { spice: library }),
    /names no ground net/,
    "and a library must not make it answerable",
  );
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.instances.length, 0, "nothing was expanded");
  assert.ok(flat.refusals[0]!.reason.includes('global node "0"'), flat.refusals[0]!.reason);
  assert.equal(
    flat.netlist.nets.some((net) => net.name === "0"),
    false,
    "and no net called 0 was invented",
  );
});

test("a body that never mentions node 0 needs no ground, so it is not refused about one", () => {
  // The refusal is about a fact the circuit depends on. A subcircuit with no reference to the global
  // node has no dependency on the design naming a ground, and refusing it would be a refusal about
  // something else. (The converter still refuses the DESIGN, which is the right place for that.)
  const library = lib(`.SUBCKT FLOAT 1 2\nR1 1 2 1k\n.ENDS\n`);
  const n = netlistOf(
    [
      ["A", [["X1", "1"]]],
      ["B", [["X1", "2"]]],
    ],
    [{ ref: "X1", value: "FLOAT" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, []);
  assert.equal(flat.instances.length, 1);
});

// ── PRECEDENCE, FOR THE `.SUBCKT` HALF ──────────────────────────────────────────────────────────────

test("PRECEDENCE: a vendor .SUBCKT beats a curated part, and the substitution is REPORTED", () => {
  // The two sources answer DIFFERENT questions and the rule differs accordingly — see the note beside
  // flattenSubcircuits. A curated opamp is a behavioural macromodel standing in for a circuit this
  // kernel could not read; the card IS that circuit. What must never happen either way is silence, so
  // the substitution is named on the ref.
  assert.ok(lookupPart("LM358"), "precondition: the curated table answers for LM358");
  const library = lib(LM358);
  const n = netlistOf(
    [
      // The pins carry BOTH their number and their name, because the two model sources ask different
      // questions of the symbol: a `.SUBCKT` with bare-number formals binds by POSITION, and the
      // curated opamp identifies its terminals by NAME (part-pins.ts refuses to read a pin number).
      // TI's card declares `1 2 3 4 5` = IN+, IN-, V+, V-, OUT, so one symbol answers both.
      [
        "INP",
        [
          ["V1", "1"],
          ["U1", "1", "IN+"],
        ],
      ],
      [
        "OUT",
        [
          ["U1", "2", "IN-"],
          ["U1", "5", "OUT"],
        ],
      ],
      [
        "VCC",
        [
          ["V3", "1"],
          ["U1", "3", "V+"],
        ],
      ],
      [
        "VEE",
        [
          ["V4", "1"],
          ["U1", "4", "V-"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["V3", "2"],
          ["V4", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "2" },
      { ref: "V3", value: "15" },
      { ref: "V4", value: "-15" },
      { ref: "U1", value: "LM358" },
    ],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(
    flat.substituted.map((s) => [s.ref, s.curated, s.subcircuit]),
    [["U1", "LM358", "LM358"]],
    "the vendor card was used and the fact is recorded",
  );
  const circuit = circuitFromNetlist(n, { spice: library });
  assert.equal(circuit.spiceInstances.length, 1, "the subcircuit was expanded");
  const note = circuit.unsupported.find((u) => u.ref === "U1")!;
  assert.ok(note.reason.includes("names BOTH the curated part"), note.reason);
  assert.ok(
    note.reason.includes("Simulate without the library"),
    "and says how to get the other one",
  );
  // WITHOUT the library the curated macromodel answers, unchanged — one device, not thirty-five.
  const curatedOnly = circuitFromNetlist(n);
  assert.deepEqual(curatedOnly.spiceInstances, []);
  assert.ok(curatedOnly.byRef.has("U1"), "the curated opamp is built as one device");
});

test("a subcircuit body may name a model the CURATED table knows", () => {
  // `netlist-circuit.ts` resolves a model name from either source, curated first. Refusing the line
  // here would refuse a body the converter one call later would have built — the two halves of one
  // resolution disagreeing about what exists.
  assert.ok(lookupPart("2N3904"), "precondition: the curated table knows 2N3904");
  const library = lib(`
.SUBCKT SW 1 2 3
Q1 1 2 3 2N3904
.ENDS
`);
  const n = netlistOf(
    [
      ["C", [["X1", "1"]]],
      ["B", [["X1", "2"]]],
      ["GND", [["X1", "3"]]],
    ],
    [{ ref: "X1", value: "SW" }],
  );
  const flat = flattenSubcircuits(n, library);
  assert.deepEqual(flat.refusals, []);
  assert.equal(flat.netlist.components.find((c) => c.ref === "Q1@X1")!.value, "2N3904");
});

/** One actual eight-pin package, two declared five-terminal vendor instances, shared supply pins. */
async function boundDualOpamp() {
  const { buildCircuit } = await import("../../model/circuit");
  const pins = Array.from({ length: 8 }, (_, i) => ({
    id: `socket-${i + 1}`,
    number: String(i + 1),
  }));
  const graph = buildCircuit({
    id: "dual-package",
    parts: [
      {
        ref: "U1",
        value: "LM358",
        pins,
        spiceInstances: [
          {
            id: "A",
            model: "LM358",
            terminals: {
              "1": "socket-3",
              "2": "socket-2",
              "3": "socket-8",
              "4": "socket-4",
              "5": "socket-1",
            },
          },
          {
            id: "B",
            model: "LM358",
            terminals: {
              "1": "socket-5",
              "2": "socket-6",
              "3": "socket-8",
              "4": "socket-4",
              "5": "socket-7",
            },
          },
        ],
      },
      ...[
        ["V1", "2"],
        ["V2", "-1"],
        ["V3", "15"],
        ["V4", "-15"],
      ].map(([ref, value]) => ({
        ref: ref!,
        value: value!,
        pins: [
          { id: "1", number: "1" },
          { id: "2", number: "2" },
        ],
      })),
    ],
    nets: [
      {
        name: "INA",
        contacts: [
          { ref: "V1", pin: "1" },
          { ref: "U1", pin: "socket-3" },
        ],
      },
      {
        name: "OUTA",
        contacts: [
          { ref: "U1", pin: "socket-2" },
          { ref: "U1", pin: "socket-1" },
        ],
      },
      {
        name: "INB",
        contacts: [
          { ref: "V2", pin: "1" },
          { ref: "U1", pin: "socket-5" },
        ],
      },
      {
        name: "OUTB",
        contacts: [
          { ref: "U1", pin: "socket-6" },
          { ref: "U1", pin: "socket-7" },
        ],
      },
      {
        name: "VCC",
        contacts: [
          { ref: "V3", pin: "1" },
          { ref: "U1", pin: "socket-8" },
        ],
      },
      {
        name: "VEE",
        contacts: [
          { ref: "V4", pin: "1" },
          { ref: "U1", pin: "socket-4" },
        ],
      },
      { name: "GND", contacts: ["V1", "V2", "V3", "V4"].map((ref) => ({ ref, pin: "2" })) },
    ],
  });
  return graph;
}

test("one persisted eight-pin package maps both vendor opamp units and buffers two independent inputs", async () => {
  const { documentNetlist } = await import("../../model/circuit");
  const graph = reopenEda(await boundDualOpamp());
  const n = documentNetlist(graph);
  const circuit = circuitFromNetlist(n, { spice: lib(LM358) });
  assert.equal(circuit.spiceInstances.length, 2, JSON.stringify(circuit.unsupported));
  const x = operatingPoint(circuit).x;
  near(nodeVoltage(circuit, x, "OUTA"), 2, 7e-3, "package unit A follows its own input");
  near(nodeVoltage(circuit, x, "OUTB"), -1, 7e-3, "package unit B follows its own input");
});

test("a declared vendor binding without a library refuses instead of choosing a curated fallback", async () => {
  const { documentNetlist } = await import("../../model/circuit");
  const circuit = circuitFromNetlist(documentNetlist(await boundDualOpamp()));
  assert.ok(circuit.unsupported.some((x) => x.ref === "U1" && /declared.*library/i.test(x.reason)));
  assert.equal(circuit.byRef.has("U1"), false);
});

test("declared package mappings refuse incomplete/ambiguous identities without partially building either unit", async () => {
  const { documentNetlist } = await import("../../model/circuit");
  const original = documentNetlist(await boundDualOpamp());
  const mutations: Array<(n: Netlist) => void> = [
    (n) => {
      delete (
        n.components.find((c) => c.ref === "U1")!.spiceInstances![1]!.terminals as Record<
          string,
          string
        >
      )["5"];
    },
    (n) => {
      (
        n.components.find((c) => c.ref === "U1")!.spiceInstances![1]!.terminals as Record<
          string,
          string
        >
      ).EXTRA = "socket-1";
    },
    (n) => {
      (
        n.components.find((c) => c.ref === "U1")!.spiceInstances![1]!.terminals as Record<
          string,
          string
        >
      )["1"] = "5";
    },
    (n) => {
      (n.components.find((c) => c.ref === "U1")!.spiceInstances![1] as { id: string }).id = "A";
    },
    (n) => {
      (n.components.find((c) => c.ref === "U1")!.spiceInstances![1] as { model: string }).model =
        "MISSING";
    },
    (n) => {
      n.components.find((c) => c.ref === "U1")!.spiceInstances = n.components
        .find((c) => c.ref === "U1")!
        .spiceInstances!.slice(0, 1);
    },
    (n) => {
      n.nets
        .find((x) => x.name === "INA")!
        .nodes.push({
          ...n.nets.find((x) => x.name === "INA")!.nodes.find((x) => x.ref === "U1")!,
        });
    },
    (n) => {
      n.nets.find((x) => x.name === "INA")!.nodes = n.nets
        .find((x) => x.name === "INA")!
        .nodes.filter((x) => x.ref !== "U1");
    },
  ];
  for (const mutate of mutations) {
    const n = structuredClone(original);
    mutate(n);
    const flat = flattenSubcircuits(n, lib(LM358));
    assert.equal(flat.refusals.length, 1, JSON.stringify(flat));
    assert.equal(flat.instances.length, 0);
    assert.ok(
      flat.netlist.components.every((c) => !c.ref.includes("@U1")),
      "no unit-A internal device leaks from a failed unit B",
    );
    const circuit = circuitFromNetlist(n, { spice: lib(LM358) });
    assert.equal(
      circuit.byRef.has("U1"),
      false,
      "a rejected declaration cannot select the curated package model",
    );
  }
});

test("a later unit with an unsupported body rolls back the whole declared package", async () => {
  const { documentNetlist } = await import("../../model/circuit");
  const n = documentNetlist(await boundDualOpamp());
  (n.components.find((c) => c.ref === "U1")!.spiceInstances![1] as { model: string }).model =
    "BROKEN";
  const library = lib(LM358 + "\n.SUBCKT BROKEN 1 2 3 4 5\nR1 1 2 1k\nB1 3 4 V=V(5)\n.ENDS\n");
  const flat = flattenSubcircuits(n, library);
  assert.equal(flat.instances.length, 0);
  assert.match(flat.refusals[0]!.reason, /behavioural source/);
  assert.ok(flat.netlist.components.every((c) => !c.ref.includes("@U1")));
});

test("empty vendor macro text cannot become an expanded package with a curated replacement", async () => {
  const { documentNetlist } = await import("../../model/circuit");
  for (const text of [".SUBCKT LM358\n.ENDS\n", ".SUBCKT LM358 1 2 3 4 5\n.ENDS\n"]) {
    const netlist = documentNetlist(await boundDualOpamp());
    const library = lib(text);
    const flat = flattenSubcircuits(netlist, library);
    assert.equal(flat.refusals.length, 1, JSON.stringify(flat));
    assert.deepEqual(flat.instances, []);
    const circuit = circuitFromNetlist(netlist, { spice: library });
    assert.deepEqual(circuit.spiceInstances, []);
    assert.equal(circuit.byRef.has("U1"), false);
  }
});
