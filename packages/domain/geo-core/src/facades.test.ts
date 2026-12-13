// Façades from street photos: a wall baked from a photo of a known pattern gives the pattern back; a nearer wall
// hides what is behind it, and a crown hides a wall from one photo while another sees past it; the photo that shows a texel best wins it; two exposures of one wall under a bright cloud
// bake to its albedo once each is undone from the ground it shows; a wall photographed half in shade bakes to one albedo once the light of the instant is divided out; a photo, or a whole capture, posed off is registered back onto its buildings; and a
// capture shifted off its footprints is moved back onto them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildingMesh, type Vec2, type WallFace } from "./buildings.js";
import {
  applyPlaneMotion,
  buildingOverlap,
  correctedCamera,
  movedCamera,
  registerCaptureToBuildings,
  registerToBuildings,
  bakeWall,
  cameraCentre,
  depthBuffer,
  faceLight,
  fitToWalls,
  lightMap,
  skyPatches,
  texelLight,
  wallLighting,
  wallNormal,
  type WallPoint,
  groundGain,
  veilOf,
  type GroundPoint,
  projectPoint,
  wallPoint,
  type BakeView,
  type PinholeCamera,
} from "./facades.js";

/** A camera at `c` looking north, level: x east, y down, z north. */
function northCamera(c: [number, number, number], W = 320, H = 240, f = 200): PinholeCamera {
  const R = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
  const t = R.map((r) => -(r[0]! * c[0] + r[1]! * c[1] + r[2]! * c[2]));
  return { R, t, fx: f, fy: f, cx: W / 2, cy: H / 2, W, H };
}

/** A wall's triangles, for a depth buffer. */
function quad(w: WallFace): number[] {
  const p = (s: number, h: number) => wallPoint(w, s, h);
  const tall = w.topZ - w.bottomZ;
  return [...p(0, 0), ...p(w.lengthM, 0), ...p(w.lengthM, tall), ...p(0, 0), ...p(w.lengthM, tall), ...p(0, tall)];
}
const wallAt = (a: Vec2, b: Vec2, top: number): WallFace => ({ a, b, lengthM: Math.hypot(b[0] - a[0], b[1] - a[1]), bottomZ: 0, topZ: top });

/**
 * The photo a camera takes of planes y = const (nearest first), each painted by `paint(x, z)`, and of the level
 * ground z = 0 when `ground` paints it (by x, y): every pixel's ray is cut with each; the nearest cut inside its range
 * gives the colour, else `sky`.
 */
function photograph(
  cam: PinholeCamera,
  planes: Array<{ y: number; x0: number; x1: number; top: number; paint: (x: number, z: number) => number[] }>,
  ground?: (x: number, y: number) => number[],
  sky: (u: number, v: number) => number[] = () => [120, 160, 220],
) {
  const c = cameraCentre(cam);
  const data = new Uint8Array(cam.W * cam.H * 3);
  for (let v = 0; v < cam.H; v++)
    for (let u = 0; u < cam.W; u++) {
      const d = [(u + 0.5 - cam.cx) / cam.fx, 1, -(v + 0.5 - cam.cy) / cam.fy]; // east, north, up
      let col = sky(u, v), near = Infinity;
      if (ground && d[2]! < 0) {
        const k = -c[2] / d[2]!;
        (near = k), (col = ground(c[0] + d[0]! * k, c[1] + d[1]! * k));
      }
      for (const pl of planes) {
        const k = (pl.y - c[1]) / d[1]!;
        if (k <= 0 || k >= near) continue;
        const x = c[0] + d[0]! * k, z = c[2] + d[2]! * k;
        if (x < pl.x0 || x > pl.x1 || z < 0 || z > pl.top) continue;
        (near = k), (col = pl.paint(x, z));
      }
      data.set(col, (v * cam.W + u) * 3);
    }
  return { data, width: cam.W, height: cam.H, channels: 3 };
}

// A 1 m checker of black and white on the wall, in its own (s, h) metres.
const checker = (s: number, h: number) => ((Math.floor(s) + Math.floor(h)) % 2 ? [255, 255, 255] : [0, 0, 0]);

test("a pinhole camera projects a point ahead of it to its centre pixel and its depth", () => {
  const cam = northCamera([3, -2, 1.5]);
  assert.deepEqual(cameraCentre(cam), [3, -2, 1.5]);
  const q = projectPoint(cam, [3, 8, 1.5])!;
  assert.deepEqual(q.map((x) => +x.toFixed(9)), [160, 120, 10]);
  assert.equal(projectPoint(cam, [3, -5, 1.5]), null, "behind the camera");
});

test("a wall baked from a photo of a checker gives the checker back, and every texel says it was seen", () => {
  const wall = wallAt([-5, 10], [5, 10], 6); // its outside faces south, toward the camera
  const cam = northCamera([0, 0, 1.5]);
  const image = photograph(cam, [{ y: 10, x0: -5, x1: 5, top: 6, paint: (x, z) => checker(x + 5, z) }]);
  const views: BakeView[] = [{ id: "p1", cam, image, depth: depthBuffer(cam, quad(wall)) }];
  const tex = bakeWall(wall, views, [200, 0, 200], { texelM: 0.1, minPxPerM: 1 });
  assert.equal(tex.width, 100);
  assert.equal(tex.height, 60);
  assert.equal(tex.observed, 1);
  let right = 0, asked = 0;
  for (let j = 0; j < tex.height; j++)
    for (let i = 0; i < tex.width; i++) {
      const s = (i + 0.5) * 0.1, h = 6 - (j + 0.5) * 0.1;
      // Away from the squares' edges, where a texel is a blend of two.
      if (Math.abs(s - Math.round(s)) < 0.1 || Math.abs(h - Math.round(h)) < 0.1) continue;
      asked++;
      if (Math.abs(tex.rgb[(j * tex.width + i) * 3]! - checker(s, h)[0]!) < 40) right++;
    }
  assert.ok(right / asked > 0.98, `${right} of ${asked} texels match`);
});

test("a nearer wall hides the texels behind it: they keep the fill and are not marked seen", () => {
  const wall = wallAt([-5, 10], [5, 10], 6);
  const front = wallAt([-3, 5], [0, 5], 10); // covers the far wall's west half from this camera, to its top
  const cam = northCamera([0, 0, 1.5]);
  const image = photograph(cam, [
    { y: 5, x0: -3, x1: 0, top: 10, paint: () => [255, 0, 0] },
    { y: 10, x0: -5, x1: 5, top: 6, paint: () => [0, 255, 0] },
  ]);
  const tex = bakeWall(wall, [{ id: "p1", cam, image, depth: depthBuffer(cam, [...quad(wall), ...quad(front)]) }], [9, 9, 9], { texelM: 0.25, minPxPerM: 1 });
  let red = 0, hiddenSeen = 0;
  for (let j = 0; j < tex.height; j++)
    for (let i = 0; i < tex.width; i++) {
      const o = j * tex.width + i, x = -5 + (i + 0.5) * 0.25;
      if (tex.seen[o] && tex.rgb[o * 3]! > 128) red++;
      // From the camera the front wall spans x −6 to 0 on the far wall, at every height.
      if (x > -5.7 && x < -0.3 && tex.seen[o]) hiddenSeen++;
      if (x > 0.3 && !tex.seen[o]) hiddenSeen++;
    }
  assert.equal(red, 0, "no texel took the front wall's colour");
  assert.equal(hiddenSeen, 0);
  assert.ok(tex.observed > 0.4 && tex.observed < 0.6, `observed ${tex.observed}`);
});

test("a crown before a wall hides it from one photo: its texels come from the other photo, a gap takes the wall's mean", () => {
  const wall = wallAt([-5, 10], [5, 10], 6);
  const crown = wallAt([-3, 5], [0, 5], 10); // from (0, 0) it covers the wall's x −5 to 0; from (4, 0), x −5 to −4
  const scene = [
    { y: 5, x0: -3, x1: 0, top: 10, paint: () => [0, 255, 0] },
    { y: 10, x0: -5, x1: 5, top: 6, paint: () => [0, 0, 255] },
  ];
  const views = [[0, 0, 1.5], [4, 0, 1.5]].map((c, i): BakeView => {
    const cam = northCamera(c as [number, number, number], 480, 240);
    return { id: `p${i}`, cam, image: photograph(cam, scene), depth: depthBuffer(cam, quad(wall)) };
  });
  const green = (t: ReturnType<typeof bakeWall>) => [...t.seen.keys()].filter((o) => t.seen[o] && t.rgb[o * 3 + 1]! > 60).length;
  const opts = { texelM: 0.25, minPxPerM: 1 };
  assert.ok(green(bakeWall(wall, views, [9, 9, 9], opts)) > 50, "without the crown the leaves are baked in");
  const hid = views.map((v) => ({ ...v, occluder: depthBuffer(v.cam, quad(crown)) }));
  const tex = bakeWall(wall, hid, [9, 9, 9], { ...opts, gap: "wall" });
  assert.equal(green(tex), 0, "no seen texel took the leaves' colour");
  const unseen = [...tex.seen.keys()].filter((o) => !tex.seen[o]);
  assert.ok(unseen.length > 0 && unseen.every((o) => tex.rgb[o * 3 + 2]! > 200 && tex.rgb[o * 3]! < 30), "the gap behind the crown in both photos is the wall's blue, not the fill");
  // Where the photo's label says a building's face, a crown's shape does not hide the pixel (a gap in the leaves).
  const face = hid.map((v) => ({ ...v, face: () => true }));
  assert.ok(green(bakeWall(wall, face, [9, 9, 9], opts)) > 50);
});

test("the photo that shows a texel with more pixels a metre wins it: the nearer, face-on one", () => {
  const wall = wallAt([-5, 20], [5, 20], 6);
  const near = northCamera([0, 12, 1.5]), far = northCamera([0, 0, 1.5]);
  const paint = (rgb: number[]) => () => rgb;
  const views: BakeView[] = [
    { id: "far", cam: far, image: photograph(far, [{ y: 20, x0: -5, x1: 5, top: 6, paint: paint([0, 0, 255]) }]), depth: depthBuffer(far, quad(wall)) },
    { id: "near", cam: near, image: photograph(near, [{ y: 20, x0: -5, x1: 5, top: 6, paint: paint([255, 0, 0]) }]), depth: depthBuffer(near, quad(wall)) },
  ];
  const tex = bakeWall(wall, views, [0, 0, 0], { texelM: 0.5, minPxPerM: 1 });
  // Where the near photo sees the wall (its view is ±6.4 m wide there), it alone colours it.
  const mid = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 3;
  assert.deepEqual([...tex.rgb.subarray(mid, mid + 3)], [255, 0, 0]);
  assert.ok((tex.photos.near ?? 0) > (tex.photos.far ?? 0));
});

test("buildingMesh names each wall it draws, with each vertex's place on it", () => {
  const box: Vec2[] = [[0, 0], [10, 0], [10, 6], [0, 6]];
  const m = buildingMesh({ minHeightM: 0, wallHeightM: 5, roofHeightM: 2, roofShape: "gabled", roofDirectionDeg: null, roofAcross: false }, box, 3);
  assert.equal(m.walls.length, 4);
  assert.equal(m.wallEdge.length * 9, m.wall.length);
  assert.equal(m.wallSt.length * 3, m.wall.length * 2);
  // The gables are the short walls, up to the ridge; the long walls stop at the eaves.
  const tops = m.walls.map((w) => +(w.topZ - w.bottomZ).toFixed(6)).sort();
  assert.deepEqual(tops, [5, 5, 7, 7]);
  for (let k = 0; k < m.wallSt.length; k += 2) {
    const w = m.walls[m.wallEdge[Math.floor(k / 6)]!]!;
    assert.ok(m.wallSt[k]! >= -1e-9 && m.wallSt[k]! <= w.lengthM + 1e-9);
    assert.ok(m.wallSt[k + 1]! >= -1e-9 && m.wallSt[k + 1]! <= w.topZ - w.bottomZ + 1e-9);
  }
});

test("wall splats off their footprints are moved back onto them; tree leaves and splats facing elsewhere are not paired", () => {
  const rings: Vec2[][] = [
    [[0, 0], [20, 0], [20, 12], [0, 12]],
    [[26, -4], [40, -4], [40, 9], [30, 14], [26, 9]],
  ];
  const segments = rings.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]!] as const));
  const truth: WallPoint[] = [];
  for (const [a, b] of segments) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let f = 0.05; f < 1; f += 0.1) truth.push({ p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], n: [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] });
  }
  // A street tree whose leaves (any facing) crowd one wall, and splats facing along a wall (a sign, an awning's edge).
  const crown = [10, -3, 2.5] as const;
  const noise: WallPoint[] = [];
  for (let k = 0; k < 120; k++) {
    const a = k * 2.399, r = 2.4 * Math.sqrt((k + 0.5) / 120);
    noise.push({ p: [crown[0] + r * Math.cos(a), crown[1] + r * Math.sin(a)], n: [Math.cos(a * 3), Math.sin(a * 3)] });
  }
  for (let x = 4; x < 17; x += 1) noise.push({ p: [x, -0.6], n: [1, 0] });
  // The capture's error: turned 3° and moved 1.8 m east and 1.2 m south of the truth.
  const off = { yawRad: (3 * Math.PI) / 180, dx: 1.8, dy: -1.2, pivot: [20, 5] as Vec2 };
  const turn = (n: Vec2): Vec2 => [Math.cos(off.yawRad) * n[0] - Math.sin(off.yawRad) * n[1], Math.sin(off.yawRad) * n[0] + Math.cos(off.yawRad) * n[1]];
  const seen = [...truth, ...noise].map((q) => ({ p: applyPlaneMotion(off, q.p), n: q.n && turn(q.n) }));
  const fit = fitToWalls(seen, segments, { crowns: [crown], pivot: [20, 5] })!;
  assert.ok(fit.converged);
  assert.ok(fit.rmsBeforeM > 0.5, `before ${fit.rmsBeforeM}`);
  assert.ok(fit.rmsM < 0.05, `after ${fit.rmsM}`);
  assert.equal(fit.pairs, truth.length, "only the wall splats pair");
  const back = truth.map((q) => applyPlaneMotion(fit.motion, applyPlaneMotion(off, q.p)));
  const worst = Math.max(...back.map((p, i) => Math.hypot(p[0] - truth[i]!.p[0], p[1] - truth[i]!.p[1])));
  assert.ok(worst < 0.1, `worst ${worst}`);
  // Without the crown the leaves pair with the wall beside them and pull the fit off it.
  const loose = fitToWalls(seen.map((q) => ({ p: q.p })), segments, { pivot: [20, 5] })!;
  assert.ok(loose.pairs > truth.length);
  assert.equal(fitToWalls(seen.slice(0, 5), segments), null, "too few pairs to trust");
});

test("two photos of one wall under a bright cloud bake to its albedo once each exposure is undone from the ground it shows", () => {
  const wall = wallAt([-5, 10], [5, 10], 6);
  const cam = northCamera([0, 0, 1.5]);
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const enc = (l: number) => {
    const c = Math.min(1, l);
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  // A wall of 30 % reflectance and a road of 12 %, its west half in a shade that lets 0.4 of the light through; the
  // upper third of the frame a white cloud. Each photo is the scene times its exposure (one under-exposed, one over),
  // each channel by its own white balance; the cloud clips in both, so a meter of the whole frame is fooled by it.
  const shade = (x: number) => (x < 0 ? 0.4 : 1);
  const shoot = (e: readonly number[]) =>
    photograph(
      cam,
      [{ y: 10, x0: -5, x1: 5, top: 6, paint: () => e.map((k) => enc(0.3 * k)) }],
      (x) => e.map((k) => enc(0.12 * shade(x) * k)),
      (_u, v) => (v < cam.H / 3 ? [255, 255, 255] : [150, 180, 230]),
    );
  const points: GroundPoint[] = [];
  for (let y = 3; y < 9.5; y += 0.5) for (let x = -4; x <= 4; x += 0.5) points.push({ p: [x, y, 0], albedo: [0.12, 0.12, 0.12], light: [shade(x), shade(x), shade(x)] });
  const depth = depthBuffer(cam, quad(wall));
  for (const e of [[0.6, 0.7, 0.9], [1.5, 1.4, 1.2]]) {
    const image = shoot(e);
    const g = groundGain({ cam, image, depth }, points)!;
    assert.ok(g.samples > 100, `${g.samples} ground points seen`);
    g.gain.forEach((k, c) => assert.ok(Math.abs(k * e[c]! - 1) < 0.04, `channel ${c}: gain ${k.toFixed(3)} against ${(1 / e[c]!).toFixed(3)}`));
    const tex = bakeWall(wall, [{ id: "p", cam, image, depth, gain: g.gain }], [0, 0, 0], { texelM: 0.5, minPxPerM: 1 });
    const mid = (Math.floor(tex.height / 2) * tex.width + Math.floor(tex.width / 2)) * 3;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(lin(tex.rgb[mid + c]!) - 0.3) < 0.015, `channel ${c}: ${lin(tex.rgb[mid + c]!).toFixed(3)}, not 0.3`);
  }
  // Points behind the wall are hidden from the photo, so they give no gain.
  assert.equal(groundGain({ cam, image: shoot([1, 1, 1]), depth }, points.map((q) => ({ ...q, p: [q.p[0]!, q.p[1]! + 8, 0] }))), null);
});

test("a wall photographed half in an awning's shade bakes to one albedo once the light of the instant is divided out", () => {
  // A wall of 40 % reflectance facing south, an awning over its west half at 4 m, the sun high in the south-east and
  // a uniform sky. The photo is the albedo times the light on each point, found here by casting rays at the awning
  // (the sun's, and every 2° × 4° of the sky's): a way of its own, not the shadow maps the bake uses.
  const wall = wallAt([-5, 10], [5, 10], 6);
  const n = wallNormal(wall);
  const awning = { x0: -5, x1: 0, y0: 7, y1: 10, z: 4 };
  const l = Math.hypot(0.3, -0.6, 0.74);
  const sun = [0.3 / l, -0.6 / l, 0.74 / l];
  const beam = [3, 3, 3], L = 0.4;
  const open = (p: number[], d: number[]) => {
    if (d[2]! <= 0 || p[2]! >= awning.z) return true;
    const t = (awning.z - p[2]!) / d[2]!, x = p[0]! + d[0]! * t, y = p[1]! + d[1]! * t;
    return !(x > awning.x0 && x < awning.x1 && y > awning.y0 && y < awning.y1);
  };
  const reference = beam[0]! * sun[2]! + Math.PI * L;
  const trueLight = (p: number[]) => {
    let e = open(p, sun) ? beam[0]! * Math.max(0, n[0] * sun[0]! + n[1] * sun[1]! + n[2] * sun[2]!) : 0;
    const dEl = Math.PI / 90, dAz = Math.PI / 45;
    for (let el = dEl / 2; el < Math.PI / 2; el += dEl)
      for (let az = dAz / 2; az < 2 * Math.PI; az += dAz) {
        const d = [Math.cos(el) * Math.sin(az), Math.cos(el) * Math.cos(az), Math.sin(el)];
        const c = n[0] * d[0]! + n[1] * d[1]! + n[2] * d[2]!;
        if (c > 0 && open(p, d)) e += L * c * Math.cos(el) * dEl * dAz;
      }
    return e / reference;
  };
  const enc = (v: number) => {
    const c = Math.min(1, v);
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const cam = northCamera([0, 0, 1.5], 240, 180, 150);
  const image = photograph(cam, [{ y: 10, x0: -5, x1: 5, top: 6, paint: (x, z) => { const v = enc(0.4 * trueLight([x, 10, z])); return [v, v, v]; } }]);
  const awningTris = [-5, 7, 4, 0, 7, 4, 0, 10, 4, -5, 7, 4, 0, 10, 4, -5, 10, 4];
  const tris = [...quad(wall), ...awningTris];
  const corners = [[-5, 10, 0], [5, 10, 0], [-5, 10, 6], [5, 10, 6]];
  const W = 256, H = 128;
  const patches = skyPatches(new Float32Array(W * H * 3).fill(L), W, H);
  const lighting = wallLighting(sun, beam, patches, 0);
  assert.ok(Math.abs(lighting.reference[0] - reference) / reference < 0.02, `open level ground: ${lighting.reference[0]} against ${reference}`);
  const sunMap = lightMap(sun, tris, corners, 0.1);
  const patchMaps = patches.map((p) => lightMap(p.dir, tris, corners, 0.25));
  const f = faceLight(lighting, n);
  const views: BakeView[] = [{ id: "p", cam, image, depth: depthBuffer(cam, quad(wall)) }];
  const opts = { texelM: 0.25, minPxPerM: 1 };
  const kept = bakeWall(wall, views, [0, 0, 0], opts);
  const delit = bakeWall(wall, views, [0, 0, 0], { ...opts, light: (p) => texelLight(lighting, f, p, sunMap, patchMaps) });
  // The mean albedo over a patch of the wall in the awning's shade and one in the sun, away from the shadow's edges.
  const mean = (tex: typeof kept, x0: number, x1: number) => {
    let sum = 0, k = 0;
    for (let j = 0; j < tex.height; j++)
      for (let i = 0; i < tex.width; i++) {
        const x = -5 + (i + 0.5) * 0.25, z = 6 - (j + 0.5) * 0.25;
        if (x < x0 || x > x1 || z < 1.5 || z > 3) continue;
        sum += lin(tex.rgb[(j * tex.width + i) * 3]!), k++;
      }
    return sum / k;
  };
  const [shadeKept, sunKept] = [mean(kept, -3.5, -2), mean(kept, 2, 4)];
  const [shadeDelit, sunDelit] = [mean(delit, -3.5, -2), mean(delit, 2, 4)];
  assert.ok(sunKept / shadeKept > 3, `with the photo's light kept the shade is ${(sunKept / shadeKept).toFixed(2)} times darker`);
  for (const [where, v] of [["shade", shadeDelit], ["sun", sunDelit]] as const) assert.ok(Math.abs(v - 0.4) < 0.04, `${where}: albedo ${v.toFixed(3)}, not 0.4`);
  assert.ok(delit.meanLight! > 0 && delit.meanLight! < 1);
});

// A street running north: blocks of several heights with gaps on both sides, each a box of walls and a roof.
const block = (x0: number, y0: number, x1: number, y1: number, h: number) => {
  const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Vec2[];
  const out: number[] = [];
  for (let i = 0; i < 4; i++) out.push(...quad(wallAt(c[i]!, c[(i + 1) % 4]!, h)));
  out.push(x0, y0, h, x1, y0, h, x1, y1, h, x0, y0, h, x1, y1, h, x0, y1, h);
  return out;
};
const street = [
  ...block(-14, 6, -6, 14, 9), ...block(-14, 17, -6, 24, 5), ...block(-14, 27, -6, 40, 12), ...block(-14, 44, -6, 52, 7),
  ...block(-14, 56, -6, 70, 10), ...block(6, 4, 14, 10, 6), ...block(6, 13, 14, 26, 10), ...block(6, 30, 14, 36, 4),
  ...block(6, 39, 14, 55, 8), ...block(6, 59, 14, 66, 5),
];
/** A photo's labels from its true pose: a building's face where a block is drawn, sky above the horizon, ground under it; `tree` (u0, v0, u1, v1) unscored. */
function streetLabels(truth: PinholeCamera, tree?: [number, number, number, number]) {
  const depth = depthBuffer(truth, street, 1);
  const data = new Uint8Array(truth.W * truth.H);
  for (let v = 0; v < truth.H; v++)
    for (let u = 0; u < truth.W; u++) {
      const i = v * truth.W + u;
      data[i] = tree && u >= tree[0] && u < tree[2] && v >= tree[1] && v < tree[3] ? 0 : depth.z[i]! < Infinity ? 3 : v < truth.cy ? 1 : 2;
    }
  return { width: truth.W, height: truth.H, data };
}
const axesOffDeg = (a: PinholeCamera, b: PinholeCamera) =>
  Math.max(...[0, 1, 2].map((row) => (Math.acos(Math.min(1, a.R[row]![0]! * b.R[row]![0]! + a.R[row]![1]! * b.R[row]![1]! + a.R[row]![2]! * b.R[row]![2]!)) * 180) / Math.PI));
const centreOffM = (a: PinholeCamera, b: PinholeCamera) => {
  const p = cameraCentre(a), q = cameraCentre(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

test("a photo posed metres and degrees off is registered back onto the buildings it shows; a tree before a wall is not scored", () => {
  const truth = northCamera([0.5, 0, 2.5], 320, 240, 220);
  // A tree over a patch of the left-hand walls.
  const labels = streetLabels(truth, [40, 60, 90, 150]);
  const off = correctedCamera(truth, { eastM: 1.6, northM: -2.2, upM: 0.4, yawDeg: 2.5, pitchDeg: -1.2, rollDeg: 0.8 });
  assert.ok(buildingOverlap(off, street, labels).iou < 0.8, "the posed-off photo does not already fit");
  const r = registerToBuildings(off, street, labels, { widthPx: 160 });
  assert.ok(centreOffM(r.camera, truth) < 0.6, `centre ${cameraCentre(r.camera).map((x) => x.toFixed(2))} against ${cameraCentre(truth)}`);
  assert.ok(axesOffDeg(r.camera, truth) < 0.6, `axes ${axesOffDeg(r.camera, truth).toFixed(2)}° off`);
  assert.ok(r.residualAfter < 0.05 && r.residualBefore > 4 * r.residualAfter, `residual ${r.residualBefore.toFixed(3)} → ${r.residualAfter.toFixed(3)}`);
  // The correction undoes the error it was given, in the photo's own terms.
  assert.ok(Math.abs(r.correction.yawDeg + 2.5) < 0.6 && Math.abs(r.correction.pitchDeg - 1.2) < 0.6, JSON.stringify(r.correction));
});

test("a capture whose photos are all shifted and turned together is moved back as one, by the buildings all its photos show", () => {
  const truths = [0, 7, 14].map((y) => northCamera([0.5, y, 2.5], 320, 240, 220));
  const motion = { eastM: 1.8, northM: -3, upM: -0.5, yawDeg: 1.2, pivot: [0.5, 7] as Vec2 };
  const views = truths.map((t) => ({ cam: movedCamera(t, motion), triangles: street, labels: streetLabels(t) }));
  const r = registerCaptureToBuildings(views, { widthPx: 160 });
  assert.ok(r.residualAfter < 0.05 && r.residualBefore > 4 * r.residualAfter, `residual ${r.residualBefore.toFixed(3)} → ${r.residualAfter.toFixed(3)}`);
  views.forEach((v, i) => {
    const back = movedCamera(v.cam, r.motion);
    assert.ok(centreOffM(back, truths[i]!) < 0.5, `photo ${i}: ${centreOffM(back, truths[i]!).toFixed(2)} m off`);
    assert.ok(axesOffDeg(back, truths[i]!) < 0.5, `photo ${i}: ${axesOffDeg(back, truths[i]!).toFixed(2)}° off`);
  });
});

test("a photo's veil is read from its dark objects off the sky, and a photo with none reads none", () => {
  // A street scene in linear light: textured blocks with dark objects scattered through them under a bright sky, once
  // as it is and once washed by a veil of about 0.1 (the Galaxy Note 5's held-out 57660/35 reads 0.103).
  const W = 240, H = 180;
  const lin = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const toByte = (v: number) => Math.round(255 * lin(Math.min(1, v)));
  const sky = new Uint8Array(W * H), clean = new Uint8Array(W * H * 3), veiled = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      sky[i] = y < 60 ? 1 : 0;
      const scene = y < 60 ? 0.8 : (x * 7 + y * 13) % 17 === 0 ? 0.002 : 0.05 + 0.15 * (((x >> 3) + (y >> 3)) % 3);
      for (let k = 0; k < 3; k++) (clean[i * 3 + k] = toByte(scene)), (veiled[i * 3 + k] = toByte(scene + (0.1 * (k + 2)) / 3));
    }
  const v = veilOf({ data: veiled, width: W, height: H, channels: 3 }, sky);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(v.v[k]! - (0.1 * (k + 2)) / 3) < 0.01, `channel ${k}: ${v.v[k]}`);
  // With no veil the dark objects read under 0.003, and the sky (0.8) is never read as veil.
  const none = veilOf({ data: clean, width: W, height: H, channels: 3 }, sky);
  assert.ok(Math.max(...none.v) < 0.003, `no veil: ${none.v}`);
});
