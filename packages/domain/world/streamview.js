/**
 * Reading streams for people (docs/devices.md "record shapes per format"): pure folds from records to what the stream
 * and run viewers draw. No DOM. This module never repairs a record or guesses a state that the records do not carry.
 * An unknown format falls back to a generic table. A stream without `ended`, or whose last span a lost link cut, is
 * interrupted: its last state is unknown (a run's conversation with no end is open).
 */
import { streamStatus, spansOf, isConversation } from './streams.js';
import { annotationsOf } from './annotations.js';
const ms = t => Date.parse(t);
/** Which body the stream viewer draws for a format. An unknown format gets the generic table (never a failure). */
export const VIEWS = { 'gcode-chat': 'chat', 'linuxcnc-rsh': 'chat', 'print-job': 'print', 'servo-bus': 'joints', 'drone-rc': 'sticks', 'hid-control': 'input', 'input-events': 'input', 'computer-use': 'input', cdp: 'cdp', messages: 'messages', 'message-actions': 'actions', 'file-versions': 'files' };
export const viewFor = format => VIEWS[format] ?? (format === 'video' || format === 'audio' ? 'media' : 'table');
/** The header line of a stream: who, what, when, and whether it closed. `live` only when something holds it open now. */
export function streamHeader(meta, { live = false } = {}) {
    const m = meta ?? {};
    const status = m.started ? streamStatus(m, { live }) : 'unknown';
    return {
        unit: m.unit ?? '?', channel: m.channel ?? '?', dir: m.dir ?? '?', medium: m.medium ?? '?', format: m.format ?? '?', dialect: m.dialect ?? null,
        run: m.run ?? '?', device: m.device ?? null, started: m.started ?? null, ended: m.ended ?? null, status,
        note: status === 'interrupted' ? 'interrupted: state unknown' : status === 'open' ? (isConversation(m) && !live ? 'open: the conversation continues' : 'open: recording now') : status === 'closed' ? 'closed' : 'no stream.json: state unknown'
    };
}
/**
 * Whether something holds the stream `meta` names open now, given what a host answered (`held`: the list of its
 * GET /devices/streams, `[{ world, unit, channel, run, stream }]`). A host's own channel session names its run by
 * address (`<root>/runs/<id>`, local-host/control.mjs runAddress); an open page names it `runs/<id>`
 * (workbench/devices.js heldStreams). Both end at the run's own folder, so the run's folder name identifies it.
 */
export function streamHeld(meta, held = []) {
    if (!meta?.run || meta.ended || !meta.unit || !meta.channel)
        return false;
    const run = runFolderName(meta.run);
    return held.some(s => s.unit === meta.unit && s.channel === meta.channel && runFolderName(s.run) === run);
}
const runFolderName = run => typeof run === 'string' && run ? run.slice(run.lastIndexOf('/') + 1) : null;
/** First and last record times (ms), or null for an empty stream. */
export function timeRange(records) {
    let start = Infinity, end = -Infinity;
    for (const r of records) {
        const t = ms(r.t);
        if (t < start)
            start = t;
        if (t > end)
            end = t;
    }
    return Number.isFinite(start) ? { start, end } : null;
}
const REPLY_TONE = [[/^(error|!!|nak|.*\bnak\b)/i, 'error'], [/^alarm/i, 'alarm'], [/^(ok|.*\back\b)/i, 'ok']];
/** How a device's reply reads: error (error:22, Error:, !!, NAK), alarm (ALARM:1), ok (ok, … ACK) or plain. */
export function replyTone(text) {
    const s = String(text ?? '').trim();
    for (const [re, tone] of REPLY_TONE)
        if (re.test(s))
            return tone;
    return 'plain';
}
const fmt = v => Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
/** "x 1 · y 2 · z -0.5" for a values object (finite numbers only), keys in a stable, readable order. */
export function valuesText(values = {}) {
    const order = ['x', 'y', 'z', 'feed', 'spindle', 'laser', 'nozzle', 'nozzleTarget', 'bed', 'bedTarget', 'feedOverride'];
    const keys = Object.keys(values).sort((a, b) => ((order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99)) || a.localeCompare(b));
    return keys.map(k => `${k} ${fmt(values[k])}`).join(' · ');
}
/**
 * A duplex text conversation (gcode-chat, linuxcnc-rsh): one row per record.
 *   > sent (command `line`; `realtime` marked), < said (reply `text`, ack), = state (status + values), # note, ! evidence.
 * `tone` marks errors and alarms so that they stand out. The fold infers nothing beyond the text.
 */
export function conversation(records) {
    return records.map(r => {
        const base = { seq: r.seq, t: r.t, src: r.src, kind: r.kind };
        if (r.kind === 'command')
            return { ...base, dir: '>', text: r.line ?? r.verb ?? JSON.stringify(rest(r)), tone: r.realtime ? 'realtime' : 'sent' };
        if (r.kind === 'reply')
            return { ...base, dir: '<', text: String(r.text ?? ''), tone: replyTone(r.text) };
        if (r.kind === 'ack')
            return { ...base, dir: '<', text: r.text ?? 'ack', tone: 'ok' };
        if (r.kind === 'state')
            return { ...base, dir: '=', text: [r.status, valuesText(r.values)].filter(Boolean).join(' · '), tone: r.status === 'unknown' ? 'unknown' : /alarm|estop|error/i.test(r.status) ? 'alarm' : 'state' };
        if (r.kind === 'note')
            return { ...base, dir: '#', text: r.text ?? JSON.stringify(rest(r)), tone: 'note' };
        return { ...base, dir: '!', text: r.text ?? JSON.stringify(rest(r)), tone: r.kind };
    });
}
const CORE = new Set(['t', 'seq', 'src', 'kind']);
const rest = r => Object.fromEntries(Object.entries(r).filter(([k]) => !CORE.has(k)));
/** A field's value in a line: a digest keeps 12 digits, a long address or path its last two segments, anything else 80 characters. */
function brief(v) {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    if (typeof v === 'string' && /^[0-9a-f]{32,}$/.test(v)) return v.slice(0, 12) + '…';
    if (typeof v === 'string' && s.length > 40 && /\//.test(v)) return '…/' + v.split('/').filter(Boolean).slice(-2).join('/');
    return s.length > 80 ? s.slice(0, 79) + '…' : s;
}
/**
 * Any stream read as one line per record: who (the record's `by`, else its `agent`, else its `src`), and what (a
 * command's line or verb, an event's name, a reply's or note's text, a state's status and values) followed by the
 * record's other fields. A format with a view of its own reads better there; this is the line every record has.
 *   → [{ seq, t, kind, who, text, tone }]
 */
export function recordLines(records) {
    return records.map(r => {
        const who = String(r.by ?? r.agent ?? r.src ?? '');
        const head = r.kind === 'command' ? (r.line ?? r.verb) : r.kind === 'event' ? (r.event ?? r.type) : r.kind === 'state' ? [r.status, valuesText(r.values)].filter(Boolean).join(' · ') : r.text;
        const used = new Set(['hlc', 'by', r.kind === 'command' ? (r.line !== undefined ? 'line' : 'verb') : r.kind === 'event' ? (r.event !== undefined ? 'event' : 'type') : r.kind === 'state' ? 'status' : 'text', ...(r.kind === 'state' ? ['values'] : []), ...(r.agent === who ? ['agent'] : [])]);
        const fields = Object.entries(rest(r)).filter(([k, v]) => !used.has(k) && v !== undefined).map(([k, v]) => `${k} ${brief(v)}`);
        const tone = r.kind === 'state' && r.status === 'unknown' ? 'unknown' : r.kind === 'reply' ? replyTone(r.text) : r.kind;
        return { seq: r.seq, t: r.t, kind: r.kind, who, text: [head || r.kind, ...fields].join(' · '), tone };
    });
}
/** Numeric series from state records' values: { key: [[ms, v], …] }. `keys` limits (and orders) them. */
export function series(records, keys = null) {
    const out = {};
    for (const r of records) {
        if (r.kind !== 'state' || !r.values)
            continue;
        for (const [k, v] of Object.entries(r.values))
            if ((!keys || keys.includes(k)) && Number.isFinite(v))
                (out[k] ??= []).push([ms(r.t), v]);
    }
    if (keys)
        return Object.fromEntries(keys.filter(k => out[k]).map(k => [k, out[k]]));
    return out;
}
/**
 * Status phases from state records: [{ status, from, to }] (ms). The last phase runs to `end` (the stream's end when
 * it closed, else its last record). Past that the state is not known, and the viewer draws no phase.
 */
export function phases(records, end = null) {
    const out = [];
    for (const r of records) {
        if (r.kind !== 'state')
            continue;
        const t = ms(r.t), last = out.at(-1);
        if (last && last.status === r.status)
            continue;
        if (last)
            last.to = t;
        out.push({ status: r.status, from: t, to: null });
    }
    const stop = end ?? timeRange(records)?.end ?? null;
    if (out.length)
        out.at(-1).to = Math.max(out.at(-1).from, stop ?? out.at(-1).from);
    return out;
}
/** Print progress points [[ms, 0..1]] from state records that carry it. */
export const progress = records => records.filter(r => r.kind === 'state' && Number.isFinite(r.progress)).map(r => [ms(r.t), r.progress]);
/** Command markers for timelines: [{ t (ms), label, tone }]. Emergency, stop and errors from replies are danger. */
export function markers(records, { verbs = null } = {}) {
    const out = [];
    for (const r of records) {
        if (r.kind === 'command') {
            const label = r.verb ?? r.method ?? r.line;
            if (!label || (verbs && !verbs.includes(r.verb)))
                continue;
            out.push({ t: ms(r.t), seq: r.seq, label: String(label), tone: /emergency|stop|cancel/.test(r.verb ?? '') ? 'danger' : 'command' });
        }
        else if (r.kind === 'reply' && ['error', 'alarm'].includes(replyTone(r.text)))
            out.push({ t: ms(r.t), seq: r.seq, label: String(r.text), tone: 'danger' });
        else if (r.kind === 'reply' && r.error)
            out.push({ t: ms(r.t), seq: r.seq, label: `error ${r.error.message ?? ''}`.trim(), tone: 'danger' });
        else if (r.kind === 'state' && r.status === 'unknown')
            out.push({ t: ms(r.t), seq: r.seq, label: 'state unknown', tone: 'warn' });
    }
    return out;
}
/** Servo joints: positions per joint from state records, plus goal commands (per joint) and the units named. */
export function joints(records) {
    const positions = series(records), goals = {};
    let units = null;
    for (const r of records) {
        if (r.kind === 'state' && typeof r.units === 'string')
            units = r.units;
        if (r.kind === 'command' && r.verb === 'goal' && r.joints)
            for (const [k, v] of Object.entries(r.joints))
                if (Number.isFinite(v))
                    (goals[k] ??= []).push([ms(r.t), v]);
    }
    return { positions, goals, units, names: [...new Set([...Object.keys(positions), ...Object.keys(goals)])].sort() };
}
export const STICKS = ['roll', 'pitch', 'throttle', 'yaw'];
/** Drone sticks as step series from `sticks` commands; takeoff/land/emergency/stop as markers. */
export function sticks(records) {
    const out = Object.fromEntries(STICKS.map(k => [k, []]));
    for (const r of records)
        if (r.kind === 'command' && r.sticks)
            for (const k of STICKS)
                if (Number.isFinite(r.sticks[k]))
                    out[k].push([ms(r.t), r.sticks[k]]);
    return { series: out, markers: markers(records, { verbs: ['takeoff', 'land', 'emergency', 'stop'] }) };
}
/**
 * Input events (hid-control commands, input-events and computer-use commands or observed events): one row each with its verb and
 * whatever coordinates, keys or text it names; pointer positions for a screen map with their extent.
 */
export function inputEvents(records) {
    const rows = [], points = [];
    let x = null, y = null;
    for (const r of records) {
        if (r.kind !== 'command' && r.kind !== 'event')
            continue;
        const verb = r.verb ?? r.type ?? r.kind;
        // x, y are absolute screen coordinates; dx, dy move from the last known point (unknown before one is seen).
        let at = null;
        if (Number.isFinite(r.x) && Number.isFinite(r.y))
            at = { x: x = r.x, y: y = r.y };
        else if (Number.isFinite(r.dx) && Number.isFinite(r.dy) && x !== null)
            at = { x: x += r.dx, y: y += r.dy };
        else if (/^(click|down|up)$/.test(verb) && x !== null)
            at = { x, y }; // a click without coordinates lands where the pointer is
        if (at)
            points.push({ ...at, verb, seq: r.seq });
        const detail = [r.mods ? `${r.mods}+` : null, r.key, r.text !== undefined ? JSON.stringify(r.text) : null, r.button, Number.isFinite(r.deltaY) ? `Δy ${r.deltaY}` : null, Number.isFinite(r.dy) && !at ? `Δ ${r.dx ?? 0},${r.dy}` : null].filter(v => v !== null && v !== undefined).join(' ');
        rows.push({ seq: r.seq, t: r.t, src: r.src, kind: r.kind, verb, at, detail, driving: r.kind === 'command' });
    }
    let screen = null;
    for (const r of records)
        if (Number.isFinite(r.screen?.width) && Number.isFinite(r.screen?.height))
            screen = { width: r.screen.width, height: r.screen.height };
    const extent = screen ?? (points.length ? { width: Math.max(1, ...points.map(p => p.x)), height: Math.max(1, ...points.map(p => p.y)) } : null);
    return { rows, points, extent, screenKnown: !!screen };
}
/**
 * CDP exchanges: each command { method, params, id? } paired with its reply { id, result | error } by id when both
 * carry one, else in order. A command with no reply stays pending: no record says that it happened.
 */
export function cdpExchanges(records) {
    const out = [], byId = new Map(), waiting = [];
    for (const r of records) {
        if (r.kind === 'command') {
            const x = { seq: r.seq, t: r.t, method: r.method ?? '?', params: r.params, id: r.id, reply: null, pending: true };
            out.push(x);
            if (r.id !== undefined)
                byId.set(r.id, x);
            else
                waiting.push(x);
        }
        else if (r.kind === 'reply') {
            const x = (r.id !== undefined && byId.get(r.id)) || waiting.shift() || null;
            const reply = { seq: r.seq, t: r.t, result: r.result, error: r.error, text: r.text };
            if (x && !x.reply)
                Object.assign(x, { reply, pending: false, ms: ms(r.t) - ms(x.t) });
            else
                out.push({ seq: r.seq, t: r.t, method: '(unmatched reply)', id: r.id, reply, pending: false });
        }
        else if (r.kind === 'state')
            out.push({ seq: r.seq, t: r.t, method: `= ${r.status}`, state: { url: r.url, title: r.title }, pending: false });
    }
    return out;
}
/** Generic table: fixed columns t, seq, src, kind, then every other key seen (values as JSON). Never fails. */
export function recordTable(records) {
    const extra = [];
    for (const r of records)
        for (const k of Object.keys(r))
            if (!CORE.has(k) && !extra.includes(k))
                extra.push(k);
    const columns = ['t', 'seq', 'src', 'kind', ...extra];
    return { columns, rows: records.map(r => columns.map(c => r[c] === undefined ? '' : typeof r[c] === 'string' ? r[c] : JSON.stringify(r[c]))) };
}
/**
 * A run on one clock: one lane per stream, from its start to its end (or, with no end, to its last record or the
 * media's known duration; past that it is unknown), with record ticks and error marks. Media lanes carry their
 * offset so that players can seek together: media time = (t - lane.start) / 1000.
 *   streams: [{ id, meta, records?, durationMs?, live? }]  →  { start, end, lanes: [{ id, unit, channel, medium, format,
 *   status, start, end, known, ticks: [ms], marks: [{ t, label, tone }] }], annotations: [{ t, id, state, text }] }
 */
export function runTimeline(run, streams) {
    const lanes = streams.map(s => {
        const m = s.meta ?? {}, start = ms(m.started ?? run?.started), recs = s.records ?? [];
        // What people say about an ended run later (an answer to its annotation) belongs to the run, not to its span.
        const late = isConversation(m) && run?.ended ? ms(run.ended) : Infinity, within = recs.filter(r => !(ms(r.t) > late));
        const range = timeRange(within);
        // `live`: someone holds it open now (the viewer asked), so no end yet is not an interruption.
        const status = m.started ? streamStatus(m, { live: !!s.live }) : 'unknown';
        const known = m.ended ? ms(m.ended) : Math.max(start, range?.end ?? -Infinity, Number.isFinite(s.durationMs) ? start + s.durationMs : -Infinity);
        // The spans it was bound (a unit that left and rejoined): the viewer draws the gaps between them as gaps. An
        // open last span is known only as far as the lane is.
        const spans = m.started ? spansOf(m).map(sp => ({ start: ms(sp.started), end: sp.ended ? ms(sp.ended) : known, known: !!sp.ended && !sp.interrupted, interrupted: !!sp.interrupted })) : [{ start, end: known, known: !!m.ended, interrupted: false }];
        return {
            id: s.id, unit: m.unit ?? s.id, channel: m.channel ?? '', medium: m.medium ?? 'records', format: m.format ?? '', status,
            start, end: known, known: !!m.ended && status !== 'interrupted', spans, ticks: within.map(r => ms(r.t)), marks: markers(within).filter(k => k.tone !== 'command')
        };
    }).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    const starts = lanes.map(l => l.start).filter(Number.isFinite), ends = lanes.map(l => l.end).filter(Number.isFinite);
    const start = Math.min(ms(run?.started ?? NaN) || Infinity, ...starts), end = Math.max(run?.ended ? ms(run.ended) : -Infinity, ...ends);
    // The run's annotations (annotations.js), at their moments: the flags of the timeline and the time bar.
    const chat = streams.find(s => isConversation(s.meta) || (!s.meta && s.id === 'chat'));
    const annotations = annotationsOf(chat?.records ?? []).map(a => ({ t: ms(a.moment), id: a.id, state: a.state, text: a.text }));
    return { start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? Math.max(end, start) : null, lanes, annotations };
}
/** Where a media player should be at run time t: its currentTime in seconds, or null when the stream is not playing then. */
export function mediaTime(lane, t, durationS = Infinity) {
    const s = (t - lane.start) / 1000;
    return s < 0 || s > durationS ? null : s;
}
/** "+1:02.3" offset from a start (ms), for time axes and rows. */
export function offset(t, start) {
    const d = Math.max(0, (t - start) / 1000), m = Math.floor(d / 60), s = d - m * 60;
    return `+${m}:${s.toFixed(1).padStart(4, '0')}`;
}
