/**
 * THE RENDER CHECK — does the thorax detail channel read as shading, or only as a number?
 *
 *   node --import tsx src/model/makehuman/tools/render-thorax.ts --out /tmp/thorax-render
 *   # then open http://127.0.0.1:8123/ in a browser; it renders, saves the PNGs and prints the deltas
 *
 * WHY THIS IS A SEPARATE CHECK AND NOT A TEST. `../ribs.test.ts` measures the geometry: a lean body
 * gains 0.061 ± 0.003 mm of rib-phase-locked relief as a 10 mm ball probe reports it, which the ball's
 * own gain at a 30 mm pitch (0.450) turns into ~0.36–0.68 mm of true corrugation. That is a **4–8°
 * surface slope over 30 mm**, and whether a 4–8° slope becomes a visible band is a question about
 * SHADING — about the normal, the light direction and the tone curve — which no geometric assertion
 * can answer. So this harness renders the same four surfaces the app would render and diffs the
 * pixels.
 *
 * WHY A BROWSER. The claim under test is "it reads in the viewport", so the shading path has to be the
 * viewport's: `MeshStandardMaterial` with the document's default body material, an IBL from
 * `RoomEnvironment` through `PMREMGenerator`, the same four lights at the same positions, ACES
 * filmic tone mapping at exposure 1. Reimplementing that on the CPU would be answering a question
 * about three.js's shader with something that is not three.js's shader. This process builds the
 * geometry, serves it, and the page draws it with the real renderer.
 *
 * WHAT IT MEASURES. Per variant pair (channel off vs on) at an identical camera and identical lights:
 * mean and max |ΔL| in 8-bit luminance over the pixels the body covers, plus the same restricted to
 * the chest band. The HEAVY body is the control and must come out at zero — its skin is 51.8 mm from
 * the same rib cage, so `exp(−51.8 / 5.11)` leaves nothing to see.
 */

import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

import { setMakeHumanCorpus } from "../corpus";
import {
  buildMakeHumanFeature,
  createMakeHumanFeature,
  makeHumanBodyMesh,
  makeHumanRenderMesh,
} from "../feature";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "../test-support";
import type { ThoraxRibModel } from "../ribs";
import { normalizeSkinWeights } from "../weights";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1]!);
const out = resolve(args.get("out") ?? "/tmp/thorax-render");
const port = Number(args.get("port") ?? 8123);
mkdirSync(out, { recursive: true });

setMakeHumanCorpus({
  base: baseMesh(),
  targetBytes: packedTargetBytes,
  skinWeights: normalizeSkinWeights(packedSkinWeights()),
  skeleton: skeletonDeclaration(),
  thoraxRibs: thoraxRibs(),
});

const ribs = thoraxRibs();
const subjects = [
  { id: "lean", params: { gender: 0, muscle: 1, weight: 0 } },
  { id: "heavy", params: { gender: 0, muscle: 0, weight: 1 } },
] as const;

interface SubjectManifest {
  vertices: number;
  triangles: number;
  spine3: readonly number[];
  clavicle: readonly number[];
  /**
   * Where the channel actually moved the surface, so the camera is AIMED BY THE DATA.
   *
   * The measured azimuth profile is zero on the anterior chest — costal cartilage and pectoralis fill
   * the intercostal spaces there — so a straight-on front view is a view of the one region the anatomy
   * says carries nothing. Framing by hand would be choosing the answer; this is the centroid of every
   * vertex the channel displaced by more than a tenth of its peak, in the body's own frame.
   */
  hot: { centroid: number[]; count: number; maxMm: number } | null;
}
const manifest: Record<string, SubjectManifest> = {};

for (const subject of subjects) {
  const feature = createMakeHumanFeature({ params: subject.params, subdivision: 2 });
  const mesh = makeHumanBodyMesh(feature);
  const body = buildMakeHumanFeature(feature);
  const joints = new Map(body.joints.map((j) => [j.name, j.position]));
  const plain = makeHumanRenderMesh(mesh, mesh.positions);
  // `on3` / `on7` are DIAGNOSTIC, not a tuning knob, and the two numbers are not invented: §35 reports a
  // skin-to-skin registration RMS of 10.3 mm at a 5.11 mm decay length, which is a factor of ~7 in
  // amplitude either way. So these are the TOP of the band the anatomy already licenses, and they answer
  // the question a null render leaves open — "is the geometry too small, or is it the shading?" — without
  // changing what ships, which stays `on`.
  const scaled = (factor: number): ThoraxRibModel => ({
    ...ribs,
    law: { ...ribs.law, amplitudeMm: ribs.law.amplitudeMm * factor },
  });
  for (const [variant, model] of [
    ["off", undefined],
    ["on", ribs],
    ["on3", scaled(3)],
    ["on7", scaled(7)],
  ] as const) {
    const render = makeHumanRenderMesh(mesh, mesh.positions, model);
    const name = `${subject.id}-${variant}`;
    writeFileSync(join(out, `${name}.pos.bin`), Buffer.from(render.positions.buffer.slice(0)));
    writeFileSync(join(out, `${name}.idx.bin`), Buffer.from(render.indices.buffer.slice(0)));
    let hot: SubjectManifest["hot"] = null;
    if (model) {
      let maxMm = 0;
      const moved: number[] = [];
      for (let v = 0; v < render.positions.length / 3; v++) {
        const d = Math.hypot(
          render.positions[v * 3]! - plain.positions[v * 3]!,
          render.positions[v * 3 + 1]! - plain.positions[v * 3 + 1]!,
          render.positions[v * 3 + 2]! - plain.positions[v * 3 + 2]!,
        );
        if (d > maxMm) maxMm = d;
        moved.push(d);
      }
      // ONE SIDE ONLY. The displaced region is mirror-symmetric, so a two-sided centroid lands exactly
      // on the midsagittal plane and would aim the camera straight at the anterior chest — the one
      // azimuth band the measurement says carries nothing.
      const c = [0, 0, 0];
      let n = 0;
      for (let v = 0; v < moved.length; v++) {
        if (moved[v]! < maxMm * 0.1 || render.positions[v * 3]! <= 0) continue;
        for (let k = 0; k < 3; k++) c[k] = c[k]! + render.positions[v * 3 + k]!;
        n++;
      }
      hot = n > 0 ? { centroid: c.map((x) => x / n), count: n, maxMm } : { centroid: c, count: 0, maxMm };
    }
    manifest[name] = {
      vertices: render.positions.length / 3,
      triangles: render.indices.length / 3,
      spine3: joints.get("spine-3")!,
      clavicle: joints.get("l-clavicle")!,
      hot,
    };
    console.log(name, JSON.stringify(manifest[name]));
  }
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));

// three and its RoomEnvironment addon are copied in so the page is same-origin and needs no bundler.
const threeDir = resolve(
  new URL("../../node_modules/three", import.meta.url).pathname,
);
for (const [from, to] of [
  ["build/three.module.js", "three.module.js"],
  ["build/three.core.js", "three.core.js"],
  ["examples/jsm/environments/RoomEnvironment.js", "RoomEnvironment.js"],
] as const)
  writeFileSync(join(out, to), readFileSync(join(threeDir, from)));

writeFileSync(join(out, "index.html"), page());

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".bin": "application/octet-stream",
  ".png": "image/png",
};
createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "POST" && url.pathname.startsWith("/save/")) {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const name = url.pathname.slice("/save/".length).replace(/[^a-zA-Z0-9.-]/g, "_");
      writeFileSync(join(out, name), Buffer.concat(chunks));
      console.log("saved", name, Buffer.concat(chunks).length, "bytes");
      res.writeHead(200).end("ok");
    });
    return;
  }
  const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  try {
    const body = readFileSync(join(out, name));
    res.writeHead(200, { "content-type": types[extname(name)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`serving ${out} on http://127.0.0.1:${port}/`));

/**
 * The render page. The renderer, the material and the tone curve are `ui/ui/Viewport.tsx`'s, verbatim,
 * so "does it read" is asked of the shader the user will be looking through rather than of a
 * reimplementation of it.
 *
 * TWO MATERIALS AND TWO LIGHT RIGS, and all four combinations are reported, because a single
 * favourable pick would be choosing the answer:
 *
 *   • `steel` is what a makeHuman body renders as TODAY — the document's `DEFAULT_MATERIAL`, metalness
 *     0.95 / roughness 0.28 — where a few degrees of slope swings a specular lobe hard. `skin` is a
 *     matte dielectric, the honest hard case, where a slope reaches the eye only through `N·L`.
 *   • `stock` is the viewport's own four-light rig. `raking` replaces it with one directional light
 *     grazing along the body's long axis, which is the light a 4–8° corrugation is most visible under.
 *     Stock answers "does it read in the app"; raking answers the different and more diagnostic
 *     question "is the geometry there at all, and is the app's lighting what is hiding it".
 *
 * Each pair also emits a DIFFERENCE image at ×16 gain, because a mean over a silhouette says nothing
 * about whether the change is a rib-shaped band or scattered edge noise.
 */
function page(): string {
  return `<!doctype html>
<meta charset="utf-8">
<title>thorax detail channel — render check</title>
<style>
  body { margin: 0; background: #14161a; color: #e6e8ec; font: 12px ui-monospace, monospace; }
  #shots { padding: 8px; }
  figure { margin: 0 0 12px; }
  pre { padding: 8px; white-space: pre-wrap; }
</style>
<script type="importmap">
{ "imports": { "three": "./three.module.js" } }
</script>
<div id="shots"></div>
<pre id="log">rendering…</pre>
<script type="module">
import * as THREE from "three";
import { RoomEnvironment } from "./RoomEnvironment.js";

const SIZE = 1024;
const BG = [0x14, 0x16, 0x1a];
const log = [];
const manifest = await (await fetch("./manifest.json")).json();

async function buffers(name) {
  const pos = new Float32Array(await (await fetch("./" + name + ".pos.bin")).arrayBuffer());
  const idx = new Uint32Array(await (await fetch("./" + name + ".idx.bin")).arrayBuffer());
  return { pos, idx };
}

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(SIZE, SIZE);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(BG[0] << 16 | BG[1] << 8 | BG[2]);
const pmrem = new THREE.PMREMGenerator(renderer);
const roomEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// Viewport.tsx's rig, verbatim.
const stock = new THREE.Group();
stock.add(new THREE.AmbientLight(0xffffff, 0.35));
stock.add(new THREE.HemisphereLight(0xddeeff, 0x202028, 0.5));
const key = new THREE.DirectionalLight(0xffffff, 0.7);
key.position.set(1, 1, 2);
stock.add(key);
const fill = new THREE.DirectionalLight(0xffffff, 0.3);
fill.position.set(-1, -0.5, 1);
stock.add(fill);

// One light, from almost straight above, so it grazes a wall whose normal is horizontal. Ribs run
// roughly horizontally on the anterolateral wall, so this is light ACROSS the corrugation.
const raking = new THREE.Group();
raking.add(new THREE.AmbientLight(0xffffff, 0.06));
const rake = new THREE.DirectionalLight(0xffffff, 2.2);
rake.position.set(0, 10, 0.6);
raking.add(rake);

// Both rigs keep the IBL: a metal with no environment renders almost black, and a "no difference"
// from an unlit surface would be a measurement of the lighting, not of the geometry.
const RIGS = { stock: { group: stock, env: roomEnv }, raking: { group: raking, env: roomEnv } };

const MATERIALS = {
  // The document's DEFAULT_MATERIAL — what a makeHuman body is shaded as with no material assigned.
  steel: new THREE.MeshStandardMaterial({
    color: new THREE.Color("#9fa6ad"), metalness: 0.95, roughness: 0.28,
    envMapIntensity: 1, side: THREE.DoubleSide,
  }),
  skin: new THREE.MeshStandardMaterial({
    color: new THREE.Color("#c8a68f"), metalness: 0.0, roughness: 0.6,
    envMapIntensity: 1, side: THREE.DoubleSide,
  }),
};

// The viewport is a Z-up document and a MakeHuman body is Y-up, so a Z-up camera would render this
// body on its back. Only the camera's up changes; the lights keep their world positions.
const camera = new THREE.PerspectiveCamera(45, 1, 1, 100000);
camera.up.set(0, 1, 0);

const cache = new Map();
async function geometryFor(name) {
  if (cache.has(name)) return cache.get(name);
  const { pos, idx } = await buffers(name);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  // The viewport recomputes normals on the live geometry after writing positions, so this does too.
  // The shading has to come from the displaced surface's own normals — that IS the question.
  geo.computeVertexNormals();
  cache.set(name, geo);
  return geo;
}

async function shoot(name, view, materialId, rigId, file) {
  const rig = RIGS[rigId];
  scene.environment = rig.env;
  scene.add(rig.group);
  const mesh = new THREE.Mesh(await geometryFor(name), MATERIALS[materialId]);
  scene.add(mesh);
  camera.position.set(view.eye[0], view.eye[1], view.eye[2]);
  camera.lookAt(view.target[0], view.target[1], view.target[2]);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  const gl = renderer.getContext();
  const px = new Uint8Array(SIZE * SIZE * 4);
  gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const png = await new Promise((r) => renderer.domElement.toBlob(r, "image/png"));
  await fetch("/save/" + file, { method: "POST", body: png });
  scene.remove(mesh);
  scene.remove(rig.group);
  return px;
}

/** 8-bit Rec.709 luma — the quantity an eye reads off a surface. */
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const BGL = luma(BG[0], BG[1], BG[2]);

/**
 * The comparison, over INTERIOR body pixels.
 *
 * Two exclusions, both of which would otherwise be reported as the effect. Background pixels are
 * identical by construction and only dilute a mean. And a pixel on the SILHOUETTE changes by tens of
 * levels for a sub-millimetre outline shift — that is coverage, not shading — so any pixel with a
 * background neighbour in either frame is dropped. What is left is the surface, where the only thing
 * that can have changed is how it is lit.
 */
function compare(a, b) {
  const isBg = (px, i) => Math.abs(luma(px[i], px[i + 1], px[i + 2]) - BGL) < 0.75;
  const deltas = [];
  const diff = new Uint8ClampedArray(SIZE * SIZE * 4);
  let sum = 0, max = 0;
  for (let y = 1; y < SIZE - 1; y++)
    for (let x = 1; x < SIZE - 1; x++) {
      const i = (y * SIZE + x) * 4;
      let edge = false;
      for (let dy = -1; dy <= 1 && !edge; dy++)
        for (let dx = -1; dx <= 1 && !edge; dx++) {
          const j = i + (dy * SIZE + dx) * 4;
          if (isBg(a, j) || isBg(b, j)) edge = true;
        }
      if (edge) continue;
      const d = Math.abs(luma(a[i], a[i + 1], a[i + 2]) - luma(b[i], b[i + 1], b[i + 2]));
      deltas.push(d);
      sum += d;
      if (d > max) max = d;
      diff[i] = diff[i + 1] = diff[i + 2] = d * 16;
      diff[i + 3] = 255;
    }
  for (let i = 3; i < diff.length; i += 4) if (!diff[i]) diff[i] = 255;
  deltas.sort((p, q) => p - q);
  const pct = (f) => +(deltas[Math.floor(deltas.length * f)] ?? 0).toFixed(2);
  const over = (t) => +((100 * deltas.filter((d) => d >= t).length) / deltas.length).toFixed(2);
  return {
    stats: {
      interiorPixels: deltas.length,
      meanDeltaL: +(sum / deltas.length).toFixed(3),
      p99DeltaL: pct(0.99),
      p999DeltaL: pct(0.999),
      maxDeltaL: +max.toFixed(1),
      pctOver1: over(1),
      pctOver2: over(2),
    },
    diff,
  };
}

/** readPixels is bottom-up; flip so a saved buffer lines up with the saved renders. */
function flip(px) {
  const out = new Uint8ClampedArray(px.length);
  for (let y = 0; y < SIZE; y++)
    out.set(px.subarray((SIZE - 1 - y) * SIZE * 4, (SIZE - y) * SIZE * 4), y * SIZE * 4);
  return out;
}

async function savePixels(px, w, h, file) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d").putImageData(new ImageData(px, w, h), 0, 0);
  const png = await new Promise((r) => c.toBlob(r, "image/png"));
  await fetch("/save/" + file, { method: "POST", body: png });
}

/**
 * A 1:1 crop centred on where the difference actually is.
 *
 * NOT magnified: the question is whether a viewer sees a rib, and a 4x upscale would answer a
 * different question. The centre is the difference field's own energy centroid, so the crop cannot be
 * placed to flatter or to hide.
 */
const CROP = 420;
function cropCentre(diff) {
  let sx = 0, sy = 0, w = 0;
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const d = diff[(y * SIZE + x) * 4];
      sx += x * d;
      sy += y * d;
      w += d;
    }
  if (!(w > 0)) return [SIZE / 2, SIZE / 2];
  const clamp = (v) => Math.max(CROP / 2, Math.min(SIZE - CROP / 2, v / w));
  return [clamp(sx), clamp(sy)];
}

function crop(px, cx, cy) {
  const out = new Uint8ClampedArray(CROP * CROP * 4);
  const x0 = Math.round(cx - CROP / 2);
  const y0 = Math.round(cy - CROP / 2);
  for (let y = 0; y < CROP; y++)
    out.set(px.subarray(((y0 + y) * SIZE + x0) * 4, ((y0 + y) * SIZE + x0 + CROP) * 4), y * CROP * 4);
  return out;
}

const views = [];
for (const subject of ["lean", "heavy"]) {
  const m = manifest[subject + "-on"];
  const c = m.hot.centroid;
  // AIMED BY THE DATA. The measured azimuth profile is zero on the anterior chest, so a front view is
  // a view of the region the anatomy says carries nothing. The camera looks straight down the outward
  // radial of the displaced region's own centroid, on one side.
  const dx = c[0], dz = c[2] - m.spine3[2];
  const r = Math.hypot(dx, dz) || 1;
  for (const [id, dist] of [["torso", 800], ["closeup", 320]])
    views.push({
      id: id + "-" + subject,
      subject,
      eye: [c[0] + (dx / r) * dist, c[1] + dist * 0.10, c[2] + (dz / r) * dist],
      target: [c[0], c[1], c[2]],
    });
}

const shots = document.getElementById("shots");
for (const view of views)
  for (const materialId of ["steel", "skin"])
    for (const rigId of ["stock", "raking"])
      for (const variant of ["on", "on3", "on7"]) {
      const tag = view.id + "-" + materialId + "-" + rigId + "-" + variant;
      const off = await shoot(view.subject + "-off", view, materialId, rigId, tag + "-off.png");
      const on = await shoot(view.subject + "-" + variant, view, materialId, rigId, tag + "-on.png");
      const { stats, diff } = compare(off, on);
      const flatDiff = flip(diff);
      await savePixels(flatDiff, SIZE, SIZE, tag + "-diff.png");
      const [cx, cy] = cropCentre(flatDiff);
      await savePixels(crop(flip(off), cx, cy), CROP, CROP, tag + "-crop-off.png");
      await savePixels(crop(flip(on), cx, cy), CROP, CROP, tag + "-crop-on.png");
      await savePixels(crop(flatDiff, cx, cy), CROP, CROP, tag + "-crop-diff.png");
      log.push(tag + "  " + JSON.stringify(stats));
      const fig = document.createElement("figure");
      fig.innerHTML =
        "<figcaption>" + tag + " — " + JSON.stringify(stats) + "</figcaption>" +
        '<img width="330" src="/' + tag + '-off.png"><img width="330" src="/' + tag + '-on.png">' +
        '<img width="330" src="/' + tag + '-diff.png">';
      shots.appendChild(fig);
      document.getElementById("log").textContent = log.join("\\n");
    }
window.__result = log;
document.title = "done";
</script>
`;
}
