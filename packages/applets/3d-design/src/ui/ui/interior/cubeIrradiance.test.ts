import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { bloomStrength, bouncedCubes, bounceTint, cubeIrradiance } from "./interiorStudio";

// 2026-11-24: the wet lab's ceiling drew black. Its probe stood 945 mm above the floor, and each texel's direction was
// taken from the world's origin, not from the probe: nearly straight up, so the floor's light lit the floor again and
// none reached the ceiling. A probe over a lit floor under a dark ceiling: the light comes from below.
test("a probe over a lit floor sends the floor's light to what faces down, wherever the probe stands", () => {
  const n = 16;
  for (const at of [new THREE.Vector3(0, 0, 945), new THREE.Vector3(2500, -3800, 945)]) {
    const cam = new THREE.CubeCamera(50, 20000, new THREE.WebGLCubeRenderTarget(n));
    cam.position.copy(at);
    cam.coordinateSystem = THREE.WebGLCoordinateSystem;
    cam.updateCoordinateSystem();
    cam.updateMatrixWorld(true);
    const cams = cam.children as THREE.PerspectiveCamera[], dir = new THREE.Vector3(), from = new THREE.Vector3();
    // Each face as the camera would draw it: radiance 1 where its view looks down (the floor), 0 where it looks up.
    const faces = cams.map((c) => {
      const px = new Float32Array(n * n * 4);
      c.getWorldPosition(from);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          dir.set(((i + 0.5) / n) * 2 - 1, ((j + 0.5) / n) * 2 - 1, 0.5).unproject(c).sub(from).normalize();
          px.fill(dir.z < 0 ? 1 : 0, (j * n + i) * 4, (j * n + i) * 4 + 3);
        }
      return px;
    });
    const e = cubeIrradiance(faces, n, cams).map((v) => v.x);
    // A surface facing down sees the whole floor (π for a radiance of 1); one facing up sees none of it.
    assert.ok(Math.abs(e[5]! - Math.PI) < 0.1, `facing down: ${e[5]} (probe at ${at.toArray()})`);
    assert.ok(e[4]! < 0.05, `facing up: ${e[4]}`);
    for (const k of [0, 1, 2, 3]) assert.ok(Math.abs(e[k]! - Math.PI / 2) < 0.1, `facing a side: ${e[k]}`);
  }
});

// 2026-11-30: the 2020s office's ceiling drew brown under white walls. Its luminaires all face down, so the ceiling is
// lit only by what the room sends back, and one pass of the probes sent it only the floor's first bounce. A room whose
// surfaces send back half of what reaches them: each pass sees the bounce of the pass before.
test("the bounce is captured over passes, so a ceiling over downlights takes the room's light back more than once", () => {
  const direct = [0, 0, 0, 0, 0, 0];
  direct[5] = 100; // facing down: the lit floor
  let shown: THREE.Vector3[][] = [];
  // A capture sees the direct light plus half of the bounce it is shown, spread over every axis.
  const capture = () => direct.map((d, a) => {
    const back = shown.length ? shown[0]!.reduce((s, v) => s + v.x, 0) / 6 : 0;
    return new THREE.Vector3().setScalar(d + 0.5 * back);
  });
  const one = bouncedCubes(1, capture, (c) => { shown = c; }, 1);
  shown = [];
  const three = bouncedCubes(1, capture, (c) => { shown = c; });
  assert.ok(three[0]![5]!.x > one[0]![5]!.x + 5, `facing down (a ceiling): ${one[0]![5]!.x} → ${three[0]![5]!.x}`);
  // Made again from no bounce, a bake is never brighter than the one before.
  shown = [];
  const again = bouncedCubes(1, capture, (c) => { shown = c; });
  assert.deepEqual(again[0]!.map((v) => v.x), three[0]!.map((v) => v.x));
});

// 2026-11-30: the 1970s office's white ceiling drew mauve over its red carpet once the bounce took three passes.
test("the bounce keeps its amount but not a coloured floor's full colour", () => {
  const red = new THREE.Vector3(0.9, 0.25, 0.15), t = bounceTint(red);
  const y = (v: THREE.Vector3) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
  assert.ok(Math.abs(y(t) - y(red)) < 1e-9, "the light's amount is kept");
  assert.ok(t.x - t.z < 0.5 * (red.x - red.z), `the red is less than half as strong: ${t.toArray()}`);
  const grey = new THREE.Vector3(0.5, 0.5, 0.5);
  assert.deepEqual(bounceTint(grey).toArray(), grey.toArray());
});

// 2026-11-30: the 1970s office's windows (a sky fourteen times the room's white) laid a milky veil over its back half.
test("the bloom weakens as the sky through the windows outshines the room, and never vanishes", () => {
  assert.equal(bloomStrength(0.08, 0), 0.08, "a room with no daylight keeps the look's bloom");
  assert.equal(bloomStrength(0.08, 2), 0.08);
  assert.ok(bloomStrength(0.08, 7) < bloomStrength(0.08, 3), "a brighter sky, a weaker bloom");
  assert.ok(Math.abs(bloomStrength(0.08, 14) - 0.016) < 1e-9, "a fifth at the least");
});
