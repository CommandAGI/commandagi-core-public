/**
 * Source adapters read on this host (docs/scripts.md § the host path, § stream mode): the api worker hands a script's
 * tick here through the relay (host call `ingest`), and this module answers what came.
 *
 * PATHS (docs/scripts.md § approaches). The tick's `via` says how this host reads:
 *   host (absent)  this host's fetch.
 *   browser        a page adapter's pages in this host's headless Chrome, in a saved profile of its profile store
 *                  (`profile`: a logged-in state) or a fresh one. A missing profile is `blocked { needs: "profile:<name>" }`.
 *                  A scrolled page (`scroll`) is browsed read only over DevTools (page-render.mjs cdpBrowse). An adapter
 *                  that reads the person's own account (`signedIn`) reads only in the profile settings
 *                  `sources.browsers` binds to a unit, under a standing grant to the script on it (channel `browser`,
 *                  verb `open`): else `blocked { needs: "browser:<profile>" | "grant:<uid>" }`.
 *   vm             this host runs on a machine a script launched from a snapshot: its fetch, or its Chrome for a page
 *                  adapter.
 *   phone          a phone unit this host drives (`unit`: `<world.tsx address>#<uid>`; settings `sources.phones` binds
 *                  it to an adb serial and a USB tether interface). It needs a standing grant to the script
 *                  (`script:<id>`) on that unit, channel `net` for a fetch through the tether or `device` for a page
 *                  in the phone's Chrome, verb `send` (a person's act; without it `blocked { needs: "grant:<uid>" }`).
 *                  A lost tether or an unbound phone is `blocked { needs: "phone:<uid>" }`, and nothing is sent
 *                  another way. One read at a time per phone: a busy phone answers `paced`. The answer says the exit
 *                  the carrier gave (an echo service read through the same tether or Chrome), else `unknown`.
 *   android-vm     an Android VM this host reaches over adb (`serial`): a page adapter's pages in its Chrome.
 *
 * POLL. The same pure read as the worker's (../../domain/world/source-read.js) with this host's fetch and this host's
 *   own service accounts (./secrets.mjs `accountsHeld`, docs/services.md): the read is made with one account of the
 *   service its adapter needs, and goes to the next account when the source refuses that one. The host keeps its own
 *   pacer per rate bucket (../../domain/world/pacer.js), in memory: a tick the bucket cannot take answers `paced` and
 *   reads nothing. A stream and a session take one account and stay on it.
 *
 * STREAM. A stream adapter (`stream` in place of `requests`) holds one websocket per key (Alpaca's free plan allows one
 *   connection), subscribed to the union of the symbols its monitors ask for, at most the adapter's `maxSymbols`. Every
 *   message is appended as it came to a growing stream of a physical run (data from the world outside; no unit, so
 *   nothing of it reaches hardware) of nothing, in the user level's market folder on this host:
 *
 *     <user dir>/market/runs/<run>/run.json                                    reality: physical, no of
 *     <user dir>/market/runs/<run>/streams/<adapter>@<host>/stream.json, records.jsonl
 *
 *   Each tick of a script drains what came for it since its last tick, kept as its `retain` says: `all`, `derived` (the
 *   1-minute bars only, until derived streams run) or `sample:<duration>` (the first record of each series in each
 *   window). A lost connection is reopened with backoff. The span it was lost in ends interrupted in stream.json; the
 *   gap goes to the stream as a `stream_gap` note and to each script as a `stream_gap { from, to }` event, and the next
 *   record of each series carries `quality.flags: ["gap"]`. Nothing claims continuity across a reconnect. A monitor that
 *   stops ticking (3 × its `every`, at least two minutes) is unsubscribed; the connection closes with its last script.
 *
 * SESSION. A session adapter (`session` in place of `requests`; docs/sources.md § session adapters) is a program this host
 *   runs with the account's logged-in session: signal-cli as a linked device, a TDLib JSON client (`TDJSON_BRIDGE`), adb
 *   to a phone with the app. The program is spawned with an argument list, never through a shell, with the command's
 *   own environment plus PATH and HOME (where the program keeps its session), for at most 30 s. A read that takes
 *   messages off a queue (`consumes`: signal-cli's receive) appends what it took to
 *   <user dir>/mirrors/<adapter>/<params hash>/received.jsonl before it parses; it parses the file from the byte offset
 *   the worker gave as `watermark` and answers the file's size as the next one, so an answer lost on the way is read
 *   again (the thread drops known keys).
 */
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn as spawnChild } from 'node:child_process';
import { mkdir, writeFile, appendFile, readFile, rename } from 'node:fs/promises';
import { sourceById, checkParams } from '../../domain/world/sources.js';
import { kindOf, planSource, readSession, readSource, readWithAccount } from '../../domain/world/source-read.js';
import { admit, bucketOf, emptyBucket, everyMsOf, limitsOf } from '../../domain/world/pacer.js';
import { chooseAccount, fieldsFor, memoryMarks, servicesOf } from '../../domain/world/services.js';
import { validateRun, openStream, interruptStream, rejoinStream, closeStream, validateRecord, streamPaths, stamp } from '../../domain/world/streams.js';
import { tick, recordSalt } from '../../domain/world/sync.js';
import { secretsPath, accountsHeld } from './secrets.mjs';
import { readsPages } from '../../domain/world/source-read.js';
import { authorize, grantsPath, readGrants } from './grants.mjs';
import { chromeRender, adbChromeRender, cdpBrowse, hasProfile } from './page-render.mjs';
import { tetherFetch, interfaceAddress, exitAddress, ECHO_URL } from './drivers/usb-tether.mjs';

const refuse = (message, status = 422) => Object.assign(Error(message), { status });
/** What one answer may carry over the relay (a platform socket message is at most 1 MiB). */
export const ANSWER_MAX = 900 * 1024;
/** What a script's line keeps between its ticks before the oldest goes. */
const PENDING_MAX = 50000;
const LEASE_MIN_MS = 120000, LEASE_CHECK_MS = 15000, FLUSH_MS = 250;
const RETAIN = /^(all|derived|sample:([1-9]\d{0,5})([smhd]))$/;
const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
/** The longest one session command may run. */
export const SESSION_TIMEOUT_MS = 30000;
/** Each session tool: the host setting that names its program, and the program when the setting is absent (none: blocked). */
const SESSION_PROGRAMS = { 'signal-cli': ['SIGNAL_CLI', 'signal-cli'], adb: ['ADB', 'adb'], tdjson: ['TDJSON_BRIDGE', null] };

/**
 * Run one session command: `program` with `args` (no shell), `stdin` written and closed, `env` the command's own plus
 * PATH and HOME. Answers `{ code, stdout, stderr }`; a program that does not start or runs past the timeout throws.
 */
export function runProgram(program, { args, stdin, env: own = {} }, { env = process.env, spawn = spawnChild, timeoutMs = SESSION_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: { PATH: env.PATH ?? '', ...(env.HOME ? { HOME: env.HOME } : {}), ...own } });
        }
        catch (e) {
            return reject(Object.assign(Error(`${program} did not start (${e.message})`), { status: 502 }));
        }
        const out = [], err = [];
        let done = false;
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.stdout.on('data', d => out.push(d));
        child.stderr.on('data', d => err.push(d));
        child.stdin.on('error', () => { });
        child.on('error', e => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            reject(Object.assign(Error(e.code === 'ENOENT' ? `${program} is not installed here` : `${program} failed (${e.message})`), { status: 502 }));
        });
        child.on('close', (code, signal) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (signal) return reject(Object.assign(Error(`${program} was cut short (${signal}) after ${timeoutMs / 1000} s at most`), { status: 504 }));
            resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8').trim() });
        });
        child.stdin.end(stdin ?? '');
    });
}

/**
 * → { ingest(args) → answer, state() → [{ adapter, connection: state, symbols, monitors, run }], close() }
 *   `lookup` stands an adapter of a test's own in front of the catalog (a third party the test cannot reach).
 */
export function createSources({ userDir, replica = null, env = process.env, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), lookup = sourceById, log = () => { }, backoff = { firstMs: 1000, maxMs: 60000 }, settings = async () => ({ get: () => undefined }), browser = {}, phones: phoneEdges = {}, spawn = spawnChild, sessionTimeoutMs = SESSION_TIMEOUT_MS }) {
    const buckets = new Map();
    const streams = new Map();
    const marks = memoryMarks();
    const held = () => accountsHeld(secretsPath(userDir), env);
    let leaseTimer = null;

    /**
     * The fields an adapter needs from one account of each service it names: the first that is not held. For a stream
     * and a session, which take one account and stay on it. → { secrets, account } (`account`: the id of the first
     * service's account, what the answer names).
     */
    async function secretsNow(adapter) {
        const accounts = await held(), all = [...adapter.needs, ...(adapter.optional ?? [])], secrets = {};
        let account = null;
        for (const service of servicesOf(all)) {
            const list = accounts[service] ?? [];
            const pick = chooseAccount({ service, accounts: list, marks: await marks.get(list.map(a => a.id)), purpose: 'source', needs: adapter.needs, now: now() });
            if (!pick.account) continue;
            Object.assign(secrets, fieldsFor(pick.account, all));
            account ??= pick.account.id;
        }
        return { secrets, account };
    }

    /**
     * Take n requests from the bucket of the account that reads on this host: null when taken, else the read's
     * outcome. A publisher's gap (`rate.every`) gives the read a slot a little later; it waits for it, as the worker's
     * read does.
     */
    async function take(adapter, n, caller, holdMs, account = null) {
        if (!adapter.rate) return null;
        const bucket = bucketOf(adapter, account);
        const everyMs = everyMsOf(adapter.rate.every) ?? 0;
        const r = admit(buckets.get(bucket) ?? emptyBucket(), { limits: limitsOf(adapter, account), n, caller, now: now(), holdMs, everyMs });
        buckets.set(bucket, r.state);
        if (r.never) return { kind: 'failed', status: null, error: r.never };
        if (!r.ok) return { kind: 'paced', waitMs: r.waitMs };
        if (r.sendInMs) await new Promise(resolve => setTimeout(resolve, r.sendInMs));
        return null;
    }

    async function ingest(a) {
        const adapter = lookup(a.adapter);
        if (!adapter) throw refuse(`no source adapter ${a.adapter} on this host`, 404);
        const params = a.params ?? {};
        const problems = checkParams(adapter, params);
        if (problems.length) throw refuse(`${adapter.id}: ${problems.join('; ')}`, 400);
        const every = Number.isFinite(a.every) && a.every > 0 ? a.every : 60;
        if ((a.mode ?? 'poll') === 'stream') return stream(adapter, params, a, every);
        if (adapter.stream) throw refuse(`${adapter.id} is read as a stream (mode stream)`, 400);
        const kind = kindOf(adapter);
        if (kind === 'mailbox') throw refuse(`${adapter.id} reads the account's mailbox, on the worker (via worker)`, 400);
        const context = { since: a.since ?? undefined, watermark: typeof a.watermark === 'string' && a.watermark ? a.watermark : undefined, vantage: a.vantage && typeof a.vantage === 'object' ? a.vantage : undefined };
        if (kind === 'session') return sized(await session(adapter, params, context));
        const path = await pathOf(adapter, a);
        if (path.outcome) return path.outcome;
        try {
            const read = await pollOn(adapter, params, a, every, path, context);
            // A tether lost during the read is unknown state, not a failed source: nothing is resent another way.
            if (read.kind === 'failed' && path.lost?.()) return { kind: 'blocked', needs: path.lost() };
            return read.kind === 'records' && path.exit ? { ...read, exit: await path.exit() } : read;
        }
        finally {
            path.done?.();
        }
    }

    const busyPhones = new Set();
    /**
     * How this tick reads: { fetch, render?, exit?, done? }, or { outcome } when the path cannot read (blocked,
     * failed, paced). Nothing here falls back to another path.
     */
    async function pathOf(adapter, a) {
        const via = a.via ?? 'host', pages = readsPages(adapter, a.params ?? {});
        const chrome = profile => chromeRender({ userDir, profile, ...browser });
        if (via === 'host') return { fetch: fetchImpl };
        if (via === 'vm') return pages ? { fetch: fetchImpl, render: chrome(a.profile ?? null) } : { fetch: fetchImpl };
        if (via === 'browser') {
            if (!pages) return { outcome: { kind: 'failed', status: null, error: `${adapter.id} is not read from pages: a browser path reads a page adapter` } };
            if (adapter.signedIn) return personsBrowser(adapter, a);
            if (a.profile && !(await hasProfile(userDir, a.profile))) return { outcome: { kind: 'blocked', needs: `profile:${a.profile}` } };
            const dump = chrome(a.profile ?? null), browse = cdpBrowse({ userDir, profile: a.profile ?? null, ...browser });
            return { fetch: fetchImpl, render: (page, opts) => (page.scroll ? browse(page, opts) : dump(page)) };
        }
        if (via === 'android-vm') {
            if (!pages) return { outcome: { kind: 'failed', status: null, error: `${adapter.id} is not read from pages: an Android VM reads a page adapter in its Chrome` } };
            if (!a.serial) return { outcome: { kind: 'blocked', needs: 'android-vm:serial' } };
            return { fetch: fetchImpl, render: adbChromeRender({ serial: a.serial, ...phoneEdges }) };
        }
        if (via === 'phone') return phonePath(adapter, a, pages);
        return { outcome: { kind: 'failed', status: null, error: `this host does not read via ${via}` } };
    }

    /**
     * A page adapter that reads the person's own signed-in account (`signedIn`, `x-bookmarks`): only in the profile its
     * source names, which settings `sources.browsers` binds to a unit of a world (and, with `cdp`, to the Chrome the
     * person started), and only under a standing grant to the script on that unit, channel `browser`, verb `open` (a
     * principal's act). Read only: the browse sends open, read, scroll and close, nothing else (cdpBrowse).
     */
    async function personsBrowser(adapter, a) {
        const failed = error => ({ outcome: { kind: 'failed', status: null, error } });
        if (!a.profile) return failed(`${adapter.id} reads the person's own account: its source names the signed-in browser profile (session or profile)`);
        if (!a.script) return failed('a read of the person\'s own account names the script it reads for (its grant is the script\'s)');
        const binding = ((await settings()).get('sources.browsers') ?? {})[a.profile];
        const unit = String(binding?.unit ?? ''), cut = unit.lastIndexOf('#');
        if (cut <= 0) return { outcome: { kind: 'blocked', needs: `browser:${a.profile}` } };
        const world = unit.slice(0, cut), uid = unit.slice(cut + 1);
        try {
            authorize(await readGrants(grantsPath(userDir)), { principal: `script:${a.script}`, world, unit: uid, channel: 'browser', verb: 'open' });
        }
        catch {
            return { outcome: { kind: 'blocked', needs: `grant:${uid}` } };
        }
        if (!binding.cdp && !(await hasProfile(userDir, a.profile))) return { outcome: { kind: 'blocked', needs: `profile:${a.profile}` } };
        return { fetch: fetchImpl, render: cdpBrowse({ userDir, profile: a.profile, cdp: binding.cdp ?? null, headless: binding.headless !== false, ...browser }) };
    }

    async function phonePath(adapter, a, pages) {
        const unit = String(a.unit ?? '');
        const cut = unit.lastIndexOf('#');
        const world = unit.slice(0, cut), uid = unit.slice(cut + 1);
        if (cut <= 0 || !uid) return { outcome: { kind: 'failed', status: null, error: `a phone read names its unit (<world.tsx address>#<uid>), not ${JSON.stringify(unit)}` } };
        if (!a.script) return { outcome: { kind: 'failed', status: null, error: 'a phone read names the script it reads for (its grant is the script\'s)' } };
        // Driving a phone is driving a unit: the script holds a standing grant on it, made by a principal.
        const channel = pages ? 'device' : 'net';
        try {
            authorize(await readGrants(grantsPath(userDir)), { principal: `script:${a.script}`, world, unit: uid, channel, verb: 'send' });
        }
        catch {
            return { outcome: { kind: 'blocked', needs: `grant:${uid}` } };
        }
        const binding = ((await settings()).get('sources.phones') ?? {})[unit];
        if (!binding || (pages ? !binding.serial : !binding.iface)) return { outcome: { kind: 'blocked', needs: `phone:${uid}` } };
        if (busyPhones.has(unit)) return { outcome: { kind: 'paced', waitMs: 60000 } };
        if (pages) {
            const render = adbChromeRender({ serial: binding.serial, ...phoneEdges });
            busyPhones.add(unit);
            return {
                fetch: fetchImpl,
                render,
                // The address the phone's own browser leaves from, read in it.
                exit: async () => {
                    try {
                        const page = await render({ url: phoneEdges.echo ?? ECHO_URL, waitMs: 0 });
                        const text = page.html.replace(/<[^>]*>/g, '').trim();
                        return /^[0-9a-fA-F:.]{3,45}$/.test(text) ? text : 'unknown';
                    }
                    catch {
                        return 'unknown';
                    }
                },
                done: () => busyPhones.delete(unit),
            };
        }
        const interfaces = phoneEdges.interfaces;
        if (!interfaceAddress(binding.iface, interfaces ? interfaces() : undefined)) return { outcome: { kind: 'blocked', needs: `phone:${uid}` } };
        const fetch = tetherFetch({ iface: binding.iface, ...(interfaces ? { interfaces } : {}), ...(phoneEdges.request ? { request: phoneEdges.request } : {}) });
        busyPhones.add(unit);
        const exit = exitAddress(fetch, phoneEdges.echo);
        const lost = () => (interfaceAddress(binding.iface, interfaces ? interfaces() : undefined) ? null : `phone:${uid}`);
        return { fetch, exit: () => exit, lost, done: () => busyPhones.delete(unit) };
    }

    /** One polled read on the path's fetch (or browser). */
    async function pollOn(adapter, params, a, every, path, context) {
        const accounts = await held();
        const caller = String(a.caller ?? adapter.id), holdMs = 2 * every * 1000 + 60000;
        const read = await readWithAccount(adapter, {
            accountsOf: service => accounts[service] ?? [], marks, now, spread: caller,
            onMove: move => log(`source ${adapter.id}: ${move.from} ${move.state}${move.status ? ` (HTTP ${move.status})` : ''}${move.to ? `, reading with ${move.to}` : ', no account left'}`),
            read: async (secrets, account, refused) => {
                const planned = planSource(adapter, params, { secrets, ...context, now: now() });
                if (planned.kind !== 'requests') return planned;
                const first = await take(adapter, planned.requests.length, caller, holdMs, account);
                if (first) return first;
                return readSource(adapter, params, planned.requests, {
                    fetch: path.fetch, ...(path.render ? { render: path.render } : {}), now, secrets, ...context, refused,
                    pace: async n => {
                        // A `more` round waits out a short refusal (at most 10 s), as the worker's does.
                        for (let waited = 0; ;) {
                            const r = await take(adapter, n, caller, holdMs, account);
                            if (!r || r.kind !== 'paced' || waited + r.waitMs > 10000) return r;
                            await new Promise(resolve => setTimeout(resolve, r.waitMs));
                            waited += r.waitMs;
                        }
                    },
                });
            },
        });
        return sized(read);
    }

    /** A read's answer, unless its records are more than one relay answer carries. */
    function sized(read) {
        if (read.kind === 'records' && Buffer.byteLength(JSON.stringify(read.records)) > ANSWER_MAX)
            return { kind: 'failed', status: null, error: `${read.records.length} records are more than one relay answer carries (${ANSWER_MAX} bytes): narrow the params, or read it from the worker` };
        return read;
    }

    // ── sessions ───────────────────────────────────────────────────────────────────────────────────────────
    async function session(adapter, params, context) {
        const [setting, fallback] = SESSION_PROGRAMS[adapter.session?.tool] ?? [];
        if (!setting) return { kind: 'failed', status: null, error: `${adapter.id}: no session tool ${adapter.session?.tool} on this host` };
        const program = env[setting] || fallback;
        if (!program) return { kind: 'blocked', needs: setting };
        const { secrets, account } = await secretsNow(adapter);
        const consumes = adapter.session.consumes === true;
        const file = consumes ? path.join(userDir, 'mirrors', adapter.id, createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 16), 'received.jsonl') : null;
        let offset = consumes && /^\d+$/.test(context.watermark ?? '') ? Number(context.watermark) : 0;
        let size = 0;
        const run = async c => {
            const out = await runProgram(program, c, { env, spawn, timeoutMs: sessionTimeoutMs });
            if (!consumes || out.code !== 0) return out;
            // What the program took off the queue is kept before anything is parsed or answered.
            await mkdir(path.dirname(file), { recursive: true });
            await appendFile(file, out.stdout);
            const all = await readFile(file);
            size = all.length;
            if (offset > size) offset = 0;
            return { ...out, stdout: all.subarray(offset).toString('utf8') };
        };
        const read = await readSession(adapter, params, { run, now, secrets, since: context.since, vantage: context.vantage, ...(consumes ? {} : { watermark: context.watermark }) });
        const by = account && read.kind === 'records' ? { account } : {};
        return consumes && read.kind === 'records' ? { ...read, ...by, watermark: String(size) } : { ...read, ...by };
    }

    // ── streams ────────────────────────────────────────────────────────────────────────────────────────────
    async function stream(adapter, params, a, every) {
        if (!adapter.stream) throw refuse(`${adapter.id} is polled, not a stream`, 400);
        if (typeof WebSocketImpl !== 'function') throw refuse('this host has no websocket client', 501);
        const retain = a.retain ?? 'derived';
        if (!RETAIN.test(retain)) throw refuse(`retain is all, derived or sample:<duration>, not ${JSON.stringify(retain)}`, 400);
        const caller = String(a.caller ?? '');
        if (!caller) throw refuse('a stream read names its caller (the monitor\'s trigger)', 400);
        const { secrets, account } = await secretsNow(adapter);
        const missing = adapter.needs.filter(n => !secrets[n]);
        if (missing.length) return { kind: 'blocked', needs: missing.join(',') };
        let wants;
        try {
            wants = adapter.stream.wants(params);
        }
        catch (e) {
            return { kind: 'failed', status: null, error: e.message };
        }
        const id = `${adapter.id}:${createHash('sha256').update(secrets[adapter.stream.connection] ?? '').digest('hex').slice(0, 16)}`;
        let s = streams.get(id);
        const union = symbolsOf([...(s ? [...s.subs.values()].filter(x => x.caller !== caller).map(x => x.wants) : []), wants]);
        if (union.length > adapter.stream.maxSymbols)
            return { kind: 'failed', status: 'symbol-limit', error: `${adapter.id} holds one connection per key with at most ${adapter.stream.maxSymbols} symbols; with this monitor it would hold ${union.length}` };
        if (!s) {
            s = await openConnection(id, adapter, secrets);
            // The connection is this account's for as long as it is open.
            s.account = account;
            streams.set(id, s);
        }
        let sub = s.subs.get(caller);
        if (!sub) {
            sub = { caller, wants, retain, every, pending: [], events: [], gapped: new Set(), sampled: new Map(), dropped: 0, last: now() };
            s.subs.set(caller, sub);
            // A script that joins a connection the source refuses is told why, once.
            if (s.error) sub.events.push({ event: 'stream_error', source: adapter.id, error: s.error });
        }
        Object.assign(sub, { wants, retain, every, last: now() });
        s.resubscribe();
        leaseSoon();
        const answer = { kind: 'records', records: [], events: sub.events.splice(0), url: s.url, run: s.runRef, fetchedAt: new Date(now()).toISOString(), ...(s.account ? { account: s.account } : {}) };
        if (sub.dropped) {
            answer.events.push({ event: 'stream_dropped', count: sub.dropped, reason: `more than ${PENDING_MAX} records waited between two ticks` });
            sub.dropped = 0;
        }
        let bytes = 0;
        while (sub.pending.length) {
            const size = Buffer.byteLength(JSON.stringify(sub.pending[0]));
            if (bytes + size > ANSWER_MAX) break;
            bytes += size;
            answer.records.push(sub.pending.shift());
        }
        if (sub.pending.length) answer.more = sub.pending.length;
        return answer;
    }

    const symbolsOf = list => [...new Set(list.flatMap(w => Object.values(w).flat()))].sort();
    const unionWants = subs => {
        const out = {};
        for (const w of subs.map(x => x.wants))
            for (const [k, v] of Object.entries(w)) out[k] = [...new Set([...(out[k] ?? []), ...v])].sort();
        return out;
    };

    async function openConnection(id, adapter, secrets) {
        // The market streams' run root (docs/records.md § 6.2): a folder, not a world; each run is of nothing.
        const root = path.join(userDir, 'market');
        await mkdir(root, { recursive: true });
        const started = new Date(now()).toISOString();
        const run = validateRun({ id: `${stamp(started).toLowerCase()}-${randomBytes(2).toString('hex')}`, reality: 'physical', kind: 'session', started, title: `${adapter.id} (stream)` });
        const channel = { id: adapter.id, dir: 'out', medium: 'records', format: adapter.id };
        // This host's strand of the stream (docs/sync.md § rule 2): `replica` is the host's id.
        if (!replica) throw refuse('this host was given no replica id: it records no stream', 500);
        const paths = streamPaths(run.id, null, channel.id, replica);
        await mkdir(path.join(root, paths.dir), { recursive: true });
        await writeFile(path.join(root, `runs/${run.id}/run.json`), JSON.stringify(run, null, 2) + '\n', { flag: 'wx' });
        const s = {
            id, adapter, url: adapter.stream.url(), subs: new Map(), runRef: `market/runs/${run.id}`,
            meta: openStream(run, null, channel, started), seq: 0, clock: null, lines: [], flushing: Promise.resolve(), flushTimer: null,
            ws: null, state: 'connecting', error: null, closing: false, lostAt: null, delay: backoff.firstMs, retry: null, subscribed: {},
        };
        const file = rel => path.join(root, rel);
        // Whole or not at all: sync may upload it while it is written (strands.mjs readMeta).
        const saveMeta = async () => {
            const tmp = `${file(paths.meta)}.${process.pid}.${randomBytes(4).toString('hex')}.part`;
            await writeFile(tmp, JSON.stringify(s.meta, null, 2) + '\n');
            await rename(tmp, file(paths.meta));
        };
        const flush = () => {
            clearTimeout(s.flushTimer);
            s.flushTimer = null;
            const text = s.lines.splice(0).join('');
            if (text) s.flushing = s.flushing.then(() => appendFile(file(paths.records), text)).catch(e => log(`[sources] ${adapter.id}: ${e.message}`));
            return s.flushing;
        };
        /** One line of the run's stream: every message as it came, and the stream's own notes. */
        const line = partial => {
            const ms = now();
            s.clock = tick(s.clock, ms);
            const r = validateRecord({ t: new Date(ms).toISOString(), seq: ++s.seq, hlc: s.clock, salt: recordSalt(), src: 'device', ...partial });
            s.lines.push(JSON.stringify(r) + '\n');
            if (!s.flushTimer) s.flushTimer = setTimeout(flush, FLUSH_MS);
        };
        await saveMeta();
        s.resubscribe = () => {
            if (s.state !== 'live') return;
            const want = unionWants([...s.subs.values()]), had = s.subscribed;
            const add = {}, drop = {};
            let adding = false, dropping = false;
            for (const k of new Set([...Object.keys(want), ...Object.keys(had)])) {
                add[k] = (want[k] ?? []).filter(x => !(had[k] ?? []).includes(x));
                drop[k] = (had[k] ?? []).filter(x => !(want[k] ?? []).includes(x));
                adding ||= add[k].length > 0;
                dropping ||= drop[k].length > 0;
            }
            if (dropping) s.ws.send(JSON.stringify(adapter.stream.unsubscribe(drop)));
            if (adding) s.ws.send(JSON.stringify(adapter.stream.subscribe(add)));
            s.subscribed = want;
        };
        const deliver = record => {
            const series = `${record.class}|${record.about}`, at = Date.parse(record.at);
            for (const sub of s.subs.values()) {
                const channel = record.class === 'market.trade' ? 'trades' : record.class === 'market.quote' ? 'quotes' : 'bars';
                if (!(sub.wants[channel] ?? []).includes(record.data.symbol)) continue;
                const m = RETAIN.exec(sub.retain);
                if (m[1] === 'derived' && record.class !== 'market.bar') continue;
                if (m[2]) {
                    const window = Math.floor(at / (Number(m[2]) * UNIT_MS[m[3]]));
                    if (sub.sampled.get(series) === window) continue;
                    sub.sampled.set(series, window);
                }
                const kept = sub.gapped.delete(series) ? { ...record, quality: { ...record.quality, flags: [...(record.quality?.flags ?? []), 'gap'] } } : record;
                sub.pending.push(kept);
                if (sub.pending.length > PENDING_MAX) {
                    sub.pending.shift();
                    sub.dropped++;
                }
            }
        };
        const connect = () => {
            s.state = 'connecting';
            let ws;
            try {
                ws = new WebSocketImpl(s.url);
            }
            catch (e) {
                s.error = e.message;
                return lost();
            }
            s.ws = ws;
            ws.onmessage = e => {
                let messages;
                try {
                    messages = adapter.stream.messages(String(e.data));
                }
                catch (err) {
                    line({ kind: 'note', note: 'unreadable', error: err.message });
                    return;
                }
                for (const m of messages) {
                    line({ kind: 'event', msg: m });
                    const c = adapter.stream.control(m);
                    if (c?.kind === 'connected') ws.send(JSON.stringify(adapter.stream.auth(secrets)));
                    else if (c?.kind === 'authenticated') {
                        s.state = 'live';
                        s.error = null;
                        s.delay = backoff.firstMs;
                        s.subscribed = {};
                        s.resubscribe();
                    }
                    else if (c?.kind === 'subscription' && s.lostAt !== null) {
                        // Back: the gap is from the moment the link was lost to this subscription. It is said, never closed over.
                        const gap = { from: new Date(s.lostAt).toISOString(), to: new Date(now()).toISOString() };
                        s.lostAt = null;
                        s.meta = rejoinStream(s.meta, gap.to, { knownUntil: gap.from });
                        void saveMeta();
                        line({ kind: 'note', note: 'stream_gap', ...gap });
                        for (const sub of s.subs.values()) {
                            sub.events.push({ event: 'stream_gap', source: adapter.id, ...gap });
                            for (const sym of symbolsOf([sub.wants])) for (const cls of ['market.trade', 'market.quote', 'market.bar']) sub.gapped.add(`${cls}|ticker:${sym}`);
                        }
                    }
                    else if (c?.kind === 'error') {
                        // What the source refused (a bad key, 405 symbol limit, 406 connection limit): each script is told once.
                        s.error = `${c.code ?? ''} ${c.msg}`.trim();
                        log(`[sources] ${adapter.id}: ${s.error}`);
                        for (const sub of s.subs.values()) sub.events.push({ event: 'stream_error', source: adapter.id, code: c.code, error: c.msg });
                    }
                    else if (!c) {
                        const r = adapter.stream.record(m);
                        if (r) deliver(r);
                    }
                }
            };
            ws.onclose = () => { if (s.ws === ws) lost(); };
            ws.onerror = () => { };
        };
        function lost() {
            s.ws = null;
            s.state = 'lost';
            if (s.closing) return;
            if (s.lostAt === null) {
                s.lostAt = now();
                s.meta = interruptStream(s.meta, new Date(s.lostAt).toISOString());
                void saveMeta();
                line({ kind: 'note', note: 'link lost; state unknown' });
            }
            const wait = s.delay;
            s.delay = Math.min(backoff.maxMs, s.delay * 2);
            s.retry = setTimeout(connect, wait);
            s.retry.unref?.();
        }
        s.close = async () => {
            s.closing = true;
            clearTimeout(s.retry);
            try { s.ws?.close(); }
            catch { /* gone */ }
            // A stream closed while its link was lost stays interrupted where it was lost.
            if (s.lostAt === null) s.meta = closeStream(s.meta, new Date(now()).toISOString());
            await flush();
            await saveMeta();
        };
        connect();
        return s;
    }

    function leaseSoon() {
        if (leaseTimer) return;
        leaseTimer = setInterval(() => void lease(), LEASE_CHECK_MS);
        leaseTimer.unref?.();
    }
    /** A monitor that stopped ticking is unsubscribed; a connection without monitors closes. */
    async function lease() {
        const at = now();
        for (const [id, s] of streams) {
            for (const [caller, sub] of s.subs)
                if (at - sub.last > Math.max(LEASE_MIN_MS, 3 * sub.every * 1000)) s.subs.delete(caller);
            if (!s.subs.size) {
                streams.delete(id);
                await s.close();
            }
            else s.resubscribe();
        }
        if (!streams.size) {
            clearInterval(leaseTimer);
            leaseTimer = null;
        }
    }

    return {
        ingest,
        lease,
        state: () => [...streams.values()].map(s => ({ adapter: s.adapter.id, connection: s.state, error: s.error, symbols: symbolsOf([...s.subs.values()].map(x => x.wants)), monitors: s.subs.size, run: s.runRef })),
        async close() {
            clearInterval(leaseTimer);
            leaseTimer = null;
            for (const s of streams.values()) await s.close();
            streams.clear();
        },
    };
}
