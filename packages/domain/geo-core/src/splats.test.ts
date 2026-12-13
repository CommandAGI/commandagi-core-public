// Captured places as splats: a capture lands where its cameras' GPS says, even when its frame is rolled, scaled and
// a fix jumps; its tiles hold every splat once; a coarse level keeps a cluster's mass, place and colour; the viewer's
// level grows coarser with distance; and a capture whose imagery we may not serve is never drawn.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applySimilarity,
  CAPTURES_FOLDER,
  captureCovers,
  captureLabel,
  capturePlacement,
  captureSourceOf,
  concatClouds,
  covarianceOf,
  emptyCloud,
  encodeSpz,
  fileCapture,
  fitUprightSimilarity,
  fromCovariance,
  levelsWithinBudget,
  mayDrawCapture,
  mergeCloud,
  mulMat,
  mulVec,
  quatToMat,
  rotationBetween,
  shBasis,
  shRest,
  splatLevelFor,
  tileCloud,
  transformCloud,
  type SplatCapture,
  type Vec3,
} from "./splats.js";
import { SPLATS_SOURCE, groundDoorPath, parseGroundDoorPath } from "./ground-sources.js";
import { enuToGeodetic, geodeticToEnu } from "./geodesy.js";

const close = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (±${tol})`);

function axisAngle(axis: Vec3, rad: number): [number, number, number, number] {
  const m = Math.hypot(...axis), s = Math.sin(rad / 2);
  return [Math.cos(rad / 2), (axis[0] / m) * s, (axis[1] / m) * s, (axis[2] / m) * s];
}

test("a street capture's frame is put on the ground its GPS names, with a jumped fix left out", () => {
  // The truth: an SfM frame 0.37 of a metre to its unit, y down (as COLMAP's cameras look), turned and rolled.
  const truthR = mulMat(quatToMat(axisAngle([0.2, 1, 0.1], 2.1)), quatToMat(axisAngle([1, 0, 0], Math.PI / 2)));
  const scale = 1 / 0.37, t: Vec3 = [120, -45, 3.2];
  // Cameras along an L-shaped street (a turn at a corner), ENU metres, 1.4 m over a gentle slope.
  const enu: Vec3[] = [];
  for (let i = 0; i < 30; i++) enu.push(i < 20 ? [i * 6, i * 0.5, 4 + i * 0.05 + 1.4] : [114 + (i - 19) * 0.4, 10 + (i - 19) * 6, 5 + 1.4]);
  // The SfM frame's points, from ENU by the inverse of the truth.
  const inv = (p: Vec3): Vec3 => {
    const d: Vec3 = [(p[0] - t[0]) / scale, (p[1] - t[1]) / scale, (p[2] - t[2]) / scale];
    const RT = [truthR[0], truthR[3], truthR[6], truthR[1], truthR[4], truthR[7], truthR[2], truthR[5], truthR[8]] as const;
    return [RT[0] * d[0] + RT[1] * d[1] + RT[2] * d[2], RT[3] * d[0] + RT[4] * d[1] + RT[5] * d[2], RT[6] * d[0] + RT[7] * d[1] + RT[8] * d[2]];
  };
  const src = enu.map(inv);
  // The frame's up: ENU +z seen in the SfM frame, with a camera's few degrees of roll as noise.
  const upTrue = mulVec([truthR[0], truthR[3], truthR[6], truthR[1], truthR[4], truthR[7], truthR[2], truthR[5], truthR[8]], [0, 0, 1]);
  const up: Vec3 = [upTrue[0] + 0.01, upTrue[1] - 0.008, upTrue[2]];
  // GPS: ±1 m of noise (deterministic), and one fix 25 m off.
  const gps = enu.map((p, i): Vec3 => [p[0] + Math.sin(i * 7.1) * 0.8, p[1] + Math.cos(i * 3.3) * 0.8, p[2]]);
  gps[12] = [gps[12]![0] + 25, gps[12]![1] - 10, gps[12]![2]];
  const fit = fitUprightSimilarity(src, gps, up);
  assert.equal(fit.inliers[12], false, "the jumped fix is left out");
  assert.equal(fit.inliers.filter(Boolean).length, 29);
  close(fit.similarity.scale, scale, scale * 0.01, "scale");
  assert.ok(fit.rmsM < 1.2, `rms ${fit.rmsM}`);
  // A point 30 m off the street (a façade) lands within half a metre of where it is.
  const facade: Vec3 = [60, 25, 12];
  const got = applySimilarity(fit.similarity, inv(facade));
  assert.ok(Math.hypot(got[0] - facade[0], got[1] - facade[1], got[2] - facade[2]) < 0.8, `façade ${got}`);

  // A phone on a dashboard looks 8° down: its up leans along the street. The cameras' heights take the lean out.
  const RT = [truthR[0], truthR[3], truthR[6], truthR[1], truthR[4], truthR[7], truthR[2], truthR[5], truthR[8]] as const;
  const across = mulVec(RT as never, [0, 1, 0]);
  const leaning = mulVec(quatToMat(axisAngle(across, (8 * Math.PI) / 180)), upTrue);
  const tilted = fitUprightSimilarity(src, gps, leaning);
  close(tilted.tiltDeg, 8, 0.6, "the lean found");
  const far: Vec3 = [110, 3, 25];
  const at = applySimilarity(tilted.similarity, inv(far));
  assert.ok(Math.abs(at[2] - far[2]) < 0.8, `the far end's height: ${at[2]} vs ${far[2]}`);
  const unfixed = applySimilarity(fitUprightSimilarity(src, gps, leaning, { tiltRidgeM: 1e6 }).similarity, inv(far));
  assert.ok(Math.abs(unfixed[2] - far[2]) > 3, `without the heights the far end is metres off (${unfixed[2]})`);
});

test("rotationBetween takes one direction to another, opposite ones too", () => {
  for (const [a, b] of [[[0, -1, 0], [0, 0, 1]], [[1, 2, 3], [-3, 1, 0.5]], [[0, 0, 1], [0, 0, -1]]] as [Vec3, Vec3][]) {
    const r = mulVec(rotationBetween(a, b), a);
    const m = Math.hypot(...a), n = Math.hypot(...b);
    for (let k = 0; k < 3; k++) close(r[k]! / m, b[k]! / n, 1e-9, `axis ${k}`);
  }
});

const unit = (v: Vec3): Vec3 => {
  const m = Math.hypot(...v);
  return [v[0] / m, v[1] / m, v[2] / m];
};

function cloudOf(rows: Array<{ p: Vec3; s: Vec3; q?: [number, number, number, number]; c: [number, number, number, number] }>, shDegree = 0) {
  const c = emptyCloud(rows.length, shDegree);
  rows.forEach((r, i) => {
    c.positions.set(r.p, i * 3), c.scales.set(r.s, i * 3), c.rotations.set(r.q ?? [1, 0, 0, 0], i * 4), c.colors.set(r.c, i * 4);
  });
  return c;
}

/** A splat's view-dependent colour seen from direction d (gsplat's SH sum, the degree-0 part left out). */
function shColour(c: ReturnType<typeof emptyCloud>, i: number, d: Vec3): Vec3 {
  const y = shBasis(d, c.shDegree), rest = shRest(c.shDegree);
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < rest; k++) for (let ch = 0; ch < 3; ch++) out[ch] = out[ch]! + y[k]! * c.sh[(i * rest + k) * 3 + ch]!;
  return out;
}

test("a capture moved into the world's frame shows each splat's view-dependent colour from the same place", () => {
  // A splat with every SH coefficient of degree 3 set (glass: bright from one side), moved by a turn and a scale.
  const c = cloudOf([{ p: [2, -1, 4], s: [0.2, 0.1, 0.05], c: [0.5, 0.4, 0.3, 1] }], 3);
  for (let k = 0; k < c.sh.length; k++) c.sh[k] = Math.sin(k * 1.7) * 0.3;
  const sim = { scale: 18, rotation: mulMat(quatToMat(axisAngle([0.3, -1, 0.5], 2.2)), quatToMat(axisAngle([1, 0, 0], Math.PI / 2))), translation: [-50, 16, -3] as Vec3 };
  const m = transformCloud(c, sim);
  // From an eye at E in the old frame the splat is seen along d; the same eye in the new frame sees it along R d.
  for (const e of [[10, 3, -2], [-4, 8, 9], [2, -1, -20]] as Vec3[]) {
    const d0 = unit([2 - e[0], -1 - e[1], 4 - e[2]]);
    const d1 = mulVec(sim.rotation, d0);
    const a = shColour(c, 0, d0), b = shColour(m, 0, d1);
    // To float32's precision: the coefficients are stored as float32.
    for (let ch = 0; ch < 3; ch++) close(b[ch]!, a[ch]!, 1e-6, `colour ${ch} from ${e}`);
  }
  // A coarse level and a join keep the coefficients with their splats.
  const two = concatClouds([c, m]);
  assert.equal(two.count, 2);
  assert.deepEqual(Array.from(two.sh.subarray(45)), Array.from(m.sh));
  const merged = mergeCloud(cloudOf([{ p: [0, 0, 0], s: [0.1, 0.1, 0.1], c: [1, 1, 1, 1] }, { p: [0.5, 0, 0], s: [0.1, 0.1, 0.1], c: [1, 1, 1, 1] }], 1), 4);
  assert.equal(merged.shDegree, 1);
  assert.equal(merged.sh.length, 9);
});

test("a .spz payload is Niantic's version 2: the header, then positions, alphas, colours, scales, rotations, SH", () => {
  const c = cloudOf([{ p: [1.5, -2.25, 30.125], s: [0.05, 0.2, 0.01], q: axisAngle([1, 1, 0], 0.7), c: [0.2, 0.4, 0.6, 0.8] }], 1);
  c.sh.set([0.5, -0.5, 0, 0.25, 0, 0, 0, 0, -1]);
  const b = encodeSpz(c);
  const v = new DataView(b.buffer);
  assert.deepEqual([v.getUint32(0, true), v.getUint32(4, true), v.getUint32(8, true), b[12], b[13]], [0x5053474e, 2, 1, 1, 12]);
  assert.equal(b.length, 16 + 9 + 1 + 3 + 3 + 3 + 9);
  // x = 1.5 m in 24-bit fixed point with 12 fractional bits.
  assert.equal(b[16]! | (b[17]! << 8) | (b[18]! << 16), 1.5 * 4096);
  assert.equal(b[25], Math.round(0.8 * 255), "alpha right after the positions");
  assert.equal(b[26], Math.round((((0.2 - 0.5) / 0.28209479177387814) * 0.15 + 0.5) * 255), "then the DC colour");
  assert.equal(b[29], Math.round((Math.log(0.05) + 10) * 16), "then the log scales");
  assert.deepEqual(Array.from(b.subarray(35)), [192, 64, 128, 160, 128, 128, 128, 128, 0], "the SH last, × 128 + 128");
});

test("a covariance gives back the scales and rotation that made it", () => {
  const q = axisAngle([0.3, -1, 0.4], 1.1);
  const c = cloudOf([{ p: [0, 0, 0], s: [0.5, 0.1, 0.02], q, c: [1, 1, 1, 1] }]);
  const back = fromCovariance(covarianceOf(c, 0));
  assert.deepEqual(back.scale.map((x) => +x.toFixed(6)).sort(), [0.02, 0.1, 0.5].sort());
  const again = cloudOf([{ p: [0, 0, 0], s: back.scale, q: back.quat, c: [1, 1, 1, 1] }]);
  const a = covarianceOf(c, 0), b = covarianceOf(again, 0);
  for (let k = 0; k < 6; k++) close(b[k]!, a[k]!, 1e-6, `cov ${k}`);
});

test("a cloud moved by a similarity keeps each splat's shape in the new frame", () => {
  const c = cloudOf([{ p: [1, 2, 3], s: [0.4, 0.1, 0.1], c: [1, 1, 1, 1] }]);
  const sim = { scale: 2, rotation: quatToMat(axisAngle([0, 0, 1], Math.PI / 2)), translation: [10, 0, 0] as Vec3 };
  const m = transformCloud(c, sim);
  assert.deepEqual(Array.from(m.positions).map((v) => +v.toFixed(5)), [6, 2, 6]);
  // The long axis was x; turned a quarter about z it is y, and twice as long.
  const cov = covarianceOf(m, 0);
  close(cov[3], 0.8 ** 2, 1e-6, "yy");
  close(cov[0], 0.2 ** 2, 1e-6, "xx");
});

test("tiles hold every splat exactly once, by its centre", () => {
  const rows = [];
  for (let i = 0; i < 200; i++) rows.push({ p: [(i * 37) % 97 - 48, (i * 53) % 89 - 44, i % 7] as Vec3, s: [0.1, 0.1, 0.1] as Vec3, c: [1, 1, 1, 1] as [number, number, number, number] });
  const tiles = tileCloud(cloudOf(rows), 32);
  assert.equal(tiles.reduce((a, t) => a + t.cloud.count, 0), 200);
  for (const t of tiles)
    for (let i = 0; i < t.cloud.count; i++) {
      assert.equal(Math.floor(t.cloud.positions[i * 3]! / 32), t.tx);
      assert.equal(Math.floor(t.cloud.positions[i * 3 + 1]! / 32), t.ty);
    }
});

test("a coarse level merges a cell's splats into one with their place, spread, colour and coverage", () => {
  // Two equal splats a metre apart in one 4 m cell, one red and one blue; and a lone one in another cell.
  const c = cloudOf([
    { p: [1, 1, 1], s: [0.1, 0.1, 0.1], c: [1, 0, 0, 0.8] },
    { p: [2, 1, 1], s: [0.1, 0.1, 0.1], c: [0, 0, 1, 0.8] },
    { p: [9, 9, 9], s: [0.3, 0.2, 0.1], c: [0, 1, 0, 0.5] },
  ]);
  const m = mergeCloud(c, 4);
  assert.equal(m.count, 2);
  const i = Array.from({ length: m.count }, (_, k) => k).find((k) => m.positions[k * 3]! < 5)!;
  close(m.positions[i * 3]!, 1.5, 1e-6, "mean x");
  close(m.colors[i * 4]!, 0.5, 1e-6, "red half");
  close(m.colors[i * 4 + 2]!, 0.5, 1e-6, "blue half");
  // Along x: each member's 0.01 plus (0.5 m)² about the mean.
  close(covarianceOf(m, i)[0], 0.01 + 0.25, 1e-4, "xx spread");
  // The merged one is bigger, so its opacity is the members' coverage spread over it: less than either's.
  assert.ok(m.colors[i * 4 + 3]! < 0.8 && m.colors[i * 4 + 3]! > 0.05, `opacity ${m.colors[i * 4 + 3]}`);
  const j = 1 - i;
  assert.deepEqual(Array.from(m.positions.subarray(j * 3, j * 3 + 3)), [9, 9, 9], "a lone splat is kept as it was");
});

test("the viewer draws coarser levels farther away, and nothing past the range", () => {
  const levels = [{ cellM: 0 }, { cellM: 0.25 }, { cellM: 1 }, { cellM: 4 }];
  const f = 1000; // px
  assert.equal(splatLevelFor(levels, 10, f), 0);
  assert.equal(splatLevelFor(levels, 200, f), 1);
  assert.equal(splatLevelFor(levels, 700, f), 2);
  assert.equal(splatLevelFor(levels, 3000, f), 3);
  assert.equal(splatLevelFor(levels, 3000, f, { rangeM: 2000 }), null);
  const seq = [5, 50, 150, 400, 900, 1800, 4000].map((d) => splatLevelFor(levels, d, f)!);
  assert.deepEqual(seq, [...seq].sort((a, b) => a - b), "never finer farther away");
});

const capture = (licence: string): Pick<SplatCapture, "provenance" | "tiles" | "tileM"> => ({
  tileM: 32,
  tiles: [{ key: "0_0", min: [0, 0, 0], max: [32, 32, 10], counts: [10, 40] }, { key: "-1_0", min: [-32, 0, 0], max: [0, 32, 10], counts: [0, 0] }],
  provenance: {
    kind: "derived", source: "KartaView", licence, attribution: "KartaView contributors", devices: ["Apple iPhone 7 Plus"], captured: "2017-03-21",
    imagery: "https://kartaview.org/details/57649", terms: "https://kartaview.org/terms", photos: 40,
  },
});

test("a capture is drawn only when its imagery's licence lets us serve it, and it says whose and when", () => {
  assert.deepEqual(mayDrawCapture(capture("CC-BY-SA-4.0")), { ok: true });
  assert.deepEqual(mayDrawCapture(capture("public-domain")), { ok: true });
  for (const l of ["CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "proprietary", "Google Maps Platform", ""]) assert.equal(mayDrawCapture(capture(l)).ok, false, l);
  const anonymous = capture("CC-BY-4.0");
  anonymous.provenance.attribution = "";
  assert.equal(mayDrawCapture(anonymous).ok, false);
  const undated = capture("CC0-1.0");
  undated.provenance.devices = [];
  assert.equal(mayDrawCapture(undated).ok, false);
});

test("a capture covers the tiles that hold its splats, and the door names its files", () => {
  const c = capture("CC0-1.0");
  assert.equal(captureCovers(c, 5, 5), true);
  assert.equal(captureCovers(c, -5, 5), false, "an empty tile covers nothing");
  assert.equal(captureCovers(c, 40, 5), false);
  for (const key of ["sausalito-bridgeway-2017/capture.json", "sausalito-bridgeway-2017/2/-3_4.spz", "sausalito-bridgeway-2017/facades/facades.json", "sausalito-bridgeway-2017/facades/way-172371745.jpg", "sausalito-bridgeway-2017/facades/overture-96370abe-5efd-4b50-88ed-46beaa4f29c6.jpg"]) {
    const path = groundDoorPath(SPLATS_SOURCE, key);
    assert.equal(path, `/platform/v1/matrix/ground/splats/${key}`);
    assert.equal(parseGroundDoorPath(path)?.key, key);
  }
  for (const bad of ["../etc/capture.json", "x/capture.json", "ok-capture/../../a.spz", "ok-capture/1/a_b.spz", "ok-capture/1/0_0.splat", "ok-capture/cap.json", "ok-capture/facades/../capture.json", "ok-capture/facades/x/way-1.jpg", "ok-capture/facades/way-1.png", "ok-capture/runs/r/run.json", "ok-capture/poses/poses.json"])
    assert.equal(parseGroundDoorPath(`/platform/v1/matrix/ground/splats/${bad}`), null, bad);
});

// ── a capture placed by a document's <capture> ────────────────────────────────────────────────────────────────

test("a capture's geo pose becomes the scene transform that puts each splat on the Earth where its frame says", () => {
  // A world placed 3 km from the capture: every splat of a 200 m capture lands on the point its own frame names, to 1 cm.
  const world = { latDeg: 37.8792, lonDeg: -122.4791, heightM: 0 };
  const pose = { latDeg: 37.8564, lonDeg: -122.4796, heightM: 4.109, headingDeg: 33 };
  const M = capturePlacement(pose, world);
  const apply = (p: Vec3): Vec3 => [0, 1, 2].map((r) => M[r]! * p[0] + M[4 + r]! * p[1] + M[8 + r]! * p[2] + M[12 + r]!) as Vec3;
  const h = (pose.headingDeg * Math.PI) / 180;
  for (const p of [[0, 0, 0], [100, 0, 2], [0, 100, 0], [-80, 60, 12], [70, -90, -3]] as Vec3[]) {
    // The splat's own place: its frame's +y at the heading, clockwise from north.
    const enu: Vec3 = [p[0] * Math.cos(h) + p[1] * Math.sin(h), -p[0] * Math.sin(h) + p[1] * Math.cos(h), p[2]];
    const truth = geodeticToEnu(enuToGeodetic(enu, pose), world);
    const got = apply(p);
    for (let k = 0; k < 3; k++) close(got[k]!, truth[k]!, 0.01, `splat ${p} axis ${k}`);
  }
  // A quarter turn puts the frame's north on the world's east; at the world's own origin with no heading, nothing moves.
  const turned = capturePlacement({ ...world, headingDeg: 90 }, world);
  close(turned[4]!, 1, 1e-9, "+y east"), close(turned[5]!, 0, 1e-9, "+y not north"), close(turned[0]!, 0, 1e-9, "+x not east"), close(turned[1]!, -1, 1e-9, "+x south");
  capturePlacement(world, world).forEach((v, i) => close(v, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i]!, 1e-9, `identity ${i}`));
});

test("a <capture src> is read through the door, as a folder, or as one file", () => {
  assert.deepEqual(captureSourceOf(`${CAPTURES_FOLDER}sausalito-bridgeway-2017/capture.json`), { kind: "door", id: "sausalito-bridgeway-2017" });
  assert.equal(captureSourceOf(`${CAPTURES_FOLDER}../etc/capture.json`), null, "the door serves its own folders only");
  assert.deepEqual(captureSourceOf("captures/mine/capture.json"), { kind: "folder", dir: "captures/mine/" });
  assert.deepEqual(captureSourceOf("./garden.PLY"), { kind: "file", format: "ply" });
  assert.deepEqual(captureSourceOf("cloud://home/user-commandagi/global/x/street.spz"), { kind: "file", format: "spz" });
  assert.equal(captureSourceOf("./street.glb"), null);
});

test("one splat file streams as a folder does: tiles and levels made in memory, its licence read from the element", () => {
  // 600 splats over two tiles: 500 in a 2 m cube near the origin, 100 spread along a 20 m wall 40 m east.
  const c = emptyCloud(600, 1);
  for (let i = 0; i < 600; i++) {
    const near = i < 500;
    c.positions.set(near ? [(i % 10) * 0.2, ((i / 10) % 10 | 0) * 0.2, (i / 100) | 0] : [40 + (i - 500) * 0.2, 5, 2], i * 3);
    c.scales.set([0.05, 0.05, 0.05], i * 3), c.rotations.set([1, 0, 0, 0], i * 4), c.colors.set([0.5, 0.4, 0.3, 0.9], i * 4);
  }
  const el = {
    id: "street", src: "./street.ply", at: { latDeg: 37.8564, lonDeg: -122.4796, heightM: 4.1, headingDeg: 12 },
    captured: "2017-03-21", source: "https://kartaview.org/details/57649", licence: "CC-BY-SA-4.0",
    credit: "Street photos © KartaView contributors, CC BY-SA 4.0", terms: "https://kartaview.org/terms", devices: ["Apple iPhone 7 Plus"],
  };
  const { capture: cap, clouds } = fileCapture(el, c);
  assert.deepEqual(cap.tiles.map((t) => t.key).sort(), ["0_0", "1_0"]);
  assert.equal(cap.tiles.reduce((n, t) => n + t.counts[0]!, 0), 600, "every splat in one tile");
  for (const t of cap.tiles) {
    assert.ok(t.counts.every((n, l) => l === 0 || n <= t.counts[l - 1]!), `a coarser level never holds more (${t.counts})`);
    t.counts.forEach((n, l) => assert.equal(clouds[l]!.get(t.key)!.count, n));
  }
  assert.deepEqual(cap.origin, { latDeg: 37.8564, lonDeg: -122.4796, heightM: 4.1 });
  assert.deepEqual(mayDrawCapture(cap), { ok: true });
  assert.match(captureLabel(cap), /^Captured 2017-03-21 from .*kartaview.*CC-BY-SA-4\.0.*not live$/);
  assert.equal(mayDrawCapture(fileCapture({ ...el, licence: "CC-BY-NC-4.0" }, c).capture).ok, false, "a licence we may not serve");
  assert.equal(mayDrawCapture(fileCapture({ ...el, captured: undefined }, c).capture).ok, false, "an undated file");
  assert.throws(() => fileCapture({ ...el, at: undefined }, c), /at=\{\{ latDeg/);
});

test("the levels drawn stay within the splat budget, the far tiles coarsening first", () => {
  // Five tiles nearest first, each wanting its finest level: 1 000, 400, 100, 20 splats by level.
  const tiles = Array.from({ length: 5 }, () => ({ want: 0 as number | null, counts: [1000, 400, 100, 20] }));
  assert.deepEqual(levelsWithinBudget(tiles, 1e9), [0, 0, 0, 0, 0], "under the budget, nothing changes");
  for (const budget of [4000, 2500, 900, 120, 0]) {
    const ls = levelsWithinBudget(tiles, budget);
    const total = ls.reduce<number>((n, l) => n + (l === null ? 0 : tiles[0]!.counts[l]!), 0);
    assert.ok(total <= budget, `${total} splats within ${budget}`);
    const rank = (l: number | null) => (l === null ? 4 : l);
    ls.forEach((l, i) => i && assert.ok(rank(l) >= rank(ls[i - 1]!), `a farther tile is never finer (${ls})`));
  }
  assert.deepEqual(levelsWithinBudget([{ want: null, counts: [10] }, { want: 2, counts: [9, 5, 3, 1] }], 2), [null, 3], "a tile not wanted stays undrawn");
});
