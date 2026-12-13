import test from "node:test";
import assert from "node:assert/strict";
import { blankCircuit, documentNetlist, readParts } from "../circuit";
import { addIdealPart } from "./authoring";
import { placeSymbolUnit } from "./commands";
import { sheetHost } from "./host";
import { removeSheetComponent } from "./remove-component";
import { splitCircuit, joinCircuit } from "../files";
import { createSheetEditor } from "../../ui/lib/sheet-editor";

test("deleting a component removes its units and attached copper, survives save, and undoes together", () => {
  let graph = blankCircuit();
  for (const [index, x] of [0, 25.4].entries()) {
    graph = addIdealPart(graph, "R").graph;
    const placed = placeSymbolUnit(graph, { part: `R${index + 1}`, at: { x, y: 0 } });
    assert.equal(placed.kind, "ok");
    if (placed.kind === "ok") graph = placed.graph;
  }
  const host = sheetHost({
    graph: () => graph,
    commit: (g) => {
      graph = g;
    },
    pendingSymbol: () => null,
  });
  assert.equal(host.connect({ x: 5.08, y: 0 }, { x: 20.32, y: 0 }).kind, "ok");
  graph.nodes.track = {
    id: "track",
    type: "eda.conductor",
    inputs: {
      kind: "run",
      points: [
        { x: 0, y: 0, id: "a" },
        { x: 10, y: 0, id: "b" },
      ],
      widthMm: 0.25,
      layer: "F.Cu",
      rule: "any",
      terminals: [
        { point: 0, ref: "R1", pin: "p2" },
        { point: 1, via: "via" },
      ],
    },
  };
  graph.nodes.branch = {
    id: "branch",
    type: "eda.conductor",
    inputs: {
      kind: "run",
      points: [
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ],
      widthMm: 0.25,
      layer: "F.Cu",
      rule: "any",
      terminals: [{ point: 0, run: "track", runPoint: "b" }],
    },
  };
  graph.nodes.via = {
    id: "via",
    type: "eda.conductor",
    inputs: {
      kind: "via",
      points: [{ x: 10, y: 0 }],
      drillMm: 0.3,
      padDiameterMm: 0.6,
      layers: ["F.Cu", "B.Cu"],
    },
  };
  // Serialization order cannot decide which dependent copper survives.
  graph.nodes = Object.fromEntries(Object.entries(graph.nodes).reverse());
  const before = graph;
  const editor = createSheetEditor({
    graph: () => graph,
    canEdit: () => true,
    publish: (g) => {
      graph = g;
    },
    persist: async () => {},
    pendingSymbol: () => null,
  });
  editor.edit((g) => removeSheetComponent(g, "R1"));
  assert.deepEqual(
    readParts(graph).map((p) => p.params.ref),
    ["R2"],
  );
  assert.equal(graph.nodes.track, undefined);
  assert.equal(graph.nodes.branch, undefined);
  assert.equal(graph.nodes.via, undefined);
  assert.equal(documentNetlist(graph).components.length, 1);
  assert.ok(!Object.values(graph.nodes).some((n) => n.type === "sch.wire"));
  const files = splitCircuit(graph);
  assert.deepEqual(joinCircuit(files.schematic, files.board), graph);
  assert.ok(editor.undo());
  assert.deepEqual(graph, before);
  assert.ok(editor.redo());
  assert.equal(readParts(graph).length, 1);
});
