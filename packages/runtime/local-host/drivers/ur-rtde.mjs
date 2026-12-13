/**
 * Host driver `ur-rtde`: a Universal Robots e-Series controller (UR5e, UR7e …). Format `ur-rtde`, framing and
 * citations in packages/domain/world/protocols/ur-rtde.js.
 *
 * - State: RTDE on TCP 30004. Protocol version 2, the controller's version, one output recipe (OUTPUTS there), start.
 *   A state record is written when the joints (to 0.1 mrad), the robot mode, the safety mode, the runtime state or the
 *   safety bits change, at most once per `stateMs` (default 250 ms).
 * - Commands: URScript, one line, on the secondary interface (TCP 30002). Its version message is read on connect. On
 *   e-Series the controller takes URScript there only in remote control mode, and switching to local mode drops the
 *   connection ("Remote Control Via TCP/IP", modified 2025-12-15; cited in the protocol file). The controller sends no
 *   answer to a script: the ack says the bytes went out, never that the arm got there. Its position is the RTDE state.
 * - The session opens disarmed. Arming sends nothing. A move is checked against the channel's bounds (refused, never
 *   clamped), recorded, then written once.
 * - Safing, never gated by arming, each recorded first, sent once, and each disarms: stop → `stopj(a)`;
 *   protective-stop → `protective_stop()`; torque off → the Dashboard Server's `power off` on TCP 29999, as URScript has
 *   no torque-off (its powerdown() turns off the controller too).
 * - Lost link (either socket closes or errors, no RTDE data within `dataTimeoutMs`, a malformed frame): one state
 *   record `unknown`, disarm, both sockets closed. Nothing reconnects or resends.
 */
import net from 'node:net';
import * as ur from '../../../domain/world/protocols/ur-rtde.js';
import { createArming } from './arming.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(ur.RTDE_PORT);
const refuse = (message, extra) => Object.assign(Error(message), extra);
const LOST = 'link lost · state unknown';
const ESTOP = 'use the arm\'s own emergency stop (the teach pendant\'s red button)';
const portOf = (v, fallback) => v === undefined || v === '' ? fallback : Number(v);
function connect(host, port, timeoutMs) {
    if (typeof host !== 'string' || !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        return Promise.reject(Error('the controller address must be a host name or IP address'));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return Promise.reject(Error('port must be 1..65535'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const timer = setTimeout(() => { socket.destroy(); reject(Error(`no connection to ${host}:${port} within ${timeoutMs} ms`)); }, timeoutMs);
        socket.once('connect', () => { clearTimeout(timer); socket.setNoDelay(true); socket.setKeepAlive(true, 10000); resolve(socket); });
        socket.once('error', e => { clearTimeout(timer); reject(Error(`cannot reach ${host}:${port}: ${e.code ?? e.message}`)); });
    });
}
const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
const round = (x, step) => Math.round(x / step) * step;
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim();
    if (!host)
        throw Error('the controller address is required');
    const rtdePort = portOf(config.rtdePort, ur.RTDE_PORT), scriptPort = portOf(config.scriptPort, ur.SECONDARY_PORT), dashboardPort = portOf(config.dashboardPort, ur.DASHBOARD_PORT);
    const timeoutMs = config.timeoutMs ?? 3000, connectMs = config.connectTimeoutMs ?? 5000, hz = config.rtdeHz ?? 10;
    const dataTimeoutMs = config.dataTimeoutMs ?? 1000, stateMs = config.stateMs ?? 250;
    const names = (channel.joints ?? []).map((j, i) => j.name ?? `j${i + 1}`);
    if (names.length !== 6)
        throw Error(`the joints channel must declare UR's 6 joints, not ${names.length}`);
    const rtde = await connect(host, rtdePort, connectMs);
    let script;
    try {
        script = await connect(host, scriptPort, connectMs);
    }
    catch (e) {
        rtde.destroy();
        throw e;
    }
    let lost = null, closed = false, started = false, recipe = null, waiter = null, watchdog = null;
    let rtdeBuf = new Uint8Array(0), scriptBuf = new Uint8Array(0), versionWaiter = null, secondaryVersion = null;
    let lastData = 0, lastKey = '', lastEmit = -Infinity, moving = false, inFlight = null;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? LOST : s, busy), idleMs: config.idleMs, label: 'arm', minGapMs: 0, perMinute: Infinity });
    function shut() {
        clearInterval(watchdog);
        rtde.destroy();
        script.destroy();
    }
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        const fail = refuse(`link lost: ${reason}; what the controller did is unknown`, { status: 502 });
        waiter?.reject(fail);
        versionWaiter?.reject(fail);
        waiter = versionWaiter = null;
        if (!started)
            return shut();
        if (inFlight)
            onRecord({ src: 'operator', kind: 'note', text: `the outcome of "${inFlight}" is unknown: the link was lost while it was sent` });
        else if (moving)
            onRecord({ src: 'operator', kind: 'note', text: 'the arm was moving when the link was lost; where it stopped is unknown' });
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (nothing is resent; reconnect to go on)`);
        onStatus(LOST, false);
        shut();
    }
    function emitState(v, now) {
        const values = Object.fromEntries(names.map((n, i) => [n, round(v.actual_q[i], 1e-4)]));
        const safety = ur.safetyFlags(v.safety_status_bits);
        const key = JSON.stringify([values, v.robot_mode, v.safety_mode, v.runtime_state, v.safety_status_bits]);
        moving = v.actual_qd.some(x => Math.abs(x) > 1e-3);
        if (key === lastKey || now - lastEmit < stateMs)
            return;
        lastKey = key;
        lastEmit = now;
        onRecord({
            src: 'device', kind: 'state', status: ur.ROBOT_MODES[v.robot_mode] ?? `robot mode ${v.robot_mode}`, values,
            velocities: Object.fromEntries(names.map((n, i) => [n, round(v.actual_qd[i], 1e-3)])),
            robotMode: v.robot_mode, safetyMode: v.safety_mode, runtimeState: ur.RUNTIME_STATES[v.runtime_state] ?? v.runtime_state, safety, controllerTime: v.timestamp
        });
    }
    function onPackage({ type, payload }) {
        if (type === ur.RTDE.TEXT_MESSAGE) {
            const m = ur.readTextMessage(payload);
            onLog(`controller ${m.level}: ${m.source}: ${m.message}`);
            if (started)
                onRecord({ src: 'device', kind: 'reply', text: `${m.source}: ${m.message}`, level: m.level });
            return;
        }
        if (type === ur.RTDE.DATA_PACKAGE && started) {
            lastData = Date.now();
            return emitState(ur.decodeData(payload, recipe), lastData);
        }
        if (waiter && type === waiter.type) {
            const w = waiter;
            waiter = null;
            clearTimeout(w.timer);
            return w.resolve(payload);
        }
        throw Error(`unexpected RTDE package type ${type}`);
    }
    rtde.on('data', chunk => {
        try {
            const { packages, rest } = ur.decodeRtde(join(rtdeBuf, chunk));
            rtdeBuf = rest;
            for (const p of packages)
                onPackage(p);
        }
        catch (e) {
            lose(`malformed RTDE: ${e.message}`);
        }
    });
    rtde.on('error', e => lose(`RTDE socket error ${e.code ?? e.message}`));
    rtde.on('close', () => lose('RTDE socket closed'));
    script.on('data', chunk => {
        try {
            const { messages, rest } = ur.decodePrimary(join(scriptBuf, chunk));
            scriptBuf = rest;
            for (const m of messages) {
                const v = ur.readVersionMessage(m);
                if (v && !secondaryVersion) {
                    secondaryVersion = v;
                    versionWaiter?.resolve(v);
                    versionWaiter = null;
                }
            }
        }
        catch (e) {
            lose(`malformed secondary interface message: ${e.message}`);
        }
    });
    script.on('error', e => lose(`secondary interface socket error ${e.code ?? e.message}`));
    script.on('close', () => lose('secondary interface socket closed (on e-Series, also when the arm leaves remote control)'));
    /** One RTDE request and its answer of the same type, during the handshake only. */
    const ask = (type, bytes) => new Promise((resolve, reject) => {
        if (lost)
            return reject(Error(lost));
        const timer = setTimeout(() => lose(`no RTDE answer to package type ${type} within ${timeoutMs} ms`), timeoutMs);
        waiter = { type, resolve, reject, timer };
        rtde.write(bytes);
    });
    let version;
    try {
        const sv = secondaryVersion ?? await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error(`no version message on the secondary interface within ${timeoutMs} ms`)), timeoutMs);
            versionWaiter = { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } };
        });
        if (!ur.readAccepted(await ask(ur.RTDE.REQUEST_PROTOCOL_VERSION, ur.requestProtocolVersion(ur.PROTOCOL_VERSION))))
            throw Error(`the controller refused RTDE protocol version ${ur.PROTOCOL_VERSION}`);
        const cv = ur.readControllerVersion(await ask(ur.RTDE.GET_URCONTROL_VERSION, ur.getControllerVersion()));
        recipe = ur.readRecipe(await ask(ur.RTDE.SETUP_OUTPUTS, ur.setupOutputs(hz, ur.OUTPUTS)), ur.OUTPUTS);
        if (!ur.readAccepted(await ask(ur.RTDE.START, ur.start())))
            throw Error('the controller refused to start RTDE output');
        started = true;
        lastData = Date.now();
        version = `${sv.project} ${sv.major}.${sv.minor}.${sv.bugfix} build ${sv.build} · RTDE ${cv.text}`;
    }
    catch (e) {
        closed = true;
        waiter && clearTimeout(waiter.timer);
        shut();
        throw Error(`not a UR controller at ${host} (RTDE ${rtdePort}, secondary ${scriptPort}): ${e.message}`);
    }
    watchdog = setInterval(() => { if (Date.now() - lastData > dataTimeoutMs)
        lose(`no RTDE data within ${dataTimeoutMs} ms`); }, Math.max(20, Math.floor(dataTimeoutMs / 4)));
    watchdog.unref?.();
    onLog(`identified: ${version} · disarmed`);
    /** Write one script line once; resolves when the socket has handed the bytes on (not when the controller ran it). */
    const writeScript = line => new Promise((resolve, reject) => {
        if (lost)
            return reject(refuse(`link lost: ${lost}`, { status: 502 }));
        script.write(line, e => e ? reject(refuse(`not written: ${e.message}`, { status: 502 })) : resolve());
    });
    const frame = record => { const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = record; return rest; };
    async function safing(record, sent, act) {
        onRecord({ src: 'operator', kind: 'command', ...frame(record) });
        gate.disarm(record.verb === 'torque' ? 'torque off' : record.verb);
        if (lost)
            return { stopped: false, reason: `link lost (${lost}); the arm's state is unknown — ${ESTOP}` };
        try {
            return await act();
        }
        catch (e) {
            onRecord({ src: 'device', kind: 'reply', text: `${sent} not done: ${e.message}` });
            return { stopped: false, reason: `${sent} was not done (${e.message}) — ${ESTOP}` };
        }
    }
    /** The Dashboard Server's `power off`: one connection, one line, its answer read, closed. */
    const powerOff = () => new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port: dashboardPort });
        let text = '', wrote = false;
        const lines = () => text.split('\n').map(l => l.trim()).filter(Boolean);
        const done = (fn, v) => { clearTimeout(timer); socket.destroy(); fn(v); };
        const timer = setTimeout(() => done(reject, Error(`no "${ur.DASHBOARD_POWERING_OFF}" from the Dashboard Server within ${timeoutMs} ms (heard: ${lines().join(' | ') || 'nothing'})`)), timeoutMs);
        socket.once('connect', () => { wrote = true; socket.write(ur.DASHBOARD_POWER_OFF); });
        socket.on('data', c => {
            text += c.toString('utf8');
            const heard = lines();
            if (heard.includes(ur.DASHBOARD_POWERING_OFF))
                done(resolve, heard);
            // The refusal the 29999 article quotes: "Command is not allowed due to safety reasons, please switch robot to Remote Control mode …".
            else if (heard.some(l => l.startsWith('Command is not allowed')))
                done(reject, Error(heard.join(' | ')));
        });
        socket.on('error', e => done(reject, Error(`${wrote ? '' : 'cannot reach '}the Dashboard Server at ${host}:${dashboardPort}: ${e.code ?? e.message}`)));
    });
    const session = {
        get status() { return lost ? LOST : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        version,
        async send(record) {
            if (lost && record?.verb !== 'stop' && record?.verb !== 'protective-stop' && record?.verb !== 'torque' && record?.verb !== 'disarm')
                throw refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 });
            if (record?.verb === 'arm') {
                const r = gate.arm(record);
                onRecord({ src: 'operator', kind: 'command', verb: 'arm', ...(record.by ? { by: record.by } : {}) });
                return { ...r, note: 'armed: nothing was sent; the arm stays where it is' };
            }
            if (record?.verb === 'disarm' || record?.verb === 'stop')
                return session.stop(record);
            if (record?.verb === 'protective-stop') {
                const sent = ur.PROTECTIVE_STOP_LINE.trim();
                return safing(record, sent, async () => {
                    await writeScript(ur.PROTECTIVE_STOP_LINE);
                    onRecord({ src: 'device', kind: 'ack', text: `${sent} written to the secondary interface` });
                    return { stopped: true, sent, note: 'the controller holds in a protective stop until it is unlocked (the pendant, or the Dashboard Server\'s "unlock protective stop")' };
                });
            }
            if (record?.verb === 'torque') {
                if (record.on !== false)
                    throw refuse('torque on is not a verb of this driver: power the arm on at the teach pendant', { status: 422 });
                const sent = ur.DASHBOARD_POWER_OFF.trim();
                return safing(record, sent, async () => {
                    const heard = await powerOff();
                    onRecord({ src: 'device', kind: 'reply', text: heard.join(' | ') });
                    return { stopped: true, sent: `dashboard: ${sent}`, reply: heard.at(-1), note: 'URScript has no torque-off; the Dashboard Server powered off the arm (motors unpowered, brakes engaged). Nothing else was sent' };
                });
            }
            return gate.act(async () => {
                let cmd;
                try {
                    cmd = ur.commandFor(record, channel);
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                onRecord({ src: 'operator', kind: 'command', ...frame(record), speed: cmd.speed, acceleration: cmd.acceleration, script: cmd.line.trim() });
                inFlight = cmd.label;
                try {
                    await writeScript(cmd.line);
                }
                finally {
                    inFlight = null;
                }
                onRecord({ src: 'device', kind: 'ack', text: `${cmd.label}: written to the secondary interface` });
                return { status: 'sent', note: 'the controller does not answer a script; the arm\'s position is its RTDE state' };
            });
        },
        /** The safing stop: never gated, sent once. */
        stop(record = { verb: 'stop' }) {
            const a = Math.max(ur.STOP_ACCELERATION, channel.limits?.acceleration ?? 0), line = ur.stopjLine(a), sent = line.trim();
            return safing({ ...record, verb: record.verb === 'disarm' ? 'disarm' : 'stop' }, sent, async () => {
                await writeScript(line);
                onRecord({ src: 'device', kind: 'ack', text: `${sent} written to the secondary interface` });
                return { stopped: true, sent, note: 'the joints decelerate to zero; stopj is not a safety-rated stop' };
            });
        },
        async close() {
            closed = true;
            gate.close();
            shut();
        }
    };
    return session;
}
