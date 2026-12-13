/**
 * One design-build-test-learn round of a plate, in simulation, recorded as a run (docs/formats.md § Opentrons
 * protocols, "a design-build-test-learn round"). The round is of its design file (`round-<n>.json`: the condition
 * matrix and the plate's per-well map). Design → `planPlate` → the Flex protocol (`exportOpentrons`) → Opentrons'
 * own simulator (`simulate`, the caller's transport) → its run log read back well by well (`replayOpentronsLog`) →
 * the plate as the simulated robot left it, read by the simulated reader (`readPlate`: a stated physical model) →
 * the fit (`fitLinearRange`) → the next design or the end (`nextDesign`).
 *
 * The run is simulated (`reality: simulation`), so every record is `src: sim` and no reading counts as a measurement.
 * Its streams: `protocol` (each command of the simulator's log), `readouts` (one reading a well) and `learn` (the fit,
 * then the next design or the end; a ref there is from the stream's folder). Its evidence: the protocol it simulated and the simulator's log, as they were.
 */
import { RunWriter } from './streams.js';
import { planPlate, exportOpentrons, replayOpentronsLog, plateDifferences, readPlate, fitLinearRange, nextDesign, READER } from '../../domain/world/bio.js';

export const DBTL_PROTOCOL = Object.freeze({ id: 'protocol', dir: 'out', medium: 'records', format: 'opentrons-run-log' });
export const DBTL_READOUTS = Object.freeze({ id: 'readouts', dir: 'out', medium: 'records', format: 'plate-readout' });
export const DBTL_LEARN = Object.freeze({ id: 'learn', dir: 'out', medium: 'records', format: 'dbtl-learn' });
const enc = s => new TextEncoder().encode(s);
const finiteValues = o => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));

/**
 * `sink`: the folder that holds the design (and runs/); `design`: the round's design as read; `designRef`: the ref
 * run.json writes for it (`../../round-1.json`); `simulate(python)` → { code, stdout, stderr, version };
 * `principal`: person:<id> | agent:<id>; `seed`: the reader's noise. → { run, plan, replay, readouts, fit, next }.
 * Throws before any run is written when the design cannot be planned or its matrix disagrees with its plan; a failed
 * simulation, or a log that does not read back to the plan, closes the run with its reason and throws it.
 */
export async function runRound(sink, { design, designRef, simulate, principal, replica, now, seed = design.round, model = READER }) {
    if (typeof principal !== 'string' || !/^(person|agent):.+/.test(principal))
        throw Error('a round needs the principal that starts it (person:<id> or agent:<id>)');
    const plan = planPlate(design.plate);
    const off = design.matrix.filter(m => Math.abs((plan.expected[m.well].mM.dye ?? 0) - m.column.dyeMm) > 1e-9 * Math.max(1, m.column.dyeMm));
    if (off.length)
        throw Error(`the plate's map does not make the matrix: ${off.slice(0, 3).map(m => `${m.well} ${plan.expected[m.well].mM.dye ?? 0} mM, the matrix ${m.column.dyeMm} mM`).join('; ')}`);
    const python = exportOpentrons(plan);
    const [who, id] = [principal.split(':')[0], principal.slice(principal.indexOf(':') + 1)];
    const run = await RunWriter.start(sink, { ofRef: designRef, reality: 'simulation', replica, ...(now ? { now } : {}), kind: 'recipe', title: plan.name, description: design.design, simulator: { driver: 'opentrons_simulate', settings: { opentrons: 'pending', pipette: plan.pipette, reader: model.instrument, readerModel: model.model, seed } } });
    run.join({ [who]: id, reason: 'ran the round' });
    const evidence = `runs/${run.id}/evidence`;
    try {
        await run.put(`${evidence}/protocol.py`, enc(python));
        const sim = await simulate(python);
        run.run = { ...run.run, simulator: { ...run.run.simulator, settings: { ...run.run.simulator.settings, opentrons: sim.version ?? 'unknown' } } };
        await run.save();
        await run.put(`${evidence}/opentrons_simulate.txt`, enc(sim.code === 0 ? sim.stdout : `${sim.stdout}\n--- stderr ---\n${sim.stderr}`));
        if (sim.code !== 0)
            throw Error(`opentrons_simulate refused the protocol (exit ${sim.code}): ${(sim.stderr || sim.stdout).trim().split('\n').at(-1)}`);
        const replay = replayOpentronsLog(sim.stdout, plan);
        const differ = [...replay.problems, ...plateDifferences(plan.expected, replay.plate)];
        if (differ.length)
            throw Error(`the simulator's log does not read back to the plan: ${differ.slice(0, 3).join('; ')}`);
        const protocol = await run.open(null, DBTL_PROTOCOL);
        for (const e of replay.events)
            protocol.append({ src: 'sim', kind: 'event', event: e.op, data: Object.fromEntries(Object.entries(e).filter(([k, v]) => k !== 'op' && v !== null)) });
        const readouts = readPlate(replay.plate, { model, labware: plan.plate.labware, seed });
        const stream = await run.open(null, DBTL_READOUTS);
        for (const r of readouts) {
            const m = design.matrix.find(x => x.well === r.well);
            stream.append({ src: 'sim', kind: 'event', event: 'readout', data: { well: r.well, condition: m.row, level: m.column.level, unit: 'OD', wavelengthNm: r.wavelengthNm, reality: 'simulation' }, values: { absorbance: r.absorbance, mM: replay.plate[r.well].mM.dye ?? 0, pathMm: r.pathMm, volumeUl: replay.plate[r.well].volumeUl } });
        }
        const fit = fitLinearRange(readouts.map(r => ({ mM: replay.plate[r.well].mM.dye ?? 0, absorbance: r.absorbance })));
        const learn = await run.open(null, DBTL_LEARN);
        learn.append({ src: 'sim', kind: 'event', event: 'fit', data: { method: 'least squares from the lowest level up; a level joins unless it misses the line by more than the tolerance of the signal and three standard errors', firstNonlinearMm: fit.firstNonlinearMm, levels: fit.levels }, values: finiteValues(fit) });
        const next = nextDesign(design, fit, { fromRun: `runs/${run.id}/run.json` });
        learn.append({ src: 'sim', kind: 'event', event: next.done ? 'done' : 'next', data: next.done ? { reason: next.reason } : { design: `../../../../round-${next.design.round}.json`, why: next.design.design } });
        run.run = { ...run.run, result: { summary: `linear to ${fit.linearUpToMm.toPrecision(3)} mM (first off the line ${fit.firstNonlinearMm?.toPrecision(3) ?? 'none'}), ${fit.slopeOdPerMm.toFixed(3)} OD/mM, r² ${fit.r2.toFixed(4)}, RMS ${fit.rmsOd.toFixed(4)} OD; ${next.done ? next.reason : `next: round ${next.design.round}`}`, status: 'ok', t: (now ?? (() => new Date().toISOString()))() } };
        await run.close({ reason: next.done ? 'the loop ends' : `round ${design.round + 1} designed` });
        return { run: run.id, plan, replay, readouts, fit, next };
    }
    catch (err) {
        await run.close({ reason: `failed: ${err.message}` }).catch(() => { });
        throw err;
    }
}
