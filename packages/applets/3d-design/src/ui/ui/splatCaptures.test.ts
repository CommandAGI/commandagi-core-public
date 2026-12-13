/**
 * The Matrix's viewer mounts a captured place declared by its document (`<capture>`): a real 3DGS `.ply` of Bridgeway
 * (../../io/splat-fixtures, gsplat's own export of the capture's splats) placed by its geo pose, read through the
 * document's refs, cut into tiles and levels, drawn as one sorted splat cloud, and labelled beside the view with its
 * capture date and source, never as live. A capture whose licence we may not serve is listed and never drawn.
 * jsdom stands in for the page; WebGL does not run here, so nothing is painted (browser_matrix_splats paints it).
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import * as THREE from "three";

const dom = new JSDOM(`<!doctype html><div class="viewport-host"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document });
const { SplatCaptures } = await import("./splatCaptures");

const FIXTURE = new URL("../../io/splat-fixtures/bridgeway-2017-tile-1_-1-level3.ply", import.meta.url);
const BRIDGEWAY = { latDeg: 37.8564, lonDeg: -122.4796, heightM: 4.109 };
const placed = {
  id: "bridgeway",
  src: "./bridgeway.ply",
  at: { ...BRIDGEWAY, headingDeg: 0 },
  captured: "2017-03-21",
  source: "KartaView street photos (https://kartaview.org/details/57649)",
  licence: "CC-BY-SA-4.0",
  credit: "Street photos © KartaView contributors, CC BY-SA 4.0; splat trained by CommandAGI, CC BY-SA 4.0",
  terms: "https://kartaview.org/terms",
  devices: ["Apple iPhone 7 Plus", "Samsung Galaxy Note 5"],
};

test("the viewer mounts a document's captured place as a splat layer, labelled captured and not live", async () => {
  const host = dom.window.document.querySelector<HTMLElement>(".viewport-host")!;
  const bytes = new Uint8Array(await readFile(FIXTURE));
  const asked: string[] = [];
  const readRef = async (ref: string) => (asked.push(ref), ref === "./bridgeway.ply" ? bytes : null);
  const renderer = { domElement: { height: 720 } } as unknown as THREE.WebGLRenderer;
  // The world stands 50 m north of the capture; a non-commercial copy of it is declared too, and refused.
  const world = { datum: "WGS84" as const, origin: { ...BRIDGEWAY, latDeg: BRIDGEWAY.latDeg + 0.00045 }, frame: "ENU" as const };
  const layer = new SplatCaptures(world as never, renderer, host, [placed, { ...placed, id: "nc", licence: "CC-BY-NC-4.0" }], readRef);
  try {
    await layer.ready;
    const label = host.querySelector(".viewport-capture-label")?.textContent ?? "";
    assert.match(label, /Captured 2017-03-21 from KartaView street photos .*\(CC-BY-SA-4\.0\): a Gaussian splat, not live/);
    assert.match(label, /nc is not drawn: licence CC-BY-NC-4\.0 is not one we may serve/);
    assert.doesNotMatch(label.replace(/not live/g, ""), /\blive\b/i, "a capture is never called live");
    assert.deepEqual(asked, ["./bridgeway.ply", "./bridgeway.ply"], "the file is read by its ref from the document");

    // A camera 30 m over the capture, looking at it: its tiles load at a level, and the next pass draws them as one cloud.
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 100, 1e8);
    camera.position.set(-10_000, -60_000, 30_000);
    camera.lookAt(-10_000, -50_000, 0);
    camera.updateMatrixWorld(true);
    layer.update(camera, 1000);
    await new Promise((r) => setTimeout(r, 50));
    layer.update(camera, 2000);
    const stats = layer.stats() as { live: boolean; kind: string; counts: Record<string, number>; tiles: Record<string, number>; captures: Record<string, unknown>[] };
    assert.equal(stats.live, false);
    assert.equal(stats.kind, "derived");
    assert.equal(stats.tiles.failed, 0);
    assert.ok(stats.counts.splats! > 0 && stats.counts.splats! <= 196, `splats drawn (${JSON.stringify(stats.counts)})`);
    assert.equal(stats.counts.captures, 1, "only the capture we may serve");
    assert.deepEqual(stats.captures.find((c) => c.id === "nc"), { id: "nc", src: "./bridgeway.ply", refused: "licence CC-BY-NC-4.0 is not one we may serve" });

    // The layer holds the capture's group, placed 50 m south of the world's origin, and in it one instanced splat cloud.
    const g = layer.group.getObjectByName("capture bridgeway")!;
    assert.ok(g, "the capture is mounted in the scene");
    assert.ok(Math.abs(g.position.y + 50_000) < 200 && Math.abs(g.position.x) < 1, `placed by its geo pose (${g.position.toArray()})`);
    const mesh = g.children.find((o) => (o as THREE.Mesh).material instanceof THREE.ShaderMaterial) as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
    assert.ok(mesh, "an instanced splat mesh");
    assert.equal(mesh.material.depthTest, true, "depth-tested against the ground and the buildings");
    assert.equal(mesh.material.depthWrite, false);

    // Each frame sorts the cloud farthest first, and its view-dependent colour is read with the camera in the cloud's own frame.
    layer.update(camera, 2100);
    mesh.updateWorldMatrix(true, false);
    const local = camera.position.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
    assert.ok(mesh.material.uniforms.uCamPos!.value.distanceTo(local) < 1e-6, "the SH colour's camera is in model space");
    const centers = mesh.geometry.getAttribute("center");
    const d = Array.from({ length: centers.count }, (_, i) => Math.hypot(centers.getX(i) - local.x, centers.getY(i) - local.y, centers.getZ(i) - local.z));
    const span = Math.max(...d) - Math.min(...d);
    d.forEach((v, i) => i && assert.ok(v <= d[i - 1]! + span / 65_000, `splat ${i} is drawn after a nearer one`));
  } finally {
    layer.dispose();
  }
  assert.equal(host.querySelector(".viewport-capture-label"), null, "the label leaves with the layer");
});
