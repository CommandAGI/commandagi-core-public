/**
 * Reviewing a recorded run (docs/testing.md § test review, docs/worlds-and-runs.md § annotations): the pure half of
 * the run replay's annotations, its file versions, its test verdict and its speed review. Plain data, no DOM: node
 * tests it. The run replay (editors/run.js) and a folder of runs (runs-folder.js) draw it.
 */

/** A path read against a folder: `../` climbs, `./` stays. Null when it climbs above the drive's root. */
export function resolvePath(dir, ref) {
    const out = String(dir ?? '').split('/').filter(Boolean);
    for (const part of String(ref ?? '').split('/')) {
        if (!part || part === '.')
            continue;
        if (part === '..') {
            if (!out.length)
                return null;
            out.pop();
        }
        else
            out.push(part);
    }
    return out.join('/');
}

/**
 * Where a run sits in a batch: `<batch>/runs/<run>/run.json` → { batch, runs, run }, else null. A batch is a folder
 * whose `runs/` holds the runs of one test session, one per recorded case.
 */
export function batchOf(runJsonPath) {
    const parts = String(runJsonPath ?? '').split('/');
    if (parts.length < 3 || parts.at(-1) !== 'run.json' || parts.at(-3) !== 'runs')
        return null;
    return { batch: parts.slice(0, -3).join('/'), runs: parts.slice(0, -1 - 1).join('/'), run: parts.at(-2) };
}

/** The lines of `after` that `before` does not have (a longest common subsequence of the middle), and where lines went. */
export function lineChanges(before, after) {
    const added = new Set(), removed = new Set();
    if (before === null || before === undefined)
        return { added, removed };
    let s = 0;
    while (s < before.length && s < after.length && before[s] === after[s])
        s++;
    let e = 0;
    while (e < before.length - s && e < after.length - s && before[before.length - 1 - e] === after[after.length - 1 - e])
        e++;
    const a = before.slice(s, before.length - e), b = after.slice(s, after.length - e);
    // Past this size the table costs more than it tells: every changed line is marked as added.
    if (a.length * b.length > 4e6) {
        b.forEach((_, i) => added.add(s + i));
        return { added, removed };
    }
    const L = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
            L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            i++;
            j++;
        }
        else if (j < b.length && (i >= a.length || L[i][j + 1] >= L[i + 1][j])) {
            added.add(s + j);
            j++;
        }
        else {
            removed.add(s + j);
            i++;
        }
    }
    return { added, removed };
}

/**
 * A file-versions stream's records by file: Map(file → [{ t (ms), text | null, size? }]) in time order. A record is a
 * version of one watched file each time it changed (`text` null: the file was missing; `size` with null text: too
 * large to keep). Other records are left out.
 */
export function fileVersions(records) {
    const byFile = new Map();
    for (const r of records ?? []) {
        const t = Date.parse(r?.t);
        if (typeof r?.file !== 'string' || !Number.isFinite(t) || !(r.text === null || typeof r.text === 'string'))
            continue;
        if (!byFile.has(r.file))
            byFile.set(r.file, []);
        byFile.get(r.file).push({ t, text: r.text, ...(Number.isFinite(r.size) ? { size: r.size } : {}) });
    }
    for (const list of byFile.values())
        list.sort((a, b) => a.t - b.t);
    return byFile;
}
/** The version of a file at time t (the last written at or before t) and the one before it, or null before the first. */
export function versionAt(list, t) {
    let i = -1;
    for (let k = 0; k < (list?.length ?? 0) && list[k].t <= t; k++)
        i = k;
    return i < 0 ? null : { version: list[i], previous: i > 0 ? list[i - 1] : null, index: i };
}
/** The file written last at or before t, of several watched files ("follow"). */
export function lastWritten(byFile, t) {
    let best = null;
    for (const [file, list] of byFile ?? []) {
        const at = versionAt(list, t);
        if (at && (!best || at.version.t >= best.t))
            best = { file, t: at.version.t };
    }
    return best?.file ?? null;
}

/** The one line of a harness log that says what failed: the last exception, `not ok` or FAIL line, else the last line. */
export function failureCause(text) {
    const lines = String(text ?? '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    return lines.findLast(l => /^([\w.]*(Error|Exception)\b|not ok\b|FAIL\b|e2e:)|\b(exceeded|timed out)\b/i.test(l)) ?? lines.at(-1) ?? '';
}
/** A log line that reads as a failure (the log view marks it). */
export const failureLine = line => /(AssertionError|\bError\b|Traceback|\bFAIL\b|\bnot ok\b|\bfailed\b|exceeded|timed? ?out)/i.test(line) && !/^\s*(pass|ok)\b/i.test(line);

/**
 * A run's test verdict from run.json `test` alone: 'passed' | 'failed' | 'interrupted' | 'recording'. The e2e runner
 * writes passed or failed once the harness exits; a run recorded outside it ends complete or interrupted. A recording
 * that did not end is never a pass.
 */
export function verdictOf(test) {
    if (!test)
        return null;
    if (test.status === 'recording')
        return 'recording';
    if (test.status === 'failed' || test.error)
        return 'failed';
    return test.status === 'passed' || test.status === 'complete' ? 'passed' : 'interrupted';
}

/** The annotations shown over the picture at t: from their moment for `holdMs`, and the one in focus. */
export const nearPlayhead = (annotations, t, { holdMs = 3000, focus = null } = {}) => annotations.filter(a => a.id === focus || (t >= Date.parse(a.moment) - 50 && t <= Date.parse(a.moment) + holdMs));

/** The next record number of a stream: one past the last. */
export const nextSeq = records => (records?.at(-1)?.seq ?? 0) + 1;

/** The moments a person steps through with ←/→: every record and annotation, once each, in order. */
export const stepMoments = ticks => [...new Set(ticks.filter(Number.isFinite))].sort((a, b) => a - b);
/** The moment before or after t in `moments` (sorted), or null. */
export function stepFrom(moments, t, dir) {
    if (dir > 0)
        return moments.find(m => m > t + 1) ?? null;
    return moments.findLast(m => m < t - 1) ?? null;
}

/**
 * One step of a speed review (timeline.js reviewPlan) as the playhead moved from `from` to `to`: stop at the first open
 * annotation passed and not yet handled; with `dwell`, hold at the first remark or pin passed and not yet handled;
 * else jump over a stretch the plan skips, else go on. At the end, it ends.
 * → { stop } | { hold } | { skipTo } | { end: true } | null.
 */
export function reviewStep(plan, span, from, to, handled = new Set(), { dwell = false } = {}) {
    const passed = s => !handled.has(s.id) && s.t >= from - 1 && s.t <= to;
    const stop = plan.stops.find(passed), hold = dwell ? plan.captions.find(s => (s.state === 'remark' || s.state === 'pin') && passed(s)) : null;
    if (stop && (!hold || stop.t <= hold.t))
        return { stop };
    if (hold)
        return { hold };
    if (to >= span.end - 1)
        return { end: true };
    const inside = plan.segments.some(s => to >= s.from && to < s.to);
    if (!inside) {
        const next = plan.segments.find(s => s.from > to);
        return next ? { skipTo: next.from } : { end: true };
    }
    return null;
}

/** A folder's runs in the order they were recorded (run.json `started`, then id). */
export const batchOrder = runs => [...runs].sort((a, b) => (Date.parse(a.started) || 0) - (Date.parse(b.started) || 0) || String(a.id).localeCompare(String(b.id)));
/** The same recorded case in another batch's runs: the same harness and case. */
export const sameCase = (a, b) => !!a?.test && !!b?.test && a.test.harness === b.test.harness && a.test.case === b.test.case;
const firstStarted = runs => Math.min(...runs.map(r => Date.parse(r.started)).filter(Number.isFinite));
/**
 * The batches of a results folder in the order they were recorded: each batch's earliest run (run.json `started`),
 * then its folder's name. A batch with no readable run is left out. `batches`: [{ batch, runs }], runs in batchOrder.
 */
export const batchesInOrder = batches => batches.filter(b => b.runs.length).sort((a, b) => (firstStarted(a.runs) - firstStarted(b.runs)) || String(a.batch).localeCompare(String(b.batch)));
/**
 * The same case recorded last before `run` in other batches: the latest run.json `started` before its own, never a
 * folder's name. → that run, or null.
 */
export function previousRun(batches, run) {
    const before = Date.parse(run?.started);
    let best = null;
    for (const b of batches)
        for (const r of b.runs)
            if (sameCase(r, run) && r.path !== run.path && Date.parse(r.started) < before && (!best || Date.parse(r.started) > Date.parse(best.started)))
                best = r;
    return best;
}

/**
 * How a recorded case lays out its video and its watched file. run.json `test.layout` is a tree of views (the journey
 * recorder writes it, layoutTree):
 *   { kind: 'view', view: 'video' }                                       the video alone
 *   { kind: 'view', view: 'file', file }                                  the file alone (code only)
 *   { kind: 'split', axis: 'x' | 'y', ratio, children: [video, file] }    beside, or stacked (axis y)
 * The person's choice in the replay is one of REVIEW_LAYOUTS.
 */
export const REVIEW_LAYOUTS = ['beside', 'stacked', 'video', 'code'];
/** A `test.layout` tree → { mode (one of REVIEW_LAYOUTS), ratio, file }, or null when it is no layout. */
export function layoutOf(layout) {
    if (layout?.kind === 'view' && (layout.view === 'video' || layout.view === 'file'))
        return { mode: layout.view === 'file' ? 'code' : 'video', ratio: 0.5, file: layout.view === 'file' && typeof layout.file === 'string' ? layout.file : null };
    if (layout?.kind !== 'split' || (layout.axis !== 'x' && layout.axis !== 'y'))
        return null;
    const file = Array.isArray(layout.children) ? layout.children.find(c => c?.kind === 'view' && c.view === 'file')?.file : undefined;
    return { mode: layout.axis === 'y' ? 'stacked' : 'beside', ratio: Number.isFinite(layout.ratio) && layout.ratio > 0 && layout.ratio < 1 ? layout.ratio : 0.5, file: typeof file === 'string' ? file : null };
}
/** One of REVIEW_LAYOUTS as the tree `test.layout` holds. The modes that show a file need its name. */
export function layoutTree(mode, { file = null, ratio = 0.5 } = {}) {
    // The errors are faults of the recorder that calls it (a journey's code), read by its author.
    if (!REVIEW_LAYOUTS.includes(mode)) // i18n-ignore: a fault of the caller
        throw Error(`a layout is one of ${REVIEW_LAYOUTS.join(', ')}, not ${JSON.stringify(mode)}`);
    if (mode === 'video')
        return { kind: 'view', view: 'video' };
    if (typeof file !== 'string' || !file) // i18n-ignore: a fault of the caller
        throw Error(`the ${mode} layout shows a watched file: name it`);
    if (mode === 'code')
        return { kind: 'view', view: 'file', file };
    if (!(Number.isFinite(ratio) && ratio > 0 && ratio < 1)) // i18n-ignore: a fault of the caller
        throw Error('a split\'s ratio is between 0 and 1');
    return { kind: 'split', axis: mode === 'stacked' ? 'y' : 'x', ratio, children: [{ kind: 'view', view: 'video' }, { kind: 'view', view: 'file', file }] };
}

/**
 * A recorded journey's steps (its events stream: `event: 'step'`, the screenshot at `file`, relative to the run's
 * folder; the recorder keeps it in evidence/), in time order: [{ t (ms), label, file }].
 */
export const stepsOf = records => (records ?? []).filter(r => r?.kind === 'event' && r.event === 'step' && typeof r.file === 'string' && Number.isFinite(Date.parse(r.t)))
    .map(r => ({ t: Date.parse(r.t), label: typeof r.label === 'string' ? r.label : '', file: r.file })).sort((a, b) => a.t - b.t);
