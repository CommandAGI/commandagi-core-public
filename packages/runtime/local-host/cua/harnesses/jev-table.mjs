/**
 * jev-table: a computer-use harness where a classifier picks and code decides the facts. The design follows
 * awlevin/typesafe-computer-use (MIT, (c) 2026 Aaron Levin; https://github.com/awlevin/typesafe-computer-use); no code
 * of it is copied here.
 *
 * Each step:
 *   1. observe() gives the window's controls and text. Code numbers them into one table and adds the facts a model
 *      would otherwise have to work out: the focused field, the URL, the row a repeated label sits in, the actions a
 *      control offers, a toggle's state, whether a control will act or is on the screen (disabled, not shown), the
 *      window that covers a row, and the actions already tried on this same screen (each of which led back here).
 *   2. One Jev request answers typed choices: the action kind, the target item, and when needed the key, the site
 *      (route) and the drop target. Jev generates no text; its confidence is a number we can gate on. The questions
 *      are built to the chosen model's door (`models.decision.limits`): a state of text for a model that reads no
 *      fields, and the table in pages of at most its option limit — which page holds the item, then that page's rows
 *      — for a model that takes fewer options than the table has rows.
 *   3. Code acts. The next observation is the only witness of what the action did.
 *   4. The writer (models.text, DeepSeek) writes free text only: the text to type, a URL for `other`, and the final
 *      answer. When Jev stops (done, none, low confidence) or the screen stalls, the writer reads the screen and
 *      either answers or hands back one move as a focus; Jev then works on with the focus in its state.
 * The run stops on done, on low confidence after the hand-offs, on a stall after the hand-offs, and at the limits.
 *
 * jev-table-vision (./jev-table-vision.mjs) is the same loop; when the table is empty a vision model describes the
 * frame as a list of controls with their places, which becomes the table.
 */
import { targetHolds, windowPattern } from '../reliability.mjs';

export const MIN_CONFIDENCE = 0.4;
export const MAX_ITEMS = 250; // Jev takes at most 255 options in one Choice
const HANDOFFS = 3;
const MAX_STILL = 3; // actions in a row that left the screen as it was
const MAX_REPEATS = 2; // actions in a row already tried on this screen
const TEXT_CHUNK = 450; // the driver's `type` takes at most 500 characters

// Jev names its options by safe words (letters, digits, space, _ . -), so `shift+tab` is the option `shift-tab`.
const KEYS = {
    tab: 'Press Tab to move to the next field.',
    'shift-tab': 'Press Shift+Tab to move to the previous field.',
    'ctrl-a': 'Select all in the focused field or page.',
    'ctrl-c': 'Copy the selection.',
    'ctrl-v': 'Paste the clipboard into the focused field.',
    'ctrl-s': 'Save the current document (opens a save dialog when it has no file yet).',
    'alt-tab': 'Switch to the other window.',
    down: 'Arrow down (next option in an open list or menu).',
    up: 'Arrow up.',
    space: 'Press Space (toggles a focused checkbox or switch).',
    delete: 'Delete the selection.',
};
const KEY_CODES = Object.fromEntries(Object.keys(KEYS).map(k => [k, k.replace('shift-tab', 'shift+tab').replace('ctrl-', 'ctrl+').replace('alt-', 'alt+')]));

function kindCriteria({ drag, shift, browser }) {
    return {
        click_item: 'Click one of the items in the table (chosen in the item question).',
        double_click_item: 'Double-click one of the items (opens a file or a row; chosen in the item question).',
        triple_click_item: 'Triple-click one of the items: selects its whole line or paragraph, so a copy takes all of it (chosen in the item question).',
        ...(shift ? { shift_click_item: 'Hold Shift and click one of the items (chosen in the item question).' } : {}),
        ...(drag ? { drag_item: 'Drag with the left button held: from one item (the item question) onto another (the target question), or across one item from its left edge to its right edge when the target is the same item.' } : {}),
        type_text: 'Type free text from the goal into one field, chosen in the item question: an entry, text area, combo box or terminal that needs content. A writer composes the text. The harness clicks the field first when it does not hold the focus, so this is one step and one action.',
        press_enter: 'Press Return to submit the focused field, form or command.',
        press_escape: 'Press Escape to dismiss a popup, menu or dialog that is in the way.',
        press_key: 'Press another key or shortcut (chosen in the key question).',
        ...(browser ? { open_site: 'Show a website in the browser (the site question says which). The only way to go to an address.' } : {}),
        go_back: 'Go back to the previous page, as the browser Back button does.',
        scroll_down: 'Scroll down to reveal more of the page or list.',
        scroll_up: 'Scroll up.',
        wait: 'Nothing to do yet: the screen is still loading or something is about to appear.',
        done: 'The goal is already achieved on this screen.',
        none: 'Nothing on screen or in this list helps with the goal.',
    };
}

/** The URLs the goal names, as the site question's options beside `none` and `other`: Jev names them `site1…`, not by URL. */
export function goalSites(goal) {
    const urls = [...new Set(String(goal).match(/\b(?:https?:\/\/|file:\/\/)[^\s"'<>)]+/g) ?? [])].map(u => u.replace(/[.,;]+$/, ''));
    return urls.slice(0, 20).map((url, i) => ({ id: `site${i + 1}`, url }));
}

const center = b => [Math.round(b[0] + b[2] / 2), Math.round(b[1] + b[3] / 2)];
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const EDITABLE = /entry|text|edit|input|combo|search|terminal|password|spin/i;
/** The same roles anchored to the start of a role name: a signature line's role is a fact that must read exactly. */
const EDITABLE_ROLE = /^(entry|text|edit|input|combo|search|terminal|password|spin)/i;

/** OCR words → phrases: words on one line closer than a word height apart are one item (a label, a row's cell). */
export function ocrPhrases(words) {
    const out = [];
    for (const w of [...words].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])) {
        const cy = w.box[1] + w.box[3] / 2;
        const p = out.find(o => Math.abs(o.box[1] + o.box[3] / 2 - cy) < Math.max(o.box[3], w.box[3]) / 2 && w.box[0] - (o.box[0] + o.box[2]) < Math.max(o.box[3], w.box[3]) * 1.2 && w.box[0] >= o.box[0]);
        if (!p) { out.push({ ...w, box: [...w.box] }); continue; }
        const right = Math.max(p.box[0] + p.box[2], w.box[0] + w.box[2]), bottom = Math.max(p.box[1] + p.box[3], w.box[1] + w.box[3]);
        p.name = `${p.name} ${w.name}`;
        p.box[1] = Math.min(p.box[1], w.box[1]);
        p.box[2] = right - p.box[0];
        p.box[3] = bottom - p.box[1];
    }
    return out;
}

/** The table: one numbered row per control or text, in reading order, with the facts code can add. */
export function buildTable(obs, { width = 0, height = 0 } = {}) {
    let raw = (obs?.items ?? []).filter(it => it && Array.isArray(it.box) && it.box[2] > 0 && it.box[3] > 0 && (it.name || it.value || it.role));
    if (obs?.source === 'ocr') raw = ocrPhrases(raw);
    const seen = new Set();
    const rows = [];
    for (const it of raw.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])) {
        const text = clip(String(it.name ?? '').replace(/\s+/g, ' ').trim(), 80);
        const key = `${it.role}|${text}|${Math.round(it.box[0] / 8)}|${Math.round(it.box[1] / 8)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ n: rows.length + 1, id: it.id, actions: it.actions, role: it.role ?? '', text, value: it.value == null ? undefined : clip(String(it.value), 80), box: it.box, focused: !!(it.focused || it.states?.includes?.('focused')), covered: it.coveredBy, checked: it.checked ?? it.states?.includes?.('checked') ?? undefined, disabled: !!(it.disabled || it.states?.includes?.('disabled')), hidden: !!(it.hidden || it.states?.includes?.('hidden')) });
        if (rows.length >= MAX_ITEMS) break;
    }
    const W = width || Math.max(1, ...rows.map(r => r.box[0] + r.box[2]));
    const H = height || Math.max(1, ...rows.map(r => r.box[1] + r.box[3]));
    for (const r of rows) {
        const [x, y] = center(r.box);
        r.where = `${y < H / 3 ? 'top' : y < (2 * H) / 3 ? 'middle' : 'bottom'}-${x < W / 3 ? 'left' : x < (2 * W) / 3 ? 'center' : 'right'}`;
    }
    // A label that repeats says nothing about which; its row does.
    const counts = new Map();
    for (const r of rows) counts.set(r.text, (counts.get(r.text) ?? 0) + 1);
    for (const r of rows) {
        if (!r.text || counts.get(r.text) < 2) continue;
        const cy = r.box[1] + r.box[3] / 2;
        const mates = rows.filter(o => o !== r && o.text && o.text !== r.text && Math.abs(o.box[1] + o.box[3] / 2 - cy) < Math.max(4, r.box[3] / 2)).sort((a, b) => a.box[0] - b.box[0]);
        if (mates.length) r.row = mates.slice(0, 3).map(o => o.text);
    }
    return rows;
}

/** One line per row, as an option of the item question. */
export function rowLine(r) {
    const bits = [r.where];
    if (r.value) bits.push(`value '${r.value}'`);
    if (!r.text && r.value == null && EDITABLE_ROLE.test(r.role)) bits.push('no name');
    if (r.focused) bits.push('focused');
    // A window laid over this one: a click here reaches the window in front, so it is not a way to reach this item.
    if (r.covered) bits.push(`behind the window '${r.covered}'`);
    if (r.checked !== undefined) bits.push(r.checked ? 'checked' : 'unchecked');
    // The platform's own facts: a control that will not act, and one that is not on the screen to click.
    if (r.disabled) bits.push('disabled');
    if (r.hidden) bits.push('not shown');
    if (r.row) bits.push(`in the row of ${r.row.map(t => `'${t}'`).join(', ')}`);
    if (r.actions?.length) bits.push(`does ${r.actions.join('/')}`);
    return `${r.role ? `${r.role} ` : ''}'${r.text}' (${bits.join('; ')})`;
}

/**
 * The state as one text, for a chooser whose door takes text only (`limits.stateText`, as `scaledown/classify-1`).
 * It says the same facts as the object state, with the table numbered so a row's number is its option's name.
 */
export function stateText(state, rows = []) {
    const list = (lines, none) => (lines.length ? lines.map(l => `- ${l}`) : [`- ${none}`]);
    return [
        `Goal: ${state.goal}`,
        ...(state.focus ? [`Next move a reviewer chose: ${state.focus}`] : []),
        ...(state.window ? [`Window: ${state.window}`] : []),
        ...(state.url ? [`URL: ${state.url}`] : []),
        `Focused field: ${state.focused_field ?? '(none)'}`,
        'Actions taken so far:',
        ...list(state.previous_actions ?? [], '(none)'),
        'Already tried on this screen (each of these led back here):',
        ...list(state.already_tried_on_this_screen ?? [], '(none)'),
        ...(rows.length
            ? [`Screen items (${rows.length}) in reading order:`, ...rows.map(r => `${r.n}. ${rowLine(r)}`)]
            : [`Text read off the frame:\n${state.screen_text ?? '(nothing)'}`]),
    ].join('\n');
}

/** The table in pages of at most `cap` rows: a door with an options limit is asked which page, then that page's rows. */
function itemPages(rows, cap) {
    const pages = [];
    for (let i = 0; i < rows.length; i += cap) pages.push(rows.slice(i, i + cap));
    return pages;
}

/** The question that picks a page: each option's words name the rows it holds, by their absolute numbers. */
function pageQuestion(pages, total, what) {
    const criteria = {};
    pages.forEach((page, i) => {
        const shown = page.slice(0, 4).map(r => `#${r.n} ${rowLine(r)}`);
        const rest = page.length > 4 ? ` … #${page.at(-1).n} ${rowLine(page.at(-1))}` : '';
        criteria[`page-${i + 1}`] = `Rows ${page[0].n} to ${page.at(-1).n} of ${total}: ${shown.join('; ')}${rest}`;
    });
    return { type: 'choice', instructions: `Which page holds the ${what}? Each option names the rows it holds.`, criteria };
}

/** The page an answer names, or null. */
function chosenPage(answer, pages) {
    const m = /^page-(\d+)$/.exec(String(answer?.choice ?? ''));
    return m ? pages[Number(m[1]) - 1] ?? null : null;
}

/** A screen's identity for stalls: the window, the URL and the table's words and focus, without values that drift. */
export function signature(obs, rows) {
    return JSON.stringify([obs?.window ?? '', obs?.url ?? '', rows.map(r => `${r.role}:${r.text}:${r.value ?? ''}:${r.checked ?? ''}:${r.focused ? 'f' : ''}${r.disabled ? 'd' : ''}${r.hidden ? 'h' : ''}`)]);
}

/** The innermost window on the table that holds a place: a click or a wheel turn outside it lands on nothing. */
export function windowAt(rows, [x, y]) {
    return rows.filter(r => /frame|window|dialog/i.test(r.role) && r.box && x >= r.box[0] && x <= r.box[0] + r.box[2] && y >= r.box[1] && y <= r.box[1] + r.box[3])
        .sort((a, b) => a.box[2] * a.box[3] - b.box[2] * b.box[3])[0] ?? null;
}

/**
 * Two screens are the same when at most one line differs and that is at most a tenth of them (a clock does not hide
 * a stall). A changed line of a field someone types into is always a change: typing that fills a field is the action
 * working, and a large form's table would otherwise swallow it inside the tolerance.
 */
export function sameScreen(a, b) {
    if (a == null || b == null) return false;
    if (a === b) return true;
    const [wa, ua, la] = JSON.parse(a), [wb, ub, lb] = JSON.parse(b);
    if (wa !== wb || ua !== ub) return false;
    const sa = new Set(la), sb = new Set(lb);
    const gone = [...sa].filter(x => !sb.has(x)), added = [...sb].filter(x => !sa.has(x));
    if ([...gone, ...added].some(l => EDITABLE_ROLE.test(String(l).split(':')[0]))) return false;
    const diff = gone.length + added.length;
    return diff <= 2 && diff <= Math.max(la.length, lb.length) / 10 * 2;
}

const textOf = r => (typeof r === 'string' ? r : r?.text ?? r?.content ?? r?.choices?.[0]?.message?.content ?? '');

/** The first JSON object in a model's reply. */
export function parseJson(s) {
    const t = textOf(s);
    const at = t.indexOf('{');
    if (at < 0) return null;
    for (let end = t.lastIndexOf('}'); end > at; end = t.lastIndexOf('}', end - 1)) {
        try { return JSON.parse(t.slice(at, end + 1)); } catch { /* shorter */ }
    }
    return null;
}

/** The answers of one Jev call, whatever envelope models.decide returns them in. */
function answersOf(r) {
    let a = r; // models.decide → { answers: <System One result> }, and that result → { answers: { <name>: … } }
    while (a && typeof a.answers === 'object' && a.answers) a = a.answers;
    return a && typeof a === 'object' ? a : {};
}

async function shot(computer) {
    try { return await computer.screenshot(); } catch { return null; }
}

/** The vision fallback: the frame described as controls with places, when the table is empty. */
async function describeFrame({ computer, models, log }) {
    const s = await shot(computer);
    if (!s?.png) return [];
    const prompt = 'List every visible control and readable text on this screenshot as JSON: {"items":[{"role":"button|link|entry|checkbox|text|menu|tab|list item","name":"its label or text","x":<left px>,"y":<top px>,"w":<width px>,"h":<height px>}]}. Pixels of this image ' + `(${s.width}x${s.height}). Reading order. At most 120 items. JSON only.`;
    const r = await models.vision([{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image', png: s.png, width: s.width, height: s.height }] }], { json: true, maxTokens: 4000 });
    const j = parseJson(r);
    const items = (j?.items ?? []).filter(i => i && i.name != null && Number.isFinite(+i.x) && Number.isFinite(+i.y)).map((i, k) => ({ id: `v${k}`, role: String(i.role ?? 'text'), name: String(i.name), box: [+i.x, +i.y, Math.max(4, +i.w || 20), Math.max(4, +i.h || 12)] }));
    log({ type: 'vision-table', items: items.length });
    return items;
}

/**
 * Builds the run function. `vision`: describe the frame with the vision model when the table is empty.
 */
export function makeRun({ name, vision = false }) {
    return async function run({ goal, computer, models, limits = {}, log = () => {}, verifyTarget }) {
        const started = Date.now();
        const maxSteps = limits.steps ?? 30;
        const seconds = limits.seconds ?? 600;
        const history = []; // what was done, one line each
        const tried = new Map(); // screen signature → actions tried there
        const screens = []; // distinct screens' text, newest last, for the answer
        const jevMs = [];
        let guidance = null; // { focus } from the writer's last hand-off
        let pendingFrameExpectation = null;
        let handoffs = 0, still = 0, repeats = 0, lastClicked = null, steps = 0, lastFrame = null, lastChanged = null;
        let currentWindow = null; // the window the last observation showed: every input names it (the focus guard)
        const sites = goalSites(goal);
        const siteOf = new Map(sites.map(s => [s.id, s.url]));
        const drag = /\bdrag|\bdrop\b|button down|held down|hold the (left )?(mouse )?button/i.test(goal);
        const shift = /\bshift\b/i.test(goal);
        const first = await shot(computer); // the frame's size: where a scroll goes and what top-left means
        if (first?.width) lastFrame = { width: first.width, height: first.height };

        const observe = async () => {
            let obs = await computer.observe();
            // A window joins the accessibility bus a moment after it is mapped, and joining it sometimes times out: a read
            // that did not reach the tree is tried again before the screen is called blind.
            for (let i = 0; i < 4 && obs?.source !== 'atspi' && !(obs?.items ?? []).length; i++) {
                await new Promise(r => setTimeout(r, 500));
                obs = await computer.observe();
            }
            if (obs?.source !== 'atspi' && !(obs?.items ?? []).length)
                log({ type: 'no-tree', source: obs?.source, problem: clip(String(obs?.atspiProblem ?? obs?.ocrProblem ?? ''), 200) });
            let url = obs?.url;
            if (!url && computer.browser) try { url = await computer.browser.url(); } catch { /* no tab */ }
            obs = { ...obs, url };
            if (vision && !(obs.items ?? []).length) obs.items = await describeFrame({ computer, models, log });
            const rows = buildTable(obs, { width: obs.width ?? lastFrame?.width, height: obs.height ?? lastFrame?.height });
            return { obs, rows };
        };

        const writer = async (system, user) => textOf(await models.text([{ role: 'system', content: system }, { role: 'user', content: user }], { json: true, maxTokens: 800 }));

        const screenText = ({ obs, rows }) => clip([obs.window ? `window: ${obs.window}` : '', obs.url ? `url: ${obs.url}` : '', ...rows.map(r => `${r.n}. ${rowLine(r)}`), obs.text ? `text read off the frame:\n${obs.text}` : ''].filter(Boolean).join('\n'), 12000);

        /** The writer reads the screen on a stop: { achieved, answer, focus }. */
        const review = async (screen, why) => {
            const before = screens.slice(-4, -1).reverse().map(t => clip(t, 2000)).join('\n---\n');
            const out = parseJson(await writer(
                'You review a computer-use agent that stopped. Decide whether the goal is achieved. What the actions taken already did counts: a goal that asks for one click or one toggle is achieved once that click or toggle is in the actions, reached the window, and nothing on the screen contradicts it (the window the goal names still covered by another, the setting still on, the field still empty). An action marked "(the screen did not change)" did not reach the window: count it as not taken, and name it again as the focus. The screen alone also counts: the confirmation or answer it shows, the field holding the value, the dialog gone. If it is achieved, give the answer the goal asks for, taken only from the screens. If not, give a focus: ONE next move in terms of the screen (e.g. "Click the \'Save\' button" or "Type the name into the \'Name\' field"), using only clicks, typing, keys, scrolling or opening an https/file address. A focus that repeats a click already in the actions is useless: name a different move. Reply JSON: {"achieved": bool, "answer": string, "focus": string|null}.',
                `Goal: ${goal}\nWhy it stopped: ${why}\n${still ? `The last ${still} action(s) left the screen exactly as it was: the click may have landed on another window covering the one the goal names, so it may not have reached the target.\n` : ''}Actions taken:\n${history.slice(-15).join('\n') || '(none)'}\nPrevious focus: ${guidance?.focus ?? '(none)'}\n\nScreen now:\n${screenText(screen)}${before ? `\n\nEarlier screens, newest first:\n${before}` : ''}`,
            )) ?? {};
            log({ type: 'review', why, achieved: !!out.achieved, focus: out.focus ?? null });
            return { achieved: !!out.achieved, answer: String(out.answer ?? ''), focus: typeof out.focus === 'string' && out.focus.trim() ? out.focus.trim() : null };
        };

        /** A stop: the writer answers, or hands back one move while hand-offs remain. */
        const stopOrHandOff = async (screen, why) => {
            const r = await review(screen, why);
            // The end of the task is the target's to say: a reviewer's "achieved" that the target refuses ends no run.
            if (r.achieved && (await targetHolds(verifyTarget)) === false) {
                history.push('(the reviewer said achieved; the target does not show it)');
                if (!r.focus) return { stop: true, done: false, final: 'the target does not show the goal reached' };
            }
            else if (r.achieved || !r.focus || handoffs >= HANDOFFS || r.focus === guidance?.focus) return { stop: true, done: r.achieved, final: r.answer };
            if (!r.focus || handoffs >= HANDOFFS || r.focus === guidance?.focus) return { stop: true, done: false, final: r.answer };
            handoffs++;
            guidance = { focus: r.focus };
            history.push(`(reviewer focus: ${r.focus})`);
            still = 0; repeats = 0;
            return { stop: false };
        };

        /** The driver's own answer says whether the screen changed: a typed letter counts, two tables that differ in one
         *  row do not read as "the same screen" the way comparing the tables would. */
        const act = async (a, opts) => {
            // Every input names the window the observation showed it meant, so the driver refuses it when another
            // window holds the focus by the time it is sent (nothing is sent).
            const out = await computer.act(a.verb !== 'wait' && currentWindow ? { ...a, window: currentWindow } : a, opts);
            if (out?.frame) lastFrame = out.frame;
            lastChanged = out?.steps ? out.steps.at(-1)?.changed ?? null : out?.changed ?? null;
            if (out?.steps) { if (out.steps.every(s => s?.changed === false)) still++; else still = 0; }
            else if (out?.changed === false) still++; else still = 0;
            log({ type: 'acted', step: steps, verb: a.verb, at: a.x !== undefined ? [a.x, a.y] : a.element ?? a.key ?? null, status: out?.status ?? null, changed: out?.changed ?? null });
            return out;
        };

        const typeText = async (text, { replace, submit }) => {
            if (replace) await act({ verb: 'key', key: 'ctrl+a' });
            for (let i = 0; i < text.length; i += TEXT_CHUNK) await act({ verb: 'type', text: text.slice(i, i + TEXT_CHUNK) });
            if (submit) await act({ verb: 'key', key: 'enter' });
        };

        while (true) {
            const screen = await observe();
            const { obs, rows } = screen;
            const sig = signature(obs, rows);
            if (pendingFrameExpectation) {
                const held = !sameScreen(pendingFrameExpectation.signature, sig);
                log({ type: 'next-frame', step: pendingFrameExpectation.step, expected: 'the next observed frame differs from the pre-action frame', held });
                pendingFrameExpectation = null;
            }
            currentWindow = windowPattern(obs);
            const text = screenText(screen);
            if (screens.at(-1) !== text) screens.push(text);
            const triedHere = [...tried.entries()].filter(([s]) => sameScreen(s, sig)).flatMap(([, v]) => v);
            if (steps >= maxSteps || (Date.now() - started) / 1000 > seconds) {
                const r = await review(screen, 'the step or time limit');
                const done = r.achieved && (await targetHolds(verifyTarget)) !== false;
                return { done, final: r.answer, steps };
            }
            if (still >= MAX_STILL || repeats >= MAX_REPEATS) {
                const s = await stopOrHandOff(screen, still >= MAX_STILL ? 'the last actions changed nothing' : 'it repeated actions already tried on this screen');
                if (s.stop) return { done: s.done, final: s.final, steps };
            }

            const focusedRow = rows.find(r => r.focused) ?? null;
            const justClicked = !focusedRow && lastClicked && EDITABLE.test(lastClicked.role ?? '') ? lastClicked : null;
            const focused = focusedRow ? rowLine(focusedRow) : justClicked ? `${rowLine(justClicked)} (just clicked)` : null;
            // A click is evidence for the screen that follows it, not for every screen after that: keeping it longer
            // makes the harness type into a field it clicked several steps ago.
            lastClicked = null;
            const state = {
                goal,
                ...(guidance ? { focus: guidance.focus } : {}),
                window: obs.window ?? null,
                url: obs.url ?? null,
                focused_field: focused,
                previous_actions: history.slice(-8),
                already_tried_on_this_screen: triedHere,
                screen_items: rows.map(r => ({ n: r.n, text: r.text, role: r.role || undefined, where: r.where, value: r.value, focused: r.focused || undefined, covered: r.covered, checked: r.checked, disabled: r.disabled || undefined, hidden: r.hidden || undefined, beside: r.row })),
                ...(rows.length ? {} : { screen_text: clip(String(obs.text ?? ''), 6000) }),
            };
            const candidateTable = rows.map(r => ({ n: r.n, role: r.role, text: r.text, value: r.value, where: r.where }));
            // The chosen model's door says what one question may hold: a state of text only, and at most `options`
            // options (`scaledown/classify-1`: text, 20). The questions are built to it, never sent to be refused.
            const door = { options: models?.decision?.limits?.options ?? 255, stateText: !!models?.decision?.limits?.stateText };
            const asked = door.stateText ? stateText(state, rows) : state;
            let ms = 0;
            const ask = async questions => {
                const t0 = Date.now();
                try { return answersOf(await models.decide(asked, questions)); }
                catch (e) { log({ type: 'jev-error', message: String(e?.message ?? e) }); return {}; }
                finally { ms += Date.now() - t0; }
            };
            const itemQuestion = page => ({ type: 'choice', instructions: 'If an item is clicked, dragged, scrolled over or typed into this step, which? Items with a role are real controls; plain items are text read off the screen. Never one marked disabled or not shown: a click at it does nothing. Never one an action already tried on this screen clicked. A row behind another window is covered: a click lands on that window, so dismiss it first.', criteria: Object.fromEntries(page.map(r => [String(r.n), rowLine(r)])) });
            const kinds = kindCriteria({ drag, shift, browser: !!computer.browser || sites.length > 0 });
            const questions = {
                kind: { type: 'choice', instructions: 'You drive this computer one action at a time. Which kind of action makes the most progress toward the goal now? Never repeat an action listed as already tried on this screen: each led back here.' + (guidance ? ' The focus is the next move a reviewer chose when you last stopped: do it. done still means the whole goal.' : ''), criteria: kinds },
                key: { type: 'choice', instructions: 'If a key or shortcut is pressed this step, which?', criteria: KEYS },
            };
            if (kinds.open_site) questions.site = { type: 'choice', instructions: 'If a website is shown this step, which? A page the goal names, other for one it does not name, none to stay on the open page.', criteria: { ...Object.fromEntries(sites.slice(0, Math.max(1, door.options - 2)).map(s => [s.id, `The page at ${s.url}, named in the goal.`])), other: 'A page the goal needs that this list does not name.', none: 'Stay on the page already open.' } };
            // Past the door's options the table goes in pages, which the action's item is picked from in two more
            // calls; a table that fits rides with the first call, as before.
            const paged = rows.length > door.options;
            if (rows.length && !paged) {
                questions.item = itemQuestion(rows);
                if (drag) questions.target = { type: 'choice', instructions: 'If an item is dragged this step, onto which item is it dropped?', criteria: Object.fromEntries(rows.map(r => [String(r.n), rowLine(r)])) };
            }
            let ans = await ask(questions);
            const kind = ans.kind?.choice ?? 'none';
            const targeted = /_item$/.test(kind);
            let refused = null;
            if (paged && targeted) {
                const pages = itemPages(rows, door.options);
                const qs = { item_page: pageQuestion(pages, rows.length, 'item this action is about') };
                if (kind === 'drag_item') qs.target_page = pageQuestion(pages, rows.length, 'item it is dropped onto');
                const picked = await ask(qs);
                const from = chosenPage(picked.item_page, pages);
                const onto = kind === 'drag_item' ? chosenPage(picked.target_page, pages) : from;
                if (!from || !onto) refused = 'the chooser named no page of items';
                else {
                    // The item's name stays its row's absolute number, so the action below reads the table as usual.
                    const second = { item: itemQuestion(from), ...(kind === 'drag_item' ? { target: itemQuestion(onto) } : {}) };
                    const a = await ask(second);
                    ans = { ...ans, item: a.item, target: a.target };
                }
            }
            jevMs.push(ms);
            steps++;
            const item = ans.item?.choice != null ? rows.find(r => String(r.n) === String(ans.item.choice)) : null;
            const confidence = Math.min(ans.kind?.confidence ?? 0, targeted ? ans.item?.confidence ?? 0 : 1, kind === 'press_key' ? ans.key?.confidence ?? 0 : 1);
            const candidateAction = `${kind}${item ? ` ${rowLine(item)}` : ''}${ans.key?.choice ? ` ${ans.key.choice}` : ''}`;
            log({ type: 'step', step: steps, harness: name, goal, table: candidateTable, candidateAction, jevMs: ms, kind, item: item ? rowLine(item) : null, key: kind === 'press_key' ? ans.key?.choice : undefined, site: kind === 'open_site' ? ans.site?.choice : undefined, confidence: +confidence.toFixed(3), rows: rows.length, ...(paged ? { pages: Math.ceil(rows.length / door.options) } : {}), still, focus: guidance?.focus ?? null });

            // A reviewer's focus is a second opinion: when Jev answers that same move, typing into a field it names, its
            // low confidence is not a reason to stop and ask again. The writer still composes the text.
            const reviewerType = !!guidance && kind === 'type_text' && !!item?.box && EDITABLE.test(item.role ?? '');
            if (kind === 'done' || kind === 'none' || refused || (confidence < MIN_CONFIDENCE && !reviewerType) || (targeted && !item)) {
                const why = refused ?? (kind === 'done' ? 'the classifier says done' : kind === 'none' ? 'the classifier sees nothing that helps' : `low confidence (${confidence.toFixed(2)} on ${kind})`);
                const s = await stopOrHandOff(screen, why);
                if (s.stop) return { done: s.done, final: s.final, steps, jevMs };
                continue;
            }

            let what = kind;
            const w = obs.width ?? lastFrame?.width ?? 1280, h = obs.height ?? lastFrame?.height ?? 800;
            try {
                if (kind === 'click_item' || kind === 'double_click_item' || kind === 'triple_click_item' || kind === 'shift_click_item') {
                    const [x, y] = center(item.box);
                    // A widget cut by its window's edge cannot be hit by its centre: its own press action still reaches it.
                    const win = windowAt(rows, [x, y]) ?? windowAt(rows, [item.box[0] + 1, item.box[1] + 1]);
                    const clipped = !!win && (y >= win.box[1] + win.box[3] - 2 || x >= win.box[0] + win.box[2] - 2);
                    const CLICKS = { click_item: 'click', double_click_item: 'double_click', triple_click_item: 'triple_click', shift_click_item: 'click' };
                    if ((!item.box || clipped) && kind === 'click_item' && item.actions?.includes('press')) await act({ verb: 'press', element: item.id });
                    else await act({ verb: CLICKS[kind], x, y, ...(kind === 'shift_click_item' ? { mods: 'shift' } : {}) });
                    what = `${{ click_item: 'clicked', double_click_item: 'double-clicked', triple_click_item: 'triple-clicked', shift_click_item: 'shift-clicked' }[kind]} ${rowLine(item)}`;
                    // A triple click selects a line; it puts no cursor in a field, and a code line's role reads as
                    // editable, so it must not become next step's "focused field".
                    lastClicked = kind === 'triple_click_item' ? null : item;
                } else if (kind === 'drag_item') {
                    const to = rows.find(r => String(r.n) === String(ans.target?.choice));
                    if (!to) throw new Error('no drop target');
                    // Onto itself means across it: from near its left edge to near its right edge.
                    const [x, y] = to === item ? [Math.round(item.box[0] + item.box[2] * 0.1), center(item.box)[1]] : center(item.box);
                    const [toX, toY] = to === item ? [Math.round(item.box[0] + item.box[2] * 0.9), y] : center(to.box);
                    await act({ verb: 'drag', x, y, toX, toY });
                    what = `dragged ${rowLine(item)} onto ${rowLine(to)}`;
                } else if (kind === 'type_text') {
                    // The field is the one Jev names in the table; the row that holds the focus is the fallback. Naming it
                    // is what lets one step fill one field: the click happens in the same step, not the step before.
                    const named = item?.box && EDITABLE.test(item.role ?? '') ? item : null;
                    const field = named ?? focusedRow ?? justClicked ?? null;
                    const holdsFocus = field !== null && (field === focusedRow || field === justClicked);
                    // Text sent to a control that holds none (a menu item, a label) goes wherever the focus happens to be:
                    // a menu's typeahead would pick an item by its first letter. Refused by name, and no model call.
                    if (kind === 'type_text' && item && !named && !holdsFocus)
                        throw new Error(`the item ${rowLine(item)} holds no editable text`);
                    const out = parseJson(await writer(
                        'You write the text an agent types into one field of a computer. Reply JSON: {"text": string, "replace": bool, "submit": bool}. text is exactly what to type, taken from the goal or the screen (copy values exactly). replace: true when the field holds text that must go. submit: true when Return should follow (a search, a terminal command, a single-field form). Never a password.',
                        `Goal: ${goal}\n${guidance ? `Focus: ${guidance.focus}\n` : ''}Field: ${field ? `${rowLine(field)}${field.value ? ` holding '${clip(String(field.value), 60)}'` : ''}` : '(unknown: the last click or the terminal)'}\nActions so far:\n${history.slice(-10).join('\n') || '(none)'}\n\nScreen:\n${clip(text, 8000)}`,
                    )) ?? {};
                    const t = String(out.text ?? '');
                    if (!t) throw new Error('the writer gave no text');
                    // A field whose control sets its whole text takes that instead of a pointer and keys: one action, and
                    // it never depends on where the focus is. Only when the writer's text is the field's whole content.
                    if (field?.actions?.includes('set_text') && (out.replace || !field.value)) {
                        await act({ verb: 'set_text', element: field.id, text: t });
                        if (out.submit) await act({ verb: 'key', key: 'enter' });
                    } else {
                        if (field && !holdsFocus) {
                            const [fx, fy] = center(field.box);
                            await act({ verb: 'click', x: fx, y: fy });
                        }
                        await typeText(t, { replace: !!out.replace, submit: !!out.submit });
                    }
                    what = `typed ${JSON.stringify(clip(t, 60))}${out.submit ? ' and pressed Return' : ''} into ${field ? rowLine(field) : 'the focus'}`;
                    // A field that was just typed into is filled: the next step chooses a place (its value is on the table),
                    // not another block of text into the same field.
                    lastClicked = null;
                } else if (kind === 'press_enter' || kind === 'press_escape') {
                    // Return or Escape aimed at a control that presses (a button, a menu item) presses that control.
                    // A bare Return goes to whatever holds the focus: after a form submitted, that is its submit
                    // button, and the form posts a second time (`form`, measured 2026-10-27). Aimed at a text field
                    // the key goes to the focus, which is what submits the field.
                    const presses = item?.box && item.actions?.includes('press') && !EDITABLE.test(item.role ?? '');
                    if (presses) await act({ verb: 'press', element: item.id });
                    else await act({ verb: 'key', key: kind === 'press_enter' ? 'enter' : 'escape' });
                }
                else if (kind === 'press_key') {
                    const k = ans.key?.choice;
                    if (!KEY_CODES[k]) throw new Error('no key');
                    await act({ verb: 'key', key: KEY_CODES[k] });
                    what = `pressed ${k}`;
                } else if (kind === 'go_back') await act({ verb: 'key', key: 'alt+left' });
                else if (kind === 'scroll_down' || kind === 'scroll_up') {
                    // Over the item Jev names when it is not a control (a list, a pad), else the middle of the top window:
                    // a wheel over a button does not scroll the list it sits in. A wheel turn over a row cut by its
                    // window's edge lands outside it, so the point stays inside that window.
                    const chosen = ans.item?.choice != null ? rows.find(r => String(r.n) === String(ans.item.choice)) : null;
                    const over = chosen && !/^(push button|toggle button|check box|radio button|menu item|link|entry|text|label)$/i.test(chosen.role) ? chosen : rows.findLast(r => /^(frame|window|dialog)$/i.test(r.role));
                    let [x, y] = over ? center(over.box) : [Math.round(w / 2), Math.round(h / 2)];
                    if (over) {
                        const win = windowAt(rows, [x, y]) ?? windowAt(rows, [over.box[0] + 1, over.box[1] + 1]);
                        if (win) {
                            // 24 px inside the window's edge: its border and status strip take a wheel turn of their own.
                            x = Math.min(Math.max(x, win.box[0] + 24), win.box[0] + win.box[2] - 24);
                            y = Math.min(Math.max(y, win.box[1] + 24), win.box[1] + win.box[3] - 24);
                        }
                    }
                    await act({ verb: 'scroll', x, y, dy: kind === 'scroll_down' ? 5 : -5 });
                    if (over) what = `${kind.replace('_', 'ed ')} over ${rowLine(over)}`;
                } else if (kind === 'wait') await act({ verb: 'wait', ms: 1500 });
                else if (kind === 'open_site') {
                    let u = ans.site?.choice;
                    if (u === 'none') u = null;
                    else if (siteOf.has(u)) u = siteOf.get(u);
                    else if (u === 'other' || !siteOf.has(u)) {
                        const out = parseJson(await writer('Give the one address an agent should open in the browser for this goal. Reply JSON: {"url": string|null}. Only https://, http://localhost or file:// addresses.', `Goal: ${goal}\nScreen:\n${clip(text, 3000)}`)) ?? {};
                        u = typeof out.url === 'string' && /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?|file:\/\/)/.test(out.url) ? out.url : null;
                    }
                    if (u) {
                        if (computer.browser) await computer.browser.goto(u);
                        else await typeText(u, { replace: false, submit: true }).then(() => {}, () => {});
                        what = `opened ${u}`;
                    } else what = 'stayed on the open page';
                }
            } catch (e) {
                what = `${what} (refused: ${clip(String(e?.message ?? e), 120)})`;
            }
            // The driver's report is a fact the reviewer needs later: a click another window covered reached nothing, and
            // still counts as done in the action list unless it says so.
            log({ type: 'expectation', step: steps, expected: 'driver reports a screen change', held: lastChanged !== false });
            pendingFrameExpectation = { step: steps, signature: sig };
            history.push(lastChanged === false ? `${what} (the screen did not change)` : what);
            const list = tried.get(sig) ?? [];
            if (triedHere.includes(what) || list.includes(what)) repeats++; else repeats = 0;
            if (!list.includes(what)) tried.set(sig, [...list, what]);
        }
    };
}

export const meta = { name: 'jev-table', about: 'A numbered table of controls and computed facts; one Jev request picks the action kind, item, key and site; DeepSeek writes text and recovers on low confidence or a stall.', models: ['decide', 'text'] };
export const run = makeRun({ name: 'jev-table' });
