// Buildings filled, on real Sausalito data (fixtures/sausalito-buildings.json: OSM, Overture 2026-10-21.0 and the
// NoCal 2018 LiDAR over Bridgeway and Princess, fetched 2026-11-03): Overture adds what OSM lacks and nothing twice,
// the LiDAR gives every untagged building it covers an observed height and a fitted roof, a tag is never overwritten,
// and a courtyard stays open.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildingMesh, osmBuildings, signedArea, type BuildingPart, type OsmElement, type Vec2 } from "./buildings.js";
import {
  FootprintSampler,
  ROOF_CELL_M,
  ROOF_KEEP_ALL,
  footprintsBox,
  osmPartsOf,
  roofStands,
  standingRoof,
  MAX_ROOF_PITCH,
  MAX_ROOF_RMS_M,
  chooseRoof,
  fitRoof,
  measurePart,
  mergeOverture,
  overtureBuildings,
  withEstimate,
  wkbPolygons,
  type FootprintReturns,
  type OvertureAnswer,
} from "./building-fill.js";
import { LAS_CLASS } from "./canopy.js";
import { latToMerc, lonToMerc } from "./ground-sources.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/sausalito-buildings.json", import.meta.url), "utf8")) as {
  osm: { elements: OsmElement[] };
  overture: OvertureAnswer;
  lidar: { dataset: string; returns: Record<string, FootprintReturns> };
};
const osm = () => osmBuildings(fx.osm);
const untagged = (p: BuildingPart): BuildingPart => ({ ...p, provenance: { ...p.provenance, height: "synthetic", roof: "synthetic" } });

test("Overture adds the footprints OSM lacks, never one OSM has, and lends its height estimates to OSM's own", () => {
  const before = osm();
  const { parts, counts } = mergeOverture(before, fx.overture);
  // The rows whose footprint is OSM's are not drawn twice; the Esri footprint an OSM footprint covers is not drawn.
  assert.equal(counts.overtureFromOsm, 5);
  assert.equal(counts.overlapping, 1);
  assert.deepEqual(counts.added, { "Esri Community Maps": 2, "Microsoft ML Buildings": 2 });
  assert.equal(parts.length, before.length + 4);
  for (const p of parts.filter((q) => q.id.startsWith("overture/"))) {
    assert.match(p.provenance.footprintSource, /^(Esri Community Maps|Microsoft ML Buildings) \(Overture 2026-10-21\.0/);
    const mid = p.outline.reduce((q, v) => [q[0] + v[0] / p.outline.length, q[1] + v[1] / p.outline.length], [0, 0]) as [number, number];
    for (const o of before) assert.ok(!pointIn(mid, o.outline), `${p.id} lies in ${o.id}`);
  }
  // Microsoft's heights are estimates: attached to the untagged OSM ways, never as their tag.
  assert.equal(counts.estimatesAttached, 2);
  const est = parts.find((p) => p.id === "way/793296452")!;
  assert.equal(est.provenance.height, "synthetic");
  assert.ok(est.heightEstimate && /Microsoft ML Buildings/.test(est.heightEstimate.source));
  assert.equal(withEstimate(est).provenance.height, "derived");
  assert.ok(Math.abs(withEstimate(est).wallHeightM - est.heightEstimate!.m) < 1e-9);
});

const pointIn = (p: [number, number], r: Array<[number, number]>) => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if (r[i]![0] > p[0] !== r[j]![0] > p[0] && p[1] < ((r[j]![1] - r[i]![1]) * (p[0] - r[i]![0])) / (r[j]![0] - r[i]![0]) + r[i]![1]) inside = !inside;
  return inside;
};

test("an Overture row's WKB is its polygon, closed ring opened, in [lat, lon]", () => {
  const rows = overtureBuildings(fx.overture);
  assert.equal(rows.length, fx.overture.features.length);
  for (const { part } of rows) {
    assert.ok(part.outline.length >= 3);
    const [a, z] = [part.outline[0]!, part.outline.at(-1)!];
    assert.ok(a[0] !== z[0] || a[1] !== z[1], "the closing point is dropped");
    assert.ok(Math.abs(a[0] - 37.855) < 0.01 && Math.abs(a[1] + 122.479) < 0.01, "latitude first, at Sausalito");
  }
  // A little-endian MultiPolygon of two squares.
  const buf = new ArrayBuffer(9 + 2 * (9 + 4 + 5 * 16));
  const dv = new DataView(buf);
  let at = 0;
  dv.setUint8(at, 1), dv.setUint32(at + 1, 6, true), dv.setUint32(at + 5, 2, true), (at += 9);
  for (const off of [0, 10]) {
    dv.setUint8(at, 1), dv.setUint32(at + 1, 3, true), dv.setUint32(at + 5, 1, true), dv.setUint32(at + 9, 5, true), (at += 13);
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]) dv.setFloat64(at, x! + off, true), dv.setFloat64(at + 8, y!, true), (at += 16);
  }
  const polys = wkbPolygons(new Uint8Array(buf));
  assert.equal(polys.length, 2);
  assert.deepEqual(polys[1]![0]![1], [11, 0]);
});

test("the LiDAR gives each untagged Sausalito building an observed height and a fitted roof, and keeps every tag", () => {
  for (const p of mergeOverture(osm(), fx.overture).parts) {
    const r = fx.lidar.returns[p.id];
    if (!r) continue;
    const { part, measure } = measurePart(p, r, fx.lidar.dataset);
    assert.equal(part.provenance.height, "observed", `${p.id}: ${measure.why ?? ""}`);
    if (p.provenance.height === "observed") {
      // A tagged height stands, whatever the returns say.
      assert.ok(Math.abs(part.wallHeightM + part.roofHeightM - (p.wallHeightM + p.roofHeightM)) < 1e-9, p.id);
      assert.equal(part.provenance.heightRule, "height tag");
    } else assert.match(part.provenance.heightRule, /^LiDAR .*NoCal_Wildfires_B5b_QL1_2018/);
    if (p.provenance.roof === "observed") assert.equal(part.roofShape, p.roofShape, `${p.id}: a tagged roof keeps its shape`);
    else assert.match(part.provenance.roofRule ?? "", /^LiDAR fit/);
  }
  // The two tagged gabled shops of Bridgeway, read as if untagged: both sloped, within 2.5 m of their tagged heights.
  for (const id of ["way/1056700067", "way/1056700068"]) {
    const p = osm().find((q) => q.id === id)!;
    const { part } = measurePart(untagged(p), fx.lidar.returns[id]!, fx.lidar.dataset);
    assert.notEqual(part.roofShape, "flat", id);
    assert.ok(Math.abs(part.wallHeightM + part.roofHeightM - (p.wallHeightM + p.roofHeightM)) < 2.5, `${id}: ${part.wallHeightM + part.roofHeightM}`);
  }
  // A house on Princess Street with no tags: a gabled roof, about 8 m above the lowest ground beside it.
  const house = measurePart(osm().find((q) => q.id === "way/793296452")!, fx.lidar.returns["way/793296452"]!, fx.lidar.dataset).part;
  assert.equal(house.roofShape, "gabled");
  assert.ok(house.wallHeightM + house.roofHeightM > 7 && house.wallHeightM + house.roofHeightM < 9.5);
});

test("with no LiDAR returns a building stays synthetic and says so; with an estimate it is derived", () => {
  const p = osm().find((q) => q.id === "way/1570218880")!;
  const none = measurePart(p, { roof: [], ground: [], groundFar: [] }, fx.lidar.dataset);
  assert.equal(none.part.provenance.height, "synthetic");
  assert.ok(none.measure.why);
  assert.equal(withEstimate({ ...p, heightEstimate: { m: 6, source: "test" } }).provenance.height, "derived");
});

test("a courtyard building of Sausalito: its hole is cut from the roof and the LiDAR over the courtyard is not roof", () => {
  const court = osm().find((p) => p.id === "relation/13055702")!;
  assert.equal(court.holes.length, 1);
  const lat0 = court.outline[0]![0], k = Math.cos((lat0 * Math.PI) / 180);
  const to = (r: Array<[number, number]>): Vec2[] => r.map(([la, lo]) => [(lonToMerc(lo) - lonToMerc(court.outline[0]![1])) * k, (latToMerc(la) - latToMerc(lat0)) * k]);
  const fp = to(court.outline), hole = to(court.holes[0]!);
  const m = buildingMesh({ ...court, roofShape: "flat", roofHeightM: 0 }, fp, 0, undefined, [hole]);
  let a = 0;
  for (let i = 0; i < m.roof.length; i += 9)
    a += ((m.roof[i + 3]! - m.roof[i]!) * (m.roof[i + 7]! - m.roof[i + 1]!) - (m.roof[i + 4]! - m.roof[i + 1]!) * (m.roof[i + 6]! - m.roof[i]!)) / 2;
  assert.ok(Math.abs(a - (Math.abs(signedArea(fp)) - Math.abs(signedArea(hole)))) < 1e-6, `the roof covers ${a} m²`);
  assert.equal(m.walls.length, fp.length + hole.length);
  // The sampler: a return over the courtyard is never the roof's; one beside the walls inside it is the ground.
  const s = new FootprintSampler([court]);
  const c = court.holes[0]!.reduce((q, v) => [q[0] + v[0] / court.holes[0]!.length, q[1] + v[1] / court.holes[0]!.length], [0, 0]);
  s.add({ x: lonToMerc(c[1]), y: latToMerc(c[0]), z: 9, cls: 1, ret: 1, returns: 1 });
  s.add({ x: lonToMerc(c[1]), y: latToMerc(c[0]), z: 2, cls: LAS_CLASS.ground, ret: 1, returns: 1 });
  assert.equal(s.returns[0]!.roof.length, 0);
  assert.equal(s.returns[0]!.ground.length, 1);
});

test("a street tree's crown over a roof never raises it, whatever the survey's classes say", () => {
  // A 16 × 8 m flat roof 6 m up; a crown 9 m up covers its east 7 m (the Bridgeway shops under their street trees).
  const lat0 = 37.856, lon0 = -122.48, k = Math.cos((lat0 * Math.PI) / 180);
  const R = 6378137, toLat = (y: number) => lat0 + (y / R) * (180 / Math.PI), toLon = (x: number) => lon0 + (x / (R * k)) * (180 / Math.PI);
  const outline = ([[0, 0], [16, 0], [16, 8], [0, 8]] as Vec2[]).map(([x, y]) => [toLat(y), toLon(x)] as [number, number]);
  const p: BuildingPart = { ...untagged(osm()[0]!), id: "test/under-a-crown", outline, holes: [] };
  const at = (x: number, y: number, z: number, cls: number, returns: number) => ({ x: lonToMerc(toLon(x)), y: latToMerc(toLat(y)), z, cls, ret: 1, returns });
  const survey = (roofClass: number, crown: (x: number, y: number) => { cls: number; returns: number }) => {
    const s = new FootprintSampler([p]);
    for (let x = 0.3; x < 16; x += 0.7)
      for (let y = 0.3; y < 8; y += 0.7) {
        if (x < 9) s.add(at(x, y, 106, roofClass, 1));
        // Under a crown most pulses reach the roof after the leaves; some stop in them.
        else s.add(at(x, y, 109 + 0.3 * Math.sin(x * y), crown(x, y).cls, crown(x, y).returns));
      }
    for (let i = 0; i < 20; i++) s.add(at(-2, i * 0.4, 100, LAS_CLASS.ground, 1));
    return measurePart(p, s.returns[0]!, fx.lidar.dataset);
  };
  const top = (m: ReturnType<typeof measurePart>) => m.part.wallHeightM + m.part.roofHeightM;
  // NoCal 2018: nothing above the ground classed (1); a pulse through leaves gives more returns after its first.
  const nocal = survey(1, (x, y) => ({ cls: 1, returns: (Math.round(x * 7 + y * 3) % 5) + 2 }));
  assert.ok(Math.abs(top(nocal) - 6) < 0.2, `under a crown: ${top(nocal)} m (${nocal.part.provenance.heightRule})`);
  assert.match(nocal.part.provenance.heightRule ?? "", /first returns of pulses that went on through \(leaves\) left out/);
  // A survey that classes buildings (6): its building returns alone are the roof, even where a dense crown stops a pulse.
  const classed = survey(LAS_CLASS.building, () => ({ cls: 1, returns: 1 }));
  assert.ok(Math.abs(top(classed) - 6) < 0.2, `classed: ${top(classed)} m`);
  assert.match(classed.part.provenance.heightRule ?? "", /returns classed building/);
  // ARRA GoldenGate 2010 classes its roofs medium vegetation (4): a class alone never takes a roof away.
  const goldenGate = survey(4, (x, y) => ({ cls: 4, returns: (Math.round(x * 7 + y * 3) % 5) + 2 }));
  assert.ok(Math.abs(top(goldenGate) - 6) < 0.2, `GoldenGate: ${top(goldenGate)} m`);
});

// A dense survey over a downtown gave 2.8 million roof returns for one zoom-16 tile, and that tile's fill ran out of a
// Worker's memory every time it was asked (15 tiles of downtown San Francisco, 2026-11-26): past its first returns a roof
// keeps one a cell.
test("a roof surveyed at 100 returns a square metre keeps one a cell past its first, and stands as tall", () => {
  const lat0 = 37.788, lon0 = -122.4075, k = Math.cos((lat0 * Math.PI) / 180);
  const R = 6378137, toLat = (y: number) => lat0 + (y / R) * (180 / Math.PI), toLon = (x: number) => lon0 + (x / (R * k)) * (180 / Math.PI);
  const outline = ([[0, 0], [30, 0], [30, 20], [0, 20]] as Vec2[]).map(([x, y]) => [toLat(y), toLon(x)] as [number, number]);
  const p: BuildingPart = { ...untagged(osm()[0]!), id: "test/a-dense-roof", outline, holes: [] };
  const at = (x: number, y: number, z: number, cls: number) => ({ x: lonToMerc(toLon(x)), y: latToMerc(toLat(y)), z, cls, ret: 1, returns: 1 });
  const s = new FootprintSampler([p]);
  let n = 0;
  for (let x = 0.05; x < 30; x += 0.1)
    for (let y = 0.05; y < 20; y += 0.1, n++) s.add(at(x, y, 140 + 0.05 * Math.sin(37 * n), n % 5 ? 1 : LAS_CLASS.building));
  for (let i = 0; i < 40; i++) s.add(at(-2, i * 0.5, 100, LAS_CLASS.ground));
  const got = s.returns[0]!, cells = (30 / ROOF_CELL_M + 1) * (20 / ROOF_CELL_M + 1);
  assert.ok(n >= 59_000, `${n} roof returns surveyed`);
  assert.ok(got.roof.length / 3 <= ROOF_KEEP_ALL + cells, `${got.roof.length / 3} roof returns kept of ${n}: at most one a cell (${cells}) past the first ${ROOF_KEEP_ALL}`);
  assert.ok((got.building?.length ?? 0) / 3 <= ROOF_KEEP_ALL + cells, "and as many classed building");
  const m = measurePart(p, got, fx.lidar.dataset);
  assert.ok(Math.abs(m.part.wallHeightM + m.part.roofHeightM - 40) < 0.2, `it stands ${m.part.wallHeightM + m.part.roofHeightM} m (${m.part.provenance.heightRule})`);
});

test("the fit recovers each shape from noisy returns over a 12 × 8 m house, and keeps a tree out", () => {
  const fp: Vec2[] = [[0, 0], [12, 0], [12, 8], [0, 8]];
  let seed = 3;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (const shape of ["flat", "gabled", "hipped", "skillion"] as const) {
    const rise = shape === "flat" ? 0 : 2.5;
    const m = buildingMesh({ minHeightM: 0, wallHeightM: 6, roofHeightM: rise, roofShape: shape, roofDirectionDeg: shape === "skillion" ? 180 : null, roofAcross: false }, fp, 100);
    const pts: number[] = [];
    for (let x = 0.3; x < 12; x += 0.7)
      for (let y = 0.3; y < 8; y += 0.7) {
        // The roof's height under (x, y): the highest roof triangle over it.
        let z = 100 + 6;
        for (let i = 0; i < m.roof.length; i += 9) {
          const [ax, ay, az, bx, by, bz, cx, cy, cz] = m.roof.slice(i, i + 9) as number[];
          const d = (by! - cy!) * (ax! - cx!) + (cx! - bx!) * (ay! - cy!);
          const l1 = ((by! - cy!) * (x - cx!) + (cx! - bx!) * (y - cy!)) / d, l2 = ((cy! - ay!) * (x - cx!) + (ax! - cx!) * (y - cy!)) / d;
          if (l1 >= -1e-9 && l2 >= -1e-9 && 1 - l1 - l2 >= -1e-9) z = l1 * az! + l2 * bz! + (1 - l1 - l2) * cz!;
        }
        // A tree over one corner: 4 m above the roof.
        const tree = x > 9 && y > 5;
        pts.push(x, y, z + 0.1 * rnd() + (tree ? 4 : 0));
      }
    const f = fitRoof(fp, pts)!;
    assert.equal(f.shape, shape);
    assert.ok(Math.abs(f.topZ - (106 + rise)) < 0.15, `${shape}: top ${f.topZ}`);
  }
});

test("a crown that covers a whole footprint is not read as a roof 30 m tall: no fit, so the estimate or the default stands", () => {
  // A 12 × 8 m house wholly under a redwood: the first returns are the crown's side, a cone from 12 m at the edge to 34 m.
  const fp: Vec2[] = [[0, 0], [12, 0], [12, 8], [0, 8]];
  const cone: number[] = [], rough: number[] = [];
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let x = 0.3; x < 12; x += 0.7)
    for (let y = 0.3; y < 8; y += 0.7) {
      cone.push(x, y, 100 + 34 - 5.5 * Math.hypot(x - 6, y - 4) + 0.1 * rnd());
      // A broad crown's top: a level with metres of scatter.
      rough.push(x, y, 100 + 22 + 14 * rnd());
    }
  for (const [what, pts] of [["a cone", cone], ["a rough top", rough]] as const) {
    const f = fitRoof(fp, pts);
    assert.ok(!f || f.topZ - f.eaveZ <= MAX_ROOF_PITCH * 6, `${what}: a rise of ${f && f.topZ - f.eaveZ} m`);
    assert.ok(!f || f.rmsM <= MAX_ROOF_RMS_M, `${what}: rms ${f?.rmsM}`);
    assert.equal(chooseRoof(fp, pts, "test")?.fit.topZ ?? null, f?.topZ ?? null);
    assert.equal(f, null, `${what} fitted ${f?.shape} to ${f?.topZ}`);
  }
  // A steep real roof stays: an A-frame of 55° over the 8 m span (5.7 m of rise).
  const m = buildingMesh({ minHeightM: 0, wallHeightM: 3, roofHeightM: 5.7, roofShape: "gabled", roofDirectionDeg: null, roofAcross: false }, fp, 100);
  const aframe: number[] = [];
  for (let x = 0.3; x < 12; x += 0.7) for (let y = 0.3; y < 8; y += 0.7) aframe.push(x, y, roofZ(m.roof, x, y)! + 0.1 * rnd());
  const f = fitRoof(fp, aframe)!;
  assert.equal(f.shape, "gabled");
  assert.ok(Math.abs(f.topZ - 108.7) < 0.2, `an A-frame's top ${f.topZ}`);
});

test("a stored part whose fitted roof is steeper than a roof does not stand; a tagged roof and a real pitch do", () => {
  // Mill Valley's way/966767802 as production stored it (2026-11-24): a hipped roof rising 30.7 m over a 14 × 10 m house.
  const lat0 = 37.906, lon0 = -122.545, k = Math.cos((lat0 * Math.PI) / 180), R = 6378137;
  const outline = ([[0, 0], [14, 0], [14, 10], [0, 10]] as Vec2[]).map(([x, y]) => [lat0 + (y / R) * (180 / Math.PI), lon0 + (x / (R * k)) * (180 / Math.PI)] as [number, number]);
  const part = (roofHeightM: number, roof: "derived" | "observed") => ({ ...untagged(osm()[0]!), outline, roofShape: "hipped" as const, roofAcross: false, roofDirectionDeg: null, roofHeightM, provenance: { ...untagged(osm()[0]!).provenance, roof } });
  assert.equal(roofStands(part(30.7, "derived")), false);
  assert.equal(roofStands(part(4, "derived")), true);
  assert.equal(roofStands(part(30.7, "observed")), true);
  // A viewer that still holds the stored part draws it without that roof: its estimate, else its use's default levels.
  const fallen = { ...part(30.7, "derived"), use: "yes", wallHeightM: 6.2, groundM: 53.4 };
  const stood = standingRoof(fallen);
  assert.deepEqual([stood.roofShape, stood.roofHeightM, stood.wallHeightM, stood.groundM, stood.provenance.roof, stood.provenance.height], ["flat", 0, 6, undefined, "synthetic", "synthetic"]);
  assert.match(stood.provenance.heightRule, /steeper than a roof \(a crown over it\): 2 levels × 3 m/);
  const est = standingRoof({ ...fallen, heightEstimate: { m: 7.4, source: "Microsoft ML Buildings (Overture 2026-10-21.0)" } });
  assert.deepEqual([est.wallHeightM, est.provenance.height], [7.4, "derived"]);
  assert.equal(standingRoof(part(4, "derived")).roofHeightM, 4);
});

/** The plan area a mesh's roof covers, each triangle with its sign (a fold or a gap would show). */
const planArea = (roof: number[]) => {
  let a = 0;
  for (let i = 0; i < roof.length; i += 9) a += ((roof[i + 3]! - roof[i]!) * (roof[i + 7]! - roof[i + 1]!) - (roof[i + 4]! - roof[i + 1]!) * (roof[i + 6]! - roof[i]!)) / 2;
  return a;
};
/** The roof's height under (x, y): the roof triangle over it. */
const roofZ = (roof: number[], x: number, y: number) => {
  for (let i = 0; i < roof.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = roof.slice(i, i + 9) as number[];
    const d = (by! - cy!) * (ax! - cx!) + (cx! - bx!) * (ay! - cy!);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((by! - cy!) * (x - cx!) + (cx! - bx!) * (y - cy!)) / d, l2 = ((cy! - ay!) * (x - cx!) + (ax! - cx!) * (y - cy!)) / d;
    if (l1 >= -1e-9 && l2 >= -1e-9 && 1 - l1 - l2 >= -1e-9) return l1 * az! + l2 * bz! + (1 - l1 - l2) * cz!;
  }
  return null;
};
/** A footprint's rings in ground metres about its first corner, as `measurePart` fits them. */
const frameOf = (p: BuildingPart) => {
  const lat0 = p.outline[0]![0], lon0 = p.outline[0]![1], k = Math.cos((lat0 * Math.PI) / 180);
  const to = (r: Array<[number, number]>): Vec2[] => r.map(([la, lo]) => [(lonToMerc(lo) - lonToMerc(lon0)) * k, (latToMerc(la) - latToMerc(lat0)) * k]);
  return { fp: to(p.outline), holes: p.holes.map(to) };
};

test("a stepped roof and a gable beside a flat wing are fitted as their planes, drawn as their regions with a wall up the step", () => {
  // A 16 × 8 m house at Sausalito's latitude: its west half a flat roof 6 m up, its east half 3 m higher (a hillside
  // step); then a gable over the west half beside a flat east wing. Returns every 0.7 m, 5 cm of noise, a tree.
  const lat0 = 37.855, lon0 = -122.479, k = Math.cos((lat0 * Math.PI) / 180);
  const R = 6378137, toLat = (y: number) => lat0 + (y / R) * (180 / Math.PI), toLon = (x: number) => lon0 + (x / (R * k)) * (180 / Math.PI);
  const local: Vec2[] = [[0, 0], [16, 0], [16, 8], [0, 8]];
  const outline = local.map(([x, y]) => [toLat(y), toLon(x)] as [number, number]);
  const cases: Array<[string, number, (x: number, y: number) => number]> = [
    ["stepped", 9, (x) => (x < 8 ? 6 : 9)],
    ["gable and flat wing", 8.5, (x, y) => (x < 8 ? 6 + 2.5 * (1 - Math.abs(y - 4) / 4) : 7)],
  ];
  for (const [name, top, truth] of cases) {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    const roof: number[] = [];
    const ground = 100;
    for (let x = 0.3; x < 16; x += 0.7)
      for (let y = 0.3; y < 8; y += 0.7) roof.push(lonToMerc(toLon(x)), latToMerc(toLat(y)), ground + truth(x, y) + 0.05 * rnd() + (x > 13.5 && y > 6 ? 3 : 0));
    const p: BuildingPart = { ...untagged(osm()[0]!), id: `test/${name}`, outline, holes: [] };
    const returns = { roof, ground: [ground, ground, ground, ground], groundFar: [] };
    const one = measurePart(p, returns, fx.lidar.dataset, undefined, { planes: false });
    const { part, measure } = measurePart(p, returns, fx.lidar.dataset);
    assert.ok(part.roofFaces, `${name}: drawn as faces (${part.provenance.roofRule})`);
    assert.match(part.provenance.roofRule ?? "", /planes by RANSAC .*drawn as their regions/);
    assert.ok(measure.choice!.fit.support > measure.choice!.single!.support + 0.08, `${name}: the faces beat one shape`);
    assert.ok(Math.abs(part.wallHeightM + part.roofHeightM - top) < 0.2, `${name}: top ${part.wallHeightM + part.roofHeightM}`);
    // Drawn in another frame (a scene's: shifted and turned 0.3°), the roof is the truth away from the boundaries.
    const turn = 0.3 * (Math.PI / 180), c = Math.cos(turn), s = Math.sin(turn);
    const scene = (q: Vec2): Vec2 => [q[0] * c - q[1] * s + 250, q[0] * s + q[1] * c - 80];
    const m = buildingMesh(part, local.map(scene), 0);
    const mOne = buildingMesh(one.part, local.map(scene), 0);
    assert.ok(Math.abs(planArea(m.roof) - 128) < 1e-6, `${name}: the roof covers ${planArea(m.roof)} m² once`);
    let worst = 0, worstOne = 0;
    for (const [x, y] of [[2, 2], [3, 4], [5, 6.5], [11, 2], [12, 5], [14, 1.5]] as Vec2[]) {
      const [sx, sy] = scene([x, y]);
      worst = Math.max(worst, Math.abs(roofZ(m.roof, sx, sy)! - truth(x, y)));
      worstOne = Math.max(worstOne, Math.abs(roofZ(mOne.roof, sx, sy)! - truth(x, y)));
    }
    assert.ok(worst < 0.25, `${name}: the faces are ${worst} m off the truth`);
    assert.ok(worstOne > 0.5, `${name}: one shape was ${worstOne} m off (a roof it cannot draw)`);
    // Inside the footprint a wall rises up the step.
    assert.ok(m.walls.slice(4).some((w) => w.topZ - w.bottomZ > 0.5), `${name}: a wall up the step`);
  }
});

test("on Sausalito's real returns the several-plane fit draws each roof about as well as one shape or better, and reads the tagged gables as gables", () => {
  for (const p of mergeOverture(osm(), fx.overture).parts) {
    const r = fx.lidar.returns[p.id];
    if (!r || p.provenance.roof === "observed") continue;
    const { part, measure } = measurePart(p, r, fx.lidar.dataset);
    const ch = measure.choice!;
    assert.ok(ch.fit.support >= (ch.single?.support ?? 0) - 0.05 - 1e-9, `${p.id}: ${part.provenance.roofRule}`);
    const { fp, holes } = frameOf(p);
    const area = Math.abs(signedArea(fp)) - holes.reduce((a, h) => a + Math.abs(signedArea(h)), 0);
    assert.ok(Math.abs(planArea(buildingMesh(part, fp, 0, undefined, holes).roof) - area) < 1e-3, `${p.id}: the roof covers its footprint once`);
  }
  // Bridgeway's two tagged gabled shops, read as if untagged: one shape a roof read both as hipped (low pitches); the
  // planes read two faces falling opposite ways, a gable.
  for (const id of ["way/1056700067", "way/1056700068"]) {
    const p = untagged(osm().find((q) => q.id === id)!);
    assert.equal(measurePart(p, fx.lidar.returns[id]!, fx.lidar.dataset, undefined, { planes: false }).part.roofShape, "hipped", id);
    assert.equal(measurePart(p, fx.lidar.returns[id]!, fx.lidar.dataset).part.roofShape, "gabled", id);
  }
});

test("a region Overpass refuses is buildings unavailable, never an empty set, and no footprints have no box", () => {
  // Zermatt or Fuji with Overpass down: every tile refused. No parts, a reason naming each tile, and no box.
  const refused = osmPartsOf([
    { tile: "14/8529/5806", answer: null, error: "HTTP 0 ECONNREFUSED" },
    { tile: "14/8530/5806", answer: null, error: "HTTP 0 ECONNREFUSED" },
  ]);
  assert.equal(refused.parts.length, 0);
  assert.deepEqual(refused.unavailable?.tiles, ["14/8529/5806", "14/8530/5806"]);
  assert.match(refused.unavailable!.reason, /^buildings unavailable: 2 of 2 OSM tiles not read \(HTTP 0 ECONNREFUSED\)/);
  assert.equal(footprintsBox(refused.parts), null);
  // The render's record stays JSON: a box of no footprints was [Infinity, …], which no JSON reader takes back.
  assert.deepEqual(JSON.parse(JSON.stringify({ box: footprintsBox([]) })), { box: null });

  // One tile read twice (a part on both answers counted once), one refused: the read parts, the other tile named.
  const half = osmPartsOf([
    { tile: "14/2617/6328", answer: fx.osm },
    { tile: "14/2617/6329", answer: fx.osm },
    { tile: "14/2618/6328", answer: null, error: "HTTP 504" },
  ]);
  assert.equal(half.parts.length, osm().length);
  assert.deepEqual(half.unavailable?.tiles, ["14/2618/6328"]);
  const box = footprintsBox(half.parts)!;
  assert.ok(box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3]);
  for (const p of half.parts) for (const [la, lo] of p.outline) assert.ok(lo >= box[0] && lo <= box[2] && la >= box[1] && la <= box[3]);
  assert.equal(osmPartsOf([{ tile: "14/2617/6328", answer: fx.osm }]).unavailable, null, "every tile read: nothing unavailable");
});
