// The Draw shape <-> substrate geometry boundary.
//
// Draw's stored `SubPath` calls its segment list `segs`; `@commandagi/2d-core` calls it `segments`.
// One field, one name, and the reason Draw has not simply adopted the substrate's is that `segs` is
// the name every drawing holds. So the two converters below are the boundary, and
// this file exists because the failure mode of getting it wrong is invisible: `addShape` takes loose
// params, so handing a substrate subpath straight in typechecks and produces a path that renders as
// nothing.
import assert from "node:assert/strict";
import test from "node:test";

import { parseSvgPath } from "@commandagi/2d-core/2d/svgPath";
import { fromGeometrySubPath, toScenePath } from "./scene.js";
import type { SubPath } from "./types.js";

test("a substrate subpath becomes a Draw subpath with SEGS, not segments", () => {
  const { path, issues } = parseSvgPath("M0 0 L10 0 C15 0 20 5 20 10 Z");
  assert.deepEqual(issues, []);
  const sub = path.subpaths.map(fromGeometrySubPath);
  assert.equal(sub.length, 1);
  assert.equal(sub[0]!.segs.length, 2, "the segments survived the rename");
  assert.equal((sub[0]! as unknown as { segments?: unknown }).segments, undefined);
  assert.equal(sub[0]!.closed, true);
  assert.deepEqual(sub[0]!.segs[1]!.c1, { x: 15, y: 0 }, "and the handles came with them");
});

test("the two converters are inverses, so an SVG import round-trips to the same geometry", () => {
  const d = "M5 5 L20 5 Q30 5 30 15 L30 30 Z M40 40 L50 50";
  const parsed = parseSvgPath(d).path;
  const drawSubpaths: SubPath[] = parsed.subpaths.map(fromGeometrySubPath);
  const back = toScenePath({ subpaths: drawSubpaths } as never);
  assert.deepEqual(back, parsed);
});

test("SVG import now understands an arc, which Draw's own parser never did", () => {
  // The private parser this replaced handled M/L/H/V/C/S/Q/Z and silently dropped `A` — so an SVG
  // with a rounded corner imported as a shape with a piece missing, and nothing said so.
  const { path, issues } = parseSvgPath("M0 0 A50 50 0 0 1 100 0 Z");
  assert.deepEqual(issues, []);
  const segs = path.subpaths[0]!.segments;
  assert.ok(segs.length >= 2, `the arc became curve segments (${segs.length})`);
  assert.ok(
    segs.every((s, i) => (i === segs.length - 1 ? true : s.c1 && s.c2)),
    "and they are curves, not chords",
  );
});
