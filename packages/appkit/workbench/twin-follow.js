/**
 * The digital twin in this page (docs/follow.md § scene): a world's follow policy with `reality: "simulation"` run in
 * the world's twin, a simulated run of the world. The follower is the policy's `robot` (a unit uid): its servo bus in
 * the twin run, in the simulator (devices.js twinFollower; with a scene, the scene's robot that is that unit). The
 * leader is read from the local host, GET /devices/latest-state, at the policy's rate; a failed or stale answer holds
 * the follower. Each goal is recorded in the twin run with `agent:policy-<id>` before the simulator gets it.
 *
 *   const run = await startTwinFollow({ world, policy: 'digital-twin', token })
 *   await run.whenSynced()   // the twin is within `divergence` of the leader on every mapped joint
 *   await stopTwinFollow(world.address, 'digital-twin', 'switching to sim control')
 *
 * Only one policy drives a follower at a time: starting one stops another on the same unit, recorded.
 */
import { followRun, channelJoints, latestStateFeed } from '../../runtime/adapters/follow-run.js';
import { l10n } from './i18n.js';

/** world (its id, the page's key of it) → Map(policy id → run) */
const running = new Map();
const listeners = new Set();
const changed = world => { for (const fn of listeners)
    try {
        fn(world);
    }
    catch { /* a view's own failure */ } };
/** fn(world id) on each start, stop and change of state or sync; → unsubscribe. */
export function onTwinFollow(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** The follow runs of a world in this page: [run] (follow-run.js: id, spec, state, synced, reason, whenSynced, stop). */
export const twinFollows = world => [...(running.get(world) ?? new Map()).values()];
/** The world's declared simulated follow policy `id`, or an Error naming why there is none. */
export function twinPolicy(world, id) {
    const spec = (world.policies ?? []).find(p => p.id === id);
    if (!spec)
        throw Error(l10n('workbench.ui.twin-follow-no-policy', '{world} declares no policy {id}', { world: world.name, id }));
    if (spec.kind !== 'follow' || spec.reality !== 'simulation')
        throw Error(l10n('workbench.ui.twin-follow-not-twin', 'Policy {id} is not a digital twin (a follow policy with reality: simulation)', { id }));
    return spec;
}
/**
 * Start the world's digital-twin policy `policy` here. `token`: the page token for the local host (the leader's feed);
 * `follower`: the follower's end (devices.js twinFollower, given in tests); `fetch`: the host's fetch.
 */
export async function startTwinFollow({ world, policy, token, follower = null, fetch: get = globalThis.fetch, now = Date.now, timers }) {
    const spec = twinPolicy(world, policy), at = world.id ?? world.address, address = world.address ?? world.id;
    const mine = running.get(at) ?? new Map();
    running.set(at, mine);
    if (mine.get(spec.id)?.state !== undefined && mine.get(spec.id).state !== 'stopped')
        return mine.get(spec.id);
    for (const other of [...mine.values()].filter(r => r.spec.robot === spec.robot && r.state !== 'stopped'))
        await other.stop(l10n('workbench.ui.twin-follow-replaced', 'Policy {id} now drives {unit}', { id: spec.id, unit: spec.robot }));
    // devices.js is the page's; a test gives its own follower end.
    const end = follower ?? await (await import('./devices.js')).twinFollower(at, spec.robot, spec.channel);
    const leaderAt = String(spec.leader.unit).includes('#') ? spec.leader.unit.split('#') : [address, spec.leader.unit];
    const run = followRun({
        spec, joints: channelJoints(end.channel, end.calibration), now, ...(timers ? { timers } : {}),
        leader: latestStateFeed({ fetch: get, headers: token ? { 'x-commandagi-window': token } : {}, world: leaderAt[0], run: spec.leader.run, unit: leaderAt[1], ...(spec.leader.channel ? { channel: spec.leader.channel } : {}), timeoutMs: spec.leaderTimeoutMs, now }),
        follower: () => end.latest(),
        goal: (angles, by) => end.goal(angles, by),
        note: (text, by) => end.note(text, by),
        onChange: () => changed(at)
    });
    mine.set(spec.id, run);
    await run.start();
    changed(at);
    return run;
}
/** Stop a running twin follow (recorded); the twin's robot keeps its last goal. */
export async function stopTwinFollow(world, policy, why = l10n('workbench.ui.twin-follow-stopped-by-person', 'Stopped by a person')) {
    const run = running.get(world)?.get(policy);
    if (run && run.state !== 'stopped')
        await run.stop(why);
    return run ?? null;
}
/** What the world view says of a run: "digital twin · following arm · following" (its state, and why it stopped). */
export function twinFollowLabel(run) {
    const leader = run.spec.leader?.unit ?? '';
    const state = { waiting: l10n('workbench.ui.twin-follow-waiting', 'Waiting for the leader'), following: l10n('workbench.ui.twin-follow-following', 'Following'), holding: l10n('workbench.ui.twin-follow-holding', 'Holding: the leader is quiet'), stopped: l10n('workbench.ui.twin-follow-stopped', 'Stopped') }[run.state] ?? run.state;
    return l10n('workbench.ui.twin-follow-label', 'Digital twin · following {leader} · {state}{synced}{reason}', { leader, state, synced: run.synced ? l10n('workbench.ui.twin-follow-in-step', ' · in step') : '', reason: run.state === 'stopped' && run.reason ? ` · ${run.reason}` : '' });
}
