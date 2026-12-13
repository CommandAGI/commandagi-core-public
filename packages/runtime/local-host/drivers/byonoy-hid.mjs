/**
 * Host driver `byonoy-hid`: a Byonoy Absorbance 96 (Automate) plate reader on USB HID, through Linux's hidraw node the
 * person names (`config.path`, ./hidraw.mjs), or the HID link the host lends (`services.hid`: a test's fake at the
 * report edge). Format `byonoy-absorbance`; the reports and their source (PyLabRobot's Byonoy driver at a pinned commit)
 * are packages/domain/world/protocols/byonoy.js.
 *
 * - The node must be Byonoy's (USB vendor 0x16D0, read from sysfs before anything is written), and the device must
 *   answer its status report within `identifyMs`; otherwise the open is refused and nothing else is sent. It then reads
 *   the identity fields, the firmware versions and the wavelengths the reader offers.
 * - A reading moves nothing and heats nothing, so there is no arming: each command takes the principal's standing grant
 *   (catalog `grant: 'send'`). Every request is recorded before it is written, and written once.
 * - `reference`: the reference reading PyLabRobot takes in its setup (660 nm, is_reference). `read-plate` takes one
 *   wavelength the reader lists, and only after a reference in this session, as PyLabRobot's setup orders it. Its answer
 *   is the 8 × 12 values the chunks carry, one reply record; then the status is read, and a firmware error code is an
 *   error event and the answer `status: 'error'`.
 * - One request at a time; a reading is one request. `stop` (safing) sends the abort for the reading in flight and ends
 *   it as aborted; with nothing in flight it sends nothing and says so.
 * - No answer within `ackMs` (a request) or no chunk within `chunkMs` (a reading), or a node that ends, loses the link:
 *   `state: unknown`, nothing is resent, and a later request is refused (502).
 */
import * as by from '../../../domain/world/protocols/byonoy.js';
import { hidrawIdentity, openHidraw } from './hidraw.mjs';
const refuse = (message, extra = {}) => Object.assign(Error(message), { status: 422, ...extra });
const ms = (v, fallback) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback;
const hex = n => `0x${n.toString(16).padStart(4, '0')}`;
/** What the node says it is (sysfs), with no write to the reader. */
export async function identity({ config = {} }) {
    const id = await hidrawIdentity(config.path);
    return { usb: `${id.vendor.toString(16).padStart(4, '0')}:${id.product.toString(16).padStart(4, '0')}`, ...(id.serial ? { serial: id.serial } : {}), ...(id.name ? { firmware: id.name } : {}) };
}
export async function open({ channel = {}, config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { }, onLink = () => { }, services = {} }) {
    const ackMs = ms(config.ackMs, 3000), chunkMs = ms(config.chunkMs, 30000), identifyMs = ms(config.identifyMs, 3000);
    if (!services.hid) {
        const id = await hidrawIdentity(config.path);
        if (id.vendor !== by.VENDOR)
            throw Error(`${config.path} is USB ${id.vendor.toString(16).padStart(4, '0')}:${id.product.toString(16).padStart(4, '0')}${id.name ? ` (${id.name})` : ''}, not a Byonoy device (vendor 16d0): nothing was sent`);
        if (id.product !== by.PRODUCT_ABS96)
            onLog(`${config.path} is Byonoy product ${id.product.toString(16)}, not the Absorbance 96 Automate (1199) PyLabRobot's driver names; its status report decides`);
    }
    const link = services.hid ?? await openHidraw(config.path);
    let lost = null, closed = false, pending = null, reading = null, busy = false, reference = false, last = null;
    const statusOf = () => lost ? 'link lost · state unknown' : reading ? `reading ${reading.signalNm} nm` : last ?? 'connected';
    const say = () => onStatus(statusOf(), busy);
    function lose(reason) {
        if (lost || closed)
            return;
        lost = reason;
        const why = refuse(`link lost: ${reason}; what the reader did is unknown`, { status: 502 });
        if (pending) {
            clearTimeout(pending.timer);
            pending.reject(why);
            pending = null;
        }
        if (reading) {
            clearTimeout(reading.timer);
            reading.reject(why);
            reading = null;
        }
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onLog(`! link lost: ${reason}; state unknown (open a new session to go on; nothing is resent)`);
        onLink('lost');
        say();
        void link.close();
    }
    link.onReport(bytes => {
        const id = by.reportOf(bytes);
        if (reading && id === by.REPORT.ABS_RESULT) {
            let chunk, done;
            try {
                chunk = by.parseResultChunk(bytes);
                done = reading.gather.add(chunk);
            }
            catch (e) {
                return lose(e.message);
            }
            clearTimeout(reading.timer);
            reading.progress = chunk.progress;
            if (done) {
                const r = reading;
                reading = null;
                r.resolve(r.gather);
            }
            else
                reading.arm();
            return;
        }
        // A report nobody waits for (the supported-reports list, data field 7 of a reading's preamble) is the reader
        // answering what PyLabRobot also sends unanswered: it carries nothing this session acts on.
        if (pending && id === pending.report) {
            const p = pending;
            pending = null;
            clearTimeout(p.timer);
            p.resolve(bytes);
        }
    });
    link.onClose(reason => lose(reason ?? 'the HID node ended'));
    const write = async (report, payload, routing) => {
        if (lost)
            throw refuse(`link lost: ${lost}; open a new session to go on`, { status: 502 });
        await link.write(by.packet(report, payload, routing)).catch(e => { lose(`the write failed (${e.message})`); throw refuse(`link lost: ${e.message}`, { status: 502 }); });
    };
    /** One request the reader answers with a report of the same id. */
    function request(report, payload = new Uint8Array(60), { timeoutMs = ackMs, quiet = false } = {}) {
        if (pending || reading)
            return Promise.reject(refuse('one request at a time: the reader is answering another', { status: 429 }));
        return new Promise((resolve, reject) => {
            pending = { report, resolve, reject, timer: setTimeout(() => {
                    if (!quiet)
                        return lose(`no answer to report ${hex(report)} within ${timeoutMs} ms`);
                    pending = null;
                    reject(Error(`no answer within ${timeoutMs} ms`));
                }, timeoutMs) };
            pending.timer.unref?.();
            write(report, payload, by.ROUTING.REQUEST).catch(e => { if (pending?.report === report) {
                clearTimeout(pending.timer);
                pending = null;
            } reject(e); });
        });
    }
    let status;
    try {
        status = by.parseStatus(await request(by.REPORT.STATUS, undefined, { timeoutMs: identifyMs, quiet: true }));
    }
    catch (e) {
        closed = true;
        await link.close();
        throw Error(`not a Byonoy reader on ${config.path ?? 'the lent HID link'}: its status report did not answer (${e.message}); nothing else was sent`);
    }
    const fields = {};
    for (const [name, index] of Object.entries(by.FIELD))
        fields[name] = by.parseDataField(await request(by.REPORT.DATA_READ, by.dataFieldRead(index))).value;
    const versions = by.parseVersions(await request(by.REPORT.VERSIONS));
    const wavelengths = by.parseWavelengths(await request(by.REPORT.ABS_WAVELENGTHS));
    const identityText = `${fields.MANUFACTURER} ${fields.DEVICE_NAME} (serial ${fields.SERIAL_NO}, firmware ${fields.FIRMWARE_VERSION}, ref ${fields.REF_NUMBER})`;
    onLog(`identified: ${identityText} · wavelengths ${wavelengths.join(', ')} nm`);
    onRecord({ src: 'device', kind: 'state', status: 'connected', identity: identityText, serial: String(fields.SERIAL_NO), versions, wavelengths, slot: status.slot, errorCode: status.errorCode });
    last = 'connected';
    async function readStatus() {
        onRecord({ src: 'operator', kind: 'command', verb: 'status', report: hex(by.REPORT.STATUS) });
        const s = by.parseStatus(await request(by.REPORT.STATUS));
        onRecord({ src: 'operator', kind: 'command', verb: 'status', report: hex(by.REPORT.ENVIRONMENT) });
        const env = by.parseEnvironment(await request(by.REPORT.ENVIRONMENT));
        last = s.errorCode ? `error ${by.describeError(s.errorCode)}` : s.measuring ? 'measuring' : 'idle';
        const state = { src: 'device', kind: 'state', status: last, slot: s.slot, errorCode: s.errorCode, initialized: s.initialized, celsius: env.celsius, humidity: env.humidity };
        onRecord(state);
        say();
        return state;
    }
    /** One reading: the preamble PyLabRobot writes, the trigger, the chunks; then the status. */
    async function measure(verb, signalNm, isReference) {
        const payload = by.trigger({ signalNm, referenceNm: 0, reference: isReference });
        onRecord({ src: 'operator', kind: 'command', verb, signalNm, referenceNm: 0, reference: isReference });
        const gathered = new Promise((resolve, reject) => {
            reading = { signalNm, resolve, reject, gather: by.gather(), timer: null, progress: 0, arm() { clearTimeout(this.timer); this.timer = setTimeout(() => lose(`no result chunk within ${chunkMs} ms`), chunkMs); this.timer.unref?.(); } };
            reading.arm();
        });
        say();
        await write(by.REPORT.SUPPORTED_REPORTS, new Uint8Array(60), by.ROUTING.UNTAGGED);
        await write(by.REPORT.DATA_READ, by.dataFieldRead(7).slice(0, 55), by.ROUTING.UNTAGGED);
        await write(by.REPORT.ABS_TRIGGER, payload, by.ROUTING.PC);
        const g = await gathered;
        const rows = g.rows;
        if (rows.length * 12 !== 96)
            throw refuse(`the reader sent ${rows.length} rows of 12 wells, not a 96-well plate's 8`, { status: 502 });
        onRecord({ src: 'device', kind: 'reply', verb, signalNm, referenceNm: 0, values: rows, flags: g.flags });
        const s = by.parseStatus(await request(by.REPORT.STATUS));
        if (s.errorCode) {
            onRecord({ src: 'device', kind: 'event', event: 'error', code: s.errorCode, text: by.describeError(s.errorCode), after: verb });
            last = `error ${by.describeError(s.errorCode)}`;
            say();
            return { status: 'error', note: `the reader reports ${by.describeError(s.errorCode)} after the ${signalNm} nm reading: its values are not a measurement`, errorCode: s.errorCode, values: rows };
        }
        last = 'idle';
        say();
        const flagged = g.flags.some(f => f !== 0);
        return { status: 'read', signalNm, values: rows, slot: s.slot, ...(flagged ? { note: `chunk flags ${g.flags.map(f => `0x${f.toString(16)}`).join(' ')}: Byonoy does not publish what they mean; the data may be unreliable` } : {}) };
    }
    const session = {
        get status() { return statusOf(); },
        get busy() { return busy; },
        identity: { ...fields, versions, wavelengths },
        async send(record = {}) {
            const v = record.verb;
            if (v === 'stop' || v === 'abort')
                return session.stop();
            if (lost)
                throw refuse(`link lost: ${lost}; open a new session to go on`, { status: 502 });
            if (busy)
                throw refuse('one request at a time: a reading or a status read is still running', { status: 429 });
            busy = true;
            say();
            try {
                if (v === 'status' || v === 'read')
                    return { status: 'answered', state: await readStatus() };
                if (v === 'reference') {
                    const out = await measure('reference', by.REFERENCE_NM, true);
                    reference = out.status === 'read';
                    return out;
                }
                if (v === 'read-plate') {
                    const nm = Number(record.wavelength);
                    if (!wavelengths.includes(nm))
                        throw refuse(`${record.wavelength} nm is not a wavelength this reader offers (${wavelengths.join(', ')} nm): nothing was sent`);
                    if (!reference)
                        throw refuse('take the reference reading first (reference, with the plate slot empty as in PyLabRobot\'s setup): nothing was sent', { status: 409 });
                    return await measure('read-plate', nm, false);
                }
                throw refuse(`${String(v).slice(0, 40)} is not a verb of this channel (reference, read-plate, status, stop): nothing was sent`);
            }
            finally {
                busy = false;
                say();
            }
        },
        /** The safing act: abort the reading in flight. Never throws. */
        async stop() {
            onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
            if (lost)
                return { stopped: false, reason: `link lost (${lost}); whether the reader still measures is unknown: unplug its USB cable` };
            if (!reading)
                return { stopped: true, note: 'no reading in flight: nothing was sent' };
            const r = reading;
            reading = null;
            clearTimeout(r.timer);
            onRecord({ src: 'operator', kind: 'command', verb: 'stop', report: hex(by.REPORT.ABORT), aborts: hex(by.REPORT.ABS_TRIGGER) });
            try {
                await write(by.REPORT.ABORT, by.abort(by.REPORT.ABS_TRIGGER), by.ROUTING.UNTAGGED);
            }
            catch (e) {
                r.reject(refuse(`the reading was stopped, and the abort's write failed: ${e.message}`, { status: 502 }));
                return { stopped: false, reason: `the abort was not written (${e.message}); the reader's state is unknown` };
            }
            r.reject(refuse(`the ${r.signalNm} nm reading was aborted: no values`, { status: 409 }));
            return { stopped: true, note: `the abort for the ${r.signalNm} nm reading was written; the reader sends no answer to it` };
        },
        async close() {
            closed = true;
            clearTimeout(pending?.timer);
            clearTimeout(reading?.timer);
            await link.close();
        }
    };
    return session;
}
