/**
 * The gripper benchmark's score of one attempt (packages/domain/world/gripper-benchmark.js), from its files and runs
 * on this computer (docs/engineering.md § the gripper benchmark).
 *
 *   commandagi bench gripper <folder> [--done <ISO time>]   a folder; --done is when the agent declared the design
 *                                                           done; without it identification counts any sweep
 *   commandagi bench gripper --thread <run folder>          a thread: the folder its run is in, and its done event
 *   commandagi bench gripper run --agent A [--runs N] …     the live harness: a fresh folder and a thread on the
 *                                                           running host per attempt, the brief its one turn, each
 *                                                           scored by its done event when the turn ends
 */
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readDesign } from './validate.mjs';
import { partDocText } from './studies.mjs';
import { runRecordReader } from './agent-writes.mjs';
import { foldTurns } from '../../domain/world/agent-clis.js';
import { scoreGripper, GRIPPER_BRIEF } from '../../domain/world/gripper-benchmark.js';

/** Every sweep of each study, oldest first, as the benchmark reads them. `files`: validate.mjs's folder doors. */
export async function benchDesign({ files, tables, threeD, doneAt }) {
    const design = await readDesign({ files, tables, threeD });
    const runs = await files.runs();
    const read = async name => { const t = await files.read(name); if (t === null) throw Error(`${name} does not exist`); return t; };
    const studies = [];
    for (const s of design.studies) {
        const name = s.path;
        const sweeps = [];
        for (const r of runs.filter(({ run }) => typeof run?.of === 'string' && run.of.split('/').pop() === name && run.simulator?.driver === 'fea' && run.simulator.settings?.levels !== undefined)) {
            const checks = await files.checks(r.id);
            if (checks)
                sweeps.push({ started: r.run.started, ...checks });
        }
        studies.push({ ...s, sweeps: sweeps.sort((a, b) => String(a.started).localeCompare(String(b.started))) });
    }
    const parts = [];
    for (const p of design.parts) {
        const graph = await partDocText(p.path, read).then(t => JSON.parse(t), () => null);
        parts.push({ ...p, hasSheet: Object.values(graph?.nodes ?? {}).some(n => n.type === 'sheet') });
    }
    return { studies, parts, files: await files.list(), ...(doneAt ? { doneAt } : {}) };
}

export async function benchGripper({ files, tables, threeD, doneAt, brief = GRIPPER_BRIEF }) {
    return scoreGripper(await benchDesign({ files, tables, threeD, doneAt }), brief);
}

/**
 * A thread's run and its turns, from its run folder: every agent stream's records folded (agent-clis.js `foldTurns`),
 * oldest first. Read by the one reader of run records (./agent-writes.mjs), so a stream that an agent's own process
 * wrote is refused, not taken as the host's record of when the agent said it was done.
 */
export async function threadTurns(runDir, readRunRecord = runRecordReader()) {
    const run = JSON.parse(await readRunRecord(path.join(runDir, 'run.json')) ?? 'null');
    if (run?.kind !== 'thread')
        throw Error(`${runDir} is not a thread's run (its run.json has no kind thread)`);
    const turns = [];
    for (const name of (await readdir(path.join(runDir, 'streams')).catch(() => [])).filter(n => n.startsWith('agent-'))) {
        const text = await readRunRecord(path.join(runDir, 'streams', name, 'records.jsonl'));
        if (text)
            turns.push(...foldTurns(text.split('\n').filter(Boolean).map(l => JSON.parse(l))));
    }
    return { run, turns: turns.sort((a, b) => String(a.at).localeCompare(String(b.at))) };
}

/**
 * When the agent declared the design done (pure): the end of the first turn that ended `done`. A thread with no done
 * turn is still scored, against the end of its last turn, and its state says why (failed, stopped, unknown, none).
 */
export function threadDone(turns) {
    const done = turns.find(t => t.state === 'done');
    if (done)
        return { state: 'done', doneAt: done.ended };
    const last = turns.at(-1);
    return { state: last?.state ?? 'none', doneAt: last?.ended ?? null };
}

const DESIGN_FILE = /\.(3d|study)\.(tsx|jsx|py|rs)$/i;

/**
 * The folders of an attempt that hold a design: the thread's folder and those below it (not `runs/`, not a dot
 * folder) with a part or a study in them. An agent may put its design in a folder of its own; the scorer reads one
 * folder at a time, as the validation planner does.
 */
export async function designFolders(folder, depth = 3) {
    const out = [];
    const walk = async (dir, left) => {
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        if (entries.some(e => e.isFile() && DESIGN_FILE.test(e.name)))
            out.push(dir);
        if (left > 0)
            for (const e of entries.filter(e => e.isDirectory() && e.name !== 'runs' && e.name !== 'node_modules' && !e.name.startsWith('.')))
                await walk(path.join(dir, e.name), left - 1);
    };
    await walk(folder, depth);
    return out.length ? out : [folder];
}

/**
 * One thread's attempt scored: the folder its run is in (`<folder>/runs/<id>/`) and its done event. The attempt's
 * score is its best design folder's (`designFolders`); `design` names that folder. `filesOf(folder)` and
 * `tablesOf(folder)` are a folder's doors and materials tables (./study-cli.mjs).
 */
export async function benchThread({ runDir, filesOf, tablesOf, threeD, readRunRecord, brief = GRIPPER_BRIEF }) {
    const { run, turns } = await threadTurns(runDir, readRunRecord);
    const { state, doneAt } = threadDone(turns);
    const folder = path.dirname(path.dirname(path.resolve(runDir)));
    let scored = null;
    for (const dir of await designFolders(folder)) {
        const s = await benchGripper({ files: filesOf(dir), tables: tablesOf(dir), threeD, doneAt, brief });
        if (!scored || s.score > scored.score)
            scored = { design: path.relative(folder, dir) || '.', ...s };
    }
    const sum = key => turns.reduce((a, t) => a + (t.usage?.[key] ?? 0), 0);
    const ended = turns.at(-1)?.ended ?? null;
    return {
        thread: {
            run: run.id, folder, route: run.agent?.route ?? null, agents: [...new Set(turns.map(t => t.agent))], started: run.started, state, doneAt,
            minutes: ended ? Number(((Date.parse(ended) - Date.parse(run.started)) / 60000).toFixed(1)) : null,
            turns: turns.length, tools: turns.reduce((a, t) => a + t.tools, 0), usage: { input: sum('input'), output: sum('output'), costUsd: Number(sum('costUsd').toFixed(4)) },
        },
        ...scored,
    };
}

/** Wait until every turn of a thread has its outcome record, or the deadline passes. → its turns as they are then. */
export async function outcomeOf(runDir, { deadline, pollMs = 10000, readRunRecord } = {}) {
    for (;;) {
        const { turns } = await threadTurns(runDir, readRunRecord);
        if ((turns.length && turns.every(t => t.ended)) || Date.now() >= deadline)
            return turns;
        await new Promise(r => setTimeout(r, pollMs));
    }
}

/**
 * The live harness:`runs` attempts by one agent route, `parallel` at a time. Each attempt is a fresh folder
 * `<out>/<agent>-<n>/`, a thread there on the running host, and the brief, verbatim, as its one turn. When the turn
 * ends (done, failed, stopped or unknown), the thread is scored by its done event (`benchThread`) and `onResult` gets
 * it. A turn past `timeoutMs` is stopped (the host records the stop) and scored as it stands.
 * host: { start({ folder, agent }) → { runDir }, turn({ runDir, text }) → end, stop({ runDir }) }.
 */
export async function benchAttempts({ host, agent, runs, out, first = 1, parallel = 1, timeoutMs = 90 * 60000, pollMs = 10000, readRunRecord, brief = GRIPPER_BRIEF, score, onResult = () => { } }) {
    const results = [];
    let next = first;
    const one = async n => {
        const folder = path.join(out, `${agent}-${n}`);
        await mkdir(folder, { recursive: true });
        if ((await readdir(folder)).length)
            throw Error(`${folder} is not empty: an attempt starts in a fresh folder`);
        const { runDir } = await host.start({ folder, agent });
        const deadline = Date.now() + timeoutMs;
        const timer = setTimeout(() => host.stop({ runDir }).catch(() => { }), timeoutMs);
        let end;
        try {
            try { end = await host.turn({ runDir, text: brief.text }); }
            catch (e) { end = { state: 'failed', message: e.message }; }
            // The turn's answer is a long-lived stream that a quiet tool call can outlast (a client gives up on a body
            // with no bytes for minutes): the thread's own outcome record is when the turn ended, so wait for it.
            await outcomeOf(runDir, { deadline, pollMs, readRunRecord });
        }
        finally { clearTimeout(timer); }
        if (Date.now() >= deadline)
            await outcomeOf(runDir, { deadline: Date.now() + 60000, pollMs, readRunRecord });
        const result = { attempt: n, agent, end: { state: end?.state ?? null, ...(end?.message ? { message: end.message } : {}) }, ...(await score(runDir)) };
        results.push(result);
        await onResult(result);
    };
    const lane = async () => { while (next < first + runs) await one(next++); };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, runs)) }, lane));
    return results.sort((a, b) => a.attempt - b.attempt);
}
