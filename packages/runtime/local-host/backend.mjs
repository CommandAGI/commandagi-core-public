/**
 * What old commandagi's editors asked their web host's backend for, answered by the local host (react/host.jsx maps
 * these onto EditorSurfaceProps; packages/appkit/workbench/backend.js is the page's client):
 *
 *   GET  /backend/services.json        what is available here and, when something is not, why (never a secret)
 *   POST /backend/generate             a creative generative model (`@commandagi/core` GEN_MODELS) through the platform
 *                                      API. The output comes back to the page as bytes, and the page writes it beside
 *                                      the document in the document's own source (a vanilla file, not a cloud drive
 *                                      file)
 *   POST /backend/kicad/render         a KiCad board or schematic drawn by KiCad's own kicad-cli (./kicad.mjs), as SVG
 *   GET|POST /backend/kernels/3d/session   a document session on this computer's 3D service (./threed.mjs
 *                                      `threeDSessionDoor`): the page's socket (its window token as `?window=`), or the
 *                                      same messages over HTTPS. A private document's never leaves this computer
 *   GET  /backend/kernels/3d/spans     the spans this host and its 3D service recorded, each ring taken (./threed.mjs
 *                                      `threeDSpans`; `?on=1|0` turns them on or off): timings and revisions, no text
 *   POST /backend/kernels/3d/v1/<op>   the page's door to the 3D kernel: the kernel contract's request and answer
 *                                      (observe, export, measure, interference, drawing, tessellate, sheet, bom …),
 *                                      placed by `kernels.3d.place`. The answer carries `ran` (where it ran); a refusal
 *                                      (422: a build that is not whole, with the features that failed) is given as it is
 *   POST|GET /kernels/3d/v1/…          the local 3D service under the kernel contract, for the local platform's worker
 *                                      only: its bearer is `kernelDoor.token`, made here and given to the platform
 *   POST /backend/threed/optimize      parameter optimization or a scene solve (`mode`): a local 3D service only (the
 *                                      platform route authorizes a Drive file id, which a project file does not have)
 *   POST /backend/threed/import        a .blend decoded into a 3D document's graph: a local 3D service, else the platform
 *   POST /backend/threed/articulate    a photo to a jointed 3D document (./articulate.mjs) on the local 3D service and the
 *                                      person's provider accounts (fal, OpenRouter). The files come back to the page
 *                                      (the code, its data files, the mesh), and the page writes them beside the photo
 *   POST /backend/kernels/fea|slicer|flow/v1/<op>   the page's door to the fea kernel, the slicer and the flow kernel
 *                                      (the kernel contract), placed by `kernels.<name>.place`
 *   POST /platform/v1/fab/slice?profile=…&…   the 3D app's slicing route (STL bytes in): the slicer kernel, placed by
 *                                      `kernels.slicer.place` (`local`: ./slicer.mjs; `cloud`: the platform's
 *                                      `/fab/slice`), answered in the platform route's shape, so a slice needs no
 *                                      network where the slicer is installed
 *
 * Credentials: the platform link's (./platform.mjs) — COMMANDAGI_API_KEY, else `apiKey` in ~/.commandagi/host.json,
 * against COMMANDAGI_BASE_URL / host.json `baseUrl` / https://api.commandagi.com. The 3D kernel is placed by the one
 * placement function (packages/domain/world/kernels.js `callKernel`) with the places of `kernels.<name>.place` (this
 * computer's levels): `local` is the 3D design service (./threed.mjs), which this host runs on loopback once
 * installed, or one that COMMANDAGI_THREED_URL + COMMANDAGI_THREED_TOKEN name; `cloud` is the platform's kernel door
 * (`/kernels/3d/v1/<op>`) when signed in. Secrets stay in this process: nothing here returns or logs them.
 *
 * The POST routes spend the account's compute, so server.mjs guards them like writes (the page's token and origin).
 * The library routes only read, so the host serves them without it (an <img> cannot send a header).
 */
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createThreeDService, eachLine, threeDSessionDoor, threeDSpans, threeDTransport } from './threed.mjs';
import { createFeaService, feaTransport } from './fea.mjs';
import { createFlowKernel } from './flow.mjs';
import { answerJson } from './kernel-service.mjs';
import { createSlicerService, slicerTransport, platformSlicer, sliceParamsFromQuery, sliceRouteAnswer } from './slicer.mjs';
import { callKernel, kernelPlaces } from '../../domain/world/kernels.js';
import { placedLine } from '../../domain/world/kernel-lines.js';
import { cloudPrice } from '../../domain/world/kernel-scheduler.js';
import { partsByAddress } from '../../domain/world/kernel-parts.js';
import { withPartTexts } from './threed-parts.mjs';
import { createKicad } from './kicad.mjs';
import { articulate, PHOTO_TYPES } from './articulate.mjs';
import { check as checkDesign } from './check-cli.mjs';
import { accountsHeld, secretsPath } from './secrets.mjs';

const DEFAULT_BASE = 'https://api.commandagi.com';
const MAX_BODY = 8 * 1024 * 1024;
/** A 3D document with every file it places (`parts`): the 3D service's own bound (3d-design eval main.ts MAX_BODY). */
const MAX_THREED = 64 * 1024 * 1024;

async function readBody(req, limit = MAX_BODY) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit)
            throw Object.assign(Error('too large'), { status: 413 });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
const jsonBody = async (req, limit) => { try {
    return JSON.parse((await readBody(req, limit)).toString('utf8') || '{}');
}
catch (e) {
    throw Object.assign(Error(e.status ? e.message : 'the request is not JSON'), { status: e.status ?? 400 });
} };

/** Where the platform is and the credential to reach it, or the reason there is none (no secret in the reason). */
export async function platformCredential({ env = process.env, userDir }) {
    const dir = env.COMMANDAGI_CONFIG_DIR || userDir || path.join(os.homedir(), '.commandagi');
    const saved = await readFile(path.join(dir, 'host.json'), 'utf8').then(JSON.parse, () => ({}));
    const apiKey = env.COMMANDAGI_API_KEY || (typeof saved.apiKey === 'string' ? saved.apiKey : '');
    const baseUrl = String(env.COMMANDAGI_BASE_URL || saved.baseUrl || DEFAULT_BASE).replace(/\/$/, '');
    if (!apiKey)
        return { reason: 'not signed in to the CommandAGI platform on this computer (set COMMANDAGI_API_KEY, or sign this host in so ~/.commandagi/host.json holds a key)', baseUrl };
    return { apiKey, baseUrl };
}
/**
 * What editors may use here (pure): { platform, generate, threeD: { observe, optimize, import } and the rest, each
 * { available, via?, reason? }. `threeD`: the local 3D design service's describe() (./threed.mjs), or null. `places`:
 * where the 3D kernel may run, in order (`kernels.3d.place`); `observe.via` is the first of them that is here. The
 * place `page` is the page's own (it asks its worker before or after this door: packages/appkit/workbench/backend.js),
 * never this host's.
 */
export function describeServices({ platform, threeD: service, kicad, fea = null, slicer = null, flow = null, slicerPlaces = ['local', 'cloud'], places = ['local', 'cloud'] }) {
    const signedIn = !!platform.apiKey, threeD = service?.available ? service : null;
    const off = reason => ({ available: false, reason });
    const noThreeD = `no 3D geometry service: ${service?.reason ?? 'the local 3D design service is not installed (commandagi threed install)'}; or sign in to the platform`;
    const kernelVia = places.find(p => p === 'local' ? !!threeD : p === 'cloud' && signedIn);
    return {
        platform: signedIn ? { available: true, url: platform.baseUrl } : off(platform.reason),
        generate: signedIn ? { available: true, via: 'platform' } : off(`generative models run on the platform: ${platform.reason}`),
        threeD: {
            observe: kernelVia ? { available: true, via: kernelVia, ...(kernelVia === 'cloud' ? { costMicrosPerSecond: cloudPrice('3d') } : {}) } : off(places.includes('local') ? noThreeD : places.includes('cloud') ? `the 3D kernel is placed only in the cloud (kernels.3d.place): ${platform.reason}` : 'the 3D kernel is placed only in the page (kernels.3d.place)'),
            optimize: threeD ? { available: true, via: 'local' } : off(signedIn ? `optimizing a project file needs the local 3D design service (the platform solves only files in its own drive): ${service?.reason ?? 'not installed'}` : noThreeD),
            import: threeD ? { available: true, via: 'local' } : signedIn ? { available: true, via: 'platform' } : off(noThreeD)
        },
        kicad: kicad ?? off('KiCad was not looked for'),
        // The fea kernel runs on this computer only: no cloud door answers it yet (docs/next.md).
        fea: fea?.available ? { available: true, via: 'local' } : off(fea?.reason ?? 'the fea kernel was not looked for'),
        // The flow kernel (OpenFOAM) runs on this computer only: the platform has no flow kernel yet (docs/next.md).
        flow: flow?.available ? { available: true, via: 'local' } : off(flow?.reason ?? 'the flow kernel was not looked for'),
        // The slicer: this computer's (./slicer.mjs), else the platform's slicing route when signed in.
        slicer: (() => {
            const via = slicerPlaces.find(p => p === 'local' ? !!slicer?.available : p === 'cloud' && signedIn);
            return via ? { available: true, via } : off(`no slicer: ${slicer?.reason ?? 'the local slicer was not looked for'}${slicerPlaces.includes('cloud') ? `; or sign in to the platform (${platform.reason})` : ' (kernels.slicer.place names no cloud)'}`);
        })()
    };
}
const safeName = name => typeof name === 'string' && /^[^/\\\0]{1,200}$/.test(name) && !name.startsWith('.') ? name : null;

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.stl': 'model/stl', '.json': 'application/json', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ply': 'application/octet-stream', '.tsx': 'text/plain', '.step': 'model/step', '.stp': 'model/step' };
const mimeOf = name => MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
/** The page's kernel door: the contract's path under `/backend` (an op name as the contract allows one). */
const PAGE_KERNEL = /^\/backend\/kernels\/3d\/v1\/([a-z][a-z0-9-]{0,31})$/;
const PAGE_FEA = /^\/backend\/kernels\/fea\/v1\/([a-z][a-z0-9-]{0,31})$/;
const PAGE_SLICER = /^\/backend\/kernels\/slicer\/v1\/([a-z][a-z0-9-]{0,31})$/;
const PAGE_FLOW = /^\/backend\/kernels\/flow\/v1\/([a-z][a-z0-9-]{0,31})$/;
/** The 3D app's slicing route (packages/domain/fab/src/slice/slice-params.ts `sliceRequestPath`). */
const SLICE_ROUTE = '/platform/v1/fab/slice';
/** The largest mesh a slice takes: the slicer's own bound (slicer-eval main.mjs MAX_STL). */
const MAX_STL = 64 * 1024 * 1024;
/** The inputs of a kernel contract request as files (each checked against its id) → { files, params } or { refusal }. */
function contractFiles(body) {
    const files = {}, need = [];
    for (const [name, f] of Object.entries(body?.inputs ?? {})) {
        if (!f || typeof f.id !== 'string')
            return { refusal: { status: 400, body: { error: `inputs.${name} is { id, bytes }` } } };
        if (typeof f.bytes !== 'string') {
            need.push(name);
            continue;
        }
        const bytes = Buffer.from(f.bytes, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') !== f.id)
            return { refusal: { status: 400, body: { error: `inputs.${name}: its bytes are not the file its id names` } } };
        files[name] = new Uint8Array(bytes);
    }
    if (need.length)
        return { refusal: { status: 422, body: { error: 'needs_bytes', need } } };
    return { files, params: body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params : {} };
}
/**
 * The document and params of a kernel contract request → { docText, params }, or { refusal: { status, body } }: the
 * same checks as the platform's door (api worker routes/threed.ts) and the 3D service.
 */
function contractDoc(body) {
    const doc = body?.inputs?.doc;
    if (!doc || typeof doc.id !== 'string')
        return { refusal: { status: 400, body: { error: 'inputs.doc is required: { id, bytes }' } } };
    // Nothing is kept between calls, so a document named only by its id is asked for again.
    if (typeof doc.bytes !== 'string')
        return { refusal: { status: 422, body: { error: 'needs_bytes', need: ['doc'] } } };
    const bytes = Buffer.from(doc.bytes, 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== doc.id)
        return { refusal: { status: 400, body: { error: 'inputs.doc: its bytes are not the file its id names' } } };
    const params = body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params : {};
    return { docText: bytes.toString('utf8'), params };
}
/**
 * `settings`: () → this computer's merged settings (global and user levels; a folder never places a kernel, since a
 * cloud run may be billed). `resolvePart(address)` → the bytes of a `local://` file of this host, whose addresses start
 * with one of `partAddresses`: a placed file the page names by its address alone (./threed-parts.mjs).
 */
export function createBackend({ dirs, root, env = process.env, fetchImpl = fetch, settings = async () => null, resolvePart = null, partAddresses = [], threeD = createThreeDService({ root, env, log: line => console.log(line), resolvePart, frontierDir: dirs?.user ? path.join(dirs.user, 'cache', 'threed-frontier') : null }), fea = createFeaService({ root, env, log: line => console.log(line) }), slicer = createSlicerService({ root, env, log: line => console.log(line) }), flow = createFlowKernel({ env, log: line => console.log(`flow: ${line}`) }), kicad = createKicad({ env }), articulate: articulateOptions = {}, sessionAllowed = () => false }) {
    const placesOf = async name => kernelPlaces(name, (await settings())?.get(`kernels.${name}.place`));
    // The addresses whose placed files the page names by address alone: this host reads them (`resolvePart`).
    const services = async () => {
        const s = describeServices({ platform: await platformCredential({ env, userDir: dirs.user }), threeD: threeD.describe(), kicad: await kicad.describe(), fea: fea.describe(), slicer: slicer.describe(), flow: flow.describe(), slicerPlaces: await placesOf('slicer'), places: await placesOf('3d') });
        if (resolvePart && partAddresses.length && s.threeD?.observe?.available)
            s.threeD.observe.reads = partAddresses;
        return s;
    };
    const json = (res, code, body) => { res.setHeader('Content-Type', 'application/json'); res.writeHead(code); res.end(JSON.stringify(body)); };
    // A kernel's answer, whose outputs this computer's transport decoded (./kernel-service.mjs), as the contract's JSON.
    const kernelJson = (res, code, body) => { res.setHeader('Content-Type', 'application/json'); res.writeHead(code); res.end(answerJson(body)); };
    /** A request to the platform API as the signed-in account → Response (or throws 503 with the reason). */
    async function platform(route, init = {}) {
        const cred = await platformCredential({ env, userDir: dirs.user });
        if (!cred.apiKey)
            throw Object.assign(Error(cred.reason), { status: 503, code: 'not_signed_in' });
        return fetchImpl(`${cred.baseUrl}${route}`, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${cred.apiKey}` } });
    }
    // Use threeDTransport's default node:http serviceFetch (30 min timeout, not undici's 300 s headersTimeout)
    // unless a test explicitly injected a custom fetchImpl.
    const localThreeD = threeDTransport(threeD, fetchImpl === fetch ? undefined : fetchImpl);
    /**
     * The platform's kernel door as a transport, or null when this host is not signed in. A 3D request's placed files in
     * a cloud drive go by their address and sha256 alone (`partsByAddress`): the platform's service reads them.
     */
    async function cloudKernel(name) {
        const cred = await platformCredential({ env, userDir: dirs.user });
        if (!cred.apiKey)
            return null;
        return async (route, asked, { signal, lines } = {}) => {
            // A file the page named by its local:// address alone goes with its text: no cloud place reads this host.
            const request = asked && name === '3d' ? { ...asked, params: partsByAddress(await withPartTexts(asked.params, resolvePart)) } : asked;
            const r = await fetchImpl(`${cred.baseUrl}/kernels/${name}${route}`, request ? { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cred.apiKey}` }, body: JSON.stringify(request), signal } : { headers: { authorization: `Bearer ${cred.apiKey}` }, signal });
            // Body by body: the platform's door answers an observe asked `delivery: "chunks"` as lines, each passed on as it arrives.
            if (lines && r.ok && r.body && (r.headers.get('content-type') ?? '').startsWith('application/x-ndjson')) {
                await eachLine(r.body, line => lines(placedLine(line, name, 'cloud')));
                return { status: 200, body: { streamed: true } };
            }
            return { status: r.status, body: await r.json().catch(() => ({ error: `the platform's kernel door answered ${r.status} with no JSON` })) };
        };
    }
    /**
     * One op of the 3D kernel, placed by `kernels.3d.place` → { status, body } (the answer, with `ran`). `signal`: the
     * caller's; an abort stops the call to the place (its request is closed, and the 3D service does not start a build
     * whose caller went away: eval/src/main.ts).
     */
    const threeDCall = async (op, docText, params, signal, { isPrivate = false, lines } = {}) => {
        // A private document never leaves this machine: the cloud is no place for it (`kernels.private`). Under a spend
        // cap (`kernels.spendCapMicros`) the cloud runs a build only as long as the cap pays for at its price per second
        // (`cloudPrice`): its request is cancelled at `cap / price` seconds. A cloud with no stated price takes none.
        const cap = (await settings())?.get('kernels.spendCapMicros') ?? null, price = cloudPrice('3d');
        const barred = isPrivate || (cap !== null && (price === null || cap < price));
        const cloud = barred ? null : await cloudKernel('3d');
        const at = { local: threeD.describe().available ? localThreeD : null, cloud };
        const limit = place => (place === 'cloud' && cap !== null ? AbortSignal.timeout(Math.min(2 ** 31 - 1, Math.max(1, Math.ceil((cap / price) * 1000)))) : null);
        // Each transport takes the caller's signal (`(route, request, { signal, lines })`); callKernel passes none.
        // `lines`: an observe asked `delivery: "chunks"`, each line of the place's answer as it arrives.
        const held = Object.fromEntries(Object.entries(at).map(([place, send]) => {
            const both = [signal, limit(place)].filter(Boolean);
            return [place, send && (both.length || lines ? (route, request) => send(route, request, { ...(both.length ? { signal: both.length === 1 ? both[0] : AbortSignal.any(both) } : {}), ...(lines ? { lines } : {}) }) : send)];
        }));
        return callKernel({ kernel: '3d', op, files: { doc: String(docText ?? '') }, params, places: (await placesOf('3d')).filter(p => !barred || p !== 'cloud'), at: held });
    };
    /** Whether a page's request is of a private document: its header, or this computer's `kernels.private`. */
    const privateRequest = async req => req.headers['x-commandagi-private'] === '1' || (await settings())?.get('kernels.private') === true;
    /** A document session on this computer's 3D service (./threed.mjs `threeDSessionDoor`). */
    const sessionDoor = threeDSessionDoor(threeD, { allowed: sessionAllowed, fetchImpl });
    /** One op of the fea kernel (`files`: { step, study }), placed by `kernels.fea.place` → { status, body } (with `ran`). */
    const feaCall = async (op, files, params) => callKernel({ kernel: 'fea', op, files, params, places: await placesOf('fea'), at: { local: fea.describe().available ? feaTransport(fea, fetchImpl) : null, cloud: await cloudKernel('fea') } });
    /** One op of the flow kernel (`files`: each patch's STL by name), placed by `kernels.flow.place` → { status, body } (with `ran`). */
    const flowCall = async (op, files, params) => callKernel({ kernel: 'flow', op, files, params, places: await placesOf('flow'), at: { local: flow.describe().available ? flow.transport : null, cloud: await cloudKernel('flow') } });
    /** The platform's slicing route as the slicer's cloud place, or null when this host is not signed in. */
    const cloudSlicer = async () => (await platformCredential({ env, userDir: dirs.user })).apiKey ? platformSlicer((route, bytes) => platform(route, { method: 'POST', headers: { 'content-type': 'model/stl' }, body: bytes })) : null;
    /** One op of the slicer (`files`: { stl }), placed by `kernels.slicer.place` → { status, body } (with `ran`). */
    const slicerCall = async (op, files, params) => callKernel({ kernel: 'slicer', op, files, params, places: await placesOf('slicer'), at: { local: slicer.describe().available ? slicerTransport(slicer, fetchImpl) : null, cloud: await cloudSlicer() } });
    /** The answer's result with where it ran, as the page's routes give it; a refusal is given as it is. */
    const resultOf = out => out.status === 200 ? { ...out.body.result, ran: out.body.ran } : out.body;
    // The kernel door's bearer: made here, held in memory, given only to the local platform this host starts.
    const doorToken = randomBytes(32).toString('hex');
    const doorAllows = req => {
        const got = Buffer.from(String(req.headers.authorization ?? '')), want = Buffer.from(`Bearer ${doorToken}`);
        return got.length === want.length && timingSafeEqual(got, want);
    };
    async function local(route, body, signal) {
        const t = await threeD.ensure();
        return fetchImpl(`${t.url}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` }, body: JSON.stringify(body), signal });
    }
    /** Pass a service's JSON answer through (status and body), never its headers. */
    async function relay(res, r) {
        const text = await r.text();
        res.setHeader('Content-Type', 'application/json');
        res.writeHead(r.status);
        res.end(text || '{}');
    }
    return {
        services,
        /** A document session's socket from the page (`/backend/kernels/3d/session`): true when this was one. */
        upgrade: (req, socket, head) => sessionDoor.upgrade(req, socket, head),
        /**
         * The local 3D design service this host keeps up (its editors' kernel): what the host's own runs of the 3D
         * operation tools use, so a design's builds stay warm between them (`POST /fs/design-rollups`).
         */
        threeD,
        /**
         * A named op of the 3D kernel (`route`: /edges, /measure, /eval …; `body`: its docText and fields), placed by
         * `kernels.3d.place` → its result, with `ran`. Rejects with why not: no place has the kernel, or the kernel could
         * not do it.
         */
        async kernel(route, body) {
            const { docText, ...params } = body ?? {};
            const out = await threeDCall(route.replace(/^\//, ''), docText, params);
            // A refusal keeps the kernel's whole answer: a build that is not whole lists what failed (`failures`).
            if (out.status !== 200)
                throw Object.assign(Error(out.body.reason ?? out.body.error ?? `the 3D kernel answered ${out.status}`), { answer: out.body, status: out.status });
            return resultOf(out);
        },
        /**
         * The local 3D service under the kernel contract, for the local platform's worker (its `KERNEL_3D_URL`): the
         * bearer to give it, and the route. It never places: the worker does (`KERNEL_3D_PLACE`).
         */
        kernelDoor: {
            token: doorToken,
            // The contract's ops (`/v1/<op>`) and the service's other paths the platform calls by name (`/code/run`,
            // `/code/rust`, `/import/blend` …), as the engineering worker's door passes them to its container.
            owns: pathname => pathname.startsWith('/kernels/3d/'),
            async handle(req, res, pathname) {
                if (!doorAllows(req))
                    return json(res, 401, { error: 'unauthorized' });
                const route = pathname.slice('/kernels/3d'.length);
                try {
                    const body = req.method === 'POST' ? await jsonBody(req, MAX_THREED) : null;
                    if (!threeD.describe().available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: threeD.describe().reason });
                    // Lines (a session's `stream`, an observe's `delivery: "chunks"`: body by body) pass on as they come.
                    let wrote = false;
                    const lines = body?.stream === true || body?.params?.delivery === 'chunks' ? line => {
                        if (!wrote)
                            res.writeHead(200, { 'content-type': 'application/x-ndjson' });
                        wrote = true;
                        res.write(`${line}\n`);
                    } : undefined;
                    const out = await localThreeD(route, body, lines ? { lines } : {});
                    if (wrote)
                        return res.end();
                    return json(res, out.status, out.body);
                }
                catch (e) {
                    return json(res, e.absent ? 503 : e.status ?? 502, e.absent ? { error: 'kernel_unavailable', reason: e.message } : { error: e.message });
                }
            }
        },
        /** One op of the fea kernel → { status, body } (the answer with `ran`; a refusal as it is). */
        fea: (op, files, params) => feaCall(op, files, params),
        /** One op of the flow kernel → { status, body } (the answer with `ran`; a refusal as it is). */
        flow: (op, files, params) => flowCall(op, files, params),
        /** One op of the slicer (`files`: { stl }; `params`: { profile?, overrides?, printer? }) → { status, body } (with `ran`). */
        slicer: (op, files, params) => slicerCall(op, files, params),
        /** Stops the local 3D design service and the kernels this host started (the host's close). */
        close: () => { threeD.close(); fea.close(); slicer.close(); },
        /** Whether `pathname` is a platform route answered here (the slicing route): guarded as the platform door is. */
        platformRoute: pathname => pathname === SLICE_ROUTE,
        /** Whether `pathname` is one of these routes (server.mjs guards the POST ones like writes). */
        owns: (method, pathname) => pathname.startsWith('/backend/') || (method === 'POST' && pathname === SLICE_ROUTE),
        /** Answers the request. Errors become JSON { error, reason? } with their status. */
        async handle(req, res, pathname) {
            const q = new URL(req.url, 'http://x').searchParams;
            try {
                if (req.method === 'GET' && pathname === '/backend/services.json')
                    return json(res, 200, await services());
                // The spans the host and its 3D service recorded (./threed.mjs threeDSpans; `?on=1|0` turns them on or off).
                if (req.method === 'GET' && pathname === '/backend/kernels/3d/spans')
                    return json(res, 200, { drains: await threeDSpans(threeD, { on: q.get('on') === '1' ? true : q.get('on') === '0' ? false : undefined }) });
                if (req.method !== 'POST')
                    return json(res, 405, { error: 'method not allowed' });
                const s = await services();
                if (pathname === '/backend/generate') {
                    if (!s.generate.available)
                        return json(res, 503, { error: 'generate_unavailable', reason: s.generate.reason });
                    const body = await jsonBody(req, 1024 * 1024);
                    if (typeof body.modelId !== 'string' || !body.modelId)
                        return json(res, 400, { error: 'generate_invalid', reason: 'modelId is required' });
                    const r = await platform('/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ modelId: body.modelId, inputs: body.inputs ?? {}, ...(safeName(body.name) ? { name: body.name } : {}) }) });
                    if (!r.ok)
                        return await relay(res, r);
                    const out = await r.json();
                    // Fetch the output once and hand it to the page, which writes it beside the document.
                    const file = await platform(`/drive/${encodeURIComponent(out.file?.id ?? '')}/content`);
                    if (!file.ok)
                        return json(res, 502, { error: 'generate_failed', reason: `the generated file could not be fetched (HTTP ${file.status})` });
                    const bytes = Buffer.from(await file.arrayBuffer());
                    if (bytes.byteLength > 64 * 1024 * 1024)
                        return json(res, 502, { error: 'generate_failed', reason: 'the generated file is larger than 64 MiB' });
                    const name = safeName(out.file?.name) ?? `generated-${out.generationId ?? Date.now()}`;
                    return json(res, 200, { generationId: out.generationId, modelId: out.modelId, task: out.task, output: out.output, file: { name, type: out.file?.type ?? 'other', contentType: out.file?.contentType ?? mimeOf(name) }, bytesBase64: bytes.toString('base64') });
                }
                if (pathname === '/backend/kicad/render') {
                    if (!s.kicad.available)
                        return json(res, 503, { error: 'kicad_unavailable', reason: s.kicad.reason });
                    const body = await jsonBody(req, 33 * 1024 * 1024);
                    try {
                        return json(res, 200, await kicad.render({ kind: body.kind, text: body.text, layers: body.layers, blackAndWhite: !!body.blackAndWhite }));
                    }
                    catch (e) {
                        return json(res, e.status ?? 500, { error: 'kicad_render_failed', reason: e.message });
                    }
                }
                // A document session's messages over HTTPS (the page's fallback when its socket cannot open).
                if (pathname === '/backend/kernels/3d/session') {
                    if (!threeD.describe().available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: threeD.describe().reason });
                    try {
                        const out = await sessionDoor.post(await jsonBody(req, MAX_THREED), { isPrivate: await privateRequest(req) });
                        return json(res, out.status, out.body);
                    }
                    catch (e) {
                        return json(res, e.status ?? 503, { error: e.status === 403 ? 'private' : 'kernel_unavailable', reason: e.message });
                    }
                }
                const kernelOp = PAGE_KERNEL.exec(pathname);
                if (kernelOp) {
                    const via = s.threeD.observe;
                    if (!via.available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: via.reason });
                    const asked = contractDoc(await jsonBody(req, MAX_THREED));
                    if (asked.refusal)
                        return json(res, asked.refusal.status, asked.refusal.body);
                    // A page that no longer wants the answer (an edit, a closed pane) closes its request: so is the call here.
                    const gone = new AbortController();
                    res.once('close', () => { if (!res.writableFinished)
                        gone.abort(); });
                    // BODY BY BODY: an observe asked `delivery: "chunks"` is the place's lines as they come, this computer's
                    // service or the platform's door (docs/local-platform.md § body by body). A place that answers whole is
                    // answered whole; a place that fails after its first line ends the answer with a `failed` line.
                    if (kernelOp[1] === 'observe' && asked.params?.delivery === 'chunks') {
                        let wrote = false;
                        const out = await threeDCall('observe', asked.docText, asked.params, gone.signal, { isPrivate: await privateRequest(req), lines: line => {
                                if (!wrote)
                                    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
                                wrote = true;
                                res.write(`${line}\n`);
                            } }).catch(e => ({ status: 503, body: { error: 'kernel_unavailable', reason: e.message } }));
                        if (wrote) {
                            if (!out.body?.streamed)
                                res.write(`${JSON.stringify({ kind: 'failed', error: String(out.body?.error ?? 'the 3D service stopped'), ...(out.body?.reason ? { reason: out.body.reason } : {}) })}\n`);
                            return res.end();
                        }
                        return json(res, out.status, out.body);
                    }
                    const out = await threeDCall(kernelOp[1], asked.docText, asked.params, gone.signal, { isPrivate: await privateRequest(req) });
                    return json(res, out.status, out.body);
                }
                if (pathname === SLICE_ROUTE) {
                    if (!s.slicer.available)
                        return json(res, 503, { status: 'unconfigured', detail: s.slicer.reason });
                    const stl = await readBody(req, MAX_STL);
                    if (!stl.length)
                        return json(res, 400, { status: 'failed', reason: 'the request has no mesh (STL bytes)' });
                    let params;
                    try {
                        params = sliceParamsFromQuery(q);
                    }
                    catch (e) {
                        return json(res, e.status ?? 400, { status: 'failed', reason: e.message });
                    }
                    const out = sliceRouteAnswer(await slicerCall('slice', { stl: new Uint8Array(stl) }, params));
                    return json(res, out.status, out.body);
                }
                const slicerOp = PAGE_SLICER.exec(pathname);
                if (slicerOp) {
                    if (!s.slicer.available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: s.slicer.reason });
                    const asked = contractFiles(await jsonBody(req, MAX_STL * 2));
                    if (asked.refusal)
                        return json(res, asked.refusal.status, asked.refusal.body);
                    const out = await slicerCall(slicerOp[1], asked.files, asked.params);
                    return kernelJson(res, out.status, out.body);
                }
                const flowOp = PAGE_FLOW.exec(pathname);
                if (flowOp) {
                    if (!s.flow.available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: s.flow.reason });
                    const asked = contractFiles(await jsonBody(req, MAX_BODY * 8));
                    if (asked.refusal)
                        return json(res, asked.refusal.status, asked.refusal.body);
                    const out = await flowCall(flowOp[1], asked.files, asked.params);
                    return kernelJson(res, out.status, out.body);
                }
                const feaOp = PAGE_FEA.exec(pathname);
                if (feaOp) {
                    if (!s.fea.available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: s.fea.reason });
                    const asked = contractFiles(await jsonBody(req, MAX_BODY * 8));
                    if (asked.refusal)
                        return json(res, asked.refusal.status, asked.refusal.body);
                    const out = await feaCall(feaOp[1], asked.files, asked.params);
                    return kernelJson(res, out.status, out.body);
                }
                if (pathname === '/backend/threed/articulate') {
                    if (!threeD.describe().available)
                        return json(res, 503, { error: 'kernel_unavailable', reason: 'the local 3D design service is not installed (commandagi threed install): each joint\'s sweep runs on it' });
                    const body = await jsonBody(req, MAX_BODY * 2);
                    const name = String(body.name ?? ''), mime = PHOTO_TYPES[path.extname(name).toLowerCase()];
                    if (!mime || typeof body.photoBase64 !== 'string')
                        return json(res, 400, { error: 'invalid_photo', message: 'a photo (.jpg, .png, .webp) as photoBase64, with its name' });
                    const stem = name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'photo';
                    const held = await accountsHeld(secretsPath(dirs.user), env);
                    const r = await articulate({
                        image: Buffer.from(body.photoBase64, 'base64'), mime, accounts: async service => held[service] ?? [], service: { ...threeD, stop() { } }, check: checkDesign,
                        cap: Number.isFinite(body.cap) ? body.cap : 1, source: typeof body.source === 'string' ? body.source : null, meshName: `${stem}.glb`, stem, ...(articulateOptions.fetch ? { fetch: articulateOptions.fetch } : {}),
                    });
                    const b64 = bytes => Buffer.from(bytes).toString('base64');
                    const files = { [`${stem}.glb`]: b64(r.glb), ...Object.fromEntries(Object.entries(r.files).map(([k, v]) => [k, b64(v)])), [`${stem}.3d.tsx`]: b64(Buffer.from(r.code)) };
                    return json(res, 200, { document: `${stem}.3d.tsx`, files, works: r.works, refused: r.refused, notes: r.notes, fit: r.fit, search: r.search, finished: r.finished, turns: r.turns, usd: r.usd });
                }
                if (pathname === '/backend/threed/optimize') {
                    if (!s.threeD.optimize.available)
                        return json(res, 503, { error: 'optimization_unavailable', reason: s.threeD.optimize.reason });
                    const body = await jsonBody(req);
                    const controller = new AbortController();
                    res.once('close', () => { if (!res.writableFinished)
                        controller.abort(); });
                    const materials = Array.isArray(body.materials) ? body.materials : [];
                    return await relay(res, await local('/optimize', { docText: body.docText, mode: body.mode === 'scene' ? 'scene' : 'optimization', materials }, controller.signal));
                }
                if (pathname === '/backend/threed/import') {
                    const via = s.threeD.import;
                    if (!via.available)
                        return json(res, 503, { error: 'blend_runtime_unavailable', message: via.reason });
                    let name;
                    try {
                        name = decodeURIComponent(String(req.headers['x-import-name'] ?? 'import.blend'));
                    }
                    catch {
                        return json(res, 400, { error: 'invalid_name', message: 'the import name is not valid' });
                    }
                    if (!name.toLowerCase().endsWith('.blend') || name.length > 256)
                        return json(res, 400, { error: 'invalid_name', message: 'only .blend files are imported here' });
                    const bytes = await readBody(req, 3 * 1024 * 1024);
                    if (via.via === 'local')
                        return await relay(res, await local('/import/blend', { bytesBase64: bytes.toString('base64'), name }));
                    return await relay(res, await platform('/threed/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-import-name': encodeURIComponent(name) }, body: bytes }));
                }
                return json(res, 404, { error: 'no such service' });
            }
            catch (e) {
                if (!res.headersSent)
                    return json(res, e.status ?? 502, { error: e.code ?? e.message, reason: e.message, message: e.message });
                res.end();
            }
        }
    };
}
