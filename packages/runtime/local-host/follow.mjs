/**
 * The host runner of follow policies (docs/follow.md § host): sim control, teleop and replay with a physical follower.
 *
 * A running policy reads its leader's newest joint angles, steps the pure follower (world/follow.js createFollower) at
 * `hz`, and sends each rate-shaped goal `{ verb: "goal", angles }` to the follower's host-held servo bus as
 * `agent:policy-<id>`. A bus an agent opened (./control.mjs) takes it through control's own send path: the grant check
 * on that principal, the note recorded before the goal is sent, the driver's gate. A bus the page opened on a serial
 * port of this computer (./devices.mjs) takes it through the same gate, with the grant read here and the note handed to
 * the page that records the stream.
 *
 * Leaders: `twin` and `physical` are the world's open run of that reality; the leader channel's newest `state` record is
 * read from the session that records it on this host when there is one (memory, no file read), else tailed from
 * `runs/<run>/streams/<uid>.<channel>@*\/records.jsonl` (an fs watch, or a poll when the system's watches are used up,
 * and a size check every tick). A run folder ref is a replay: its state records play in time order from the start, at
 * their recorded pace. A record with `angles` gives them; one with only `values` is converted through the leader
 * unit's calibration and its channel's kinematics (calibration.js jointAngles).
 *
 * Safety: nothing is retried. A refused goal, a lost follower link or a divergence stops the policy, recorded with its
 * reason; a stale leader holds (one note per change). Stop of the unit stops the policy before the safing verb is sent.
 */
import { open as openFile, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createFollower, validateFollow, followDirection, followPrincipal } from '../../domain/world/follow.js';
import { jointAngles, appliedCalibration } from '../../domain/world/calibration.js';
import { channelsOf, unitKey } from '../../domain/world/streams.js';
import { strandOf } from '../../domain/world/sync.js';
import { folderOf, resolveRef } from '../../domain/world/addresses.js';
import { readGrants, authorize } from './grants.mjs';
import { watchOrPoll } from './watch.mjs';

const refuse = (message, status = 409) => Object.assign(Error(message), { status });
const TAIL_BYTES = 64 * 1024;
const RUN_LOOK_MS = 1000;
const stateLine = line => {
    try {
        const r = JSON.parse(line);
        return r?.kind === 'state' ? r : null;
    }
    catch {
        return null;
    }
};
/**
 * The newest state record of a records file that `pick` takes, read from its end (64 KB, then four times more until the
 * whole file) → what `pick` returned | null. The one reader of a leader's stream file on this host: follow-twin.mjs
 * reads its leader through it too.
 */
export async function newestStateIn(file, pick = r => r) {
    let fh;
    try {
        fh = await openFile(file, 'r');
        const { size } = await fh.stat();
        for (let span = Math.min(size, TAIL_BYTES); span > 0; span = span >= size ? 0 : Math.min(size, span * 4)) {
            const buf = Buffer.alloc(span);
            await fh.read(buf, 0, span, size - span);
            const lines = buf.toString('utf8').split('\n');
            // The first line of a partial read may be cut: it is read again with the longer span.
            for (let i = lines.length - 1; i >= (span < size ? 1 : 0); i--) {
                const r = stateLine(lines[i]), got = r ? pick(r) : null;
                if (got)
                    return got;
            }
        }
        return null;
    }
    catch {
        return null;
    }
    finally {
        await fh?.close();
    }
}
/** The newest state of `<uid>.<channel>` in a run folder over every strand of its stream that `pick` takes, by `t`. */
export async function newestStateInRun(runDir, uid, channel, pick = r => r) {
    const streams = path.join(runDir, 'streams');
    const names = (await readdir(streams).catch(() => [])).filter(n => strandOf(n)?.stream === `${uid}.${channel}`);
    let best = null;
    for (const n of names) {
        const s = await newestStateIn(path.join(streams, n, 'records.jsonl'), pick);
        if (s && (!best || timeOf(s) > timeOf(best)))
            best = s;
    }
    return best;
}
const timeOf = s => typeof s.t === 'number' ? s.t : Date.parse(s.t);
/** One records file read as it grows: each read takes only the bytes appended since the last one. */
function tailOf(file, onState) {
    let offset = 0, rest = '', busy = null;
    const read = () => busy ??= (async () => {
        try {
            const { size } = await stat(file);
            if (size < offset)
                offset = 0, rest = '';
            if (size === offset)
                return;
            const fh = await openFile(file, 'r');
            try {
                const buf = Buffer.alloc(size - offset);
                await fh.read(buf, 0, buf.length, offset);
                offset = size;
                const lines = (rest + buf.toString('utf8')).split('\n');
                rest = lines.pop();
                for (const line of lines) {
                    const r = stateLine(line);
                    if (r)
                        onState(r);
                }
            }
            finally {
                await fh.close();
            }
        }
        catch { /* not there yet */ }
        finally {
            busy = null;
        }
    })();
    return { read };
}

export function createFollow({ control, devices, files, here, grantsFile, now = () => Date.now() }) {
    /** Running and ended policies, by `<world address>|<id>`. */
    const policies = new Map();
    const worldAt = ref => files.world(files.addressFor(String(ref ?? ''), here.folder()));
    /** A unit of a world (`uid`, or an address `<world>#<uid>`) with its definition, its channel and that channel's frames. */
    async function unitChannel(world, ref, channelId) {
        let w = world, uid = ref;
        if (ref.includes('#')) {
            const i = ref.lastIndexOf('#');
            w = await worldAt(ref.slice(0, i));
            uid = ref.slice(i + 1);
        }
        const unit = w.units?.find(u => u.uid === uid);
        if (!unit)
            throw refuse(`${w.address} has no unit ${uid}`, 404);
        const def = await files.device(unit.deviceAddress);
        const all = channelsOf(def, unit), servo = all.filter(c => c.format === 'servo-bus');
        const channel = channelId ? all.find(c => c.id === channelId) : servo.length === 1 ? servo[0] : null;
        if (!channel)
            throw refuse(channelId ? `unit ${uid} has no channel ${channelId}` : `unit ${uid} has ${servo.length} servo-bus channels: name one`, 422);
        let applied = null;
        if (unit.calibrationAddress)
            try {
                applied = appliedCalibration(await files.calibration(unit.calibrationAddress), unit.calibration);
            }
            catch (e) {
                throw refuse(`unit ${uid} names its calibration ${unit.calibration}, which does not read: ${e.message}`, 422);
            }
        return { world: w, unit, def, channel, frames: jointAngles(channel, applied) };
    }
    /** `{ t (ms), angles }` of a state record, or null when it says nothing of the joints. */
    const anglesOf = (r, frames) => {
        if (!r || r.status === 'unknown')
            return null;
        const angles = r.angles ?? (r.values ? frames.angles(r.values) : null);
        const t = Date.parse(r.t);
        return angles && Object.keys(angles).length && Number.isFinite(t) ? { t, angles } : null;
    };
    /** The open run of `worldAddress` in `reality`: the one this host holds, else the newest one on disk with no end. */
    async function openRun(worldAddress, reality) {
        const held = control.openRunOf?.(worldAddress, reality);
        if (held)
            return held;
        const folder = `${folderOf(worldAddress)}/runs`;
        let dir;
        try {
            dir = here.pathOf(folder);
        }
        catch {
            return null;
        }
        let best = null;
        for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (!e.isDirectory())
                continue;
            const run = await readFile(path.join(dir, e.name, 'run.json'), 'utf8').then(JSON.parse, () => null);
            if (!run || run.ended !== undefined || run.reality !== reality || run.of === undefined)
                continue;
            if (resolveRef(`${folder}/${e.name}/run.json`, run.of) !== worldAddress)
                continue;
            if (!best || Date.parse(run.started) > Date.parse(best.started))
                best = { started: run.started, address: `${folder}/${e.name}` };
        }
        return best?.address ?? null;
    }
    /** The records files of a unit's channel in a run folder (one per replica). */
    async function strandFiles(runAddress, uid, channelId) {
        const dir = path.join(here.pathOf(runAddress), 'streams');
        const names = (await readdir(dir).catch(() => [])).filter(n => strandOf(n)?.stream === `${uid}.${channelId}`);
        return { dir, files: names.map(n => path.join(dir, n, 'records.jsonl')) };
    }
    /** The session on this host that records `uid.channel` of `world` in `reality`: control's, else a page's bus held here. */
    function recorderOf(world, uid, channelId, reality) {
        const c = control.sessions().find(s => s.runs !== 'page' && s.world === world && s.unit === uid && s.channel === channelId && s.reality === reality);
        if (c)
            return () => control.latestState(c.session);
        const p = reality === 'physical' ? devices.pageSession?.(unitKey(world, uid), channelId) : null;
        return p ? () => devices.latestState(p.id) : null;
    }
    /**
     * A leader: `get()` → { t, angles } | null, its newest; `first()` the state it starts from. `twin` and `physical`
     * follow the world's open run of that reality as it changes; a run folder ref replays that run from its start.
     */
    async function leaderOf(spec, world, lead) {
        const uid = lead.unit.uid, ch = lead.channel.id, wa = lead.world.address;
        if (spec.leader.run !== 'twin' && spec.leader.run !== 'physical') {
            const runAddress = files.addressFor(spec.leader.run.replace(/\/run\.json$/, ''), folderOf(world.address));
            const { files: fs } = await strandFiles(runAddress, uid, ch);
            const records = [];
            for (const f of fs)
                for (const line of (await readFile(f, 'utf8').catch(() => '')).split('\n')) {
                    const a = anglesOf(stateLine(line), lead.frames);
                    if (a)
                        records.push(a);
                }
            records.sort((a, b) => a.t - b.t);
            if (!records.length)
                throw refuse(`${runAddress} has no state of ${uid}.${ch} to replay`, 422);
            let t0 = null;
            const at = i => ({ t: t0 + records[i].t - records[0].t, angles: records[i].angles });
            return {
                first: () => records[0],
                get() {
                    t0 ??= now();
                    const el = now() - t0;
                    let i = 0;
                    while (i + 1 < records.length && records[i + 1].t - records[0].t <= el)
                        i++;
                    return at(i);
                },
                close() { },
            };
        }
        const reality = spec.leader.run === 'twin' ? 'simulation' : 'physical';
        let newest = null, run = null, lookedAt = 0, watch = null, tails = new Map();
        const take = r => { const a = anglesOf(r, lead.frames); if (a && (!newest || a.t >= newest.t)) newest = a; else if (r?.status === 'unknown') newest = null; };
        const look = async () => {
            if (now() - lookedAt < RUN_LOOK_MS && run)
                return;
            lookedAt = now();
            const next = await openRun(wa, reality);
            if (next !== run) {
                watch?.close();
                watch = null;
                tails = new Map();
                newest = null;
                run = next;
            }
            if (!run)
                return;
            const { dir, files: fs } = await strandFiles(run, uid, ch);
            for (const f of fs)
                if (!tails.has(f))
                    tails.set(f, tailOf(f, take));
            if (!watch)
                try {
                    watch = watchOrPoll(dir, { persistent: false, recursive: true }, () => { for (const t of tails.values())
                        void t.read(); }, { everyMs: 100 });
                    watch.on?.('error', () => { });
                }
                catch { /* no streams folder yet: the next look finds it */ }
        };
        const refresh = async () => {
            const memory = recorderOf(wa, uid, ch, reality);
            if (memory)
                return (newest = anglesOf(memory(), lead.frames));
            await look();
            await Promise.all([...tails.values()].map(t => t.read()));
            return newest;
        };
        await refresh();
        return { first: () => newest, get: () => newest, refresh, close() { watch?.close(); } };
    }
    /** The follower: the session that holds its bus on this host, as one interface over control's and the page's. */
    function followerOf(world, uid, channelId) {
        const c = control.heldSession(world, uid, channelId);
        if (c && c.reality === 'physical')
            return {
                kind: 'control', id: c.session,
                alive: () => !!control.heldSession(world, uid, channelId) && control.heldSession(world, uid, channelId).session === c.session,
                armed: () => control.heldSession(world, uid, channelId)?.armed === true,
                latest: () => control.latestState(c.session),
                send: (principal, record, cancelled) => control.send({ principal, account: null }, { session: c.session, record, cancelled }),
                note: (principal, text) => control.note({ principal, account: null }, { session: c.session, text }),
                safe: principal => control.stop({ principal, account: null }, { session: c.session }),
            };
        const p = devices.pageSession?.(unitKey(world, uid), channelId);
        if (!p)
            return null;
        const may = async (principal, verb) => authorize(await readGrants(grantsFile), { principal, world, unit: uid, channel: channelId, verb });
        return {
            kind: 'page', id: p.id,
            alive: () => devices.pageSession(unitKey(world, uid), channelId)?.id === p.id,
            armed: () => devices.pageSession(unitKey(world, uid), channelId)?.armed === true,
            latest: () => devices.latestState(p.id),
            async send(principal, record) {
                await may(principal, 'send');
                return devices.sendAs(p.id, principal, record);
            },
            note: async (principal, text) => devices.note(p.id, principal, text),
            safe: principal => devices.sendAs(p.id, principal, { verb: 'stop' }),
        };
    }
    const keyOf = (world, id) => `${world}|${id}`;
    /** What a status row says of a policy. */
    const row = (spec, p) => ({ policy: spec.id, state: p?.state ?? 'idle', direction: followDirection(spec), since: p?.since ?? null, ...(p?.twin ? { synced: !!p.twin.synced } : {}), ...(p?.reason ? { reason: p.reason } : {}) });
    /** The world's declared follow policies, each normalized. */
    async function declared(world) {
        const definitions = {};
        for (const u of world.units ?? []) {
            const def = await files.device(u.deviceAddress).catch(() => null);
            if (def)
                definitions[u.uid] = def;
        }
        return (world.policies ?? []).filter(s => s?.kind === 'follow').map(s => validateFollow(s, world, { definitions }));
    }
    /** Whether the caller may drive (`send`) or stop (any grant) the follower: the page's person may. */
    async function callerMay(who, world, spec, verb) {
        if (who.page === true)
            return;
        authorize(await readGrants(grantsFile), { principal: who.principal, account: who.account ?? null, world, unit: spec.robot, channel: spec.channel, verb });
    }
    /** Stop one running policy: nothing more is sent, then `action` (torque-off: the safing verb), a note with the reason. */
    /**
     * A digital twin this host holds: the follower is the unit's channel in the world's simulated run, opened here in
     * the simulator as the policy's principal (follow-twin.mjs), its leader the unit's stream in the open physical run.
     * The page's own binding of the real channel is not touched, so a page that holds the real bus still has its twin.
     */
    async function startTwin(world, spec) {
        const running = policies.get(keyOf(world.address, spec.id));
        if (running && running.state !== 'stopped')
            return { state: running.state, synced: !!running.twin?.synced };
        const fol = await unitChannel(world, spec.robot, spec.channel);
        const physical = await openRun(world.address, 'physical');
        if (!physical)
            throw refuse(`${world.address} has no open physical run, so the twin has nothing to follow: connect ${spec.leader.unit} first`, 409);
        for (const other of policies.values())
            if (other.state !== 'stopped' && other.world === world.address && other.spec.robot === spec.robot && other.twin && other.spec.id !== spec.id)
                await halt(other, `${spec.id} starts on the same twin`, 'hold');
        const p = { world: world.address, spec, state: 'waiting', since: new Date(now()).toISOString(), twin: null };
        const { hostTwinFollow } = await import('./follow-twin.mjs');
        p.twin = await hostTwinFollow({ control, world: world.address, spec: { ...spec, channel: fol.channel.id, leader: { ...spec.leader, channel: spec.leader.channel ?? fol.channel.id } }, channel: fol.channel, leaderDir: here.pathOf(physical),
            onChange: r => { if (p.state !== 'stopped') { p.state = r.state; p.since = new Date(now()).toISOString(); if (r.reason) p.reason = r.reason; } } });
        policies.set(keyOf(world.address, spec.id), p);
        await p.twin.start();
        return { state: p.state, synced: !!p.twin.synced };
    }
    async function halt(p, reason, action = p.spec.onStop) {
        if (p.state === 'stopped' || p.halting)
            return;
        p.halting = true;
        if (p.twin) {
            await p.twin.stop(reason).catch(() => { });
            Object.assign(p, { state: 'stopped', since: new Date(now()).toISOString(), reason, halting: false });
            return;
        }
        clearInterval(p.timer);
        p.leader.close();
        p.state = 'stopped';
        p.since = new Date(now()).toISOString();
        p.reason = reason;
        const principal = followPrincipal(p.spec);
        if (p.follower.alive()) {
            await p.follower.note(principal, `follow ${p.spec.id} stopped: ${reason}${action === 'torque-off' ? '; torque off' : action === 'hold' ? '; the last goal holds' : ''}`).catch(() => { });
            if (action === 'torque-off')
                await p.follower.safe(principal).catch(() => { });
        }
        p.halting = false;
    }
    async function tick(p) {
        if (p.busy || p.state === 'stopped')
            return;
        p.busy = true;
        const principal = followPrincipal(p.spec);
        try {
            if (!p.follower.alive())
                return void await halt(p, 'the follower\'s session closed: its link is lost', 'none');
            const latest = p.follower.latest();
            // One missed read is a poll a servo did not answer, not a lost link; unknown for longer than the leader's
            // timeout is. While it is unknown nothing is sent.
            if (latest?.status === 'unknown') {
                p.unknownSince ??= now();
                if (now() - p.unknownSince > p.spec.leaderTimeoutMs)
                    return void await halt(p, 'the follower\'s state is unknown: its link is lost', 'none');
                return;
            }
            p.unknownSince = null;
            const leader = await p.leader.refresh?.() ?? p.leader.get();
            // A stop of the unit may land while the leader is read: a stopped policy sends and records nothing more.
            if (p.state === 'stopped')
                return;
            const r = p.stepper.step({ t: now(), leader, follower: anglesOf(latest, p.followerFrames), sentAt: p.sentAt });
            if (r.stop)
                return void await halt(p, r.stop.reason, r.stop.action);
            if (r.state !== p.state) {
                if (r.state === 'holding')
                    await p.follower.note(principal, `follow ${p.spec.id} holds: no leader state newer than ${p.spec.leaderTimeoutMs} ms`);
                else if (p.state === 'holding' && r.state === 'following')
                    await p.follower.note(principal, `follow ${p.spec.id} follows again: the leader's state is fresh`);
                if (p.state === 'stopped')
                    return;
                p.state = r.state;
                p.since = new Date(now()).toISOString();
            }
            if (r.goals) {
                try {
                    await p.follower.send(principal, { verb: 'goal', angles: r.goals, await: false }, () => p.state === 'stopped');
                }
                catch (e) {
                    await halt(p, `a goal was not sent: ${e.message}`);
                }
                finally {
                    p.sentAt = now();
                }
            }
        }
        catch (e) {
            await halt(p, `the policy failed: ${e.message}`);
        }
        finally {
            p.busy = false;
        }
    }
    // Stop of the unit stops its policies before the safing verb goes out (control's and the page's stop).
    control.onUnitStopping?.(async ({ world, unit, by }) => {
        await Promise.all([...policies.values()].filter(p => p.state !== 'stopped' && p.world === world && p.spec.robot === unit).map(p => halt(p, `stop of the unit by ${by}`, 'hold')));
    });
    devices.onStopping?.(async s => {
        await Promise.all([...policies.values()].filter(p => p.state !== 'stopped' && p.follower.kind === 'page' && p.follower.id === s.id).map(p => halt(p, 'the page stopped or closed the follower\'s session', 'hold')));
    });
    return {
        /**
         * Start a declared follow policy whose follower is physical. Refused (and noted in the follower's stream, when it
         * is open) when the follower's bus is not held here or not armed, when no grant names `agent:policy-<id>` on it,
         * when the leader has no state, or when a mapped leader joint is further than `divergence` from the follower
         * (no jump at the start). A policy driving the same follower is stopped first. → { state }.
         */
        async start(who, { world: worldRef, policy }) {
            const world = await worldAt(worldRef);
            const spec = (await declared(world)).find(s => s.id === policy);
            if (!spec)
                throw refuse(`${world.address} declares no follow policy ${policy}`, 404);
            if (spec.reality !== 'physical')
                return startTwin(world, spec);
            await callerMay(who, world.address, spec, 'send');
            const principal = followPrincipal(spec);
            const fol = await unitChannel(world, spec.robot, spec.channel);
            const follower = followerOf(world.address, spec.robot, fol.channel.id);
            if (!follower)
                throw refuse(`this host holds no bus of ${spec.robot}.${fol.channel.id}: connect it with a serial port (the devices view) or open_channel, then start ${spec.id}`, 409);
            const refused = async (message, status) => {
                await follower.note(principal, `follow ${spec.id} not started, nothing sent: ${message}`).catch(() => { });
                throw refuse(message, status);
            };
            try {
                authorize(await readGrants(grantsFile), { principal, world: world.address, unit: spec.robot, channel: fol.channel.id, verb: 'send' });
            }
            catch (e) {
                await refused(e.message, 403);
            }
            if (!follower.armed())
                await refused(`${spec.robot}.${fol.channel.id} is not armed: arm it first`, 409);
            const lead = await unitChannel(world, spec.leader.unit, spec.leader.channel);
            const leader = await leaderOf(spec, world, lead);
            const from = leader.first(), at = anglesOf(follower.latest(), fol.frames);
            if (!from) {
                leader.close();
                await refused(`the leader ${lead.unit.uid}.${lead.channel.id} has no state in its ${spec.leader.run} run, so where the follower would go is not known`, 409);
            }
            if (!at) {
                leader.close();
                await refused(`${spec.robot}.${fol.channel.id} has no known angles yet`, 409);
            }
            const map = spec.map ?? Object.fromEntries(Object.keys(at.angles).map(n => [n, n]));
            const far = Object.entries(map).map(([fj, lj]) => ({ fj, d: Math.abs((from.angles[lj] ?? NaN) - (at.angles[fj] ?? NaN)) })).filter(x => Number.isFinite(x.d) && x.d > spec.divergence);
            if (far.length) {
                leader.close();
                await refused(`no jump at the start: ${far.map(x => `${x.fj} is ${x.d.toFixed(3)} rad from the leader`).join(', ')} (divergence ${spec.divergence} rad); bring the leader to the follower's pose first`, 409);
            }
            // One policy drives a follower at a time.
            for (const other of policies.values())
                if (other.state !== 'stopped' && other.world === world.address && other.spec.robot === spec.robot && other.follower.id === follower.id && other.spec.id !== spec.id)
                    await halt(other, `${spec.id} starts on the same follower`, 'hold');
            const running = policies.get(keyOf(world.address, spec.id));
            if (running && running.state !== 'stopped') {
                leader.close();
                return { state: running.state };
            }
            const joints = (fol.channel.joints ?? []).filter(j => fol.frames.has(j.name)).map(j => {
                const a = fol.frames.angleOf(j.name, j.min), b = fol.frames.angleOf(j.name, j.max);
                return { name: j.name, min: Math.min(a, b), max: Math.max(a, b) };
            });
            const p = { world: world.address, spec, follower, leader, followerFrames: fol.frames, stepper: createFollower({ ...spec, map }, { joints }), state: 'waiting', since: new Date(now()).toISOString(), reason: null };
            policies.set(keyOf(world.address, spec.id), p);
            await follower.note(principal, `follow ${spec.id} started (${followDirection(spec)}): leader ${lead.unit.uid}.${lead.channel.id} in its ${spec.leader.run} run, ${spec.hz} Hz, at most ${spec.maxSpeed} rad/s`);
            p.timer = setInterval(() => void tick(p), Math.max(5, Math.round(1000 / spec.hz)));
            p.timer.unref?.();
            return { state: p.state };
        },
        /**
         * Move the twin a digital twin left open (sim control's leader): a goal by angle on its simulated channel, sent as
         * the twin policy's principal and noted with who asked. Nothing physical moves here; a sim-control policy carries
         * it to the real unit through its own gate. → { sent }.
         */
        async jogTwin(who, { world: worldRef, unit, angles }) {
            const world = await worldAt(worldRef);
            const p = [...policies.values()].find(x => x.world === world.address && x.twin && x.spec.robot === unit);
            if (!p)
                throw refuse(`${unit} has no twin open on this host: turn on its digital twin (or sim control) first`, 409);
            if (!angles || typeof angles !== 'object')
                throw refuse('angles: { <joint>: rad }', 400);
            await control.send(followPrincipal(p.spec), { session: p.twin.session, record: { verb: 'goal', angles, await: false, note: `asked by ${who.principal}` } });
            return { sent: true };
        },
        /** Stop a running policy (a safing act: the page, or any grant on the follower). → { state }. */
        async stop(who, { world: worldRef, policy }) {
            const world = await worldAt(worldRef);
            const p = policies.get(keyOf(world.address, policy));
            if (!p || p.state === 'stopped')
                return { state: p?.state ?? 'idle' };
            await callerMay(who, world.address, p.spec, 'stop');
            await halt(p, `stopped by ${who.principal}`);
            return { state: p.state };
        },
        /** The world's declared follow policies and what each is doing here. */
        async status({ world: worldRef }) {
            const world = await worldAt(worldRef);
            return (await declared(world)).map(spec => row(spec, policies.get(keyOf(world.address, spec.id))));
        },
        /**
         * The newest state of a unit's channel in a run of a world: `run` is physical, twin or a run folder ref. From the
         * session that records it on this host, else the end of its records file. → { t, angles, values, status } | null.
         */
        async latestState({ world: worldRef, run, unit, channel }) {
            const world = await worldAt(worldRef);
            const lead = await unitChannel(world, unit, channel);
            let r = null;
            if (run === 'twin' || run === 'physical') {
                const reality = run === 'twin' ? 'simulation' : 'physical';
                const memory = recorderOf(lead.world.address, lead.unit.uid, lead.channel.id, reality);
                if (memory)
                    r = memory();
                else {
                    const at = await openRun(lead.world.address, reality);
                    if (at)
                        r = await newestStateInRun(here.pathOf(at), lead.unit.uid, lead.channel.id);
                }
            }
            else {
                const at = files.addressFor(String(run ?? '').replace(/\/run\.json$/, ''), folderOf(world.address));
                r = await newestStateInRun(here.pathOf(at), lead.unit.uid, lead.channel.id);
            }
            if (!r)
                return null;
            const a = anglesOf(r, lead.frames);
            return { t: r.t, angles: a?.angles ?? null, values: r.values ?? null, status: r.status };
        },
        /** Stop every running policy (the host closing). */
        async closeAll() {
            await Promise.all([...policies.values()].map(p => halt(p, 'the host stopped', 'hold')));
        },
    };
}
