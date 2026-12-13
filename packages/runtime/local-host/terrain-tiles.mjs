/**
 * The streamed ground's tiles on this computer (docs/worlds-and-runs.md § the Matrix's ground): the 3D app's viewer
 * asks its own origin for an elevation tile (`GET /platform/v1/matrix/terrain/terrarium/<z>/<x>/<y>.png`, the path
 * the hosted workbench forwards to the api worker's route of the same name). This host answers it itself, signed in
 * or not: from its disk cache (`<user>/cache/terrain/terrarium/<z>/<x>/<y>.png`, the source's PNG unchanged), else
 * from the source when the source's daily budget allows (`budget.take(source, day)`, the hook of
 * @commandagi/geo-core/source `SourceBudget`: the server gives the ground door's, which holds each source to its daily limit, ./ground-tiles.mjs).
 *
 * The source is AWS Terrain Tiles (terrarium), zoom 0 to 15: geo-core `TERRARIUM_SOURCE` names it, its terms and its
 * attribution. `X-Cache: HIT | MISS` says which one answered.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROUTE = /^\/platform\/v1\/matrix\/terrain\/terrarium\/(\d{1,2})\/(\d+)\/(\d+)\.png$/;
const SOURCE = 'terrarium', MAX_ZOOM = 15;
const upstream = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

export function createTerrainTiles({ userDir, fetch: doFetch = globalThis.fetch, budget, now = () => Date.now() }) {
    const dir = path.join(userDir, 'cache', 'terrain', SOURCE);
    const send = (res, status, body, headers = {}) => { res.writeHead(status, headers); res.end(body); };
    return {
        budget,
        owns: (method, pathname) => method === 'GET' && ROUTE.test(pathname),
        async handle(req, res, pathname) {
            const [, z, x, y] = ROUTE.exec(pathname).map(Number);
            if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z)
                return send(res, 400, JSON.stringify({ error: `${SOURCE} has no tile ${z}/${x}/${y} (zoom 0–${MAX_ZOOM})` }), { 'Content-Type': 'application/json' });
            const file = path.join(dir, String(z), String(x), `${y}.png`);
            const headers = cache => ({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=2592000, immutable', 'X-Cache': cache, 'X-Terrain-Source': SOURCE });
            const cached = await readFile(file).catch(() => null);
            if (cached)
                return send(res, 200, cached, headers('HIT'));
            if (!(await budget.take(SOURCE, new Date(now()).toISOString().slice(0, 10))))
                return send(res, 429, JSON.stringify({ error: `the daily budget of ${SOURCE} is spent` }), { 'Content-Type': 'application/json' });
            const r = await doFetch(upstream(z, x, y)).catch(e => ({ ok: false, status: 0, error: e }));
            if (!r.ok)
                return send(res, 502, JSON.stringify({ error: `${SOURCE} tile ${z}/${x}/${y} fetch failed: ${r.status ? `HTTP ${r.status}` : r.error?.message}` }), { 'Content-Type': 'application/json' });
            const bytes = Buffer.from(await r.arrayBuffer());
            // Written whole, then renamed: a reader never sees half a tile.
            await mkdir(path.dirname(file), { recursive: true });
            const part = `${file}.${process.pid}.part`;
            await writeFile(part, bytes);
            await rename(part, file).catch(() => {});
            return send(res, 200, bytes, headers('MISS'));
        }
    };
}
