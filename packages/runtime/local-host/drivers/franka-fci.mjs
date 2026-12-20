/**
 * Host driver `franka-fci`: a Franka Research 3 through the Franka Control Interface, as libfranka 0.21.3 speaks it
 * (research interface version 10; framing and the motion generator in packages/domain/world/protocols/franka-fci.js,
 * which cites the headers). Format `franka-fci`, transport `fci`.
 *
 * - Open: TCP to the Control unit's port 1337, a UDP port bound here and named in Connect, as libfranka's Network does.
 *   A robot that answers Connect with "incompatible library version" refuses the open and names its version. The open
 *   waits for the first RobotState.
 * - State: the robot sends RobotState at 1 kHz. The driver writes a state record (the robot's mode, the joint angles by
 *   the channel's joint names, the error flags) only when it changes, at most every `recordEveryMs` (250 ms).
 * - The session opens disarmed; arming (./arming.mjs) moves nothing and sends nothing.
 * - A joint move: checked against the channel (every joint named, inside its declared range, speed and acceleration
 *   at most limits.speed and limits.acceleration; refused, never clamped), recorded, then one Move (joint impedance,
 *   joint position generator, libfranka's default deviations). The driver answers every RobotState with the
 *   RobotCommand for its message_id, sampling a minimum-jerk trajectory at that message_id, then sends
 *   motion_generation_finished until the robot's generator is idle. The robot's Move response is the ack or the reply;
 *   it says the generator finished, never "the arm got there": where the joints are is the next state record.
 * - Safing (stop, disarm, protective-stop, torque off) is never gated: recorded, disarmed, StopMove sent once. FCI has
 *   no protective stop and no torque off; the reply says so. Brakes, power and the user stop are the robot's external
 *   enabling and stop devices and Desk, not FCI.
 * - A lost link (the TCP connection closes or errors, no RobotState for `stateTimeoutMs`, a malformed packet, a send
 *   that fails): one state record `unknown`, disarm, both sockets closed. Nothing reconnects or resends.
 *
 * Real-time limit, plainly: FCI expects each RobotCommand within about 500 µs of its RobotState, and round trip plus
 * computation under 1 ms (frankarobotics.github.io/docs, troubleshooting), which libfranka meets on a PREEMPT_RT
 * kernel at the highest thread priority. Node has neither: its event loop, garbage collector and timers give no
 * bound. The robot counts missed commands (control_command_success_rate, recorded with each move's ack) and aborts the
 * motion with "communication constraints violation" after too many. Because every command is sampled at its state's
 * message_id, a missed packet does not shift the trajectory, but this driver cannot promise FCI's timing. It has run
 * only against a software fake (verified: loopback), never a Control unit.
 */
import net from 'node:net';
import dgram from 'node:dgram';
import { COMMAND, COMMAND_NAMES, COMMAND_PORT, VERSION, LIBFRANKA, MOVE_STATUS, ROBOT_MODE, GENERATOR_MODE, CONTROLLER_MODE, encodeConnect, encodeJointPositionMove, encodeEmpty, encodeJointCommand, splitMessages, decodeResponse, decodeRobotState, jointMoveFor, planJointMove } from '../../../domain/world/protocols/franka-fci.js';
import { createArming } from './arming.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(COMMAND_PORT);
const refuse = (message, extra) => Object.assign(Error(message), extra);
const LOST = 'link lost · state unknown';
const OWN_STOP = 'stop the arm with its own external enabling device or emergency stop';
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
function connect(host, port, timeoutMs) {
    if (typeof host !== 'string' || !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        return Promise.reject(Error('the Control unit address must be a host name or IP address'));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return Promise.reject(Error('port must be 1..65535'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const timer = setTimeout(() => { socket.destroy(); reject(Error(`no connection to ${host}:${port} within ${timeoutMs} ms`)); }, timeoutMs);
        socket.once('connect', () => { clearTimeout(timer); socket.setNoDelay(true); socket.setKeepAlive(true, 1000); resolve(socket); });
        // network.cpp says the same on a refused connection.
        socket.once('error', e => { clearTimeout(timer); reject(Error(e.code === 'ECONNREFUSED' ? `the Control unit at ${host}:${port} refused the connection: install the FCI feature or enable FCI mode in Desk` : `cannot reach ${host}:${port}: ${e.code ?? e.message}`)); });
    });
}
const bound = (socket, port) => new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(port, () => { socket.off('error', reject); resolve(socket.address().port); });
});
const round = v => Math.round(v * 1e4) / 1e4;
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? COMMAND_PORT : Number(config.port);
    if (!host)
        throw Error('the Control unit address is required');
    const names = (channel.joints ?? []).map(j => j.name);
    if (names.length !== 7)
        throw Error(`a Franka arm has 7 joints; channel ${channel.id ?? ''} declares ${names.length}`);
    const responseMs = config.responseMs ?? 3000, stateTimeoutMs = config.stateTimeoutMs ?? 500, recordEveryMs = config.recordEveryMs ?? 250;
    const readGraceMs = resolveReadGraceMs(config.readGraceMs ?? channel.readGraceMs, stateTimeoutMs);
    const socket = await connect(host, port, config.connectTimeoutMs ?? 5000);
    const robotAddress = socket.remoteAddress?.replace(/^::ffff:(?=\d+\.)/i, '');
    const udp = dgram.createSocket(net.isIPv6(robotAddress) ? 'udp6' : 'udp4');
    let udpPort;
    try {
        udpPort = await bound(udp, config.udpPort ?? 0);
    }
    catch (e) {
        socket.destroy();
        throw Error(`cannot bind a UDP port for the robot's state: ${e.message}`);
    }
    let buffer = new Uint8Array(0), nextId = 0, lost = null, closed = false, inGrace = false, opened = false, watchdog = null;
    let state = null, lastId = -1, lastAt = 0, robotPeer = null, lastKey = '', lastRecordAt = -Infinity, motion = null, firstState = null, strangers = 0;
    const pending = new Map();
    const statusOf = s => (lost ? LOST : inGrace ? `${s} · read grace` : s);
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(statusOf(s), busy), idleMs: config.idleMs, label: 'arm', minGapMs: 0, perMinute: Infinity });
    function shut() {
        clearInterval(watchdog);
        socket.destroy();
        try {
            udp.close();
        }
        catch { /* already closed */ }
    }
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        inGrace = false;
        gate.disarm(`link lost (${reason})`);
        const gone = refuse(`link lost: ${reason}; what the robot did is unknown`, { status: 502 });
        for (const p of pending.values()) {
            clearTimeout(p.timer);
            p.reject(gone);
        }
        pending.clear();
        firstState?.reject(gone);
        if (motion && !motion.settled) {
            motion.settled = true;
            motion.reject(gone);
        }
        shut();
        if (!opened)
            return;
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus(LOST, false);
    }
    /** One request; `onResponse` keeps it open for a Move, which answers "motion started" and then its end. */
    function request(command, bytes, commandId, { onResponse, timeoutMs = responseMs } = {}) {
        return new Promise((resolve, reject) => {
            if (lost)
                return reject(refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 }));
            const timer = onResponse ? null : setTimeout(() => lose(`no answer to ${COMMAND_NAMES[command]} within ${timeoutMs} ms`), timeoutMs);
            timer?.unref?.();
            pending.set(commandId, { command, resolve, reject, timer, onResponse });
            socket.write(bytes);
        });
    }
    socket.on('data', chunk => {
        const next = new Uint8Array(buffer.length + chunk.length);
        next.set(buffer);
        next.set(chunk, buffer.length);
        let split;
        try {
            split = splitMessages(next);
        }
        catch (e) {
            return lose(e.message);
        }
        buffer = split.rest;
        for (const m of split.messages) {
            const p = pending.get(m.commandId);
            if (!p) {
                onLog(`an answer to command ${m.commandId} that nothing waits for (${COMMAND_NAMES[m.command] ?? m.command}); ignored`);
                continue;
            }
            if (m.command !== p.command)
                return lose(`command ${m.commandId} was ${COMMAND_NAMES[p.command]}, the answer is ${COMMAND_NAMES[m.command] ?? m.command}`);
            let r;
            try {
                r = decodeResponse(m.command, m.payload);
            }
            catch (e) {
                return lose(`malformed ${COMMAND_NAMES[m.command]} response: ${e.message}`);
            }
            if (p.onResponse && p.onResponse(r) === 'open')
                continue;
            pending.delete(m.commandId);
            clearTimeout(p.timer);
            p.resolve(r);
        }
    });
    socket.on('error', e => lose(`socket error ${e.code ?? e.message}`));
    socket.on('close', () => lose('the Control unit closed the connection'));
    udp.on('error', e => lose(`UDP error ${e.code ?? e.message}`));
    function command(s, q, finished) {
        udp.send(encodeJointCommand(s.message_id, q, finished), robotPeer.port, robotPeer.address, e => { if (e)
            lose(`UDP send failed: ${e.code ?? e.message}`); });
    }
    /** The motion generator's step for one RobotState: at most one RobotCommand, for that state's message_id. */
    function step(s) {
        if (!motion || !['starting', 'running', 'finishing'].includes(motion.phase))
            return;
        const running = s.motion_generator_mode === GENERATOR_MODE.JOINT_POSITION && s.controller_mode === CONTROLLER_MODE.JOINT_IMPEDANCE;
        if (motion.phase === 'starting') {
            if (!running)
                return;
            // libfranka's generators start from q_d, the pose the robot's own controller holds.
            motion.plan = planJointMove({ from: s.q_d, to: motion.target, speed: motion.speed, acceleration: motion.acceleration, jerk: motion.jerk });
            motion.startId = s.message_id;
            motion.phase = 'running';
        }
        if (motion.phase === 'running') {
            // As libfranka's throwOnMotionError: the robot left the motion; its Move response says why.
            if (!running || s.robot_mode !== ROBOT_MODE.MOVE) {
                motion.phase = 'aborted';
                return onLog(`the robot left the motion (${s.robotModeName}); waiting for its Move response`);
            }
            motion.rate = Math.min(motion.rate, s.control_command_success_rate);
            const t = s.message_id - motion.startId, done = t >= motion.plan.durationMs;
            if (done)
                motion.phase = 'finishing';
            return command(s, motion.plan.at(t), done);
        }
        if (s.motion_generator_mode === GENERATOR_MODE.IDLE) {
            motion.phase = 'finished';
            return;
        }
        command(s, motion.target, true);
    }
    function report(s) {
        const values = Object.fromEntries(names.map((n, i) => [n, round(s.q[i])]));
        const errors = s.errors.length ? { errors: s.errors } : {};
        const key = JSON.stringify([s.robotModeName, values, s.errors]), now = Date.now();
        if (key === lastKey || now - lastRecordAt < recordEveryMs)
            return;
        lastKey = key;
        lastRecordAt = now;
        onRecord({ src: 'device', kind: 'state', status: s.robotModeName, values, ...errors });
    }
    udp.on('message', (msg, rinfo) => {
        if (lost || closed)
            return;
        if (rinfo.address.replace(/^::ffff:(?=\d+\.)/i, '') !== robotAddress) {
            if (strangers++ === 0)
                onLog(`! a UDP packet from ${rinfo.address}, not the Control unit ${robotAddress}; ignored`);
            return;
        }
        let s;
        try {
            s = decodeRobotState(new Uint8Array(msg.buffer, msg.byteOffset, msg.length));
        }
        catch (e) {
            return lose(`malformed RobotState: ${e.message}`);
        }
        // As libfranka's receiveRobotState: only a newer message_id counts.
        if (s.message_id <= lastId)
            return;
        lastId = s.message_id;
        lastAt = Date.now();
        if (inGrace) {
            inGrace = false;
            onLog('RobotState resumed during read grace; outgoing motion re-enabled');
            onStatus(statusOf(gate.status), gate.busy);
        }
        robotPeer = { address: rinfo.address, port: rinfo.port };
        state = s;
        if (firstState) {
            firstState.resolve(s);
            firstState = null;
        }
        step(s);
        if (opened)
            report(s);
    });
    let version;
    try {
        const id = nextId++;
        const r = await request(COMMAND.CONNECT, encodeConnect(id, udpPort), id);
        if (r.status !== 0)
            throw Error(`the robot refused Connect: ${r.statusName} (the robot speaks research interface ${r.version}; this driver speaks ${VERSION}, libfranka ${LIBFRANKA.release})`);
        version = `FCI research interface ${r.version} (libfranka ${LIBFRANKA.release})`;
        if (!state)
            await new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(Error(`no RobotState on UDP port ${udpPort} within ${responseMs} ms (a firewall here, or the robot cannot reach this computer)`)), responseMs);
                firstState = { resolve: s => { clearTimeout(t); resolve(s); }, reject: e => { clearTimeout(t); reject(e); } };
            });
    }
    catch (e) {
        closed = true;
        shut();
        throw Error(`FCI at ${host}:${port} did not open: ${e.message}`);
    }
    opened = true;
    lastAt = Date.now();
    watchdog = setInterval(() => {
        const elapsed = Date.now() - lastAt;
        if (readGraceMs > 0 && elapsed > stateTimeoutMs && elapsed <= stateTimeoutMs + readGraceMs) {
            if (!inGrace) {
                inGrace = true;
                onLog(`! no RobotState for ${stateTimeoutMs} ms: entering read grace (${readGraceMs} ms); outgoing motion paused (session remains armed)`);
                onStatus(statusOf(gate.status), gate.busy);
            }
        }
        else if (elapsed > stateTimeoutMs + readGraceMs) {
            inGrace = false;
            lose(readGraceMs > 0 ? `no RobotState for ${stateTimeoutMs} ms (read grace ${readGraceMs} ms exceeded)` : `no RobotState for ${stateTimeoutMs} ms`);
        }
    }, Math.max(10, Math.min(100, stateTimeoutMs / 4)));
    watchdog.unref?.();
    onLog(`connected: ${version} · ${state.robotModeName} · disarmed`);
    report(state);
    /** One joint move: Move, the trajectory, then the robot's Move response. */
    function move(plan) {
        return new Promise((resolve, reject) => {
            const id = nextId++;
            motion = { ...plan, id, phase: 'starting', rate: 1, settled: false, resolve, reject };
            const end = r => {
                if (motion?.id !== id || motion.settled)
                    return;
                motion.settled = true;
                if (motion.phase !== 'stopped')
                    motion.phase = 'done';
                const rate = Math.round(motion.rate * 1000) / 1000, why = state?.errors.length ? `; robot errors: ${state.errors.join(', ')}` : '';
                if (r.status === MOVE_STATUS.SUCCESS)
                    onRecord({ src: 'device', kind: 'ack', text: `Move: success: the motion generator finished (lowest control_command_success_rate ${rate}); where the joints are is the robot's state report`, status: r.statusName });
                else
                    onRecord({ src: 'device', kind: 'reply', text: `Move: ${r.statusName}${why}`, status: r.statusName });
                resolve({ status: r.status === MOVE_STATUS.SUCCESS ? 'done' : r.statusName, durationMs: motion.plan?.durationMs ?? null, controlCommandSuccessRate: rate, note: 'the robot\'s Move response; the joints\' position is its own state report' });
            };
            request(COMMAND.MOVE, encodeJointPositionMove(id), id, {
                onResponse: r => {
                    if (r.status === MOVE_STATUS.MOTION_STARTED) {
                        onRecord({ src: 'device', kind: 'reply', text: 'Move: motion started', status: r.statusName });
                        return 'open';
                    }
                    end(r);
                }
            }).catch(e => { if (motion?.id === id && !motion.settled) {
                motion.settled = true;
                reject(e);
            } });
        });
    }
    async function safe(record) {
        const verb = record.verb;
        onRecord({ src: 'operator', kind: 'command', verb, ...(verb === 'torque' ? { on: false } : {}), ...(record.by ? { by: record.by } : {}) });
        gate.disarm(verb);
        if (lost)
            return { stopped: false, reason: `link lost (${lost}); the arm's state is unknown: ${OWN_STOP}` };
        if (motion && ['starting', 'running', 'finishing'].includes(motion.phase))
            motion.phase = 'stopped';
        const notDone = verb === 'protective-stop' ? 'FCI has no protective stop: StopMove ends the motion and the robot holds its pose under its own controller; a protective stop is the robot\'s external enabling device'
            : verb === 'torque' ? 'FCI cannot take torque off: StopMove ends the motion and the robot keeps holding its pose; the brakes and the motor power are Desk\'s and the external enabling and stop devices\'' : null;
        const id = nextId++;
        let r;
        try {
            r = await request(COMMAND.STOP_MOVE, encodeEmpty(COMMAND.STOP_MOVE, id), id);
        }
        catch (e) {
            return { stopped: false, sent: 'StopMove', reason: `${e.message}: ${OWN_STOP}`, ...(notDone ? { notDone } : {}) };
        }
        onRecord({ src: 'device', kind: r.status === 0 ? 'ack' : 'reply', text: `StopMove: ${r.statusName}`, status: r.statusName });
        return { stopped: r.status === 0, sent: 'StopMove', status: r.statusName, ...(notDone ? { notDone } : {}) };
    }
    const session = {
        get status() { return statusOf(gate.status); },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get readGrace() { return inGrace; },
        version,
        async send(record) {
            const verb = record?.verb;
            if (verb === 'stop' || verb === 'disarm' || verb === 'protective-stop' || (verb === 'torque' && record.on === false))
                return safe(record);
            if (lost)
                throw refuse(`link lost: ${lost}; reconnect to go on (nothing is resent)`, { status: 502 });
            if (verb === 'arm') {
                const r = gate.arm(record);
                onRecord({ src: 'operator', kind: 'command', verb: 'arm', ...(record.by ? { by: record.by } : {}) });
                return r;
            }
            if (verb === 'torque')
                throw refuse('FCI cannot turn torque on: the brakes open from Desk', { status: 422 });
            if (verb !== 'joints' && verb !== 'recover')
                throw refuse(`unknown Franka verb ${verb}; use joints, recover, stop, protective-stop, torque off`, { status: 422 });
            return gate.act(async () => {
                if (verb === 'recover') {
                    onRecord({ src: 'operator', kind: 'command', verb: 'recover', ...(record.by ? { by: record.by } : {}) });
                    const id = nextId++;
                    const r = await request(COMMAND.AUTOMATIC_ERROR_RECOVERY, encodeEmpty(COMMAND.AUTOMATIC_ERROR_RECOVERY, id), id);
                    onRecord({ src: 'device', kind: r.status === 0 ? 'ack' : 'reply', text: `AutomaticErrorRecovery: ${r.statusName}`, status: r.statusName });
                    return { status: r.statusName };
                }
                if (inGrace && verb === 'joints')
                    throw refuse(`read grace: no RobotState for ${stateTimeoutMs} ms; outgoing move paused while holding (session remains armed)`, { status: 409 });
                let plan;
                try {
                    plan = jointMoveFor(record, channel);
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                if (state.robot_mode !== ROBOT_MODE.IDLE)
                    throw refuse(`the robot is in ${state.robotModeName}, not idle; a move is not sent`, { status: 409 });
                const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = record;
                onRecord({ src: 'operator', kind: 'command', ...rest, speed: plan.speed, acceleration: plan.acceleration });
                return move(plan);
            });
        },
        /** The safing action: never gated, sent once. */
        stop: () => safe({ verb: 'stop' }),
        async close() {
            closed = true;
            inGrace = false;
            gate.close();
            if (motion && !motion.settled) {
                motion.settled = true;
                motion.reject(refuse('the session closed during the motion; what the robot did is unknown', { status: 502 }));
            }
            for (const p of pending.values())
                clearTimeout(p.timer);
            pending.clear();
            shut();
        }
    };
    return session;
}
