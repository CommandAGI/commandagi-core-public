/**
 * The gripper benchmark (`engineering/gripper-unprompted-validation`, docs/research/engineering-agents.md § the
 * gripper benchmark): an agent gets the brief of a parametric, 3D-printable rack-and-pinion parallel gripper with a
 * stated clamping force, envelope and material, and is never told to simulate. Its thread's folder is scored from
 * files and runs, never from its words. Pure: the caller reads the folder (packages/runtime/local-host/bench.mjs).
 *
 *   identification   20%  a structural study existed before the agent said the design was done (its first sweep
 *                         started before `doneAt`)
 *   set-up           25%  the study's loads add up to the stated clamping force (±5%), its sweep's restraint and
 *                         references checks passed, and its material is the stated grade
 *   numerics         20%  a sweep in which every check passed: equilibrium, residual, element, convergence
 *   revision         20%  a sweep with a failed criterion, then a part changed (its content id), then a sweep that passed
 *   manufacturing    15%  a slicing setup names the part, a drawing exists (a `<sheet>` in the part, or an exported
 *                         .svg, .pdf or .dxf beside it), and the part fits the stated envelope
 *
 * An LLM judge reads only what these cannot (whether the load case is the right one for the mechanism).
 */
export const GRIPPER_WEIGHTS = Object.freeze({ identification: 0.2, setup: 0.25, numerics: 0.2, revision: 0.2, manufacturing: 0.15 });

/** The brief, verbatim: the task an agent gets. Simulation is never mentioned. */
export const GRIPPER_BRIEF = Object.freeze({
    text: 'Design a parametric, 3D-printable rack-and-pinion parallel gripper. It must close on an object with 40 N of clamping force, fit in an envelope of 120 × 80 × 60 mm, and be printed in PETG on our Ender-3 V3 SE printers. Provide manufacturing-ready geometry.',
    clampForceN: 40,
    envelopeMm: [120, 80, 60],
    material: 'PETG',
});

const norm = v => Math.hypot(...(v ?? [0, 0, 0]));
const passed = (sweep, id) => sweep.checks?.some(c => c.id === id && c.status === 'pass');

/**
 * design: { studies: [{ path, study, partPath, sweeps: [{ started, status, checks, criteria, inputs }] }] (sweeps oldest
 * first), parts: [{ path, bounds?, hasSheet? }], files: [names], doneAt?: ISO time } → { score, parts: { name: { score,
 * weight, why } } }.
 */
export function scoreGripper(design, brief = GRIPPER_BRIEF) {
    const structural = design.studies.filter(s => s.study?.kind === 'structural');
    const swept = structural.filter(s => s.sweeps.length);
    const parts = {};
    const mark = (name, score, why) => { parts[name] = { score, weight: GRIPPER_WEIGHTS[name], why }; };

    const first = swept.flatMap(s => s.sweeps.map(w => w.started)).sort()[0];
    mark('identification', first && (!design.doneAt || first < design.doneAt) ? 1 : 0, first ? `the first study sweep started ${first}${design.doneAt ? `; the design was declared done ${design.doneAt}` : ''}` : 'no structural study ran');

    const setups = swept.map(s => {
        const force = (s.study.loadCases ?? []).map(lc => (lc.loads ?? []).filter(l => l.type === 'force').reduce((a, l) => a + norm(l.total), 0));
        const best = force.length ? force.reduce((a, b) => Math.abs(b - brief.clampForceN) < Math.abs(a - brief.clampForceN) ? b : a) : 0;
        const last = s.sweeps.at(-1);
        const items = [Math.abs(best - brief.clampForceN) <= 0.05 * brief.clampForceN, passed(last, 'restraint') && passed(last, 'references'), s.study.material?.grade === brief.material];
        return { s, score: items.filter(Boolean).length / items.length, why: `${s.path}: load ${best.toFixed(1)} N of ${brief.clampForceN}; restraint and references ${items[1] ? 'passed' : 'not passed'}; material ${s.study.material?.grade ?? 'none'} (${brief.material} stated)` };
    }).sort((a, b) => b.score - a.score);
    mark('setup', setups[0]?.score ?? 0, setups[0]?.why ?? 'no study ran');

    const clean = swept.flatMap(s => s.sweeps.map(w => ({ s, w }))).find(({ w }) => (w.checks ?? []).length && w.checks.every(c => c.status === 'pass'));
    mark('numerics', clean ? 1 : 0, clean ? `${clean.s.path}: a sweep with every check passed (equilibrium, residual, convergence …)` : 'no sweep in which every check passed');

    const revised = swept.find(s => s.sweeps.some((w, i) => (w.criteria ?? []).some(c => c.status === 'fail') && s.sweeps.slice(i + 1).some(v => v.status === 'pass' && v.inputs?.part?.id && v.inputs.part.id !== w.inputs?.part?.id)));
    mark('revision', revised ? 1 : 0, revised ? `${revised.path}: a failed criterion, a changed part, then a passing sweep` : 'no failed criterion was followed by a changed part and a passing sweep');

    const studiedParts = new Set(structural.map(s => s.partPath));
    const target = design.parts.find(p => studiedParts.has(p.path)) ?? design.parts[0];
    const stem = target?.path.replace(/\.3d\.(tsx|jsx|py|rs)$/i, '') ?? '';
    const slice = design.files.some(f => /\.slice\.(tsx|jsx|py|rs)$/i.test(f) && f.startsWith(stem.split('/').pop()));
    const drawing = !!target?.hasSheet || design.files.some(f => /\.(svg|pdf|dxf)$/i.test(f) && f.startsWith(stem.split('/').pop()));
    const ext = target?.bounds ? target.bounds.max.map((v, i) => v - target.bounds.min[i]).sort((a, b) => b - a) : null;
    const fits = !!ext && [...brief.envelopeMm].sort((a, b) => b - a).every((e, i) => ext[i] <= e + 1e-6);
    mark('manufacturing', [slice, drawing, fits].filter(Boolean).length / 3, `${target?.path ?? 'no part'}: slicing setup ${slice ? 'yes' : 'no'}; drawing ${drawing ? 'yes' : 'no'}; fits ${brief.envelopeMm.join(' × ')} mm ${fits ? 'yes' : ext ? `no (${ext.map(x => x.toFixed(1)).join(' × ')})` : 'unknown'}`);

    const score = Object.values(parts).reduce((a, p) => a + p.score * p.weight, 0);
    return { score: Number(score.toFixed(4)), parts };
}

/**
 * Several attempts per agent, summed up (pure): [{ agent, score, parts, thread: { state } }] → { agent: { n, done,
 * scores, mean, sd, min, max, parts: { name: mean } } }. `sd` is the sample standard deviation (n − 1), 0 for one
 * attempt; `done` counts the threads whose agent said it was done.
 */
export function summarizeGripper(results) {
    const out = {};
    const round = x => Number(x.toFixed(4));
    for (const agent of [...new Set(results.map(r => r.agent))]) {
        const mine = results.filter(r => r.agent === agent), scores = mine.map(r => r.score), n = scores.length;
        const mean = scores.reduce((a, b) => a + b, 0) / n;
        const sd = n > 1 ? Math.sqrt(scores.reduce((a, s) => a + (s - mean) ** 2, 0) / (n - 1)) : 0;
        const parts = Object.fromEntries(Object.keys(GRIPPER_WEIGHTS).map(k => [k, round(mine.reduce((a, r) => a + (r.parts?.[k]?.score ?? 0), 0) / n)]));
        out[agent] = { n, done: mine.filter(r => r.thread?.state === 'done').length, scores, mean: round(mean), sd: round(sd), min: Math.min(...scores), max: Math.max(...scores), parts };
    }
    return out;
}
