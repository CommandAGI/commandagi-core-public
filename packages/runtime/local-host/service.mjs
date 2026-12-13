/**
 * ONE HOST PER MACHINE — the background service (`commandagi daemon`), the desktop app and `pnpm workbench:dev` are
 * the same program: the local host (./server.mjs: the workbench, files, listings, settings, search, the /devices
 * bridge, host drivers, agent control, MCP) plus the platform link (./platform.mjs: old commandagi's
 * computer-host-daemon, dialling out). Exactly one process hosts a computer at a time, found through its record:
 *
 *   ~/.commandagi/daemon.json  (mode 0600)  { pid, port, url, token, owner: daemon | desktop | dev, startedAt }
 *
 * and asked through the control API on the same port (GET /state, POST /apply, /stop, /shutdown, bearer `token`).
 * The token is the person's only from a process outside an agent's line: an agent's process can read this file too,
 * so the host finds who calls (./callers.mjs) and gives an agent's call reads alone.
 * As in old commandagi (its computer-host-daemon `daemon.ts`, removed here: this is the one host record):
 *   - `commandagi daemon start` hosts only when nothing already is;
 *   - the desktop app (and `workbench:dev`, a person's explicit launch) TAKES OVER: asks the current host to stop,
 *     waits until it has, then hosts itself;
 *   - a record whose process no longer answers is stale (a crash, kill -9) and is removed;
 *   - closing a window never stops hosting; only an explicit stop (or quitting the desktop app) does.
 */
import { nodePinWarning } from './node-pin.mjs';
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { ownerOnly } from './owner-only.mjs';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { startServer, defaultDirs } from './server.mjs';
import { startPlatform } from './platform.mjs';
export const OWNERS = ['daemon', 'desktop', 'dev'];
export const recordPath = userDir => path.join(userDir, 'daemon.json');
export async function readRecord(userDir) {
    try {
        const r = JSON.parse(await readFile(recordPath(userDir), 'utf8'));
        return Number.isInteger(r.port) && typeof r.token === 'string' && Number.isInteger(r.pid) ? r : null;
    }
    catch {
        return null;
    }
}
const pidAlive = pid => { try {
    process.kill(pid, 0);
    return true;
}
catch (e) {
    return e.code === 'EPERM';
} };
const request = (record, method, route, body, timeoutMs = 2000) => fetch(`http://127.0.0.1:${record.port}${route}`, { method, headers: { authorization: `Bearer ${record.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs) });
/**
 * A request that waits as long as the host takes. `fetch` gives up on an answer after 300 s (undici's headers timeout)
 * and says only `fetch failed`, while the host works on: a round has its own bound (docs/sync.md § the runner).
 */
const requestAndWait = (record, route, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: record.port, path: route, method: 'POST', headers: { authorization: `Bearer ${record.token}`, 'content-type': 'application/json' } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => resolve({ ok: res.statusCode < 400, status: res.statusCode, json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
});
/** Who hosts this machine now → { record, state } or null. A stale record (its process gone) is removed. */
export async function probeHost(userDir = defaultDirs().user) {
    const record = await readRecord(userDir);
    if (!record)
        return null;
    // A host whose process is alive and whose loop is busy (a hundred asks, a long round) is slow, not absent: wait
    // longer before saying nothing is hosting. A dead process is answered at once.
    for (const timeoutMs of [2000, 5000, 10_000]) {
        try {
            const res = await request(record, 'GET', '/state', undefined, timeoutMs);
            if (res.ok)
                return { record, state: await res.json() };
        }
        catch { /* not answering */ }
        if (!pidAlive(record.pid))
            break;
    }
    if (!pidAlive(record.pid))
        await unlink(recordPath(userDir)).catch(() => { });
    return null;
}
/** Ask whoever hosts to stop and wait until it has. false when nothing was hosting. */
export async function stopHost(userDir = defaultDirs().user, timeoutMs = 15000) {
    const found = await probeHost(userDir);
    if (!found)
        return false;
    await request(found.record, 'POST', '/shutdown').catch(() => { });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!(await probeHost(userDir)))
            return true;
        await new Promise(r => setTimeout(r, 200));
    }
    throw Error(`the ${found.record.owner} hosting this machine (pid ${found.record.pid}) did not stop`);
}
/** Apply a platform config change (availability, monetize, name) to whoever hosts. */
export async function applyToHost(patch, userDir = defaultDirs().user) {
    const found = await probeHost(userDir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start`');
    const res = await request(found.record, 'POST', '/apply', patch, 30000);
    if (!res.ok)
        throw Error(`apply failed: ${(await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`}`);
    return res.json();
}
/** Start or stop the local platform in whoever hosts (./local-platform.mjs) → its state. */
export async function localPlatformOnHost(op, userDir = defaultDirs().user) {
    const found = await probeHost(userDir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start`');
    // A first start copies the migrated database and starts workerd: allow it minutes on a busy machine.
    const res = await request(found.record, 'POST', '/local-platform', { op }, 330_000);
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
        throw Error(`the local platform did not ${op}: ${body.error ?? `HTTP ${res.status}`}`);
    return body;
}
/** `commandagi sync status|now|emptied <folder>|cancel <folder>`: ask the sync runner of whoever hosts (./sync-runner.mjs). */
export async function syncOnHost(op, folder = null, userDir = defaultDirs().user) {
    const found = await probeHost(userDir);
    if (!found)
        throw Error('nothing is hosting this machine — run `commandagi daemon start`');
    const res = await requestAndWait(found.record, '/sync', { op, ...(folder ? { folder } : {}) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok)
        throw Error(`sync ${op}: ${body.error ?? `HTTP ${res.status}`}`);
    return body;
}
/**
 * Host this machine. `takeover` (the desktop app, workbench:dev) stops a current host first; otherwise a machine
 * already hosted is refused. `platform: false` skips the platform link (tests, offline); otherwise it is the link's
 * options (./platform.mjs: name, monetize, available, and from the desktop app its `hooks` and bundled `load`).
 * The host's account (./account.mjs) keeps its key in host.json; an embedder hands it keys through `account.adopt`. `onShutdown` runs when
 * a client asks this host to shut down (default: close and exit).
 */
export async function startHost({ owner = 'daemon', port = 4173, dirs = {}, takeover = owner !== 'daemon', platform = {}, onShutdown, log = console.log, ...serverOptions } = {}) {
    if (!OWNERS.includes(owner))
        throw Error(`owner must be one of ${OWNERS.join(', ')}`);
    const pinWarning = nodePinWarning();
    if (pinWarning)
        log(`[host] ${pinWarning}`);
    const userDir = dirs.user ?? defaultDirs().user;
    await mkdir(userDir, { recursive: true });
    const existing = await probeHost(userDir);
    if (existing) {
        if (!takeover)
            throw Object.assign(Error(`this machine is already hosted by the ${existing.record.owner} (pid ${existing.record.pid}) at ${existing.record.url ?? `port ${existing.record.port}`}`), { hosted: existing });
        log(`[host] taking over from the ${existing.record.owner} (pid ${existing.record.pid})`);
        await stopHost(userDir);
    }
    const token = randomBytes(24).toString('base64url'), startedAt = Date.now();
    let link = { state: 'off', reason: platform === false ? 'the platform link is off for this host' : 'starting', getState: () => ({ platform: 'off' }), config: () => null, async apply() { throw Object.assign(Error('the platform link is off'), { status: 409 }); }, onChange: () => () => { }, async refreshOutputs() { }, stop() { }, close() { } };
    let host = null, closing = null;
    let computerLink = null;
    const close = () => closing ??= (async () => {
        link.close();
        await computerLink?.close();
        await host?.close();
        const current = await readRecord(userDir);
        if (current?.pid === process.pid && current.token === token)
            await unlink(recordPath(userDir)).catch(() => { });
    })();
    const shutdown = onShutdown ?? (() => void close().then(() => process.exit(0)));
    const hostControl = {
        token,
        async state() {
            const info = await host.info();
            return { ...link.getState(), owner, pid: process.pid, startedAt, url: host.url, home: info.home, dirs: info.dirs, mcp: host.mcp.url, sessions: host.control.sessions(), localPlatform: host.localPlatform.describe() };
        },
        screens: (op, args) => host.screens[op](args),
        localPlatform: op => host.localPlatform[op](),
        sync: (op, folder) => (op === 'status' ? host.sync.status() : op === 'now' ? host.sync.now({ folder }).then(reports => ({ reports })) : op === 'cancel' ? host.sync.cancel(folder) : host.sync.emptied(folder).then(reports => ({ reports }))),
        apply: patch => link.apply(patch),
        stop: () => link.stop(),
        shutdown
    };
    // With a platform link coming, the relay registers nothing until the link is handed to it below (relay.mjs awaitLink):
    // on a first start the two would otherwise register the same new host id at once and make two machines.
    const relay = { ...(serverOptions.relay ?? {}), ...(platform !== false ? { awaitLink: true } : {}) };
    const listen = p => startServer({ ...serverOptions, relay, port: p, dirs: { ...dirs, user: userDir }, hostControl });
    try {
        host = await listen(port);
    }
    catch (e) {
        if (e.code !== 'EADDRINUSE' || port === 0)
            throw e;
        log(`[host] port ${port} is in use; taking any free port`);
        host = await listen(0);
    }
    const record = { pid: process.pid, port: Number(new URL(host.url).port), url: host.url, token, owner, startedAt };
    const file = recordPath(userDir);
    await writeFile(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    await ownerOnly(file);
    // The one platform link, dialling out with the host's one account (the same the page's platform door uses).
    // This computer's screen, input and overlay reach the platform through the one computer driver (computer-host.mjs).
    computerLink = platform !== false ? host.computer.platformLink() : null;
    if (platform !== false)
        link = await startPlatform({ userDir, log, account: host.account, ...platform, hooks: { ...(platform.hooks ?? {}), computer: computerLink, onOverlay: program => computerLink.overlay(program) } });
    // The device network's relay rides this link's socket when it can (one platform identity per machine).
    host.relay.useLink(link);
    return { ...host, record, platform: () => link.getState(), link: () => link, close };
}
