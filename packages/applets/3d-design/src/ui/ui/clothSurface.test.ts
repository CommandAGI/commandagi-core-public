// Run: cd packages/applets/3d-design && node --import tsx --test src/ui/ui/clothSurface.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { applyStencil, surfaceStencil } from "./clothSurface";

/** bunker's top sheet grid (33 × 31 points, 50 mm apart, two triangles a cell), each point lifted by `z(i, j)`. */
function sheet(z: (i: number, j: number) => number) {
  const nx = 33, ny = 31, P: number[] = [], I: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) P.push(50 * i, 50 * j, z(i, j));
  for (let j = 0; j + 1 < ny; j++)
    for (let i = 0; i + 1 < nx; i++) {
      const a = j * nx + i;
      I.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx);
    }
  return { P, I, n: nx * ny };
}

test("the drawn surface keeps a sheet's large fold and takes out a sawtooth one cell long", () => {
  // A fold 800 mm long and 100 mm high, and a crease up and down at every point (±10 mm): the solver's crinkle.
  const fold = (i: number) => 100 * Math.sin((2 * Math.PI * 50 * i) / 800);
  const s = sheet((i, j) => fold(i) + ((i + j) % 2 ? 10 : -10));
  const st = surfaceStencil(s.n, s.I, 2);
  assert.equal(st.count, 129 * 121, "two levels: 129 × 121 points");
  assert.equal(st.indices.length / 3, 16 * (s.I.length / 3), "each triangle in 16");
  for (let i = 0; i < st.count; i++) {
    let sum = 0;
    for (let k = st.start[i]!; k < st.start[i + 1]!; k++) sum += st.w[k]!;
    assert.ok(Math.abs(sum - 1) < 1e-5, `the weights of point ${i} sum to 1 (${sum})`);
  }
  const out = applyStencil(st, s.P, new Float32Array(3 * st.count));
  // Away from the edges, each fine point against the fold where it is.
  let crinkle = 0, foldErr = 0, k = 0;
  for (let i = 0; i < st.count; i++) {
    const x = out[3 * i]!, y = out[3 * i + 1]!, z = out[3 * i + 2]!;
    if (x < 200 || x > 1400 || y < 200 || y > 1300) continue;
    const want = 100 * Math.sin((2 * Math.PI * x) / 800);
    crinkle += (z - want) ** 2;
    foldErr = Math.max(foldErr, Math.abs(z - want));
    k++;
  }
  const rms = Math.sqrt(crinkle / k);
  assert.ok(rms < 3.5, `the sawtooth of ±10 mm (rms 10) is drawn as a third of it or less: ${rms.toFixed(2)} mm rms`);
  assert.ok(foldErr < 9, `the fold is drawn within ${foldErr.toFixed(1)} mm of its shape`);
});

test("a flat sheet is drawn flat, its edges where they are", () => {
  const s = sheet(() => 0), st = surfaceStencil(s.n, s.I, 2), out = applyStencil(st, s.P, new Float32Array(3 * st.count));
  let xMin = Infinity, xMax = -Infinity;
  for (let i = 0; i < st.count; i++) {
    assert.equal(out[3 * i + 2], 0);
    xMin = Math.min(xMin, out[3 * i]!);
    xMax = Math.max(xMax, out[3 * i]!);
  }
  assert.ok(Math.abs(xMin) < 1e-3 && Math.abs(xMax - 1600) < 1e-3, `the sheet spans 0 to 1600 mm (${xMin}, ${xMax})`);
});
