/**
 * A plant's forecast (docs/factories.md § 2, docs/formats.md § factories): the one engine, stepped ahead as fast as it
 * goes, from the start, or from a running plant's saved state, or from either with edits (a copy: the file and the running
 * plant stay as they are). No second model: a forecast from step k gives the frames the plant itself would reach.
 * An operations system reads nothing else of its scene, so only it is stepped: no bodies, no physics module.
 */
import { SimEngine } from './sim-engine.js';
import { OPS_STATION, resolvedOps } from '../../domain/world/sim-ops.js';

const SERIES = ['work_s', 'released', 'completed', 'scrapped', 'wip', 'throughput_per_h', 'bottleneck', 'bottleneck_rule', 'oee'];
/** The most steps one forecast takes: past this the horizon is asked of a coarser scene (a lower `hz`). */
export const MAX_FORECAST_STEPS = 20_000_000;

/**
 * `scene`: the validated scene; `system`: the operations system's id (the scene's first when absent); `overrides`:
 * parameter values; `from`: an `ops_state` state (absent: step 0); `edits`: `ops_set` edits applied first, in order;
 * `horizon_s`: factory seconds ahead; `samples`: points of the series.
 * → { system, from_s, horizon_s, t: [factory seconds], series: { <name>: [...] }, stations: { <id>: { <name>: [...] } },
 * final: { <name>: value } }.
 */
export function forecastOps({ scene, system, overrides = {}, from, edits = [], horizon_s, samples = 72 }) {
    const plant = (scene.systems ?? []).find(y => y.kind === 'operations' && (system === undefined || y.id === system));
    if (!plant)
        throw Error(system === undefined ? 'this scene has no operations system' : `this scene has no operations system ${system}`);
    if (!(horizon_s > 0) || !Number.isFinite(horizon_s))
        throw Error('forecast: horizon_s is the factory seconds ahead, more than 0');
    if (!(Number.isInteger(samples) && samples >= 2 && samples <= 10000))
        throw Error('forecast: samples is a whole number from 2 to 10000');
    const { hz, seed, parameters } = scene;
    // Its stations' cells and its zones are other levels: the forecast steps the plant alone.
    const engine = new SimEngine({ name: scene.name ?? 'forecast', hz, ...(seed !== undefined ? { seed } : {}), ...(parameters ? { parameters } : {}), systems: [plant] }, { overrides });
    if (from)
        engine.resumeOps(plant.id, from);
    for (const e of edits)
        engine.apply({ verb: 'ops_set', system: plant.id, ...e });
    const scale = resolvedOps(plant, parameters, overrides).time_scale ?? 1, steps = Math.ceil(horizon_s * hz / scale);
    if (steps > MAX_FORECAST_STEPS)
        throw Error(`forecast: ${steps} steps; at most ${MAX_FORECAST_STEPS}. Give a shorter horizon, a larger time_scale or a lower hz`);
    const kernel = engine.systems.find(y => y.spec.id === plant.id).kernel, ids = kernel.spec.stations.map(s => s.id), read = n => engine.read(`${plant.id}.${n}`);
    const start = engine.steps, t = [], series = Object.fromEntries(SERIES.map(n => [n, []])), stations = Object.fromEntries(ids.map(id => [id, Object.fromEntries(OPS_STATION.map(n => [n, []]))]));
    const sample = () => {
        t.push(engine.steps / hz * scale);
        for (const n of SERIES)
            series[n].push(read(n));
        for (const id of ids)
            for (const n of OPS_STATION)
                stations[id][n].push(read(`${id}.${n}`));
    };
    sample();
    for (let k = 1; k < samples; k++) {
        const target = start + Math.round(steps * k / (samples - 1));
        while (engine.steps < target) {
            engine.step();
            engine.drainOpsEvents();
        }
        sample();
    }
    const final = Object.fromEntries(SERIES.map(n => [n, series[n].at(-1)]));
    engine.dispose();
    return { system: plant.id, from_s: start / hz * scale, horizon_s, t, series, stations, final };
}
