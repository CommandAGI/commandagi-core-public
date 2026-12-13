/**
 * SDCP — the Smart Device Control Protocol V3 that resin printers speak (Chitu Systems' open specification,
 * cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0; the ELEGOO Saturn 4 Ultra). Pure: the message envelope, the
 * status mapping to the `print-job` record (protocols/printjob.js) and the discovery reply. No socket, no DOM; the
 * WebSocket is packages/runtime/local-host/drivers/sdcp-websocket.mjs.
 *
 *   discovery  UDP 3000, six ASCII bytes "M99999"; the printer answers JSON with Data.MainboardID
 *   link       WebSocket ws://<address>:3030/websocket
 *   request    { Id, Data: { Cmd, Data, RequestID, MainboardID, TimeStamp, From }, Topic: 'sdcp/request/<id>' }
 *   pushes     sdcp/status|attributes|response|error|notice/<id>
 *
 * A reply says only that the printer took the request (`Ack` 0) or refused it: it is never proof the machine moved.
 * The job's state is a status push, read back by the next poll.
 */
import { printState } from './printjob.js';

export const PORT = 3030;
export const DISCOVERY_PORT = 3000;
export const DISCOVERY_PROBE = 'M99999';
/** The WebSocket's path on the printer's port. */
export const WS_PATH = '/websocket';

/** Cmd: what a request asks the printer to do. */
export const CMDS = Object.freeze({ status: 0, attributes: 1, start: 128, pause: 129, stop: 130, continue: 131 });
/** The `print-job` verb → the Cmd that does it. There is no request for an axis, a heater or a laser (`home`, `set`). */
export const CMD_OF_VERB = Object.freeze({ start: 128, pause: 129, cancel: 130, resume: 131 });
/** The print-job verbs this protocol has no request for. */
export const UNSUPPORTED = Object.freeze(['home', 'set']);

const HEX = /^[0-9a-f]{1,64}$/i;
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * One request, as the specification's envelope: `Id` and `Topic` name the printer, `RequestID` (16 hex characters)
 * is what its answer carries back.
 */
export function requestEnvelope({ mainboardId, cmd, data = {}, requestId, timeStamp = Date.now(), from = 1 }) {
    const id = String(mainboardId ?? '').trim();
    if (!HEX.test(id))
        throw Error('the printer\'s MainboardID is 16 hexadecimal characters');
    if (!Number.isInteger(cmd) || cmd < 0 || cmd > 255)
        throw Error('a Cmd is an integer from 0 to 255');
    if (!isObject(data))
        throw Error('a Cmd\'s Data is an object');
    const rid = String(requestId ?? '').trim();
    if (!/^[0-9a-f]{16}$/i.test(rid))
        throw Error('a RequestID is 16 hexadecimal characters');
    return { Id: id, Data: { Cmd: cmd, Data: data, RequestID: rid, MainboardID: id, TimeStamp: timeStamp, From: from }, Topic: `sdcp/request/${id}` };
}

/**
 * A message from the printer, read by its topic. → null when it is not an SDCP frame.
 * { kind: 'status', status } | { kind: 'attributes', attributes } | { kind: 'response', cmd, requestId, ack }
 * | { kind: 'error', errorCode } | { kind: 'notice', message } | { kind: 'request' | 'other', topic }
 */
export function frameOf(text) {
    let m;
    try {
        m = JSON.parse(String(text));
    }
    catch {
        return null;
    }
    const topic = m?.Topic;
    if (typeof topic !== 'string' || !topic.startsWith('sdcp/'))
        return null;
    const [, kind, id] = topic.split('/'), data = isObject(m.Data) ? m.Data : {};
    const base = { kind, topic, mainboardId: data.MainboardID ?? id ?? null };
    if (kind === 'status') {
        // The specification puts the status at the top level of a status frame; some firmware nests it under Data.
        const status = isObject(m.Status) ? m.Status : isObject(data.Status) ? data.Status : null;
        return status ? { ...base, status } : { ...base, kind: 'other' };
    }
    if (kind === 'attributes') {
        const attributes = isObject(m.Attributes) ? m.Attributes : isObject(data.Attributes) ? data.Attributes : null;
        return attributes ? { ...base, attributes } : { ...base, kind: 'other' };
    }
    if (kind === 'response')
        return { ...base, cmd: data.Cmd, requestId: data.RequestID ?? null, ack: Number(data.Data?.Ack ?? 0) };
    if (kind === 'error')
        return { ...base, errorCode: data.Data?.ErrorCode ?? null };
    if (kind === 'notice')
        return { ...base, message: data.Data?.Message ?? null, type: data.Data?.Type ?? null };
    return base;
}

/** The discovery reply (UDP 3000): the printer's MainboardID and what it calls itself. → null when it is not one. */
export function parseDiscovery(text) {
    let m;
    try {
        m = JSON.parse(String(text));
    }
    catch {
        return null;
    }
    const d = m?.Data;
    if (!isObject(d) || !HEX.test(String(d.MainboardID ?? '')))
        return null;
    return {
        mainboardId: String(d.MainboardID), name: d.Name ?? null, machineName: d.MachineName ?? null,
        firmwareVersion: d.FirmwareVersion ?? null
    };
}

/**
 * The printer's answer to a Cmd that changes it (`Ack`): null when it took it, else the printer's own reason.
 * The start's codes are the specification's table; the other commands have only "accepted" and "refused".
 */
const START_ACKS = Object.freeze({
    1: 'the printer is busy', 2: 'the file is not on the printer', 3: 'the file failed its MD5 check',
    4: 'the printer could not read the file', 5: 'the file\'s resolution does not match this printer',
    6: 'the printer does not recognise the file format', 7: 'the file is for a different printer model'
});
export function ackProblem(cmd, ack) {
    const n = Number(ack);
    if (n === 0)
        return null;
    if (Number(cmd) === CMDS.start && START_ACKS[n])
        return `start refused: ${START_ACKS[n]} (Ack ${n})`;
    return `the printer refused (Ack ${Number.isFinite(n) ? n : 'unreadable'})`;
}
/** What a reply record says: the printer's own answer in a line. */
export const ackText = (cmd, ack) => ackProblem(cmd, ack) ?? 'accepted by the printer';

/** The printer's own identity, as the attributes frame gives it. */
export function identified(attributes = {}) {
    const a = isObject(attributes) ? attributes : {};
    const model = [a.BrandName, a.MachineName ?? a.Name].filter(v => typeof v === 'string' && v).join(' ') || 'SDCP printer';
    const firmware = typeof a.FirmwareVersion === 'string' && a.FirmwareVersion ? a.FirmwareVersion : null;
    const protocol = typeof a.ProtocolVersion === 'string' && a.ProtocolVersion ? a.ProtocolVersion : null;
    const parts = [model, `firmware ${firmware ?? 'not reported'}`, ...(protocol ? [`SDCP ${protocol}`] : []), ...(a.MainboardID ? [String(a.MainboardID)] : [])];
    return { model, firmware, text: `identified: ${parts.join(' · ')}` };
}

/**
 * PrintInfo.Status (the specification's enumeration) → the `print-job` state. A value outside the table is unknown:
 * the printer is doing something this driver does not name, and saying "idle" or "printing" would be a guess.
 */
const PRINT_INFO = Object.freeze({
    0: 'idle', 1: 'printing', 2: 'printing', 3: 'printing', 4: 'printing', 5: 'printing',
    6: 'paused', 7: 'printing', 8: 'idle', 9: 'idle', 10: 'printing',
    // Newer firmware (the Centauri line) reports 13 while printing and 14 on an error.
    13: 'printing', 14: 'error'
});
/** CurrentStatus[0] (the machine) → the state, for a printer whose PrintInfo names no status. */
const MACHINE = Object.freeze({ 0: 'idle', 1: 'printing', 2: 'printing', 3: 'printing', 4: 'printing' });

/** A status frame as a `print-job` state record. The resin printer's box and UV-LED readings keep their own keys: they are not a bed. */
export function sdcpState(status = {}) {
    const s = isObject(status) ? status : {}, info = isObject(s.PrintInfo) ? s.PrintInfo : {};
    const err = Number(info.ErrorNumber);
    const named = info.Status === undefined ? null : PRINT_INFO[Number(info.Status)] ?? 'unknown';
    const machine = Array.isArray(s.CurrentStatus) ? s.CurrentStatus[0] : s.CurrentStatus;
    const state = Number.isFinite(err) && err > 0 ? 'error' : named ?? MACHINE[Number(machine)] ?? 'unknown';
    const layer = Number(info.CurrentLayer), total = Number(info.TotalLayer);
    const progress = Number.isFinite(layer) && Number.isFinite(total) && total > 0 && layer > 0 ? layer / total : undefined;
    const file = typeof info.Filename === 'string' && info.Filename ? info.Filename : undefined;
    return printState({ status: state, ...(progress !== undefined ? { progress } : {}), ...(file ? { file } : {}), values: { vat: s.TempOfBox, vatTarget: s.TempTargetBox, uvLed: s.TempOfUVLED } });
}
