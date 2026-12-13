/**
 * THE PLACED FILES OF A REQUEST TO THE LOCAL 3D SERVICE, SENT BY REFERENCE (docs/formats.md § a 3D document as it is
 * built). An assembly's request carries every STEP or IGES file it places, and they are megabytes each: the exocortex
 * helmet places 63 distinct files of 79 MB, over the 64 MiB the service reads in one request. So each such file goes
 * by its sha256 (and its address, when it has one), and the service reads it from this reader on loopback
 * (`partsFrom`, eval/src/parts-by-address.ts): once per distinct file, and never again while the service keeps it by
 * that sha256. A request stays small however large the files it places are, and an unchanged file is read once.
 *
 * The reader serves only what a request in flight names, under a bearer made here and held in memory: the text a
 * caller sent (by its sha256), or a `local://` file of this host that a page named by its address alone (`resolve`,
 * which refuses an address outside this host's drives). The service checks that the bytes hash to the sha256 named.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const EXACT = new Set(['step', 'iges']);
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * { offer(params) → Promise<{ params, release(), named }>, texts(params), close() }. `resolve(address)` → the bytes of a file of this
 * host by its address, or null (none: a part that names an address without its text is sent as it is).
 */
export function createPartReader({ resolve = null } = {}) {
    const grant = randomBytes(32).toString('hex');
    // What the requests in flight name: text by sha256, and addresses read through `resolve`, each with its count.
    const held = new Map(), addresses = new Map();
    let server = null, listening = null;
    const allowed = req => {
        const got = Buffer.from(String(req.headers.authorization ?? '')), want = Buffer.from(`Bearer ${grant}`);
        return got.length === want.length && timingSafeEqual(got, want);
    };
    async function answer(req, res) {
        const q = new URL(req.url, 'http://loopback').searchParams;
        const sha256 = q.get('sha256') ?? '', address = q.get('address') ?? '';
        const send = (code, body) => { res.writeHead(code, { 'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream' }); res.end(body); };
        if (!allowed(req))
            return send(401, JSON.stringify({ error: 'unauthorized' }));
        const text = held.get(sha256)?.bytes;
        if (text)
            return send(200, text);
        if (addresses.has(address) && resolve) {
            const bytes = await resolve(address).catch(e => { send(404, JSON.stringify({ error: e.message })); return undefined; });
            if (bytes === undefined)
                return;
            return bytes ? send(200, Buffer.from(bytes)) : send(404, JSON.stringify({ error: `${address}: there is no such file` }));
        }
        return send(404, JSON.stringify({ error: 'no request in flight names this file' }));
    }
    function url() {
        listening ??= new Promise((ok, fail) => {
            server = http.createServer((req, res) => { answer(req, res).catch(e => { res.writeHead(500); res.end(JSON.stringify({ error: e.message })); }); });
            server.on('error', fail);
            server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${server.address().port}/`));
            // A reader that serves nobody does not keep the process alive.
            server.unref();
        });
        return listening;
    }
    const take = (map, key, value) => { const at = map.get(key); if (at) at.users++; else map.set(key, { users: 1, ...value }); };
    const drop = (map, key) => { const at = map.get(key); if (at && --at.users === 0) map.delete(key); };
    return {
        /**
         * `params` with each placed STEP or IGES file named by its sha256 (and its address) in place of its text, and
         * `partsFrom` this reader. `named`: the addresses the caller gave (the answer's `versions` keeps only those).
         * `release()` ends what this request may read. Params that place no such file are given back as they are.
         */
        async offer(params) {
            if (!plain(params) || !plain(params.parts))
                return { params, release() { }, named: null };
            const parts = {}, mine = [], theirs = [], named = new Set();
            for (const [key, part] of Object.entries(params.parts)) {
                if (!plain(part) || !EXACT.has(part.format)) {
                    parts[key] = part;
                    continue;
                }
                if (typeof part.address === 'string')
                    named.add(part.address);
                if (typeof part.data === 'string') {
                    const bytes = Buffer.from(part.data, 'utf8'), sha256 = sha256Of(bytes);
                    take(held, sha256, { bytes });
                    mine.push(sha256);
                    parts[key] = { format: part.format, address: part.address ?? `sha256:${sha256}`, sha256 };
                }
                else if (typeof part.address === 'string' && typeof part.sha256 === 'string' && resolve) {
                    take(addresses, part.address, {});
                    theirs.push(part.address);
                    parts[key] = { format: part.format, address: part.address, sha256: part.sha256 };
                }
                else
                    parts[key] = part;
            }
            if (!mine.length && !theirs.length)
                return { params, release() { }, named };
            let released = false;
            return {
                params: { ...params, parts, partsFrom: { url: await url(), grant } },
                named,
                release() {
                    if (released)
                        return;
                    released = true;
                    for (const s of mine)
                        drop(held, s);
                    for (const a of theirs)
                        drop(addresses, a);
                },
            };
        },
        /** `params` with each file named by its `local://` address alone given its text: for a service off loopback. */
        texts: params => withPartTexts(params, resolve),
        close() {
            server?.close();
            server = null;
            listening = null;
        },
    };
}

/**
 * `params` with each placed file named by its `local://` address alone given its text again (`resolve`), for a place
 * that cannot read this host: the cloud's.
 */
export async function withPartTexts(params, resolve) {
    if (!resolve || !plain(params) || !plain(params.parts))
        return params;
    const parts = {};
    for (const [key, part] of Object.entries(params.parts))
        parts[key] = plain(part) && EXACT.has(part.format) && typeof part.data !== 'string' && String(part.address ?? '').startsWith('local://')
            ? { ...part, data: Buffer.from(await resolve(part.address)).toString('utf8') }
            : part;
    return { ...params, parts };
}

/** Whether `url` is a service on this computer's loopback, which can read this computer's part reader. */
export const onLoopback = url => {
    try {
        return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
    }
    catch {
        return false;
    }
};
