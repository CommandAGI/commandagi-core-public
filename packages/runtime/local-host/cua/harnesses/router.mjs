/**
 * The router harness: each step routes one intent to the channel that does it best, not always to pixels.
 *
 *   observe → plan (text model: grounded intents) → enumerate (intent × legal channel) → choose (LLM or Jev)
 *           → guard (freshness, identity, scope) → execute → verify (re-read the state, never the receipt) → again
 *
 * Channels: `gui` (the driver's click/type/key on pixels), `a11y` (the driver's `press`/`set_text` on an accessibility
 * element), `dom` (computer.browser over CDP), `shell`
 * (computer.shell), `file` (a write through a fixed shell template, its bytes read back by the verifier) and `vision`
 * (a vision model points at a described target when nothing structured names it). Two variants differ only in the
 * chooser: `router-llm` asks the text model, `router-jev` asks a decision model (`--decision`) one `choice` over the
 * routes, or one yes or no question a route when the model takes no `choice` (Respan's spans).
 *
 * After ZJU-REAL/CUA-JEV (https://github.com/ZJU-REAL/CUA-JEV, Apache-2.0, Copyright 2026 CUA-JEV contributors):
 * the observe / candidate / guard / verify loop and the intent × channel action space are its design. This file
 * copies none of its code; it is written for this repository's computer contract.
 */
import { targetHolds, targetRefused, windowPattern } from '../reliability.mjs';

import { unescapeXml } from '../../../../domain/world/xml.js';

const MAX_ITEMS = 140;
const MAX_TEXT = 1800;
const MAX_DOM = 120;
/** A decision older than this is re-grounded on a fresh observation before it may execute. */
const FRESH_MS = 20000;
/** Shell text the guard never runs, whoever proposed it. */
const DENIED = /\b(sudo|su|rm\s+-[a-z]*r|mkfs|dd\s+if=|shutdown|reboot|poweroff|kill\s+-9\s+1\b|chmod\s+-R|chown\s+-R|curl[^|]*\|\s*(ba)?sh|wget[^|]*\|\s*(ba)?sh|:\(\)\s*\{)|>\s*\/dev\/sd|\/etc\/(passwd|shadow|sudoers)/;

// ─── observation ───────────────────────────────────────────────────────────────────────────────────────────────

const lc = s => String(s ?? '').toLowerCase();
const center = box => Array.isArray(box) && box.length === 4 ? { x: Math.round(box[0] + box[2] / 2), y: Math.round(box[1] + box[3] / 2) } : null;

/** The browser's DOM → a short list of actionable elements, each with a CSS selector the dom channel can use. */
export function domItems(dom) {
    if (!dom) return [];
    if (Array.isArray(dom)) return dom.slice(0, MAX_DOM).map((e, i) => ({ ref: `d${i}`, ...pickDom(e) })).filter(e => e.selector);
    if (Array.isArray(dom.items)) return domItems(dom.items);
    if (typeof dom !== 'string') return [];
    const out = [];
    // A control is not a tag: a real page draws its buttons and drop zones as divs with a `role` or an
    // `aria-label`, and a reader that names only <button> and <a> misses the very element the task is about.
    const tag = /<([a-zA-Z][\w-]*)\b([^>]*)>([^<]{0,80})/g;
    let m;
    while ((m = tag.exec(dom)) && out.length < MAX_DOM) {
        const [, name, attrs, inner] = m;
        const attr = k => { const value = (attrs.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`, 'i')) ?? attrs.match(new RegExp(`\\b${k}\\s*=\\s*'([^']*)'`, 'i')))?.[1]; return value === undefined ? undefined : unescapeXml(value); };
        const id = attr('id'), nm = attr('name'), type = attr('type'), href = attr('href'), value = attr('value'), ph = attr('placeholder'), aria = attr('aria-label'), role = attr('role'), dt = attr('data-testid');
        const tagName = name.toLowerCase();
        if (tagName === 'label' || !(CONTROL_TAGS.has(tagName) || role || aria)) continue;
        const selector = id ? `#${cssEscape(id)}` : dt ? `[data-testid=${cssString(dt)}]` : nm ? `${tagName}[name=${cssString(nm)}]${/^(radio|checkbox)$/i.test(type ?? '') && value !== undefined ? `[value=${cssString(value)}]` : ''}` : href && tagName === 'a' ? `a[href=${cssString(href)}]` : null;
        if (!selector) continue;
        out.push({ ref: `d${out.length}`, tag: tagName, ...(role ? { role } : {}), selector, ...(type ? { type } : {}), name: (aria ?? inner.trim()) || ph || nm || value || '', ...(value !== undefined && tagName !== 'button' ? { value } : {}) });
    }
    return out;
}
const cssEscape = s => String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
/** The tags that are controls whatever their attributes; every other element needs a `role` or an `aria-label`. */
const CONTROL_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary', 'option']);
const cssString = s => `"${String(s).replace(/["\\\n\r\f]/g, c => c === '"' || c === '\\' ? `\\${c}` : `\\${c.charCodeAt(0).toString(16)} `)}"`;
function pickDom(e) {
    const selector = e.selector ?? (e.id ? `#${cssEscape(e.id)}` : e.name && e.tag ? `${e.tag}[name=${cssString(e.name)}]` : null);
    return { tag: e.tag ?? e.role, selector, name: e.label ?? e.text ?? e.name ?? '', ...(e.type ? { type: e.type } : {}), ...(e.value !== undefined ? { value: e.value } : {}), ...(e.box ? { box: e.box } : {}) };
}

/** Read the computer once: the screen's items and text, the browser's URL and DOM, which channels are open. */
export async function observe(computer, seq) {
    const t0 = Date.now();
    const [screen, dom] = await Promise.all([
        computer.observe().catch(e => ({ items: [], text: '', error: e.message })),
        computer.browser ? computer.browser.dom().catch(() => null) : null
    ]);
    const url = screen.url ?? null;
    const items = (screen.items ?? []).filter(i => i && i.box && i.box[2] > 0 && i.box[3] > 0 && (i.actions?.length || i.value || /button|entry|text|check|radio|menu|link|combo|list item|tab|slider|canvas|drawing|terminal|toggle|frame|dialog|label|heading/i.test(i.role ?? '')) && !/^(filler|panel|section|generic|document web)$/i.test(i.role ?? '')).slice(0, MAX_ITEMS);
    // A page element's place on the frame: what a drag from it needs, and what the accessibility tree does not give a
    // div the page drew as a button. The page answers in screen pixels; the frame is the screen scaled (toFrame).
    const parsed = domItems(dom);
    if (parsed.length && computer.browser?.boxes) {
        const seen = await computer.browser.boxes(parsed.map(d => d.selector)).catch(() => null);
        if (seen?.boxes && seen.screen?.[0] && seen.screen?.[1]) {
            const shot = await computer.screenshot();
            const sx = shot.width / seen.screen[0], sy = shot.height / seen.screen[1];
            for (const d of parsed) {
                const b = seen.boxes[d.selector];
                if (b) d.box = [Math.round(b[0] * sx), Math.round(b[1] * sy), Math.round(b[2] * sx), Math.round(b[3] * sy)];
            }
        }
    }
    const obs = { id: `o${seq}`, at: Date.now(), ms: Date.now() - t0, window: screen.window ?? null, url, items, text: String(screen.text ?? '').slice(0, MAX_TEXT), dom: parsed, channels: { gui: true, dom: !!computer.browser, shell: !!computer.shell, file: !!computer.shell } };
    obs.print = fingerprint(obs);
    return obs;
}
/** What the verifier compares: names, values, the URL and the visible text, nothing positional. */
export function fingerprint(obs) {
    return JSON.stringify([obs.window, obs.url, obs.items.map(i => [i.role, i.name, i.value]), obs.dom.map(d => [d.selector, d.value]), obs.text]);
}

/** The observation as the planner reads it. */
function brief(obs) {
    const lines = [`window: ${JSON.stringify(obs.window)}`];
    if (obs.url) lines.push(`url: ${obs.url}`);
    lines.push(`channels: ${Object.entries(obs.channels).filter(([, v]) => v).map(([k]) => k).join(', ')}`);
    lines.push('screen items (ref role "name" =value [x,y,w,h]):');
    for (const i of obs.items) lines.push(`  ${i.id} ${i.role ?? ''} ${JSON.stringify(i.name ?? '')}${i.value !== undefined && i.value !== '' ? ` =${JSON.stringify(String(i.value).slice(0, 60))}` : ''} ${JSON.stringify(i.box ?? null)}`);
    if (obs.dom.length) {
        lines.push('page elements (ref tag "name" =value):');
        for (const d of obs.dom) lines.push(`  ${d.ref} ${d.tag}${d.type ? `[${d.type}]` : ''} ${JSON.stringify(d.name ?? '')}${d.value !== undefined ? ` =${JSON.stringify(String(d.value).slice(0, 60))}` : ''}`);
    }
    if (obs.text) lines.push(`visible text:\n${obs.text}`);
    return lines.join('\n');
}

// ─── planning: grounded intents ────────────────────────────────────────────────────────────────────────────────

const PLAN_RULES = `You plan computer-use steps. Answer with one JSON object only:
{"done": bool, "final": string|null, "steps": [ {"do": ..., ...}, ... ], "then_done": bool}
"steps" are the next intents in order (1 to 8). Plan several only when the screen already shows every target
(a form's fields, a dialog). Each step is one of:
  {"do":"click", "target": REF, "expect": TEXT?}           press a button, link, menu, item; "double": true for a double click
  {"do":"type", "target": REF, "text": TEXT}               replace a field's whole value with TEXT
  {"do":"key", "key": "ctrl+s"|"enter"|..., "target": REF?} a key or combo, focused on target first if given
  {"do":"scroll", "target": REF, "dy": N}                  N wheel notches, positive is down
  {"do":"drag", "target": REF, "to": REF, "from_frac": [fx,fy]?, "to_frac": [fx,fy]?, "hold": bool?}
                                                           fractions place the points inside the boxes; hold = press, move, release
  {"do":"click", "target": REF, "mods": "shift"}           a click with modifiers
  {"do":"navigate", "url": URL}                            open a URL in the browser tab
  {"do":"run", "command": SHELL, "expect": TEXT?}          run a command in the task's terminal
  {"do":"write_file", "path": ABSOLUTE_PATH, "text": TEXT} create or replace a file with exactly TEXT
  {"do":"wait", "ms": N}                                   wait for something to appear
REF is a screen item id or a page element ref from the observation, or "see: <short visual description>" when
nothing listed names the target (a vision model then points at it). Do not substitute a window or frame for a
region inside it that the observation does not name; use "see:" for that region, including drags.
For a visual drag without "to", vision finds the left and right edges inside that region.
"expect" is short text that should be visible
afterwards. Set "then_done": true when these steps finish the task. Set "done": true only when the observation shows
the task is finished; put the answer to a question in "final". Never repeat a step the history shows verified.`;

export async function plan({ goal, obs, history, models, log }) {
    const user = `Task: ${goal}\n\nHistory (latest last):\n${history.slice(-14).map(h => `- ${h}`).join('\n') || '- (none)'}\n\nObservation ${obs.id}:\n${brief(obs)}`;
    const said = await textOf(models.text([{ role: 'system', content: PLAN_RULES }, { role: 'user', content: user }], { json: true, maxTokens: 900, thinking: false }));
    const p = parseJson(said);
    log?.({ kind: 'plan', obs: obs.id, done: !!p?.done, steps: p?.steps?.length ?? 0, raw: p ? undefined : String(said).slice(0, 300) });
    if (!p) return { done: false, steps: [], error: 'unparsable plan' };
    return { done: !!p.done, final: p.final ?? undefined, steps: Array.isArray(p.steps) ? p.steps.slice(0, 8) : [], thenDone: !!p.then_done };
}

// ─── candidates: intent × legal channel ────────────────────────────────────────────────────────────────────────

/** A ref → what it names in this observation: a screen item, a page element, or both (the same control by name). */
export function resolve(ref, obs) {
    if (typeof ref !== 'string') return null;
    if (/^see:/i.test(ref)) return { visual: ref.slice(4).trim() };
    const item = obs.items.find(i => String(i.id) === ref);
    const el = obs.dom.find(d => d.ref === ref || d.selector === ref);
    const name = lc((item ?? el)?.name).trim();
    const twinEl = el ?? (item && name ? obs.dom.find(d => lc(d.name).trim() === name) : null);
    const twinItem = item ?? (el && name ? obs.items.find(i => lc(i.name).trim() === name && i.box) : null);
    if (!twinItem && !twinEl) return null;
    return { item: twinItem ?? null, el: twinEl ?? null };
}

/** Every legal (intent, channel) pair for one planned step. A channel is offered only when it can really execute. */
export function enumerate(step, obs) {
    const out = [];
    const add = (channel, about, args) => out.push({ id: `${channel}_${out.length}`, channel, about, do: step.do, args, step, obs: obs.id, label: (t?.item ?? t?.el)?.name });
    const t = resolve(step.target, obs);
    const to = step.to ? resolve(step.to, obs) : null;
    switch (step.do) {
        case 'click':
            if (t?.el && obs.channels.dom && !step.mods && !step.double) add('dom', `click ${t.el.selector} in the page`, { selector: t.el.selector });
            // Activating an entry is not focusing it for the following keyboard or clipboard operation.
            if (t?.item && pressable(t.item) && !editable(t.item) && !step.mods && !step.double) add('a11y', `press "${t.item.name ?? t.item.id}" through the accessibility tree`, { element: t.item.id, name: t.item.name });
            if (t?.item?.box) add('gui', `click "${t.item.name ?? t.item.id}" at its box`, { at: center(t.item.box), box: t.item.box });
            if (t?.visual) add('vision', `find "${t.visual}" by sight and click it`, { see: t.visual });
            break;
        case 'type':
            if (typeof step.text !== 'string') break;
            if (t?.el && obs.channels.dom) add('dom', `fill ${t.el.selector} with the text`, { selector: t.el.selector, text: step.text });
            if (t?.item && editable(t.item)) add('a11y', `set the text of "${t.item.name ?? t.item.id}" through the accessibility tree`, { element: t.item.id, name: t.item.name, text: step.text });
            if (t?.item?.box) add('gui', `click "${t.item.name ?? t.item.id}", select all, type`, { at: center(t.item.box), box: t.item.box, text: step.text, itemId: t.item.id });
            if (t?.visual) add('vision', `find "${t.visual}" by sight, click, type`, { see: t.visual, text: step.text });
            if (!step.target) add('gui', 'type into the focused control', { text: step.text });
            break;
        case 'key':
            if (typeof step.key !== 'string') break;
            add('gui', `press ${step.key}`, { key: step.key, ...(t?.item?.box ? { at: center(t.item.box) } : {}) });
            break;
        case 'scroll':
            if (t?.item?.box) add('gui', 'scroll over the box', { at: center(t.item.box), dy: Number(step.dy) || 3 });
            else if (t?.visual) add('vision', `scroll over "${t.visual}"`, { see: t.visual, dy: Number(step.dy) || 3 });
            if (t?.el && obs.channels.dom) add('dom', `scroll ${t.el.selector} into view`, { selector: t.el.selector, scroll: true });
            break;
        case 'drag': {
            // The source is a screen item or a page element with a box on the frame; the destination is either.
            const from = t?.item?.box ?? t?.el?.box;
            if (t?.visual || (from && to?.visual)) {
                add('vision', 'ground the visual drag endpoints by sight', { ...(t.visual ? { see: t.visual } : { from: center(from) }), ...(to?.visual ? { toSee: to.visual } : {}), ...(to?.item?.box ? { to: center(to.item.box) } : {}), hold: !!step.hold });
                break;
            }
            const a = from, b = (to?.item?.box ?? to?.el?.box) ?? a;
            if (a && b) {
                const f = step.from_frac ?? (step.to ? [0.5, 0.5] : [0.1, 0.5]), g = step.to_frac ?? (step.to ? [0.5, 0.5] : [0.9, 0.5]);
                const p = { x: Math.round(a[0] + a[2] * f[0]), y: Math.round(a[1] + a[3] * f[1]) }, q = { x: Math.round(b[0] + b[2] * g[0]), y: Math.round(b[1] + b[3] * g[1]) };
                add('gui', `${step.hold ? 'press, move, release' : 'drag'} from (${p.x},${p.y}) to (${q.x},${q.y})`, { from: p, to: q, hold: !!step.hold });
            }
            else if (t?.visual && (!step.to || to?.visual)) {
                add('vision', `find endpoints in "${t.visual}" and drag`, { see: t.visual, toSee: to?.visual ?? t.visual, fromFrac: step.from_frac ?? (step.to ? [0.5, 0.5] : [0.1, 0.5]), toFrac: step.to_frac ?? (step.to ? [0.5, 0.5] : [0.9, 0.5]), hold: !!step.hold });
            }
            break;
        }
        case 'navigate':
            if (typeof step.url !== 'string') break;
            if (obs.channels.dom) add('dom', `go to ${step.url}`, { url: step.url });
            break;
        case 'run':
            if (typeof step.command !== 'string') break;
            if (obs.channels.shell) add('shell', 'run it in the task shell and read its output', { command: step.command });
            {
                const term = obs.items.find(i => /terminal/i.test(`${i.role} ${i.name}`) && i.box);
                if (term) add('gui', 'type it into the terminal window and press enter', { at: center(term.box), text: step.command, enter: true });
            }
            break;
        case 'write_file':
            if (typeof step.path !== 'string' || typeof step.text !== 'string') break;
            if (obs.channels.file) add('file', `write ${step.path}`, { path: step.path, text: step.text });
            break;
        case 'wait':
            add('gui', 'wait', { ms: Math.min(5000, Number(step.ms) || 800) });
            break;
    }
    return out;
}

const pressable = i => Array.isArray(i.actions) && i.actions.some(a => /^(click|press|activate|toggle|jump)$/i.test(a));
const editable = i => /entry|text|password|search|spin/i.test(i.role ?? '') && !/terminal/i.test(i.role ?? '');

// ─── choosers ──────────────────────────────────────────────────────────────────────────────────────────────────

const CHOOSE_INSTRUCTIONS = 'Choose the route that will most surely and quickly carry out the intent on this computer. Prefer a structured route (page DOM, accessibility element, shell, file write) to pixels when both do the same thing; prefer pixels when the effect must be a real pointer or keyboard event on a window. Never choose a route that failed before.';

function stateFor(goal, step, candidates, obs, failed) {
    return { task: goal, intent: step, window: obs.window, url: obs.url, routes: candidates.map(c => ({ id: c.id, channel: c.channel, does: c.about })), failed_before: failed };
}

/** A `decide` answer unwrapped to its answers: { answers: { answers: { <name>: … } } } → { <name>: … }. */
const answersOf = r => {
    let a = r;
    while (a && typeof a.answers === 'object' && a.answers) a = a.answers;
    return a && typeof a === 'object' ? a : {};
};

/**
 * One yes or no question a route, for a model that takes no `choice` (Respan's spans; `models.takes`): `noul` is the
 * write every decision model of the table answered. The surest yes wins, and its probabilities are the answer's.
 */
async function surestRoute(state, candidates, models) {
    const asked = await Promise.all(candidates.slice(0, 255).map(async (c, i) => {
        const name = `route${i}`; // a question name is letters and digits: a route id (`gui:d0`) is neither
        const instructions = `${CHOOSE_INSTRUCTIONS}\nThe route to judge: ${c.channel}: ${c.about}. Would choosing it carry this intent out on this computer now?`;
        const a = answersOf(await models.decide(state, { [name]: { type: 'noul', instructions } }))[name];
        if (typeof a?.probability !== 'number') throw Error(`no probability that route ${c.id} carries the intent out`);
        return { id: c.id, probability: a.probability };
    }));
    asked.sort((x, y) => y.probability - x.probability || candidates.findIndex(c => c.id === x.id) - candidates.findIndex(c => c.id === y.id));
    return { id: asked[0].id, probabilities: Object.fromEntries(asked.map(a => [a.id, a.probability])), by: 'jev' };
}

export const choosers = {
    async llm({ goal, step, candidates, obs, failed, models }) {
        const said = await textOf(models.text([
            { role: 'system', content: `${CHOOSE_INSTRUCTIONS} Answer with JSON only: {"choice": "<route id>"}` },
            { role: 'user', content: JSON.stringify(stateFor(goal, step, candidates, obs, failed)) }
        ], { json: true, maxTokens: 60, thinking: false }));
        const id = parseJson(said)?.choice;
        return { id, by: 'llm' };
    },
    async jev({ goal, step, candidates, obs, failed, models }) {
        const state = stateFor(goal, step, candidates, obs, failed);
        if (models.takes && !models.takes.includes('choice')) return surestRoute(state, candidates, models);
        const criteria = Object.fromEntries(candidates.map(c => [c.id, `${c.channel}: ${c.about}`]));
        const answer = await models.decide(state, { route: { type: 'choice', instructions: CHOOSE_INSTRUCTIONS, criteria } });
        const a = answersOf(answer).route;
        return { id: a?.choice ?? a?.value, probabilities: a?.probabilities, by: 'jev' };
    }
};

// ─── guard ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Fail closed: the choice names one offered candidate, its observation is the latest and fresh, it stays in scope. */
export function guard(candidate, { offered, obs, now = Date.now(), roots = [] }) {
    if (!candidate || offered.filter(c => c.id === candidate.id).length !== 1) return 'the choice is not one offered route';
    if (candidate.obs !== obs.id) return 'the route was built on an older observation';
    if (now - obs.at > FRESH_MS) return 'the observation is stale';
    const a = candidate.args;
    const command = candidate.step?.do === 'run' ? candidate.step.command : a.command;
    if (command !== undefined && DENIED.test(command)) return 'the command is outside what this harness runs';
    if (a.path !== undefined) {
        const p = String(a.path);
        if (!p.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(p) || /[\0\n]/.test(p)) return 'the path is not a plain absolute path';
        if (roots.length && !roots.some(r => p === r || p.startsWith(r.endsWith('/') ? r : `${r}/`))) return `the path is outside ${roots.join(', ')}`;
    }
    if (a.url !== undefined && !/^(https?|file):\/\//i.test(a.url)) return 'the URL is not http, https or file';
    return null;
}

// ─── execution ─────────────────────────────────────────────────────────────────────────────────────────────────

const sh1 = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function execute(c, { computer, models, log, window = null }) {
    const a = c.args;
    const w = window ? { window } : {};
    const act = (actions, o = {}) => computer.act(actions, { fast: true, screenshot: false, ...o });
    switch (c.channel) {
        case 'dom': {
            const b = computer.browser;
            if (a.url) return b.goto(a.url);
            if (a.text !== undefined) return b.fill(a.selector, a.text);
            if (a.scroll) return b.scroll(a.selector);
            return b.click(a.selector);
        }
        case 'a11y':
            // The focus guard: the element action names the window the observation showed, so a focus change since then
            // refuses it instead of pressing the same place in another window.
            return ok(await computer.act({ verb: a.text !== undefined ? 'set_text' : 'press', element: a.element, ...(a.text !== undefined ? { text: a.text } : {}), ...w }));
        case 'shell':
            return computer.shell.run(a.command);
        case 'file': {
            const b64 = Buffer.from(a.text, 'utf8').toString('base64');
            return computer.shell.run(`mkdir -p ${sh1(a.path.replace(/\/[^/]*$/, '') || '/')} && printf %s ${sh1(b64)} | base64 -d > ${sh1(a.path)}`);
        }
        case 'vision': {
            if (c.do === 'drag') {
                const from = a.from ?? await locate(a.toSee || a.to ? a.see : `inside ${a.see}, near its left edge`, { computer, models, log });
                const to = a.to ?? await locate(a.toSee ?? `inside ${a.see}, near its right edge`, { computer, models, log });
                if (!from || !to) throw Error(`the vision model did not find both drag endpoints of "${a.see ?? a.toSee}"`);
                return gui({ ...a, from, to }, c.do, act, w);
            }
            const at = await locate(a.see, { computer, models, log });
            if (!at) throw Error(`the vision model did not find "${a.see}"`);
            return gui({ ...a, at }, c.do, act, w);
        }
        default:
            return gui(a, c.do, act, w);
    }
}

/** The driver's answer is a receipt: an error in it fails the step, its success proves nothing. */
function ok(r) {
    const bad = r?.status === 'error' ? r : r?.steps?.find(x => x?.status === 'error');
    if (bad) throw Error(bad.error ?? 'the driver refused the action');
    return r;
}

async function gui(a, kind, actRaw, w = {}) {
    const act = async (...x) => ok(await actRaw(...x));
    if (a.ms !== undefined) return act([{ verb: 'wait', ms: a.ms }]);
    if (kind === 'drag') return a.hold
        ? act([{ verb: 'mouse_down', ...a.from, ...w }, { verb: 'move', ...a.to, ...w }, { verb: 'mouse_up', ...w }])
        : act([{ verb: 'drag', x: a.from.x, y: a.from.y, toX: a.to.x, toY: a.to.y, ...w }]);
    if (kind === 'scroll') return act([{ verb: 'scroll', ...a.at, dy: a.dy, ...w }]);
    if (kind === 'key') return act([...(a.at ? [{ verb: 'click', ...a.at, ...w }] : []), { verb: 'key', key: a.key, ...w }]);
    if (kind === 'type' || kind === 'run') return act([
        ...(a.at ? [{ verb: kind === 'type' ? 'triple_click' : 'click', ...a.at, ...w }] : []),
        ...(kind === 'type' && a.at ? [{ verb: 'key', key: 'ctrl+a', ...w }] : []),
        { verb: 'type', text: a.text, ...w },
        ...(a.enter ? [{ verb: 'key', key: 'enter', ...w }] : [])
    ]);
    const s = a.step ?? {};
    return act([{ verb: s.double ? 'double_click' : 'click', ...a.at, ...(s.mods ? { mods: s.mods } : {}), ...w }]);
}

/** Normalized vision points are converted here; the driver receives frame pixels only. */
async function locate(what, { computer, models, log }) {
    const shot = await computer.screenshot();
    const said = await textOf(models.vision([{ role: 'user', content: [
        { type: 'text', text: `Give the point for: ${what}. Use normalized coordinates from 0 to 1000 on BOTH axes: (0,0) is the image's top left and (1000,1000) is its bottom right. Answer with JSON only: {"x": int, "y": int} or {"x": null} if it is not visible.` },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${shot.png}` } }
    ] }], { json: true, maxTokens: 60, temperature: 0 }));
    const p = parseJson(said);
    log?.({ kind: 'locate', what, at: p });
    return [p?.x, p?.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1000)
        ? { x: Math.min(shot.width - 1, Math.round(p.x * shot.width / 1000)), y: Math.min(shot.height - 1, Math.round(p.y * shot.height / 1000)) } : null;
}

// ─── verification ──────────────────────────────────────────────────────────────────────────────────────────────

/** Check the state after a step by reading it again. → { ok: true|false|null, why, obs } (null: nothing to read). */
export async function verify(c, receipt, { computer, before, seq }) {
    const s = c.step, a = c.args;
    if (c.channel === 'file') {
        const r = await computer.shell.run(`base64 -w0 ${sh1(a.path)}`);
        const ok = r.code === 0 && String(r.out).trim() === Buffer.from(a.text, 'utf8').toString('base64');
        return { ok, why: ok ? 'the file reads back byte for byte' : 'the file does not read back as written' };
    }
    const after = await observe(computer, seq);
    const seen = haystack(after);
    if (c.channel === 'shell') {
        const out = String(receipt?.out ?? '');
        // The command's own output is the state read; its exit code alone is only a receipt.
        const ok = receipt?.code !== 0 ? false : s.expect ? lc(out).includes(lc(s.expect)) || null : null;
        return { ok, why: `exit ${receipt?.code}; output ${JSON.stringify(out.slice(0, 400))}`, obs: after, out };
    }
    if (s.do === 'navigate') {
        const ok = !!after.url && lc(after.url).startsWith(lc(a.url).replace(/\/$/, ''));
        return { ok, why: `the tab is at ${after.url}`, obs: after };
    }
    if (s.do === 'type') {
        const value = valueAfter(c, after);
        if (value !== undefined && value !== null) {
            const ok = String(value) === s.text;
            return { ok, why: ok ? 'the field holds the text' : `the field holds ${JSON.stringify(String(value).slice(0, 80))}`, obs: after };
        }
        return { ok: seen.includes(lc(s.text)) ? true : null, why: 'the field value is not readable; looked for the text on screen', obs: after };
    }
    if (s.expect) {
        const ok = seen.includes(lc(s.expect));
        return { ok: ok || null, why: ok ? `"${s.expect}" is on screen` : `"${s.expect}" is not on screen yet`, obs: after };
    }
    return { ok: after.print !== before.print ? true : null, why: after.print !== before.print ? 'the screen changed' : 'no readable change (pointer effects may leave none)', obs: after };
}
/** The field the step typed into, found again in the new observation by its selector or name (ids may be re-issued). */
function valueAfter(c, after) {
    const a = c.args, name = lc(a.name ?? resolveName(c)).trim();
    const field = a.selector && after.dom.find(d => d.selector === a.selector);
    if (field?.value !== undefined) return field.value;
    const item = after.items.find(i => String(i.id) === String(a.element ?? a.itemId)) ?? (name ? after.items.find(i => lc(i.name).trim() === name && editable(i)) : null);
    if (item?.value !== undefined) return item.value;
    if (a.selector && name) { const twin = after.items.find(i => lc(i.name).trim() === name && editable(i)); if (twin?.value !== undefined) return twin.value; }
    return undefined;
}
const resolveName = c => c.label ?? '';
const haystack = o => lc([o.window, o.url, o.text, ...o.items.flatMap(i => [i.name, i.value]), ...o.dom.flatMap(d => [d.name, d.value])].join('\n'));

// ─── the loop ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The router loop. `chooser`: 'llm' or 'jev'. */
export async function route({ goal, computer, models, limits = {}, log = () => {}, chooser = 'llm', roots, verifyTarget }) {
    const maxSteps = limits.steps ?? 30, deadline = Date.now() + 1000 * (limits.seconds ?? 300);
    const allowed = roots ?? limits.roots ?? [process.env.HOME, '/tmp'].filter(Boolean);
    const history = [];
    const remembered = new Map(); // intent kind + channel set → a channel that verified, so the chooser is asked once
    const tally = {};
    let seq = 0, steps = 0, refusedDone = 0, obs = await observe(computer, seq++);
    let queue = [], thenDone = false, final;
    while (steps < maxSteps && Date.now() < deadline) {
        if (!queue.length) {
            // The end of the task is the target's to say: a planner's "done" is a claim the target can refuse.
            if (thenDone) {
                if ((await targetHolds(verifyTarget)) === false) {
                    history.push(targetRefused);
                    if (++refusedDone >= 3) break;
                    thenDone = false;
                    final = undefined;
                    continue;
                }
                return finish(true);
            }
            const p = await plan({ goal, obs, history, models, log });
            if (p.done) {
                if ((await targetHolds(verifyTarget)) === false) {
                    history.push(targetRefused);
                    if (++refusedDone >= 3) break;
                    continue;
                }
                final = p.final;
                return finish(true);
            }
            if (!p.steps.length) { history.push(`plan failed: ${p.error ?? 'no steps'}`); if (history.filter(h => h.startsWith('plan failed')).length > 2) break; continue; }
            queue = p.steps; thenDone = p.thenDone; final = p.final;
        }
        const step = queue.shift();
        if (obs.at < Date.now() - FRESH_MS) obs = await observe(computer, seq++);
        let offered = enumerate(step, obs);
        if (!offered.length) {
            history.push(`not executable here: ${JSON.stringify(step)} (its target is not in observation ${obs.id})`);
            log({ kind: 'unroutable', step });
            queue = []; thenDone = false;
            continue;
        }
        const failed = [];
        let verified = false;
        while (offered.length && !verified && steps < maxSteps) {
            const key = `${step.do}|${offered.map(c => c.channel).sort().join(',')}`;
            let pick;
            const t0 = Date.now();
            if (offered.length === 1) pick = { id: offered[0].id, by: 'only' };
            else if (remembered.has(key) && offered.some(c => c.channel === remembered.get(key))) pick = { id: offered.find(c => c.channel === remembered.get(key)).id, by: 'remembered' };
            else {
                try { pick = await choosers[chooser]({ goal, step, candidates: offered, obs, failed, models }); }
                catch (e) { pick = { id: null, by: chooser, error: e.message }; }
                if (!offered.some(c => c.id === pick.id)) { log({ kind: 'choice-invalid', got: pick }); pick = { id: offered[0].id, by: 'fallback' }; }
            }
            const c = offered.find(x => x.id === pick.id);
            log({ kind: 'choice', step: step.do, offered: offered.map(x => x.id), pick: c.id, by: pick.by, ms: Date.now() - t0, ...(pick.probabilities ? { probabilities: pick.probabilities } : {}) });
            const refused = guard(c, { offered, obs, roots: allowed });
            if (refused) {
                log({ kind: 'guard', pick: c.id, refused });
                if (refused.includes('observation')) { obs = await observe(computer, seq++); offered = enumerate(step, obs); continue; }
                failed.push(`${c.channel}: refused, ${refused}`);
                offered = offered.filter(x => x.id !== c.id);
                continue;
            }
            steps++;
            tally[c.channel] = (tally[c.channel] ?? 0) + 1;
            const t1 = Date.now();
            let receipt, error;
            try { receipt = await execute({ ...c, args: { ...c.args, step } }, { computer, models, log, window: windowPattern(obs) }); }
            catch (e) { error = e.message; }
            const v = error ? { ok: false, why: `failed: ${error}` } : await verify(c, receipt, { computer, before: obs, seq: seq++ });
            log({ kind: 'step', n: steps, channel: c.channel, do: step.do, ok: v.ok, why: v.why, ms: Date.now() - t1 });
            if (v.obs) obs = v.obs; else obs = await observe(computer, seq++);
            if (v.ok === false) {
                failed.push(`${c.channel}: ${v.why}`);
                if (remembered.get(key) === c.channel) remembered.delete(key);
                offered = enumerate(step, obs).filter(x => !failed.some(f => f.startsWith(`${x.channel}:`)));
                continue;
            }
            verified = true;
            if (v.ok) remembered.set(key, c.channel);
            history.push(`${v.ok ? 'verified' : 'done, unverifiable'}: ${JSON.stringify(step)} via ${c.channel} (${v.why})`);
        }
        if (!verified) { history.push(`failed on every route: ${JSON.stringify(step)} (${failed.join('; ')})`); queue = []; thenDone = false; }
    }
    return finish(false);

    function finish(done) {
        log({ kind: 'channels', tally });
        return { done, ...(final ? { final } : {}), steps, channels: tally };
    }
}

// ─── helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

async function textOf(p) {
    const r = await p;
    if (typeof r === 'string') return r;
    return r?.text ?? r?.content ?? r?.choices?.[0]?.message?.content ?? '';
}
export function parseJson(s) {
    if (s && typeof s === 'object') return s;
    const t = String(s ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    try { return JSON.parse(t); }
    catch {
        const m = t.match(/\{[\s\S]*\}/);
        if (m) try { return JSON.parse(m[0]); } catch { /* fall through */ }
        return null;
    }
}

export const meta = { name: 'router', about: 'routes each intent to GUI, DOM, shell or file and verifies the state after it (after CUA-JEV)', models: ['text', 'decide', 'vision'] };
export const run = ctx => route({ ...ctx, chooser: 'llm' });
