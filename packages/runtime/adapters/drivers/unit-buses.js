/**
 * The servo buses of each unit, as one holder has them open: the local host (local-host/devices.mjs), a workbench page
 * (appkit/workbench/devices.js) or the phone (expo-mobile-app's commandagi-robot). A unit's coupled limits across its
 * buses (docs/formats.md § coupled limits; world/protocols/servo.js validateUnitCoupled) name joints of two channels, and
 * one bus's session cannot see the other bus. So every servo-bus session of a unit joins its holder's registry here, and
 * before it sends a goal it asks the registry, which checks the goal against where the other buses' joints are.
 *
 * - Where a joint of another bus is: that session's own view, its last read-back and every goal sent since (the
 *   single-bus rule, servo-bus.js). The check is the same pure check (coupledRefusal) on joints named `<channel>.<joint>`:
 *   the target, and every pose on the way in any order of arrival.
 * - A rule that names a bus that is not open here, has lost its link, or has no position read for a joint, refuses with
 *   "state unknown"; nothing is sent. A holder that has only one bus of a unit can move only the joints that no unit rule
 *   names. The check runs in the session's synchronous step before its write, so two buses cannot both pass on a stale view.
 * - Safing never asks the registry (servo-bus.js: stop and torque off go out whatever the pose).
 */
import { coupledRefusal, ruleChannels, ruleJoints, jointKey } from '../../../domain/world/protocols/servo.js';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** One holder's registry → { join({ unit: { key, coupled }, channel, view }) → member | null, units() }. */
export function unitBuses() {
    /** unit key → { rules, members: Map<channel id, view> } */
    const units = new Map();
    return {
        /**
         * A session of `channel` (its id) of `unit` joins. `unit.coupled` is the unit's rules (streams.js unitCoupledOf);
         * `view()` → { spans: { joint: [lo, hi] }, goals: { joint: position }, known } is where its joints may be now.
         * `whenAlone: 'move'` lets this channel move while a bus a rule names is not open here (the legs must drive without the
         * arms open); the default refuses, state unknown. A bus that is open and has no position read refuses either way.
         * → null when no rule of the unit names this channel; else { refusal(to), leave() }.
         */
        join({ unit, channel, view, whenAlone = 'refuse' }) {
            const rules = (unit?.coupled ?? []).filter(r => ruleChannels(r).includes(channel));
            if (!rules.length)
                return null;
            if (!unit.key)
                throw Error(`${channel}: the unit's coupled limits need its key (<world address>#<uid>) to find its other buses`);
            let u = units.get(unit.key);
            if (u && !same(u.rules, unit.coupled))
                throw Error(`${unit.key}: its buses are open here with other coupled limits; close them, then open again`);
            if (!u)
                units.set(unit.key, u = { rules: unit.coupled, members: new Map() });
            if (u.members.has(channel))
                throw Error(`${unit.key}: ${channel} is already open here`);
            u.members.set(channel, view);
            return {
                /** Goals for this channel ({ joint: position }, after the clamp) → null, or { rule, kind, reason }. */
                refusal(to) {
                    const flat = Object.fromEntries(Object.entries(to).map(([j, v]) => [jointKey(channel, j), v]));
                    for (const rule of rules) {
                        if (!ruleJoints(rule).some(k => k in flat))
                            continue;
                        const away = ruleChannels(rule).filter(c => !u.members.has(c));
                        if (away.length && whenAlone === 'move')
                            continue;
                        if (away.length)
                            return { rule, kind: 'unknown', reason: `state unknown: ${away.join(', ')} ${away.length > 1 ? 'are' : 'is'} not open here, and ${rule.name} depends on it; nothing was sent` };
                        const from = {}, rest = {};
                        for (const c of ruleChannels(rule)) {
                            const v = u.members.get(c)();
                            if (!v.known)
                                continue;
                            for (const [j, s] of Object.entries(v.spans))
                                from[jointKey(c, j)] = s;
                            for (const [j, g] of Object.entries(v.goals))
                                rest[jointKey(c, j)] = g;
                        }
                        const no = coupledRefusal([rule], from, flat, rest);
                        if (no)
                            return no;
                    }
                    return null;
                },
                /** The rules a goal of `to` touches that were NOT checked, a bus they name being closed here and `whenAlone` being 'move': [{ rule, away }]. */
                unchecked(to) {
                    if (whenAlone !== 'move')
                        return [];
                    const flat = Object.fromEntries(Object.entries(to).map(([j, v]) => [jointKey(channel, j), v]));
                    return rules.filter(rule => ruleJoints(rule).some(k => k in flat)).map(rule => ({ rule: rule.name, away: ruleChannels(rule).filter(c => !u.members.has(c)) })).filter(x => x.away.length);
                },
                leave() {
                    u.members.delete(channel);
                    if (!u.members.size)
                        units.delete(unit.key);
                }
            };
        },
        /** The units with a bus open here: [{ key, channels }]. */
        units: () => [...units].map(([key, u]) => ({ key, channels: [...u.members.keys()] }))
    };
}
