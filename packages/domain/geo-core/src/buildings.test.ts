// Buildings from footprints: each roof shape encloses the volume its geometry says, covers its footprint exactly once
// and meets its walls; heights say where they came from; parts replace their outline.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  HALF_HIP_SHARE,
  buildingMesh,
  closedRings,
  minimumRectangle,
  osmBuildings,
  pointInRing,
  signedArea,
  parseLength,
  partFromTags,
  roofVolume,
  triangulate,
  type BuildingPart,
  type OsmElement,
  type Vec2,
} from "./buildings.js";

const rect = (l: number, w: number, angle = 0): Vec2[] => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return ([[-l / 2, -w / 2], [l / 2, -w / 2], [l / 2, w / 2], [-l / 2, w / 2]] as Vec2[]).map(([x, y]) => [x * c - y * s + 100, x * s + y * c - 40]);
};
const part = (roofShape: BuildingPart["roofShape"], rise: number, wall = 6): Parameters<typeof buildingMesh>[0] => ({
  minHeightM: 0,
  wallHeightM: wall,
  roofHeightM: rise,
  roofShape,
  roofDirectionDeg: null,
  roofAcross: false,
});

/** The plan area the roof's triangles cover (each counted with its sign: a fold or a gap would show). */
function roofPlanArea(roof: number[]): number {
  let a = 0;
  for (let i = 0; i < roof.length; i += 9)
    a += ((roof[i + 3]! - roof[i]!) * (roof[i + 7]! - roof[i + 1]!) - (roof[i + 4]! - roof[i + 1]!) * (roof[i + 6]! - roof[i]!)) / 2;
  return a;
}
const maxZ = (xs: number[]) => Math.max(...xs.filter((_, i) => i % 3 === 2));

test("each roof shape on a 10 × 6 m footprint encloses its geometry's volume and covers the footprint once", () => {
  const L = 10, W = 6, wall = 6, rise = 3, base = 20, angle = 0.4;
  const cases: Array<[BuildingPart["roofShape"], number]> = [
    ["flat", L * W * wall],
    ["skillion", L * W * (wall + rise / 2)],
    ["gabled", L * W * (wall + rise / 2)],
    ["hipped", L * W * wall + (rise * W * (3 * L - W)) / 6],
    // A gable less two hip tips, each a pyramid over the triangle |y| + t < a: k·a³/3, with a = share · W/2, k = rise/(W/2).
    ["half-hipped", L * W * (wall + rise / 2) - (2 * (rise / (W / 2)) * (HALF_HIP_SHARE * (W / 2)) ** 3) / 3],
    ["pyramidal", L * W * wall + (rise * L * W) / 3],
  ];
  for (const [shape, volume] of cases) {
    const m = buildingMesh(part(shape, shape === "flat" ? 0 : rise, wall), rect(L, W, angle), base);
    assert.ok(Math.abs(roofPlanArea(m.roof) - L * W) < 1e-6, `${shape}: the roof covers ${roofPlanArea(m.roof)} m², not ${L * W}`);
    assert.ok(Math.abs(roofVolume(m, base) - volume) < 1e-6, `${shape}: volume ${roofVolume(m, base)} ≠ ${volume}`);
    assert.ok(Math.abs(maxZ(m.roof) - (base + wall + (shape === "flat" ? 0 : rise))) < 1e-9, `${shape}: the top is the ridge`);
    // Every wall top is the roof's own height there: no gap between the walls and the roof.
    assert.ok(maxZ(m.wall) <= maxZ(m.roof) + 1e-9);
  }
});

test("curved and two-pitch roofs enclose their geometry's volume, faceted from outside, and cover the footprint once", () => {
  const wall = 5, rise = 4, base = 10;
  const circle = (R: number, n = 64): Vec2[] => Array.from({ length: n }, (_, i) => [R * Math.cos((2 * Math.PI * i) / n) + 30, R * Math.sin((2 * Math.PI * i) / n) - 7]);
  const R = 6, disc = circle(R), discArea = Math.abs(roofPlanArea(buildingMesh(part("flat", 0), disc, 0).roof));
  const L = 12, W = 8, box = rect(L, W, 0.3);
  // [shape, footprint, its area, the roof's volume over the eaves by its formula, how much more the facets may hold]
  const cases: Array<[BuildingPart["roofShape"], Vec2[], number, number, number]> = [
    ["gambrel", box, L * W, 0.65 * rise * W * L, 1e-9],
    ["dome", disc, discArea, (2 / 3) * Math.PI * R * R * rise, 0.06],
    ["cone", disc, discArea, (1 / 3) * Math.PI * R * R * rise, 0.06],
    ["round", box, L * W, (Math.PI / 4) * W * rise * L, 0.06],
  ];
  for (const [shape, fp, area, roofV, slack] of cases) {
    const m = buildingMesh(part(shape, rise, wall), fp, base);
    assert.ok(Math.abs(roofPlanArea(m.roof) - area) < 1e-6, `${shape}: the roof covers ${roofPlanArea(m.roof)} m², not ${area}`);
    const v = roofVolume(m, base) - area * wall;
    assert.ok(v >= roofV * (1 - 0.01) && v <= roofV * (1 + slack), `${shape}: ${v.toFixed(2)} m³ over the eaves, the formula says ${roofV.toFixed(2)}`);
    assert.ok(Math.abs(maxZ(m.roof) - (base + wall + rise)) < 1e-9, `${shape}: the top is the rise`);
    assert.ok(maxZ(m.wall) <= maxZ(m.roof) + 1e-9);
  }
  // A mansard: steeper than a hipped roof low down, so it holds more, and never more than the box of its rise.
  const hipped = roofVolume(buildingMesh(part("hipped", rise, wall), box, base), base);
  const mansard = roofVolume(buildingMesh(part("mansard", rise, wall), box, base), base);
  assert.ok(mansard > hipped && mansard < L * W * (wall + rise), `mansard ${mansard} against hipped ${hipped}`);
});

test("a courtyard is cut out of the roof, and its walls face into it", () => {
  const outer: Vec2[] = [[0, 0], [20, 0], [20, 16], [0, 16]];
  const court: Vec2[] = [[6, 4], [6, 10], [13, 10], [13, 4]];
  for (const shape of ["flat", "gabled", "hipped", "pyramidal", "dome"] as const) {
    const m = buildingMesh(part(shape, shape === "flat" ? 0 : 3), outer, 0, undefined, [court]);
    assert.ok(Math.abs(roofPlanArea(m.roof) - (20 * 16 - 7 * 6)) < 1e-6, `${shape}: the roof covers ${roofPlanArea(m.roof)} m²`);
    // No roof triangle's middle lies in the courtyard.
    for (let i = 0; i < m.roof.length; i += 9) {
      const cx = (m.roof[i]! + m.roof[i + 3]! + m.roof[i + 6]!) / 3, cy = (m.roof[i + 1]! + m.roof[i + 4]! + m.roof[i + 7]!) / 3;
      assert.ok(!(cx > 6 && cx < 13 && cy > 4 && cy < 10), `${shape}: a roof triangle over the courtyard at ${cx}, ${cy}`);
    }
    assert.equal(m.walls.length, 8, "four walls outside, then four round the courtyard");
    // The open air is on each wall's right: outside for the first four, the courtyard's middle for the rest.
    m.walls.forEach((w, i) => {
      const mid: Vec2 = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
      const right: Vec2 = [(w.b[1] - w.a[1]) / w.lengthM, -(w.b[0] - w.a[0]) / w.lengthM];
      const toward = i < 4 ? [mid[0] - 10, mid[1] - 8] : [9.5 - mid[0], 7 - mid[1]];
      assert.ok(right[0] * toward[0]! + right[1] * toward[1]! > 0, `${shape}: wall ${i} faces the wrong way`);
    });
  }
});

test("a gabled ridge runs along the long side; roof:orientation=across turns it", () => {
  const along = buildingMesh(part("gabled", 3), rect(12, 6), 0);
  const across = buildingMesh({ ...part("gabled", 3), roofAcross: true }, rect(12, 6), 0);
  const ridge = (m: ReturnType<typeof buildingMesh>) => {
    const top: Vec2[] = [];
    for (let i = 0; i < m.roof.length; i += 3) if (Math.abs(m.roof[i + 2]! - 9) < 1e-9) top.push([m.roof[i]!, m.roof[i + 1]!]);
    const xs = top.map((p) => p[0]), ys = top.map((p) => p[1]);
    return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  };
  assert.deepEqual(ridge(along).map(Math.round), [12, 0]);
  assert.deepEqual(ridge(across).map(Math.round), [0, 6]);
});

test("an L-shaped house: the gabled roof covers the footprint once and never rises past its ridge", () => {
  const L: Vec2[] = [[0, 0], [14, 0], [14, 5], [5, 5], [5, 12], [0, 12]];
  const area = 14 * 5 + 5 * 7;
  for (const shape of ["gabled", "hipped", "flat", "skillion"] as const) {
    const m = buildingMesh(part(shape, 2.5), L, 0);
    assert.ok(Math.abs(roofPlanArea(m.roof) - area) < 1e-6, `${shape}: covers ${roofPlanArea(m.roof)}`);
    assert.ok(maxZ(m.roof) <= 6 + 2.5 + 1e-9);
  }
  assert.equal(triangulate(L).length, L.length - 2);
});

test("the minimum rectangle of a rotated rectangle is that rectangle", () => {
  const r = minimumRectangle(rect(20, 8, 1.1));
  assert.ok(Math.abs(r.halfLength - 10) < 1e-9 && Math.abs(r.halfWidth - 4) < 1e-9);
  assert.ok(Math.abs(Math.abs(r.along[0] * Math.cos(1.1) + r.along[1] * Math.sin(1.1)) - 1) < 1e-9);
});

test("heights say where they came from: a tag is observed, levels derived, nothing synthetic", () => {
  const ring: Array<[number, number]> = [[37.85, -122.48], [37.85, -122.4799], [37.8501, -122.4799]];
  const tagged = partFromTags("way/1", ring, [], { building: "yes", height: "12 m", "roof:shape": "gabled", "roof:height": "3" });
  assert.equal(tagged.wallHeightM, 9);
  assert.deepEqual([tagged.provenance.height, tagged.provenance.roof], ["observed", "observed"]);
  const levels = partFromTags("way/2", ring, [], { building: "apartments", "building:levels": "4" });
  assert.equal(levels.wallHeightM, 12);
  assert.equal(levels.provenance.height, "derived");
  assert.equal(levels.roofShape, "flat");
  assert.equal(levels.provenance.roof, "synthetic", "an untagged roof is drawn flat and says it is a default");
  const bare = partFromTags("way/3", ring, [], { building: "garage" });
  assert.equal(bare.wallHeightM, 3);
  assert.equal(bare.provenance.height, "synthetic");
  assert.match(bare.provenance.heightRule, /garage/);
  const onion = partFromTags("way/4", ring, [], { building: "yes", "roof:shape": "onion", height: "20" });
  assert.deepEqual([onion.roofShapeTagged, onion.roofShape], ["onion", "dome"], "a shape not drawn keeps its tag beside the drawn one");
  assert.equal(partFromTags("way/5", ring, [], { building: "barn", "roof:shape": "gambrel" }).roofShape, "gambrel");
  assert.equal(parseLength("40'"), 40 * 0.3048);
  assert.equal(parseLength("12'6\""), 12 * 0.3048 + 6 * 0.0254);
  assert.equal(parseLength("tall"), null);
});

test("building parts replace their outline; a multipolygon gives its outer ring and keeps its courtyard", () => {
  const n = (id: number, lat: number, lon: number) => ({ type: "node" as const, id, lat, lon });
  const answer: { elements: OsmElement[] } = {
    elements: [
      { type: "way" as const, id: 10, nodes: [1, 2, 3, 4, 1], tags: { building: "church" } },
      { type: "way" as const, id: 11, nodes: [5, 6, 7, 8, 5], tags: { "building:part": "yes", height: "30", "roof:shape": "pyramidal" } },
      { type: "way" as const, id: 12, nodes: [21, 22, 23, 24, 21], tags: { building: "house" } },
      { type: "relation" as const, id: 99, members: [{ type: "way", ref: 30, role: "outer" }, { type: "way", ref: 31, role: "inner" }], tags: { type: "multipolygon", building: "school", "building:levels": "2" } },
      { type: "way" as const, id: 30, nodes: [41, 42, 43, 44, 41] },
      { type: "way" as const, id: 31, nodes: [45, 46, 47, 45] },
      n(1, 0, 0), n(2, 0, 0.001), n(3, 0.001, 0.001), n(4, 0.001, 0),
      // The part covers 64 % of the church: it is drawn in the outline's place.
      n(5, 0.0001, 0.0001), n(6, 0.0001, 0.0009), n(7, 0.0009, 0.0009), n(8, 0.0009, 0.0001),
      n(21, 0.01, 0.01), n(22, 0.01, 0.0101), n(23, 0.0101, 0.0101), n(24, 0.0101, 0.01),
      n(41, 0.02, 0.02), n(42, 0.02, 0.022), n(43, 0.022, 0.022), n(44, 0.022, 0.02),
      n(45, 0.0205, 0.0205), n(46, 0.0205, 0.021), n(47, 0.021, 0.021),
    ],
  };
  const ids = osmBuildings(answer).map((p) => p.id).sort();
  assert.deepEqual(ids, ["relation/99", "way/11", "way/12"]);
  const school = osmBuildings(answer).find((p) => p.id === "relation/99")!;
  assert.equal(school.outline.length, 4);
  assert.equal(school.holes.length, 1);
  assert.equal(school.provenance.height, "derived");
});

test("closedRings joins a ring's ways end to end, either way round, and drops a chain that does not close", () => {
  const way = (id: number, nodes: number[]): OsmElement => ({ type: "way", id, nodes });
  assert.deepEqual(closedRings([way(1, [1, 2, 3]), way(2, [1, 5, 4, 3])]), [[1, 2, 3, 4, 5, 1]], "the second way runs the other way");
  assert.deepEqual(closedRings([way(1, [1, 2, 3]), way(2, [3, 4])]), [], "an open chain is no ring");
  assert.deepEqual(closedRings([way(1, [7, 8, 9, 7])]), [[7, 8, 9, 7]]);
});

// Real courtyards from our extract (fixtures/courtyard-buildings.json): Fort Point, whose outside OSM maps as two ways,
// Heath Ceramics in Sausalito, and a building part with two courtyards in San Francisco.
const courts = JSON.parse(readFileSync(new URL("./fixtures/courtyard-buildings.json", import.meta.url), "utf8")) as { elements: OsmElement[] };
/** Metres east and north of a point, by the local plane (good to a millimetre over a building). */
const planeAt = (lat0: number, lon0: number) => ([lat, lon]: [number, number]): Vec2 => [
  (lon - lon0) * 111_320 * Math.cos((lat0 * Math.PI) / 180),
  (lat - lat0) * 110_574,
];

test("real courtyard buildings: the courtyard has no roof, and the walls and the roof's area match the rings", () => {
  const parts = new Map(osmBuildings(courts).map((p) => [p.id, p]));
  const fort = parts.get("relation/5504536")!;
  assert.ok(fort, "Fort Point is drawn: its two outer ways are one ring");
  assert.equal(fort.outline.length, 24, "16 + 10 nodes, less the two shared ends");
  assert.deepEqual(fort.holes.map((h) => h.length), [27], "the parade ground is its one courtyard");
  assert.deepEqual([fort.wallHeightM, fort.provenance.height], [15, "observed"]);
  assert.ok(parts.has("way/1358282761"), "the lighthouse part stands on the fort, which its 12 m² do not replace");
  assert.equal(parts.get("relation/15949967")?.holes.length, 1, "Heath Ceramics' light well");
  const sf = parts.get("relation/9432746")!;
  assert.equal(sf.holes.length, 2, "a building part keeps both its courtyards");
  for (const p of [fort, parts.get("relation/15949967")!, sf]) {
    const at = planeAt(p.outline[0]![0], p.outline[0]![1]);
    const outer = p.outline.map(at), holes = p.holes.map((h) => h.map(at));
    for (const h of holes) assert.ok(h.every((q) => pointInRing([q[1], q[0]], outer.map((o) => [o[1], o[0]] as [number, number]))), `${p.id}: a courtyard lies inside its building`);
    const net = Math.abs(signedArea(outer)) - holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
    for (const shape of ["flat", "hipped", "gabled"] as const) {
      const m = buildingMesh({ ...p, roofShape: shape, roofHeightM: shape === "flat" ? 0 : 4 }, outer, 0, undefined, holes);
      assert.ok(Math.abs(roofPlanArea(m.roof) - net) < 1e-6 * net, `${p.id} ${shape}: the roof covers ${roofPlanArea(m.roof)} m², the rings ${net}`);
      assert.equal(m.walls.length, outer.length + holes.reduce((s, h) => s + h.length, 0), `${p.id} ${shape}: a wall per edge, outside and in`);
      // No roof triangle's middle lies in a courtyard.
      for (let i = 0; i < m.roof.length; i += 9) {
        const mid: [number, number] = [(m.roof[i + 1]! + m.roof[i + 4]! + m.roof[i + 7]!) / 3, (m.roof[i]! + m.roof[i + 3]! + m.roof[i + 6]!) / 3];
        assert.ok(!holes.some((h) => pointInRing(mid, h.map((q) => [q[1], q[0]] as [number, number]))), `${p.id} ${shape}: a roof over the courtyard`);
      }
    }
  }
  const at = planeAt(fort.outline[0]![0], fort.outline[0]![1]);
  const outside = Math.abs(signedArea(fort.outline.map(at))), court = Math.abs(signedArea(fort.holes[0]!.map(at)));
  assert.ok(outside > 3400 && outside < 3700 && court > 1050 && court < 1200,`Fort Point: ${outside} m² outside, ${court} m² of courtyard`);
});

// A stepped tower (fixtures/stepped-tower-osm.json, made up): a relation of an outline and three building:parts.
const stepped = JSON.parse(readFileSync(new URL("./fixtures/stepped-tower-osm.json", import.meta.url), "utf8")) as { elements: OsmElement[] };

test("a stepped tower's parts each extrude from their own base to their own top, under their own roof, on one building's ground", () => {
  const parts = new Map(osmBuildings(stepped).map((p) => [p.id, p]));
  assert.deepEqual([...parts.keys()].sort(), ["way/102", "way/103", "way/104"], "the parts cover the outline, so they stand for it");
  const at = planeAt(22.28, 114.18);
  // [base, eaves, top] of each part's solid, from its walls and roof as meshed on a ground at 0.
  const span = (id: string) => {
    const p = parts.get(id)!;
    const m = buildingMesh(p, p.outline.map(at), 0);
    const roofZ = m.roof.filter((_, i) => i % 3 === 2);
    return [Math.min(...m.walls.map((w) => w.bottomZ)), Math.min(...roofZ), Math.max(...roofZ)].map((v) => Math.round(v * 100) / 100);
  };
  assert.deepEqual(span("way/102"), [0, 12, 12], "the podium: 4 levels × 3 m");
  assert.deepEqual(span("way/103"), [12, 90, 90], "the tower: from building:min_level 4 to building:levels 30");
  assert.deepEqual(span("way/104"), [90, 114, 120], "the setback top: min_height 90 to height 120, its pyramid's 6 m on top");
  assert.equal(parts.get("way/104")!.roofShape, "pyramidal");
  assert.equal(parts.get("way/103")!.roofShape, "flat");
  const tower = parts.get("way/103")!;
  assert.equal(tower.minLevel, 4);
  assert.equal(tower.provenance.baseRule, "building:min_level 4 × 3 m");
  assert.equal(tower.provenance.heightRule, "building:levels × 3 m");
  assert.equal(parts.get("way/104")!.provenance.baseRule, "min_height tag");
  assert.equal(parts.get("way/102")!.provenance.baseRule, undefined, "a part on the ground has no base rule");
  for (const p of parts.values()) assert.equal(p.stack, "way/101", `${p.id} stands on its building's ground`);
  // `min_level` (without the prefix) is read too, and levels at or under it are the part's own above it, and say so.
  const own = partFromTags("way/9", [[0, 0], [0, 1e-4], [1e-4, 1e-4]], [], { "building:part": "yes", min_level: "10", "building:levels": "5" });
  assert.deepEqual([own.minHeightM, own.wallHeightM, own.levels], [30, 45, 15]);
  assert.match(own.provenance.heightRule, /at or under min_level 10: read as the part's own/);
});

test("a tower without parts is unchanged: one solid from the ground to its levels' top, in no building's stack", () => {
  const [p, ...rest] = osmBuildings({ elements: [...stepped.elements.filter((e) => e.type === "node"), { type: "way", id: 7, nodes: [1, 2, 3, 4, 1], tags: { building: "apartments", "building:levels": "40" } }] });
  assert.equal(rest.length, 0);
  assert.deepEqual([p!.minHeightM, p!.wallHeightM, p!.roofHeightM, p!.provenance.heightRule], [0, 120, 0, "building:levels × 3 m"]);
  assert.equal(p!.stack, undefined);
  assert.equal(p!.minLevel, undefined);
  assert.equal(p!.provenance.baseRule, undefined);
});
