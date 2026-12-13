import test from "node:test";
import assert from "node:assert/strict";
import { paramToDomain, type UnwrapChart } from "@commandagi/3d-core/unwrap";
import { addIdealPart } from "./schematic/authoring";
import { placeSymbolUnit } from "./schematic/commands";
import { sheetHost } from "./schematic/host";
import { SCH_TEXT } from "./fixtures.test-util";
import { blankCircuit, readParts, readConductors, documentNetlist } from "./circuit";
import { runCodeSource } from "@commandagi/document/code/runner";
import { circuitToCode } from "./circuit-code";
import { codeMeaning, openCodeDocument } from "./code-document";
import { assignFootprint } from "./schematic/board-authoring";
import {
  planarSurfaceAtlas,
  setSurfaceStack,
  setSurfaceMount,
  placeSurfacePart,
  surfacePads,
  routeSurfaceTrace,
  checkSurfaceBoard,
  removeSurfaceTrace,
  readSurfaceMount,
} from "./surface-authoring";
import { exportKicadPcb } from "./kicad-export";
const faces: UnwrapChart[] = [
  {
    id: "top",
    surface: {
      kind: "plane",
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      axis: [0, 0, 1],
    },
    rect: { uMin: 0, uMax: 20, vMin: 0, vMax: 20 },
  },
  {
    id: "side",
    surface: {
      kind: "plane",
      origin: [20, 0, 0],
      xAxis: [0, 0, -1],
      yAxis: [0, 1, 0],
      axis: [1, 0, 0],
    },
    rect: { uMin: 0, uMax: 20, vMin: 0, vMax: 20 },
  },
];
function authored() {
  let graph = blankCircuit();
  delete graph.nodes.board;
  graph.outputs = [];
  for (const [kind, x, y] of [
    ["R", -12.7, -12.7],
    ["R", 12.7, -12.7],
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
  assert.equal(host.connect({ x: -7.62, y: -12.7 }, { x: 7.62, y: -12.7 }).kind, "ok");
  const mount = planarSurfaceAtlas("../case.3d.tsx", faces);
  graph = setSurfaceMount(graph, mount);
  graph = setSurfaceStack(graph, {
    copperThicknessMm: 0.035,
    copperConductivity: 5.8e7,
    copperMaterial: "electrodeposited copper",
    substrateThicknessMm: 2,
    substrateMaterial: "polyimide",
  });
  const parts = readParts(graph);
  for (const [i, p] of parts.entries()) {
    graph = assignFootprint(graph, p.node.id, "smd-0805");
    const xy = paramToDomain(mount.domain.charts[i]!, 10, 10);
    graph = placeSurfacePart(graph, p.node.id, mount.domain.charts[i]!.id, xy[0], xy[1], 0);
  }
  return graph;
}
function joinedPads(graph: ReturnType<typeof authored>) {
  const pads = surfacePads(graph);
  return pads.filter((p) => p.net && pads.some((q) => q.part !== p.part && q.net === p.net));
}
/** A written element longer than a line has one attribute per line: read with each element on one line. */
const oneLine = (text: string) => text.replace(/\n\s*(?=[A-Za-z][\w-]*(?:=|\s|\/>|>)|\/>)/g, " ");

test("two CAD faces retain the electrical intent across surface routing and the circuit's code", async () => {
  let graph = authored();
  const before = documentNetlist(graph),
    pads = joinedPads(graph);
  assert.equal(pads.length, 2);
  assert.ok(checkSurfaceBoard(graph, 0.2).some((v) => v.rule === "unconnected"));
  graph = routeSurfaceTrace(graph, pads[0]!, pads[1]!, [], 0.3);
  assert.deepEqual(documentNetlist(graph), before);
  assert.deepEqual(checkSurfaceBoard(graph, 0.2), []);
  const conductor = readConductors(graph)[0]!;
  assert.equal(conductor.params.kind, "run");
  // The board says the faces, each part's face and the run on them; the schematic says none of it.
  const run = async (path: string, source: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const code = await circuitToCode(graph, "Case", { read: async () => null, run });
  if (code.kind !== "ok") assert.fail(code.reason);
  const files = new Map(code.files.map((f) => [f.path, f.text]));
  assert.ok(!files.get("Case.sch.tsx")!.includes("surface"));
  assert.match(oneLine(files.get("Case.pcb.tsx")!), /<board schematic="Case.sch.tsx"[^\n]* surface=\{\{ cadRef: "..\/case.3d.tsx"/);
  assert.match(oneLine(files.get("Case.pcb.tsx")!), /<component name="R1" footprint="smd-0805" pcbX=\{[^}]+\} pcbY=\{[^}]+\} refAt=\{[^}]+\} chart="top" \/>/);
  assert.match(oneLine(files.get("Case.pcb.tsx")!), /<trace [^\n]*surface \/>|<trace [^\n]*surface=\{true\}/);
  const reopened = await openCodeDocument("Case.pcb.tsx", files.get("Case.pcb.tsx")!, { read: async (p) => files.get(p) ?? null, run });
  assert.equal(codeMeaning("pcb", reopened.graph), codeMeaning("pcb", graph));
  assert.deepEqual(documentNetlist(reopened.graph), before);
  assert.deepEqual(checkSurfaceBoard(reopened.graph, 0.2), []);
  assert.equal(readSurfaceMount(reopened.graph)!.cadRef, "../case.3d.tsx");
  assert.throws(() => exportKicadPcb(graph), /cannot be flattened/);
  assert.throws(() => placeSurfacePart(graph, pads[0]!.part, "top", 2, 2, 0), /attached traces/);
  graph = removeSurfaceTrace(graph, conductor.node.id);
  assert.ok(checkSurfaceBoard(graph, 0.2).some((v) => v.rule === "unconnected"));
});
test("surface placement and routing reject off-face copper, different nets and disconnected faces", () => {
  let graph = authored();
  const pads = surfacePads(graph);
  assert.throws(() => placeSurfacePart(graph, pads[0]!.part, "top", 0, 0, 0), /within/);
  assert.throws(
    () => routeSurfaceTrace(graph, pads[0]!, pads.find((p) => p.net !== pads[0]!.net)!, [], 0.3),
    /same schematic net/,
  );
  const ends = joinedPads(graph);
  assert.throws(
    () => routeSurfaceTrace(graph, ends[0]!, ends[1]!, [{ x: -20, y: 10 }], 0.3),
    /leaves/,
  );
  assert.throws(
    () => setSurfaceMount(graph, planarSurfaceAtlas("other.3d.tsx", faces)),
    /Remove surface placements/,
  );
});

test("surface routing cannot bridge disconnected islands or a narrow face opening", () => {
  const original = authored();
  const parts = readParts(original);
  const separate = planarSurfaceAtlas(
    "../case.3d.tsx",
    faces.map((c) =>
      c.id === "side" ? { ...c, surface: { ...c.surface, origin: [20.001, 0, 0] } } : c,
    ),
  );
  let graph = original;
  for (const p of parts) {
    const node = graph.nodes[p.node.id]!;
    const inputs = { ...node.inputs };
    delete inputs.surfaceMount;
    delete inputs.placement;
    graph = { ...graph, nodes: { ...graph.nodes, [node.id]: { ...node, inputs } } };
  }
  graph = setSurfaceMount(graph, separate);
  for (const [i, p] of parts.entries()) {
    const c = separate.domain.charts[i]!,
      xy = paramToDomain(c, 10, 10);
    graph = placeSurfacePart(graph, p.node.id, c.id, xy[0], xy[1], 0);
  }
  const ends = joinedPads(graph);
  assert.throws(() => routeSurfaceTrace(graph, ends[0]!, ends[1]!, [], 0.3), /leaves|disconnected/);
  const mounted = readSurfaceMount(original)!;
  const trimmed = {
    ...mounted,
    trims: {
      top: [
        [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20],
        ],
        [
          [15, 9],
          [15.00001, 9],
          [15.00001, 11],
          [15, 11],
        ],
      ] as [number, number][][],
    },
  };
  const board = Object.values(original.nodes).find((n) => n.type === "eda.board")!;
  const withOpening = {
    ...original,
    nodes: {
      ...original.nodes,
      [board.id]: { ...board, inputs: { ...board.inputs, surfaceMount: trimmed } },
    },
  };
  const bound = joinedPads(withOpening);
  assert.throws(() => routeSurfaceTrace(withOpening, bound[0]!, bound[1]!, [], 0.3), /leaves/);
});

test("copper rejects a circular hole even when the hole fits entirely inside its stroke", () => {
  const graph = authored(),
    mount = readSurfaceMount(graph)!,
    board = Object.values(graph.nodes).find((n) => n.type === "eda.board")!;
  const outline = [
    { kind: "line" as const, from: [0, 0], to: [20, 0] },
    { kind: "line" as const, from: [20, 0], to: [20, 20] },
    { kind: "line" as const, from: [20, 20], to: [0, 20] },
    { kind: "line" as const, from: [0, 20], to: [0, 0] },
  ].map((x) => ({ ...x, from: x.from as [number, number], to: x.to as [number, number] }));
  const curvedTrims = {
    top: {
      loops: [
        outline,
        [
          {
            kind: "arc" as const,
            center: [15, 10.1] as [number, number],
            radius: 0.00001,
            startAngle: 0,
            sweep: 2 * Math.PI,
          },
        ],
      ],
    },
  };
  const changed = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [board.id]: {
        ...board,
        inputs: { ...board.inputs, surfaceMount: { ...mount, curvedTrims } },
      },
    },
  };
  const ends = joinedPads(changed);
  assert.throws(() => routeSurfaceTrace(changed, ends[0]!, ends[1]!, [], 0.3), /hole|boundary/);
  assert.throws(() => placeSurfacePart(changed, ends[0]!.part, "top", 14, 10.1, 0), /within/);
});
