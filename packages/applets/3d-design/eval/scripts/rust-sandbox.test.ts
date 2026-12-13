// Rust in the 3D service (src/rust.ts, docs/code-sandbox.md § Rust in the 3D service), on the image's own toolchain,
// kernel and seed: the compile's sandbox holds, and a shipped `.3d.rs` compiles from the seed, building only the file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCodeHeadless } from "@commandagi/code-headless";
import { compileRust } from "@commandagi/rust-compile";
import { rustOptions, rustSandbox } from "../src/rust";

const NAME = "Mounting plate.3d.rs";
const SOURCE = readFileSync(fileURLToPath(new URL(`../vendor/examples/${NAME}`, import.meta.url)), "utf8");

test("cargo's sandbox holds here: no socket, no /proc, no file outside its folder, no signal to the service", async () => {
  assert.deepEqual(await rustSandbox(), { available: true });
});

test("a shipped .3d.rs compiles from the image's seed (only the file is built) and declares its part", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "commandagi-rust-check-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await chmod(scratch, 0o711); // as root, cargo runs as `nobody` (rust/launch.py)
  const options = { ...rustOptions(), cache: join(scratch, "cache") };
  assert.ok("seed" in options, "the image ships its seed (scripts/rust-seed.mjs)");
  const edited = SOURCE.replace(".x(-30)", ".x(-29)");
  const started = Date.now();
  const compiled = await compileRust({ path: NAME, source: edited }, options);
  const ms = Date.now() - started;
  assert.deepEqual(compiled.built, ["commandagi-document"], "the SDK crate comes built from the seed");
  assert.ok(ms < 30_000, `a compile from the seed took ${ms} ms`);
  const out = await runCodeHeadless({ path: NAME, source: edited, inputs: {} }, { rust: options });
  const types = Object.values(out.graph.nodes as Record<string, { type: string }>).map((n) => n.type);
  assert.equal(types.length, 10);
  console.log(`rust: a compile from the seed took ${ms} ms; the run declared ${types.length} nodes`);
});
