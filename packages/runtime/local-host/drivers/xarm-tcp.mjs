/**
 * Host driver `xarm-tcp`: a UFACTORY xArm / Lite 6 control box over its private TCP protocol (port 502, framing in
 * packages/domain/world/protocols/xarm.js, as the vendor's xArm-Python-SDK speaks it). Format `xarm-sdk`.
 *
 * - One request in flight; every answer must carry the transaction id and register asked. A timeout, a mismatched
 *   answer or a closed socket poisons the link: the state becomes unknown, nothing reconnects or resends.
 * - The session opens disarmed. Arming (the page under a grant or typed confirmation, or ../control.mjs under a standing
 *   grant) enables the servos, sets position mode and state ready: the arm holds its pose, nothing moves. Arming lapses
 *   after idle minutes (./arming.mjs). The driver records every motion as a command before it sends it, and sends it once.
 * - The gate does not pace discrete machine commands like input streams (docs/devices.md § arming). One at a time
 *   still holds.
 * - stop() is never gated: SET_STATE 4 (the controller stops and drops its queue), then disarms.
 * - The driver polls joint angles and the pose (GET_STATE, GET_ERROR, GET_JOINT_POS) and writes them as state records
 *   only when they change. A reply is the controller's acceptance, never "the arm got there".
 * - Bounds: the channel's `limits` (joint ranges, speed caps) refuse a command before it goes out (protocols/xarm.js).
 */
import net from 'node:net';
import { encodeRequest, decodeResponses, readFp32, stateFlags, requestsFor, toDeg, REG, SLOTS, STATE_NAMES, ARM_REQUESTS, STOP_REQUEST, PORT } from '../../../domain/world/protocols/xarm.js';
import { createArming } from './arming.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(502);
const refuse = (message, extra) => Object.assign(Error(message), extra);
function connect(host, port, timeoutMs) {
    if (typeof host !== 'string' || !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        return Promise.reject(Error('the control box address must be a host name or IP address'));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return Promise.reject(Error('port must be 1..65535'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        const timer = setTimeout(() => { socket.destroy(); reject(Error(`no connection to ${host}:${port} within ${timeoutMs} ms`)); }, timeoutMs);
        socket.once('connect', () => { clearTimeout(timer); socket.setNoDelay(true); socket.setKeepAlive(true, 10000); resolve(socket); });
        socket.once('error', e => { clearTimeout(timer); reject(Error(`cannot reach ${host}:${port}: ${e.code ?? e.message}`)); });
    });
}
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? PORT : Number(config.port);
    if (!host)
        throw Error('the control box address is required');
    const timeoutMs = config.timeoutMs ?? 3000, pollMs = config.pollMs ?? 500, axes = channel.axes ?? 6;
    const socket = await connect(host, port, config.connectTimeoutMs ?? 5000);
    let buffer = new Uint8Array(0), transId = 0, pending = null, chain = Promise.resolve(), lost = null, closed = false, poll = null, last = '';
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'arm', minGapMs: 0, perMinute: Infinity });
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        clearInterval(poll);
        gate.disarm(`link lost (${reason})`);
        pending?.reject(refuse(`link lost: ${reason}; what the controller did is unknown`, { status: 502 }));
        pending = null;
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        socket.destroy();
    }
    socket.on('data', chunk => {
        const next = new Uint8Array(buffer.length + chunk.length);
        next.set(buffer);
        next.set(chunk, buffer.length);
        let decoded;
        try {
            decoded = decodeResponses(next);
        }
        catch (e) {
            return lose(e.message);
        }
        buffer = decoded.rest;
        for (const f of decoded.frames) {
            if (!pending || f.transId !== pending.transId || f.reg !== pending.reg)
                return lose(`unexpected answer (transaction ${f.transId}, register ${f.reg})`);
            const p = pending;
            pending = null;
            clearTimeout(p.timer);
            p.resolve(f);
        }
    });
    socket.on('error', e => lose(`socket error ${e.code ?? e.message}`));
    socket.on('close', () => lose('socket closed'));
    /** One request, one answer, strictly in order. */
    function request(reg, params) {
        const run = () => new Promise((resolve, reject) => {
            if (lost)
                return reject(refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 }));
            transId = transId >= 0xffff ? 1 : transId + 1;
            const timer = setTimeout(() => lose(`no answer to register ${reg} within ${timeoutMs} ms`), timeoutMs);
            timer.unref?.();
            pending = { transId, reg, resolve, reject, timer };
            socket.write(encodeRequest(transId, reg, params));
        });
        const p = chain.then(run, run);
        chain = p.catch(() => { });
        return p;
    }
    // Identify before anything else: the version string (40 bytes of ASCII).
    let version;
    try {
        const v = await request(REG.GET_VERSION, new Uint8Array(0));
        version = new TextDecoder('latin1').decode(v.params).replace(/\0.*$/s, '').trim();
        if (!version)
            throw Error('the controller sent an empty version');
    }
    catch (e) {
        closed = true;
        socket.destroy();
        throw Error(`not an xArm controller at ${host}:${port}: ${e.message}`);
    }
    onLog(`identified: ${version} · disarmed`);
    async function readState() {
        const [st, err, pos] = [await request(REG.GET_STATE, new Uint8Array(0)), await request(REG.GET_ERROR, new Uint8Array(0)), await request(REG.GET_JOINT_POS, new Uint8Array(0))];
        const joints = readFp32(pos.params, SLOTS).slice(0, axes).map(r => Math.round(toDeg(r) * 100) / 100);
        const error = err.params[0] ?? 0, warning = err.params[1] ?? 0;
        const status = error ? `error ${error}` : STATE_NAMES[st.params[0]] ?? `state ${st.params[0]}`;
        const values = Object.fromEntries(joints.map((v, i) => [`j${i + 1}`, v]));
        const key = JSON.stringify([status, warning, values]);
        if (key !== last) {
            last = key;
            onRecord({ src: 'device', kind: 'state', status, values, ...(warning ? { warning } : {}) });
        }
    }
    await readState().catch(e => onLog(`! first status read failed: ${e.message}`));
    poll = setInterval(() => { if (!lost && !pending)
        void readState().catch(() => { }); }, pollMs);
    poll.unref?.();
    /** Send requests only after the command is recorded. The controller's flags come back as replies. */
    async function sendAll(reqs) {
        for (const r of reqs) {
            const answer = await request(r.reg, r.params);
            const flags = stateFlags(answer.state);
            if (flags.error || flags.warning)
                onRecord({ src: 'device', kind: 'reply', text: `${r.label}: controller ${flags.error ? 'error' : 'warning'} flag set` });
        }
        onRecord({ src: 'device', kind: 'ack', text: reqs.map(r => r.label).join(', ') });
    }
    const session = {
        get status() { return lost ? 'link lost · state unknown' : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        version,
        async send(record) {
            if (record?.verb === 'arm') {
                const r = gate.arm(record);
                try {
                    onRecord({ src: 'operator', kind: 'command', verb: 'arm', ...(record.by ? { by: record.by } : {}) });
                    await sendAll(ARM_REQUESTS);
                }
                catch (e) {
                    gate.disarm(`enabling failed: ${e.message}`);
                    throw e;
                }
                return r;
            }
            if (record?.verb === 'disarm' || record?.verb === 'stop')
                return session.stop();
            return gate.act(async () => {
                let reqs;
                try {
                    reqs = requestsFor(record, channel);
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                const { t: _t, seq: _s, kind: _k, src: _src, ...rest } = record;
                onRecord({ src: 'operator', kind: 'command', ...rest });
                await sendAll(reqs);
                return { status: 'sent', note: 'accepted by the controller; the arm\'s position is its own state report' };
            });
        },
        /** The safing action: never gated, sent once. */
        async stop() {
            onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            gate.disarm('stop');
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); the arm's state is unknown — use its emergency stop` };
            await sendAll([STOP_REQUEST]);
            return { stopped: true };
        },
        async close() {
            closed = true;
            clearInterval(poll);
            gate.close();
            socket.destroy();
        }
    };
    return session;
}
