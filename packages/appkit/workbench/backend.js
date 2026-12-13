/**
 * The page's client for what the bundled editors ask a backend for (packages/runtime/local-host/backend.mjs):
 * generative models, the 3D geometry service (observe / optimize / scene solve / .blend import), KiCad's renderer, the
 * platform's slicing service (a slicing setup's picture), the fea kernel (a study's solves). Every call states
 * why it cannot run; it never pretends. Without a local host (the static web build), nothing here is available, and
 * the host says what is missing (not signed in to the platform, no 3D service). The one exception is the hosted site
 * when signed in: the 3D kernel's door on its platform door (`/platform/v1/kernels/3d/v1/<op>`) observes a 3D document,
 * so its solids are drawn there as in the signed-in desktop app (docs/deploy.md § the 3D design service).
 * The 3D kernel is asked through one door, the kernel contract (docs/local-platform.md § kernels): the local host's
 * `/backend/kernels/3d/v1/<op>` (placed by `kernels.3d.place`), or the platform's on the hosted site. The page sends
 * the document by its content id and bytes, and gives its editors the answer's `result` with `ran` (where it ran).
 * A `.3d.tsx` opened from a share link is observed through the link (`observeShared`), also when signed out.
 * The Drive renderer's page (signed out, with the picture's credential: `/platform.json` says `preview`) observes through
 * the API's picture door (`/platform/v1/threed/preview/observe`), which rebuilds only the file it draws and what that
 * file names (docs/suggestions.md § the hosted renderer); it has no named operations.
 * The ops that an observation cannot answer (STEP/IGES export, a measurement, a drawing view) go the same way: `op`
 * through the same door, `opShared` through a share link.
 *
 * `observe` and `check` (`PAGE_KERNEL_OPS`) have one more place, the page itself (`page` in `kernels.3d.place`;
 * ./page-kernel.js): a Web Worker that runs the same OCCT binary as the 3D service, so a document's declared checks run
 * and their findings are drawn with no service. The page asks it before its door when the setting lists `page` first,
 * and after the door when the door has no place for the kernel (not installed, not signed in: so the editor draws
 * solids with no host and no cloud). The door places `local` and `cloud` itself, in the setting's order. When the
 * page cannot run its kernel (./page-kernel.js says why), the call goes on as if `page` were not listed; a refusal
 * from it (a document it cannot read) is the answer. A page result says `ran.place: "page"` and is never evidence
 * (docs/integrity.md § kernel results). A share link's and the picture door's observations stay on their doors.
 *
 * `fetchImpl`, `token`, `pageKernel` (a kernel transport, or null) and `places` (the setting's value) are injectable,
 * so plain Node can test the rules.
 */
import { l10n } from './i18n.js';
import { sharePath, shareTokenOf } from '../../domain/world/shares.js';
import { callKernel, kernelFile, kernelPlaces } from '../../domain/world/kernels.js';
import { partsByAddress } from '../../domain/world/kernel-parts.js';
import { assembleObserveChunks } from '../../domain/world/observe-chunks.js';
import { createPageKernel, PAGE_FALLBACK_OPS, PAGE_KERNEL_OPS, pageKernelRefusal } from './page-kernel.js';
import { cloudPrice, createKernelScheduler } from '../../domain/world/kernel-scheduler.js';
import { setting } from './prefs.js';
// The edit path's spans, gathered from every ring this page reaches (`globalThis.__commandagiSpans`).
import './span-reader.js';
/** One kernel worker per page, whichever module copy asks (the shell's, or an app bundle's). */
// The page's own kernel warms its workers while the page waits, so a document's first build finds them warm (page-kernel.js `warmUp`).
const sharedPageKernel = () => globalThis.__COMMANDAGI_PAGE_KERNEL ??= createPageKernel({ warmUp: true });
/** The longest one 3D build request runs before the page gives up on it (the host's own bound is 30 minutes:
 *  local-host/threed.mjs threeDTimeoutMs). */
const BUILD_MS = 15 * 60_000;
/** A probe goes only after an answer that took at most this long (ms): a copy of a cheap build. */
const PROBE_MAX_MS = 2000;
/** A share door's build answer (`@commandagi/3d-core/build-binary` `encodeAnswer`): "CAGA", a u32 length, the manifest. */
const BUILD_TYPE = 'application/vnd.commandagi.build';
/**
 * A share door's `observe`, marked: the link names the document and the files it places, and the platform reads them
 * itself, so the page sends neither the document's text nor the files' (`ThreeDPartHost.observeByLink`). The page
 * then asks for the build before it reads and runs the placed parts' code.
 */
export const byLink = observe => Object.assign(observe, { byLink: true });
/** The placed parts a build answer lists, each { path, key }: its manifest, read without decoding the build. */
export function buildParts(bytes) {
    if (bytes.length < 8 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'CAGA')
        return [];
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
    return JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))).parts ?? [];
}
/** The drive path of `ref` (relative to the folder of the file at `from`), or null when it is absolute or climbs out. */
export function refFrom(from, ref) {
    if (!ref || /^[a-z][a-z0-9+.-]*:\/\//i.test(ref) || ref.startsWith('/'))
        return null;
    const out = from.split('/').slice(0, -1);
    for (const seg of ref.split('/')) {
        if (seg === '..') {
            if (!out.length)
                return null;
            out.pop();
        }
        else if (seg && seg !== '.')
            out.push(seg);
    }
    return out.join('/');
}
const noHost = () => l10n('workbench.ui.no-local-host-static-build', 'This page has no local host (the static web build): generative models and the 3D geometry service need the desktop app or `commandagi daemon`');

/**
 * An observe answered as lines of JSON (`delivery: "chunks"`: docs/local-platform.md § body by body) → the answer as
 * the door gives it whole (`{ outputs, result, ran, versions? }`). Each `body` line goes to `onBody` as it arrives; a
 * `failed` line throws its error.
 */
export async function observeLines(stream, onBody) {
    const reader = stream.getReader(), decoder = new TextDecoder(), chunks = [];
    let rest = '', end = null;
    const line = text => {
        if (!text.trim())
            return;
        const c = JSON.parse(text);
        if (c.kind === 'failed')
            throw Error(c.reason ?? c.error);
        chunks.push(c);
        if (c.kind === 'end')
            end = c;
        else if (c.kind === 'body')
            onBody?.(c);
    };
    for (;;) {
        const { value, done } = await reader.read();
        if (done)
            break;
        rest += decoder.decode(value, { stream: true });
        for (let at; (at = rest.indexOf('\n')) >= 0; rest = rest.slice(at + 1))
            line(rest.slice(0, at));
    }
    line(rest);
    if (!end)
        throw Error(l10n('workbench.ui.observe-stream-cut', 'The 3D service\'s answer stopped before its end'));
    return { outputs: {}, result: assembleObserveChunks(chunks), ran: end.ran, ...(end.versions ? { versions: end.versions } : {}) };
}

export function createBackendClient({ fetchImpl = (...a) => fetch(...a), token = () => document.querySelector('meta[name="commandagi-window"]')?.content ?? '', search = () => globalThis.location?.search ?? '', pageKernel = sharedPageKernel(), places = () => setting('kernels.3d.place'), isPrivate = () => setting('kernels.private') === true, predict = () => setting('kernels.3d.predict') === true, spendCap = () => setting('kernels.spendCapMicros'), idle = work => (globalThis.requestIdleCallback ?? setTimeout)(work), scheduler = createKernelScheduler(), observeWaitMs = 120000 } = {}) {
    let cached = null;
    /** A share's document answer in flight, by token, and each placed part's fetch it started, by token and path. */
    const manifests = new Map(), prefetched = new Map();
    /**
     * { generate, threeD: { observe, optimize, import }, kicad, platform, rust } each { available, via?, reason? };
     * `rust` (the hosted site's only: a local host compiles its page's Rust itself) names the platform's compile door.
     */
    function services() {
        // The hosted site has no local host: its page asks /host.json first and never asks /backend/services.json, whose
        // 404 was an error in every visitor's console.
        return cached ??= hosted().then(site => site ? Promise.reject(Object.assign(Error(noHost()), { noHost: true, site })) : fetchImpl('/backend/services.json', { cache: 'no-store' })).then(async r => {
            if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json'))
                throw Object.assign(Error(noHost()), { noHost: true });
            return r.json();
        }).catch(async (e) => {
            const off = { available: false, reason: e.noHost ? noHost() : l10n('workbench.ui.the-local-host-did-not-answer-2', 'The local host did not answer: {message}', { message: e.message }) };
            const site = e.noHost ? e.site ?? await hosted() : null;
            const observe = site?.signedIn ? { available: true, via: 'platform', hosted: true, costMicrosPerSecond: cloudPrice('3d') } : site?.preview ? { available: true, via: 'platform', hosted: true, preview: true } : site ? { available: false, reason: l10n('workbench.ui.hosted-3d-needs-sign-in', 'Sign in to draw solids here: the platform\'s 3D design service rebuilds them (or open the file in the desktop app or `commandagi daemon`)') } : off;
            // The Drive renderer's page imports the `.blend` it draws through the picture's import door, and nothing else.
            const imports = site?.preview ? { available: true, via: 'platform', hosted: true, preview: true } : off;
            // A `.rs` is compiled by the platform's 3D service: at the picture's door, as the signed-in person, or
            // through the share link this page opened (signed out: only a file the link shares).
            const share = shareTokenOf(search());
            const rust = site?.preview ? { available: true, route: '/platform/v1/threed/preview/code/rust' }
                : site?.signedIn ? { available: true, route: '/platform/v1/code/rust' }
                    : site && share ? { available: true, route: `${sharePath(share)}/code/rust` }
                        : site ? { available: false, reason: l10n('workbench.ui.hosted-rust-needs-sign-in', 'Sign in to run a Rust file here: the platform compiles it (or open the file in the desktop app or `commandagi daemon`)') } : off;
            return { platform: off, generate: off, threeD: { observe, optimize: off, import: imports }, kicad: off, rust };
        });
    }
    /** The hosted site (no local host): { signedIn, preview } from its `/host.json` and `/platform.json`, or null elsewhere. */
    async function hosted() {
        const read = u => fetchImpl(u, { cache: 'no-store' }).then(r => r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null, () => null);
        const host = await read('/host.json');
        if (host?.kind !== 'hosted')
            return null;
        const platform = await read('/platform.json');
        return { signedIn: platform?.state === 'linked', preview: platform?.state !== 'linked' && platform?.preview === true };
    }
    // A private document's request says so: the host then places none of it in the cloud (`kernels.private`).
    const post = (route, body, { signal, headers = {}, raw = false } = {}) => fetchImpl(route, { method: 'POST', signal, headers: { 'x-commandagi-window': token(), ...(raw ? {} : { 'content-type': 'application/json' }), ...(isPrivate() ? { 'x-commandagi-private': '1' } : {}), ...headers }, body: raw ? body : JSON.stringify(body) });
    /** Forget the cached answer and ask the host again. */
    const refresh = () => { cached = null; return services(); };
    /**
     * The current state of `pick(services)`. A remembered "available" is used as it is (the request itself says if that
     * changed). A remembered "not available" is asked again, so a 3D service installed or a sign-in made while the
     * page is open takes effect on the next request or Retry, not only after a reload.
     */
    const current = async (pick) => { const s = pick(await services()); return s.available ? s : pick(await refresh()); };
    /** Throws the host's reason when `pick(services)` is not available here. */
    const need = async (pick) => { const s = await current(pick); if (!s.available)
        throw Error(s.reason); };
    /** The 3D kernel's door for `op` where `via` says the kernel is reached (the local host, or the hosted platform). */
    const kernelDoor = (via, op) => `${via.hosted ? '/platform/v1' : '/backend'}/kernels/3d/v1/${op}`;
    /**
     * The kernel contract's request: the document by its content id and bytes, and the op's own fields. To the platform's
     * door, each placed file in a cloud drive goes by its address and sha256 alone (`partsByAddress`): the platform's 3D
     * service reads it, so a large assembly is not sent with every edit. To the local host, each placed file of its own
     * drives goes so too (`via.reads`, its `local://<host>/` addresses): the host's 3D service reads it there, and the
     * request stays under the host's bound (the exocortex helmet places 79 MB of STEP files).
     */
    const contract = async (docText, params, via) => ({ inputs: { doc: await kernelFile(String(docText ?? '')) }, params: via?.hosted ? partsByAddress(params) : partsByAddress(params, Array.isArray(via?.reads) ? via.reads : []) });
    /** What the editors read of a kernel answer: its result, with where it ran and the version of each placed file it built (`versions`). */
    const resultOf = answer => answer && { ...answer.result, ran: answer.ran, ...(answer.versions ? { versions: answer.versions } : {}) };
    /** The places of `kernels.3d.place`; a value the setting's check would refuse counts as unset. */
    const placesHere = () => { try {
        return kernelPlaces('3d', places());
    }
    catch {
        return kernelPlaces('3d', null);
    } };
    /**
     * `op` (one of `PAGE_KERNEL_OPS`) on the page's own kernel → its result with `ran` (place "page"), or null when it
     * fell (the page cannot run it, or it has no answer for this document). Any other answer is the answer: a refusal
     * throws its reason.
     */
    async function onPage(op, docText, params, signal, onBody) {
        // The page's kernel takes the caller's signal (page-kernel.js): a build nobody wants is cancelled there. `onBody`:
        // an observe's bodies as its rebuild makes each final.
        const page = signal || onBody ? (path, request) => pageKernel(path, request, { signal, onBody }) : pageKernel;
        const out = await callKernel({ kernel: '3d', op, files: { doc: String(docText ?? '') }, params, places: ['page'], at: { page } });
        if (out.status === 200)
            return resultOf(out.body);
        if (out.status === 503 && out.body.error === 'kernel_unavailable')
            return null;
        throw Error(l10n('workbench.ui.page-kernel-refused', 'The page\'s 3D kernel could not run {op} on this document: {reason}', { op, reason: out.body.reason ?? out.body.error ?? `HTTP ${out.status}` }));
    }
    /** The spend cap of a build in micro-USD (`kernels.spendCapMicros`), or null for none. */
    const capHere = () => { const v = spendCap(); return Number.isInteger(v) && v >= 0 ? v : null; };
    /** Where a door's kernel runs: the hosted site's and a host's `cloud` place are the cloud. */
    const doorPlace = via => (via?.hosted || via?.via === 'cloud' || via?.via === 'platform' ? 'cloud' : 'local');
    /** What a second of the door's kernel costs (micro-USD): nothing on this computer; the cloud's as its door states it, else as the kernel contract does (`cloudPrice`). */
    const doorCost = (place, via) => (place === 'cloud' ? (Number.isFinite(via?.costMicrosPerSecond) ? via.costMicrosPerSecond : cloudPrice('3d')) : 0);
    /** The last door the services named, for the price `firstOf` reads before a request. */
    let lastVia = null;
    /** The probe in flight (an idle copy of an answered op to an executor not measured yet), and the builds in flight. */
    let probe = null, building = 0, exploring = false;
    /**
     * `op` where `kernels.3d.place` puts it: an op the page's kernel answers goes to the page first when the setting
     * lists `page` first, else to the door (`door(via)`), and to the page after it when the door has no place for the
     * kernel. Any other op goes to the door, or throws why there is none. An idle probe is cancelled first: it never
     * delays an edit.
     */
    async function placed(op, docText, params, door, signal, pageParams = params, onBody) {
        probe?.abort();
        building++;
        try {
            const out = await placedNow(op, docText, params, door, signal, pageParams, onBody);
            if (out)
                void explorePeer(op, docText, params, door, pageParams, out.ran?.place === 'page' ? 'page' : 'door');
            return out;
        }
        finally {
            building--;
        }
    }
    async function placedNow(op, docText, params, door, signal, pageParams, onBody) {
        const order = placesHere(), page = (PAGE_KERNEL_OPS.includes(op) || PAGE_FALLBACK_OPS.includes(op)) && order.includes('page') && !!pageKernel, pageFirst = page && PAGE_KERNEL_OPS.includes(op) && firstOf(op, order) === 'page';
        const timed = async (executor, work) => { const began = performance.now(), out = await work(); if (out) scheduler.record(executor, op, 1, performance.now() - began); return out; };
        const first = pageFirst ? await timed('page', () => onPage(op, docText, pageParams, signal, onBody)) : null;
        if (first)
            return first;
        const via = await current(s => s.threeD.observe);
        lastVia = via;
        if (!via.available) {
            const after = page && !pageFirst ? await onPage(op, docText, pageParams, signal, onBody) : null;
            if (after)
                return after;
            throw Error(via.reason);
        }
        // The hosted site's door is the cloud: a private document is not sent there.
        if (via.hosted && isPrivate())
            throw Object.assign(Error(l10n('workbench.ui.private-document-stays-here', 'This document is private: it is built only on this computer, and this page has no kernel here that can build it')), { retryable: false });
        // Under a spend cap, a door that charges goes only where its price is stated and the build's estimate is within
        // it, and its request is cancelled when the time it has run costs the cap.
        const cap = capHere(), place = doorPlace(via);
        let limit = null;
        if (cap !== null && place === 'cloud') {
            const price = doorCost(place, via), door1 = { id: 'door', place, costPerSecond: price, priorMsPerUnit: 2 };
            const estimate = scheduler.estimate(door1, op, 1, [door1, { id: 'page', place: 'page', priorMsPerUnit: 1 }]);
            if (price === null || (price * estimate) / 1000 > cap) {
                const after = page && !pageFirst ? await onPage(op, docText, pageParams, signal, onBody) : null;
                if (after)
                    return after;
                throw Object.assign(Error(l10n('workbench.ui.kernel-spend-cap', 'This build would run in the cloud, and your spend cap for a kernel build (kernels.spendCapMicros) does not allow it')), { retryable: false });
            }
            limit = AbortSignal.timeout(Math.min(2 ** 31 - 1, Math.max(1, Math.ceil((cap / price) * 1000))));
        }
        const out = await timed('door', () => door(via, limit ? (signal ? AbortSignal.any([signal, limit]) : limit) : signal));
        if (!out && limit?.aborted && !signal?.aborted)
            throw Object.assign(Error(l10n('workbench.ui.kernel-spend-cap-reached', 'This build was stopped in the cloud when it reached your spend cap for a kernel build (kernels.spendCapMicros)')), { retryable: false });
        return out;
    }
    /**
     * Bounded exploration (docs/local-platform.md § the scheduler): after an answer, when the scheduler has not measured
     * the other place for `op` and the answer was cheap, the same request goes there once the page is idle, and its time
     * is recorded; its answer is dropped. The next build cancels it.
     */
    async function explorePeer(op, docText, params, door, pageParams, ranOn) {
        if (!PAGE_KERNEL_OPS.includes(op) || probe || exploring || building > 1)
            return;
        const ran = scheduler.measured(ranOn, op);
        if (!ran || ran.msPerUnit > PROBE_MAX_MS)
            return;
        exploring = true;
        // The door as the services name it now (asked once, after the answer: the edit has its result already).
        const via = await current(s => s.threeD.observe).catch(() => null);
        exploring = false;
        if (probe || building > 0)
            return;
        const order = placesHere();
        const executors = [];
        if (ranOn !== 'page' && order.includes('page') && pageKernel)
            executors.push({ id: 'page', place: 'page', costPerSecond: 0 });
        if (ranOn !== 'door' && via?.available && order.some(p => p !== 'page')) {
            const place = doorPlace(via);
            if (!(place === 'cloud' && isPrivate()))
                executors.push({ id: 'door', place, costPerSecond: doorCost(place, via) });
        }
        const pick = scheduler.explore(executors, op, { private: isPrivate() });
        if (!pick)
            return;
        const ac = new AbortController();
        probe = ac;
        idle(async () => {
            if (building > 0 || ac.signal.aborted) {
                scheduler.probed(pick, op, 'aborted');
                if (probe === ac)
                    probe = null;
                return;
            }
            const began = performance.now();
            try {
                const out = pick === 'page' ? await onPage(op, docText, pageParams, ac.signal) : await door(via, ac.signal);
                scheduler.probed(pick, op, ac.signal.aborted ? 'aborted' : out ? performance.now() - began : 'failed');
            }
            catch {
                scheduler.probed(pick, op, ac.signal.aborted ? 'aborted' : 'failed');
            }
            finally {
                if (probe === ac)
                    probe = null;
            }
        });
    }
    /**
     * Where an op the page's kernel answers goes first, of the page and the door (docs/local-platform.md § kernels, the
     * scheduler): where it is measured to finish first, with hysteresis; before any measurement, the setting's order (the
     * place listed first is estimated faster). A private document's door is this computer's service alone: where the
     * setting lists only the cloud after the page, the page is the only place.
     */
    function firstOf(op, order) {
        const pageAt = order.indexOf('page');
        const door = order.filter(p => p !== 'page' && !(p === 'cloud' && isPrivate()));
        if (pageAt < 0 || !door.length)
            return pageAt < 0 ? door[0] : 'page';
        const doorFirst = order.indexOf(door[0]) < pageAt;
        const cap = capHere();
        const executors = [{ id: 'page', place: 'page', priorMsPerUnit: doorFirst ? 2 : 1 }, { id: 'door', place: door[0], priorMsPerUnit: doorFirst ? 1 : 2, costPerSecond: doorCost(door[0], lastVia) }];
        const [placed] = scheduler.place([{ id: op, opClass: op, work: 1 }], executors, { private: isPrivate(), spendCap: cap ?? Infinity }).placements;
        return placed?.executor === 'page' ? 'page' : door[0];
    }
    const failure = async (r, what) => { const f = await r.json().catch(() => null); return Error(`${what}: ${f?.reason ?? f?.message ?? f?.error ?? `HTTP ${r.status}`}`); };
    /**
     * Post an observation and wait while no place of the 3D design service answers (`unavailable`: each that failed is
     * held for a while) for at most `waitMs` (two minutes; the Drive renderer's page, which draws after the write and has
     * no person waiting, 270 s). The window bounds the waiting, not a build that has started: a request in flight may
     * run `BUILD_MS` (a bench of a hundred placed STEP parts builds for minutes on this computer's kernel).
     */
    async function observeVia(route, body, signal, waitMs = observeWaitMs, onBody) {
        const deadline = AbortSignal.timeout(waitMs), lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const request = () => { const cap = AbortSignal.timeout(BUILD_MS); return signal ? AbortSignal.any([signal, cap]) : cap; };
        // `final`: the door refused the document itself (422, 403, 402), so the same request gets the same answer and the
        // 3D app offers no Retry for it. A rate limit passes; a missing kernel can be installed.
        let refusal = null, final = true;
        try {
            for (let attempt = 0; attempt < waitMs / 2000 && !lifetime.aborted; attempt++) {
                const r = await post(route, body, { signal: request() });
                // A share's door answers one compact build (docs/embeds.md § the build answer): its bytes, decoded by the 3D app.
                // `stale`: the last build kept before the files changed (the request took one), not the files as they are.
                // Body by body (`delivery: "chunks"`): each body to `onBody` as it comes, and the whole answer from the lines.
                if (r.ok && (r.headers.get('content-type') ?? '').startsWith('application/x-ndjson'))
                    return await observeLines(r.body, onBody);
                if (r.ok)
                    return (r.headers.get('content-type') ?? '').startsWith(BUILD_TYPE) ? { build: new Uint8Array(await r.arrayBuffer()), ...(r.headers.get('x-commandagi-build') === 'stale' ? { stale: true } : {}) } : await r.json();
                if (r.status === 429) {
                    refusal = l10n('workbench.ui.shared-3d-rate-limited', 'Too many 3D rebuilds through this link; try again in a minute');
                    final = false;
                    // The limit passes: the first visit of an assembly of many parts builds more of them than a minute allows.
                    const wait = Math.min(60, Number(r.headers.get('retry-after')) || 60) * 1000;
                    await new Promise((resolve, reject) => { const t = setTimeout(resolve, wait); lifetime.addEventListener('abort', () => { clearTimeout(t); reject(lifetime.reason); }, { once: true }); });
                    continue;
                }
                // A document the door does not rebuild (a share link's code part that no hosted service runs; a document the
                // link or the picture does not reach; a Python part whose payer has no credits): its own sentence, which
                // names why. A retry would get the same answer.
                if (r.status === 422 || r.status === 403 || r.status === 402)
                    refusal = (await r.json().catch(() => ({}))).detail ?? null;
                if (r.status !== 503)
                    break;
                const f = await r.json().catch(() => ({}));
                if (f.reason !== 'unavailable') {
                    // No place has the kernel (not installed, not signed in, not configured): its sentence, never retried
                    // here; the person may install or sign in, then Retry.
                    if (f.error === 'kernel_unavailable' && f.reason) {
                        refusal = f.reason;
                        final = false;
                    }
                    break;
                }
                await new Promise((resolve, reject) => { const t = setTimeout(resolve, 2000); lifetime.addEventListener('abort', () => { clearTimeout(t); reject(lifetime.reason); }, { once: true }); });
            }
        }
        catch { }
        if (refusal)
            throw Object.assign(Error(refusal), { retryable: !final });
        if (deadline.aborted && !signal?.aborted)
            throw Error(l10n('workbench.ui.the-3d-service-is-still-starting', 'The 3D service is still starting. Your geometry is unchanged; it will rebuild on the next edit.'));
        return null;
    }
    async function opVia(route, name, body, signal) {
        const r = await post(route, body, { signal });
        if (r.status === 429)
            throw Error(l10n('workbench.ui.shared-3d-rate-limited', 'Too many 3D rebuilds through this link; try again in a minute'));
        if (!r.ok)
            throw await failure(r, l10n('workbench.ui.the-3d-service-could-not-run-op', 'The 3D service could not run {op}', { op: name }));
        return r.json();
    }
    return {
        services,
        /** Forget the cached answer (after a sign-in, or a 3D service that started since). */
        refresh,
        /**
         * Run a generative model → { generationId, modelId, task, output, file: { name, type, contentType }, bytes } or
         * null when nothing here can serve it (the editor greys out its Generate). A real failure throws with the reason.
         */
        async generate(req) {
            if (!(await current(s => s.generate)).available)
                return null;
            const r = await post('/backend/generate', req);
            if (!r.ok) {
                if (r.status === 503)
                    return null;
                throw await failure(r, l10n('workbench.ui.generation-failed', 'Generation failed'));
            }
            const out = await r.json();
            const bytes = Uint8Array.from(atob(out.bytesBase64), c => c.charCodeAt(0));
            delete out.bytesBase64;
            return { ...out, bytes };
        },
        /**
         * A photo to a jointed 3D document on this computer's host (POST /backend/threed/articulate): image to 3D, the
         * joints a vision model proposes, a sweep for each, the mesh cut into the parts →
         * { document, files: { name: bytes } (paths from the photo's folder), works, refused, fit, usd }. The page writes the files.
         */
        async articulate({ bytes, name }) {
            let s = '';
            for (let i = 0; i < bytes.length; i += 0x8000)
                s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            const r = await post('/backend/threed/articulate', { photoBase64: btoa(s), name });
            if (!r.ok)
                throw await failure(r, l10n('workbench.ui.the-photo-could-not-be-jointed', 'The photo could not be made a jointed 3D document'));
            const out = await r.json();
            return { ...out, files: Object.fromEntries(Object.entries(out.files).map(([k, v]) => [k, Uint8Array.from(atob(v), c => c.charCodeAt(0))])) };
        },
        /**
         * Start the page's kernel before a 3D document is observed (the engine's `/v1/prepare`, eval/src/engine.ts),
         * and the builds of the placed STEP and IGES files in `parts` it does not keep, each with its sha256 (the editor
         * sends each placed file as soon as it has read it). Only where the page's kernel is the first place, and never on the Drive renderer's page.
         * It answers nothing and refuses nothing: the observe says what failed.
         */
        /**
         * Start the page's kernel workers and warm them while the shell idles (page-kernel.js `warm`): the first 3D
         * document then finds them warm, and its first build can split. Only where the setting lists the page's kernel,
         * never on the Drive renderer's page; the kernel itself warms nothing on a hidden page, with Save-Data or on a low
         * battery. → how many workers are warm.
         */
        async warmKernel() {
            if (!pageKernel?.warm || !placesHere().includes('page') || pageKernelRefusal())
                return 0;
            if ((await services().catch(() => null))?.threeD?.observe?.preview)
                return 0;
            return pageKernel.warm();
        },
        async prepare(parts) {
            if (!pageKernel || placesHere()[0] !== 'page')
                return;
            if ((await services().catch(() => null))?.threeD?.observe?.preview)
                return;
            await pageKernel('/v1/prepare', { params: parts ? { parts } : {} }).catch(() => undefined);
        },
        /**
         * The b-rep observation of a 3D document's draft (its graph): { observation, meshes } | null. It waits while no place
         * of the 3D design service answers ("unavailable") for at most two minutes. A refusal that the host explained throws with its
         * sentence. Anything else is null (a visible failed rebuild, never an empty scene). `parts`: the files an assembly
         * places (as `op` takes them), so its placed files are built as its own bodies. `ask`: the editor's `revision` of
         * the text (the answer echoes it) and its `focus` (the bodies its edit can reach: only those come back whole), the
         * same params on the page's kernel and on the door. `onBody`: each body as soon as the build made it final, on
         * the page's kernel (page-kernel.js), this computer's door and the platform's.
         */
        async observe(docId, docText, digest, signal, parts, placedPart, ask, onBody) {
            // The picture door names the document by its address (`docId`), and checks it against the drawn file.
            if ((await services()).threeD.observe.preview)
                return observeVia('/platform/v1/threed/preview/observe', { address: docId, docText, digest }, signal, 270000);
            const params = { digest, ...(parts ? { parts } : {}), ...(Number.isInteger(ask?.revision) ? { revision: ask.revision } : {}), ...(Array.isArray(ask?.focus) ? { focus: [...ask.focus] } : {}), ...(ask?.open === true ? { open: true } : {}) };
            // The page's own kernel answers the whole document's placed copies as instances (each shape once, each copy its
            // motion): the editor draws them so (a factory hall places a few members thousands of times). A placed part
            // built alone is read body by body, and the service's answer is the contract's.
            const pageParams = placedPart ? params : { ...params, instances: true };
            // This computer's door and the platform's stream the build body by body to `onBody`. When an assembly places
            // 3D documents (`docText`), also request instances so repeated sub-assemblies (e.g. 18 cabinets) share one
            // source mesh instead of exceeding V8's string limit on JSON serialization.
            const hasPlacedDocs = !placedPart && !!parts && Object.values(parts).some(p => p && typeof p === 'object' && 'docText' in p);
            const doorParams = { ...params, ...(hasPlacedDocs ? { instances: true } : {}), ...(onBody ? { delivery: 'chunks' } : {}) };
            return placed('observe', docText, params, async (via, s = signal) => resultOf(await observeVia(kernelDoor(via, 'observe'), await contract(docText, doorParams, via), s, observeWaitMs, onBody)), signal, pageParams, onBody);
        },
        /**
         * A document session for the 3D document on screen (docs/local-platform.md § kernels, the document session), or
         * null when its builds go to no service that holds one: the picture door, the page's own kernel placed first
         * (`firstOf`), or no 3D kernel here. Where the builds go to this computer's 3D service, the session is the
         * service's, through this host; where they go to the cloud (the hosted site, or a host whose first place of the
         * 3D kernel is `cloud`), it is the platform's (§ the document session in the cloud), named by the document's
         * address `docId`, and a private document has none there. → { socket, post, private, predict }: the socket's
         * address (the hosted site's door, or this host's, which dials the platform with the account key it holds), the
         * same messages over HTTPS, and the two settings the session reads. A drag's preview never goes here: it stays on the
         * page's kernel (`preview`).
         */
        async session(docId) {
            const order = placesHere();
            const s = await services().catch(() => null);
            const observe = s?.threeD?.observe;
            if (!observe?.available || observe.preview)
                return null;
            const pageRuns = order.includes('page') && !!pageKernel && !pageKernelRefusal();
            if (pageRuns && firstOf('observe', order) === 'page')
                return null;
            const origin = globalThis.location?.origin ?? '';
            const refusedBy = async (r) => { if (!r.ok)
                throw await failure(r, l10n('workbench.ui.the-3d-session-was-refused', 'The 3D service refused the document session')); return r.json(); };
            if (observe.hosted || observe.via === 'cloud') {
                if (isPrivate() || typeof docId !== 'string' || !docId)
                    return null;
                const door = `/platform/v1/kernels/3d/session?doc=${encodeURIComponent(docId)}`;
                return { socket: `${origin.replace(/^http/, 'ws')}${door}`, post: async (body, signal) => refusedBy(await post(door, body, { signal })), private: false, predict: predict() };
            }
            if (!order.includes('local'))
                return null;
            const socket = `${origin.replace(/^http/, 'ws')}/backend/kernels/3d/session?window=${encodeURIComponent(token())}${isPrivate() ? '&private=1' : ''}`;
            return { socket, post: async (body, signal) => refusedBy(await post('/backend/kernels/3d/session', body, { signal })), private: isPrivate(), predict: predict() };
        },
        /**
         * THE LIVE PREVIEW of a 3D document's draft (an operation's panel before Apply), on the page's own kernel only:
         * { bodies, unchanged, errors, ms } (the engine's `PreviewAnswer`): the triangles of each body the draft changed,
         * built from the page's feature cache. `of`: the sha256 of the document text it previews over, which the page's
         * kernel built (the preview goes to the worker that holds its features). `assembly`: the document places files, which
         * that kernel kept from the observe `of` names. Null where the page cannot run its kernel, or did not build the
         * assembly: a preview needs no round trip, or it is not live.
         */
        async preview(docText, signal, of, assembly) {
            if (!pageKernel || !placesHere().includes('page'))
                return null;
            return onPage('preview', docText, { ...(of ? { of } : {}), ...(assembly ? { assembly: true } : {}) }, signal);
        },
        /**
         * The observation of a `.3d.tsx` that someone shared by link (docs/shares.md § a shared 3D model's solids), also when
         * signed out. The token is the authority: the platform builds the `.3d.tsx` at `path` (the opened file's path in the
         * owner's drive, or a placed part's) as it evaluates that file, and only when the link shares it; `docText` is not
         * sent. The answer is the door's compact build, `{ build }` (docs/embeds.md § the build answer).
         *
         * `stale`: the document may be answered by its last kept build when its files changed since and the new build is
         * not kept yet (docs/shares.md § the last build while the next one builds). That answer is `{ build, stale: true,
         * fresh }`: `fresh` is the second ask, made at once, for the build of the files as they are; once it lands, a
         * placed part is asked for by the key the new answer lists. The editor takes a last build; a picture does not.
         */
        async observeShared(token, path, _docText, digest, signal, placed, { stale = false } = {}) {
            const route = `${sharePath(token)}/threed/observe`;
            if (!placed) {
                // The document itself is built apart from the files it places; its answer lists each placed 3D document's
                // kept build by key, and each is fetched now, together, while the page still reads and runs the parts.
                const prefetch = answer => {
                    for (const part of answer?.build ? buildParts(answer.build) : []) {
                        const k = `${token}\n${part.path}`;
                        prefetched.set(k, fetchImpl(`${sharePath(token)}/builds/${part.key}`).then(async (r) => (r.ok ? { build: new Uint8Array(await r.arrayBuffer()) } : null)).catch(() => null));
                        // A part the page does not ask for (it no longer places it) is not held.
                        setTimeout(() => prefetched.delete(k), 300_000).unref?.();
                    }
                    return answer;
                };
                const asked = observeVia(route, { path, digest, apart: true, ...(stale ? { stale: true } : {}) }, signal).then(prefetch).then(answer => {
                    if (!answer?.stale)
                        return answer;
                    // The parts the page asks for while it shows the last build are that build's; after the new one lands, its own.
                    const fresh = observeVia(route, { path, digest, apart: true }, signal).then(prefetch);
                    fresh.then(() => manifests.set(token, fresh.catch(() => null)), () => undefined);
                    return { ...answer, fresh };
                });
                manifests.set(token, asked.catch(() => null));
                return asked;
            }
            // A placed part is observed by its own path (its build is kept by its own files), apart from the files it
            // places (the 3D app observes each of those itself and draws them in it), from its fetch when its assembly's
            // answer listed it.
            const at = refFrom(path, placed.path ?? placed.fileName ?? '');
            if (at === null)
                throw Error(l10n('workbench.ui.placed-part-outside-link', '{name} is not a file this link shares', { name: placed.path ?? placed.fileName ?? placed.id }));
            await manifests.get(token);
            const key = `${token}\n${at}`, fetched = prefetched.get(key);
            prefetched.delete(key);
            return (await fetched) ?? observeVia(route, { path: at, digest, apart: true }, signal);
        },
        /**
         * One of the 3D kernel's ops on a 3D document's draft, through the door `observe` uses: `export` { format: step | iges, bodies? } → { content, products? },
         * `measure` { measures: [{ quantity, a, b? }] } → { results }, `interference` { clearance?, bodies? } → the report,
         * `drawing` { direction, up, bodies? } → { projection }, `tessellate` { deflection } → { bodies }, `check`
         * { parts?, devices?, materials? } → the report (the page's kernel runs it too, so with no service). Throws the
         * reason when it cannot run: for a build in which a feature failed, the sentence that names each one.
         */
        async op(name, body, signal) {
            const { docText, ...params } = body ?? {};
            return placed(name, docText, params, async (via, s = signal) => resultOf(await opVia(kernelDoor(via, name), name, await contract(docText, params, via), s)), signal);
        },
        /** {@link op} on a `.3d.tsx` that someone shared by link, also when signed out (the platform runs it only on what the link shares). */
        async opShared(token, path, name, body, signal) {
            return opVia(`${sharePath(token)}/threed/op`, name, { ...body, op: name, path }, signal);
        },
        /**
         * One op of the fea kernel (the 3D app's study mode: a load case at a mesh level), through the local host's
         * kernel door (`/backend/kernels/fea/v1/<op>`, the kernel contract: `files` { step, study } as texts) →
         * { status, body } as the kernel answered, a refusal included (study-run.js records it). Throws the host's reason
         * when no place here runs the fea kernel.
         */
        async fea(op, files, params, signal) {
            await need(s => s.fea ?? { available: false, reason: noHost() });
            const inputs = {};
            for (const [name, text] of Object.entries(files ?? {}))
                inputs[name] = await kernelFile(String(text ?? ''));
            const r = await post(`/backend/kernels/fea/v1/${op}`, { inputs, params }, { signal });
            const body = await r.json().catch(() => null);
            return { status: r.status, body: body ?? { error: `HTTP ${r.status}` } }; // i18n-ignore: the kernel's own status, recorded in a run
        },
        /**
         * One op of the flow kernel (the study mode's flow study: `solve`, each patch's STL by its name as text), through
         * the local host's kernel door (`/backend/kernels/flow/v1/<op>`) → { status, body } as the kernel answered.
         * Throws the host's reason when no place here runs the flow kernel.
         */
        async flow(op, files, params, signal) {
            await need(s => s.flow ?? { available: false, reason: noHost() });
            const inputs = {};
            for (const [name, text] of Object.entries(files ?? {}))
                inputs[name] = await kernelFile(String(text ?? ''));
            const r = await post(`/backend/kernels/flow/v1/${op}`, { inputs, params }, { signal });
            const body = await r.json().catch(() => null);
            return { status: r.status, body: body ?? { error: `HTTP ${r.status}` } }; // i18n-ignore: the kernel's own status, recorded in a run
        },
        /** A KiCad board (`pcb`, with `layers`) or schematic (`sch`) drawn by KiCad itself on the host: { svg, version, kind, layers? }. Throws the host's reason. */
        async renderKicad(kind, text, { layers, blackAndWhite = false, signal } = {}) {
            await need(s => s.kicad);
            const r = await post('/backend/kicad/render', { kind, text, layers, blackAndWhite }, { signal });
            if (!r.ok)
                throw await failure(r, 'KiCad');
            return r.json();
        },
        /** Parameter optimization (`mode: 'optimization'`) or a scene solve (`'scene'`) of a draft. Throws when refused. */
        async solve(docText, mode, signal, materials) {
            await need(s => s.threeD.optimize);
            const r = await post('/backend/threed/optimize', { docText, mode, ...(Array.isArray(materials) && materials.length ? { materials } : {}) }, { signal });
            if (r.status === 499)
                throw new DOMException('cancelled', 'AbortError');
            if (!r.ok)
                throw await failure(r, mode === 'scene' ? l10n('workbench.ui.scene-solve-refused', 'Scene solve refused') : l10n('workbench.ui.optimization-refused', 'Optimization refused'));
            return r.json();
        },
        /**
         * A mesh (STL bytes) sliced at the route the 3D app's slicing mode posts to (`route`: its `sliceRequestPath`,
         * `/platform/v1/fab/slice?…`): { gcode, lines, … , ran }. The local host answers it with the slicer kernel
         * (`kernels.slicer.place`: this computer's slicer, else the platform's, signed in); on the hosted site the
         * platform answers it with the session. Throws the reason.
         */
        async slice(route, stl, signal) {
            const s = await current(x => x.slicer ?? x.platform);
            if (!s.available && !(await services()).threeD.observe.hosted)
                throw Error(s.reason);
            const r = await post(route, stl, { signal, raw: true, headers: { 'content-type': 'model/stl' } });
            const out = await r.json().catch(() => null);
            if (r.ok && out?.status === 'ok' && typeof out.gcode === 'string')
                return out;
            throw Error(out?.reason ?? out?.detail ?? out?.error ?? out?.status ?? `HTTP ${r.status}`); // i18n-ignore: the service's own words, else its HTTP status
        },
        /**
         * A `.rs` file compiled to WebAssembly by the platform (docs/code-sandbox.md § Rust in the 3D service), for a page
         * with no local host: the module's bytes, which the page's code sandbox runs. A refusal throws its own sentence
         * (the compiler's first error by line, no credits, a file the link does not share, no place with a Rust sandbox):
         * the platform already tried every place of the 3D design service.
         */
        async compileRust({ path, source }, signal) {
            const via = (await current(s => s.rust ?? { available: false, reason: noHost() }));
            if (!via.available)
                throw Error(via.reason);
            const r = await post(via.route, { path, source }, { signal });
            if (r.ok)
                return r.arrayBuffer();
            const f = await r.json().catch(() => ({}));
            throw Error(f.detail ?? f.error ?? `HTTP ${r.status}`); // i18n-ignore: the platform's own sentence, else its HTTP status
        },
        /** A .blend decoded into a native document: { docText, warnings }. Throws with the reason when it cannot. */
        /** `address`: the file's (the picture door imports the drawn file itself, by its address, and never the page's bytes). */
        async importBlend(bytes, name, signal, address = null) {
            await need(s => s.threeD.import);
            const via = (await services()).threeD.import;
            const r = via.preview
                ? await post('/platform/v1/threed/preview/import', { address }, { signal })
                : await post('/backend/threed/import', bytes, { signal, raw: true, headers: { 'content-type': 'application/octet-stream', 'x-import-name': encodeURIComponent(name) } });
            const out = await r.json().catch(() => ({}));
            if (!r.ok)
                throw Error(typeof out.message === 'string' ? out.message : out.reason ?? l10n('workbench.ui.blender-import-is-unavailable', 'Blender import is unavailable'));
            if (typeof out.docText !== 'string' || !Array.isArray(out.warnings))
                throw Error(l10n('workbench.ui.invalid-blender-import-response', 'Invalid Blender import response'));
            return out;
        }
    };
}
