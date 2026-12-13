/**
 * A simulated run of a design's scene, stepped in this process with no page and no worker: the engine
 * (adapters/sim-engine.js) records its frames through startSimRun (adapters/sim-run.js), so the run is the same run a
 * page records: `streams/sim@<replica>/data.bin` and `streams/sim-input@<replica>/records.jsonl`, `reality:
 * simulation`, `simulator: { driver: 'sim', settings }` (docs/worlds-and-runs.md § the scene), and what each robot's
 * tactile skins read at every recorded frame (`streams/<robot>.<channel>@<replica>/data.bin`, docs/devices.md § a
 * tactile skin).
 *
 * `between({ engine, run, step })` is called before each step: a decider (a model agent, a policy, a script) gives
 * its commands there through `run.command(cmd, send, { by })`, which records each command before the engine gets it.
 * Nothing here retries a command. `after({ engine, run })` is called once after the last frame, before the run closes:
 * what the run is evidence of goes there (`run.run.open(…).evidence(…)`, its `result`).
 */
import { SimEngine } from '../adapters/sim-engine.js';
import { startSimRun } from '../adapters/sim-run.js';
import { resolveSim } from '../../domain/world/sim.js';

/**
 * Step `scene` (the world's, `sceneOf(world)`) `steps` times with parameter `overrides` and record every recorded
 * frame. `world` is the world as read (`readWorld`: its address is the run's `of`, unless `ofRef` gives the ref from run.json,
 * as `../../world.tsx`). `id` names the run's folder, `title` and `description` are written into run.json; `from` (`{ run:
 * <ref>, t }`) the run and moment it forks from. → { run, frames, ms, engine }.
 */
export async function runScene(sink, { world, ofRef, scene, overrides = {}, steps, principal, replica, now, title, description, id, kind = 'session', settings = {}, rapier = null, devices = {}, between = null, after = null, from = null }) {
    if (!(Number.isInteger(steps) && steps > 0))
        throw Error('steps: a whole number of steps, at least 1');
    const engine = new SimEngine(scene, { rapier, overrides, devices });
    const { values } = resolveSim(scene, overrides);
    const tactile = engine.tactileChannels().map(t => ({ ...t, channel: devices[t.device].channels.find(c => c.id === t.channel) }));
    const r = await startSimRun(sink, { of: world, ofRef, scene, values, principal, title, description, id, now, replica, kind, settings, tactile, from });
    const t0 = performance.now();
    const touch = () => engine.tactile().map(x => ({ ...x, t: engine.t }));
    let pending = [engine.frame()], felt = tactile.length ? touch() : [];
    try {
        for (let i = 0; i < steps; i++) {
            if (between)
                await between({ engine, run: r, step: engine.steps });
            engine.step();
            if (engine.steps % engine.recordEvery === 0) {
                pending.push(engine.frame());
                if (tactile.length)
                    felt.push(...touch());
            }
            if (pending.length >= 256) {
                await r.frames(pending);
                await r.taxels(felt);
                await r.ops(engine.drainOpsEvents());
                pending = [];
                felt = [];
            }
        }
        if (pending.length)
            await r.frames(pending);
        if (felt.length)
            await r.taxels(felt);
        // A plant's events (docs/formats.md § factories): its operations stream, beside the frames.
        await r.ops(engine.drainOpsEvents());
        if (after)
            await after({ engine, run: r });
    }
    finally {
        await r.close();
    }
    return { run: r.run, frames: r.frameCount, ms: performance.now() - t0, engine };
}
