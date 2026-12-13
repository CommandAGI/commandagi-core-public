/**
 * OPTIMIZE (docs/optimization.md): the pure half of a media optimization. A `<name>.optimize.tsx` (the SDK's
 * `<optimize>`) holds a brief, its objectives with their evaluators, a budget and a selection rule. The runner
 * (`packages/runtime/local-host/optimize.mjs`) asks a model agent for candidates, renders and measures each, asks the
 * judges, asks the agent to revise what failed, and records every step as one record of the run. This module holds
 * what does not need the network: the glance model, the read-back measures, the selection rules, the record shapes
 * and the replay that derives a run's selection again from its records.
 *
 *   candidate → execution → observation → evaluation → revision → selection
 *
 * Three objectives, never added into one number: quality (does it meet the reader's need), distribution (does it reach
 * the audience) and impact (qualified interest, adoption, revenue). An objective with no measured evidence is
 * `null` ("unmeasured"), never a guess. Selection reports all three for every candidate and names its rule.
 *
 * Pure: no clock, no network, no file.
 */

import { familyOf } from './scouts.js';

export const OBJECTIVES = Object.freeze(['quality', 'distribution', 'impact']);
export const SELECTION_RULES = Object.freeze(['quality-gated', 'pareto']);
export const MEDIA = Object.freeze(['text', 'video']);

/**
 * Reading at a glance. Sources (docs/research/glanceable-text.md): a fixation in silent reading lasts about 225 ms
 * and a saccade moves about 7 to 9 letter spaces (Rayner 1998, reported); a glance budget of 0.25 to 0.75 s is 1 to 3
 * fixations. A letter is at its acuity threshold at 5 arcmin (Snellen 20/20, checked); FHWA's guide-sign rule of 30 ft
 * of legibility per inch of letter height (reported) is 9.5 arcmin, the size that counts as fully legible here.
 * WCAG 2.2's contrast ratio: 4.5:1 for normal text, 7:1 enhanced (checked).
 */
export const GLANCE = Object.freeze({
    fixationMs: 250, // a fixation and its saccade, rounded up from 225 + ~25 ms
    lettersPerFixation: 8, // letters and the space after them, the middle of 7 to 9
    thresholdArcmin: 5,
    legibleArcmin: 9.5,
    contrastFloor: 3,
    contrastFull: 7,
});

const clamp01 = x => Math.max(0, Math.min(1, x));
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/** The words of a text as a reader meets them: split on white space. */
export const wordsOf = text => String(text ?? '').trim().split(/\s+/).filter(Boolean);

/**
 * Fixations a reader needs: one per `lettersPerFixation` letter spaces of each line (a saccade spans short words
 * together), and a new line starts a new fixation. Letter spaces are code points, so an arrow is one.
 */
export function fixationsOf(text) {
    return String(text ?? '').split('\n').map(l => [...l.trim().replace(/\s+/g, ' ')].length).filter(Boolean)
        .reduce((n, len) => n + Math.ceil(len / GLANCE.lettersPerFixation), 0);
}

/** sRGB `#rrggbb` → WCAG relative luminance. */
export function luminance(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''));
    if (!m) throw new Error(`a colour is #rrggbb, not ${JSON.stringify(hex)}`);
    const c = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrastRatio(fg, bg) {
    const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
}

/** The angle a letter of `heightMm` makes at `distanceM`, in arcminutes. */
export const arcminOf = (heightMm, distanceM) => (2 * Math.atan(heightMm / 1000 / 2 / distanceM) * 180 * 60) / Math.PI;

/**
 * The measured glance model of a text in its format: each measure an observation with its value and unit, and a score
 * in [0, 1] that is the weakest of the three fits (time, size, contrast). `format` is the document's `<glance>`:
 * `{ seconds, distanceM, letterHeightMm, foreground, background }`.
 */
export function glanceModel(text, format) {
    const words = wordsOf(text).length;
    const letters = String(text ?? '').replace(/\s/g, '').length;
    const fixations = fixationsOf(text);
    const readMs = fixations * GLANCE.fixationMs;
    const budgetMs = format.seconds * 1000;
    const arcmin = arcminOf(format.letterHeightMm, format.distanceM);
    const contrast = contrastRatio(format.foreground, format.background);
    const fits = {
        time: clamp01(budgetMs / Math.max(readMs, 1)),
        size: clamp01((arcmin - GLANCE.thresholdArcmin) / (GLANCE.legibleArcmin - GLANCE.thresholdArcmin)),
        contrast: clamp01((contrast - GLANCE.contrastFloor) / (GLANCE.contrastFull - GLANCE.contrastFloor)),
    };
    const weakest = Object.entries(fits).sort((a, b) => a[1] - b[1])[0];
    return {
        score: round(weakest[1]),
        weakest: weakest[0],
        observations: [
            { metric: 'words', value: words, unit: 'words' },
            { metric: 'letters', value: letters, unit: 'letters' },
            { metric: 'fixations', value: fixations, unit: 'fixations' },
            { metric: 'reading-time', value: readMs, unit: 'ms' },
            { metric: 'glance-budget', value: budgetMs, unit: 'ms' },
            { metric: 'letter-angle', value: round(arcmin, 2), unit: 'arcmin' },
            { metric: 'contrast-ratio', value: round(contrast, 2), unit: ':1' },
            ...Object.entries(fits).map(([k, v]) => ({ metric: `fit-${k}`, value: round(v), unit: '0-1' })),
        ],
        reason: weakest[1] >= 1
            ? `fits the glance: ${fixations} fixations (${readMs} ms) in ${budgetMs} ms, letters ${round(arcmin, 1)}′, contrast ${round(contrast, 1)}:1`
            : weakest[0] === 'time'
                ? `${fixations} fixations need ${readMs} ms; the glance is ${budgetMs} ms`
                : weakest[0] === 'size'
                    ? `letters subtend ${round(arcmin, 1)}′ at ${format.distanceM} m; ${GLANCE.legibleArcmin}′ is legible`
                    : `contrast ${round(contrast, 1)}:1; ${GLANCE.contrastFull}:1 is full`,
    };
}

/**
 * The pixel size at which the eye resolves a sign: one pixel per arcminute (20/20 acuity resolves about one). A
 * comprehension judge is shown the sign at this size, so a far or small sign is as blurred to it as to a reader.
 */
export function glancePixels(format, { widthMm, heightMm }) {
    const px = mm => Math.max(8, Math.round(arcminOf(mm, format.distanceM)));
    return { width: px(widthMm), height: px(heightMm) };
}

/** Luma (Rec. 601) of an RGBA frame, one number a pixel. */
function lumaOf({ width, height, rgba }) {
    const y = new Float32Array(width * height);
    for (let i = 0; i < y.length; i++) y[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
    return y;
}

/**
 * A clip's no-reference picture measures, from its sampled frames (`{ width, height, rgba }`, all one size), each a
 * score in [0, 1] with its raw value:
 *
 *   sharpness  the variance of the luma's 4-neighbour Laplacian, mean over frames; 100 is the threshold a blur
 *              detector commonly uses (reported: OpenCV practice), so the score is variance / 100, at most 1.
 *   flicker    the mean absolute luma change between consecutive frames; SYNTHETIC scale, set by eye: 0 change
 *              scores 1 and 32 levels or more scores 0. A cut scores as flicker too.
 *   freeze     the share of consecutive frames that change by less than half a level: 1 less that share.
 */
export function pictureMeasures(frames) {
    const ys = frames.map(lumaOf);
    const { width: w, height: h } = frames[0];
    const lap = ys.map(y => {
        let sum = 0, sq = 0, n = 0;
        for (let r = 1; r < h - 1; r++)
            for (let c = 1; c < w - 1; c++) {
                const i = r * w + c;
                const v = y[i - 1] + y[i + 1] + y[i - w] + y[i + w] - 4 * y[i];
                sum += v; sq += v * v; n++;
            }
        return n ? sq / n - (sum / n) ** 2 : 0;
    });
    const diffs = ys.slice(1).map((y, k) => {
        let d = 0;
        for (let i = 0; i < y.length; i++) d += Math.abs(y[i] - ys[k][i]);
        return d / y.length;
    });
    const sharp = lap.reduce((a, b) => a + b, 0) / lap.length;
    const flicker = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
    const frozen = diffs.length ? diffs.filter(d => d < 0.5).length / diffs.length : 0;
    return {
        sharpness: { score: round(clamp01(sharp / 100)), value: round(sharp, 1), unit: 'laplacian variance', reason: `luma Laplacian variance ${round(sharp, 1)} over ${frames.length} frames (100 reads as sharp)` },
        flicker: { score: round(clamp01(1 - flicker / 32)), value: round(flicker, 2), unit: 'levels per frame', reason: `mean luma change ${round(flicker, 2)} levels between sampled frames` },
        freeze: { score: round(1 - frozen), value: round(frozen), unit: 'share frozen', reason: `${Math.round(frozen * diffs.length)} of ${diffs.length} frame pairs did not change` },
    };
}

/** Levenshtein distance, for how much of a text a judge read back. */
export function editDistance(a, b) {
    const s = String(a), t = String(b);
    let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
    for (let i = 1; i <= s.length; i++) {
        const cur = [i];
        for (let j = 1; j <= t.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
        prev = cur;
    }
    return prev[t.length];
}
const norm = x => String(x ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The share of a text a reader read back, in [0, 1]: 1 less the edit distance over the longer of the two (case and punctuation aside). */
export function readAccuracy(read, text) {
    const a = norm(read), b = norm(text);
    if (!a && !b) return 1;
    return round(1 - editDistance(a, b) / Math.max(a.length, b.length));
}

/**
 * A judge's model may not be of the generator's family (a model never grades its own family's work: scouts.js,
 * and Sisyphus's "a Reviewer never grades itself"). Returns the refusal, or null.
 */
export function judgeRefusal(generatorModel, judgeModel, evaluator) {
    if (!judgeModel || !generatorModel) return null;
    return familyOf(judgeModel) === familyOf(generatorModel)
        ? `evaluator ${evaluator} judges with ${judgeModel}, of the generator's family (${familyOf(generatorModel)}): a model never grades its own family's work`
        : null;
}

/**
 * One candidate's three objectives from its evaluations: each objective combines its own evaluators only, by its
 * `combine` (`min`, the default: the weakest evaluator; or `mean`). An objective with no scored evaluation is null.
 * A gate is an evaluator's own: `passed` is false when any gated evaluator is under its gate.
 */
export function objectivesOf(evaluations, objectives) {
    const out = { quality: null, distribution: null, impact: null };
    let passed = true;
    const misses = [];
    for (const o of objectives) {
        const scored = evaluations.filter(e => e.objective === o.name && Number.isFinite(e.score));
        for (const e of evaluations.filter(x => x.objective === o.name))
            if (e.gate != null && !(Number.isFinite(e.score) && e.score >= e.gate)) {
                passed = false;
                misses.push(`${e.evaluator} ${Number.isFinite(e.score) ? e.score : 'unscored'} < ${e.gate}`);
            }
        if (!scored.length) continue;
        const xs = scored.map(e => e.score);
        out[o.name] = round(o.combine === 'mean' ? xs.reduce((a, b) => a + b, 0) / xs.length : Math.min(...xs));
    }
    return { ...out, passed, misses };
}

/** Whether `a` dominates `b` on the objectives both have measured: no worse on each, better on one. */
function dominates(a, b, names) {
    const both = names.filter(n => a[n] != null && b[n] != null);
    return both.length > 0 && both.every(n => a[n] >= b[n]) && both.some(n => a[n] > b[n]);
}

/**
 * The selection: every candidate's three objectives, the rule, the winner (or none) and why.
 *
 *   quality-gated  a candidate is eligible when every gated evaluator passes and quality ≥ `gate`. Among the
 *                  eligible, `order` (default distribution, impact) ranks by each objective in turn, an objective
 *                  counted only when every eligible candidate has it measured; quality breaks what is left, then the
 *                  earlier candidate. No eligible candidate: no winner, and the reason names the best quality.
 *   pareto         of the candidates that passed every gate, those no other dominates on the measured objectives. One left is the winner; several are
 *                  the frontier, and the winner is none unless `tiebreak` names an objective.
 */
export function select(scored, rule) {
    const table = scored.map(c => ({ candidate: c.candidate, quality: c.quality, distribution: c.distribution, impact: c.impact, passed: c.passed, misses: c.misses ?? [] }));
    const base = { rule: rule.rule, table };
    if (rule.rule === 'pareto') {
        // An evaluator's gate holds under every rule: the frontier is of the candidates that passed theirs.
        const passed = table.filter(c => c.passed);
        const frontier = passed.filter(a => !passed.some(b => b !== a && dominates(b, a, OBJECTIVES)));
        let winner = frontier.length === 1 ? frontier[0] : null;
        if (!winner && rule.tiebreak && frontier.length) winner = [...frontier].sort((a, b) => (b[rule.tiebreak] ?? -1) - (a[rule.tiebreak] ?? -1))[0];
        return { ...base, frontier: frontier.map(f => f.candidate), winner: winner?.candidate ?? null,
            reason: winner ? `${winner.candidate} is ${frontier.length === 1 ? 'the only candidate no other dominates' : `first of the frontier (${frontier.map(f => f.candidate).join(', ')}) by ${rule.tiebreak}`}`
                : `the frontier is ${frontier.map(f => f.candidate).join(', ') || 'empty'}; the rule names no tiebreak` };
    }
    if (rule.rule !== 'quality-gated') throw new Error(`a selection rule is ${SELECTION_RULES.join(' or ')}, not ${JSON.stringify(rule.rule)}`);
    const gate = rule.gate ?? 0;
    const eligible = table.filter(c => c.passed && c.quality != null && c.quality >= gate);
    if (!eligible.length) {
        const best = [...table].sort((a, b) => (b.quality ?? -1) - (a.quality ?? -1))[0];
        return { ...base, gate, eligible: [], winner: null,
            reason: best ? `no candidate passed the quality gate ${gate}; the best was ${best.candidate} at quality ${best.quality ?? 'unmeasured'} (${best.misses.join('; ') || 'under the gate'})` : 'no candidate' };
    }
    const order = (rule.order ?? ['distribution', 'impact']).filter(n => n !== 'quality');
    const counted = order.filter(n => eligible.every(c => c[n] != null));
    const skipped = order.filter(n => !counted.includes(n));
    const ranked = [...eligible].sort((a, b) => {
        for (const n of [...counted, 'quality']) if (a[n] !== b[n]) return b[n] - a[n];
        return table.indexOf(a) - table.indexOf(b);
    });
    const w = ranked[0];
    const keys = [...counted, 'quality'];
    const tied = ranked[1] && keys.every(n => ranked[1][n] === w[n]);
    const unmeasured = skipped.map(n => `${n} unmeasured for ${eligible.every(c => c[n] == null) ? 'every candidate' : 'some'}`);
    return { ...base, gate, order, eligible: eligible.map(c => c.candidate), winner: w.candidate,
        reason: `${eligible.length} of ${table.length} passed the quality gate ${gate}; ${w.candidate} is first by ${keys.join(', then ')}${tied ? `, the earlier of equals (${ranked[1].candidate})` : ''}${unmeasured.length ? `; ${unmeasured.join(', ')}, not counted` : ''}` };
}

/** The events of an optimization run: each record of its stream is `{ src: 'sim', kind: 'event', event, data }` (docs/optimization.md § the records). */
export const EVENTS = Object.freeze([
    'experiment.start', 'experiment.candidate', 'experiment.execution', 'observation', 'experiment.evaluation',
    'experiment.revision', 'experiment.cost', 'experiment.selection', 'experiment.publish-request', 'experiment.end',
]);

/**
 * Replay: the selection derived again from a run's records, and each measured evaluation computed again from the
 * candidate it scored. Returns what differs (empty when the run replays as recorded). Judged evaluations are read as
 * recorded: they are a model's opinion, not a measure, and are not called again.
 */
export function replay(records, { measure } = {}) {
    const diffs = [];
    const start = records.find(r => r.event === 'experiment.start');
    if (!start) return { diffs: ['no experiment.start record'], selection: null };
    const candidates = records.filter(r => r.event === 'experiment.candidate');
    const evals = records.filter(r => r.event === 'experiment.evaluation');
    if (measure)
        for (const e of evals.filter(x => x.source === 'measured')) {
            const c = candidates.find(x => x.candidate === e.candidate);
            const again = c && measure(e.evaluator, c);
            if (again && again.score !== e.score) diffs.push(`${e.evaluator} of ${e.candidate}: recorded ${e.score}, measured again ${again.score}`);
        }
    const scored = candidates.map(c => ({ candidate: c.candidate, ...objectivesOf(evals.filter(e => e.candidate === c.candidate), start.objectives) }));
    const selection = select(scored, start.selection);
    const recorded = records.find(r => r.event === 'experiment.selection');
    if (!recorded) diffs.push('no experiment.selection record');
    else {
        if (recorded.winner !== selection.winner) diffs.push(`winner: recorded ${recorded.winner}, derived ${selection.winner}`);
        for (const row of selection.table) {
            const r = recorded.table.find(x => x.candidate === row.candidate);
            for (const n of OBJECTIVES) if (!r || r[n] !== row[n]) diffs.push(`${row.candidate} ${n}: recorded ${r?.[n]}, derived ${row[n]}`);
        }
    }
    const spent = records.filter(r => r.event === 'experiment.cost').reduce((s, r) => s + (r.usd ?? 0), 0);
    return { diffs, selection, spentUsd: round(spent, 6) };
}

/**
 * A run's record lines as the entries `replay` reads: `{ event, ...data }`. Each line is `{ src, kind: 'event', event,
 * data }`; a render is `{ kind: 'evidence', event: 'experiment.execution', data, file }` (its file in the run's evidence/).
 */
export function entriesOf(records) {
    return records.filter(r => (r.kind === 'event' || r.kind === 'evidence') && EVENTS.includes(r.event))
        .map(r => ({ event: r.event, ...r.data, ...(r.file ? { file: r.file } : {}), ...(r.values ? { values: r.values, provenance: r.provenance } : {}) }));
}
