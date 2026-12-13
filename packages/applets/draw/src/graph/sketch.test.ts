// The SKETCH node — constrained geometry in a Draw document, on graphics' one sketch model.
//
// Expected values come from the geometry and the placement arithmetic (a 50×30 rectangle at origin
// (100, 200) with Y up occupies page y 170..200), from the solver's own contract (a rectangle
// dimensioned off a fixed corner has zero freedom) — never from a first run.
//
// Run:  node --import tsx --test src/graph/sketch.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { sketchFreedom } from "@commandagi/2d-core/sketch";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { compositeId, createDrawGraph, evaluateDrawGraph } from "./document.js";
import { describeSketch, editSketchNode } from "./sketch-edit.js";
import { readSketch, sketchPlacement, sketchToPage, pageToSketch, solveSketchNode, SKETCH_UNIT_PX } from "./sketch.js";
import { rasterSamples, rasterWidth, isVector } from "./values.js";
import { compileScene } from "../scene.js";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";

import { literals } from "@commandagi/document/graph";
function rectDoc(unit: "px" | "mm" = "px") {
  const g0 = createDrawGraph({ width: 400, height: 300 });
  return editSketchNode(g0, {
    create: { x: 100, y: 200, unit, strokeColor: "#000000", strokeWidth: 2 },
    edit: { add: [{ kind: "rect", ref: "r", x: 0, y: 0, w: 50, h: 30 }] },
  });
}

function findScene(nodes: SceneNode[], id: string): SceneNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "group") {
      const hit = findScene(n.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

test("placement maps a Y-up sketch onto the Y-down page, in the node's unit", () => {
  const pl = sketchPlacement({ x: 100, y: 200, unit: "mm", drawingScale: 0.5 });
  assert.equal(pl.pxPerUnit, (96 / 25.4) * 0.5, "a 1:2 drawing in mm");
  const p = sketchToPage(pl, { x: 10, y: 10 });
  assert.ok(Math.abs(p.x - (100 + 10 * pl.pxPerUnit)) < 1e-9);
  assert.ok(Math.abs(p.y - (200 - 10 * pl.pxPerUnit)) < 1e-9, "sketch +y is page -y");
  const back = pageToSketch(pl, p);
  assert.ok(Math.abs(back.x - 10) < 1e-9 && Math.abs(back.y - 10) < 1e-9);
  assert.equal(SKETCH_UNIT_PX.in, 96, "the CSS reference pixel");
});

test("a sketch node evaluates to its geometry in page px and carries graphics' own drawing", () => {
  const { graph, nodeId, errors, ids } = rectDoc();
  assert.deepEqual(errors, []);
  assert.ok(ids["r.l0"] && ids["r.p2"], "compound refs name their parts");
  const res = evaluateDrawGraph(graph);
  assert.deepEqual(res.errors, {});
  const b = res.nodeBounds[nodeId]!;
  assert.deepEqual([b.x, b.y, b.w, b.h], [100, 170, 50, 30]);
  const v = res.outputs[nodeId]!.out;
  assert.ok(isVector(v as never) && (v as { scene?: SceneNode }).scene, "the value carries the fragment");
  const fragment = (v as { scene: SceneNode }).scene;
  assert.deepEqual(fragment.transform, [1, 0, 0, 1, 100, 200]);
  // The fragment is graphics' sketchToScene2D output: its four geometric constraints each draw a glyph.
  const glyphs = findScene([fragment], `${nodeId}/glyphs`);
  assert.ok(glyphs && glyphs.kind === "group" && glyphs.children.length === 4, "H,V,H,V glyphs");
  // And the page compiler composes it in, rather than redrawing the shapes.
  const scene = compileScene(graph, res, compositeId(graph));
  assert.ok(findScene(scene.nodes, `${nodeId}/sketch`), "the page scene holds the sketch fragment");
});

test("the rasterized page shows the sketch where the placement puts it (the evaluator's render path)", () => {
  const { graph } = rectDoc();
  const res = evaluateDrawGraph(graph);
  const px = res.scene!;
  const w = rasterWidth(px);
  const data = rasterSamples(px);
  const lum = (x: number, y: number) => {
    const i = (Math.round(y) * w + Math.round(x)) * 4;
    return (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
  };
  assert.ok(lum(125, 200) < 0.6, "the bottom edge (sketch y=0) is drawn at page y=200");
  assert.ok(lum(125, 170) < 0.6, "the top edge (sketch y=30) is drawn at page y=170");
  assert.ok(lum(125, 185) > 0.95, "the inside is the white page — no fill was asked for");
  assert.ok(lum(125, 230) > 0.95, "nothing was drawn Y-down from the origin");
});

test("dimensioned off a fixed corner, the rectangle solves to the stated size and is fully defined", async () => {
  const gcs = await createNodePlaneGcs();
  const doc = rectDoc();
  const edited = editSketchNode(doc.graph, {
    nodeId: doc.nodeId,
    edit: {
      set: [{ id: doc.ids["r.p0"]!, fixed: true }],
      constrain: [
        { kind: "distance", entities: [doc.ids["r.l0"]!], value: 60 },
        { kind: "distance", entities: [doc.ids["r.l1"]!], value: 40 },
        { kind: "distance", entities: [doc.ids["r.p0"]!, doc.ids["r.p2"]!], ref: "diag", reference: true },
      ],
    },
  });
  // Reuse the refs from the first edit: they are ids now.
  assert.deepEqual(edited.errors, []);
  const { graph, solve } = solveSketchNode(edited.graph, doc.nodeId, gcs);
  assert.equal(solve.result.status, "ok");
  assert.equal(solve.result.dof, 0);
  assert.deepEqual(solve.problems, []);
  const s = readSketch(literals(graph.nodes[doc.nodeId]).sketch);
  const p2 = s.points[doc.ids["r.p2"]!]!;
  assert.ok(Math.abs(p2.x - 60) < 1e-6 && Math.abs(p2.y - 40) < 1e-6, `p2 at (${p2.x}, ${p2.y})`);
  const diag = s.constraints[edited.ids.diag!]!;
  assert.ok(Math.abs(diag.value! - Math.hypot(60, 40)) < 1e-6, "the driven diagonal was re-measured");
  const f = sketchFreedom(s, gcs);
  for (const [id, n] of f.free) assert.equal(n, 0, `${id} is fully defined`);
  // The page follows the solve: the node is now 60×40 px.
  const b = evaluateDrawGraph(graph).nodeBounds[doc.nodeId]!;
  assert.ok(Math.abs(b.w - 60) < 1e-6 && Math.abs(b.h - 40) < 1e-6);
});

test("a conflict is named by the constraints that cause it", async () => {
  const gcs = await createNodePlaneGcs();
  const doc = rectDoc();
  const edited = editSketchNode(doc.graph, {
    nodeId: doc.nodeId,
    edit: {
      set: [{ id: doc.ids["r.p0"]!, fixed: true }],
      constrain: [
        { kind: "horizontalDistance", entities: [doc.ids["r.p0"]!, doc.ids["r.p1"]!], value: 50, ref: "a" },
        { kind: "horizontalDistance", entities: [doc.ids["r.p0"]!, doc.ids["r.p1"]!], value: 70, ref: "b" },
      ],
    },
  });
  const { solve } = solveSketchNode(edited.graph, doc.nodeId, gcs);
  assert.equal(solve.result.status, "inconsistent");
  for (const r of ["a", "b"]) assert.ok(solve.result.conflicting.includes(edited.ids[r]!), `${r} is named`);
});

test("the spec API speaks degrees, refuses what the kinds refuse, and applies the rest", () => {
  const doc = rectDoc();
  const out = editSketchNode(doc.graph, {
    nodeId: doc.nodeId,
    edit: {
      add: [{ kind: "circle", ref: "c", center: [100, 15], radius: 10 }],
      constrain: [
        { kind: "angle", entities: [doc.ids["r.l0"]!, doc.ids["r.l1"]!], value: 90, ref: "ang" },
        { kind: "tangent", entities: [doc.ids["r.l0"]!, doc.ids["r.l1"]!] },
        { kind: "radius", entities: ["c"], value: 12 },
        { kind: "horizontal", entities: ["nope"] },
      ],
      set: [{ id: "c", fixed: true }],
    },
  });
  assert.equal(out.errors.length, 3, out.errors.join("\n"));
  assert.match(out.errors[0]!, /tangent/);
  assert.match(out.errors[1]!, /"nope"/);
  assert.match(out.errors[2]!, /fixed\/x\/y apply to a point only/);
  const s = readSketch(literals(out.graph.nodes[doc.nodeId]).sketch);
  assert.ok(Math.abs(s.constraints[out.ids.ang!]!.value! - Math.PI / 2) < 1e-12, "stored in radians");
  const described = describeSketch(s).constraints.find((c) => c.id === out.ids.ang);
  assert.ok(Math.abs(described!.value! - 90) < 1e-9, "read back in degrees");
  assert.equal(s.points[out.ids["c.center"]!]!.construction, true, "a centre is a construction point");
});

test("a sketch param that is not a Sketch is an error against its node, not a blank render", () => {
  const doc = rectDoc();
  const bad = {
    ...doc.graph,
    nodes: { ...doc.graph.nodes, [doc.nodeId]: { ...doc.graph.nodes[doc.nodeId]!, inputs: { sketch: { points: 3 } } } },
  };
  const res = evaluateDrawGraph(bad);
  assert.match(res.errors[doc.nodeId] ?? "", /not a Sketch/);
});
