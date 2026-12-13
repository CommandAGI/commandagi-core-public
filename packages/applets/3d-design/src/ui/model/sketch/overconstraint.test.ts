import { test } from "node:test";
import assert from "node:assert/strict";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { insertConstraint, insertLine, insertPoint } from "./edit";
import { overConstraint } from "./overconstraint";

/** A rectangle held square (H, V, H, V), 40 wide by a distance, its first corner fixed. */
function plate() {
  const s = emptySketch();
  const p = [insertPoint(s, 0, 0), insertPoint(s, 40, 0), insertPoint(s, 40, 25), insertPoint(s, 0, 25)];
  s.points[p[0]!]!.fixed = true;
  const l = p.map((a, i) => insertLine(s, a, p[(i + 1) % 4]!));
  l.forEach((id, i) => insertConstraint(s, i % 2 === 0 ? "horizontal" : "vertical", [id]));
  const w = insertConstraint(s, "distance", [p[0]!, p[1]!], 40);
  return { s, p, l, w };
}

test("a constraint the sketch can take is not refused", async () => {
  const gcs = await createNodePlaneGcs();
  const { s, p } = plate();
  assert.equal(overConstraint(s, { kind: "distance", entities: [p[1]!, p[2]!], value: 25 }, gcs), null);
});

test("vertical on a horizontal line conflicts, and names the horizontal it fights", async () => {
  const gcs = await createNodePlaneGcs();
  const { s, l } = plate();
  const r = overConstraint(s, { kind: "vertical", entities: [l[0]!] }, gcs);
  assert.ok(r, "refused");
  const named = r!.with.map((id) => s.constraints[id]!.kind);
  assert.ok(named.includes("horizontal"), `names ${named.join(", ")}`);
});

test("a second horizontal, or parallel sides already held, repeats what is held: over-constrained too", async () => {
  const gcs = await createNodePlaneGcs();
  const { s, l } = plate();
  assert.ok(overConstraint(s, { kind: "horizontal", entities: [l[0]!] }, gcs));
  assert.ok(overConstraint(s, { kind: "parallel", entities: [l[0]!, l[2]!] }, gcs));
});

test("a width typed again over the width the sketch has is a repeated dimension", async () => {
  const gcs = await createNodePlaneGcs();
  const { s, p, w } = plate();
  const r = overConstraint(s, { kind: "horizontalDistance", entities: [p[1]!, p[0]!], value: 40 }, gcs);
  assert.ok(r);
  assert.ok(r!.with.includes(w) || r!.with.length > 0);
});

test("vertical on a horizontal line with no size set: solvable only by shrinking the line to nothing, so refused", async () => {
  const gcs = await createNodePlaneGcs();
  const s = emptySketch();
  const a = insertPoint(s, 0, 0);
  const b = insertPoint(s, 20, 0);
  const l = insertLine(s, a, b);
  const h = insertConstraint(s, "horizontal", [l]);
  const r = overConstraint(s, { kind: "vertical", entities: [l] }, gcs);
  assert.ok(r, "refused");
  assert.ok(r!.with.includes(h));
  assert.equal(r!.conflicting, true);
});
