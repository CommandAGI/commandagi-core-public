// A features tile simplified for its water masks, on a real tile from production's door (zoom 12 over Richardson Bay
// and Sausalito, fetched 2026-11-13): the masks of the sixteen zoom-14 tiles that read it are the same but for cells the
// coast passes within an eighth of a cell of, and the tile keeps a fraction of its nodes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { finestReader, simplifyFeatures, simplifyTolerance } from "./features-simplify.js";
import { OSM_WATER_SOURCE, groundDoorPath, parseGroundDoorPath, tileMercatorBounds } from "./ground-sources.js";
import { maskCells, osmFeatures, waterFeaturesTile, waterMask } from "./water.js";

const T = { z: 12, x: 653, y: 1581 };
const answer = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/osm-features-12-653-1581-richardson-bay-fetched-2026-11-13.json.gz", import.meta.url))).toString());

test("each features zoom is simplified for the finest mask that reads it", () => {
  assert.deepEqual([10, 11, 12, 13, 14].map(finestReader), [12, 13, 14, 15, 17]);
  for (const z of [10, 11, 12, 13, 14]) {
    const r = finestReader(z);
    assert.equal(waterFeaturesTile({ z: r, x: 0, y: 0 }).z, z);
    const [minX, , maxX] = tileMercatorBounds({ z: r, x: 0, y: 0 });
    assert.ok(Math.abs(simplifyTolerance({ z, x: 0, y: 0 }) - (maxX - minX) / maskCells(r) / 8) < 1e-9);
  }
});

test("a real features tile keeps its zoom-14 masks, but for cells within an eighth of a cell of the coast, with half its nodes", () => {
  const simple = simplifyFeatures(answer, T);
  const before = simple.simplified.nodesBefore, after = simple.simplified.nodesAfter;
  assert.ok(after < before * 0.6, `${after} of ${before} nodes kept`);
  assert.ok(JSON.stringify(simple).length < JSON.stringify(answer).length * 0.6);
  const full = osmFeatures(answer), cut = osmFeatures(simple);
  assert.equal(cut.coastlines.length, full.coastlines.length, "no coastline chain is lost or broken");
  assert.equal(cut.areas.length, full.areas.length);
  assert.equal(cut.piers.length, full.piers.length);
  let cells = 0, changed = 0;
  for (let dy = 0; dy < 4; dy++)
    for (let dx = 0; dx < 4; dx++) {
      const t = { z: 14, x: T.x * 4 + dx, y: T.y * 4 + dy };
      const a = waterMask(full, t, { n: maskCells(14) }), b = waterMask(cut, t, { n: maskCells(14) });
      cells += a.mask.length;
      for (let i = 0; i < a.mask.length; i++) if (a.mask[i] !== b.mask[i]) changed++;
      assert.equal(b.sea, a.sea);
    }
  // A cell flips only where a line passes within an eighth of a cell of its centre: a thin band along the coast.
  assert.ok(changed <= cells * 0.0005, `${changed} of ${cells} cells changed`); // 18 of 262,144 on 2026-11-13
});

test("the door names the simplified tiles apart from the features tiles", () => {
  assert.equal(groundDoorPath(OSM_WATER_SOURCE, "12/653/1581"), "/platform/v1/matrix/ground/osm-water/12/653/1581.json");
  assert.deepEqual(parseGroundDoorPath("/platform/v1/matrix/ground/osm-water/14/2613/6324.json"), { source: OSM_WATER_SOURCE, key: "14/2613/6324" });
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/osm-water/16/1/1.json"), null, "the masks read zoom 10 to 14");
});
