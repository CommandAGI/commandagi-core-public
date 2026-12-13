// Vendor the ONE Draw renderer into the service so dev and the Docker image render byte-identical code
// (no fork, no diverging engine — the same guarantee cad-eval makes for OCCT). Copies the pure-TS
// renderer + the @commandagi/app-draw model:
//   deployments/platform/cloudflare/web-app-worker/src/editors/draw → vendor/draw            (render.ts / geometry.ts / connectors.ts — the canvas ops)
// The native canvas (@napi-rs/canvas) comes from node_modules at runtime, not vendor. tsconfig `paths`
// map @commandagi/* onto the vendored tree + stubs.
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
  // (No vendor/draw: the draw canvas ops moved into the app-draw submodule and eval/src imports them via
  // @commandagi/app-draw/* — the old deployments/platform/cloudflare/web-app-worker/src/editors/draw copy is dead.)
  [join(repo, "packages/applets/draw/src"), join(root, "vendor/app-draw")],
  // The op-graph substrate now lives in its own submodule (packages/domain/document), no longer under
  // appkit-core — vendor it too so @commandagi/document resolves in the container.
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // The two zero-dependency leaves `document` was carved into and imports at RUNTIME. They are vendored
  // separately rather than reached through core: core RE-EXPORTS them, but the specifier in document's
  // own source is `@commandagi/node-kinds`, and a re-export cannot satisfy a bare specifier.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")],
  // The 2D GRAPHICS SUBSTRATE (`@commandagi/2d-core`): colour, typography, Scene2D, the composition
  // planner and the Canvas2D backend. The draw engine compiles a drawing's op graph to a Scene2D and draws
  // it through this package — `src/rasterize.ts` here and `graph/ops.ts` / `graph/raster.ts` / `scene.ts`
  // in the vendored engine all import it. It sits BELOW document and depends on nothing else in the
  // repo. Vendored for exactly the reason document is: in the container there is no workspace symlink to
  // resolve through, so without this the image builds and then dies on first render.
  [join(repo, "packages/domain/2d-core"), join(root, "vendor/2d-core")],
  // The PlaneGCS backend (`@commandagi/gcs-core`) — `/solve` settles the sketches an agent edited, with
  // the same backend the browser editor and 3D use. Its WASM comes from this service's node_modules.
  [join(repo, "packages/kernels/gcs-core/src"), join(root, "vendor/gcs-core/src")],
  // The POLYGON kernel (`@commandagi/polygon-core`, clipper) the engine takes injected for `clip`;
  // `src/main.ts` installs it at boot. clipper-lib itself comes from this service's node_modules.
  [join(repo, "packages/kernels/polygon-core/src"), join(root, "vendor/polygon-core/src")],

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
  await mkdir(dst.startsWith(src + "/") ? dst : dirname(dst), { recursive: true });
  if (dst.startsWith(src + "/")) {
    for (const name of await readdir(src)) {
      if (!SKIP.has(name)) await cp(join(src, name), join(dst, name), { recursive: true });
    }
  } else {
    await cp(src, dst, { recursive: true });
  }
  console.log(`vendored ${src} → ${dst}`);
}
console.log("prepare: done");
