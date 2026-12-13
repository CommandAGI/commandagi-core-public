/**
 * Fetches the pinned speech model (src/model.js) once, each file checked against its sha256. The bundler copies the
 * files into dist-apps/speech/models/, so the page loads them from its own origin (its Content-Security-Policy allows
 * no other) and audio never leaves the page.
 *
 * Also the clip the dictation journey plays as the microphone: JFK's 1961 inaugural address (public domain), from the
 * Transformers.js docs dataset.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL } from './src/model.js';

export { MODEL };

export const SAMPLE = {
    url: 'https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/542437c29cc5273cfd29e25c77696f2b349badd7/jfk.wav',
    sha256: 'aa81c2552465568567e670f3823117e633900d16bd6202346a72f3c8464c74c8',
    words: 'and so my fellow Americans, ask not what your country can do for you',
};
/** Where fetched files are kept between bundles (git-ignored). */
export const CACHE = fileURLToPath(new URL('./models/', import.meta.url));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

async function fetchPinned(url, digest, file) {
    const held = await readFile(file).catch(() => null);
    if (held && sha256(held) === digest)
        return file;
    const res = await fetch(url);
    if (!res.ok)
        throw Error(`${url}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (sha256(buf) !== digest)
        throw Error(`${url}: sha256 ${sha256(buf)}, pinned ${digest}`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file + '.part', buf);
    await rename(file + '.part', file);
    return file;
}
/** The model's folder (CACHE/<id>/), every file present and checked; fetches what is missing. */
export async function speechModel(cache = CACHE) {
    const dir = path.join(cache, MODEL.id);
    for (const [name, digest] of Object.entries(MODEL.files))
        await fetchPinned(`https://huggingface.co/${MODEL.id}/resolve/${MODEL.revision}/${name}`, digest, path.join(dir, name));
    return dir;
}
/** The journey's microphone clip, checked; fetched once. */
export const speechSample = (cache = CACHE) => fetchPinned(SAMPLE.url, SAMPLE.sha256, path.join(cache, 'jfk.wav'));
