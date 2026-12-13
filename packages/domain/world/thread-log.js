/**
 * A THREAD'S TIMELINE AS STREAMS OF ITS RUN (docs/worlds-and-runs.md § a thread's timeline).
 *
 * What a thread does that is not its conversation is recorded in its run's own streams, one stream a part, with no
 * unit: `streams/<part>@<replica>/records.jsonl` for lifecycle, actuator, sensor, log, billing, snapshot and trigger,
 * and a script's records in `streams/records@<replica>/`. Each line is one `event` record:
 *
 *   { t, seq, hlc, src: "operator", kind: "event", event: <part>, logSeq, data }
 *
 * `seq` is the strand's own (gap-free, as every strand's), `logSeq` the thread's log sequence across its streams (what a
 * record's ref `{ thread, seq }`, a `since` and a page's order name), `t` when the log took it, and `data` the event's
 * own fields as the writer gave them. A reader rebuilds the event `{ seq: logSeq, at, kind: part, ...data }`.
 */
import { strandFile } from './sync.js';

/** The parts of a thread's timeline, as `@commandagi/core` EVENT_KINDS names them (the conversation is the chat stream). */
export const LOG_PARTS = Object.freeze(['lifecycle', 'actuator', 'sensor', 'log', 'billing', 'snapshot', 'trigger', 'record']);
/** The format of every timeline stream. */
export const LOG_FORMAT = 'thread-log';

/** The stream id of a part: a script's records are the run's `records` stream; every other part is its own name. */
export const logStreamId = part => (part === 'record' ? 'records' : part);

const STREAM_PART = new Map(LOG_PARTS.map(part => [logStreamId(part), part]));

/** The part a stream id holds, or null when the stream is not one of the timeline's. */
export const partOfStream = id => STREAM_PART.get(id) ?? null;

/** The channel of a part's stream: records come in from their readers; every other part is what the thread did. */
export function logChannel(part) {
    if (!LOG_PARTS.includes(part))
        throw Error(`a thread's timeline has no part ${part}`);
    return Object.freeze({ id: logStreamId(part), dir: part === 'record' ? 'in' : 'out', medium: 'records', format: LOG_FORMAT });
}

/** The timeline strand a run file is, or null: `{ part, stream, replica, folder, run }`. */
export function logStrandOf(path) {
    const at = strandFile(path);
    const part = at ? partOfStream(at.stream) : null;
    return at && part ? { ...at, part } : null;
}

/**
 * The record of one logged event, before the strand gives it `seq` and its clock. `at` is when the log took it (ms),
 * `logSeq` its place in the thread's log, `data` its fields.
 */
export function logRecord({ part, logSeq, at, data }) {
    if (!LOG_PARTS.includes(part))
        throw Error(`a thread's timeline has no part ${part}`);
    if (!Number.isSafeInteger(logSeq) || logSeq < 1)
        throw Error('a logged event needs a positive logSeq');
    return { t: new Date(at).toISOString(), src: 'operator', kind: 'event', event: part, logSeq, data: data ?? {} };
}

/** The thread event a timeline record holds, or null when the line is not one (a seal, another stream's record). */
export function eventOfRecord(r) {
    if (!r || r.kind !== 'event' || !LOG_PARTS.includes(r.event) || !Number.isSafeInteger(r.logSeq))
        return null;
    const at = Date.parse(r.t);
    if (!Number.isFinite(at))
        return null;
    return { seq: r.logSeq, at, kind: r.event, ...(r.data && typeof r.data === 'object' ? r.data : {}) };
}

/**
 * A script's records in the lines of its records stream, each with `seq` its place in the thread's log (what a ref
 * `{ thread, seq }` names). A line that is no record event (a seal, a torn line) is not one.
 */
export function recordsOfLog(lines) {
    const out = [];
    for (const l of lines) {
        const ev = eventOfRecord(l);
        if (ev?.type === 'record' && ev.record && typeof ev.record === 'object')
            out.push({ ...ev.record, seq: ev.seq });
    }
    return out;
}
