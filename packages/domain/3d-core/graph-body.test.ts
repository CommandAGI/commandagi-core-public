// THE 3D DOCUMENT IS ITS GRAPH — what a `.3d.tsx` declares is one op graph (wave K). These hold:
//   • every stored `.3d.tsx` in the repository runs to a graph that opens (graph → ThreeDDocument) and that the
//     product's writer writes again, node for node;
//   • a parameter's whole-port binding is a WIRE from its input node; a dot-path binding is in the input's `drives`;
//   • a code feature is the graph's code node (its inputs are ports, and `inputs.<name>` bindings are wires);
//   • the stage graph is one `3d.graph` node; a slot 3D does not know survives; a clash of ids is refused;
//   • a body that is not a graph is refused.
//
// Run:  cd packages/domain/3d-core && node --import tsx --test graph-body.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { threeDFromGraph, threeDToGraph } from "./graph-body";
import type { ThreeDDocument } from "./types";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const PLANES = {
  plane_xy: { id: "plane_xy", name: "Top (XY)", origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], builtin: "XY" },
};

function part(extra: Partial<ThreeDDocument> = {}): ThreeDDocument {
  return {
    id: "doc_1",
    name: "Part",
    units: "mm",
    planes: structuredClone(PLANES),
    features: {
      box_1: { id: "box_1", name: "Block", type: "box", center: [0, 0, 0], size: [10, 20, 30], operation: "new" },
      cyl_1: {
        id: "cyl_1",
        name: "Bore",
        type: "cylinder",
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius: 2,
        height: 40,
        operation: "cut",
        consumes: ["box_1"],
      },
    },
    parameters: {},
    bodyMeta: {},
    ...extra,
  } as unknown as ThreeDDocument;
}

/** A run's graph without where each node was written (`meta.source`, `meta.sources`). */
function declared(graph: OpGraph): OpGraph {
  const strip = <T extends { meta?: Record<string, unknown> }>(x: T): T => {
    const { source: _s, sources: _ss, ...meta } = x.meta ?? {};
    const { meta: _m, ...rest } = x;
    return (Object.keys(meta).length ? { ...rest, meta } : rest) as T;
  };
  return { ...strip(graph), nodes: Object.fromEntries(Object.entries(graph.nodes).map(([id, n]) => [id, strip(n)])) };
}

test("every stored .3d.tsx runs to its graph, which opens and is written again node for node", () => {
  const files = execFileSync("git", ["ls-files", "*.3d.tsx"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n").filter(Boolean);
  assert.ok(files.length >= 260, `expected the seed's .3d.tsx files, found ${files.length}`);
  let wires = 0;
  let drives = 0;
  for (const rel of files) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    if (!text.trim()) continue;
    const graph = declared(runCodeSource({ path: rel.split("/").pop()!, source: text, inputs: {} }).graph);
    const doc = threeDFromGraph(graph);
    assert.deepEqual(threeDFromGraph(threeDToGraph(doc)), doc, `${rel}: the graph does not round-trip`);
    for (const node of Object.values(graph.nodes) as any[]) {
      for (const v of Object.values(node.inputs)) if ((v as any)?.wire) wires++;
      if (Array.isArray(node.inputs.drives)) drives += node.inputs.drives.length;
    }
  }
  // The code declares every parameter binding in its input's `drives` (272 when this was written); the writer makes a
  // whole-port one a wire again, which the round trip above holds.
  assert.ok(wires + drives > 200, `wires ${wires}, drives ${drives}`);
});

test("a whole-port parameter binding is a wire from the input node, the literal kept beside it", () => {
  const doc = part({
    parameters: {
      bore: { name: "bore", value: 3, unit: "mm", min: 1, max: 5, step: 0.5, comment: "the hole", bindings: [{ target: "cyl_1", field: "radius" }] },
    },
  } as Partial<ThreeDDocument>);
  const graph = threeDToGraph(doc);
  assert.deepEqual(graph.nodes.bore, {
    id: "bore",
    type: "input",
    label: "bore",
    inputs: { value: 3, unit: "mm", comment: "the hole", min: 1, max: 5, step: 0.5 },
  });
  assert.deepEqual(graph.nodes.cyl_1!.inputs.radius, { wire: { node: "bore", port: "value" }, value: 2 });
  const back = threeDFromGraph(graph);
  assert.equal((back.features.cyl_1 as any).radius, 2);
  assert.deepEqual(back.parameters.bore!.bindings, [{ target: "cyl_1", field: "radius" }]);
  assert.deepEqual(back, doc);
});

test("a dot-path binding cannot be a wire: it is written in the input's drives, in order", () => {
  const doc = part({
    parameters: {
      depth: {
        name: "depth",
        value: 30,
        bindings: [
          { target: "box_1", field: "size.2" },
          { target: "cyl_1", field: "height" },
          { target: "box_1", field: "center.2" },
        ],
      },
    },
  } as Partial<ThreeDDocument>);
  const graph = threeDToGraph(doc);
  assert.deepEqual(graph.nodes.depth!.inputs.drives, [
    { target: "box_1", field: "size.2" },
    { target: "box_1", field: "center.2" },
  ]);
  assert.deepEqual(graph.nodes.box_1!.inputs.size, [10, 20, 30], "a dot path leaves the port a literal");
  assert.deepEqual(graph.nodes.cyl_1!.inputs.height, { wire: { node: "depth", port: "value" }, value: 40 });
  // Normalization: wires come back first, then the dot paths in their written order.
  assert.deepEqual(threeDFromGraph(graph).parameters.depth!.bindings, [
    { target: "cyl_1", field: "height" },
    { target: "box_1", field: "size.2" },
    { target: "box_1", field: "center.2" },
  ]);
});

test("a code feature is the graph's code node: its inputs are ports, and inputs.<name> takes a wire", () => {
  const doc = part({
    features: {
      bracket: { id: "bracket", name: "bracket.part.ts", type: "code", source: "bracket.part.ts", inputs: { width: 60, label: "A" } },
    },
    parameters: { width: { name: "width", value: 60, bindings: [{ target: "bracket", field: "inputs.width" }] } },
  } as unknown as Partial<ThreeDDocument>);
  const graph = threeDToGraph(doc);
  assert.deepEqual(graph.nodes.bracket, {
    id: "bracket",
    type: "code",
    label: "bracket.part.ts",
    inputs: { source: "bracket.part.ts", width: { wire: { node: "width", port: "value" }, value: 60 }, label: "A" },
  });
  assert.deepEqual(threeDFromGraph(graph), doc);
  assert.throws(
    () => threeDToGraph(part({ features: { c: { id: "c", name: "c", type: "code", source: "a.ts", inputs: { source: 1 } } } } as any)),
    /input named "source"/,
  );
});

test("the stage graph is one 3d.graph node; slots are nodes; how it is viewed is meta; an unknown slot survives", () => {
  const stage = { id: "stage", nodes: { g: { id: "g", type: "group", inputs: { members: ["box_1"] } } } };
  const doc = part({
    graph: stage,
    environment: { dryBulbTemperatureK: 293.15 },
    decals: [{ id: "d1" }],
    bodyMeta: { body_a: { name: "A", visible: false } },
    isAssembly: true,
    presentation: { order: ["box_1", "cyl_1"] },
    worldObservations: { observedAt: 1, consumedBy: "nothing yet" },
  } as unknown as Partial<ThreeDDocument>);
  const graph = threeDToGraph(doc);
  assert.deepEqual(graph.nodes.graph, { id: "graph", type: "3d.graph", inputs: { value: stage } });
  assert.deepEqual(graph.nodes.environment, { id: "environment", type: "3d.environment", inputs: { dryBulbTemperatureK: 293.15 } });
  assert.deepEqual(graph.nodes.decals, { id: "decals", type: "3d.decals", inputs: { value: [{ id: "d1" }] } });
  assert.deepEqual(graph.nodes.bodyMeta, { id: "bodyMeta", type: "3d.bodyMeta", inputs: { body_a: { name: "A", visible: false } } });
  assert.deepEqual(graph.nodes.worldObservations!.inputs, { value: { observedAt: 1, consumedBy: "nothing yet" } });
  assert.deepEqual(graph.meta, { name: "Part", units: "mm", isAssembly: true, presentation: { order: ["box_1", "cyl_1"] } });
  assert.deepEqual(threeDFromGraph(graph), doc);
});

test("an id used twice is refused, naming both; two parameters on one port are refused", () => {
  assert.throws(
    () => threeDToGraph(part({ parameters: { box_1: { name: "box_1", value: 1 } } } as any)),
    /"box_1" is both parameter "box_1" and feature "box_1"/,
  );
  assert.throws(
    () => threeDToGraph(part({ features: { environment: { id: "environment", name: "e", type: "box" } }, environment: {} } as any)),
    /"environment" is both feature "environment" and the document's environment/,
  );
  assert.throws(
    () => threeDToGraph(part({ features: { plane_xy: { id: "plane_xy", name: "p", type: "box" } } } as any)),
    /"plane_xy" is both plane "plane_xy" and feature "plane_xy"/,
  );
  assert.throws(
    () =>
      threeDToGraph(
        part({
          parameters: {
            a: { name: "a", value: 1, bindings: [{ target: "cyl_1", field: "radius" }] },
            b: { name: "b", value: 2, bindings: [{ target: "cyl_1", field: "radius" }] },
          },
        } as any),
      ),
    /parameters "a" and "b" both drive cyl_1.radius/,
  );
  assert.throws(() => threeDToGraph(part({ parameters: { graph: { name: "graph", value: 1 } }, graph: { id: "s", nodes: {} } } as any)), /"graph" is both/);
});

test("a plane that materialises a datumPlane feature under its id is not written (a board's layer planes)", () => {
  const plane = { id: "layer__s__F_Cu__plane", name: "F.Cu", origin: [0, 0, 1.6], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const doc = part({
    planes: { ...structuredClone(PLANES), [plane.id]: plane },
    features: { ...part().features, [plane.id]: { id: plane.id, name: "F.Cu", type: "datumPlane", base: "plane_xy", offset: 1.6 } },
  } as any);
  const g = threeDToGraph(doc);
  assert.equal(g.nodes[plane.id]!.type, "datumPlane", "the feature is the node");
  assert.equal(g.nodes.plane_xy!.type, "plane", "a plane of its own is still written");
  const back = threeDFromGraph(threeDToGraph(doc));
  assert.equal(back.planes[plane.id], undefined, "the materialisation is derived again, not stored");
  assert.equal(back.features[plane.id]!.type, "datumPlane");
});

test("a body that is not a graph is refused; a wire from anything but an input is refused", () => {
  assert.throws(() => threeDFromGraph(part()), /the body is not a graph/);
  const graph = threeDToGraph(part());
  graph.nodes.cyl_1!.inputs.radius = { wire: { node: "box_1", port: "out" } };
  assert.throws(() => threeDFromGraph(graph), /cyl_1.radius is wired to box_1.out/);
});

test("no feature type is a document node's type", () => {
  const types = [...readFileSync(join(dirname(fileURLToPath(import.meta.url)), "types.ts"), "utf8").matchAll(/type: "([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(types.includes("box") && types.includes("code"));
  for (const t of types) assert.ok(t !== "input" && t !== "plane" && !t.startsWith("3d."), t);
});

test("a placement's quaternion turns and never scales: rounded, it is normalised; further off, it is refused (CORE-64)", () => {
  const shelf = (q: string) => `export default () => (
  <assembly name="Shelf">
    <externalPart id="upright" fileName="Upright.3d.tsx" importer="3d" operation="new" placement={{ position: [0, 0, 0], quaternion: ${q}, scale: 1 }}
      moves={[{ body: "foot", placement: { position: [0, 0, 5], quaternion: ${q}, scale: 1 } }]} />
  </assembly>
);
`;
  const open = (q: string) => threeDFromGraph(runCodeSource({ path: "Shelf.3d.tsx", source: shelf(q), inputs: {} }).graph);
  // Rounded to 6 decimals (an `at()` helper, the code write-back): 1 + 3e-7 long. Read as the 90° turn it rounds.
  const rounded = open("[0, 0, 0.707107, 0.707107]").features.upright as any;
  for (const q of [rounded.placement.quaternion, rounded.moves[0].placement.quaternion]) {
    assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-15, `|q| = ${Math.hypot(...q)}`);
    assert.ok(Math.abs(q[2] - Math.SQRT1_2) < 1e-15);
  }
  // 1.4 % long: no rotation the code states. Refused by name, never guessed.
  assert.throws(() => open("[0, 0, 0.71, 0.71]"), /upright placement: the quaternion \[0,0,0\.71,0\.71\] is 1\.00409163 long, not 1/);
  assert.throws(() => open("[0, 0, 0, 2]"), /upright placement: the quaternion \[0,0,0,2\] is 2 long/);
});
