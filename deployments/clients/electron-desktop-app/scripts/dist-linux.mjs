#!/usr/bin/env node
/**
 * electron-builder for Linux (AppImage + deb, electron-builder.yml), run from `pnpm dist:linux`. On a host that is not
 * x86_64, electron-builder's downloaded fpm (an i386 binary) cannot run, so the .deb is built by ./fpm/fpm (the fpm
 * options electron-builder uses, over dpkg-deb): USE_SYSTEM_FPM=true and ./fpm first on PATH. On x86_64 electron-builder's
 * own fpm is used, as before. Extra arguments go to electron-builder.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };
if (process.arch !== 'x64') {
    env.USE_SYSTEM_FPM = 'true';
    env.PATH = `${path.join(here, 'fpm')}${path.delimiter}${env.PATH ?? ''}`;
}
const bin = path.join(here, '..', 'node_modules', '.bin', 'electron-builder');
const r = spawnSync(bin, ['--linux', '--publish', 'never', ...process.argv.slice(2)], { stdio: 'inherit', env, cwd: path.join(here, '..') });
process.exit(r.status ?? 1);
