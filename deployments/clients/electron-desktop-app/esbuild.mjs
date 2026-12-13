/**
 * Bundles the Electron main + preload (and the embedded host: @commandagi/computer-host-daemon + host-core,
 * which ship as TS/ESM source) into plain CJS Electron can load. Native modules stay external — they
 * load from node_modules at runtime and electron-builder packs them. The local host and the workbench are NOT
 * bundled: main.ts imports packages/runtime/local-host/server.mjs at runtime from the checkout (dev) or the staged
 * extra resource (scripts/stage-workbench.mjs → resources/workbench).
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build, context } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));

// Native modules stay external — they load from node_modules at runtime (electron-builder packs
// them) rather than being bundled. `get-windows` (active-window detection) ships a prebuilt .node
// via node-pre-gyp, which esbuild can't follow; externalize it like the other native deps.
const NATIVE_EXTERNALS = [
  "electron",
  "sharp",
  "get-windows",
  // `ws` is pure JS but pulls optional native addons (bufferutil / utf-8-validate) behind a
  // try/catch require — leave it external so it loads from node_modules and electron-builder packs it.
  "ws",
  // The one updater (src/workbench/updates.mjs) loads it lazily at runtime; electron-builder packs it.
  "electron-updater",
];

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: true,
  external: NATIVE_EXTERNALS,
  logLevel: "info",
};

// A bundled .mjs of the local host asks `import.meta.url` for its own place at load (a helper script, a sibling file);
// CJS has none, so the module would throw at load. The bundle's own file stands for it: those paths are not read from
// a bundle (the app runs the host from the checkout or the staged tree). Not the preload: a sandboxed preload may
// require nothing but electron, and it bundles no host file.
const importMetaUrl = {
  define: { "import.meta.url": "__importMetaUrl" },
  banner: { js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
};

const entries = [
  { entryPoints: ["src/main.ts"], outfile: "dist/main.js", ...importMetaUrl },
  { entryPoints: ["src/preload.ts"], outfile: "dist/preload.js" },
  // The Chrome native-messaging relay (com.commandagi.host) — spawned BY CHROME as a separate
  // process (its launcher runs the app binary with ELECTRON_RUN_AS_NODE=1 on this file), so it
  // must be its own bundle. asarUnpacked: plain node can't read inside an asar.
  { entryPoints: ["../computer-host-daemon/src/extension/native-host.ts"], outfile: "dist/native-host.js", ...importMetaUrl },
];

// background-service's window-capture ladder spawns scripts/print-window.ps1 on Windows. The bundle can't
// carry it, so copy it next to dist/main.js where window-capture.ts resolves it via __dirname
// (electron-builder asarUnpacks dist/*.ps1 so powershell.exe can read it from the packaged app).
mkdirSync(join(here, "dist"), { recursive: true });
copyFileSync(
  join(here, "../computer-host-daemon/scripts/print-window.ps1"),
  join(here, "dist/print-window.ps1"),
);

const watch = process.argv.includes("--watch");

for (const e of entries) {
  const opts = { ...common, ...e };
  if (watch) {
    const ctx = await context(opts);
    await ctx.watch();
  } else {
    await build(opts);
  }
}

if (watch) console.log("[esbuild] watching…");
