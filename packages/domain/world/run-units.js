/**
 * A unit's motion in one run, read one way whatever recorded it (docs/worlds-and-runs.md § the design's units): its
 * channels' records, folded and posed by pose.js `unitPose`, the rule a world's view poses its units by. A driver's joint
 * states (ur-rtde, franka-fci, servo-bus: `kind: 'state'` records with `values` by joint) are such records already. A
 * simulation's frames (`robot.<uid>.<joint>.q`, the engine's radians) become them by the robot's own map: a chain's
 * servo map (sim-robots.js robotStates), or a link tree's joint position. The 3D app's units (3d-design
 * ui/unitLayer.ts) and the host's replay read it.
 */
import { mayAppend } from './refs.js';
import { unitPose, jointValueAt } from './pose.js';
import { robotStates, channelTreeJoints } from './sim-robots.js';

const EPOCH = new Date(0).toISOString();
const byTime = (a, b) => Date.parse(a.t) - Date.parse(b.t);

/**
 * Each unit's records in one run, by uid and channel: the records of its unit streams (`streams/<uid>.<channel>@…`)
 * whose `src` the run's reality admits (refs.js mayAppend). Simulated and physical records never mix, so a record of the
 * other reality is not read, and `refused` names its stream.
 * `streams`: the run's streams as read ({ id, unit, channel, records }).
 * → { units: { [uid]: { [channel]: records, oldest first } }, refused: [sentence] }
 */
export function unitTracks(run, streams) {
    const units = {}, refused = [];
    for (const s of streams ?? []) {
        if (!s?.unit || !s.channel || !Array.isArray(s.records))
            continue;
        const kept = [], other = new Set();
        for (const r of s.records)
            if (mayAppend(run, r.src))
                kept.push(r);
            else
                other.add(String(r.src));
        if (other.size)
            refused.push(`${s.id}: its ${[...other].join(', ')} records are not read, since the run's reality is ${run?.reality ?? 'not stated'}`);
        if (kept.length)
            (units[s.unit] ??= {})[s.channel] = [...(units[s.unit][s.channel] ?? []), ...kept].sort(byTime);
    }
    return { units, refused };
}

/** The times (ms) at which any unit's state is recorded in `units` (unitTracks'), each once, oldest first. */
export function stateTimes(units) {
    const at = new Set();
    for (const byChannel of Object.values(units ?? {}))
        for (const records of Object.values(byChannel))
            for (const r of records)
                if (r.kind === 'state' && Number.isFinite(Date.parse(r.t)))
                    at.add(Date.parse(r.t));
    return [...at].sort((a, b) => a - b);
}

/**
 * A scene robot's channel values in one frame of its simulation (`fields`, and `row` with t in s first): what each of
 * its channels would read then. A chain robot (a channel with kinematics and dynamics) maps its angles by that channel's
 * servo map (robotStates). A link tree's angle is its link joint's position in radians (metres for a slide), as the
 * engine places it (sim-robots.js treeModel), so the value is that position in the link joint's own units.
 * → { [channel]: { [joint]: value } }, without a channel the frame records none of. Throws when the definition's
 * chain does not read (robotModel's refusal).
 */
export function simulatedValues(definition, uid, fields, row) {
    const out = {}, channels = definition?.channels ?? [];
    const chain = channels.find(c => c?.kinematics && c?.dynamics);
    if (chain) {
        const values = robotStates({ fields, frames: [row], started: EPOCH, robot: uid, definition, channel: chain })?.[0]?.values;
        if (values && Object.keys(values).length)
            out[chain.id] = values;
        return out;
    }
    for (const c of channels) {
        const tree = channelTreeJoints(definition, c.id) ?? (definition?.links ?? []).filter(l => l.joint?.channel === c.id).map(l => ({ name: l.joint.name, link: l.joint, joint: c.joints?.find(j => j.name === l.joint.name) ?? {} }));
        const values = {};
        for (const { name, link, joint } of tree) {
            const i = fields.indexOf(`robot.${uid}.${name}.q`);
            if (i < 0 || link.rate || !Number.isFinite(row[i]))
                continue;
            values[joint.name ?? link.name] = jointValueAt(link, row[i] / (link.type === 'prismatic' ? 0.001 : Math.PI / 180), joint);
        }
        if (Object.keys(values).length)
            out[c.id] = values;
    }
    return out;
}

/**
 * A unit's pose in a run at t (ms): pose.js unitPose over its records there. `tracks`: its records by channel
 * (unitTracks); `sim`: the run's simulation frame at t ({ fields, row }), read only in a simulated run, whose values
 * stand for a channel that has no records of its own. `run`: { reality }. → unitPose's result (`nodes`: the link
 * tree's motion in the model's frame; `unknown`: the channels whose state is not known at t).
 */
export function unitPoseInRun({ unit, definition, channels = definition?.channels ?? [], run, tracks = null, sim = null, t }) {
    const records = { ...(tracks ?? {}) };
    if (sim && run?.reality === 'simulation') {
        const at = new Date(t).toISOString();
        for (const [c, values] of Object.entries(simulatedValues(definition, unit.uid, sim.fields, sim.row)))
            if (!records[c]?.length)
                records[c] = [{ t: at, src: 'sim', kind: 'state', status: 'simulated', values }];
    }
    return unitPose(unit, channels, c => records[c] ?? null, t, { links: definition?.links ?? null });
}
