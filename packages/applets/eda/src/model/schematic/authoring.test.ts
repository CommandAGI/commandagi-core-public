import { projectBoard } from "../../lib/model/board-view";
import { DesignRules } from "../../lib/model/design-rules";
import test from "node:test";
import assert from "node:assert/strict";
import { constraintModel } from "../../lib/layout/constraints";
import { routeLayout, type LayoutRouteOptions } from "../../lib/layout/route";
import { runDrc } from "../../lib/engine/drc";
import { readConductors, blankCircuit, documentNetlist } from "../circuit";
import { addIdealPart, editPartValue, simulateSheet } from "./authoring";
import { assignFootprint, createBoard, placeBoardPart } from "./board-authoring";
import { placeSymbolUnit } from "./commands";
import { sheetHost } from "./host";
import { reopenEda } from "../reopen.test-util";
import type { DocumentBoard } from "../../lib/model/board-view";

const route = (doc: DocumentBoard, options: LayoutRouteOptions = {}) => routeLayout(doc, constraintModel(doc.graph), options);

test("authored divider retains electrical intent through physical placement and board editing", () => {
  let graph = blankCircuit();
  delete graph.nodes.board;
  graph.outputs = [];
  for (const [kind, x, y] of [
    ["R", -12.7, -12.7],
    ["R", 12.7, -12.7],
    ["V", -12.7, 12.7],
    ["GND", 12.7, 12.7],
  ] as const) {
    const added = addIdealPart(graph, kind);
    graph = added.graph;
    const placed = placeSymbolUnit(graph, { part: added.part, at: { x, y } });
    assert.equal(placed.kind, "ok");
    if (placed.kind === "ok") graph = placed.graph;
  }
  assert.throws(() => simulateSheet(graph), /not connected/);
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
    const result = host.connect({ x: a![0]!, y: a![1]! }, { x: b![0]!, y: b![1]! });
    assert.equal(result.kind, "ok", JSON.stringify(result));
  }
  assert.ok(simulateSheet(graph).voltages.some((v) => Math.abs(v.volts - 2.5) < 1e-6));
  graph = editPartValue(graph, "R2", "2k");
  assert.ok(simulateSheet(graph).voltages.some((v) => Math.abs(v.volts - 10 / 3) < 1e-6));
  graph = createBoard(graph, 40, 30, 1.5, 0.035);
  for (const [i, id] of ["R1", "R2", "V1"].entries()) {
    graph = assignFootprint(graph, id, id === "V1" ? "header-2.54" : "smd-0805");
    graph = placeBoardPart(graph, id, 10 + i * 10, 10, 0, "top");
  }
  assert.deepEqual(
    projectBoard(graph).unplaced,
    [],
    "ground symbols do not require physical placement",
  );
  const before = documentNetlist(graph);
  const pcb = projectBoard(graph);
  assert.ok(runDrc(pcb).some((v) => v.rule.includes("unconnected")));
  const laid = route(pcb);
  assert.equal(laid.unrouted.length, 0);
  const routed = reopenEda(pcb.graph);
  assert.ok(readConductors(routed).length > 0);
  assert.deepEqual(documentNetlist(routed), before);
  assert.ok(
    Object.values(routed.nodes).some((n) => n.type.startsWith("sch.")),
    "a board edit must preserve the authored sheet",
  );
  const finalBoard = projectBoard(routed);
  assert.deepEqual(runDrc(finalBoard), []);
  const strict = DesignRules.fromProjectText(
    JSON.stringify({
      net_settings: {
        classes: [
          { name: "Default", track_width: 1, clearance: 0.2, via_diameter: 0.6, via_drill: 0.3 },
        ],
      },
    }),
  );
  assert.ok(
    runDrc(finalBoard, undefined, strict).some((v) => v.rule === "track-width"),
    "document rules must change the DRC verdict",
  );
  assert.ok(simulateSheet(routed).voltages.some((v) => Math.abs(v.volts - 10 / 3) < 1e-6));
});
