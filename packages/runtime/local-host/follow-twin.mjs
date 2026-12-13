/**
 * A digital twin this host holds (docs/follow.md § scene): a follow policy with `reality: "simulation"` whose follower
 * is the unit's servo bus in a simulated run this host holds (the simulator; in a scene (a design's, or the world's model's), its
 * scene's robot: adapters/scene-servo.js). The leader is read from its stream file, the newest `state` record with
 * angles of `runs/<run>/streams/<uid>.<channel>@*\/records.jsonl`, whoever writes it. Each goal goes through control's
 * own send path as `agent:policy-<id>` (a simulated run needs no grant), recorded there before it is sent.
 *
 * The leader is read with the host's one stream reader (follow.mjs newestStateInRun), the one sim control reads with.
 */
import { followRun, channelJoints, newestAngles } from '../adapters/follow-run.js';
import { newestStateInRun } from './follow.mjs';
import { jointAngles } from '../../domain/world/calibration.js';

/**
 * The newest state with angles of `<uid>.<channel>` in a run folder, over every strand of the stream → { t, angles } |
 * null. `frames`: the channel's jointAngles, for a state with no calibration (its values are the reading). Read with the
 * host's one stream reader (follow.mjs newestStateInRun).
 */
export const leaderStateInRun = (runDir, uid, channel, frames = null) => newestStateInRun(runDir, uid, channel, r => newestAngles([r], frames));
/**
 * Start a twin follow on this host. `control`: control.mjs's API; `world`: the world's address; `spec`: the validated
 * follow policy (reality simulation); `channel`: the follower's declared channel (its joints and kinematics);
 * `calibration`: the follower unit's applied calibration, or null; `leaderDir`: the leader run's folder on this
 * computer. The follower's channel is opened in the world's simulated run by the policy's principal. → the run
 * (follow-run.js), whose stop also closes the channel.
 */
export async function hostTwinFollow({ control, world, spec, channel, calibration = null, leaderDir, now = Date.now, timers, onChange }) {
    if (spec.reality !== 'simulation')
        throw Error(`policy ${spec.id}: the host's twin runs only a simulated follower (reality: simulation)`);
    const by = `agent:policy-${spec.id}`;
    const opened = await control.open(by, { world, unit: spec.robot, channel: channel.id, reality: 'simulation' }), session = opened.session;
    // A digital twin's leader is the same unit in its other run: its channel reads as the follower's, with zeros of 0
    // for a state that records no angles of its own.
    const frames = jointAngles(channel, calibration), leaderFrames = jointAngles(channel);
    let after = 0, latest = null;
    const follower = async () => {
        const r = await control.read(by, { session, after, limit: 1000 });
        after = r.records.at(-1)?.seq ?? after;
        const s = newestAngles(r.records, frames);
        if (s)
            latest = s;
        return latest;
    };
    const run = followRun({
        spec, joints: channelJoints(channel, calibration), now, onChange, ...(timers ? { timers } : {}),
        leader: async () => {
            const s = await leaderStateInRun(leaderDir, spec.leader.unit, spec.leader.channel ?? channel.id, leaderFrames);
            return s && now() - s.t <= (spec.leaderTimeoutMs ?? 500) ? s : null;
        },
        follower,
        goal: angles => control.send(by, { session, record: { verb: 'goal', angles, await: false } }),
    });
    const stop = run.stop;
    // The twin's channel stays open after its digital twin stops: in sim control it is the leader, moved by a person or
    // an agent (follow.mjs jogTwin), so its run and its newest state must outlive the policy that synced it.
    run.stop = async why => {
        await stop(why);
        return run;
    };
    run.close = () => control.close(by, { session }).catch(() => { });
    run.session = session;
    run.opened = opened;
    return run;
}
