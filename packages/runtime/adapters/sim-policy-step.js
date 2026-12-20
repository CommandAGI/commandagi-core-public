/**
 * THE SCENE'S POLICIES BESIDE ITS ENGINE (docs/formats.md § simulations, policies): each policy of the scene
 * (domain/world/sim-policies.js) decides at its own rate of scene time, in lockstep with the engine. Before a step whose
 * time has come for it, it reads the world as it is now (one frame and the sensors, shared by every policy due then), and
 * its commands are applied together at that step, each checked as any principal's is (world/sim-agents.js
 * admitCommand). So what a person or a machine of the scene does follows from the file and the acts on it, whatever
 * draws it: a page that lags, a tab in the background or a screenshot never makes a decision late.
 *
 * The engine does not run policies: each command applied is on the engine's history (a save replays it) and is returned
 * as a decision, which the session records with the policy as its principal, so a replay of the run needs no policy.
 *
 *   const pol = policySteps(engine)          the scene's policies, from step 0
 *   pol.tick() → [{ policy, by, step, t, commands: [{ cmd, error? }] }]   before each engine.step()
 *   pol.view() → { phases, predict, stopped, on }   what a view shows (each policy's phase, its ghost, why one stopped)
 *   pol.states() → { <policy>: state }          what each said of itself last (its decision's `state`)
 *   pol.on = false                           off: they decide nothing (a person has the scene to themselves)
 *   pol.save() → state; pol.load(state)      each policy's own state and its clock, carried by a world's save
 *
 * Runs in the session's host (sim-host.js: a page's worker, the Durable Object, the container) and in Node
 * (packages/applets/3d-design/src/sim/step-design.ts, the tests): one implementation wherever the engine steps.
 */
import { createPolicy } from '../../domain/world/sim-policies.js';
import { admitCommand } from '../../domain/world/sim-agents.js';

/**
 * The scene's policies on `engine` (a SimEngine at step 0, or at any step: each is due at its next multiple of 1/hz).
 * `onAct(policy, out, t)` sees each decision as it is made (a test's view of its phases). `context`: more of what a kind
 * reads (a walking policy's network, `models`; a robot's definition by its unit, `definitions`). `sensors(t)`: what
 * the scene's surroundings report beside the engine's sensors (a factory station's machines, movers and zones, another
 * robot's program: factory-run.js), read once a tick with them.
 */
export function policySteps(engine, { admit = admitCommand, onAct = null, context = {}, sensors: around = null, privilegedOracle = false } = {}) {
    const robots = Object.fromEntries((engine.robots ?? []).map(r => [r.id, { model: r.model, place: r.place }]));
    // Each robot of bodies by its definition (a G1's controller reads its joints by name, g1.js g1Model).
    const definitions = Object.fromEntries((engine.people ?? []).map(p => [p.id, p.definition]));
    const list = [], stopped = {};
    for (const spec of engine.scene.policies ?? []) {
        try {
            // `grounds()`: the ground sets the session gave the engine now (a person's walk map reads them).
            const p = createPolicy(spec, { scene: engine.scene, layout: engine.layout, robots, devices: engine.devices, definitions, grounds: () => engine.groundBodies?.() ?? null, ...context });
            list.push({ p, n: Math.ceil(engine.t * p.hz - 1e-9), last: null, privilegedOracle: spec.privilegedOracle === true });
        }
        catch (e) {
            // A policy the scene cannot run (a robot's model it needs is not there) says why, and the others run.
            stopped[spec.id] = e instanceof Error ? e.message : String(e);
        }
    }
    let on = true;
    const api = {
        /** How many policies run. */
        get size() { return list.length; },
        /** The policies themselves (a test reads one's save, or asks it to decide on a frame of its own). */
        get policies() { return list.map(x => x.p); },
        get on() { return on; },
        set on(v) { on = !!v; },
        tick() {
            if (!on || !list.length)
                return [];
            const t = engine.t, out = [];
            let frame = null, sensors = null;
            for (const x of list) {
                if (stopped[x.p.id] || t < x.n / x.p.hz - 1e-9)
                    continue;
                x.n++;
                const allowOracle = Boolean(privilegedOracle || x.privilegedOracle || x.p.privilegedOracle === true || x.p.observation === 'ground-truth');
                if (allowOracle)
                    frame ??= engine.frame();
                sensors ??= around ? [...engine.sensors(), ...around(t)] : engine.sensors();
                const input = allowOracle ? { t, frame, sensors } : { t, sensors };
                let r;
                try {
                    r = x.p.act(input);
                }
                catch (e) {
                    stopped[x.p.id] = e instanceof Error ? e.message : String(e);
                    continue;
                }
                x.last = r;
                onAct?.(x.p, r, t);
                if (!r.commands.length)
                    continue;
                const commands = r.commands.map(cmd => {
                    const no = admit(engine.scene, x.p.by, cmd);
                    if (no)
                        return { cmd, error: no };
                    try {
                        engine.apply(cmd);
                        return { cmd };
                    }
                    catch (e) {
                        return { cmd, error: e instanceof Error ? e.message : String(e) };
                    }
                });
                out.push({ policy: x.p.id, by: x.p.by, step: engine.steps, t, commands });
            }
            return out;
        },
        /** Each policy's last state as it said it (`state` of its decision: a loco service's observation, an executor's step). */
        states() {
            return Object.fromEntries(list.filter(x => x.last?.state !== undefined).map(x => [x.p.id, x.last.state]));
        },
        view() {
            const phases = {}, predict = { robots: {}, bodies: {} };
            for (const x of list) {
                if (!x.last)
                    continue;
                phases[x.p.id] = stopped[x.p.id] ? 'stopped' : x.last.phase;
                Object.assign(predict.robots, x.last.predict?.robots);
                Object.assign(predict.bodies, x.last.predict?.bodies);
            }
            return { phases, predict, stopped: { ...stopped }, on };
        },
        save: () => ({ on, policies: list.map(x => ({ id: x.p.id, n: x.n, state: x.p.save(), stopped: stopped[x.p.id] ?? null })) }),
        load(s) {
            on = s?.on ?? true;
            for (const saved of s?.policies ?? []) {
                const x = list.find(y => y.p.id === saved.id);
                if (!x)
                    continue;
                x.n = saved.n;
                x.p.load(saved.state);
                if (saved.stopped)
                    stopped[saved.id] = saved.stopped;
            }
        }
    };
    return api;
}
