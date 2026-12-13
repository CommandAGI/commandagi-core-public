/**
 * A pick planner that proposes with a surrogate and checks with the engine (docs/research/social-sim-surrogate.md §
 * a pick planner; the plans in packages/domain/world/pick-plans.js).
 *
 *   setup      a principal drags the body to a start point and lets it settle (a recorded `grab` and `release`)
 *   an attempt the planner reads the last frames the engine recorded, draws candidate plans from there, and ranks them
 *              by the planned surrogate's prediction of the body 3 s on (fast: no engine). The best is sent to the
 *              engine as commands, each recorded with the attempt and the surrogate that proposed it; after 3 s the
 *              engine's frame says whether the body was picked. A miss opens the jaws and plans again from what the
 *              engine shows then (re-anchored on the observed frame), up to `attempts`
 *   the run    one simulated run of the world (`reality: simulation`, `simulator.driver: sim`): its frames and commands
 *              are the engine's, as for every run. Which parts came from the surrogate is the run's evidence
 *              `evidence/plan.json` and the records of its `planner` stream: each proposal (`by: surrogate`) and each
 *              check (`by: engine`). A surrogate's rise never stands for the engine's: only the check says picked
 *
 * Data for the surrogate come from the same plans unranked (`planRun`: random candidates, two attempts a run), so it
 * has seen plans like those it ranks.
 */
import { startSimRun } from '../adapters/sim-run.js';
import { SimEngine } from '../adapters/sim-engine.js';
import { resolveSim, simLayout } from '../../domain/world/sim.js';
import { robotModel, placement } from '../../domain/world/sim-robots.js';
import { robotPose } from '../../domain/world/sim-policies.js';
import { pickPlan, planCommands, planInputs, rankPlans, drawPickParams, pickRng, PLAN_SECONDS, PICKED_RISE } from '../../domain/world/pick-plans.js';
import { predict } from '../../domain/world/surrogates.js';

const PLANNER = Object.freeze({ id: 'planner', dir: 'out', medium: 'records', format: 'pick-plan' });

/** The scene, its robot's model and placement, and an engine of it. */
function setUp({ scene, devices, rapier, robot }) {
    const resolved = resolveSim(scene).scene, entry = resolved.robots.find(r => r.id === robot);
    if (!entry)
        throw Error(`the scene has no robot ${robot}`);
    const model = robotModel(devices[entry.device], entry.device), place = placement(entry);
    return { resolved, model, place, engine: new SimEngine(scene, { rapier, devices }), layout: simLayout(resolved) };
}

/**
 * Step the engine `seconds`, giving each scheduled command when its time (after now) comes, recorded before the engine
 * gets it; every recorded frame goes to `frames`. A command the engine refuses is recorded as refused, never retried.
 */
async function stepFor(ctx, seconds, schedule = []) {
    const { engine, sim, frames } = ctx, t0 = engine.t, queue = [...schedule].sort((a, b) => a.at - b.at), n = Math.round(seconds * engine.hz);
    for (let s = 0; s < n; s++) {
        while (queue.length && queue[0].at <= engine.t - t0 + 0.5 / engine.hz) {
            const { command, by, note } = queue.shift();
            try { await sim.command({ ...command, ...(note ? { plan: note } : {}) }, x => engine.apply(x), { by }); } catch { ctx.refused = (ctx.refused ?? 0) + 1; /* recorded as refused */ }
        }
        engine.step();
        if (engine.steps % engine.recordEvery === 0)
            frames.push(engine.frame());
    }
}

/** A drag of the body to `to`, let go after 0.6 s, then 0.7 s to settle. */
const settle = (ctx, body, to, by) => stepFor(ctx, 1.3, [
    { at: 0, by, command: { verb: 'grab', body, local: [0, 0, 0], target: to } },
    { at: 0.6, by, command: { verb: 'release' } }
]);

/** What the planner sees in the newest frame: the body's centre, the chain's set points, whether the jaws hold. */
function seen(ctx, body, robot) {
    const f = ctx.frames.at(-1), i = n => ctx.layout.fields.indexOf(n), me = robotPose(ctx.layout, f, robot, ctx.model);
    return { body: [f[i(`body.${body}.x`)], f[i(`body.${body}.y`)], f[i(`body.${body}.z`)]], set: Array.from(me.target).slice(0, ctx.model.chain), held: me.held };
}
/** The last `n` frames as a surrogate's rows ({ <node>/<field>: value }): a column's value name is the frame's field. */
function rowsOf(ctx, columns, n) {
    const at = columns.map(c => ctx.layout.fields.indexOf(c.slice(c.indexOf('/') + 1)));
    if (at.some(i => i < 0))
        throw Error(`the scene's frames have no ${columns[at.findIndex(i => i < 0)]}`);
    return ctx.frames.slice(-n).map(f => Object.fromEntries(columns.map((c, k) => [c, f[at[k]]])));
}

/** A start point for the body over the bench, where the arm reaches most of it, from a seeded draw: it falls from there. */
export const startPoint = r => [(r() - 0.5) * 0.3, -0.07 + r() * 0.09, 0.8 + r() * 0.04];

/**
 * One run of training data: the body dragged to a drawn start, then two pick plans with drawn parameters (the second
 * from where the first left the arm and the body), each given its 3 s. → { run, frames, plans: [{ params, picked }] }.
 */
export async function planRun(sink, { world, scene, devices, rapier, robot = 'arm', body = 'cube', seed, principal = 'agent:pick-data', replica, title }) {
    const r = pickRng(seed), ctx = setUp({ scene, devices, rapier, robot });
    ctx.sim = await startSimRun(sink, { of: world, scene, principal, replica, title, settings: { trajectory: seed } });
    ctx.frames = [ctx.engine.frame()];
    await settle(ctx, body, startPoint(r), principal);
    const plans = [];
    for (let k = 0; k < 2; k++) {
        const s = seen(ctx, body, robot), z0 = s.body[2];
        let plan = null;
        for (let tries = 0; tries < 16 && !plan; tries++) {
            const p = pickPlan({ model: ctx.model, place: ctx.place, set: s.set, body: s.body, params: drawPickParams(r) });
            plan = p.error ? null : p;
        }
        const schedule = plan ? planCommands(ctx.model, plan, { robotId: robot }).map(c => ({ ...c, by: principal })) : [];
        await stepFor(ctx, PLAN_SECONDS, schedule);
        const after = seen(ctx, body, robot);
        plans.push({ params: plan?.params ?? null, picked: !!plan && after.held >= 0 && after.body[2] - z0 >= PICKED_RISE });
        await stepFor(ctx, 0.3, [{ at: 0, by: principal, command: { verb: 'grip', close: false, robotId: robot } }]);
    }
    await ctx.sim.frames(ctx.frames);
    await ctx.sim.close();
    ctx.engine.dispose();
    return { run: ctx.sim.run.run.id, frames: ctx.frames.length, plans, refused: ctx.refused ?? 0 };
}

/**
 * A pick, planned with the surrogate `s` (a planned surrogate: ensureSurrogate's answer) and checked by the engine, as
 * one recorded simulated run. `start`: where the body is dragged first. `candidates`: how many plans the surrogate
 * ranks an attempt; `rank: false` sends the first drawn plan unranked (the baseline), `params` sends these parameters
 * (one plan, unranked). → { run, picked, attempts: [{ proposal, check }], plan (what evidence/plan.json holds) }.
 */
export async function planPick(sink, { world, scene, devices, rapier, s, robot = 'arm', body = 'cube', start, seed = 1, candidates = 256, attempts = 3, rank = true, params = null, principal = 'agent:pick-planner', replica = 'pick-planner', title = null, now }) {
    const m = s.model;
    if (!m.plan || !(m.horizons ?? [m.horizon]).length)
        throw Error(`${s.card.problem} reads no plan: a pick planner needs a planned surrogate (a problem with plan inputs)`);
    const ctx = setUp({ scene, devices, rapier, robot }), dt = ctx.engine.recordEvery / ctx.engine.hz;
    if (Math.abs(m.horizon * dt - PLAN_SECONDS) > 1e-6)
        throw Error(`${s.card.problem} predicts ${m.horizon * dt} s ahead; a pick plan is checked ${PLAN_SECONDS} s on`);
    const how = params ? 'given parameters' : rank ? `the best of ${candidates} candidates by the surrogate` : 'the first drawn candidate, unranked';
    ctx.sim = await startSimRun(sink, { of: world, scene, principal, replica, now, title: title ?? `pick of the ${body}: ${how}, checked by the engine` });
    const planner = await ctx.sim.run.open(null, PLANNER);
    ctx.frames = [ctx.engine.frame()];
    await settle(ctx, body, start, principal);
    const r = pickRng(seed), zCol = `${m.targets.find(c => c.endsWith(`body.${body}.z`))}`, surrogate = { model: s.card.model, problem: s.card.problem, run: s.run };
    if (!m.targets.includes(zCol))
        throw Error(`${s.card.problem} does not predict body.${body}.z`);
    const out = [];
    for (let a = 1; a <= attempts; a++) {
        const now0 = seen(ctx, body, robot), rows = rowsOf(ctx, m.inputs, m.context), z0 = now0.body[2];
        const t0 = performance.now(), plans = [];
        let unreachable = 0;
        for (let k = 0; k < (params || !rank ? 64 : candidates) && plans.length < (params || !rank ? 1 : candidates); k++) {
            const p = pickPlan({ model: ctx.model, place: ctx.place, set: now0.set, body: now0.body, params: params ?? drawPickParams(r) });
            if (p.error)
                unreachable++;
            else
                plans.push(p);
            if (params && p.error)
                break;
        }
        if (!plans.length) {
            planner.append({ src: 'operator', kind: 'event', event: 'no-plan', attempt: a, reason: 'every candidate is out of the arm\'s reach', by: principal });
            out.push({ proposal: null, check: null });
            break;
        }
        const drawn = performance.now() - t0, t1 = performance.now();
        const ranked = rankPlans(plans, { predict: p => { const y = predict(s, rows, { plan: planInputs(ctx.model, p, m, dt) }); return y.path ?? [{ ahead: m.horizon, values: y.values }]; }, rise: v => v[zCol] - z0 });
        const chosen = rank || params ? ranked[0] : ranked.find(x => x.plan === plans[0]), ms = { draw: drawn, surrogate: performance.now() - t1 };
        const proposal = {
            attempt: a, by: 'surrogate', surrogate, seen: { body: now0.body, sim_t: ctx.engine.t }, candidates: plans.length, unreachable, ranked: rank && !params,
            ms, params: chosen.plan.params, duration: chosen.plan.duration, predicted_rise: chosen.rise,
            predicted: chosen.path.map(x => ({ ahead: x.ahead, z: x.values[zCol] })),
            ...(rank && !params ? { runner_up: ranked.slice(1, 4).map(x => ({ params: x.plan.params, predicted_rise: x.rise })) } : {})
        };
        planner.append({ src: 'operator', kind: 'event', event: 'proposal', ...proposal, by: principal });
        const note = { attempt: a, proposed_by: `surrogate:${s.card.model}` };
        await stepFor(ctx, PLAN_SECONDS, planCommands(ctx.model, chosen.plan, { robotId: robot }).map(c => ({ ...c, by: principal, note })));
        const after = seen(ctx, body, robot), rise = after.body[2] - z0, picked = after.held >= 0 && rise >= PICKED_RISE;
        const check = { attempt: a, by: 'engine', sim_t: ctx.engine.t, rise, held: after.held >= 0, picked, predicted_rise: chosen.rise, error: chosen.rise - rise };
        planner.append({ src: 'sim', kind: 'event', event: 'check', ...check });
        out.push({ proposal, check });
        if (picked)
            break;
        // A miss: the jaws open, and the next attempt plans from what the engine shows then.
        await stepFor(ctx, 0.5, [{ at: 0, by: principal, command: { verb: 'grip', close: false, robotId: robot } }]);
    }
    const picked = !!out.at(-1)?.check?.picked;
    const plan = {
        kind: 'pick-plan', body, start, how, picked, attempts: out,
        parts: {
            surrogate: 'the candidates\' ranking and every predicted rise (proposal records, by: surrogate): a surrogate\'s prediction, never this run\'s evidence',
            engine: 'every frame, every command\'s effect and every check (check records, by: engine): what decides picked'
        },
        surrogate, criterion: { rise_m: PICKED_RISE, seconds: PLAN_SECONDS, held: true }
    };
    await planner.evidence('plan.json', Buffer.from(JSON.stringify(plan, null, 1)), { src: 'operator', kind: 'evidence', by: principal });
    await ctx.sim.frames(ctx.frames);
    ctx.sim.run.run = { ...ctx.sim.run.run, result: { summary: `${picked ? 'picked' : 'not picked'} in ${out.length} attempt${out.length === 1 ? '' : 's'} (${how}; checked by the engine)`, status: 'ok', ref: 'evidence/plan.json', t: new Date().toISOString() } };
    await ctx.sim.close();
    ctx.engine.dispose();
    return { run: ctx.sim.run.run.id, picked, attempts: out, plan };
}
