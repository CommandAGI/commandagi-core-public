/**
 * The SVG importer, checked against GEOMETRY rather than against its own output.
 *
 * Every size assertion here has a closed form that exists outside this file — a rectangle's area is
 * `w·h`, a circle's is `πr²`, a rounded rectangle's is `w·h − (4−π)r²`, and 96 CSS pixels is one inch
 * by definition. That is the point: a test written from what the parser currently prints would lock in
 * whatever it currently gets wrong, and the two failures this importer exists to prevent (a dropped arc
 * and a mirrored part) are both invisible to a snapshot.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { importSvgParts, parsePathData, parseTransform, ringsToParts } from "./svg";
import { partArea, type Polygon } from "./nest";

const svgDoc = (body: string, attrs = 'width="100mm" height="100mm" viewBox="0 0 100 100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;

/** Bounding box of a ring — the measurement every size assertion below is phrased in. */
function bbox(poly: Polygon) {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  return {
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
    minX: Math.min(...xs),
    minY: Math.min(...ys),
  };
}

const area = (outline: Polygon, holes: Polygon[] = []) => partArea({ id: "x", outline, holes });

test("a rectangle arrives at its declared size in millimetres", () => {
  const r = importSvgParts(svgDoc('<rect x="10" y="20" width="50" height="30"/>'));
  assert.equal(r.parts.length, 1);
  assert.equal(r.assumedUnit, "mm");
  const b = bbox(r.parts[0]!.outline);
  assert.equal(Math.round(b.w), 50);
  assert.equal(Math.round(b.h), 30);
  // w·h, computed by nobody in this package.
  assert.ok(Math.abs(area(r.parts[0]!.outline) - 1500) < 1e-6);
  // Normalized to its own corner, so where it sat in the drawing is gone.
  assert.ok(Math.abs(b.minX) < 1e-9 && Math.abs(b.minY) < 1e-9);
});

test("a circle's area is πr² — the flattening error is bounded, not arbitrary", () => {
  const r = importSvgParts(svgDoc('<circle cx="50" cy="50" r="20"/>'));
  assert.equal(r.parts.length, 1);
  const a = area(r.parts[0]!.outline);
  const exact = Math.PI * 400;
  // An inscribed polygon is always SMALLER than its circle, and by a known amount: the 64-gon used
  // here loses 1 − (n/2π)·sin(2π/n) ≈ 0.16%. Asserting the direction as well as the magnitude is what
  // makes this a check on the geometry rather than a tolerance wide enough to hide a bug.
  assert.ok(a < exact, `inscribed area ${a} must be under ${exact}`);
  assert.ok((exact - a) / exact < 0.005, `error ${(exact - a) / exact} too large`);
});

test("an ARC is flattened, not dropped — a rounded rectangle keeps w·h − (4−π)r²", () => {
  const r = importSvgParts(svgDoc('<rect x="0" y="0" width="60" height="40" rx="10" ry="10"/>'));
  assert.equal(r.parts.length, 1);
  const b = bbox(r.parts[0]!.outline);
  assert.ok(Math.abs(b.w - 60) < 0.05 && Math.abs(b.h - 40) < 0.05);
  const exact = 60 * 40 - (4 - Math.PI) * 100;
  const a = area(r.parts[0]!.outline);
  assert.ok(Math.abs(a - exact) / exact < 0.005, `rounded-rect area ${a}, expected ~${exact}`);
  // The must-fail control: dropping the four arcs would leave the square, which is 85.8 mm² larger.
  assert.ok(a < 60 * 40 - 50, "the corners were not rounded at all");
});

test("an `A` command in path data draws the same circle a <circle> does", () => {
  // Two half-arcs, the canonical way a circle is written as a path.
  const d = "M 30,50 A 20 20 0 1 0 70,50 A 20 20 0 1 0 30,50 Z";
  const r = importSvgParts(svgDoc(`<path d="${d}"/>`));
  assert.equal(r.parts.length, 1);
  const a = area(r.parts[0]!.outline);
  assert.ok(Math.abs(a - Math.PI * 400) / (Math.PI * 400) < 0.01, `arc-circle area ${a}`);
  const b = bbox(r.parts[0]!.outline);
  assert.ok(Math.abs(b.w - 40) < 0.1 && Math.abs(b.h - 40) < 0.1);
});

test("arc flags may be written unseparated, as real exporters write them", () => {
  // `a20 20 0 1140 0` — the large-arc and sweep flags run into the x coordinate, which is legal path
  // data and the single most common reason a hand-rolled parser silently produces a wrong shape.
  const packed = parsePathData("M30,50a20 20 0 1140 0a20 20 0 11-40 0z", 0.05);
  const spaced = parsePathData("M 30,50 a 20 20 0 1 1 40 0 a 20 20 0 1 1 -40 0 z", 0.05);
  assert.equal(packed.length, spaced.length);
  assert.equal(packed[0]!.pts.length, spaced[0]!.pts.length);
  assert.ok(Math.abs(packed[0]!.pts[10]![0] - spaced[0]!.pts[10]![0]) < 1e-9);
});

test("the Y axis is flipped, so a part is never mirrored", () => {
  // On screen this triangle's long horizontal edge is at the TOP and its apex points DOWN. In a Y-up
  // bed frame that must still be true: the horizontal edge at max Y. Reading SVG's numbers straight
  // across would put it at min Y — a mirrored part, which cuts fine and fits nothing.
  const r = importSvgParts(svgDoc('<polygon points="0,0 10,0 0,5"/>'));
  const pts = r.parts[0]!.outline;
  assert.equal(pts.length, 3);
  assert.deepEqual(
    pts.map(([x, y]) => [Math.round(x), Math.round(y)]),
    [
      [0, 5],
      [10, 5],
      [0, 0],
    ],
  );
});

test("a subpath inside another becomes a HOLE, and one inside THAT becomes a part", () => {
  const r = importSvgParts(
    svgDoc(
      '<path d="M0,0 H60 V60 H0 Z"/>' + // outer 60×60
        '<path d="M10,10 H50 V50 H10 Z"/>' + // hole 40×40
        '<path d="M20,20 H40 V40 H20 Z"/>', // island 20×20 inside the hole
    ),
  );
  assert.equal(r.parts.length, 2);
  const [frame, island] = [...r.parts].sort((a, b) => bbox(b.outline).w - bbox(a.outline).w);
  assert.equal(frame!.holes.length, 1);
  assert.equal(island!.holes.length, 0);
  // 60² − 40² = 2000, and 20² = 400. Both are arithmetic, not this parser's opinion.
  assert.ok(Math.abs(area(frame!.outline, frame!.holes) - 2000) < 1e-6);
  assert.ok(Math.abs(area(island!.outline) - 400) < 1e-6);
});

test("rings group by containment regardless of which element drew them", () => {
  // The SAME two rings, once as two elements and once as one path with two subpaths. An importer that
  // grouped by element would answer differently for these, and real exporters emit both.
  const asTwo = importSvgParts(
    svgDoc('<path d="M0,0 H40 V40 H0 Z"/><path d="M10,10 H30 V30 H10 Z"/>'),
  );
  const asOne = importSvgParts(svgDoc('<path d="M0,0 H40 V40 H0 Z M10,10 H30 V30 H10 Z"/>'));
  assert.equal(asTwo.parts.length, 1);
  assert.equal(asOne.parts.length, 1);
  assert.equal(asTwo.parts[0]!.holes.length, 1);
  assert.equal(asOne.parts[0]!.holes.length, 1);
  assert.ok(
    Math.abs(
      area(asTwo.parts[0]!.outline, asTwo.parts[0]!.holes) -
        area(asOne.parts[0]!.outline, asOne.parts[0]!.holes),
    ) < 1e-9,
  );
});

test("a document with no physical width is read as CSS pixels, and says so", () => {
  // 96 px is one inch by definition, so a 96-unit square is 25.4 mm square. Nothing in this package
  // decides that number.
  const r = importSvgParts(
    svgDoc('<rect x="0" y="0" width="96" height="96"/>', 'viewBox="0 0 96 96"'),
  );
  assert.equal(r.assumedUnit, "px96");
  const b = bbox(r.parts[0]!.outline);
  assert.ok(Math.abs(b.w - 25.4) < 1e-6, `${b.w} mm`);
});

test("a viewBox that disagrees with the declared width sets the scale", () => {
  // 200 mm across a 100-unit viewBox: every user unit is 2 mm.
  const r = importSvgParts(
    svgDoc('<rect x="0" y="0" width="10" height="10"/>', 'width="200mm" viewBox="0 0 100 100"'),
  );
  assert.equal(r.mmPerUnit, 2);
  assert.ok(Math.abs(bbox(r.parts[0]!.outline).w - 20) < 1e-9);
});

test("scaleOverride wins over whatever the document claims", () => {
  const r = importSvgParts(svgDoc('<rect x="0" y="0" width="10" height="10"/>'), {
    scaleOverride: 3,
  });
  assert.ok(Math.abs(bbox(r.parts[0]!.outline).w - 30) < 1e-9);
  assert.equal(r.assumedUnit, "mm");
});

test("nested transforms compose, parent before child", () => {
  const r = importSvgParts(
    svgDoc(
      '<g transform="translate(10,10)"><g transform="scale(2)"><rect x="0" y="0" width="5" height="5"/></g></g>',
    ),
  );
  // scale(2) on a 5-unit square is 10 units; the translate does not change its size.
  assert.ok(Math.abs(bbox(r.parts[0]!.outline).w - 10) < 1e-9);
});

test("rotate(90 cx cy) turns geometry about the named point", () => {
  const m = parseTransform("rotate(90 10 0)");
  // (10,0) is the pivot and must not move; (20,0) swings to (10,10).
  const at = (x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const [px, py] = at(10, 0);
  assert.ok(Math.abs(px! - 10) < 1e-9 && Math.abs(py!) < 1e-9);
  const [qx, qy] = at(20, 0);
  assert.ok(Math.abs(qx! - 10) < 1e-9 && Math.abs(qy! - 10) < 1e-9, `${qx},${qy}`);
});

test("an OPEN path is a MARK, and the same path closed is an outline", () => {
  // The pair IS the control. One `Z` is the entire difference between the two documents, and it must
  // decide which of two categories the geometry lands in — a score line drawn on a part, or the cut
  // that frees it. An importer that got this wrong either loses every fold line in the file, or turns
  // one into a part with no interior that the nester then confidently places.
  const d = "M0,0 H40 V40 H0";
  const open = importSvgParts(svgDoc(`<path d="${d}"/>`));
  const closed = importSvgParts(svgDoc(`<path d="${d} Z"/>`));

  // Closed: one part, and 40² of it. Arithmetic, not this importer's opinion.
  assert.equal(closed.parts.length, 1);
  assert.equal(closed.parts[0]!.marks.length, 0);
  assert.ok(Math.abs(area(closed.parts[0]!.outline) - 1600) < 1e-6);

  // Open: no part at all — a mark has no outline, so there is nothing to nest — and it is REPORTED
  // rather than dropped, because it fell inside no part.
  assert.equal(open.parts.length, 0);
  assert.deepEqual(open.skipped, [{ what: "mark outside every part", count: 1 }]);
});

test("an open path inside a part becomes that part's mark, and never a hole", () => {
  // THE invariant this whole change exists for. A hole is removed material and the nester may place a
  // part inside it; a mark removes nothing. Nesting into a fold line puts two parts on top of each
  // other, and the layout looks BETTER for it, which is why nothing downstream would notice.
  const r = importSvgParts(
    svgDoc('<path d="M0,0 H60 V60 H0 Z"/>' + '<path d="M10,30 H50"/>'), // a fold line across it
  );
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0]!.holes.length, 0, "a score line is not a void");
  assert.equal(r.parts[0]!.marks.length, 1);
  assert.deepEqual(r.skipped, []);
  // The part's area is the whole 60² — a mark removes nothing, so it cannot change the area.
  assert.ok(Math.abs(area(r.parts[0]!.outline, r.parts[0]!.holes) - 3600) < 1e-6);

  // THE MUST-FAIL CONTROL: the same geometry CLOSED is a hole, and it does remove material.
  const control = importSvgParts(
    svgDoc('<path d="M0,0 H60 V60 H0 Z"/>' + '<path d="M10,20 H50 V40 H10 Z"/>'),
  );
  assert.equal(control.parts[0]!.holes.length, 1);
  assert.equal(control.parts[0]!.marks.length, 0);
  assert.ok(
    Math.abs(area(control.parts[0]!.outline, control.parts[0]!.holes) - (3600 - 800)) < 1e-6,
  );
});

test("a <polyline> and a <line> are marks; a <polygon> is still an outline", () => {
  const r = importSvgParts(
    svgDoc(
      '<rect x="0" y="0" width="50" height="50"/>' +
        '<polyline points="5,5 45,5 45,45"/>' +
        '<line x1="5" y1="25" x2="45" y2="25"/>',
    ),
  );
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0]!.marks.length, 2, "both open elements landed on the part");
  assert.equal(r.parts[0]!.holes.length, 0);
  // A two-point mark is legal — a straight score line is exactly two points.
  assert.ok(r.parts[0]!.marks.some((m) => m.length === 2));
});

test("a path that walks back to its start is closed; one that stops short is not", () => {
  // The tolerance is stated, not guessed: 0.05 mm by default, the same deviation the curve flattener
  // is already allowed. A 0.01 mm gap is finer than anything this importer's geometry can express, so
  // refusing to close it would reject a rectangle for a difference it invented itself.
  const near = importSvgParts(svgDoc('<path d="M0,0 H40 V40 H0 L0,0.01"/>'));
  assert.equal(near.parts.length, 1, "a 0.01 mm gap is inside the tolerance");
  assert.ok(Math.abs(area(near.parts[0]!.outline) - 1600) < 0.5);

  // The control: 2 mm is a gap a person drew on purpose, and it stays open.
  const far = importSvgParts(svgDoc('<path d="M0,0 H40 V40 H0 L0,2"/>'));
  assert.equal(far.parts.length, 0);
  assert.deepEqual(far.skipped, [{ what: "mark outside every part", count: 1 }]);
});

test("two paths with different stroke colours land on different layers", () => {
  // The whole reason the cascade is keyed by layer: colour → operation is where every laser front end
  // puts this, because it is the one place a person can set it while looking at the geometry.
  const r = importSvgParts(
    svgDoc(
      '<path d="M0,0 H10 V10 H0 Z" stroke="#F00" fill="none"/>' +
        '<path d="M20,0 H30 V10 H20 Z" stroke="rgb(0, 0, 255)"/>',
    ),
  );
  assert.equal(r.parts.length, 2);
  assert.equal(r.parts[0]!.layer, "#ff0000");
  assert.equal(r.parts[1]!.layer, "#0000ff");
  assert.notEqual(r.parts[0]!.layer, r.parts[1]!.layer);
});

test("one colour spelled three ways is ONE layer", () => {
  // The must-fail control for the test above: if normalisation did nothing, these would be three keys,
  // the operator would set "cut" on one of them, and two thirds of their red geometry would engrave.
  // `#F00`, `red` and `rgb(255,0,0)` are the same colour by the CSS spec, which is not this file.
  const r = importSvgParts(
    svgDoc(
      '<path d="M0,0 H10 V10 H0 Z" stroke="#F00"/>' +
        '<path d="M20,0 H30 V10 H20 Z" stroke="red"/>' +
        '<path d="M40,0 H50 V10 H40 Z" style="stroke:rgb(255,0,0)"/>',
    ),
  );
  assert.equal(r.parts.length, 3);
  assert.deepEqual(
    r.parts.map((p) => p.layer),
    ["#ff0000", "#ff0000", "#ff0000"],
  );
});

test("a hole drawn in another colour keeps its own layer; one drawn in the same colour does not", () => {
  const r = importSvgParts(
    svgDoc(
      '<path d="M0,0 H60 V60 H0 Z" stroke="#ff0000"/>' +
        '<path d="M10,10 H50 V50 H10 Z" stroke="#0000ff"/>',
    ),
  );
  assert.equal(r.parts.length, 1);
  assert.equal(r.parts[0]!.layer, "#ff0000");
  assert.equal(r.parts[0]!.pathLayers?.["hole:0"], "#0000ff");

  // The control: the same drawing in one colour stores NO per-path layer, because the part's own layer
  // already says it and the same fact spelled twice is the one that goes stale.
  const same = importSvgParts(
    svgDoc(
      '<path d="M0,0 H60 V60 H0 Z" stroke="#ff0000"/>' +
        '<path d="M10,10 H50 V50 H10 Z" stroke="#ff0000"/>',
    ),
  );
  assert.equal(same.parts[0]!.pathLayers, undefined);
});

test("with no stroke anywhere, the enclosing group names the layer", () => {
  const r = importSvgParts(
    svgDoc('<g inkscape:label="Cut through" id="layer1"><rect width="10" height="10"/></g>'),
  );
  assert.equal(r.parts[0]!.layer, "cut through");

  // A stroke on the element wins over the group's name — CSS inheritance, and the more specific claim.
  const stroked = importSvgParts(
    svgDoc('<g id="engrave"><rect width="10" height="10" stroke="#00ff00"/></g>'),
  );
  assert.equal(stroked.parts[0]!.layer, "#00ff00");
});

test("fill is not consulted: an unfilled closed ring is still a cut outline", () => {
  // A cut file is normally drawn as hairlines with no fill. Reading `fill="none"` as "not a part" would
  // reject the entire normal case.
  const r = importSvgParts(svgDoc('<rect width="30" height="20" fill="none" stroke="#000"/>'));
  assert.equal(r.parts.length, 1);
  assert.ok(Math.abs(area(r.parts[0]!.outline) - 600) < 1e-6);
});

test("<defs> and <text> contribute no geometry", () => {
  const r = importSvgParts(
    svgDoc(
      '<defs><rect x="0" y="0" width="90" height="90"/></defs>' +
        '<text x="5" y="5">cut me</text>' +
        '<rect x="0" y="0" width="10" height="10"/>',
    ),
  );
  assert.equal(r.parts.length, 1);
  assert.ok(Math.abs(bbox(r.parts[0]!.outline).w - 10) < 1e-9);
  assert.deepEqual(r.skipped, [{ what: "text", count: 1 }]);
});

test("an unknown transform function fails loudly rather than displacing geometry", () => {
  assert.throws(() => parseTransform("warp(3)"), /unsupported transform/);
});

test("a document with no <svg> element is an error, not an empty import", () => {
  assert.throws(() => importSvgParts("<html><body>nope</body></html>"), /no <svg> element/);
});

test("ringsToParts drops degenerate rings instead of nesting against them", () => {
  const { parts } = ringsToParts([
    {
      closed: true,
      pts: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    },
    // Zero area: three collinear points. It contains nothing and is contained by nothing meaningful.
    {
      closed: true,
      pts: [
        [1, 1],
        [2, 1],
        [3, 1],
      ],
    },
  ]);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]!.holes.length, 0);
  assert.equal(parts[0]!.marks.length, 0);
});

test("a mark inside a window goes to the ISLAND in it, not to the frame around it", () => {
  // Containment depth, applied to marks the same way it is applied to holes. The frame contains the
  // island, so "innermost containing outline" is the island — and a fold line engraved on the island
  // must travel with the island when the nester moves it, not with the frame.
  const { parts, orphanMarks } = ringsToParts([
    {
      closed: true,
      pts: [
        [0, 0],
        [60, 0],
        [60, 60],
        [0, 60],
      ],
    },
    {
      closed: true,
      pts: [
        [10, 10],
        [50, 10],
        [50, 50],
        [10, 50],
      ],
    }, // the window (a hole of the frame)
    {
      closed: true,
      pts: [
        [20, 20],
        [40, 20],
        [40, 40],
        [20, 40],
      ],
    }, // the island inside it
    {
      closed: false,
      pts: [
        [25, 30],
        [35, 30],
      ],
    }, // a score line on the island
  ]);
  assert.equal(orphanMarks.length, 0);
  const frame = parts.find((p) => p.outline.length && bbox(p.outline).w === 60)!;
  const island = parts.find((p) => bbox(p.outline).w === 20)!;
  assert.equal(frame.marks.length, 0);
  assert.equal(island.marks.length, 1);
});
