// Vendor the shared @commandagi/app-sheets model + recalc engine into the service so dev and the Docker
// image run byte-identical code (no fork, no diverging formula dialect) — the same guarantee data-eval
// makes for its query shaper. Copies the pure-TS source:
// This service is the Node/backend equivalent of the browser Sheet editor (deployments/platform/cloudflare/web-app-worker/src/editors/sheet):
// a workbook's formulas recalc + its XLSX round-trip run server-side here through the same
// @commandagi/app-sheets recalc + neutral-grid mapping the browser uses, with exceljs as the
// native XLSX reader/writer (from node_modules at runtime, not vendor). tsconfig `paths` map
// @commandagi/* onto the vendored tree + stubs.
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
  [join(repo, "packages/applets/sheets/src"), join(root, "vendor/app-sheets")],
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it, so any
  // image that vendors appkit-core must vendor it too. `packages/domain/core/src/time.ts` imports NOTHING, so
  // only that one leaf file is ever loaded here and no core dependency (zod, noble) comes with it.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")]];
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
