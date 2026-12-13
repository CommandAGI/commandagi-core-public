/**
 * A CONNECTOR AS A SOURCE OF FILES (docs/namespace.md § connectors): the runtime half of the connector engine. It makes
 * the requests a connector document declares (`packages/domain/world/connectors.js` reads it), paced to the connector's
 * `rate`, and keeps each level's entries for its `cache` seconds. A listing is the API's answer now; a file's bytes are
 * read from where the API says they are, by Range; an archive's member is read through its central directory, by
 * Range. Nothing is copied. The api worker serves a `remote-connector` mount with it, and the local host a connector in
 * `host.mounts`.
 *
 *   createConnectorSource(doc, { id, fetch, cache?, credential?, allowsRedirect?, now?, sleep? })
 *     .list(path)        → [{ name, kind: 'file' | 'directory', size, fields }]   (`fields`: licence, author, source, title, credit)
 *     .stat(path)        → { name, kind, size, fields } | null
 *     .read(path, { offset?, length? }) → { body: Uint8Array | ReadableStream, size, offset, length, contentType, etag }
 *     .provenance(path)  → the fields of a folder or file: its own, else its folders', else the connector's
 *     .picture(path)     → { body, contentType, etag }: the source's own picture of it (its `picture` field), an image
 *
 * `cache` is { get(key) → string | null, put(key, value, ttlSeconds) } (the worker's KV; the host's memory); `credential`
 * gives the value of the connector's `<credential>` field (a service account's, docs/services.md) or null. A request
 * names us (`user-agent`) and goes only to the connector's base host and `hosts`; a redirect is followed only to an https
 * host `allowsRedirect` accepts, and never carries the credential to another host. An error says what failed in words,
 * with `code`: not_found, forbidden, unavailable, or connector (the document does not read).
 */
import { readConnector, levelFor, requestsOf, pagesAfter, nextPage, entriesOf, placeEntries, hereOf, childrenAt, entryAt, mergeFields, hostAllowed, zipEnd, zip64End, zipMembers, zipDataStart, zipEntries, ZIP_TAIL, CONNECTOR_LIST_MAX } from '../../domain/world/connectors.js';

export const CONNECTOR_AGENT = 'CommandAGI-connector/1 (+https://commandagi.com; hello@commandagi.com)';
/** The most bytes one listing's answer is read (a Hub metadata file is 3.6 MB gzip, 19.7 MB of JSON). */
export const ANSWER_MAX = 64 * 1024 * 1024;
/** The most bytes of a member a ranged read of a deflated member inflates to reach its part. */
const INFLATE_MAX = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** The most bytes a picture is read (a source's thumbnail is tens of kB; Sketchfab's largest is about 250 kB). */
export const PICTURE_MAX = 2 * 1024 * 1024;
/** The most pages one level follows by `Link: rel="next"`. */
const MAX_PAGES = 200;

const failure = (code, message) => Object.assign(Error(message), { code });

/**
 * Whether a redirect may be followed with no credential: https to a public host. A name of this machine or its
 * network (localhost, .local, .internal), a private, loopback, link-local or CGNAT IPv4 address and any IPv6 literal
 * are refused. The api worker passes core's `isPublicHttps`, the same rule.
 */
export function publicHttps(url) {
    if (url.protocol !== 'https:')
        return false;
    const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.includes(':'))
        return false;
    const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (!v4)
        return true;
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224);
}

/** One pacer per host in this process: two mounts of one source, and two connectors that read one host, share its rate. */
const pacers = new Map();
function pacerFor(host, rate, now, sleep) {
    let p = pacers.get(host);
    if (!p) {
        p = { next: 0, gap: 1000 / rate };
        pacers.set(host, p);
    }
    p.gap = Math.max(p.gap, 1000 / rate);
    return async () => {
        const t = now(), slot = Math.max(t, p.next);
        p.next = slot + p.gap;
        if (slot > t)
            await sleep(slot - t);
    };
}

const TYPES = { glb: 'model/gltf-binary', gltf: 'model/gltf+json', usdz: 'model/vnd.usdz+zip', usd: 'application/octet-stream', usda: 'text/plain; charset=utf-8', usdc: 'application/octet-stream', obj: 'text/plain; charset=utf-8', mtl: 'text/plain; charset=utf-8', fbx: 'application/octet-stream', blend: 'application/octet-stream', stl: 'model/stl', ply: 'application/octet-stream', bin: 'application/octet-stream', json: 'application/json', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ktx2: 'image/ktx2', hdr: 'image/vnd.radiance', exr: 'image/x-exr', zip: 'application/zip' };
export const contentTypeOf = name => TYPES[String(name).split('.').pop().toLowerCase()] ?? 'application/octet-stream';

/** A short, stable tag of a string (FNV-1a), for an ETag and a cache key: not a digest. */
function tag(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++)
        h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(36);
}

const dirname = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const basename = p => p.slice(p.lastIndexOf('/') + 1);
const norm = p => String(p ?? '').split('/').filter(Boolean).join('/');

async function gunzip(bytes) {
    if (typeof DecompressionStream !== 'function')
        throw failure('unavailable', 'this runtime cannot gunzip (no DecompressionStream)');
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

async function bytesOf(res, max) {
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > max)
        throw failure('unavailable', `the answer is ${declared} bytes, more than ${max}, the most a connector reads at once`);
    const b = new Uint8Array(await res.arrayBuffer());
    if (b.length > max)
        throw failure('unavailable', `the answer is ${b.length} bytes, more than ${max}, the most a connector reads at once`);
    return b;
}

/** What a refusing answer says of why, in at most 300 characters: a JSON error's message, else its text; never a page of HTML. */
async function reasonOf(res) {
    const text = (await res.text().catch(() => '')).slice(0, 4096);
    try {
        const j = JSON.parse(text);
        const m = j?.error?.message ?? (typeof j?.error === 'string' ? j.error : null) ?? j?.message ?? null;
        return typeof m === 'string' ? m.slice(0, 300) : null;
    }
    catch {
        return /^\s*</.test(text) ? null : text.trim().slice(0, 300) || null;
    }
}

/** The `rel="next"` url of an RFC 8288 Link header, or null. */
function nextLink(header) {
    for (const part of String(header ?? '').split(/,\s*(?=<)/)) {
        const m = /^<([^>]+)>\s*;(.*)$/.exec(part.trim());
        if (m && /rel="?next"?/.test(m[2]))
            return m[1];
    }
    return null;
}

/**
 * A connector document as a source of files. `id` names it in the cache (its address); `fetch` is the runtime's.
 */
export function createConnectorSource(doc, { id, fetch: fetchImpl = globalThis.fetch, cache = null, credential = async () => null, allowsRedirect = publicHttps, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), maxAnswer = ANSWER_MAX } = {}) {
    const c = readConnector(doc);
    const key = id ?? `${c.name}|${c.base}`;
    // A level is kept under its document too: a connector changed (a field added, a request) lists again, not from the day it kept.
    const levelKey = `${tag(key)}:${tag(JSON.stringify(doc))}`;
    // A rate holds for each host a request goes to: the API, and each host its bytes come from.
    const pace = host => pacerFor(host, c.rate, now, sleep)();
    const memory = new Map(); // cache key → { until, value }

    async function cached(k, make) {
        const held = memory.get(k);
        if (held && held.until > now())
            return held.value;
        const kept = cache ? await cache.get(k).catch(() => null) : null;
        if (typeof kept === 'string') {
            const value = JSON.parse(kept);
            memory.set(k, { until: now() + c.cache * 1000, value });
            return value;
        }
        const value = await make();
        memory.set(k, { until: now() + c.cache * 1000, value });
        if (cache)
            await cache.put(k, JSON.stringify(value), c.cache).catch(() => { });
        return value;
    }

    const credentialHosts = () => new Set((c.credential?.hosts ?? [new URL(c.base).hostname]).map(h => h.toLowerCase()));
    async function withCredential(url) {
        if (!c.credential)
            return { url, headers: {} };
        const u = new URL(url);
        if (!credentialHosts().has(u.hostname.toLowerCase()))
            return { url, headers: {} };
        const value = await credential(c.credential);
        if (!value) {
            if (c.credential.optional)
                return { url, headers: {} };
            throw failure('forbidden', `${c.name} needs the service account field ${c.credential.service}.${c.credential.field}, and none is set (docs/services.md)`);
        }
        if (c.credential.query) {
            u.searchParams.set(c.credential.query, value);
            return { url: u.href, headers: {} };
        }
        return { url, headers: { [c.credential.header]: `${c.credential.prefix ?? ''}${value}` } };
    }

    /** One request, paced, redirects followed by hand (never carrying the credential to another host). */
    async function request(url, { range = null, accept = '*/*' } = {}) {
        if (!hostAllowed(c, url))
            throw failure('forbidden', `${c.name} does not read from ${new URL(url).hostname}: it is not its base's host or one of its hosts`);
        await pace(new URL(url).hostname.toLowerCase());
        const signed = await withCredential(url);
        let target = signed.url, headers = { 'user-agent': CONNECTOR_AGENT, accept, ...signed.headers, ...(range ? { range } : {}) };
        const origin = new URL(url).hostname;
        for (let hops = 0;; hops++) {
            let res;
            try {
                res = await fetchImpl(target, { headers, redirect: 'manual' });
            }
            catch (e) {
                throw failure('unavailable', `${c.name} is unreachable: ${e?.message ?? e}`);
            }
            if ([301, 302, 303, 307, 308].includes(res.status)) {
                const loc = res.headers.get('location');
                if (!loc || hops >= MAX_REDIRECTS)
                    throw failure('unavailable', `${c.name} redirected ${hops + 1} times; the read stops`);
                const next = new URL(loc, target);
                if (next.protocol !== 'https:' || !allowsRedirect(next))
                    throw failure('forbidden', `${c.name} redirected to ${next.origin}, which a connector does not follow`);
                // The credential stays with the host it was given for.
                if (next.hostname !== origin)
                    headers = { 'user-agent': CONNECTOR_AGENT, accept, ...(range ? { range } : {}) };
                target = next.href;
                continue;
            }
            if (res.status === 404 || res.status === 410)
                throw failure('not_found', `${c.name} has no ${new URL(url).pathname}`);
            if (res.status === 416)
                throw failure('not_found', `${c.name}: the range is past the file's end`);
            if (!res.ok && res.status !== 206) {
                // The source's own words, when it says why (Google: "The download quota for this file has been exceeded").
                const said = await reasonOf(res);
                const why = said ? `: ${said}` : '';
                if (res.status === 429)
                    throw failure('unavailable', `${c.name} says too many requests (429)${why}; a connector does not retry: ask again later`);
                if (res.status === 401 || res.status === 403)
                    throw failure('forbidden', `${c.name} refused the request (${res.status})${why}`);
                throw failure('unavailable', `${c.name} answered ${res.status}${why}`);
            }
            return res;
        }
    }

    async function answer(url, decode) {
        const res = await request(url, { accept: 'application/json' });
        let bytes = await bytesOf(res, maxAnswer);
        if (decode === 'gzip-json' && bytes[0] === 0x1f && bytes[1] === 0x8b)
            bytes = await gunzip(bytes);
        try {
            return { value: JSON.parse(new TextDecoder().decode(bytes)), next: nextLink(res.headers.get('link')) };
        }
        catch {
            throw failure('unavailable', `${c.name}'s answer to ${new URL(url).pathname} is not JSON`);
        }
    }

    /** A level's entries and its `<here>` fields: made once per `cache` seconds, from every page of its answers. */
    function levelOf(at) {
        return cached(`connector:${levelKey}:level:${at.base}`, async () => {
            let level = at;
            if (level.folder.usesId && level.base) {
                const own = await entryOf(level.base);
                if (!own?.id)
                    throw failure('not_found', `${c.name} has no folder ${level.base}`);
                level = { ...level, id: own.id };
            }
            const requests = requestsOf(c, level);
            const answers = {};
            for (const r of requests.filter(r => r.as !== '$'))
                answers[r.as] = (await answer(r.url, r.decode)).value;
            const main = requests.find(r => r.as === '$');
            if (!main)
                return { entries: entriesOf(c, level, answers), here: hereOf(c, level, answers) };
            const first = await answer(main.url, main.decode);
            const entries = entriesOf(c, level, { ...answers, $: first.value });
            const more = [];
            if (level.folder.page === 'link')
                for (let next = first.next; next;) {
                    const u = new URL(next, main.url);
                    if (!hostAllowed(c, u.href))
                        throw failure('unavailable', `${c.name}'s next page is on ${u.hostname}; the listing is not shown in part`);
                    const page = await answer(u.href, main.decode);
                    more.push(page.value);
                    next = page.next;
                    if (more.length >= MAX_PAGES)
                        throw failure('unavailable', `${c.name}: ${level.base || '/'} has more than ${MAX_PAGES} pages; it is not shown in part`);
                }
            else if (level.folder.next)
                for (let next = nextPage(c, level, main.url, first.value); next;) {
                    const page = await answer(next, main.decode);
                    more.push(page.value);
                    if (more.length >= MAX_PAGES)
                        throw failure('unavailable', `${c.name}: ${level.base || '/'} has more than ${MAX_PAGES} pages; it is not shown in part`);
                    next = nextPage(c, level, next, page.value);
                }
            else
                for (const url of pagesAfter(c, level, main.url, first.value))
                    more.push((await answer(url, main.decode)).value);
            const placed = new Map();
            placeEntries(entries, placed);
            for (const page of more)
                entries.push(...placeEntries(entriesOf(c, level, { ...answers, $: page }), placed));
            if (entries.length > CONNECTOR_LIST_MAX)
                throw failure('unavailable', `${c.name}: ${level.base || '/'} holds more than ${CONNECTOR_LIST_MAX} entries, the most a listing shows; it is not shown in part`);
            return { entries, here: hereOf(c, level, { ...answers, $: first.value }) };
        });
    }

    /** An archive's members, from its central directory read by Range (kept as a level is). */
    function membersOf(zip) {
        return cached(`connector:${tag(key)}:zip:${tag(zip)}`, async () => {
            const tailRes = await request(zip, { range: `bytes=-${ZIP_TAIL}` });
            const total = Number(/\/(\d+)$/.exec(tailRes.headers.get('content-range') ?? '')?.[1]);
            const tail = await bytesOf(tailRes, ZIP_TAIL + 1024);
            if (tailRes.status !== 206 || !Number.isFinite(total))
                throw failure('unavailable', `${c.name} does not answer a range of ${basename(new URL(zip).pathname)}, so its members cannot be read one by one`);
            let end = zipEnd(tail, total);
            if (end.zip64 !== undefined)
                end = zip64End(await bytesOf(await request(zip, { range: `bytes=${end.zip64}-${end.zip64 + 55}` }), 1024));
            if (end.size > 32 * 1024 * 1024)
                throw failure('unavailable', `${basename(new URL(zip).pathname)}'s central directory is ${end.size} bytes; a connector reads at most 32 MB of it`);
            const cd = end.size ? await bytesOf(await request(zip, { range: `bytes=${end.offset}-${end.offset + end.size - 1}` }), end.size + 1024) : new Uint8Array(0);
            const members = zipMembers(cd);
            if (members.length > CONNECTOR_LIST_MAX)
                throw failure('unavailable', `${basename(new URL(zip).pathname)} holds more than ${CONNECTOR_LIST_MAX} members; it is not shown in part`);
            return members.map(({ name, method, size, csize, local, flags }) => ({ name, method, size, csize, local, flags }));
        });
    }

    /** The entries below the folder `path` and where they are: a level's, or an archive's members under a zip folder. */
    async function entriesAt(path) {
        const p = norm(path);
        const level = levelFor(c, p);
        if (!level)
            throw failure('not_found', `${c.name} lists nothing at ${p || '/'}`);
        const { entries } = await levelOf(level);
        const zipDir = entries.find(e => e.kind === 'dir' && e.zip && (level.under === e.path || level.under.startsWith(`${e.path}/`)));
        if (zipDir)
            return { entries: zipEntries(await membersOf(zipDir.zip), zipDir.zip), under: level.under.slice(zipDir.path.length).replace(/^\//, '') };
        return { entries, under: level.under };
    }

    const fieldMemo = new Map();
    /** A folder's or file's fields: the connector's, then each folder's on the way (its entry, its level's <here>), then its own. */
    function provenance(path) {
        const p = norm(path);
        if (!p)
            return Promise.resolve(c.fields);
        const held = fieldMemo.get(p);
        if (held && held.until > now())
            return held.value;
        const value = (async () => {
            const up = await provenance(dirname(p));
            let own = {};
            try {
                const { entries, under } = await entriesAt(dirname(p));
                own = entryAt(entries, [under, basename(p)].filter(Boolean).join('/'))?.fields ?? {};
            }
            catch (e) {
                if (e.code !== 'not_found')
                    throw e;
            }
            const level = levelFor(c, p);
            const here = level && level.base === p && Object.keys(level.folder.here).length ? (await levelOf(level)).here : {};
            return mergeFields(up, own, here);
        })();
        fieldMemo.set(p, { until: now() + c.cache * 1000, value });
        value.catch(() => fieldMemo.delete(p));
        return value;
    }

    async function list(path) {
        const p = norm(path);
        const { entries, under } = await entriesAt(p);
        const kids = childrenAt(entries, under);
        if (!kids)
            throw failure('not_found', `${c.name} has no folder ${p || '/'}`);
        const base = await provenance(p);
        // `title`: the entry's own (an object's name, a model's label), not one it inherits from its folder.
        return kids.map(k => ({ name: k.name, kind: k.kind === 'dir' ? 'directory' : 'file', size: k.size, ...(k.entry?.fields?.title ? { title: k.entry.fields.title } : {}), fields: mergeFields(base, k.entry?.fields) }));
    }

    async function entryOf(path) {
        const p = norm(path);
        const { entries, under } = await entriesAt(dirname(p));
        const e = entryAt(entries, [under, basename(p)].filter(Boolean).join('/'));
        if (e)
            return e;
        if (childrenAt(entries, [under, basename(p)].filter(Boolean).join('/')))
            return { path: p, kind: 'dir', size: 0, fields: {} };
        return null;
    }

    async function stat(path) {
        const p = norm(path);
        if (!p)
            return { name: '', kind: 'directory', size: 0, fields: c.fields };
        let e;
        try {
            e = await entryOf(p);
        }
        catch (err) {
            if (err.code === 'not_found')
                return null;
            throw err;
        }
        if (!e)
            return null;
        return { name: basename(p), kind: e.kind === 'dir' ? 'directory' : 'file', size: e.size, fields: await provenance(p) };
    }

    const rangeOf = (offset, length) => (offset || length !== undefined ? `bytes=${offset ?? 0}-${length !== undefined ? (offset ?? 0) + length - 1 : ''}` : null);

    async function readUrl(url, name, offset, length) {
        const res = await request(url, { range: rangeOf(offset, length) });
        const etag = `"c-${tag(url)}"`;
        if (res.status === 206) {
            const body = new Uint8Array(await res.arrayBuffer());
            const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
            return { body, size: Number.isFinite(total) ? total : (offset ?? 0) + body.length, offset: offset ?? 0, length: body.length, contentType: contentTypeOf(name), etag };
        }
        const declared = Number(res.headers.get('content-length'));
        if ((offset || length !== undefined) || !Number.isFinite(declared) || !res.body) {
            // The source gave the whole file to a ranged read (or no length): the part is cut from it.
            const all = new Uint8Array(await res.arrayBuffer());
            const from = Math.min(offset ?? 0, all.length), to = length !== undefined ? Math.min(all.length, from + length) : all.length;
            return { body: all.subarray(from, to), size: all.length, offset: from, length: to - from, contentType: contentTypeOf(name), etag };
        }
        return { body: res.body, size: declared, offset: 0, length: declared, contentType: contentTypeOf(name), etag };
    }

    async function readMember(zip, member, offset, length) {
        const m = (await membersOf(zip)).find(x => x.name === member);
        if (!m)
            throw failure('not_found', `${basename(new URL(zip).pathname)} has no member ${member}`);
        const header = new Uint8Array(await (await request(zip, { range: `bytes=${m.local}-${m.local + 29}` })).arrayBuffer());
        const start = zipDataStart(header, m);
        const etag = `"c-${tag(`${zip}#${member}`)}"`;
        const from = Math.min(offset ?? 0, m.size), to = length !== undefined ? Math.min(m.size, from + length) : m.size;
        if (m.method === 0) {
            if (to <= from)
                return { body: new Uint8Array(0), size: m.size, offset: from, length: 0, contentType: contentTypeOf(member), etag };
            const res = await request(zip, { range: `bytes=${start + from}-${start + to - 1}` });
            const body = new Uint8Array(await res.arrayBuffer());
            return { body, size: m.size, offset: from, length: body.length, contentType: contentTypeOf(member), etag };
        }
        if (typeof DecompressionStream !== 'function')
            throw failure('unavailable', 'this runtime cannot inflate a member (no DecompressionStream)');
        const res = await request(zip, { range: `bytes=${start}-${start + m.csize - 1}` });
        const inflated = res.body.pipeThrough(new DecompressionStream('deflate-raw'));
        if (!offset && length === undefined)
            return { body: inflated, size: m.size, offset: 0, length: m.size, contentType: contentTypeOf(member), etag };
        // A part of a deflated member: inflated from its start until the part is reached, the rest not read.
        if (to > INFLATE_MAX)
            throw failure('unavailable', `${member}: a part ${to} bytes in is past what a connector inflates to reach it (${INFLATE_MAX})`);
        const out = new Uint8Array(to - from);
        let seen = 0, put = 0;
        const reader = inflated.getReader();
        while (put < out.length) {
            const { value, done } = await reader.read();
            if (done)
                break;
            const a = Math.max(from - seen, 0), b = Math.min(value.length, to - seen);
            if (b > a) {
                out.set(value.subarray(a, b), put);
                put += b - a;
            }
            seen += value.length;
        }
        await reader.cancel().catch(() => { });
        return { body: out.subarray(0, put), size: m.size, offset: from, length: put, contentType: contentTypeOf(member), etag };
    }

    async function read(path, { offset, length } = {}) {
        const p = norm(path);
        const e = await entryOf(p);
        if (!e || e.kind === 'dir')
            throw failure('not_found', `${c.name} has no file ${p}`);
        return e.url ? readUrl(e.url, basename(p), offset, length) : readMember(e.zip, e.member, offset, length);
    }

    /** The source's own picture of a folder or file: its `picture` field, read whole from a declared host. Not an image: refused. */
    async function picture(path) {
        const url = (await provenance(path)).picture;
        if (!url)
            throw failure('not_found', `${c.name} has no picture of ${norm(path) || '/'}`);
        const res = await request(url, { accept: 'image/*' });
        const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (!/^image\/[a-z0-9.+-]+$/.test(type) || type === 'image/svg+xml')
            throw failure('unavailable', `${c.name}'s picture of ${norm(path)} is not an image (${type || 'no type'})`);
        const body = await bytesOf(res, PICTURE_MAX);
        return { body, contentType: type, etag: `"p-${tag(url)}"` };
    }

    return { connector: c, list, stat, read, provenance, picture, entryOf };
}
