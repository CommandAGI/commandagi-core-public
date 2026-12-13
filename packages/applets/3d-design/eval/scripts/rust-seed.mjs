// Build the image's Rust seed (docs/code-sandbox.md § Rust in the 3D service): the local host's compile (rust.mjs)
// compiles one shipped document into rust-seed/, a scratch folder with the SDK crate built. The service copies it into
// its empty scratch folder before its first compile (src/rust.ts), so that compile builds only the file: about a
// second, not the crate's tens of seconds. Run after prepare.mjs (it reads the vendored tree), with the
// toolchain the image runs (the Dockerfile's rust stage).
import { rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vendor = join(root, "vendor");
const seed = join(root, "rust-seed");
const { compileRust } = await import(pathToFileURL(join(vendor, "runtime/local-host/rust.mjs")).href);
const name = "Mounting plate.3d.rs";

await rm(seed, { recursive: true, force: true });
const started = Date.now();
const out = await compileRust(
  { path: name, source: readFileSync(join(vendor, "examples", name), "utf8") },
  { cache: seed, sdk: join(vendor, "sdk/rust"), dir: join(vendor, "appkit/workbench/dist-apps/code") },
);
if (!out.built.includes("commandagi")) throw new Error(`rust-seed: the SDK crate was not built (${out.built.join(", ")})`);
// What only this one document's compile used: its incremental state, its module, the launcher's temporary folder.
for (const sub of ["target/wasm32-unknown-unknown/debug/incremental", "wasm", "tmp"]) await rm(join(seed, sub), { recursive: true, force: true });
console.log(`rust-seed: built ${out.built.join(", ")} in ${Date.now() - started} ms → ${seed}`);
