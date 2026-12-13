/**
 * Host driver `bioshake-serial`: a QInstruments BioShake (3000-T, Q1 and the rest of the family) over its RS-232 port,
 * through a USB-serial adapter, on the port the person names (`config.path`). Format `bioshake`; the grammar and its
 * source are packages/domain/world/protocols/bioshake.js (QInstruments' Integration Manual 010.8).
 *
 * - The session opens disarmed, after `version` names a BioShake. A reply that is not a version refuses the open and
 *   nothing else is sent. It then reads the device's own ranges (getShakeMinRpm/MaxRpm, the acceleration and, for a
 *   channel that heats, getTempMin/Max); a channel's `limits.rpm` and `limits.celsius` narrow them.
 * - What the channel declares in `verbs` is what it can do: `temp` for a unit that heats, `lock` and `unlock` for one
 *   with a plate lock (ELM). A verb it does not declare is refused before anything is sent. Without `verbs`, all are
 *   offered.
 * - Shaking, heating, homing and the plate lock need the session armed (./arming.mjs). Each command line is recorded
 *   before it is written, and written once. The device's answer is a reply record; `e` stops the verb there, and the
 *   error list (getErrorList) is read and recorded, because `e` alone also means "does not fit the state now".
 * - After a change the driver reads the state back, as the manual asks (§ 3.1): shake state, speed, temperature, lock.
 *   That read is the state record; the ack never says the shaker reached anything.
 * - The plate lock opens only on a shaker stopped at home (getShakeState 3): read first, else refused, unsent.
 * - `stop` (shakeOff: decelerate, home, lock; then tempOff) and `emergency` (shakeEmergencyOff: at once, anywhere; then
 *   tempOff) are never gated. Each is recorded first, disarms the session, and is written at once, even while another
 *   command waits for its answer (the device answers in order; during a lock move it buffers the stop until the move
 *   ends, under 3 s).
 * - One ordinary command at a time. No answer in time, an answer nobody asked for (boot text after a power cut), or a
 *   port that ends loses the link: `state: unknown`, the session disarms, nothing reconnects or resends; a later command
 *   is refused (502) and a stop says to use the device's own switch.
 */
import * as bs from '../../../domain/world/protocols/bioshake.js';
import { createArming } from './arming.mjs';
import { closeWithin, openHostSerial } from './node-serial.mjs';
export { serialIdentity as identity } from './identity.mjs';
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 422, safety: true, ...extra });
const ms = (v, fallback) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback;
const strip = record => { const { t: _t, seq: _s, kind: _k, src: _src, by: _by, ...rest } = record; return rest; };
const ORDINARY = new Set(['shake', 'shake-for', 'home', 'temp', 'temp-off', 'lock', 'unlock']);
export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {} }) {
    const ackMs = ms(config.ackMs, 2000), slowMs = ms(config.slowMs, 6000), identifyMs = ms(config.identifyMs, 3000);
    const declared = Array.isArray(channel.verbs) ? channel.verbs : null;
    const can = verb => !declared || declared.includes(verb);
    const shakes = can('shake') || can('shake-for') || can('home'), heats = can('temp') || can('temp-off'), elm = can('lock') || can('unlock');
    const port = await openHostSerial({ channel, config: { ...config, baud: bs.SERIAL.baudRate }, services });
    const decoder = new TextDecoder();
    let rx = '', lost = null, closed = false, chain = Promise.resolve(), busy = false, last = null, lastKey = null;
    const pending = [];
    const statusOf = s => lost ? 'link lost · state unknown' : `${s}${last?.status ? ` · ${last.status}` : ''}`;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, b) => onStatus(statusOf(s), b), idleMs: config.idleMs, label: 'shaker', minGapMs: 0, perMinute: Infinity });
    const say = () => onStatus(statusOf(gate.status), busy);
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        for (const p of pending.splice(0)) {
            clearTimeout(p.timer);
            p.reject(refuse(`link lost: ${reason}; what the shaker did with ${p.name} is unknown`, { status: 502 }));
        }
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (open a new session to go on; nothing is resent)`);
        onLink('lost');
        say();
        void closeWithin(port, { onStuck: onLog });
    }
    port.onData(bytes => {
        rx += decoder.decode(bytes, { stream: true });
        for (let i; (i = rx.indexOf('\n')) >= 0;) {
            const text = rx.slice(0, i).replace(/\r$/, '');
            rx = rx.slice(i + 1);
            if (!text.trim())
                continue;
            const p = pending.shift();
            if (!p)
                return lose(`an answer nobody asked for: "${text.slice(0, 80)}" (a reset or a power cut prints boot text)`);
            clearTimeout(p.timer);
            p.resolve(text);
        }
    });
    port.onClose(reason => lose(reason ?? 'port ended'));
    /** Write one line now and wait for its answer, which comes after the answers owed before it. */
    function exchange(name, value, timeoutMs, { quiet = false } = {}) {
        if (lost)
            return Promise.reject(refuse(`link lost: ${lost}; open a new session to go on`, { status: 502 }));
        const text = bs.line(name, value);
        return new Promise((resolve, reject) => {
            const p = { name, resolve, reject, timer: null };
            // `quiet`: the open's first question, where silence means "not a BioShake", not a lost link.
            p.timer = setTimeout(() => quiet ? (pending.splice(pending.indexOf(p), 1), reject(Error(`no answer within ${timeoutMs} ms`))) : lose(`no answer to ${name} within ${timeoutMs} ms`), timeoutMs);
            p.timer.unref?.();
            pending.push(p);
            port.write(new TextEncoder().encode(text)).catch(e => lose(`the write of ${name} failed (${e.message})`));
        }).then(bs.parseReply);
    }
    /** One ordinary exchange at a time, in order. */
    const ask = (name, value) => {
        const run = () => exchange(name, value, bs.COMMANDS[name]?.slow || name === 'shakeGoHome' ? slowMs : ackMs);
        const p = chain.then(run, run);
        chain = p.catch(() => { });
        return p;
    };
    const number = async name => { const r = await ask(name); return r.kind === 'value' && r.number !== undefined ? r.number : null; };
    let identity;
    try {
        const said = await exchange('version', undefined, identifyMs, { quiet: true });
        identity = bs.parseVersion(said.text ?? said.kind);
        if (!identity)
            throw Error(`version answered "${String(said.text ?? said.kind).slice(0, 80)}"`);
        identity.serial = (await ask('getSerial')).text ?? null;
    }
    catch (e) {
        closed = true;
        for (const p of pending.splice(0))
            clearTimeout(p.timer);
        await closeWithin(port, { onStuck: onLog });
        throw Error(`not a BioShake on ${config.path ?? 'the lent port'}: ${e.message}; nothing else was sent`);
    }
    const ranges = {
        rpm: bs.narrow(shakes ? [await number('getShakeMinRpm'), await number('getShakeMaxRpm')] : [], channel.limits?.rpm),
        accel: shakes ? [await number('getShakeAccelerationMin'), await number('getShakeAccelerationMax')] : [],
        celsius: bs.narrow(heats ? [await number('getTempMin'), await number('getTempMax')] : [], channel.limits?.celsius)
    };
    onLog(`identified: ${identity.model} v${identity.firmware}, serial ${identity.serial} · speed ${ranges.rpm.join('..')} rpm${heats ? ` · ${ranges.celsius.join('..')} °C` : ''} · disarmed`);
    onRecord({ src: 'device', kind: 'state', status: 'connected', identity: `${identity.model} v${identity.firmware}`, serial: identity.serial, ranges });
    /** The state, read back: shake state and speeds, temperature, the lock. Each read is recorded as a query. */
    async function readState(why) {
        const ask1 = async name => { onRecord({ src: 'operator', kind: 'command', line: name, check: why }); const r = await ask(name); onRecord({ src: 'device', kind: 'reply', line: name, text: r.text ?? r.kind }); return r; };
        const state = { src: 'device', kind: 'state' };
        if (shakes) {
            const s = await ask1('getShakeState');
            state.shake = { state: s.number ?? null, actualRpm: (await ask1('getShakeActualSpeed')).number ?? null, targetRpm: (await ask1('getShakeTargetSpeed')).number ?? null };
            state.status = s.number === undefined ? `answered ${s.text ?? s.kind}` : bs.shakeState(s.number);
        }
        if (heats) {
            const on = await ask1('getTempState');
            state.temp = { on: on.number === 1, actual: (await ask1('getTempActual')).number ?? null, target: (await ask1('getTempTarget')).number ?? null };
            state.status ??= state.temp.on ? 'heating' : 'idle';
        }
        if (elm) {
            const e = await ask1('getElmState');
            state.lock = e.number === undefined ? `answered ${e.text ?? e.kind}` : bs.elmState(e.number);
        }
        const key = JSON.stringify(state);
        last = state;
        if (key !== lastKey)
            onRecord(state);
        lastKey = key;
        say();
        return state;
    }
    await readState('open');
    /** Read the error list after an `e`: each code is an error event; an empty list says the command did not fit the state. */
    async function errorsAfter(name) {
        onRecord({ src: 'operator', kind: 'command', line: 'getErrorList', check: 'error-list', after: name });
        const r = await ask('getErrorList');
        onRecord({ src: 'device', kind: 'reply', line: 'getErrorList', text: r.text ?? r.kind });
        let codes;
        try {
            codes = bs.parseErrorList(r.text ?? '');
        }
        catch (e) {
            return [String(r.text ?? r.kind)];
        }
        for (const code of codes)
            onRecord({ src: 'device', kind: 'event', event: 'error', code, text: bs.describeError(code), after: name });
        return codes.map(c => `${c} ${bs.describeError(c)}`);
    }
    /** The lines of one verb, each recorded before it is written; the first answer that is not `ok` ends it. */
    async function lines(record, list) {
        const replies = [];
        for (const text of list) {
            const [, name, value] = /^([A-Za-z]+)(-?\d+)?\r$/.exec(text);
            onRecord({ src: 'operator', kind: 'command', ...strip(record), line: text.replace(/\r$/, '') });
            const r = await ask(name, value === undefined ? undefined : Number(value));
            onRecord({ src: 'device', kind: 'reply', line: text.replace(/\r$/, ''), text: r.text ?? r.kind });
            replies.push(r);
            if (r.kind === 'unknown')
                return { status: 'error', note: `the shaker does not know ${name} (${r.text}): this model has no such command; nothing after it was sent` };
            if (r.kind === 'error') {
                const errors = await errorsAfter(name);
                return { status: 'error', errors, note: errors.length ? `the shaker answered e to ${name} and lists ${errors.join('; ')}: reset it at the device once the cause is gone` : `the shaker answered e to ${name}: it does not fit its state now (already shaking, the plate lock open, no speed set, or eco mode); nothing after it was sent` };
            }
        }
        return { status: 'sent' };
    }
    async function verb(record) {
        const v = record.verb;
        if (v === 'shake' || v === 'shake-for')
            return lines(record, bs.shakeLines({ rpm: Number(record.rpm), seconds: v === 'shake-for' ? Number(record.seconds) : undefined, accelSeconds: record.accelSeconds === undefined ? undefined : Number(record.accelSeconds) }, { range: ranges.rpm, accel: ranges.accel }));
        if (v === 'home')
            return lines(record, [bs.line('shakeGoHome')]);
        if (v === 'temp')
            return lines(record, bs.tempLines(Number(record.celsius), { range: ranges.celsius }));
        if (v === 'temp-off')
            return lines(record, [bs.line('tempOff')]);
        if (v === 'lock')
            return lines(record, [bs.line('setElmLockPos')]);
        // unlock: the manual opens the lock only on a shaker at home; a lock opened elsewhere moves the plate.
        onRecord({ src: 'operator', kind: 'command', line: 'getShakeState', check: 'before-unlock' });
        const s = await ask('getShakeState');
        onRecord({ src: 'device', kind: 'reply', line: 'getShakeState', text: s.text ?? s.kind });
        if (s.number !== bs.HOME)
            throw refuse(`the plate lock opens only with the shaker stopped at home (getShakeState 3); it reports ${s.number === undefined ? s.text ?? s.kind : `${s.number} (${bs.shakeState(s.number)})`}: not sent`, { status: 409 });
        return lines(record, [bs.line('setElmUnlockPos')]);
    }
    async function stop(kind) {
        onRecord({ src: 'operator', kind: 'command', verb: kind });
        gate.disarm(kind);
        if (lost)
            return { stopped: false, reason: `link lost (${lost}); the shaker's state is unknown: use its own power switch` };
        const names = [...(shakes ? [kind === 'emergency' ? 'shakeEmergencyOff' : 'shakeOff'] : []), ...(heats ? ['tempOff'] : [])];
        const answers = names.map(name => {
            onRecord({ src: 'operator', kind: 'command', verb: kind, line: name });
            return exchange(name, undefined, slowMs).then(r => { onRecord({ src: 'device', kind: 'reply', line: name, text: r.text ?? r.kind }); return [name, r.text ?? r.kind]; }, e => [name, `no answer: ${e.message}`]);
        });
        const replies = Object.fromEntries(await Promise.all(answers));
        if (lost)
            return { stopped: true, replies, note: `the stop was written; the link was lost before every answer came (${lost}), so the shaker's state is unknown` };
        await readState('after-stop').catch(e => onLog(`! state not read after the stop: ${e.message}`));
        const odd = Object.entries(replies).filter(([, t]) => t !== 'ok');
        return { stopped: true, replies, ...(odd.length ? { note: `${odd.map(([n, t]) => `${n} answered ${t}`).join('; ')} (e on a shaker already stopped means only that)` } : {}) };
    }
    return {
        get status() { return statusOf(gate.status); },
        get busy() { return busy; },
        get armed() { return gate.armed; },
        identity,
        async send(record = {}) {
            const v = record.verb;
            if (v === 'arm')
                return gate.arm(record);
            if (v === 'disarm')
                return { armed: false, changed: gate.disarm(`by ${record.by ?? 'the person'}`) };
            if (v === 'stop')
                return stop('stop');
            if (v === 'emergency' || v === 'estop')
                return stop('emergency');
            if (lost)
                throw refuse(`link lost: ${lost}; open a new session to go on`, { status: 502 });
            if (v === 'read') {
                onRecord({ src: 'operator', kind: 'command', verb: 'read' });
                return { status: 'answered', state: strip(await readState('read')) };
            }
            if (!ORDINARY.has(v))
                throw refuse(`${String(v).slice(0, 40)} is not a verb of this channel (shake, shake-for, home, temp, temp-off, lock, unlock, read, stop, emergency): nothing was sent`);
            if (!can(v))
                throw refuse(`${v}: this channel does not declare it (its verbs: ${declared.join(', ')}): nothing was sent`);
            return gate.act(async () => {
                busy = true;
                say();
                try {
                    const out = await verb(record);
                    const state = await readState('read-back');
                    return { ...out, state: strip(state) };
                }
                finally {
                    busy = false;
                    say();
                }
            });
        },
        stop: () => stop('stop'),
        async close() {
            closed = true;
            gate.close();
            for (const p of pending.splice(0)) {
                clearTimeout(p.timer);
                p.reject(Error('session closed'));
            }
            await closeWithin(port, { onStuck: onLog });
        }
    };
}
