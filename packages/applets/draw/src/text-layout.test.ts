// Character and Paragraph reach the one text layout: a `text` node's leading, tracking, kerning, indents and
// paragraph spacing, as the scene's layout plan places its lines.
import assert from "node:assert/strict";
import test from "node:test";
import { walkScene } from "@commandagi/2d-core/2d/scene";
import { addDrawNode, appendGroup, compositeId, createDrawGraph, evaluateDrawGraph } from "./graph/document.js";
import { compileScene } from "./scene.js";

function layoutOf(params: Record<string, unknown>) {
  let graph = createDrawGraph({ width: 400, height: 400, background: "none" });
  const t = addDrawNode(graph, "text", { x: 0, y: 0, family: "Helvetica", size: 100, ...params });
  graph = appendGroup(t.graph, [t.id]).graph;
  const id = compositeId(graph);
  const scene = compileScene(graph, evaluateDrawGraph(graph, { sceneOnly: true }), id);
  const node = [...walkScene(scene.nodes)].map((w) => w.node).find((n) => n.kind === "text");
  assert.ok(node && node.kind === "text");
  return node.layout;
}

test("leading, indents and paragraph spacing place the lines (Helvetica 100 px: a = 55.6, space = 27.8)", () => {
  const plan = layoutOf({ text: "a a a\na", w: 230, leading: 150, indentLeft: 10, indentRight: 20, indentFirst: 30, spaceBefore: 7, spaceAfter: 5 });
  assert.deepEqual(plan.lines.map((l) => l.x), [40, 10, 40]);
  assert.deepEqual(plan.lines.map((l) => l.y), [0, 150, 312]);
});

test("tracking is 1/1000 em between glyphs; kerning none is carried to the layout", () => {
  const plan = layoutOf({ text: "aa", tracking: 100, kerning: "none" });
  const g = plan.lines[0]!.runs[0]!.glyphs;
  assert.ok(Math.abs(g[1]!.x - (55.6 + 10)) < 1e-6, `second glyph at ${g[1]!.x}`);
  assert.equal(plan.lines[0]!.runs[0]!.style.kerning, "none");
});
