import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "@commandagi/document/graph/mutate";
import { appendChannel, setVariadicBindings } from "@commandagi/document/graph";
import { walkScene } from "@commandagi/2d-core/2d/scene";
import {
  addDrawNode,
  appendGroup,
  appendLayer,
  compositeId,
  createDrawGraph,
  evaluateDrawGraph,
} from "./document.js";
import { compileScene } from "../scene.js";
import { isRaster } from "./values.js";

function geometry(scene: ReturnType<typeof compileScene>) {
  return [...walkScene(scene.nodes)]
    .filter(({ node }) => node.kind === "path")
    .map(({ node, worldTransform }) => ({
      path: node.kind === "path" ? node.path : null,
      worldTransform,
    }));
}

test("scene demand keeps real vector primitives identical without evaluating the unused pixel composite", () => {
  let graph = createDrawGraph({ width: 80, height: 50, background: "none" });
  const shape = addDrawNode(graph, "rect", { x: 4, y: 8, w: 20, h: 12, fill: "red" });
  graph = appendGroup(shape.graph, [shape.id]).graph;
  const before = structuredClone(graph),
    id = compositeId(graph);
  const ordinary = evaluateDrawGraph(graph);
  assert.ok(isRaster(ordinary.outputs[id]!.out as any));
  const demanded = evaluateDrawGraph(graph, { sceneOnly: true });
  assert.equal(demanded.outputs[id], undefined);
  assert.equal(demanded.scene, undefined);
  assert.ok(demanded.outputs[shape.id]);
  assert.deepEqual(
    geometry(compileScene(graph, demanded, id)),
    geometry(compileScene(graph, ordinary, id)),
  );
  assert.deepEqual(graph, before);
});

test("scene demand ignores unrelated operations, preserves transform dependencies and refuses a missing page", () => {
  let graph = createDrawGraph({ width: 30, height: 30, background: "none" });
  const primitive = appendLayer(graph, "rect", { x: 1, y: 2, w: 4, h: 6 });
  const moved = addDrawNode(primitive.graph, "transform", { x: 8, y: 11 });
  graph = connect(moved.graph, primitive.id, "out", moved.id, "in");
  graph = setVariadicBindings(graph, compositeId(graph), "layers", [{ node: moved.id, port: "out" }]);
  graph = {
    ...graph,
    nodes: { ...graph.nodes, unused: { id: "unused", type: "missing-op", inputs: {} } },
  };
  const demanded = evaluateDrawGraph(graph, { sceneOnly: true });
  assert.deepEqual(demanded.errors, {});
  assert.ok(demanded.outputs[primitive.id]);
  assert.ok(demanded.outputs[moved.id]);
  const paths = geometry(compileScene(graph, demanded, compositeId(graph)));
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.worldTransform, [1, 0, 0, 1, 8, 11]);
  assert.match(evaluateDrawGraph(graph).errors.unused!, /unknown op/);
  const missing = evaluateDrawGraph(graph, { sceneOnly: true, compositeId: "missing-page" });
  assert.match(missing.errors["missing-page"]!, /target.*missing|missing.*target/);
  const empty = evaluateDrawGraph(createDrawGraph(), { sceneOnly: true });
  assert.deepEqual(empty.errors, {});
  assert.deepEqual(empty.outputs, {});
});

test("scene demand matches the compiler's nested primitive visibility semantics", () => {
  const primitive = addDrawNode(createDrawGraph({ width: 20, height: 20 }), "rect", {
    x: 1,
    y: 2,
    w: 4,
    h: 6,
    visible: false,
  });
  const graph = appendGroup(primitive.graph, [primitive.id]).graph;
  const id = compositeId(graph);
  const ordinary = compileScene(graph, evaluateDrawGraph(graph), id);
  assert.equal(
    geometry(ordinary).length,
    1,
    "nested primitive visibility is not a layer-visibility declaration",
  );
  assert.deepEqual(
    geometry(compileScene(graph, evaluateDrawGraph(graph, { sceneOnly: true }), id)),
    geometry(ordinary),
  );
});

test("scene demand reports a recursive group before a vector consumer can compile it", () => {
  const created = addDrawNode(createDrawGraph(), "group");
  let graph = appendChannel(created.graph, created.id, "out", created.id, "children");
  graph = appendChannel(graph, created.id, "out", compositeId(graph), "layers");
  const result = evaluateDrawGraph(graph, { sceneOnly: true });
  assert.equal(result.errors[created.id], "cycle");
  assert.equal(result.outputs[created.id], undefined);
});
