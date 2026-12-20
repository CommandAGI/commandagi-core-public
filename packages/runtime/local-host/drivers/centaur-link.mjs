/**
 * Host driver `centaur-link-serial`: the Centaur's leg bridge (a Teensy 4.1 that runs the 16 leg and wheel motors) over
 * USB CDC serial, from the Jetson. The link's grammar is domain/world/protocols/centaur-link.js, which the firmware's
 * C++ matches byte for byte (hardware/CommandAGI-Centaur-001/firmware/README.md § the link). Format `centaur-link`.
 *
 * - The session opens disarmed, after the bridge's first STATE frame (no STATE in `identifyMs`: not a leg bridge, and
 *   nothing is sent). A principal with a grant arms it (./arming.mjs): the driver sends ARM, and the bridge enters
 *   motor mode and holds with damping. A bridge that already holds is not sent ARM again; a stopped bridge is not
 *   armed (only a person's reset of the safety relay clears a stop).
 * - Every command is recorded, with its link seq (`linkSeq`), before its frame is sent, and is sent once. What came of
 *   it is the bridge's own answer: an ACK (`ack`: the bridge acted on ARM, STOP or ZERO), a REFUSED (`reply` with the
 *   reason), or for TARGETS a STATE that names it the last accepted target (`ack`). No answer in `ackMs` is a note that
 *   the outcome is unknown. An ack never says that a joint got anywhere: only STATE records say where the joints are.
 * - The channel's declared bounds (`limits.joints` per role, the knee's coupled limit, `minIntervalMs`, `verbs`) refuse
 *   a TARGETS frame before it is sent, as the bridge would (protocols/centaur-link.js admitTargets); the bridge checks
 *   again. Refused, never clamped.
 * - The unit's coupled limits across its buses (`unit.coupled`, docs/formats.md § coupled limits: an arm against a leg) are
 *   held through the holder's registry of the unit's buses (`services.buses`, adapters/drivers/unit-buses.js). The legs'
 *   place there is each joint's last STATE reading, widened to its last accepted target (the joint may be anywhere between
 *   them), in radians. A TARGETS frame that breaks such a limit with the arms where they are is refused before it is
 *   sent; a joint with no reading or a lost link is "state unknown" and refuses too. With an arm bus not open here the
 *   legs still move (they must drive alone): the limit is judged only where both sides are open on one holder.
 * - `stop` (also `estop`, `emergency`) is never gated: it is recorded, disarms the session, and sends STOP, which the
 *   bridge always accepts. The stop latches on the bridge until a person resets the safety relay.
 * - `disarm` and `close` send nothing: 50 ms after its last target the bridge holds with damping (its own rule).
 * - STATE comes 500 times a second; a state record is written when the mode, cause, power, inputs or the missing
 *   motors change, and otherwise at most every `stateMs`.
 * - No STATE for `silentMs`, or a port that ends, is a lost link: `state: unknown`, the session disarms, and
 *   `onLink('lost')`. Commands other than stop are refused from then on: a new session goes on. If STATE comes back,
 *   it is recorded again (`onLink('back')`); nothing reconnects and nothing is resent.
 */
import * as link from '../../../domain/world/protocols/centaur-link.js';
import { createArming } from './arming.mjs';
import { unitBuses } from '../../adapters/drivers/unit-buses.js';
import { closeWithin, openHostSerial } from './node-serial.mjs';
export { serialIdentity as identity } from './identity.mjs';
const refuse = (message, extra) => Object.assign(Error(message), extra);
const ms = (v, fallback) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback;
export const DEFAULT_READ_GRACE_MS = 3000;
const resolveReadGraceMs = (raw, baseSilentMs) => {
    if (raw === false)
        return 0;
    if (raw !== undefined && raw !== null && raw !== '') {
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    }
    return baseSilentMs >= 500 ? DEFAULT_READ_GRACE_MS : 0;
};
const VERB_OF = Object.fromEntries(Object.entries(link.TYPE).map(([k, v]) => [v, k]));
const ARMED = ['holding', 'following'];
const STOPS = ['stop', 'estop', 'emergency'];
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const finite = v => typeof v === 'number' && Number.isFinite(v);
/** A refusal the arming gate or an interlock makes is a conflict with the robot's state (409), as the host reports it. */
const conflict = p => p.catch(e => { if (e.safety && e.status === undefined)
    e.status = 409; throw e; });
const refusalText = r => `${r.joint ? `${r.joint} ` : ''}${r.reason}${finite(r.value) ? ` (value ${r.value}${finite(r.limit) ? `, limit ${r.limit}` : ''})` : ''}`;
export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {} }) {
    const limits = link.centaurLimits(channel);
    const ackMs = ms(channel.ackMs, 250), silentMs = ms(channel.silentMs, 500), stateMs = ms(channel.stateMs, 100), identifyMs = ms(config.identifyMs, 3000);
    const readGraceMs = resolveReadGraceMs(config.readGraceMs ?? channel.readGraceMs, silentMs);
    const port = await openHostSerial({ channel, config, services });
    let rx = new Uint8Array(0), seq = 0, last = null, lastAt = 0, lost = null, silent = false, inGrace = false, ended = false, closed = false;
    let recordedKey = null, recordedAt = -Infinity, lastTargetsAt = -Infinity, dropped = 0, droppedSaid = 0, identified = null;
    const pending = new Map();
    // The last accepted target of each joint (rad), for the unit's limits across its buses.
    const goalOf = {};
    let member = null;
    const statusOf = gateStatus => lost ? (silent || ended ? 'link lost · state unknown' : 'link back · state recorded; commands need a new session') : `${gateStatus}${inGrace ? ' · read grace' : ''} · bridge ${last?.mode ?? 'unknown'}`;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(statusOf(s), busy), idleMs: config.idleMs, label: 'legs', minGapMs: 0, perMinute: Infinity });
    const say = () => onStatus(statusOf(gate.status), gate.busy);
    const nextSeq = () => { const s = seq; seq = (seq + 1) & 0xffff; return s; };
    function settle(linkSeq, outcome) {
        const p = pending.get(linkSeq);
        if (!p)
            return null;
        pending.delete(linkSeq);
        clearTimeout(p.timer);
        p.resolve(outcome);
        return p;
    }
    function recordState(s) {
        const fields = link.centaurState(s);
        const key = JSON.stringify([fields.status, fields.cause, fields.power, fields.inputs, fields.missing]);
        if (key === recordedKey && Date.now() - recordedAt < stateMs)
            return;
        recordedKey = key;
        recordedAt = Date.now();
        onRecord({ src: 'device', kind: 'state', ...fields });
    }
    function onState(payload) {
        if (payload.length !== link.STATE_PAYLOAD)
            return void onLog(`! a STATE frame of ${payload.length} bytes, not ${link.STATE_PAYLOAD}: not recorded`);
        const s = link.decodeState(payload);
        if (!s.mode || !s.cause || !s.power)
            return void onLog('! a STATE frame with a mode, cause or power the link does not define: not recorded');
        last = s;
        lastAt = Date.now();
        if (inGrace) {
            inGrace = false;
            onLog('STATE frames resumed during read grace; outgoing targets re-enabled');
            say();
        }
        identified?.(s);
        if (silent && !ended) {
            silent = false;
            onLink('back');
            onLog('STATE frames again: recorded; this session sends nothing but stop (open a new session to command the legs)');
            recordedKey = null;
            say();
        }
        // The bridge stopped or never armed: the session's arming does not outlive it.
        if (gate.armed && !ARMED.includes(s.mode))
            gate.disarm(`the bridge reports ${s.mode}${s.cause !== 'none' ? ` (${s.cause})` : ''}`);
        for (const [linkSeq, p] of pending)
            if (p.verb === 'targets' && s.lastTargetSeq === linkSeq)
                settle(linkSeq, { outcome: 'accepted' });
        recordState(s);
    }
    function onFrame(f) {
        if (f.type === link.TYPE.state)
            return onState(f.payload);
        if (f.type === link.TYPE.refused && f.payload.length === 12) {
            const r = link.decodeRefused(f.payload), p = settle(r.seq, { outcome: 'refused', text: refusalText(r), refused: r });
            const refused = { joint: r.joint, reason: r.reason, ...(finite(r.value) ? { value: r.value } : {}), ...(finite(r.limit) ? { limit: r.limit } : {}) };
            return void onRecord({ src: 'device', kind: 'reply', ...(p ? { verb: p.verb } : {}), linkSeq: r.seq, text: `refused: ${refusalText(r)}`, refused });
        }
        if (f.type === link.TYPE.ack && f.payload.length === 3) {
            const a = link.decodeAck(f.payload), p = pending.get(a.seq);
            if (p && p.type === a.type)
                settle(a.seq, { outcome: 'acted' });
            return void onRecord({ src: 'device', kind: 'ack', verb: VERB_OF[a.type] ?? `type ${a.type}`, linkSeq: a.seq, text: `the bridge acted on ${(VERB_OF[a.type] ?? `type ${a.type}`).toUpperCase()}; that is not a state` });
        }
        onLog(`! a frame of type 0x${f.type.toString(16)} (${f.payload.length} bytes) that the link does not define from the bridge: ignored`);
    }
    function lose(reason) {
        if (closed || silent)
            return;
        silent = true;
        inGrace = false;
        lost ??= reason;
        gate.disarm(`link lost (${reason})`);
        for (const linkSeq of [...pending.keys()])
            settle(linkSeq, { outcome: 'unknown', reason: 'the link was lost before an answer' });
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLink('lost');
        onLog(`! link lost: ${reason}; state unknown (open a new session to go on; nothing is resent)`);
        say();
    }
    port.onData(chunk => {
        const p = link.parse(concat(rx, chunk));
        rx = p.rest;
        if (p.dropped) {
            dropped += p.dropped;
            if (Date.now() - droppedSaid > 1000) {
                droppedSaid = Date.now();
                onLog(`! ${dropped} bytes that are no frame were dropped so far (bad sync, length or CRC)`);
            }
        }
        for (const f of p.frames)
            onFrame(f);
    });
    port.onClose(reason => {
        if (closed)
            return;
        ended = true;
        if (identified)
            return void identified(null);
        if (silent)
            return void say();
        lose(`the serial port ended (${reason})`);
    });
    // The bridge is identified by its own STATE: until then nothing is sent.
    const first = await new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), identifyMs);
        identified = s => { clearTimeout(timer); resolve(s); };
    });
    identified = null;
    if (!first) {
        closed = true;
        await closeWithin(port, { onStuck: onLog });
        throw Error(`no STATE frame from a Centaur leg bridge within ${identifyMs} ms${config.path ? ` on ${config.path}` : ''}: nothing was sent`);
    }
    // Each side numbers its own frames; a TARGETS frame must be newer than the bridge's last accepted one.
    seq = (first.lastTargetSeq + 1) & 0xffff;
    onLog(`identified: CommandAGI Centaur leg bridge (centaur-link): mode ${first.mode}, power ${first.power}, last target seq ${first.lastTargetSeq} · disarmed`);
    try {
        member = (services.buses ?? unitBuses()).join({ unit, channel: channel.id, view: legView, whenAlone: 'move' });
    }
    catch (e) {
        closed = true;
        await closeWithin(port, { onStuck: onLog });
        throw e;
    }
    const watch = setInterval(() => {
        if (silent || closed)
            return;
        const elapsed = Date.now() - lastAt;
        if (readGraceMs > 0 && elapsed > silentMs && elapsed <= silentMs + readGraceMs) {
            if (!inGrace) {
                inGrace = true;
                onLog(`! no STATE frame for ${silentMs} ms: entering read grace (${readGraceMs} ms); outgoing targets paused (session remains armed)`);
                say();
            }
        }
        else if (elapsed > silentMs + readGraceMs) {
            lose(readGraceMs > 0 ? `no STATE frame for ${silentMs} ms (read grace ${readGraceMs} ms exceeded)` : `no STATE frame for ${silentMs} ms`);
        }
    }, Math.max(10, Math.min(100, silentMs / 4)));
    watch.unref?.();
    /** Send one recorded command's frame once, and wait for what the bridge said about it. */
    async function transmit(verb, bytes, linkSeq, type) {
        const outcome = new Promise(resolve => {
            const timer = setTimeout(() => settle(linkSeq, { outcome: 'unknown', reason: `no answer from the bridge in ${ackMs} ms` }), ackMs);
            timer.unref?.();
            pending.set(linkSeq, { verb, type, resolve, timer });
        });
        port.write(bytes).catch(e => settle(linkSeq, { outcome: 'unknown', reason: `the write failed (${e.message})` }));
        const o = await outcome;
        if (o.outcome === 'unknown')
            onRecord({ src: 'operator', kind: 'note', text: `${verb} (link seq ${linkSeq}): ${o.reason}; whether the bridge acted on it is unknown; not resent`, unknown: { verb, linkSeq } });
        return o;
    }
    const failed = (verb, o) => refuse(o.outcome === 'refused' ? `the bridge refused ${verb}: ${o.text}` : `${verb}: ${o.reason}; whether the bridge acted on it is unknown (not resent)`, { status: o.outcome === 'refused' ? 409 : 504 });
    /** Where the legs may be now, for the unit's limits: { spans, goals, known } (unit-buses.js). Wheels turn about their axis and are left out. */
    function legView() {
        const spans = {}, goals = {};
        let known = !lost && !closed && !!last;
        for (const [i, name] of link.CENTAUR_JOINTS.entries()) {
            if (name.endsWith('_wheel'))
                continue;
            const j = last?.joints[i];
            if (!j || j.age === 255 || !finite(j.q)) {
                known = false;
                continue;
            }
            const g = goalOf[name];
            spans[name] = g === undefined ? [j.q, j.q] : [Math.min(j.q, g), Math.max(j.q, g)];
            goals[name] = g ?? j.q;
        }
        return { spans, goals, known };
    }
    function hipReadings() {
        const out = {};
        for (const leg of link.LEGS) {
            const j = last?.joints[link.CENTAUR_JOINTS.indexOf(`${leg}_hip_pitch`)];
            if (j && j.age !== 255 && finite(j.q))
                out[leg] = j.q;
        }
        return out;
    }
    async function arm(record) {
        const armed = gate.arm(record);
        if (last.mode === 'stopped') {
            gate.disarm('the bridge is stopped');
            throw refuse(`the bridge is stopped (${last.cause}): only a person's reset of the safety relay clears a stop; arming does not`, { safety: true });
        }
        if (ARMED.includes(last.mode)) {
            onRecord({ src: 'operator', kind: 'note', text: `the bridge already holds (STATE: ${last.mode}): no ARM frame sent` });
            return { ...armed, bridge: last.mode };
        }
        const linkSeq = nextSeq();
        onRecord({ src: 'operator', kind: 'command', verb: 'arm', linkSeq, ...(record.by ? { by: record.by } : {}) });
        const o = await transmit('arm', link.arm(linkSeq), linkSeq, link.TYPE.arm);
        if (o.outcome === 'acted')
            return { armed: true, linkSeq, note: 'the bridge acted on ARM: it enters motor mode and holds with damping; its STATE says so' };
        gate.disarm(o.outcome === 'refused' ? `the bridge refused ARM (${o.text})` : 'ARM not answered');
        throw failed('ARM', o);
    }
    async function zeroJoint(record) {
        const j = link.CENTAUR_JOINTS.indexOf(record.joint);
        if (j < 0)
            throw refuse(`zero names one joint of the link: ${link.CENTAUR_JOINTS.join(', ')}`, { status: 422 });
        if (last.mode !== 'disarmed')
            throw refuse(`zero only while the bridge is disarmed; its STATE says ${last.mode}`, { safety: true });
        const linkSeq = nextSeq();
        onRecord({ src: 'operator', kind: 'command', verb: 'zero', joint: record.joint, linkSeq });
        const o = await transmit('zero', link.zero(linkSeq, j), linkSeq, link.TYPE.zero);
        if (o.outcome === 'acted')
            return { status: 'acted', linkSeq, note: 'the bridge acted on ZERO; the joint\'s next readings say where its zero is' };
        throw failed('ZERO', o);
    }
    async function sendTargets(record) {
        if (inGrace)
            throw refuse(`read grace: no STATE frame for ${silentMs} ms; outgoing targets paused while holding (session remains armed)`, { status: 409 });
        if (!ARMED.includes(last.mode))
            throw refuse(`the bridge reports ${last.mode}: targets go only to a bridge that holds or follows`, { safety: true });
        const t = Date.now();
        if (t - lastTargetsAt < limits.minIntervalMs) {
            onRecord({ src: 'operator', kind: 'note', text: `targets refused, not sent: less than ${limits.minIntervalMs} ms after the last TARGETS frame` });
            throw refuse(`targets: too fast (at least ${limits.minIntervalMs} ms apart, the channel's minIntervalMs); not sent`, { status: 429 });
        }
        const a = link.admitTargets(record.joints, limits, hipReadings());
        if (a.refusal) {
            const r = a.refusal, text = `${r.joint ?? 'joints'}${r.field ? `.${r.field}` : ''}: ${r.reason}${finite(r.value) ? ` (value ${r.value}, limit ${r.limit})` : ''}`;
            onRecord({ src: 'operator', kind: 'note', text: `targets refused, not sent: ${text}`, refused: r });
            throw refuse(`targets refused by the declared bounds, not sent: ${text}`, { status: 422 });
        }
        const across = member?.refusal(Object.fromEntries(link.CENTAUR_JOINTS.map((n, i) => [n, a.targets[i].q])));
        if (across) {
            onRecord({ src: 'operator', kind: 'note', text: `targets refused, not sent: ${across.reason}`, refused: { rule: across.rule.name, kind: across.kind } });
            throw refuse(`targets refused by the unit's limits, not sent: ${across.reason}`, { status: 422 });
        }
        const unchecked = member?.unchecked(Object.fromEntries(link.CENTAUR_JOINTS.map((n, i) => [n, a.targets[i].q]))) ?? [];
        if (unchecked.length)
            onRecord({ src: 'operator', kind: 'state', status: 'unknown', text: `the arm limit was NOT checked: ${[...new Set(unchecked.flatMap(x => x.away))].join(', ')} not open here, so ${unchecked.map(x => x.rule).join(', ')} could not be judged; the arms are not known to be clear`, unchecked });
        const linkSeq = nextSeq();
        onRecord({ src: 'operator', kind: 'command', verb: 'targets', linkSeq, joints: Object.fromEntries(link.CENTAUR_JOINTS.map((n, i) => [n, a.targets[i]])) });
        lastTargetsAt = t;
        for (const [i, name] of link.CENTAUR_JOINTS.entries())
            goalOf[name] = a.targets[i].q;
        const o = await transmit('targets', link.targets(linkSeq, a.targets), linkSeq, link.TYPE.targets);
        if (o.outcome === 'accepted') {
            onRecord({ src: 'device', kind: 'ack', verb: 'targets', linkSeq, text: 'STATE names it the last accepted target; where the joints are is in the state records' });
            return { status: 'accepted', linkSeq, note: 'the bridge took the target; where the joints are is its STATE, not this answer' };
        }
        throw failed('TARGETS', o);
    }
    const session = {
        get status() { return statusOf(gate.status); },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get readGrace() { return inGrace; },
        async send(record = {}) {
            const verb = record?.verb;
            if (STOPS.includes(verb))
                return session.stop();
            if (verb === 'disarm') {
                gate.disarm(`disarmed${record.by ? ` by ${record.by}` : ''}`);
                return { armed: false, note: 'no frame sent: the bridge holds with damping 50 ms after its last target (its own rule); stop is the stop' };
            }
            if (!limits.verbs.includes(verb))
                throw refuse(`${verb ?? 'a record with no verb'} is not a verb this channel allows (${limits.verbs.join(', ')})`, { status: 422 });
            if (lost)
                throw refuse(`link lost (${lost}); the robot's state is unknown: open a new session to go on (nothing is resent)`, { status: 502 });
            if (verb === 'arm')
                return conflict(arm(record));
            if (verb === 'zero')
                return conflict(zeroJoint(record));
            return conflict(gate.act(() => sendTargets(record)));
        },
        /** The safing action: never gated, recorded, sent once. */
        async stop() {
            const linkSeq = nextSeq();
            onRecord({ src: 'operator', kind: 'command', verb: 'stop', linkSeq });
            gate.disarm('stop');
            if (ended || closed)
                return { stopped: false, linkSeq, reason: `the serial link has ended (${lost ?? 'closed'}); the robot's state is unknown: use its emergency stop` };
            const o = await transmit('stop', link.stop(linkSeq), linkSeq, link.TYPE.stop);
            if (o.outcome === 'acted')
                return { stopped: true, linkSeq, note: 'the bridge acted on STOP: it latches until a person resets the safety relay; its STATE says stopped' };
            return { stopped: false, linkSeq, reason: `${o.reason}; whether the bridge stopped is unknown: use the robot's emergency stop` };
        },
        async close() {
            closed = true;
            inGrace = false;
            member?.leave();
            clearInterval(watch);
            gate.close();
            for (const linkSeq of [...pending.keys()])
                settle(linkSeq, { outcome: 'unknown', reason: 'the session closed before an answer' });
            await closeWithin(port, { onStuck: text => onRecord({ src: 'operator', kind: 'note', text: `close: ${text}; the bridge's state is unknown` }) });
        }
    };
    return session;
}
