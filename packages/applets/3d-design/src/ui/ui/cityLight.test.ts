import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { CITY_K, OccluderIndex, SHADOW_NEAR_M, SHADOW_REACH_M, SkyKeeper, cascadeSplits, cascadedLightsChunk, fitSunShadow, footShare, footTerm, hazeLobe, hazeUniforms, sunHaze, shadowNeed, skyShare, wallSky, wallViewFactor } from "./cityLight";

/** A box's walls counter-clockwise from above (the outside on each edge's right, as geo-core's `WallFace`). */
function box(x0: number, y0: number, x1: number, y1: number, top: number) {
  const c: Array<[number, number]> = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return c.map((a, i) => ({ a, b: c[(i + 1) % 4]!, top }));
}

// Two slabs 100 m tall either side of a street 12 m wide: the gap between packed towers that read lit at 3 km.
test("a wall across a narrow street from a tower sees little sky at its foot, the open sky over the tower's top, and all of it once the tower is gone", () => {
  const idx = new OccluderIndex();
  idx.add("west", box(-40, -100, 0, 100, 100));
  idx.add("east", box(12, -100, 52, 100, 100));
  // The west slab's east face runs south to north (its outside, the street, on the right).
  const face = wallSky(idx, [0, -100], [0, 100], 0);
  assert.ok(face.d.every((d) => d > 11 && d < 30), `every ray meets the east slab across the street: ${face.d}`);
  assert.ok(face.h.every((h) => h === 100));
  const foot = skyShare(face.d, face.h, 0), mid = skyShare(face.d, face.h, 50), top = skyShare(face.d, face.h, 100);
  assert.ok(foot < 0.4 && foot < mid && mid < top, `darker toward the street: ${foot}, ${mid}, ${top}`);
  assert.ok(Math.abs(top - (0.5 + 0.5 * CITY_K)) < 1e-9, "level with the top: the sky above open, the city below");
  // Its back faces open water: the open field's light.
  const back = wallSky(idx, [-40, 100], [-40, -100], 0);
  assert.deepEqual(back.d, [0, 0, 0, 0]);
  assert.equal(skyShare(back.d, back.h, 0), 1);
  idx.remove("east");
  assert.deepEqual(wallSky(idx, [0, -100], [0, 100], 0).d, [0, 0, 0, 0], "a tile let go no longer hides the sky");
});

// Slabs 100 m tall either side of a street, and a third far off: every tile sees the others it is near.
test("a wall's sky is the same whatever order its tiles arrived in, and a late neighbour is seen within a bounded budget a frame", () => {
  const slabs = { west: box(-40, -100, 0, 100, 100), east: box(12, -100, 52, 100, 60), far: box(300, -100, 340, 100, 80) };
  const load = (order: Array<keyof typeof slabs>, budget: number) => {
    const idx = new OccluderIndex(), keeper = new SkyKeeper(idx);
    const got = new Map<string, Array<ReturnType<typeof wallSky>>>();
    let frames = 0;
    for (const name of order) {
      const walls = slabs[name].map((w) => ({ a: w.a, b: w.b, footZ: 0 }));
      idx.add(name, slabs[name]);
      // At load each wall takes the sky of the tiles then loaded, as the layer does.
      got.set(name, walls.map((w) => wallSky(idx, w.a, w.b, 0)));
      keeper.add(name, walls, (i, s) => (got.get(name)![i] = s));
      // A frame passes between two arrivals.
      assert.ok(keeper.step(budget) <= budget);
    }
    while (keeper.pending) (keeper.step(budget), frames++);
    return { got, frames };
  };
  const a = load(["west", "east", "far"], 3), b = load(["far", "east", "west"], 3);
  for (const name of Object.keys(slabs)) assert.deepEqual(a.got.get(name), b.got.get(name), `${name}: the same sky in either order`);
  // The west slab's east face looks across the street at the east slab, whichever loaded last.
  const face = a.got.get("west")![1]!;
  assert.ok(face.d.every((d) => d > 11 && d < 30) && face.h.every((h) => h === 60), `${face.d} ${face.h}`);
  assert.ok(a.frames + b.frames > 0, "late walls take frames, not one");
  // A tile let go frees the sky of the walls near it, in the same budget.
  const idx = new OccluderIndex(), keeper = new SkyKeeper(idx), got: Array<ReturnType<typeof wallSky>> = [];
  idx.add("west", slabs.west);
  idx.add("east", slabs.east);
  keeper.add("west", slabs.west.map((x) => ({ a: x.a, b: x.b, footZ: 0 })), (i, s) => (got[i] = s));
  keeper.add("east", slabs.east.map((x) => ({ a: x.a, b: x.b, footZ: 0 })), () => {});
  while (keeper.pending) keeper.step(2);
  assert.ok(got[1]!.d.every((d) => d > 0));
  idx.remove("east");
  keeper.remove("east");
  while (keeper.pending) keeper.step(2);
  assert.deepEqual(got[1]!.d, [0, 0, 0, 0]);
});

// A city's queue holds thousands of walls while tiles keep coming and going. Each arrival or departure read the whole
// queue once: on a phone's CPU 21 % of the main thread while the camera moved (2026-11-13). Now it reads its own tile.
test("a tile that comes or goes costs the same with a long queue as with a short one", () => {
  const keeper = new SkyKeeper(new OccluderIndex());
  // 40 tiles of 25 houses each on one block: each tile's arrival queues the walls of the others near it.
  for (let i = 0; i < 40; i++) {
    const houses = Array.from({ length: 25 }, (_, j) => box(i * 30 + (j % 5) * 6, Math.floor(j / 5) * 6, i * 30 + (j % 5) * 6 + 5, Math.floor(j / 5) * 6 + 5, 10)).flat();
    keeper.add(`block-${i}`, houses.map((w) => ({ a: w.a, b: w.b, footZ: 0 })), () => {});
  }
  const queued = keeper.pending;
  assert.ok(queued > 1_000, `${queued} walls wait`);
  // A tile far off comes and goes 5,000 times: it is near none of them.
  const far = box(50_000, 0, 50_005, 60, 30).map((w) => ({ a: w.a, b: w.b, footZ: 0 }));
  const t0 = performance.now();
  for (let i = 0; i < 5_000; i++) (keeper.add("far", far, () => {}), keeper.remove("far"));
  const ms = performance.now() - t0;
  assert.equal(keeper.pending, queued, "the far tile queued nothing and dropped nothing of the others'");
  assert.ok(ms < 250, `5,000 arrivals and departures took ${ms.toFixed(0)} ms with ${queued} walls queued`);
});

test("a wall inside another outline (a part inside its whole) is not shut in by that outline", () => {
  const idx = new OccluderIndex();
  idx.add("whole", box(-50, -50, 50, 50, 30));
  const inner = wallSky(idx, [10, 10], [10, -10], 0);
  assert.deepEqual(inner.d, [0, 0, 0, 0], `met from inside: ${inner.d}`);
});

test("the sun's shadow box holds what the camera sees to its reach, stays put for a small move, and is taken again for a large one", () => {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 1000, 5e7);
  camera.up.set(0, 0, 1);
  // 600 m up, looking east and 8° down (scene mm), the B-LVE ride's view.
  const look = (x: number) => {
    camera.position.set(x, 0, 600_000);
    camera.lookAt(x + 1e6, 0, 600_000 - Math.tan((8 * Math.PI) / 180) * 1e6);
    camera.updateMatrixWorld();
  };
  look(0);
  const sun = new THREE.Vector3(-0.47, -0.58, 0.667).normalize();
  const rot = new THREE.Matrix4().lookAt(sun, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const need = shadowNeed(camera, rot, 0);
  const held = fitSunShadow(null, need, 4096)!;
  // A point the camera sees on the ground 4 km ahead, in the light's frame, is inside the box.
  const p = new THREE.Vector3(4_000_000, 0, 0).applyMatrix4(rot.clone().transpose());
  assert.ok(Math.abs(p.x - held.cx) <= held.w / 2 && Math.abs(p.y - held.cy) <= held.h / 2 && p.z >= held.zMin && p.z <= held.zMax);
  // One map over the whole reach (the small tier's): under 4 m a texel, and up to a quarter octave more for the ladder of sides.
  assert.ok(held.w / 4096 / 1000 < 4 * 2 ** 0.25, `a texel under 4.8 m: ${held.w / 4096 / 1000}`);
  assert.ok(held.w / 1000 >= SHADOW_REACH_M * 0.5);
  look(50_000);
  assert.equal(fitSunShadow(held, shadowNeed(camera, rot, 0), 4096), null, "50 m on: the same box, nothing drawn again");
  look(4_000_000);
  assert.ok(fitSunShadow(held, shadowNeed(camera, rot, 0), 4096), "4 km on: a new box");
});

test("the cascades split the reach between the log and the linear split, and each cascade's box holds its slice at a finer texel than the next", () => {
  const s = cascadeSplits(SHADOW_NEAR_M, SHADOW_REACH_M, 4);
  assert.equal(s.length, 5);
  assert.equal(s[0], SHADOW_NEAR_M);
  assert.equal(s[4], SHADOW_REACH_M);
  const log = cascadeSplits(SHADOW_NEAR_M, SHADOW_REACH_M, 4, 1), lin = cascadeSplits(SHADOW_NEAR_M, SHADOW_REACH_M, 4, 0);
  for (let i = 1; i < 4; i++) {
    assert.ok(s[i]! > s[i - 1]! && log[i]! < s[i]! && s[i]! < lin[i]!, `split ${i}: ${log[i]} < ${s[i]} < ${lin[i]}`);
    assert.ok(Math.abs(log[i]! - SHADOW_NEAR_M * (SHADOW_REACH_M / SHADOW_NEAR_M) ** (i / 4)) < 1e-6);
  }
  assert.deepEqual(cascadeSplits(SHADOW_NEAR_M, SHADOW_REACH_M, 1), [SHADOW_NEAR_M, SHADOW_REACH_M], "one cascade: the whole reach");
  // The B-LVE ride's view: each slice's box, finest first.
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 1000, 5e7);
  camera.up.set(0, 0, 1);
  camera.position.set(0, 0, 600_000);
  camera.lookAt(1e6, 0, 600_000 - Math.tan((8 * Math.PI) / 180) * 1e6);
  camera.updateMatrixWorld();
  const rot = new THREE.Matrix4().lookAt(new THREE.Vector3(-0.47, -0.58, 0.667).normalize(), new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const boxes = [0, 1, 2, 3].map((k) => fitSunShadow(null, shadowNeed(camera, rot, 0, k === 0 ? 0 : s[k]! * 0.9, s[k + 1]!), 2048)!);
  for (let k = 1; k < 4; k++) assert.ok(boxes[k]!.w > boxes[k - 1]!.w, `cascade ${k} is coarser: ${boxes.map((b) => b.w / 2048 / 1000)}`);
  // 1.5 km ahead on the ground falls in a map with a texel under a metre (the one map's was 2.75 m).
  const at = (m: number) => new THREE.Vector3(m * 1000, 0, 0).applyMatrix4(rot.clone().transpose());
  const holds = (b: (typeof boxes)[number], p: THREE.Vector3) => Math.abs(p.x - b.cx) <= b.w / 2 && Math.abs(p.y - b.cy) <= b.h / 2 && p.z >= b.zMin && p.z <= b.zMax;
  const finest = boxes.find((b) => holds(b, at(1500)))!;
  assert.ok(finest && finest.w / 2048 / 1000 < 1.5, `1.5 km: ${finest && finest.w / 2048 / 1000} m a texel`);
  assert.ok(holds(boxes[3]!, at(9000)), "9 km is in the last cascade");
  // Looking down from 600 m, no ray reaches 4 km before the ground: that slice holds nothing.
  camera.lookAt(0, 1, 0);
  camera.updateMatrixWorld();
  assert.equal(shadowNeed(camera, rot, 0, 4000, 10_000), null);
});

test("a cascade taken again at the same side keeps its texel grid: its centre on whole texels, the side from a fixed ladder", () => {
  const need = { cx: 1_234_567.8, cy: -987_654.3, w: 3_100_000, h: 2_400_000, zMin: -1e6, zMax: 1e6 };
  const a = fitSunShadow(null, need, 2048)!;
  const texel = a.w / 2048;
  assert.ok(a.w >= need.w * 1.2 && a.w < need.w * 1.2 * 2 ** 0.25 + 1e-6, "the next size of the ladder over the need and its margin");
  for (const v of [a.cx, a.cy]) assert.ok(Math.abs(v / texel - Math.round(v / texel)) < 1e-6, `${v} on a whole texel`);
  // The view moves 1.37 texels and a little larger (not past the next size): a box taken again lays the same grid.
  const moved = { ...need, cx: need.cx + 1.37 * texel, w: need.w * 1.02 };
  const b = fitSunShadow(null, moved, 2048)!;
  assert.equal(b.w, a.w, "the same side");
  const shift = (b.cx - a.cx) / texel;
  assert.ok(Math.abs(shift - Math.round(shift)) < 1e-6 && Math.round(shift) === 1, `moved by whole texels: ${shift}`);
  assert.equal(fitSunShadow(a, { ...need, cx: need.cx + 0.2 * texel }, 2048), null, "a small move inside: nothing drawn again");
});

test("the lights' chunk lights a fragment by one cascade where several directional lights cast shadows, and is three's own loop for one", () => {
  const chunk = cascadedLightsChunk(THREE.ShaderChunk.lights_fragment_begin);
  assert.ok(chunk, "three's chunk is the one the cascades were written against");
  assert.ok(chunk.includes("NUM_DIR_LIGHT_SHADOWS > 1") && chunk.includes("sunCascaded = true;"));
  // Everything outside the directional loop is three's, and three's loop is kept for one shadow-casting light.
  const at = THREE.ShaderChunk.lights_fragment_begin.indexOf("#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )");
  assert.ok(chunk.startsWith(THREE.ShaderChunk.lights_fragment_begin.slice(0, at)));
  assert.ok(chunk.includes("#else\n\t\t#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )"));
  // The clouds' share cuts the beam once, before the shadow and the lighting, and only in a material that defines it.
  const cut = "#ifdef CLOUD_SHADOW\n\t\tdirectLight.color *= cloudSunShare;\n\t\t#endif";
  assert.equal(chunk.split(cut).length, 2);
  assert.ok(chunk.indexOf(cut) < chunk.indexOf("sunCascaded = true;") && chunk.indexOf(cut) > chunk.indexOf("getDirectionalLightInfo"));
  assert.equal(cascadedLightsChunk("void main() {}"), null, "another chunk: not patched");
});

test("a hazed material under clouds reads their columns along the light's line, and one with no clouds is as before", () => {
  const compiled = (clouds: boolean) => {
    const m = new THREE.MeshStandardMaterial();
    sunHaze(m, hazeUniforms(), clouds ? { cloudColumns: { value: new THREE.Texture() }, cloudShadowA: { value: new THREE.Vector4() }, cloudShadowSun: { value: new THREE.Vector3(0, 0, 1) }, cloudShadowB: { value: new THREE.Vector3() } } : undefined);
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(shader as never, null as never);
    return { shader, key: m.customProgramCacheKey() };
  };
  const on = compiled(true), off = compiled(false);
  assert.ok(on.shader.fragmentShader.includes("#define CLOUD_SHADOW") && on.shader.fragmentShader.includes("cloudSunShare = cloudShadowAt();\n#include <lights_fragment_begin>"));
  assert.ok(on.shader.vertexShader.includes("vCloudWorld = (modelMatrix * cloudAt).xyz * 0.001;") && "cloudColumns" in on.shader.uniforms);
  assert.ok(!off.shader.fragmentShader.includes("CLOUD_SHADOW") && off.shader.vertexShader === THREE.ShaderLib.standard.vertexShader);
  assert.notEqual(on.key, off.key);
});

// A slab 100 m tall and 40 m long, its outside to the south (y < 0).
test("the ground at a wall's foot loses half its sky to the wall, 30 m off much less, behind it and past its reach none", () => {
  const a: [number, number] = [-20, 0], b: [number, number] = [20, 0], h = 100;
  const foot = wallViewFactor(0, -0.5, a, b, h), off = wallViewFactor(0, -30, a, b, h);
  assert.ok(foot > 0.4 && foot <= 0.5, `at its foot: ${foot}`);
  assert.ok(off > 0.12 && off < 0.22, `30 m off: ${off}`);
  assert.equal(wallViewFactor(0, 5, a, b, h), 0, "behind the wall (inside the building)");
  // A long wall is the street's 2-D view factor, (1 − cos α)/2.
  const long = wallViewFactor(0, -30, [-1e5, 0], [1e5, 0], h), alpha = Math.atan(h / 30);
  assert.ok(Math.abs(long - (1 - Math.cos(alpha)) / 2) < 1e-3, `${long}`);
  // The term drawn: unfaded within 60 % of the reach, 0 past it.
  assert.equal(footTerm(0, -30, a, b, h), off);
  assert.equal(footTerm(0, -121, a, b, h), 0);
  const sFoot = footShare(footTerm(0, -0.5, a, b, h)), sOff = footShare(footTerm(0, -30, a, b, h));
  assert.ok(sFoot < 0.65 && sOff > 0.82 && sOff < 1, `the sky light: ${sFoot} at its foot, ${sOff} 30 m off`);
  assert.ok(Math.abs(footShare(0.5) - (0.5 + 0.5 * CITY_K)) < 1e-12, "what the wall hides is lit at CITY_K");
});

test("the haze's lobe passes through its three fits as factors on the view's colour, and is flat when they coincide", () => {
  const view = [4505, 6105, 9656];
  const fits = [[0.62, [9369, 10838, 13919]], [-0.05, [4522, 5922, 8982]], [-0.72, [4805, 6493, 10079]]] as const;
  const l = hazeLobe(fits, view);
  for (const [c, rgb] of fits)
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(l.a[k]! + l.b[k]! * c + l.c[k]! * c * c - rgb[k]! / view[k]!) < 1e-9);
  assert.deepEqual(hazeLobe([[0.3, [1, 1, 1]], [0.3, [2, 2, 2]], [0.3, [3, 3, 3]]], view), { a: [1, 1, 1], b: [0, 0, 0], c: [0, 0, 0] });
});
