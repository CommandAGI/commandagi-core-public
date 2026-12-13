// Real-engine consumer check. Runs in the built image, never opens a host port or drives hardware.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const configDir = await mkdtemp(join(tmpdir(), "slicer-selfcheck-config-"));
const configs = new Map(
  await Promise.all(
    ["ender3-v3-se-pla.ini", "ender3-v3-se-petg.ini", "saturn-4-ultra-standard-resin.ini"].map(async (name) => [
      name,
      await readFile(new URL(`./config/${name}`, import.meta.url), "utf8"),
    ]),
  ),
);
for (const [name, bytes] of configs) await writeFile(join(configDir, name), bytes);
const port = 18092;
const server = spawn(process.execPath, ["main.mjs"], {
  env: {
    ...process.env,
    PORT: String(port),
    SLICER_TOKEN: "selfcheck-only",
    SLICER_CONFIG_DIR: configDir,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
server.stdout.on("data", (d) => (output += d));
server.stderr.on("data", (d) => (output += d));
const base = `http://127.0.0.1:${port}`;
const vertices = [
  [0, 0, 0],
  [10, 0, 0],
  [10, 10, 0],
  [0, 10, 0],
  [0, 0, 10],
  [10, 0, 10],
  [10, 10, 10],
  [0, 10, 10],
];
const faces = [
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
];
const stl =
  "solid cube\n" +
  faces
    .map(
      (f) =>
        "facet normal 0 0 0\nouter loop\n" +
        f.map((i) => "vertex " + vertices[i].join(" ")).join("\n") +
        "\nendloop\nendfacet",
    )
    .join("\n") +
  "\nendsolid cube\n";
const payload = { stlGzipBase64: gzipSync(stl).toString("base64") };
const post = (body, token = "selfcheck-only") =>
  fetch(base + "/slice", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + "/healthz");
      assert.equal(await r.text(), "ok");
      ready = true;
      break;
    } catch {
      await delay(100);
    }
  }
  assert.ok(ready, output);
  assert.equal((await post(payload, "wrong")).status, 401);
  // The temperatures are Creality's (OrcaSlicer v2.3.1 presets for the Ender-3 V3 SE), from the bundle.
  for (const [profile, temp, material] of [
    ["fdm_pla_0.20_draft", 220, "PLA"],
    ["fdm_pla_0.12_fine", 220, "PLA"],
    ["fdm_petg_0.20", 250, "PETG"],
  ]) {
    const r = await post({ ...payload, profile });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    const gcode = gunzipSync(Buffer.from(body.gcodeGzipBase64, "base64")).toString();
    assert.equal(body.unvalidated, true);
    assert.equal(body.machineProfile, "Creality Ender-3 V3 SE 0.4 nozzle");
    assert.deepEqual(body.warnings, [], "a 10 mm cube prints with no stability issue");
    assert.ok(body.filamentG > 0 && body.timeS > 0, JSON.stringify(body));
    assert.match(gcode, /G1[^\n]*[XY][^\n]*E/); // Actual extrusion moves, not a generated header.
    assert.match(gcode, /;LAYER_CHANGE/);
    assert.match(gcode, new RegExp(`M10[49] S${temp}(?:\\s|$)`));
    assert.match(gcode, new RegExp(`filament_type = ${material}`));
    // Made for the Ender-3 V3 SE, the definition's printer: the first line says so, and the slicer's own config agrees.
    assert.match(gcode, /^; CommandAGI: sliced for the Creality Ender-3 V3 SE \(bundle ender3-v3-se-(pla|petg)\.ini: Creality Ender-3 V3 SE 0\.4 nozzle, bed 220 x 220 x 250 mm/);
    assert.match(gcode, /^; bed_shape = 0x0,220x0,220x220,0x220$/m);
    assert.equal(body.printer, "Creality Ender-3 V3 SE");
    assert.ok(body.lines > 100);
    console.log(`${profile}: ${body.lines} lines, real extrusion, ${temp} C, hardware unvalidated`);
  }
  // A post with a flat 30 mm ledge (docs/research/sources/2026-10-15/dfm-spike/parts.py): the slicer names its
  // stability issues as codes, and with supports on the support filament is counted.
  const box = ([x0, y0, z0, x1, y1, z1]) => {
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    return faces.map((f) => "facet normal 0 0 0\nouter loop\n" + f.map((i) => "vertex " + v[i].join(" ")).join("\n") + "\nendloop\nendfacet").join("\n");
  };
  const ledge = "solid ledge\n" + [[0, 0, 0, 10, 10, 30], [10, 0, 27, 40, 10, 30]].map(box).join("\n") + "\nendsolid ledge\n";
  for (const supports of [false, true]) {
    const r = await post({ stlGzipBase64: gzipSync(ledge).toString("base64"), overrides: { supports } });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    if (!supports) assert.ok(body.warnings.length > 0 && body.warnings.every((w) => /^[a-z-]+$/.test(w.code)), JSON.stringify(body.warnings));
    else assert.ok(body.supportG > 0, `supports on: ${body.supportG} g of support`);
    console.log(`ledge, supports ${supports ? "on" : "off"}: ${body.warnings.map((w) => w.code).join(", ") || "no warnings"}; ${body.filamentG} g, support ${body.supportG} g, ${body.timeS} s`);
  }
  for (const bad of [
    { profile: "unknown" },
    { overrides: { nozzleDiameterMm: 0.6 } },
    { overrides: { layerHeightMm: 0.8 } },
    { stlGzipBase64: gzipSync("not an STL").toString("base64") },
  ]) {
    const r = await post({ ...payload, ...bad });
    assert.equal(r.status, 400, JSON.stringify(await r.json()));
  }
  const huge = gzipSync(Buffer.alloc(65 * 1024 * 1024)).toString("base64");
  assert.equal((await post({ stlGzipBase64: huge })).status, 413);

  // The kernel contract: the STL by its content id, the printer a definition's process.print.
  const ender = { name: "Creality Ender-3 V3 SE", build_mm: [220, 220, 250], nozzle_mm: 0.4, slicer_bundles: ["ender3-v3-se-pla.ini", "ender3-v3-se-petg.ini"] };
  const kernel = (path, body, token = "selfcheck-only") =>
    fetch(base + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const stlIn = { id: createHash("sha256").update(stl).digest("hex"), bytes: Buffer.from(stl).toString("base64") };
  const health = await (await kernel("/v1/health")).json();
  assert.equal(health.kernel, "slicer");
  assert.match(health.build, /^sha256:[0-9a-f]{16}$/);
  assert.equal((await kernel("/v1/health", null, "wrong")).status, 401);
  let r = await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { profile: "fdm_petg_0.20", printer: ender } });
  let body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual([body.result.printer, body.result.bundle, body.result.machineProfile, body.ran.kernel], [ender.name, "ender3-v3-se-petg.ini", "Creality Ender-3 V3 SE 0.4 nozzle", "slicer"]);
  const gcode = Buffer.from(body.outputs.gcode.bytes, "base64");
  assert.equal(createHash("sha256").update(gcode).digest("hex"), body.outputs.gcode.id);
  assert.ok(body.result.filamentG > 0 && body.result.timeS > 0);
  assert.equal((await kernel("/v1/slice", { inputs: { stl: { id: stlIn.id } }, params: {} })).status, 422, "an id with no bytes asks for them");
  assert.equal((await kernel("/v1/slice", { inputs: { stl: { ...stlIn, id: "0".repeat(64) } }, params: {} })).status, 400, "bytes that are not their id");
  assert.equal((await kernel("/v1/observe", { inputs: {}, params: {} })).status, 404, "an op the kernel has not falls to the next place");
  // A definition whose bed is not the bundle's is refused by name: a slice is never made for another machine.
  r = await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { printer: { ...ender, build_mm: [250, 210, 210] } } });
  body = await r.json();
  assert.equal(r.status, 503, JSON.stringify(body));
  assert.match(body.detail, /is not the Creality Ender-3 V3 SE's/);
  assert.equal((await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { printer: { ...ender, slicer_bundles: ["../etc/passwd"] } } })).status, 400, "a bundle is a file of the config folder");

  // A resin printer: PrusaSlicer's SLA slice, an SL1 layer archive and what it says (layers, resin, an estimate of time).
  const saturn = { name: "ELEGOO Saturn 4 Ultra MSLA resin printer", technology: "sla", build_mm: [218.88, 122.88, 220], slicer_bundles: ["saturn-4-ultra-standard-resin.ini"] };
  r = await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { printer: saturn } });
  body = await r.json();
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.deepEqual([body.result.technology, body.result.profile, body.result.bundle, body.result.layerHeightMm, body.result.unvalidated], ["sla", "sla_resin_0.05", "saturn-4-ultra-standard-resin.ini", 0.05, true]);
  assert.ok(body.result.layers >= 200 && body.result.resinMl >= 1 && body.result.timeS > 0, JSON.stringify(body.result));
  const sl1 = Buffer.from(body.outputs.sl1.bytes, "base64");
  assert.equal(createHash("sha256").update(sl1).digest("hex"), body.outputs.sl1.id);
  assert.equal(sl1.readUInt32LE(0), 0x04034b50, "a ZIP archive");
  console.log(`resin: ${body.result.layers} layers, ${body.result.resinMl} ml, ${body.result.timeS} s (${body.result.timeModel})`);
  assert.equal((await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { printer: saturn, profile: "fdm_pla_0.20_draft" } })).status, 400, "an FDM profile on a resin printer");
  assert.equal((await kernel("/v1/slice", { inputs: { stl: stlIn }, params: { printer: saturn, overrides: { infillPct: 20 } } })).status, 400, "an FDM setting on a resin printer");
  assert.equal((await post({ ...payload, printer: saturn })).status, 400, "the fleet's wire carries G-code");

  await rm(join(configDir, "ender3-v3-se-petg.ini"));
  let refused = await post({ ...payload, profile: "fdm_petg_0.20" });
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).error, "no_config");
  // A bundle of another machine (a Prusa MK3S bed) under the Ender's name: refused, never sliced.
  await writeFile(join(configDir, "ender3-v3-se-petg.ini"), configs.get("ender3-v3-se-petg.ini").replace("bed_shape = 0x0,220x0,220x220,0x220", "bed_shape = 0x0,250x0,250x210,0x210"));
  refused = await post({ ...payload, profile: "fdm_petg_0.20" });
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).error, "no_config");
  console.log("slicer selfcheck: 5 real-engine slices + 17 refusal controls passed");
} finally {
  server.kill("SIGTERM");
  await new Promise((resolve) => server.once("close", resolve));
  await rm(configDir, { recursive: true, force: true });
}
