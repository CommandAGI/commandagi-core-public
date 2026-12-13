/**
 * A unit's calibration (docs/formats.md § a unit's calibration): what one physical unit measures off its definition,
 * in its own `<name>.calibration.tsx`, which the unit names (`<unit calibration="arm.calibration.tsx">`). Each joint's
 * zero (rad: what its encoder reads when the joint is at the chain's zero) and its servo's gains as this unit has them;
 * each re-zero is an event of the unit, oldest first, with who made it and why. A joint's zero is its newest re-zero's,
 * else its `<joint>`'s, else 0. Re-zeros are appended, never changed: the code's write-back refuses a change of one
 * (document/code/declared.ts `signedRefusal`).
 *
 * A guided calibration (docs/devices.md § calibration) measures each joint end to end with torque off: its travel
 * (`min`, `max`: the bus's raw values) and whether it counts the other way than its definition says (`reversed`), and
 * writes them with its zero, and who measured it and when (`by`, `at` on `<calibration>`). A unit's joint ranges are its
 * calibration's measured travel where it names one, else its definition's; a reversed joint's angle runs the other way
 * (pose.js `calibratedLink`). A joint found on another servo than its definition says (`id`: the servo id on this
 * unit's bus) is read and driven on that servo (calibratedJoints).
 *
 * A camera unit's calibration holds a `<camera>` per video channel it measured (docs/formats.md § a camera): the lens's
 * intrinsics, the camera's pose in the world (extrinsics), the arm it was measured against, the marker's pose in that
 * arm's tool frame, and the residual that says how far to trust them, with the run that measured it and that run's
 * reality. A camera is measured again by a new run, which replaces its `<camera>`; scene-render.js `cameraAt` draws the
 * camera from it.
 *
 * Pure: no files, no network. A check is the studies' record (./studies.js `checkRecord`).
 */
import { jointAngle, jointValue, calibratedLink } from './pose.js';
import { PER_TURN, jointCoord, rawOf, inTravel } from './protocols/servo.js';
import { DISTORTION } from './hand-eye.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const PRINCIPAL = /^(person|agent):.+/;

/**
 * What is wrong with a calibration for the machine `model` (./sim-robots.js `robotModel`): a joint the machine does
 * not have, a gain that is not a servo's, a re-zero out of order or without its principal. → [message].
 */
export function calibrationProblems(doc, model = null) {
    const out = [];
    const names = model ? model.joints.map(j => j.name) : null;
    const known = (name, where) => {
        if (names && !names.includes(name))
            out.push(`${where}: ${model.name} has no joint ${name} (its joints: ${names.join(', ')})`);
    };
    if (typeof doc?.device !== 'string' || !doc.device)
        out.push('<calibration> names the definition it calibrates (device)');
    if (doc?.by !== undefined && (typeof doc.by !== 'string' || !PRINCIPAL.test(doc.by)))
        out.push('<calibration>: by is person:<id> or agent:<id>');
    if (doc?.at !== undefined && !Number.isInteger(doc.at))
        out.push('<calibration>: at is epoch milliseconds');
    const seen = new Set(), ids = new Map();
    for (const j of doc?.joints ?? []) {
        const where = `<joint name="${j.name}">`;
        if (seen.has(j.name))
            out.push(`${where}: a joint is calibrated once`);
        seen.add(j.name);
        known(j.name, where);
        if (j.zero !== undefined && !finite(j.zero))
            out.push(`${where}: zero is radians`);
        if (j.kp !== undefined && !(finite(j.kp) && j.kp > 0))
            out.push(`${where}: kp is a positive number`);
        if (j.kv !== undefined && !(finite(j.kv) && j.kv >= 0))
            out.push(`${where}: kv is at least 0`);
        if ((j.min === undefined) !== (j.max === undefined))
            out.push(`${where}: a measured travel gives both min and max`);
        else if (j.min !== undefined && !(finite(j.min) && finite(j.max) && (j.wraps === true ? j.min > j.max : j.min < j.max)))
            out.push(j.wraps === true ? `${where}: a travel that wraps goes from min up through the seam to max, so min > max` : `${where}: min and max are the bus's values, min < max`);
        if (j.wraps !== undefined && j.wraps !== true)
            out.push(`${where}: wraps is true (the travel crosses the seam) or absent`);
        if (j.offset !== undefined && !(Number.isInteger(j.offset) && Math.abs(j.offset) <= 2047))
            out.push(`${where}: offset is the position offset written to the servo, an integer -2047..2047`);
        if (j.reversed !== undefined && typeof j.reversed !== 'boolean')
            out.push(`${where}: reversed is true or false`);
        if (j.disabled !== undefined && j.disabled !== true)
            out.push(`${where}: disabled is true (the servo is never read, armed or commanded) or absent`);
        if (j.at !== undefined && !(j.disabled === true && Number.isInteger(j.at) && j.at >= 0 && j.at <= 4095))
            out.push(`${where}: at is the reading a disabled joint is pinned to, an integer 0..4095, and only with disabled`);
        if (j.id !== undefined && !(Number.isInteger(j.id) && j.id >= 0 && j.id <= 252))
            out.push(`${where}: id is the servo's id on this unit's bus, an integer 0..252`);
        else if (j.id !== undefined && ids.has(j.id))
            out.push(`${where}: servo ${j.id} is also ${ids.get(j.id)}: one servo is one joint`);
        else if (j.id !== undefined)
            ids.set(j.id, j.name);
    }
    const channels = new Set();
    for (const c of doc?.cameras ?? []) {
        const where = `<camera channel="${c.channel}">`;
        if (channels.has(c.channel))
            out.push(`${where}: a camera channel is calibrated once`);
        channels.add(c.channel);
        out.push(...cameraProblems(c).map(p => `${where}: ${p}`));
    }
    let last = -Infinity;
    for (const [i, r] of (doc?.rezeros ?? []).entries()) {
        const where = `re-zero ${i + 1} (${r.joint})`;
        known(r.joint, where);
        if (!finite(r.zero))
            out.push(`${where}: zero is radians`);
        if (!Number.isInteger(r.at))
            out.push(`${where}: at is epoch milliseconds`);
        else if (r.at < last)
            out.push(`${where}: the re-zeros are oldest first`);
        else
            last = r.at;
        if (typeof r.by !== 'string' || !PRINCIPAL.test(r.by))
            out.push(`${where}: by is person:<id> or agent:<id>`);
    }
    out.push(...gcodeCalibrationProblems(doc));
    return out;
}

/**
 * Each joint's calibration as it stands now: { <joint>: { zero, zeroFrom: 'rezero' | 'joint' | 'none', kp?, kv?,
 * run?, min?, max?, reversed?, rezeroed?: { at, by, reason? } } } for every joint the calibration names.
 */
export function effectiveCalibration(doc) {
    const out = {};
    for (const j of doc?.joints ?? [])
        out[j.name] = { zero: finite(j.zero) ? j.zero : 0, zeroFrom: finite(j.zero) ? 'joint' : 'none', ...(finite(j.kp) ? { kp: j.kp } : {}), ...(finite(j.kv) ? { kv: j.kv } : {}), ...(j.run ? { run: j.run } : {}), ...(finite(j.min) && finite(j.max) ? { min: j.min, max: j.max, ...(j.wraps === true ? { wraps: true } : {}) } : {}), ...(j.reversed === true ? { reversed: true } : {}), ...(Number.isInteger(j.id) ? { id: j.id } : {}), ...(j.disabled === true ? { disabled: true, ...(Number.isInteger(j.at) ? { at: j.at } : {}) } : {}) };
    // A guided calibration measured its joints at `at`: a re-zero made before it is history for those joints.
    const measuredAt = Number.isInteger(doc?.at) ? doc.at : null;
    for (const r of doc?.rezeros ?? [])
        if (!(measuredAt !== null && out[r.joint]?.min !== undefined && r.at <= measuredAt))
            out[r.joint] = { ...(out[r.joint] ?? {}), zero: r.zero, zeroFrom: 'rezero', rezeroed: { at: r.at, by: r.by, ...(r.reason ? { reason: r.reason } : {}) } };
    return out;
}

/**
 * The calibration with joint `name` disabled (pinned at `at`, a raw reading, or at its definition's home with none) or
 * enabled again (`disabled` false). A disabled joint's servo is never read, armed or commanded (docs/devices.md § a
 * disabled joint). → the new document; the joint's other fields stay.
 */
export function withJointDisabled(doc, name, { disabled = true, at = null } = {}) {
    if (typeof name !== 'string' || !name)
        throw Error('name the joint to disable or enable');
    if (disabled && at !== null && !(Number.isInteger(at) && at >= 0 && at <= 4095))
        throw Error(`${name}: the reading a disabled joint is pinned to is an integer 0..4095, not ${JSON.stringify(at)}`);
    const joints = (doc?.joints ?? []).map(j => {
        if (j.name !== name)
            return j;
        const { disabled: _d, at: _a, ...rest } = j;
        return disabled ? { ...rest, disabled: true, ...(at !== null ? { at } : {}) } : rest;
    });
    if (disabled && !joints.some(j => j.name === name))
        joints.push({ name, disabled: true, ...(at !== null ? { at } : {}) });
    return { ...doc, joints };
}

/** The fewest raw steps between a joint's two measured ends: closer, the joint did not move between the two reads. */
export const MIN_TRAVEL = 8;
/** The median of the finite numbers of `xs`, or null with none: a stable read of a joint from a few fresh ones. */
export function median(xs) {
    const v = (xs ?? []).filter(finite).sort((a, b) => a - b);
    return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
}
/**
 * One joint of a servo-bus channel measured end to end (a guided calibration, docs/devices.md § calibration): `first`
 * is the bus's value with the joint at the end its definition's `semantics.min` names (the low end of its declared
 * range), `second` at the `semantics.max` end. → { name, min, max, reversed, zero? }: the travel (raw, min < max), whether
 * the joint counts the other way than its definition (first above second), and, for a joint of the kinematics chain,
 * the zero (rad, to 0.1 mrad) that puts the middle of the measured travel at the middle of the definition's range.
 * Refuses ends closer than `minTravel` steps, and a joint the channel does not have.
 */
export function measuredJoint(channel, name, { first, second, crossed = false }, { minTravel = MIN_TRAVEL, perTurn = PER_TURN } = {}) {
    const joint = (channel?.joints ?? []).find(j => j.name === name);
    if (!joint)
        throw Error(`the channel has no joint ${name}`);
    if (!finite(first) || !finite(second))
        throw Error(`${name}: both ends are read before a joint is measured`);
    // A joint whose reads crossed the seam (crossedSeam) travels the short way through it: from the higher end up
    // through per_turn − 1 → 0 to the lower one. It counts up (not reversed) when the first end is the higher one.
    const wraps = crossed === true && first !== second;
    const min = wraps ? Math.max(first, second) : Math.min(first, second), max = wraps ? Math.min(first, second) : Math.max(first, second);
    const reversed = wraps ? first < second : first > second, length = wraps ? max + perTurn - min : max - min;
    if (length < minTravel)
        throw Error(`${name}: its two ends (${first} and ${second}) are closer than ${minTravel} steps: the joint did not move between them`);
    const out = { name, min, max, ...(wraps ? { wraps: true } : {}), reversed };
    const k = channel.kinematics ?? {}, link = (k.links ?? []).find(l => l.joint === name);
    if (link && finite(joint.min) && finite(joint.max)) {
        const opts = { angle: k.angle ?? {}, joint };
        // The chain's angle at the middle of the measured travel, counted the way the unit counts, less the angle the
        // definition gives the middle of its own range: what the encoder reads at the chain's zero.
        const zero = jointAngle(calibratedLink(link, reversed), (min + max + (wraps ? perTurn : 0)) / 2, opts) - jointAngle(link, (joint.min + joint.max) / 2, opts);
        out.zero = Math.round(zero * 1e4) / 1e4;
    }
    return out;
}
/**
 * Whether a joint's reads (oldest first, raw) crossed the seam where the count turns over (4095 → 0) between its two
 * ends: two reads in a row more than half a turn apart are one crossing (4080 → 15 up, 15 → 4080 down). Crossings that
 * undo each other cancel, so a joint moved across and back did not cross. → true when the net count is not 0.
 */
export function crossedSeam(reads, perTurn = PER_TURN) {
    let net = 0, last = null;
    for (const v of reads ?? []) {
        if (!finite(v))
            continue;
        if (last !== null && Math.abs(v - last) > perTurn / 2)
            net += v < last ? 1 : -1;
        last = v;
    }
    return net !== 0;
}
/**
 * How far to move the seam (per_turn − 1 → 0) out of a wrapping travel (measuredJoint's, `wraps`): a servo with a
 * position offset reports (actual − offset) mod per_turn, so adding `by` (the middle of the travel less the half turn)
 * to its offset puts the middle at the half turn. → { by, ends(delta) }: `ends` gives the two ends (first, second) and
 * the travel (min < max, not wrapping) as the servo reads them once its offset grew by `delta` (what it took: a
 * register clamps, so the driver says what it wrote).
 */
export function seamOffset(m, { first, second, perTurn = PER_TURN } = {}) {
    if (!m?.wraps)
        throw Error(`${m?.name}: its travel does not cross the seam`);
    const half = perTurn / 2, mod = v => ((v % perTurn) + perTurn) % perTurn;
    const mid = mod(Math.round((m.min + m.max + perTurn) / 2));
    const f = first ?? (m.reversed ? m.max : m.min), s = second ?? (m.reversed ? m.min : m.max);
    return {
        by: mid - half,
        ends(delta) {
            const out = { first: mod(f - delta), second: mod(s - delta) };
            return { ...out, min: Math.min(out.first, out.second), max: Math.max(out.first, out.second) };
        }
    };
}
/**
 * A calibration with the joints of a guided calibration (`measured`: measuredJoint's) in place of what it said of them:
 * each joint's zero, travel and direction; its gains and their run stay. Re-zeros stay (they are events), and the ones
 * before `at` no longer set a measured joint's zero (effectiveCalibration). `doc`: the calibration as it is, or null for
 * a new one of `device`. `by`, `at`: who measured and when. → the new document.
 */
export function guidedCalibration(doc, measured, { device, by, at }) {
    if (typeof by !== 'string' || !PRINCIPAL.test(by))
        throw Error(`a calibration names who measured it (person:<id> or agent:<id>), not ${JSON.stringify(by)}`);
    if (!Number.isInteger(at))
        throw Error(`a calibration's time is epoch milliseconds, not ${JSON.stringify(at)}`);
    const base = doc ?? { device, joints: [], rezeros: [] }, byName = new Map(measured.map(m => [m.name, m]));
    const joint = (was, m) => ({ name: m.name, ...(Number.isInteger(m.id) ? { id: m.id } : {}), ...(finite(m.zero) ? { zero: m.zero } : {}), ...(was && finite(was.kp) ? { kp: was.kp } : {}), ...(was && finite(was.kv) ? { kv: was.kv } : {}), ...(was?.run ? { run: was.run } : {}), min: m.min, max: m.max, ...(m.wraps ? { wraps: true } : {}), ...(Number.isInteger(m.offset) ? { offset: m.offset } : {}), ...(m.reversed ? { reversed: true } : {}), ...(was?.disabled === true ? { disabled: true, ...(Number.isInteger(was.at) ? { at: was.at } : {}) } : {}) });
    const joints = (base.joints ?? []).map(j => byName.has(j.name) ? joint(j, byName.get(j.name)) : j);
    for (const m of measured)
        if (!joints.some(j => j.name === m.name))
            joints.push(joint(null, m));
    return { ...base, device: base.device || device, by, at, joints, rezeros: base.rezeros ?? [] };
}

/** The chain's angle of a joint whose encoder reads `reading` (rad): the reading less the joint's zero. */
export const chainAngle = (effective, joint, reading) => reading - (effective?.[joint]?.zero ?? 0);

/**
 * A re-zero of one joint, as the event appended to the calibration: → the new document (the old one is not changed).
 * `event`: { joint, zero (rad), at (epoch ms), by (person:<id> | agent:<id>), reason? }. Refuses a joint the machine
 * does not have (when `model` is given), a time before the newest event, and an event with no principal.
 */
export function rezero(doc, event, model = null) {
    const { joint, zero, at, by, reason } = event ?? {};
    if (model && !model.joints.some(j => j.name === joint))
        throw Error(`${model.name} has no joint ${joint} (its joints: ${model.joints.map(j => j.name).join(', ')})`);
    if (typeof joint !== 'string' || !joint)
        throw Error('a re-zero names its joint');
    if (!finite(zero))
        throw Error(`a re-zero's zero is radians, not ${JSON.stringify(zero)}`);
    if (!Number.isInteger(at))
        throw Error(`a re-zero's time is epoch milliseconds, not ${JSON.stringify(at)}`);
    if (typeof by !== 'string' || !PRINCIPAL.test(by))
        throw Error(`a re-zero names who made it (person:<id> or agent:<id>), not ${JSON.stringify(by)}`);
    const newest = (doc?.rezeros ?? []).at(-1)?.at;
    if (newest !== undefined && at < newest)
        throw Error(`a re-zero is appended: ${new Date(at).toISOString()} is before the newest one (${new Date(newest).toISOString()})`);
    return { ...doc, joints: doc?.joints ?? [], rezeros: [...(doc?.rezeros ?? []), { joint, zero, at, by, ...(reason ? { reason } : {}) }] };
}

/**
 * What a driver applies of a unit's calibration (docs/formats.md § a unit's calibration, § applying it): the ref the
 * unit names, each joint's zero (rad) and the gains it names, the travel it measured (the joint's range, in the bus's
 * values), the joints that count the other way than the definition, and the newest re-zero. → { ref, zeros: { <joint>:
 * rad }, gains: { <joint>: { kp?, kv? } }, ranges: { <joint>: { min, max } }, reversed: [<joint>], rezeroed: { joint,
 * at, by } | null, disabled: { <joint>: raw | null } }. A joint the calibration does not name has zero 0, and the
 * definition's gains, range and direction. A disabled joint (`<joint disabled at={raw}>`: a broken servo, a reading that
 * flickers) is pinned to `at`, or with none to its definition's home (null here: the driver knows the home).
 */
export function appliedCalibration(doc, ref) {
    const eff = effectiveCalibration(doc), zeros = {}, gains = {}, ranges = {}, reversed = [], ids = {}, disabled = {};
    for (const [joint, c] of Object.entries(eff)) {
        zeros[joint] = c.zero;
        if (c.kp !== undefined || c.kv !== undefined)
            gains[joint] = { ...(c.kp !== undefined ? { kp: c.kp } : {}), ...(c.kv !== undefined ? { kv: c.kv } : {}) };
        if (c.min !== undefined)
            ranges[joint] = { min: c.min, max: c.max, ...(c.wraps ? { wraps: true } : {}) };
        if (c.reversed)
            reversed.push(joint);
        if (c.id !== undefined)
            ids[joint] = c.id;
        if (c.disabled)
            disabled[joint] = c.at ?? null;
    }
    const last = (doc?.rezeros ?? []).at(-1);
    return { ref, zeros, gains, ranges, reversed, ids, disabled, rezeroed: last ? { joint: last.joint, at: last.at, by: last.by } : null };
}

/**
 * A servo-bus channel's joints with a unit's measured travel (`applied.ranges`) as their ranges: what a driver clamps
 * goals to and arms inside. A joint the calibration measured no travel of keeps its definition's range.
 */
export function calibratedJoints(joints, applied) {
    const r = applied?.ranges ?? {}, ids = applied?.ids ?? {};
    return (joints ?? []).map(j => {
        const out = r[j.name] ? measuredTravel(j, r[j.name]) : j;
        return Number.isInteger(ids[j.name]) && ids[j.name] !== j.id ? { ...out, id: ids[j.name] } : out;
    });
}
/**
 * A joint with a measured travel: its ends, whether it wraps, and a home inside it. A home the measured travel leaves
 * out (a gripper measured 3366..4028 whose definition's home is 2400) becomes the middle of the travel, so the channel
 * stays valid (servo.js validateJoints) and "home" moves the joint to a place it can reach.
 */
function measuredTravel(j, { min, max, wraps }) {
    const out = { ...j, min, max };
    if (wraps)
        out.wraps = true;
    else
        delete out.wraps;
    if (!inTravel(out, j.home))
        out.home = rawOf(out, Math.round((min + max + (wraps ? PER_TURN : 0)) / 2));
    return out;
}
/**
 * The channel as one unit has it: its joints at the calibration's ranges and on the servo ids it found on this unit's
 * bus (calibratedJoints).
 */
export const calibratedChannel = (channel, applied) => (applied?.ranges && Object.keys(applied.ranges).length) || (applied?.ids && Object.keys(applied.ids).length) ? { ...channel, joints: calibratedJoints(channel.joints, applied) } : channel;

/** How far (raw steps) the joint a person moves must go, and how still the others stay, for the bus to say which servo it is. */
export const MOVED = 40, STILL = 15;
/**
 * Which servo a person moved (a guided calibration's identify by motion): `travel` is { <servo id>: steps moved since
 * the prompt } over every servo on the bus. → the id that moved more than `moved` steps while every other moved less
 * than `still` (or a third of it, whichever is more: a hand on one joint wiggles the rest), else null.
 */
export function movedServo(travel, { moved = MOVED, still = STILL } = {}) {
    const by = Object.entries(travel ?? {}).filter(([, v]) => finite(v)).sort((a, b) => b[1] - a[1]);
    if (!by.length || by[0][1] <= moved)
        return null;
    if (by.length > 1 && by[1][1] >= Math.max(still, by[0][1] / 3))
        return null;
    return Number(by[0][0]);
}
/**
 * A joint→servo map (`map`: { <joint>: id }) with `joint` on servo `id`: a joint that had that servo takes the joint's
 * servo in turn (the pair is swapped), so no servo is two joints. → { map, swapped: <joint> | null }.
 */
export function assignServo(map, joint, id) {
    const out = { ...map }, other = Object.keys(out).find(n => n !== joint && out[n] === id) ?? null;
    if (other !== null)
        out[other] = out[joint];
    out[joint] = id;
    return { map: out, swapped: other };
}

/**
 * The calibration as a record carries it (a command or a state with `angles`): the ref and the zeros of the joints it
 * names, so a reading says which zero made its angle. `names`: the joints the record holds.
 */
export const calibrationTag = (applied, names) => {
    const reversed = (applied.reversed ?? []).filter(n => names.includes(n));
    return { ref: applied.ref, zeros: Object.fromEntries(names.map(n => [n, applied.zeros[n] ?? 0])), ...(reversed.length ? { reversed } : {}) };
};

/**
 * A servo-bus channel's joints as the chain's angles, with the unit's zeros (`applied`: appliedCalibration's, or null):
 * the bus's value v of a joint the channel's kinematics chain is at the angle jointAngle(v) − zero, and the angle a is
 * the value jointValue(a + zero) (pose.js: per_turn, home, zero_deg, sign; a joint the calibration says is reversed
 * turns with the other sign, pose.js calibratedLink). A joint outside the chain (a gripper) has
 * no angle here. → { has(name), angleOf(name, value) → rad | null, valueOf(name, rad) → value | null,
 * angles(values) → { <joint>: rad } for each chained joint of `values`, zero(name) }.
 */
export function jointAngles(channel, applied = null) {
    const k = channel?.kinematics ?? {}, flip = applied?.reversed ?? [], links = new Map((k.links ?? []).map(l => [l.joint, calibratedLink(l, flip.includes(l.joint))]));
    const joints = new Map((channel?.joints ?? []).map(j => [j.name, j]));
    const zero = name => applied?.zeros?.[name] ?? 0;
    const opts = name => ({ angle: k.angle ?? {}, joint: joints.get(name) ?? {} });
    // A travel that crosses the seam (applied.ranges[name].wraps): the reading is unwrapped before it becomes an angle, so
    // the angle is continuous across 4095 → 0, and an angle's value is sent as the raw value (mod per_turn).
    const perTurn = Number(k.angle?.per_turn) > 0 ? Number(k.angle.per_turn) : PER_TURN;
    const travel = name => applied?.ranges?.[name]?.wraps ? applied.ranges[name] : null;
    const angleOf = (name, value) => {
        const l = links.get(name), t = travel(name), a = l ? jointAngle(l, t ? jointCoord(t, value, perTurn) : value, opts(name)) : null;
        return a === null ? null : a - zero(name);
    };
    const valueOf = (name, rad) => {
        const l = links.get(name), t = travel(name), v = l && finite(rad) ? jointValue(l, rad + zero(name), opts(name)) : null;
        return v !== null && t ? rawOf(t, v, perTurn) : v;
    };
    return {
        has: name => links.has(name),
        zero,
        angleOf,
        valueOf,
        angles: values => Object.fromEntries(Object.entries(values ?? {}).filter(([n, v]) => links.has(n) && finite(v)).map(([n, v]) => [n, angleOf(n, v)])),
    };
}

/** The machine `model` (./sim-robots.js robotModel) with the gains a unit's calibration names (`applied.gains`). */
export function calibratedModel(model, applied) {
    const g = applied?.gains ?? {};
    if (!Object.keys(g).length)
        return model;
    return { ...model, joints: model.joints.map(j => g[j.name] ? { ...j, ...(finite(g[j.name].kp) ? { kp: g[j.name].kp } : {}), ...(finite(g[j.name].kv) ? { kv: g[j.name].kv } : {}) } : j) };
}

/**
 * A goal given as the chain's angles (`angles`: { <joint>: rad }) as the bus's values, through `frames` (jointAngles).
 * Refuses a joint with no angle in the chain (a gripper, or a channel with no kinematics): it never guesses one.
 */
export function goalOfAngles(frames, angles) {
    if (!angles || typeof angles !== 'object' || Array.isArray(angles) || !Object.keys(angles).length)
        throw Error('a goal by angle needs angles: { <joint>: rad }');
    const out = {};
    for (const [name, rad] of Object.entries(angles)) {
        if (!frames.has(name))
            throw Error(`joint ${name} has no angle in the channel's kinematics chain: give its goal in the bus's values (joints)`);
        if (!finite(rad))
            throw Error(`joint ${name}: an angle is radians, not ${JSON.stringify(rad)}`);
        out[name] = frames.valueOf(name, rad);
    }
    return out;
}

/**
 * The fields a servo-bus record adds for the chain's angles of `values` (the bus's values: a goal as sent, a position
 * read back): `angles` of its chained joints, and with a calibration the `calibration` that made them. {} when no
 * joint of `values` is chained, and for a state without a calibration (its values are the reading; the zero is 0).
 */
export function angleFields(frames, applied, values, { command = false } = {}) {
    const angles = frames.angles(values), names = Object.keys(angles);
    if (!names.length || (!applied && !command))
        return {};
    return { angles, ...(applied ? { calibration: calibrationTag(applied, names) } : {}) };
}

/**
 * The note a driver records when it opens with a unit's calibration: which file, each zero, the newest re-zero, and
 * whether this driver applies the gains (`gains`: true when its servo takes them, else why it does not: a bus whose
 * servos keep their own gain registers in other units, a simulator with no servo to step).
 */
export function calibrationNote(applied, where, { gains }) {
    const zeros = Object.entries(applied.zeros).map(([j, z]) => `${j} ${z} rad`).join(', ') || 'none';
    const named = Object.entries(applied.gains).map(([j, g]) => `${j}${g.kp !== undefined ? ` kp ${g.kp}` : ''}${g.kv !== undefined ? ` kv ${g.kv}` : ''}`).join(', ');
    const said = !named ? '' : gains === true ? `; gains applied: ${named}` : `; its gains (${named}) are not applied: ${gains}`;
    const last = applied.rezeroed ? `; newest re-zero: ${applied.rezeroed.joint} at ${new Date(applied.rezeroed.at).toISOString()} by ${applied.rezeroed.by}` : '';
    return { kind: 'note', text: `${where}: calibration ${applied.ref} applied: zeros ${zeros}${last}${said}`, calibration: { ref: applied.ref, zeros: applied.zeros, gains: gains === true ? applied.gains : {}, ...(applied.rezeroed ? { rezeroed: applied.rezeroed } : {}) } };
}

/**
 * A live change of a unit's calibration (docs/formats.md § a unit's calibration, a live re-zero): the event the run
 * records at the command boundary where an open channel takes the zeros of `next` in place of those of `prev` (both
 * appliedCalibration's). A change of zero moves nothing: it changes only how the next goal by angle is sent and what
 * angle a reading means. A change of a joint's measured range or of its direction alone (a guided calibration again) is
 * taken the same way, and so is a joint found on another servo (`ids`): the next goal and read go to that servo. Gains apply from the next open of the channel. → the record, or null when no zero, range or
 * direction changed.
 */
export function calibrationEvent(prev, next) {
    const was = prev?.zeros ?? {}, now = next?.zeros ?? {};
    const changed = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(j => (was[j] ?? 0) !== (now[j] ?? 0));
    const range = r => r ? `${r.min}..${r.max}` : 'the definition\'s', wasR = prev?.ranges ?? {}, nowR = next?.ranges ?? {};
    const ranged = [...new Set([...Object.keys(wasR), ...Object.keys(nowR)])].filter(j => range(wasR[j]) !== range(nowR[j]));
    const wasF = prev?.reversed ?? [], nowF = next?.reversed ?? [];
    const flipped = [...new Set([...wasF, ...nowF])].filter(j => wasF.includes(j) !== nowF.includes(j));
    const wasI = prev?.ids ?? {}, nowI = next?.ids ?? {};
    const moved = [...new Set([...Object.keys(wasI), ...Object.keys(nowI)])].filter(j => wasI[j] !== nowI[j]);
    const wasD = prev?.disabled ?? {}, nowD = next?.disabled ?? {};
    const pinned = [...new Set([...Object.keys(wasD), ...Object.keys(nowD)])].filter(j => (j in wasD) !== (j in nowD) || wasD[j] !== nowD[j]);
    if (!changed.length && !ranged.length && !flipped.length && !moved.length && !pinned.length)
        return null;
    const gains = JSON.stringify(prev?.gains ?? {}) !== JSON.stringify(next?.gains ?? {}) ? '; its changed gains apply from the next open of the channel' : '';
    const said = [...changed.map(j => `${j} zero ${was[j] ?? 0} → ${now[j] ?? 0} rad`), ...ranged.map(j => `${j} range ${range(wasR[j])} → ${range(nowR[j])}`), ...flipped.map(j => `${j} ${nowF.includes(j) ? 'reversed' : 'not reversed'}`), ...moved.map(j => `${j} on servo ${nowI[j] ?? 'of its definition'}`), ...pinned.map(j => j in nowD ? `${j} disabled (pinned at ${nowD[j] ?? 'its home'})` : `${j} enabled`)];
    return {
        src: 'operator', kind: 'event', event: 'calibration',
        text: `calibration ${next.ref} changed: ${said.join(', ')}; from this command on, a goal by angle and each reading use the new calibration, and goals are held to its ranges. Nothing moved${gains}`,
        calibration: { ref: next.ref, zeros: now, from: Object.fromEntries(changed.map(j => [j, was[j] ?? 0])), ...(ranged.length ? { ranges: nowR } : {}), ...(nowF.length || flipped.length ? { reversed: nowF } : {}), ...(moved.length ? { ids: nowI } : {}), ...(pinned.length ? { disabled: nowD } : {}), ...(next.rezeroed ? { rezeroed: next.rezeroed } : {}) },
    };
}

/** How far (rad) a joint's zero, read at a reference pose, may be from its calibration before a re-zero is proposed. */
export const DRIFT_BOUND = 0.02;
/**
 * A unit read at a declared reference pose: each chained joint whose reading says a zero more than `bound` (rad) from
 * the calibration's (`applied`: appliedCalibration's, or null). `reference`: the pose as the chain's angles
 * ({ <joint>: rad }); absent, the channel's home pose (each joint's declared `home`, at the definition's nominal angle).
 * The zero a reading says is its nominal angle (jointAngle, no zero) less the reference angle. A joint with no reading
 * is in `unread`: its zero is not known. → { drifts: [{ joint, reading, reference, zero, measured, drift }], unread }.
 */
export function zeroDrift(channel, applied, values, { reference = null, bound = DRIFT_BOUND } = {}) {
    // The definition's angle, counted the way the unit counts (a reversed joint's zero is of its flipped angle).
    const nominal = jointAngles(channel, applied ? { zeros: {}, reversed: applied.reversed ?? [] } : null), drifts = [], unread = [];
    for (const j of channel?.joints ?? []) {
        if (!nominal.has(j.name))
            continue;
        const ref = reference ? reference[j.name] : finite(j.home) ? nominal.angleOf(j.name, j.home) : null;
        if (!finite(ref))
            continue;
        const v = values?.[j.name];
        if (!finite(v)) {
            unread.push(j.name);
            continue;
        }
        const measured = nominal.angleOf(j.name, v) - ref, zero = applied?.zeros?.[j.name] ?? 0;
        if (Math.abs(measured - zero) > bound)
            drifts.push({ joint: j.name, reading: v, reference: ref, zero, measured, drift: measured - zero });
    }
    return { drifts, unread };
}

/**
 * The calibration with a re-zero of each drifted joint (zeroDrift's `drifts`), as a proposal writes it: the new zero
 * is the one the reading says, to 0.1 mrad, `at` and `by` (the principal that read it), and the reason the reading.
 */
export function rezeroProposal(doc, drifts, { at, by, model = null }) {
    const r4 = x => Math.round(x * 1e4) / 1e4;
    return drifts.reduce((d, x) => rezero(d, { joint: x.joint, zero: r4(x.measured), at, by, reason: `read ${x.reading} at the reference pose (${r4(x.reference)} rad): the zero it says is ${r4(x.measured)} rad, the calibration's ${r4(x.zero)} rad` }, model), doc);
}

const REALITIES = ['physical', 'simulation'];
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
/** What is wrong with one `<camera>` of a calibration (calibrationProblems says where). → [message]. */
export function cameraProblems(c) {
    const out = [];
    if (typeof c?.channel !== 'string' || !c.channel)
        out.push('channel names the video channel it calibrates');
    const i = c?.intrinsics;
    if (!i || !['width', 'height', 'fx', 'fy'].every(k => finite(i[k]) && i[k] > 0) || !finite(i.cx) || !finite(i.cy))
        out.push('intrinsics are { width, height, fx, fy, cx, cy } in pixels (width, height, fx and fy positive)');
    else
        for (const k of DISTORTION)
            if (i[k] !== undefined && !finite(i[k]))
                out.push(`intrinsics.${k} is a number: the lens's distortion (Brown–Conrady k1, k2, k3 radial; p1, p2 tangential)`);
    const e = c?.extrinsics;
    if (!e || !vec(e.position_mm, 3) || !vec(e.quaternion, 4) || Math.abs(Math.hypot(...e.quaternion) - 1) > 1e-3)
        out.push('extrinsics are { position_mm: [x, y, z], quaternion: [x, y, z, w] (unit) }: the camera in the world, x right, y down, z forward');
    if (c?.marker !== undefined && (!vec(c.marker.position_mm, 3) || !vec(c.marker.quaternion, 4)))
        out.push('marker is { position_mm, quaternion }: the marker in the tool frame of the arm it was measured against');
    const r = c?.residual;
    if (!r || !(finite(r.rms_px) && r.rms_px >= 0))
        out.push('residual has rms_px, the reprojection error (pixels, at least 0)');
    else
        for (const k of ['max_px', 'position_mm', 'rotation_deg'])
            if (r[k] !== undefined && r[k] !== null && !(finite(r[k]) && r[k] >= 0))
                out.push(`residual.${k} is at least 0`);
    if (c?.reality !== undefined && !REALITIES.includes(c.reality))
        out.push(`reality is ${REALITIES.join(' or ')}`);
    if (c?.run !== undefined && !c.reality)
        out.push('a camera measured by a run says its reality: a simulated run never counts as physical evidence');
    if (c?.at !== undefined && !Number.isInteger(c.at))
        out.push('at is epoch milliseconds');
    if (c?.by !== undefined && (typeof c.by !== 'string' || !PRINCIPAL.test(c.by)))
        out.push('by is person:<id> or agent:<id>');
    return out;
}

/** The `<camera>` a calibration holds for the video channel `channel` (the first when none is named), or null. */
export function calibratedCamera(doc, channel = null) {
    const all = doc?.cameras ?? [];
    return (channel ? all.find(c => c.channel === channel) : all[0]) ?? null;
}

/**
 * The calibration with `camera` as its `<camera>` for that channel: a run that measures a camera again replaces what an
 * earlier one wrote (its run stays in runs/). Refuses a camera that does not check. → the new document.
 */
export function withCamera(doc, camera) {
    const wrong = cameraProblems(camera);
    if (wrong.length)
        throw Error(`<camera channel="${camera?.channel}">: ${wrong.join('; ')}`);
    const others = (doc?.cameras ?? []).filter(c => c.channel !== camera.channel);
    return { ...doc, joints: doc?.joints ?? [], rezeros: doc?.rezeros ?? [], cameras: [...others, camera] };
}

/**
 * A `<camera>` as a person reads it: the lens, where the camera is, how far to trust it and what measured it.
 * → { channel, lens, at, residual, measured } (strings).
 */
export function cameraSummary(c) {
    const n = (x, d = 1) => Number(x).toFixed(d), i = c.intrinsics, r = c.residual ?? {}, p = c.extrinsics.position_mm;
    const fov = 2 * Math.atan(i.height / 2 / i.fy) * 180 / Math.PI;
    return {
        channel: c.channel,
        lens: `${i.width}×${i.height} px, fx ${n(i.fx)} fy ${n(i.fy)}, centre (${n(i.cx)}, ${n(i.cy)}), vertical field ${n(fov)}°${DISTORTION.some(k => finite(i[k])) ? `; distortion ${DISTORTION.filter(k => finite(i[k])).map(k => `${k} ${n(i[k], 5)}`).join(' ')}` : '; no distortion measured'}`,
        at: `(${p.map(x => n(x)).join(', ')}) mm${c.robot ? `, measured against ${c.robot}` : ''}`,
        residual: `${n(r.rms_px, 3)} px RMS${finite(r.max_px) ? `, ${n(r.max_px, 3)} px at most` : ''}${finite(r.position_mm) ? `; position within ${n(r.position_mm, 2)} mm` : ''}${finite(r.rotation_deg) ? `, rotation within ${n(r.rotation_deg, 3)}°` : ''} (three sigma)${finite(r.views) ? `, ${r.views} views` : ''}`,
        measured: `${c.run ?? 'no run'}${c.reality ? ` (${c.reality}${c.reality === 'simulation' ? ': not physical evidence' : ''})` : ''}${c.at ? ` at ${new Date(c.at).toISOString()}` : ''}${c.by ? ` by ${c.by}` : ''}`,
    };
}

const DAY = 86_400_000;
/**
 * How old a unit's calibration may be, in days, as its definition declares it (`calibration_max_age_days` on
 * `<device>`), or null when it declares none (then age is not checked).
 */
export function calibrationMaxAgeDays(definition) {
    const d = definition?.calibration_max_age_days;
    return finite(d) && d > 0 ? d : null;
}
/**
 * The age check of a unit's calibration (docs/formats.md § a unit's calibration, its age): each part a run or a guided
 * calibration measured (the joints, by `<calibration at>`; each `<camera at>`) is older than `maxAgeDays` or not at
 * `now` (epoch ms). → a check record (studies.js `checkRecord`), id `calibration-age`: `fail` when a part is past the
 * bound, with a message that asks for a new calibration run; `unknown` when no bound is declared or a part says no time;
 * else `pass`. `parts`: [{ part, at, age_days, status }].
 */
export function calibrationAgeCheck(doc, { maxAgeDays, now }) {
    // studies.js checkRecord's shape; it is not imported, since studies.js imports this module.
    const checkRecord = (id, status, detail, extra) => ({ id, status, detail, ...extra });
    const measured = [...(doc?.at !== undefined || (doc?.joints ?? []).length ? [{ part: 'joints', at: doc?.at, again: 'commandagi calibrate (a guided calibration of the joints)' }] : []),
        ...(doc?.cameras ?? []).map(c => ({ part: `camera ${c.channel}`, at: c.at, again: `commandagi calibrate camera <world.tsx> --camera <uid> --channel ${c.channel}` }))];
    if (!(finite(maxAgeDays) && maxAgeDays > 0))
        return checkRecord('calibration-age', 'unknown', 'the definition declares no calibration_max_age_days: the calibration\'s age is not checked', { parts: [] });
    if (!measured.length)
        return checkRecord('calibration-age', 'unknown', 'the calibration measures nothing yet', { maxAgeDays, parts: [] });
    const parts = measured.map(m => {
        if (!Number.isInteger(m.at))
            return { part: m.part, at: null, age_days: null, status: 'unknown', again: m.again };
        const age = (now - m.at) / DAY;
        return { part: m.part, at: m.at, age_days: Math.round(age * 100) / 100, status: age > maxAgeDays ? 'fail' : 'pass', again: m.again };
    });
    const old = parts.filter(p => p.status === 'fail'), unknown = parts.filter(p => p.status === 'unknown');
    const status = old.length ? 'fail' : unknown.length ? 'unknown' : 'pass';
    const detail = old.length
        ? `${old.map(p => `${p.part} was measured ${p.age_days} days ago`).join('; ')}, past the bound of ${maxAgeDays} days: run a new calibration (${old.map(p => p.again).join('; ')})`
        : unknown.length ? `${unknown.map(p => p.part).join(', ')} says no time it was measured (at): its age is unknown; run a new calibration to date it`
            : `every part is within ${maxAgeDays} days (the oldest ${Math.max(...parts.map(p => p.age_days))} days)`;
    return checkRecord('calibration-age', status, detail, { maxAgeDays, parts: parts.map(({ again, ...p }) => p) });
}

/** The axes a G-code machine's calibration measures, in GRBL's order: $100..$102, $130..$132, bits 0..2 of $3. */
export const GCODE_AXES = Object.freeze(['x', 'y', 'z']);
/**
 * A G-code machine's axis measured with a ruler (a guided calibration, docs/devices.md § a guided calibration of a G-code
 * machine): the controller moved `commanded` mm at `stepsPerMm` ($100..$102 as read), the head moved `measured` mm, so
 * the steps that make one millimetre are stepsPerMm × commanded / measured (to 0.001, what GRBL keeps). Refuses a
 * measurement that is not a positive length, and one off by more than half: that is a wrong axis or a slipped belt, not a
 * calibration. → { axis, stepsPerMm (as read), commanded, measured, corrected, error (fraction, measured/commanded − 1) }.
 */
export function stepsCorrection(axis, { stepsPerMm, commanded, measured }) {
    if (!GCODE_AXES.includes(axis))
        throw Error(`${axis} is not an axis of a G-code machine (x, y, z)`);
    if (!(finite(stepsPerMm) && stepsPerMm > 0))
        throw Error(`${axis}: the controller's steps per mm were not read`);
    if (!(finite(commanded) && commanded !== 0) || !(finite(measured) && measured > 0))
        throw Error(`${axis}: a jog and its measured travel are both lengths above 0 mm`);
    const ratio = measured / Math.abs(commanded);
    if (ratio < .5 || ratio > 1.5)
        throw Error(`${axis}: the head moved ${measured} mm for ${Math.abs(commanded)} mm: more than half off is a wrong axis or a slipped belt, not a calibration`);
    return { axis, stepsPerMm, commanded: Math.abs(commanded), measured, corrected: Math.round(stepsPerMm * Math.abs(commanded) / measured * 1000) / 1000, error: Math.round((ratio - 1) * 1e5) / 1e5 };
}
/**
 * GRBL's direction-invert mask ($3): bit 0 x, bit 1 y, bit 2 z. `mask`: the controller's $3 as read; `wrong`: the axes
 * that moved against their arrow (each flips its bit). → the new mask.
 */
export function invertMask(mask, wrong) {
    let m = Number.isInteger(mask) ? mask : 0;
    for (const a of wrong ?? [])
        m ^= 1 << GCODE_AXES.indexOf(a);
    return m;
}
/** The axes $3 inverts: → [axis]. */
export const invertedAxes = mask => GCODE_AXES.filter((_, i) => Number.isInteger(mask) && (mask >> i) & 1);
/**
 * A calibration with what a guided calibration of a G-code machine measured and applied in place of what it said of
 * them: each axis's steps per mm, whether its direction is inverted, its travel; the work offset G54 (mm, machine
 * coordinates of the work zero); soft limits on. Joints, re-zeros and cameras stay. `measured`: { axes: [{ name,
 * steps_per_mm, inverted, travel_mm }], work_offset?: [x, y, z], soft_limits?: boolean, homing?: boolean }.
 */
export function gcodeCalibration(doc, measured, { device, by, at }) {
    const axes = (measured.axes ?? []).map(a => ({ name: a.name, ...(finite(a.steps_per_mm) ? { steps_per_mm: a.steps_per_mm } : {}), ...(typeof a.inverted === 'boolean' ? { inverted: a.inverted } : {}), ...(finite(a.travel_mm) ? { travel_mm: a.travel_mm } : {}) }));
    const named = new Set(axes.map(a => a.name));
    return {
        ...(doc ?? {}), device: doc?.device || device, by, at,
        ...(Array.isArray(measured.work_offset) ? { work_offset: measured.work_offset.map(v => Math.round(v * 1000) / 1000) } : {}),
        ...(typeof measured.soft_limits === 'boolean' ? { soft_limits: measured.soft_limits } : {}),
        ...(typeof measured.homing === 'boolean' ? { homing: measured.homing } : {}),
        joints: doc?.joints ?? [], rezeros: doc?.rezeros ?? [],
        axes: [...(doc?.axes ?? []).filter(a => !named.has(a.name)), ...axes].sort((a, b) => GCODE_AXES.indexOf(a.name) - GCODE_AXES.indexOf(b.name)),
    };
}
/** What is wrong with the G-code part of a calibration (its axes, work offset, soft limits). → [message]. */
export function gcodeCalibrationProblems(doc) {
    const out = [], seen = new Set();
    for (const a of doc?.axes ?? []) {
        const where = `<axis name="${a.name}">`;
        if (!GCODE_AXES.includes(a.name))
            out.push(`${where}: an axis is x, y or z`);
        if (seen.has(a.name))
            out.push(`${where}: an axis is calibrated once`);
        seen.add(a.name);
        if (a.steps_per_mm !== undefined && !(finite(a.steps_per_mm) && a.steps_per_mm > 0))
            out.push(`${where}: steps_per_mm is a number above 0`);
        if (a.travel_mm !== undefined && !(finite(a.travel_mm) && a.travel_mm > 0))
            out.push(`${where}: travel_mm is a number above 0`);
        if (a.inverted !== undefined && typeof a.inverted !== 'boolean')
            out.push(`${where}: inverted is true or false`);
    }
    if (doc?.work_offset !== undefined && !(Array.isArray(doc.work_offset) && doc.work_offset.length === 3 && doc.work_offset.every(finite)))
        out.push('<calibration>: work_offset is [x, y, z] in mm');
    for (const k of ['soft_limits', 'homing'])
        if (doc?.[k] !== undefined && typeof doc[k] !== 'boolean')
            out.push(`<calibration>: ${k} is true or false`);
    return out;
}
/**
 * The `$` settings a G-code calibration stands for, against what the controller read (`settings`: { <n>: value }):
 * steps per mm ($100..$102), the direction mask ($3), travel ($130..$132), soft limits ($20). → [{ key, read, want,
 * command }] for each that differs: the lines a person confirms one by one; nothing here sends them.
 */
export function gcodeSettingsOf(doc, settings) {
    const want = [];
    for (const a of doc?.axes ?? []) {
        const i = GCODE_AXES.indexOf(a.name);
        if (finite(a.steps_per_mm))
            want.push([100 + i, a.steps_per_mm]);
        if (finite(a.travel_mm))
            want.push([130 + i, a.travel_mm]);
    }
    if ((doc?.axes ?? []).some(a => typeof a.inverted === 'boolean'))
        want.push([3, (doc.axes).reduce((m, a) => a.inverted === true ? m | (1 << GCODE_AXES.indexOf(a.name)) : a.inverted === false ? m & ~(1 << GCODE_AXES.indexOf(a.name)) : m, Number.isInteger(settings?.[3]) ? settings[3] : 0)]);
    if (typeof doc?.soft_limits === 'boolean')
        want.push([20, doc.soft_limits ? 1 : 0]);
    return want.flatMap(([key, value]) => {
        const read = finite(settings?.[key]) ? settings[key] : null;
        return read !== null && Math.abs(read - value) <= 1e-3 ? [] : [{ key, read, want: value, command: `$${key}=${value}` }];
    });
}
