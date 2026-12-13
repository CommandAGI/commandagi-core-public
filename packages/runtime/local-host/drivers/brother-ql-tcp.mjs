/**
 * Host driver `brother-ql-tcp`: a Brother QL label printer over raw TCP 9100 (QL-820NWB; format `brother-ql-raster`,
 * grammar and the label's bytes in packages/domain/world/protocols/brother-ql.js).
 *
 * - `open` asks for the printer's status (`ESC i S`) and refuses to open when what answers is not a QL status.
 * - A record is a label: `{ verb: 'print', lines: ['A01', 'M3 x 10'] }`, or `{ verb: 'status' }`. The printer's own
 *   status says which roll is loaded; the label is laid out on that media's pins, and a job is refused before anything
 *   is sent when the printer reports no media or an error, or when a line does not fit the media.
 * - Printing feeds and cuts paper, so it needs the session armed (./arming.mjs). Every job is recorded with its lines,
 *   media and byte count before the first byte goes out, and sent once.
 * - `stop` is `ESC @`, the printer's own initialize, which also cancels the job in progress (the reference says so); it
 *   is never gated. What the printer then is stays unknown until it reports.
 * - A reply is never taken as the label: the printer sends its own status frames, and the job ends when one says
 *   printing completed or error. No frame in time is `state: unknown`, said plainly — whether the label printed is then
 *   unknown, and nothing resends it.
 * - A closed socket, an unanswered status request, or bytes that are not a status frame lose the link: unknown state,
 *   nothing reconnects or resends.
 */
import { connectBytes } from './tcp.mjs';
import { createArming } from './arming.mjs';
import {
    PORT, STATUS_REQUEST, STATUS_BYTES, parseStatus, mediaOf, checkLabelCommand, labelJob, labelState
} from '../../../domain/world/protocols/brother-ql.js';
import { networkIdentity } from './identity.mjs';
export const identity = networkIdentity(PORT);

const refuse = (message, extra) => Object.assign(Error(message), extra);
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join(' ');

export async function open({ channel = {}, unit = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { } }) {
    const host = String(config.host ?? '').trim(), port = config.port === undefined || config.port === '' ? PORT : Number(config.port);
    if (!host)
        throw refuse('the label printer\'s address is required (its IP on the shop LAN)');
    // How long a job waits for the printer's own "printing completed" before the outcome is called unknown.
    const timeoutMs = Number(config.timeoutMs ?? 60000), replyMs = Number(config.replyMs ?? 5000);
    const transport = await connectBytes({ host, port });
    let lost = null, closed = false, pending = [], buffer = new Uint8Array(0), printer = null;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(lost ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'label printer', minGapMs: 0, perMinute: Infinity });
    const label = () => {
        if (lost)
            return 'link lost · state unknown';
        if (!printer)
            return 'connected · state unknown';
        return `${printer.busy ? 'printing' : printer.errors.length ? 'error' : 'idle'} · ${printer.mediaType === 'none' ? 'no media' : `${printer.mediaWidthMm} mm ${printer.mediaType}`}${printer.errors.length ? ` · ${printer.errors.join(', ')}` : ''}`;
    };
    const state = status => {
        printer = status;
        onRecord(labelState(status));
        onStatus(label(), !!status?.busy);
    };
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        gate.disarm(`link lost (${reason})`);
        for (const p of pending)
            p.reject(refuse(`link lost: ${reason}; what the printer did is unknown`, { status: 502 }));
        pending = [];
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (reconnect to go on; nothing is resent)`);
        onStatus('link lost · state unknown', false);
        transport.close();
    }
    /** One status frame out of the byte stream; bytes that are not one are a fault, not something to skip. */
    function drain() {
        while (!lost && buffer.length) {
            if (buffer.length < 2)
                return;
            if (buffer[0] !== 0x80 || buffer[1] !== 0x20)
                return lose(`the printer sent bytes that are not a status: ${hex(buffer.slice(0, 8))}`);
            if (buffer.length < STATUS_BYTES)
                return;
            const frame = buffer.slice(0, STATUS_BYTES);
            buffer = buffer.slice(STATUS_BYTES);
            let status;
            try {
                status = parseStatus(frame);
            }
            catch (e) {
                return lose(e.message);
            }
            state(status);
            // A waiter that this frame does not answer stays for the next one (a job hears printing before it is done).
            for (const p of [...pending])
                if (p.when(status)) {
                    pending = pending.filter(x => x !== p);
                    clearTimeout(p.timer);
                    p.resolve(status);
                }
        }
    }
    transport.onData(chunk => {
        const next = new Uint8Array(buffer.length + chunk.length);
        next.set(buffer);
        next.set(chunk, buffer.length);
        buffer = next;
        drain();
    });
    transport.onClose(lose);
    /** Wait for a status frame `when(status)` accepts (the next one when no condition is given). */
    function waitStatus(when, ms, what) {
        if (lost)
            return Promise.reject(refuse(`link lost: ${lost}; the printer's state is unknown`, { status: 502 }));
        return new Promise((resolve, reject) => {
            const entry = { when: when ?? (() => true), resolve, reject };
            entry.timer = setTimeout(() => {
                pending = pending.filter(p => p !== entry);
                reject(refuse(`no ${what} from the printer within ${ms} ms`, { status: 504 }));
            }, ms);
            entry.timer.unref?.();
            pending.push(entry);
        });
    }
    async function requestStatus(ms = replyMs) {
        const wait = waitStatus(null, ms, 'status');
        wait.catch(() => { });
        if (lost)
            throw refuse(`link lost: ${lost}; the printer's state is unknown`, { status: 502 });
        transport.write(STATUS_REQUEST);
        // A pulled cable closes no socket: a printer that does not answer its own status request is a lost link.
        return wait.catch(e => {
            if (e.status !== 504)
                throw e;
            lose(e.message);
            throw refuse(`link lost: ${e.message}; the printer's state is unknown`, { status: 502 });
        });
    }
    const session = {
        get status() { return label(); },
        get busy() { return !!printer?.busy; },
        get armed() { return gate.armed; },
        get identity() { return printer ? { model: printer.model } : null; },
        async send(record) {
            if (record?.verb === 'arm')
                return gate.arm(record);
            if (record?.verb === 'disarm') {
                const changed = gate.disarm('by the person');
                return { armed: false, changed };
            }
            const cmd = checkLabelCommand(record);
            if (cmd.verb === 'status') {
                const s = await requestStatus();
                onRecord({ src: 'device', kind: 'reply', text: `${s.model}: ${s.mediaType === 'none' ? 'no media' : `${s.mediaWidthMm} mm ${s.mediaType}`}${s.errors.length ? `, ${s.errors.join(', ')}` : ', no error'}` });
                return { status: label() };
            }
            const go = async () => {
                const now = await requestStatus();
                let media;
                try {
                    media = mediaOf(now);
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                if (!media)
                    throw refuse('the printer holds no media: load a roll, then print', { status: 422 });
                if (now.errors.length)
                    throw refuse(`the printer reports ${now.errors.join(', ')}: clear it, then print`, { status: 422 });
                let job;
                try {
                    job = labelJob(cmd.lines, media, { scale: cmd.scale, copies: cmd.copies, compress: cmd.compress });
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                // The job as it goes out, recorded before the first byte: a reply is never proof it printed.
                onRecord({ src: 'operator', kind: 'command', verb: 'print', lines: cmd.lines, media: { type: media.type, widthMm: media.widthMm, ...(media.lengthMm ? { lengthMm: media.lengthMm } : {}) }, rasterLines: job.rasterLines, copies: cmd.copies, compress: cmd.compress, bytes: job.bytes.length });
                // The job is done when the printer itself says so: printing completed, or an error.
                const wait = waitStatus(s => s.status === 'printing completed' || s.status === 'error', timeoutMs, 'printing-completed or error status');
                wait.catch(() => { });
                transport.write(job.bytes);
                let after;
                try {
                    after = await wait;
                }
                catch (e) {
                    if (lost)
                        throw refuse(`${e.message}; what the printer did is unknown`, { status: 502 });
                    onRecord({ src: 'device', kind: 'note', text: `no printing-completed or error status within ${timeoutMs} ms of a ${job.bytes.length}-byte job; whether the label printed is unknown (nothing resends it)` });
                    onRecord({ src: 'device', kind: 'state', status: 'unknown' });
                    onStatus('unknown · no completion status', false);
                    return { text: `${cmd.copies} label(s) sent; the printer reported nothing back within ${timeoutMs} ms, so whether they printed is unknown` };
                }
                if (after.status === 'error' || after.errors.length) {
                    const why = after.errors.length ? after.errors.join(', ') : 'an error';
                    onRecord({ src: 'device', kind: 'reply', text: `the printer reports ${why} after the job` });
                    throw refuse(`the printer reports ${why}; check the media and the cutter`, { status: 502 });
                }
                onRecord({ src: 'device', kind: 'reply', text: `the printer reports ${after.status}` });
                return { text: `${cmd.lines.join(' / ')} · ${cmd.copies} label(s) · the printer reports ${after.status}` };
            };
            return gate.act(go);
        },
        /** ESC @: the printer's initialize, which cancels the job in progress. Never gated; nothing is retried. */
        async stop() {
            gate.disarm('stop');
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); the printer's state is unknown — use its own button` };
            try {
                transport.write(Uint8Array.of(0x1b, 0x40));
                onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            }
            catch (e) {
                return { stopped: false, status: `stop failed: ${e.message}` };
            }
            try {
                const s = await requestStatus();
                return { stopped: true, status: `cancelled (ESC @); the printer reports ${s.status}` };
            }
            catch {
                return { stopped: true, status: 'cancelled (ESC @); the printer has not reported since, so its state is unknown' };
            }
        },
        async close() {
            closed = true;
            gate.close();
            for (const p of pending) {
                clearTimeout(p.timer);
                p.reject(refuse('session closed', { status: 502 }));
            }
            pending = [];
            transport.close();
        }
    };
    try {
        await requestStatus();
    }
    catch (e) {
        await session.close();
        throw refuse(`the label printer at ${host}:${port} did not answer the status request: ${e.message}`, { status: 502 });
    }
    onLog(`identified: ${printer.model} · ${printer.mediaType === 'none' ? 'no media' : `${printer.mediaWidthMm} mm ${printer.mediaType}`}`);
    onLog(`label printer ${printer.model} at ${host}:${port}: ${label()}`);
    return session;
}
