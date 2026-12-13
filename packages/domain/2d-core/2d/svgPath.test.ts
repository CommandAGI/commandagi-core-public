// SVG path data -> Path. Asserted against things that are NOT this implementation:
//
//   - the SVG 1.1 grammar and its stated semantics (8.3.x, and F.6.5 for arcs);
//   - the exact quadratic->cubic degree-elevation identity, re-derived here from the QUADRATIC's own
//     formula, so the test does not agree with the parser by construction;
//   - a circle's own equation, for the arc conversion;
//   - and the round trip through `pathData()`, the emitter this is the inverse of.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { parseSvgPath } from "./svgPath.js";
import { pathBounds, type Path, type Vec2 } from "./geometry.js";
import { pathData } from "./backends/svg.js";

const near = (a: number, b: number, why: string, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `${why}: ${a} != ${b}`);

/** A cubic evaluated by Bernstein form — independent of anything in the parser. */
const cubicAt = (p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, t: number): Vec2 => {
  const u = 1 - t;
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return {
    x: k[0]! * p0.x + k[1]! * c1.x + k[2]! * c2.x + k[3]! * p3.x,
    y: k[0]! * p0.y + k[1]! * c1.y + k[2]! * c2.y + k[3]! * p3.y,
  };
};

test("the basic commands, absolute and relative, land where the grammar says", () => {
  const { path, issues } = parseSvgPath("M10 20 L30 20 H50 V60 Z");
  assert.deepEqual(issues, []);
  assert.equal(path.subpaths.length, 1);
  const sp = path.subpaths[0]!;
  assert.deepEqual(sp.start, { x: 10, y: 20 });
  assert.deepEqual(
    sp.segments.map((s) => s.to),
    [
      { x: 30, y: 20 },
      { x: 50, y: 20 },
      { x: 50, y: 60 },
    ],
  );
  assert.equal(sp.closed, true);

  // The same shape, relative.
  const rel = parseSvgPath("m10 20 l20 0 h20 v40 z").path.subpaths[0]!;
  assert.deepEqual(rel.segments.map((s) => s.to), sp.segments.map((s) => s.to));
});

test("extra pairs after a moveto are LINES, not more movetos", () => {
  // SVG 8.3.2, and the single most common way a hand-rolled parser is wrong: it produces one subpath
  // of three lines, not four separate subpaths.
  const { path } = parseSvgPath("M0 0 10 0 10 10 0 10 Z");
  assert.equal(path.subpaths.length, 1);
  assert.equal(path.subpaths[0]!.segments.length, 3);
});

test("after a Z the current point is the subpath's START, not the last point drawn", () => {
  // `l5 0` after the Z draws from (0,0) — where the Z returned to — reaching (5,0). A parser that
  // keeps the pre-Z point draws from (10,10) instead and lands at (15,10). Silent, and wrong.
  const { path } = parseSvgPath("M0 0 L10 0 L10 10 Z l5 0");
  assert.equal(path.subpaths.length, 2);
  assert.deepEqual(path.subpaths[1]!.start, { x: 0, y: 0 });
  assert.deepEqual(path.subpaths[1]!.segments[0]!.to, { x: 5, y: 0 });
});

test("a quadratic becomes the SAME curve, not an approximation of it", () => {
  // Degree elevation is exact, so the cubic must agree with the QUADRATIC's own formula at every t.
  const p0 = { x: 0, y: 0 };
  const q = { x: 40, y: 80 };
  const p2 = { x: 80, y: 0 };
  const seg = parseSvgPath(`M0 0 Q40 80 80 0`).path.subpaths[0]!.segments[0]!;
  assert.ok(seg.c1 && seg.c2, "Q produced a cubic");
  for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    const u = 1 - t;
    const want = {
      x: u * u * p0.x + 2 * u * t * q.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * q.y + t * t * p2.y,
    };
    const got = cubicAt(p0, seg.c1!, seg.c2!, seg.to, t);
    near(got.x, want.x, `x at t=${t}`);
    near(got.y, want.y, `y at t=${t}`);
  }
});

test("S and T reflect only after a matching command — otherwise the handle is the current point", () => {
  // SVG 8.3.6: "if the previous command was not a C/S, assume the first control point is coincident
  // with the current point". Reflecting unconditionally bends the curve the wrong way, smoothly, so
  // nothing looks broken enough to investigate.
  const afterLine = parseSvgPath("M0 0 L10 0 S20 10 30 0").path.subpaths[0]!.segments[1]!;
  assert.deepEqual(afterLine.c1, { x: 10, y: 0 }, "no reflection after a line");

  const afterCubic = parseSvgPath("M0 0 C0 10 10 10 10 0 S20 -10 30 0").path.subpaths[0]!.segments[1]!;
  // Previous c2 was (10,10) and the current point is (10,0): reflected gives (10,-10).
  assert.deepEqual(afterCubic.c1, { x: 10, y: -10 }, "reflected through the current point");
});

test("an arc follows the circle it names", () => {
  // A half-circle of radius 50 from (0,0) to (100,0), sweeping downward in SVG's y-down space. Checked
  // against x^2 + y^2 = r^2 about the centre the endpoints imply — the circle's own equation, which
  // this parser plays no part in.
  const { path, issues } = parseSvgPath("M0 0 A50 50 0 0 1 100 0");
  assert.deepEqual(issues, []);
  const sp = path.subpaths[0]!;
  let p = sp.start;
  let checked = 0;
  for (const seg of sp.segments) {
    for (const t of [0.25, 0.5, 0.75]) {
      const q = cubicAt(p, seg.c1!, seg.c2!, seg.to, t);
      const r = Math.hypot(q.x - 50, q.y - 0);
      assert.ok(Math.abs(r - 50) < 0.02, `radius ${r} at t=${t}`);
      checked++;
    }
    p = seg.to;
  }
  assert.ok(checked >= 3, "the arc produced curve segments to check");
  assert.deepEqual(sp.segments.at(-1)!.to, { x: 100, y: 0 }, "and ends exactly on the endpoint");
});

test("radii too small to span the chord are scaled up, per F.6.6", () => {
  // r=1 cannot reach from (0,0) to (100,0). The spec says scale the radii up until it can — which
  // makes this a half-circle of radius 50 — rather than reject the path.
  const { path } = parseSvgPath("M0 0 A1 1 0 0 1 100 0");
  const b = pathBounds(path)!;
  near(b.width, 100, "spans the chord", 0.1);
  near(b.height, 50, "and bulges by the corrected radius", 0.1);
});

test("a degenerate radius is a straight line, by the spec", () => {
  const { path } = parseSvgPath("M0 0 A0 50 0 0 1 100 0");
  const b = pathBounds(path)!;
  near(b.height, 0, "no bulge", 1e-9);
});

test("it round-trips through the emitter it is the inverse of", () => {
  const original: Path = {
    subpaths: [
      {
        start: { x: 3.5, y: -2 },
        segments: [
          { to: { x: 40, y: 0 } },
          { c1: { x: 50, y: 10 }, c2: { x: 60, y: 20 }, to: { x: 70, y: 5 } },
          { to: { x: 10, y: 30 } },
        ],
        closed: true,
      },
      { start: { x: 0, y: 0 }, segments: [{ to: { x: 1, y: 1 } }] },
    ],
  };
  const back = parseSvgPath(pathData(original)).path;
  assert.equal(back.subpaths.length, 2);
  assert.deepEqual(back, original);
});

test("run-together and exponent number forms parse", () => {
  // `1-2` is two numbers; `.5.5` is two numbers; `1e2` is one. Every real-world SVG exporter emits at
  // least one of these, and a naive split on whitespace/comma gets all three wrong.
  const { path, issues } = parseSvgPath("M1-2 L.5.5 L1e2 3");
  assert.deepEqual(issues, []);
  assert.deepEqual(path.subpaths[0]!.start, { x: 1, y: -2 });
  assert.deepEqual(path.subpaths[0]!.segments[0]!.to, { x: 0.5, y: 0.5 });
  assert.deepEqual(path.subpaths[0]!.segments[1]!.to, { x: 100, y: 3 });
});

test("an unreadable path REPORTS rather than throws or truncates silently", () => {
  const { path, issues } = parseSvgPath("M0 0 L10 10 X9 9 L20 20");
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!.code, "unknown-command");
  assert.match(issues[0]!.detail, /"X"/);
  // The geometry before AND after the bad command survives — a named gap beats a silent stop.
  assert.deepEqual(path.subpaths[0]!.segments.map((s) => s.to), [
    { x: 10, y: 10 },
    { x: 20, y: 20 },
  ]);

  const short = parseSvgPath("M0 0 C1 1 2 2");
  assert.equal(short.issues[0]!.code, "truncated-command");
});

test("a drawing command before any moveto is reported, not dropped", () => {
  const { path, issues } = parseSvgPath("L10 10");
  assert.equal(issues[0]!.code, "implicit-moveto");
  assert.deepEqual(path.subpaths[0]!.segments[0]!.to, { x: 10, y: 10 });
});

test("arc FLAGS are single characters and may run into the number after them", () => {
  // SVG's grammar defines large-arc-flag and sweep-flag as one `0` or `1`, with no separator required
  // before what follows. `a20 20 0 1140 0` is radii 20,20, rotation 0, flags 1 and 1, then x=40. A
  // tokenizer that scans MAXIMAL numbers reads `1140` as one number and produces a completely
  // different shape — silently, with no error anywhere. Real exporters emit the packed form; this is
  // the single most common reason a hand-rolled path parser is wrong, and it is why this parser reads
  // path data with a cursor rather than a pre-tokenized array.
  const packed = parseSvgPath("M30,50a20 20 0 1140 0a20 20 0 11-40 0z");
  const spaced = parseSvgPath("M 30,50 a 20 20 0 1 1 40 0 a 20 20 0 1 1 -40 0 z");
  assert.deepEqual(packed.issues, []);
  assert.deepEqual(spaced.issues, []);
  assert.deepEqual(packed.path, spaced.path);

  // And the shape is a circle of radius 20 centred at (50,50), not whatever `1140` would have made.
  const b = pathBounds(packed.path)!;
  near(b.x, 30, "left", 0.05);
  near(b.width, 40, "width", 0.05);
  near(b.height, 40, "height", 0.05);
});

test("a flag that is not 0 or 1 is a truncated command, not a silently coerced number", () => {
  const { issues } = parseSvgPath("M0 0 A20 20 0 5 1 40 0");
  assert.equal(issues[0]!.code, "truncated-command");
});
