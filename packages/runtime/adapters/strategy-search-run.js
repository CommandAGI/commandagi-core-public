/**
 * The strategy-search runner (docs/formats.md § a strategy-search study): ranks the interventions of a recorded sweep
 * by the study's decision rule (domain/world/strategy-search.js) and records the result as a simulated run beside the
 * study. Its `outcomes` stream holds a `score` event per ranked intervention (its value, regret and score in each
 * contingency, in rank order), the checks and the verdict; `evidence/checks.json` is the contract every kind of study
 * writes, with `ranked` and `best`. The run is `of` the study, and a ranking of simulated trials is never physical
 * evidence.
 *
 * Reads nothing itself: the caller gives the sweep's records text (`sweepText`, the `records.jsonl` the study's
 * `<sweep ref>` names).
 */
import { RunWriter } from './streams.js';
import { STUDY_OUTCOMES } from '../../domain/world/studies.js';
import { STRATEGY_SEARCH, rankInterventions, strategySearchProblems, strategySearchVerdict, sweepRows } from '../../domain/world/strategy-search.js';

const enc = s => new TextEncoder().encode(s);

/**
 * `sink`: the folder that holds runs/ (the study's); `study`: what the `.study.tsx` declares; `studyRef`: the ref the
 * run.json writes for it (`../../<name>.study.tsx`); `sweepText`: the sweep's records; `principal`: person:<id> |
 * agent:<id>; `inputs`: the content ids of the files it ran on, kept in checks.json. Throws before any run is written
 * when the study cannot run as written. → { sweep (the run's id), verdict, ranking }.
 */
export async function runStrategySearch(sink, { study, studyRef, name, sweepText, principal, replica, now, inputs }) {
    if (study?.kind !== STRATEGY_SEARCH)
        throw Error(`this runner runs strategy-search studies, not ${study?.kind}`);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a study run needs the principal that starts it (person:<id> or agent:<id>)');
    const failed = strategySearchProblems(study).filter(c => c.status === 'fail');
    if (failed.length)
        throw Error(`the study cannot run: ${failed.map(c => c.detail).join('; ')}`);
    const ranking = rankInterventions(study, sweepRows(sweepText, study.sweep.quantity));
    const verdict = strategySearchVerdict(study, ranking);
    const label = name ?? studyRef.split('/').pop(), clockNow = now ?? (() => new Date().toISOString());
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const sweep = await RunWriter.start(sink, { ofRef: studyRef, reality: 'simulation', replica, now: clockNow, kind: 'recipe', title: `${label}: ${study.interventions.length} interventions over ${study.contingencies.length} contingencies`, simulator: { driver: STRATEGY_SEARCH, settings: { interventions: study.interventions.length, contingencies: study.contingencies.length, rule: study.rule.kind, goal: study.rule.goal, tie: study.rule.tie, quantity: study.sweep.quantity, sweep: study.sweep.ref } } });
    sweep.join({ [who]: id, reason: 'ran the study' });
    const outcomes = await sweep.open(null, STUDY_OUTCOMES);
    try {
        for (const r of ranking.ranked)
            outcomes.append({ src: 'sim', kind: 'event', event: 'score', data: { intervention: r.id, rank: r.rank, score: r.score, values: r.values, regret: r.regret } });
        for (const c of verdict.checks)
            outcomes.append({ src: 'sim', kind: 'event', event: 'check', data: { id: c.id, status: c.status, detail: String(c.detail).slice(0, 1000) } });
        outcomes.append({ src: 'sim', kind: 'event', event: 'verdict', data: { status: verdict.status, ...(verdict.best ? { best: verdict.best } : {}) } });
        await sweep.put(`runs/${sweep.id}/evidence/checks.json`, enc(JSON.stringify({ study: studyRef, kind: STRATEGY_SEARCH, status: verdict.status, ...(inputs ? { inputs } : {}), rule: study.rule, quantity: study.sweep.quantity, best: verdict.best, ranked: verdict.ranked, tie: ranking.tie, checks: verdict.checks, criteria: [], levels: [] }, null, 2) + '\n'));
        sweep.run = { ...sweep.run, result: { summary: `${verdict.status}: ${verdict.best ? `${verdict.best} is best by ${study.rule.kind}` : 'no intervention ranked'}`, status: 'ok', ref: 'evidence/checks.json', t: clockNow() } };
        await sweep.close({ reason: `verdict ${verdict.status}` });
        return { sweep: sweep.id, verdict, ranking };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}
