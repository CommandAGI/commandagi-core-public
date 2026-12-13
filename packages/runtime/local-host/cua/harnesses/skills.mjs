/**
 * THE SKILLS HARNESS (packages/runtime/local-host/cua/README.md, the bake-off's innovation entry): a run that succeeds
 * is distilled into a skill, and a skill a model agent chooses for a later goal is replayed as one fast script.
 *
 *   the skill    a skill file (docs/computer-use.md § skills and frozen chains): `<skills>/<name>/skill.tsx`, read and
 *                written by the host's one ontology reader and writer (../../ontology.mjs) and admitted by
 *                `buildRepertoire`. Each step is a `computer_act` tool step whose args hold the action, the element it
 *                acts on (role, name and the place in its box) and what the step expects after it. A typed text or
 *                an element's name that the chosen skill's args gave stays `{arg}`, so "type cat" replays as "type dog".
 *   choose       a model agent chooses: it has the tools `list_skills` (name, about, args) and `play_skill { name,
 *                args }` with structured args. No code matches the goal's words to a skill.
 *   replay       the engine's own `runSkill` yields each step; the harness finds the step's element in `observe()` now
 *                (a moved button is found by its role and name, a late modal is waited for), acts, and checks the
 *                step's expectation. No model call.
 *   fallback     from the first step whose element is missing or whose expectation fails, the planner (the text model
 *                on `observe()`, the vision model when observe sees nothing) finishes the goal. Then the skill is
 *                patched: the steps that held, and the planner's steps after them.
 *
 * The skills live under the eval's own folder (`limits.skillsDir`, $CUA_SKILLS_DIR, else
 * test-results/computer-eval/skills), never in global/skills: a distilled skill is evidence of one desktop, not a
 * shipped definition. A run is learned from when the target's verdict says the goal was reached (`verifyTarget`, which
 * the eval hands to every harness); without one, the planner's own "done" decides, so a skill distilled from a false
 * "done" replays a failure cheaply. The verdict is asked after every step of a plan and of a replay: a plan that
 * reaches the goal and keeps acting ends at the step that reached it, and a skill holding steps past the goal stops
 * there. A step that types a value the screen showed before it is never distilled: a later goal's screen shows another
 * value, and the field showing what was typed would say the step held. A model gives such a value as a skill's arg.
 */
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSkill, buildRepertoire, runSkill, SkillError, fill } from '../../../../domain/world/symbolic/skills.js';
import { createStalls, isAttempt } from '../reliability.mjs';
import { importTextAt, readOntology, ontologyText } from '../../ontology.mjs';

export const meta = {
    name: 'skills',
    about: 'Distils a run that succeeds into a skill file (parameterized computer_act steps with expectations); a model agent chooses a skill with list_skills and play_skill, the skill replays with no further model call, and the planner takes over only from the first step that fails, then patches the skill.',
    models: ['text (DeepSeek: skill choice through tools, planner on observe)', 'vision (when observe sees nothing)'],
};

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const TOOL = 'computer_act';
// A late modal is waited for this long before the step counts as failed.
const PATIENCE_MS = 6000;
const POINTER = new Set(['click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'move', 'scroll', 'mouse_down', 'mouse_up', 'drag']);
const ELEMENT = new Set(['press', 'set_text']);
const VERBS = new Set([...POINTER, ...ELEMENT, 'type', 'key', 'wait']);
const sha = t => createHash('sha256').update(t).digest('hex');
const pause = ms => new Promise(r => setTimeout(r, ms));
const center = ([x, y, w, h], [fx, fy] = [0.5, 0.5]) => ({ x: Math.round(x + w * fx), y: Math.round(y + h * fy) });
const round2 = v => Math.round(v * 100) / 100;

// ─── the skill files ─────────────────────────────────────────────────────────────────────────────────────────────

/** The skills in `dir`: { repertoire, texts: Map(name → text), problem? }. A file that does not read is listed as rejected. */
export async function loadSkills(dir, { address = dir } = {}) {
    const names = await readdir(dir, { withFileTypes: true }).then(l => l.filter(d => d.isDirectory()).map(d => d.name).sort(), () => []);
    const read = [], texts = new Map();
    for (const name of names) {
        const file = path.resolve(dir, name, 'skill.tsx'), at = `${address.replace(/\/$/, '')}/${name}`;
        const text = await readFile(file, 'utf8').catch(() => null);
        if (text === null) continue;
        texts.set(name, text);
        // A loaded declaration is cached by its source text: a hand-off that edits it must not edit the reader's copy.
        try { read.push({ skill: readSkill(structuredClone(await readOntology(file, text, importTextAt(file, path.resolve(dir)))), { address: at, digest: sha(text) }) }); }
        catch (e) { read.push({ address: at, problem: e.message }); }
    }
    return { repertoire: buildRepertoire(read), texts };
}

/** Write a skill document; `previous` (its text) makes the write the smallest edit. Read back through the reader: what is written must read. */
export async function writeSkill(dir, name, doc, previous = '') {
    const file = path.resolve(dir, name, 'skill.tsx');
    const text = await ontologyText(file, doc, previous, importTextAt(file, path.resolve(dir)));
    readSkill(await readOntology(file, text, importTextAt(file, path.resolve(dir))), { address: path.join(dir, name) });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
}

// ─── parameters: the values of the args a model gave stay `{arg}` in a patched skill ─────────────────────────────

/** Steps with each value replaced by its slot reference. */
function parameterize(steps, slots) {
    const by = new Map(Object.entries(slots).map(([k, v]) => [String(v), `{${k}}`]));
    const sub = v => typeof v === 'string' && by.has(v) ? by.get(v) : v;
    return steps.map(s => ({
        ...s,
        action: typeof s.action.text === 'string' ? { ...s.action, text: sub(s.action.text) } : s.action,
        ...(s.target ? { target: { ...s.target, name: sub(s.target.name) } } : {}),
        ...(s.toTarget ? { toTarget: { ...s.toTarget, name: sub(s.toTarget.name) } } : {}),
        ...(s.expect?.value !== undefined ? { expect: { ...s.expect, value: sub(s.expect.value) } } : {}),
    }));
}

// A file name, not a reading of the goal: nothing chooses a skill by it.
const slug = goal => String(goal).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').split('-').filter(Boolean).slice(0, 7).join('-') || 'skill';

/** A skill document from the steps a run executed (step args as the files hold them). */
function skillDoc({ about, steps, final }) {
    return {
        about,
        origin: 'distilled:cua-skills',
        steps: steps.map((args, i) => ({ tool: TOOL, args: clean(args), as: `s${i + 1}` })),
        ...(final ? { reply: String(final).slice(0, 400) || 'done' } : {}),
    };
}
const clean = o => JSON.parse(JSON.stringify(o));

// ─── acting: an element is found by what it is, now ──────────────────────────────────────────────────────────────

function findItem(obs, target) {
    const items = obs?.items ?? [];
    const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
    const shown = items.filter(i => i.box && i.box[2] > 0 && i.box[3] > 0);
    let found = shown.filter(i => same(i.name, target.name) && (!target.role || same(i.role, target.role)));
    // An element with no name is found by its role and its place; a named one may have changed its role.
    if (!found.length && String(target.name ?? '').trim()) found = shown.filter(i => same(i.name, target.name));
    if (!found.length) return null;
    if (target.near && found.length > 1) {
        const d = i => { const c = center(i.box); return (c.x - target.near[0]) ** 2 + (c.y - target.near[1]) ** 2; };
        found.sort((a, b) => d(a) - d(b));
    }
    return found[0];
}

/** The driver's answer of one action: `changed` when it said so, else null (unknown is never read as a change). */
const changedOf = a => { const x = Array.isArray(a) ? a.at(-1) : a?.steps ? a.steps.at(-1) : a; return typeof x?.changed === 'boolean' ? x.changed : null; };
const errorOf = a => { const x = Array.isArray(a) ? a.find(s => s?.ok === false || s?.error) : a; return x?.ok === false || x?.error ? String(x.error ?? x.refused ?? 'refused') : null; };

/** A computer with a cached observe: one observe serves until the next action. */
function eyes(computer, counter) {
    let last = null;
    return {
        async observe(fresh = false) { if (!last || fresh) { counter.observes++; last = await computer.observe(); } return last; },
        async act(action) { last = null; counter.actions++; return computer.act(action, { fast: true }); },
        forget() { last = null; },
    };
}

/** An action with its elements placed: the planner's ids or a step's role and name → pixels. Waits for a missing element up to `patience`. */
async function place(step, eye, { patience = 0 } = {}) {
    const a = { ...step.action };
    for (const [key, pt] of [['target', ['x', 'y']], ['toTarget', ['toX', 'toY']]]) {
        const g = step[key];
        if (!g) continue;
        const until = Date.now() + patience;
        let item = findItem(await eye.observe(), g);
        while (!item && Date.now() < until) { await pause(200); item = findItem(await eye.observe(true), g); }
        if (!item) return { missing: `no ${g.role ?? 'element'} "${g.name}" on the screen` };
        if (key === 'target' && ELEMENT.has(a.verb)) { a.element = item.id; continue; }
        const c = center(item.box, g.at);
        a[pt[0]] = c.x; a[pt[1]] = c.y;
        if (key === 'target' && step.action.verb === 'drag' && g.toAt && !step.toTarget) { const e = center(item.box, g.toAt); a.toX = e.x; a.toY = e.y; }
    }
    return { action: a };
}

/** Whether a step's expectation holds now. → null, or why it does not. */
async function unmet(step, answer, eye) {
    const e = step.expect;
    if (!e) return null;
    if (e.changed && changedOf(answer) === false) return 'the screen did not change';
    if (e.value !== undefined) {
        const until = Date.now() + 600;
        for (;;) {
            const obs = await eye.observe(true);
            if ((obs.items ?? []).some(i => String(i.value ?? '').includes(e.value) || String(i.name ?? '').includes(e.value)) || String(obs.text ?? '').includes(e.value)) return null;
            if (Date.now() > until) return `no element says "${e.value}"`;
            await pause(150);
        }
    }
    return null;
}

// ─── the planner: the text model on observe(), the vision model when observe sees nothing ────────────────────────

const PLAN_RULES = `You operate a Linux desktop to reach a goal. Each turn you see the elements on the screen (id, role, name, value, box [x, y, w, h] in pixels) and the screen's text.
Reply with one JSON object only:
{"actions": [ ... ], "done": false}  or  {"actions": [], "done": true, "final": "what you did or the answer"}
An action is one of
  {"verb": "click"|"double_click"|"triple_click"|"right_click", "target": "<id>", "at": [fx, fy]?, "mods": "shift"?}
  {"verb": "type", "text": "..."}            (types into the focused element; click the field first)
  {"verb": "press", "target": "<id>"}        (the element's own action: a button, a menu item, a check box; no pointer)
  {"verb": "set_text", "target": "<id>", "text": "..."}   (replaces a text field's whole text)
  {"verb": "key", "key": "enter"|"ctrl+a"|"tab"|...}
  {"verb": "scroll", "target": "<id>", "dy": 3}   (dy > 0 scrolls down)
  {"verb": "drag", "target": "<id>", "at": [0.1, 0.5], "toTarget": "<id>"?, "toAt": [0.9, 0.5]}
  {"verb": "mouse_down"|"move"|"mouse_up", "target": "<id>", "at": [fx, fy]}
  {"verb": "wait", "ms": 500}
"at" is a place inside the target's box as fractions (0.5, 0.5 is its center). You may send several actions at once when you know the screen will not change between them.
Say done only when the goal is reached on the screen. Never invent an id.`;

const VISION_RULES = `You operate a Linux desktop to reach a goal. You see a screenshot. Reply with one JSON object only:
{"actions": [ {"verb": "click"|"double_click"|"triple_click"|"right_click", "x": n, "y": n}, {"verb": "type", "text": "..."}, {"verb": "key", "key": "enter"}, {"verb": "scroll", "x": n, "y": n, "dy": 3}, {"verb": "drag", "x": n, "y": n, "toX": n, "toY": n} ], "done": false}
or {"actions": [], "done": true, "final": "..."}. x, y are pixels of the screenshot.`;

function jsonIn(text) {
    const s = String(text ?? '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}
const textOf = r => typeof r === 'string' ? r : r?.text ?? r?.content ?? r?.message?.content ?? r?.choices?.[0]?.message?.content ?? '';

function screenText(obs, limit = 16000) {
    const items = (obs.items ?? []).filter(i => i.box).map(i => `${i.id} | ${i.role ?? ''} | ${i.name ?? ''}${i.value !== undefined && i.value !== '' ? ` | value=${JSON.stringify(i.value)}` : ''} | [${i.box.map(Math.round).join(',')}]`);
    let out = `window: ${obs.window ?? '?'}${obs.url ? `  url: ${obs.url}` : ''}\nelements:\n${items.join('\n')}`;
    if (obs.text) out += `\ntext:\n${String(obs.text).slice(0, 2000)}`;
    return out.slice(0, limit);
}

/**
 * Whether the eval's target says the goal is reached now: asked after every step it acts, when the eval gives it. A
 * check that throws answers no, as it does at the end of a run.
 */
async function reached(verifyTarget) {
    if (typeof verifyTarget !== 'function') return false;
    try { return (await verifyTarget()) === true; } catch { return false; }
}

/**
 * The planner from where the replay stopped (or from the start): returns { done, final, steps } where steps are the
 * executed steps in the skill's form ({ action, target?, toTarget?, expect? }).
 */
async function plan({ goal, eye, computer, models, budget, log, counter, hint, verifyTarget, stalls = createStalls() }) {
    const steps = [], history = [];
    let final;
    for (let turn = 0; ; turn++) {
        if (budget.out()) return { done: false, final: 'out of budget', steps };
        const obs = await eye.observe(true);
        const blind = !(obs.items ?? []).some(i => i.box) && !String(obs.text ?? '').trim();
        let reply, viaVision = blind && models.vision;
        const ask = [`Goal: ${goal}`, hint && turn === 0 ? `A recorded way that worked before (it stopped matching the screen here): ${hint}` : '', history.length ? `Done so far:\n${history.slice(-12).join('\n')}` : ''].filter(Boolean).join('\n\n');
        if (viaVision) {
            const shot = await computer.screenshot();
            counter.calls++;
            reply = jsonIn(textOf(await models.vision([{ role: 'system', content: VISION_RULES }, { role: 'user', content: [{ type: 'text', text: `${ask}\nThe screenshot is ${shot.width}x${shot.height}.` }, { type: 'image', png: shot.png }] }], { json: true })));
        } else {
            counter.calls++;
            // The plan is one JSON object with room to think: at the default 2,000-token bound this model spent the
            // whole bound reasoning and answered with nothing, which reads as a planner that cannot see the screen.
            reply = jsonIn(textOf(await models.text([{ role: 'system', content: PLAN_RULES }, { role: 'user', content: `${ask}\n\nThe screen now:\n${screenText(obs)}` }], { json: true, maxTokens: 4000 })));
        }
        log({ event: 'plan', turn, vision: !!viaVision, reply });
        if (!reply) { history.push('(your reply was not JSON)'); if (turn > 2 && !steps.length) return { done: false, final: 'planner gave no JSON', steps }; continue; }
        // A model may put the last action and `done: true` in one reply: the action is the one that reaches the goal, so
        // run it and end after it; the claim is honored only when every action reached the screen.
        const acts = (Array.isArray(reply.actions) ? reply.actions : []).filter(a => VERBS.has(a?.verb)).slice(0, 12);
        if (!acts.length) {
            if (reply.done) { final = reply.final; break; }
            history.push('(you sent no action and did not say done)');
            continue;
        }
        let refused = false, met = false;
        for (const raw of acts) {
            const step = stepOf(raw, obs);
            if (step.problem) { history.push(`${JSON.stringify(raw)} → refused: ${step.problem}`); refused = true; break; }
            if (readOffScreen(step, obs)) step.readFromScreen = true;
            const placed = await place(step, eye);
            if (placed.missing) { history.push(`${JSON.stringify(raw)} → ${placed.missing}`); refused = true; break; }
            // A click that changed nothing is not sent again: the planner is told to take another route.
            if (isAttempt(placed.action.verb) && stalls.blocked(placed.action)) {
                history.push(`${JSON.stringify(raw)} → not sent again: the same action changed nothing`);
                refused = true;
                break;
            }
            const answer = await eye.act(placed.action);
            stalls.note(placed.action, answer);
            const err = errorOf(answer);
            history.push(`${JSON.stringify(raw)} → ${err ? `failed: ${err}` : `changed: ${changedOf(answer)}`}`);
            if (err) { refused = true; break; }
            if (changedOf(answer) === true && step.action.verb !== 'wait') step.expect = { changed: true };
            steps.push(step);
            budget.step();
            // The target's verdict after a step ends a plan that reached the goal without saying so: a model that keeps
            // clicking past the goal spends the budget and teaches every click it made, and the repeat replays them all.
            if (await reached(verifyTarget)) { met = true; log({ event: 'goal-reached', at: steps.length }); break; }
        }
        if (met) { final = reply.done ? reply.final : 'the goal was reached'; break; }
        if (reply.done && !refused) { final = reply.final; break; }
        // A typed text that the screen shows after it is the step's expectation (only what was observed is expected).
        const typed = steps.filter(s => (s.action.verb === 'type' || s.action.verb === 'set_text') && s.expect?.value === undefined && s.action.text.length >= 2);
        if (typed.length) {
            const after = await eye.observe(true);
            for (const s of typed) if ((after.items ?? []).some(i => String(i.value ?? '').includes(s.action.text))) s.expect = { ...(s.expect ?? {}), value: s.action.text };
        }
    }
    return { done: true, final, steps };
}

/** A planner action → a step in the skill's form: an element id becomes the element's role, name and place. */
function stepOf(raw, obs) {
    const action = { verb: raw.verb };
    for (const k of ['text', 'key', 'dy', 'dx', 'ms', 'mods', 'button', 'x', 'y', 'toX', 'toY']) if (raw[k] !== undefined) action[k] = raw[k];
    if ((action.verb === 'type') && typeof action.text !== 'string') return { problem: 'type needs text' };
    if (action.verb === 'key' && typeof action.key !== 'string') return { problem: 'key needs key' };
    const step = { action };
    const byId = id => (obs.items ?? []).find(i => i.id === id && i.box);
    const frac = a => Array.isArray(a) && a.length === 2 && a.every(n => typeof n === 'number' && n >= 0 && n <= 1) ? a.map(round2) : undefined;
    if (raw.target !== undefined) {
        const item = byId(raw.target);
        if (!item) return { problem: `no element ${raw.target}` };
        const at = frac(raw.at);
        step.target = { role: item.role ?? null, name: item.name ?? '', ...(at ? { at } : {}), near: [center(item.box).x, center(item.box).y], ...(raw.verb === 'drag' && !raw.toTarget && frac(raw.toAt) ? { toAt: frac(raw.toAt) } : {}) };
    }
    if (raw.toTarget !== undefined) {
        const item = byId(raw.toTarget);
        if (!item) return { problem: `no element ${raw.toTarget}` };
        step.toTarget = { role: item.role ?? null, name: item.name ?? '', ...(frac(raw.toAt) ? { at: frac(raw.toAt) } : {}), near: [center(item.box).x, center(item.box).y] };
    }
    // A model that answers in pixels still names an element: the innermost one under the point, at that place inside it,
    // so the skill finds a moved button by what it is. A point over no element stays a coordinate.
    if (!step.target && POINTER.has(action.verb) && Number.isFinite(action.x) && Number.isFinite(action.y)) step.target = under(obs, action.x, action.y) ?? undefined;
    if (!step.toTarget && Number.isFinite(action.toX) && Number.isFinite(action.toY)) step.toTarget = under(obs, action.toX, action.toY) ?? undefined;
    if (ELEMENT.has(action.verb) && !step.target) return { problem: `${action.verb} needs a target` };
    if (action.verb === 'set_text' && typeof action.text !== 'string') return { problem: 'set_text needs text' };
    if (POINTER.has(action.verb) && !step.target && action.x === undefined && !['mouse_up', 'scroll'].includes(action.verb)) return { problem: `${action.verb} needs a target` };
    return step;
}

/**
 * Whether a step types a text the screen showed before it: a value read off the screen (another window's
 * order code, a number a page printed). A skill that keeps it replays the old value to a new goal and its expectation
 * holds, because the field shows what was typed, so no such step is ever distilled.
 */
function readOffScreen(step, obs) {
    const text = step.action.text;
    if (!(step.action.verb === 'type' || step.action.verb === 'set_text') || typeof text !== 'string' || text.trim().length < 2) return false;
    return (obs.items ?? []).some(i => String(i.value ?? '').includes(text) || String(i.name ?? '').includes(text)) || String(obs.text ?? '').includes(text);
}

/** The innermost element under a frame point as a step's target: { role, name, at, near } or null. */
function under(obs, x, y) {
    const inside = (obs.items ?? []).filter(i => i.box && i.box[2] > 0 && i.box[3] > 0 && x >= i.box[0] && x < i.box[0] + i.box[2] && y >= i.box[1] && y < i.box[1] + i.box[3]);
    inside.sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3]);
    const item = inside[0];
    if (!item) return null;
    return { role: item.role ?? null, name: item.name ?? '', at: [round2((x - item.box[0]) / item.box[2]), round2((y - item.box[1]) / item.box[3])], near: [center(item.box).x, center(item.box).y] };
}

// ─── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What `list_skills` gives a model: each skill's name, what it does and the args it takes. */
export const listSkills = repertoire => repertoire.skills.map(s => ({ name: s.name, about: s.about, args: s.args }));

/**
 * `play_skill { name, args }`, checked: the skill exists and every arg it takes is non-empty text. → { skill, args } |
 * { error }. The caller is a model agent (or a person's structured call); nothing here reads a goal.
 */
export function playSkill(repertoire, call) {
    const skill = repertoire.skills.find(s => s.name === call?.name);
    if (!skill) return { error: `no skill ${JSON.stringify(call?.name ?? null)}: call list_skills` };
    const given = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};
    const args = Object.fromEntries(skill.args.map(k => [k, given[k]]));
    const missing = skill.args.filter(k => typeof args[k] !== 'string' || !args[k]);
    if (missing.length) return { error: `${skill.name} takes ${missing.join(', ')} as text` };
    return { skill, args };
}

const CHOOSER = 'You operate a computer for a goal. You have two tools. list_skills gives the recorded skills: name, about, args. play_skill replays one skill with structured args; choose it only when its steps on this screen reach the goal. Reply with JSON only, one tool call per reply: {"tool":"list_skills"} | {"tool":"play_skill","name":"<name>","args":{"<arg>":"<text>"}} | {"tool":"none"}.';

/**
 * A model agent chooses a skill through the tools `list_skills` and `play_skill`. → { skill, args, how: 'model' } |
 * null. With no text model or no skill, nothing is chosen: no code stands in for the model.
 */
export async function chooseSkill({ goal, repertoire, models = {}, log = () => {}, counter = { calls: 0 } }) {
    if (!repertoire.skills.length || !models.text) return null;
    const messages = [{ role: 'system', content: CHOOSER }, { role: 'user', content: `Goal: ${goal}` }];
    for (let turn = 0; turn < 4; turn++) {
        counter.calls++;
        const reply = textOf(await models.text(messages, { json: true }));
        const call = jsonIn(reply);
        log({ event: 'choose-tool', call });
        messages.push({ role: 'assistant', content: reply });
        if (call?.tool === 'list_skills') { messages.push({ role: 'user', content: JSON.stringify(listSkills(repertoire)).slice(0, 12000) }); continue; }
        if (call?.tool !== 'play_skill') return null;
        const chosen = playSkill(repertoire, call);
        if (chosen.skill) return { ...chosen, how: 'model' };
        messages.push({ role: 'user', content: chosen.error });
    }
    return null;
}

/** Replay a skill through the engine's `runSkill`. → { ok, at (the step that failed), why, steps (executed, as templates), final } */
async function replay({ skill, args, repertoire, eye, budget, log, verifyTarget, stalls = createStalls() }) {
    const done = [];
    const gen = runSkill(repertoire, skill, args, {});
    let answer, index = 0, met = false;
    try {
        for (let r = gen.next(); !r.done; r = gen.next(answer)) {
            answer = undefined;
            const y = r.value;
            if (y.note) continue;
            if (y.do !== 'tool' || y.name !== TOOL) { answer = { ok: false, error: `the skills harness runs ${TOOL} steps only, not ${y.do} ${y.name ?? ''}` }; continue; }
            const t0 = Date.now(), step = y.args, template = skill.steps[index].args;
            index++;
            if (budget.out()) { answer = { ok: false, error: 'out of budget' }; continue; }
            const placed = await place(step, eye, { patience: PATIENCE_MS });
            if (placed.missing) { answer = { ok: false, error: placed.missing }; continue; }
            // A replayed step that already changed nothing is not sent again; the planner takes over from here.
            if (isAttempt(placed.action.verb) && stalls.blocked(placed.action)) {
                answer = { ok: false, error: 'the same action changed nothing on the screen; take another route' };
                continue;
            }
            const res = await eye.act(placed.action);
            stalls.note(placed.action, res);
            budget.step();
            const err = errorOf(res) ?? await unmet(step, res, eye);
            log({ event: 'replay', step: index, verb: step.action.verb, ms: Date.now() - t0, ...(err ? { failed: err } : {}) });
            if (err) { answer = { ok: false, error: err }; continue; }
            done.push(template);
            answer = { ok: true, value: { changed: changedOf(res) } };
            // A skill learned from a plan that flailed holds steps past the one that reached the goal: the target's
            // verdict ends the replay there, so a repeat sends what the goal needed and nothing after it.
            if (await reached(verifyTarget)) { met = true; log({ event: 'goal-reached', step: index }); break; }
        }
    } catch (e) {
        if (!(e instanceof SkillError)) throw e;
        return { ok: false, at: e.step, why: e.message, steps: done };
    }
    if (met) gen.return?.();
    return { ok: true, steps: done, final: skill.reply ? skill.reply : undefined };
}

/**
 * The harness: { goal, computer, models, limits, log, verifyTarget } → { done, final, steps }. `limits.skillsDir` (or
 * $CUA_SKILLS_DIR) names the folder of the skills. `verifyTarget` (the eval's own door to the target's verdict) decides
 * whether a run is learned from: a plan that ran out of steps after reaching the goal still teaches, and a plan that
 * claimed done without reaching it does not.
 */
export async function run({ goal, computer, models = {}, limits = {}, log = () => {}, verifyTarget, chosen }) {
    const dir = path.resolve(limits.skillsDir ?? process.env.CUA_SKILLS_DIR ?? path.join(ROOT, 'test-results/computer-eval/skills'));
    const counter = { calls: 0, actions: 0, observes: 0 };
    const started = Date.now();
    const budget = {
        n: 0,
        step() { this.n++; },
        out() { return (limits.steps && this.n >= limits.steps) || (limits.seconds && Date.now() - started > limits.seconds * 1000); },
    };
    const eye = eyes(computer, counter);
    let loaded;
    try { loaded = await loadSkills(dir); }
    catch (e) { log({ event: 'skills-unavailable', why: e.message }); loaded = { repertoire: buildRepertoire([]), texts: new Map(), problem: e.message }; }
    const { repertoire, texts } = loaded;
    for (const r of repertoire.rejected) log({ event: 'skill-rejected', name: r.name, why: r.reason });

    // `chosen` is a play_skill call a model agent already made (the computer harness asks once).
    const m = chosen ? (c => c.skill ? { ...c, how: 'model' } : null)(playSkill(repertoire, chosen)) : await chooseSkill({ goal, repertoire, models, log, counter });
    log({ event: 'choice', how: m?.how ?? 'none', skill: m?.skill.name ?? null, args: m?.args ?? null });
    let executed = [], final, done = false, fellBack = null;
    const stalls = createStalls();
    if (m) {
        const r = await replay({ skill: m.skill, args: m.args, repertoire, eye, budget, log, verifyTarget, stalls });
        executed = r.steps;
        if (r.ok) { done = true; final = fill1(r.final, m.args); }
        else {
            fellBack = r.at;
            log({ event: 'fallback', from: r.at + 1, why: r.why });
            const rest = m.skill.steps.slice(r.at).map(s => JSON.stringify(s.args.action) + (s.args.target ? ` on ${s.args.target.role ?? ''} "${s.args.target.name}"` : '')).join('; ');
            const p = await plan({ goal, eye, computer, models, budget, log, counter, hint: rest, verifyTarget, stalls });
            done = p.done; final = p.final;
            executed = [...executed, ...parameterize(p.steps, m.args)];
        }
    } else {
        const p = await plan({ goal, eye, computer, models, budget, log, counter, verifyTarget, stalls });
        done = p.done; final = p.final; executed = p.steps;
    }

    // The target's verdict, when the eval gives one, is what says the goal was reached: the planner's claim alone
    // learns a failure cheaply and loses a run that reached the goal without claiming it.
    const verified = typeof verifyTarget === 'function' ? await verifyTarget().then((v) => v === true, () => false) : null;
    if (verified !== null) log({ event: 'verified', ok: verified, claimed: done });
    const learned = verified ?? done;
    if (learned && executed.length && !(m && fellBack === null)) {
        try { await distil({ dir, goal, m, executed, final, fellBack, texts, repertoire, log }); }
        catch (e) { log({ event: 'skill-not-written', why: e.message }); }
    }
    log({ event: 'usage', modelCalls: counter.calls, actions: counter.actions, observes: counter.observes, ms: Date.now() - started, replayed: !!m, fellBack: fellBack === null ? null : fellBack + 1 });
    return { done: learned, final: final === undefined ? undefined : String(final), steps: budget.n };
}
const fill1 = (text, args) => text === undefined ? undefined : String(text).replace(/\{([A-Za-z_]\w*)\}/g, (all, k) => args[k] !== undefined ? String(args[k]) : all);

/**
 * Write what the run learned: the chosen skill patched (the steps that held and the planner's after them, its args'
 * values kept as `{arg}`), or a new skill of the run's literal steps. A new skill takes no args: a model gives a skill
 * args only through play_skill, and a later patch keeps them.
 */
async function distil({ dir, goal, m, executed, final, fellBack, texts, repertoire, log }) {
    const read = executed.find(s => s.readFromScreen);
    if (read) throw Error(`the step types "${read.action.text}", which the screen showed before it: a replay for another goal would type the same value`);
    if (m) {
        const doc = skillDoc({ about: m.skill.about, steps: executed, final: m.skill.reply ?? (final === undefined ? undefined : String(final).replace(/[{}]/g, '')) });
        if (await admitted(dir, m.skill.name, doc, repertoire)) {
            const file = await writeSkill(dir, m.skill.name, doc, texts.get(m.skill.name) ?? '');
            log({ event: 'skill-patched', name: m.skill.name, file, from: fellBack === null ? null : fellBack + 1 });
            return;
        }
    }
    const steps = m ? fill(executed.map(s => JSON.parse(JSON.stringify(s))), m.args) : executed;
    let name = slug(goal);
    for (let k = 2; texts.has(name); k++) name = `${slug(goal)}-${k}`;
    const doc = skillDoc({ about: `Distilled from a computer-use run of "${goal.slice(0, 200)}".`, steps, final: final === undefined ? undefined : String(final).replace(/[{}]/g, '') });
    if (!(await admitted(dir, name, doc, repertoire))) throw Error('the skill is not admitted');
    const file = await writeSkill(dir, name, doc);
    log({ event: 'skill-written', name, file, steps: steps.length });
}

/** Whether the repertoire with `doc` as skill `name` admits every skill it admitted before, and this one. */
async function admitted(dir, name, doc, repertoire) {
    let skill;
    try { skill = readSkill(clean(doc), { address: path.join(dir, name) }); } catch { return false; }
    const others = repertoire.skills.filter(s => s.name !== name);
    const rep = buildRepertoire([...others, skill].map(s => ({ skill: s })));
    return rep.rejected.length === 0;
}
