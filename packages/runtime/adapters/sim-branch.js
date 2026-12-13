/**
 * ESCALATION AS A BRANCH (docs/formats.md § where a session runs, "a branch"; docs/next/one-simulation-surface.md): a
 * saved state of a running session goes on somewhere else, while the session here goes on as it was. What the person
 * touches stays here; the branch comes back as a run of its own, `from` the run and moment it left, with its place and
 * its cost on record, under a cap set before it starts.
 *
 *   const b = await branchSim({ session, scene, devices, origin, principal, sink, seconds, maxUsd, rates, server, gpu })
 *   b.place, b.estimate                   where it runs and what it was expected to cost, decided before it started
 *   await b.done                          → { run (its id), place, seconds, usd, stopped }
 *   b.cancel()                            stops it; what it spent is still its cost
 *
 * The only wait on the live session is its `save()`, one message to its host. The planner (domain/world/sim-needs.js)
 * chooses the place with no page (a branch runs unattended): a server session when a CPU place meets the scene, a GPU
 * job only for what none does. `place` forces one.
 *
 * - A server branch is a session like any other (sim-session.js) whose port is the server place's socket
 *   (`server.port()`): the scene loaded there, the save restored (exact: sim-save.js), then `seconds` of scene time
 *   stepped as fast as the place goes and recorded into `sink` as a run. Its cost is its wall seconds at `rates.serverless`
 *   or `rates.container` (USD a second); it is closed when the cap's seconds run out.
 * - A GPU branch is one job of `gpu` (runtime/adapters/gpu-jobs.js's `gpuJobPlace`: `start`, `finish`, `outputs`,
 *   `cancel`), its cap the job's time limit at the provider. The scene and the save are compiled into an Alloy batch
 *   (sim-alloy.js `alloyBranch`: `branch.json`), run by `program` (deployments/workloads/gpu-job/sim_branch.py, given as
 *   `{ path, bytes }`: the job's folder carries its program), which answers `frames.f64` in the scene's own layout, the
 *   first at the saved time, and `branch-result.json`. The frames are recorded into `sink` as a run, as a server
 *   branch's are. A GPU job runs another solver than this machine's: its run is a branch to compare, not a
 *   continuation to the bit.
 *
 * `rates`: USD a second for `serverless` and `container`, and `gpu` as `{ usdPerHour, offer }`: the pool's prices, given
 * by the caller (the platform's catalog), never typed here.
 */
import { sceneNeeds, placeSim, PLACES } from '../../domain/world/sim-needs.js';
import { simLayout } from '../../domain/world/sim.js';
import { openSimSession } from './sim-session.js';
import { alloyBranch } from './sim-alloy.js';
import { startSimRun } from './sim-run.js';

const round = (x, n = 6) => Math.round(x * 10 ** n) / 10 ** n;
/** A branch's run.json says what it cost when it ends (`simulator.settings`: usd, seconds, stopped), written as it closes. */
const ended = (writer, { usd, seconds, stopped }) => {
    const sim = writer.run.simulator;
    writer.run = { ...writer.run, simulator: { ...sim, settings: { ...sim.settings, usd: round(usd), seconds: round(seconds, 3), ...(stopped ? { stopped } : {}) } } };
};
const describe = (from, saved, scene, seconds, where) => `went on from ${from ? from.run : 'a session that recorded no run'} at step ${saved.step} (${(saved.step / scene.hz).toFixed(3)} s) on ${where}, ${seconds} s more`;

/** The planner's choice for an unattended branch of `seconds`, `worlds` copies, done `within` wall seconds. */
export function branchPlace({ scene, devices = {}, seconds, worlds = 1, within = 3600, place = null, places = PLACES }) {
    const estimate = sceneNeeds(scene, { devices });
    const choice = placeSim(estimate, { worlds, realtime: false, seconds, within, page: { present: false }, places: place ? places.filter(p => p.kind === place) : places });
    return { estimate, ...choice, ...(place && choice.place ? { why: `${place}: the caller asked for it` } : {}) };
}

/**
 * Start a branch. `origin`: `{ of(), ofRef?(), run?: <ref of the run it leaves>, title? }` (the run it branches from,
 * when the session records one). `sink()`: where the branch's run is written. → the branch handle (see the top), or a
 * throw before anything started (no place, a cap that buys nothing).
 */
export async function branchSim({ session, scene, values = {}, devices = {}, origin, principal, sink, seconds, worlds = 1, within = 3600, vary = [], maxUsd, rates = {}, place = null, server = null, gpu = null, program = null, replica = 'branch', now = () => Date.now() }) {
    if (!(seconds > 0))
        throw Error('a branch runs for some seconds of scene time');
    if (!(maxUsd > 0))
        throw Error('a branch needs a spend cap above 0 (maxUsd)');
    const plan = branchPlace({ scene, devices, seconds, worlds, within, place });
    if (!plan.place)
        throw Error(`the branch has nowhere to run: ${plan.why}`);
    const kind = plan.place.kind;
    if (kind === 'page')
        throw Error('a branch runs on a place of its own, not the page');
    if ((kind === 'serverless' || kind === 'container') && !server)
        throw Error(`the branch would run on a ${kind} session and none was given`);
    if (kind !== 'gpu' && worlds > 1)
        throw Error(`a ${kind} branch steps one world; ${worlds} worlds go to a GPU job`);
    if (kind === 'gpu' && !(gpu && program?.bytes))
        throw Error('the branch needs a GPU job: a GPU place and its program');
    const perSecond = kind === 'gpu' ? (rates.gpu?.usdPerHour ?? NaN) / 3600 : rates[kind];
    if (!(perSecond >= 0))
        throw Error(`no rate was given for a ${kind} branch`);
    // Wall seconds the work is expected to take there, and what that costs: refused before it starts when over the cap.
    const wall = kind === 'gpu' ? null : worlds * seconds * scene.hz * plan.estimate.stepMs / 1000 / Math.min(1, plan.place.cores);
    const expected = wall === null ? null : wall * perSecond;
    if (expected !== null && expected > maxUsd)
        throw Error(`the branch would cost about ${round(expected, 4)} USD on ${kind} and its cap is ${maxUsd}`);
    const saved = await session.save(), at = saved.step / scene.hz;
    // `from` names the origin's run and the moment of the save on its clock (runs.js); the step is the simulator's.
    const from = origin.run ? { run: origin.run, t: new Date(now()).toISOString() } : null;
    const settings = { place: kind, ...(plan.place.size ? { size: plan.place.size } : {}), cap_usd: maxUsd, from_step: saved.step };
    const title = `${origin.title ?? scene.name}: branch on ${kind} from ${at.toFixed(2)} s`;
    const handle = { place: plan.place, why: plan.why, estimate: { ...plan.estimate, wallSeconds: wall, usd: expected }, cancel: () => { } };
    handle.done = kind === 'gpu'
        ? gpuBranch({ gpu, rate: rates.gpu, program, batch: alloyBranch(scene, { devices, values, saved, seconds, worlds, vary }), scene, values, saved, seconds, maxUsd, sink, origin, principal, from, settings, title, replica, handle })
        : serverBranch({ server, scene, values, devices, saved, seconds, maxUsd, perSecond, sink, origin, principal, from, settings, title, replica, handle, now });
    return handle;
}

async function serverBranch({ server, scene, values, devices, saved, seconds, maxUsd, perSecond, sink, origin, principal, from, settings, title, replica, handle, now }) {
    const started = now(), steps = Math.round(seconds * scene.hz), limitMs = perSecond > 0 ? maxUsd / perSecond * 1000 : Infinity;
    let failed = null, stopped = null;
    const s = openSimSession({ scene, values, devices: async () => devices, principal: () => principal, port: server.port, rapierUrl: 'rapier',
        run: { sink, of: origin.of, ofRef: origin.ofRef, title, description: describe(from, saved, scene, seconds, `a ${settings.place} session`), replica, ...(from ? { from: () => from } : {}), settings },
        onFail: e => { failed = e; }, onError: e => { failed = e; } });
    handle.cancel = () => { stopped = 'cancelled'; };
    try {
        if (!await s.start())
            throw failed ?? Error('the branch\'s session did not start');
        if (!await s.restore(saved))
            throw Error('the branch\'s place did not reach the saved state (another build of the engine)');
        const at = () => s.latest?.step ?? -1, wait = async (step, what) => {
            for (const t0 = now(); at() < step && !failed;) {
                if (now() - t0 > 60_000)
                    throw Error(`the branch's place took over a minute for ${what}`);
                await new Promise(r => setTimeout(r, 2));
            }
        };
        // The restored world's frame comes after the restore's answer.
        await wait(saved.step, 'the restored frame');
        // In slices, so a cancel or the cap's time is heard between them; each slice is recorded as it is taken.
        const slice = Math.max(1, Math.round(scene.hz / 4)), end = saved.step + steps;
        while (!stopped && !failed && at() < end) {
            if (now() - started > limitMs) {
                stopped = 'its spend cap';
                break;
            }
            const target = Math.min(end, at() + slice);
            s.step(target - at());
            await wait(target, `${slice} steps`);
        }
        if (failed)
            throw failed;
        const wall = (now() - started) / 1000, usd = round(wall * perSecond);
        s.run?.input.append({ src: 'sim', kind: 'event', event: 'cost', place: settings.place, seconds: wall, usd, cap_usd: maxUsd, ...(stopped ? { stopped } : {}) });
        // What it cost, on the run itself too, so a list of runs shows it beside its place and cap.
        if (s.run)
            ended(s.run.run, { usd, seconds: wall, stopped });
        const run = s.run?.run.id ?? null;
        await s.close(stopped ? `stopped: ${stopped}` : 'the branch ran its seconds');
        return { run, place: settings.place, seconds: wall, usd, stopped, steps: at() - saved.step };
    }
    catch (e) {
        await s.close(`the branch failed: ${e.message}`);
        throw e;
    }
}

async function gpuBranch({ gpu, rate, program, batch, scene, values, saved, seconds, maxUsd, sink, origin, principal, from, settings, title, replica, handle }) {
    const job = await gpu.start({ offer: rate.offer, maxUsd, usdPerHour: rate.usdPerHour, program: program.path, outputs: ['frames.f64', 'branch-result.json'],
        inputs: [{ path: program.path, bytes: program.bytes }, { path: 'branch.json', bytes: new TextEncoder().encode(JSON.stringify(batch)) }] });
    const abort = new AbortController();
    handle.cancel = () => abort.abort();
    const end = await gpu.finish(job, { signal: abort.signal });
    const rec = await startSimRun(sink(), { of: origin.of(), ofRef: origin.ofRef?.(), scene, values, principal, title, replica, ...(from ? { from } : {}), settings: { ...settings, offer: rate.offer },
        description: describe(from, saved, scene, seconds, `a GPU job (${rate.offer})`) });
    try {
        const outputs = end.state === 'succeeded' ? await gpu.outputs(job) : new Map(), bytes = outputs.get('frames.f64'), size = simLayout(scene).fields.length;
        if (bytes?.byteLength) {
            if (bytes.byteLength % (size * 8))
                throw Error(`the GPU job's frames are not whole frames of this scene's layout (${size} values)`);
            await rec.frames(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        }
        const answer = outputs.get('branch-result.json'), told = answer ? JSON.parse(new TextDecoder().decode(answer)) : null;
        ended(rec.run, { usd: end.usd, seconds: end.seconds, stopped: end.state === 'succeeded' ? null : end.state });
        rec.input.append({ src: 'sim', kind: 'event', event: 'cost', place: 'gpu', offer: rate.offer, seconds: end.seconds, usd: end.usd, cap_usd: maxUsd, state: end.state,
            ...(told ? { worlds: told.worlds, solver: told.solver, health: told.health, timing: told.timing } : {}) });
        await rec.close({ reason: end.state === 'succeeded' ? 'the GPU job ran its seconds' : `the GPU job ${end.state}` });
        return { run: rec.run.id, place: 'gpu', seconds: end.seconds, usd: end.usd, stopped: end.state === 'succeeded' ? null : end.state, frames: rec.frameCount };
    }
    catch (e) {
        await rec.close({ reason: `the branch failed: ${e.message}` });
        throw e;
    }
}
