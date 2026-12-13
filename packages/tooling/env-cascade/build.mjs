#!/usr/bin/env node
/**
 * Build @commandagi/secrets into dist/ from its one source: src/ here, and CommandAGI's ontology modules it imports
 * (packages/domain/world/services.js, table.js), bundled in. Nothing is copied by hand: a change to services.js
 * reaches the next version of the package. Types: src/*.d.ts, and services.d.ts with the one type it imports inlined.
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const world = join(here, '../../domain/world');
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const common = { bundle: true, format: 'esm', target: 'es2022', legalComments: 'none', logLevel: 'warning' };
// The service rules run in a Worker too: a neutral bundle of their own, with no Node built-in.
await build({ ...common, platform: 'neutral', entryPoints: { services: join(here, 'src/services.mjs') }, outdir: dist });
await build({ ...common, platform: 'node', entryPoints: { index: join(here, 'src/index.mjs'), bin: join(here, 'src/bin.mjs') }, outdir: dist, splitting: true, chunkNames: 'chunks/[name]-[hash]' });
const rateLimit = /export interface RateLimit \{[^}]*\}/.exec(readFileSync(join(world, 'sources.d.ts'), 'utf8'))[0];
const services = readFileSync(join(world, 'services.d.ts'), 'utf8').replace(/^import type \{ RateLimit \} from "\.\/sources\.js";$/m, rateLimit);
if (/^import /m.test(services)) throw new Error('services.d.ts imports a type this build does not inline');
writeFileSync(join(dist, 'services.d.ts'), services);
copyFileSync(join(here, 'src/index.d.ts'), join(dist, 'index.d.ts'));
console.log('built dist/: index.js, services.js, bin.js and their types');
