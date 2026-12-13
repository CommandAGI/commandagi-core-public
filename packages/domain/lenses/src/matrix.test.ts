// The matrix lens as a scene. Cell geometry is asserted against the GRID'S OWN definition — column c
// starts at `gutter + c * cell` and every cell is `cell - 1` on a side — restated from that rule rather
// than read off the compiler's output.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { multiply, rotation, translation } from "@commandagi/2d-core/2d/geometry";
import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import { compileMatrixScene, matrixLayout, matrixRange, matrixRatio, parseMatrix } from "./matrix.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const W = 400;
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: { width: W, height: matrixLayout(W, 3, 3).height },
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const V3 = [
  [1, 0.5, 0],
  [0.5, 1, 0.25],
  [0, 0.25, 1],
];

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);

test("every alias a saved document may use is still read", () => {
  for (const key of ["values", "matrix", "data"]) {
    assert.deepEqual(parseMatrix({ [key]: [[1, 2]] })!.values, [[1, 2]]);
  }
  // Row names come from `rows`, column names from `cols` or `columns`, and a single `labels` serves
  // BOTH axes — which is what makes a symmetric correlation matrix cheap to write.
  assert.deepEqual(parseMatrix({ values: [[1, 2]], rows: ["r"], cols: ["a", "b"] })!.cols, ["a", "b"]);
  assert.deepEqual(parseMatrix({ values: [[1, 2]], columns: ["a", "b"] })!.cols, ["a", "b"]);
  const both = parseMatrix({ values: [[1, 2], [3, 4]], labels: ["x", "y"] })!;
  assert.deepEqual([both.rows, both.cols], [["x", "y"], ["x", "y"]]);
  // A missing name is its 1-based position, and an object name comes from its `label`.
  assert.deepEqual(parseMatrix({ values: [[1, 2]] })!.cols, ["1", "2"]);
  assert.deepEqual(parseMatrix({ values: [[1]], rows: [{ label: "R" }] })!.rows, ["R"]);

  assert.equal(parseMatrix({}), null);
  assert.equal(parseMatrix({ values: [] }), null);
  assert.equal(parseMatrix({ values: [1, 2] }), null, "rows must be arrays");
});

test("a hole and a zero are different facts, and the grid keeps them apart", () => {
  // A ragged row and a non-numeric cell are both "no measurement here", which the parse marks NaN…
  const parsed = parseMatrix({ values: [[1, "n/a"], [2]] })!;
  assert.equal(parsed.cols.length, 2);
  assert.ok(Number.isNaN(parsed.values[0]![1]!));
  assert.equal(parsed.values[1]!.length, 1);

  // …and the scene draws in the panel shade rather than at the ramp's zero end.
  const scene = compileMatrixScene({
    data: { values: [[1, "n/a"], [2, 0]] },
    extent: { width: W, height: matrixLayout(W, 2, 2).height },
    palette: DEFAULT_LENS_PALETTE,
  })!;
  const cells = childrenOf(find(scene.nodes, "cells"));
  const fillOf = (id: string) => {
    const n = cells.find((c) => c.id === id)!;
    return n.kind === "path" && n.fill?.kind === "solid" ? n.fill.color : null;
  };
  assert.notDeepEqual(fillOf("cell-0-1"), fillOf("cell-1-1"), "a hole is not the same shade as a zero");
});

test("a cell sits where the grid's own arithmetic puts it", () => {
  const geom = matrixLayout(W, 3, 3);
  // Restated from the rule: a 22% gutter clamped to 40..120, then whatever square fits the rest.
  assert.equal(geom.gutterL, Math.min(120, Math.max(40, W * 0.22)));
  assert.equal(geom.cell, Math.max(6, Math.floor((W - geom.gutterL - 6) / 3)));
  assert.equal(geom.height, 26 + 3 * geom.cell + 8);

  const cells = childrenOf(find(compileMatrixScene(input({ values: V3 }))!.nodes, "cells"));
  assert.equal(cells.length, 9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      const n = cells.find((x) => x.id === `cell-${r}-${c}`)!;
      assert.equal(n.kind, "path");
      if (n.kind !== "path") continue;
      const sp = n.path.subpaths[0]!;
      assert.ok(Math.abs(sp.start.x - (geom.gutterL + c * geom.cell)) < 1e-9, `x ${r},${c}`);
      assert.ok(Math.abs(sp.start.y - (26 + r * geom.cell)) < 1e-9, `y ${r},${c}`);
      // The 1px short side is the grout line between cells — without it the heatmap is one blob.
      const xs = [sp.start.x, ...sp.segments.map((s) => s.to.x)];
      assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - (geom.cell - 1)) < 1e-9);
    }
});

test("the ramp is monotone in value, and a flat matrix does not divide by zero", () => {
  const range = matrixRange([[0, 1]]);
  assert.deepEqual([range.min, range.max, range.diverging], [0, 1, false]);
  assert.ok(matrixRatio(0, range) < matrixRatio(0.5, range));
  assert.ok(matrixRatio(0.5, range) < matrixRatio(1, range));

  // Every cell equal is a real input: the span is zero and the ramp must still produce a number.
  const flat = matrixRange([[7, 7], [7, 7]]);
  assert.equal(flat.max - flat.min, 0);
  assert.ok(Number.isFinite(matrixRatio(7, flat)), "a flat matrix maps to a shade, not to NaN");

  // Out-of-range values (a pinned spec.min/max) clamp rather than running off the ramp.
  const pinned = matrixRange([[0, 10]], { min: 2, max: 8 });
  assert.deepEqual([pinned.min, pinned.max], [2, 8]);
  assert.equal(matrixRatio(0, pinned), 0);
  assert.equal(matrixRatio(10, pinned), 1);
});

test("a signed range is symmetrised about zero — and encodes MAGNITUDE only", () => {
  const auto = matrixRange([[-0.4, 0.9]]);
  assert.equal(auto.diverging, true, "reaching below zero diverges by default");
  assert.deepEqual([auto.min, auto.max], [-0.9, 0.9], "symmetric, so zero is the middle of the ramp");

  // The documented consequence, stated as a test so nobody has to rediscover it: the ramp cannot tell
  // +0.9 from −0.9. That is the lens's encoding, not an accident of this port.
  assert.equal(matrixRatio(0.9, auto), matrixRatio(-0.9, auto));
  assert.ok(matrixRatio(0, auto) < matrixRatio(0.5, auto));

  // And it can be forced off, which restores a plain low→high ramp over the real extremes.
  const off = matrixRange([[-0.4, 0.9]], { diverging: false });
  assert.deepEqual([off.min, off.max], [-0.4, 0.9]);
  assert.ok(matrixRatio(-0.4, off) < matrixRatio(0.9, off));
});

test("hover and highlight are INPUTS: the marked cell gains a ring, nothing else changes", () => {
  const plain = compileMatrixScene(input({ values: V3 }))!;
  assert.equal(find(plain.nodes, "markers"), undefined);

  // The interaction contract is index-based; a cell's index is its row-major position.
  const hovered = compileMatrixScene(input({ values: V3 }, { interaction: { hover: 1 * 3 + 2 } }))!;
  assert.deepEqual(childrenOf(find(hovered.nodes, "markers")).map((n) => n.id), ["ring-1-2"]);
  assert.deepEqual(
    childrenOf(find(plain.nodes, "cells")).map((n) => n.id),
    childrenOf(find(hovered.nodes, "cells")).map((n) => n.id),
    "the grid itself is untouched",
  );

  const both = compileMatrixScene(input({ values: V3 }, { interaction: { hover: 0, highlighted: [0, 4] } }))!;
  assert.deepEqual(childrenOf(find(both.nodes, "markers")).map((n) => n.id), ["ring-0-0", "ring-1-1"]);
});

test("labels appear only when their cell can hold them, and column names are raked, not squeezed", () => {
  const geom = matrixLayout(W, 3, 3);
  assert.ok(geom.cell >= 22);
  const wide = compileMatrixScene(input({ values: V3, labels: ["a", "b", "c"] }))!;
  assert.equal(childrenOf(find(wide.nodes, "row-axis")).length, 3);
  const col0 = childrenOf(find(wide.nodes, "col-axis"))[0]!;
  assert.equal(col0.kind, "group");
  // A raked column name is a horizontal text plan under a rotated placement — not a rotated font.
  assert.deepEqual(
    col0.transform,
    multiply(translation(geom.gutterL + geom.cell / 2, 26 - 4), rotation(-Math.PI / 4)),
  );
  assert.equal(childrenOf(col0)[0]!.kind, "text");

  // Squeeze the grid until a column name would overlap its neighbour, and it is dropped.
  const many = Array.from({ length: 30 }, () => new Array(30).fill(0.5));
  const dense = compileMatrixScene({
    data: { values: many },
    extent: { width: W, height: matrixLayout(W, 30, 30).height },
    palette: DEFAULT_LENS_PALETTE,
  })!;
  assert.ok(matrixLayout(W, 30, 30).cell < 22);
  assert.equal(find(dense.nodes, "col-axis"), undefined);
});

test("a row name is right-aligned into its gutter and vertically centred on its row", () => {
  const geom = matrixLayout(W, 3, 3);
  const labels = childrenOf(find(compileMatrixScene(input({ values: V3, labels: ["a", "b", "c"] }))!.nodes, "row-axis"));
  labels.forEach((n, r) => {
    assert.equal(n.kind, "text");
    if (n.kind !== "text") return;
    assert.ok(n.layout.digest.length > 0, "a real TextLayoutPlan");
    // It ends 5px short of the grid and never crosses into it.
    assert.ok(Math.abs(n.origin.x + n.layout.width - (geom.gutterL - 5)) < 1e-9);
    const first = n.layout.lines[0]!;
    const centre = n.origin.y + first.baseline + (first.descent - first.ascent) / 2;
    assert.ok(Math.abs(centre - (26 + r * geom.cell + geom.cell / 2)) < 1e-9, "centred on the row");
  });
});

test("a grid with no columns is unreadable data, not an empty grid", () => {
  assert.equal(compileMatrixScene(input({ values: [[], []] })), null);
  assert.equal(compileMatrixScene(input({ values: V3 }, { extent: { width: 0, height: 100 } })), null);
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileMatrixScene(input({ values: V3 }, { palette: { ...DEFAULT_LENS_PALETTE, panel: "nope(" } })),
    /panel/,
  );
});
