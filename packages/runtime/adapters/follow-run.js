/**
 * A follow policy run against its two ends (docs/follow.md): the leader's newest state and a follower that takes goals
 * by angle. The page runs the digital twin with it (the twin run's simulated servo bus is the follower, the leader is
 * read from GET /devices/latest-state), and the host runs it for a twin it holds (the leader read from the stream file).
 * The stepper is domain/world/follow.js createFollower; this file only paces it, gives its goals, says its state and
 * whether the follower is in step with the leader (`synced`), and stops it. Nothing is retried: a goal the follower
 * refuses, or a lost follower, stops the run, and starting again is a new act.
 *
 *   const run = followRun({ spec, joints, leader, follower, goal, note })
 *   run.start(); await run.whenSynced(); await run.stop('switching to sim control')
 */
import { createFollower, followPrincipal, FOLLOW_DEFAULTS, jointRangesRad } from '../../domain/world/follow.js';

/** A record's time as ms: records write ISO strings; a route may answer ms. */
export const timeMs = t => typeof t === 'number' ? t : Date.parse(t ?? '');
/**
 * The follower's joints as createFollower takes them: [{ name, min, max }] (rad), follow.js jointRangesRad of the
 * channel through the unit's calibration (`def`: its definition, for a link-tree robot). A gripper is not followed.
 */
export const channelJoints = (channel, calibration = null, def = null) => jointRangesRad(channel, def, calibration);
/**
 * The newest `state` record's angles in `records` (oldest first) → { t (ms), angles } | null. A state records `angles`
 * when its unit has a calibration; without one its values are the reading with zeros of 0, so `frames` (calibration.js
 * jointAngles of the channel) turns them into angles.
 */
export function newestAngles(records, frames = null) {
    for (let i = (records?.length ?? 0) - 1; i >= 0; i--) {
        const r = records[i];
        if (r?.kind !== 'state')
            continue;
        if (r.angles && typeof r.angles === 'object')
            return { t: timeMs(r.t), angles: r.angles };
        const angles = frames && r.values ? frames.angles(r.values) : null;
        if (angles && Object.keys(angles).length)
            return { t: timeMs(r.t), angles };
    }
    return null;
}
/**
 * The leader as the page reads it: GET /devices/latest-state (docs/follow.md § host routes). → async () → { t, angles } |
 * null: a failed answer, no state, or one older than `timeoutMs` is null, so the follower holds.
 */
export function latestStateFeed({ fetch: get = globalThis.fetch, headers = {}, world, run, unit, channel, timeoutMs = FOLLOW_DEFAULTS.leaderTimeoutMs, now = Date.now }) {
    const url = `/devices/latest-state?${new URLSearchParams({ world, run, unit, ...(channel ? { channel } : {}) })}`;
    return async () => {
        try {
            const res = await get(url, { headers });
            if (!res.ok)
                return null;
            const s = await res.json();
            const t = timeMs(s?.t);
            if (!s?.angles || !Number.isFinite(t) || now() - t > timeoutMs)
                return null;
            return { t, angles: s.angles };
        }
        catch {
            return null;
        }
    };
}
/**
 * `spec`: the follow policy (docs/follow.md § the declaration); `joints`: channelJoints of the follower's channel;
 * `leader()` and `follower()` (sync or async) → { t (ms), angles } | null; `goal(angles, by)` gives one goal through the
 * follower's own command path (recorded there with `by` before it is sent); `note(text, by)` records a start, a stop, a
 * hold or a divergence in the follower's stream; `onChange(run)` after each change of state or of `synced`.
 * `now()` is the clock the leader's age is judged by (ms).
 */
export function followRun({ spec, joints, leader, follower, goal, note = async () => { }, onChange = () => { }, now = Date.now, timers = { set: setTimeout, clear: clearTimeout } }) {
    const s = { ...FOLLOW_DEFAULTS, ...spec }, by = followPrincipal(spec), stepper = createFollower(s, { joints });
    const map = s.map ?? Object.fromEntries(joints.map(j => [j.name, j.name]));
    let state = 'waiting', synced = false, timer = null, reason = null, ticking = null, started = false;
    const waiters = new Set();
    const changed = () => { try {
        onChange(api);
    }
    catch { /* a view's own failure */ } };
    const say = text => Promise.resolve(note(text, by)).catch(() => { });
    /** Every mapped follower joint within `divergence` of its leader joint. */
    const inStep = (L, F) => !!L && !!F && Object.entries(map).every(([f, l]) => !joints.some(j => j.name === f) || (Number.isFinite(F.angles?.[f]) && Number.isFinite(L.angles?.[l]) && Math.abs(F.angles[f] - L.angles[l]) <= s.divergence));
    async function tick() {
        if (state === 'stopped')
            return;
        const [L, F] = await Promise.all([leader(), follower()]);
        if (state === 'stopped')
            return;
        const r = stepper.step({ t: now(), leader: L, follower: F });
        const was = state, wasSynced = synced;
        synced = r.state !== 'stopped' && inStep(L && now() - L.t <= s.leaderTimeoutMs ? L : null, F);
        if (r.stop) {
            await say(`divergence: ${r.stop.reason}; ${r.stop.action === 'torque-off' ? 'torque off' : 'the follower holds its last goal'}`);
            return stop(r.stop.reason, { action: r.stop.action });
        }
        state = r.state;
        if (r.goals && Object.keys(r.goals).length) {
            try {
                await goal(r.goals, by);
            }
            catch (e) {
                await say(`the follower refused a goal: ${e.message}`);
                return stop(`the follower refused a goal: ${e.message}`);
            }
        }
        if (state !== was && state === 'holding')
            await say(`holding: no leader state newer than ${s.leaderTimeoutMs} ms`);
        else if (state !== was && state === 'following' && was === 'holding')
            await say('following again');
        if (synced)
            for (const w of waiters)
                w.resolve();
        if (synced)
            waiters.clear();
        if (state !== was || synced !== wasSynced)
            changed();
    }
    function loop() {
        timer = null;
        if (state === 'stopped')
            return;
        ticking = tick().catch(e => stop(e.message)).finally(() => {
            ticking = null;
            if (state !== 'stopped')
                timer = timers.set(loop, Math.round(1000 / s.hz));
        });
    }
    async function stop(why = 'stopped', { action = s.onStop } = {}) {
        if (state === 'stopped')
            return api;
        state = 'stopped';
        synced = false;
        reason = why;
        if (timer)
            timers.clear(timer);
        timer = null;
        await say(`stop: ${why}${action === 'torque-off' ? ' (torque off)' : ''}`);
        for (const w of waiters)
            w.reject(Object.assign(Error(why), { stopped: true }));
        waiters.clear();
        changed();
        return api;
    }
    const api = {
        id: s.id, by, spec: s,
        get state() { return state; },
        /** The follower within `divergence` of the leader on every mapped joint, at the last step. */
        get synced() { return synced; },
        get reason() { return reason; },
        async start() {
            if (started)
                return api;
            started = true;
            await say(`start: follow ${s.leader?.unit}${s.leader?.channel ? `.${s.leader.channel}` : ''} in its ${s.leader?.run} run at ${s.hz} Hz, max ${s.maxSpeed} rad/s`);
            loop();
            return api;
        },
        /** One step now (tests and a caller that paces it itself). */
        tick,
        /** Resolves once the follower is in step with the leader; rejects if the run stops first. */
        whenSynced() {
            if (synced)
                return Promise.resolve(api);
            if (state === 'stopped')
                return Promise.reject(Object.assign(Error(reason ?? 'stopped'), { stopped: true }));
            return new Promise((resolve, reject) => waiters.add({ resolve: () => resolve(api), reject }));
        },
        /** Stops after the step in flight, if any: nothing is given after it. */
        async stop(why) {
            const pending = ticking;
            const out = stop(why);
            await pending?.catch(() => { });
            return out;
        }
    };
    return api;
}
