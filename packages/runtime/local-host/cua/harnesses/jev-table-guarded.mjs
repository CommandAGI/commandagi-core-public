/** Jev-table with a planner hand-off when its candidate nears a recorded failure cluster. */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRun } from './jev-table.mjs';
import { embedSituation, fitFailureMap, scoreFailureProximity } from '../escalation.mjs';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const dataDir = process.env.COMMANDAGI_CUA_DATASET ?? path.join(root, 'test-results/computer-eval');
const threshold = Number(process.env.COMMANDAGI_CUA_RISK_THRESHOLD ?? 0.65);
const json = text => { try { return JSON.parse(text); } catch { return null; } };

const classByTask = {
    form: 'multi-field-entry', type: 'single-field-entry', replace: 'single-field-entry', terminal: 'command-entry',
    copy_paste: 'cross-window-transfer', save: 'targeted-control', cancel: 'targeted-control', file_save: 'dialog-control', dialog: 'dialog-control',
    late_modal: 'distracting-modal', distractor: 'distracting-modal', pick: 'menu-choice', settings: 'settings-navigation',
    scroll: 'scrolling', scroll_find: 'scrolling', drag: 'pointer-gesture', hold: 'pointer-gesture', drop: 'pointer-gesture', shift_click: 'pointer-gesture',
    files: 'file-navigation', blender: 'file-navigation',
};
const classFromGoal = goal => {
    const text = String(goal).toLowerCase();
    for (const [task, taskClass] of Object.entries(classByTask))
        if (text.includes(task.replace('_', ' ')) || text === task) return taskClass;
    if (/field|form/.test(text)) return 'multi-field-entry';
    if (/window|copy|paste/.test(text)) return 'cross-window-transfer';
    if (/scroll|list|item appears/.test(text)) return 'scrolling';
    if (/popup|pop-up|distract|dialog|dismiss/.test(text)) return 'distracting-modal';
    return 'other';
};

async function failureMap(heldOutClass) {
    let names = [];
    try { names = await readdir(dataDir); } catch { return null; }
    const records = [];
    for (const name of names.filter(n => n.endsWith('.jsonl'))) {
        for (const line of (await readFile(path.join(dataDir, name), 'utf8')).split('\n')) {
            const row = json(line);
            if (row?.label && Array.isArray(row.embedding) && classByTask[row.task] !== heldOutClass) records.push({ ...row, taskClass: classByTask[row.task] ?? 'other' });
        }
    }
    try { return fitFailureMap(records); } catch { return null; }
}

function candidateText(ans) {
    const unwrap = value => value?.choice ?? value;
    return `${unwrap(ans?.kind) ?? 'none'}${unwrap(ans?.item) ? ` item ${unwrap(ans.item)}` : ''}${unwrap(ans?.key) ? ` key ${unwrap(ans.key)}` : ''}`;
}

function decodePlan(raw, questions, fallback) {
    const start = raw.indexOf('{');
    const plan = start >= 0 ? json(raw.slice(start, raw.lastIndexOf('}') + 1)) : null;
    if (!plan || typeof plan.kind !== 'string' || !Object.hasOwn(questions.kind.criteria, plan.kind)) return fallback;
    const out = { kind: { choice: plan.kind } };
    for (const key of ['item', 'key', 'site', 'target']) {
        const choice = plan[key] == null ? null : String(plan[key]);
        if (choice && questions[key]?.criteria?.[choice]) out[key] = { choice };
    }
    return out;
}

export const meta = { name: 'jev-table-guarded', about: 'Jev-table escalates to a planner near recorded failure clusters and checks the next driver response.', models: ['decide', 'text'] };
/** The guarded loop over the table (`vision`: a vision model reads a frame with no tree as the table). */
export function makeGuarded({ name, vision = false }) {
    const baseRun = makeRun({ name, vision });
    return async function run(args) {
    const heldOutClass = args.taskClass ?? classFromGoal(args.goal);
    const map = await failureMap(heldOutClass);
    let lastExpectation = null;
    const wrappedComputer = {
        ...args.computer,
        async act(...input) {
            const result = await args.computer.act(...input);
            if (lastExpectation) {
                const held = result?.status !== 'error' && result?.changed !== false;
                args.log({ type: 'guarded-expectation', ...lastExpectation, held, actual: { status: result?.status ?? null, changed: result?.changed ?? null } });
                lastExpectation = null;
            }
            return result;
        },
    };
    const wrappedModels = {
        ...args.models,
        async decide(state, questions, options) {
            lastExpectation = null;
            const proposed = await args.models.decide(state, questions, options);
            const unpack = value => value?.answers?.answers ?? value?.answers ?? value;
            const candidate = unpack(proposed) ?? {};
            const action = candidateText(candidate);
            const situation = { goal: state.goal, table: JSON.stringify(state.screen_items ?? []), action };
            const score = map ? scoreFailureProximity(embedSituation(situation), map, candidate.kind?.confidence ?? 0) : { risk: 0, failureDistance: null, successDistance: null };
            let chosen = candidate;
            let escalated = score.risk >= threshold;
            if (escalated) {
                const shot = await args.computer.screenshot().catch(() => null);
                const planned = await args.models.text([
                    { role: 'system', content: 'Review the fast computer action. Choose a safer next action from the listed choices. Return JSON only: {"kind":"...","item":"...","key":"...","site":"...","target":"..."}. Use only choice names shown.' },
                    { role: 'user', content: `Goal: ${state.goal}\nCurrent controls: ${JSON.stringify(state.screen_items ?? [])}\nFast candidate: ${action}\nAllowed choices: ${JSON.stringify(Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, Object.keys(q.criteria ?? {})])))}\nRisk score: ${score.risk.toFixed(3)}` },
                ], { json: true, maxTokens: 300 });
                chosen = decodePlan(planned.text, questions, candidate);
                args.log({ type: 'escalation', risk: score.risk, threshold, heldOutClass, candidate: action, choice: candidateText(chosen), expectation: 'driver reports a state change', screenshot: !!shot?.png });
                lastExpectation = { risk: score.risk, candidate: candidateText(chosen), expected: 'driver reports a state change' };
            }
            args.log({ type: 'risk', risk: score.risk, failureDistance: score.failureDistance, successDistance: score.successDistance, escalated, threshold, heldOutClass });
            return { answers: chosen };
        },
    };
    return baseRun({ ...args, computer: wrappedComputer, models: wrappedModels });
}
}

export const run = makeGuarded({ name: meta.name });
