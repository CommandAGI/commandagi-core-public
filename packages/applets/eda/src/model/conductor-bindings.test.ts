import assert from "node:assert/strict";
import test from "node:test";
import { computeRatsnest } from "../lib/engine/ratsnest";
import { buildCircuit, readConductors, type EdaPartParams } from "./circuit";
import { projectBoard } from "../lib/model/board-view";
import type { OpGraph } from "@commandagi/document/graph";
import { constraintModel } from "../lib/layout/constraints";
import { routeLayout, routePath, type LayoutRouteOptions } from "../lib/layout/route";
import { projectPcbToThreeD } from "../lib/model/board-3d-bridge";
import { ratsnestDiff } from "./ratsnest";
import { withSources } from "./package";
import { reopenEda } from "./reopen.test-util";

import { literals, mapWires } from "@commandagi/document/graph";

/** The board's router over a circuit: the routed circuit and what the router says. */
function routeBoard(graph: OpGraph, options: LayoutRouteOptions = {}) {
  const board = projectBoard(graph);
  return { ...routeLayout(board, constraintModel(board.graph), options), graph: board.graph };
}
function unrouted() {
  return buildCircuit({
    id: "native-contact-producer",
    parts: [10, 20].map(
      (x, i): EdaPartParams => ({
        ref: `J${i + 1}`,
        footprint: "Test:Pad",
        placement: { x, y: 10, rot: 0, side: "top" },
        pins: [
          {
            id: "pad",
            number: "1",
            pad: {
              type: "smd",
              shape: "circle",
              at: { x: 0, y: 0 },
              size: { w: 1, h: 1 },
              layers: ["F.Cu"],
            },
          },
        ],
      }),
    ),
    nets: [
      {
        name: "SIGNAL",
        contacts: [
          { ref: "J1", pin: "pad" },
          { ref: "J2", pin: "pad" },
        ],
      },
    ],
    board: {
      thicknessMm: 1.6,
      layers: [
        { ordinal: 0, name: "F.Cu", type: "signal" },
        { ordinal: 31, name: "B.Cu", type: "signal" },
      ],
    },
    stack: {
      id: "stack",
      domain: "pcb",
      units: "mm",
      overallThickness: 1.6,
      layers: [
        { name: "F.Cu", role: "conductor", thickness: 0.035 },
        { name: "core", role: "dielectric", thickness: 1.53, material: { name: "FR-4", dk: 4.4 } },
        { name: "B.Cu", role: "conductor", thickness: 0.035 },
      ],
    },
  });
}

test("the router retains selected pad contacts through save and the declared-binding 3D consumer", () => {
  const graph = unrouted();
  const before = projectPcbToThreeD(graph);
  assert.equal(ratsnestDiff(graph, before.document).airwires.length, 1);
  const routed = routeBoard(graph, { layers: ["F.Cu"] });
  assert.equal(routed.connections, 1);
  const reloaded = reopenEda(routed.graph);
  const projection = projectPcbToThreeD(reloaded);
  const diff = ratsnestDiff(reloaded, projection.document);
  assert.deepEqual(projection.conductors.refusals, []);
  assert.deepEqual(diff.unbound, []);
  assert.equal(diff.airwires.length, 0);
  assert.deepEqual(diff.routedNets, ["SIGNAL"]);
});

test("stale or wrong-layer selected contacts refuse before any native copper mutation", () => {
  const board = projectBoard(unrouted());
  const first = board.footprints()[0]!.pads[0]!;
  const original = board.graph;
  for (const [id, layer, point] of [
    ["missing", "F.Cu", 0],
    [first.id, "B.Cu", 0],
    [first.id, "F.Cu", 1],
  ] as const) {
    assert.throws(() =>
      board.addRun(
        [
          { x: 10, y: 10 },
          { x: 20, y: 10 },
        ],
        0.2,
        layer,
        first.net,
        [{ point, contact: { kind: "pad", id } }],
      ),
    );
    assert.equal(board.graph, original);
    assert.equal(readConductors(board.graph).length, 0);
  }
  board.setFootprintPlacement(first.footprint, 11, 10, 0);
  const moved = board.graph;
  assert.throws(
    () =>
      board.addRun(
        [
          { x: 10, y: 10 },
          { x: 20, y: 10 },
        ],
        0.2,
        "F.Cu",
        first.net,
        [{ point: 0, contact: { kind: "pad", id: first.id } }],
      ),
    /no longer matches/,
  );
  assert.equal(board.graph, moved);
});

test("an anonymous point does not acquire a declaration from its net number or coordinates", () => {
  const board = projectBoard(unrouted());
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    board.ensureNet("SIGNAL"),
  );
  const projection = projectPcbToThreeD(board.graph);
  const diff = ratsnestDiff(board.graph, projection.document);
  assert.equal(diff.unbound.length, 1, "the run declares no binding");
  assert.ok(
    Object.values(projection.document.features).every((f) => !("bindings" in f) || !(f.bindings ?? []).length),
    "nothing wrote a binding for it",
  );
  // Its ends land in J1's and J2's pads, so the copper joins them where it is drawn (KiCad's rule): the 3D diff has
  // no airwire, as the 2D ratsnest has none.
  assert.equal(computeRatsnest(projectBoard(board.graph)).length, 0);
  assert.equal(diff.airwires.length, 0);
});

test("the router binds both selected via faces rather than inventing a direct pin hop", () => {
  const board = projectBoard(unrouted());
  board.addVia({ x: 15, y: 10 }, 0.6, 0.3, ["F.Cu", "B.Cu"], board.ensureNet("SIGNAL"));
  const routed = routeBoard(board.graph, { layers: ["F.Cu"] });
  assert.equal(routed.connections, 2);
  const runs = readConductors(routed.graph).filter((c) => c.params.kind === "run");
  assert.equal(runs.length, 2);
  assert.ok(
    runs.every(
      (c) => c.params.kind === "run" && c.params.terminals?.some((terminal) => "via" in terminal),
    ),
  );
  const projection = projectPcbToThreeD(routed.graph);
  assert.deepEqual(projection.conductors.refusals, []);
  const diff = ratsnestDiff(routed.graph, projection.document);
  assert.deepEqual(diff.unbound, []);
  assert.equal(diff.airwires.length, 0);
});

test("duplicate reference designators refuse binding rather than selecting the last placed package", () => {
  const routed = routeBoard(unrouted(), { layers: ["F.Cu"] }).graph;
  const part = Object.values(routed.nodes).find((node) => literals(node).ref === "J2")!;
  const duplicated = {
    ...routed,
    nodes: { ...routed.nodes, [part.id]: { ...part, inputs: { ...part?.inputs, ref: "J1" } } },
  };
  const projection = projectPcbToThreeD(duplicated);
  assert.ok(
    projection.conductors.refusals.some((refusal) =>
      /J1.*ambiguous|ambiguous.*J1/.test(refusal.reason),
    ),
  );
});

test("source attachment rebuild preserves sparse via identities and refuses conflicting identities", () => {
  const board = projectBoard(unrouted());
  board.addVia({ x: 15, y: 10 }, 0.6, 0.3, ["F.Cu", "B.Cu"], board.ensureNet("SIGNAL"));
  const routed = routeBoard(board.graph, { layers: ["F.Cu"] }).graph;
  const via = readConductors(routed).find((c) => c.params.kind === "via")!;
  const nodes = Object.fromEntries(
    Object.entries(routed.nodes).map(([id, node]) => {
      const nextId = id === via.node.id ? "via_sparse_identity" : id;
      const rewired = mapWires(node, (b) =>
        b.node === via.node.id ? { ...b, node: "via_sparse_identity" } : b,
      );
      const params = rewired.inputs as Record<string, unknown> & { terminals?: { via?: string }[] };
      return [
        nextId,
        {
          ...rewired,
          id: nextId,
          inputs: params.terminals
            ? {
                ...params,
                terminals: params.terminals.map((t) =>
                  t.via === via.node.id ? { ...t, via: "via_sparse_identity" } : t,
                ),
              }
            : params,
        },
      ];
    }),
  );
  const attached = withSources({ ...routed, nodes }, [
    { name: "notes.txt", role: "other", text: "an attachment must not rename copper" },
  ]);
  assert.equal(
    readConductors(attached).find((c) => c.params.kind === "via")!.node.id,
    "via_sparse_identity",
  );
  const reloaded = reopenEda(attached);
  const projection = projectPcbToThreeD(reloaded);
  assert.deepEqual(projection.conductors.refusals, []);
  assert.equal(ratsnestDiff(reloaded, projection.document).airwires.length, 0);
  assert.throws(
    () =>
      buildCircuit({
        id: "conflict",
        parts: [],
        nets: [],
        conductors: [via.params, via.params],
        conductorIds: ["duplicate", "duplicate"],
      }),
    /conflicts/,
  );
});

test("anonymous copper of a net is routed where it is drawn: the router has nothing left to join", () => {
  const board = projectBoard(unrouted());
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    board.ensureNet("SIGNAL"),
  );
  board.addRun(
    [
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    board.ensureNet("SIGNAL"),
  );
  const routed = routeBoard(board.graph, { layers: ["F.Cu"] });
  assert.equal(routed.connections, 0, "the two runs meet and end in the pads: KiCad's rule joins them");
  assert.equal(routed.unrouted.length, 0);
  const reloaded = reopenEda(routed.graph);
  assert.deepEqual(projectPcbToThreeD(reloaded).conductors.refusals, []);
  assert.equal(computeRatsnest(projectBoard(reloaded)).length, 0);
});

test("run-point contact selects exactly one native run and survives attachment rebuild", () => {
  const board = projectBoard(unrouted());
  const pad = board.footprints()[0]!.pads[0]!;
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    pad.net,
    [{ point: 0, contact: { kind: "pad", id: pad.id } }],
  );
  const run = readConductors(board.graph)[0]!;
  board.addRun(
    [
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    pad.net,
    [
      { point: 0, contact: { kind: "run", id: run.node.id, point: "p1" } },
      { point: 1, contact: { kind: "pad", id: board.footprints()[1]!.pads[0]!.id } },
    ],
  );
  for (const graph of [board.graph, withSources(board.graph, [])]) {
    const projection = projectPcbToThreeD(graph);
    assert.equal(ratsnestDiff(graph, projection.document).airwires.length, 0);
    assert.deepEqual(ratsnestDiff(graph, projection.document).unbound, []);
  }
});

test("run target point identity survives insertion and reordering; deletion and duplicate identity refuse", () => {
  const board = projectBoard(unrouted());
  const pads = board.footprints().map((fp) => fp.pads[0]!);
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    pads[0]!.net,
    [{ point: 0, contact: { kind: "pad", id: pads[0]!.id } }],
  );
  const run = readConductors(board.graph)[0]!;
  board.addRun(
    [
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    pads[0]!.net,
    [
      { point: 0, contact: { kind: "run", id: run.node.id, point: "p1" } },
      { point: 1, contact: { kind: "pad", id: pads[1]!.id } },
    ],
  );
  const source = run.params;
  assert.equal(source.kind, "run");
  if (source.kind !== "run") return;
  for (const points of [
    [source.points[0]!, { id: "inserted", x: 12, y: 10 }, source.points[1]!],
    [source.points[1]!, source.points[0]!],
  ]) {
    const graph = {
      ...board.graph,
      nodes: {
        ...board.graph.nodes,
        [run.node.id]: {
          ...board.graph.nodes[run.node.id]!,
          inputs: { ...run.node?.inputs, points },
        },
      },
    };
    const projection = projectPcbToThreeD(graph);
    assert.deepEqual(projection.conductors.refusals, []);
    assert.equal(ratsnestDiff(graph, projection.document).airwires.length, 0);
    assert.equal(routeBoard(graph, { layers: ["F.Cu"] }).connections, 0);
  }
  for (const points of [
    [source.points[0]!, { id: "replacement", x: 15, y: 10 }],
    [...source.points, { id: "p1", x: 15, y: 10 }],
  ]) {
    const graph = {
      ...board.graph,
      nodes: {
        ...board.graph.nodes,
        [run.node.id]: {
          ...board.graph.nodes[run.node.id]!,
          inputs: { ...run.node?.inputs, points },
        },
      },
    };
    assert.throws(() => routeBoard(graph, { layers: ["F.Cu"] }), /run point/);
    const projection = projectPcbToThreeD(graph);
    assert.ok(projection.conductors.refusals.length > 0);
  }
});

test("declaring a run contact refuses near, wrong-layer, missing, and ambiguous identity before mutation", () => {
  const board = projectBoard(unrouted());
  const net = board.ensureNet("SIGNAL");
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    net,
  );
  const run = readConductors(board.graph)[0]!;
  for (const [id, point, x, layer] of [
    [run.node.id, "p1", 15.02, "F.Cu"], // 20 µm: past the 10 µm a contact allows
    [run.node.id, "p1", 15, "B.Cu"],
    [run.node.id, "missing", 15, "F.Cu"],
    ["absent", "p1", 15, "F.Cu"],
  ]) {
    const before = board.graph;
    assert.throws(
      () =>
        board.addRun(
          [
            { x: Number(x), y: 10 },
            { x: 20, y: 10 },
          ],
          0.2,
          String(layer),
          net,
          [{ point: 0, contact: { kind: "run", id: String(id), point: String(point) } }],
        ),
      /run point/,
    );
    assert.equal(board.graph, before);
  }
  // 8.3 µm: what Freerouting leaves between a track and its stub (Cam-001's base board), and what a KiCad import
  // admits as one point. A contact declared there lands, and the ratsnest reads it.
  board.addRun(
    [
      { x: 15.0059, y: 10.0059 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    net,
    [{ point: 0, contact: { kind: "run", id: run.node.id, point: "p1" } }],
  );
  assert.equal(board.routingTopology().points.length > 0, true);
});

test("an ambiguous source point refuses native topology and lowering without retargeting its contact", () => {
  const routed = routeBoard(unrouted(), { layers: ["F.Cu"] }).graph;
  const run = readConductors(routed)[0]!;
  assert.ok(run.params.kind === "run");
  const graph = {
    ...routed,
    nodes: {
      ...routed.nodes,
      [run.node.id]: {
        ...run.node,
        inputs: {
          ...run.node.inputs,
          points: [...run.params.points, { ...run.params.points[0]! }],
        },
      },
    },
  };
  assert.throws(() => routeBoard(graph, { layers: ["F.Cu"] }), /ambiguous|unique/);
  assert.ok(projectPcbToThreeD(graph).conductors.refusals.length > 0);
});

test("the router declares a three-run junction without rebinding an occupied source point", () => {
  const board = projectBoard(unrouted());
  const net = board.ensureNet("SIGNAL");
  for (const points of [
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    [
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ],
    [
      { x: 15, y: 10 },
      { x: 15, y: 12 },
    ],
  ])
    board.addRun(points, 0.2, "F.Cu", net);
  const result = routeBoard(board.graph, { layers: ["F.Cu"] });
  assert.equal(result.unrouted.length, 0);
  assert.equal(result.connections, 0, "three runs meeting at one point are joined where they are drawn");
  assert.deepEqual(projectPcbToThreeD(result.graph).conductors.refusals, []);
  assert.equal(routeBoard(result.graph, { layers: ["F.Cu"] }).connections, 0);
});

test("a stranded source binding does not hide the target run's unbound diagnostic", () => {
  const board = projectBoard(unrouted());
  const net = board.ensureNet("SIGNAL");
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    net,
  );
  const target = readConductors(board.graph)[0]!;
  board.addRun(
    [
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    net,
    [{ point: 0, contact: { kind: "run", id: target.node.id, point: "p1" } }],
  );
  const source = readConductors(board.graph)[1]!;
  const projection = projectPcbToThreeD(board.graph);
  const trace = projection.document.features[`cu_${source.node.id}`]!;
  assert.ok(trace.type === "pcbTrace");
  const changed = {
    ...projection.document,
    features: {
      ...projection.document.features,
      [trace.id]: { ...trace, path: { ...trace.path, points: trace.path.points.slice(1) } },
    },
  };
  assert.ok(ratsnestDiff(board.graph, changed).unbound.includes(`cu_${target.node.id}`));
});

test("mixed anonymous and named points lower with distinct identities and their original coordinates", () => {
  const board = projectBoard(unrouted());
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    board.ensureNet("SIGNAL"),
  );
  const run = readConductors(board.graph)[0]!;
  const graph = {
    ...board.graph,
    nodes: {
      ...board.graph.nodes,
      [run.node.id]: {
        ...run.node,
        inputs: {
          ...run.node.inputs,
          points: [
            { x: 10, y: 10 },
            { id: "p0", x: 15, y: 10 },
          ],
        },
      },
    },
  };
  const projection = projectPcbToThreeD(graph);
  assert.deepEqual(projection.conductors.refusals, []);
  const sketch = projection.document.features[`s_cu_${run.node.id}`]!;
  assert.ok(sketch.type === "sketch");
  assert.equal(new Set(sketch.sketch.pointOrder).size, 2);
  assert.deepEqual(
    sketch.sketch.pointOrder.map((id) => sketch.sketch.points[id]!.x),
    [10, 15],
  );
});

test("explicit source declarations refuse an unnamed point before storing a positional binding", () => {
  const board = projectBoard(unrouted());
  board.addRun(
    [
      { x: 10, y: 10 },
      { x: 15, y: 10 },
    ],
    0.2,
    "F.Cu",
    board.ensureNet("SIGNAL"),
  );
  const run = readConductors(board.graph)[0]!;
  const graph = {
    ...board.graph,
    nodes: {
      ...board.graph.nodes,
      [run.node.id]: {
        ...run.node,
        inputs: {
          ...run.node.inputs,
          points: [
            { x: 10, y: 10 },
            { x: 15, y: 10 },
          ],
        },
      },
    },
  };
  const unnamed = projectBoard(graph);
  assert.throws(
    () =>
      unnamed.declareRunContacts(run.node.id, [
        { point: 0, contact: { kind: "pad", id: unnamed.footprints()[0]!.pads[0]!.id } },
      ]),
    /stable.*identity/,
  );
  assert.equal(unnamed.graph, graph);
});

test("authored arc endpoint contacts survive a save and reopen", () => {
  const board = projectBoard(unrouted());
  const pads = board.footprints().flatMap((fp) => fp.pads);
  assert.equal(typeof board.addArc, "function", "native board must author exact circular copper");
  board.addArc(
    [
      { x: 10, y: 10 },
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    0.25,
    "F.Cu",
    pads[0]!.net,
    pads.map((pad, i) => ({ point: i * 2, contact: { kind: "pad" as const, id: pad.id } })),
  );
  for (const graph of [board.graph, reopenEda(board.graph)]) {
    const arc = readConductors(graph).find((c) => c.params.kind === "arc")!;
    assert.equal(arc.params.kind, "arc");
    if (arc.params.kind !== "arc") throw new Error("arc lost");
    assert.equal(arc.params.terminals?.length, 2);
    const projection = projectPcbToThreeD(graph);
    assert.deepEqual(projection.conductors.refusals, []);
    assert.equal(ratsnestDiff(graph, projection.document).airwires.length, 0);
  }
});

test("arc middle junctions are authored identities and retain dependency direction through a save", () => {
  const board = projectBoard(unrouted());
  const pads = board.footprints().flatMap((fp) => fp.pads);
  board.addArc(
    [
      { x: 10, y: 10 },
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    0.25,
    "F.Cu",
    pads[0]!.net,
    [{ point: 0, contact: { kind: "pad", id: pads[0]!.id } }],
  );
  const arc = readConductors(board.graph)[0]!;
  board.addRun(
    [
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    0.2,
    "F.Cu",
    pads[0]!.net,
    [
      { point: 0, contact: { kind: "run", id: arc.node.id, point: "p1" } },
      { point: 1, contact: { kind: "pad", id: pads[1]!.id } },
    ],
  );
  for (const graph of [board.graph, reopenEda(board.graph)]) {
    const projected = projectPcbToThreeD(graph);
    assert.deepEqual(projected.conductors.refusals, []);
    assert.equal(ratsnestDiff(graph, projected.document).airwires.length, 0);
    const middle = projectBoard(graph)
      .routingTopology()
      .points.find((p) => p.at.x === 15 && p.at.y === 15);
    assert.equal(middle?.contact?.kind, "run");
  }
});

test("arc creation refuses collinear and nonfinite triples without modifying the graph", () => {
  const board = projectBoard(unrouted());
  const graph = board.graph;
  for (const points of [
    [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 10, y: 0 },
    ],
    [
      { x: NaN, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 0 },
    ],
    [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
      { x: 0, y: 0 },
    ],
  ] as const) {
    assert.throws(() => board.addArc(points, 0.2, "F.Cu", 0));
    assert.equal(board.graph, graph);
  }
});

test("an arc whose ends are in the pads of its net routes them where it is drawn", () => {
  const board = projectBoard(unrouted());
  const net = board.footprints()[0]!.pads[0]!.net;
  board.addArc(
    [
      { x: 10, y: 10 },
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    0.25,
    "F.Cu",
    net,
  );
  const routed = routeBoard(board.graph, { layers: ["F.Cu"] });
  assert.equal(routed.unrouted.length, 0);
  assert.equal(routed.connections, 0);
  assert.deepEqual(projectPcbToThreeD(routed.graph).conductors.refusals, []);
});

test("the router's path keeps clearance from another net's circular copper", async () => {
  const board = projectBoard(unrouted());
  board.addArc(
    [
      { x: 10, y: 10 },
      { x: 15, y: 15 },
      { x: 20, y: 10 },
    ],
    0.25,
    "F.Cu",
    board.footprints()[0]!.pads[0]!.net,
  );
  const route = routePath(
    board,
    { x: 15, y: 12 },
    { x: 15, y: 18 },
    { layer: "F.Cu", width: 0.2, clearance: 0.2, grid: 0.1, net: 0 },
  );
  assert.equal(route.ok, true);
  for (let i = 1; i < route.path.length; i++) {
    const a = route.path[i - 1]!,
      b = route.path[i]!;
    for (let k = 0; k <= 100; k++) {
      const x = a.x + ((b.x - a.x) * k) / 100,
        y = a.y + ((b.y - a.y) * k) / 100;
      if (y >= 10)
        assert.ok(
          Math.abs(Math.hypot(x - 15, y - 10) - 5) >= 0.425 - 0.015,
          `route crossed the analytic copper clearance at ${x},${y}`,
        );
    }
  }
});
