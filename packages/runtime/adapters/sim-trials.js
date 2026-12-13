/**
 * The trial runner (docs/formats.md § trials): runs an experiment's trials in the design it names, one after another,
 * each as its own simulation run (the engine's frames and a one-record `outcome` stream), and writes the sweep as one run
 * whose `outcomes` stream is the outcomes table — one record per trial as it finishes (its setting, parameters, success,
 * score and the id of the trial's run), then one per setting (trials, successes, success rate, mean score). The
 * principal that starts it is on every run. A simulated trial is never physical evidence: every run here is of a
 * design, and the runner refuses any other file.
 *
 * Runs anywhere the engine runs: Node (the local host, the MCP tool, a script), a worker or the page. `rapier` is the
 * initialised Rapier module, needed when the scene has bodies.
 */
import { RunWriter } from './streams.js';
import { SimEngine } from './sim-engine.js';
import { startSimRun } from './sim-run.js';
import { sceneOf } from '../../domain/world/sim.js';
import { simulatedOnly } from '../../domain/world/catalogs.js';
import { validateTrials, trialSettings, planTrials, summarise, TRIAL_OUTCOMES } from '../../domain/world/sim-trials.js';
const OUTCOME = Object.freeze({ id: 'outcome', dir: 'out', medium: 'records', format: 'trial-outcome' });
/**
 * `sink`: the run root (a folder holding runs/: the world's folder by default); `experiment`: the parsed .trials.json;
 * `world`: the design it names (`of`, read with its address), whose scene the trials run (`scene`: that scene with its
 * tables read, sim-entities.js readTables, when the design's leontief system names tables); `worldRef`: the ref every
 * run.json writes for it (streams.js RunWriter); `replica`: the id of the replica that records (its stream folders are
 * `<stream>@<replica>`); `sheetText`: its sheet's text (when it has one); `principal`: person:<id> | agent:<id>; `onTrial(outcome)`
 * after each trial; `between(trial)` awaited before each (a page yields to its drawing there); `shouldStop()` checked
 * between trials (a stopped sweep closes with the trials it has).
 * Returns { sweep: run id, outcomes, summary, stopped }.
 */
export async function runTrials(sink, { experiment, sheetText, world, scene: given = null, worldRef, principal, rapier, now, replica, onTrial = () => { }, shouldStop = () => false, between = async () => { }, title }) {
    validateTrials(experiment);
    if (!simulatedOnly(world))
        throw Error(`trials run in a design, never in a world (${world?.address ?? world?.id ?? 'none'})`);
    const scene = given ?? sceneOf(world);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('trials need the principal that starts them (person:<id> or agent:<id>)');
    const parameters = scene.parameters ?? {}, settings = trialSettings(experiment, { sheetText, parameters }), plan = planTrials(experiment, settings, parameters);
    const sweep = await RunWriter.start(sink, { of: world, ofRef: worldRef, reality: 'simulation', kind: 'recipe', title: title ?? `${experiment.name} (${plan.length} trials)`, now, replica, simulator: { driver: 'sim-trials', settings: { trials: plan.length, settings: settings.length, repeats: experiment.repeats ?? 1, seed: experiment.seed ?? 0, duration: experiment.duration } } });
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    sweep.join({ [who]: id, reason: 'started the trials' });
    const table = await sweep.open(null, TRIAL_OUTCOMES);
    const outcomes = [];
    let stopped = false;
    try {
        for (const trial of plan) {
            await between(trial);
            if (shouldStop()) {
                stopped = true;
                break;
            }
            const e = new SimEngine(scene, { rapier, overrides: trial.params });
            try {
                const success = e.expr(experiment.success), score = experiment.score ? e.expr(experiment.score) : null;
                const rec = await startSimRun(sink, { of: world, ofRef: worldRef, scene, values: e.values, principal, now, replica, title: `${experiment.name} · trial ${trial.trial} (${trial.label})`, settings: { trial: trial.trial, sweep: sweep.id } });
                const frames = [e.frame()], steps = Math.round(experiment.duration * e.hz);
                let any = false;
                for (let i = 0; i < steps; i++) {
                    e.step();
                    if (e.steps % e.recordEvery === 0)
                        frames.push(e.frame());
                    if (experiment.when === 'any' && !any && success())
                        any = true;
                    if (frames.length >= 64) {
                        await rec.frames(frames.splice(0));
                    }
                }
                if (frames.length)
                    await rec.frames(frames);
                const ok = experiment.when === 'any' ? any : !!success(), value = score ? score() : null;
                const outcome = { trial: trial.trial, setting: trial.setting, label: trial.label, params: trial.params, success: ok, score: Number.isFinite(value) ? value : null, run: rec.run.id, t: e.t };
                const out = await rec.run.open(null, OUTCOME);
                out.append({ src: 'sim', kind: 'event', event: 'outcome', data: { trial: outcome.trial, success: ok ? 1 : 0, score: outcome.score, criterion: experiment.success, sweep: sweep.id } });
                await rec.close({ reason: 'trial done' });
                table.append({ src: 'sim', kind: 'event', event: 'trial', data: { trial: outcome.trial, setting: outcome.setting, label: outcome.label, success: ok ? 1 : 0, score: outcome.score, run: outcome.run, ...Object.fromEntries(Object.entries(trial.params).map(([k, v]) => [`param.${k}`, v])) } });
                outcomes.push(outcome);
                onTrial(outcome);
            }
            finally {
                e.dispose();
            }
        }
        const summary = summarise(settings, outcomes);
        for (const s of summary)
            table.append({ src: 'sim', kind: 'event', event: 'setting', data: { setting: s.setting, label: s.label, trials: s.trials, successes: s.successes, success_rate: s.success_rate, mean_score: s.mean_score, ...Object.fromEntries(Object.entries(s.params).map(([k, v]) => [`param.${k}`, v])) } });
        await sweep.close({ reason: stopped ? 'stopped' : 'trials done' });
        return { sweep: sweep.id, outcomes, summary, stopped };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}
