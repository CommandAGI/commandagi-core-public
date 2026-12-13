/**
 * Robot experiments in simulation (docs/formats.md § trials): a `<name>.trials.json` names the design its trials run in
 * by ref (`of`: `<name>.3d.tsx` beside it, `../<name>/<name>.3d.tsx`, or an address), the parameter
 * settings to try (a sweep — every combination of listed values — or the rows of a sheet), how many trials of each, a
 * seeded jitter that makes the trials of one setting differ, how long a trial runs, and the declared criterion that
 * scores it a success. Running it (runtime/adapters/sim-trials.js) writes each trial as its own simulation run and one
 * sweep run whose `outcomes` stream is the outcomes table (one record per trial, then one per setting). Pure: this file
 * validates and plans; it runs nothing.
 *
 * {
 *   "name": "arm reach: stiffness sweep", "of": "arm-reach.3d.tsx",
 *   "sweep": { "stiffness": [20, 60, 150, 300] }  |  "sheet": "trials.csv",
 *   "repeats": 5, "jitter": { "shoulder": 0.05 }, "seed": 1, "duration": 3,
 *   "success": "ball.x > 1.2", "when": "end" | "any", "score": "ball.x"
 * }
 */
import { parseDelimited } from './table.js';
import { validRef } from './worlds.js';
import { codeFile } from './catalogs.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
export const TRIAL_OUTCOMES = Object.freeze({ id: 'outcomes', dir: 'out', medium: 'records', format: 'trial-outcome' });
/** A sheet's path relative to the trials file: a plain relative path. */
const relPath = p => typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.includes('\\') && !/^[a-z][a-z0-9+.-]*:/i.test(p) && p.split('/').every(s => s !== '' && s !== '.');
export function validateTrials(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x))
        throw Error('an experiment is a JSON object');
    for (const k of Object.keys(x))
        if (!['name', 'description', 'of', 'sweep', 'sheet', 'repeats', 'jitter', 'seed', 'duration', 'success', 'when', 'score'].includes(k))
            throw Error(`experiment: unknown field ${k}`);
    if (typeof x.name !== 'string' || !x.name)
        throw Error('experiment: name required');
    if (!validRef(x.of) || !codeFile('\\.3d', 'i').test(x.of))
        throw Error('experiment: of must be a ref to the design its trials run in (<name>.3d.tsx)');
    if ((x.sweep === undefined) === (x.sheet === undefined))
        throw Error('experiment: give a sweep ({ parameter: [values] }) or a sheet (a .csv or .tsv of settings), one of them');
    if (x.sweep !== undefined) {
        const entries = Object.entries(x.sweep ?? {});
        if (!entries.length || !entries.every(([k, v]) => NAME.test(k) && Array.isArray(v) && v.length >= 1 && v.every(finite)))
            throw Error('experiment: sweep is { parameter: [numbers] }');
        if (entries.reduce((n, [, v]) => n * v.length, 1) > 10000)
            throw Error('experiment: the sweep has more than 10000 settings');
    }
    if (x.sheet !== undefined && !(relPath(x.sheet) && /\.(csv|tsv)$/i.test(x.sheet)))
        throw Error('experiment: sheet must be a relative path to a .csv or .tsv file');
    if (!Number.isInteger(x.repeats ?? 1) || (x.repeats ?? 1) < 1 || (x.repeats ?? 1) > 1000)
        throw Error('experiment: repeats is an integer from 1 to 1000');
    if (x.jitter !== undefined && !Object.entries(x.jitter).every(([k, v]) => NAME.test(k) && finite(v) && v >= 0))
        throw Error('experiment: jitter is { parameter: half-width >= 0 }');
    if (x.seed !== undefined && !(Number.isInteger(x.seed) && x.seed >= 0))
        throw Error('experiment: seed is a non-negative integer');
    if (!finite(x.duration) || x.duration <= 0 || x.duration > 3600)
        throw Error('experiment: duration (seconds of simulated time per trial) from 0 to 3600');
    if (typeof x.success !== 'string' || !x.success.trim())
        throw Error('experiment: success (an equation over the scene, true when not 0) required');
    if (x.when !== undefined && !['end', 'any'].includes(x.when))
        throw Error('experiment: when is end (judged at the end) or any (true at any step)');
    if (x.score !== undefined && (typeof x.score !== 'string' || !x.score.trim()))
        throw Error('experiment: score is an equation');
    return x;
}
/**
 * The settings an experiment tries, in order: every combination of its sweep (the first parameter varies slowest), or its
 * sheet's rows (`sheetText`: it uses the columns that name a parameter of the scene, a `trial`/`id` column labels the
 * row, and it ignores other columns). Each setting is { label, params }.
 */
export function trialSettings(x, { sheetText, parameters = {} } = {}) {
    if (x.sweep) {
        let out = [{}];
        for (const [k, vs] of Object.entries(x.sweep))
            out = out.flatMap(s => vs.map(v => ({ ...s, [k]: v })));
        for (const k of Object.keys(x.sweep))
            if (!(k in parameters))
                throw Error(`experiment: ${k} is not a parameter of the simulation`);
        return out.map(p => ({ label: Object.entries(p).map(([k, v]) => `${k}=${v}`).join(' '), params: p }));
    }
    const { rows } = parseDelimited(String(sheetText ?? ''), /\.tsv$/i.test(x.sheet) ? '\t' : ',');
    const body = rows.filter(r => r.some(c => String(c).trim() !== ''));
    if (body.length < 2)
        throw Error(`experiment: sheet ${x.sheet} has no rows`);
    const head = body[0].map(c => String(c).trim()), used = head.filter(c => c in parameters), labelCol = head.findIndex(c => c === 'trial' || c === 'id');
    if (!used.length)
        throw Error(`experiment: no column of ${x.sheet} names a parameter of the simulation (${Object.keys(parameters).join(', ')})`);
    return body.slice(1).map((r, i) => {
        const params = {};
        for (const c of used) {
            const v = Number(r[head.indexOf(c)]);
            if (!Number.isFinite(v))
                throw Error(`experiment: sheet row ${i + 2}, ${c} is not a number`);
            params[c] = v;
        }
        return { label: labelCol >= 0 ? `${head[labelCol]} ${r[labelCol]}` : Object.entries(params).map(([k, v]) => `${k}=${v}`).join(' '), params };
    });
}
/** mulberry32 */
const rng = seed => { let a = (seed >>> 0) || 0x9e3779b9; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
/**
 * Every trial, in the order it runs: { trial (1-based), setting (0-based), label, params } where params is the setting
 * with each jittered parameter moved uniformly within +/- its half-width (drawn from the experiment's seed, so the same
 * file gives the same trials) and held inside the parameter's declared bounds.
 */
export function planTrials(x, settings, parameters = {}) {
    const r = rng((x.seed ?? 0) + 17), repeats = x.repeats ?? 1, out = [];
    settings.forEach((s, si) => {
        for (let k = 0; k < repeats; k++) {
            const params = { ...s.params };
            for (const [name, half] of Object.entries(x.jitter ?? {})) {
                const p = parameters[name];
                if (!p)
                    throw Error(`experiment: jitter names ${name}, which is not a parameter of the simulation`);
                const base = params[name] ?? p.value, v = base + (r() * 2 - 1) * half;
                params[name] = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, v));
            }
            out.push({ trial: out.length + 1, setting: si, label: s.label, params });
        }
    });
    return out;
}
/** Per setting: trials, successes, success rate and the mean score (null without scores). */
export function summarise(settings, outcomes) {
    return settings.map((s, si) => {
        const mine = outcomes.filter(o => o.setting === si), scores = mine.map(o => o.score).filter(finite);
        return { setting: si, label: s.label, params: s.params, trials: mine.length, successes: mine.filter(o => o.success).length, success_rate: mine.length ? mine.filter(o => o.success).length / mine.length : 0, mean_score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null };
    });
}
