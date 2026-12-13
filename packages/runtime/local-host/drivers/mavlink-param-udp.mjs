/**
 * Host driver `mavlink-param-udp`: an ArduPilot autopilot's parameters over MAVLink 2 on UDP (./mavlink-link.mjs).
 * Format `mavlink-param`, a duplex channel.
 *
 *   { verb: 'get', name } | { verb: 'get', index }   PARAM_REQUEST_READ → the PARAM_VALUE
 *   { verb: 'list' }                                 PARAM_REQUEST_LIST → every PARAM_VALUE the autopilot sends
 *   { verb: 'set', name, value }                     read first, check the bounds, PARAM_SET → the echoed PARAM_VALUE
 *
 * - Every PARAM_VALUE the autopilot sends is a reply { name, value, type, index, count }: what the autopilot says the
 *   parameter is. A set is done when its echo says so; the driver compares and says when the echo differs.
 * - Reads need no arming. A set needs the session armed (./arming.mjs) by a principal with a grant on the unit.
 * - Before a set the driver reads the parameter (its type, and that it exists: ArduPilot ignores a PARAM_SET of a name it
 *   does not have), and the parameters its bounds name. Then the channel's `limits` (protocols/mavlink.js paramRefusal)
 *   refuse it before anything is sent: `writable`, and per parameter `min`, `max`, `equals`, `above`, `disarmed`. The VTOL
 *   declares the fold's pulses there (FOLD_PWM_*, SERVO5_*: the CAD's ends that fold.lua and check-airframe.mjs hold).
 * - Each request is recorded before it is sent and sent once. No answer in time: a note says the value is unknown. A
 *   list that misses some values says which; it does not ask again (the principal may `get` them by index).
 */
import { PARAM_NAME, PARAM_TYPE, AUTOPILOT_COMPONENT, paramRefusal } from '../../../domain/world/protocols/mavlink.js';
import { openLink } from './mavlink-link.mjs';
export { vehicleIdentity as identity } from './mavlink-link.mjs';
import { createArming } from './arming.mjs';
const refuse = (message, extra) => Object.assign(Error(message), extra);
const INT_TYPES = new Set([1, 2, 3, 4, 5, 6]);
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, services = {} }) {
    const limits = channel.limits ?? {}, answerMs = Number(config.answerTimeoutMs ?? 3000), quietMs = Number(config.listQuietMs ?? 2000);
    const conn = await openLink({ config, onRecord, onLog, onStatus, services, what: 'parameters · writes disarmed' });
    const { link } = conn;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(conn.lost() ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'parameter writes', minGapMs: 0, perMinute: Infinity });
    conn.onLost(reason => gate.disarm(`link lost (${reason})`));
    const known = new Map(), waiters = new Set();
    const off = link.on(msg => {
        if (conn.lost() || msg.compid !== AUTOPILOT_COMPONENT || msg.name !== 'PARAM_VALUE')
            return;
        const p = { name: msg.param_id, value: msg.param_value, type: PARAM_TYPE[msg.param_type] ?? `type ${msg.param_type}`, typeId: msg.param_type, index: msg.param_index, count: msg.param_count };
        // An integer parameter travels as a float cast; its value is a whole number.
        if (INT_TYPES.has(msg.param_type))
            p.value = Math.round(p.value);
        known.set(p.name, p);
        onRecord({ src: 'device', kind: 'reply', name: p.name, value: p.value, type: p.type, index: p.index, count: p.count });
        for (const w of [...waiters])
            w(p);
    });
    /** Wait for the PARAM_VALUE `match` accepts. Rejects as unknown after `ms`. */
    const answer = (match, ms, what) => new Promise((resolve, reject) => {
        const end = (fn, v) => { clearTimeout(timer); waiters.delete(w); unhook(); fn(v); };
        const w = p => { if (match(p))
            end(resolve, p); };
        const timer = setTimeout(() => end(reject, refuse(`no PARAM_VALUE for ${what} within ${ms / 1000} s: its value is unknown${what.startsWith('PARAM_SET') ? ', and whether it was set is unknown' : ''}`, { status: 504, unknown: true })), ms);
        timer.unref?.();
        waiters.add(w);
        const unhook = conn.onLost(reason => end(reject, refuse(`link lost (${reason}): the value of ${what} is unknown`, { status: 502, unknown: true })));
    });
    const note = text => onRecord({ src: 'operator', kind: 'note', text });
    async function read(record) {
        conn.check();
        const byName = record.name !== undefined;
        if (byName ? !PARAM_NAME.test(String(record.name)) : !(Number.isInteger(record.index) && record.index >= 0 && record.index < 65535))
            throw refuse('get takes name (A-Z, 0-9, _, 1 to 16 characters) or index', { status: 422 });
        onRecord({ src: 'operator', kind: 'command', verb: 'get', ...(byName ? { name: record.name } : { index: record.index }), ...(record.why ? { why: record.why } : {}) });
        const waiting = answer(p => byName ? p.name === record.name : p.index === record.index, answerMs, byName ? record.name : `index ${record.index}`);
        link.send('PARAM_REQUEST_READ', { ...link.target(), param_id: byName ? record.name : '', param_index: byName ? -1 : record.index });
        try {
            return await waiting;
        }
        catch (e) {
            note(e.message);
            throw e;
        }
    }
    async function list() {
        conn.check();
        onRecord({ src: 'operator', kind: 'command', verb: 'list' });
        const seen = new Set();
        let count = null;
        await new Promise(resolve => {
            let timer = null;
            const quiet = () => { clearTimeout(timer); timer = setTimeout(done, quietMs); timer.unref?.(); };
            const w = p => { seen.add(p.index); count = p.count; quiet(); if (count !== null && seen.size >= count)
                done(); };
            const done = () => { clearTimeout(timer); waiters.delete(w); unhook(); resolve(); };
            waiters.add(w);
            const unhook = conn.onLost(done);
            quiet();
            link.send('PARAM_REQUEST_LIST', link.target());
        });
        const missing = count === null ? null : Array.from({ length: count }, (_, i) => i).filter(i => !seen.has(i));
        if (count === null)
            note(`no PARAM_VALUE came within ${quietMs / 1000} s of the list request: the parameters are unknown`);
        else if (missing.length)
            note(`the list ended with ${missing.length} of ${count} values missing (indices ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ' …' : ''}): they were not asked for again`);
        return { count, received: seen.size, missing };
    }
    async function set(record) {
        const { name, value } = record;
        const basic = paramRefusal(name, value, { writable: limits.writable });
        if (basic)
            throw refuse(basic, { status: 422 });
        const bound = limits.params?.[name] ?? {};
        const current = { [name]: (await read({ name, why: `read before set ${name}` })).value };
        for (const other of [bound.equals, bound.above].filter(Boolean))
            current[other] = (await read({ name: other, why: `${name}'s bound names it` })).value;
        const why = paramRefusal(name, value, limits, { current, armed: link.armed });
        if (why)
            throw refuse(why, { status: 422 });
        const typeId = known.get(name).typeId;
        conn.check();
        onRecord({ src: 'operator', kind: 'command', verb: 'set', name, value });
        const waiting = answer(p => p.name === name, answerMs, `PARAM_SET ${name}`);
        link.send('PARAM_SET', { ...link.target(), param_id: name, param_value: value, param_type: typeId });
        let echo;
        try {
            echo = await waiting;
        }
        catch (e) {
            note(e.message);
            throw e;
        }
        const same = INT_TYPES.has(typeId) ? echo.value === Math.round(value) : Math.fround(echo.value) === Math.fround(value);
        if (!same)
            note(`the autopilot reports ${name} = ${echo.value} after a set to ${value}`);
        return { status: same ? 'set' : 'differs', name, value: echo.value, requested: value, before: current[name], note: 'the value is the autopilot\'s own PARAM_VALUE' };
    }
    return {
        get status() { return conn.lost() ? 'link lost · state unknown' : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        async send(record) {
            switch (record?.verb) {
                case 'arm':
                    conn.check();
                    return gate.arm(record);
                case 'disarm':
                    gate.disarm('disarm');
                    return { armed: false };
                case 'get': {
                    const p = await read(record);
                    return { name: p.name, value: p.value, type: p.type, index: p.index, count: p.count };
                }
                case 'list':
                    return list();
                case 'set':
                    conn.check();
                    return gate.act(() => set(record));
                default:
                    throw refuse(`${record?.verb ?? 'that'} is not a command of this channel (get, list, set)`, { status: 422 });
            }
        },
        /** Nothing is in motion here: stop disarms the writes and sends nothing. */
        async stop() { gate.disarm('stop'); return { stopped: true, note: 'parameter writes disarmed; nothing was sent' }; },
        async close() { off(); gate.close(); conn.close(); }
    };
}
