/**
 * The strategy-search study (docs/formats.md § a strategy-search study): the best intervention across contingencies,
 * read from a recorded sweep of trials (the geoeconomics studio's trials, one per intervention and contingency).
 * The study declares the interventions, the contingencies with their weights, the decision rule and how a tie is
 * broken. The sweep holds one value of one quantity for each pair. Pure: no files, no network.
 *
 * Rules (`<rule kind goal tie>`):
 *   expected-value  the score is the mean of the values weighted by the contingencies' weights (they are scaled to sum
 *                   to 1); `goal` max takes the highest, min the lowest.
 *   minimax-regret  the regret of an intervention in a contingency is how far its value is from the best value any
 *                   intervention has there (in the direction of `goal`); the score is its largest regret, and the
 *                   lowest wins. The weights are not used.
 * Scores equal within TIE_TOLERANCE are tied, and `tie` settles them:
 *   declared-order    the intervention written first;
 *   lowest-id         the id that sorts first;
 *   best-worst-case   the one whose worst value over the contingencies is best (then declared order).
 * A person sees why one won: every intervention keeps its value, its regret and its score per contingency.
 */
import { checkRecord } from './studies.js';

export const STRATEGY_SEARCH = 'strategy-search';
export const STRATEGY_RULES = Object.freeze(['expected-value', 'minimax-regret']);
export const STRATEGY_GOALS = Object.freeze(['max', 'min']);
export const STRATEGY_TIES = Object.freeze(['declared-order', 'lowest-id', 'best-worst-case']);
/** Two scores closer than this (relative to their size, at least 1) are the same score. */
export const TIE_TOLERANCE = 1e-9;
/** The stream event of one trial of the sweep: data { intervention, contingency, quantity, value }. */
export const TRIAL_EVENT = 'trial';

const finite = x => typeof x === 'number' && Number.isFinite(x);
const same = (a, b) => Math.abs(a - b) <= TIE_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));

/** What the study declares, checked before any run → check records (the contract's shape). */
export function strategySearchProblems(study) {
    const out = [], add = (id, ok, detail) => out.push(checkRecord(id, ok ? 'pass' : 'fail', detail));
    const interventions = study.interventions ?? [], contingencies = study.contingencies ?? [], rule = study.rule;
    const dup = list => list.find((x, i) => list.indexOf(x) !== i);
    add('interventions', interventions.length >= 2 && dup(interventions.map(i => i.id)) === undefined, interventions.length < 2 ? 'a strategy search needs at least two <intervention>' : dup(interventions.map(i => i.id)) !== undefined ? `<intervention id="${dup(interventions.map(i => i.id))}"> is declared twice` : `${interventions.length} interventions: ${interventions.map(i => i.id).join(', ')}`);
    add('contingencies', contingencies.length >= 1 && dup(contingencies.map(c => c.id)) === undefined, !contingencies.length ? 'a strategy search needs at least one <contingency>' : dup(contingencies.map(c => c.id)) !== undefined ? `<contingency id="${dup(contingencies.map(c => c.id))}"> is declared twice` : `${contingencies.length} contingencies: ${contingencies.map(c => c.id).join(', ')}`);
    add('rule', !!rule && STRATEGY_RULES.includes(rule.kind) && STRATEGY_GOALS.includes(rule.goal) && STRATEGY_TIES.includes(rule.tie), !rule ? '<rule kind goal tie> is missing: the study chooses its decision rule and its tie rule, nothing assumes them' : `rule ${rule.kind}, goal ${rule.goal}, tie ${rule.tie}${STRATEGY_RULES.includes(rule.kind) && STRATEGY_GOALS.includes(rule.goal) && STRATEGY_TIES.includes(rule.tie) ? '' : `: kind is one of ${STRATEGY_RULES.join(', ')}; goal one of ${STRATEGY_GOALS.join(', ')}; tie one of ${STRATEGY_TIES.join(', ')}`}`);
    const needsWeights = rule?.kind === 'expected-value';
    const badWeight = contingencies.find(c => needsWeights ? !(finite(c.weight) && c.weight > 0) : c.weight !== undefined && !(finite(c.weight) && c.weight > 0));
    add('weights', !badWeight, badWeight ? `<contingency id="${badWeight.id}"> weight is a number above 0${needsWeights ? ' (expected value weighs every contingency)' : ''}, not ${JSON.stringify(badWeight.weight)}` : needsWeights ? 'the weights are scaled to sum to 1' : 'minimax regret does not use the weights');
    add('sweep', !!study.sweep?.ref && !!study.sweep?.quantity, study.sweep?.ref && study.sweep?.quantity ? `the sweep ${study.sweep.ref} holds ${study.sweep.quantity}` : '<sweep ref quantity> is missing: the recorded sweep of trials the search reads');
    return out;
}

/**
 * The trial values of a sweep's records (a `records.jsonl` text, or its parsed lines) for one quantity →
 * [{ intervention, contingency, value }], in the order recorded. Other records are skipped.
 */
export function sweepRows(records, quantity) {
    const lines = typeof records === 'string' ? records.split('\n').filter(l => l.trim()).map(l => JSON.parse(l)) : records;
    return lines.filter(r => r?.event === TRIAL_EVENT && r.data?.quantity === quantity).map(r => ({ intervention: r.data.intervention, contingency: r.data.contingency, value: r.data.value }));
}

/**
 * Rank the interventions. `rows`: [{ intervention, contingency, value }]. An intervention with a missing or non-finite
 * cell is not ranked (`missing` names its cells), and a pair recorded twice or an id the study does not declare is
 * reported (`duplicate`, `unknown`), never merged. → { ranked: [{ id, rank, score, values, regret, worst }], best, tie:
 * { tied: [ids], rule, broke }, missing: [{ intervention, contingency }], duplicate: [..], unknown: [..] }.
 */
export function rankInterventions(study, rows) {
    const { interventions = [], contingencies = [], rule } = study;
    const iIds = interventions.map(i => i.id), cIds = contingencies.map(c => c.id);
    const cell = new Map(), duplicate = [], unknown = [];
    for (const r of rows) {
        if (!iIds.includes(r.intervention) || !cIds.includes(r.contingency)) {
            unknown.push({ intervention: r.intervention, contingency: r.contingency });
            continue;
        }
        const k = `${r.intervention}\u0000${r.contingency}`;
        if (cell.has(k))
            duplicate.push({ intervention: r.intervention, contingency: r.contingency });
        else
            cell.set(k, r.value);
    }
    const missing = [];
    for (const i of iIds)
        for (const c of cIds)
            if (!finite(cell.get(`${i}\u0000${c}`)))
                missing.push({ intervention: i, contingency: c });
    const complete = iIds.filter(i => !missing.some(m => m.intervention === i));
    const max = rule.goal === 'max';
    const better = (a, b) => max ? a > b : a < b;
    const valueOf = (i, c) => cell.get(`${i}\u0000${c}`);
    const bestIn = Object.fromEntries(cIds.map(c => [c, complete.map(i => valueOf(i, c)).reduce((m, v) => better(v, m) ? v : m)]));
    const total = contingencies.reduce((s, c) => s + (finite(c.weight) ? c.weight : 0), 0);
    const entries = complete.map(id => {
        const values = Object.fromEntries(cIds.map(c => [c, valueOf(id, c)]));
        const regret = Object.fromEntries(cIds.map(c => [c, max ? bestIn[c] - values[c] : values[c] - bestIn[c]]));
        const worst = cIds.map(c => values[c]).reduce((m, v) => better(m, v) ? v : m);
        const score = rule.kind === 'expected-value' ? contingencies.reduce((s, c) => s + c.weight * values[c.id], 0) / total : Math.max(...cIds.map(c => regret[c]));
        return { id, score, values, regret, worst };
    });
    // The lower score wins under regret; under expected value the goal says which way.
    const scoreBeats = (a, b) => rule.kind === 'expected-value' ? better(a, b) : a < b;
    const order = (a, b) => {
        if (!same(a.score, b.score))
            return scoreBeats(a.score, b.score) ? -1 : 1;
        if (rule.tie === 'lowest-id' && a.id !== b.id)
            return a.id < b.id ? -1 : 1;
        if (rule.tie === 'best-worst-case' && !same(a.worst, b.worst))
            return better(a.worst, b.worst) ? -1 : 1;
        return iIds.indexOf(a.id) - iIds.indexOf(b.id);
    };
    // A stable sort is not enough: "same" is not transitive, so the order is built by repeated selection of the first.
    const left = [...entries], sorted = [];
    while (left.length) {
        let first = left[0];
        for (const e of left.slice(1))
            if (order(e, first) < 0)
                first = e;
        sorted.push(first);
        left.splice(left.indexOf(first), 1);
    }
    const ranked = sorted.map((e, i) => ({ ...e, rank: i + 1 }));
    const tied = ranked.length ? ranked.filter(e => same(e.score, ranked[0].score)).map(e => e.id) : [];
    return { ranked, best: ranked[0]?.id ?? null, tie: { tied, rule: rule.tie, broke: tied.length > 1 }, missing, duplicate, unknown };
}

/**
 * The verdict of a search: `fail` when the sweep repeats a pair or names what the study does not, `unknown` when a cell
 * is missing (the intervention is not ranked) or nothing could be ranked, else `pass`. Its criteria are none: the
 * answer is `best`. → { status, best, ranked, checks }.
 */
export function strategySearchVerdict(study, ranking) {
    const { missing, duplicate, unknown, ranked, best, tie } = ranking;
    const cells = list => list.map(m => `${m.intervention} in ${m.contingency}`).join(', ');
    const checks = [
        checkRecord('sweep', duplicate.length || unknown.length ? 'fail' : missing.length ? 'unknown' : 'pass',
            duplicate.length ? `the sweep records a pair twice: ${cells(duplicate)}` : unknown.length ? `the sweep names what the study does not declare: ${cells(unknown)}` : missing.length ? `no finite ${study.sweep.quantity} for ${cells(missing)}: ${[...new Set(missing.map(m => m.intervention))].join(', ')} not ranked` : `every intervention has a ${study.sweep.quantity} in every contingency`),
        checkRecord('rule', 'pass', study.rule.kind === 'expected-value'
            ? `expected value of ${study.sweep.quantity} with the contingencies' weights scaled to sum to 1; ${study.rule.goal === 'max' ? 'highest' : 'lowest'} wins`
            : `minimax regret: an intervention's regret in a contingency is its distance from the ${study.rule.goal === 'max' ? 'highest' : 'lowest'} ${study.sweep.quantity} any intervention has there; the lowest largest regret wins; the weights are not used`),
        checkRecord('tie', 'pass', tie.broke ? `${tie.tied.join(', ')} tie on score (within ${TIE_TOLERANCE}); tie rule ${tie.rule} picks ${best}` : `no tie for first; tie rule ${tie.rule} was not needed`),
    ];
    return { status: duplicate.length || unknown.length ? 'fail' : missing.length || !ranked.length ? 'unknown' : 'pass', best, ranked, checks };
}
