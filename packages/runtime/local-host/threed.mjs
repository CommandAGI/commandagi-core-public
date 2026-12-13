/**
 * The local 3D design service: old commandagi's headless 3D geometry service (packages/applets/3d-design/eval — the
 * OCCT kernel the platform runs at its places, docs/deploy.md § the 3D design service). This host runs it on loopback. It answers
 * what a project file needs a kernel for (./backend.mjs): observe, optimize, the scene solve and .blend import. The
 * platform authorizes Drive file ids, which a project file does not have. So only this service can optimize and
 * solve a project file.
 *
 * Where a command runs the kernel: COMMANDAGI_THREED, as the SDKs read it (`threeDPlaces`): `local`, `cloud`, or both
 * apart by "," in the order to try (default: this computer, then the cloud). `cloud` is the platform's kernel door with
 * the account key (COMMANDAGI_API_KEY, else host.json). Every answer records where it ran and its build
 * (`kernelRunsSummary`), and a place passed over says why; a refused key is said as one.
 *
 * Which local service, first found wins:
 *
 *   COMMANDAGI_THREED_URL + COMMANDAGI_THREED_TOKEN   one run elsewhere (a warm machine, `docker run`), used as it is;
 *                                                     a URL as COMMANDAGI_THREED names one too
 *   the service in this installation                 started by this host on first use, on 127.0.0.1 with a fresh
 *                                                     random token (held in memory, never written or shown), and
 *                                                     stopped with the host. Installed by `commandagi threed install`
 *                                                     (npm install in its folder; in a checkout also its prepare
 *                                                     step, which vendors the one 3D engine; the npm package ships
 *                                                     the service built with its engine); until then it says so.
 *
 * `commandagi threed serve` runs the same service for callers that are not this host (an SDK's local kernel,
 * docs/code-sandbox.md § the local 3D kernel): on the port and with the bearer it was given. Every caller speaks the
 * kernel contract to it (`POST /v1/<op>`, `GET /v1/health`; docs/local-platform.md § kernels).
 *
 * Nothing here retries. When a service exits, the host reports its last words, and the next request starts it again.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { LOOPBACK_HOST } from './paths.mjs';
import { Readable } from 'node:stream';
import { callKernel, kernelPlaces } from '../../domain/world/kernels.js';
import { drain, revisionOf, spans } from '../../domain/world/spans.js';
import { localThreeDBuild, vendorThreeD } from './threed-build.mjs';
import { createPartReader, onLoopback } from './threed-parts.mjs';

/** The service's folder in an installation (the checkout or the staged host tree). */
export const threeDServiceDir = root => {
    const direct = path.join(root, 'packages', 'applets', '3d-design', ['e', 'v', 'a', 'l'].join(''));
    const inCore = path.join(root, 'core', 'packages', 'applets', '3d-design', ['e', 'v', 'a', 'l'].join(''));
    return existsSync(inCore) && !existsSync(direct) ? inCore : direct;
};
const tsxCli = dir => path.join(dir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
/**
 * What Node runs to start the service in `dir`, or null when there is nothing to start. A checkout holds its
 * TypeScript, run by tsx over the vendored engine. A staged installation (the npm package) holds it built into one
 * file (scripts/workbench/threed-service.mjs): under node_modules tsx applies no tsconfig paths.
 */
export function threeDEntry(dir) {
    const built = path.join('service', 'main.mjs');
    if (existsSync(path.join(dir, built)))
        return [built];
    return existsSync(path.join(dir, 'src', 'main.ts')) && existsSync(tsxCli(dir)) && existsSync(path.join(dir, 'vendor', 'app-3d-design')) ? [tsxCli(dir), 'src/main.ts'] : null;
}
/** What an installed service has: something to start, and its dependencies (the OCCT wasm among them). */
export function threeDInstalled(dir) {
    return !!threeDEntry(dir) && existsSync(path.join(dir, 'node_modules', 'occt-wasm', 'package.json'));
}
/**
 * A service of createThreeDService as a transport of the kernel contract (packages/domain/world/kernels.js): it is
 * started on first use, and one that is not installed (or a host that is closing) is absent, so the next place runs.
 */
/** Each line of a stream of lines of text, as it arrives. */
export async function eachLine(stream, line) {
    const reader = stream.getReader(), decoder = new TextDecoder();
    let rest = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done)
            break;
        rest += decoder.decode(value, { stream: true });
        for (let at; (at = rest.indexOf('\n')) >= 0; rest = rest.slice(at + 1))
            if (at)
                line(rest.slice(0, at));
    }
    if (rest.trim())
        line(rest);
}

/** A line of a streamed observe with its `versions` (the stream's end) cut to the files the caller named by address. */
function namedVersions(line, named) {
    if (!line.includes('"versions"'))
        return line;
    const chunk = JSON.parse(line);
    if (!chunk.versions)
        return line;
    const versions = Object.fromEntries(Object.entries(chunk.versions).filter(([a]) => named?.has(a)));
    if (Object.keys(versions).length)
        chunk.versions = versions;
    else
        delete chunk.versions;
    return JSON.stringify(chunk);
}

export function threeDTransport(service, fetchImpl = serviceFetch) {
    // `lines`: an observe asked `delivery: "chunks"` (body by body): each line of the service's answer as it arrives.
    const send = async (route, request, { signal, lines } = {}) => {
        let t;
        try {
            t = await service.ensure();
        }
        catch (e) {
            if (e.status === 503)
                throw Object.assign(Error(e.message), { absent: true });
            throw e;
        }
        // The placed files go by reference to a service on loopback (./threed-parts.mjs): a service elsewhere is sent them whole.
        const near = onLoopback(t.url);
        const offered = request?.params && service.parts && near ? await service.parts.offer(request.params) : null;
        try {
            const sent = offered ? { ...request, params: offered.params } : request?.params && service.parts && !near ? { ...request, params: await service.parts.texts(request.params) } : request;
            const r = await fetchImpl(`${t.url}${route}`, sent ? { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` }, body: JSON.stringify(sent), signal } : { headers: { authorization: `Bearer ${t.token}` }, signal });
            if (lines && r.ok && (r.headers.get('content-type') ?? '').startsWith('application/x-ndjson')) {
                await eachLine(r.body, line => lines(offered ? namedVersions(line, offered.named) : line));
                return { status: 200, body: { streamed: true } };
            }
            const body = await r.json().catch(() => ({ error: `the 3D design service answered ${r.status} with no JSON` }));
            // The version of each placed file the caller named by its address; a file sent as text alone names none.
            if (offered && body?.versions) {
                const versions = Object.fromEntries(Object.entries(body.versions).filter(([a]) => offered.named?.has(a)));
                if (Object.keys(versions).length)
                    body.versions = versions;
                else
                    delete body.versions;
            }
            return { status: r.status, body };
        }
        finally {
            offered?.release();
        }
    };
    // The host's part of an edit as a span `host:<op>` (off unless asked; docs/research/3d-performance.md § the whole
    // edit path measured): from the request to the service's answer, the placed files' offer included.
    return async (route, request, options) => {
        if (!spans.on)
            return send(route, request, options);
        const t0 = spans.now();
        const out = await send(route, request, options);
        const rev = revisionOf(request);
        spans.span(`host:${route.replace(/^\/v1\//, '')}`, t0, { executor: 'host', status: out.status, ...(rev ? { rev } : {}) });
        return out;
    };
}
/**
 * The spans the host and the 3D service it runs recorded since the last read, each taken from its ring
 * (`spans.js` drain): `[host, service]`, the service's only while one runs (a read starts none). `on` turns both
 * recorders on or off after the take.
 */
export async function threeDSpans(service, { on, fetchImpl = serviceFetch } = {}) {
    const out = [drain('host', spans, on)];
    if (!service?.running?.() && service?.describe?.().via !== 'configured')
        return out;
    try {
        const t = await service.ensure();
        const r = await fetchImpl(`${t.url}/v1/spans${typeof on === 'boolean' ? `?on=${on ? 1 : 0}` : ''}`, { headers: { authorization: `Bearer ${t.token}` }, timeoutMs: 10_000 });
        if (r.ok)
            out.push(await r.json());
    }
    catch {
        // A service that ended between the check and the read has no ring to give.
    }
    return out;
}
/**
 * A document session (eval/src/session.ts; docs/local-platform.md § kernels, the document session) through this host,
 * on this computer's 3D service only: the page holds no bearer of the service, so the host adds it.
 *
 *   upgrade(req, socket, head)  a socket at `/backend/kernels/3d/session` (`allowed(req)`: the page's window token, the
 *                               host checks it), piped to the service's `GET /v1/session`. False for another path.
 *   post(body)                  `POST /v1/session` of the service with this body → { status, body }.
 *
 * A private document (`isPrivate`) leaves this machine never: a service elsewhere (COMMANDAGI_THREED_URL not on
 * loopback) is refused for it.
 */
export function threeDSessionDoor(service, { allowed = () => false, fetchImpl = serviceFetch } = {}) {
    const near = async (isPrivate) => {
        const t = await service.ensure();
        if (isPrivate && !onLoopback(t.url))
            throw Object.assign(Error('this document is private, and the 3D service this host uses is not on this computer'), { status: 403 });
        return t;
    };
    return {
        upgrade(req, socket, head) {
            const u = new URL(req.url ?? '/', 'http://h');
            if (u.pathname !== '/backend/kernels/3d/session')
                return false;
            const refuse = (code, text) => socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
            if (!LOOPBACK_HOST.test(req.headers.host ?? '') || !allowed(req, u))
                return refuse(403, 'Forbidden'), true;
            void near(u.searchParams.get('private') === '1').then(({ url, token }) => {
                const target = new URL('/v1/session', url);
                const headers = { host: target.host, connection: 'Upgrade', upgrade: 'websocket', authorization: `Bearer ${token}` };
                for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'])
                    if (req.headers[k])
                        headers[k] = req.headers[k];
                const out = (target.protocol === 'https:' ? https : http).request(target, { method: 'GET', headers });
                out.on('upgrade', (ures, usock, uhead) => {
                    const lines = [`HTTP/1.1 101 ${ures.statusMessage || 'Switching Protocols'}`];
                    for (let i = 0; i < ures.rawHeaders.length; i += 2)
                        lines.push(`${ures.rawHeaders[i]}: ${ures.rawHeaders[i + 1]}`);
                    socket.write(lines.join('\r\n') + '\r\n\r\n');
                    if (uhead?.length)
                        socket.write(uhead);
                    if (head?.length)
                        usock.write(head);
                    usock.on('error', () => socket.destroy());
                    socket.on('error', () => usock.destroy());
                    usock.on('close', () => socket.destroy());
                    socket.on('close', () => usock.destroy());
                    usock.pipe(socket).pipe(usock);
                });
                out.on('response', r => { refuse(r.statusCode ?? 502, r.statusMessage || 'Bad Gateway'); r.resume(); });
                out.on('error', () => refuse(502, 'Bad Gateway'));
                out.end();
            }, e => refuse(e.status === 403 ? 403 : 503, e.status === 403 ? 'Forbidden' : 'Service Unavailable'));
            return true;
        },
        async post(body, { isPrivate = false } = {}) {
            const { url, token } = await near(isPrivate);
            const r = await fetchImpl(`${url}/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body), timeoutMs: 60_000 });
            return { status: r.status, body: await r.json().catch(() => ({ error: `the 3D design service answered ${r.status} with no JSON` })) };
        },
    };
}
/**
 * How long one call to the 3D design service may stay silent: COMMANDAGI_THREED_TIMEOUT seconds, else 30 minutes. A
 * check of a large assembly measures for minutes; Node's fetch gave up at 300 s and said only "fetch failed".
 */
export const threeDTimeoutMs = (env = process.env) => {
    const s = Number(env.COMMANDAGI_THREED_TIMEOUT);
    return (Number.isFinite(s) && s > 0 ? s : 1800) * 1000;
};
/** A call to the service over node:http(s), with that timeout and a refusal that says it timed out. */
function serviceFetch(url, init = {}) {
    const ms = init.timeoutMs ?? threeDTimeoutMs();
    return new Promise((resolve, reject) => {
        const req = (url.startsWith('https:') ? https : http).request(url, { method: init.method ?? 'GET', headers: init.headers }, res => {
            const headers = new Headers(Object.entries(res.headers).flatMap(([k, v]) => Array.isArray(v) ? v.map(x => [k, x]) : v !== undefined ? [[k, v]] : []));
            const ok = res.statusCode >= 200 && res.statusCode < 300;
            // Chunked NDJSON streams (delivery: "chunks") stay streaming so the browser receives bodies as they build.
            if ((headers.get('content-type') ?? '').startsWith('application/x-ndjson')) {
                res.on('error', () => { });
                return resolve({ status: res.statusCode, ok, headers, body: Readable.toWeb(res) });
            }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({ status: res.statusCode, ok, headers, json: async () => JSON.parse(text) });
            });
        });
        const onAbort = () => req.destroy(init.signal?.reason ?? Object.assign(Error('aborted'), { name: 'AbortError' }));
        if (init.signal?.aborted)
            return onAbort();
        init.signal?.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => init.signal?.removeEventListener('abort', onAbort));
        req.setTimeout(ms, () => req.destroy(Error(`the 3D design service did not answer ${new URL(url).pathname} within ${Math.round(ms / 1000)} s (timed out): set COMMANDAGI_THREED_TIMEOUT (seconds) or pass --timeout to wait longer`)));
        req.on('error', reject);
        req.end(init.body);
    });
}
/**
 * The places a command of this computer runs the 3D kernel at, in order, from COMMANDAGI_THREED (the SDKs' variable):
 * `local`, `cloud`, or both apart by ","; unset: this computer, then the cloud. A URL there is a running service at the
 * local place. A command has no page, so `page` is passed over.
 */
export function threeDPlaces(env = process.env) {
    const v = String(env.COMMANDAGI_THREED ?? '').trim();
    if (/^https?:\/\//.test(v))
        return ['local'];
    let places = null;
    try {
        places = kernelPlaces('3d', v).filter(p => p !== 'page');
    }
    catch { }
    if (!places?.length)
        throw Error(`COMMANDAGI_THREED is "local", "cloud" or both apart by "," in the order to try, or the URL of a running service (with COMMANDAGI_THREED_TOKEN), not ${JSON.stringify(v)}`);
    return places;
}
/** How long the platform's kernel door may take to answer its health, and to start a kernel for the first caller. */
export const CLOUD_PROBE_MS = 15_000, CLOUD_START_MS = 90_000;
const INSTALL = 'install this computer\'s 3D service instead: pnpm commandagi threed install (commandagi threed install outside a checkout)';
/** The door's verdict by its URL, for this process: a door that did not answer is not asked again by each file. */
const cloudVerdicts = new Map();
/**
 * The platform's kernel door as a transport, with the account key (./backend.mjs platformCredential). Not signed in: it
 * is absent, with why. Before its first op the door's health is asked: a door that does not answer within
 * CLOUD_PROBE_MS, or answers 503 while it starts a kernel for longer than CLOUD_START_MS, is absent, and says to
 * install the local service. A `commandagi check` waited about 30 minutes per file on a door that answered only 503.
 * The 503 of a start is waited for as long (as the SDKs wait); `kernel_unavailable` is not. A 401 or 403 says the key
 * was refused. An op's own answer may take as long as COMMANDAGI_THREED_TIMEOUT (a check of a large assembly).
 */
export async function cloudThreeDTransport(env = process.env, fetchImpl = serviceFetch, { probeMs = CLOUD_PROBE_MS, startMs = CLOUD_START_MS, pollMs = 3000 } = {}) {
    const { platformCredential } = await import('./backend.mjs');
    const cred = await platformCredential({ env, userDir: env.COMMANDAGI_USER_DIR });
    if (!cred.apiKey)
        return async () => { throw Object.assign(Error(cred.reason), { absent: true }); };
    const headers = { authorization: `Bearer ${cred.apiKey}`, 'user-agent': 'commandagi-cli' };
    const door = `${cred.baseUrl}/kernels/3d`;
    const starting = (r, body) => r.status === 503 && body?.error !== 'kernel_unavailable';
    async function probe() {
        const deadline = Date.now() + startMs;
        for (;;) {
            let r, body;
            try {
                r = await fetchImpl(`${door}/v1/health`, { headers, timeoutMs: probeMs });
                body = await r.json().catch(() => null);
            }
            catch (e) {
                return `the platform's 3D kernel (${door}) did not answer its health within ${Math.round(probeMs / 1000)} s (${/timed out/.test(e.message) ? 'timed out' : e.message})`;
            }
            if (!starting(r, body))
                return null;
            if (Date.now() + pollMs >= deadline)
                return `the platform's 3D kernel (${door}) was still starting after ${Math.round(startMs / 1000)} s (HTTP 503)`;
            await new Promise(resolve => setTimeout(resolve, pollMs));
        }
    }
    return async (route, request) => {
        if (!cloudVerdicts.has(door))
            cloudVerdicts.set(door, probe());
        const why = await cloudVerdicts.get(door);
        if (why)
            throw Object.assign(Error(`${why}: ${INSTALL}`), { absent: true });
        const deadline = Date.now() + startMs;
        const sent = { ...headers, ...(request ? { 'content-type': 'application/json' } : {}) };
        for (;;) {
            const r = await fetchImpl(`${door}${route}`, request ? { method: 'POST', headers: sent, body: JSON.stringify(request) } : { headers: sent });
            const body = await r.json().catch(() => ({ error: `the platform's kernel door (${cred.baseUrl}) answered ${r.status} with no JSON` }));
            if (r.status === 401 || r.status === 403)
                return { status: r.status, body: { ...body, error: `the platform (${cred.baseUrl}) refused the account key (HTTP ${r.status}${body.error ? `: ${body.error}` : ''}): sign in again, or set COMMANDAGI_API_KEY to a key of your account` } };
            if (!starting(r, body))
                return { status: r.status, body };
            if (Date.now() + pollMs >= deadline)
                throw Object.assign(Error(`the platform's 3D kernel (${door}) answered 503 for ${Math.round(startMs / 1000)} s while it started: ${INSTALL}`), { absent: true });
            await new Promise(resolve => setTimeout(resolve, pollMs));
        }
    };
}
/**
 * One op of the 3D kernel for a command of this computer, at the places COMMANDAGI_THREED names (`service.places`;
 * a service without them, a test's, is the local place only) → its result. Where it ran is added to
 * `service.kernelRuns` ({ op, place, build, ms, passed: [{ place, why }] }). Throws the kernel's refusal, with its
 * whole answer (`answer`: a build that is not whole lists `failures`) and where it was refused.
 */
export async function threeDOp(service, op, docText, params = {}) {
    const places = service.places?.() ?? ['local'];
    const passed = [];
    const noted = (place, send) => async (route, request) => {
        try {
            return await send(route, request);
        }
        catch (e) {
            if (e.absent)
                passed.push({ place, why: e.message });
            throw e;
        }
    };
    const at = { local: noted('local', threeDTransport(service)) };
    // The account key is read only when the cloud is asked.
    let cloud = null;
    if (places.includes('cloud'))
        at.cloud = noted('cloud', async (route, request) => (await (cloud ??= (service.cloud ?? cloudThreeDTransport)(service.env ?? process.env)))(route, request));
    const started = Date.now();
    const out = await callKernel({ kernel: '3d', op, files: { doc: String(docText ?? '') }, params, places, at });
    const ran = out.body.ran;
    if (ran)
        service.kernelRuns?.push({ op, place: ran.place, build: ran.build, ms: Date.now() - started, passed: passed.filter(p => places.indexOf(p.place) < places.indexOf(ran.place)) });
    if (out.status !== 200) {
        const why = out.body.reason ?? out.body.error ?? `the 3D design service answered ${out.status}`;
        throw Object.assign(Error(ran ? `${why} (the 3D kernel at ${ran.place}${ran.build ? `, build ${ran.build}` : ''})` : why), { answer: out.body, status: out.status });
    }
    return out.body.result;
}
/**
 * Where a command's kernel calls ran, for its report: { kernel: '3d', place, build, calls, passed?, mixed? }: `place` is
 * each place that answered (`local`, `cloud`, or `local, cloud`), `passed` each place passed over and why (a fallback is
 * said). `mixed` says the calls ran at more than one build (a place fell over to another mid-run): such an answer is
 * measured by two kernels, and a check counts it as a problem. Null when no call ran.
 * `here()`: this checkout's 3D service source (`threeDSourceBuild`), asked only when a place other than `local`
 * answered. `apart` says a call ran at another source: the places run what the last deploy released, so between
 * deploys a check at a service built from this checkout may give another verdict (docs/deploy.md § the build a place
 * runs). It is not a problem of the document: the verdict is the place's build's.
 */
export function kernelRunsSummary(runs = [], { here = null } = {}) {
    if (!runs.length)
        return null;
    const uniq = xs => [...new Set(xs.filter(Boolean))];
    const passed = uniq(runs.flatMap(r => r.passed.map(p => `${p.place}: ${p.why}`)));
    const builds = uniq(runs.map(r => r.build));
    const mixed = builds.length > 1 ? `the kernel calls ran at ${builds.length} builds (${uniq(runs.map(r => `${r.place} ${r.build ?? 'unnamed'}`)).join(', ')}), so this answer mixes two kernels' measures: set COMMANDAGI_THREED to one place and run it again` : null;
    const elsewhere = runs.filter(r => r.place !== 'local');
    const source = elsewhere.length && here ? here()?.replace(/\+stale-vendor$/, '') : null;
    const other = source ? uniq(elsewhere.filter(r => r.build !== source).map(r => r.place)) : [];
    const apart = other.length ? `the build at ${other.join(', ')} is not this checkout's 3D service source, ${source}: a check at a service built from this checkout may give another verdict until the places are released from it` : null;
    return { kernel: '3d', place: uniq(runs.map(r => r.place)).join(', '), build: builds.join(', ') || null, calls: runs.length, ...(passed.length ? { passed } : {}), ...(mixed ? { mixed } : {}), ...(apart ? { apart } : {}) };
}
/** The summary in words, for a line a person reads: "kernel 3d, place local, build …", with a fallback said. */
export function kernelRunsWords(ran) {
    if (!ran)
        return '';
    return `kernel 3d, place ${ran.place}${ran.build ? `, build ${ran.build}` : ''}${ran.passed?.length ? ` (passed over ${ran.passed.join('; ')})` : ''}${ran.mixed ? `; ${ran.mixed}` : ''}${ran.apart ? `; ${ran.apart}` : ''}`;
}

/**
 * { describe() → { available, via?: 'configured' | 'local', reason? }, ensure() → Promise<{ url, token }>, stop() }.
 * `frontierDir`: where the service keeps each document's frontier, so a service started again continues from it (eval/src/frontier-disk.ts;
 * none: it keeps none). `dir`: the service folder (default: this installation's); `spawnImpl`/`fetchImpl`/`versions` (process.versions) for tests.
 * `port` and `token`: the port to listen on and the bearer to ask for (default: a free port and a random bearer, known
 * to this process only). `output`: where the service's own lines also go. `exited()` settles when a started one ends.
 */
export function createThreeDService({ root, env = process.env, vendorEngine = vendorThreeD, dir = threeDServiceDir(root), spawnImpl = spawn, fetchImpl = fetch, startTimeoutMs = 120000, log = () => { }, versions = process.versions, port: givenPort, token: givenToken, output, resolvePart = null, frontierDir = null } = {}) {
    const named = env.COMMANDAGI_THREED_URL || (/^https?:\/\//.test(String(env.COMMANDAGI_THREED ?? '').trim()) ? String(env.COMMANDAGI_THREED).trim() : '');
    const configured = named && env.COMMANDAGI_THREED_TOKEN ? { url: named.replace(/\/$/, ''), token: env.COMMANDAGI_THREED_TOKEN } : null;
    let child = null, starting = null, running = null, lastWords = '', closed = false, ended = null;
    function describe() {
        if (configured)
            return { available: true, via: 'configured' };
        if (threeDInstalled(dir))
            return { available: true, via: 'local' };
        return { available: false, reason: `the local 3D design service is not installed: run \`commandagi threed install\` (it installs ${path.relative(root ?? dir, dir) || dir}), or set COMMANDAGI_THREED_URL + COMMANDAGI_THREED_TOKEN` };
    }
    async function start() {
        // No given port: the service binds port 0 and says the port it bound. A port chosen here and freed again could be
        // taken by another process (another service of a parallel test, say) before the child binds it.
        const token = givenToken ?? randomBytes(32).toString('hex');
        let url = givenPort ? `http://127.0.0.1:${givenPort}` : null;
        // The service's own environment, without this host's credentials (it needs none of them). It records spans when
        // this host does (or was asked to by COMMANDAGI_SPANS).
        const own = Object.fromEntries(Object.entries(env).filter(([k]) => !/^COMMANDAGI_|KEY|TOKEN|SECRET|PASSWORD/i.test(k)));
        // In the desktop app process.execPath is Electron: without this it starts a second Electron app, not Node.
        const electronAsNode = versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
        // The build it names (`ran.build`): in a checkout, the source it runs (./threed-build.mjs), so its verdicts can
        // be held to a cloud place's; elsewhere the service names its own.
        let build = root ? localThreeDBuild(root, dir) : null;
        // A vendored engine made from older source would answer for this checkout with that source: it is vendored
        // again first (file copies, seconds), or the start is refused with why.
        if (build?.endsWith('+stale-vendor') && existsSync(path.join(dir, 'scripts', 'prepare.mjs'))) {
            log(`3d design service: its vendored engine is not this checkout's (${build}); vendoring it again`);
            build = await vendorEngine(root, dir, { stdio: ['ignore', 'ignore', 'inherit'] }).then(() => localThreeDBuild(root, dir), e => { throw Object.assign(Error(e.message), { status: 409 }); });
        }
        const proc = spawnImpl(process.execPath, threeDEntry(dir), { cwd: dir, env: { ...own, THREED_EVAL_TOKEN: token, PORT: String(givenPort || 0), HOST: '127.0.0.1', ...(build ? { THREED_BUILD: build } : {}), ...(frontierDir ? { THREED_FRONTIER_DIR: frontierDir } : {}), ...(spans.on || env.COMMANDAGI_SPANS === '1' ? { COMMANDAGI_SPANS: '1' } : {}), ...electronAsNode }, stdio: ['ignore', 'pipe', 'pipe'] });
        child = proc;
        lastWords = '';
        const keep = chunk => {
            lastWords = (lastWords + chunk).slice(-2000);
            output?.write(chunk);
            const bound = url ? 0 : Number(/listening on [^\s]*:(\d+)/.exec(lastWords)?.[1]);
            if (bound) url = `http://127.0.0.1:${bound}`;
        };
        proc.stdout?.on('data', keep);
        proc.stderr?.on('data', keep);
        let exited = null;
        ended = new Promise(resolve => proc.on('exit', code => resolve(code ?? 'signal')));
        proc.on('exit', code => {
            exited = code ?? 'signal';
            if (child === proc) {
                child = null;
                running = null;
                log(`3d design service exited (${exited})`);
            }
        });
        const deadline = Date.now() + startTimeoutMs;
        while (Date.now() < deadline) {
            if (exited !== null)
                throw Object.assign(Error(`the 3D design service exited while starting (${exited}): ${lastWords.trim().split('\n').slice(-3).join(' ') || 'no output'}`), { status: 502 });
            const ok = url !== null && await fetchImpl(`${url}/healthz`).then(async r => r.ok && (await r.text()).trim() === 'ok', () => false);
            if (ok) {
                log(`3d design service on ${url}`);
                return { url, token };
            }
            await new Promise(r => setTimeout(r, 250));
        }
        proc.kill();
        throw Object.assign(Error(`the 3D design service did not answer within ${Math.round(startTimeoutMs / 1000)} s`), { status: 504 });
    }
    // Where the service reads the files a request places (./threed-parts.mjs); `resolvePart` reads a local:// one by address.
    const parts = createPartReader({ resolve: resolvePart });
    return {
        describe,
        env,
        parts,
        /** Where its ops run, in order (`threeDPlaces`); read at each op, so a wrong value is said by the op. */
        places: () => threeDPlaces(env),
        /** Where each op ran (`threeDOp`), for the command's report (`kernelRunsSummary`). */
        kernelRuns: [],
        /** The service to call, started when it is not running. */
        async ensure() {
            if (configured)
                return configured;
            const d = describe();
            if (!d.available)
                throw Object.assign(Error(d.reason), { status: 503 });
            if (closed)
                throw Object.assign(Error('the host is closing'), { status: 503 });
            if (running)
                return running;
            starting ??= start().then(s => (running = s), e => { throw e; }).finally(() => { starting = null; });
            return starting;
        },
        /** Whether this host started one that is running now. */
        running: () => !!running,
        /** How the one this host started ended (its exit code, or 'signal'); never settles when none was started. */
        exited: () => ended ?? new Promise(() => { }),
        stop() {
            const c = child;
            child = null;
            running = null;
            c?.kill();
        },
        /** The host is closing: stop the service and start none again (a request still in flight is refused). */
        close() {
            closed = true;
            this.stop();
            parts.close();
        }
    };
}
