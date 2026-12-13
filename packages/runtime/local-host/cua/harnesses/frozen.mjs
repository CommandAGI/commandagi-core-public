/** Frozen chains and workflows use ordinary skill files. Only this interpreter executes trajectory args. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fill, readSkill, buildRepertoire } from '../../../../domain/world/symbolic/skills.js';
import { ontologyText, readOntology } from '../../ontology.mjs';
import { loadSkills, chooseSkill, playSkill } from './skills.mjs';
import { chooseChild, freezeRuns, playChain, validateChain, validateHierarchy } from '../frozen.mjs';

export const meta = { name: 'frozen', about: 'Target-verified frozen semantic chains; workflow of skills; surprise hands control to the planner without retry.', models: [] };

/** The existing skill vocabulary carries the whole graph in tool args. Primitive tools reject this non-primitive payload. */
async function writeLearnedSkill(file, about, payload, previous) {
    const doc = { about, origin: 'frozen:cua', steps: [{ tool: 'computer_act', args: payload }] };
    const text = await ontologyText(file, doc, previous);
    const skill = readSkill(structuredClone(await readOntology(file, text)), { address: path.dirname(file) });
    if (buildRepertoire([{ skill }]).rejected.length) throw Error('frozen skill not admitted');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    return skill;
}

export async function writeFrozenSkill(file, chain, previous = '') {
    validateChain(chain);
    return writeLearnedSkill(file, 'Target-verified frozen computer trajectory', { trajectory: chain }, previous);
}

/** A learned workflow: its choosers and timing distribution are tool args, as a chain's graph is. */
export async function writeHierarchySkill(file, hierarchy, previous = '') {
    validateHierarchy(hierarchy);
    return writeLearnedSkill(file, 'Learned frozen workflow', { hierarchy }, previous);
}

/** Invocations update the same skill file. Re-freezing writes a newly trained graph and resets its drift history. */
export async function persistDrift(skill, result, { minimum = 10, rate = 0.2, file = path.join(skill.address, 'skill.tsx') } = {}) {
    const before = await readFile(file, 'utf8');
    // The ontology caches declarations: editing one in place would also change the writer's comparison baseline.
    const doc = structuredClone(await readOntology(file, before));
    const chain = doc.steps[0].args.trajectory;
    if (JSON.stringify(chain) !== JSON.stringify(skill.steps[0].args.trajectory)) throw Error('chain changed during replay; drift not overwritten');
    const drift = chain.drift ?? { runs: 0, surprises: 0 };
    drift.runs++; drift.surprises += result.done ? 0 : 1;
    drift.rate = drift.surprises / drift.runs;
    drift.disabled = drift.disabled === true || (drift.runs >= minimum && drift.rate > rate);
    chain.drift = drift;
    const text = await ontologyText(file, doc, before);
    if (await readFile(file, 'utf8') !== before) throw Error('skill changed while updating drift');
    await writeFile(file, text);
    skill.steps[0].args.trajectory.drift = { ...drift };
    return drift;
}

/**
 * Re-freeze a chain from new evidence. A skill is retrained when at least `minimum` runs it has not trained on yet are
 * independently target-verified. A frozen replay is never evidence: it walks the path the graph already holds, so it
 * would teach the chain nothing and could keep a wrong step forever.
 */
export async function refreezeSkill({ file, runs, minimum = 5, disagreement = 0.3, log = () => {} }) {
    const before = await readFile(file, 'utf8');
    const doc = structuredClone(await readOntology(file, before));
    const chain = doc.steps?.[0]?.args?.trajectory;
    if (!chain || !Array.isArray(chain.training)) throw Error('not a frozen chain: nothing to re-freeze');
    const known = new Set(chain.training);
    const fresh = (runs ?? []).filter(run => run.ok === true && run.harness !== 'frozen' && typeof run.run === 'string' && !known.has(run.run));
    if (fresh.length < minimum) return { refrozen: false, fresh: fresh.length, minimum, file: path.resolve(file) };
    const next = freezeRuns({ name: chain.name, runs: fresh, disagreement, threshold: chain.threshold });
    validateChain(next);
    log({ event: 'frozen-refreeze', file, fresh: fresh.length, states: next.nodes.length });
    await writeFrozenSkill(file, next, before);
    return { refrozen: true, fresh: fresh.length, samples: next.samples, states: next.nodes.length, file: path.resolve(file) };
}

/** The frozen chain a child skill holds, or null when the child is a workflow of its own. */
const chainOf = skill => (skill?.steps?.length === 1 ? skill.steps[0]?.args?.trajectory ?? null : null);

/** A child chain's learned duration, or null: the moments of log ms over the runs it trained on. */
function timingOf(skill) {
    const timing = chainOf(skill)?.timing;
    return timing && Number.isFinite(timing.mu) && Number.isFinite(timing.sigma) && timing.sigma > 0 ? timing : null;
}

const poll = ms => new Promise(resolve => setTimeout(resolve, ms));
const WORKFLOW_TARGET_POLLS = 40;

/**
 * Read the target until the last child's learned deadline: a workflow's own new state (the file written, the row
 * saved) can appear after the child chain's last action, so one read would refuse a correct workflow. The wait sends
 * nothing and repeats no action; a target that never appears still hands off, once, after the deadline.
 */
async function targetUntil(verify, skill, bindings, timing, threshold, until) {
    const deadline = timing ? Math.min(Date.now() + Math.min(10_000, Math.exp(timing.mu + threshold * timing.sigma)), until) : Date.now();
    for (let reads = 0; ; reads++) {
        const reached = await verify(skill, bindings).then(value => value === true, () => false);
        if (reached || Date.now() >= deadline || reads >= WORKFLOW_TARGET_POLLS) return reached;
        await poll(40);
    }
}

/** Level 1 chains → level 2 workflows → level 3 planner. Every completed level reads the target, not its own claim. */
export async function playHierarchy({ skill, repertoire, computer, slots = {}, verifyTarget, planner, log = () => {}, limits = {}, recordDrift = false }) {
    let total = 0;
    const path = [];
    const until = Date.now() + (limits.seconds ?? 60) * 1000;
    // A chain's private parameters are the caller's to bind at the driver's edge: this level only passes them down.
    const remaining = () => ({ steps: Math.max(0, (limits.steps ?? 64) - total), seconds: Math.max(0, (until - Date.now()) / 1000), ...(limits.private ? { private: limits.private } : {}) });
    const fail = (level, why, child) => ({ done: false, steps: total, path, handoff: { level, why, child } });
    if (typeof verifyTarget !== 'function') return fail(3, 'target-state verifier required');
    async function execute(current, bindings, depth, stack) {
        if (depth > 2 || stack.has(current.address)) return fail(3, 'workflow cycle or hierarchy too deep');
        const trajectory = current.steps.length === 1 && current.steps[0].args?.trajectory;
        if (trajectory) {
            const result = await playChain({ chain: trajectory, slots: bindings, computer, verifyTarget: () => verifyTarget(current, bindings), log, limits: remaining() });
            total += result.steps;
            if (typeof recordDrift === 'function') await recordDrift(current, result);
            else if (recordDrift) await persistDrift(current, result);
            return { ...result, steps: total, path };
        }
        const nextStack = new Set([...stack, current.address]);
        let last = null;
        for (const step of current.steps) {
            if (Date.now() >= until || total >= (limits.steps ?? 64)) return fail(3, 'workflow budget exhausted');
            if (step.kind !== 'skill') return fail(3, 'workflow children must be skills');
            const child = repertoire.skills.find(s => s.address === step.skill);
            if (!child) return fail(3, 'workflow child is unavailable');
            // The state that selected this child and the time it took: an authored run is a learned workflow's evidence.
            const seen = await computer.observe(), started = Date.now();
            const result = await execute(child, fill(step.args ?? {}, bindings), depth + 1, nextStack);
            path.push({ address: child.address, ms: Math.max(1, Date.now() - started), state: { window: seen.window, url: seen.url ?? '' } });
            if (!result.done) return fail(3, 'workflow child surprised', result.handoff);
            last = child;
        }
        // The last child's own duration is the workflow's timing: the target it produced may publish after its beat.
        const target = await targetUntil(verifyTarget, current, bindings, timingOf(last), chainOf(last)?.threshold ?? 3, until);
        return target ? { done: true, steps: total, path } : fail(3, 'workflow target refused or unknown');
    }
    let result;
    try { result = await execute(skill, slots, 0, new Set()); }
    catch (error) { result = fail(3, error.message); }
    if (!result.done && planner) {
        log({ event: 'frozen-handoff', ...result.handoff });
        const planned = await planner({ handoff: result.handoff, computer, limits: remaining() });
        const verified = await verifyTarget(skill, slots);
        return { ...planned, done: planned?.done === true && verified === true, steps: total + (planned?.steps ?? 0), path };
    }
    return result;
}

/**
 * Walk a learned workflow. Each level asks its chooser which child the observed state selects; the child's own target
 * and the workflow's target are verified independently, and the workflow's learned timing distribution bounds the walk.
 * A tie, an unlearned state or a surprise reaches the planner once, with no replay.
 */
export async function playLearned({ skill, hierarchy, repertoire, computer, slots = {}, verifyTarget, planner, log = () => {}, limits = {}, recordDrift = false }) {
    let total = 0;
    const path = [];
    const until = Date.now() + Math.min(limits.seconds ?? 60, 300) * 1000;
    const fail = (why, seen) => ({ done: false, steps: total, path, handoff: { level: 3, why, seen } });
    if (typeof verifyTarget !== 'function') return fail('target-state verifier required');
    try { validateHierarchy(hierarchy); } catch (error) { return fail(error.message); }
    // The workflow's own distribution: a walk past the deadline of its recorded durations hands off, not at the budget.
    const deadline = Math.min(until, Date.now() + Math.exp(hierarchy.timing.mu + hierarchy.threshold * hierarchy.timing.sigma));
    async function walk() {
        for (const [depth, counts] of hierarchy.levels.entries()) {
            if (Date.now() >= deadline) return fail('workflow exceeded its learned deadline');
            if (total >= Math.min(limits.steps ?? 64, 64)) return fail('trajectory budget exhausted');
            const seen = await computer.observe();
            const address = chooseChild(counts, seen);
            if (!address) return fail('no unique child for this state', seen);
            const child = repertoire.skills.find(s => s.address === address);
            if (!child) return fail('workflow child is unavailable', address);
            const chain = child.steps.length === 1 ? child.steps[0].args?.trajectory : null;
            if (!chain) return fail('a learned workflow runs frozen chains', address);
            const started = Date.now();
            const out = await playChain({ chain, slots, computer, verifyTarget: () => verifyTarget(child, slots), log, limits: { steps: Math.min(limits.steps ?? 64, 64) - total, seconds: Math.max(0, (until - Date.now()) / 1000) } });
            total += out.steps;
            // A child chain's drift follows its replay here too, so a surprise inside a learned workflow can retire it.
            if (typeof recordDrift === 'function') await recordDrift(child, out);
            else if (recordDrift) await persistDrift(child, out);
            // The path a run walked, with its own duration: this row is what a later freeze learns the level from.
            // `learned` marks a replay of the learned graph itself: it is never training evidence.
            path.push({ address, ms: Math.max(1, Date.now() - started), state: { window: seen.window, url: seen.url ?? '' }, learned: true });
            log({ event: 'frozen-choice', depth, address, ms: path.at(-1).ms });
            if (!out.done) return { ...out, steps: total, path };
        }
        return await verifyTarget(skill, slots) === true ? { done: true, steps: total, path } : fail('workflow target refused or unknown');
    }
    let result;
    try { result = await walk(); }
    catch (error) { result = fail(error.message); }
    if (!result.done && planner) {
        log({ event: 'frozen-handoff', ...result.handoff });
        const planned = await planner({ handoff: result.handoff, computer, limits: { steps: Math.max(0, (limits.steps ?? 64) - total), seconds: Math.max(0, (until - Date.now()) / 1000) } });
        const verified = await verifyTarget(skill, slots);
        return { ...planned, done: planned?.done === true && verified === true, steps: total + (planned?.steps ?? 0) };
    }
    return result;
}

/**
 * Play a frozen chain or workflow that a model agent chose: `chosen` is its play_skill call ({ name, args }); without
 * one, the model chooses here through list_skills and play_skill. No code matches the goal's words to a skill.
 */
export async function run({ goal, computer, models = {}, verifyTarget, limits = {}, log = () => {}, planner, chosen }) {
    if (!limits.skillsDir) return { done: false, steps: 0, final: 'frozen harness requires limits.skillsDir' };
    const { repertoire } = await loadSkills(limits.skillsDir, { address: limits.skillsAddress ?? limits.skillsDir });
    const choice = chosen ? playSkill(repertoire, chosen) : await chooseSkill({ goal, repertoire, models, log });
    if (!choice?.skill) return { done: false, steps: 0, final: choice?.error ?? 'no frozen skill was chosen' };
    const { skill, args } = choice;
    const hierarchy = skill.steps.length === 1 ? skill.steps[0].args?.hierarchy : null;
    const recordDrift = (child, result) => persistDrift(child, result, { file: path.join(limits.skillsDir, child.name, 'skill.tsx') });
    if (hierarchy) return playLearned({ skill, hierarchy, repertoire, computer, slots: args, verifyTarget, limits, log, planner, recordDrift });
    return playHierarchy({ skill, slots: args, repertoire, computer, verifyTarget, limits, log, planner, recordDrift });
}
