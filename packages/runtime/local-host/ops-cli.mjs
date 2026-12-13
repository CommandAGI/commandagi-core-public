/**
 * `commandagi sim forecast <name>.3d.tsx`: what a plant in a design's scene (an `operations` system) will do, with no
 * page: its sizing from the numbers, then the one engine run ahead (adapters/sim-forecast.js). `--set
 * <station>.<field>=<value>` (or `<item>/<op>.<field>=<value>`, `<location>.<field>=<value>`) runs an edited copy and leaves
 * the file as it is, so an agent can try a change before it writes it.
 *
 * `commandagi sim cell <name>.3d.tsx <item>/<op>`: the op's cell (its `cell.design`) run a level below, in an engine of
 * its own, and what it measured: the values the cell owns and the edits that write them (`set`, for the code).
 * `--record` also writes the cell's run beside its design, and the measurement names it.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sceneOf, resolveSim } from '../../domain/world/sim.js';
import { readDesign } from '../../domain/world/designs.js';
import { opsLimit, opsSizing, cellEdits, OPS_RULES } from '../../domain/world/sim-ops.js';
import { measureCell } from '../adapters/sim-cell.js';
import { runScene } from './scene-runs.mjs';
import { folderSink } from './control.mjs';
import { simRapier } from './sim-rapier.mjs';
import { forecastOps } from '../adapters/sim-forecast.js';
import { designGraph, importTextAt } from './ontology.mjs';

const UNIT = { s: 1, m: 60, h: 3600, d: 86400 };
/** `3d`, `8h`, `90m`, `600s` or a number of seconds. */
function seconds(text) {
    const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(String(text));
    if (!m)
        throw Error(`--horizon: ${text} is not a time (3d, 8h, 90m, 600s or seconds)`);
    return Number(m[1]) * UNIT[m[2] || 's'];
}
/**
 * `press.machines=3` (a station), `bracket/rough.cycle_s=40` (a routing's op), `buf.capacity=6` (a location),
 * `wo-1.qty=500` (an order) → an `ops_set` edit. A value of `none` removes the field.
 */
function editOf(text, plant) {
    const m = /^([A-Za-z0-9._-]+?)(?:\/([A-Za-z0-9._-]+))?\.([a-z_]+)=(.+)$/.exec(text);
    if (!m)
        throw Error(`--set: ${text} is <station, location or order>.<field>=<value>, or <item>/<op>.<field>=<value>`);
    const value = m[4] === 'none' ? null : Number(m[4]);
    if (value !== null && !Number.isFinite(value))
        throw Error(`--set: ${m[4]} is not a number`);
    const set = { [m[3]]: value };
    if (m[2])
        return { routing: m[1], op: m[2], set };
    if (plant.stations.some(s => s.id === m[1]))
        return { station: m[1], set };
    if (plant.locations.some(l => l.id === m[1]))
        return { location: m[1], set };
    return { order: m[1], set };
}
/** → { system, sizing, limit, edits, forecast }. */
export async function forecastDesign(file, { horizon = '3d', sets = [], samples = 72, system } = {}) {
    const text = await readFile(file, 'utf8'), scene = sceneOf(readDesign(await designGraph(file, text, importTextAt(file)), path.resolve(file)));
    const resolved = resolveSim(scene).scene, plant = (resolved.systems ?? []).find(y => y.kind === 'operations' && (system === undefined || y.id === system));
    if (!plant)
        throw Error(`${file}: its scene has no operations system${system ? ` ${system}` : ''}`);
    const edits = sets.map(s => editOf(s, plant)), forecast = forecastOps({ scene, system: plant.id, edits, horizon_s: seconds(horizon), samples });
    const names = plant.stations.map(s => s.id), { bottleneck, bottleneck_rule, ...final } = forecast.final;
    return {
        system: plant.id, sizing: opsSizing(plant), limit: opsLimit(plant).id, edits,
        forecast: { ...forecast, final: { ...final, bottleneck: names[bottleneck] ?? null, bottleneck_rule: OPS_RULES[bottleneck_rule] } }
    };
}
export async function forecastCli(argv, { write }) {
    const value = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
    const sets = argv.flatMap((a, i) => a === '--set' ? [argv[i + 1]] : []), skip = new Set(['--set', '--horizon', '--samples', '--system']);
    const file = argv.slice(1).find((a, i, all) => !a.startsWith('--') && !skip.has(all[i - 1]));
    if (!file)
        throw Error('commandagi sim forecast <name>.3d.tsx [--horizon 3d] [--set <station>.<field>=<value>]… [--samples n] [--system id]');
    write(await forecastDesign(path.resolve(file), { horizon: value('horizon'), sets, samples: value('samples') ? Number(value('samples')) : undefined, system: value('system') }));
}
/** A design file's scene, read as the host reads it. */
async function sceneAt(file) {
    const world = readDesign(await designGraph(file, await readFile(file, 'utf8'), importTextAt(file)), path.resolve(file));
    return { world, scene: sceneOf(world) };
}
/** → { system, item, op, cell, measured, set }: `set` is the edits that write what the cell measured. */
export async function measureOpCell(file, item, opId, { system, record = false, principal = 'person:local', replica = 'this-computer' } = {}) {
    const { scene } = await sceneAt(file), plants = (resolveSim(scene).scene.systems ?? []).filter(y => y.kind === 'operations' && (system === undefined || y.id === system));
    const owner = plants.find(y => y.routings.some(r => r.item === item && r.ops.some(o => o.id === opId)));
    if (!owner)
        throw Error(`${file}: no operations system${system ? ` ${system}` : ''} has an op ${opId} in the routing of ${item}`);
    const op = owner.routings.find(r => r.item === item).ops.find(o => o.id === opId);
    if (!op.cell)
        throw Error(`${file}: op ${item}/${opId} names no cell (cell: { design, seconds, cycles, … })`);
    const { measured: _m, ...cell } = op.cell, cellFile = path.resolve(path.dirname(file), cell.design), { world, scene: cellScene } = await sceneAt(cellFile);
    const rapier = (cellScene.bodies ?? []).length || (cellScene.robots ?? []).length ? await simRapier() : undefined;
    const measured = measureCell({ scene: cellScene, cell, of: cell.design, rapier });
    if (record) {
        // The same scene for the same steps gives the same frames: the run is the evidence of what was measured.
        const out = await runScene(folderSink(path.dirname(cellFile)), { world, ofRef: `../../${path.basename(cellFile)}`, scene: cellScene, steps: Math.round(cell.seconds * cellScene.hz), principal, replica, rapier, title: `cell of ${item}/${opId}, measured`, settings: { cell: `${item}/${opId}` } });
        measured.run = path.relative(path.dirname(file), path.join(path.dirname(cellFile), 'runs', out.run.id, 'run.json')).split(path.sep).join('/');
    }
    return { system: owner.id, item, op: opId, cell: cell.design, measured, set: cellEdits(owner, item, opId, measured) };
}
export async function cellCli(argv, { write }) {
    const value = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
    const words = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--system');
    if (words.length !== 2 || !words[1].includes('/'))
        throw Error('commandagi sim cell <name>.3d.tsx <item>/<op> [--system id] [--record]');
    const [item, op] = words[1].split('/');
    write(await measureOpCell(path.resolve(words[0]), item, op, { system: value('system'), record: argv.includes('--record') }));
}
