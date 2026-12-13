/**
 * The photoreal ground's files on this computer (docs/worlds-and-runs.md § the Matrix's photoreal ground): the 3D app's
 * viewer asks its own origin for `GET /platform/v1/matrix/ground/<source>/<key>` (NAIP imagery, 3DEP elevation, OSM
 * buildings, 3DEP LiDAR files), the path the hosted workbench forwards to the api worker's route of the same name. This
 * host answers those itself, signed in or not: from its disk cache (`<user>/cache/ground/<source>/<key>`, the source's
 * file unchanged), else from the source when its daily budget allows. The sources, their URLs and their limits are
 * geo-core's (`ground-sources.ts`, read as TypeScript by Node's own type stripping), so this host and the worker name
 * the same requests.
 *
 * Trees are derived here, signed in or not, by the function the api worker runs (geo-core `trees-tile.ts`): the newest
 * 3DEP LiDAR survey with points over the tile, else Meta and WRI's canopy height, else OSM's woods, each tile stored as
 * a file of the cache and carrying its source, date and kind. The TypeScript is read by Node's own type stripping and
 * laz-perf, the LAZ decoder, from the 3D design service's folder or the api worker's: a host with neither answers 503
 * and says so. Filled buildings merge Overture's extracts the platform's R2 holds, so a `buildings` or
 * `overture-buildings` path goes on to the platform door.
 *
 * An imagery tile says when its picture is from, as the api worker's door does: `X-Ground-Date` (its catalog's date
 * for the tile, asked through this door: NAIP's frames, SWISSIMAGE's division; else the source's year or range) and,
 * for GSI, which dates no tile, `X-Ground-Published` (its `Last-Modified`, kept as the cached file's mtime).
 *
 * Captured places (`splats/<capture>/<file>`) are ours, not an upstream's: this host serves them from the checkout's
 * capture folders (`assets/matrix/captures/`, written by scripts/workbench/matrix-capture.mjs), the façade sets in them
 * too (`facades/facades.json` and its JPEGs; only the files geo-core `CAPTURE_FILE` names),
 * and a host without that folder sends the path on to the platform.
 *
 * An OSM tile (buildings, water and structures, land cover) is read from our own extract first, at the platform door
 * (`?from=extract`: Geofabrik's daily PBF tiled and published to R2, scripts/workbench/matrix-osm-extract.mjs), and only
 * a tile not extracted asks the public Overpass instances, each in turn. Both are cached here with the tile's
 * `provenance` (who gave it, ODbL's credit, the data's date); `X-Ground-Answered-By` says which.
 *
 * An upstream that does not answer this computer (Overpass refused this machine's address on 2026-11-03, while it
 * answered the api worker) is not the end: the request goes on to the platform door (`platform`), whose answer, from its
 * own cache or its own fetch, is the answer. Nothing is cached here from it, and its headers say which source it is.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { decodePng } from '../../domain/world/protocols/screen-frames.js';
import { readTypeScriptSiblings } from './ts-siblings.mjs';
import { coreRoot, repoRoot } from './paths.mjs';

readTypeScriptSiblings();
const { PENDING_HEADER, PENDING_KEPT_MS, PendingAnswers, pendingAnswer } = await import('../../domain/geo-core/src/pending-answer.js');

const PREFIX = '/platform/v1/matrix/ground/';
/**
 * A request with `PENDING_HEADER: ok` can wait: a file not answered within `PENDING_ANSWER_MS` is answered 202, its fetch
 * goes on, and the viewer asks again. geo-core's pending-answer holds the protocol, the api worker's door uses it too.
 */
/**
 * Building tiles this host asks the platform to fill at once for waiting viewers (the prefetch's pool is beside it). At
 * 12 the harbour's 220 tiles in view stood at 45.8 s of a cold ride; at 32, at 32.2 s and 36.4 s (2026-11-08, r2 to r4).
 */
const PLATFORM_FILLS_AT_ONCE = 32;
const PREFETCH = `${PREFIX}prefetch`;
/** A viewer's tile it has not asked for this long is no longer one its camera draws: it fills after the fresh ones. */
const FILL_STALE_MS = 6_000;
/** The sources only the platform serves (geo-core ground-sources.ts: BUILDINGS_SOURCE, OVERTURE_BUILDINGS_SOURCE). */
const PLATFORMS = ['buildings', 'overture-buildings'];
/** Where a checkout's laz-perf is: the 3D design service's folder, an env override, or an enclosing worker package. */
const LAZ_PERF_FROM = [
    process.env.COMMANDAGI_LAZ_PERF_FROM,
    path.join(coreRoot, 'packages', 'applets', '3d-design', ['e', 'v', 'a', 'l'].join(''), 'package.json'),
    path.join(repoRoot, 'deployments', 'platform', 'cloudflare', 'api-worker', 'package.json'),
].filter(Boolean);
const CAPTURES = path.join(repoRoot, 'working', 'home+user-commandagi+assets', 'matrix', 'captures');
const USER_AGENT = 'CommandAGI-Matrix/1 (+https://commandagi.com; the Matrix\'s photoreal ground)';
let sources = null;
/** Each geo-core import registers the sibling hook first, so a host whose Node cannot read TypeScript still starts. */
const load = () => (readTypeScriptSiblings(), sources ??= import('../../domain/geo-core/src/ground-sources.ts'));
let prefetchModule = null;
/** geo-core's region-prefetch.ts (its siblings by `.js` names, as trees-tile.ts). */
const loadPrefetch = () => (readTypeScriptSiblings(), prefetchModule ??= import('../../domain/geo-core/src/region-prefetch.ts'));
let treesModule = null;
/** geo-core's trees-tile.ts, which imports its siblings by `.js` names: ts-siblings.mjs resolves them to the TypeScript. */
const loadTrees = () => (readTypeScriptSiblings(), treesModule ??= import('../../domain/geo-core/src/trees-tile.ts'));
let heightsCode = null;
/** geo-core's heights-code.ts: a 3DEP tile's heights coded in centimetres (`3dep-cm`), a terrarium tile's in decimetres (`terrarium-dm`). */
const loadHeightsCode = () => (readTypeScriptSiblings(), heightsCode ??= import('../../domain/geo-core/src/heights-code.ts'));
let simplify = null;
/** geo-core's features-simplify.ts: a features tile at the detail its water masks read (the `osm-water` source). */
const loadSimplify = () => (readTypeScriptSiblings(), simplify ??= import('../../domain/geo-core/src/features-simplify.ts'));
let laz = null;
/** The LAZ decoder over laz-perf's Node build, loaded once. `LazPerf` is canopy.ts's `lazDecoderOf` over it. */
async function loadLaz() {
    if (laz) return laz;
    for (const from of LAZ_PERF_FROM) {
        let found;
        try { found = createRequire(from).resolve('laz-perf'); } catch { continue; }
        const { createLazPerf } = createRequire(from)(found);
        const canopy = await import('../../domain/geo-core/src/canopy.ts');
        return (laz = canopy.lazDecoderOf(await createLazPerf()));
    }
    throw new Error('laz-perf is not installed: run `npm install` in the 3D design service folder, or `pnpm install` in the checkout');
}

/**
 * `platform(req, res, pathname)`: the platform door (account.mjs handle), for a file whose upstream does not answer here.
 * `extract(pathname)` → bytes | null: an OSM tile from our extract (the platform door's `?from=extract`), read before Overpass.
 * `fromPlatform(pathname)` → `{ ok, cache? }`: a file only the platform serves (a filled buildings tile), asked of its door so
 * its cache holds it before the viewer asks (the prefetch).
 */
export function createGroundTiles({ userDir, fetch: doFetch = globalThis.fetch, budget = null, now = () => Date.now(), capturesDir = CAPTURES, decodeLaz = null, platform = null, extract = null, fromPlatform = null }) {
    const root = path.join(userDir, 'cache', 'ground');
    const send = (res, status, body, headers = {}) => { res.writeHead(status, headers); res.end(body); };
    const json = (res, status, error) => send(res, status, JSON.stringify({ error }), { 'Content-Type': 'application/json' });
    let limited = null;
    const take = async (g, id, day) => budget ? budget.take(id, day) : (limited ??= g.limitedSourceBudget()).take(id, day);
    /** One file of a source: this host's disk cache, else the source when its daily budget allows (and then the cache). */
    const obtain = async (g, source, key) => {
        const file = path.join(root, source.id, source.id === g.USGS_LIDAR_SOURCE.id ? key : `${key}.${source.ext}`);
        if (!file.startsWith(root + path.sep))
            return { ok: false, status: 400, error: 'a key outside the cache' };
        const cached = await readFile(file).catch(() => null);
        // A trees tile whose made-up shrubs are not placed as they are now is made again (geo-core `shrubsCurrent`).
        if (cached && !(source.id === g.TREES_SOURCE.id && !(await treesCurrent(cached))))
            return { ok: true, bytes: cached, cache: 'HIT' };
        // A tile of trees is made here from the files of the other sources; the rest are the source's own.
        if (source.id === g.TREES_SOURCE.id) {
            const made = await deriveTrees(g, key);
            if (!made.ok)
                return made;
            await store(file, made.bytes);
            return { ok: true, bytes: made.bytes, cache: 'MISS' };
        }
        // A 3DEP tile in centimetres is coded here from the 3DEP TIFF (obtained, so cached and budgeted as 3DEP).
        if (source.id === g.DEP3_CM_SOURCE.id) {
            const tiff = await obtain(g, g.DEP3_SOURCE, key);
            if (!tiff.ok)
                return tiff;
            const code = (await loadHeightsCode()).codeDep3Tiff(tiff.bytes);
            if (!code)
                return { ok: false, status: 404, error: `${source.id} ${key}: 3DEP holds no heights here` };
            const bytes = Buffer.from(code.buffer, code.byteOffset, code.byteLength);
            await store(file, bytes);
            return { ok: true, bytes, cache: 'MISS' };
        }
        // A terrarium tile in decimetres is coded here from the terrarium PNG (cached and budgeted as `terrarium`).
        if (source.id === g.TERRARIUM_DM_SOURCE.id) {
            const png = await obtainTerrarium(key);
            if (!png.ok)
                return png;
            let image;
            try { image = decodePng(png.bytes, inflateSync); }
            catch (e) { return { ok: false, status: 502, error: `${source.id} ${key}: the terrarium file is not a tile (${e.message})` }; }
            const code = (await loadHeightsCode()).codeTerrarium(image.data, image.width);
            const bytes = Buffer.from(code.buffer, code.byteOffset, code.byteLength);
            await store(file, bytes);
            return { ok: true, bytes, cache: 'MISS' };
        }
        // The features a viewer's water masks read, simplified to their cells at each ask from the features tile (cached as that).
        if (source.id === g.OSM_WATER_SOURCE.id) {
            const features = await obtain(g, g.OSM_FEATURES_SOURCE, key);
            if (!features.ok)
                return features;
            const [z, x, y] = key.split('/').map(Number);
            let answer;
            try { answer = JSON.parse(features.bytes.toString()); }
            catch { return { ok: false, status: 502, error: `${source.id} ${key}: the features tile is not JSON` }; }
            const bytes = Buffer.from(JSON.stringify((await loadSimplify()).simplifyFeatures(answer, { z, x, y })));
            return { ok: true, bytes, cache: features.cache, ...(features.answeredBy ? { answeredBy: features.answeredBy } : {}) };
        }
        if (g.isOsmSource(source))
            return obtainOsm(g, source, key, file);
        if (!(await take(g, source.id, new Date(now()).toISOString().slice(0, 10))))
            return { ok: false, status: 429, error: `the daily budget of ${source.id} is spent` };
        const r = await g.fetchGroundUpstream(source, key, doFetch, { headers: { 'user-agent': USER_AGENT } }).catch(e => ({ ok: false, status: 0, error: e }));
        if (!r.ok)
            return { ok: false, status: 502, upstream: r.status || undefined, refused: !r.status || r.status === 429 || r.status >= 500, error: `${source.id} ${key}: ${r.status ? `HTTP ${r.status}` : r.error?.message}` };
        // An image service that fails answers 200 with a JSON or XML error: not a tile, and not cached.
        if ((source.ext === 'jpg' || source.ext === 'tif') && !(r.headers?.get?.('content-type') ?? 'image/').startsWith('image/'))
            return { ok: false, status: 502, error: `${source.id} ${key}: the upstream answered with an error, not a file` };
        const bytes = Buffer.from(await r.arrayBuffer());
        if (source.ext === 'json' && !bytes.subarray(0, 200).toString().trimStart().startsWith('{'))
            return { ok: false, status: 502, error: `${source.id} ${key}: the upstream answered with something other than JSON` };
        await store(file, bytes);
        if (source.layer === 'imagery') {
            // A mirror keeps the source's time (as `curl -R` does): an imagery file's mtime is its `Last-Modified`. Setting
            // it moves the ctime to now, so a file whose mtime is before its ctime carries the source's day; one the
            // source sent no time for keeps mtime = ctime, and no day is claimed for it.
            const lm = Date.parse(r.headers?.get?.('last-modified') ?? '');
            if (Number.isFinite(lm)) await utimes(file, new Date(lm), new Date(lm)).catch(() => {});
        }
        return { ok: true, bytes, cache: 'MISS' };
    };
    /**
     * An imagery file's provenance, as the api worker's door gives it: the date its catalog gives the tile (asked through
     * this door, so cached and budgeted), else the source's vintage; and, for a source that dates no tile (GSI), the day it
     * published the file (the cached file's mtime, its `Last-Modified`).
     */
    const imageryProvenanceOf = async (g, source, key) => {
        const frames = g.imageryFramesSource(source);
        let frame = null;
        if (frames) {
            const answer = await obtain(g, frames, key).catch(() => null);
            if (answer?.ok) {
                try { frame = g.imageryFrame(source, JSON.parse(answer.bytes.toString())); }
                catch { frame = null; }
            }
        }
        let published;
        if (!frames && !source.vintage) {
            const s = await stat(path.join(root, source.id, `${key}.${source.ext}`)).catch(() => null);
            if (s && s.ctimeMs - s.mtimeMs > 1000) published = new Date(s.mtimeMs).toISOString().slice(0, 10);
        }
        return g.imageryProvenance(source, frame, published);
    };
    /**
     * An OSM tile not in the cache: our extract (`extract`, the platform door's `?from=extract`), else each Overpass
     * instance in turn (geo-core `OVERPASS_INSTANCES`), the first Overpass JSON answer kept with its provenance. Either
     * is cached here as the tile; `answeredBy` says which gave it. When no instance answers, the tile is `refused`, and
     * the platform door is asked (its own extract, cache or Overpass, from its own address).
     */
    const obtainOsm = async (g, source, key, file) => {
        const pathname = g.groundDoorPath(source, key);
        const ours = extract ? await extract(pathname).catch(() => null) : null;
        if (ours) {
            await store(file, ours);
            return { ok: true, bytes: ours, cache: 'MISS', answeredBy: 'extract' };
        }
        if (!(await take(g, source.id, new Date(now()).toISOString().slice(0, 10))))
            return { ok: false, status: 429, error: `the daily budget of ${source.id} is spent` };
        const failures = [];
        for (const url of g.overpassUrls(source, key)) {
            const host = new URL(url).host;
            const r = await doFetch(url, { headers: { 'user-agent': USER_AGENT } }).catch(e => ({ ok: false, status: 0, error: e }));
            if (!r.ok) {
                failures.push(`${host}: ${r.status ? `HTTP ${r.status}` : r.error?.message}`);
                continue;
            }
            const proven = g.provenOverpassAnswer(source, url, await r.text());
            if (!proven) {
                failures.push(`${host}: not an Overpass answer (busy?)`);
                continue;
            }
            const bytes = Buffer.from(proven);
            await store(file, bytes);
            return { ok: true, bytes, cache: 'MISS', answeredBy: `overpass:${host}` };
        }
        return { ok: false, status: 502, refused: true, error: `${source.id} ${key}: no Overpass instance answered (${failures.join('; ')})` };
    };
    /** Written whole, then renamed: a reader never sees half a file. */
    const store = async (file, bytes) => {
        await mkdir(path.dirname(file), { recursive: true });
        const part = `${file}.${process.pid}.part`;
        await writeFile(part, bytes);
        await rename(part, file).catch(() => {});
    };
    /**
     * A terrarium tile's PNG: from the elevation door's own cache (./terrain-tiles.mjs, `<user>/cache/terrain/terrarium/`),
     * else from AWS when the `terrarium` budget allows, and then kept there.
     */
    const obtainTerrarium = async key => {
        const file = path.join(userDir, 'cache', 'terrain', 'terrarium', `${key}.png`);
        const cached = await readFile(file).catch(() => null);
        if (cached)
            return { ok: true, bytes: cached };
        if (!(await take(await load(), 'terrarium', new Date(now()).toISOString().slice(0, 10))))
            return { ok: false, status: 429, error: 'the daily budget of terrarium is spent' };
        const r = await doFetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`).catch(e => ({ ok: false, status: 0, error: e }));
        if (!r.ok)
            return { ok: false, status: 502, error: `terrarium ${key}: ${r.status ? `HTTP ${r.status}` : r.error?.message}` };
        const bytes = Buffer.from(await r.arrayBuffer());
        await store(file, bytes);
        return { ok: true, bytes };
    };
    /** The canopy model's date grids on disk, one a zoom-9 file: its metadata (61 MB over Hong Kong) is read once, not a tile. */
    const datesDir = path.join(root, 'canopy-height', 'dates');
    const chmDates = {
        get: quadkey => readFile(path.join(datesDir, `${quadkey}.json`), 'utf8').catch(() => null),
        put: (quadkey, text) => store(path.join(datesDir, `${quadkey}.json`), text),
    };
    const treesCurrent = async (bytes) => {
        try { return (await import('../../domain/geo-core/src/mapped-trees.ts')).shrubsCurrent(JSON.parse(bytes.toString())); }
        catch { return true; }
    };
    /** A trees tile by geo-core's `deriveTreesTile`, the files it reads through `obtain` (so cached and budgeted here). */
    const deriveTrees = async (g, key) => {
        let trees, decode;
        try {
            trees = await loadTrees();
            decode = decodeLaz ? await decodeLaz() : await loadLaz();
        } catch (e) {
            return { ok: false, status: 503, error: `this host cannot derive trees: ${e.message}` };
        }
        const failures = [];
        const file = async (source, k) => {
            const got = await obtain(g, source, k);
            if (!got.ok) {
                failures.push(got.error);
                throw Object.assign(new Error(got.error), { upstream: got.upstream });
            }
            return got.bytes;
        };
        try {
            const day = new Date(now()).toISOString().slice(0, 10);
            const body = await trees.deriveTreesTile({ file, decode, fetch: doFetch, takeChm: () => take(g, g.CANOPY_HEIGHT_SOURCE.id, day), chmDates, userAgent: USER_AGENT, day }, key);
            return { ok: true, bytes: Buffer.from(JSON.stringify(body)) };
        } catch (e) {
            const all = [...failures, e.message];
            return { ok: false, status: all.some(f => f.includes('budget')) ? 429 : 502, error: `trees ${key}: ${failures[0] ?? e.message}` };
        }
    };
    /** A file and, for a photo, when its picture is from (its catalog entry, which may come from upstream too). */
    const answerOf = async (g, source, key) => {
        const got = await obtain(g, source, key).catch(e => ({ ok: false, status: 502, error: `${source.id} ${key}: ${e.message}` }));
        const imagery = got.ok && source.layer === 'imagery' && source.ext === 'jpg' ? await imageryProvenanceOf(g, source, key) : null;
        return { got, imagery };
    };
    /** The files a waiting viewer asked for that are still coming (`PENDING_HEADER`), each fetched once, by `<source>/<key>`. */
    const pending = new PendingAnswers();
    /**
     * A filled buildings tile a waiting viewer asks for: the platform fills it (`fromPlatform`, at most
     * `PLATFORM_FILLS_AT_ONCE` at once, so the page's queue of building tiles fills in parallel) while the viewer is
     * answered 202; once filled, the next ask goes on to the platform, whose cache answers it in milliseconds. A cold
     * tile takes the platform 0.8 to 2 s to fill, and with the page's connections held through it the harbour's 241
     * building tiles started over 94 s (2026-11-08, r1).
     */
    const fills = new Map();
    let filling = 0;
    let askSeq = 0;
    const fillQueue = [];
    /**
     * The next tile to fill: the viewer's before the prefetch's (a viewer's tile is one its camera draws now, and one it
     * stopped asking for `FILL_STALE_MS` ago counts as the prefetch's), each in the order it was named: the viewer asks
     * in view and nearest first, the prefetch's plan names the tiles ahead of the camera and nearest first.
     */
    const nextOf = () => {
        const stale = now() - FILL_STALE_MS;
        const classOf = j => (j.viewer && j.askedAt >= stale ? 0 : 1);
        let best = 0;
        for (let i = 1; i < fillQueue.length; i++) {
            const a = fillQueue[i], b = fillQueue[best];
            if (classOf(a) < classOf(b) || (classOf(a) === classOf(b) && a.seq < b.seq))
                best = i;
        }
        return fillQueue.splice(best, 1)[0];
    };
    const nextFill = () => {
        while (filling < PLATFORM_FILLS_AT_ONCE && fillQueue.length) {
            const job = nextOf();
            filling++;
            fromPlatform(job.pathname).catch(() => ({ ok: false })).then(r => {
                filling--;
                job.settled = r;
                job.resolve(r);
                setTimeout(() => fills.get(job.pathname) === job && fills.delete(job.pathname), PENDING_KEPT_MS).unref?.();
                nextFill();
            });
        }
    };
    /** A tile to fill: one job however it is named. A viewer's ask takes a prefetch's job over, behind the viewer's earlier asks. */
    const fillOf = (pathname, viewer) => {
        let job = fills.get(pathname);
        if (!job) {
            job = { pathname, settled: null, viewer, seq: askSeq++, askedAt: now() };
            job.promise = new Promise(r => { job.resolve = r; });
            fills.set(pathname, job);
            fillQueue.push(job);
            nextFill();
        }
        else if (viewer) {
            if (!job.viewer)
                job.seq = askSeq++;
            job.viewer = true;
            job.askedAt = now();
        }
        return job;
    };
    const platformFill = async (req, res, pathname) => {
        const job = fillOf(pathname, true);
        if (!job.settled) {
            const p = pendingAnswer(pathname.slice(PREFIX.length), 'filling');
            return send(res, p.status, p.body, p.headers);
        }
        fills.delete(pathname);
        // Filled, or refused there: the platform's own answer either way (its cache, its error, its OSM fallback).
        if (!platform || !(await platform(req, res, pathname)))
            json(res, 502, `${pathname.slice(PREFIX.length)}: the platform did not answer`);
    };
    /**
     * `POST /platform/v1/matrix/ground/prefetch` `{ at: [{ latDeg, lonDeg, heightM, headingDeg? }], wait? }`: the
     * orthophotos and catalog entries a viewer at those places will ask for (geo-core `prefetchAround`), read into this
     * host's cache through `obtain` (so budgeted). 202 at once; `wait: true` answers when done, with the counts.
     */
    const prefetch = async (g, req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString() || 'null'); } catch { body = null; }
        const rp = await loadPrefetch();
        const places = rp.prefetchPlaces(body);
        if (typeof places === 'string')
            return json(res, 400, places);
        const plan = rp.prefetchAround(places);
        // The buildings are filled only at the platform: its door fills them into its cache, a pool of them beside the photos.
        const filled = f => fromPlatform ? fillOf(g.groundDoorPath(f.source, f.key), false).promise : Promise.resolve({ ok: false });
        // The features (the water of every tile in view) are read into this cache in a pool of their own: the viewer asks
        // them one at a time, and a slow one held the water of 84 drawn tiles past a ride's frame (2026-11-09).
        const run = Promise.all([
            rp.runPrefetch(plan.files, f => obtain(g, f.source, f.key)),
            rp.runPrefetch(plan.buildings, filled, rp.PREFETCH_BUILDING_POOL),
            rp.runPrefetch(plan.features, f => obtain(g, f.source, f.key), rp.PREFETCH_FEATURES_POOL),
        ]).then(([photos, buildings, features]) => ({ ...photos, buildings, features }));
        const head = { 'Content-Type': 'application/json' };
        if (body?.wait === true)
            return send(res, 200, JSON.stringify({ tiles: plan.tiles, left: plan.left, ...(await run) }), head);
        run.catch(() => {});
        return send(res, 202, JSON.stringify({ tiles: plan.tiles, files: plan.files.length, buildings: plan.buildings.length, features: plan.features.length, left: plan.left }), head);
    };
    return {
        /** The same budget, for the terrain tiles' door (./terrain-tiles.mjs): one count per source and day on this host. */
        budget: { take: async (id, day) => take(await load(), id, day) },
        get counts() { return limited?.counts() ?? {}; },
        /**
         * A file only the platform serves (filled buildings) is this door's only for a viewer that can wait (`headers`
         * with `PENDING_HEADER`), and only while the platform fills it (`fills`); every other ask goes on to the platform.
         */
        owns: (method, pathname, headers = {}) => (method === 'POST' && pathname === PREFETCH) || method === 'GET' && pathname.startsWith(PREFIX) && (!PLATFORMS.some(id => pathname.startsWith(`${PREFIX}${id}/`)) || (!!fromPlatform && headers[PENDING_HEADER] === 'ok')) && (!pathname.startsWith(`${PREFIX}splats/`) || existsSync(capturesDir)),
        async handle(req, res, pathname) {
            const g = await load().catch(e => ({ error: e }));
            if (g.error)
                return json(res, 503, `this host has no geo-core to name the ground's sources: ${g.error.message}`);
            if (pathname === PREFETCH)
                return prefetch(g, req, res);
            if (PLATFORMS.some(id => pathname.startsWith(`${PREFIX}${id}/`)))
                return platformFill(req, res, pathname);
            const named = g.parseGroundDoorPath(pathname);
            if (!named)
                return json(res, 400, `${pathname.slice(PREFIX.length)} is no file of a ground source`);
            const { source, key } = named;
            if (source.id === g.SPLATS_SOURCE.id) {
                const own = path.join(capturesDir, key);
                const bytes = own.startsWith(capturesDir + path.sep) ? await readFile(own).catch(() => null) : null;
                if (!bytes)
                    return json(res, 404, `no capture file ${key} on this host`);
                return send(res, 200, bytes, { 'Content-Type': g.fileContentType(source, bytes), 'Cache-Control': `public, max-age=${source.maxAgeS}`, 'X-Ground-Source': source.id });
            }
            let answer;
            if (req.headers[PENDING_HEADER] === 'ok') {
                // The viewer can wait: a file still coming from upstream is answered 202, and its one fetch goes on here.
                const id = `${source.id}/${key}`;
                answer = (await pending.ask(id, () => answerOf(g, source, key))).answer;
                if (!answer) {
                    const p = pendingAnswer(id);
                    return send(res, p.status, p.body, p.headers);
                }
            }
            else answer = await answerOf(g, source, key);
            const { got, imagery } = answer;
            // Refused, unreachable, limited or failing from here: the platform fetches from its own address.
            if (!got.ok && got.refused && platform && await platform(req, res, pathname))
                return;
            if (!got.ok)
                return json(res, got.status, got.error);
            return send(res, 200, got.bytes, {
                'Content-Type': g.fileContentType(source, got.bytes), 'Cache-Control': `public, max-age=${source.maxAgeS}`, 'X-Cache': got.cache,
                'X-Ground-Source': source.id, 'X-Ground-Licence': source.licence, ...(got.answeredBy ? { 'X-Ground-Answered-By': got.answeredBy } : {}),
                ...(imagery?.date ? { 'X-Ground-Date': imagery.date } : {}), ...(imagery?.published ? { 'X-Ground-Published': imagery.published } : {}),
            });
        }
    };
}
