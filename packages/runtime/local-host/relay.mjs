/**
 * The device network's reach (docs/commandagi.md §3, §8.7): this host dials its thread's Durable Object on the
 * platform, as old commandagi's hosts did, and other hosts of the same account reach it through that thread.
 *
 * Serving (this host reachable) — on only when the person turned it on (host.json `relay: true`, the devices app's pair sheet).
 * One platform identity and one socket per machine:
 *   - when the platform link (./platform.mjs, old commandagi's HostClient) is live, it carries the calls: this host hands
 *     it `serve` (`useLink`), the link declares `host_call` on channel `host` on the socket it already has, and this
 *     module dials nothing of its own;
 *   - when the link is off (not signed in to share, not built), this module registers the same way (relay-platform.mjs
 *     registerMachine, naming this host's id, so the platform lands it on the machine it already is), opens the runtime
 *     socket (`/v1/rt/run/<thread>?runtime=1…`), says `status: live`, declares the same one control and answers each
 *     `control` with an `action_result`. A lost socket is reopened with backoff: that is the link, never a device command.
 *
 * Calling (reaching a paired host): find its route in the account's host listing (relayRoute: the account machine that
 *   carries that host id), open an owner socket to its thread (`/v1/rt/run/<thread>?token=<key>&role=owner`) and send
 *   `{ t: 'control', embodimentId, action: 'host_call', payload, requestId }`; the thread checks the account, routes it to
 *   the exact socket that declared it and returns that host's answer to this caller only. The first call presents the
 *   pairing code (method `pair`) with the key this host made for the other (`back`): pairing goes both ways at once.
 *
 * Streams (`follow`): a remote channel's output and records, a growing file, a channel's media file — pushed as they
 *   happen instead of asked for again. The serving host answers `{ stream }`, then sends `{ type: 'host_push', stream,
 *   data }`; the thread delivers each push to the one caller that followed (the platform's host stream registry) and
 *   answers `host_stream_closed` when that caller has gone, so the serving host stops. On the serving host the follow is
 *   event-driven (a session's changes, the file's change events); a channel a page holds, and a file on a filesystem
 *   without change events, are re-read locally — nothing crosses the network unless something changed. A beat every 20 s
 *   lets a follow of a quiet file learn that its caller left, and lets the caller learn that the host is gone: each
 *   follow's answer says its `beat`, and the calling host ends a follow that has heard nothing for SILENT_BEATS beats
 *   ("the follow stopped"), since the platform does not tell a caller that the serving host went away. A follow lasts
 *   as long as its authority: forgetting a peer ends its follows on both hosts (`endFollows`), told or not, and a file or
 *   folder follow asks at each pass whether its reader may still read (`readerRefusal`); a channel's pass is control.read.
 *
 * What a call may do (RELAY_METHODS) and under whose authority. The pairing key authenticates the host LINK, never a
 * principal: only the link's own calls (pair, unpair, ack, unfollow) cross on it alone. Every other call — reading too —
 * is made by a principal and carries that principal's credential: an account credential (`cagc.…`) for the called host
 * only (`aud`), which the platform signs in EXCHANGE for the principal's own credential (`credentialFor`): an agent on
 * this host's MCP relay presents its host credential (`cagp_…`, whose hash this host registered with the platform), a
 * cloud principal its account credential, the page's person the account key this host is signed in with. The calling
 * host never names a principal, and never lends the person's credential to an agent. The called host verifies it
 * (grants.mjs verifyCredential, `relayed`: an account credential for this host, from an account whose key it trusts)
 * and acts only as that principal: reading needs its own account's person or any grant here from that account; a
 * channel session opens on the host that holds the device, recorded there with the principal as `by` (and, for a
 * credential exchanged for a host's registered one, `via` that host and `registeredBy` its person), only where THAT
 * host's standing grants, made by that account, name it. Remote operation is off until the owner makes such a grant. A
 * channel this host's page holds (WebSerial, Bluetooth) is reached through that page (./control.mjs openRelay), as an
 * agent here would. Safing (stop, close) is allowed as it is locally: to the principal that opened the session and to
 * any principal with any grant on the unit.
 *
 * A post with `now` crosses on the link (`sync_run`): the posting host, after its round of the run folder, asks each
 * paired host for a round of that run. The call names a thread and nothing else, and the post itself comes by sync.
 * The cloud sends the same call to the account's hosts (api worker `POST /accounts/:id/threads/:run/take`), so a host
 * of the account needs no pairing to hear it.
 *
 * The cloud calls too (api worker `POST /hosts/:hostId/call`, `from: 'cloud'`): a person or a cloud agent reaches this
 * host through its thread's actuation boundary, governed there by the account's cloud standing grants; the call
 * carries an account credential of THIS host's account for the caller, and channel sessions act as it under this
 * host's grants. Nothing here retries a call: a failed call is the caller's answer, and a device command is never
 * re-sent.
 */
import path from 'node:path';
import { watch } from 'node:fs';
import { open as openFile, realpath, stat, readdir, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { HOST_CONTROL, validateHostCall, relayRoute, STREAM_ID, carriesPrincipal, CLOUD_CALLER, FOLLOW_WINDOW_DEFAULT, FOLLOW_WINDOW_MIN, FOLLOW_WINDOW_MAX } from '../../domain/world/network.js';
import { encodePush, decodePush, pushJson, pushFromJson, pushWeight, FRAME_MAX } from '../../domain/world/relay-frames.js';
import { nextStampedFrame } from '../../domain/world/mjpeg.js';
import { createPrefixGuard, GUARD_MAX } from '../adapters/prefix-guard.js';
import { createHash } from 'node:crypto';
import { verifyCredential, readGrants, holdsGrant, addGrant, revokeGrant } from './grants.mjs';
import { VERSION } from './versions.mjs';
import { readMeta } from './strands.mjs';
import { createWatches } from './watch.mjs';
import { validateGrantScope, hoursRefusal } from '../../domain/world/grants.js';
import { channelOfControl } from '../../domain/world/embodiments.js';
import { parseStreamDir, unitKey, worldFileRef } from '../../domain/world/streams.js';
import { registerMachine, runtimeSocketUrl, clientSocketUrl } from './relay-platform.mjs';
import { resolveRef, address, parseAddress} from '../../domain/world/addresses.js';
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
/** A read answers at most 1 MB; a push carries at most 192 KB of bytes (a quarter more as base64). */
const READ_MAX = 1024 * 1024, PUSH_MAX = 192 * 1024, RECORDS_PER_PUSH = 200;
/** The platform waits 30 s for a host's answer (HOST_CALL_TIMEOUT_MS); a caller waits a little longer for the thread. */
const CALL_MS = 35000, HEARTBEAT_MS = 25000, BEAT_MS = 20000, FOLLOWS_MAX = 64, HANDOVER_MS = 5000;
/** A follow that has heard nothing (not even a beat) for this many of its host's beats has stopped. */
const SILENT_BEATS = 2.5;
/** A follow re-reads locally this often when nothing tells it of a change (a page's channel, a file without events). */
const RELAYED_READ_MS = 250, FILE_CHECK_MS = 2000;
/**
 * Flow control: a follow has at most its window in flight to its caller (`ack` gives credit back as the caller consumes),
 * so a slow caller — a page on a slow link, a tab in the background — makes the host wait instead of the platform's thread
 * buffering. A follow whose caller neither acks nor goes away for STALL_MS ends ("the caller stopped consuming").
 */
const STALL_MS = 5 * 60 * 1000, LIVE_LAG_WINDOWS = 4;
/** What a follow's window is, from the caller's asking (bounded; refused when it is not a number in range). */
function windowOf(asked) {
    if (asked === undefined)
        return FOLLOW_WINDOW_DEFAULT;
    if (!Number.isSafeInteger(asked) || asked < FOLLOW_WINDOW_MIN || asked > FOLLOW_WINDOW_MAX)
        throw refuse(`a follow's window is ${FOLLOW_WINDOW_MIN} to ${FOLLOW_WINDOW_MAX} bytes`);
    return asked;
}
const osPlatform = () => ({ linux: 'linux', darwin: 'macos', win32: 'windows' })[process.platform];
/** Why a follow ended when a pairing did. */
export const forgotReason = host => `the pairing with ${host} was forgotten: the follow ended`;
const newStream = () => `hs-${randomBytes(12).toString('base64url')}`;
/** A plain file of a drive (no dotfiles, nothing through a link out), for `read` and `follow`. */
async function drivePath(dir, rel) {
    if (typeof rel !== 'string' || !rel || rel.split('/').some(x => !x || x.startsWith('.') || x === '..'))
        throw refuse('not a path of the drive (no dotfiles, no ..)', 403);
    const root = await realpath(dir), target = await realpath(path.resolve(root, rel)).catch(() => null);
    if (!target)
        throw refuse(`${rel} does not exist`, 404);
    if (!target.startsWith(root + path.sep))
        throw refuse('outside the drive', 403);
    return target;
}
/** Folders a drive's file index does not go into, and how many files it names at most. */
const HEAVY = new Set(['node_modules', '.git']), INDEX_MAX = 20000;
/** Every file under `rel` of a drive at `dir`, `{ path, size }` (drive paths, dotfiles and heavy folders left out). */
async function driveIndex(dir, rel) {
    const out = [], root = rel ? await drivePath(dir, rel).catch(e => { throw e; }) : await realpath(dir);
    const walk = async (d, at) => {
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
            if (out.length >= INDEX_MAX)
                return;
            if (e.name.startsWith('.') || HEAVY.has(e.name) || e.isSymbolicLink())
                continue;
            const p = at ? `${at}/${e.name}` : e.name;
            if (e.isDirectory())
                await walk(path.join(d, e.name), p);
            else if (e.isFile())
                out.push({ path: p, size: (await stat(path.join(d, e.name)).catch(() => ({ size: 0 }))).size });
        }
    };
    await walk(root, rel ? rel.replace(/\/+$/, '') : '');
    return out.sort((a, b) => a.path.localeCompare(b.path));
}
/**
 * The streams recorded now in a run root (`root` its address, `dir` its path: a stream.json with no `ended`: open, or
 * interrupted with its state unknown), newest run first → Map<`<world address>#<uid>/<channel>`, { dir, file? }> (dir:
 * the stream folder's address). The newest 30 runs are looked at.
 */
export async function openStreams(root, dir) {
    const out = new Map(), runs = path.join(dir, 'runs');
    const names = (await readdir(runs, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort().reverse().slice(0, 30);
    for (const run of names) {
        const meta = await readFile(path.join(runs, run, 'run.json'), 'utf8').then(JSON.parse, () => null);
        // A run that holds a unit's streams is of that unit's world (its `of`, a ref to the world's file); a run of
        // any other file holds no unit of a world here.
        if (!worldFileRef(meta?.of))
            continue;
        let world;
        try {
            world = resolveRef(address(parseAddress(root).drive, [parseAddress(root).path, 'runs', run, 'run.json'].filter(Boolean).join('/')), meta.of);
        }
        catch {
            continue;
        }
        for (const e of await readdir(path.join(runs, run, 'streams'), { withFileTypes: true }).catch(() => [])) {
            let id;
            try {
                id = parseStreamDir(e.name);
            }
            catch {
                continue;
            }
            if (!e.isDirectory() || id.unit === null)
                continue;
            const s = await readMeta(path.join(runs, run, 'streams', e.name, 'stream.json'));
            const key = `${unitKey(world, id.unit)}/${id.channel}`;
            if (!s || s.ended || out.has(key))
                continue;
            out.set(key, { dir: `${root}/runs/${run}/streams/${e.name}`, ...(typeof s.file === 'string' ? { file: s.file } : {}), medium: s.medium ?? null, format: s.format ?? null });
        }
    }
    return out;
}
/**
 * createRelay({ network, control, here, files, heldStreams, credentialsFile, grantsFile, writeFile, localAccount, refreshTrust, WebSocketImpl, fetchImpl, log, callMs, awaitLink })
 *   → { start(), stop(), state(), useLink(link), call(host, method, args),
 *       follow(host, args, { onData, onEnd }), endFollows(host, reason), serve(payload, push), close() }
 */
/** `here` (./here.mjs) is the focus and the drives (a paired host reads a drive by mount name); `files` (./catalog.mjs) where runs are. */
export function createRelay({ network, control, here, files, integrity = null, sources = null, takeRun = async () => 0, heldStreams = async () => [], credentialsFile = null, grantsFile = null, writeFile = null, localAccount = async () => null, refreshTrust = async () => false, registerPrincipals = async () => ({ registered: 0 }), platformLink = null, watches: sharedWatches = null, WebSocketImpl = globalThis.WebSocket, fetchImpl = fetch, log = () => { }, callMs = CALL_MS, stallMs = STALL_MS, beatMs = BEAT_MS, awaitLink = false }) {
    let link = { state: 'off' }, socket = null, timer = null, beat = null, stopped = true, failures = 0, carrier = null, unwatchCarrier = null, handover = null;
    // A host that runs a platform link (service.mjs startHost) hands it here once it has started it. Until then this module
    // registers nothing of its own: on a host's first start both would register the same new host id at once, the
    // platform would make two machines and retire the one the link is bound to, and the host would be reachable by nobody
    // until it restarted (found proving an unattended host on dev, 2026-09-30; tests/workbench/relay-first-start.test.mjs).
    let linkHanded = !awaitLink;
    const set = next => { link = next; };
    // The watch registry of this host (`./watch.mjs`): the page's watches and a paired host's follow of a folder share
    // one watch per folder. A relay made without the host's registry makes its own.
    const watches = sharedWatches ?? createWatches(), ownWatches = !sharedWatches;
    // ── serving: the calls another host makes here ─────────────────────────────────────────────────────────────
    /**
     * The worlds a paired host sees: those with a channel session open here, and those along the search path of the
     * folder this host's person focused (./here.mjs), each with its units, channels and what they record now. `sessions`
     * names only the ones `who` may read; a channel's `live` says one is open. A caller that names a folder of this
     * host's drives (`named`, an address) asks about that one instead; the caller's grant admits the read either way,
     * so a name moves no authority.
     */
    async function tree(who, named) {
        return named === undefined || named === null ? treeHere(who) : here.run(here.resolve(named), () => treeHere(who));
    }
    async function treeHere(who) {
        const sessions = control.sessions(), live = new Set(sessions.map(s => `${unitKey(s.world, s.unit)}/${s.channel}`));
        const units = await control.units();
        const shown = new Set(units.map(u => u.world));
        for (const w of new Set(sessions.map(s => s.world)))
            if (!shown.has(w))
                units.push(...await control.units({ world: w }).catch(e => [{ world: w, problem: e.message }]));
        const recording = new Map();
        for (const w of new Set(units.map(u => u.world))) {
            let root;
            try {
                root = files.runRoot({ address: w }, here.folder()).root;
            }
            catch {
                continue;
            }
            for (const [k, v] of await openStreams(root, here.pathOf(root)).catch(() => new Map()))
                if (!recording.has(k))
                    recording.set(k, v);
        }
        const worlds = new Map();
        for (const u of units) {
            if (!worlds.has(u.world))
                worlds.set(u.world, { id: u.world, kind: u.kind ?? null, units: [] });
            if (!u.unit) {
                worlds.get(u.world).note = u.problem;
                continue;
            }
            worlds.get(u.world).units.push({ uid: u.unit, name: u.name ?? u.unit, device: u.device, ...(u.problem ? { note: u.problem } : {}), channels: (u.channels ?? []).map(c => { const key = `${unitKey(u.world, u.unit)}/${c.id}`, s = recording.get(key); return { id: c.id, dir: c.dir, medium: c.medium, format: c.format, driver: c.driver, runs: c.runs, reason: c.reason, live: live.has(key) || !!s, ...(s ? { stream: s } : {}) }; }) });
        }
        return { worlds: [...worlds.values()], sessions: who ? await control.readable(who) : [] };
    }
    /** The folder of a mount this host offers (`home` and the settings' host.mounts): a paired host names it by name. */
    function mountDir(mount) {
        const m = typeof mount === 'string' ? here.mounts.mount(mount) : null;
        if (!m)
            throw refuse(`this host offers no drive ${mount}: its drives are ${here.mounts.public().map(x => x.name).join(', ')}`, 404);
        return m.dir;
    }
    async function read({ mount, path: rel, offset = 0, length = READ_MAX }) {
        const file = await drivePath(mountDir(mount), rel);
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1)
            throw refuse('read takes an offset ≥ 0 and a length ≥ 1');
        const fh = await openFile(file, 'r');
        try {
            const { size } = await fh.stat(), n = Math.max(0, Math.min(length, READ_MAX, size - offset)), buf = Buffer.alloc(n);
            if (n)
                await fh.read(buf, 0, n, offset);
            return { mount, path: rel, size, offset, data: buf.toString('base64') };
        }
        finally {
            await fh.close();
        }
    }
    /**
     * Save a file of one of this host's drives as a paired host's page asks (an editor's save there, `write`), through
     * this host's one write door (mcp.mjs writeFileAs, given as `writeFile`), judged as the principal the call's
     * credential proves: a files grant this host's account made for that principal, covering the file, the world and
     * definition rule with what they import, action files and a task's approval. Against the version read (null: a new
     * file), recorded with the principal and the host it came through before the bytes change.
     */
    async function writeFileAs(call, who, a = {}) {
        if (!writeFile)
            throw refuse('this host has no write door', 404);
        const { mount, path: rel, text, base64, expect } = a;
        if (expect !== null && !(typeof expect === 'string' && VERSION.test(expect)))
            throw refuse('expect is the version of the file you read (a content hash), or null to create it');
        if ((text === undefined) === (base64 === undefined))
            throw refuse('write takes the contents as text or as base64, one of them');
        if (typeof mount !== 'string' || typeof rel !== 'string')
            throw refuse('write names a drive (mount) and a path in it');
        mountDir(mount); // an unknown drive is refused by name, before anything about a grant
        const self = (await network.platformCredential()).self.id, at = address(`local://${self}/${mount}`, rel);
        return writeFile(who, { path: at, ...(text !== undefined ? { text } : { base64 }), expect }, { ...(who.host || call.from ? { via: who.host ?? call.from } : {}), ...(who.registeredBy ? { registeredBy: who.registeredBy } : {}) });
    }
    /** The follows this host serves now: stream id → { from, stop(), credit(bytes), end(reason) }. */
    const follows = new Map();
    let grantsRead = { stamp: null, grants: [] };
    /** grants.json as it is now. Read again only when its stat changes, since a follow asks at every pass. */
    async function grantsNow() {
        if (!grantsFile)
            return [];
        const s = await stat(grantsFile).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        const stamp = s && `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`;
        if (stamp !== grantsRead.stamp || grantsRead.stamp === null)
            grantsRead = { stamp, grants: await readGrants(grantsFile) };
        return grantsRead.grants;
    }
    /** Why `who` may not read this host now, or null: the rule of `admitted`, also asked at each pass of a follow. */
    async function readerRefusal(who) {
        // The grants first: a follow's pass almost always ends there. A malformed file refuses every principal but the person.
        const grants = await grantsNow().catch(e => e);
        if (!(grants instanceof Error) && holdsGrant(grants, { principal: who.principal, account: who.account }))
            return null;
        if (who.account && who.account === await localAccount() && /^acct:user:(.+)$/.exec(who.account)?.[1] === /^person:(.+)$/.exec(who.principal)?.[1])
            return null;
        return grants instanceof Error ? grants.message : `${who.principal} holds no grant${who.account ? ` from ${who.account}` : ''} on this host, so it reads nothing here: an account grants it with \`commandagi grant add --principal ${who.principal} …\``;
    }
    /**
     * One follow this host serves. `push(stream, data, bytes?)` is the transport's (a binary frame when the socket takes
     * them, else the JSON with the bytes as base64). `send(data, bytes?)` counts what it sends against the window; a
     * pump asks `room()` before reading more and is asked again (`onResume`) when an ack makes room. `reader` is the
     * principal to ask about; the cloud's calls have none, since the cloud governs them. `readable()` ends the follow,
     * with the reason, when it may no longer read.
     */
    function served(from, push, { window = FOLLOW_WINDOW_DEFAULT, reader = null } = {}) {
        if (follows.size >= FOLLOWS_MAX)
            throw refuse(`this host already serves ${FOLLOWS_MAX} follows; unfollow one first`, 429);
        const id = newStream();
        let done = false, sent = 0, acked = 0, resume = () => { }, stalled = null;
        const cleanups = [];
        const stop = () => { if (done)
            return; done = true; follows.delete(id); for (const fn of cleanups)
            try {
                fn();
            }
            catch { /* already gone */ } };
        const room = () => sent - acked < window;
        const send = (data, bytes) => {
            if (done)
                return;
            sent += pushWeight(bytes ? { ...data, bytes } : data);
            push(id, data, bytes);
            if (!room() && !stalled) {
                stalled = setTimeout(() => { if (!done && !room())
                    end(`the caller stopped consuming (no acknowledgement for ${stallMs >= 60000 ? `${Math.round(stallMs / 60000)} minutes` : `${stallMs} ms`})`); }, stallMs);
                stalled.unref?.();
            }
        };
        const end = reason => { if (done)
            return; send({ kind: 'end', end: true, ...(reason ? { reason } : {}) }); stop(); };
        const readable = async () => {
            const why = reader ? await readerRefusal(reader).catch(e => e.message) : null;
            if (why)
                end(why);
            return !done;
        };
        const credit = bytes => {
            acked = Math.max(acked, Math.min(bytes, sent));
            if (room()) {
                clearTimeout(stalled);
                stalled = null;
                resume();
            }
        };
        const beat = setInterval(() => send({ kind: 'beat' }), beatMs);
        beat.unref?.();
        cleanups.push(() => clearInterval(beat), () => clearTimeout(stalled));
        follows.set(id, { from, stop, end, credit, flow: () => ({ stream: id, from, window, sent, acked, inFlight: sent - acked }) });
        return { id, send, end, readable, room, window, inFlight: () => sent - acked, stopped: () => done, onStop: fn => cleanups.push(fn), onResume: fn => { resume = fn; } };
    }
    /** One pump at a time: a change while it runs asks for one more pass. */
    function pumped(run) {
        let busy = false, again = false;
        return async () => {
            if (busy) {
                again = true;
                return;
            }
            busy = true;
            try {
                do {
                    again = false;
                    await run();
                } while (again);
            }
            finally {
                busy = false;
            }
        };
    }
    /**
     * A file of a drive as it grows: its bytes from `offset` pushed as they are written, at most a window ahead of what the
     * caller has consumed. `live` (a `.mjpeg` media file only): when the caller is more than LIVE_LAG_WINDOWS windows
     * behind, it is moved to the first whole stamped frame within the last half window of the file (`{ kind: 'skipped',
     * from, to }`), so its view is at most half a window behind — and the file keeps every frame. Any other file is
     * never skipped: a caller that lags reads it all, in order. A file rewritten behind the caller (a recorded line erased
     * in place keeps the file's size; docs/integrity.md § erasing one record) or cut shorter is said by `{ kind: 'reset',
     * size }`, and its bytes follow from 0: the caller drops what it held. The bytes already sent are held as chunk hashes
     * (adapters/prefix-guard.js) and read again when the file's stat changes; a live file and a file past GUARD_MAX are not
     * checked.
     */
    async function followFile(from, push, reader, { mount, path: rel, offset, window: asked, live }) {
        const file = await drivePath(mountDir(mount), rel);
        const size = (await stat(file)).size, window = windowOf(asked);
        let at = offset === undefined ? 0 : offset;
        if (!Number.isInteger(at) || at < 0)
            throw refuse('follow takes an offset ≥ 0');
        if (live !== undefined && typeof live !== 'boolean')
            throw refuse('follow\'s live is true or false');
        if (live && !/\.mjpeg$/i.test(rel))
            throw refuse('only an .mjpeg media file can be followed live (skipping to the newest frame): another file is followed whole, in order');
        const f = served(from, push, { window, reader });
        // The newest stamped frame boundary in the last `tail` bytes of the file, or null.
        const newest = async (fh, total, tail) => {
            const start = Math.max(0, total - tail), buf = Buffer.alloc(total - start), { bytesRead } = await fh.read(buf, 0, buf.length, start);
            const hit = nextStampedFrame(buf.subarray(0, bytesRead), 0);
            return hit ? start + hit.offset : null;
        };
        let guard = live ? null : createPrefixGuard(), primed = at === 0, seen = null;
        const pump = pumped(async () => {
            if (!await f.readable() || !f.room())
                return;
            const now = await stat(file).catch(() => null);
            if (!now)
                return f.end(`${rel} is gone`);
            if (guard && at > GUARD_MAX)
                guard = null;
            const stamp = `${now.mtimeMs}:${now.ctimeMs}:${now.size}`;
            let reset = now.size < at;
            if (guard && !reset && at > 0 && (!primed || stamp !== seen)) {
                const fh = await openFile(file, 'r');
                try {
                    const readPrefix = async (a, b) => { const buf = Buffer.alloc(b - a), { bytesRead } = await fh.read(buf, 0, buf.length, a); return buf.subarray(0, bytesRead); };
                    if (!primed)
                        primed = await guard.prime(readPrefix, at);
                    else
                        primed = await guard.check(readPrefix);
                    reset = !primed;
                    primed = true;
                }
                finally {
                    await fh.close();
                }
            }
            seen = stamp;
            if (reset) {
                f.send({ kind: 'reset', size: now.size });
                at = 0;
                guard?.clear();
                primed = true;
            }
            if (now.size <= at)
                return;
            const fh = await openFile(file, 'r');
            try {
                if (live && now.size - at > LIVE_LAG_WINDOWS * window) {
                    // A frame boundary in the last half window, then in the last window; none found: keep reading in order.
                    for (const tail of [Math.floor(window / 2), window]) {
                        const to = await newest(fh, now.size, tail);
                        if (to !== null && to > at) {
                            f.send({ kind: 'skipped', from: at, to });
                            at = to;
                            break;
                        }
                    }
                }
                while (at < now.size && !f.stopped() && f.room()) {
                    const n = Math.min(PUSH_MAX, now.size - at), buf = Buffer.alloc(n);
                    const { bytesRead } = await fh.read(buf, 0, n, at);
                    if (!bytesRead)
                        break;
                    const sent = buf.subarray(0, bytesRead);
                    f.send({ kind: 'bytes', offset: at }, sent);
                    if (guard && at === guard.length)
                        await guard.add(sent);
                    else
                        guard = null;
                    at += bytesRead;
                }
            }
            finally {
                await fh.close();
            }
        });
        f.onResume(() => void pump().catch(() => { }));
        try {
            const w = watch(file, { persistent: false }, () => void pump().catch(() => { }));
            w.on('error', () => { });
            f.onStop(() => w.close());
        }
        catch { /* no change events here: the check below finds growth */ }
        const check = setInterval(() => void pump().catch(() => { }), FILE_CHECK_MS);
        check.unref?.();
        f.onStop(() => clearInterval(check));
        // After the answer: the first bytes follow it.
        setTimeout(() => void pump().catch(e => f.end(e.message)), 0);
        return { stream: f.id, path: rel, size, offset: at, window, beat: beatMs, ...(live ? { live: true } : {}) };
    }
    /**
     * A folder of a drive as it changes (a paired host's editor follows a file there): `{ kind: 'changed', paths, more }`
     * per burst, the paths relative to the folder, as `GET /fs/watch` sends them to this host's own page. Nothing is
     * read from a file here: the caller reads what changed, and only what it may read (a read needs its own grant).
     */
    async function followFolder(from, push, reader, { mount, folder = '', window: asked }) {
        const dir = folder ? await drivePath(mountDir(mount), folder) : (() => { throw refuse('a folder is watched (a drive root is not watched whole)'); })();
        const f = served(from, push, { window: windowOf(asked), reader });
        const sub = watches.subscribe(dir, async ({ paths = [], more = false }) => { if (await f.readable())
            f.send({ kind: 'changed', folder, paths, ...(more ? { more: true } : {}) }); });
        f.onStop(() => sub.unsubscribe());
        // A quiet folder has no pass of its own, and its reader's end is said all the same.
        const check = setInterval(() => void f.readable(), FILE_CHECK_MS);
        check.unref?.();
        f.onStop(() => clearInterval(check));
        // A folder this host cannot watch is said once, and the follow ends: nothing pretends it saw a change.
        if (sub.unavailable)
            setTimeout(() => f.end(`this host cannot watch ${folder}: ${sub.unavailable}`), 0);
        return { stream: f.id, mount, folder, watching: !sub.unavailable, partial: sub.partial, beat: beatMs };
    }
    /**
     * A channel session as it goes: new records, a terminal's output, its status; its end when it closes, or when the
     * caller may no longer read it. Every pass is control.read's check, and one runs each beat, so a revoked grant ends
     * a quiet follow too.
     */
    async function followChannel(from, push, principal, { session, after = 0, from: offset, window: asked }) {
        const window = windowOf(asked);
        // From the start of what this host still keeps (a terminal's last 256 KB; all of it is in the stream's data.bin).
        const first = await control.read(principal, { session, after: 0, limit: 1, from: 0 });
        let seq = Number.isInteger(after) ? after : 0, to = Number.isInteger(offset) ? offset : first.output?.from ?? 0, last = { status: first.status, armed: first.armed };
        const f = served(from, push, { window });
        const pump = pumped(async () => {
            if (f.stopped() || !f.room())
                return;
            let r;
            try {
                r = await control.read(principal, { session, after: seq, limit: 1000, ...(first.output ? { from: to } : {}) });
            }
            catch (e) {
                return f.end(e.status === 404 ? 'the session closed' : e.message);
            }
            // What is sent moves the cursors; what waits for credit is read again when an ack makes room.
            const records = r.records ?? [];
            let i = 0;
            for (; i < records.length && f.room(); i += RECORDS_PER_PUSH) {
                const part = records.slice(i, i + RECORDS_PER_PUSH);
                f.send({ kind: 'records', records: part });
                seq = part.at(-1).seq ?? seq;
            }
            if (i < records.length)
                return;
            if (r.output && r.output.to > to) {
                const bytes = Buffer.from(r.output.data, 'base64');
                let sent = 0;
                for (; sent < bytes.length && f.room(); sent += PUSH_MAX) {
                    const end = Math.min(bytes.length, sent + PUSH_MAX);
                    f.send({ kind: 'output', from: r.output.from + sent, to: r.output.from + end, ...(sent === 0 && r.output.note ? { note: r.output.note } : {}) }, bytes.subarray(sent, end));
                    to = r.output.from + end;
                }
                if (sent < bytes.length)
                    return;
                to = r.output.to;
            }
            if (r.status !== last.status || r.armed !== last.armed) {
                last = { status: r.status, armed: r.armed };
                f.send({ kind: 'status', status: r.status, armed: r.armed ?? null });
            }
        });
        f.onResume(() => void pump().catch(() => { }));
        const unwatch = control.watch(session, () => void pump().catch(() => { }));
        if (unwatch)
            f.onStop(unwatch);
        const t = setInterval(() => void pump().catch(() => { }), unwatch ? beatMs : RELAYED_READ_MS);
        t.unref?.();
        f.onStop(() => clearInterval(t));
        setTimeout(() => void pump().catch(e => f.end(e.message)), 0);
        // `stream` is the relay stream's id; the session's own stream folder is `path`.
        const { records: _r, logs: _l, output: _o, stream: dir, ...described } = first;
        return { ...described, path: dir ?? null, after: seq, from: to, stream: f.id, window, beat: beatMs };
    }
    /** Stop a follow (the caller unfollowed, or the platform said its caller has gone). */
    function stopFollow(stream, from = null) {
        const f = follows.get(stream);
        if (!f || (from && f.from !== from))
            return false;
        f.stop();
        return true;
    }
    /** The pairing with `host` ended: what it follows here ends, and what this host follows there, each with the reason. */
    function endFollows(host, reason) {
        for (const f of [...follows.values()])
            if (f.from === host)
                f.end(reason);
        for (const f of [...followers.values()])
            if (f.host === host)
                f.leave(reason);
    }
    /** A caller's acknowledgement (cumulative bytes consumed): credit for the follow's next pushes. */
    function creditFollow(stream, from, bytes) {
        const f = follows.get(stream);
        if (!f || f.from !== from)
            return false;
        f.credit(bytes);
        return true;
    }
    /** One host_call, answered (or refused with the reason). Never touches the page's own authority. */
    async function serve(payload, push = () => { throw refuse('this relay path cannot push', 501); }) {
        const call = validateHostCall(payload);
        const self = await network.platformCredential();
        // Who acts: the principal the call's credential proves (grants.mjs verifyCredential), never a name.
        const proven = async () => {
            if (!credentialsFile)
                throw refuse('this host verifies no principal credentials', 401);
            if (!call.credential)
                throw refuse(`${call.method} carries the caller's principal credential (the pairing is the host link, never a principal)`, 401);
            return verifyCredential(credentialsFile, call.credential, { hostId: self.self.id, refresh: refreshTrust, relayed: true });
        };
        if (call.from === CLOUD_CALLER) {
            // The cloud reached this host under the account's cloud grants; it speaks only for this host's own account.
            const who = await proven();
            const mine = await localAccount();
            if (who.via !== 'account' || who.account !== mine)
                throw refuse(`a call from the cloud carries a credential of this host's account (${mine}), not ${who.account ?? 'a host credential'}`, 403);
            // Its reads were governed by the account's cloud grants on this host's machine before the cloud signed it
            // (the thread's actuation boundary); its channel calls are governed here, like anyone's.
            return answerCall(call, who, push);
        }
        if (call.method === 'pair') {
            if (!(await network.verifyOffer(call.code)))
                throw refuse('this pairing code is not one of this host\'s open offers (used, expired or never made): make a new pairing link here', 403);
            const key = await network.admitPeer({ id: call.from, name: call.name, back: call.back ?? null });
            log(`[relay] ${call.from} presented a pairing code and is now a paired host${call.back ? ' (both ways)' : ''}`);
            return { key, host: (await network.platformCredential()).self, both: !!call.back };
        }
        if (!(await network.checkPeer(call.from, call.key)))
            throw refuse(`${call.from} is not paired with this host (or its key was forgotten): pair again with a new link`, 403);
        const answer = await answerCall(call, carriesPrincipal(call.method) ? await admitted(call, await proven()) : null, push);
        // A forget that came while this call was on its way found no follow to end.
        if (call.method === 'follow' && !(await network.checkPeer(call.from, call.key)))
            endFollows(call.from, forgotReason(call.from));
        return answer;
    }
    /**
     * A verified principal, let in to read: this host's own account's person, or a principal holding any grant in force
     * here that its account made (a unit, files, outreach or market grant). A channel call goes on to the channel's own
     * check (./control.mjs: the verb's grant, `open` for a read or a follow; safing to the opener and to any grant on the
     * unit), so it is not held here.
     */
    async function admitted(call, who) {
        // An intent is checked by its own rules (./integrity.mjs: the chain, the grant, the window), like a channel call.
        if (['open', 'arm', 'run', 'send', 'stop', 'close', 'read_channel', 'frame', 'intent', 'code_exec', 'playbook_list', 'playbook_read', 'playbook_run', 'profile_list', 'profile_read'].includes(call.method) || (call.method === 'follow' && typeof call.args?.session === 'string'))
            return who;
        const why = await readerRefusal(who);
        if (why)
            throw refuse(why, 403);
        return who;
    }
    /** A checked call, answered: reads need the pairing (or the cloud's reach); channel calls act as `who`. */
    /**
     * Refuses a call that is not the cloud's for a principal of this host's own account (an account credential that
     * account signed: its person or its agent alike, owner decision 2026-10-31). → the account.
     */
    async function ownAccountOnly(call, who) {
        // What the method is, for a refusal a person reads: reading a script's source, reading this host's grants
        // (a proposal's review shows the grant another host keeps), or making one.
        const act = call.method === 'ingest' ? { does: 'read sources', is: 'a monitor of this host\'s account' } : call.method === 'grants' ? { does: 'read grants', is: 'reading this host\'s grants is its account\'s act' } : { does: 'make or revoke grants', is: 'a grant here is its account\'s act' };
        if (call.from !== CLOUD_CALLER)
            throw refuse(`${call.method} reaches this host only through the platform, for its account; a paired host does not ${act.does} here`, 403);
        const mine = await localAccount();
        if (!/^acct:user:/.test(mine ?? '') || who.via !== 'account' || who.account !== mine)
            throw refuse(`${act.is}: ${who.principal} does not act for this host's account`, 403);
        return mine;
    }
    /**
     * One grant on this host from the hosted site's review of a proposal: the same shapes as the page's grant form
     * (POST /devices/grants: a world's units, or a folder's files or venues, the folder named here by address and on
     * this host), checked by the one grant validator, written with `grantedBy` this host's account (its person's act) or
 * the agent that made it, with `account` the account it acted for.
     */
    async function grantFromCloud(call, who, a) {
        const mine = await ownAccountOnly(call, who);
        if (!grantsFile)
            throw refuse('this host keeps no grants', 404);
        const hours = a.hours === undefined || a.hours === null ? null : Number(a.hours), long = hoursRefusal(hours);
        if (long)
            throw refuse(long, 400);
        const scope = a.venues !== undefined ? { folder: a.folder, venues: a.venues, symbols: a.symbols, maxQty: a.maxQty, maxNotional: a.maxNotional, perDay: a.perDay }
            : a.files !== undefined ? { folder: a.folder, files: a.files } : { world: a.world, units: a.units, channels: a.channels, verbs: a.verbs };
        for (const k of Object.keys(scope))
            if (scope[k] === undefined)
                delete scope[k];
        try {
            validateGrantScope(scope, 'the grant');
        }
        catch (e) {
            throw refuse(e.message, 400);
        }
        // What it covers is on this host: a world it reads, a folder it writes.
        const self = (await network.platformCredential()).self.id, at = scope.world ?? scope.folder;
        if (!at.startsWith(`local://${self}/`))
            throw refuse(`${at} is not on this host (${self})`, 409);
        if (scope.folder && !here.writable(scope.folder))
            throw refuse(`a files or market grant covers a folder this host writes, and ${scope.folder} is read-only here`, 409);
        if (typeof a.principal !== 'string')
            throw refuse('a grant names its principal', 400);
        const person = who.principal === `person:${mine.slice('acct:user:'.length)}`;
        const g = await addGrant(grantsFile, { principal: a.principal, grantedBy: person ? mine : who.principal, ...(person ? {} : { account: mine }), ...scope, expires: hours ? new Date(Date.now() + hours * 3600000).toISOString() : undefined, note: a.note ? `${String(a.note).slice(0, 250)} (made at the hosted page)` : 'made at the hosted page', issue: false }, { platform: platformLink });
        log(`[relay] ${who.principal} made grant ${g.id} for ${g.principal} through the platform`);
        return g;
    }
    /**
     * A channel call's answer names what its session acts on (`target`: the unit's address on this host, its name, a
     * tab), so the caller's thread names the machine (docs/agent-clis.md § tools on a unit). `close` ends the session,
     * so its answer names none.
     */
    function withTarget(answer, session) {
        if (!answer || typeof answer !== 'object' || Array.isArray(answer) || answer.target !== undefined) return answer;
        const id = typeof session === 'string' ? session : typeof answer.session === 'string' ? answer.session : null;
        const target = id ? control.targetOf?.(id) : null;
        return target ? { ...answer, target } : answer;
    }
    async function answerCall(call, who, push) {
        // A paired host's reader is held to this host's grants as it reads; the cloud's is governed by the cloud.
        const a = call.args, reader = call.from === CLOUD_CALLER ? null : who, as = () => { if (!who)
            throw refuse('a channel call carries the caller\'s principal credential', 401); return who; };
        switch (call.method) {
            case 'hello': return { ...(await network.platformCredential()).self, mounts: here.mounts.public() };
            case 'tree': return tree(who, a.folder);
            case 'list': return driveIndex(mountDir(a.mount), typeof a.path === 'string' ? a.path.replace(/^\/+|\/+$/g, '') : '');
            // The streams this host holds open now: a viewer of this host's files on another machine shows them `open`,
            // never "interrupted: state unknown" (docs/devices.md § the open flag). Only the units the caller holds an `open` grant on.
            case 'streams': return { streams: await control.readableStreams(as(), await heldStreams()) };
            case 'read': return read(a);
            case 'write': return writeFileAs(call, as(), a);
            case 'follow':
                if (typeof a.path === 'string')
                    return followFile(call.from, push, reader, a);
                if (typeof a.folder === 'string')
                    return followFolder(call.from, push, reader, a);
                if (typeof a.session === 'string')
                    return followChannel(call.from, push, as(), a);
                throw refuse('follow names a file of a drive (mount, path), a folder of a drive (mount, folder) or a channel session (session)');
            case 'unfollow': return { stopped: stopFollow(a.stream, call.from) };
            // A round may take minutes, longer than a call waits: the answer says it was asked, never that it finished.
            case 'sync_run':
                void Promise.resolve(takeRun(a.run)).catch(e => log(`[relay] ${call.from} asked for a round of run ${a.run}: ${e.message}`));
                return { asked: true };
            case 'ack': return { acked: creditFollow(a.stream, call.from, a.bytes) };
            // The other host's person forgot this one: the pairing ends here too (its follows on this host with it).
            case 'unpair': {
                endFollows(call.from, forgotReason(call.from));
                await network.forget({ id: call.from });
                log(`[relay] ${call.from} forgot this host: the pairing is gone here too`);
                return { unpaired: true };
            }
            case 'open': return withTarget(await control.open(as(), { world: a.world, unit: a.unit, channel: a.channel, config: a.config ?? {}, ...(typeof a.reality === 'string' ? { reality: a.reality } : {}), ...(typeof a.proposal === 'string' ? { proposal: a.proposal } : {}) }));
            // A grant made, or revoked, through the platform (a proposal's review on the hosted site) by a principal of this
            // host's account, a person or an agent alike (2026-10-31). Never a paired host's.
            case 'grant': return grantFromCloud(call, as(), a);
            // The grants this host keeps, read by this host's account's own person through the platform: a proposal's
            // review shows whether a grant made on another host still holds what the ask says. Read, never widened.
            case 'grants': {
                await ownAccountOnly(call, as());
                if (!grantsFile)
                    throw refuse('this host keeps no grants', 404);
                return { grants: await readGrants(grantsFile) };
            }
            case 'revoke': {
                await ownAccountOnly(call, as());
                if (!grantsFile)
                    throw refuse('this host keeps no grants', 404);
                return (await revokeGrant(grantsFile, String(a.id ?? ''), { by: as().principal })) ? { revoked: a.id } : Promise.reject(refuse(`no grant ${a.id}`, 404));
            }
            case 'arm': return withTarget(await control.arm(as(), { session: a.session }), a.session);
            case 'run': return withTarget(await control.run(as(), { session: a.session, program: a.program, path: a.path }), a.session);
            case 'send': return withTarget(await control.send(as(), { session: a.session, record: a.record }), a.session);
            case 'stop': return withTarget(await control.stop(as(), { session: a.session }), a.session);
            case 'close': return control.close(as(), { session: a.session });
            case 'read_channel': return withTarget(await control.read(as(), { session: a.session, after: a.after, limit: a.limit, from: a.from }), a.session);
            case 'frame': return withTarget(await control.frame(as(), { session: a.session, expedite: a.expedite === true }), a.session);
            case 'prove':
                if (!integrity)
                    throw refuse('this host proves no streams', 501);
                return integrity.prove(as(), { stream: a.stream, selector: a.selector });
            // A script's tick (api worker scripts/sources.ts): this host reads the source with its own fetch and its own
            // secrets, for the account's own person only. The answer is records or why there are none; nothing is retried.
            case 'ingest': {
                await ownAccountOnly(call, as());
                if (!sources)
                    throw refuse('this host reads no sources', 501);
                return sources.ingest(a);
            }
            case 'intent':
                if (!integrity)
                    throw refuse('this host executes no intents', 501);
                return integrity.intent(as(), { agreement: a.agreement, intent: a.intent, bytes: a.bytes });
            case 'code_exec': return control.codeExec(as(), a);
            case 'playbook_list': return control.playbookList(as(), a);
            case 'playbook_read': return control.playbookRead(as(), a);
            case 'playbook_run': return control.playbookRun(as(), a);
            case 'profile_list': return control.profileList(as(), a);
            case 'profile_read': return control.profileRead(as(), a);
        }
        throw refuse(`unknown method ${call.method}`);
    }
    /** What the platform link calls: the same serve, and a stream's end when the platform says its caller left. */
    const provider = { call: (payload, push) => serve(payload, push), closed: stream => void stopFollow(stream) };
    // ── the platform link carries the calls when it is live (one socket per machine) ──────────────────────────────
    const canCarry = l => !!l && typeof l.setHostCalls === 'function' && typeof l.relayCarrier === 'function';
    /** Whether the link can carry now: signed in and sharing (its own socket up or coming up). */
    const linkUp = () => {
        if (!canCarry(carrier) || carrier.state !== 'linked')
            return false;
        const s = carrier.getState?.() ?? {};
        return s.available === true && !['off', 'error', 'stopped', undefined].includes(s.direct);
    };
    function carried() {
        const c = carrier.relayCarrier();
        return c ? { state: 'live', via: 'platform link', thread: c.thread ?? null, embodimentId: c.embodimentId ?? null } : { state: 'connecting', via: 'platform link', reason: 'the platform link is connecting' };
    }
    /** Serve on the link, or on this module's own socket, as things are now. */
    async function reconcile() {
        if (!linkHanded && !stopped)
            return set({ state: 'starting', reason: 'waiting for the platform link to start' });
        if (stopped) {
            if (canCarry(carrier))
                carrier.setHostCalls(undefined);
            return;
        }
        if (linkUp()) {
            if (socket || timer) {
                clearTimeout(timer);
                timer = null;
                clearInterval(beat);
                const ws = socket;
                socket = null;
                // The thread routes a call only to a route one session declares: while it still holds this socket's
                // host_call, the link's declaration makes two and every call is refused. Declare on the link after
                // this socket has closed (bounded: a peer that never answers the close does not hold the handover).
                if (ws && ws.readyState !== 3) {
                    set({ state: 'connecting', via: 'platform link', reason: 'handing the calls to the platform link' });
                    handover = new Promise(resolve => {
                        const done = setTimeout(resolve, HANDOVER_MS);
                        done.unref?.();
                        const end = () => { clearTimeout(done); resolve(); };
                        ws.addEventListener('close', end);
                        ws.addEventListener('error', end);
                    });
                }
                ws?.close();
            }
            await handover;
            if (stopped || !linkUp())
                return reconcile();
            carrier.setHostCalls(provider);
            set(carried());
            return;
        }
        if (canCarry(carrier))
            carrier.setHostCalls(undefined);
        if (!socket && !timer)
            await dial();
    }
    // ── the runtime socket this host keeps to its thread when the link does not ──────────────────────────────────
    async function binding(cred) {
        const saved = await network.relayBinding();
        if (saved && saved.api === cred.api && saved.hostId === cred.self.id)
            return saved;
        const made = await registerMachine({ api: cred.api, apiKey: cred.apiKey, hostId: cred.self.id, name: cred.self.name, platform: osPlatform(), fetchImpl });
        const b = { api: cred.api, hostId: cred.self.id, ...made };
        await network.setRelayBinding(b);
        log(`[relay] registered this host on ${cred.api}: thread ${b.threadId}, embodiment ${b.embodimentId}`);
        return b;
    }
    function later() {
        if (stopped || linkUp())
            return;
        const wait = Math.min(60000, 2000 * 2 ** Math.min(failures, 5));
        clearTimeout(timer);
        timer = setTimeout(() => { timer = null; void dial(); }, wait);
        timer.unref?.();
    }
    async function dial() {
        if (stopped || linkUp())
            return;
        if (typeof WebSocketImpl !== 'function')
            return set({ state: 'unavailable', reason: 'this Node has no WebSocket (Node 22 or newer is needed for the relay)' });
        const cred = await network.platformCredential();
        if (!cred.apiKey)
            return set({ state: 'off', reason: 'this host is not signed in to an account: the relay needs the account key (COMMANDAGI_API_KEY, or sign in)' });
        let b;
        try {
            b = await binding(cred);
        }
        catch (e) {
            failures++;
            set({ state: 'error', reason: `could not register this host on the relay: ${e.message}` });
            return later();
        }
        if (stopped || linkUp())
            return;
        set({ state: 'connecting', thread: b.threadId, embodimentId: b.embodimentId });
        let opened = false;
        const ws = socket = new WebSocketImpl(runtimeSocketUrl(b.controlUrl, b.token));
        const send = value => { if (ws.readyState === 1)
            ws.send(JSON.stringify(value)); };
        // A push carrying bytes goes as a binary frame; one too large for a frame goes as JSON with the bytes as base64.
        const push = (stream, data, bytes) => {
            if (!bytes)
                return send({ type: 'host_push', stream, data });
            if (ws.readyState === 1 && bytes.length + 512 <= FRAME_MAX)
                return ws.send(encodePush(stream, data, bytes));
            send({ type: 'host_push', stream, data: pushJson(data, bytes) });
        };
        ws.addEventListener('open', () => {
            opened = true;
            failures = 0;
            send({ type: 'status', status: 'live', ...(osPlatform() ? { platform: osPlatform() } : {}) });
            send({ type: 'controls', controls: [{ ...HOST_CONTROL, actions: [...HOST_CONTROL.actions], channel: channelOfControl(HOST_CONTROL) }] });
            clearInterval(beat);
            beat = setInterval(() => send({ type: 'status', status: 'live' }), HEARTBEAT_MS);
            beat.unref?.();
            set({ state: 'live', via: 'relay socket', thread: b.threadId, embodimentId: b.embodimentId, since: new Date().toISOString() });
            log(`[relay] live on thread ${b.threadId}`);
        });
        ws.addEventListener('message', ev => {
            let m;
            try {
                m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
            }
            catch {
                return;
            }
            if (m?.type === 'host_stream_closed' && typeof m.stream === 'string')
                return void stopFollow(m.stream);
            if (m?.type !== 'control' || typeof m.requestId !== 'string')
                return;
            const reply = result => send({ type: 'action_result', requestId: m.requestId, action: m.action, result });
            if (m.action !== 'host_call' || (m.channelId && m.channelId !== 'host'))
                return reply({ ok: false, error: `this host declares only host_call on channel host, not ${m.action}` });
            const { channelId: _c, ...payload } = m.payload ?? {};
            void serve(payload, push).then(answer => reply({ ok: true, answer: answer ?? null }), e => reply({ ok: false, error: String(e.message ?? e).slice(0, 1000), status: e.status ?? 500 }));
        });
        // A socket ends at `close` — or at `error` alone: Node 22's WebSocket reports a dial the network refuses with
        // `error` and never `close`, so a relay that waits for `close` never dials again and the host stays unreachable
        // for good after a network loss. Either event ends this socket once; a socket a newer dial replaced is not it.
        let ended = false;
        const end = closedByItself => {
            if (ended)
                return;
            ended = true;
            if (!closedByItself) {
                try {
                    ws.close();
                }
                catch { /* it never opened */ }
            }
            clearInterval(beat);
            if (socket !== ws)
                return;
            socket = null;
            if (stopped)
                return set({ state: 'off' });
            if (linkUp())
                return void reconcile();
            failures++;
            // A binding that never opens twice running is stale (a revoked token, a deleted thread): register again.
            if (!opened && failures >= 2)
                void network.setRelayBinding(null);
            set({ state: 'reconnecting', reason: opened ? 'the relay socket closed' : 'the relay refused or did not answer', thread: b.threadId });
            later();
        };
        ws.addEventListener('close', () => end(true));
        ws.addEventListener('error', () => end(false));
    }
    // ── calling another host ───────────────────────────────────────────────────────────────────────────────────
    const clients = new Map();
    /** Followers of streams this host follows elsewhere: stream id → { onData, onEnd }; pushes that beat the answer wait. */
    const followers = new Map(), early = new Map();
    /** What reached this host's follows, by form: binary frames and JSON pushes, with their wire bytes. */
    const wire = { frames: 0, frameBytes: 0, jsonPushes: 0, jsonBytes: 0 };
    function clientFor(api, thread, apiKey) {
        const key = `${api} ${thread}`;
        const have = clients.get(key);
        if (have && have.ws.readyState <= 1)
            return have.ready;
        const ws = new WebSocketImpl(clientSocketUrl(api, thread, apiKey, { binary: true })), pending = new Map(), streams = new Set();
        ws.binaryType = 'arraybuffer';
        const c = { ws, pending, streams };
        c.ready = new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(refuse('the relay did not open a socket to that host\'s thread in time', 504)), callMs);
            ws.addEventListener('open', () => { clearTimeout(t); resolve(c); });
            ws.addEventListener('close', () => { clearTimeout(t); reject(refuse('the relay closed the socket to that host\'s thread', 502)); });
        });
        ws.addEventListener('message', ev => {
            // A push that carries bytes may come as a binary frame (a thread that takes `?binary=1`), else as JSON.
            if (typeof ev.data !== 'string') {
                const p = decodePush(ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : ev.data);
                if (!p)
                    return;
                wire.frames++;
                wire.frameBytes += ev.data.byteLength;
                return arrived(p.stream, { ...p.meta, bytes: p.bytes });
            }
            let m;
            try {
                m = JSON.parse(ev.data);
            }
            catch {
                return;
            }
            if (m?.t === 'host_push' && typeof m.stream === 'string') {
                if (m.data?.kind !== 'beat') {
                    wire.jsonPushes++;
                    wire.jsonBytes += ev.data.length;
                }
                const p = pushFromJson(m.data);
                return arrived(m.stream, p ? { ...p.meta, bytes: p.bytes } : m.data);
            }
            if (m?.t === 'action_result' && pending.has(m.requestId)) {
                const p = pending.get(m.requestId);
                pending.delete(m.requestId);
                p.settle(m.result);
            }
            else if (m?.t === 'error' && m.code === 'CONTROL_UNDECLARED' && pending.size) {
                // Refused before dispatch (no live declaration): no action_result follows, and the error carries no request
                // id; it answers the oldest call in flight (they are handled in order). Other refusals come as action_results.
                const [id, p] = pending.entries().next().value;
                pending.delete(id);
                p.fail(refuse(`the relay refused the call: ${m.message}`, 409));
            }
        });
        ws.addEventListener('close', () => {
            clients.delete(key);
            for (const p of pending.values())
                p.fail(refuse('the relay socket closed before the host answered: what it did is unknown', 502));
            pending.clear();
            for (const s of streams) {
                const f = followers.get(s);
                followers.delete(s);
                f?.onEnd?.({ reason: 'the relay socket closed: the follow ended' });
            }
        });
        clients.set(key, c);
        return c.ready;
    }
    /** A push reached this socket: to its follower, or kept (bounded) until the follow's answer registers it. */
    function arrived(stream, data) {
        const f = followers.get(stream);
        if (f)
            return deliver(stream, f, data);
        const list = early.get(stream) ?? [];
        if (list.length < 64)
            early.set(stream, [...list, data]);
        setTimeout(() => early.delete(stream), 10000).unref?.();
    }
    function deliver(stream, f, data) {
        f.heard = Date.now();
        if (data?.kind === 'beat')
            return;
        // One push at a time, in order: a follower whose `onData` is asynchronous (a page draining a response, a player
        // appending to a buffer) is not called again until it has finished with the last. What it finished with is credited
        // back to the host (`ack`), so a slow follower slows the host instead of filling anything in between; the end waits
        // behind the pushes before it.
        const weight = pushWeight(data);
        f.tail = f.tail.then(async () => {
            try {
                await f.onData(data);
            }
            catch { /* the follower's own failure */ }
            if (weight)
                f.consumed?.(weight);
            if (data?.end === true) {
                followers.delete(stream);
                f.onEnd?.({ reason: data.reason ?? 'ended' });
            }
        });
    }
    async function send(api, apiKey, route, payload) {
        const c = await clientFor(api, route.thread, apiKey), requestId = `hc-${randomBytes(9).toString('hex')}`;
        const result = await new Promise((resolve, reject) => {
            const t = setTimeout(() => { c.pending.delete(requestId); reject(refuse('the host did not answer in time: what it did is unknown, and nothing was re-sent', 504)); }, callMs);
            c.pending.set(requestId, { settle: r => { clearTimeout(t); resolve(r); }, fail: e => { clearTimeout(t); reject(e); } });
            c.ws.send(JSON.stringify({ t: 'control', embodimentId: route.embodimentId, action: 'host_call', payload, requestId }));
        });
        if (!result || result.ok !== true)
            // The called host's own status crosses (a write that met another version is 412, no grant 403): the page's
            // editor decides on it as it does for a file of this host.
            throw refuse(result?.error ?? 'the host refused the call', Number.isInteger(result?.status) && result.status >= 400 && result.status < 600 ? result.status : 409);
        return { answer: result.answer, client: c };
    }
    /**
     * The principal credential a call carries: an account credential for the called host only (`aud`), which the platform
     * signs — kept in memory until a minute before it expires, never written, never logged. `as` is who makes the call:
     *   'page'                 the page's person: the account key this host is signed in with IS that person's credential
     *                          (`POST /v1/accounts/me/credentials { audience }`); a host signed in with an agent's key has
     *                          no person to lend, so the page's call is refused
     *   { principal, credential }  a principal verified here (the MCP relay's agent, an HTTP control caller): its OWN
     *                          credential is exchanged (`{ token, audience, from }`) — a host credential whose hash this
     *                          host registered (registerPrincipals, first), or an account credential of its account for
     *                          this host (`aud`), never one that crossed to this host (`via`). The platform signs for the
     *                          principal the token proves, never for a name this host gives, and the person's credential
     *                          is never lent to an agent.
     */
    const minted = new Map();
    async function credentialFor(cred, host, as) {
        const page = as === 'page';
        if (!page && !(typeof as?.credential === 'string' && typeof as.principal === 'string'))
            throw refuse('a call to another host is made by a principal with its own credential: this connection has none', 401);
        const cacheKey = `${cred.api} ${createHash('sha256').update(`${cred.apiKey} ${page ? 'page' : as.credential}`).digest('hex')} ${host}`;
        const have = minted.get(cacheKey);
        if (have && have.until > Date.now())
            return have.credential;
        let account = 'me';
        if (!page && as.credential.startsWith('cagc.')) {
            try {
                account = JSON.parse(Buffer.from(as.credential.split('.')[1], 'base64url').toString('utf8')).iss;
            }
            catch {
                throw refuse('the credential this connection holds does not parse', 401);
            }
        }
        else if (!page) {
            // The platform knows this host's principals by the hashes it registered (a person's key registers them).
            try {
                await registerPrincipals();
            }
            catch (e) {
                throw refuse(`${as.principal} cannot cross to another host: ${e.message}`, e.status === 409 || e.status === 403 ? e.status : 502);
            }
        }
        let r;
        try {
            r = await fetchImpl(`${cred.api}/v1/accounts/${encodeURIComponent(account)}/credentials`, { method: 'POST', headers: { authorization: `Bearer ${cred.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(page ? { audience: host } : { token: as.credential, audience: host, from: cred.self?.id }), signal: AbortSignal.timeout(callMs) });
        }
        catch (e) {
            throw refuse(`the platform did not answer for a credential for this call: ${e.message}`, 502);
        }
        const body = await r.json().catch(() => null);
        if (!r.ok || typeof body?.credential !== 'string')
            throw refuse(`the platform signed no credential for ${page ? 'this page\'s person' : as.principal} (${r.status}${body?.detail ? `: ${body.detail}` : ''})`, r.status === 403 ? 403 : 502);
        if (page && !String(body.principal ?? '').startsWith('person:'))
            throw refuse(`this host is signed in with ${body.principal}'s key, not a person's: the page's person has no credential to cross with (an agent's is never lent)`, 403);
        // A host credential of this host's agent is exchanged for one naming it as this host's (agent:<name>@<this host>).
        const expected = !page && as.credential.startsWith('cagp_') && as.principal.startsWith('agent:') ? `${as.principal}@${cred.self?.id}` : as.principal;
        if (!page && body.principal !== expected)
            throw refuse(`the platform proved ${body.principal}, not ${as.principal}`, 502);
        minted.set(cacheKey, { credential: body.credential, until: Date.parse(body.expires) - 60000 });
        return body.credential;
    }
    /** Where a paired host is, and what this host presents to it (pairing first when only the code is held). */
    async function reach(host) {
        if (typeof WebSocketImpl !== 'function')
            throw refuse('this Node has no WebSocket (Node 22 or newer is needed for the relay)', 501);
        const cred = await network.platformCredential();
        if (!cred.apiKey)
            throw refuse('this host is not signed in to an account; the relay needs the account key', 409);
        const secret = await network.peerSecret(host);
        if (!secret)
            throw refuse(`${host} is not paired with this host: accept its pairing link first`, 404);
        const listing = await network.accountHosts({ fresh: true });
        if (listing.state !== 'listed')
            throw refuse(`the account's hosts could not be listed: ${listing.reason}`, 502);
        const route = relayRoute(listing.hosts, host);
        if (!route)
            throw refuse(`${host} has not connected to the relay with this account (make it reachable in its devices app)`, 409);
        const base = { from: cred.self.id, name: cred.self.name };
        let key = secret.key;
        if (!key) {
            // Both ways in one act: the key the other host will present here goes with the code.
            const back = await network.returnKey(host);
            const paired = (await send(cred.api, cred.apiKey, route, { ...base, method: 'pair', args: {}, code: secret.code, back })).answer;
            if (typeof paired?.key !== 'string')
                throw refuse(`${host} answered the pairing without a key`, 502);
            await network.setPeerKey(host, paired.key);
            key = paired.key;
            log(`[relay] paired with ${host} through the relay${paired.both ? ', both ways' : ''}`);
        }
        return { cred, route, base, key };
    }
    /**
     * Call a paired host (by its host id) through the relay. `as`: who makes the call — 'page' (the page's person) or a
     * principal verified here with its credential ({ principal, credential }); the link's own calls (unpair) need none.
     */
    async function call(host, method, args = {}, { as = null } = {}) {
        if (method === 'follow')
            throw refuse('follow is a stream: use follow()', 400);
        const { cred, route, base, key } = await reach(host);
        return (await send(cred.api, cred.apiKey, route, { ...base, method, args, key, ...(carriesPrincipal(method) ? { credential: await credentialFor(cred, host, as) } : {}) })).answer;
    }
    /**
     * Follow something on a paired host: its answer, then `onData(push)` for each push until `onEnd({ reason })`.
     * → { answer, stream, close() } — close unfollows (and the platform ends it when this host goes away).
     */
    async function follow(host, args = {}, { onData = () => { }, onEnd = () => { }, as = null } = {}) {
        const { cred, route, base, key } = await reach(host);
        const window = args.window ?? FOLLOW_WINDOW_DEFAULT;
        args = { ...args, window };
        const { answer, client } = await send(cred.api, cred.apiKey, route, { ...base, method: 'follow', args, key, credential: await credentialFor(cred, host, as) });
        const stream = answer?.stream;
        if (typeof stream !== 'string' || !STREAM_ID.test(stream))
            throw refuse(`${host} answered the follow without a stream`, 502);
        // Acks: cumulative bytes consumed, every quarter window and at the latest 100 ms after the last consumption.
        let consumed = 0, acked = 0, flushing = null, released = false;
        const flush = () => {
            clearTimeout(flushing);
            flushing = null;
            if (released || consumed === acked)
                return;
            acked = consumed;
            void send(cred.api, cred.apiKey, route, { ...base, method: 'ack', args: { stream, bytes: acked }, key }).catch(() => { });
        };
        const f = {
            host, onData, onEnd, tail: Promise.resolve(), heard: Date.now(),
            /** Ends it here with `reason`, and tells the host to stop, if it can still be told. */
            leave(reason) {
                followers.delete(stream);
                client.streams.delete(stream);
                void send(cred.api, cred.apiKey, route, { ...base, method: 'unfollow', args: { stream }, key }).catch(() => { });
                f.tail = f.tail.then(() => f.onEnd?.({ reason }));
            },
            consumed: n => { consumed += n; if (consumed - acked >= window / 4)
                flush();
            else if (!flushing) {
                flushing = setTimeout(flush, 100);
                flushing.unref?.();
            } }
        };
        followers.set(stream, f);
        client.streams.add(stream);
        for (const data of early.get(stream) ?? [])
            if (followers.get(stream) === f)
                deliver(stream, f, data);
        early.delete(stream);
        // The other host beats while it serves; silence means it (or its link) is gone, and nothing else would say so:
        // the follow ends here with that reason, and the host, if it is still there, is told to stop.
        const silentMs = Number.isFinite(answer.beat) && answer.beat > 0 ? Math.ceil(answer.beat * SILENT_BEATS) : null;
        const watchdog = silentMs && setInterval(() => {
            if (followers.get(stream) !== f)
                return void clearInterval(watchdog);
            if (Date.now() - f.heard <= silentMs)
                return;
            clearInterval(watchdog);
            const seconds = silentMs >= 1000 ? `${Math.round(silentMs / 1000)} s` : `${silentMs} ms`;
            f.leave(`no word from ${host} for ${seconds}: the follow stopped`);
        }, Math.max(50, Math.ceil(silentMs / 4)));
        watchdog?.unref?.();
        return {
            answer, stream, window,
            async close() {
                released = true;
                clearTimeout(flushing);
                clearInterval(watchdog);
                if (followers.get(stream) !== f)
                    return;
                followers.delete(stream);
                client.streams.delete(stream);
                await send(cred.api, cred.apiKey, route, { ...base, method: 'unfollow', args: { stream }, key }).catch(() => { });
            }
        };
    }
    return {
        serve, call, follow, endFollows,
        state: () => link,
        /** The streams this host serves now (for its own state and tests). */
        follows: () => [...follows.keys()],
        /** Each follow's flow control now: bytes sent, acknowledged and in flight against its window (for tests and the devices app). */
        flow: () => [...follows.values()].map(f => f.flow()),
        /** What pushes reached this host's follows, as binary frames and as JSON, with their wire bytes. */
        wire: () => ({ ...wire }),
        /**
         * The platform link (./platform.mjs): when it can carry host calls (its socket up), it does, and this module
         * keeps no socket of its own. Its changes (a sign-in, sharing turned off) move the calls back here.
         */
        useLink(next) {
            linkHanded = true;
            unwatchCarrier?.();
            unwatchCarrier = null;
            carrier = canCarry(next) ? next : null;
            if (carrier)
                unwatchCarrier = carrier.onChange(() => { if (!stopped)
                    void reconcile().then(() => { if (linkUp())
                        set(carried()); }); });
            void reconcile();
        },
        async start() { if (!stopped)
            return; stopped = false; failures = 0; await reconcile(); },
        stop() {
            stopped = true;
            clearTimeout(timer);
            timer = null;
            clearInterval(beat);
            const ws = socket;
            socket = null;
            ws?.close();
            if (canCarry(carrier))
                carrier.setHostCalls(undefined);
            for (const f of [...follows.values()])
                f.stop();
            set({ state: 'off' });
        },
        close() { this.stop(); unwatchCarrier?.(); if (ownWatches)
            watches.closeAll(); for (const c of clients.values())
            c.ws.close(); clients.clear(); }
    };
}
