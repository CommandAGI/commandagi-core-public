/**
 * S8: THE MOUNT BOUNDARY REFUSES WHAT IT CANNOT RESOLVE — AND ONLY THAT.
 *
 * A sketch on an UNWRAPPED domain (an atlas of flattened charts) has no single plane, so nothing that
 * projects through one plane can be resolved on it: not a pin (a model point flattened onto the sketch)
 * and not a projection (a model edge flattened onto it). The rebuild must refuse a sketch that DECLARES
 * either, by name, and must let a plain sketch through — that second half is what lets a conductor be
 * drawn on a moulded surface at all.
 *
 * The pin half of that guard never fired. It read `feature.sketch.pins`, and pins live on POINTS
 * (`SketchPoint.pin`); there is no `pins` field, so `Object.keys(undefined ?? {}).length` was 0 for every
 * sketch and a pinned sketch on an atlas solved as if its pins were ordinary points — silently no longer
 * following the model. The guard now asks graphics' mount contract, through the pin fixer that owns the
 * representation (`sketchPinFixer` → `pinnedPointIds`).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { emptySketch, type Sketch } from "@commandagi/3d-core/sketch/types";
import { barrelAtlas } from "@commandagi/3d-core/unwrap";
import type { SketchFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import { rebuild } from "./rebuild";

function sketchWith(points: Record<string, [number, number]>): Sketch {
  const s = emptySketch();
  for (const [id, [x, y]] of Object.entries(points)) {
    s.points[id] = { id, x, y };
    s.pointOrder.push(id);
  }
  return s;
}

function onAtlas(sketch: Sketch): ThreeDDocument {
  return addFeature(newDocument("atlas mount"), {
    id: "s_atlas",
    name: "s_atlas",
    type: "sketch",
    plane: { type: "unwrap", domain: barrelAtlas() },
    sketch,
  } as SketchFeature);
}

/** A solver stub that solves to what it was given, and records which points it was told to hold. */
function kernel() {
  const points = new Map<number, { x: number; y: number }>();
  const fixed: boolean[] = [];
  let next = 1;
  const gcs = {
    createGroup: () => ({}),
    addPoint2d: (_g: unknown, x: number, y: number, isFixed?: boolean) => {
      fixed.push(!!isFixed);
      const h = next++;
      points.set(h, { x, y });
      return h;
    },
    solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }),
    freeGroup: () => {},
    getPoint2d: (h: number) => points.get(h) ?? null,
  };
  return { kernel: { occ: {}, gcs } as never, fixed };
}

test("a PINNED sketch on an unwrapped domain is refused by name — and is still registered", () => {
  const s = sketchWith({ p0: [0, 15], p1: [10, 15] });
  s.points.p1!.pin = { target: { kind: "body", feature: "f_block" }, anchor: "centroid" };
  const { kernel: k, fixed } = kernel();
  const result = rebuild(onAtlas(s), k);
  assert.match(result.errors.s_atlas ?? "", /declares pinned points/);
  assert.ok((result.errors.s_atlas ?? "").includes(`"${barrelAtlas().id}"`), "the refusal names the domain");
  assert.ok(result.sketches.has("s_atlas"), "a refused pin does not erase the sketch");
  // The pinned point is still HELD (at its last resolved echo) rather than handed to the solver as free.
  assert.deepEqual(fixed, [false, true]);
});

test("a sketch with PROJECTIONS on an unwrapped domain is refused by name", () => {
  const s = sketchWith({ p0: [0, 15] });
  s.projections = { pr1: { id: "pr1", ref: { signature: { point: [0, 0, 0] } } as never } };
  s.projectionOrder = ["pr1"];
  const result = rebuild(onAtlas(s), kernel().kernel);
  assert.match(result.errors.s_atlas ?? "", /declares projected geometry/);
});

test("a plain sketch on an unwrapped domain is not refused — the atlas is a 2D domain like any other", () => {
  const result = rebuild(onAtlas(sketchWith({ p0: [0, 15], p1: [10, 15] })), kernel().kernel);
  assert.deepEqual(result.errors, {});
  assert.ok(result.sketches.has("s_atlas"));
});
