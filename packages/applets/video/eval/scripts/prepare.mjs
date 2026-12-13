// Vendor the pure engine into the service so dev and the Docker image run
// byte-identical code (no fork, no diverging render-plan / DSP). Copies the pure-TS model source:
// We only import the pure subtrees (video/ — incl. render-plan.ts, audio/ — dsp.ts, fileKinds.ts),
// but copying the whole src keeps the relative imports (./types, ../audio/dsp, …) intact. tsx
// lazily loads only what src/render.ts imports, so the 3D/EDA/browser-only subtrees never execute.
// tsconfig `paths` maps @commandagi/* onto the vendored tree.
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
  [join(repo, "packages/applets/video/src"), join(root, "vendor/app-video")],
  // The op-graph + container + shared foundation now lives in the appkit-core submodule, no longer
  // under appkit-core — vendor it too so @commandagi/document resolves in the container.
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // The two zero-dependency leaves `document` was carved into and imports at RUNTIME. They are vendored
  // separately rather than reached through core: core RE-EXPORTS them, but the specifier in document's
  // own source is `@commandagi/node-kinds`, and a re-export cannot satisfy a bare specifier.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")],
  // The 2D GRAPHICS SUBSTRATE (`@commandagi/2d-core`): colour, typography, Scene2D and the Canvas2D
  // backend `src/rasterize.ts` draws overlays with. It sits BELOW document, depends on nothing in this
  // repo, and is vendored for exactly the same reason document is — the container has no workspace
  // symlink to resolve through.
  [join(repo, "packages/domain/2d-core"), join(root, "vendor/2d-core")],
  // `@commandagi/app-draw` — app-video's renderable-clip module (the placement of a live artboard) imports
  // it. Vendored rather than re-implemented, for the same reason document is.
  [join(repo, "packages/applets/draw"), join(root, "vendor/draw")],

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
