import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  ERA_PALETTES,
  applyComputerScreenTexture,
  createComputerScreenTexture,
  ensureScreenPanelUvs,
  inferOfficeEra,
  renderEraScreenCanvas,
  renderEraScreenPixels,
  updateComputerScreenFrame,
  type OfficeEra,
} from "./screenDisplay";

function makeGenericComputerRoot(): THREE.Group {
  const root = new THREE.Group();
  root.name = "unit ws-ana";

  const body = new THREE.Mesh(new THREE.BoxGeometry(540, 20, 320), new THREE.MeshStandardMaterial({ color: 0x1c1d20 }));
  body.name = "generic-computer-body";
  root.add(body);

  // Upright 16:9 screen panel facing -Y with no initial UV attribute (matches unitLayer templateGroup).
  const screenGeom = new THREE.BufferGeometry();
  const positions = new Float32Array([
    -265.65, 59.4, 130,
     265.65, 59.4, 130,
     265.65, 59.4, 428.9,
    -265.65, 59.4, 130,
     265.65, 59.4, 428.9,
    -265.65, 59.4, 428.9,
  ]);
  screenGeom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  screenGeom.computeVertexNormals();
  const screen = new THREE.Mesh(screenGeom, new THREE.MeshStandardMaterial({ color: 0x225599 }));
  screen.name = "generic-computer-screen";
  root.add(screen);

  const win = new THREE.Mesh(new THREE.BoxGeometry(260, 1, 180), new THREE.MeshStandardMaterial({ color: 0xe6e8ed }));
  win.name = "generic-computer-window";
  root.add(win);

  const bar = new THREE.Mesh(new THREE.BoxGeometry(530, 1, 14), new THREE.MeshStandardMaterial({ color: 0x0d0f14 }));
  bar.name = "generic-computer-bar";
  root.add(bar);

  return root;
}

test("inferOfficeEra maps decade paths and strings to the 6 computerized eras", () => {
  assert.equal(inferOfficeEra("office-1980s.3d.tsx"), "1980s");
  assert.equal(inferOfficeEra("office-1990s"), "1990s");
  assert.equal(inferOfficeEra("simulations/office-2000s/office-2000s.3d.tsx"), "2000s");
  assert.equal(inferOfficeEra("2010s"), "2010s");
  assert.equal(inferOfficeEra("2020s"), "2020s");
  assert.equal(inferOfficeEra("office-2026"), "2026");
  assert.equal(inferOfficeEra(undefined), "2026");
});

test("renderEraScreenPixels produces distinct, non-blank era-authentic RGBA buffers for all 6 eras", () => {
  const eras: OfficeEra[] = ["1980s", "1990s", "2000s", "2010s", "2020s", "2026"];
  const signatures = new Set<string>();
  for (const era of eras) {
    const out = renderEraScreenPixels(era, `Agent ${era}`, { plant_oee: 0.85, deep_work_share: 0.72 }, 128, 72);
    assert.equal(out.data.length, 128 * 72 * 4);
    assert.equal(out.palette.era, era);
    assert.ok(ERA_PALETTES[era].emissiveIntensity > 0.5);
    let nonZero = 0;
    let checksum = 0;
    for (let i = 0; i < out.data.length; i += 4) {
      if (out.data[i]! > 0 || out.data[i + 1]! > 0 || out.data[i + 2]! > 0) nonZero++;
      checksum = (checksum * 33 + out.data[i]! + out.data[i + 1]! * 3 + out.data[i + 2]! * 7) >>> 0;
    }
    assert.ok(nonZero > 128 * 72 * 0.5, `${era} screen should not be blank`);
    signatures.add(`${era}:${checksum}`);
  }
  assert.equal(signatures.size, eras.length, "each era produces a distinct desktop texture");
});

test("renderEraScreenCanvas draws cleanly on a mock 2D canvas and falls back gracefully without DOM", () => {
  const calls: string[] = [];
  const fakeCtx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    fillRect: (...args: unknown[]) => calls.push(`fillRect:${args.length}`),
    strokeRect: (...args: unknown[]) => calls.push(`strokeRect:${args.length}`),
    fillText: (text: string) => calls.push(`fillText:${text}`),
  };
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: (kind: string) => (kind === "2d" ? fakeCtx : null),
  } as unknown as HTMLCanvasElement;

  const res = renderEraScreenCanvas("2026", "ECO Agent", { plant_oee: 0.89, monthly_revenue_kusd: 1210 }, { width: 320, height: 180, canvas: fakeCanvas });
  assert.equal(res, fakeCanvas);
  assert.equal(fakeCanvas.width, 320);
  assert.equal(fakeCanvas.height, 180);
  assert.ok(calls.some((c) => c.includes("COMPUTACO // ECO AGENT")), "draws 2026 Computaco header");
  assert.ok(calls.some((c) => c.includes("PLANT OEE  89%")), "draws live factory OEE telemetry");
  assert.ok(calls.some((c) => c.includes("$1210k/mo")), "draws monthly revenue telemetry");
});

test("applyComputerScreenTexture adds planar UVs, hides static placeholders, and supports live frame updates", () => {
  const root = makeGenericComputerRoot();
  const screenBefore = root.getObjectByName("generic-computer-screen") as THREE.Mesh;
  const origGeom = screenBefore.geometry;
  assert.equal(origGeom.getAttribute("uv"), undefined);

  const handle = applyComputerScreenTexture(root, {
    era: "2026",
    role: "ERP & Plant Dispatch",
    telemetry: { plant_oee: 0.88, deep_work_share: 0.81, decision_latency_h: 1.2 },
    width: 128,
    height: 72,
  });

  assert.equal(handle.era, "2026");
  assert.equal(handle.screenMeshes.length, 1);
  assert.equal(handle.hiddenPlaceholders.length, 2);
  assert.equal(root.getObjectByName("generic-computer-window")?.visible, false);
  assert.equal(root.getObjectByName("generic-computer-bar")?.visible, false);

  // Original template geometry is untouched; cloned screen geometry has valid [0..1] UVs.
  assert.equal(origGeom.getAttribute("uv"), undefined);
  const uv = screenBefore.geometry.getAttribute("uv");
  assert.ok(uv && uv.count === 6);
  assert.equal(uv.getX(0), 0);
  assert.equal(uv.getY(0), 0);
  assert.equal(uv.getX(2), 1);
  assert.equal(uv.getY(2), 1);

  const mat = screenBefore.material as THREE.MeshStandardMaterial;
  assert.equal(mat.map, handle.texture);
  assert.equal(mat.emissiveMap, handle.texture);
  assert.ok(mat.emissiveIntensity >= 0.8);

  // Live Computaco frame swap updates map and emissiveMap cleanly.
  const liveBytes = new Uint8Array(64 * 36 * 4).fill(220);
  const liveTex = updateComputerScreenFrame(root, { data: liveBytes, width: 64, height: 36 });
  assert.equal(mat.map, liveTex);
  assert.equal(mat.emissiveMap, liveTex);
  assert.notEqual(liveTex, handle.texture);

  // Explicit texture creation and ensureScreenPanelUvs helper check.
  const tex80s = createComputerScreenTexture({ era: "1980s", role: "Accounting", width: 64, height: 36 });
  assert.ok(tex80s instanceof THREE.Texture);
  ensureScreenPanelUvs(new THREE.BufferGeometry());
  tex80s.dispose();
  liveTex.dispose();
  handle.dispose();
});
