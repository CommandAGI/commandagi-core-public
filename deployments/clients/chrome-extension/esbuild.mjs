/**
 * Build the loadable unpacked extension into `dist/`.
 *
 * esbuild because the repo already uses it for its other non-web deployable (`deployments/clients/electron-desktop-app`), and a
 * second bundler in a monorepo is a second set of resolution rules to debug at 2am. Everything is
 * bundled — `@commandagi/host-core` and `@commandagi/core` ship as TS/ESM source and an extension
 * has no `node_modules` to resolve at runtime.
 *
 * `format: "esm"` and `platform: "browser"`: the manifest declares `"type": "module"` for the
 * service worker, and an MV3 worker is a module worker.
 *
 * Output is exactly what `chrome://extensions` → "Load unpacked" wants: a flat directory with a
 * `manifest.json` at its root and every file the manifest names beside it.
 */
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build, context } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
const watch = process.argv.includes("--watch");

mkdirSync(out, { recursive: true });

// Static assets: the manifest, the pages, the stylesheet, the icons (the brand's `chrome-extension` variant,
// packages/appkit/brand) and `_locales/`. `public/` becomes the extension root,
// because a manifest resolves every path relative to it and Chrome reads `_locales/` only there.
cpSync(join(here, "public"), out, { recursive: true });

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: "browser",
  format: "esm",
  // Matches the manifest's `minimum_chrome_version`. Set from the same fact, so a bump to one is a
  // visible mismatch with the other rather than a silent syntax error in a released build.
  target: "chrome116",
  sourcemap: true,
  logLevel: "info",
  outdir: out,
};

const entries = [
  // The service worker: the machine itself.
  "src/background.ts",
  // Extension pages.
  "src/popup.ts",
  "src/robot.ts",
  "src/options.ts",
];

const opts = { ...common, entryPoints: entries.map((e) => join(here, e)) };

if (watch) {
  const ctx = await context(opts);
  await ctx.watch();
  console.log("[esbuild] watching…");
} else {
  await build(opts);
}
