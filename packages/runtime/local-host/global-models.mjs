/**
 * A shipped device's model that is not in this checkout or install. A model made by the robot import from pinned public
 * sources is produced, not authored, so git and the installs do not hold it: it is in the site's R2 store under its
 * hash, and the hosted site serves it at its usual path (docs/devices.md § what an install carries). The host reads
 * it from there the first time it is asked, holds it to the sha256 the definition pins, and keeps it in its cache.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listFolder } from './listing.mjs';

const MODEL = /^devices\/([a-z0-9-]+)\/assets\/model\.glb$/;
const HOSTED = 'https://commandagi.com';

/** The sha256 a definition's code pins for its model, or null. */
export const pinnedModelSha = code => /\bmodel=\{\{[^\n]*?\bfile: "model\.glb"[^\n]*?\bsha256: "([0-9a-f]{64})"/.exec(code)?.[1] ?? null;

/**
 * The models the definitions under `globalDir` pin and that `globalDir` does not hold: `{ path, sha256, device }`, each at
 * the path every reader asks for. The hosted site serves them from R2 (scripts/workbench/build.mjs), the host through
 * `globalModel`.
 */
export async function absentModels(globalDir) {
    const out = [];
    for (const d of (await readdir(path.join(globalDir, 'devices'), { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
        const relative = `devices/${d.name}/assets/model.glb`;
        if (!d.isDirectory() || !MODEL.test(relative) || existsSync(path.join(globalDir, relative)))
            continue;
        const sha256 = pinnedModelSha(await readFile(path.join(globalDir, 'devices', d.name, 'definition.tsx'), 'utf8').catch(() => ''));
        if (sha256)
            out.push({ path: relative, sha256, device: d.name });
    }
    return out;
}
/**
 * cloud://home/user-commandagi/global's listing (`/fs/list/global.json`) as the host and the hosted build write it: its files, and the
 * models its definitions pin that it does not hold, at the URL that serves them. A page reads a shipped model through
 * this listing, so a checkout without the model and the hosted site list the same files. The definition pins no size.
 */
export async function globalListing(globalDir, url, options) {
    const listed = await listFolder(globalDir, url, options), models = await absentModels(globalDir);
    return [...listed, ...models.map(m => ({ path: m.path, url: url + m.path, size: null }))].sort((a, b) => a.path.localeCompare(b.path));
}
/** The path of the cached model `relative` (under cloud://home/user-commandagi/global), fetched if need be; null when it is not such a model or cannot be had. */
export async function globalModel({ relative, globalDir, cacheDir, origin = process.env.COMMANDAGI_HOSTED_ORIGIN || HOSTED, fetchImpl = fetch }) {
    const name = MODEL.exec(relative)?.[1];
    if (!name)
        return null;
    const code = await readFile(path.join(globalDir, 'devices', name, 'definition.tsx'), 'utf8').catch(() => '');
    const sha256 = pinnedModelSha(code);
    if (!sha256)
        return null;
    const file = path.join(cacheDir, 'global-models', `${sha256}.glb`);
    if (existsSync(file))
        return file;
    const res = await fetchImpl(`${origin}/global/${relative}`, { signal: AbortSignal.timeout(120_000) }).catch(() => null);
    if (!res?.ok)
        return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== sha256)
        return null;
    await mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    await writeFile(part, bytes);
    await rename(part, file);
    return file;
}
