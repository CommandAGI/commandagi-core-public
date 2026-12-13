/**
 * Host driver `sdcp-websocket`: a resin printer over the SDCP WebSocket (the Smart Device Control Protocol V3;
 * ELEGOO Saturn 4 Ultra, TCP 3030; packages/domain/world/protocols/sdcp.js).
 *
 * - The printer is named by its MainboardID: the `mainboard` setting, else a UDP discovery probe ("M99999") to the
 *   address the person typed, on the protocol's port 3000. Nothing scans, guesses an address or falls back to another
 *   printer.
 * - `open` reads the printer's attributes and its first status; an answer that is not SDCP refuses the open.
 * - A job starts from a file already on the printer (`{ verb: 'start', file }`): a sliced file is not a program an
 *   upload can carry. Start and resume need the session armed (they move the machine and expose); pause and cancel are
 *   safing and never gated.
 * - `stop` is pause, the safing action that leaves the vat where it stands; `cancel` abandons the job and is its own
 *   command. Nothing retries. A reply is never taken as the machine's state: the next status poll says what it does.
 * - A closed socket or a silent printer loses the link: the state is unknown, nothing reconnects or resends, and only
 *   opening a new session speaks to the printer again.
 */
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import {
    PORT, DISCOVERY_PORT, DISCOVERY_PROBE, WS_PATH, CMDS, CMD_OF_VERB, requestEnvelope, frameOf, parseDiscovery,
    ackProblem, identified, sdcpState
} from '../../../domain/world/protocols/sdcp.js';
import { checkPrintCommand, printCommand, printReply, unknownState } from '../../../domain/world/protocols/printjob.js';
import { createArming } from './arming.mjs';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(3030);

const refuse = (message, extra) => Object.assign(Error(message), extra);
const newId = () => randomBytes(8).toString('hex');

/**
 * The MainboardID from the printer at `host`, by the specification's discovery probe (UDP, "M99999"). The probe is
 * sent only to the address the person named. → { mainboardId, name, machineName, firmwareVersion }
 */
export async function discoverPrinter({ host, port = DISCOVERY_PORT, timeoutMs = 2000 } = {}) {
    if (!host)
        throw refuse('the printer address is required');
    return new Promise((resolve, reject) => {
        const socket = dgram.createSocket('udp4');
        const done = (settle, value) => {
            clearTimeout(timer);
            clearInterval(repeat);
            try {
                socket.close();
            }
            catch { /* already closed */ }
            settle(value);
        };
        const timer = setTimeout(() => done(reject, refuse(`no SDCP printer answered the discovery probe to ${host}:${port} within ${timeoutMs} ms: put its MainboardID in the driver's setting, or check the address`)), timeoutMs);
        timer.unref?.();
        let repeat = null;
        socket.on('error', e => done(reject, refuse(`discovery to ${host}:${port} failed: ${e.message}`)));
        socket.on('message', msg => {
            const found = parseDiscovery(msg.toString('utf8'));
            if (found)
                done(resolve, found);
        });
        socket.bind(0, () => {
            const probe = () => socket.send(Buffer.from(DISCOVERY_PROBE), port, host, e => {
                if (e)
                    done(reject, refuse(`discovery to ${host}:${port} failed: ${e.message}`));
            });
            probe();
            // UDP drops: ask again while the timeout stands.
            repeat = setInterval(probe, Math.max(200, Math.floor(timeoutMs / 3)));
            repeat.unref?.();
        });
    });
}

export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim();
    if (!host)
        throw Error('the printer address is required');
    const port = config.port === undefined || config.port === '' ? PORT : Number(config.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
        throw Error('the printer port is not a TCP port number');
    const requestMs = Number(config.requestMs) > 0 ? Number(config.requestMs) : 5000;
    const pollMs = Number(config.pollMs) >= 0 ? Number(config.pollMs) : 3000;

    let mainboardId = String(config.mainboard ?? '').trim();
    if (!mainboardId) {
        const found = await discoverPrinter({ host });
        mainboardId = found.mainboardId;
        onLog(`discovery: ${found.machineName ?? found.name ?? 'an SDCP printer'} at ${host} · ${mainboardId}`);
    }
    let socket = null, lost = null, closed = false, identity = null, current = 'unknown', lastState = null, timer = null, polling = false;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? 'link lost · state unknown' : s, busy), label: 'printer', minGapMs: 0 });
    const pending = new Map();
    let statusWaiter = null, attributesWaiter = null;

    const label = () => `${identity?.model ?? 'SDCP printer'} · ${current}`;
    const busy = () => current === 'printing' || current === 'paused';

    /** The state record, written only when it changed. */
    function state(record) {
        const key = JSON.stringify(record);
        if (key === lastState)
            return false;
        lastState = key;
        current = record.status ?? 'unknown';
        onRecord(record);
        onStatus(label(), busy());
        return true;
    }

    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        for (const p of pending.values()) {
            clearTimeout(p.timer);
            p.reject(refuse(`link lost: ${reason}; what the printer did is unknown`, { status: 502 }));
        }
        pending.clear();
        statusWaiter?.reject(refuse(`link lost: ${reason}`, { status: 502 }));
        statusWaiter = null;
        attributesWaiter?.reject(refuse(`link lost: ${reason}`, { status: 502 }));
        attributesWaiter = null;
        state(unknownState());
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        try {
            socket?.close();
        }
        catch { /* already closed */ }
    }

    function write(text) {
        if (lost)
            throw refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 });
        try {
            socket.send(text);
        }
        catch (e) {
            lose(`the connection failed (${e.message})`);
            throw refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 });
        }
    }

    /** One request; resolves with the printer's answer frame (`Ack`), rejects when none comes in time. */
    function request(cmd, data = {}) {
        if (lost)
            return Promise.reject(refuse(`link lost: ${lost}; reconnect to go on`, { status: 502 }));
        const requestId = newId();
        const answer = new Promise((resolve, reject) => {
            const limit = setTimeout(() => {
                pending.delete(requestId);
                reject(refuse(`no answer to Cmd ${cmd} within ${requestMs} ms; the printer's state is unknown until the next poll`, { status: 502 }));
            }, requestMs);
            limit.unref?.();
            pending.set(requestId, { resolve, reject, timer: limit });
        });
        try {
            write(JSON.stringify(requestEnvelope({ mainboardId, cmd, data, requestId })));
        }
        catch (e) {
            const p = pending.get(requestId);
            if (p) {
                pending.delete(requestId);
                clearTimeout(p.timer);
            }
            return Promise.reject(e);
        }
        return answer;
    }

    /** The next frame of one push kind (status, attributes), or a refusal after `requestMs`. */
    function nextFrame(kind) {
        const read = () => kind === 'status' ? statusWaiter : attributesWaiter;
        const set = w => { if (kind === 'status')
            statusWaiter = w;
        else
            attributesWaiter = w; };
        return new Promise((resolve, reject) => {
            const waiter = {
                resolve: v => { clearTimeout(limit); if (read() === waiter)
                    set(null); resolve(v); },
                reject: e => { clearTimeout(limit); if (read() === waiter)
                    set(null); reject(e); }
            };
            const limit = setTimeout(() => {
                if (read() === waiter)
                    set(null);
                reject(refuse(`no ${kind} frame within ${requestMs} ms; the printer's state is unknown until the next poll`, { status: 502 }));
            }, requestMs);
            limit.unref?.();
            set(waiter);
        });
    }

    try {
        socket = new WebSocket(`ws://${host}:${port}${WS_PATH}`);
        await new Promise((resolve, reject) => {
            const limit = setTimeout(() => {
                try {
                    socket.close();
                }
                catch { /* already closed */ }
                reject(refuse(`the printer at ${host}:${port} did not answer within ${requestMs} ms`));
            }, requestMs);
            limit.unref?.();
            socket.addEventListener('open', () => { clearTimeout(limit); resolve(); }, { once: true });
            socket.addEventListener('error', () => { clearTimeout(limit); reject(refuse(`cannot open ws://${host}:${port}${WS_PATH}: check the address, the port and that the printer is on this network`)); }, { once: true });
        });
    }
    catch (e) {
        closed = true;
        gate.close();
        try {
            socket?.close();
        }
        catch { /* never opened */ }
        throw e;
    }

    socket.addEventListener('message', event => {
        const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
        if (text === 'pong')
            return;
        const frame = frameOf(text);
        if (!frame) {
            onLog(`! a message that is not SDCP: ${String(text).slice(0, 80)}`);
            return;
        }
        if (frame.kind === 'status') {
            const w = statusWaiter;
            statusWaiter = null;
            w?.resolve(frame.status);
            return;
        }
        if (frame.kind === 'attributes') {
            const w = attributesWaiter;
            attributesWaiter = null;
            w?.resolve(frame.attributes);
            return;
        }
        if (frame.kind === 'response') {
            const p = pending.get(frame.requestId);
            if (!p) {
                onLog(`! an answer nobody asked for (request ${String(frame.requestId).slice(0, 40)})`);
                return;
            }
            pending.delete(frame.requestId);
            clearTimeout(p.timer);
            p.resolve(frame);
            return;
        }
        if (frame.kind === 'error') {
            onRecord(printReply(`the printer reports error ${frame.errorCode ?? 'unknown'}`));
            onLog(`! the printer reports error ${frame.errorCode ?? 'unknown'}`);
            return;
        }
        if (frame.kind === 'notice')
            onLog(`printer notice: ${String(frame.message ?? '').slice(0, 200)}`);
    });
    socket.addEventListener('close', () => lose('the connection closed'));
    socket.addEventListener('error', () => lose('the connection failed'));

    // The printer's own identity and first state: an answer that is not SDCP, or none, refuses the open.
    try {
        const wait = nextFrame('attributes');
        request(CMDS.attributes).catch(() => { });
        identity = identified(await wait);
    }
    catch (e) {
        closed = true;
        gate.close();
        try {
            socket.close();
        }
        catch { /* already closed */ }
        throw Error(`not an SDCP printer at ${host}:${port}: ${e.message}`);
    }
    onLog(identity.text);

    async function readStatus() {
        const wait = nextFrame('status');
        // The answer's Ack says nothing new: the status frame is the state.
        request(CMDS.status).catch(() => { });
        return wait;
    }

    async function pollOnce() {
        if (lost || closed || polling)
            return;
        polling = true;
        try {
            state(sdcpState(await readStatus()));
        }
        catch (e) {
            if (!lost && !closed && state(unknownState()))
                onLog(`! ${e.message}`);
        }
        finally {
            polling = false;
        }
    }

    async function command(cmd, verb, file) {
        onRecord(printCommand({ verb, ...(file ? { file } : {}) }));
        let answer;
        try {
            answer = await request(cmd, cmd === CMDS.start ? { Filename: file, StartLayer: 0 } : {});
        }
        catch (e) {
            onRecord(printReply(e.message));
            await pollOnce();
            throw e;
        }
        const problem = ackProblem(cmd, answer.ack);
        onRecord(printReply(problem ?? 'accepted by the printer'));
        await pollOnce();
        if (problem)
            throw refuse(problem, { status: 422 });
        return { text: `${verb}: accepted by the printer · awaiting its own state` };
    }

    const session = {
        get status() { return lost ? 'link lost · state unknown' : label(); },
        get busy() { return busy(); },
        get armed() { return gate.armed; },
        identity,
        async send(record) {
            if (record?.verb === 'arm')
                return gate.arm(record);
            if (record?.verb === 'disarm') {
                const changed = gate.disarm('by the person');
                return { armed: false, changed };
            }
            const cmd = checkPrintCommand(record), scmd = CMD_OF_VERB[cmd.verb];
            if (!scmd)
                throw refuse(`${cmd.verb} is not an SDCP command: the printer takes start (a file already on it), pause, resume and cancel`, { status: 422 });
            if (cmd.verb === 'start' && !cmd.file)
                throw refuse('start names the file already on the printer (its FileList name, for example /local/part.ctb)', { status: 422 });
            if (cmd.verb === 'start' && (cmd.file.length > 200 || /[\u0000-\u001f]/.test(cmd.file)))
                throw refuse('the file name is not a name the printer can be asked for', { status: 422 });
            const go = () => command(scmd, cmd.verb, cmd.verb === 'start' ? cmd.file : undefined);
            // Pause and cancel stop exposure: safing, always allowed. Start and resume move the machine and expose.
            return cmd.verb === 'start' || cmd.verb === 'resume' ? gate.act(go) : go();
        },
        /** The safing action: pause, sent once. Never throws; says when nothing was sent. */
        async stop() {
            gate.disarm('stop');
            await pollOnce();
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); the printer's state is unknown — use its own stop button` };
            if (current !== 'printing' && current !== 'unknown')
                return { stopped: true, status: `${label()}; nothing sent` };
            try {
                await command(CMDS.pause, 'pause');
                return { stopped: true, status: 'pause: accepted by the printer · awaiting its own state' };
            }
            catch (e) {
                onLog(`! pause failed: ${e.message}`);
                return { stopped: false, status: `pause failed: ${e.message}; printer state unknown until the next poll` };
            }
        },
        async close() {
            closed = true;
            if (timer)
                clearInterval(timer);
            gate.close();
            for (const p of pending.values()) {
                clearTimeout(p.timer);
                p.reject(refuse('session closed', { status: 502 }));
            }
            pending.clear();
            statusWaiter?.reject(refuse('session closed', { status: 502 }));
            statusWaiter = null;
            attributesWaiter?.reject(refuse('session closed', { status: 502 }));
            attributesWaiter = null;
            try {
                socket?.close();
            }
            catch { /* already closed */ }
        }
    };
    await pollOnce();
    if (pollMs > 0) {
        timer = setInterval(() => { void pollOnce(); }, pollMs);
        timer.unref?.();
    }
    return session;
}
