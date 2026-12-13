/**
 * The G1 factory task benchmark on this computer (docs/engineering.md § factory tasks): each task's station read from
 * its 3D document, a trial drawn from a seed, a policy's plan compiled into the G1's program, the station and the
 * program stepped in the one engine (Rapier: adapters/factory-run.js, the G1's loco service and its skills executor in
 * lockstep), recorded as a simulated run of the task's file, and judged by the task.
 *
 *   commandagi bench factory [<task.3d.tsx | folder> …] [--policy scripted | agent:<route> | plan:<plan.json>]
 *                            [--seeds 1,2,3] [--out DIR]
 *
 * With no task, every task under global/factories/ is run. `scripted` is the baseline (g1-skills.js planWork of the
 * task's work); `agent:<route>` hands a model agent the task's brief on the running host and runs the plan it writes
 * (`plan.json` in its folder); `plan:<file>` runs a plan from a file. Each trial is a simulated run in `<out>/runs/`,
 * of the task's address, and `<out>/results.jsonl` gets a line per trial; the command prints the summary (benchSummary).
 */
import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { evaluateCodePart } from './code.mjs';
import { readOntologyFile } from './ontology.mjs';
import { folderSink } from './control.mjs';
import { simRapier } from './sim-rapier.mjs';
import { readDesign } from '../../domain/world/designs.js';
import { lowerMachine } from '../../domain/world/sim-bodies.js';
import { moverBody } from '../../domain/world/factory-station.js';
import { taskProblems, robotsOf, instantiate, evaluateRun, runMeasures, benchSummary, cycleOf, agentBrief } from '../../domain/world/factory-tasks.js';
import { runFactoryTrial, stationOf, scriptedPlans, programsOf } from '../adapters/factory-run.js';

const GLOBAL = 'cloud://home/user-commandagi/global/';

/** A task's 3D document read as the host reads it: its design (units, scene) and its `task` slot. */
export async function readTask(file, root) {
    const abs = path.resolve(file), dir = path.dirname(abs);
    const { runs } = await evaluateCodePart({ rel: path.basename(abs), read: r => readFile(path.join(dir, r), 'utf8') });
    if (runs[0]?.error)
        throw Error(`${abs}: ${runs[0].error}`);
    const graph = runs[0].graph, rel = path.relative(path.join(root, 'working/home+user-commandagi+global'), abs);
    const address = rel.startsWith('..') ? `local://this-host${abs}` : `${GLOBAL}${rel.split(path.sep).join('/')}`;
    const design = readDesign(graph, address);
    const task = graph.nodes.task?.inputs?.value;
    if (!task)
        throw Error(`${abs} declares no task (<slot name="task">)`);
    const scene = await withMachines(design, task, dir);
    const problems = taskProblems(task, scene);
    if (problems.length)
        throw Error(`${abs}: ${problems.join('; ')}`);
    return { file: abs, dir, address, design, scene, task };
}

/**
 * A task's scene with each machine it places (a `<unit>` that is none of its robots: the machine library's mill) as
 * bodies and constraints the G1 works by contact (sim-bodies.js lowerMachine): the unit's bodies are `<unit>-<node>`.
 * A unit the scene gives a body of its own id (a bench, a nest, a part) is that body: its model is drawn where the body
 * is, and the body is its collider.
 */
async function withMachines(design, task, dir) {
    // a mover's unit (a person who passes) is drawn where the run moves its body, and is no machine of the station
    const robots = new Set(robotsOf(task).map(r => r.unit)), own = new Set([...(design.scene.bodies ?? []).map(b => b.id), ...(task.movers ?? []).map(mv => moverBody(mv.id))]);
    const machines = design.units.filter(u => !robots.has(u.uid) && !own.has(u.uid));
    if (!machines.length)
        return design.scene;
    const bodies = [...(design.scene.bodies ?? [])], constraints = [...(design.scene.constraints ?? [])];
    for (const u of machines) {
        const def = await readOntologyFile(path.resolve(dir, u.device));
        const low = lowerMachine(def, { id: u.uid, at: (u.position ?? [0, 0, 0]).map(v => v / 1000), yaw: u.rotation ?? 0 }, `${u.uid} (${u.device})`);
        bodies.push(...low.bodies);
        constraints.push(...low.constraints);
    }
    return { ...design.scene, bodies, constraints };
}

/** The task files under a folder (each `<id>/<id>.3d.tsx` under a `tasks/` folder), sorted. */
export async function taskFiles(dir) {
    const out = [];
    const walk = async d => {
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
            const p = path.join(d, e.name);
            if (e.isDirectory() && e.name !== 'runs')
                await walk(p);
            else if (e.isFile() && e.name.endsWith('.3d.tsx') && path.basename(path.dirname(path.dirname(p))) === 'tasks')
                out.push(p);
        }
    };
    await walk(dir);
    return out.sort();
}

/**
 * What the engine needs of a task's G1s: each unit's definition (read as the host reads it), keyed by the ref the
 * trial's scene names, and its walking policy's ONNX file (the definition's sibling `unitree-g1/policies/walk.onnx`).
 */
export async function robotKit(t, root) {
    const robots = new Set(robotsOf(t.task).map(r => r.unit)), refs = [...new Set(t.design.units.filter(u => robots.has(u.uid)).map(u => u.device))];
    if (refs.length !== 1)
        throw Error(`${t.file}: a task's robots are one G1 definition (it names ${refs.join(', ')})`);
    const abs = path.resolve(t.dir, refs[0]), def = await readOntologyFile(abs);
    const walk = path.join(root, 'working/home+user-commandagi+global/devices/unitree-g1/policies/walk.onnx');
    return { device: refs[0], devices: { [refs[0]]: def }, walk: 'walk.onnx', models: { 'walk.onnx': new Uint8Array(await readFile(walk)) } };
}

/** Each machine's cycle from its program beside the task (cycleOf), or its declared cycle_s. */
export async function cyclesOf(t) {
    const out = {};
    for (const m of t.task.machines ?? [])
        if (m.program)
            out[m.id] = cycleOf(await readFile(path.join(t.dir, m.program), 'utf8'), { rapid_mm_s: m.rapid_mm_s ?? 200 }).cycle_s;
        else if (Number.isFinite(m.cycle_s))
            out[m.id] = m.cycle_s;
    return out;
}

export { stationOf };

/**
 * A policy's plans for a trial (one per robot of the task): the scripted policy plans the task's work for each robot
 * (`work`, or `robots[i].work`); a plan file names its plans by unit ({ <unit>: [skills] }, or a list for one robot).
 */
export async function plansOf(policy, trial, { agentPlan } = {}) {
    const robots = trial.task.robots ?? [trial.task.robot];
    if (policy === 'scripted')
        return scriptedPlans(trial);
    if (policy.startsWith('plan:')) {
        const p = JSON.parse(await readFile(policy.slice(5), 'utf8'));
        return Array.isArray(p) ? { [robots[0].unit]: p } : p;
    }
    if (policy.startsWith('agent:'))
        return agentPlan(trial);
    throw Error(`--policy is scripted, agent:<route> or plan:<file>, not ${policy}`);
}

const runId = (task, seed, policy) => `${task}-s${seed}-${policy.replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, '')}`;

/**
 * One trial: the task at a seed under a policy, stepped and judged. → { task, seed, policy, run, plans, evaluation,
 * measures, digest, problems? }. A plan the compiler refuses is a failed trial with its problems, and nothing is
 * stepped. `out`: the folder the run is recorded under (`<out>/runs/<task>-s<seed>-<policy>/`); none, no run is written.
 * `rapier`: the engine's Rapier (the app bundle's, `simRapier`, when none is given).
 */
export async function runTrial({ t, seed, policy, out, root, agentPlan, rapier = null, now = () => new Date().toISOString(), byFloor = false, onStep = null }) {
    const trial = { ...instantiate(t.task, t.scene, seed) };
    let plans;
    try { plans = await plansOf(policy, trial, { agentPlan }); }
    catch (e) {
        // a policy that gives no plan fails its trial, and says why
        return { task: t.task.id, address: t.address, seed, policy, run: null, draws: trial.draws, plans: null, evaluation: { success: false, why: [`no plan: ${e.message}`] }, measures: { success: false } };
    }
    const { programs, problems, notes } = programsOf(trial, plans);
    const id = runId(t.task.id, seed, policy), runDir = out ? path.join(out, 'runs', id) : null;
    const base = { task: t.task.id, address: t.address, seed, policy, run: runDir, draws: trial.draws, plans };
    if (problems.length)
        return { ...base, problems, evaluation: { success: false, why: problems }, measures: { success: false } };
    const kit = await robotKit(t, root);
    if (out)
        await mkdir(out, { recursive: true });
    const r = await runFactoryTrial({ rapier: rapier ?? await simRapier(), scene: trial.scene, task: trial.task, ...kit, programs, cycles: await cyclesOf(t), sink: out ? folderSink(out) : null, ofRef: t.address, principal: `agent:factory-bench-${policy.split(':')[0]}`, now, id, byFloor, onStep });
    const evaluation = evaluateRun(trial.task, r.result), measures = runMeasures(trial.task, r.result, evaluation);
    if (runDir) {
        // the run says what it was: the task, its seed and draws, the policy and its plan, the trial's result and the
        // judgement; its `result` is a run's verdict ({ summary, status, t }: with the trial's result there, and no `of`,
        // no workbench read the run and the 3D app could not replay it)
        const file = path.join(runDir, 'run.json'), run = JSON.parse(await readFile(file, 'utf8'));
        run.result = { summary: `${t.task.id} at seed ${seed}: ${evaluation.success ? 'done' : `failed: ${evaluation.why.join('; ')}`}`.slice(0, 20000), status: 'ok', t: run.ended ?? now() };
        run.task = { id: t.task.id, seed, draws: trial.draws, policy, plans, success: evaluation.success, why: evaluation.why, measures, digest: r.digest, result: r.result };
        await writeFile(file, JSON.stringify(run, null, 2));
    }
    return { ...base, notes, evaluation: { success: evaluation.success, why: evaluation.why }, measures, digest: r.digest, result: r.result };
}

/**
 * The model-agent policy on the running host: a thread of the agent per trial, in a folder of its own, handed the
 * task's brief (agentBrief: the station, the skills, the rules) as its one turn; its plan is the `plan.json` it writes.
 */
export function agentPolicy({ host, agent, out, timeoutMs = 20 * 60000 }) {
    return async trial => {
        const folder = path.join(out, 'agents', `${trial.task.id}-${Date.now()}`);
        await mkdir(folder, { recursive: true });
        const { runDir } = await host.start({ folder, agent, title: `factory task · ${trial.task.id}` });
        const timer = setTimeout(() => host.stop({ runDir }).catch(() => { }), timeoutMs);
        try { await host.turn({ runDir, text: agentBrief(trial.task, trial.scene) }); }
        finally { clearTimeout(timer); }
        const text = await readFile(path.join(folder, 'plan.json'), 'utf8').catch(() => null);
        if (!text)
            throw Error(`the agent wrote no plan.json in ${folder}`);
        const p = JSON.parse(text);
        const robots = trial.task.robots ?? [trial.task.robot];
        return Array.isArray(p) ? { [robots[0].unit]: p } : p;
    };
}

/**
 * The model-agent policy through an agent's own command line (Claude Code's `claude -p`), when no host runs: the brief
 * as its prompt, in a folder of its own, where it may write files only; its plan is the `plan.json` it writes there.
 */
export function cliPolicy({ cli, out, timeoutMs = 15 * 60000, spawnImpl = spawn }) {
    if (!['claude', 'claude-code'].includes(cli))
        throw Error(`--policy agent:${cli}: with no host running, the agent is claude (Claude Code's command line); start the host for another route`);
    return async trial => {
        const folder = path.join(out, 'agents', `${trial.task.id}-${Date.now()}`);
        await mkdir(folder, { recursive: true });
        await new Promise((resolve, reject) => {
            const child = spawnImpl('claude', ['-p', agentBrief(trial.task, trial.scene), '--permission-mode', 'acceptEdits', '--allowedTools', 'Write'], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] });
            const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
            child.stdout.on('data', () => { });
            child.stderr.on('data', () => { });
            child.on('error', reject);
            child.on('close', () => { clearTimeout(timer); resolve(); });
        });
        const text = await readFile(path.join(folder, 'plan.json'), 'utf8').catch(() => null);
        if (!text)
            throw Error(`the agent wrote no plan.json in ${folder}`);
        const p = JSON.parse(text);
        const robots = trial.task.robots ?? [trial.task.robot];
        return Array.isArray(p) ? { [robots[0].unit]: p } : p;
    };
}

const FACTORY_USAGE = 'commandagi bench factory [<task.3d.tsx | folder> …] [--policy scripted | agent:<route> | plan:<plan.json>] [--seeds 1,2,3] [--out DIR]';

export async function factoryBenchCli(argv, { root, write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), host = null, env = process.env, userDir = null } = {}) {
    const flag = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
    const valued = new Set(['policy', 'seeds', 'out']);
    const targets = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && valued.has(argv[i - 1].slice(2))));
    const policy = flag('policy') ?? 'scripted', seeds = (flag('seeds') ?? '1').split(',').map(Number);
    if (!seeds.every(s => Number.isInteger(s) && s >= 0))
        throw Error(FACTORY_USAGE);
    const out = path.resolve(flag('out') ?? path.join(process.cwd(), 'factory-bench'));
    const files = [];
    for (const p of targets.length ? targets : [path.join(root, 'working/home+user-commandagi+global/factories')]) {
        const s = await stat(p);
        files.push(...(s.isDirectory() ? await taskFiles(p) : [path.resolve(p)]));
    }
    if (!files.length)
        throw Error(`no task under ${targets.join(', ') || 'global/factories'}: ${FACTORY_USAGE}`);
    // the model agent: a thread on the running host, or, with no host running, the agent's own CLI in the trial's folder
    let agentPlan = null;
    if (policy.startsWith('agent:')) {
        const doors = host ?? await (await import('./study-cli.mjs')).hostDoors(userDir).catch(() => null);
        agentPlan = doors ? agentPolicy({ host: doors, agent: policy.slice(6), out }) : cliPolicy({ cli: policy.slice(6), out });
    }
    await mkdir(out, { recursive: true });
    const results = [];
    for (const f of files) {
        const t = await readTask(f, root);
        for (const seed of seeds) {
            const r = await runTrial({ t, seed, policy, out, root, agentPlan });
            results.push(r);
            await appendFile(path.join(out, 'results.jsonl'), JSON.stringify({ task: r.task, seed, policy, run: r.run ? path.relative(out, r.run) : null, success: r.evaluation.success, why: r.evaluation.why, measures: r.measures }) + '\n');
            process.stderr.write(`${r.task} seed ${seed}: ${r.evaluation.success ? 'success' : `failed: ${r.evaluation.why.slice(0, 2).join('; ')}`}\n`);
        }
    }
    const summary = { policy, seeds, results: path.join(out, 'results.jsonl'), summary: benchSummary(results.map(r => ({ task: r.task, measures: r.measures }))) };
    write(summary);
    return summary;
}
