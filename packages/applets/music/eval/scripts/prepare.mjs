// Vendor the Music model into the service so dev and the Docker image evaluate byte-identical code (the
// same guarantee 3d-design-eval makes for OCCT). Music is pure TS — the whole project IS an op-graph — so we
// only need the model + the shared substrate:
//   packages/applets/music/src → vendor/app-music   (types / registry / project / audio — the DAW model)
//   packages/domain/document → vendor/appkit-core  (the op-graph substrate; @commandagi/document/*)
// The native canvas (@napi-rs/canvas) comes from node_modules at runtime, not vendor. tsconfig `paths`
// map @commandagi/app-{music,common}/* onto the vendored tree.
import { cp, rm, mkdir, access, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
// The repo root is the directory holding pnpm-workspace.yaml, found by walking up rather than by a
// fixed parent count — the 2026-09-22 restructure deepened every path and silently broke the count.
const repo = process.env.REPO_ROOT || findRepoRoot(root);
function findRepoRoot(from) {
  for (let dir = from; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
  throw new Error(`prepare: no pnpm-workspace.yaml above ${from} — set REPO_ROOT`);
}

const copies = [
  [join(repo, "packages/applets/music/src"), join(root, "vendor/app-music")],
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // The two zero-dependency leaves `document` was carved into and imports at RUNTIME. They are vendored
  // separately rather than reached through core: core RE-EXPORTS them, but the specifier in document's
  // own source is `@commandagi/node-kinds`, and a re-export cannot satisfy a bare specifier.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")],
  // The sound kernel: the model reads its effect kinds and its specs, and re-exports its loudness meter.
  [join(repo, "packages/kernels/audio-core/src"), join(root, "vendor/audio-core/src")],

];

// Skip node_modules, .git, and any nested eval/ subtree (an app package's own eval dir — e.g. app-music's
// own eval when vendoring live from the monorepo) so vendoring never recurses or copies build junk.
const SKIP = new Set(["node_modules", ".git", "eval"]);

for (const [src, dst] of copies) {
  try {
    await access(src);
  } catch {
    console.error(`prepare: source not found: ${src}`);
    process.exit(1);
  }
  await rm(dst, { recursive: true, force: true });
  await mkdir(dst, { recursive: true });
  // Copy CHILD entries (not the dir itself): when running live from the monorepo the dest is nested
  // inside the source (packages/applets/music/eval/vendor/app-music), which Node's `cp` refuses as a
  // copy-into-self; copying each child except `eval` sidesteps that and stays correct under Docker too.
  for (const name of await readdir(src)) {
    if (SKIP.has(name)) continue;
    await cp(join(src, name), join(dst, name), { recursive: true });
  }
  console.log(`vendored ${src} → ${dst}`);
}
console.log("prepare: done");
