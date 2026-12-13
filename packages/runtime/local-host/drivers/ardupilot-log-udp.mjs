/**
 * Host driver `ardupilot-log-udp`: an ArduPilot autopilot's dataflash logs (.bin) over MAVLink 2 on UDP
 * (./mavlink-link.mjs; ArduPilot AP_Logger_MAVLinkLogTransfer). Format `ardupilot-bin`, medium bytes: a duplex channel
 * whose output is the logs' bytes, kept as the stream's data.bin.
 *
 *   { verb: 'list' }            LOG_REQUEST_LIST → a reply per LOG_ENTRY { id, size, time_utc }
 *   { verb: 'download', id }    LOG_REQUEST_DATA → LOG_DATA, the bytes in order; then LOG_REQUEST_END
 *
 * - ArduPilot sends no log while it is armed ("Disarm for log download"), so the driver refuses both while the last
 *   heartbeat says armed. Nothing here moves the aircraft, so there is no arming gate.
 * - A download writes the log's bytes in order. A reply { id, at, n, size, complete } says that bytes [at, at + n) of
 *   data.bin are log `id`. Download one log per run to have data.bin be exactly that log.
 * - UDP drops packets. When no LOG_DATA came for `stallMs` and bytes are missing, the driver asks for the rest from the
 *   first gap: a new request, recorded as a command. That is a read, not a physical command. After `stalls` requests
 *   that bring nothing new it stops: the reply says the log is incomplete.
 * - stop() ends a download (LOG_REQUEST_END, recorded first).
 */
import { AUTOPILOT_COMPONENT } from '../../../domain/world/protocols/mavlink.js';
import { openLink } from './mavlink-link.mjs';
export { vehicleIdentity as identity } from './mavlink-link.mjs';
const refuse = (message, extra) => Object.assign(Error(message), extra);
export async function open({ config = {}, onRecord, onBytes = () => { }, onLog = () => { }, onStatus = () => { }, services = {} }) {
    const quietMs = Number(config.listQuietMs ?? 2000), stallMs = Number(config.stallMs ?? 1500), maxStalls = Number(config.stalls ?? 5);
    const maxBytes = Number(config.maxBytes ?? 512 * 1024 * 1024);
    const conn = await openLink({ config, onRecord, onLog, onStatus, services, what: 'logs' });
    const { link } = conn;
    const entries = new Map();
    let written = 0, transfer = null, busy = false;
    const handlers = new Set();
    const off = link.on(msg => { if (!conn.lost() && msg.compid === AUTOPILOT_COMPONENT)
        for (const h of handlers)
            h(msg); });
    const note = text => onRecord({ src: 'operator', kind: 'note', text });
    const cmd = record => onRecord({ src: 'operator', kind: 'command', ...record });
    const disarmed = () => {
        conn.check();
        if (link.armed !== false)
            throw refuse(`ArduPilot sends no log while it is armed; the aircraft is ${link.armed ? 'armed' : 'not known to be disarmed'}`, { status: 409 });
    };
    async function list() {
        disarmed();
        cmd({ verb: 'list' });
        const got = [];
        let total = null;
        await new Promise(resolve => {
            let timer = null;
            const quiet = () => { clearTimeout(timer); timer = setTimeout(done, quietMs); timer.unref?.(); };
            const h = msg => {
                if (msg.name !== 'LOG_ENTRY')
                    return;
                total = msg.num_logs;
                // With no logs ArduPilot answers one entry of zeros.
                if (msg.num_logs > 0 && msg.id > 0) {
                    const e = { id: msg.id, size: msg.size, time_utc: msg.time_utc };
                    entries.set(e.id, e);
                    got.push(e);
                    onRecord({ src: 'device', kind: 'reply', ...e, num_logs: msg.num_logs, last_log_num: msg.last_log_num });
                }
                quiet();
                if (got.length >= total)
                    done();
            };
            const done = () => { clearTimeout(timer); handlers.delete(h); unhook(); resolve(); };
            handlers.add(h);
            const unhook = conn.onLost(done);
            quiet();
            link.send('LOG_REQUEST_LIST', { ...link.target(), start: 0, end: 0xffff });
        });
        if (total === null)
            note(`no LOG_ENTRY came within ${quietMs / 1000} s: the logs are unknown`);
        else if (got.length < total)
            note(`${got.length} of ${total} log entries arrived; the others were not asked for again`);
        return { logs: got, num_logs: total };
    }
    async function download(id) {
        if (!Number.isInteger(id) || id < 1 || id > 0xffff)
            throw refuse('download takes id, a log number from list', { status: 422 });
        if (!entries.has(id))
            await list();
        const entry = entries.get(id);
        if (!entry)
            throw refuse(`the autopilot listed no log ${id}`, { status: 404 });
        if (entry.size > maxBytes)
            throw refuse(`log ${id} is ${entry.size} bytes, above this session's ${maxBytes}`, { status: 413 });
        disarmed();
        const size = entry.size, at = written, chunks = new Map();
        let next = 0, stalls = 0, timer = null, finish;
        const ended = new Promise(r => { finish = r; });
        const request = (ofs, why) => {
            cmd({ verb: why ? 'request-data' : 'download', id, ofs, count: size - ofs, ...(why ? { why } : { size }) });
            link.send('LOG_REQUEST_DATA', { ...link.target(), id, ofs, count: size - ofs });
        };
        const flush = () => {
            while (chunks.has(next)) {
                const c = chunks.get(next);
                chunks.delete(next);
                onBytes(c);
                written += c.length;
                next += c.length;
            }
        };
        const watch = () => { clearTimeout(timer); timer = setTimeout(stalled, stallMs); timer.unref?.(); };
        let progress = 0;
        function stalled() {
            if (next >= size)
                return finish('complete');
            if (next === progress) {
                if (++stalls >= maxStalls)
                    return finish(`no new bytes after ${stalls} requests`);
            }
            else
                stalls = 0;
            progress = next;
            try {
                request(next, `bytes from ${next} did not arrive`);
            }
            catch (e) {
                return finish(e.message);
            }
            watch();
        }
        const h = msg => {
            if (msg.name !== 'LOG_DATA' || msg.id !== id)
                return;
            if (msg.ofs >= next && msg.count > 0 && !chunks.has(msg.ofs)) {
                chunks.set(msg.ofs, msg.data.slice(0, Math.min(msg.count, size - msg.ofs)));
                flush();
            }
            if (next >= size)
                return finish('complete');
            watch();
        };
        transfer = { stop: why => finish(why) };
        handlers.add(h);
        const unhook = conn.onLost(reason => finish(`link lost (${reason})`));
        request(0);
        watch();
        const outcome = await ended;
        clearTimeout(timer);
        handlers.delete(h);
        unhook();
        transfer = null;
        if (!conn.lost()) {
            cmd({ verb: 'end', id });
            try {
                link.send('LOG_REQUEST_END', link.target());
            }
            catch { /* lost meanwhile */ }
        }
        const complete = outcome === 'complete';
        onRecord({ src: 'device', kind: 'reply', id, at, n: next, size, complete });
        if (!complete)
            note(`log ${id}: ${next} of ${size} bytes kept, in order; the rest is missing (${outcome})`);
        return { id, at, n: next, size, complete, ...(complete ? {} : { reason: outcome }) };
    }
    return {
        get status() { return conn.lost() ? 'link lost · state unknown' : busy ? 'logs · downloading' : 'logs'; },
        get busy() { return busy; },
        async send(record) {
            if (busy)
                throw refuse('one log request at a time', { status: 429 });
            busy = true;
            try {
                if (record?.verb === 'list')
                    return await list();
                if (record?.verb === 'download')
                    return await download(record.id);
                throw refuse(`${record?.verb ?? 'that'} is not a command of this channel (list, download)`, { status: 422 });
            }
            finally {
                busy = false;
            }
        },
        async stop() {
            if (!transfer)
                return { stopped: true, note: 'no download was running' };
            transfer.stop('stopped');
            return { stopped: true };
        },
        async close() { transfer?.stop('closed'); off(); conn.close(); }
    };
}
