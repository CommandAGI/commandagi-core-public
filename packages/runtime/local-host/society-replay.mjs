/**
 * `commandagi sim opcua <name>.3d.tsx [--system id] [--port n] [--speed x]   a design\'s plant run live and served as an OPC UA server, recorded as a run beside it\ncommandagi sim replay <run folder> [--live]`: a recorded simulated run of a design's scene stepped again, with its
 * model deciders (./society-agents.mjs), as a new simulated run beside it: a fork of the same file from the original's
 * start (run.json `from: { run: "../<id>/run.json", t: <its started> }`, `of` the same ref). Then the two runs' society aggregates are
 * compared, name by name (society-run.js `compareAggregates`).
 *
 * Each decision the run recorded (`streams/decisions@<replica>`, `model-call`) is replayed, not asked again: the new
 * run's decisions stream records `event: replayed` naming the original's call, and each record of a negotiation
 * (`negotiation-*`, society-agents.mjs) as it was, marked `from` the original. Then the step's commands go to the
 * engine through `run.command` (recorded before the engine gets it, by the principal the original recorded), in the
 * order the original gave them: a decision's acts, a command a principal gave with no decision, and the act of an
 * agreement. With `live`, the model is asked again (the same openers at the same steps; its calls recorded as any
 * decider's, and the talks they open held again), and only the commands of no decision and no negotiation come from
 * the record. A refused command of neither has no recorded step and is not replayed; the result counts it
 * (`commands.unplaced`).
 *
 * A recorded replay reproduces the run when every aggregate is the same number in both (`reproduced`): the same file,
 * parameters and acts step the same frames. A live replay is a new sample of what the model decides.
 */
import { readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sceneOf } from '../../domain/world/sim.js';
import { readDesign } from '../../domain/world/designs.js';
import { DESIGN_FILE } from '../../domain/world/catalogs.js';
import { strandOf } from '../../domain/world/sync.js';
import { compareAggregates, framesOf, recordedCommands, recordsOf } from '../../domain/world/society-run.js';
import { runScene } from './scene-runs.mjs';
import { folderSink } from './control.mjs';
import { designGraph, importTextAt } from './ontology.mjs';
import { onePath } from './paths.mjs';
import { DECISIONS, societyDeciders } from './society-agents.mjs';

const readJson = async f => JSON.parse(await readFile(f, 'utf8'));
const readText = f => readFile(f, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });

/** A run folder's recorded state: run.json, its replica's sim frames, its commands and its decisions. */
export async function readSimRun(runDir) {
    const run = await readJson(path.join(runDir, 'run.json')).catch(e => { throw Error(`${runDir}: no run.json (${e.message})`); });
    if (run.reality !== 'simulation' || run.simulator?.driver !== 'sim')
        throw Error(`${runDir}: not a simulated run of a scene (reality ${run.reality}, simulator ${run.simulator?.driver ?? 'none'})`);
    const names = await readdir(path.join(runDir, 'streams')).catch(() => []);
    const sims = names.filter(n => strandOf(n)?.stream === 'sim');
    if (sims.length !== 1)
        throw Error(`${runDir}: ${sims.length} sim streams; a replay reads the one strand that stepped the frames`);
    const replica = strandOf(sims[0]).replica, at = s => path.join(runDir, 'streams', `${s}@${replica}`);
    const fields = (await readJson(path.join(at('sim'), 'stream.json'))).encoding?.fields;
    if (!Array.isArray(fields))
        throw Error(`${runDir}: the sim stream names no fields`);
    const frames = framesOf(fields, await readFile(path.join(at('sim'), 'data.bin')));
    const input = recordsOf(await readText(path.join(at('sim-input'), 'records.jsonl')));
    const decisions = recordsOf(await readText(path.join(at(DECISIONS.id), 'records.jsonl')));
    return { run, replica, fields, frames, input, decisions };
}

/**
 * Replay the run in `runDir`. `resolveOf(address)` gives the file path of an address the run's `of` names (a relative
 * ref is read beside run.json). `models` (cua/models.mjs createModels) is asked only with `live`. → the comparison and
 * the new run's folder.
 */
export async function replaySimRun({ runDir, live = false, models = null, principal, replica, resolveOf = () => null, id, now, model }) {
    runDir = path.resolve(runDir);
    const original = await readSimRun(runDir), of = original.run.of;
    if (typeof of !== 'string')
        throw Error(`${runDir}: the run names no file it is of`);
    const relative = !of.includes('://'), file = relative ? path.resolve(runDir, of) : resolveOf(of);
    if (!file)
        throw Error(`${runDir}: its file ${of} is not on this computer`);
    if (!DESIGN_FILE.test(file))
        throw Error(`${runDir}: a replay steps a design's scene (<name>.3d.tsx); the run is of ${of}`);
    const world = readDesign(await designGraph(file, await readFile(file, 'utf8'), importTextAt(file)), relative ? file : of);
    const scene = sceneOf(world);
    const overrides = Object.fromEntries(Object.entries(original.run.simulator.settings ?? {}).filter(([k]) => k.startsWith('param.')).map(([k, v]) => [k.slice(6), v]));
    const last = original.frames.at(-1);
    if (!last)
        throw Error(`${runDir}: the run recorded no frame`);
    const steps = Math.round(last[original.fields.indexOf('t')] * scene.hz);
    if (!(steps > 0))
        throw Error(`${runDir}: the run recorded no step after its first frame`);
    const societies = (scene.systems ?? []).filter(y => y.kind === 'society');
    const commands = recordedCommands(original.input, original.decisions);
    const calls = original.decisions.filter(r => r.event === 'model-call');
    const byStep = (list, key) => { const m = new Map(); for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return m; };
    // What a recorded replay writes again, at its step: each decision asked (`replayed`) and each record of a talk.
    const recordsAt = byStep(original.decisions.filter(r => Number.isInteger(r.step) && (r.event === 'model-call' || r.event.startsWith('negotiation-'))), r => r.step);
    // A live replay asks the deciders where the run asked them; the turns of a talk follow from what they answer.
    const openersAt = byStep(calls.filter(c => c.negotiation === undefined), c => c.step);
    const fromRecord = commands.filter(c => c.step !== null && (!live || (c.decision === null && c.negotiation === null)));
    const commandsAt = byStep(fromRecord, c => c.step);
    const counts = { replayed: 0, refused: 0, unplaced: commands.filter(c => c.step === null).length };
    const decided = { replayed: 0, asked: 0, negotiations: 0 };
    const system = commands.find(c => c.cmd.verb === 'act')?.cmd.system ?? societies[0]?.id ?? 'society';
    const deciders = live ? societyDeciders({ models, system, plan: new Map([...openersAt].map(([s, cs]) => [s, cs.map(c => c.actor)])), model, principalOf: a => calls.find(c => c.actor === a)?.by ?? `agent:society-${a}` }) : null;
    let decisionStream = null;
    const send = async (r, engine, c) => {
        try {
            await r.command(c.cmd, x => engine.apply(x), { by: c.by });
            counts.replayed++;
        }
        catch {
            counts.refused++; // recorded by run.command as `rejected`, with the engine's reason
        }
    };
    async function between(ctx) {
        const { engine, run: r, step } = ctx;
        const here = commandsAt.get(step) ?? [];
        if (live) {
            const before = deciders.usage().calls + deciders.usage().failed;
            await deciders.between(ctx);
            decided.asked += deciders.usage().calls + deciders.usage().failed - before;
            for (const c of here)
                await send(r, engine, c);
            return;
        }
        // The step's decisions and talk records in the order they were written, then its commands in the order they
        // were given: the engine gets the same acts in the same order, so it steps the same frames.
        const from = `../${original.run.id}/run.json`;
        for (const rec of recordsAt.get(step) ?? []) {
            decisionStream ??= await r.run.open(null, DECISIONS);
            if (rec.event === 'model-call') {
                decisionStream.append({ src: 'operator', kind: 'event', event: 'replayed', id: rec.id, by: rec.by, actor: rec.actor, step, from, call: rec.id, ...(rec.negotiation ? { negotiation: rec.negotiation } : {}) });
                decided.replayed++;
            }
            else {
                // A talk's record as it was, by the principal who made the move, marked as copied from the run.
                const { t, seq, hlc, salt, ...copy } = rec;
                decisionStream.append({ ...copy, from });
                if (rec.event === 'negotiation-open')
                    decided.negotiations++;
            }
        }
        for (const c of here)
            await send(r, engine, c);
    }
    const root = path.dirname(path.dirname(runDir));
    const out = await runScene(folderSink(root), {
        world, ...(relative ? { ofRef: of } : {}), scene, overrides, steps, principal, replica, id, now,
        title: `replay of ${original.run.title ?? original.run.id}${live ? ', its deciders asked again' : ''}`,
        settings: { replay: live ? 'live' : 'recorded' }, from: { run: `../${original.run.id}/run.json`, t: original.run.started }, between,
        after: async () => { await decisionStream?.flush(); await deciders?.flush(); }
    });
    const replayDir = path.join(root, 'runs', out.run.id), replay = await readSimRun(replayDir);
    const systems = societies.map(y => ({ system: y.id, ...compareAggregates(y, original, replay) }));
    return {
        run: replayDir, of, from: runDir, steps, live,
        decisions: decided, commands: counts, ...(live ? { usage: deciders.usage() } : {}),
        reproduced: systems.length > 0 && systems.every(s => s.reproduced),
        systems
    };
}

const SIM_USAGE = 'commandagi sim forecast <name>.3d.tsx [--horizon 3d] [--set <station>.<field>=<value>]   a plant run ahead by the one engine\ncommandagi sim cell <name>.3d.tsx <item>/<op> [--record]   an op\'s cell run a level below: its measured cycle time, failures and energy\ncommandagi sim opcua <name>.3d.tsx [--system id] [--port n] [--speed x]   a design\'s plant run live and served as an OPC UA server, recorded as a run beside it\ncommandagi sim replay <run folder> [--live] [--budget USD] [--model M] [--principal person:<id>|agent:<id>]   a recorded simulated run stepped again with its recorded decisions (--live: its model deciders asked again), as a new run beside it; prints the compare of its aggregates';

/** `commandagi sim …`. */
export async function simCli(argv, { write, hostId = 'this-computer', resolveOf }) {
    if (argv[0] === 'forecast')
        return (await import('./ops-cli.mjs')).forecastCli(argv, { write });
    if (argv[0] === 'cell')
        return (await import('./ops-cli.mjs')).cellCli(argv, { write });
    if (argv[0] === 'opcua')
        return (await import('./plant-opcua.mjs')).opcuaCli(argv, { write });
    const flag = n => { const i = argv.indexOf(`--${n}`); return i > 0 ? argv[i + 1] : undefined; };
    // `--live` is the one flag with no value; every other flag's next word is its value (paths.mjs namedPaths).
    const live = argv.includes('--live'), target = onePath(argv.filter(a => a !== '--live'), 'sim replay', { skip: 1, noun: 'run folder' });
    if (argv[0] !== 'replay' || !target)
        return void process.stdout.write(SIM_USAGE + '\n');
    // The models are made at the first decision, so a run that does not read fails on its own error first.
    let made = null;
    const models = live ? { text: async (...a) => { if (!made) { const { createModels, createModelBudget } = await import('./cua/models.mjs'); made = createModels({ budget: createModelBudget({ limitUsd: Number(flag('budget') ?? 1) }) }); } return made.text(...a); } } : null;
    const user = (() => { try { return os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local'; } catch { return 'local'; } })();
    write(await replaySimRun({ runDir: target, live, models, model: flag('model'), principal: flag('principal') ?? `person:${user}`, replica: hostId, resolveOf }));
}
