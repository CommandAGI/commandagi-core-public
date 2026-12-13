// Vendor the ONE EDA engine into the service so dev and the Docker image run byte-identical code (no
// fork, no diverging engine — the same guarantee cad-eval/draw-eval make for their kernels). The whole
// The EDA capability lives in @commandagi/app-eda:
// The SPICE deck generator (eda/lib/export/spice-netlist) and the board 3D model (eda/lib/export/model3d)
// are pure TS, so we vendor only the app package — there is NO web editor source to copy (unlike cad/draw,
// whose kernels live under deployments/platform/cloudflare/web-app-worker). ngspice itself is a SYSTEM binary installed in the Dockerfile, not
// vendored. tsconfig `paths` map @commandagi/* onto the vendored tree +
// stubs.
import { cp, rm, mkdir, access } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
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
  [join(repo, "packages/applets/eda/src"), join(root, "vendor/app-eda")],
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it, so any
  // image that vendors appkit-core must vendor it too. `packages/domain/core/src/time.ts` imports NOTHING, so
  // only that one leaf file is ever loaded here and no core dependency (zod, noble) comes with it.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")],
  // THE 2D GRAPHICS SUBSTRATE, and the two packages the EDA document is now built OUT OF. This is not
  // a convenience: EDA-in-3D made a design ONE 3D document's op-graph, so `app-eda/src/model/circuit.ts`
  // imports `@commandagi/2d-core/geometry/route` (the 0D->1D rung) and
  // `@commandagi/app-3d-design/model/unwrap` by bare specifier, and `model/schematic/sheet.ts` imports
  // `@commandagi/app-draw/schematic`. `eval/src/model3d.ts` reaches every one of them
  // (model3d -> lib/export/model3d -> lib/model/board-view -> model/circuit), so without these three
  // the image BUILDS and dies on first import — the exact crash-on-init this fleet has paid for twice.
  [join(repo, "packages/domain/2d-core"), join(root, "vendor/2d-core")],
  // Rooted at `src/`: the package gained a src level, and pointing the
  // vendor tree at the package ROOT resolves every `@commandagi/app-3d-design/model/*` one directory
  // short.
  [join(repo, "packages/applets/3d-design/src"), join(root, "vendor/app-3d-design")],
  // The 3D DOCUMENT MODEL, extracted from app-3d-design/src/model on 2026-09-13. The vendored tree above
  // imports it as `@commandagi/3d-core/*`, so it is vendored beside it for the reason every substrate is:
  // there is no workspace symlink in the image to resolve through.
  [join(repo, "packages/domain/3d-core"), join(root, "vendor/3d-core")],
  [join(repo, "packages/applets/draw/src"), join(root, "vendor/draw")],
  // THE ONE SIMULATION FORMAT AND ENGINE (docs/formats.md § simulations): app-3d-design's sim/compile and
  // sim/engine-world import `@commandagi/world/sim.js` and `@commandagi/adapters/sim-engine.js` by bare specifier.
  // `3d-core/environment.ts` (moved out of sim-core) takes its gravity from the geodesy leaf.
  [join(repo, "packages/domain/geo-core/src"), join(root, "vendor/geo-core/src")],
  // world and adapters keep their relative layout: the adapters import the ontology as `../../domain/world/*`.
  [join(repo, "packages/domain/world"), join(root, "vendor/domain/world")],
  [join(repo, "packages/runtime/adapters"), join(root, "vendor/runtime/adapters")],
];

const SKIP = new Set(["node_modules", ".git", "eval"]);

for (const [src, dst] of copies) {
  try {
    await access(src);
  } catch {
    console.error(`prepare: source not found: ${src}`);
    process.exit(1);
  }
  await rm(dst, { recursive: true, force: true });
  await mkdir(dirname(dst), { recursive: true });
  // An image installs only its own manifest. Workspace node_modules can otherwise conceal missing
  // runtime dependencies in a local build or carry unusable workspace symlinks into the container.
  await cp(src, dst, { recursive: true, filter: (path) => !SKIP.has(basename(path)) });
  console.log(`vendored ${src} → ${dst}`);
}
console.log("prepare: done");
