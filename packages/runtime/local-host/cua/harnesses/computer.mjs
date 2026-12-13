/**
 * computer: the product's computer-use agent. It composes what the bake-offs measured best (docs/research/
 * computer-use-harnesses.md § the product agent), in this order:
 *
 *   1. A known flow. When the goal matches a skill, a frozen chain plays with no model call (every step checked
 *      against what it learned); a plain skill replays the same way. A surprise hands over, it never retries.
 *   2. Speculative scripts. The speculative planner reads the screen as a text table and plans a batch of actions, each
 *      with what the screen shows after it; the first miss stops the batch.
 *   3. The table, one choice a step. `jev-table-guarded` (with a vision model that reads a frame with no tree as the
 *      table): a classifier picks, code decides, and a planner takes over near the recorded failure regions.
 *
 * A claim is not a result. `done` is true only when the target's own state says so (`verifyTarget`, read after every
 * stage); a stage that claims "done" the target refuses is called a false claim and the next stage works on. With no
 * verifier the result says `done: false, verified: null` and sends no command.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills, chooseSkill, playSkill, run as runSkills } from './skills.mjs';
import { run as runFrozen } from './frozen.mjs';
import { run as runSpeculative } from './speculative.mjs';
import { makeGuarded } from './jev-table-guarded.mjs';

export const meta = {
    name: 'computer',
    about: 'The product agent: a frozen chain or skill for a known flow, speculative scripts with expectations for a new goal, the table with escalation when they stop; every claim checked against the target.',
    models: ['text', 'decide', 'vision'],
};

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const table = makeGuarded({ name: 'computer', vision: true });
const SPECULATIVE_SHARE = 0.5; // of the seconds; the table gets the rest

const isFrozen = skill => skill.steps?.length === 1 && !!skill.steps[0].args?.trajectory || skill.steps?.some(s => s.kind === 'skill');

export async function run({ goal, computer, models, limits = {}, log = () => {}, verifyTarget, chosen: called = null, ...rest }) {
    if (typeof verifyTarget !== 'function') return { done: false, verified: null, steps: 0, final: 'A target-state verifier is required.' };
    const started = Date.now();
    const total = { steps: limits.steps ?? 15, seconds: limits.seconds ?? 240 };
    let steps = 0, final;
    const left = share => ({ ...limits, steps: Math.max(0, Math.floor((total.steps - steps) * share)), seconds: Math.max(0, (total.seconds - (Date.now() - started) / 1000) * share) });
    const verified = async () => { try { return (await verifyTarget()) === true; } catch { return false; } };
    const scriptBudget = () => {
        const budget = left(SPECULATIVE_SHARE);
        const remaining = left(1).steps;
        budget.steps = remaining - Math.min(3, Math.floor(remaining / 4));
        return budget;
    };
    const exhausted = () => left(1).steps < 1 || left(1).seconds <= 0;
    const settle = async (stage, r) => {
        steps += r?.steps ?? 0;
        if (r?.final !== undefined) final = r.final;
        const ok = await verified();
        log({ event: 'stage', stage, claimed: !!r?.done, verified: ok, steps: r?.steps ?? 0 });
        return ok === null ? { done: !!r?.done, verified: null } : { done: ok, verified: ok };
    };
    const attempt = async (stage, budget, execute) => {
        let out;
        try { out = await execute(budget); }
        catch (error) {
            log({ event: 'stage-error', stage, why: error.message });
            // An interrupted stage cannot attest its progress, so it consumes its entire allotment.
            out = { done: false, steps: budget.steps, final: `${stage} stopped: ${error.message}` };
        }
        return settle(stage, out);
    };
    const result = out => ({ done: out.done, verified: out.verified, final, steps });

    // The target may already be in the goal state: nothing is sent then.
    if (await verified() === true) { log({ event: 'stage', stage: 'already', claimed: false, verified: true, steps: 0 }); return result({ done: true, verified: true }); }

    const dir = path.resolve(limits.skillsDir ?? process.env.CUA_SKILLS_DIR ?? path.join(ROOT, 'test-results/computer-eval/skills'));
    // A model agent chooses a skill through list_skills and play_skill; its call is handed on, so it is asked once.
    // `called` is a play_skill call made already (a flow step that names its skill and args): no model is asked then.
    let matched = null;
    try {
        const { repertoire } = await loadSkills(dir, { address: limits.skillsAddress ?? dir });
        if (called) {
            const c = playSkill(repertoire, called);
            if (c.error) log({ event: 'skill-refused', why: c.error });
            matched = c.skill ? c : null;
        }
        else matched = await chooseSkill({ goal, repertoire, models, log });
    } catch (e) { log({ event: 'skills-unavailable', why: e.message }); }
    const chosen = matched ? { name: matched.skill.name, args: matched.args } : null;

    if (!exhausted() && matched && isFrozen(matched.skill) && typeof verifyTarget === 'function') {
        const s = await attempt('frozen', left(1), budget => runFrozen({ goal, computer, chosen, verifyTarget: verified, limits: { ...budget, skillsDir: dir }, log }));
        if (s.done) return result(s);
    }
    if (exhausted()) { const ok = await verified(); return result({ done: ok, verified: ok }); }
    if (matched && !isFrozen(matched.skill)) {
        const s = await attempt('skill', left(1), budget => runSkills({ goal, computer, models, chosen, limits: { ...budget, skillsDir: dir }, log, verifyTarget: verified }));
        if (s.done) return result(s);
    }
    if (exhausted()) return result({ done: false, verified: false });
    const s2 = await attempt('speculative', scriptBudget(), budget => runSpeculative({ goal, computer, models, limits: budget, log, verifyTarget: verified }));
    if (s2.done) return result(s2);
    if (exhausted()) return result({ done: false, verified: false });

    const s3 = await attempt('table', left(1), budget => table({ goal, computer, models, limits: budget, log, verifyTarget: verified, ...rest }));
    return result(s3);
}
