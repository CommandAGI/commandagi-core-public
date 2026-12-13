/**
 * `commandagi sim opcua <name>.3d.tsx`: a design's plant (an `operations` system of its scene) run live on this computer
 * and served as an OPC UA server (docs/factories.md § 3), so a client, a SCADA screen or a host's own `opcua-tcp` driver
 * reads and commands the simulation as it would a real controller. The run is recorded beside the design (`runs/`,
 * `reality: simulation`): its frames, its plant's events and every command, each command recorded before the engine has
 * it, with the caller's principal (`opcua:<user>`). Nothing here reaches a machine.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sceneOf } from '../../domain/world/sim.js';
import { readDesign } from '../../domain/world/designs.js';
import { readPlcPrograms } from '../../domain/world/sim-ops.js';
import { readDevice } from '../../domain/world/models.js';
import { SimEngine } from '../adapters/sim-engine.js';
import { startSimRun } from '../adapters/sim-run.js';
import { sceneDevices } from '../adapters/sim-devices.js';
import { startPlantServer } from '../opcua-client/plant-server.mjs';
import { folderSink } from './control.mjs';
import { designGraph, importTextAt, readOntology } from './ontology.mjs';
import { simRapier } from './sim-rapier.mjs';

/** The scene of the design at `file`, its plc programs and its robots' definitions read beside it, as the host reads them. */
export async function plantScene(file) {
    // It is read at an address of this computer's, so a design with units resolves each unit's definition from it.
    const from = `local://this-computer${path.resolve(file)}`, toPath = at => decodeURIComponent(at.slice('local://this-computer'.length));
    const design = readDesign(await designGraph(file, await readFile(file, 'utf8'), importTextAt(file)), from);
    const dir = path.dirname(file), scene = await readPlcPrograms(sceneOf(design), ref => readFile(path.resolve(dir, ref)).catch(() => null));
    const devices = await sceneDevices(scene, { from, read: async (at, inputs) => readDevice(await readOntology(toPath(at), await readFile(toPath(at), 'utf8'), importTextAt(toPath(at)), { inputs }), at) });
    return { design, scene, devices };
}
/**
 * Run the design's plant live and serve it. `system`: the operations system (default: the first). `speed`: engine seconds
 * per wall second (default 1). → { endpoint, engine, run, system, command(cmd), close() }.
 */
export async function servePlant(file, { system, port = 0, pkiDir, principal = 'person:local', replica = 'this-computer', speed = 1, tickMs = 50, users = null } = {}) {
    file = path.resolve(file);
    const { scene, devices } = await plantScene(file);
    const rapier = (scene.bodies ?? []).length || (scene.robots ?? []).length || (scene.systems ?? []).some(y => y.kind === 'operations' && (y.locations ?? []).some(l => l.zone)) ? await simRapier() : undefined;
    const engine = new SimEngine(scene, { rapier, devices });
    const sys = engine.systems.find(y => y.spec.kind === 'operations' && (system === undefined || y.spec.id === system));
    if (!sys)
        throw Error(`${file}: its scene has no operations system${system ? ` ${system}` : ''}`);
    const base = path.basename(file), run = await startSimRun(folderSink(path.dirname(file)), { of: `file://${file}`, ofRef: `../../${base}`, scene, principal, replica, title: `${sys.spec.id} served over OPC UA` });
    let pending = [engine.frame()], chain = Promise.resolve();
    const flush = () => { const rows = pending, ops = engine.drainOpsEvents(); pending = []; chain = chain.then(async () => { if (rows.length) await run.frames(rows); await run.ops(ops); }); return chain; };
    /** A command of the run: recorded first (its principal in `by`), then the engine has it; a refusal is recorded too. */
    const command = cmd => { const { by, ...rest } = cmd; chain = chain.then(() => run.command({ ...rest, system: sys.spec.id }, c => Promise.resolve(engine.apply(c)), { by: by ?? principal })); return chain; };
    const server = await startPlantServer({ plant: { spec: sys.kernel.spec, view: () => sys.kernel.view() }, pkiDir: pkiDir ?? path.join(path.dirname(file), '.commandagi-plant-pki'), port, users, onCommand: cmd => { void command(cmd); } });
    let last = performance.now(), owed = 0;
    const timer = setInterval(() => {
        const now = performance.now();
        owed += (now - last) / 1000 * speed * engine.hz;
        last = now;
        for (; owed >= 1; owed--) {
            engine.step();
            if (engine.steps % engine.recordEvery === 0)
                pending.push(engine.frame());
        }
        void flush();
        server.update();
    }, tickMs);
    return {
        endpoint: server.endpoint, engine, run, system: sys.spec.id, command, settled: () => chain,
        async close() {
            clearInterval(timer);
            await flush();
            await server.close();
            await run.close({ reason: 'served' });
        }
    };
}
export async function opcuaCli(argv, { write }) {
    const value = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
    const file = argv.slice(1).find((a, i, all) => !a.startsWith('--') && !['--system', '--port', '--speed'].includes(all[i - 1]));
    if (!file)
        throw Error('commandagi sim opcua <name>.3d.tsx [--system id] [--port n] [--speed x]');
    const served = await servePlant(file, { system: value('system'), port: value('port') ? Number(value('port')) : 0, speed: value('speed') ? Number(value('speed')) : 1 });
    write({ endpoint: served.endpoint, system: served.system, run: served.run.run.id });
    await new Promise(resolve => process.once('SIGINT', resolve));
    await served.close();
}
