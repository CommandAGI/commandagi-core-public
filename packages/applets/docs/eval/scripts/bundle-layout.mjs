// Builds what the headless browser loads to lay a page out with the editor's own print layout (PrintSheets): the
// layout bundle (layoutDocument.entry.ts) and the workbench's stylesheet (packages/appkit/workbench/dist-apps/appkit.css, which `pnpm
// workbench:bundle` writes). Run in the repository, where node_modules is, before `docker build`:
//   node packages/applets/docs/eval/scripts/bundle-layout.mjs
// Writes eval/layout/ (gitignored); the Dockerfile copies it.
import { build } from "esbuild";
import { copyFile, mkdir, access } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "layout");
let repo = here;
while (!existsSync(join(repo, "pnpm-workspace.yaml"))) {
  if (dirname(repo) === repo) throw new Error("bundle-layout: no pnpm-workspace.yaml above " + here);
  repo = dirname(repo);
}
const css = join(repo, "packages", "appkit", "workbench", "dist-apps", "appkit.css");
await access(css).catch(() => {
  throw new Error("bundle-layout: packages/appkit/workbench/dist-apps/appkit.css is missing; run `pnpm workbench:bundle` first");
});
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(repo, "packages/applets/docs/src/ui/layoutDocument.entry.ts")],
  outfile: join(out, "layout.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  // fontfiles.ts reads fonts with node:* modules on its Node path; in the page that path never runs (it is chosen by
  // `isNode`, false where `window` exists), so those imports stay unresolved instead of failing the build.
  external: ["node:*"],
  define: { "process.env.NODE_ENV": '"production"', "import.meta.url": '""' },
  logLevel: "warning",
});
await copyFile(css, join(out, "appkit.css"));
console.log("bundle-layout: wrote", out);
