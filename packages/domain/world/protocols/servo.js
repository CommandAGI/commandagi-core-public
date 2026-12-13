/**
 * What every servo bus shares, independent of its wire protocol: the joint map a channel declares and the goal
 * clamp. A joint map lives on the channel (`channels[].joints: [{ name, id, min, max, home, gripper? }]`), in raw
 * servo units. Every goal is clamped into the joint's [min, max] before encoding. This module refuses a joint that the
 * map does not name and never guesses it.
 */
import { clearanceCheck, geometryOf } from '../clearance.js';
import { jointValueAt } from '../pose.js';
const NAME = /^[a-z][a-z0-9_]*$/;
/** A servo's raw positions per turn (STS3215, X-series): 0..4095, and 4095 is next to 0. */
export const PER_TURN = 4096;
/**
 * A joint's travel may cross the seam where the raw count turns over (4095 → 0): `wraps: true` says it goes from
 * `min` up through the seam to `max` (so min > max). The joint's coordinate is continuous along its travel: a raw value
 * below the middle of the gap (the part of the turn outside the travel) counts one turn up. Unwrapped, the travel is
 * [min, max + per_turn]; a raw value is the coordinate mod per_turn. A joint that does not wrap is its raw value.
 */
export const jointCoord = (j, raw, perTurn = PER_TURN) => j?.wraps && Number.isFinite(raw) && raw >= 0 && raw < perTurn && raw < (j.min + j.max) / 2 ? raw + perTurn : raw;
/** The travel's ends as joint coordinates (jointCoord): [min, max], or [min, max + per_turn] for a wrapping joint. */
export const travelOf = (j, perTurn = PER_TURN) => [j.min, j.wraps ? j.max + perTurn : j.max];
/** A joint coordinate as the raw value the bus reads and writes. */
export const rawOf = (j, coord, perTurn = PER_TURN) => j?.wraps ? ((coord % perTurn) + perTurn) % perTurn : coord;
/** Whether a raw value is inside the joint's travel (through the seam for a wrapping one). */
export const inTravel = (j, raw, perTurn = PER_TURN) => { const [lo, hi] = travelOf(j, perTurn), c = jointCoord(j, raw, perTurn); return c >= lo && c <= hi; };
/** Validate a channel's joint map. `span` is the servo's position range (4096 for STS3215 / X-series). */
const SEMANTIC = /^[a-z][a-z -]{0,23}$/;
export function validateJoints(joints, { span = 4096 } = {}) {
    if (!Array.isArray(joints) || !joints.length)
        throw Error('a servo-bus channel needs joints: [{ name, id, min, max, home }]');
    const names = new Set(), ids = new Set();
    for (const j of joints) {
        if (!NAME.test(j?.name ?? ''))
            throw Error(`invalid joint name ${j?.name}`);
        if (names.has(j.name))
            throw Error(`duplicate joint ${j.name}`);
        if (!Number.isInteger(j.id) || j.id < 0 || j.id > 252)
            throw Error(`joint ${j.name}: servo id must be an integer 0..252`);
        if (ids.has(j.id))
            throw Error(`joint ${j.name}: servo id ${j.id} is used twice`);
        for (const k of ['min', 'max', 'home'])
            if (!Number.isInteger(j[k]) || j[k] < 0 || j[k] >= span)
                throw Error(`joint ${j.name}: ${k} must be an integer 0..${span - 1}`);
        if (j.wraps !== undefined && j.wraps !== true)
            throw Error(`joint ${j.name}: wraps is true (its travel crosses ${span - 1} → 0) or absent`);
        if (j.wraps ? j.min <= j.max : j.min >= j.max)
            throw Error(j.wraps ? `joint ${j.name}: a wrapping travel goes from min up through ${span - 1} → 0 to max, so min > max` : `joint ${j.name}: needs min < max and home within [min, max]`);
        if (!inTravel(j, j.home, span))
            throw Error(`joint ${j.name}: home ${j.home} is outside its travel ${j.min}..${j.max}${j.wraps ? ' through 0' : ''}`);
        // What each end of the range means to a person ("left", "open"), so an agent can take "move left".
        // `semantics` is a way that holds at every pose; `ends` is how the two ends look to a person calibrating the joint (a lift's
        // ends are up or down depending on the pose, so an agent is not told them).
        for (const key of ['semantics', 'ends'])
            if (j[key] !== undefined && !(j[key] && typeof j[key] === 'object' && Object.keys(j[key]).every(k => k === 'min' || k === 'max') && ['min', 'max'].every(k => SEMANTIC.test(j[key][k] ?? '')) && j[key].min !== j[key].max))
                throw Error(`joint ${j.name}: ${key} is { min, max }: what each end of its range means (a word such as left, right, up, down, open, closed), two different words`);
        names.add(j.name);
        ids.add(j.id);
    }
    return joints;
}
/**
 * Goals for a `{ name: position }` map: each clamped to its joint's [min, max] and rounded to a whole servo unit.
 * -> [{ joint, id, requested, position, clamped }]. Unknown joints and non-finite values throw; nothing is partial.
 */
export function clampGoals(joints, wanted) {
    if (!wanted || typeof wanted !== 'object' || Array.isArray(wanted) || !Object.keys(wanted).length)
        throw Error('goal needs joints: { <name>: position }');
    return Object.entries(wanted).map(([name, v]) => {
        const j = joints.find(j => j.name === name);
        if (!j)
            throw Error(`unknown joint ${name}`);
        if (typeof v !== 'number' || !Number.isFinite(v))
            throw Error(`joint ${name}: position must be a finite number`);
        // A wrapping joint's goal is a joint coordinate (a raw value is unwrapped): clamped along the travel, sent raw.
        const [lo, hi] = travelOf(j), c = Math.round(jointCoord(j, v)), at = Math.min(hi, Math.max(lo, c));
        return { joint: j.name, id: j.id, requested: v, position: rawOf(j, at), clamped: at !== c };
    });
}
/** Every joint's home, as a goal map. */
export const homeGoals = joints => Object.fromEntries(joints.map(j => [j.name, j.home]));
/** A present position outside the declared travel: arming would make the servo jump to its limit, so it refuses. */
export const outOfRange = (joints, positions) => joints.filter(j => positions[j.name] !== undefined && !inTravel(j, positions[j.name]));
/**
 * Coupled limits: poses that the per-joint ranges allow but the machine does not, because two or more joints together
 * put one part into another (docs/formats.md § coupled limits). A channel declares them as data beside its joint map:
 *
 *   coupled: [{ name, forbid: [{ joints: { <joint>: coefficient }, below | above: <bound> }, …], why }]
 *
 * A pose breaks a rule when every term of its `forbid` holds: Σ coefficient × position < below (or > above), in the
 * joint map's raw units. The driver refuses a goal that breaks one, or whose way there may cross one; it never clamps.
 */
const RULE = /^[a-z][a-z0-9-]*$/;
const termAt = (t, pose) => Object.entries(t.joints).reduce((s, [j, c]) => s + c * pose[j], 0);
const termHolds = (t, v) => ('below' in t ? v < t.below : v > t.above);
/** The extremes of a term over a box of joint spans ({ joint: [lo, hi] }). */
function termRange(t, box) {
    let lo = 0, hi = 0;
    for (const [j, c] of Object.entries(t.joints)) {
        const [a, b] = box[j];
        lo += Math.min(c * a, c * b);
        hi += Math.max(c * a, c * b);
    }
    return [lo, hi];
}
/**
 * Whether some pose in the box may break the rule. Exact when its terms name different joints; when two terms share a
 * joint it may say yes for a box that misses the region (the safe side: a refusal, never a pass).
 */
const mayBreak = (rule, box) => rule.check ? rule.check.over(box) : rule.forbid.every(t => { const [lo, hi] = termRange(t, box); return 'below' in t ? lo < t.below : hi > t.above; });
/** The joints a rule names (a clearance rule: every joint that moves one of its links against the other). */
export const ruleJoints = rule => rule.check ? rule.check.joints : [...new Set(rule.forbid.flatMap(t => Object.keys(t.joints)))];
/** The rules that an exact pose breaks (every joint the rule names must be in `pose`). */
export const breaksAt = (rules, pose) => rules.filter(r => r.check ? r.check.at(pose) : r.forbid.every(t => termHolds(t, termAt(t, pose))));
/**
 * A pose near `present` that breaks `rule`, inside the joint ranges: each term pushed one raw unit past its bound by the
 * fewest joints → { joint: position } for the joints it changed, or null. Commissioning sends it to see it refused, so a
 * driver that failed to refuse it would move the arm only to just past the boundary. Only the joints in `joints` move
 * (a unit's rule probed from one bus: the others stay at `present`).
 */
export function nearestBreak(rule, joints, present) {
    if (rule.check)
        return nearestClearanceBreak(rule, joints, present);
    const byName = new Map(joints.map(j => [j.name, j])), pose = {};
    for (const j of ruleJoints(rule)) {
        if (!Number.isFinite(present?.[j]))
            return null;
        pose[j] = present[j];
    }
    for (const t of rule.forbid) {
        // Only the joints of `joints` move (one bus of a unit's rule); the others stay where `present` has them.
        const order = Object.entries(t.joints).filter(([j]) => byName.has(j)).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
        for (const [j, c] of order) {
            const v = termAt(t, pose);
            if (termHolds(t, v))
                break;
            const need = 'below' in t ? t.below - 1 - v : t.above + 1 - v;
            const { min, max } = byName.get(j);
            pose[j] = Math.min(max, Math.max(min, pose[j] + Math.sign(need / c) * Math.ceil(Math.abs(need / c))));
        }
    }
    if (!breaksAt([rule], pose).length)
        return null;
    return Object.fromEntries(Object.entries(pose).filter(([j, v]) => v !== present[j]));
}
/**
 * A clearance rule's nearest break: one joint of `joints` moved from `present` toward each end of its range, in steps
 * of 1/64 of the range, to the first pose closer than the bound, then back one raw unit at a time to just past it; the
 * one that moves least. → { joint: position } or null (no single joint of `joints` reaches it).
 */
function nearestClearanceBreak(rule, joints, present) {
    const named = new Set(ruleJoints(rule)), pose = {};
    for (const j of named) {
        if (!Number.isFinite(present?.[j]))
            return null;
        pose[j] = present[j];
    }
    if (breaksAt([rule], pose).length)
        return null;
    let best = null;
    for (const j of joints.filter(x => named.has(x.name)))
        for (const end of [j.min, j.max]) {
            const step = (end - present[j.name]) / 64;
            if (!step)
                continue;
            for (let i = 1; i <= 64; i++) {
                let v = Math.round(present[j.name] + step * i);
                if (!breaksAt([rule], { ...pose, [j.name]: v }).length)
                    continue;
                while (v !== present[j.name] && breaksAt([rule], { ...pose, [j.name]: v - Math.sign(step) }).length)
                    v -= Math.sign(step);
                if (!best || Math.abs(v - present[j.name]) < Math.abs(best[1] - present[j.name]))
                    best = [j.name, v];
                break;
            }
        }
    return best && { [best[0]]: best[1] };
}
/** Validate a channel's coupled limits against its joint map. The home pose must break none of them. */
export function validateCoupled(joints, coupled) {
    if (coupled === undefined)
        return [];
    if (!Array.isArray(coupled))
        throw Error('coupled must be a list of { name, forbid, why }');
    const names = new Set(), byName = new Map(joints.map(j => [j.name, j]));
    for (const r of coupled) {
        if (!RULE.test(r?.name ?? ''))
            throw Error(`coupled: invalid rule name ${r?.name}`);
        if (names.has(r.name))
            throw Error(`coupled: duplicate rule ${r.name}`);
        names.add(r.name);
        if (typeof r.why !== 'string' || !r.why.trim())
            throw Error(`coupled ${r.name}: why must say what the rule prevents`);
        if (r.clearance !== undefined)
            throw Error(`coupled ${r.name}: a clearance limit goes on the device definition, which has the links and their hulls`);
        if (!Array.isArray(r.forbid) || !r.forbid.length)
            throw Error(`coupled ${r.name}: forbid needs one or more terms`);
        for (const t of r.forbid) {
            if (!t?.joints || typeof t.joints !== 'object' || Array.isArray(t.joints) || !Object.keys(t.joints).length)
                throw Error(`coupled ${r.name}: a term needs joints: { <joint>: coefficient }`);
            for (const [j, c] of Object.entries(t.joints)) {
                if (!byName.has(j))
                    throw Error(`coupled ${r.name}: no joint ${j} in the joint map`);
                if (typeof c !== 'number' || !Number.isFinite(c) || c === 0)
                    throw Error(`coupled ${r.name}: ${j}'s coefficient must be a non-zero number`);
            }
            if (('below' in t) === ('above' in t) || !Number.isFinite(t.below ?? t.above))
                throw Error(`coupled ${r.name}: a term needs exactly one of below or above, a number`);
        }
        if (ruleJoints(r).length < 2)
            throw Error(`coupled ${r.name}: a rule names two joints or more (one joint's limit is its min and max)`);
        const range = Object.fromEntries(ruleJoints(r).map(j => [j, [byName.get(j).min, byName.get(j).max]]));
        if (!mayBreak(r, range))
            throw Error(`coupled ${r.name}: no pose inside the joint ranges breaks it (check its units: the joint map's raw units)`);
    }
    const home = Object.fromEntries(joints.map(j => [j.name, j.home]));
    const broken = breaksAt(coupled, home);
    if (broken.length)
        throw Error(`coupled ${broken[0].name}: the home pose breaks it`);
    return coupled;
}
/**
 * Coupled limits across a unit's servo buses: a rule that names joints of two or more channels of one unit (the arm on
 * its bus against the head on the neck's). They are declared on the device definition, beside its channels:
 *
 *   coupled: [{ name, forbid: [{ joints: [{ channel, joint, coefficient? }], below | above }, …], why }
 *            | { name, clearance: { between: [[<link node>, …], [<link node>, …]], min_mm }, why }]
 *
 * A `forbid` rule has the same meaning as a channel's rules (`coefficient` 1 when absent), in each joint map's raw
 * units. A `clearance` rule forbids every pose where a hull of a link of one list is closer than `min_mm` to a hull of a
 * link of the other (clearance.js: the definition's links and their collision hulls); its joints are every joint that
 * moves one list against the other. Both are checked the same way, on joints named `<channel>.<joint>` (unitRules), by
 * the holder of the unit's buses (adapters/drivers/unit-buses.js).
 */
export const jointKey = (channel, joint) => `${channel}.${joint}`;
const geometries = new WeakMap();
/**
 * A unit's rules in the one-channel shape, each joint named `<channel>.<joint>`. A clearance rule needs the definition
 * (`def`: its links and hulls) and the unit's channels (their joint maps' homes).
 */
export const unitRules = (coupled, { def = null, channels = [] } = {}) => (coupled ?? []).map(r => {
    if (r.clearance === undefined)
        return { name: r.name, why: r.why, forbid: r.forbid.map(t => ({ joints: Object.fromEntries(t.joints.map(x => [jointKey(x.channel, x.joint), x.coefficient ?? 1])), ...('below' in t ? { below: t.below } : { above: t.above }) })) };
    if (def && !geometries.has(def))
        geometries.set(def, geometryOf(def));
    const geometry = def ? geometries.get(def) : null;
    if (!geometry)
        throw Error(`coupled ${r.name}: a clearance limit needs the definition's links and their collision hulls (dynamics.bodies[].hulls_mm, dynamics.base_hulls_mm)`);
    return { name: r.name, why: r.why, clearance: r.clearance, check: clearanceCheck(geometry, r.clearance.between, r.clearance.min_mm, channels, `coupled ${r.name}`) };
});
/** The channels a unit rule names. */
export const ruleChannels = rule => [...new Set(ruleJoints(rule).map(k => k.slice(0, k.indexOf('.'))))];
/**
 * The joint maps a unit's rules may name: a servo-bus channel's own, and a leg bridge's (a `centaur-link` channel's
 * `limits.joints` per role, in radians; the joint of a link `<leg>_<role>` is named as the link names it, and its home is
 * the pose the definition's links are drawn at). -> Map(channel id -> Map(joint name -> { name, min, max, home })).
 */
function unitJointMaps(channels, def) {
    const maps = new Map((channels ?? []).filter(c => c.format === 'servo-bus' && Array.isArray(c.joints)).map(c => [c.id, new Map(c.joints.map(j => [j.name, j]))]));
    for (const c of (channels ?? []).filter(c => c.format === 'centaur-link' && c.limits?.joints)) {
        const map = new Map();
        for (const l of Array.isArray(def?.links) ? def.links : []) {
            const j = l.joint, q = j?.channel === c.id ? c.limits.joints[j.name.slice(j.name.indexOf('_') + 1)]?.q : null;
            if (q)
                map.set(j.name, { name: j.name, min: q[0], max: q[1], home: jointValueAt(j, j.home) });
        }
        maps.set(c.id, map);
    }
    return maps;
}
/**
 * Validate a definition's coupled limits against the unit's channels (its tuned joint maps). A `forbid` rule: every
 * reference names a servo-bus channel of the unit and a joint of its map, it names two channels or more (a rule inside
 * one channel goes on that channel), and some pose inside the ranges breaks it. A `clearance` rule: two lists of links
 * of the definition (`def`), none on both, each with its hulls, every joint that moves them in raw steps on a servo-bus
 * channel's joint map or in radians on the leg bridge's limits, and `min_mm` a number above 0 (a pose closer than it breaks the rule). The home pose of every
 * channel together breaks none.
 * → the rules in the one-channel shape (unitRules).
 */
export function validateUnitCoupled(channels, coupled, def = null) {
    if (coupled === undefined)
        return [];
    if (!Array.isArray(coupled))
        throw Error('coupled must be a list of { name, forbid, why } or { name, clearance, why }');
    const maps = unitJointMaps(channels, def);
    const names = new Set();
    for (const r of coupled) {
        if (!RULE.test(r?.name ?? ''))
            throw Error(`coupled: invalid rule name ${r?.name}`);
        if (names.has(r.name))
            throw Error(`coupled: duplicate rule ${r.name}`);
        names.add(r.name);
        if (typeof r.why !== 'string' || !r.why.trim())
            throw Error(`coupled ${r.name}: why must say what the rule prevents`);
        if (r.clearance !== undefined) {
            if (r.forbid !== undefined)
                throw Error(`coupled ${r.name}: a rule has forbid or clearance, not both`);
            const c = r.clearance, list = x => Array.isArray(x) && x.length && x.every(n => typeof n === 'string' && n);
            if (!c || !Array.isArray(c.between) || c.between.length !== 2 || !c.between.every(list))
                throw Error(`coupled ${r.name}: clearance needs between: [[<link node>, …], [<link node>, …]]`);
            if (typeof c.min_mm !== 'number' || !Number.isFinite(c.min_mm) || c.min_mm <= 0)
                throw Error(`coupled ${r.name}: clearance needs min_mm, a number above 0`);
            continue;
        }
        if (!Array.isArray(r.forbid) || !r.forbid.length)
            throw Error(`coupled ${r.name}: forbid needs one or more terms`);
        for (const t of r.forbid) {
            if (!Array.isArray(t?.joints) || !t.joints.length)
                throw Error(`coupled ${r.name}: a term needs joints: [{ channel, joint, coefficient? }]`);
            const seen = new Set();
            for (const x of t.joints) {
                const map = maps.get(x?.channel);
                if (!map)
                    throw Error(`coupled ${r.name}: no servo-bus channel ${x?.channel} with a joint map`);
                if (!map.has(x.joint))
                    throw Error(`coupled ${r.name}: no joint ${x.joint} in channel ${x.channel}`);
                if (seen.has(jointKey(x.channel, x.joint)))
                    throw Error(`coupled ${r.name}: ${jointKey(x.channel, x.joint)} is named twice in one term`);
                seen.add(jointKey(x.channel, x.joint));
                if (x.coefficient !== undefined && (typeof x.coefficient !== 'number' || !Number.isFinite(x.coefficient) || x.coefficient === 0))
                    throw Error(`coupled ${r.name}: ${jointKey(x.channel, x.joint)}'s coefficient must be a non-zero number`);
            }
            if (('below' in t) === ('above' in t) || !Number.isFinite(t.below ?? t.above))
                throw Error(`coupled ${r.name}: a term needs exactly one of below or above, a number`);
        }
    }
    const rules = unitRules(coupled, { def, channels }), joint = k => maps.get(k.slice(0, k.indexOf('.')))?.get(k.slice(k.indexOf('.') + 1));
    for (const r of rules) {
        if (r.check) {
            const missing = ruleJoints(r).find(k => !joint(k));
            if (missing)
                throw Error(`coupled ${r.name}: ${missing} moves its links, and no servo-bus channel's joint map or leg bridge's limits have it`);
            continue;
        }
        if (ruleChannels(r).length < 2)
            throw Error(`coupled ${r.name}: a unit's rule names joints of two channels or more (a rule inside one channel goes on that channel)`);
        const range = Object.fromEntries(ruleJoints(r).map(k => [k, [joint(k).min, joint(k).max]]));
        if (!mayBreak(r, range))
            throw Error(`coupled ${r.name}: no pose inside the joint ranges breaks it (check its units: the joint maps' raw units)`);
    }
    const home = Object.fromEntries([...maps].flatMap(([c, map]) => [...map.values()].map(j => [jointKey(c, j.name), j.home])));
    const broken = breaksAt(rules, home);
    if (broken.length)
        throw Error(`coupled ${broken[0].name}: the home pose breaks it`);
    return rules;
}
/**
 * Check goals against the coupled limits before they are sent. `from` is where each joint may be now ({ joint: [lo, hi] }:
 * its last read-back and every goal sent since, so a joint still moving counts at every place on its way); `to` is the
 * goals ({ joint: position }); `rest` is where each other joint ends (its last goal). The joints may arrive in any order,
 * so every pose in the box between `from` and `to` may occur on the way.
 * → null, or { rule, kind: 'unknown' | 'target' | 'path', reason }. The reasons are physical-safety messages: they stay
 * in English and do not go through the resolver (AGENTS.md § writing for people), in the shell and in the records.
 */
export function coupledRefusal(rules, from, to, rest = {}) {
    for (const rule of rules) {
        const js = ruleJoints(rule);
        if (!js.some(j => j in to))
            continue;
        const unknown = js.filter(j => !from[j]);
        if (unknown.length)
            return { rule, kind: 'unknown', reason: `state unknown: no position read from ${unknown.join(', ')}, and ${rule.name} depends on it; nothing was sent` };
        const target = Object.fromEntries(js.map(j => [j, j in to ? [to[j], to[j]] : j in rest ? [rest[j], rest[j]] : from[j]]));
        if (mayBreak(rule, target))
            return { rule, kind: 'target', reason: `the target breaks ${rule.name}: ${rule.why}; nothing was sent` };
        const way = Object.fromEntries(js.map(j => [j, j in to ? [Math.min(from[j][0], to[j]), Math.max(from[j][1], to[j])] : from[j]]));
        if (mayBreak(rule, way))
            return { rule, kind: 'path', reason: `the way to the target can cross ${rule.name} (the joints may arrive in any order: move them one at a time): ${rule.why}; nothing was sent` };
    }
    return null;
}
/**
 * Waits for a goal to be reached, as the servos read it back (never as commanded): every joint of `goals` within
 * `tolerance` (the bus's units) of its goal, except a gripper, which is done when it stops (a grasp stops it short of
 * closed). `read()` → the last read-back { joint: value }; `wait(ms)` is the caller's clock. A goal not reached by
 * `timeoutMs` is not reached: → { reached: false, values }, and the caller records that its state is unknown.
 * → { reached: true, values, ms }
 */
export async function untilReached({ goals, read, wait, gripper = null, tolerance = 25, timeoutMs = 8000, pollMs = 50 }) {
    let last = null, still = 0, start;
    for (let ms = 0; ms <= timeoutMs; ms += pollMs) {
        const values = read() ?? {};
        const armOk = Object.entries(goals).every(([n, g]) => n === gripper || (Number.isFinite(values[n]) && Math.abs(values[n] - g) <= tolerance));
        const g = gripper && gripper in goals ? values[gripper] : undefined;
        start ??= g;
        // A gripper that has not started to move is not stopped: it counts as still only after it moved toward its goal.
        const moved = g !== undefined && Math.abs(g - start) > tolerance;
        still = moved && last !== null && Math.abs(g - last) <= 2 ? still + 1 : 0;
        last = g ?? null;
        const gripOk = !(gripper && gripper in goals) || (Number.isFinite(g) && (Math.abs(g - goals[gripper]) <= tolerance || still >= 4));
        if (armOk && gripOk)
            return { reached: true, values: { ...values }, ms };
        await wait(pollMs);
    }
    return { reached: false, values: { ...(read() ?? {}) } };
}
