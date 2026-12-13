// A CODE BLOCK'S PORTS (docs/formats.md § code nodes): the parameters its file declares appear as typed ports on the
// block, each showing the file's default until a literal is written on the node (the port's widget) or a wire drives
// it (a wire overrides both, and the port shows the wire, not a widget).
//
// Run:  cd packages/applets/node-graph && pnpm vitest run src/ui/adapters/opgraph-code.test.ts
import assert from "node:assert/strict";
import { test } from "vitest";

import { createOpRegistry, makeCodeNode, wire, type CodeParam, type OpGraph } from "@commandagi/document/graph";
import { makeOpGraphBinding, opGraphToView } from "./opgraph";
import { drawRegistry, createDrawGraph, evaluateDrawGraph } from "@commandagi/app-draw/graph";

test("Draw graph gestures create nodes from specs and preserve a setting across wiring and unwiring", () => {
  let graph = createDrawGraph({ width: 8, height: 8 });
  const binding = makeOpGraphBinding({
    id: "draw", title: "Draw", getGraph: () => graph, registry: drawRegistry,
    mutate: (edit) => { graph = edit(graph); }, subscribe: () => () => {},
  });
  binding.addNode("rect", 10, 20);
  const rect = Object.values(graph.nodes).find((node) => node.type === "rect")!;
  assert.equal(rect.inputs.w, 200);
  assert.equal(rect.inputs.h, 120);
  binding.addNode("input", 0, 0);
  const input = Object.values(graph.nodes).find((node) => node.type === "input")!;
  binding.setParam(input.id, "value", 12);
  binding.connect({ node: input.id, socket: "out" }, { node: rect.id, socket: "w" });
  const edge = binding.getGraph().edges.find((item) => item.to.node === rect.id && item.to.socket === "w")!;
  assert.equal((evaluateDrawGraph(graph).outputs[rect.id]!.out as { shapes: unknown[] }).shapes.length, 1);
  binding.disconnect(edge.id);
  assert.equal(graph.nodes[rect.id]!.inputs.w, 200);
  binding.addNode("brush-stroke", 20, 30);
  binding.addNode("brush-stroke", 30, 40);
  const strokes = Object.values(graph.nodes).filter((node) => node.type === "brush-stroke");
  (strokes[0]!.inputs.points as unknown[]).push({ x: 1, y: 1 });
  assert.deepEqual(strokes[1]!.inputs.points, []);
  assert.equal(strokes[1]!.inputs.width, 8);
  assert.deepEqual(evaluateDrawGraph(graph).errors, {});
  const view = binding.getGraph().nodes.find((node) => node.id === rect.id)!;
  assert.equal(view.socketWidgets?.w?.kind, "number");
});

const params: Record<string, CodeParam> = {
  width: { default: 40, unit: "mm", min: 20, max: 80, label: "Width" },
  lid: { default: true },
  name: { default: "Box" },
};

test("a code block shows its file's declared parameters as typed ports with the file's defaults", () => {
  const registry = createOpRegistry();
  const graph: OpGraph = {
    id: "g",
    nodes: {
      num: { id: "num", type: "input", inputs: { value: 55 } },
      box: makeCodeNode("box", "box.part.ts", { name: "Lid box" }),
      wired: { ...makeCodeNode("wired", "box.part.ts"), inputs: { source: "box.part.ts", width: wire("num", "out") } },
    },
  };
  const view = opGraphToView(graph, registry, undefined, undefined, { codeParams: (n) => (n.inputs.source === "box.part.ts" ? params : undefined) });
  const box = view.nodes.find((n) => n.id === "box")!;
  const ports = box.inputs.filter((s) => ["width", "lid", "name"].includes(s.id));
  assert.deepEqual(ports.map((s) => [s.id, s.name, s.type, s.setting]), [
    ["width", "Width (mm)", "number", true],
    ["lid", "lid", "boolean", true],
    ["name", "name", "string", true],
  ]);
  assert.deepEqual(box.socketWidgets?.width, { kind: "number", key: "width", value: 40, label: "Width (mm)", min: 20, max: 80 }, "the default, until set");
  const nameWidget = box.socketWidgets?.name;
  assert.equal(nameWidget && "value" in nameWidget ? nameWidget.value : undefined, "Lid box", "a literal on the node overrides the default");
  assert.equal(box.socketWidgets?.lid?.kind, "toggle");
  const wired = view.nodes.find((n) => n.id === "wired")!;
  assert.ok(wired.inputs.some((s) => s.id === "width"));
  assert.equal(wired.socketWidgets?.width, undefined, "a wired port shows its wire");
  assert.ok(view.edges.some((e) => e.to.node === "wired" && e.to.socket === "width"));
  // Before the file has run, its block has only the ports written on it.
  const unrun = opGraphToView(graph, registry).nodes.find((n) => n.id === "box")!;
  assert.ok(!unrun.inputs.some((s) => s.id === "width"));
});

test("a parameter its file stopped declaring is not a port, and an edit drops the value it kept", () => {
  const registry = createOpRegistry();
  const codeParams = (node: { inputs: Record<string, unknown> }) =>
    node.inputs.source === "box.part.ts" ? params : undefined;
  const codeDroppedParams = (node: { inputs: Record<string, unknown> }) =>
    node.inputs.source === "box.part.ts" ? ["gauge"] : undefined;
  let graph: OpGraph = {
    id: "g",
    nodes: { box: makeCodeNode("box", "box.part.ts", { width: 55, gauge: 9, input: "kept" }) },
  };
  const view = opGraphToView(graph, registry, undefined, undefined, { codeParams, codeDroppedParams });
  const box = view.nodes.find((n) => n.id === "box")!;
  assert.ok(!box.inputs.some((s) => s.id === "gauge"), "a parameter the file dropped is not a port");
  assert.equal(box.socketWidgets?.gauge, undefined, "and its left-over value is not a widget");
  assert.ok(box.inputs.some((s) => s.id === "input"), "an input the file never called a parameter is still a port");
  assert.deepEqual(box.socketWidgets?.width && "value" in box.socketWidgets.width ? box.socketWidgets.width.value : undefined, 55);

  // The next edit of the graph writes the node without it: the value does not stay on the node forever.
  const binding = makeOpGraphBinding({
    id: "g",
    getGraph: () => graph,
    mutate: (fn) => {
      graph = fn(graph);
    },
    subscribe: () => () => {},
    registry,
    codeParams,
    codeDroppedParams,
  });
  binding.setParam("box", "lid", false);
  assert.equal("gauge" in graph.nodes.box!.inputs, false, "the dropped parameter's value leaves the node");
  assert.equal(graph.nodes.box!.inputs.input, "kept", "an input the file never called a parameter is untouched");
  assert.equal(graph.nodes.box!.inputs.width, 55, "a declared parameter keeps its value");
  assert.equal(graph.nodes.box!.inputs.lid, false);
  // A caller that does not know the file dropped it keeps the value as a plain port (below).
});

test("a view that does not know the file dropped a value keeps it as a plain port, so someone can remove it", () => {
  const registry = createOpRegistry();
  const graph: OpGraph = {
    id: "g",
    nodes: { box: makeCodeNode("box", "box.part.ts", { width: 70, flange: 5 }) },
  };
  const view = opGraphToView(graph, registry, undefined, undefined, { codeParams: () => ({ width: { default: 40, unit: "mm" } }) });
  const box = view.nodes.find((n) => n.id === "box")!;
  const flange = box.inputs.find((s) => s.id === "flange");
  assert.ok(flange, "without the dropped set, the left-over value still gets a port someone can remove");
  assert.equal(flange.setting, true);
  assert.deepEqual(box.socketWidgets?.flange, { kind: "number", key: "flange", value: 5, label: "flange" }, "a plain port: its own name, with no unit or range from a parameter the file no longer declares");
  assert.deepEqual(box.socketWidgets?.width, { kind: "number", key: "width", value: 70, label: "width (mm)" }, "the declared parameter keeps its unit, and the node's value wins over the file's default");
});
