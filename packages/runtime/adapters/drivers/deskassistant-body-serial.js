/**
 * The DeskAssistant body port over a serial port: JSON lines both ways (world/protocols/deskassistant-body.js), to
 * the board that answers: UpperBody-001's `base` board (USB port 1; Centaur-001) or DeskAssistant-002's `desk`
 * controller. It runs in a page (Web Serial) and on the local host on a named port (local-host/devices.mjs
 * HOST_SERIAL_DRIVERS). Records follow docs/devices.md (format json-records, dialect deskassistant-body):
 *   command  base: { verb: status | led | lamp | audio | stop, r?, g?, b?, warm?, cool?, amp? }
 *            desk: { verb: status | lamp | leds | stop, level?, talk?, lamp?, mute?, sleep? }
 *   state, event, ack, reply as the board sends them
 *
 * Safety:
 * - The driver identifies the board before anything else: it asks for a state line and closes a port whose answer
 *   names neither board. A board takes only its own verbs.
 * - A command that turns an output on (lamp above 0, an LED, the amplifier) needs the session armed, and arming needs
 *   an explicit confirmation for this exact unit. An output off, status and stop need no arming.
 * - The base board's 8 W lamp cap is checked here with the firmware's own rule before the line is sent; the firmware
 *   checks it again. A refusal is a recorded note with `refused`, and nothing is sent.
 * - Every command is recorded before it is sent. One command at a time; the driver waits for its ack or reply and
 *   retries nothing. No answer is a note `{ unknown }`: what the board did is unknown.
 * - stop sends the board's outputs off (base: lamp and amplifier; desk: lamp), and disarms. It never throws.
 * - Close sends nothing: the board keeps its outputs. A lost link records `state: unknown`.
 */
import { safetyError } from '../../../domain/world/errors.js';
import { BOARDS, commandLine, parseLine, safe, VERBS } from '../../../domain/world/protocols/deskassistant-body.js';
import { openSerialBytes } from './serial-bytes.js';
const MAX_LINE = 4096;
/** channel: { baud? (115200: CDC ignores it) }; config: { identifyMs? (2500), timeoutMs? (1000) } */
export async function open({ channel, unit, config = {}, onRecord = () => { }, onLog = () => { }, services = {} }) {
    const record = r => { try {
        onRecord(r);
    }
    catch (e) {
        onLog('! not recorded: ' + e.message);
    } };
    const timeoutMs = config.timeoutMs ?? channel.timeoutMs ?? 1000, identifyMs = config.identifyMs ?? 2500;
    const link = await openSerialBytes({ baudRate: channel.baud ?? 115200, serial: services.serial });
    const decoder = new TextDecoder();
    let text = '', armed = false, lost = false, closed = false, last = null, waiter = null, queue = Promise.resolve(), board = 'base';
    const state = { status: 'connecting' };
    const take = rec => {
        if (rec.kind === 'state')
            last = rec;
        if (waiter?.wants(rec)) {
            const w = waiter;
            waiter = null;
            clearTimeout(w.timer);
            w.resolve(rec);
        }
    };
    link.onData(chunk => {
        text += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = text.indexOf('\n')) >= 0) {
            const line = text.slice(0, i).replace(/\r$/, '');
            text = text.slice(i + 1);
            if (!line.trim())
                continue;
            const rec = { src: 'device', ...parseLine(line) };
            record(rec);
            take(rec);
        }
        if (text.length > MAX_LINE) {
            onLog(`! dropped ${text.length} bytes with no line end`);
            text = '';
        }
    });
    link.onClose(reason => {
        if (closed)
            return;
        lost = true;
        armed = false;
        state.status = 'disconnected · state unknown';
        if (waiter) {
            clearTimeout(waiter.timer);
            waiter.reject(safetyError(`${reason}; state unknown`));
            waiter = null;
        }
        onLog(`! ${reason}; state unknown`);
        record({ src: 'device', kind: 'state', status: 'unknown' });
    });
    const exclusive = fn => { const run = queue.then(fn, fn); queue = run.catch(() => { }); return run; };
    /** Write one line and wait for what answers it: a state for status, else an ack or a reply. */
    const ask = (r, ms = timeoutMs) => exclusive(() => new Promise((resolve, reject) => {
        if (lost || closed)
            return reject(safetyError('link lost; state unknown'));
        const wants = r.verb === 'status' ? x => x.kind === 'state' : x => x.kind === 'ack' || (x.kind === 'reply' && /^error\b/.test(x.text));
        waiter = { wants, resolve, reject, timer: setTimeout(() => { waiter = null; resolve(null); }, ms) };
        link.write(new TextEncoder().encode(commandLine(r, board) + '\n')).catch(e => { clearTimeout(waiter?.timer); waiter = null; reject(e); });
    }));
    /** A command not sent: recorded with its reason, then thrown. */
    const refuse = (r, reason) => {
        record({ src: 'operator', kind: 'note', text: `refused ${r?.verb}: ${reason}`, verb: r?.verb, refused: reason });
        return safetyError(reason);
    };
    const command = async (r) => {
        const sent = JSON.parse(commandLine(r, board));
        record({ src: 'operator', kind: 'command', ...sent });
        let answer;
        try {
            answer = await ask(r);
        }
        catch (e) {
            record({ src: 'operator', kind: 'note', text: `${r.verb}: ${e.message}`, unknown: { verb: r.verb } });
            throw safetyError(`${r.verb}: ${e.message}; what the body did is unknown`);
        }
        if (!answer) {
            record({ src: 'operator', kind: 'note', text: `${r.verb}: no answer in ${timeoutMs} ms; what the body did is unknown`, unknown: { verb: r.verb } });
            throw safetyError(`${r.verb}: no answer in ${timeoutMs} ms; what the body did is unknown`);
        }
        if (answer.kind === 'reply')
            throw Error(answer.text);
        return answer;
    };
    const session = {
        get status() { return state.status; },
        busy: false,
        get armed() { return armed; },
        /** Arming moves nothing: it lets the session turn outputs on. Needs an explicit confirmation for this exact unit. */
        async arm({ confirmed, unitKey, confirmedUnitKey } = {}) {
            if (!confirmed || !unitKey || unitKey !== confirmedUnitKey)
                throw safetyError('arming needs an explicit confirmation for this exact unit');
            if (lost || closed)
                throw safetyError('link lost; reconnect first');
            armed = true;
            state.status = 'connected · armed';
            onLog(`> armed ${unit?.uid ?? ''}: outputs may be turned on`);
        },
        async send(r) {
            if (!VERBS.includes(r?.verb))
                throw Error(`unknown deskassistant-body verb ${r?.verb} (${VERBS.join(', ')})`);
            if (lost || closed)
                throw safetyError('link lost; state unknown');
            if (r.verb === 'stop')
                return session.stop();
            try {
                commandLine(r, board);
            }
            catch (e) {
                throw refuse(r, e.message);
            }
            if (!safe(r, board) && !armed)
                throw refuse(r, 'not armed: arm this unit (explicit confirmation) before turning an output on');
            return command(r);
        },
        /** Safing: the board's outputs off, disarm. Never throws. */
        async stop() {
            armed = false;
            if (closed || lost)
                return;
            for (const r of BOARDS[board].stop)
                await command(r).catch(e => onLog(`! stop: ${e.message}`));
            state.status = `connected · ${BOARDS[board].stopped}`;
        },
        /** A state line now (also recorded). */
        async read() {
            const s = await command({ verb: 'status' });
            return { values: s.values, missing: s.missing ?? [] };
        },
        get last() { return last; },
        async close() {
            if (closed)
                return;
            closed = true;
            if (!lost)
                record({ src: 'operator', kind: 'note', text: 'close: the body keeps its outputs (nothing sent)' });
            await link.close().catch(e => onLog('! close: ' + e.message));
            state.status = 'closed';
        }
    };
    try {
        const first = await ask({ verb: 'status' }, identifyMs);
        if (!first)
            throw safetyError(`no state line from the body port in ${identifyMs} ms: is this the base board's port 1 (body records), or the desk controller's data port?`);
        if (!Object.hasOwn(BOARDS, first.board))
            throw safetyError(`this port answered as board ${first.board ?? 'unnamed'}, not a body port (${Object.keys(BOARDS).join(', ')})`);
        board = first.board;
        onLog(`identified: DeskAssistant body ${first.board} firmware ${first.fw ?? 'unknown'}`);
        state.status = `connected · ${first.status}`;
        return session;
    }
    catch (e) {
        closed = true;
        await link.close().catch(() => { });
        throw e;
    }
}
