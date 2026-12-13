#!/usr/bin/env node
/**
 * Stamps one version into the two package.json files the release reads (the desktop package's, which electron-builder
 * names artifacts and update feeds from, and the workbench's, which the staged host reports): the release workflow and a
 * local verification build run this before packaging so the binary and the feed agree.
 *
 *   node scripts/stamp-version.mjs 0.2.0          write both
 *   node scripts/stamp-version.mjs --print        print the current version (fails when the two differ)
 *
 * The version must parse (packages/domain/world/version.js). Nothing else in either file changes.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseVersion } from '../../../../packages/domain/world/version.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
export const FILES = ['deployments/clients/electron-desktop-app/package.json', 'packages/appkit/workbench/package.json'].map(f => path.join(root, f));

/** Set `version` in each file (kept as text: only the version line changes). Returns the files written. */
export async function stamp(version, files = FILES) {
    const v = String(version).replace(/^v/, '');
    if (!parseVersion(v)) throw Error(`not a version: ${JSON.stringify(version)}`);
    for (const f of files) {
        const text = await readFile(f, 'utf8');
        if (!/^(\s*)"version":\s*"[^"]*"/m.test(text)) throw Error(`${f} has no version line`);
        await writeFile(f, text.replace(/^(\s*"version":\s*")[^"]*(")/m, `$1${v}$2`));
    }
    return files;
}

/** The one version both files carry; throws when they disagree. */
export async function current(files = FILES) {
    const vs = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8')).version));
    if (new Set(vs).size !== 1) throw Error(`the desktop and workbench packages disagree: ${vs.join(' vs ')}`);
    return vs[0];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const arg = process.argv[2];
    (arg === '--print' ? current().then(console.log) : arg ? stamp(arg).then(() => current()).then(v => console.log(`stamped ${v}`)) : Promise.reject(Error('usage: stamp-version.mjs <version> | --print'))).catch(e => { console.error(e.message); process.exit(1); });
}
