#!/usr/bin/env node
/**
 * Generate `deployments/workloads/machines/desktop-vm-runtime/agent/_web_assets.py` from the canonical TypeScript renderer strings, so the
 * Python runtime's HTML is never a hand-maintained copy that drifts (the [maintain] follow-up in
 * docs/architecture/platform/PERIPHERALS.md §9).
 *
 * The runtime can't import a TS const, so this script extracts `OVERLAY_PAGE_HTML` (the scriptless page an overlay's
 * SVG is shown in, packages/domain/core/src/overlay.ts) and the scene-host HTML. It extracts
 * those exact strings and writes them as Python string literals; `overlay.py` / `present.py` import from
 * the generated module. CI runs it with `--check` and fails if the committed file is stale.
 *
 * Extraction: transpile each TS module to CJS (via the `typescript` compiler, already a root devDep) and
 * evaluate it with `zod` stubbed by a recursive proxy — the renderer consts are plain template strings
 * that don't touch zod at module-eval time, so the proxy is enough and we avoid adding a `tsx` dep.
 *
 * Usage: `node deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs` (write) | `node deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs --check`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const OUT = resolve(ROOT, "deployments/workloads/machines/desktop-vm-runtime/agent/_web_assets.py");

// A recursive, callable/constructable proxy — every property access / call returns itself, so a stubbed
// `zod` survives `z.object({...}).extend({...}).optional()` chains without throwing at module load.
const deepProxy = new Proxy(function () {}, {
  get: (_t, p) =>
    p === Symbol.toPrimitive || p === "toString" || p === Symbol.toStringTag ? () => "" : deepProxy,
  apply: () => deepProxy,
  construct: () => deepProxy,
});

const STUBS = { zod: { z: deepProxy, __esModule: true } };

/** Transpile a TS module to CJS and evaluate it, resolving relative imports recursively + stubbing pkgs. */
function loadTs(file, seen = new Map()) {
  const abs = resolve(file);
  if (seen.has(abs)) return seen.get(abs);
  const src = readFileSync(abs, "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  seen.set(abs, mod.exports);
  const req = (name) => {
    if (name.startsWith(".")) {
      // `./x.js` in TypeScript source names `./x.ts` (NodeNext style).
      const base = name.replace(/\.js$/, "");
      const rel = resolve(dirname(abs), base.endsWith(".ts") ? base : `${base}.ts`);
      return loadTs(rel, seen);
    }
    return STUBS[name] ?? deepProxy;
  };
  new Function("exports", "module", "require", js)(mod.exports, mod, req);
  return mod.exports;
}

const { OVERLAY_PAGE_HTML } = loadTs(resolve(ROOT, "packages/domain/core/src/overlay.ts"));
const { SCENE_HOST_HTML } = loadTs(resolve(ROOT, "deployments/clients/computer-host-daemon/src/present-helpers.ts"));

if (typeof OVERLAY_PAGE_HTML !== "string" || typeof SCENE_HOST_HTML !== "string") {
  console.error("gen-runtime-assets: failed to extract renderer strings (exports missing).");
  process.exit(2);
}

/**
 * THE DENOMINATOR.
 *
 * `typeof x === "string"` admits `""`, and `""` is what a renderer const becomes if the transpile or
 * the zod-stub evaluation ever half-succeeds. Nothing downstream would object: an empty string
 * generates an empty Python literal, `--check` compares it against the committed empty literal, and
 * from that moment the gate reports "in sync" forever while the runtime serves a blank page. A
 * check that compares two derived values must therefore say how much it derived. Both floors are
 * literals, an order of magnitude under the real documents (measured 2026-08-31), so they cannot be
 * satisfied by anything that is not an HTML document.
 */
const MIN_HTML_BYTES = { overlay: 200, scene: 500 };
for (const [name, html, floor] of [
  ["OVERLAY_PAGE_HTML (packages/domain/core/src/overlay.ts)", OVERLAY_PAGE_HTML, MIN_HTML_BYTES.overlay],
  ["SCENE_HOST_HTML (deployments/clients/computer-host-daemon/src/present-helpers.ts)", SCENE_HOST_HTML, MIN_HTML_BYTES.scene],
]) {
  if (html.length < floor || (name.startsWith("OVERLAY") && !html.includes("%SVG%"))) {
    console.error(
      `gen-runtime-assets: ${name} extracted as ${html.length} byte(s), under the ${floor}-byte ` +
        `floor — the extraction produced almost nothing, and committing it would make this check ` +
        `agree with itself forever over an empty document.`,
    );
    process.exit(2);
  }
}

// A JSON string literal is also a valid Python str literal (\n, \", \\, \uXXXX are all valid in both).
const py = `# @generated by deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs — DO NOT EDIT.
# Regenerate: \`node deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs\` (or \`make gen-runtime-assets\`). CI fails on drift.
#
# Canonical sources (single source of truth — keep the render logic THERE, not here):
#   OVERLAY_PAGE_HTML      ← packages/domain/core/src/overlay.ts
#   SCENE_HOST_HTML        ← deployments/clients/computer-host-daemon/src/present-helpers.ts
# ruff: noqa
OVERLAY_PAGE_HTML = ${JSON.stringify(OVERLAY_PAGE_HTML)}

SCENE_HOST_HTML = ${JSON.stringify(SCENE_HOST_HTML)}
`;

const check = process.argv.includes("--check");
if (check) {
  let current = "";
  try {
    current = readFileSync(OUT, "utf8");
  } catch {
    /* missing → treated as drift */
  }
  if (current !== py) {
    console.error(
      "gen-runtime-assets: deployments/workloads/machines/desktop-vm-runtime/agent/_web_assets.py is out of sync with the TS renderer\n" +
        "consts. Run `node deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs` and commit the result.",
    );
    process.exit(1);
  }
  console.log(
    `gen-runtime-assets: runtime web assets are in sync ` +
      `(${OVERLAY_PAGE_HTML.length} + ${SCENE_HOST_HTML.length} byte(s) extracted).`,
  );
} else {
  writeFileSync(OUT, py);
  console.log(`gen-runtime-assets: wrote ${OUT}`);
}
