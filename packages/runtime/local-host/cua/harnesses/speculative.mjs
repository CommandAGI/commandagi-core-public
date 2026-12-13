/**
 * The speculative harness (the owner's idea): one model call plans a batch of 5–30 actions, each with what the
 * screen should show after it. The batch runs in fast mode; each expectation is checked after its step, and the
 * first miss stops the batch. The next call replans from what was seen, as compact text. A screenshot goes to the
 * model only when the observation has no text (then the planner is the vision model).
 *
 * Expectations use the driver's `expect` (focused, url, text, element, changed). When the driver's answer carries no
 * `expectation`, the harness checks the same predicates itself on observe() after the step.
 */

import { createStalls, alternateRoute, isAttempt, targetHolds, targetRefused, windowPattern } from '../reliability.mjs';

export const meta = {
    name: 'speculative',
    about: 'Plans a batch of 5–30 actions with an expectation each; runs them fast, stops at the first miss, replans from what was seen.',
    models: ['text', 'vision']
};

const MAX_BATCH = 30;
const ITEMS_SHOWN = 120;
const TEXT_SHOWN = 2500;

const SYSTEM = `You operate a computer through a batch of actions. Answer with one JSON object and nothing else:
{"actions":[{"do":<action>,"expect":<expectation>}, ...], "doneAfter":true|false}
or, when the goal is already reached: {"done":true,"final":"<answer or what was done>"}.

Plan as many steps as you can predict (up to 30). Each step's expectation says what the screen shows after it; the
batch stops at the first step whose expectation fails, and you then see what was there instead. Set "doneAfter":true
when the goal is reached if every expectation holds: then nobody asks you again.

Actions ("do"):
  {"verb":"press","item":"<id>"}   presses a button, menu item, check box, tab or list row of the table (only when actions lists press)
  {"verb":"set_text","item":"<id>","text":"..."}   makes a text field hold exactly that text (only when actions lists set_text)
  {"verb":"click","item":"<id from the table>"}  or  {"verb":"click","x":X,"y":Y}   (also double_click, triple_click, right_click)
  {"verb":"type","text":"..."}   {"verb":"key","key":"enter|tab|escape|ctrl+a|ctrl+s|..."}
  {"verb":"scroll","x":X,"y":Y,"dy":3}   (dy>0 scrolls down; "item" works instead of x,y)
  {"verb":"drag","x":X,"y":Y,"toX":X2,"toY":Y2}   {"verb":"mouse_down","x":X,"y":Y} {"verb":"move","x":X,"y":Y} {"verb":"mouse_up"}
  {"verb":"wait","ms":500}
The table lists the supported actions of each element. A role does not guarantee an action. When press or set_text
is absent, use click at its box and keyboard input instead.
Add "mods":"shift" (or ctrl, alt) to a click for a held modifier. Coordinates are screen pixels of the table's boxes
(a box is [x,y,w,h]; click its center) or of the screenshot.
Expectations ("expect", all optional, all must hold; omit what you cannot predict):
  "focused": regex of the focused window's title or class
  "url": regex of the browser's URL
  "text": a literal string (or "/regex/i") that is visible somewhere after the step
  "element": {"role":"...","name":"..."} an element present in the table after the step
  "changed": true if the screen must change
Prefer "text" or "element" expectations that prove the step worked (the typed value, the dialog that opens).
Do not expect anything you are unsure of: a wrong guess costs a replan.`;

/** The JSON object in a model's answer (fences and prose around it are tolerated). */
export function parsePlan(answer) {
    const text = typeof answer === 'string' ? answer : answer?.text ?? answer?.content ?? '';
    const body = String(text).replace(/```(?:json)?/g, '');
    const start = body.indexOf('{'), end = body.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

const itemsOf = seen => seen?.items ?? seen?.elements ?? [];
const windowName = seen => typeof seen?.window === 'string' ? seen.window : seen?.window ? `${seen.window.title ?? ''} (${seen.window.class ?? ''})` : seen?.focused ?? 'unknown';

/** The compact text of one observation: focused window, URL, a table of elements, then the text not in the table. */
export function describe(seen) {
    const items = itemsOf(seen);
    // The platform's own states, where it reports them: a toggle's state, a control that will not act, one not on screen.
    const marks = i => `${i.checked === true ? ' [checked]' : i.checked === false ? ' [unchecked]' : ''}${i.disabled ? ' [disabled]' : ''}${i.hidden ? ' [not shown]' : ''}`;
    const rows = items.slice(0, ITEMS_SHOWN).map(i => `${i.id}\t${i.role ?? ''}\t${(i.name ?? '').slice(0, 60)}${Array.isArray(i.actions) ? `\tactions=${i.actions.join(',') || 'none'}` : ''}${i.value ? `\t=${String(i.value).slice(0, 60)}` : ''}${i.box ? `\t[${i.box.map(Math.round).join(',')}]` : ''}${marks(i)}`);
    const more = items.length > ITEMS_SHOWN ? `\n(${items.length - ITEMS_SHOWN} more elements not shown)` : '';
    const text = (seen?.text ?? '').slice(0, TEXT_SHOWN);
    return `Focused: ${windowName(seen)}\nURL: ${seen?.url ?? 'unknown'}\nElements (id, role, name, actions, =value, box):\n${rows.join('\n') || '(none)'}${more}\nText:\n${text || '(none)'}`;
}

const hasText = seen => itemsOf(seen).length > 0 || !!(seen?.text ?? '').trim();

const matches = (pattern, value, literal) => {
    if (typeof value !== 'string') return false;
    const parts = /^\/(.*)\/([imu]*)$/.exec(pattern);
    if (literal && !parts) return value.toLowerCase().includes(pattern.toLowerCase());
    try { return new RegExp(parts ? parts[1] : pattern, parts ? parts[2] : 'i').test(value); } catch { return false; }
};

/** The predicates the driver's `expect` checks, checked here on an observation (a missing observation never holds). */
export function missesOf(expect, seen, changed) {
    const misses = [];
    if (!expect) return misses;
    const allText = [seen?.text ?? '', ...itemsOf(seen).map(i => [i.name, i.value].filter(Boolean).join(' '))].join('\n');
    if (expect.focused !== undefined && !(matches(expect.focused, windowName(seen)) || itemsOf(seen).some(i => /frame|window|dialog/.test(i.role ?? '') && matches(expect.focused, i.name)))) misses.push('focused');
    if (expect.url !== undefined && !matches(expect.url, seen?.url)) misses.push('url');
    if (expect.text !== undefined && !matches(expect.text, allText, true)) misses.push('text');
    if (expect.changed !== undefined && changed !== expect.changed) misses.push('changed');
    if (expect.element && !itemsOf(seen).some(i => i.role === expect.element.role && (i.name ?? '') === expect.element.name)) misses.push('element');
    return misses;
}

const center = box => ({ x: Math.round(box[0] + box[2] / 2), y: Math.round(box[1] + box[3] / 2) });

const ELEMENT_VERBS = new Set(['press', 'set_text']);

/**
 * The element a plan named, in the latest table: by its id while the table is the one planned on, else by the planned
 * element's role and name (ids name one read of the tree; an action may change it).
 */
function resolve(id, planned, seen) {
    const now = itemsOf(seen), was = itemsOf(planned).find(i => String(i.id) === String(id));
    if (!was) return now.find(i => String(i.id) === String(id)) ?? null;
    const same = now.filter(i => i.role === was.role && i.name === was.name);
    return same.find(i => String(i.id) === String(id)) ?? same[itemsOf(planned).filter(i => i.role === was.role && i.name === was.name).indexOf(was)] ?? same[0] ?? null;
}

/** A planned step → a driver action: `item` becomes the element (press, set_text) or its box's center (pointer verbs). */
export function toAction(step, seen, planned = seen, window = null) {
    const d = { ...(step?.do ?? step) };
    if (typeof d.verb !== 'string') return { error: 'a step has no verb' };
    if (d.item !== undefined) {
        const it = resolve(d.item, planned, seen);
        if (!it) return { error: `element ${d.item} is not on the screen now` };
        delete d.item;
        if (ELEMENT_VERBS.has(d.verb)) d.element = it.id;
        else if (it.box) Object.assign(d, center(it.box));
        else return { error: `element ${it.id} has no box to aim at; press it instead` };
    }
    if (d.verb === 'set_text' && typeof d.text !== 'string') d.text = '';
    // The focus guard: every input names the window the observation showed it meant, so the driver refuses it when
    // another window holds the focus by the time it is sent (nothing is sent).
    if (window && INPUT_VERBS.has(d.verb)) d.window = window;
    return { action: d, expect: cleanExpect(step?.expect) };
}

const INPUT_VERBS = new Set(['click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'move', 'drag', 'scroll', 'mouse_down', 'mouse_up', 'key', 'type', 'press', 'set_text']);

function cleanExpect(e) {
    if (!e || typeof e !== 'object') return null;
    const out = {};
    for (const k of ['focused', 'url', 'text']) if (typeof e[k] === 'string' && e[k].length && e[k].length <= 256) out[k] = e[k];
    if (typeof e.changed === 'boolean') out.changed = e.changed;
    if (e.element && typeof e.element.role === 'string' && typeof e.element.name === 'string') out.element = { role: e.element.role, name: e.element.name };
    return Object.keys(out).length ? out : null;
}

const lastOf = r => Array.isArray(r) ? r[r.length - 1] : r?.steps ? r.steps[r.steps.length - 1] : r;

export async function run({ goal, computer, models, limits = {}, log = () => {}, verifyTarget }) {
    const started = Date.now();
    const maxSteps = limits.steps ?? 60, maxSeconds = limits.seconds ?? 300;
    let steps = 0, calls = 0, replans = 0, refusedDone = 0;
    const history = [];   // short lines: what ran, what missed
    const stalls = createStalls();
    let seen = await computer.observe();
    let note = '';        // what the last batch found, for the next plan
    // The driver's own `expect` (task cua-speculative-scripts) is sent only when `computer.expects` says it takes it;
    // until then the harness checks each expectation on observe() after the step.
    const driverChecks = computer.expects === true;
    const out = extra => { log({ event: 'end', steps, calls, replans, ms: Date.now() - started, ...extra }); return { steps, calls, ...extra }; };

    while (steps < maxSteps && (Date.now() - started) / 1000 < maxSeconds) {
        const textual = hasText(seen);
        const prompt = `Goal: ${goal}\n\n${history.length ? `Done so far:\n${history.slice(-20).join('\n')}\n\n` : ''}${note ? note + '\n\n' : ''}The screen now:\n${textual ? describe(seen) : `Focused: ${windowName(seen)}\n(no text was read: see the screenshot)`}`;
        let answer;
        calls++;
        if (textual) {
            answer = await models.text([{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }], { json: true, maxTokens: 6000 });
        } else {
            const shot = await computer.screenshot();
            answer = await models.vision([{ role: 'system', content: SYSTEM }, { role: 'user', content: [{ type: 'text', text: `${prompt}\nThe screenshot is ${shot.width}x${shot.height}.` }, { type: 'image', png: shot.png }] }], { json: true, maxTokens: 6000 });
        }
        const plan = parsePlan(answer);
        log({ event: 'plan', call: calls, planner: textual ? 'text' : 'vision', actions: plan?.actions?.length ?? 0, done: !!plan?.done });
        if (!plan) { note = 'Your last answer was not one JSON object. Answer with JSON only.'; continue; }
        const batch = (plan.actions ?? []).slice(0, MAX_BATCH);
        if (plan.done || (plan.doneAfter && !batch.length)) {
            // The end of the task is the target's to say: a planner's claim that it is done is a claim, never the verdict.
            const holds = await targetHolds(verifyTarget);
            if (holds === false) {
                history.push('(said done; the target does not show it)');
                if (++refusedDone >= 3) return out({ done: false, final: 'the plan claimed done three times; the target does not show it' });
                note = targetRefused;
                seen = await computer.observe();
                continue;
            }
            return out({ done: true, final: plan.final ?? (plan.done ? '' : 'done') });
        }
        if (!batch.length) { note = 'Your last answer had no actions and was not done.'; continue; }

        let miss = null, ran = 0;
        const planned = seen;
        let fresh = true;      // `seen` is a read of the screen after the last action
        for (const [i, step] of batch.entries()) {
            if (steps >= maxSteps) break;
            if (!fresh && (ELEMENT_VERBS.has((step?.do ?? step)?.verb) || (step?.do ?? step)?.item !== undefined)) { seen = await computer.observe(); fresh = true; }
            const { action: plannedAction, expect, error } = toAction(step, seen, planned, windowPattern(seen));
            if (error) { miss = { i, why: error }; break; }
            // A stalled action is evidence, not a step: sending it again would do the same nothing, so another route
            // is tried, and when there is none the batch stops for a replan from the screen.
            let action = plannedAction;
            if (isAttempt(action.verb) && stalls.blocked(action)) {
                const other = alternateRoute(action, seen);
                if (!other) { miss = { i, why: 'the same action already changed nothing on the screen; choose another route' }; break; }
                log({ event: 'alternate-route', from: JSON.stringify(action), to: JSON.stringify(other) });
                action = other;
            }
            steps++;
            ran++;
            let answerOf;
            try { answerOf = lastOf(await computer.act(driverChecks && expect ? { ...action, expect } : action, { fast: true, ...(driverChecks && expect ? { expect } : {}) })); }
            catch (e) { miss = { i, why: `the driver refused: ${e.message}` }; break; }
            fresh = false;
            const stall = stalls.note(action, answerOf);
            const label = `${steps}. ${JSON.stringify(action)}${stall.stalled ? ' (the screen did not change)' : ''}`;
            // The target is asked after every action, not only when the planner claims done: a batch that already
            // reached the goal stops here instead of spending its remaining steps. An app can reach the goal without
            // repainting, so this verdict comes before the screen's.
            if (typeof verifyTarget === 'function') {
                let reached = false;
                try { reached = (await verifyTarget()) === true; } catch { /* An unavailable target cannot attest completion. */ }
                if (reached) return out({ done: true, final: 'The target confirms the goal is reached.' });
            }
            if ((answerOf?.ok === false || answerOf?.status === 'error') && !answerOf.expectation) { const why = answerOf.refused ?? answerOf.error ?? answerOf.text ?? 'refused'; miss = { i, why: `not done: ${why}` }; history.push(`${label} -> not done: ${why}`); break; }
            let missed = [];
            if (answerOf?.expectation) {
                missed = answerOf.expectation.missed ?? [];
                if (missed.length) { seen = answerOf.seen ?? await computer.observe(); fresh = true; }
            } else if (expect) {
                seen = await computer.observe();
                fresh = true;
                missed = missesOf(expect, seen, answerOf?.changed);
            }
            if (missed.length) {
                history.push(`${label} -> expected ${JSON.stringify(expect)}, missed ${missed.join(', ')}`);
                miss = { i, why: `expected ${JSON.stringify(expect)} after step ${steps}; ${missed.join(', ')} did not hold` };
                break;
            }
            // A click that changed nothing is evidence, not a step: the batch stops here so the plan can choose another
            // route, instead of sending the rest of a batch built on a screen that did not follow it. A step whose
            // declared expectation the state confirmed is not fruitless — the app did not repaint, but the action
            // reached what the plan named — so the batch carries on.
            const confirmed = expect ? true : Boolean(answerOf?.expectation) && !(answerOf.expectation.missed ?? []).length;
            if (stall.stalled && isAttempt(action.verb) && expect?.changed !== false && !confirmed) {
                history.push(`${label} -> the action changed nothing`);
                miss = { i, why: 'the action changed nothing on the screen; choose another route, not the same move' };
                break;
            }
            history.push(`${label} -> ok`);
        }
        log({ event: 'batch', call: calls, planned: batch.length, ran, miss: miss?.why ?? null, driverChecks });
        // A batch the step limit cut short cannot claim its remaining actions ran.
        if (!miss && ran === batch.length && plan.doneAfter) {
            const holds = await targetHolds(verifyTarget);
            if (holds !== false) return out({ done: true, final: plan.final ?? 'done' });
            history.push('(said done; the target does not show it)');
            if (++refusedDone >= 3) return out({ done: false, final: 'the plan claimed done three times; the target does not show it' });
            miss = { i: batch.length - 1, why: 'the plan said done, but the target does not show it' };
        }
        if (miss) { replans++; note = `The batch stopped at step ${miss.i + 1} of ${batch.length}: ${miss.why}. Replan from the screen below; do not repeat steps that worked.${miss.why.includes('changed nothing') || miss.why.includes('target') ? ' The same move will not work twice: name a different action or route.' : ''}`; }
        else note = 'Every step of the batch held. Continue, or answer done if the goal is reached.';
        seen = await computer.observe();
    }
    return out({ done: false, final: 'limit reached' });
}
