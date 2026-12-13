/**
 * A channel's declared bounds and a unit's interlocks (docs/devices.md § the admission gate, declared bounds and
 * interlocks). The admission gate holds them for every channel, whatever drives it or whether anything does. Pure: the
 * caller gives the time and what it knows of each channel's state.
 *
 *   bounds (on a channel, from `<bound channel field min? max? maxRate? maxSpeed? why?>`):
 *     [{ field, min?, max?, maxRate?, maxSpeed?, why? }]
 *   interlocks (on a definition, from `<interlock>`; on a world, from `<interlock unit …>`; on a scene, its `interlocks`):
 *     [{ name, unit?, channel, verbs?, when?, requires: [{ unit?, channel, field, <op>, maxAgeMs? }], why, stops? }]
 *
 *   support (on a definition, from its `support`: a table a CAD script writes, never typed by hand):
 *     { name, channel, verbs?, payload: { channel, left, right }, maxAgeMs, poses: [{ name, joints: { <channel>: {
 *       <joint>: [lo, hi] } }, max_kg: { left, right, both } }], why, source?, verified? }
 *     A command on `channel` is admitted only while the other channels' last read-back lies inside a pose's windows
 *     (raw units of their joint maps) and the payload a principal declared on `payload.channel` (each hand's kg) is
 *     inside what that pose allows: all in the left hand up to `left`, all in the right up to `right`, half in each up
 *     to `both` in all, or a load between those (the stance rule is linear in the two hands' loads at each pose, so the
 *     loads that pass are a convex set). The rule of its refusal is `support.<name>`.
 *
 * A field is a path (`fr3_joint1`, `FL_knee.q`). A command names it in `joints`, `values` or `targets`, or at its top
 * level; a state names it in `values` or at its top level. An `<op>` is one of `eq`, `ne`, `lt`, `lte`, `gt`, `gte`,
 * `in`. A refusal names its rule: `bounds.<field>.<min|max|maxRate|maxSpeed>` or `interlock.<name>`. Every refusal here
 * is a physical-safety message: it stays in English.
 */

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIELD = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/;
const OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in'];
const BOUND_KEYS = new Set(['field', 'min', 'max', 'maxRate', 'maxSpeed', 'why']);
const INTERLOCK_KEYS = new Set(['name', 'unit', 'channel', 'verbs', 'when', 'requires', 'why', 'stops']);
const REQUIRE_KEYS = new Set(['unit', 'channel', 'field', 'maxAgeMs', ...OPS]);
const SUPPORT_KEYS = new Set(['name', 'channel', 'verbs', 'payload', 'maxAgeMs', 'poses', 'why', 'source', 'verified']);
const HANDS = ['left', 'right', 'both'];
/** How close a value may come to a bound and pass: under the rounding of three decimals that records keep. */
const TOLERANCE = 1e-9;

const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const scalar = v => typeof v === 'string' || typeof v === 'boolean' || finite(v);
const dig = (o, path) => path.split('.').reduce((v, k) => (plain(v) ? v[k] : undefined), o);

/** The value a command sets for `field`, or undefined when it sets none. */
export function commandedValue(record, field) {
    for (const where of ['joints', 'values', 'targets'])
        if (plain(record?.[where])) {
            const v = dig(record[where], field);
            if (v !== undefined)
                return v;
        }
    return dig(record, field);
}
/** The value a state record reads for `field`, or undefined. */
export const stateValue = (record, field) => (plain(record?.values) ? dig(record.values, field) : undefined) ?? dig(record, field);

/** The one operator of a condition, or null. */
const opOf = c => {
    const ops = OPS.filter(k => c[k] !== undefined);
    return ops.length === 1 ? ops[0] : null;
};
const opText = (op, v) => `${{ eq: '=', ne: '≠', lt: '<', lte: '≤', gt: '>', gte: '≥', in: 'one of' }[op]} ${JSON.stringify(v)}`;
/** Whether `v` meets the condition `c` (its one operator). An absent value meets none. */
function meets(c, v) {
    const op = opOf(c), w = c[op];
    if (v === undefined || v === null)
        return false;
    switch (op) {
        case 'eq': return v === w;
        case 'ne': return v !== w;
        case 'in': return w.includes(v);
        case 'lt': return finite(v) && v < w;
        case 'lte': return finite(v) && v <= w;
        case 'gt': return finite(v) && v > w;
        case 'gte': return finite(v) && v >= w;
        default: return false;
    }
}
function conditionProblems(c, at, keys) {
    if (!plain(c))
        return [`${at} is { field, <op>: value }, not ${JSON.stringify(c)}`];
    const out = [], extra = Object.keys(c).filter(k => !keys.has(k));
    if (extra.length)
        out.push(`${at}: ${extra.join(', ')} is not a field of it`);
    if (typeof c.field !== 'string' || !FIELD.test(c.field))
        out.push(`${at}: field is a name or a path of names (fr3_joint1, FL_knee.q), not ${JSON.stringify(c.field)}`);
    const op = opOf(c);
    if (!op)
        out.push(`${at}: give exactly one of ${OPS.join(', ')}`);
    else if ((op === 'eq' || op === 'ne') && !scalar(c[op]))
        out.push(`${at}: ${op} is a string, a number or a boolean`);
    else if (op === 'in' && !(Array.isArray(c.in) && c.in.length && c.in.every(scalar)))
        out.push(`${at}: in is a list of strings, numbers or booleans`);
    else if (['lt', 'lte', 'gt', 'gte'].includes(op) && !finite(c[op]))
        out.push(`${at}: ${op} is a number`);
    return out;
}

/** Why a channel's `bounds` cannot be read: [] when they can. */
export function boundsProblems(bounds) {
    if (bounds === undefined)
        return [];
    if (!Array.isArray(bounds) || !bounds.length)
        return ['bounds is a list of <bound> elements, one or more'];
    const out = [], seen = new Set();
    for (const [i, b] of bounds.entries()) {
        const at = `bound ${plain(b) && typeof b.field === 'string' ? b.field : i}`;
        if (!plain(b)) {
            out.push(`${at} is { field, min?, max?, maxRate?, maxSpeed?, why? }`);
            continue;
        }
        const extra = Object.keys(b).filter(k => !BOUND_KEYS.has(k));
        if (extra.length)
            out.push(`${at}: ${extra.join(', ')} is not a field of a bound (field, min, max, maxRate, maxSpeed, why)`);
        if (typeof b.field !== 'string' || !FIELD.test(b.field))
            out.push(`${at}: field is a name or a path of names (fr3_joint1, FL_knee.q)`);
        else if (seen.has(b.field))
            out.push(`${at}: two bounds name ${b.field}; write one with every limit of it`);
        seen.add(b.field);
        for (const k of ['min', 'max'])
            if (b[k] !== undefined && !finite(b[k]))
                out.push(`${at}: ${k} is a number`);
        for (const k of ['maxRate', 'maxSpeed'])
            if (b[k] !== undefined && !(finite(b[k]) && b[k] > 0))
                out.push(`${at}: ${k} is a number above 0`);
        if (finite(b.min) && finite(b.max) && b.min > b.max)
            out.push(`${at}: min ${b.min} is above max ${b.max}`);
        if (['min', 'max', 'maxRate', 'maxSpeed'].every(k => b[k] === undefined))
            out.push(`${at}: a bound gives at least one of min, max, maxRate, maxSpeed`);
        if (b.why !== undefined && (typeof b.why !== 'string' || !b.why.trim()))
            out.push(`${at}: why is a text`);
    }
    return out;
}

/**
 * Why a list of interlocks cannot be read: [] when it can. `channels`: the ids a requirement or a guarded channel may
 * name (a definition's own), or null (a world's: its units' definitions are not known here). `units`: the uids a world's
 * interlock may name, or null for a definition's, which names no unit.
 */
export function interlockProblems(interlocks, { channels = null, units = null } = {}) {
    if (interlocks === undefined)
        return [];
    if (!Array.isArray(interlocks) || !interlocks.length)
        return ['interlocks is a list of <interlock> elements, one or more'];
    const out = [], names = new Set();
    const channelIn = (id, at) => {
        if (typeof id !== 'string' || !id)
            out.push(`${at}: channel names a channel`);
        else if (channels && !channels.includes(id))
            out.push(`${at}: channel ${id} is not a channel of this device (${channels.join(', ')})`);
    };
    const unitIn = (uid, at, required) => {
        if (uid === undefined && !required)
            return;
        if (!units)
            out.push(`${at}: a definition's interlock names no unit; it holds between the channels of one unit`);
        else if (typeof uid !== 'string' || !units.includes(uid))
            out.push(`${at}: unit ${JSON.stringify(uid)} is not a unit of this world`);
    };
    for (const [i, il] of interlocks.entries()) {
        const at = `interlock ${plain(il) && typeof il.name === 'string' ? il.name : i}`;
        if (!plain(il)) {
            out.push(`${at} is { name, channel, requires, why, verbs?, when? }`);
            continue;
        }
        const extra = Object.keys(il).filter(k => !INTERLOCK_KEYS.has(k));
        if (extra.length)
            out.push(`${at}: ${extra.join(', ')} is not a field of an interlock`);
        if (typeof il.name !== 'string' || !NAME.test(il.name))
            out.push(`${at}: name is lowercase words with hyphens (shuttle-needs-hatch-open)`);
        else if (names.has(il.name))
            out.push(`${at}: two interlocks are named ${il.name}`);
        names.add(il.name);
        if (typeof il.why !== 'string' || !il.why.trim())
            out.push(`${at}: why says what it prevents; the refusal quotes it`);
        unitIn(il.unit, at, !!units);
        channelIn(il.channel, at);
        if (il.verbs !== undefined && !(Array.isArray(il.verbs) && il.verbs.length && il.verbs.every(v => typeof v === 'string' && v)))
            out.push(`${at}: verbs is a list of the verbs it guards`);
        if (il.when !== undefined)
            out.push(...conditionProblems(il.when, `${at}: when`, new Set(['field', ...OPS])));
        if (il.stops !== undefined && il.stops !== true)
            out.push(`${at}: stops is true (it stops the channel's motion when a requirement fails), or absent`);
        if (il.stops && il.when !== undefined)
            out.push(`${at}: an interlock that stops the channel's motion holds whatever the motion is: it has no when`);
        if (!Array.isArray(il.requires) || !il.requires.length) {
            out.push(`${at}: requires lists one or more conditions on a channel's last known state`);
            continue;
        }
        for (const [j, r] of il.requires.entries()) {
            const rat = `${at}: requires[${j}]`;
            out.push(...conditionProblems(r, rat, REQUIRE_KEYS));
            if (!plain(r))
                continue;
            unitIn(r.unit, rat, false);
            channelIn(r.channel, rat);
            if (r.maxAgeMs !== undefined && !(finite(r.maxAgeMs) && r.maxAgeMs > 0))
                out.push(`${rat}: maxAgeMs is a number of ms above 0`);
        }
    }
    return out;
}

/**
 * The interlocks that guard the unit `uid`, as its gate holds them: its definition's (between its own channels) and its
 * world's that name it. Each requirement names the unit it reads by key (`keyOf(uid)`) and by uid (for the refusal).
 */
export function unitInterlocksOf({ world = null, uid, def = null, keyOf }) {
    const at = (r, other) => ({ ...r, uid: other, unit: keyOf(other) });
    const own = (def?.interlocks ?? []).map(il => ({ ...il, requires: il.requires.map(r => at(r, uid)) }));
    const across = (world?.interlocks ?? []).filter(il => il.unit === uid).map(({ unit, ...il }) => ({ ...il, requires: il.requires.map(r => at(r, r.unit ?? uid)) }));
    // The definition's support table guards its channel as one more interlock, read on the unit's own channels.
    const s = def?.support;
    const support = s ? [{ name: s.name, channel: s.channel, ...(s.verbs ? { verbs: s.verbs } : {}), support: s, unit: keyOf(uid), uid, why: s.why }] : [];
    return [...own, ...across, ...support];
}

const refusal = (what, rule, status, why) => ({ status, rule, text: `${what} refused, not sent: ${why}` });
const quoted = why => (why ? `: ${why}` : '');

/**
 * Why `record` breaks a bound of `channel`, or null. `last(field)`: the field's last known value and when it was
 * known (`{ v, at }` in ms of `now`'s clock, the newer of the last value admitted here and the last state read back),
 * or null; `{ unknown: true }` when the channel's state is unknown. A command that sets no bounded field is not held
 * here. Safing is the caller's to admit first.
 */
export function boundsRefusal(channel, record, { last = () => null, now = 0 } = {}) {
    const what = record?.verb ? String(record.verb).slice(0, 60) : 'a command';
    for (const b of channel?.bounds ?? []) {
        const v = commandedValue(record, b.field);
        if (v === undefined)
            continue;
        const rule = k => `bounds.${b.field}.${k}`;
        if (!finite(v))
            return refusal(what, `bounds.${b.field}`, 422, `${b.field} is ${JSON.stringify(v)}, not a number, so it cannot be held to its bounds`);
        if (finite(b.min) && v < b.min - TOLERANCE)
            return refusal(what, rule('min'), 422, `${b.field} ${v} is below its min ${b.min}${quoted(b.why)}`);
        if (finite(b.max) && v > b.max + TOLERANCE)
            return refusal(what, rule('max'), 422, `${b.field} ${v} is above its max ${b.max}${quoted(b.why)}`);
        if (b.maxSpeed !== undefined) {
            const speed = plain(record?.speeds) && record.speeds[b.field] !== undefined ? record.speeds[b.field] : record?.speed;
            if (!finite(speed))
                return refusal(what, rule('maxSpeed'), 422, `${b.field} has a maxSpeed of ${b.maxSpeed}, and the command names no speed for it (speed, or speeds.${b.field})`);
            if (speed > b.maxSpeed + TOLERANCE)
                return refusal(what, rule('maxSpeed'), 422, `${b.field} at speed ${speed} is above its maxSpeed ${b.maxSpeed}${quoted(b.why)}`);
        }
        if (b.maxRate !== undefined) {
            const from = last(b.field);
            if (!from || from.unknown || !finite(from.v))
                return refusal(what, rule('maxRate'), 409, `${b.field} has a maxRate of ${b.maxRate} a second, and its last value is unknown (no state read back, a lost link, or a state unknown), so the change cannot be judged; read the state first`);
            const dt = Math.max(0, now - from.at) / 1000, change = Math.abs(v - from.v);
            if (change > b.maxRate * dt + TOLERANCE)
                return refusal(what, rule('maxRate'), 422, `${b.field} from ${from.v} to ${v} in ${Math.round(dt * 1000)} ms is above its maxRate ${b.maxRate} a second${quoted(b.why)}`);
        }
    }
    return null;
}

/**
 * Why `record` on `channel` is refused by one of `interlocks` (unitInterlocksOf), or null. An interlock guards its
 * channel's commands (those of its `verbs`, or every one; a command with no verb is never outside the list) that meet
 * its `when` (a command that does not set the field of `when` is not guarded). Each requirement reads the last known
 * state of its unit's channel: `stateOf(unitKey, channelId)` → `{ record, at }` or null. A state that is absent, says
 * `status: unknown`, lacks the field, or is older than `maxAgeMs` is unknown, and unknown refuses: it never admits.
 * A support table is the one exception, as a clearance rule is (unit-buses.js `whenAlone: 'move'`): a channel its poses
 * name that is not open here at all lets the command pass, and the table pushes `{ rule, away }` on `unchecked` (an
 * array the caller gives) for the caller to record first. A channel that is open and unknown still refuses.
 */
export function interlockRefusal(interlocks, channel, record, { stateOf = () => null, now = 0, unchecked = null } = {}) {
    const what = record?.verb ? String(record.verb).slice(0, 60) : 'a command';
    for (const il of interlocks ?? []) {
        if (il.channel !== channel?.id)
            continue;
        if (il.verbs && record?.verb && !il.verbs.includes(record.verb))
            continue;
        if (il.when && !meets(il.when, commandedValue(record, il.when.field)))
            continue;
        if (il.support) {
            const no = supportRefusal(il, what, { stateOf, now, unchecked });
            if (no)
                return no;
            continue;
        }
        for (const r of il.requires) {
            const place = `${r.uid ?? r.unit}.${r.channel}.${r.field}`, s = stateOf(r.unit, r.channel), v = s ? stateValue(s.record, r.field) : undefined;
            const op = opOf(r), need = opText(op, r[op]);
            const unknown = !s ? `nothing read from ${r.uid ?? r.unit}.${r.channel} here (not open on this host, or its link was lost)`
                : s.record?.status === 'unknown' ? `${r.uid ?? r.unit}.${r.channel} says its state is unknown`
                    : v === undefined ? `its last state does not say ${r.field}`
                        : r.maxAgeMs !== undefined && now - s.at > r.maxAgeMs ? `its last state is ${Math.round(now - s.at)} ms old, over its maxAgeMs ${r.maxAgeMs}`
                            : null;
            if (unknown)
                return refusal(what, `interlock.${il.name}`, 409, `interlock ${il.name}: ${place} is unknown (${unknown}), and it must be ${need}${quoted(il.why)}`);
            if (!meets(r, v))
                return refusal(what, `interlock.${il.name}`, 409, `interlock ${il.name}: ${place} is ${JSON.stringify(v)}, and it must be ${need}${quoted(il.why)}`);
        }
    }
    return null;
}

/**
 * The interlocks of `interlocks` that stop `channel`'s motion now (`stops: true`): those whose requirements do not
 * hold on the last known states, unknown included, as interlockRefusal judges them. A gate sends the channel's safing
 * stop for each one that was not already tripped: a light curtain broken while an arm moves stops the arm, as the
 * safety relay of a cell does, not only its next command. → [{ name, text }].
 */
export function interlockTrips(interlocks, channel, { stateOf = () => null, now = 0 } = {}) {
    const out = [];
    for (const il of interlocks ?? []) {
        if (!il.stops || il.channel !== channel?.id)
            continue;
        const { verbs: _v, when: _w, ...always } = il, no = interlockRefusal([always], channel, {}, { stateOf, now });
        if (no)
            out.push({ name: il.name, text: no.text });
    }
    return out;
}

/** The fields of `channel`'s bounds that a command sets, with their values: what a gate keeps as the last commanded. */
export const boundedValues = (channel, record) => (channel?.bounds ?? []).map(b => [b.field, commandedValue(record, b.field)]).filter(([, v]) => finite(v));

/** Why a definition's `support` cannot be read: [] when it can. `channels`: the definition's channels (their joint maps). */
export function supportProblems(support, { channels = [] } = {}) {
    if (support === undefined)
        return [];
    if (!plain(support))
        return ['support is { name, channel, payload, maxAgeMs, poses, why }'];
    const out = [], at = `support ${typeof support.name === 'string' ? support.name : ''}`.trim();
    const byId = new Map(channels.map(c => [c.id, c]));
    const extra = Object.keys(support).filter(k => !SUPPORT_KEYS.has(k));
    if (extra.length)
        out.push(`${at}: ${extra.join(', ')} is not a field of a support table`);
    if (typeof support.name !== 'string' || !NAME.test(support.name))
        out.push(`${at}: name is lowercase words with hyphens`);
    if (!byId.has(support.channel))
        out.push(`${at}: channel names the channel it guards, a channel of this device, not ${JSON.stringify(support.channel)}`);
    if (support.verbs !== undefined && !(Array.isArray(support.verbs) && support.verbs.length && support.verbs.every(v => typeof v === 'string' && v)))
        out.push(`${at}: verbs is a list of the verbs it guards`);
    const p = support.payload;
    if (!plain(p) || !byId.has(p.channel) || p.channel === support.channel || ![p.left, p.right].every(f => typeof f === 'string' && FIELD.test(f)))
        out.push(`${at}: payload is { channel, left, right }: another channel of this device, and the fields of its state that say each hand's load in kg`);
    if (!(finite(support.maxAgeMs) && support.maxAgeMs > 0))
        out.push(`${at}: maxAgeMs is how old a read-back may be, a number of ms above 0`);
    if (typeof support.why !== 'string' || !support.why.trim())
        out.push(`${at}: why says what it prevents; the refusal quotes it`);
    if (!Array.isArray(support.poses) || !support.poses.length)
        return [...out, `${at}: poses lists one or more poses`];
    const names = new Set();
    for (const [i, pose] of support.poses.entries()) {
        const pat = `${at}: pose ${plain(pose) && typeof pose.name === 'string' ? pose.name : i}`;
        if (!plain(pose) || typeof pose.name !== 'string' || !pose.name.trim() || names.has(pose.name)) {
            out.push(`${pat}: a pose is { name, joints, max_kg } with a name of its own`);
            continue;
        }
        names.add(pose.name);
        if (!plain(pose.max_kg) || !HANDS.every(h => finite(pose.max_kg[h]) && pose.max_kg[h] >= 0) || Object.keys(pose.max_kg).some(k => !HANDS.includes(k)))
            out.push(`${pat}: max_kg is { left, right, both }, each a number of kg, 0 or more`);
        if (!plain(pose.joints) || !Object.keys(pose.joints).length) {
            out.push(`${pat}: joints names the windows of one or more channels`);
            continue;
        }
        for (const [ch, js] of Object.entries(pose.joints)) {
            const map = byId.get(ch)?.joints;
            if (!Array.isArray(map) || ch === support.channel || ch === p?.channel || !plain(js)) {
                out.push(`${pat}: ${ch} is not another channel of this device with a joint map`);
                continue;
            }
            for (const [j, w] of Object.entries(js))
                if (!map.some(m => m.name === j))
                    out.push(`${pat}: ${ch} has no joint ${j}`);
                else if (!(Array.isArray(w) && w.length === 2 && w.every(finite) && w[0] <= w[1]))
                    out.push(`${pat}: ${ch}.${j} is a window [lo, hi] in the joint map's units`);
        }
    }
    return out;
}

/** Whether point `p` lies in the triangle a, b, c (its edges included). */
function inTriangle(p, a, b, c) {
    const side = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
    const d = [side(a, b, p), side(b, c, p), side(c, a, p)];
    return !(d.some(x => x < -TOLERANCE) && d.some(x => x > TOLERANCE));
}
/** Whether the hands' loads (kg) lie in the hull of nothing held, the left hand's most, the right's, and half the both-hands' most in each. */
function loadAllowed(left, right, m) {
    const o = [0, 0], l = [m.left, 0], r = [0, m.right], b = [m.both / 2, m.both / 2], p = [left, right];
    return inTriangle(p, o, l, r) || inTriangle(p, o, l, b) || inTriangle(p, o, b, r);
}
const kg = v => `${Math.round(v * 1000) / 1000} kg`;

/**
 * Why a command (`what`) is refused by the support table of `il` (unitInterlocksOf), or null. It reads the last state
 * of the unit's payload channel and of each channel a pose names. Unknown refuses: no session here, a state `unknown`,
 * a read-back older than maxAgeMs, a joint it does not read (or a pinned one), a hand's load not declared.
 */
function supportRefusal(il, what, { stateOf, now, unchecked }) {
    const t = il.support, place = ch => `${il.uid}.${ch}`;
    const no = why => refusal(what, `support.${il.name}`, 409, `support ${il.name}: ${why}${quoted(il.why)}`);
    // The legs drive alone: with a bus of the table's poses not open here, neither the pose nor the load can be judged.
    const away = [...new Set(t.poses.flatMap(pose => Object.keys(pose.joints)))].filter(ch => !stateOf(il.unit, ch));
    if (away.length && unchecked) {
        unchecked.push({ rule: `support.${il.name}`, away });
        return null;
    }
    const p = stateOf(il.unit, t.payload.channel), loads = {};
    if (!p || p.record?.status === 'unknown')
        return no(`the payload held is unknown (${!p ? `nothing read from ${place(t.payload.channel)} here: no session holds it, or it closed` : `${place(t.payload.channel)} says nothing is declared`}); declare each hand's load, 0 when it holds nothing`);
    for (const hand of ['left', 'right']) {
        const v = stateValue(p.record, t.payload[hand]);
        if (!finite(v) || v < 0)
            return no(`the ${hand} hand's load is unknown (${place(t.payload.channel)} does not say ${t.payload[hand]} as a number of kg, 0 or more); declare it, 0 when it holds nothing`);
        loads[hand] = v;
    }
    const channels = [...new Set(t.poses.flatMap(pose => Object.keys(pose.joints)))], read = {};
    for (const ch of channels) {
        const s = stateOf(il.unit, ch);
        const unknown = !s ? `nothing read from ${place(ch)} here (not open on this host, or its link was lost)`
            : s.record?.status === 'unknown' ? `${place(ch)} says its state is unknown`
                : now - s.at > t.maxAgeMs ? `its last read-back is ${Math.round(now - s.at)} ms old, over the table's maxAgeMs ${t.maxAgeMs}`
                    : null;
        if (unknown)
            return no(`the pose is unknown: ${unknown}`);
        const pinned = new Set(Array.isArray(s.record.disabled) ? s.record.disabled : []);
        for (const j of new Set(t.poses.flatMap(pose => Object.keys(pose.joints[ch] ?? {})))) {
            const v = stateValue(s.record, j);
            if (!finite(v) || pinned.has(j))
                return no(`the pose is unknown: ${place(ch)} does not read ${j}${pinned.has(j) ? ' (its value is a pin, not a reading)' : ''}`);
        }
        read[ch] = s.record;
    }
    const outside = pose => Object.entries(pose.joints).flatMap(([ch, js]) => Object.entries(js)
        .filter(([j, [lo, hi]]) => { const v = stateValue(read[ch], j); return v < lo || v > hi; })
        .map(([j, [lo, hi]]) => `${ch}.${j} ${stateValue(read[ch], j)} is not in ${lo}..${hi}`));
    const inside = t.poses.filter(pose => !outside(pose).length);
    if (!inside.length) {
        const near = t.poses.map(pose => ({ pose, out: outside(pose) })).sort((a, b) => a.out.length - b.out.length)[0];
        return no(`the pose is in no pose of the table (${t.poses.map(x => x.name).join(', ')}); nearest is ${near.pose.name}, where ${near.out.join(', ')}`);
    }
    if (inside.some(pose => loadAllowed(loads.left, loads.right, pose.max_kg)))
        return null;
    const allows = inside.map(pose => `${pose.name}: left hand ${kg(pose.max_kg.left)}, right hand ${kg(pose.max_kg.right)}, both hands ${kg(pose.max_kg.both)}`).join('; ');
    return no(`the payload (left hand ${kg(loads.left)}, right hand ${kg(loads.right)}) is more than the pose allows (${allows})`);
}
