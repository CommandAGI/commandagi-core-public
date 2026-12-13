// Vendor the ONE 3D engine into the service so dev and the Docker image run byte-identical code (no
// fork, no diverging kernel — the spec's hard requirement). Copies the pure-TS engine source:
//   packages/applets/3d-design/src      → vendor/app-3d-design        (kernel + model + rebuild + simulation)
// The 62MB OCCT wasm comes from node_modules at runtime, not vendor; PlaneGCS's is our build (gcs-core/wasm). tsconfig `paths`
// map @commandagi/* onto the vendored tree + stubs.
import { cp, rm, mkdir, access } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
// The repo root is the directory holding pnpm-workspace.yaml, found by walking up rather than by a
// fixed parent count — the 2026-09-22 restructure deepened every path and silently broke the count.
const repo = process.env.REPO_ROOT || findRepoRoot(root);
const superRepo = basename(repo) === "core" && existsSync(join(dirname(repo), "pnpm-workspace.yaml")) ? dirname(repo) : repo;
function findRepoRoot(from) {
  for (let dir = from; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
  throw new Error(`prepare: no pnpm-workspace.yaml above ${from} — set REPO_ROOT`);
}

const copies = [
  [join(repo, "packages/domain/document"), join(root, "vendor/appkit-core")],
  // `document` is vendored under another name, so its relative import of the world's span recorder
  // (`code/warm.ts`, `code/quickjs-worker.ts`: `../../world/spans.js`) lands beside it at vendor/world; the leaf has no
  // imports of its own.
  [join(repo, "packages/domain/world/spans.js"), join(root, "vendor/world/spans.js")],
  // And its read of a file that is not there yet (`code/…`: `../../world/read-retry.js`), a leaf too.
  [join(repo, "packages/domain/world/read-retry.js"), join(root, "vendor/world/read-retry.js")],
  // The two zero-dependency leaves `document` was carved into and imports at RUNTIME. They are vendored
  // separately rather than reached through core: core RE-EXPORTS them, but the specifier in document's
  // own source is `@commandagi/node-kinds`, and a re-export cannot satisfy a bare specifier.
  [join(repo, "packages/domain/node-kinds"), join(root, "vendor/node-kinds")],
  // The TIME ALGEBRA (docs/architecture/platform/TIME.md) — `@commandagi/document/time` is built on it.
  [join(repo, "packages/domain/time"), join(root, "vendor/time")],
  [join(repo, "packages/domain/primitives/src"), join(root, "vendor/primitives/src")],

  // Keep the app's internal directory relationships intact. The UI rebuild engine intentionally
  // reaches shared model modules through ../../model/*; copying only ui/ breaks those imports when
  // the service starts. Eval imports resolve through the @commandagi/app-3d-design/* tsconfig alias.
  [join(repo, "packages/applets/3d-design/src"), join(root, "vendor/app-3d-design")],
  // The 3D DOCUMENT MODEL, extracted from app-3d-design/src/model on 2026-09-13. The vendored tree above
  // imports it as `@commandagi/3d-core/*`, so it is vendored beside it for the reason every substrate is:
  // there is no workspace symlink in the image to resolve through.
  [join(repo, "packages/domain/3d-core"), join(root, "vendor/3d-core")],
  // The 2D graphics substrate. EDA-in-3D made a design's dimensional ladder (0D->1D->2D) live here,
  // and `model/conductor.ts` + `model/conductor-patch.ts` + `model/types.ts` now import
  // `@commandagi/2d-core/geometry*` by bare specifier — invisible locally through a workspace
  // symlink, fatal in the image on first import (mirrors packages/applets/eda/eval/scripts/prepare.mjs).
  [join(repo, "packages/domain/2d-core"), join(root, "vendor/2d-core")],
  // The PlaneGCS backend (`@commandagi/gcs-core`): the vendored engine's kernel facade and this
  // service's `src/kernel.ts` import it by bare specifier. Moved out of this package on 2026-09-11 so
  // Draw could share it. Its `src/node.ts` loads our PlaneGCS build (glue + WASM, whose heap grows) from `wasm/`;
  // the wrapper still comes from this service's node_modules.
  [join(repo, "packages/kernels/gcs-core/src"), join(root, "vendor/gcs-core/src")],
  [join(repo, "packages/kernels/gcs-core/wasm"), join(root, "vendor/gcs-core/wasm")],
  // ONE FILE, not the package: `ui/kernel/index.ts` imports two string constants
  // (`PLANEGCS_WASM_URL`/`PLANEGCS_INDEX_URL`) from `@commandagi/appkit-ui/contract`, which is
  // otherwise the React editor-shell package — vendoring all of it into a headless OCCT Lambda would
  // be the exact "4 MB design system in a Lambda" mistake `scripts/checks/check-eval-vendoring.mjs` warns
  // against. `contract.ts` itself is type-only beyond those two constants (its own imports are all
  // `import type`), so this one file carries nothing further.
  [join(repo, "packages/appkit/appkit-ui/contract.ts"), join(root, "vendor/appkit/appkit-ui/contract.ts")],
  // THE ONE SIMULATION FORMAT AND ENGINE (docs/formats.md § simulations): app-3d-design's sim/compile and
  // sim/engine-world import `@commandagi/world/sim.js` and `@commandagi/adapters/sim-engine.js` by bare specifier.
  // `3d-core/environment.ts` (moved out of sim-core) takes its gravity from the geodesy leaf.
  [join(repo, "packages/domain/geo-core/src"), join(root, "vendor/geo-core/src")],
  // world and adapters keep their relative layout (vendor/domain/world, vendor/runtime/adapters): the adapters
  // import the ontology as `../../domain/world/*`, which a flat vendor/world broke at the service's first start.
  [join(repo, "packages/domain/world"), join(root, "vendor/domain/world")],
  [join(repo, "packages/runtime/adapters"), join(root, "vendor/runtime/adapters")],
  // The local host's headless code sandbox (src/main.ts /code/run runs a 3D document's Python part with it) and the
  // bundled sandbox it runs (Pyodide, the Python SDK: `pnpm workbench:bundle` writes dist-apps/code), in their
  // relative layout: code.mjs finds the bundle at ../../appkit/workbench/dist-apps/code.
  [join(repo, "packages/runtime/local-host/code.mjs"), join(root, "vendor/runtime/local-host/code.mjs")],
  [join(repo, "packages/runtime/local-host/code-child.mjs"), join(root, "vendor/runtime/local-host/code-child.mjs")],
  [join(repo, "packages/runtime/local-host/rust.mjs"), join(root, "vendor/runtime/local-host/rust.mjs")],
  // A board's layout job (src/main.ts /eda/layout): the circuit tools, which run the code sandbox's operation tools.
  [join(repo, "packages/runtime/local-host/circuit-tools.mjs"), join(root, "vendor/runtime/local-host/circuit-tools.mjs")],
  [join(repo, "packages/runtime/local-host/paths.mjs"), join(root, "vendor/runtime/local-host/paths.mjs")],
  // A document session's socket (src/session.ts): the WebSocket server side the local host speaks.
  [join(repo, "packages/runtime/local-host/websocket.mjs"), join(root, "vendor/runtime/local-host/websocket.mjs")],
  // Finds the files the sources above import from outside themselves (below); the source build hashes it too.
  [join(repo, "packages/runtime/local-host/import-graph.mjs"), join(root, "vendor/runtime/local-host/import-graph.mjs")],
  [join(repo, "packages/appkit/workbench/dist-apps/code"), join(root, "vendor/appkit/workbench/dist-apps/code")],
  // The Rust SDK crate a `.rs` file compiles against (its manifest and sources: no dependencies, src/rust.ts names
  // it), and the document scripts/rust-seed.mjs compiles to build it into the image's seed.
  // The TypeScript SDK's sources `@commandagi/document` imports as `commandagi/src/*` (the SDK's own subpath).
  [join(superRepo, "sdk/typescript/src"), join(root, "vendor/sdk/typescript/src")],
  [join(superRepo, "sdk/rust/Cargo.toml"), join(root, "vendor/sdk/rust/Cargo.toml")],
  [join(superRepo, "sdk/rust/src"), join(root, "vendor/sdk/rust/src")],
  [join(superRepo, "working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.rs"), join(root, "vendor/examples/Mounting plate.3d.rs")],
  // The same plate as a `.3d.tsx`: its through cut is the image's check of the kernel's shape moves (scripts/feature-moves.test.ts).
  [join(superRepo, "working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx"), join(root, "vendor/examples/Mounting plate.3d.tsx")],
  // The seeded open-loft shell scripts/shell-validity.test.ts rebuilds: a test reads the vendored copy, since the image has no /repo.
  [join(superRepo, "tests/workbench/fixtures/drives/user-mock-linus/hardware/Camera cowl.3d.tsx"), join(root, "vendor/examples/Camera cowl.3d.tsx")],
];
// The source build this vendor/ was made from is recorded by `commandagi threed install` after this step
// (local-host/threed-build.mjs); a vendor/ made again here is from no recorded source until then.
await rm(join(root, "vendor/SOURCE"), { force: true });
// The code sandbox is vendored as built: one bundled from other sources than this checkout's would run an older SDK in
// the service (packages/runtime/local-host/built-from.mjs).
{
  const { staleBuild } = await import(pathToFileURL(join(repo, "packages", "runtime", "local-host", "built-from.mjs")).href);
  const sandbox = join(repo, "packages", "appkit", "workbench", "dist-apps", "code");
  const stale = existsSync(sandbox) ? staleBuild(sandbox, superRepo, { what: "the code sandbox (packages/appkit/workbench/dist-apps/code)" }) : null;
  if (stale) {
    console.error(`prepare: ${stale}`);
    process.exit(1);
  }
}
for (const [src, dst] of copies) {
  try {
    await access(src);
  } catch {
    // The two sources a new checkout lacks: say the command that makes each. Only the Rust SDK is vendored (its
    // submodule); the hint names it by its relative path, because tests/workbench/threed-service-image.test.mjs
    // reads every join of repo and a quoted path here as a source the Dockerfile must COPY.
    const how = src.includes("dist-apps") ? " (run pnpm workbench:bundle first)" : relative(repo, src).startsWith("sdk/") ? " (run git submodule update --init sdk/rust)" : "";
    console.error(`prepare: source not found: ${src}${how}`);
    process.exit(1);
  }
  // SELF-NESTING: this service lives INSIDE the package it vendors, so a local (non-Docker) run copying
  // the package ROOT would copy into its own subtree — which node's cp refuses. Vendoring `src/` (which
  // is where the code lives, and which does not contain `eval/`) sidesteps that, so the guard below no
  // longer fires and a local run gets a real vendor tree like the image does. It stays as a backstop.
  if (dst.startsWith(src + "/")) {
    console.log(`prepare: skipped ${src} → ${dst} (would copy into itself; tsconfig falls back to source)`);
    continue;
  }
  await rm(dst, { recursive: true, force: true });
  await mkdir(dirname(dst), { recursive: true });
  await cp(src, dst, { recursive: true });
  console.log(`vendored ${src} → ${dst}`);
}

// The sources above are the roots of the service's import graph. A file one of them imports by relative path from outside
// the roots (a vendored local-host file names a sibling) is vendored too, in the same layout, so a new import is never
// left out of the image by a list nobody updated. A bare specifier is a package or a tsconfig alias: the roots cover those.
const { reachedOutside } = await import(pathToFileURL(join(repo, "packages/runtime/local-host/import-graph.mjs")).href);
const roots = copies.map(([src]) => relative(repo, src)).filter((p) => !p.startsWith("..") && !p.includes("dist-apps") && !p.startsWith("working/"));
const onDisk = (p) => {
  try {
    return statSync(join(repo, p));
  } catch {
    return null;
  }
};
const reached = reachedOutside(roots, {
  list: (r) => (onDisk(r)?.isDirectory() ? readdirSync(join(repo, r), { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => relative(repo, join(d.parentPath, d.name))) : [r]),
  read: (p) => (onDisk(p)?.isFile() ? readFileSync(join(repo, p), "utf8") : null),
});
for (const p of reached) {
  const dst = join(root, "vendor", p.replace(/^packages\//, ""));
  await mkdir(dirname(dst), { recursive: true });
  await cp(join(repo, p), dst);
  console.log(`vendored ${join(repo, p)} → ${dst} (imported by a source above)`);
}

// Every npm package the loaded files import is a dependency of this service's package.json: the image installs that list
// and nothing else (a checkout hides a missing one in a parent folder's node_modules). The graph is the one the service
// loads, found the way tsx resolves it; the staging test (tests/workbench/threed-service-image.test.mjs) runs the same.
const { stagedGraph, serviceEntries, tsconfigPaths } = await import(pathToFileURL(join(repo, "packages/runtime/local-host/import-graph.mjs")).href);
const { builtinModules } = await import("node:module");
const staged = (p) => {
  try {
    return statSync(join(root, p)).isFile() ? readFileSync(join(root, p), "utf8") : null;
  } catch {
    return null;
  }
};
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const graph = stagedGraph(
  serviceEntries({
    list: (d) => readdirSync(join(root, d), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(root, join(e.parentPath, e.name)).split("\\").join("/")),
    scripts: manifest.scripts,
  }),
  { read: staged, paths: tsconfigPaths(readFileSync(join(root, "tsconfig.json"), "utf8")), declared: manifest.dependencies, builtins: builtinModules },
);
const lacking = Object.entries(graph.undeclared).map(([name, files]) => `  ${name}, imported by ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}`);
if (lacking.length) {
  console.error(`prepare: the loaded files import packages that package.json does not declare (add each to dependencies, at the version its own package declares):\n${lacking.join("\n")}`);
  process.exit(1);
}
console.log("prepare: done");
