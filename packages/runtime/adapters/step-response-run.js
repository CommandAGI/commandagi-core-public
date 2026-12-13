/**
 * The step-response study runner (docs/formats.md § a step-response study): a joint servo's tuning, as runs beside the
 * study. The machine is the one the study's `part` names (a device definition, or a unit of a world with its own
 * calibration), stepped by the servo model of its declared dynamics (domain/world/sim-robots.js), one joint at a
 * time. One run per step, whose stream is the unit's channel (`<unit>.<channel>`: a `command` record at the step, then
 * a `state` record per sample with `<joint>.q`, `<joint>.qd` and `<joint>.target`), so the same step run on the unit
 * (a physical run of its world) is set beside it by proposals.js `compareRuns`; and one sweep run whose `outcomes`
 * stream holds a record per step, per check and per criterion, then the verdict, and whose `evidence/checks.json` is
 * the contract every kind of study writes. Every run is `of` the study and simulated: it never counts as physical
 * evidence.
 *
 * Runs anywhere and needs no kernel: the page (the 3D app's study mode), the local host (`commandagi study run`, MCP
 * `study_run`). The caller reads files: `read(ref)` → the document a code file declares (a ref from the study's
 * folder, or an address), or throws.
 */
import { RunWriter } from './streams.js';
import { isAddress, resolveRef } from '../../domain/world/addresses.js';
import { robotModel, homeJoints } from '../../domain/world/sim-robots.js';
import { calibrationProblems } from '../../domain/world/calibration.js';
import { simulateStep, stepMetrics, stepPart, stepResponseProblems, stepResponseVerdict, stepWindow, tunedModel, STEP_RESPONSE, STUDY_OUTCOMES } from '../../domain/world/studies.js';

const enc = s => new TextEncoder().encode(s);
const finiteData = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && (typeof v !== 'number' || Number.isFinite(v))));
/** How many points of each step's response checks.json keeps for the study mode's plot. */
const PLOT_POINTS = 400;

/** A ref read in the file at `fileRef` (both relative to the study's folder, or addresses) → a ref from the study's folder, or an address. */
export function refFrom(fileRef, ref) {
    if (isAddress(ref))
        return ref;
    if (isAddress(fileRef))
        return resolveRef(fileRef, ref);
    const segs = fileRef.split('/').slice(0, -1);
    for (const s of ref.split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..' && segs.length && segs.at(-1) !== '..')
            segs.pop();
        else
            segs.push(s);
    }
    return segs.join('/');
}

/**
 * The machine a step-response study names, read through `read(ref)` → the document its code declares:
 * `{ definition, deviceRef, unit: uid | null, calibration: document | null, calibrationRef }`. A unit of a world brings
 * its device and, when it names one, its calibration; a definition alone has none.
 */
export async function stepMachine(part, read) {
    const { file, unit } = stepPart(part);
    if (!unit)
        return { definition: await read(file), deviceRef: file, unit: null, calibration: null, calibrationRef: null };
    const world = await read(file);
    const u = (world?.units ?? []).find(x => x.uid === unit);
    if (!u)
        throw Error(`${file} has no unit ${unit} (its units: ${(world?.units ?? []).map(x => x.uid).join(', ') || 'none'})`);
    const deviceRef = refFrom(file, u.device), calibrationRef = u.calibration ? refFrom(file, u.calibration) : null;
    return { definition: await read(deviceRef), deviceRef, unit, calibration: calibrationRef ? await read(calibrationRef) : null, calibrationRef };
}

/** Every `step`-th sample of a response, and the last: what the plot draws. */
const thin = samples => {
    const step = Math.max(1, Math.ceil(samples.length / PLOT_POINTS));
    return samples.filter((_, i) => i % step === 0 || i === samples.length - 1).map(s => [+s.t.toFixed(6), +s.q.toFixed(6)]);
};

/**
 * `sink`: the folder that holds runs/ (the study's); `study`: what the `.study.tsx` declares; `studyRef`: the ref each
 * run.json writes for it (`../../<name>.study.tsx`); `machine`: stepMachine's answer; `principal`: person:<id> |
 * agent:<id>; `replica`: this recorder's id; `inputs`: the content ids of the files it ran on ({ study, part, … }),
 * kept in checks.json; `onStep(step, measures)` after each step. `candidate`: the gains a gain search tries
 * ([{ joint, kp, kv }], already in `study.gains`): the sweep says so (`settings`: `candidate: true` and each
 * `<joint>.kp`, `<joint>.kv`; checks.json `candidate`), so it is a candidate's
 * record and never the study's newest verdict (local-host/studies.mjs latestSweep). → { sweep, steps: [run id], verdict }. Throws before
 * any run is written when the study cannot run as written.
 */
export async function runStepResponseSweep(sink, { study, studyRef, name, machine, principal, replica, now, inputs, candidate = null, onStep = () => { } }) {
    if (study?.kind !== STEP_RESPONSE)
        throw Error(`this runner runs step-response studies, not ${study?.kind}`);
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a study run needs the principal that starts it (person:<id> or agent:<id>)');
    const deviceAddress = machine.deviceRef;
    const model = robotModel(machine.definition, deviceAddress);
    const failed = stepResponseProblems(study, { model }).filter(c => c.status === 'fail');
    if (failed.length)
        throw Error(`the study cannot run: ${failed.map(c => c.detail).join('; ')}`);
    if (machine.calibration) {
        const wrong = calibrationProblems(machine.calibration, model);
        if (wrong.length)
            throw Error(`the unit's calibration ${machine.calibrationRef}: ${wrong.join('; ')}`);
    }
    const tuned = tunedModel(model, study, machine.calibration);
    const { duration, dt, band, assumed } = stepWindow(study);
    let start;
    try {
        start = homeJoints(machine.definition, model);
    }
    catch {
        start = Object.fromEntries(model.joints.map(j => [j.name, Math.min(j.hi, Math.max(j.lo, 0))]));
        assumed.push('the joints not stepped at 0 rad (the definition declares no home)');
    }
    const channel = (machine.definition.channels ?? []).find(c => c?.kinematics && c?.dynamics);
    const unit = { uid: machine.unit ?? 'machine', device: deviceAddress };
    const label = name ?? studyRef.split('/').pop();
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const clockNow = now ?? (() => new Date().toISOString());
    const tried = candidate ? ` at ${candidate.map(g => `${g.joint} kp ${g.kp} kv ${g.kv}`).join(', ')}` : '';
    const sweep = await RunWriter.start(sink, { ofRef: studyRef, reality: 'simulation', replica, now: clockNow, kind: 'recipe', title: `${label}: ${(study.steps ?? []).length} step(s)${tried}`, simulator: { driver: STEP_RESPONSE, settings: { steps: (study.steps ?? []).length, duration, dt, band, ...(candidate ? { candidate: true, ...Object.fromEntries(candidate.flatMap(g => [[`${g.joint}.kp`, g.kp], [`${g.joint}.kv`, g.kv]])) } : {}) } } });
    sweep.join({ [who]: id, reason: 'ran the study' });
    const outcomes = await sweep.open(null, STUDY_OUTCOMES);
    const evidence = `runs/${sweep.id}/evidence`, results = [], runIds = [];
    try {
        for (const step of study.steps) {
            // The step's own clock: each record is stamped at its simulated time from the step, so the stream's span
            // holds every sample and a comparison reads time from the step.
            let clock = Date.parse(clockNow());
            const run = await RunWriter.start(sink, { ofRef: studyRef, reality: 'simulation', replica, now: () => new Date(clock).toISOString(), kind: 'recipe', title: `${label}: step ${step.id} (${step.joint} ${step.from} → ${step.to} rad)`, simulator: { driver: STEP_RESPONSE, settings: { step: step.id, joint: step.joint, from: step.from, to: step.to, sweep: sweep.id } } });
            run.join({ [who]: id, reason: 'ran the study' });
            runIds.push(run.id);
            const stream = await run.open(unit, { id: channel.id, dir: channel.dir, medium: 'records', format: channel.format }, { reason: `step ${step.id}` });
            const coarse = simulateStep(tuned.model, { ...step, duration, dt, start });
            const fine = simulateStep(tuned.model, { ...step, duration, dt, start, substeps: coarse.substeps * 2 });
            const t0 = clock, k = `${step.joint}`;
            stream.append({ src: 'sim', kind: 'command', verb: 'move', values: { [`${k}.target`]: step.to } });
            for (const s of fine.samples) {
                clock = t0 + Math.round(s.t * 1000);
                stream.append({ src: 'sim', kind: 'state', status: s.t === 0 ? 'idle' : 'moving', values: { [`${k}.q`]: s.q, [`${k}.qd`]: s.qd, [`${k}.target`]: step.to } });
            }
            clock += 1;
            await run.close({ reason: 'the step ran its window' });
            const entry = {
                step, run: run.id, start: fine.start, substeps: coarse.substeps,
                coarse: stepMetrics(coarse.samples, { start: coarse.start, to: step.to, band }),
                fine: stepMetrics(fine.samples, { start: fine.start, to: step.to, band }),
                torqueLimited: fine.torqueLimited, speedLimited: fine.speedLimited, samples: thin(fine.samples),
            };
            results.push(entry);
            outcomes.append({ src: 'sim', kind: 'event', event: 'step', data: finiteData({ step: step.id, run: run.id, overshoot: entry.fine.overshoot, riseTime: entry.fine.riseTime, settlingTime: entry.fine.settlingTime, steadyStateError: entry.fine.steadyStateError }) });
            onStep(step, entry.fine);
        }
        const verdict = stepResponseVerdict(study, results, { gains: tuned.gains, machine: { name: model.name, source: model.source }, assumed });
        for (const c of verdict.checks)
            outcomes.append({ src: 'sim', kind: 'event', event: 'check', data: { id: c.id, status: c.status, detail: String(c.detail).slice(0, 1000) } });
        for (const c of verdict.criteria)
            outcomes.append({ src: 'sim', kind: 'event', event: 'criterion', data: finiteData({ id: c.id, step: c.step, quantity: c.quantity, status: c.status, limit: c.limit, value: c.value }) });
        outcomes.append({ src: 'sim', kind: 'event', event: 'verdict', data: { status: verdict.status } });
        const steps = results.map(r => ({ id: r.step.id, joint: r.step.joint, from: r.step.from, to: r.step.to, run: r.run, start: r.start, substeps: [r.substeps, r.substeps * 2], measures: r.fine, coarse: r.coarse, torqueLimited: r.torqueLimited, speedLimited: r.speedLimited, response: r.samples }));
        await sweep.put(`${evidence}/checks.json`, enc(JSON.stringify({ study: studyRef, kind: STEP_RESPONSE, status: verdict.status, ...(inputs ? { inputs } : {}), ...(candidate ? { candidate } : {}), machine: { part: study.part, device: deviceAddress, ...(machine.unit ? { unit: machine.unit } : {}), ...(machine.calibrationRef ? { calibration: machine.calibrationRef } : {}), gains: tuned.gains }, checks: verdict.checks, criteria: verdict.criteria, levels: [], steps, window: { duration, dt, band } }, null, 2) + '\n'));
        sweep.run = { ...sweep.run, result: { summary: `${verdict.status}: ${verdict.criteria.map(c => `${c.id} ${c.status}`).join(', ') || 'no criteria'}`, status: 'ok', ref: 'evidence/checks.json', t: clockNow() } };
        await sweep.close({ reason: `verdict ${verdict.status}` });
        return { sweep: sweep.id, steps: runIds, verdict, gains: tuned.gains };
    }
    catch (err) {
        await sweep.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}
