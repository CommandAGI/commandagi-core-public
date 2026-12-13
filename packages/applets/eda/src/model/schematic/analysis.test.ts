import test from "node:test";
import assert from "node:assert/strict";
import { blankCircuit, documentNetlist } from "../circuit";
import { splitCircuit, joinCircuit } from "../files";
import { addIdealPart, editPartValue } from "./authoring";
import { placeSymbolUnit } from "./commands";
import { sheetHost } from "./host";
import { analyzeSheet, editSourceExcitation, sourceExcitation } from "./analysis";

function filter() {
  let graph = blankCircuit();
  delete graph.nodes.board;
  graph.outputs = [];
  for (const [kind, x, y] of [
    ["R", -12.7, -12.7],
    ["C", 12.7, -12.7],
    ["V", -12.7, 12.7],
    ["GND", 12.7, 12.7],
  ] as const) {
    const added = addIdealPart(graph, kind);
    graph = added.graph;
    const placed = placeSymbolUnit(graph, { part: added.part, at: { x, y } });
    assert.equal(placed.kind, "ok");
    if (placed.kind === "ok") graph = placed.graph;
  }
  const host = sheetHost({
    graph: () => graph,
    pendingSymbol: () => null,
    commit: (g) => {
      graph = g;
    },
  });
  for (const [a, b] of [
    [
      [-17.78, -12.7],
      [-17.78, 12.7],
    ],
    [
      [-7.62, -12.7],
      [7.62, -12.7],
    ],
    [
      [17.78, -12.7],
      [-7.62, 12.7],
    ],
    [
      [-7.62, 12.7],
      [7.62, 12.7],
    ],
  ]) {
    assert.equal(host.connect({ x: a![0]!, y: a![1]! }, { x: b![0]!, y: b![1]! }).kind, "ok");
  }
  graph = editPartValue(graph, "C1", "1u");
  graph = editPartValue(graph, "V1", "5");
  const output = documentNetlist(graph).nets.find((n) =>
    n.nodes.some((p) => p.ref === "R1" && p.pin === "2"),
  )!.name;
  return { graph, output };
}

test("native RC analysis derives frequency and time responses from saved electrical intent", () => {
  let { graph, output } = filter();
  graph = editSourceExcitation(graph, "V1", {
    acMagnitude: 1,
    acPhase: 0,
    waveform: {
      kind: "pulse",
      v1: 0,
      v2: 5,
      td: 0.001,
      tr: 0.000001,
      tf: 0.000001,
      pw: 0.006,
      per: 0.01,
    },
  });
  const pair = splitCircuit(graph);
  const serialized = joinCircuit(JSON.parse(JSON.stringify(pair.schematic)), pair.board);
  assert.deepEqual(sourceExcitation(serialized, "V1"), sourceExcitation(graph, "V1"));
  const corner = 1 / (2 * Math.PI * 0.001);
  const ac = analyzeSheet(serialized, { kind: "ac", start: corner, stop: corner * 10, points: 2 });
  const response = ac.traces.find((t) => t.name === output)!;
  assert.ok(Math.abs(response.values[0]! - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(response.phase![0]! + 45) < 1e-7);
  assert.ok(Math.abs(response.values[1]! - 1 / Math.sqrt(101)) < 1e-9);
  const options = { kind: "transient" as const, duration: 0.005, step: 0.00001 };
  const first = analyzeSheet(serialized, options),
    second = analyzeSheet(serialized, options);
  assert.deepEqual(first, second, "reactive state must not leak into a rerun");
  const transient = first.traces.find((t) => t.name === output)!;
  assert.equal(
    transient.values[0],
    0,
    "t=0 follows the declared waveform, not the separate DC analysis value",
  );
  const i = first.axis.findIndex((t) => t >= 0.002);
  const expected = 5 * (1 - Math.exp(-(first.axis[i]! - 0.0010005) / 0.001));
  assert.ok(
    Math.abs(transient.values[i]! - expected) < 0.015,
    `${transient.values[i]} vs ${expected}`,
  );
  assert.ok(
    Math.abs(
      analyzeSheet(serialized, { kind: "dc" }).traces.find((t) => t.name === output)!.values[0]! -
        5,
    ) < 1e-6,
    "DC retains the component value independent of transient excitation",
  );
});

test("simulation refuses invalid excitation, unbounded requests and absent AC drives", () => {
  const { graph } = filter();
  assert.throws(
    () => analyzeSheet(graph, { kind: "ac", start: 10, stop: 1000, points: 10 }),
    /nonzero AC/,
  );
  assert.throws(
    () => editSourceExcitation(graph, "V1", { acMagnitude: NaN, acPhase: 0 }),
    /finite/,
  );
  assert.throws(
    () =>
      editSourceExcitation(graph, "V1", {
        acMagnitude: 1,
        acPhase: 0,
        waveform: { kind: "pulse", v1: 0, v2: 5, tr: 0.01, tf: 0.01, pw: 0.1, per: 0.05 },
      }),
    /Period/,
  );
  assert.throws(() => analyzeSheet(graph, { kind: "transient", duration: 1, step: 1e-9 }), /20000/);
  assert.throws(() => analyzeSheet(graph, { kind: "transient", duration: NaN, step: 1 }), /finite/);
  const sourced = editSourceExcitation(graph, "V1", { acMagnitude: 1, acPhase: 90 });
  assert.throws(
    () => analyzeSheet(sourced, { kind: "ac", start: 10, stop: 1000, points: 2001 }),
    /2000/,
  );
});

test("a pulse shorter than the requested step is resolved instead of vanishing", () => {
  const { graph, output } = filter();
  const excited = editSourceExcitation(graph, "V1", {
    acMagnitude: 0,
    acPhase: 0,
    waveform: {
      kind: "pulse",
      v1: 0,
      v2: 5,
      td: 0.0001,
      tr: 0.00001,
      tf: 0.00001,
      pw: 0.00001,
      per: 0,
    },
  });
  const result = analyzeSheet(excited, { kind: "transient", duration: 0.001, step: 0.001 });
  assert.ok(Math.max(...result.traces.find((t) => t.name === output)!.values) > 0.05);
});

test("a converter fallback cannot turn an unknown diode into a simulated silicon diode", () => {
  const { graph } = filter();
  const resistor = graph.nodes.R1!;
  graph.nodes.R1 = {
    ...resistor,
    inputs: { ...resistor.inputs, ref: "D1", value: "unknown-diode" },
  };
  assert.throws(() => analyzeSheet(graph, { kind: "dc" }), /not in the model library/);
});
