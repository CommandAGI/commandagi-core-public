// The trees OSM maps (docs/worlds-and-runs.md § the Matrix's photoreal ground, § mapped trees): single trees observed, rows
// and scrub made up on mapped lines and outlines, crown shapes from leaf-type and genus tags. The golden tile is a real
// tile of our own extract (the Presidio, zoom 16, 10475/25324: eight single trees, a tree row, nine scrub areas, a mixed wood).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { treesForTile, type LidarIo, type Tree, type TreeFallback } from "./canopy.js";
import { OSM_LANDCOVER_SOURCE, landCoverQuery, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import { tileForGeodetic } from "./terrain.js";
import { crownShapeOfTags, inside, landCoverAreas, type LandCoverElement } from "./land-cover.js";
import { mappedProvenance, mappedTrees, mappedTreesSource, ROW_SPACING_M, shrubsCurrent } from "./mapped-trees.js";
import { osmMatches } from "./osm-extract.js";

const TILE = { z: 16, x: 10475, y: 25324 };
// Where no LiDAR survey reaches (Nikko), so the main source is the test's own.
const JAPAN = tileForGeodetic({ latDeg: 36.75, lonDeg: 139.6, heightM: 0 }, 16);
const golden = JSON.parse(readFileSync(new URL("./fixtures/presidio-landcover-16-10475-25324.json", import.meta.url), "utf8")) as { elements: LandCoverElement[] };
const NO_LIDAR: LidarIo = { json: async () => assert.fail("no survey"), laz: async () => assert.fail("no survey"), decode: () => {} };
const askOf = (excluded: (la: number, lo: number) => boolean = () => false) => ({
  tile: TILE,
  box: tileMercatorBounds(TILE),
  mercatorScale: 1 / Math.cos((mercToLat((tileMercatorBounds(TILE)[1] + tileMercatorBounds(TILE)[3]) / 2) * Math.PI) / 180),
  excluded,
});

test("the land cover query and the extract's filter select the same elements: single trees, tree rows, scrub and heath", () => {
  const q = landCoverQuery(TILE);
  for (const part of ['node["natural"="tree"]', 'way["natural"="tree_row"]', 'way["natural"="scrub"]', 'relation["natural"="heath"]']) assert.ok(q.includes(part), part);
  const m = (kind: "node" | "way" | "relation", tags: Record<string, string>) => osmMatches(OSM_LANDCOVER_SOURCE, 16, kind, tags);
  assert.ok(m("node", { natural: "tree" }) && !m("node", { natural: "scrub" }));
  assert.ok(m("way", { natural: "tree_row" }) && m("way", { natural: "scrub" }) && m("way", { natural: "heath" }));
  assert.ok(m("relation", { natural: "scrub", type: "multipolygon" }) && !m("relation", { natural: "tree_row", type: "multipolygon" }));
});

test("crown shapes come from tag values: a palm genus, a leaf type, the older wood tag; a mixed or untagged wood names none", () => {
  assert.equal(crownShapeOfTags({ natural: "tree", species: "Phoenix canariensis" }), "palm");
  assert.equal(crownShapeOfTags({ natural: "tree", genus: "Washingtonia" }), "palm");
  assert.equal(crownShapeOfTags({ leaf_type: "needleleaved" }), "conifer");
  assert.equal(crownShapeOfTags({ wood: "coniferous" }), "conifer");
  assert.equal(crownShapeOfTags({ leaf_type: "broadleaved" }), "broadleaf");
  assert.equal(crownShapeOfTags({ leaf_type: "mixed" }), null);
  assert.equal(crownShapeOfTags({ natural: "tree", species: "Quercus agrifolia" }), null, "an oak names no leaf type here");
  assert.equal(crownShapeOfTags(undefined), null);
});

test("golden: the Presidio tile's mapped trees are observed at the mapped places, its row and its scrub are marked synthetic", () => {
  const nodes = golden.elements.filter((e) => e.type === "node" && e.tags?.natural === "tree");
  const rows = golden.elements.filter((e) => e.type === "way" && e.tags?.natural === "tree_row");
  const areas = landCoverAreas(golden);
  const scrub = areas.filter((a) => a.class === "scrub");
  assert.deepEqual([nodes.length, rows.length, scrub.length], [8, 1, 9], "the fixture is the tile as extracted");

  const got = mappedTrees(golden, askOf());
  const observed = got.trees.filter((t) => t.origin === "observed");
  assert.equal(observed.length, nodes.length, "one observed tree for each mapped tree, at its node");
  for (const n of nodes) assert.ok(observed.some((t) => Math.abs(mercToLat(t.y) - n.lat!) < 1e-7 && Math.abs(mercToLon(t.x) - n.lon!) < 1e-7), `tree ${n.lat},${n.lon}`);
  assert.ok(observed.every((t) => t.shape === "round" && t.heightM === 8), "no tag names a shape or a height: the rule's round 8 m, and the provenance says so");

  const synthetic = got.trees.filter((t) => t.origin === "synthetic");
  const shrubs = synthetic.filter((t) => t.shape === "shrub");
  const rowTrees = synthetic.filter((t) => t.shape !== "shrub");
  assert.ok(shrubs.length > 20, `scrub has shrubs: ${shrubs.length}`);
  assert.ok(shrubs.every((t) => t.heightM >= 0.5 && t.heightM <= 2.3 && t.crownRadiusM < 2.3), "shrubs are low");
  // In clumps of many sizes, not one blob a cell: the small ones the most, some twice the mean, and bare patches between
  // (of the 3 m cells inside the outlines, between two and four in five hold a shrub).
  const hs = shrubs.map((t) => t.heightM).sort((a, b) => a - b);
  assert.ok(hs[hs.length >> 1]! < 1.2 && hs.at(-1)! >= 1.8 && hs[0]! <= 0.7, `heights ${hs[0]} to ${hs.at(-1)}, median ${hs[hs.length >> 1]}`);
  const ratios = shrubs.map((t) => t.crownRadiusM / (0.5 + 0.5 * t.heightM));
  assert.ok(Math.max(...ratios) - Math.min(...ratios) > 0.4, "the crowns' widths vary against their heights");
  const ASK_SCALE = 1 / Math.cos((mercToLat((tileMercatorBounds(TILE)[1] + tileMercatorBounds(TILE)[3]) / 2) * Math.PI) / 180);
  const cells = new Set(shrubs.map((t) => `${Math.floor(t.x / (3 * ASK_SCALE))}:${Math.floor(t.y / (3 * ASK_SCALE))}`));
  assert.ok(cells.size < shrubs.length, "a shrub reaches into its neighbour's cell: not one a cell on a grid");
  assert.ok(shrubs.every((t) => scrub.some((a) => inside(a.rings, mercToLat(t.y), mercToLon(t.x)))), "every shrub stands inside a scrub outline");
  const [p0, p1] = rows[0]!.geometry!;
  const toM = (la: number, lo: number) => [(lo - p0!.lon) * 111_320 * Math.cos((37.8 * Math.PI) / 180), (la - p0!.lat) * 111_320];
  const [dx, dy] = toM(p1!.lat, p1!.lon);
  const len = Math.hypot(dx!, dy!);
  assert.ok(rowTrees.length >= 1, "the part of the row inside the tile has a tree");
  assert.ok(rowTrees.every((t) => { const [x, y] = toM(mercToLat(t.y), mercToLon(t.x)); return Math.abs(x! * dy! - y! * dx!) / len < 0.5 && (x! * dx! + y! * dy!) / len >= 0 && (x! * dx! + y! * dy!) / len <= len; }), "every row tree stands on the mapped line");
  const along = rowTrees.map((t) => { const [x, y] = toM(mercToLat(t.y), mercToLon(t.x)); return (x! * dx! + y! * dy!) / len; }).sort((p, q) => p - q);
  assert.ok(along.slice(1).every((v, i) => Math.abs(v - along[i]! - ROW_SPACING_M) < 0.3), "a row's trees are ROW_SPACING_M apart");
  assert.ok(got.trees.indexOf(observed.at(-1)!) < got.trees.indexOf(shrubs[0]!), "trees are listed before shrubs, so a tree takes a place first");

  assert.deepEqual(mappedTrees(golden, askOf()).trees, got.trees, "the same tile always shows the same trees");
  const noBuilding = mappedTrees(golden, askOf((la, lo) => Math.abs(la - nodes[0]!.lat!) < 1e-4 && Math.abs(lo - nodes[0]!.lon!) < 1e-4));
  assert.equal(noBuilding.trees.filter((t) => t.origin === "observed").length < observed.length, true, "a tree under a mapped building is not drawn");
});

test("a mapped tree takes the tags' height, crown and shape, else its wood's shape; trees stand before they are dropped where a tree stands already", async () => {
  const [x0, y0, x1, y1] = tileMercatorBounds(JAPAN);
  const at = (fx: number, fy: number) => [mercToLat(y0 + fy * (y1 - y0)), mercToLon(x0 + fx * (x1 - x0))] as const;
  const ringOf = (a: [number, number, number, number]) => [[a[0], a[1]], [a[2], a[1]], [a[2], a[3]], [a[0], a[3]], [a[0], a[1]]].map(([fx, fy]) => at(fx!, fy!)).map(([lat, lon]) => ({ lat, lon }));
  const [nearLa, nearLo] = at(0.5 + 1 / 480, 0.5), [farLa, farLo] = at(0.5 + 40 / 480, 0.5);
  const [wLa, wLo] = at(0.2, 0.2), [pLa, pLo] = at(0.5, 0.8);
  const answer = {
    elements: [
      { type: "node", id: 1, lat: nearLa, lon: nearLo, tags: { natural: "tree" } },
      { type: "node", id: 2, lat: farLa, lon: farLo, tags: { natural: "tree", height: "14 m", diameter_crown: "6" } },
      { type: "node", id: 3, lat: wLa, lon: wLo, tags: { natural: "tree" } },
      { type: "node", id: 4, lat: pLa, lon: pLo, tags: { natural: "tree", species: "Phoenix canariensis" } },
      { type: "way", id: 10, tags: { natural: "wood", leaf_type: "needleleaved" }, geometry: ringOf([0.1, 0.1, 0.3, 0.3]) },
      { type: "way", id: 11, tags: { natural: "scrub" }, geometry: ringOf([0.45, 0.45, 0.55, 0.55]) },
    ],
  } as { elements: LandCoverElement[] };
  // The main source finds one 20 m tree with a 5 m crown at the tile's centre.
  const found: Tree = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, groundZ: 0, heightM: 20, crownRadiusM: 5, fill: 1 };
  const source: TreeFallback = { id: "canopy-height", trees: async () => ({ trees: [found], provenance: { kind: "derived", source: "s", licence: "l", attribution: "a" } }) };
  const got = await treesForTile(NO_LIDAR, JAPAN, { fallbacks: [source], mapped: mappedTreesSource(async () => answer, "2026-11-04") });
  const find = (la: number, lo: number) => got.trees.find(([a, o]) => Math.abs(a - la) < 2e-6 && Math.abs(o - lo) < 2e-6);
  assert.equal(find(nearLa, nearLo), undefined, "a mapped tree in a found tree's crown is the found tree");
  assert.deepEqual(find(farLa, farLo)?.slice(3), [14, 3, "round", "observed"], "tagged height 14 m and crown 6 m across");
  assert.deepEqual(find(wLa, wLo)?.slice(3), [12, 2.36, "conifer", "observed"], "an untagged tree in a needle-leaved wood is a conifer of the rule's 12 m");
  assert.equal(find(pLa, pLo)?.[5], "palm");
  const centre = got.trees.find(([a, o]) => Math.abs(a - mercToLat(found.y)) < 2e-6 && Math.abs(o - mercToLon(found.x)) < 2e-6)!;
  assert.deepEqual([centre[5], centre[6]], ["round", "derived"], "the found tree is derived");
  assert.ok(got.trees.filter(([, , , , , s]) => s === "shrub").every(([a, o]) => Math.hypot((a - mercToLat(found.y)) * 111_320, (o - mercToLon(found.x)) * 89_200) >= 4.9), "no shrub grows inside the found tree's crown");
  assert.ok(got.trees.some(([, , , , , s]) => s === "shrub"), "the scrub has shrubs outside it");
  assert.equal(got.treeSource, "canopy-height");
  assert.deepEqual([got.mapped?.provenance.kind, got.mapped?.provenance.licence, got.mapped?.provenance.date], ["observed", "ODbL-1.0", "2026-11-04"]);
  assert.match(got.mapped!.provenance.method!, /OBSERVED[\s\S]*SYNTHETIC/);
  assert.equal(got.mapped!.observed, 3);
  assert.ok(got.mapped!.synthetic > 0);

  const without = await treesForTile(NO_LIDAR, JAPAN, { fallbacks: [source] });
  assert.equal(without.mapped, null);
  assert.deepEqual(without.trees.map((t) => t[6]), ["derived"]);
  const woodShape = await treesForTile(NO_LIDAR, JAPAN, { fallbacks: [source], mapped: { trees: async () => ({ trees: [], provenance: got.mapped!.provenance, shapeAt: () => "conifer" }) } });
  assert.equal(woodShape.trees[0]![5], "conifer", "a found tree in a wood of known leaf type takes the wood's shape");
  assert.equal(woodShape.mapped, null);
});

test("a stored trees tile with made-up shrubs is current only by the method written now; one without shrubs always is", () => {
  const method = mappedProvenance("2026-11-24").method;
  assert.equal(shrubsCurrent({ trees: [[37.8, -122.46, 3, 1.2, 1.1, "shrub", "synthetic"]], mapped: { provenance: { method } } }), true);
  assert.equal(shrubsCurrent({ trees: [[37.8, -122.46, 3, 1.2, 1.1, "shrub", "synthetic"]], mapped: { provenance: { method: method!.replace("in clumps over a 3 m grid", "3 m grid") } } }), false);
  assert.equal(shrubsCurrent({ trees: [[37.8, -122.46, 3, 12, 2.4, "round", "derived"]], mapped: null }), true);
  assert.equal(shrubsCurrent(null), true);
});
