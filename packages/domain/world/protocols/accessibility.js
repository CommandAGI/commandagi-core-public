/**
 * Grounding: the accessibility tree, so an agent can name an element instead of guessing its pixels (docs/computer-use.md
 * § grounding). An agent acts in pixels; a frame tells it where things are drawn, never what they are. A window's own
 * accessibility tree says it: a `push button "Save"`, a `text` field holding "hello", each with the place it occupies
 * and the actions it takes. This module is the pure half: the host's own tree (a list of nodes, one observation per
 * platform) becomes the elements an agent is given, and an action names one.
 *
 * PURE: an observation in, elements out. Nothing here reads a bus or spawns a tool; the local host's driver does, and
 * only the actions an element takes (its own accessible action, its editable text), never a pointer or a key aimed at
 * pixels. An element that takes no action here is shown anyway: a label is what an agent reads to know where it is.
 *
 * The rule this holds: a verb, role or action the platform does not report is not invented. An element keeps the
 * actions it declares, and an action aimed at an element that declares none is refused by name. The platform's own
 * states are facts and are carried as such: a control that is disabled, one that is not on the screen, and a toggle's
 * state (docs/computer-use.md § grounding).
 */
import { toFrame } from './screen-frames.js';

/** The most elements one answer carries (a bigger tree is cut, and says so). */
export const MAX_ELEMENTS = 400;
/** The actions an element can take here: its own accessible action, and setting an editable field's text. */
export const ELEMENT_ACTIONS = Object.freeze(['press', 'set_text']);
const CHARS = 200;
const fail = (message, status = 422) => { throw Object.assign(Error(message), { status }); };

const clip = (s, max = CHARS) => {
    const text = String(s ?? '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** A bounds rectangle in the input tool's units → the pixels of `frame` that show it, or none when it is off the frame. */
function rectInFrame(bounds, frame) {
    if (!bounds || !(bounds.width > 0) || !(bounds.height > 0))
        return null;
    const [x0, y0] = toFrame(bounds.x, bounds.y, frame);
    const [x1, y1] = toFrame(bounds.x + bounds.width - 1, bounds.y + bounds.height - 1, frame);
    const x = Math.max(0, Math.min(x0, x1)), y = Math.max(0, Math.min(y0, y1));
    const right = Math.min(frame.width, Math.max(x0, x1) + 1), bottom = Math.min(frame.height, Math.max(y0, y1) + 1);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/** The roles a top-level window carries on the platforms the tree is read (GTK's frame, a dialog, a plain window). */
const WINDOW_ROLE = /^(frame|window|dialog)$/;

/** Two rectangles share a place, so what is drawn in one is drawn over the other. */
const overlaps = (a, b) => !!a && !!b
    && Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x)
    && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);

/** The same window: its title, and a place within a pixel or two (a frame's extents are its own report of it). */
const sameWindow = (place, bounds) => !!place && !!bounds
    && Math.abs(place.x - bounds.x) <= 2 && Math.abs(place.y - bounds.y) <= 2
    && Math.abs(place.width - bounds.width) <= 2 && Math.abs(place.height - bounds.height) <= 2;

/** Where a window sits in the stack: its title names it (the frame's name is the window title); a title two windows
 *  share needs the place to tell them apart. -1 when the stack does not name this window at all. */
function placeInStack(windows, title, bounds) {
    const named = windows.map((w, i) => (w.title === title ? i : -1)).filter(i => i >= 0);
    if (named.length === 1)
        return named[0];
    return named.find(i => sameWindow(windows[i].place, bounds)) ?? -1;
}

/**
 * One platform's tree as the elements an agent is given. `raw` is the driver's own observation:
 * `{ elements: [{ path, app?, role, name, value?, actions, bounds, focused?, disabled?, hidden?, checked? }],
 * truncated?, reason? }` — the helper's answer. `frame` ({ width, height, region }) puts each place in pixels of the
 * frame the agent sees; without one the elements carry no place (an agent can still press and type into them). `stack`
 * is the window system's own order, front first (`{ windows: [{ title, place }] }`, the driver's window-stack helper);
 * without it nothing is said about what is in front, because the tree alone cannot say.
 * → { elements, focus, stacking, truncated, reason, frame }. Each element: { id, role, name, value?, actions, rect?,
 * focused?, disabled?, hidden?, checked?, covered?, coveredBy? }. `focus` names the element that holds the keyboard
 * focus (`"e-5"`), or null when the platform says none does; `stacking` names the windows front first, and is absent
 * when the host cannot read the window system. A window a nearer one is laid over carries `coveredBy` (that window's
 * title), and every element inside it `covered: true`: a click at its place reaches the window in front.
 * `disabled` is a control the platform says will not act now, and its element action is refused for that reason;
 * `hidden` is a control that is not on the screen (a minimised window, a closed menu, a hidden widget); `checked` says
 * whether a toggle is on, and is present only where the platform names a toggle role, so absence is not "off".
 */
export function elementsFromTree(raw, { frame = null, stack = null } = {}) {
    if (!raw || raw.ok !== true)
        fail(raw?.reason || 'the accessibility tree was not read', 502);
    const elements = [], nodes = [];
    for (const node of raw.elements ?? []) {
        if (elements.length >= MAX_ELEMENTS)
            break;
        const actions = (node.actions ?? []).filter(a => ELEMENT_ACTIONS.includes(a));
        const rect = frame ? rectInFrame(node.bounds, frame) : null;
        nodes.push(node);
        elements.push({
            id: `e-${elements.length + 1}`,
            path: String(node.path ?? ''),
            ...(node.app ? { app: clip(node.app, 60) } : {}),
            role: clip(node.role ?? '', 60),
            name: clip(node.name),
            ...(node.value ? { value: clip(node.value) } : {}),
            actions,
            ...(node.focused === true ? { focused: true } : {}),
            ...(node.disabled === true ? { disabled: true } : {}),
            ...(node.hidden === true ? { hidden: true } : {}),
            ...(typeof node.checked === 'boolean' ? { checked: node.checked } : {}),
            ...(rect ? { rect } : {})
        });
    }
    const windows = (stack?.windows ?? []).filter(w => w?.title && w?.place);
    markCovered(elements, nodes, windows);
    const truncated = raw.truncated === true || (raw.elements ?? []).length > MAX_ELEMENTS;
    return { elements, focus: elements.find(e => e.focused)?.id ?? null, ...(windows.length ? { stacking: windows.map(w => clip(w.title, 120)) } : {}), truncated, ...(raw.reason ? { reason: clip(raw.reason, 400) } : {}), frame: frame ? { id: frame.id, width: frame.width, height: frame.height } : null };
}

/**
 * Mark what a window laid over another hides. `windows` is front first, so the first entry a covered window's place
 * meets is the one a click there reaches. A window the tree does not name in the stack is left unmarked: a title that
 * matches nothing is not evidence of a cover.
 */
function markCovered(elements, nodes, windows) {
    if (!windows.length)
        return;
    const covered = [];
    elements.forEach((element, i) => {
        if (!WINDOW_ROLE.test(element.role))
            return;
        const bounds = nodes[i].bounds;
        const at = placeInStack(windows, element.name, bounds);
        if (at < 1)
            return;
        const over = windows.slice(0, at).find(w => overlaps(w.place, bounds));
        if (!over)
            return;
        element.covered = true;
        element.coveredBy = clip(over.title, 120);
        covered.push({ path: element.path, by: element.coveredBy });
    });
    for (const element of elements) {
        if (element.covered)
            continue;
        const under = covered.find(c => c.path && element.path.startsWith(`${c.path}/`));
        if (!under)
            continue;
        element.covered = true;
        element.coveredBy = under.by;
    }
}

/** The element an id names in an answer, or undefined. */
export const elementById = (elements, id) => elements.find(e => e.id === id);

/**
 * The element an action names, when this answer holds it and it takes `action`.
 * An id from an older answer is refused: the places it named may hold something else now.
 */
export function elementFor(elements, id, action, what = 'element') {
    if (typeof id !== 'string' || !/^e-\d+$/.test(id))
        fail(`${what} is an element id from the latest elements answer (e-1, e-2 …)`);
    const element = elementById(elements, id);
    if (!element)
        fail(`${id} is not among the ${elements.length} elements of the latest answer; read elements again`);
    if (!element.actions.includes(action))
        fail(`${id} (${element.role} ${JSON.stringify(element.name)}) takes ${element.actions.length ? `${element.actions.join(' or ')}` : 'no action'}, not ${action}`);
    // The platform says it will not act: sending would record a press the application ignores, so nothing is sent.
    if (element.disabled)
        fail(`${id} (${element.role} ${JSON.stringify(element.name)}) is disabled: the application will not take its ${action} now, and nothing was sent`);
    return element;
}

/** One element as the line an agent reads: `e-4 push button "Save" [focused] — press · (30, 50) 100×40`. */
export function elementLine(element) {
    const value = element.value ? ` = ${JSON.stringify(element.value)}` : '';
    const focus = element.focused ? ' [focused]' : '';
    // What the platform says of the control itself: its toggle state, that it will not act, that it is not on screen.
    const state = `${element.checked === true ? ' [checked]' : element.checked === false ? ' [unchecked]' : ''}${element.disabled ? ' [disabled]' : ''}${element.hidden ? ' [not shown]' : ''}`;
    const covered = element.coveredBy ? ` [covered by ${JSON.stringify(element.coveredBy)}]` : element.covered ? ' [covered]' : '';
    const where = element.rect ? ` · (${element.rect.x}, ${element.rect.y}) ${element.rect.width}×${element.rect.height}` : '';
    const actions = element.actions.length ? ` — ${element.actions.join(', ')}` : '';
    return `${element.id} ${element.role} ${JSON.stringify(element.name)}${value}${focus}${state}${covered}${actions}${where}`;
}

/** The marks an answer carries, said once, and only when one of them is there to read. */
const MARKS = 'Marks: [disabled] — the application will not take this control\'s action now; [not shown] — it is not on the screen (a minimised window, a closed menu, a hidden widget), so a click at its place reaches something else; [checked] / [unchecked] — a toggle\'s state.';

/** The answer as text: the elements, what they take, and how to act on one. */
export function elementsText(tree) {
    const { elements, focus, stacking, truncated, reason, frame } = tree;
    const lines = [];
    if (reason)
        lines.push(reason);
    const apps = new Set(elements.map(e => e.app).filter(Boolean));
    lines.push(`${elements.length} element${elements.length === 1 ? '' : 's'}${apps.size === 1 ? ` from ${[...apps][0]}` : ''}${frame ? ` (frame ${frame.width}×${frame.height}; a place is pixels of it)` : ' (no frame here: the elements carry no place)'}${truncated ? `; the tree is larger, the first ${MAX_ELEMENTS} are here` : ''}.`);
    // The focused control is the one a key reaches: an agent reads it instead of clicking a field to find it.
    if (focus)
        lines.push(`Focus: ${focus} — the element a typed key reaches now.`);
    // The tree carries no stacking order: this is the window system's own, so an agent knows what a click would reach.
    if (stacking)
        lines.push(`Windows front to back: ${stacking.map(t => JSON.stringify(t)).join(', ')}. An element marked [covered] is behind the window that names it: a click at its place reaches that window instead.`);
    if (elements.some(e => e.disabled || e.hidden || e.checked !== undefined))
        lines.push(MARKS);
    for (const e of elements)
        lines.push(elementLine(e));
    if (elements.length)
        lines.push('Act on one by its id: press { element: "e-1" }, set_text { element: "e-2", text: "…" }. An id names an element of this answer; read elements again after the screen changes.');
    return lines.join('\n');
}

/** The argv that asks the helper one thing (`tree`, `press`, `set_text`), for the platform's own python3. */
export const atspiArgs = (helper, op) => ['-W', 'ignore', helper, JSON.stringify(op)];
