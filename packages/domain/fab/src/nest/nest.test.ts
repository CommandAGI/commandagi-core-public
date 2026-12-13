/**
 * Nesting, tested against facts that are not this code's output.
 *
 * The load-bearing assertions are geometric truths a wrong implementation cannot accidentally satisfy:
 * a 100x100 sheet holds exactly four 50x50 squares and not five; two parts with a 2 mm kerf end up 2 mm
 * apart; a part larger than the sheet is reported rather than dropped. Where a number IS derived from an
 * arithmetic identity, the identity is written out rather than the answer pasted in.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { nest, partArea, placePolygon, type NestPart, type Polygon } from "./nest.js";

const rect = (w: number, h: number): Polygon => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
];

/** Do two placed outlines overlap? Axis-aligned test, which is all these fixtures need. */
function overlaps(a: Polygon, b: Polygon): boolean {
  const bb = (p: Polygon) => ({
    x0: Math.min(...p.map((q) => q[0])),
    x1: Math.max(...p.map((q) => q[0])),
    y0: Math.min(...p.map((q) => q[1])),
    y1: Math.max(...p.map((q) => q[1])),
  });
  const A = bb(a);
  const B = bb(b);
  return A.x0 < B.x1 - 1e-9 && B.x0 < A.x1 - 1e-9 && A.y0 < B.y1 - 1e-9 && B.y0 < A.y1 - 1e-9;
}

test("area is the outline minus its holes", () => {
  // Not the code's output: a 10x10 square with a 4x4 hole has 100 - 16 = 84 mm² of material.
  const part: NestPart = {
    id: "washer",
    outline: rect(10, 10),
    holes: [
      [
        [3, 3],
        [7, 3],
        [7, 7],
        [3, 7],
      ],
    ],
  };
  assert.equal(partArea(part), 100 - 16);
});

test("area does not depend on winding direction", () => {
  // An SVG exporter may wind either way. A nester that used signed area would rank a part as negative
  // and sort it last, which is a layout bug with no visible cause.
  const cw: Polygon = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
  ];
  assert.equal(partArea({ id: "a", outline: rect(10, 10) }), partArea({ id: "b", outline: cw }));
});

test("four 50mm squares fit a 100mm sheet and a fifth does not", () => {
  // The whole test: 4 x 2500 = 10000 = the sheet exactly. A correct nester places four and reports one.
  // Bounded to one sheet, because the nester spills to a second by design (see the sheet-spill test) —
  // "a fifth does not fit" is a claim about THIS sheet.
  const r = nest([{ id: "sq", outline: rect(50, 50), quantity: 5 }], {
    widthMm: 100,
    heightMm: 100,
  }, { maxSheets: 1 });
  assert.equal(r.placements.length, 4);
  assert.equal(r.sheets, 1);
  assert.deepEqual(r.unplaced, [{ partId: "sq", quantity: 1 }]);
  // Utilization is exactly 1: the parts tile the sheet with no kerf and no spacing.
  assert.ok(Math.abs(r.utilization[0]! - 1) < 1e-9, `utilization was ${r.utilization[0]}`);

  // And they really do not overlap.
  const placed = r.placements.map((p) => placePolygon(rect(50, 50), p));
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      assert.ok(!overlaps(placed[i]!, placed[j]!), `placement ${i} overlaps ${j}`);
    }
  }
});

test("kerf reserves material on BOTH sides, so neighbours end up a full kerf apart", () => {
  // Two 10mm squares with a 2mm kerf: each is dilated by 1mm, so the gap between their outlines is 2mm.
  // A nester that applied the kerf once would leave them 1mm apart and the beams would eat into both.
  const r = nest([{ id: "sq", outline: rect(10, 10), quantity: 2 }], {
    widthMm: 100,
    heightMm: 12,
  }, { kerfMm: 2, resolutionMm: 0.5, rotations: [0] });
  assert.equal(r.placements.length, 2);
  const xs = r.placements.map((p) => p.x).sort((a, b) => a - b);
  const gap = xs[1]! - (xs[0]! + 10);
  assert.ok(gap >= 2 - 1e-9, `outlines were only ${gap}mm apart, less than the 2mm kerf`);
  // …and not wastefully more than the kerf plus one grid cell of quantization.
  assert.ok(gap <= 2 + 0.5 + 1e-9, `wasted ${gap}mm for a 2mm kerf`);
});

test("spacing is additional to kerf, not an alternative spelling of it", () => {
  const at = (kerfMm: number, spacingMm: number) => {
    // Tall enough that the dilated part still fits vertically — a 10mm part grown by kerf/2 + spacing/2
    // on every side needs the room, and a sheet that was too short would report "does not fit" and make
    // this test pass for the wrong reason.
    const r = nest([{ id: "sq", outline: rect(10, 10), quantity: 2 }], { widthMm: 200, heightMm: 30 }, {
      kerfMm,
      spacingMm,
      resolutionMm: 0.5,
      rotations: [0],
      maxSheets: 1,
    });
    const xs = r.placements.map((p) => p.x).sort((a, b) => a - b);
    return xs[1]! - (xs[0]! + 10);
  };
  const kerfOnly = at(2, 0);
  const both = at(2, 3);
  assert.ok(both >= kerfOnly + 3 - 1e-9, `kerf+spacing (${both}) must exceed kerf alone (${kerfOnly}) by the spacing`);
});

test("a part larger than the sheet is REPORTED, never silently dropped", () => {
  const r = nest([{ id: "big", outline: rect(500, 500) }, { id: "ok", outline: rect(10, 10) }], {
    widthMm: 100,
    heightMm: 100,
  });
  assert.deepEqual(r.unplaced, [{ partId: "big", quantity: 1 }]);
  // THE CONTROL: the one that DOES fit still got placed. Without this the test passes for a nester that
  // gave up entirely.
  assert.deepEqual(
    r.placements.map((p) => p.partId),
    ["ok"],
  );
});

test("parts spill onto a second sheet rather than being abandoned", () => {
  // Six 50x50 squares into a 100x100 sheet: four fit, so two must open a second sheet.
  const r = nest([{ id: "sq", outline: rect(50, 50), quantity: 6 }], {
    widthMm: 100,
    heightMm: 100,
  });
  assert.equal(r.sheets, 2);
  assert.equal(r.placements.length, 6);
  assert.deepEqual(r.unplaced, []);
  assert.equal(r.placements.filter((p) => p.sheet === 0).length, 4);
  assert.equal(r.placements.filter((p) => p.sheet === 1).length, 2);
});

test("maxSheets bounds the run and leaves the remainder reported", () => {
  const r = nest([{ id: "sq", outline: rect(50, 50), quantity: 6 }], { widthMm: 100, heightMm: 100 }, {
    maxSheets: 1,
  });
  assert.equal(r.sheets, 1);
  assert.deepEqual(r.unplaced, [{ partId: "sq", quantity: 2 }]);
});

test("a tall part is rotated to fit a wide sheet, and pinned rotations are honoured", () => {
  const tall: NestPart = { id: "bar", outline: rect(10, 90) };
  const wide = { widthMm: 100, heightMm: 20 };
  // At 0° it is 90mm tall and the sheet is 20mm. Only a rotation makes this placeable at all.
  const free = nest([tall], wide, { resolutionMm: 0.5 });
  assert.equal(free.placements.length, 1);
  assert.equal(free.placements[0]!.rotationDeg % 180, 90);

  // THE CONTROL, and the reason rotations are per-part: grain direction is a material fact. Pinned to
  // 0°, the same part must be reported unplaceable rather than quietly turned across the grain.
  const pinned = nest([{ ...tall, rotations: [0] }], wide, { resolutionMm: 0.5 });
  assert.deepEqual(pinned.placements, []);
  assert.deepEqual(pinned.unplaced, [{ partId: "bar", quantity: 1 }]);
});

test("a small part nests INSIDE a large part's hole", () => {
  // The biggest real material saving, and the thing a convex-hull nester cannot do at all. A 100x100
  // ring with a 60x60 hole, plus a 40x40 square: on an exactly-100mm sheet the square has nowhere to go
  // except inside the hole.
  const ring: NestPart = {
    id: "ring",
    outline: rect(100, 100),
    holes: [
      [
        [20, 20],
        [80, 20],
        [80, 80],
        [20, 80],
      ],
    ],
  };
  const r = nest([ring, { id: "plug", outline: rect(40, 40) }], { widthMm: 100, heightMm: 100 }, {
    resolutionMm: 0.5,
  });
  assert.deepEqual(r.unplaced, [], "the plug must fit — inside the ring is the only place left");
  assert.equal(r.sheets, 1);
  const plug = r.placements.find((p) => p.partId === "plug")!;
  const box = placePolygon(rect(40, 40), plug);
  const xs = box.map((q) => q[0]);
  const ys = box.map((q) => q[1]);
  assert.ok(Math.min(...xs) >= 20 - 1e-9 && Math.max(...xs) <= 80 + 1e-9, "inside the hole in x");
  assert.ok(Math.min(...ys) >= 20 - 1e-9 && Math.max(...ys) <= 80 + 1e-9, "inside the hole in y");
});

test("kerf keeps a nested part clear of the hole it sits in", () => {
  // The hole must SHRINK by the kerf, not stay nominal — otherwise the plug's beam path runs along the
  // ring's beam path and both parts come out wrong.
  const ring: NestPart = {
    id: "ring",
    outline: rect(100, 100),
    holes: [
      [
        [20, 20],
        [80, 20],
        [80, 80],
        [20, 80],
      ],
    ],
  };
  // The sheet is 110mm, not 100: a 100mm ring with a 4mm kerf needs 104mm of stock, and on a 100mm sheet
  // the RING would be the part that does not fit — which would make this test pass while measuring
  // nothing about holes. What is left outside the ring is a 6mm strip, too narrow for the plug either
  // way, so the hole really is the only candidate. One sheet, because on a fresh one the plug fits
  // trivially.
  const sheet = { widthMm: 110, heightMm: 110 };
  const opts = { resolutionMm: 0.5, kerfMm: 4, maxSheets: 1 };
  // 58mm into a 60mm hole leaves 1mm each side; a 4mm kerf needs 2mm each side, so it must not clear.
  const r = nest([ring, { id: "plug", outline: rect(58, 58) }], sheet, opts);
  assert.deepEqual(r.unplaced.map((u) => u.partId), ["plug"]);

  // THE CONTROL: shrink the plug to 50mm (54mm with kerf, into a 56mm effective hole) and the same call
  // places it. Without this the test above passes for a nester that never nests in holes at all.
  const ok = nest([ring, { id: "plug", outline: rect(50, 50) }], sheet, opts);
  assert.deepEqual(ok.unplaced, []);
});

test("the margin is respected on every side", () => {
  const r = nest([{ id: "sq", outline: rect(10, 10), quantity: 4 }], {
    widthMm: 60,
    heightMm: 60,
    marginMm: 5,
  }, { resolutionMm: 0.5, rotations: [0] });
  assert.equal(r.placements.length, 4);
  for (const p of r.placements) {
    assert.ok(p.x >= 5 - 1e-9 && p.y >= 5 - 1e-9, "no part starts inside the margin");
    assert.ok(p.x + 10 <= 55 + 1e-9 && p.y + 10 <= 55 + 1e-9, "and none runs past the far margin");
  }
});

test("the same input always produces the same layout", () => {
  // A nester that shuffled would give a different answer each press and there would be no way to tell an
  // improvement from noise.
  const parts: NestPart[] = [
    { id: "b", outline: rect(30, 20), quantity: 2 },
    { id: "a", outline: rect(30, 20), quantity: 2 },
    { id: "c", outline: rect(15, 15), quantity: 3 },
  ];
  const one = nest(parts, { widthMm: 100, heightMm: 100 }, { resolutionMm: 1 });
  const two = nest(parts, { widthMm: 100, heightMm: 100 }, { resolutionMm: 1 });
  assert.deepEqual(one.placements, two.placements);
});

test("bad inputs throw rather than producing an empty layout that looks like 'nothing fits'", () => {
  assert.throws(() => nest([], { widthMm: 0, heightMm: 100 }), /positive size/);
  assert.throws(() => nest([], { widthMm: 100, heightMm: 100 }, { resolutionMm: 0 }), /resolutionMm/);
  assert.throws(() => nest([], { widthMm: 10, heightMm: 10, marginMm: 6 }), /no usable sheet/);
});

test("placePolygon puts the original coordinates where the nester meant them", () => {
  // The caller applies the placement to its SOURCE geometry, never to a raster. A part whose outline
  // does not start at the origin must still land inside the sheet.
  const offset: Polygon = [
    [100, 100],
    [110, 100],
    [110, 110],
    [100, 110],
  ];
  const r = nest([{ id: "off", outline: offset }], { widthMm: 50, heightMm: 50 }, {
    resolutionMm: 0.5,
    rotations: [0],
  });
  assert.equal(r.placements.length, 1);
  const placed = placePolygon(offset, r.placements[0]!);
  for (const [x, y] of placed) {
    assert.ok(x >= -1e-9 && x <= 50 + 1e-9, `x=${x} left the sheet`);
    assert.ok(y >= -1e-9 && y <= 50 + 1e-9, `y=${y} left the sheet`);
  }
});
