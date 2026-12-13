// Stages the workbench the desktop app serves: the local host in the repository layout it expects, into workbench-stage/
// (scripts/workbench/stage-host.mjs, the same tree the npm package `@commandagi/host` ships through scripts/workbench/pack-cli.mjs).
// electron-builder ships that folder as the extra resource `workbench/` (electron-builder.yml), and src/main.ts starts the
// host from it (packages/runtime/local-host/server.mjs resolves its root three folders up from itself). A dev run
// (`pnpm workbench:desktop`) needs no stage: it serves the checkout itself. The desktop app embeds the platform link
// itself, so the stage carries no copy of it. The PDF engine is staged built to JavaScript with its runtime packages:
// Electron's Node (20) does not strip TypeScript (scripts/workbench/pdf-engine.mjs). The 3D design service is staged
// built into one file and installed (stage-host `threed` and `threedPackages`, ./threed-service.mjs): the 3D editor's
// kernel requests reach the host, which runs the service from the app's own tree, so the app needs no checkout. The app
// has no CLI, so nothing would run `commandagi threed install` there: the stage installs the service's packages.
// Run `pnpm workbench:models && pnpm workbench:bundle` first so dist-apps/ and the models exist.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { stageHost, repo } from '../../../../scripts/workbench/stage-host.mjs';
const here = fileURLToPath(new URL('../', import.meta.url)), stage = path.join(here, 'workbench-stage');
// One version: the workbench package's (tests/workbench/version.test.mjs keeps the desktop package's equal to it).
const desktop = JSON.parse(await readFile(path.join(here, 'package.json'), 'utf8')), version = JSON.parse(await readFile(path.join(repo, 'packages', 'appkit', 'workbench', 'package.json'), 'utf8')).version;
if (desktop.version !== version)
    throw Error(`electron-desktop-app/package.json is ${desktop.version} but packages/appkit/workbench/package.json is ${version}; make them equal`);
await stageHost({ out: stage, pdf: true, threed: true });
console.log(`staged the workbench in ${path.relative(repo, stage)}`);
