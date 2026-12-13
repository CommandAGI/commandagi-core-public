/**
 * What every print-server host driver shares (OctoPrint, Moonraker, PrusaLink, Repetier-Server, RepRapFirmware):
 * the server address, one HTTP request with a timeout, and the session that polls state, runs a confirmed job and
 * sends single verbs. Each driver module supplies only its protocol (world/protocols/<name>.js) and wiring.
 *
 * Rules kept here once for all of them:
 * - `run` refuses unless confirmed for the exact unit, and unless the printer's last polled state is `idle`.
 * - Nothing retries a command. The session reports a failed request (reply record + thrown error), and the next poll
 *   says what the printer is doing.
 * - A failed poll writes `{ kind: 'state', status: 'unknown' }`. The session writes a state record only when it changes.
 * - Credentials live in the driver's closure only; errors and log lines carry method, path (no query) and status.
 */
import { checkPrintCommand, printCommand, printReply, uploadName, unknownState } from '../../../domain/world/protocols/printjob.js';
import { createArming } from './arming.mjs';
/** Verbs that move axes, heat or restart motion: only while the session is armed. Pause and cancel always pass (safing). */
const MOTION_VERBS = new Set(['home', 'set', 'resume']);
/** The server's base URL from `config.host` (a name, an address or a URL) and `config.port`. */
export function baseUrl(config, defaultPort) {
    const raw = String(config.host ?? '').trim();
    if (!raw)
        throw Error('enter the server address (host name or IP)');
    const hasScheme = /^https?:\/\//i.test(raw);
    let u;
    try {
        u = new URL(hasScheme ? raw : `http://${raw}`);
    }
    catch {
        throw Error('the server address is not a host name, IP or http(s) URL');
    }
    if (u.username || u.password)
        throw Error('put credentials in their own fields, not in the address');
    if (config.port)
        u.port = String(config.port);
    else if (!u.port && !hasScheme && defaultPort)
        u.port = String(defaultPort);
    return u.origin + u.pathname.replace(/\/+$/, '');
}
const safety = message => Object.assign(Error(message), { safety: true });
const refused = (message, status = 422) => Object.assign(Error(message), { status });
/**
 * One HTTP request: → { status, ok, headers, text, json }. Throws (status 502) only when there was no answer;
 * the message names the method, the path without its query (which may hold a password) and the cause code.
 */
export function httpClient(base, { timeoutMs = 15000, headers: fixed = () => ({}) } = {}) {
    return async function request(method, path, { headers = {}, body, timeoutMs: t } = {}) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), t ?? timeoutMs);
        timer.unref?.();
        try {
            const res = await fetch(base + path, { method, headers: { ...fixed(), ...headers }, body, signal: ctrl.signal });
            const text = await res.text();
            let json = null;
            try {
                json = text ? JSON.parse(text) : null;
            }
            catch { /* not JSON: text stays */ }
            return { status: res.status, ok: res.ok, headers: res.headers, text, json };
        }
        catch (e) {
            const why = ctrl.signal.aborted ? 'timed out' : `no answer${e.cause?.code ? ` (${e.cause.code})` : ''}`;
            throw Object.assign(Error(`${method} ${path.split('?')[0]}: ${why}`), { status: 502, network: true });
        }
        finally {
            clearTimeout(timer);
        }
    };
}
/**
 * The session a print-server driver returns (docs/devices.md § drivers).
 *
 * driver: {
 *   name,                       for messages ("OctoPrint 1.10.2")
 *   poll() → state record       one status read; throws when the server did not answer usefully
 *   start(program, file) → { text, http? }   upload and start; throws (with .http) when refused. `file` is
 *                               uploadName(): the program's own name (run's `name`) or the unit, then the time
 *   place?() → { offset, home, at } | null   the work offset the host holds, read now (admission.js `lineReach`). No
 *                               driver has it unless a read of the host answers for itself: OctoPrint's terminal M114
 *                               answers on no request, so nothing matches an answer to its command
 *   verb(cmd) → { text, http? } one of pause/resume/cancel/home/set; throws when refused
 *   supports?(cmd) → reason | null   refuse a verb/target this server has no request for, before anything is sent
 *   stopVerb?                   the safing verb (default pause)
 *   close?()
 * }
 */
export async function printJobSession({ driver, unit, pollMs = 3000, onRecord, onLog, onStatus }) {
    // Discrete job commands are not an input stream: arming gates them, but the gate does not pace them.
    const gate = createArming({ unitKey: unit?.key ?? unit?.uid, onRecord, onStatus: () => onStatus?.(label(), busy()), label: 'motion', minGapMs: 0 });
    let last = null, status = 'unknown', closed = false, polling = null;
    const busy = () => status === 'printing' || status === 'paused';
    const label = () => `${driver.name} · ${status}`;
    function emit(record) {
        const key = JSON.stringify(record);
        if (key === last)
            return false;
        last = key;
        status = record.status;
        onRecord(record);
        onStatus?.(label(), busy());
        return true;
    }
    const pollOnce = () => polling ??= (async () => {
        await null; // `polling` is assigned before this settles, so `finally` can clear it
        try {
            const record = await driver.poll();
            if (!closed)
                emit(record);
        }
        catch (e) {
            if (!closed && emit(unknownState()))
                onLog(`! ${e.message}; printer state unknown`);
        }
        finally {
            polling = null;
        }
    })();
    /** A poll that starts after whatever just happened (waits out one already in flight). */
    const refresh = async () => { await polling; await pollOnce(); };
    await pollOnce();
    const timer = pollMs > 0 ? setInterval(() => { void pollOnce(); }, pollMs) : null;
    timer?.unref?.();
    async function command(cmd, call) {
        onRecord(printCommand(cmd));
        let answer;
        try {
            answer = await call();
        }
        catch (e) {
            onRecord(printReply(e.message, e.http));
            await refresh();
            throw e;
        }
        onRecord(printReply(answer.text, answer.http));
        await refresh();
        return answer;
    }
    return {
        get status() { return label(); },
        get busy() { return busy(); },
        /** Upload the program and start it as a job. Refuse unless confirmed for this exact unit and the printer is idle. */
        async run(program, { confirmed, unitKey, confirmedUnitKey, name } = {}) {
            if (confirmed !== true || !unitKey || unitKey !== confirmedUnitKey)
                throw safety('confirm the exact target unit before starting a physical job');
            if (typeof program !== 'string' || !program.trim())
                throw refused('the program is empty');
            await refresh();
            if (status !== 'idle')
                throw safety(`${driver.name} reports ${status}; a job is started only on a printer that reports idle`);
            const file = uploadName(unit?.uid, new Date(), name);
            const answer = await command({ verb: 'start', file }, () => driver.start(program, file));
            return { status: `${answer.text} · awaiting the printer's own state`, file };
        },
        /** The host's work offset for the admission gate, or null when it does not say. A failed read is that: the next poll says what the printer does. */
        async place() {
            try {
                return await driver.place?.() ?? null;
            }
            catch (e) {
                onLog(`! work offset not read: ${e.message}`);
                return null;
            }
        },
        /** One command record: pause, resume, cancel, home or set. `start` goes through run (it needs confirmation). */
        get armed() { return gate.armed; },
        async send(record) {
            if (record?.verb === 'arm')
                return gate.arm(record);
            if (record?.verb === 'disarm')
                return { armed: false, changed: gate.disarm('by the person') };
            const cmd = checkPrintCommand(record);
            if (MOTION_VERBS.has(cmd.verb))
                return gate.act(async () => { const why = driver.supports?.(cmd); if (why)
                    throw refused(why); const answer = await command(cmd, () => driver.verb(cmd)); return { text: answer.text }; });
            if (cmd.verb === 'start')
                throw refused('start a job with run: it uploads the program and needs confirmation for the exact unit');
            const why = driver.supports?.(cmd);
            if (why)
                throw refused(why);
            const answer = await command(cmd, () => driver.verb(cmd));
            return { text: answer.text };
        },
        /** The safing action: pause a printing (or unknown) printer. Never throws; says when nothing was sent. */
        async stop() {
            gate.disarm('stop');
            await refresh();
            if (status !== 'printing' && status !== 'unknown')
                return { stopped: true, status: `${driver.name} reports ${status}; nothing sent` };
            const verb = driver.stopVerb ?? 'pause';
            try {
                const answer = await command({ verb }, () => driver.verb({ verb }));
                return { stopped: true, status: `${verb}: ${answer.text} · awaiting the printer's own state` };
            }
            catch (e) {
                onLog(`! ${verb} failed: ${e.message}`);
                return { stopped: false, status: `${verb} failed: ${e.message}; printer state unknown until the next poll` };
            }
        },
        async close() {
            closed = true;
            if (timer)
                clearInterval(timer);
            await polling;
            await driver.close?.();
        }
    };
}
/** A refusal carrying the HTTP status and the server's summarized answer (for reply records). */
export const httpError = (text, http) => Object.assign(Error(text), { http, status: 502 });
