// Board simulation from a real `.edax` op-graph. The anchors are the pad-transform geometry (which is
// checkable by hand) and the schematic-vs-board DIFFERENCE, which is the whole reason the module
// exists — a board voltage alone is a number; the same node measurably below what the schematic said
// is a finding.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boardAcNetworks,
  compareNetImpedance,
  compareOperatingPoints,
  padWorldPosition,
  pinLocations,
  simulateBoard,
} from "./board-simulation";
import { splicedNets } from "./parasitic-netlist";
import { readSpiceLibrary } from "./spice-model";
import {
  readParts,
  NET_NODE_TYPE,
  partTypeFor,
  type EdaNetParams,
  type EdaPartParams,
  type EdaPin,
  CONDUCTOR_NODE_TYPE,
  COPPER_PORT,
  type EdaConductor,
} from "../../model/circuit";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { LayerStack } from "../../model/layer-stack";

import { literals, variadicInputs } from "@commandagi/document/graph";
const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);
const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);

const STACK: LayerStack = {
  id: "s",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "core", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.035 },
  ],
  overallThickness: 1.6,
};

// ── the pad transform ───────────────────────────────────────────────────────────────────────────────

test("a pad's world position is its offset rotated and translated", () => {
  // Hand-checkable: a pad at (+1, 0) on a part at (10, 20) rotated 90° lands at (10, 21).
  const p = padWorldPosition({ x: 10, y: 20, rot: 90, side: "top" }, { x: 1, y: 0 });
  near(p.x, 10, 1e-12, "x after a quarter turn");
  near(p.y, 21, 1e-12, "y after a quarter turn");
  const unrotated = padWorldPosition({ x: 10, y: 20, rot: 0, side: "top" }, { x: 1, y: 2 });
  near(unrotated.x, 11, 1e-12, "x with no rotation");
  near(unrotated.y, 22, 1e-12, "y with no rotation");
});

test("MUST-FAIL CONTROL: a bottom-side part is MIRRORED in x", () => {
  // A footprint's pads are laid out as seen from the TOP even for a part on the bottom, so placing one
  // without the flip puts every bottom pin on the wrong side of its own part. Tracks then attach to
  // the wrong pin and the extracted network is a different circuit that still solves. An
  // implementation that ignores `side` passes every top-side test above.
  const top = padWorldPosition({ x: 0, y: 0, rot: 0, side: "top" }, { x: 3, y: 1 });
  const bottom = padWorldPosition({ x: 0, y: 0, rot: 0, side: "bottom" }, { x: 3, y: 1 });
  near(top.x, 3, 1e-12, "top side keeps the offset");
  near(bottom.x, -3, 1e-12, "bottom side mirrors it");
  near(bottom.y, 1, 1e-12, "and only in x");
});

test("rotation composes with the mirror in the right order", () => {
  // Mirror first, then rotate — the part is flipped, then placed. The other order gives a different
  // point for every rotation that is not a multiple of 180°, so a single-rotation test cannot see it.
  const p = padWorldPosition({ x: 0, y: 0, rot: 90, side: "bottom" }, { x: 2, y: 0 });
  near(p.x, 0, 1e-12, "x");
  near(p.y, -2, 1e-12, "mirrored to −2, then rotated 90° onto −y");
});

// ── a real document ─────────────────────────────────────────────────────────────────────────────────

/**
 * Build an `.edax` op-graph literally rather than importing KiCad text.
 *
 * The import path is exercised elsewhere; here it would only obscure which geometry is under test, and
 * the point of these cases is specific track and pad coordinates.
 */
function edaGraph(
  parts: EdaPartParams[],
  nets: {
    name: string;
    params: EdaNetParams;
    pins: { ref: string; pin: string }[];
    /** The conductors this net's copper is made of. A net node BINDS them; it does not contain them. */
    copper?: EdaConductor[];
  }[],
): OpGraph {
  const nodes: OpGraph["nodes"] = {};
  const idOf = new Map<string, string>();
  for (const p of parts) {
    const id = `part-${p.ref}`;
    idOf.set(p.ref, id);
    nodes[id] = { id, type: partTypeFor(p.pins), label: p.ref, inputs: p as never };
  }
  let cu = 0;
  for (const n of nets) {
    const id = `net-${n.name}`;
    const copper: { node: string; port: string }[] = [];
    for (const conductor of n.copper ?? []) {
      const cid = `cu-${++cu}`;
      nodes[cid] = {
        id: cid,
        type: CONDUCTOR_NODE_TYPE,
        label: cid,
        inputs: conductor as never,
      };
      copper.push({ node: cid, port: COPPER_PORT });
    }
    nodes[id] = {
      id,
      type: NET_NODE_TYPE,
      label: n.name,
      inputs: {
        ...(n.params as Record<string, unknown>),
        ...variadicInputs("pins", n.pins.map((b) => ({ node: idOf.get(b.ref)!, port: b.pin }))),
        ...variadicInputs(COPPER_PORT, copper),
      },
    };
  }
  return { id: "g", nodes, order: Object.keys(nodes) } as OpGraph;
}

const pad = (x: number): EdaPin["pad"] => ({
  type: "smd",
  shape: "rect",
  at: { x, y: 0 },
  size: { w: 1, h: 1 },
  layers: ["F.Cu"],
});
const pin = (id: string, number: string, x: number): EdaPin => ({ id, number, pad: pad(x) });

/** A two-part board: a 5 V source at the origin feeding a 10 ohm load 100 mm away over one track. */
function board(placeLoad = true): OpGraph {
  const v1: EdaPartParams = {
    ref: "V1",
    value: "5",
    pins: [pin("a", "1", 0), pin("b", "2", -2)],
    placement: { x: 0, y: 0, rot: 0, side: "top" },
  };
  const r1: EdaPartParams = {
    ref: "R1",
    value: "10",
    pins: [pin("a", "1", 0), pin("b", "2", 2)],
    ...(placeLoad ? { placement: { x: 100, y: 0, rot: 0, side: "top" as const } } : {}),
  };
  const vbus: EdaNetParams = { code: 1 };
  /** 100 mm of 0.25 mm track on F.Cu — an ORDINARY conductor bound to the net, not stored inside it. */
  const track: EdaConductor = {
    kind: "run",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    widthMm: 0.25,
    layer: "F.Cu",
    rule: "any",
  };
  return edaGraph(
    [v1, r1],
    [
      {
        name: "VBUS",
        params: vbus,
        copper: [track],
        pins: [
          { ref: "V1", pin: "a" },
          { ref: "R1", pin: "a" },
        ],
      },
      {
        name: "GND",
        params: { code: 2 },
        pins: [
          { ref: "V1", pin: "b" },
          { ref: "R1", pin: "b" },
        ],
      },
    ],
  );
}

test("the actual board reader carries each physical pad's layer declaration into electrical extraction", () => {
  const graph = board();
  const parts = readParts(graph);
  const source = parts.find((part) => part.params.ref === "V1")!;
  source.params.pins[0]!.pad!.layers = ["*.Cu"];
  const pins = pinLocations(parts);
  assert.deepEqual(pins.find((pin) => pin.ref === "V1" && pin.pin === "1")?.layers, ["*.Cu"]);
  assert.deepEqual(pins.find((pin) => pin.ref === "R1" && pin.pin === "1")?.layers, ["F.Cu"]);
});

test("MUST-FAIL CONTROL: the board says the load sees LESS than the schematic does", () => {
  // The entire point. The schematic says 5.000 V reaches the load; 100 mm of 0.25 mm track in 35 µm
  // copper is 197 mOhm, so the board says ~4.903 V. A module that spliced nothing, or spliced a stub,
  // reports them equal — and every extracted resistance would still be correct.
  //
  // 197 rather than the 192 this said until 2026-09-03: `RHO_COPPER_20C` was an independent CRC
  // figure for pure bar stock (1.68e-8) while the conductor the extraction reads DECLARES 100 % IACS
  // (σ = 5.8e7, ρ = 1/58 Ω·mm²/m). ρ·L/A = 1.7241e-8 × 0.1 / (0.25e-3 × 35e-6) = 0.19704 Ω, and that
  // is the number the conductor's own declaration always implied.
  const sim = simulateBoard(board(), STACK, { frequencyHz: 1e3, referencePlaneLayer: "In1.Cu" });
  assert.deepEqual(sim.unplaced, [], "both parts are placed");
  assert.deepEqual(sim.splice.unspliced, [], "and VBUS spliced cleanly");
  rel(sim.splice.totals.resistanceOhm, 0.19704, 0.01, "extracted track resistance");

  const cmp = compareOperatingPoints(sim);
  const vbus = cmp.find((c) => c.net === "VBUS")!;
  near(vbus.schematicV, 5, 1e-6, "the schematic says the full supply reaches the load");
  near(vbus.boardMaxV, 5, 1e-6, "and the board agrees at the SOURCE end");
  const expectedDrop = (5 / (10 + 0.19704)) * 0.19704;
  rel(vbus.dropV, expectedDrop, 0.01, "but drops along the copper");
  rel(vbus.boardMinV, 5 - expectedDrop, 0.01, "so the far end is lower");
  assert.ok(vbus.dropV > 0.05, `a real, visible drop: ${vbus.dropV} V`);
});

test("MUST-FAIL CONTROL: an UNPLACED part leaves its nets unspliced, and says so", () => {
  // A part with no placement has not been laid out. Its pins have no position, so no net touching it
  // can be spliced honestly — and reporting that is the difference between "this board is fine" and
  // "this board has not been checked".
  const sim = simulateBoard(board(false), STACK, {
    frequencyHz: 1e3,
    referencePlaneLayer: "In1.Cu",
  });
  assert.deepEqual(sim.unplaced, ["R1"], "the unplaced part is named");
  assert.ok(
    sim.splice.unspliced.find((u) => u.net === "VBUS")?.reason.includes("no location"),
    "and its net is refused rather than spliced around it",
  );
  const vbus = compareOperatingPoints(sim).find((c) => c.net === "VBUS")!;
  near(vbus.dropV, 0, 1e-9, "an unspliced net has no drop, which is the honest answer");
});

// ── The board in the frequency domain ───────────────────────────────────────────────────────────────

test("the board's supply impedance at the LOAD end is the track's R + jwL", () => {
  // The anchor is 10 ohms in parallel with (R + jwL), computed from the EXTRACTED values and the load
  // in the netlist — not from anything this module returns. This fixture has no pour on In1.Cu, so the
  // plane capacitance is reported and not wired, and the far end really is that parallel pair exactly.
  //
  // This is the number a DC operating point structurally cannot produce. The extraction has been
  // computing L since it was written and feeding it to an analysis with no use for it.
  const sim = simulateBoard(board(), STACK, { frequencyHz: 1e8, referencePlaneLayer: "In1.Cu" });
  const nets = boardAcNetworks(sim);
  assert.deepEqual(
    nets.board.unsupported,
    [],
    "an all-passive board needs no small-signal excuses",
  );
  assert.equal(sim.splice.referencePlane.net, null, "no pour, so no shunt capacitance is wired");

  const L = sim.splice.totals.inductanceH;
  const R = sim.splice.totals.resistanceOhm;
  assert.ok(L > 1e-8, `100 mm of track should be tens of nH, got ${(L * 1e9).toFixed(1)} nH`);

  // The far end of VBUS is WHERE THE PART IS — found by looking for R1's pin, not by taking the last
  // piece. `splicedNets` also lists the interior node between a segment's R and its L, and probing
  // that instead sees the resistance in parallel with (L + the load), which at 10 kHz is the
  // inductance-free answer to five digits. It cost a debugging round: the number looked right.
  const pieces = splicedNets(sim.splice, "VBUS");
  assert.ok(pieces.length > 1, `VBUS became ${pieces.length} nets`);
  const farEnd = sim.board.nets.find((n) =>
    n.nodes.some((x) => x.ref === "R1" && x.pin === "1"),
  )!.name;
  assert.notEqual(farEnd, "VBUS", "the load is not on the source's end any more");

  const sweep = { kind: "decade" as const, start: 1e2, stop: 1e8, points: 4 };
  const cmp = compareNetImpedance(nets, farEnd, sweep);
  assert.equal(cmp.schematicNet, "VBUS", "the schematic side is the un-suffixed net");
  assert.equal(
    cmp.worstExcessDb,
    null,
    "the schematic node is held by an ideal source, so there is no ratio to report and it says so",
  );

  const at = (hz: number) => cmp.frequencies.findIndex((f) => Math.abs(f / hz - 1) < 1e-9);
  const expected = (hz: number) => {
    const w = 2 * Math.PI * hz;
    // 10 || (R + jwL), as a complex parallel combination.
    const zr = R;
    const zi = w * L;
    // 1/(1/10 + 1/(zr + j·zi))
    const d = zr * zr + zi * zi;
    const yr = 1 / 10 + zr / d;
    const yi = -zi / d;
    return 1 / Math.hypot(yr, yi);
  };
  for (const hz of [1e2, 1e4, 1e6, 1e8]) {
    const i = at(hz);
    assert.ok(i >= 0, `the sweep contains ${hz} Hz`);
    rel(cmp.boardOhms[i]!, expected(hz), 1e-6, `board |Z| at ${hz} Hz`);
    near(cmp.schematicOhms[i]!, 0, 1e-9, `the schematic says zero at ${hz} Hz`);
  }
  // And the SHAPE is the finding, which is what a DC answer cannot have: half an ohm at audio, where
  // the copper's 0.48 ohms sits in parallel with the 10 ohm load, and nine ohms at 100 MHz, where the
  // track's 38 nH is 24 ohms of reactance and the load is what is left.
  rel(cmp.boardOhms[at(1e2)]!, 0.458, 0.01, "half an ohm at 100 Hz");
  rel(cmp.boardOhms[at(1e8)]!, 9.16, 0.01, "nine ohms at 100 MHz — the inductance, not the copper");
  assert.ok(
    cmp.boardOhms[at(1e8)]! / cmp.boardOhms[at(1e2)]! > 15,
    "a factor of twenty across the band, from a track a DC analysis calls 0.47 ohms and done",
  );
  rel(cmp.worstAtHz, 1e8, 1e-9, "worst at the top of the band, where jwL is");
});

test("MUST-FAIL CONTROL: an unspliced board has no far end and no supply impedance to report", () => {
  // The AC counterpart of the DC control above. With R1 unplaced, VBUS cannot be spliced, so there is
  // no far end at all — and probing the net that does exist gives the source's own zero, rather than a
  // small number that looks like a measurement.
  const sim = simulateBoard(board(false), STACK, {
    frequencyHz: 1e8,
    referencePlaneLayer: "In1.Cu",
  });
  assert.deepEqual(splicedNets(sim.splice, "VBUS"), ["VBUS"], "nothing was cut");
  const cmp = compareNetImpedance(boardAcNetworks(sim), "VBUS", {
    kind: "decade",
    start: 1e2,
    stop: 1e8,
    points: 4,
  });
  near(cmp.worstBoardOhms, 0, 1e-9, "an ideal source still holds the node, on both sides");
  assert.equal(cmp.worstExcessDb, null, "and there is no ratio between two zeroes");
});

// ── THE VENDOR SPICE LIBRARY REACHES A BOARD ────────────────────────────────────────────────────────
//
// The reader in `spice-model.ts` / `subcircuit.ts` had tests and NO CALLER: neither module was in the
// package's `exports`, and both production entry points called `circuitFromNetlist` with no options at
// all. A well-tested pure function that nothing runs is exactly the shape `check-orphan-exports`
// exists to catch, and app-eda is not one of its subjects — so its silence here meant "not examined".
// This is the test that says the path is real, from a board document to a device.

test("a .SUBCKT part on a laid-out board is expanded, on BOTH halves of the comparison", () => {
  const library = readSpiceLibrary(".SUBCKT RLOAD 1 2\nRA 1 mid 5\nRB mid 2 5\n.ENDS\n", {
    source: "vendor.lib",
    origin: { kind: "vendor", vendor: "a vendor", document: "app note" },
  });
  // The same board, with the 10 ohm load replaced by a vendor subcircuit of two 5 ohm halves. The
  // schematic answer must be identical, which is what says the card was READ and not approximated.
  const g = board();
  const parts = (
    g as never as { nodes: Record<string, { inputs: { ref?: string; value?: string } }> }
  ).nodes;
  for (const node of Object.values(parts)) {
    if (node.inputs.ref === "R1") node.inputs.value = "RLOAD";
  }
  const sim = simulateBoard(g, STACK, {
    frequencyHz: 1e3,
    referencePlaneLayer: "In1.Cu",
    spice: library,
  });
  assert.equal(sim.circuit.spiceInstances.length, 1, "the board circuit expanded the card");
  assert.deepEqual(
    sim.circuit.unsupported,
    [],
    `nothing may be refused: ${JSON.stringify(sim.circuit.unsupported)}`,
  );

  // MUST-FAIL CONTROL: without the library the same document cannot be simulated at all, because
  // "RLOAD" is not a resistance and is not in the curated table. So the assertion above is about the
  // library having been USED, not about the board happening to work.
  const without = simulateBoard(board(), STACK, {
    frequencyHz: 1e3,
    referencePlaneLayer: "In1.Cu",
  });
  assert.deepEqual(without.circuit.spiceInstances, []);
  const blind = simulateBoard(g, STACK, { frequencyHz: 1e3, referencePlaneLayer: "In1.Cu" });
  assert.ok(
    blind.circuit.unsupported.some((u) => u.ref === "R1"),
    "with no library the part is reported, never guessed",
  );

  // And the COMPARISON — the module's actual deliverable — builds its schematic half with the same
  // library. Built without it, the schematic half would be missing the load entirely and every drop
  // would be measured against a different circuit.
  const comparison = compareOperatingPoints(sim);
  const vbus = comparison.find((c) => c.net === "VBUS")!;
  near(vbus.schematicV, 5, 1e-9, "the schematic half sees the source through the expanded load");
  assert.ok(vbus.dropV > 0, "and the board half still shows the copper's drop");
});

test("declared native terminal IDs survive actual copper splicing and feed the board voltage comparison", () => {
  const graph = board();
  const load = readParts(graph).find((p) => p.params.ref === "R1")!;
  load.node.inputs.spiceInstances = [
    { id: "package", model: "LOAD", terminals: { POS: "a", NEG: "b" } },
  ];
  const spice = readSpiceLibrary(".SUBCKT LOAD POS NEG\nRA POS mid 5\nRB mid NEG 5\n.ENDS\n", {
    source: "declared.lib",
    origin: { kind: "unknown", note: "test" },
  });
  const sim = simulateBoard(graph, STACK, {
    frequencyHz: 1e3,
    referencePlaneLayer: "In1.Cu",
    spice,
  });
  assert.deepEqual(sim.circuit.unsupported, []);
  assert.equal(sim.circuit.spiceInstances[0]?.path, "R1/package");
  assert.ok(
    sim.splice.netlist.nets.some(
      (net) =>
        net.name.includes("#") && net.nodes.some((pin) => pin.ref === "R1" && pin.pinId === "a"),
    ),
    "physical copper must actually split the native terminal onto the load-side net",
  );
  const drop = compareOperatingPoints(sim).find((c) => c.net === "VBUS")!;
  near(drop.schematicV, 5, 1e-9, "same declared vendor load in the schematic half");
  assert.ok(drop.dropV > 0.08 && drop.dropV < 0.11, `real copper drop ${drop.dropV}`);
});
