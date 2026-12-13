// slicer-eval — STL → FDM G-code (or a resin printer's layer archive), headless: the `slicer` kernel (docs/local-platform.md § kernels). The same image is
// a member of the editor-eval Lambda fleet (arm64, behind the AWS Lambda Web Adapter: the fleet's build, ECR push,
// self-provisioning, SigV4 invoke and smoke-invoke gate) and the local host's slicer place
// (packages/runtime/local-host/slicer.mjs: `commandagi slicer install` builds it; or `node main.mjs` with prusa-slicer).
//
// It shells out to an UNMODIFIED PrusaSlicer from Debian (AGPL §13: see README for the source offer).
// Running it network-served is what keeps the AGPL obligation off the client bundle.
//
// The printer is a device definition's `process.print` (`printer`: its name, build_mm, nozzle_mm, slicer_bundles),
// else DEFAULT_PRINTER (the Ender-3 V3 SE's definition; ./profiles.mjs). The bundle used is the printer's bundle for
// the profile's filament, and it must be that printer's machine (nozzle, build volume), or the slice is refused.
//
//   POST /v1/slice { inputs: { stl: { id, bytes } }, params: { profile?, overrides?, printer? } }
//     → { outputs: { gcode: { id, bytes } }, result: { lines, profile, printer, bundle, machineProfile, unvalidated,
//         warnings: [{ code, text }], filamentG, supportG, timeS, ms }, ran: { kernel: "slicer", build } }
//     A resin printer (printer.technology "sla"): → { outputs: { sl1: { id, bytes } }, result: { technology: "sla",
//         profile, printer, bundle, machineProfile, unvalidated, layers, layerHeightMm, resinMl, timeS, timeModel, ms } }:
//         PrusaSlicer's SL1 layer archive and what its config.ini says (the time by PrusaSlicer's tilt model: an estimate)
//   GET  /v1/health → { kernel: "slicer", build, engines }
//   POST /slice { stlGzipBase64, profile?, overrides?, printer? }   (the fleet's wire: the api worker's slicer-eval.ts)
//     → { gcodeGzipBase64, lines, profile, printer, bundle, ms, unvalidated, machineProfile, warnings, filamentG,
//         supportG, timeS }
//   POST /slice?format=gcode                → raw text/plain (small results / direct inspection)
//   GET  /healthz                           → "ok" | "no-config"
//   The warnings are the slicer's print stability issues as codes (./warnings.mjs): a dry run's DFM findings.
//
// Gzip both directions on /slice to reduce payload bytes; the compression ratio depends on the part. Lambda limits
// each buffered synchronous request and response to 6 MB, including the serialized outer event/response envelope and
// base64 overhead. The HTTP/decompressed memory limits below are separate bounds, not a measured maximum mesh or
// toolpath size; Lambda can reject an envelope before this handler runs.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileArgs, profileOf, printerOf, bundleFor, defaultProfileFor, DEFAULT_PROFILE, DEFAULT_PRINTER } from "./profiles.mjs";
import { slicerWarnings, gcodeSummary } from "./warnings.mjs";

const PORT = Number(process.env.PORT || process.env.SLICER_PORT || 8092);
const MAX_BODY = 8 * 1024 * 1024; // HTTP request memory limit, not the 6 MB outer Lambda envelope limit
// The kernel contract carries the STL as base64, not gzip: its limit is the mesh's (MAX_STL) and a third.
const MAX_KERNEL_BODY = 90 * 1024 * 1024;
const MAX_STL = 64 * 1024 * 1024; // decompressed cap — a huge mesh, but bounded
const SLICER_BIN = process.env.SLICER_BIN || "prusa-slicer";
// The folder of the config bundles (config/generate.py: the Ender-3 V3 SE with PLA and with PETG). REQUIRED — a slicer
// cannot slice without printer/print/filament settings. Absent → we report unconfigured rather than guessing at machine
// parameters, because a plausible-looking G-code built on invented settings is the dangerous outcome.
const SLICER_CONFIG_DIR =
  process.env.SLICER_CONFIG_DIR || new URL("./config/", import.meta.url).pathname;
const TIMEOUT_MS = Number(process.env.SLICER_TIMEOUT_MS || 120_000);
// The slicer's own bearer, and only its own: one service, one secret, so a leaked value names what it unlocks.
const TOKEN = process.env.SLICER_TOKEN || "";

// Check the FILES exist, not just the env var, so /healthz + /slice report readiness honestly.
const hasConfig = () => DEFAULT_PRINTER.slicer_bundles.every((b) => existsSync(join(SLICER_CONFIG_DIR, b)));
/** A bundle's text by its file name in the config folder, or null. The name is a plain file name (./profiles.mjs). */
const readBundle = (file) => readFile(join(SLICER_CONFIG_DIR, file), "utf8").catch(() => null);
// What a successful slice keeps of stderr: the warnings are there, and nowhere else.
const MAX_STDERR = 64 * 1024;

/**
 * This build: a hash of the service's source, its config bundles and the engine's version. The same build gives the
 * same G-code for the same request.
 */
function buildId() {
  const h = createHash("sha256");
  const here = new URL("./", import.meta.url).pathname;
  for (const f of ["main.mjs", "profiles.mjs", "warnings.mjs"]) h.update(f).update(readFileSync(join(here, f)));
  const bundles = existsSync(SLICER_CONFIG_DIR) ? readdirSync(SLICER_CONFIG_DIR).filter((f) => f.endsWith(".ini")).sort() : [];
  for (const f of bundles) h.update(f).update(readFileSync(join(SLICER_CONFIG_DIR, f)));
  const said = spawnSync(SLICER_BIN, ["--help"], { encoding: "utf8", timeout: 20000 });
  const version = /PrusaSlicer-([\w.+-]+)/.exec(`${said.stdout ?? ""}${said.stderr ?? ""}`)?.[1] ?? null;
  h.update(String(version));
  return { build: `sha256:${h.digest("hex").slice(0, 16)}`, engines: { prusaSlicer: version } };
}
const BUILD = buildId();

function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** One file of a ZIP archive (stored or deflated) by its name, from the central directory, or null. */
export function zipEntry(zip, name) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLen = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32), local = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), data = zip.subarray(start, start + size);
      return method === 0 ? data : method === 8 ? inflateRawSync(data) : null;
    }
    at += 46 + nameLen + extra + comment;
  }
  return null;
}

/**
 * What a resin slice says of itself: the SL1 archive's config.ini (PrusaSlicer writes the layer counts, the resin in ml
 * and its estimate of the time there).
 */
export function sl1Summary(archive) {
  const ini = zipEntry(archive, "config.ini")?.toString("utf8");
  if (!ini) throw new Error("the slicer wrote no SL1 archive with a config.ini");
  const get = (k) => Number(new RegExp(`^${k}\\s*=\\s*([\\d.]+)`, "m").exec(ini)?.[1]);
  return { layers: get("numFast") + get("numSlow"), layerHeightMm: get("layerHeight"), resinMl: Math.round(get("usedMaterial") * 100) / 100, timeS: Math.round(get("printTime")) };
}

/**
 * PrusaSlicer exits 0 and writes nothing for some refusals ("All objects are outside of the print volume."): no file
 * is the failure, and what it said is the reason.
 */
async function readOutput(outPath, said) {
  try {
    return await readFile(outPath);
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
    const reason = String(said ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\d+ => /.test(l)).slice(-5).join(" ");
    throw Object.assign(new Error(`the slicer wrote no ${outPath.split(".").pop()} file${reason ? `: ${reason}` : ""}`), { status: 422 });
  }
}

/** Run PrusaSlicer to the end, with both streams read (an unread pipe can deadlock a large slice) → what it said. */
function runSlicer(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(SLICER_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
    const kill = setTimeout(() => p.kill("SIGKILL"), TIMEOUT_MS);
    let err = "";
    const keep = (d) => (err = (err + d.toString()).slice(-MAX_STDERR));
    p.stdout.on("data", keep);
    p.stderr.on("data", keep);
    p.on("error", (e) => {
      clearTimeout(kill);
      reject(e);
    });
    p.on("close", (c) => {
      clearTimeout(kill);
      c === 0 ? resolve(err) : reject(new Error(`slicer exit ${c}: ${err.trim().slice(-4000)}`));
    });
  });
}

/**
 * Slice one STL buffer for `printer` with a profile's CLI overrides layered on its bundle → { gcode, warnings, summary,
 * printer, bundle, machineProfile }. The G-code's first lines say for which printer, bundle and bed it was made.
 */
async function slice(stl, profile, overrides, asked) {
  const printer = printerOf(asked);
  profileOf(profile);
  const args = profileArgs(profile, overrides, printer);
  const bundle = await bundleFor(printer, profile, readBundle);
  const dir = await mkdtemp(join(tmpdir(), "slice-"));
  try {
    const inPath = join(dir, "part.stl");
    await writeFile(inPath, stl);
    if (printer.technology === "sla") {
      const outPath = join(dir, "part.sl1");
      const saidSla = await runSlicer(["--load", join(SLICER_CONFIG_DIR, bundle.file), ...args, "--export-sla", "-o", outPath, inPath]);
      const archive = await readOutput(outPath, saidSla);
      return {
        archive,
        summary: { technology: "sla", ...sl1Summary(archive), timeModel: "PrusaSlicer's SL1 tilt model, not this printer's lift: an estimate" },
        printer: printer.name,
        bundle: bundle.file,
        machineProfile: bundle.machine.printerSettingsId,
      };
    }
    const outPath = join(dir, "part.gcode");
    const said = await runSlicer(["--load", join(SLICER_CONFIG_DIR, bundle.file), ...args, "--export-gcode", "-o", outPath, inPath]);
    const sliced = (await readOutput(outPath, said)).toString("utf8");
    const header =
      `; CommandAGI: sliced for the ${printer.name} (bundle ${bundle.file}: ${bundle.machine.printerSettingsId}, ` +
      `bed ${printer.build_mm.join(" x ")} mm, nozzle ${printer.nozzle_mm} mm, profile ${profile}).\n` +
      "; CommandAGI: physical-machine validation NOT PERFORMED. Verify setup before printing.\n";
    return {
      gcode: header + sliced,
      warnings: slicerWarnings(said),
      summary: gcodeSummary(sliced),
      printer: printer.name,
      bundle: bundle.file,
      machineProfile: bundle.machine.printerSettingsId,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A refusal as its status and body: 503 no_config (the printer has no bundle here), 413, else 400 (the request). */
const refusal = (e) => [e?.status === 503 ? 503 : e?.status === 413 ? 413 : e?.status === 422 ? 422 : 400, e?.code === "no_config" ? { error: "no_config", detail: e.message } : { error: String(e?.message || e) }];
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const server = createServer(async (req, res) => {
  const url = req.url || "/";
  const json = (status, obj) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };

  if (req.method === "GET" && (url === "/healthz" || url === "/")) {
    // Always 200 so the adapter's readiness probe passes and the container is reachable enough to
    // EXPLAIN itself; the body carries the real state. A boot failure would be a crash, not this.
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(hasConfig() ? "ok" : "no-config");
    return;
  }
  if (TOKEN && (url.startsWith("/v1/") || url.startsWith("/slice")) && req.headers.authorization !== `Bearer ${TOKEN}`)
    return json(401, { error: "unauthorized" });

  if (req.method === "GET" && url === "/v1/health") return json(200, { kernel: "slicer", ...BUILD });

  if (req.method === "POST" && url.startsWith("/v1/")) {
    const ran = { kernel: "slicer", build: BUILD.build };
    if (url !== "/v1/slice") return json(404, { error: `no op ${url.slice(4)}`, ran });
    const t0 = Date.now();
    try {
      const { inputs, params = {} } = JSON.parse((await readBody(req, MAX_KERNEL_BODY)) || "{}");
      const stlIn = inputs?.stl;
      if (!stlIn || typeof stlIn.id !== "string") return json(400, { error: "inputs.stl is the mesh (an STL) by its content id", ran });
      if (typeof stlIn.bytes !== "string") return json(422, { error: "needs_bytes", need: ["stl"], ran });
      const stl = Buffer.from(stlIn.bytes, "base64");
      if (sha256(stl) !== stlIn.id) return json(400, { error: "inputs.stl: the bytes are not the file their id names", ran });
      if (stl.length > MAX_STL) return json(413, { error: "stl_too_large", bytes: stl.length, max: MAX_STL, ran });
      const profile = params.profile || defaultProfileFor(params.printer);
      const out = await slice(stl, profile, params.overrides || {}, params.printer);
      if (out.archive)
        return json(200, {
          outputs: { sl1: { id: sha256(out.archive), bytes: out.archive.toString("base64") } },
          result: { profile, printer: out.printer, bundle: out.bundle, machineProfile: out.machineProfile, unvalidated: true, ...out.summary, ms: Date.now() - t0 },
          ran,
        });
      const bytes = Buffer.from(out.gcode, "utf8");
      return json(200, {
        outputs: { gcode: { id: sha256(bytes), bytes: bytes.toString("base64") } },
        result: { lines: out.gcode.split("\n").length, profile, printer: out.printer, bundle: out.bundle, machineProfile: out.machineProfile, unvalidated: true, warnings: out.warnings, ...out.summary, ms: Date.now() - t0 },
        ran,
      });
    } catch (e) {
      const [status, body] = refusal(e);
      return json(status, { ...body, ran });
    }
  }

  if (req.method === "POST" && url.startsWith("/slice")) {
    if (!hasConfig()) {
      return json(503, {
        error: "no_config",
        detail:
          "no PrusaSlicer config bundle is installed (SLICER_CONFIG_DIR) — see README.md",
      });
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const { stlGzipBase64, profile, overrides, printer } = JSON.parse(raw || "{}");
      if (printer?.technology === "sla") return json(400, { error: "this route carries G-code: slice a resin printer with POST /v1/slice" });
      if (typeof stlGzipBase64 !== "string" || !stlGzipBase64)
        return json(400, { error: "missing stlGzipBase64" });
      let stl;
      try {
        stl = gunzipSync(Buffer.from(stlGzipBase64, "base64"), { maxOutputLength: MAX_STL });
      } catch (error) {
        if (error.code === "ERR_BUFFER_TOO_LARGE")
          return json(413, { error: "stl_too_large", max: MAX_STL });
        return json(400, { error: "stlGzipBase64 is not valid gzip" });
      }
      if (stl.length > MAX_STL)
        return json(413, { error: "stl_too_large", bytes: stl.length, max: MAX_STL });

      const result = await slice(stl, profile || DEFAULT_PROFILE, overrides || {}, printer);
      const gcode = result.gcode;
      const lines = gcode.split("\n").length;
      if (url.includes("format=gcode")) {
        res.writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "x-slicer-lines": String(lines),
          "x-slicer-warnings": result.warnings.map((w) => w.code).join(","),
        });
        res.end(gcode);
        return;
      }
      const gz = gzipSync(Buffer.from(gcode, "utf8")).toString("base64");
      // The response ceiling is the invoke limit, not ours — say so precisely instead of returning a
      // truncated toolpath, which is the failure that would reach a machine.
      if (gz.length > 5.5 * 1024 * 1024) {
        return json(413, {
          error: "gcode_too_large",
          detail: "sliced output exceeds the hosted engine's response limit",
          lines,
        });
      }
      return json(200, {
        gcodeGzipBase64: gz,
        lines,
        profile: profile || DEFAULT_PROFILE,
        printer: result.printer,
        bundle: result.bundle,
        ms: Date.now() - t0,
        unvalidated: true,
        machineProfile: result.machineProfile,
        warnings: result.warnings,
        ...result.summary,
      });
    } catch (e) {
      const [status, body] = refusal(e);
      return json(status, body);
    }
  }

  json(404, { error: "not found" });
});

// The local host that starts this service holds its standard input (EXIT_WITH_STDIN=1): its end is the host's end, so
// the service never outlives the host that started it (packages/runtime/local-host/kernel-service.mjs).
if (process.env.EXIT_WITH_STDIN === "1") {
  process.stdin.on("data", () => {});
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
}

server.listen(PORT, () =>
  console.log(`slicer-eval listening on :${server.address().port} (${hasConfig() ? "configured" : "NO CONFIG"}, build ${BUILD.build})`, `COMMANDAGI_KERNEL_PORT=${server.address().port}`),
);
