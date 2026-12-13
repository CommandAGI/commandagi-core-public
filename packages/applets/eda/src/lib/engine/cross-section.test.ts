// The cross-section solver against what is known without it: Hammerstad–Jensen's microstrip, the exact scaling of a
// homogeneous medium, the symmetry of a symmetric pair, and the same bits on every run.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/engine/cross-section.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { potentialAt, solveCrossSection, type SectionGeometry } from "./cross-section";
import { microstrip } from "./parasitics";

const strip = (w: number, h: number, er: number): SectionGeometry => ({
  box: [-6, -0.5, 6, 6],
  slabs: [{ y0: 0, y1: h, epsR: er }],
  conductors: [{ id: "plane", rect: [-5.5, 0, 5.5, 0], volts: 0 }, { id: "strip", rect: [-w / 2, h, w / 2, h], volts: 1 }],
  fineMm: 0.005,
  coarseMm: 0.25,
});

test("a microstrip's capacitance is Hammerstad–Jensen's within 2 %", () => {
  for (const [w, h, er] of [[0.3, 0.2, 4.4], [0.15, 0.2104, 4.4], [0.6, 0.2, 3.66]] as const) {
    const fd = solveCrossSection(strip(w, h, er), { matrixFor: ["strip"] }).capacitancePerM[0]![0]!;
    const hj = microstrip(w * 1e-3, h * 1e-3, er).cPerM;
    assert.ok(Math.abs(fd / hj - 1) < 0.02, `w ${w} h ${h} εr ${er}: ${(fd * 1e12).toFixed(2)} vs ${(hj * 1e12).toFixed(2)} pF/m`);
  }
});

test("in a homogeneous medium the capacitance scales with εr exactly", () => {
  const g = (er: number): SectionGeometry => ({ ...strip(0.3, 0.2, 1), slabs: [{ y0: -0.5, y1: 6, epsR: er }] });
  const c1 = solveCrossSection(g(1), { matrixFor: ["strip"] }).capacitancePerM[0]![0]!;
  const c4 = solveCrossSection(g(4.4), { matrixFor: ["strip"] }).capacitancePerM[0]![0]!;
  assert.ok(Math.abs(c4 / c1 - 4.4) < 1e-6, `${c4 / c1}`);
});

test("a symmetric coupled pair: equal self terms, a negative mutual, a mirrored field, and the same bits every run", () => {
  const g: SectionGeometry = {
    box: [-3, -0.6, 3, 2],
    slabs: [{ y0: 0, y1: 0.2, epsR: 4.4 }],
    conductors: [
      { id: "plane", rect: [-2.5, -0.035, 2.5, 0], volts: 0 },
      { id: "a", rect: [-0.35, 0.2, -0.1, 0.235], volts: 1 },
      { id: "b", rect: [0.1, 0.2, 0.35, 0.235], volts: 0 },
    ],
    fineMm: 0.005,
    coarseMm: 0.1,
  };
  const r = solveCrossSection(g, { matrixFor: ["a", "b"] });
  const [[caa, cab], [cba, cbb]] = r.capacitancePerM as [[number, number], [number, number]];
  assert.ok(Math.abs(caa - cbb) <= 1e-9 * caa, "C_aa = C_bb");
  assert.ok(Math.abs(cab - cba) <= 1e-9 * caa, "the matrix is symmetric");
  assert.ok(cab < 0 && -cab < caa, "the mutual is negative and smaller than the self term");
  // Driving a and holding b gives the mirror of driving b and holding a.
  const flipped = solveCrossSection({ ...g, conductors: g.conductors.map((c) => ({ ...c, volts: c.id === "b" ? 1 : 0 })) }, { matrixFor: [] });
  for (const [x, y] of [[0, 0.3], [0.6, 0.5], [0.2, 0.1], [1.2, 1]] as const)
    assert.ok(Math.abs(potentialAt(r.field, x, y) - potentialAt(flipped.field, -x, y)) < 1e-9, `mirror at ${x}, ${y}`);
  const hash = (f: Float64Array) => createHash("sha256").update(Buffer.from(f.buffer)).digest("hex");
  assert.equal(hash(solveCrossSection(g, { matrixFor: [] }).field.phi), hash(r.field.phi));
});

test("a conductor that touches the box is refused, never clipped", () => {
  assert.throws(() => solveCrossSection({ ...strip(0.3, 0.2, 4.4), box: [-0.1, -0.5, 6, 6] }), /touches or leaves the box/);
});
