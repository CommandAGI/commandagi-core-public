/**
 * Bundle the platform link into files Node can actually run: the library entry the local host loads, which the npm
 * package `@commandagi/host` ships (scripts/workbench/pack-cli.mjs).
 *
 * `tsc -p tsconfig.json` was the build, and its output had never been executed. It emits one `.js` per
 * source file and leaves every bare import for Node to resolve at runtime — so `node dist/cli.js` walked
 * to `@commandagi/host-core`, whose export map answers `./src/index.ts`, and died on
 * `ERR_MODULE_NOT_FOUND: …/host-core/src/protocol.js`. A TypeScript file cannot be the thing Node loads,
 * and nothing had ever asked it to: the desktop app bundles this package from source, the tests run
 * under tsx, and CI typechecks. The one consumer of `dist/` is the `bin` entry, which is the one thing
 * nobody ran.
 *
 * Bundling rather than fixing host-core's export map, and the reason is not preference. This package
 * depends on THREE private workspace packages (`@commandagi/host-core`, and `@commandagi/core` and
 * private DB packages through it). An external install could never resolve them whatever the export map
 * said, because they are not published and are not going to be — so a distributable CLI has to carry
 * its own copy of them. That is the same conclusion `deployments/clients/electron-desktop-app` and `deployments/clients/chrome-extension` each reached,
 * with the same tool, which is why this file is short: the third instance of an existing pattern.
 *
 * Native modules stay EXTERNAL — the same list `deployments/clients/electron-desktop-app/esbuild.mjs` externalises, for the same
 * reason. They are prebuilt `.node` binaries behind node-pre-gyp or optional requires that esbuild
 * cannot follow, and they are per-platform, so they resolve from `node_modules` at runtime. A host
 * without them still starts and reports the capability as unavailable, which is the ⟨needs real host⟩
 * boundary this daemon already draws everywhere else.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build, context } from "esbuild";

import { SOURCES_DIGEST, sourcesDigest } from "../../../packages/runtime/local-host/sources-digest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
const watch = process.argv.includes("--watch");

mkdirSync(out, { recursive: true });

/** The sources this bundle is made from: this package's and host-core's (packages/runtime/local-host/platform.mjs). */
const LINK_SOURCES = [join(here, "src"), join(here, "..", "..", "..", "packages", "runtime", "host-core", "src")];

/**
 * Record what this build was made from, beside the bundle. The host prefers the sources over a build older than
 * them; the digest makes that hold for a source changed with its modification time put back (a checkout that
 * restores times), which a time can never show.
 */
const sourcesDigestPlugin = {
  name: "sources-digest",
  setup(b) {
    b.onEnd(result => {
      if (!result.errors.length) writeFileSync(join(out, SOURCES_DIGEST), sourcesDigest(LINK_SOURCES) + "\n");
    });
  },
};

/** Kept in step with `deployments/clients/electron-desktop-app/esbuild.mjs` — the same package, embedded two ways. */
const NATIVE_EXTERNALS = [
  "sharp",
  "get-windows",
  // Pure JS, but pulls optional native addons (bufferutil / utf-8-validate) behind a try/catch
  // require — external so it loads from node_modules rather than being half-bundled.
  "ws",
];

/**
 * `splitting` keeps a dynamic import of an internal module dynamic (its own chunk) instead of inlining it into the one
 * output file, so a module loaded on demand is not evaluated at startup. Splitting requires `outdir`, not `outfile`.
 */
/** @type {import('esbuild').BuildOptions} */
const opts = {
  // The LIBRARY entry the local host loads as its platform link (packages/runtime/local-host/platform.mjs) and
  // `publishConfig.main`/`exports` name. `commandagi daemon …` is the local host's own CLI, never this package's
  // (scripts/workbench/pack-cli.mjs ships the host for the npm package).
  entryPoints: [join(here, "src/index.ts")],
  outdir: out,
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  bundle: true,
  platform: "node",
  // ESM because the package is `"type": "module"`; a CJS bundle in a module package is loaded as ESM
  // and fails on its own `require`.
  format: "esm",
  target: "node20",
  sourcemap: true,
  external: NATIVE_EXTERNALS,
  plugins: [sourcesDigestPlugin],
  // NO shebang banner: esbuild PRESERVES the one on the entry file, and adding a banner produces two
  // — the second of which is a syntax error on line 2, not a comment. Caught by running the output,
  // which is the thing this whole file exists because nobody had done.
  logLevel: "info",
};

if (watch) {
  const ctx = await context(opts);
  await ctx.watch();
  console.log("[esbuild] watching…");
} else {
  await build(opts);
}
