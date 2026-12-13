// The near-field scan against the cases with known answers: an infinite wire, a finite segment's own closed form
// checked by integrating Biot–Savart numerically, a square loop's centre, and the copper path a current takes.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/engine/near-field.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { copperPath, fieldAt, pieceField, piecesAlong, scanNearField, type CurrentPiece, type Vec3 } from "./near-field";

const near = (a: number, b: number, rel: number, what: string) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${what}: ${a} vs ${b}`);

test("a long straight piece is the infinite wire: H = I / 2πr, round the wire by the right-hand rule", () => {
  const I = 2, r = 1; // mm
  const wire: CurrentPiece = { a: [-5000, 0, 0], b: [5000, 0, 0], amps: I };
  const [hx, hy, hz] = pieceField(wire, [0, 0, r]);
  near(Math.hypot(hx, hy, hz), I / (2 * Math.PI * r * 1e-3), 1e-6, "|H|");
  // Current along +x, point above (+z): H points along −y (u × ρ̂ = x̂ × ẑ = −ŷ).
  assert.ok(hy < 0 && Math.abs(hx) < 1e-9 && Math.abs(hz) < 1e-9);
});

test("a finite piece matches Biot–Savart integrated numerically, at points off its bisector and past its ends", () => {
  const piece: CurrentPiece = { a: [1, 2, 0.5], b: [7, -1, 1.5], amps: 0.7 };
  const integrate = (p: Vec3) => {
    const N = 200000, [ax, ay, az] = piece.a, [bx, by, bz] = piece.b;
    const dl = [(bx - ax) / N, (by - ay) / N, (bz - az) / N].map((v) => v * 1e-3);
    let h = [0, 0, 0];
    for (let k = 0; k < N; k++) {
      const t = (k + 0.5) / N;
      const r = [(p[0] - (ax + (bx - ax) * t)) * 1e-3, (p[1] - (ay + (by - ay) * t)) * 1e-3, (p[2] - (az + (bz - az) * t)) * 1e-3];
      const n3 = Math.hypot(r[0]!, r[1]!, r[2]!) ** 3;
      const c = [dl[1]! * r[2]! - dl[2]! * r[1]!, dl[2]! * r[0]! - dl[0]! * r[2]!, dl[0]! * r[1]! - dl[1]! * r[0]!];
      h = h.map((v, i) => v + (piece.amps * c[i]!) / (4 * Math.PI * n3));
    }
    return h;
  };
  for (const p of [[4, 0.5, 2], [10, 3, -1], [-2, -2, 0.5]] as Vec3[]) {
    const closed = pieceField(piece, p), numeric = integrate(p);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(closed[i]! - numeric[i]!) <= 1e-6 * Math.hypot(...numeric) + 1e-12, `component ${i} at ${p}`);
  }
});

test("a closed square loop's centre field is 2√2 I / (π a), normal to the loop", () => {
  const a = 10, I = 1.5;
  const loop = piecesAlong([[0, 0, 0], [a, 0, 0], [a, a, 0], [0, a, 0], [0, 0, 0]], I);
  const [hx, hy, hz] = fieldAt(loop, [a / 2, a / 2, 0]);
  near(hz, (2 * Math.SQRT2 * I) / (Math.PI * a * 1e-3), 1e-12, "Hz");
  assert.ok(Math.abs(hx) < 1e-9 && Math.abs(hy) < 1e-9);
});

test("a scan is the same bits every run, and its peak sits over the copper", () => {
  const loop = piecesAlong([[0, 0, 0], [8, 0, 0], [8, 3, 0], [0, 3, 0], [0, 0, 0]], 1);
  const plane = { x0: -2, y0: -2, x1: 10, y1: 5, z: 1, nx: 49, ny: 29 };
  const a = scanNearField(loop, plane), b = scanNearField(loop, plane);
  assert.deepEqual(Buffer.from(a.magnitude.buffer), Buffer.from(b.magnitude.buffer));
  const [px, py] = a.peak.at;
  assert.ok(px >= -1 && px <= 9 && py >= -1 && py <= 4, `peak at ${a.peak.at}, over the loop`);
  assert.ok(a.magnitude[0]! < a.peak.value / 5, "the scan's corner, away from the copper, is weak");
});

test("the copper path is the shortest join of one net's tracks and vias, ignoring other nets and dead branches", () => {
  const z = { "F.Cu": 1.6, "B.Cu": 0 };
  const tracks = [
    { a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, layer: "F.Cu", net: "SW" },
    { a: { x: 5, y: 0 }, b: { x: 5, y: 8 }, layer: "F.Cu", net: "SW" }, // the long way round (16 mm)
    { a: { x: 5, y: 8 }, b: { x: 10, y: 8 }, layer: "F.Cu", net: "SW" },
    { a: { x: 10, y: 8 }, b: { x: 10, y: 5 }, layer: "F.Cu", net: "SW" },
    { a: { x: 5, y: 0 }, b: { x: 5, y: -3 }, layer: "F.Cu", net: "SW" }, // a dead branch
    { a: { x: 5, y: 0 }, b: { x: 10, y: 5 }, layer: "B.Cu", net: "SW" }, // the short way, through two vias (15.3 mm)
    { a: { x: 0, y: 0 }, b: { x: 10, y: 5 }, layer: "F.Cu", net: "GND" }, // another net, shorter still
  ];
  const vias = [{ at: { x: 5, y: 0 }, net: "SW", layers: ["F.Cu", "B.Cu"] }, { at: { x: 10, y: 5 }, net: "SW", layers: ["F.Cu", "B.Cu"] }];
  const path = copperPath(tracks, vias, "SW", { at: { x: 0, y: 0 }, layers: ["F.Cu"], reachMm: 0.1 }, { at: { x: 10, y: 5 }, layers: ["F.Cu"], reachMm: 0.1 }, z)!;
  assert.deepEqual(path, [[0, 0, 1.6], [5, 0, 1.6], [5, 0, 0], [10, 5, 0], [10, 5, 1.6]]);
  assert.equal(copperPath(tracks, [], "SW", { at: { x: 0, y: 0 }, layers: ["F.Cu"], reachMm: 0.1 }, { at: { x: 20, y: 20 }, layers: ["F.Cu"], reachMm: 0.1 }, z), null);
});
