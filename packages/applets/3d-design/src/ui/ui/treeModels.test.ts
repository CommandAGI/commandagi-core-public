// The Matrix's tree models (./treeModels) against the baked set that ships: cloud://home/user-commandagi/global's
// matrix/trees/ (a Drive input, written by scripts/workbench/matrix-trees.mjs). What the viewer reads is checked here,
// as it reads it: the manifest, each model's three pictures, and which model a tile's tree is drawn as.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { CROWN_SHAPES } from "./treeShapes";
import { TINT_HUE, TINT_RANGE, TREE_MANIFEST_PATH, frameDirection, hemiOctEncode, leafTint, modelFor, viewBasis, type TreeManifest } from "./treeModels";

const folder = new URL(`../../../../../../working/home+user-commandagi+global/${TREE_MANIFEST_PATH.replace(/[^/]+$/, "")}`, import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("trees.json", folder), "utf8")) as TreeManifest;

test("golden: every crown shape is drawn as a scanned model of its own shape; a palm, which no model is, as a round tree", () => {
  const drawn = Object.fromEntries(CROWN_SHAPES.map((shape) => [shape, [...new Set(Array.from({ length: 64 }, (_, n) => modelFor(manifest.models, shape, n)!.id))].sort()]));
  const of = (shape: string) => manifest.models.filter((m) => m.shapes.includes(shape as never)).map((m) => m.id).sort();
  for (const shape of CROWN_SHAPES) assert.deepEqual(drawn[shape], shape === "palm" ? of("round") : of(shape), shape);
  // A wood of one shape is not one model repeated: every model of a shape is drawn among 64 trees.
  assert.ok(drawn.round!.length >= 3, `round trees are drawn as ${drawn.round}`);
  for (const m of manifest.models) {
    assert.equal(m.source.licence, "CC0 1.0", m.id);
    assert.match(m.source.url, /^https:\/\/polyhaven\.com\/a\//, m.id);
    assert.ok(m.source.authors.length > 0 && m.source.triangles > 1000, `${m.id} names its authors and is a real mesh`);
  }
});

/** A WebP's size from its header (RIFF, then a VP8, VP8L or VP8X chunk). */
function webpSize(b: Buffer): [number, number] {
  assert.equal(b.toString("ascii", 0, 4) + b.toString("ascii", 8, 12), "RIFFWEBP");
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8 ") return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (chunk === "VP8L") { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1]; }
  if (chunk === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error(`a WebP chunk ${chunk}`);
}

test("golden: each model's three pictures are there, a square of frames × frame pixels, as the shader tiles them", () => {
  for (const m of manifest.models)
    for (const file of [m.albedo, m.normal, m.aux]) {
      const at = new URL(file, folder);
      assert.ok(existsSync(at), `${file} ships`);
      assert.deepEqual(webpSize(readFileSync(at)), [m.frames * m.framePx, m.frames * m.framePx], file);
    }
});

test("the shader finds a frame where the baker drew it, and a frame's picture plane faces its view", () => {
  const n = 8;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const d = frameDirection(i, j, n);
      const [u, v] = hemiOctEncode(d);
      assert.ok(Math.abs(u * (n - 1) - i) < 1e-9 && Math.abs(v * (n - 1) - j) < 1e-9, `frame ${i},${j}`);
      const { right, up } = viewBasis(d);
      const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
      for (const [a, b] of [[right, d], [up, d], [right, up]] as const) assert.ok(Math.abs(dot(a, b)) < 1e-9);
    }
});

test("an observed crown moves a model's leaves within the tint range, and a crown with none keeps the model's own", () => {
  const model = { leafAlbedo: [0.08, 0.1, 0.02] as [number, number, number] };
  assert.deepEqual(leafTint(null, model), [1, 1, 1]);
  assert.deepEqual(leafTint([0.08, 0.1, 0.02], model), [1, 1, 1]);
  // Dry grass under a 10 m pixel (three times the leaves' brightness, and red): the leaves brighten by the range's
  // top and no more, and turn toward the photo's hue only as far as the hue's range.
  const straw = leafTint([0.3, 0.27, 0.15], model);
  for (const c of straw) assert.ok(c <= TINT_RANGE[1] * TINT_HUE[1] + 1e-9 && c >= TINT_RANGE[1] * TINT_HUE[0] - 1e-9, `straw ${straw}`);
  assert.ok(straw[0]! > straw[1]!, "the photo's red cast shows");
  // A crown in deep shade in the photo is not drawn black.
  for (const c of leafTint([0.004, 0.005, 0.001], model)) assert.ok(c >= TINT_RANGE[0] * TINT_HUE[0] - 1e-9);
});
