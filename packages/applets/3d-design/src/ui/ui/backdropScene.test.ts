// A backdrop never draws over the model (backdropScene.ts `atFar`): the studio's floor glow, transparent, washed out
// every design in the studio until 2026-11-24, because three.js draws transparent objects after opaque ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { BackdropScene, STUDIO_GAIN, StudioEnvironment, atFar, contactBlobTexture } from "./backdropScene";

test("a transparent backdrop keeps its depth test, an opaque one is drawn first without it", () => {
  const glow = atFar(new THREE.MeshBasicMaterial({ transparent: true }));
  assert.equal(glow.depthTest, true, "a transparent backdrop is hidden where the model is nearer");
  assert.equal(glow.depthWrite, false);
  const wall = atFar(new THREE.MeshStandardMaterial());
  assert.equal(wall.depthTest, false);
  assert.equal(wall.depthWrite, false);
});

/** Cosine-weighted hemisphere irradiance (E = π · mean(L)) about `normal`, measured by ray-casting `scene` from origin. */
function hemisphereIrradiance(scene: THREE.Scene, normal: THREE.Vector3, samples = 4096): { e: number; peak: number } {
  const n = normal.clone().normalize();
  const up = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(up, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  const raycaster = new THREE.Raycaster();
  const origin = new THREE.Vector3(0, 0, 0);
  const dir = new THREE.Vector3();
  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  const ca = new THREE.Color(), cb = new THREE.Color(), cc = new THREE.Color();
  const bary = new THREE.Vector3();
  let sum = 0;
  let peak = 0;
  // Low-discrepancy Fibonacci hemisphere for repeatable cosine-weighted sampling.
  const phi = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < samples; i++) {
    const r2 = (i + 0.5) / samples;
    const r = Math.sqrt(r2);
    const theta = i * phi;
    const x = r * Math.cos(theta);
    const y = r * Math.sin(theta);
    const z = Math.sqrt(Math.max(0, 1 - r2));
    dir.set(0, 0, 0).addScaledVector(u, x).addScaledVector(v, y).addScaledVector(n, z).normalize();
    raycaster.set(origin, dir);
    const hits = raycaster.intersectObjects(scene.children, true);
    const hit = hits[0];
    if (!hit) continue;
    const mesh = hit.object as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const mat = (mats[hit.face?.materialIndex ?? 0] ?? mats[0]) as THREE.MeshBasicMaterial;
    let rL = mat.color.r, gL = mat.color.g, bL = mat.color.b;
    const colAttr = mesh.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (mat.vertexColors && colAttr && hit.face) {
      const posAttr = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
      va.fromBufferAttribute(posAttr, hit.face.a).applyMatrix4(mesh.matrixWorld);
      vb.fromBufferAttribute(posAttr, hit.face.b).applyMatrix4(mesh.matrixWorld);
      vc.fromBufferAttribute(posAttr, hit.face.c).applyMatrix4(mesh.matrixWorld);
      THREE.Triangle.getBarycoord(hit.point, va, vb, vc, bary);
      ca.fromBufferAttribute(colAttr, hit.face.a);
      cb.fromBufferAttribute(colAttr, hit.face.b);
      cc.fromBufferAttribute(colAttr, hit.face.c);
      rL *= ca.r * bary.x + cb.r * bary.y + cc.r * bary.z;
      gL *= ca.g * bary.x + cb.g * bary.y + cc.g * bary.z;
      bL *= ca.b * bary.x + cb.b * bary.y + cc.b * bary.z;
    }
    const lum = 0.2126 * rL + 0.7152 * gL + 0.0722 * bL;
    sum += lum;
    if (lum > peak) peak = lum;
  }
  return { e: Math.PI * (sum / samples), peak };
}

test("StudioEnvironment is Z-up, calibrated in irradiance, and carries high softbox-to-wall contrast", () => {
  const env = new StudioEnvironment();
  try {
    const up = hemisphereIrradiance(env, new THREE.Vector3(0, 0, 1));
    const down = hemisphereIrradiance(env, new THREE.Vector3(0, 0, -1));
    const horiz = [
      hemisphereIrradiance(env, new THREE.Vector3(1, 0, 0)).e,
      hemisphereIrradiance(env, new THREE.Vector3(-1, 0, 0)).e,
      hemisphereIrradiance(env, new THREE.Vector3(0, 1, 0)).e,
      hemisphereIrradiance(env, new THREE.Vector3(0, -1, 0)).e,
    ];
    const meanHoriz = horiz.reduce((a, b) => a + b, 0) / horiz.length;
    assert.ok(up.e >= 0.85 && up.e <= 1.25, `zenith irradiance E(+Z) should be ~1.0, got ${up.e.toFixed(3)}`);
    assert.ok(meanHoriz >= 0.35 && meanHoriz <= 0.6, `horizon irradiance should be ~0.40–0.50, got ${meanHoriz.toFixed(3)}`);
    assert.ok(down.e >= 0.09 && down.e <= 0.17, `floor irradiance E(-Z) should be ~0.10–0.15, got ${down.e.toFixed(3)}`);
    assert.ok(up.e > meanHoriz * 1.6 && meanHoriz > down.e * 2.2, `Z-up lighting hierarchy: up=${up.e.toFixed(3)}, horiz=${meanHoriz.toFixed(3)}, down=${down.e.toFixed(3)}`);
    const wallL = 0.035 * STUDIO_GAIN;
    assert.ok(up.peak / wallL >= 150, `peak/wall contrast ratio >= 150, got ${(up.peak / wallL).toFixed(1)}`);
  } finally {
    env.dispose();
  }
});

test("contactBlobTexture builds a shared mipmapped DataTexture with a two-lobe alpha profile and no DOM access", () => {
  assert.equal(typeof (globalThis as { document?: unknown }).document, "undefined", "runs without DOM");
  const tex = contactBlobTexture();
  assert.equal(tex, contactBlobTexture(), "cached at module level");
  assert.equal(tex.userData.shared, true);
  assert.equal(tex.generateMipmaps, true);
  assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
  assert.equal(tex.magFilter, THREE.LinearFilter);
  const { width, height, data } = tex.image as { width: number; height: number; data: Uint8Array };
  assert.equal(width, 64);
  assert.equal(height, 64);
  const alphaAt = (x: number, y: number) => data[(y * width + x) * 4 + 3]! / 255;
  const center = alphaAt(32, 32);
  const mid = alphaAt(48, 32); // r ≈ 0.5
  const edge = alphaAt(63, 32); // r ≈ 1.0
  assert.ok(center > 0.65 && center < 0.85, `dark contact core at center: ${center.toFixed(3)}`);
  assert.ok(mid > 0.08 && mid < center * 0.45, `soft penumbra at mid radius: ${mid.toFixed(3)}`);
  assert.equal(edge, 0, "clean zero alpha at outer rim");
});

test("BackdropScene studio cyclorama uses vertex colors without a transparent glow disc and honours contactBlob=false", () => {
  const b = new BackdropScene();
  b.contactBlob = false;
  b.set("studio");
  let transparentCount = 0;
  let meshCount = 0;
  b.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    meshCount++;
    const mat = m.material as THREE.MeshBasicMaterial;
    if (mat.transparent && o.visible) transparentCount++;
  });
  assert.equal(transparentCount, 0, "no visible transparent glow disc or contact blob when contactBlob=false");
  assert.ok(meshCount >= 2, "cyclorama + hidden contact blob exist");
  // Toggling contactBlob after set() takes effect immediately without needing a second set().
  b.contactBlob = true;
  let visibleTransparent = 0;
  b.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && (m.material as THREE.MeshBasicMaterial).transparent && o.visible) visibleTransparent++;
  });
  assert.equal(visibleTransparent, 1, "contact blob appears immediately when contactBlob toggled true");
  b.dispose();
});
