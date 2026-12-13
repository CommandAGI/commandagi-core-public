/**
 * Learning a computer task from the person's own runs, at the workbench's device card (docs/computer-use.md § learning
 * a task from your own runs). A run is what the person did on the live view, each action kept with the accessibility
 * tree before and after it, and the person's own verdict; ./cua/frozen.mjs freezes five of them into one chain. The
 * chain is an ordinary skill.tsx in the folder's `skills/` (code is its source of truth, read back through the skill
 * reader), and a replay drives the same session the person watched, so every step is recorded as theirs.
 *
 * Nothing here invents a verdict. Five runs carry the person's own answer that the task worked; a replay stops at the
 * end of the chain and says so, and the person answers for it. A run recorded here is not evidence for re-freezing a
 * chain trained by the eval: only the eval's target-verified planner runs are (`refreezeSkill`).
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { itemsOf } from './cua/computer.mjs';
import { FREEZABLE, freezeRuns, playChain, recordComputer } from './cua/frozen.mjs';
import { writeFrozenSkill } from './cua/harnesses/frozen.mjs';
import { loadSkills } from './cua/harnesses/skills.mjs';

const refuse = (message, status = 409) => Object.assign(Error(message), { status });
const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** What the person did that a run records: the verbs a step can be frozen from. */
export const isRecordable = verb => FREEZABLE.includes(verb);

/**
 * The session as the one computer a run records and a replay drives: the focused window's tree and what holds the
 * keyboard focus, then one action exactly as the person sent it. A tree the driver cut short is marked truncated, and
 * the freezer refuses it: an action placed from part of a screen is not evidence.
 */
export function computerOver(send) {
    const observe = async () => {
        let answer;
        try {
            answer = await send({ verb: 'elements' });
        }
        catch (error) {
            throw refuse(`the computer did not answer with its accessibility tree (${error.message}); a step with no tree cannot be frozen`, 502);
        }
        const elements = Array.isArray(answer?.elements) ? answer.elements : [];
        return {
            window: elements.find(e => /frame|window|dialog/.test(e.role))?.name ?? null,
            url: '',
            items: itemsOf(elements),
            ...(answer?.truncated === true ? { truncated: true } : {}),
        };
    };
    return { observe, act: action => send(action) };
}

/** The runs a person demonstrated on one session, and the recording in progress. */
export function createTrajectory({ send }) {
    const computer = computerOver(send);
    const runs = [];
    let recording = null;
    // One recorded action at a time: the keys of a typed word arrive faster than a step's two reads, and a step whose
    // before is the read of another step's action is not the screen the person saw.
    let queue = Promise.resolve();
    const state = () => ({
        recording: recording ? { goal: recording.goal, args: recording.args, steps: recording.steps.length } : null,
        runs: runs.map(run => ({ run: run.run, goal: run.goal, args: run.args, steps: run.steps.length })),
    });
    return {
        state,
        get recording() { return !!recording; },
        /**
         * Begin a run: what the person does from now until `finish` is kept with the screen before and after each step.
         * `goal` is the person's label for the run and is never read; `args` are the structured values this run uses
         * ({ word: 'cat' }), which the frozen chain takes as its args.
         */
        start({ goal, args = {} }) {
            if (recording) throw refuse('a run is already being recorded: finish it first');
            const said = typeof goal === 'string' ? goal.trim() : '';
            if (!said) throw refuse('a run is recorded for a goal: say what the task is', 400);
            if (!args || typeof args !== 'object' || Array.isArray(args) || Object.entries(args).some(([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string' || !v))
                throw refuse('a run\'s args map a name (letters, digits, _) to its text', 400);
            const steps = [];
            recording = { goal: said, args: { ...args }, steps, recorder: recordComputer(computer, steps) };
            return state();
        },
        /** One action the person sends: while a run is recorded it is kept as one step of it, in the order they did it. */
        act(record) {
            const open = recording;
            if (!open || !isRecordable(record?.verb)) return send(record);
            const action = { ...record };
            // The record's envelope is the page's; a frozen step is the action alone.
            delete action.kind;
            const step = queue.then(() => recording === open ? open.recorder.act(action) : send(record));
            queue = step.catch(() => { });
            return step;
        },
        /** The person's answer on the run they just did. Only a run they say worked is evidence. */
        async finish({ ok }) {
            if (!recording) throw refuse('no run is being recorded');
            // Whatever they did last is recorded before the run closes: an answer pressed a moment later must not cut
            // its own last step out of the run.
            await queue;
            const { goal, args, steps } = recording;
            recording = null;
            if (ok !== true) return { ...state(), kept: false, why: 'a run you did not confirm as working is not kept' };
            if (!steps.length) return { ...state(), kept: false, why: 'the run recorded no action on the screen' };
            const run = `page-${runs.length + 1}`;
            runs.push({ run, goal, args, ok: true, harness: 'page', steps });
            return { ...state(), kept: true, run: { run, goal, args, steps: steps.length } };
        },
        runs: () => runs,
    };
}

/**
 * Five runs → one chain, written as its skill file under `dir`. `name` is the chain's name; a run's `args` are the
 * structured values it was given, the same names in each run. Nothing reads a run's goal.
 */
export async function freezeTrajectory({ runs, name, dir }) {
    if (!SKILL_NAME.test(String(name ?? ''))) throw refuse('a skill is named in a folder by a name of a-z, 0-9, ., _ and -', 400);
    const chain = freezeRuns({ name, runs });
    const file = path.join(dir, name, 'skill.tsx');
    await writeFrozenSkill(file, chain);
    return { file, name, args: chain.args, samples: chain.samples, nodes: chain.nodes.length };
}

/** The chains in a folder's `skills/`, as the card lists them. A file that does not read is named, never silently skipped. */
export async function chainsIn(dir, address = dir) {
    const { repertoire } = await loadSkills(dir, { address });
    return {
        chains: repertoire.skills.filter(skill => skill.steps?.[0]?.args?.trajectory).map(skill => {
            const chain = skill.steps[0].args.trajectory;
            return { name: skill.name, args: chain.args ?? [], samples: chain.samples, nodes: chain.nodes.length, drift: chain.drift ?? null };
        }),
        rejected: repertoire.rejected,
    };
}

/**
 * Replay a chain on the computer the person watches. The player sends nothing it did not learn, stops on a surprise,
 * and answers `reachedTerminal` when the chain ends: the person's own answer is the verdict there.
 */
export async function playTrajectory({ chain, args = {}, computer, limits = {} }) {
    const missing = (chain.args ?? []).filter(k => typeof args?.[k] !== 'string' || !args[k]);
    if (missing.length) throw refuse(`the chain takes ${missing.join(', ')} as text`, 400);
    return playChain({ chain, slots: Object.fromEntries((chain.args ?? []).map(k => [k, args[k]])), computer, limits: { ...limits, verify: false } });
}

/** A skill file's own chain: what the card replays, read through the skill reader like any other skill. */
export async function chainIn(dir, name, address = dir) {
    if (!SKILL_NAME.test(String(name ?? ''))) throw refuse('a skill is named in a folder by a name of a-z, 0-9, ., _ and -', 400);
    const file = path.join(dir, name, 'skill.tsx');
    if (await readFile(file, 'utf8').catch(() => null) === null) throw refuse(`no skill ${name} in this folder's skills/`, 404);
    const { repertoire } = await loadSkills(dir, { address });
    const chain = repertoire.skills.find(s => s.name === name)?.steps?.[0]?.args?.trajectory;
    if (!chain) throw refuse(`${name} is not a frozen trajectory: ${repertoire.rejected.find(r => r.name === name)?.reason ?? 'its skill carries none'}`, 400);
    return { file, chain };
}
