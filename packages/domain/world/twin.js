/**
 * A machine's digital twin during a job (docs/wave-g.md, owner decision 2): the state the 3D app's CAM and slicing
 * modes draw on a workplate with the part on it, and the annotations shown there. Pure: no DOM, no network.
 *
 * Two sources, never mixed:
 *
 *   simulation   the program itself, played at its commanded feeds (`programTimeline`, `simulateAt`). A preview of what
 *                the program asks for. It is not the machine, and it never counts as evidence of what a machine did.
 *   live         a unit's channel records, folded (`twinFromRecords`): the position the device last REPORTED, its
 *                status, the last command sent to it, spindle / laser / extruder values it measured, alarms. What the
 *                host sent is never what happened: a position is only what a state record said, a lost link is
 *                `unknown`, and an ack moves nothing.
 *
 * Annotations (`annotate`) are data (a kind and its values); the app words them in the reader's language.
 */
import { analyzeGcode } from './gcode.js';
import { parseParameters } from './protocols/grbl.js';

/** The rapid rate a preview assumes when a program's G0 moves carry no feed (a machine's own is in its settings). */
export const ASSUMED_RAPID_MM_PER_MIN = 3000;
/**
 * The note a simulator writes when it times a G0 at the assumed rate (its channel declares no `rapidMmPerMin`): the
 * stream says so, and every view of a simulated run reads it (`assumedRapids`). `stream` is `<uid>.<channel>`.
 */
export const assumedRapidNote = stream => ({ src: 'sim', kind: 'note', text: `${stream} declares no rapid rate (rapidMmPerMin): each G0 is timed at ${ASSUMED_RAPID_MM_PER_MIN} mm/min, an assumption`, values: { assumedRapidMmPerMin: ASSUMED_RAPID_MM_PER_MIN } });
/**
 * The note a simulator writes when its stream's state is unknown (a fork from a lost link): a simulator needs some pose
 * to move from, and the stream says this one is assumed, never known. `pose` says which.
 */
export const assumedStartNote = (stream, pose) => ({ src: 'sim', kind: 'note', text: `${stream}: the state is unknown here, so the simulator starts with ${pose}, an assumption` });
/** The streams timed at an assumed rapid rate, from their own notes: `streams` [{ stream, records }] → [{ stream, rate }]. */
export const assumedRapids = streams => (streams ?? []).flatMap(s => {
    const r = s.records?.find(r => r.kind === 'note' && Number.isFinite(r.values?.assumedRapidMmPerMin));
    return r ? [{ stream: s.stream, rate: r.values.assumedRapidMmPerMin }] : [];
});
/** How far a reported position may sit from the commanded move before the twin says so (mm). */
export const DEVIATION_TOLERANCE_MM = 0.5;

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const lerp = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);

/**
 * A program as a timeline: every move of `analyzeGcode` with its start time and duration at the commanded feed (a
 * rapid at `rapidMmPerMin`; a feed move with no feed yet at `rapidMmPerMin` too, and counted in `untimed`).
 *   → { moves: [{ from, to, type, feed, line, s?, t0, dt }], seconds, lines, flavor, bounds, levels, untimed, rapidMmPerMin }
 * `lines` is the program's line count, so a move's `line` reads as "line n of lines".
 */
export function programTimeline(text, { rapidMmPerMin = ASSUMED_RAPID_MM_PER_MIN, laserMax = 1000 } = {}) {
    const a = analyzeGcode(String(text ?? ''), { laserMax });
    let t = 0, untimed = 0;
    const moves = a.moves.map(mv => {
        const d = dist(mv.from, mv.to), rate = mv.type === 'rapid' ? rapidMmPerMin : mv.feed ?? null;
        if (mv.type !== 'rapid' && !mv.feed && d > 0)
            untimed++;
        const dt = d > 0 ? d / ((rate ?? rapidMmPerMin) / 60) : 0;
        const out = { ...mv, t0: t, dt };
        t += dt;
        return out;
    });
    return { moves, seconds: t, lines: String(text ?? '').split(/\r?\n/).length, flavor: a.flavor, bounds: a.bounds, levels: a.levels, untimed, rapidMmPerMin, warnings: a.warnings };
}

/** Index of the move running at `seconds` (binary search on t0), clamped to the program. */
function moveAt(moves, seconds) {
    let lo = 0, hi = moves.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (moves[mid].t0 <= seconds)
            lo = mid;
        else
            hi = mid - 1;
    }
    return lo;
}

/**
 * The simulated machine at `seconds` into the program: where the tool is, which line and move it is on, the feed and
 * power it runs at, and how much of the program is done. `done` once the last move has ended.
 *   → { source: 'simulation', at, index, line, type, feed, s, progress, seconds, total, done } | null (no moves)
 */
export function simulateAt(timeline, seconds) {
    const { moves } = timeline;
    if (!moves.length)
        return null;
    const s = Math.max(0, Math.min(timeline.seconds, seconds));
    const i = moveAt(moves, s), mv = moves[i], f = mv.dt > 0 ? Math.min(1, (s - mv.t0) / mv.dt) : 1;
    return { source: 'simulation', at: lerp(mv.from, mv.to, f), index: i, fraction: f, line: mv.line, type: mv.type, feed: mv.type === 'rapid' ? null : mv.feed ?? null, s: mv.s ?? null, progress: timeline.seconds > 0 ? s / timeline.seconds : 1, seconds: s, total: timeline.seconds, done: s >= timeline.seconds };
}

/** Distance from point p to the segment a–b. */
export function pointSegment(p, a, b) {
    const d = b.map((v, i) => v - a[i]), len2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const f = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / len2)) : 0;
    return dist(p, a.map((v, i) => v + d[i] * f));
}

/** A command's G words (its text with comments stripped), as numbers. */
const gWords = text => [...String(text ?? '').replace(/\([^)]*\)/g, '').split(';')[0].toUpperCase().matchAll(/G\s*(\d+(?:\.\d+)?)/g)].map(m => Number(m[1]));
/**
 * What a command record does to the work offsets: `frame`, the frame it selects (a G54…G59.3; M2 and M30 go back to
 * G54); `values`, true when it changes an offset's value (G10, G92, G92.1, G43.1, G49, $RST, a soft reset).
 */
function offsetChange(r) {
    const text = typeof r.line === 'string' ? r.line : '', g = gWords(text), out = {};
    const wcs = g.find(v => v >= 54 && v <= 59.3);
    if (wcs !== undefined)
        out.frame = `G${wcs}`;
    else if (/\bM0*(?:2|30)(?![\d.])/i.test(text.replace(/\([^)]*\)/g, '')))
        out.frame = 'G54';
    if (g.some(v => v === 10 || v === 92 || v === 92.1 || v === 43.1 || v === 49) || /^\s*\$RST=/i.test(text) || r.verb === 'reset' || /^(?:\x18|0x18)$/i.test(text.trim()))
        out.values = true;
    return out;
}
const ALARM_STATUS = /^(alarm|error|fault|estop|emergency)/i;
const HOLD_STATUS = /^(hold|paused?|door)/i;
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * A unit's twin from one channel's records (a stream's records.jsonl, oldest first), up to time `t` (ms; default: all).
 *   → { source: 'live', status, at: [x, y, z] | null, frame: 'machine' | 'work' | null, offset: [x, y, z] | null,
 *       offsetFrom: 'report' | 'parameters' | null, wcs, workAt: [x, y, z] | null, since, sent, lastCommand,
 *       values: { spindle, spindleTarget, laser, nozzle, nozzleTarget, bed, bedTarget, feedOverride }, progress,
 *       alarms: [{ t, text }], unknown }
 * `at` is the position the device REPORTED (`frame`: machine, or work when it reported WPos). `offset` is the work
 * offset that puts a machine position in the program's frame, and `offsetFrom` says where it was read:
 *   report       the WCO the controller reported (GRBL sends it with one status report in ten to thirty, and a reader
 *                keeps it until the next: grbl doc/markdown/interface.md "WCO"), so it holds across the reports
 *                without one until a command changes an offset or the frame (G10, G92, G43.1, G49, a G54…G59.3, M2,
 *                M30, $RST), a reset, or a state unknown;
 *   parameters   else the controller's `$#` answer (a reply record), for the frame the commands selected (`wcs`):
 *                that frame + G92 + the tool length offset on Z, read since the last command that changed one.
 * `workAt` is the reported position in the program's frame: `at` itself when the device reported work coordinates,
 * else `at − offset`, else null (an offset that was never read is not guessed; nor is the frame in use). `sent` counts the command records (each G-code line sent to the channel).
 * `sentSinceInput` counts them since the last program started (a note record `{ kind: 'note', program: <name> }`,
 * written before the program's first line), so its position gives the program line running. `lastCommand` is the last
 * one's text, `program` the name. `unknown` is true when the last state said so, or when the device reported no state
 * at all. The twin then draws no tool, not the last place the tool was.
 */
export function twinFromRecords(records, t = Infinity) {
    let status = 'unknown', at = null, frame = null, offset = null, offsetFrom = null, workAt = null, since = null, sent = 0, lastCommand = null, progress = null, sentSinceInput = 0, program = null;
    // wco: the last WCO reported; wcs: the frame the commands selected; params: what `$#` answered since a change.
    let wco = null, wcs = null, params = {};
    const values = {}, alarms = [];
    const inFrame = () => {
        if (frame === 'work' || !at)
            return frame === 'work' ? [at, null, null] : [null, null, null];
        if (wco)
            return [at.map((x, i) => x - wco[i]), wco, 'report'];
        const own = params[wcs], shift = params.G92, tlo = params.TLO?.at(-1);
        const sum = own && shift && Number.isFinite(tlo) ? [own[0] + shift[0], own[1] + shift[1], own[2] + shift[2] + tlo] : null;
        return sum?.every(Number.isFinite) ? [at.map((x, i) => x - sum[i]), sum, 'parameters'] : [null, null, null];
    };
    for (const r of records ?? []) {
        if (Number.isFinite(t) && Date.parse(r.t) > t)
            break;
        if (r.kind === 'command') {
            sent++;
            sentSinceInput++;
            lastCommand = typeof r.line === 'string' ? r.line : typeof r.text === 'string' ? r.text : r.verb ?? null;
            const change = offsetChange(r);
            if (change.frame !== undefined)
                wcs = change.frame;
            if (change.frame !== undefined || change.values)
                wco = null;
            if (change.values)
                params = {};
            if (change.frame !== undefined || change.values)
                [workAt, offset, offsetFrom] = inFrame();
        }
        else if (r.kind === 'reply' && typeof r.text === 'string') {
            const read = parseParameters(r.text.split(/\r?\n/));
            if (Object.keys(read).length) {
                params = { ...params, ...read };
                [workAt, offset, offsetFrom] = inFrame();
            }
        }
        else if (r.kind === 'note' && typeof r.program === 'string') {
            // A program starts here (the host writes the note that names it before its first line): lines count from it.
            sentSinceInput = 0;
            program = r.program;
        }
        else if (r.kind === 'state') {
            status = r.status ?? 'unknown';
            since = r.t ?? since;
            if (status === 'unknown') {
                at = null;
                offset = null;
                offsetFrom = null;
                workAt = null;
                wco = null;
                params = {};
                continue;
            }
            const v = r.values ?? {};
            if (r.offset && ['x', 'y', 'z'].every(k => num(r.offset[k]) !== null))
                wco = [r.offset.x, r.offset.y, r.offset.z];
            if (['x', 'y', 'z'].every(k => num(v[k]) !== null)) {
                at = [v.x, v.y, v.z];
                frame = r.frame === 'work' ? 'work' : r.src === 'sim' ? 'work' : 'machine';
                [workAt, offset, offsetFrom] = inFrame();
            }
            for (const k of ['spindle', 'spindleTarget', 'laser', 'nozzle', 'nozzleTarget', 'bed', 'bedTarget', 'feedOverride'])
                if (num(v[k]) !== null)
                    values[k] = v[k];
            if (num(r.progress) !== null)
                progress = r.progress;
            if (ALARM_STATUS.test(status))
                alarms.push({ t: r.t, text: r.error ?? r.text ?? status });
        }
        else if (r.kind === 'event' && (r.level === 'error' || /alarm|error|fault/i.test(String(r.text ?? r.event ?? ''))))
            alarms.push({ t: r.t, text: String(r.text ?? r.event ?? 'alarm') });
    }
    return { source: 'live', status, at: status === 'unknown' ? null : at, frame, offset, offsetFrom, wcs, workAt, since, sent, sentSinceInput, program, lastCommand, values, progress, alarms: alarms.slice(-5), unknown: status === 'unknown' || at === null };
}

/**
 * The commands a program sends, one per non-blank line (comments stripped), as the drivers send them. So the n-th
 * command record of a run of this program is `commandLines[n - 1]`, and its source line is known.
 */
export function commandLines(text) {
    const out = [];
    for (const [i, raw] of String(text ?? '').split(/\r?\n/).entries()) {
        const line = raw.replace(/\([^)]*\)/g, '').split(';')[0].trim();
        if (line && line !== '%')
            out.push({ line: i + 1, text: line.toUpperCase() });
    }
    return out;
}

/**
 * How far a reported position is from what the program commanded at the line the machine is on: the distance to the
 * nearest move of that line (and the move before it, which may still be finishing). The position is read in the
 * program's frame: the work position the twin folded (`workAt`, from WPos or from MPos and the reported WCO). Null when
 * it cannot be known: no position, no program, or a machine position whose work offset the controller never reported.
 *   → { mm, line, over: mm > tolerance } | null
 */
export function deviation(timeline, twin, line, { tolerance = DEVIATION_TOLERANCE_MM } = {}) {
    const p = twin?.workAt ?? (twin?.frame === 'work' ? twin.at : null);
    if (!timeline?.moves?.length || !p || !Number.isFinite(line))
        return null;
    let best = Infinity;
    const moves = timeline.moves;
    for (let i = 0; i < moves.length; i++) {
        if (moves[i].line !== line && moves[i + 1]?.line !== line)
            continue;
        best = Math.min(best, pointSegment(p, moves[i].from, moves[i].to));
    }
    if (!Number.isFinite(best))
        return null;
    return { mm: best, line, over: best > tolerance };
}

/** The progress of a live job through a program: the source line of the last command sent, and the fraction sent. */
export function liveLine(program, twin) {
    const cmds = commandLines(program);
    const n = twin?.sentSinceInput ?? 0;
    if (!cmds.length || n <= 0)
        return { line: null, index: 0, of: cmds.length, progress: twin?.progress ?? 0 };
    const c = cmds[Math.min(n, cmds.length) - 1];
    return { line: c.line, text: c.text, index: Math.min(n, cmds.length), of: cmds.length, progress: twin?.progress ?? Math.min(1, n / cmds.length) };
}

/**
 * What the twin says beside the machine, as data. `state` is `simulateAt` or `twinFromRecords` (+ `line`/`text` for a
 * live job); `dev` is `deviation`. → [{ kind, level: 'info' | 'warn' | 'error', ...values }]
 *   line       { line, of, text }            the line running
 *   sent       { text }                      the last line sent, when no program is here to number it
 *   feed       { mmPerMin, commanded? }      the commanded feed of the move running (simulation; live: `commanded`)
 *   spindle    { rpm, target }               measured / commanded spindle speed
 *   laser      { power }                     beam power, 0..1 (simulation: S against the program's max)
 *   extruder   { nozzle, target, bed, bedTarget }
 *   progress   { fraction }
 *   alarm      { text }                      a status or event the device reported
 *   deviation  { mm, line }                  reported position off the commanded move by more than the tolerance
 *   unknown    { since }                     the device's state is unknown: the twin draws no tool
 *   simulated  {}                            a simulation: not the machine
 */
export function annotate(state, { program = null, dev = null, feed = null, laserMax = 1000 } = {}) {
    const out = [];
    if (!state)
        return out;
    if (state.source === 'simulation') {
        out.push({ kind: 'simulated', level: 'info' });
        if (Number.isFinite(state.line))
            out.push({ kind: 'line', level: 'info', line: state.line, of: program?.lines ?? null, text: program?.text?.split(/\r?\n/)[state.line - 1]?.trim() ?? null });
        if (state.feed)
            out.push({ kind: 'feed', level: 'info', mmPerMin: state.feed });
        if (state.type === 'laser' && Number.isFinite(state.s))
            out.push({ kind: 'laser', level: 'info', power: Math.max(0, Math.min(1, state.s / laserMax)) });
        out.push({ kind: 'progress', level: 'info', fraction: state.progress });
        return out;
    }
    if (state.unknown)
        out.push({ kind: 'unknown', level: 'warn', since: state.since });
    if (Number.isFinite(state.line))
        out.push({ kind: 'line', level: 'info', line: state.line, of: state.of ?? null, text: state.text ?? state.lastCommand ?? null });
    else if (state.lastCommand)
        out.push({ kind: 'sent', level: 'info', text: state.lastCommand });
    // What the program commands at that line (the caller reads it off the timeline): what the host told the machine, not a measurement.
    if (Number.isFinite(feed) && feed > 0)
        out.push({ kind: 'feed', level: 'info', mmPerMin: feed, commanded: true });
    const v = state.values ?? {};
    if (v.spindle !== undefined || v.spindleTarget !== undefined)
        out.push({ kind: 'spindle', level: 'info', rpm: v.spindle ?? null, target: v.spindleTarget ?? null });
    if (v.laser !== undefined)
        out.push({ kind: 'laser', level: 'info', power: v.laser });
    if (v.nozzle !== undefined || v.bed !== undefined)
        out.push({ kind: 'extruder', level: 'info', nozzle: v.nozzle ?? null, target: v.nozzleTarget ?? null, bed: v.bed ?? null, bedTarget: v.bedTarget ?? null });
    if (Number.isFinite(state.progress))
        out.push({ kind: 'progress', level: 'info', fraction: state.progress });
    for (const a of state.alarms ?? [])
        out.push({ kind: 'alarm', level: 'error', text: a.text, t: a.t });
    if (dev?.over)
        out.push({ kind: 'deviation', level: 'warn', mm: dev.mm, line: dev.line });
    return out;
}
