#!/usr/bin/env node
/**
 * Build @commandagi/computer into dist/ from its one source, CommandAGI's protocol modules
 * (packages/domain/world/protocols/{computer-use,screen-frames,accessibility}.js) and host driver
 * (packages/runtime/local-host/drivers/{computer,arming,exec}.mjs and its Python helpers), bundled. Nothing is copied by
 * hand: a change there reaches the next version of the package.
 *
 * The ontology is pure by rule (no side effects at import), so its modules are marked side-effect free here: what the
 * driver does not use (the overlay's drawing code aside, which it does use) is left out of the bundle.
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const drivers = join(here, '../local-host/drivers');
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const pure = {
    name: 'pure-ontology',
    setup(b) {
        b.onResolve({ filter: /^\./ }, async (a) => {
            if (a.pluginData) return undefined;
            const r = await b.resolve(a.path, { resolveDir: a.resolveDir, kind: a.kind, importer: a.importer, pluginData: true });
            return r.path.includes('/packages/domain/world/') ? { ...r, sideEffects: false } : r;
        });
    },
};
const common = { bundle: true, format: 'esm', target: 'es2022', legalComments: 'none', logLevel: 'warning', plugins: [pure], metafile: true };
// One build, so the driver and the protocol share one copy of the protocol's code (a chunk).
const built = await build({ ...common, platform: 'node', splitting: true, chunkNames: 'chunks/[name]-[hash]', entryPoints: { protocol: join(here, 'src/protocol.mjs'), driver: join(here, 'src/driver.mjs') }, outdir: dist });
// The protocol runs in a Worker: neither it nor a chunk it imports may import a Node built-in.
const outputs = built.metafile.outputs;
const closure = (file, seen = new Set()) => { if (seen.has(file)) return seen; seen.add(file); for (const i of outputs[file].imports) if (!i.external) closure(i.path, seen); return seen; };
const entry = name => Object.keys(outputs).find(f => outputs[f].entryPoint?.endsWith(`src/${name}.mjs`));
const nodeIn = [...closure(entry('protocol'))].flatMap(f => outputs[f].imports.filter(i => i.external).map(i => i.path));
if (nodeIn.length) throw new Error(`the protocol imports ${nodeIn.join(', ')}: it must run without Node`);
// The driver finds its helpers beside its own file (import.meta.url): the bundle's folder.
for (const f of ['atspi.py', 'focused-window.py', 'window-stack.py']) copyFileSync(join(drivers, f), join(dist, f));
// Types: the protocol's (computer-use.d.ts, and this package's declarations of the frames and the tree) and the driver's.
copyFileSync(join(here, '../../domain/world/protocols/computer-use.d.ts'), join(dist, 'computer-use.d.ts'));
copyFileSync(join(here, 'src/protocol.d.ts'), join(dist, 'protocol.d.ts'));
writeFileSync(join(dist, 'driver.d.ts'), readFileSync(join(drivers, 'computer.d.mts'), 'utf8'));
const sources = [...new Set(Object.values(outputs).flatMap(o => Object.keys(o.inputs)))].map(p => p.replace(/^(\.\.\/)+/, '')).sort();
console.log(`built dist/: protocol.js, driver.js, the helpers and the types, from ${sources.join(', ')}`);
