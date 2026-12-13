/**
 * The System One act harness (docs/system-one.md § act) under the bake-off contract: the harness's own turn
 * (packages/domain/world/system-one.js `turn`) with this computer as its computer. Each step is one frame in and one
 * action out from a small GUI action model (default bytedance/ui-tars-1.5-7b on OpenRouter), called through the System
 * One executor; each call's time and price are noted into the run's usage.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { turn, modelById } from '../../../../domain/world/system-one.js';
import { accountsFrom } from '../../../../domain/world/services.js';
import { systemOne } from '../../../adapters/system-one.js';
import { repoRoot } from '../../paths.mjs';
import { createStalls, isAttempt, targetHolds, targetRefused } from '../reliability.mjs';

const serviceAccountsMod = await import(
    pathToFileURL(path.join(repoRoot, 'scripts', 'release', 'service-accounts.mjs')).href
).catch(() => null);
const localAccounts = (opts = {}) => serviceAccountsMod
    ? serviceAccountsMod.localAccounts(opts)
    : accountsFrom(opts.env ?? process.env);

export const meta = {
    name: 'system-one',
    about: 'System One act: a small GUI action model, one frame in and one action out, through the harness\'s own turn',
    models: ['bytedance/ui-tars-1.5-7b']
};

export async function run({ goal, computer, models, limits = {}, log = () => { }, model = 'bytedance/ui-tars-1.5-7b', verifyTarget }) {
    const m = modelById(model);
    if (!m?.tasks.includes('act'))
        return { done: false, final: `${model} is not a GUI action model of the System One table`, steps: 0 };
    const accounts = localAccounts().services;
    const gen = turn({ harness: m.harness, text: goal, seen: { world: 'eval', units: [{ uid: 'desk', channels: [{ id: 'computer', format: 'computer-use' }] }] } });
    const until = Date.now() + (limits.seconds ?? 300) * 1000;
    const stalls = createStalls();
    let steps = 0, answer;
    for (;;) {
        if (Date.now() > until)
            return { done: false, final: 'out of time', steps };
        const step = gen.next(answer);
        answer = undefined;
        if (step.done) {
            // The model's answer ends its own turn; the target's report is what says the task reached its goal.
            if (!step.value.failed && (await targetHolds(verifyTarget)) === false)
                return { done: false, final: targetRefused, steps };
            return { done: !step.value.failed, final: (step.value.failed ? `failed: ${step.value.failed}` : step.value.reply ?? '').slice(0, 300), steps };
        }
        const y = step.value;
        if (y.note)
            continue;
        if (y.do === 'model') {
            try {
                const out = await systemOne({ task: y.task, model: y.model, input: y.input }, { accounts: (service) => accounts[service] ?? [] });
                models.note({ kind: 'vision', provider: out.route, model: y.model, ms: out.ms, usd: out.usage.costUsd ?? 0, input: out.usage.input ?? 0, output: out.usage.output ?? 0 });
                log({ kind: 'model', ms: out.ms, said: String(out.result.said ?? out.result.refused ?? '').slice(0, 300) });
                answer = { ok: true, result: out.result, usage: out.usage };
            }
            catch (e) {
                answer = { ok: false, error: e.message };
            }
            continue;
        }
        if (y.name === 'computer_screenshot') {
            const shot = await computer.screenshot();
            answer = { ok: true, value: { frame: computer.session.frame }, image: shot.png };
        }
        else if (y.name === 'computer_act') {
            // An action the driver says changed nothing is not sent again: the turn is told to choose another route.
            if (isAttempt(y.args.action.verb) && stalls.blocked(y.args.action))
                answer = { ok: false, error: 'that exact action already changed nothing on the screen; choose another route (another place, a key, or the control\'s own action)' };
            else {
                steps++;
                const r = await computer.act(y.args.action);
                stalls.note(y.args.action, r);
                answer = r.status === 'error' ? { ok: false, error: r.error } : { ok: true, value: r };
            }
        }
        else
            answer = { ok: true, value: { session: 'eval' } }; // open_channel, arm, close_channel: the eval holds the session
    }
}
