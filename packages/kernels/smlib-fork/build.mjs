#!/usr/bin/env node
// Build CommandAGI's SMLib fork from source: usd-brep at the commit in upstream.json, smlibpy's build recipe and
// bindings at theirs, then our patches (patches/*.patch). smlibpy pins usd-brep 1.0.0 and carries three kernel files
// fixed against it; usd-brep 1.0.1 has those fixes, so the build moves its submodule and leaves those copies out.
//
//   node packages/kernels/smlib-fork/build.mjs wasm [--upstream] [--twice] [--asan]   smlibwasm.{mjs,wasm} → build/<variant>[-asan]/
//   node packages/kernels/smlib-fork/build.mjs native [--upstream] [--asan]  libsmlib.a + libsm_api.a + probe → build/native-<variant>[-asan]/
//   node packages/kernels/smlib-fork/build.mjs stage                        a clean stage-fork-a with our patches, to edit
//   node packages/kernels/smlib-fork/build.mjs patches                      rewrite patches/ from the edited stage-fork tree
//
// --upstream builds the same recipe without our patches: usd-brep as NVIDIA released it.
// --twice builds twice, in two stage folders with different paths, and compares the hashes (reproducibility).
// Clones, emsdk and build trees live in $SMLIB_FORK_CACHE (default ~/.cache/commandagi/smlib-fork), never in the
// repository. Builds run under nice 19 with $SMLIB_FORK_JOBS (default 8) jobs: the machine is shared.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync, constants as zc } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const UP = JSON.parse(readFileSync(join(HERE, "upstream.json"), "utf8"));
const CACHE = process.env.SMLIB_FORK_CACHE || join(homedir(), ".cache/commandagi/smlib-fork");
const JOBS = process.env.SMLIB_FORK_JOBS || "8";
const CLONE = join(CACHE, "smlibpy");
const EMSDK = join(CACHE, "emsdk");
const PATCHES = join(HERE, "patches");
const OUT = join(HERE, "build");
// A fixed path for every build's sources inside the binary (assert messages carry __FILE__).
const PREFIX_MAP = "/smlib-fork";

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}`);
  return r;
}
const git = (...args) => run("git", args, { stdio: ["ignore", "inherit", "inherit"] });

function ensureSources() {
  mkdirSync(CACHE, { recursive: true });
  if (!existsSync(CLONE)) git("clone", "--quiet", UP.smlibpy.url, CLONE);
  git("-C", CLONE, "checkout", "--quiet", UP.smlibpy.commit);
  const brep = join(CLONE, UP["usd-brep"].path);
  if (!existsSync(join(brep, ".git"))) git("-C", CLONE, "submodule", "update", "--init", "--quiet");
  if (spawnSync("git", ["-C", brep, "cat-file", "-e", `${UP["usd-brep"].commit}^{commit}`]).status !== 0)
    git("-C", brep, "fetch", "--quiet", UP["usd-brep"].url, UP["usd-brep"].commit);
  git("-C", brep, "checkout", "--quiet", "--force", UP["usd-brep"].commit);
  // The stage copies this tree and CMake globs it: a file another release left behind would be compiled.
  git("-C", brep, "clean", "-ffdqx");
  const sub = spawnSync("git", ["-C", brep, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (sub.stdout.trim() !== UP["usd-brep"].commit) throw new Error(`usd-brep is at ${sub.stdout.trim()}, not ${UP["usd-brep"].commit}`);
}

function ensureEmsdk() {
  if (!existsSync(EMSDK)) git("clone", "--quiet", "--depth", "1", UP.emsdk.url, EMSDK);
  run(join(EMSDK, "emsdk"), ["install", UP.emsdk.version], { stdio: ["ignore", "ignore", "inherit"] });
  run(join(EMSDK, "emsdk"), ["activate", UP.emsdk.version], { stdio: ["ignore", "ignore", "inherit"] });
}

/** A clean copy of smlibpy + usd-brep at `dest`, our patches applied unless `upstream`. */
function stage(dest, upstream) {
  rmSync(dest, { recursive: true, force: true });
  cpSync(CLONE, dest, { recursive: true, filter: (src) => !src.split("/").includes(".git") });
  // smlibpy's CMake compiles these in place of usd-brep's files: they are 1.0.0's, with fixes 1.0.1 already has.
  for (const dir of ["SMLib", "SM_API"]) rmSync(join(dest, "third_party/patches", dir), { recursive: true, force: true });
  if (upstream) return;
  for (const p of patchFiles()) run("patch", ["-s", "--no-backup-if-mismatch", "-p1", "-d", join(dest, UP["usd-brep"].path), "-i", join(PATCHES, p)]);
}

const patchFiles = () => readdirSync(PATCHES).filter((f) => f.endsWith(".patch")).sort();

/** CPU and wall seconds of a command, from /usr/bin/time. */
function timed(cmd, args, opts) {
  const timeFile = join(CACHE, `time-${process.pid}.txt`);
  run("/usr/bin/time", ["-o", timeFile, "-f", "%e %U %S", "nice", "-n", "19", cmd, ...args], opts);
  const [wall, user, sys] = readFileSync(timeFile, "utf8").trim().split(/\s+/).map(Number);
  rmSync(timeFile);
  return { wall, cpu: user + sys };
}

function digest(path) {
  const bytes = readFileSync(path);
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    raw: bytes.length,
    gzip9: gzipSync(bytes, { level: 9 }).length,
    brotli11: brotliCompressSync(bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
}

function buildWasm(variant, stageDir, asan = false) {
  const upstream = variant.startsWith("upstream");
  stage(stageDir, upstream);
  const buildDir = join(stageDir, "build-wasm");
  const outDir = join(OUT, variant);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // AddressSanitizer and UndefinedBehaviorSanitizer work in WebAssembly too: a report goes to stderr and, with
  // ASAN_OPTIONS' default halt_on_error, ends the process, which the conformance runner records as a crash.
  const sanitize = asan ? " -fsanitize=address,undefined -g1" : "";
  const flags = `-ffile-prefix-map=${stageDir}=${PREFIX_MAP} -ffile-prefix-map=${EMSDK}=/emsdk${sanitize}`;
  const link = asan ? ` -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined"` : "";
  const script = [
    // (sourced from its own folder: under dash it cannot find that itself)
    `cd "${EMSDK}"`,
    `. ./emsdk_env.sh >/dev/null 2>&1`,
    `emcmake cmake -S "${stageDir}" -B "${buildDir}" -DCMAKE_BUILD_TYPE=Release -DSMLIBWASM_OUT_DIR="${outDir}" -DCMAKE_CXX_FLAGS="${flags}"${link} >/dev/null`,
    `cmake --build "${buildDir}" --parallel ${JOBS} -- --no-print-directory 2>&1 | grep -E "error|Error" || true`,
    `test -f "${join(outDir, "smlibwasm.wasm")}"`,
  ].join(" && ");
  const t = timed("sh", ["-c", script], { env: { ...process.env, SOURCE_DATE_EPOCH: "0" } });
  return { variant, ...t, wasm: digest(join(outDir, "smlibwasm.wasm")), mjs: digest(join(outDir, "smlibwasm.mjs")), outDir };
}

function buildNative(variant, asan) {
  const upstream = variant === "upstream";
  const name = `native-${variant}${asan ? "-asan" : ""}`;
  const stageDir = join(CACHE, `stage-${name}`);
  stage(stageDir, upstream);
  const buildDir = join(stageDir, "build-native");
  const sanitize = asan ? " -fsanitize=address,undefined -fno-omit-frame-pointer -g" : "";
  const flags = `-ffile-prefix-map=${stageDir}=${PREFIX_MAP}${sanitize}`;
  const t = timed("sh", ["-c", [
    `cmake -S "${stageDir}" -B "${buildDir}" -DSMLIBPY_KERNEL_ONLY=ON -DCMAKE_BUILD_TYPE=${asan ? "RelWithDebInfo" : "Release"} -DCMAKE_CXX_FLAGS="${flags}" >/dev/null`,
    `cmake --build "${buildDir}" --parallel ${JOBS} -- --no-print-directory 2>&1 | grep -E "error|Error" || true`,
    `test -f "${join(buildDir, "libsmlib.a")}"`,
  ].join(" && ")], { env: { ...process.env, SOURCE_DATE_EPOCH: "0" } });
  const outDir = join(OUT, name);
  mkdirSync(outDir, { recursive: true });
  for (const lib of ["libsmlib.a", "libsm_api.a"]) copyFileSync(join(buildDir, lib), join(outDir, lib));
  return { variant: name, ...t, smlib: digest(join(outDir, "libsmlib.a")).sha256, sm_api: digest(join(outDir, "libsm_api.a")).sha256, outDir, stageDir };
}

/** Rewrite patches/ from the stage-fork tree: every file that differs from usd-brep, as a unified diff. */
function writePatches() {
  const staged = join(CACHE, "stage-fork-a", UP["usd-brep"].path);
  const pristine = join(CLONE, UP["usd-brep"].path);
  const changed = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith("build")) walk(p); continue; }
      const rel = relative(staged, p);
      const orig = join(pristine, rel);
      if (!existsSync(orig) || !readFileSync(orig).equals(readFileSync(p))) changed.push(rel);
    }
  };
  walk(join(staged, "source"));
  for (const f of patchFiles()) rmSync(join(PATCHES, f));
  for (const rel of changed) {
    const orig = join(pristine, rel);
    const r = spawnSync("diff", ["-u", "--label", existsSync(orig) ? `a/${rel}` : "/dev/null", "--label", `b/${rel}`,
      existsSync(orig) ? orig : "/dev/null", join(staged, rel)], { encoding: "utf8" });
    const base = rel.split("/").pop();
    writeFileSync(join(PATCHES, `${base}.patch`), r.stdout);
  }
  console.log(changed.join("\n"));
}

const [mode, ...flags] = process.argv.slice(2);
const has = (f) => flags.includes(f);
const variant = has("--upstream") ? "upstream" : "fork";
if (mode === "wasm") {
  ensureSources();
  ensureEmsdk();
  const asan = has("--asan");
  const name = asan ? `${variant}-asan` : variant;
  const a = buildWasm(name, join(CACHE, `stage-${name}-a`), asan);
  console.log(JSON.stringify(a));
  if (has("--twice")) {
    const b = buildWasm(`${name}-b`, join(CACHE, `stage-${name}-b`), asan);
    console.log(JSON.stringify(b));
    const same = a.wasm.sha256 === b.wasm.sha256 && a.mjs.sha256 === b.mjs.sha256;
    console.log(JSON.stringify({ reproducible: same, wasm: [a.wasm.sha256, b.wasm.sha256], mjs: [a.mjs.sha256, b.mjs.sha256] }));
    if (!same) process.exitCode = 1;
  }
} else if (mode === "native") {
  ensureSources();
  console.log(JSON.stringify(buildNative(variant, has("--asan"))));
} else if (mode === "stage") {
  ensureSources();
  stage(join(CACHE, "stage-fork-a"), false);
  console.log(join(CACHE, "stage-fork-a", UP["usd-brep"].path));
} else if (mode === "patches") {
  ensureSources();
  writePatches();
} else {
  console.error("usage: node packages/kernels/smlib-fork/build.mjs wasm [--upstream] [--twice] [--asan] | native [--upstream] [--asan] | stage | patches");
  process.exitCode = 2;
}
