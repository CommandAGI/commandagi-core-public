/**
 * The workbench's large binary files that an install leaves out (the npm package `@commandagi/host`): the music app's
 * separation models, the speech model, DuckDB's wasm, the contract app's proving keys, the PDF app's fonts and OCR
 * data. They are pinned files, like the device models (./global-models.mjs): the package names each one with its
 * sha256 in `dist-apps/fetched.json`, and the host reads it from the hosted site at the same path the first time a
 * page asks for it, holds it to that hash and keeps it in its cache. A file the hosted site now serves with other
 * bytes is refused with why: that install's version is older than the site's (`npm i -g @commandagi/host` updates it).
 *
 * What stays in the package: everything the host itself runs (dist-apps/code, kernel, sim and 3d: the code sandbox,
 * the 3D kernel's worker, the simulation's engine), every script and stylesheet, and every file under 256 KiB.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const FETCHED = 'packages/appkit/workbench/dist-apps/fetched.json';
const HOSTED = 'https://commandagi.com';
/** dist-apps folders the host itself reads from disk: never left out. */
const HOST_SIDE = new Set(['code', 'kernel', 'sim', '3d']);
const KEPT_EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.json', '.map', '.ts']);
export const LEFT_OUT_MIN = 256 * 1024;

/**
 * Whether the staged file `rel` (relative to the host's root, `/`-separated) of `size` bytes is one an install leaves out
 * and fetches: a binary file of 256 KiB or more in a browser app's folder of dist-apps (a JSON file only under a
 * `models/` folder: a tokenizer, a model's config).
 */
export function leftOut(rel, size) {
    const m = /^packages\/appkit\/workbench\/dist-apps\/([^/]+)\/(.+)$/.exec(rel);
    if (!m || HOST_SIDE.has(m[1]) || size < LEFT_OUT_MIN)
        return false;
    const ext = path.posix.extname(rel).toLowerCase();
    return !KEPT_EXT.has(ext) || (ext === '.json' && /(^|\/)models\//.test(m[2]));
}

let manifests = new Map();
async function manifestOf(root) {
    if (!manifests.has(root))
        manifests.set(root, readFile(path.join(root, FETCHED), 'utf8').then(t => JSON.parse(t).files ?? {}, () => ({})));
    return manifests.get(root);
}

/**
 * The path of the cached copy of `rel` (a path of the host's root this install left out), fetched if need be; null
 * when the install did not leave it out. Throws with `status` when the hosted site cannot give its pinned bytes.
 */
export async function fetchedAsset({ rel, root, cacheDir, origin = process.env.COMMANDAGI_HOSTED_ORIGIN || HOSTED, fetchImpl = fetch }) {
    const pin = (await manifestOf(root))[rel];
    if (!pin)
        return null;
    const file = path.join(cacheDir, 'workbench-assets', `${pin.sha256}${path.extname(rel)}`);
    if (existsSync(file))
        return file;
    const url = `${origin.replace(/\/+$/, '')}/${rel.split('/').map(encodeURIComponent).join('/')}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(300_000) }).catch(e => ({ ok: false, status: 0, statusText: e.message }));
    if (!res.ok)
        throw Object.assign(Error(`${rel} is not in this install, and ${url} did not give it (${res.status} ${res.statusText ?? ''})`.trim()), { status: 502 });
    const bytes = Buffer.from(await res.arrayBuffer()), sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== pin.sha256)
        throw Object.assign(Error(`${rel}: the hosted site serves other bytes than this install's version pins (${sha256.slice(0, 12)}, not ${pin.sha256.slice(0, 12)}); update the host (npm i -g @commandagi/host)`), { status: 502 });
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.part`;
    await writeFile(tmp, bytes);
    await rename(tmp, file);
    return file;
}

/** For tests: forget the manifests read. */
export const forgetManifests = () => { manifests = new Map(); };
