/**
 * Computer use: the one wire protocol for driving and seeing a computer (docs/computer-use.md). Pure: it validates an
 * action, maps its coordinates and turns it into the argument lists of each platform's own tools. It spawns nothing;
 * packages/runtime/local-host/drivers/computer.mjs does, and only after the session is armed.
 *
 * An action is { verb, ... }. On the platform wire the same action is a control { action: <verb>, payload } (host-core
 * ControlAction `type` is the verb); nothing else differs. Verbs:
 *   click | double_click | triple_click | right_click | middle_click   { x, y, mods? }
 *   move                                                                { x, y }
 *   drag                                                                { x, y, toX, toY, mods? }   left button
 *   mouse_down | mouse_up                                               { x?, y?, button? }         holds or lets go of a button
 *   scroll                                                              { x?, y?, dx?, dy?, mods? } wheel notches; dy > 0 down
 *   key                                                                 { key: 'ctrl+shift+t', holdMs? }  modifiers, one key last; holdMs holds it down before releasing
 *   type                                                                { text }                    at most MAX_TEXT characters
 *   wait                                                                { ms }                      at most MAX_WAIT_MS
 *   screenshot                                                          { since? }                  a frame now; `since` a frame id: unchanged → no pixels
 *   elements                                                            —                           the accessibility tree's elements, with what each takes
 *   press | set_text                                                    { element, text? }          act on an element of the last elements answer
 *   annotate                                                            { drawing? | code?, ttlMs? } the overlay (./drawing-overlay.js)
 * `mods` is a combo of modifiers alone ('shift', 'ctrl+shift'), held for the pointer action. A button that mouse_down
 * holds stays down across actions until mouse_up, and stop releases it (safing).
 *
 * THE COORDINATE RULE. x and y are pixels of the frame the computer last returned: its grid, top-left 0,0, at most
 * MAX_EDGE on the long edge (./screen-frames.js frameSize). The host maps them to the input tool's own units
 * (./screen-frames.js toInput): X11 and Windows pixels, macOS points, a monitor's offset on a multi-monitor desktop.
 * An agent never sees or sends the input tool's units. An input action may name `basis`, the id of the frame it was
 * planned on; if the screen no longer matches that frame the host refuses the action as stale and returns the frame
 * there is now.
 *
 * AN INPUT ACTION MAY NAME ITS DEADLINE (`at`, an epoch millisecond). A driver that schedules (the desktop computer
 * driver) keeps the timer itself: the caller is answered at once, the action is recorded before it is sent, and it is
 * fired at the deadline even while the caller is busy deciding the next one. A timer holds nothing it could leave
 * held (stop cancels one before it is sent), and a scheduled action answers "change unknown", because the frame
 * stream, not a per-action settle, is the observation in a realtime loop.
 *
 * This module refuses a verb, key or field that it does not know. It never maps it to something that looks close.
 */
export const POINTER_VERBS = Object.freeze(['click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'move', 'drag', 'scroll', 'mouse_down', 'mouse_up']);
/** Verbs that hold or let go of a button across actions; they take no modifiers (a held modifier is a key combo). */
export const BUTTON_VERBS = Object.freeze(['mouse_down', 'mouse_up']);
export const BUTTONS = Object.freeze(['left', 'right', 'middle']);
export const KEYBOARD_VERBS = Object.freeze(['key', 'type']);
/** Verbs that act on an element the accessibility tree names (./accessibility.js): its own action, its editable text. */
export const ELEMENT_VERBS = Object.freeze(['press', 'set_text']);
/**
 * A private value's reference, typed in its place: `${env:NAME}` (a secret of the host's store) or `${input:name}` (a
 * workflow's private input). The edge that types it puts the value in; every record keeps the reference. The tool's
 * schema offers a caller `${env:NAME}` only: an input's reference is made inside the host, by a workflow's computer step.
 */
export const PRIVATE_REF = /^\$\{(?:env|input):[A-Za-z_][A-Za-z0-9_-]*\}$/;
/** Verbs that reach the computer's input: they need an armed session and are paced (the element verbs do too). */
export const INPUT_VERBS = Object.freeze([...POINTER_VERBS, ...KEYBOARD_VERBS]);
export const VERBS = Object.freeze([...INPUT_VERBS, ...ELEMENT_VERBS, 'wait', 'screenshot', 'elements', 'observe', 'annotate']);
export const MAX_TEXT = 500;
export const MAX_NOTCHES = 50;
export const MAX_WAIT_MS = 10000;
/** The longest a key may be held down in one action. A game reads a held key for as long as it is down, so a tap
 * (holdMs absent) is one frame of play and a hold is a real input, not a repeat of taps. */
export const MAX_HOLD_MS = 60000;
/** How far ahead an input action may name its deadline (`at`): a session keeps the timer, not a queue of days. */
export const MAX_SCHEDULE_MS = 60000;
export const MODIFIERS = Object.freeze(['ctrl', 'shift', 'alt', 'super']);
const CLICKS = { click: ['left', 1], double_click: ['left', 2], triple_click: ['left', 3], right_click: ['right', 1], middle_click: ['middle', 1] };
const MOD_ALIASES = { ctrl: 'ctrl', control: 'ctrl', shift: 'shift', alt: 'alt', option: 'alt', opt: 'alt', super: 'super', meta: 'super', cmd: 'super', command: 'super', win: 'super' };
const NAMED = ['enter', 'tab', 'escape', 'backspace', 'delete', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'insert', 'back', ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)];
const KEY_ALIASES = { return: 'enter', esc: 'escape', del: 'delete', page_up: 'pageup', prior: 'pageup', pgup: 'pageup', page_down: 'pagedown', next: 'pagedown', pgdn: 'pagedown', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', ' ': 'space' };
/** Unshifted punctuation (US layout) by name and by itself. */
const PUNCT = { minus: '-', equal: '=', bracketleft: '[', bracketright: ']', backslash: '\\', semicolon: ';', apostrophe: "'", comma: ',', period: '.', slash: '/', grave: '`' };
const PUNCT_CHARS = Object.values(PUNCT);
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
const FRAME_ID = /^f-[0-9a-f]{8}$/;

/** Canonical key name: a named key, a lowercase letter, a digit, a punctuation character or a lone modifier. */
function keyName(token) {
    const t = token.length === 1 ? token : token.toLowerCase();
    if (/^[a-z0-9]$/i.test(t))
        return t.toLowerCase();
    if (PUNCT_CHARS.includes(t))
        return t;
    if (PUNCT[t])
        return PUNCT[t];
    const k = KEY_ALIASES[t] ?? t;
    return NAMED.includes(k) ? k : null;
}
/** 'ctrl+shift+t' → { mods: ['ctrl', 'shift'], key: 't' }. Letters are lowercase: an uppercase letter needs shift. */
export function parseCombo(combo) {
    if (typeof combo !== 'string' || !combo.trim())
        fail('key: a key is required, e.g. ctrl+l or enter');
    if (combo.length > 64)
        fail('key: combo too long');
    const parts = combo.split('+').map(p => p.trim());
    if (parts.some(p => !p))
        fail(`key: malformed combo ${JSON.stringify(combo)}`);
    const last = parts.pop();
    const mods = [];
    for (const p of parts) {
        const m = MOD_ALIASES[p.toLowerCase()];
        if (!m)
            fail(`key: ${JSON.stringify(p)} is not a modifier (ctrl, shift, alt, super) in ${JSON.stringify(combo)}`);
        if (!mods.includes(m))
            mods.push(m);
    }
    const lone = MOD_ALIASES[last.toLowerCase()];
    if (lone && !mods.length)
        return { mods: [], key: lone };
    const key = keyName(last);
    if (!key)
        fail(`key: unknown key ${JSON.stringify(last)} in ${JSON.stringify(combo)}`);
    return { mods: MODIFIERS.filter(m => mods.includes(m)), key };
}
export const formatCombo = ({ mods, key }) => [...mods, key].join('+');
/** 'ctrl+shift' → ['ctrl', 'shift'] (modifiers only, canonical order). */
export function parseMods(mods) {
    if (mods === undefined || mods === null || mods === '')
        return [];
    if (typeof mods !== 'string' || mods.length > 40)
        fail('mods is a combo of modifiers, e.g. shift or ctrl+shift');
    const out = mods.split('+').map(p => MOD_ALIASES[p.trim().toLowerCase()] ?? fail(`mods: ${JSON.stringify(p)} is not a modifier (ctrl, shift, alt, super)`));
    return MODIFIERS.filter(m => out.includes(m));
}
const int = (v, what, { min = 0, max = 100000 } = {}) => {
    if (!Number.isInteger(v) || v < min || v > max)
        fail(`${what} must be an integer from ${min} to ${max}`);
    return v;
};
/** A coordinate: a finite number, rounded to the frame pixel it falls in. */
const coord = (v, what) => {
    if (typeof v !== 'number' || !Number.isFinite(v))
        fail(`${what} must be a number (a pixel of the frame)`);
    return Math.round(v);
};
/** An element id, as the last `elements` answer named it. */
const elementId = v => (typeof v === 'string' && /^e-\d+$/.test(v) ? v : fail('element is the id of an element from the latest elements answer (e-1, e-2 …)'));

/**
 * An input action's deadline (`at`): an epoch millisecond. A deadline already past is not refused — the action is
 * sent at once and its record says how late it was, because a realtime loop must see its misses, not lose them.
 */
export function scheduledAt(value, { now = Date.now(), max = MAX_SCHEDULE_MS } = {}) {
    if (!Number.isInteger(value) || value < 0)
        fail('at is an epoch millisecond (a whole number)');
    if (value > now + max)
        fail(`at is at most ${max} ms ahead; a session keeps its timers, not a schedule of days`);
    return value;
}

/**
 * Check one action and return it in canonical form, or throw (status 422). `frame` ({ width, height }) bounds the
 * coordinates when the computer has returned one; `verbs` limits which verbs this session takes; `schedule` says this
 * computer sends an input action at the deadline it names (`at`), so a driver that cannot is not asked to. The action
 * may carry an expectation (`window`, `expect`): it is checked after the action by computerExpectationMisses, never
 * inferred from the acknowledgement.
 */
function canonicalAction(record, { frame = null, verbs = VERBS, maxText = MAX_TEXT, schedule = false } = {}) {
    if (!record || typeof record !== 'object')
        fail('a computer-use action is an object with a verb');
    if (record.at !== undefined && !schedule)
        fail('at: this computer does not schedule input at a deadline; send the action now');
    const { verb } = record;
    if (!VERBS.includes(verb))
        fail(`unknown verb ${JSON.stringify(verb)}; one of ${VERBS.join(', ')}`);
    if (!verbs.includes(verb))
        fail(`${verb} is not taken here (${verbs.join(', ')})`);
    const xy = (x, y, what = '') => {
        const px = coord(x, `${what}x`), py = coord(y, `${what}y`);
        if (px < 0 || py < 0 || (frame && (px >= frame.width || py >= frame.height)))
            fail(`${what}(${px}, ${py}) is outside the ${frame ? `${frame.width}×${frame.height} frame` : 'frame'}; coordinates are pixels of the latest frame`);
        return [px, py];
    };
    const basis = record.basis === undefined ? {} : typeof record.basis === 'string' && FRAME_ID.test(record.basis) ? { basis: record.basis } : fail('basis is the id of a frame (f-xxxxxxxx)');
    if (record.mods !== undefined && !(POINTER_VERBS.includes(verb) && verb !== 'move' && !BUTTON_VERBS.includes(verb)))
        fail(`${verb} holds no modifiers (mods is for clicks, drags and scrolls; a key combo is key)`);
    const held = parseMods(record.mods);
    const mods = held.length ? { mods: held.join('+') } : {};
    switch (verb) {
        case 'key': {
            const holdMs = record.holdMs === undefined ? 0 : int(record.holdMs, 'holdMs', { min: 0, max: MAX_HOLD_MS });
            return { verb, key: formatCombo(parseCombo(record.key)), ...(holdMs ? { holdMs } : {}), ...basis };
        }
        case 'type': {
            if (typeof record.text !== 'string' || !record.text)
                fail('type: text is required');
            if ([...record.text].length > maxText)
                fail(`type: at most ${maxText} characters at a time`);
            if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(record.text))
                fail('type: control characters are not typed; use key for enter, tab or escape');
            if (record.textRef !== undefined && !PRIVATE_REF.test(record.textRef)) fail('textRef must be a private value\'s reference (${env:NAME} or ${input:name})');
            return { verb, text: record.text, ...(record.textRef ? { textRef: record.textRef } : {}), ...basis };
        }
        case 'move': {
            const [x, y] = xy(record.x, record.y);
            return { verb, x, y, ...basis };
        }
        case 'elements':
        case 'observe': return { verb };
        case 'press': return { verb, element: elementId(record.element) };
        case 'set_text': {
            const element = elementId(record.element);
            if (typeof record.text !== 'string')
                fail('set_text: text is required (what the field holds after it; "" clears it)');
            if ([...record.text].length > maxText)
                fail(`set_text: at most ${maxText} characters at a time`);
            if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(record.text))
                fail('set_text: control characters are not set; use key for enter, tab or escape');
            return { verb, element, text: record.text };
        }
        case 'scroll': {
            const at = record.x === undefined && record.y === undefined ? {} : (([x, y]) => ({ x, y }))(xy(record.x, record.y));
            const dx = int(record.dx ?? 0, 'dx', { min: -MAX_NOTCHES, max: MAX_NOTCHES }), dy = int(record.dy ?? 0, 'dy', { min: -MAX_NOTCHES, max: MAX_NOTCHES });
            if (!dx && !dy)
                fail('scroll: dx or dy is required');
            return { verb, ...at, dx, dy, ...mods, ...basis };
        }
        case 'drag': {
            const [x, y] = xy(record.x, record.y), [toX, toY] = xy(record.toX, record.toY, 'to ');
            return { verb, x, y, toX, toY, ...mods, ...basis };
        }
        case 'mouse_down':
        case 'mouse_up': {
            const at = record.x === undefined && record.y === undefined ? {} : (([x, y]) => ({ x, y }))(xy(record.x, record.y));
            const button = record.button ?? 'left';
            if (!BUTTONS.includes(button))
                fail(`${verb}: button is one of ${BUTTONS.join(', ')}`);
            return { verb, ...at, button, ...basis };
        }
        case 'wait': return { verb, ms: int(record.ms ?? 500, 'ms', { min: 0, max: MAX_WAIT_MS }) };
        case 'screenshot': {
            if (record.since === undefined)
                return { verb };
            return typeof record.since === 'string' && FRAME_ID.test(record.since) ? { verb, since: record.since } : fail('since is the id of a frame (f-xxxxxxxx)');
        }
        case 'annotate': {
            const out = { verb };
            if (record.drawing !== undefined && record.code !== undefined)
                fail('annotate: a drawing or its code, not both');
            if (record.drawing !== undefined) {
                if (!record.drawing || typeof record.drawing !== 'object')
                    fail('annotate: drawing is an op graph (a <drawing> evaluated: { nodes, outputs })');
                out.drawing = record.drawing;
            }
            if (record.code !== undefined) {
                if (typeof record.code !== 'string' || !record.code.trim() || record.code.length > 64000)
                    fail('annotate: code is the text of a .draw.tsx (a <drawing>), at most 64000 characters');
                out.code = record.code;
            }
            if (record.ttlMs !== undefined)
                out.ttlMs = int(record.ttlMs, 'ttlMs', { min: 100, max: 600000 });
            return out;
        }
        default: {
            if (verb === 'click' && record.element !== undefined) {
                if (record.x !== undefined || record.y !== undefined) fail('click takes element or x and y');
                return { verb, element: elementId(record.element), ...basis };
            }
            const [x, y] = xy(record.x, record.y);
            return { verb, x, y, ...mods, ...basis };
        }
    }
}

/** Patterns are JSON strings: /source/i for text regexes; window and URL accept bare regex sources too. */
export function matchesComputerText(pattern, value, literal = false) {
    if (typeof value !== 'string') return false;
    const parts = /^\/(.*)\/([imu]*)$/.exec(pattern);
    return literal && !parts ? value.includes(pattern) : new RegExp(parts ? parts[1] : pattern, parts ? parts[2] : '').test(value);
}
const pattern = (value, literal = false) => {
    if (typeof value !== 'string' || !value.length || value.length > 256) fail('expectation patterns need 1 to 256 characters');
    try { matchesComputerText(value, '', literal); } catch { fail('invalid expectation regex'); }
    return value;
};
/** Check one action and return it in canonical form: the verb's payload, then its expectation (`window`, `expect`). */
export function validateAction(record, options = {}) {
    const action = canonicalAction(record, options);
    if (record.window !== undefined) action.window = pattern(record.window);
    if (record.expect !== undefined) {
        const e = record.expect;
        if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).some(k => !['focused', 'url', 'text', 'element', 'changed'].includes(k))) fail('expect takes focused, url, text, element or changed');
        const out = {};
        for (const k of ['focused', 'url', 'text']) if (e[k] !== undefined) out[k] = pattern(e[k], k === 'text');
        if (e.changed !== undefined) {
            if (typeof e.changed !== 'boolean') fail('expect.changed is boolean');
            out.changed = e.changed;
        }
        if (e.element !== undefined) {
            const el = e.element;
            if (!el || typeof el !== 'object' || Array.isArray(el) || Object.keys(el).some(k => !['role', 'name'].includes(k)) || typeof el.role !== 'string' || typeof el.name !== 'string' || el.role.length > 200 || el.name.length > 200) fail('expect.element takes role and name');
            out.element = { role: el.role, name: el.name };
        }
        action.expect = out;
    }
    return action;
}
/** Missing observations never satisfy a predicate. The executor's acknowledgement is not an observation. */
export function computerExpectationMisses(expect, seen, changed) {
    const misses = [];
    for (const k of ['focused', 'url', 'text']) if (expect[k] !== undefined && !(matchesComputerText(expect[k], seen[k], k === 'text') || (k === 'focused' && matchesComputerText(expect[k], seen.window?.class)))) misses.push(k);
    if (expect.changed !== undefined && changed !== expect.changed) misses.push('changed');
    if (expect.element && !seen.elements?.some(e => e.role === expect.element.role && e.name === expect.element.name)) misses.push('element');
    return misses;
}

// ─── the action as JSON Schema: what the computer declares to agents (MCP, the platform's live controls) ───────────
const num = description => ({ type: 'number', description });
const XY = (w, h) => ({ x: { ...num('pixel column of the latest frame'), minimum: 0, ...(w ? { maximum: w - 1 } : {}) }, y: { ...num('pixel row of the latest frame'), minimum: 0, ...(h ? { maximum: h - 1 } : {}) } });
const MODS = { type: 'string', maxLength: 40, description: 'modifiers held during the action: shift, ctrl, alt, super, joined by +' };
const BASIS = { type: 'string', maxLength: 10, description: 'the id of the frame this action was planned on; refused as stale if the screen changed since' };
const ELEMENT = { type: 'string', maxLength: 12, pattern: '^e-[0-9]+$', description: 'the id of an element of the latest elements answer (e-1, e-2 …)' };
const BUTTON = { type: 'string', enum: BUTTONS, description: 'the button (default left); it stays down until mouse_up, and stop releases it' };
const AT = { type: 'integer', minimum: 0, description: 'send at this epoch-millisecond deadline; the session fires it from its own timer, records the send, and answers change unknown (the frame stream is the observation)' };
/** Each verb's payload schema, for a frame of `frame` ({ width, height }) or unbounded. Bounded JSON Schema only.
 *  `schedule` adds `at` to the input verbs, for a driver that fires an action at its own deadline; `speculative` adds
 *  `window` and `expect` to every verb, for a caller that sends a script of actions with their expectations. */
export function actionSchemas(frame = null, { schedule = false, speculative = true } = {}) {
    const xy = XY(frame?.width, frame?.height);
    const regex = { type: 'string', minLength: 1, maxLength: 256 };
    const expect = { type: 'object', additionalProperties: false, properties: { focused: regex, url: regex, text: regex, changed: { type: 'boolean' }, element: { type: 'object', additionalProperties: false, required: ['role', 'name'], properties: { role: { type: 'string', maxLength: 200 }, name: { type: 'string', maxLength: 200 } } } } };
    const obj = (properties, required = []) => ({ type: 'object', properties: { ...properties, ...(speculative ? { window: regex, expect } : {}) }, required, additionalProperties: false });
    const at = schedule ? { at: AT } : {};
    const click = obj({ ...xy, mods: MODS, basis: BASIS, ...at }, ['x', 'y']);
    return {
        click: speculative ? { ...click, properties: { ...click.properties, element: ELEMENT }, required: [], oneOf: [{ required: ['x', 'y'], not: { required: ['element'] } }, { required: ['element'], not: { anyOf: [{ required: ['x'] }, { required: ['y'] }] } }] } : click, double_click: click, triple_click: click, right_click: click, middle_click: click,
        move: obj({ ...xy, basis: BASIS, ...at }, ['x', 'y']),
        drag: obj({ ...xy, toX: xy.x, toY: xy.y, mods: MODS, basis: BASIS, ...at }, ['x', 'y', 'toX', 'toY']),
        mouse_down: obj({ ...xy, button: BUTTON, basis: BASIS, ...at }),
        mouse_up: obj({ ...xy, button: BUTTON, basis: BASIS, ...at }),
        scroll: obj({ ...xy, dx: { type: 'integer', minimum: -MAX_NOTCHES, maximum: MAX_NOTCHES }, dy: { type: 'integer', minimum: -MAX_NOTCHES, maximum: MAX_NOTCHES, description: 'wheel notches; positive scrolls down' }, mods: MODS, basis: BASIS, ...at }),
        key: obj({ key: { type: 'string', minLength: 1, maxLength: 64, description: 'a key or a combo: enter, ctrl+l, ctrl+shift+t' }, holdMs: { type: 'integer', minimum: 0, maximum: 60000, description: 'hold the key down this many milliseconds before releasing it (absent: a tap)' }, basis: BASIS, ...at }, ['key']),
        type: obj({ text: { type: 'string', minLength: 1, maxLength: MAX_TEXT }, textRef: { type: 'string', pattern: '^\\$\\{env:[A-Za-z_][A-Za-z0-9_]*\\}$', description: 'private input reference; records keep this instead of text' }, basis: BASIS, ...at }, ['text']),
        elements: obj({}),
        observe: obj({}),
        press: obj({ element: ELEMENT }, ['element']),
        set_text: obj({ element: ELEMENT, text: { type: 'string', maxLength: MAX_TEXT, description: 'what the field holds after it; "" clears it' } }, ['element', 'text']),
        wait: obj({ ms: { type: 'integer', minimum: 0, maximum: MAX_WAIT_MS } }),
        screenshot: obj({ since: { type: 'string', maxLength: 10, description: 'the id of the frame you show; when the screen still shows it the answer is unchanged, with no pixels' } }),
        annotate: obj({ drawing: { type: 'object', description: 'an op graph of a <drawing> (shapes, text, paths)' }, code: { type: 'string', maxLength: 64000, description: 'or the code of a .draw.tsx: export default () => (<drawing width={W} height={H}><layer>…</layer></drawing>)' }, ttlMs: { type: 'integer', minimum: 100, maximum: 600000 } })
    };
}
/** The sentence that states the coordinate space to an agent, for a frame of w×h. */
export const coordinateRule = frame => frame
    ? `Coordinates are pixels of the latest ${frame.width}×${frame.height} frame of this computer (0,0 top left); the host maps them to the screen.`
    : 'Coordinates are pixels of the latest frame of this computer (0,0 top left); take a screenshot first.';

/**
 * The verbs a remote agent loop sends a computer over the platform link (it sees frames through the frame stream).
 * The element verbs are not among them yet: the api worker's own agent loop has no accessibility observation, so it
 * would have no ids to act on (docs/next.md § computer use).
 */
export const PLATFORM_VERBS = Object.freeze([...INPUT_VERBS, 'wait']);
/**
 * The control channel a computer declares on the platform wire (host-core ControlSpec): one channel `computer`, the
 * input verbs and `wait`, each with its payload schema bounded by the frame, and the coordinate rule as its label.
 * The SDKs' `desktop` vocabulary is generated from it (scripts/sdk/generate-sdks.mts).
 */
export function computerControlSpecs(frame = null) {
    const schemas = actionSchemas(frame, { speculative: false });
    return [{ channelId: 'computer', kind: 'computer', label: `Computer. ${coordinateRule(frame)}`, actions: [...PLATFORM_VERBS], payloadSchema: Object.fromEntries(PLATFORM_VERBS.map(v => [v, schemas[v]])) }];
}
/**
 * What an action can leave pressed if it stops early (a stop kills the tool mid-action): the keys of a combo and the
 * modifiers of a pointer action, the button of a click or drag, or unknown keys for typed text.
 */
export function mayHold(a) {
    const mods = a?.mods ? parseMods(a.mods) : [];
    switch (a?.verb) {
        case 'key': {
            const { mods: m, key } = parseCombo(a.key);
            return { keys: [...m, key], buttons: [] };
        }
        case 'type': return { keys: ['(typed text: any key)'], buttons: [] };
        case 'drag': return { keys: mods, buttons: ['left'] };
        case 'mouse_down': return { keys: [], buttons: [a.button ?? 'left'] };
        case 'scroll': return { keys: mods, buttons: [] };
        default: return CLICKS[a?.verb] ? { keys: mods, buttons: [CLICKS[a.verb][0]] } : { keys: [], buttons: [] };
    }
}

// ─── which tools run here ─────────────────────────────────────────────────────────────────────────────────────────
/** The graphical session of a Linux host: 'wayland', 'x11' or null. */
export function linuxSession(env = {}) {
    const session = String(env.XDG_SESSION_TYPE ?? '').toLowerCase();
    if (session === 'wayland' || (!session && env.WAYLAND_DISPLAY && !env.DISPLAY))
        return 'wayland';
    if (session === 'x11' || env.DISPLAY)
        return 'x11';
    return null;
}
/** Which tool drives input here: { platform, tool } or { tool: null, reason }. `env` is the host's environment. */
export function inputBackend(platform, env = {}) {
    if (platform === 'linux') {
        const session = linuxSession(env);
        if (session === 'wayland')
            return { platform, tool: 'ydotool', session };
        if (session === 'x11')
            return { platform, tool: 'xdotool', session };
        return { platform, tool: null, reason: 'no graphical session (neither X11 nor Wayland) on this host' };
    }
    if (platform === 'darwin')
        return { platform, tool: 'osascript', pointer: 'cliclick' };
    if (platform === 'win32')
        return { platform, tool: 'powershell' };
    return { platform, tool: null, reason: `no OS input backend for ${platform}` };
}
/**
 * Which tool captures the screen here, in order of preference: X11 xwd; Wayland grim (wlroots compositors), else the
 * xdg-desktop-portal Screenshot call (GNOME, KDE; `has` says which tools are installed); macOS screencapture; Windows
 * PowerShell CopyFromScreen.
 */
export function captureBackend(platform, env = {}, has = () => true) {
    if (platform === 'linux') {
        const session = linuxSession(env);
        if (session === 'x11')
            return { platform, tool: 'xwd', format: 'xwd' };
        if (session === 'wayland')
            return has('grim') ? { platform, tool: 'grim', format: 'ppm' } : { platform, tool: 'gdbus', format: 'png', portal: true };
        return { platform, tool: null, reason: 'no graphical session (neither X11 nor Wayland) on this host' };
    }
    if (platform === 'darwin')
        return { platform, tool: 'screencapture', format: 'png' };
    if (platform === 'win32')
        return { platform, tool: 'powershell', format: 'bmp' };
    return { platform, tool: null, reason: `no screen capture for ${platform}` };
}
/**
 * Which tool reads this computer's accessibility tree, and so grounds an element action: AT-SPI on Linux (the
 * helper `drivers/atspi.py`, over the session's D-Bus). macOS (AX) and Windows (UI Automation) are not read yet
 * (docs/next.md § computer use).
 */
export function accessibilityBackend(platform, { readers = {} } = {}) {
    if (platform === 'linux')
        return { platform, tool: 'python3', helper: 'atspi.py' };
    // A reader of another platform's tree is an application's own program (Computatrum ships macOS AX and Windows UI
    // Automation readers): it takes one JSON command and answers one JSON object, the contract of atspi.py.
    if (readers[platform])
        return { platform, tool: readers[platform], helper: readers[platform] };
    return { platform, tool: null, reason: `the accessibility tree is read on Linux over AT-SPI here; ${platform === 'darwin' ? 'macOS AX' : platform === 'win32' ? 'Windows UI Automation' : `the tree on ${platform}`} is not built (docs/next.md § computer use)` };
}
/** The argv of one accessibility command: the Linux helper is a script python3 runs; a platform reader takes the JSON alone. */
export const accessibilityArgs = (backend, helperPath, op) => backend.platform === 'linux' ? ['-W', 'ignore', helperPath, JSON.stringify(op)] : [JSON.stringify(op)];

/** How to install a missing tool, for the message the person sees. */
export const INSTALL_HINT = Object.freeze({
    xdotool: 'install xdotool (apt install xdotool, dnf install xdotool)',
    ydotool: 'install ydotool and run ydotoold with access to /dev/uinput (apt install ydotool)',
    cliclick: 'install cliclick (brew install cliclick) for pointer input; keys and typing use osascript',
    osascript: 'osascript ships with macOS',
    powershell: 'powershell.exe ships with Windows',
    xwd: 'install xwd (apt install x11-apps, dnf install xwd)',
    grim: 'install grim (wlroots compositors: Sway, Hyprland)',
    gdbus: 'gdbus ships with GLib; the desktop also needs xdg-desktop-portal with a Screenshot backend',
    xrandr: 'install xrandr (apt install x11-xserver-utils)',
    python3: 'install python3 with PyGObject and AT-SPI (apt install python3-gi gir1.2-atspi-2.0 at-spi2-core)',
    screencapture: 'screencapture ships with macOS; grant Screen Recording to the host in System Settings'
});

// ─── monitors: the region a frame shows ───────────────────────────────────────────────────────────────────────────
/**
 * `xrandr --listmonitors` → [{ index, name, primary, x, y, width, height }] in X11 pixels. A line reads
 * ` 0: +*DP-1 1920/600x1080/340+0+0  DP-1`.
 */
export function parseXrandrMonitors(text) {
    const out = [];
    for (const line of String(text).split('\n')) {
        const m = /^\s*(\d+):\s+\+?(\*?)(\S+)\s+(\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/.exec(line);
        if (m)
            out.push({ index: Number(m[1]), primary: m[2] === '*', name: m[3], width: Number(m[4]), height: Number(m[5]), x: Number(m[6]), y: Number(m[7]) });
    }
    return out;
}
/**
 * The region to capture: one monitor (by index, or the primary) or the whole desktop ('all'). `desktop` is the
 * captured image's size (the root window); `monitors` the list above. A host with no monitor list shows the desktop.
 */
export function pickRegion(monitors, desktop, monitor = 'primary') {
    const all = { x: 0, y: 0, width: desktop.width, height: desktop.height, name: 'desktop' };
    if (monitor === 'all' || !monitors?.length)
        return all;
    const m = monitor === 'primary' ? monitors.find(x => x.primary) ?? monitors[0] : monitors.find(x => x.index === Number(monitor));
    if (!m)
        fail(`no monitor ${monitor} (${monitors.map(x => x.index).join(', ')})`);
    return { x: m.x, y: m.y, width: m.width, height: m.height, name: m.name };
}

// ─── capture commands ─────────────────────────────────────────────────────────────────────────────────────────────
/** JXA that prints the screens as JSON: frame in global top-left points and the backing scale (macOS). */
const MAC_SCREENS = 'ObjC.import("AppKit"); var s = $.NSScreen.screens, n = s.count, main = s.objectAtIndex(0).frame, out = []; for (var i = 0; i < n; i++) { var x = s.objectAtIndex(i), f = x.frame; out.push({ index: i + 1, primary: i === 0, x: Math.round(f.origin.x), y: Math.round(main.size.height - f.origin.y - f.size.height), width: Math.round(f.size.width), height: Math.round(f.size.height), scale: x.backingScaleFactor }); } JSON.stringify(out)';
/** The process that lists monitors here, or null. Its output goes to parseMonitors. */
export function monitorsCommand(capture) {
    switch (capture.tool) {
        case 'xwd': return { file: 'xrandr', args: ['--listmonitors'] };
        case 'screencapture': return { file: 'osascript', args: ['-l', 'JavaScript', '-e', MAC_SCREENS] };
        case 'powershell': return { file: 'powershell.exe', args: powershellArgs('Add-Type -AssemblyName System.Windows.Forms; $i = 0; $o = @(); foreach ($s in [System.Windows.Forms.Screen]::AllScreens) { $b = $s.Bounds; $o += @{ index = $i; primary = $s.Primary; x = $b.X; y = $b.Y; width = $b.Width; height = $b.Height }; $i++ }; [Console]::Out.Write((ConvertTo-Json -Compress @($o)))') };
        default: return null;
    }
}
export function parseMonitors(capture, stdout) {
    if (capture.tool === 'xwd')
        return parseXrandrMonitors(stdout);
    try {
        const list = JSON.parse(String(stdout).trim());
        return Array.isArray(list) ? list : [list];
    }
    catch {
        return [];
    }
}
/**
 * The process that captures. `region` is in the input tool's units. X11 and Wayland capture the whole desktop (the
 * host crops); macOS captures one display by its number (`display`, 1 = main) into `file` (`format` png, or jpg for a
 * recording; `cursor` draws the pointer, which a person watching a recording needs and an agent's frame does not);
 * Windows captures the region and writes a BMP to stdout.
 */
export function captureCommand(capture, { region = null, display = 1, file = null, format = 'png', cursor = false } = {}) {
    switch (capture.tool) {
        case 'xwd': return { file: 'xwd', args: ['-root', '-silent'] };
        case 'grim': return { file: 'grim', args: ['-t', 'ppm', '-'] };
        case 'screencapture':
            if (!file)
                fail('screencapture writes a file: name one');
            if (format !== 'png' && format !== 'jpg')
                fail(`screencapture writes png or jpg here, not ${format}`);
            return { file: 'screencapture', args: ['-x', ...(cursor ? ['-C'] : []), '-t', format, '-D', String(int(display, 'display', { min: 1, max: 64 })), file], output: file };
        case 'powershell': {
            const r = region ?? { x: 0, y: 0, width: 0, height: 0 };
            for (const v of [r.x, r.y, r.width, r.height])
                int(v, 'region', { min: -100000 });
            const whole = !region ? '$v = [System.Windows.Forms.SystemInformation]::VirtualScreen; $x = $v.X; $y = $v.Y; $w = $v.Width; $h = $v.Height' : `$x = ${r.x}; $y = ${r.y}; $w = ${r.width}; $h = ${r.height}`;
            return { file: 'powershell.exe', args: powershellArgs(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; ${whole}; $b = New-Object System.Drawing.Bitmap $w, $h; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($x, $y, 0, 0, $b.Size); $m = New-Object System.IO.MemoryStream; $b.Save($m, [System.Drawing.Imaging.ImageFormat]::Bmp); $o = [Console]::OpenStandardOutput(); $o.Write($m.ToArray(), 0, [int]$m.Length); $o.Flush()`) };
        }
        default: fail(capture.reason ?? `no capture command for ${capture.tool}`);
    }
}

/**
 * The xdg-desktop-portal Screenshot call (Wayland on GNOME and KDE), as two gdbus processes: a monitor that waits for
 * the request's Response signal, and the call. `token` names the request; the answer's `uri` is a file:// PNG.
 */
export function portalScreenshotCommands(token) {
    if (!/^[a-z0-9_]{4,40}$/.test(token))
        fail('portal token: 4 to 40 lowercase letters, digits or _');
    return {
        monitor: { file: 'gdbus', args: ['monitor', '--session', '--dest', 'org.freedesktop.portal.Desktop'] },
        call: { file: 'gdbus', args: ['call', '--session', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop', '--method', 'org.freedesktop.portal.Screenshot.Screenshot', '', `{'handle_token': <'${token}'>, 'interactive': <false>}`] }
    };
}
/** The uri of the portal's answer to request `token` in gdbus monitor output, or null; a refusal throws. */
export function portalAnswer(text, token) {
    for (const line of String(text).split('\n')) {
        if (!line.includes(`/${token}:`) || !line.includes('Response'))
            continue;
        const code = /Response \(uint32 (\d+)/.exec(line)?.[1];
        if (code && code !== '0')
            fail(`the desktop portal refused the screenshot (response ${code}); allow screenshots for this host in the desktop's settings`);
        const uri = /'uri': <'([^']+)'>/.exec(line)?.[1];
        if (uri)
            return uri;
    }
    return null;
}

// ─── input commands ───────────────────────────────────────────────────────────────────────────────────────────────
const steps = (n, a, b) => Array.from({ length: n }, (_, i) => Math.round(a + (b - a) * (i + 1) / n));
const DRAG_STEPS = 12;
const modsOf = a => a.mods ? parseMods(a.mods) : [];

// X11: xdotool
const XKEY = { enter: 'Return', tab: 'Tab', escape: 'Escape', backspace: 'BackSpace', delete: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', insert: 'Insert', back: 'XF86Back', ctrl: 'ctrl', shift: 'shift', alt: 'alt', super: 'super', '-': 'minus', '=': 'equal', '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', ';': 'semicolon', "'": 'apostrophe', ',': 'comma', '.': 'period', '/': 'slash', '`': 'grave' };
const xkey = k => XKEY[k] ?? (/^f\d+$/.test(k) ? k.toUpperCase() : k);
const XBUTTON = { left: 1, middle: 2, right: 3 };
/** xdotool argument lists (each one process: `xdotool ...args`) for a validated action in input units. */
export function xdotoolCommands(a, { typeDelayMs = 12 } = {}) {
    const mods = modsOf(a), down = mods.length ? ['keydown', mods.map(xkey).join('+')] : [], up = mods.length ? ['keyup', mods.map(xkey).join('+')] : [];
    if (CLICKS[a.verb]) {
        const [button, count] = CLICKS[a.verb];
        return [['mousemove', String(a.x), String(a.y), ...down, 'click', '--repeat', String(count), '--delay', '80', String(XBUTTON[button]), ...up]];
    }
    switch (a.verb) {
        case 'key': {
            const { mods: m, key } = parseCombo(a.key);
            const combo = [...m, key].map(xkey).join('+');
            // A held key is one xdotool call: down, its own sleep, up. The game reads it for the frames in between.
            if (a.holdMs) return [['keydown', combo, 'sleep', (a.holdMs / 1000).toFixed(3), 'keyup', combo]];
            return [['key', '--clearmodifiers', combo]];
        }
        case 'type': return [['type', '--delay', String(typeDelayMs), '--', a.text]];
        case 'move': return [['mousemove', String(a.x), String(a.y)]];
        case 'scroll': {
            const args = a.x === undefined ? [] : ['mousemove', String(a.x), String(a.y)];
            args.push(...down);
            if (a.dy)
                args.push('click', '--repeat', String(Math.abs(a.dy)), a.dy > 0 ? '5' : '4');
            if (a.dx)
                args.push('click', '--repeat', String(Math.abs(a.dx)), a.dx > 0 ? '7' : '6');
            return [[...args, ...up]];
        }
        case 'drag': {
            const xs = steps(DRAG_STEPS, a.x, a.toX), ys = steps(DRAG_STEPS, a.y, a.toY);
            return [['mousemove', String(a.x), String(a.y), ...down, 'mousedown', '1', 'sleep', '0.06', ...xs.flatMap((x, i) => ['mousemove', String(x), String(ys[i]), 'sleep', '0.012']), 'sleep', '0.06', 'mouseup', '1', ...up]];
        }
        case 'mouse_down':
        case 'mouse_up': return [[...(a.x === undefined ? [] : ['mousemove', String(a.x), String(a.y)]), a.verb === 'mouse_down' ? 'mousedown' : 'mouseup', String(XBUTTON[a.button ?? 'left'])]];
    }
}
/** xdotool releases for keys and buttons a stop may have left down. */
export function xdotoolRelease({ keys = [], buttons = [] }) {
    const k = keys.filter(x => !x.startsWith('('));
    return [[...(k.length ? ['keyup', k.map(xkey).join('+')] : []), ...buttons.flatMap(b => ['mouseup', String(XBUTTON[b])])]].filter(x => x.length);
}

// Wayland: ydotool 1.x (Linux input event codes, uinput)
const LINUX_KEY = { esc: 1, '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11, '-': 12, '=': 13, backspace: 14, tab: 15, q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25, '[': 26, ']': 27, enter: 28, ctrl: 29, a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38, ';': 39, "'": 40, '`': 41, shift: 42, '\\': 43, z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50, ',': 51, '.': 52, '/': 53, alt: 56, space: 57, f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64, f7: 65, f8: 66, f9: 67, f10: 68, f11: 87, f12: 88, home: 102, up: 103, pageup: 104, left: 105, right: 106, end: 107, down: 108, pagedown: 109, insert: 110, delete: 111, super: 125, back: 158 };
LINUX_KEY.escape = LINUX_KEY.esc;
const YBUTTON = { left: 0, right: 1, middle: 2 };
const hex = n => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
/** ydotool argument lists for a validated action (ydotool does not chain, so a click at a point is two processes). */
export function ydotoolCommands(a) {
    const to = (x, y) => ['mousemove', '--absolute', '-x', String(x), '-y', String(y)];
    const mods = modsOf(a).map(m => LINUX_KEY[m]), down = mods.length ? [['key', ...mods.map(c => `${c}:1`)]] : [], up = mods.length ? [['key', ...[...mods].reverse().map(c => `${c}:0`)]] : [];
    if (CLICKS[a.verb]) {
        const [button, count] = CLICKS[a.verb];
        return [to(a.x, a.y), ...down, ['click', '--repeat', String(count), '--next-delay', '80', hex(0xC0 | YBUTTON[button])], ...up];
    }
    switch (a.verb) {
        case 'key': {
            const { mods: m, key } = parseCombo(a.key), codes = [...m, key].map(k => LINUX_KEY[k]);
            const down = ['key', ...codes.map(c => `${c}:1`)], up = ['key', ...codes.reverse().map(c => `${c}:0`)];
            // ydotool has no in-call sleep, so the hold is the caller's wait between two calls.
            return a.holdMs ? [down, { file: 'sleep', args: [(a.holdMs / 1000).toFixed(3)] }, up] : [['key', ...down.slice(1), ...up.slice(1)]];
        }
        case 'type': return [['type', '--', a.text]];
        case 'move': return [to(a.x, a.y)];
        case 'scroll': {
            // REL_WHEEL is positive up, REL_HWHEEL positive right.
            const wheel = ['mousemove', '--wheel', '-x', String(a.dx), '-y', String(-a.dy)];
            return [...(a.x === undefined ? [] : [to(a.x, a.y)]), ...down, wheel, ...up];
        }
        case 'drag': {
            const xs = steps(DRAG_STEPS, a.x, a.toX), ys = steps(DRAG_STEPS, a.y, a.toY);
            return [to(a.x, a.y), ...down, ['click', hex(0x40 | YBUTTON.left)], ...xs.map((x, i) => to(x, ys[i])), ['click', hex(0x80 | YBUTTON.left)], ...up];
        }
        case 'mouse_down':
        case 'mouse_up': return [...(a.x === undefined ? [] : [to(a.x, a.y)]), ['click', hex((a.verb === 'mouse_down' ? 0x40 : 0x80) | YBUTTON[a.button ?? 'left'])]];
    }
}
export function ydotoolRelease({ keys = [], buttons = [] }) {
    const codes = keys.filter(k => LINUX_KEY[k] !== undefined).map(k => LINUX_KEY[k]);
    return [...(codes.length ? [['key', ...codes.map(c => `${c}:0`)]] : []), ...buttons.map(b => ['click', hex(0x80 | YBUTTON[b])])];
}

// macOS: osascript (System Events) for keys and text, cliclick for the pointer
/**
 * What cliclick cannot do (a wheel, the middle button) goes through CoreGraphics from JXA: `osascript -l JavaScript`
 * with the numbers as argv (validated integers, never spliced into the script). CGEventCreateScrollWheelEvent2 is the
 * non-variadic form (macOS 10.13+). A positive wheel value scrolls up/left, so the code negates dy/dx.
 */
const MAC_SCROLL = 'function run(argv) { ObjC.import("CoreGraphics"); var e = $.CGEventCreateScrollWheelEvent2($(), $.kCGScrollEventUnitLine, 2, -Number(argv[0]), -Number(argv[1]), 0); $.CGEventPost($.kCGHIDEventTap, e); return "ok"; }';
const MAC_MIDDLE = 'function run(argv) { ObjC.import("CoreGraphics"); var p = $.CGPointMake(Number(argv[0]), Number(argv[1])); [$.kCGEventOtherMouseDown, $.kCGEventOtherMouseUp].forEach(function (k) { $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), k, p, $.kCGMouseButtonCenter)); }); return "ok"; }';
const MAC_KEYCODE = { enter: 36, tab: 48, space: 49, backspace: 51, escape: 53, delete: 117, home: 115, end: 119, pageup: 116, pagedown: 121, left: 123, right: 124, down: 125, up: 126, f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111 };
const MAC_MOD = { ctrl: 'control down', shift: 'shift down', alt: 'option down', super: 'command down' };
const MAC_MOD_CODE = { ctrl: 59, shift: 56, alt: 58, super: 55 };
/** cliclick's modifier names (kd:/ku:). */
const CLI_MOD = { ctrl: 'ctrl', shift: 'shift', alt: 'alt', super: 'cmd' };
/** cliclick takes a negative coordinate (a display left of or above the main one) with a leading `=`. */
const cxy = (x, y) => `${x < 0 ? '=' : ''}${x},${y < 0 ? '=' : ''}${y}`;
/**
 * macOS commands: { file: 'osascript' | 'cliclick', args }. Text and characters travel as argv, never inside the
 * script; modifiers and key codes come from fixed tables. `ctrl` stays Control: the code never turns it into Command.
 */
export function macCommands(a) {
    const osa = lines => ({ file: 'osascript', args: lines.flatMap(l => ['-e', l]) });
    const cli = (...args) => ({ file: 'cliclick', args });
    const mods = modsOf(a), kd = mods.length ? [`kd:${mods.map(m => CLI_MOD[m]).join(',')}`] : [], ku = mods.length ? [`ku:${mods.map(m => CLI_MOD[m]).join(',')}`] : [];
    if (CLICKS[a.verb]) {
        const [button, count] = CLICKS[a.verb];
        if (button === 'middle') {
            if (mods.length)
                fail('middle_click: modifiers are not held for the middle button on macOS');
            return [{ file: 'osascript', args: ['-l', 'JavaScript', '-e', MAC_MIDDLE, String(a.x), String(a.y)] }];
        }
        return [cli(...kd, `${button === 'right' ? 'rc' : ['c', 'dc', 'tc'][count - 1]}:${cxy(a.x, a.y)}`, ...ku)];
    }
    switch (a.verb) {
        case 'key': {
            const { mods: m, key } = parseCombo(a.key);
            const using = m.length ? ` using {${m.map(x => MAC_MOD[x]).join(', ')}}` : '';
            if (MODIFIERS.includes(key))
                return [osa([`tell application "System Events" to key code ${MAC_MOD_CODE[key]}`])];
            if (key === 'insert' || key === 'back')
                fail(`key: macOS keyboards have no ${key} key`);
            if (MAC_KEYCODE[key] !== undefined)
                return [osa([`tell application "System Events" to key code ${MAC_KEYCODE[key]}${using}`])];
            const c = osa(['on run argv', `tell application "System Events" to keystroke (item 1 of argv)${using}`, 'end run']);
            return [{ ...c, args: [...c.args, key] }];
        }
        case 'type': {
            const c = osa(['on run argv', 'tell application "System Events" to keystroke (item 1 of argv)', 'end run']);
            return [{ ...c, args: [...c.args, a.text] }];
        }
        case 'move': return [cli(`m:${cxy(a.x, a.y)}`)];
        case 'scroll': return [...(a.x === undefined && !kd.length ? [] : [cli(...(a.x === undefined ? [] : [`m:${cxy(a.x, a.y)}`]), ...kd)]), { file: 'osascript', args: ['-l', 'JavaScript', '-e', MAC_SCROLL, String(a.dy ?? 0), String(a.dx ?? 0)] }, ...(ku.length ? [cli(...ku)] : [])];
        case 'drag': {
            const xs = steps(DRAG_STEPS, a.x, a.toX), ys = steps(DRAG_STEPS, a.y, a.toY);
            return [cli(...kd, `dd:${cxy(a.x, a.y)}`, ...xs.map((x, i) => `dm:${cxy(x, ys[i])}`), `du:${cxy(a.toX, a.toY)}`, ...ku)];
        }
        case 'mouse_down':
        case 'mouse_up': {
            // cliclick holds only the left button (dd:/du:); `.` is where the pointer is now.
            if ((a.button ?? 'left') !== 'left')
                fail(`${a.verb}: only the left button is held on macOS`);
            return [cli(`${a.verb === 'mouse_down' ? 'dd' : 'du'}:${a.x === undefined ? '.,.' : cxy(a.x, a.y)}`)];
        }
    }
}
export function macRelease({ keys = [], buttons = [] }) {
    const mods = keys.filter(k => CLI_MOD[k]);
    const args = [...(mods.length ? [`ku:${mods.map(m => CLI_MOD[m]).join(',')}`] : []), ...(buttons.includes('left') ? ['du:.,.'] : [])];
    return args.length ? [{ file: 'cliclick', args }] : [];
}

// Windows: PowerShell + user32 SendInput
const VK = { enter: 0x0D, tab: 0x09, escape: 0x1B, backspace: 0x08, delete: 0x2E, space: 0x20, left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, insert: 0x2D, back: 0xA6, ctrl: 0x11, shift: 0x10, alt: 0x12, super: 0x5B };
for (let i = 1; i <= 12; i++)
    VK[`f${i}`] = 0x6F + i;
/** Windows virtual-key code for a canonical key; punctuation resolves at run time with VkKeyScan (layout-aware). */
export const windowsVk = k => VK[k] ?? (/^[a-z]$/.test(k) ? k.toUpperCase().charCodeAt(0) : /^[0-9]$/.test(k) ? k.charCodeAt(0) : null);
const WIN_PRELUDE = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class HL {
  [StructLayout(LayoutKind.Sequential)] public struct MI { public int dx; public int dy; public int data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct U { [FieldOffset(0)] public MI mi; [FieldOffset(0)] public KI ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public U u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  static void Send(INPUT i) { if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("SendInput was blocked (" + Marshal.GetLastWin32Error() + ")"); }
  public static void Mouse(uint flags, int data) { var i = new INPUT(); i.type = 0; i.u.mi.flags = flags; i.u.mi.data = data; Send(i); }
  public static void Key(ushort vk, bool up) { var i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.flags = up ? 2u : 0u; Send(i); }
  public static ushort Vk(char c) { short v = VkKeyScan(c); if (v == -1) throw new Exception("no key for " + c + " on this layout"); return (ushort)(v & 0xff); }
  public static void Text(string s) { foreach (char c in s) { var i = new INPUT(); i.type = 1; i.u.ki.scan = c; i.u.ki.flags = 4; Send(i); i.u.ki.flags = 6; Send(i); System.Threading.Thread.Sleep(4); } }
}
'@
[HL]::SetProcessDPIAware() | Out-Null
`;
const MOUSE_FLAGS = { left: [0x0002, 0x0004], right: [0x0008, 0x0010], middle: [0x0020, 0x0040] };
const b64 = bytes => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let s = ''; for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    s += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < bytes.length ? A[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? A[n & 63] : '=');
} return s; };
const utf8 = s => new TextEncoder().encode(s);
const utf16le = s => { const out = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[2 * i] = c & 0xff;
    out[2 * i + 1] = c >> 8;
} return out; };
const vkExpr = k => { const v = windowsVk(k); return v !== null ? `0x${v.toString(16)}` : `[HL]::Vk([char]${k.charCodeAt(0)})`; };
/** The PowerShell script body for a validated action (numbers inline; text as base64 UTF-8, never as script). */
export function windowsScript(a) {
    const at = (x, y) => `[HL]::SetCursorPos(${x}, ${y}) | Out-Null`;
    const press = b => `[HL]::Mouse(${MOUSE_FLAGS[b][0]}, 0); [HL]::Mouse(${MOUSE_FLAGS[b][1]}, 0)`;
    const sleep = ms => `Start-Sleep -Milliseconds ${ms}`;
    const mods = modsOf(a).map(vkExpr), down = mods.map(k => `[HL]::Key(${k}, $false)`), up = [...mods].reverse().map(k => `[HL]::Key(${k}, $true)`);
    if (CLICKS[a.verb]) {
        const [button, count] = CLICKS[a.verb];
        return [at(a.x, a.y), ...down, ...Array.from({ length: count }, (_, i) => [press(button), ...(i < count - 1 ? [sleep(60)] : [])]).flat(), ...up].join('\n');
    }
    switch (a.verb) {
        case 'key': {
            const { mods: m, key } = parseCombo(a.key), keys = [...m, key].map(vkExpr);
            return [...keys.map(k => `[HL]::Key(${k}, $false)`), ...[...keys].reverse().map(k => `[HL]::Key(${k}, $true)`)].join('\n');
        }
        case 'type': return `[HL]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(utf8(a.text))}')))`;
        case 'move': return at(a.x, a.y);
        case 'scroll': return [...(a.x === undefined ? [] : [at(a.x, a.y)]), ...down, ...(a.dy ? [`[HL]::Mouse(0x0800, ${-120 * a.dy})`] : []), ...(a.dx ? [`[HL]::Mouse(0x1000, ${120 * a.dx})`] : []), ...up].join('\n');
        case 'drag': {
            const xs = steps(DRAG_STEPS, a.x, a.toX), ys = steps(DRAG_STEPS, a.y, a.toY);
            return [at(a.x, a.y), ...down, `[HL]::Mouse(${MOUSE_FLAGS.left[0]}, 0)`, sleep(60), ...xs.flatMap((x, i) => [at(x, ys[i]), sleep(12)]), sleep(60), `[HL]::Mouse(${MOUSE_FLAGS.left[1]}, 0)`, ...up].join('\n');
        }
        case 'mouse_down':
        case 'mouse_up': return [...(a.x === undefined ? [] : [at(a.x, a.y)]), `[HL]::Mouse(${MOUSE_FLAGS[a.button ?? 'left'][a.verb === 'mouse_down' ? 0 : 1]}, 0)`].join('\n');
    }
}
export function windowsRelease({ keys = [], buttons = [] }) {
    const lines = [...keys.filter(k => windowsVk(k) !== null).map(k => `[HL]::Key(${vkExpr(k)}, $true)`), ...buttons.map(b => `[HL]::Mouse(${MOUSE_FLAGS[b][1]}, 0)`)];
    return lines.join('\n');
}
/** powershell.exe arguments running `body` after the SendInput prelude; -EncodedCommand keeps quoting out of it. */
export const powershellArgs = body => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64(utf16le(WIN_PRELUDE + body + '\n'))];
/**
 * The Windows desktop recording: ONE PowerShell process that captures `region` (physical pixels; null: the whole
 * virtual screen) with CopyFromScreen every `intervalMs`, encodes each capture as JPEG at `quality` and writes it to
 * stdout as a 4-byte little-endian length, then the JPEG. One process for the whole recording, because powershell.exe
 * takes about half a second to start: a process per frame (the computer driver's way, right for one screenshot) would
 * cap a recording near 2 frames a second. The script ends when stdout closes (the host stopped reading) or it is killed.
 * Read the output with readFramePackets.
 */
export function windowsFrameLoop({ region = null, intervalMs = 100, quality = 80 } = {}) {
    int(intervalMs, 'intervalMs', { min: 10, max: 60000 });
    int(quality, 'quality', { min: 1, max: 100 });
    const area = region
        ? `$x = ${int(region.x, 'region', { min: -100000 })}; $y = ${int(region.y, 'region', { min: -100000 })}; $w = ${int(region.width, 'region', { min: 1 })}; $h = ${int(region.height, 'region', { min: 1 })}`
        : '$v = [System.Windows.Forms.SystemInformation]::VirtualScreen; $x = $v.X; $y = $v.Y; $w = $v.Width; $h = $v.Height';
    return { file: 'powershell.exe', args: powershellArgs(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
${area}; $intervalMs = ${intervalMs}
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]${quality})
$b = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($b)
$o = [Console]::OpenStandardOutput()
$clock = [System.Diagnostics.Stopwatch]::StartNew()
while ($true) {
  $t0 = $clock.ElapsedMilliseconds
  $g.CopyFromScreen($x, $y, 0, 0, $b.Size)
  $m = New-Object System.IO.MemoryStream
  $b.Save($m, $codec, $ep)
  $o.Write([BitConverter]::GetBytes([int]$m.Length), 0, 4); $o.Write($m.ToArray(), 0, [int]$m.Length); $o.Flush()
  $rest = $intervalMs - ($clock.ElapsedMilliseconds - $t0); if ($rest -gt 0) { Start-Sleep -Milliseconds $rest }
}`) };
}
/**
 * A reader of length-prefixed packets (windowsFrameLoop's stdout): push(chunk) → the whole packets it completes, in
 * order. Bytes of a packet not yet whole wait for the next chunk. A length over `max` is a broken stream: it throws.
 */
export function readFramePackets({ max = 64 << 20 } = {}) {
    let buf = new Uint8Array(0);
    return {
        get pending() { return buf.length; },
        push(chunk) {
            const c = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            const next = new Uint8Array(buf.length + c.length);
            next.set(buf, 0);
            next.set(c, buf.length);
            buf = next;
            const out = [];
            while (buf.length >= 4) {
                const n = (buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) >>> 0;
                if (n === 0 || n > max)
                    fail(`frame packet of ${n} bytes: the stream is broken`);
                if (buf.length < 4 + n)
                    break;
                out.push(buf.slice(4, 4 + n));
                buf = buf.subarray(4 + n);
            }
            return out;
        }
    };
}
/** Decode an -EncodedCommand argument (tests, and showing the person what would run). */
export function decodePowershell(encoded) {
    const bin = atob(encoded);
    let s = '';
    for (let i = 0; i < bin.length; i += 2)
        s += String.fromCharCode(bin.charCodeAt(i) | (bin.charCodeAt(i + 1) << 8));
    return s;
}
/**
 * Every process one action takes on this backend, in input units: [{ file, args }]. The caller runs them in order,
 * once each, and stops at the first failure (no retry).
 */
export function commandsFor(backend, action) {
    switch (backend.tool) {
        case 'xdotool': return xdotoolCommands(action, backend).map(args => ({ file: 'xdotool', args }));
        // A ydotool hold names its wait as a plain `sleep`, the one command here that is not ydotool's.
        case 'ydotool': return ydotoolCommands(action).map(step => (Array.isArray(step) ? { file: 'ydotool', args: step } : step));
        case 'osascript': return macCommands(action);
        case 'powershell': return [{ file: 'powershell.exe', args: powershellArgs(windowsScript(action)) }];
        default: fail(backend.reason ?? 'no OS input backend');
    }
}
/**
 * The processes that release keys and buttons a stop may have left down ({ keys, buttons } from mayHold). A release
 * is a safing input: it is recorded like any other and sent once; its outcome is reported, never assumed.
 */
export function releaseCommands(backend, held) {
    switch (backend.tool) {
        case 'xdotool': return xdotoolRelease(held).map(args => ({ file: 'xdotool', args }));
        case 'ydotool': return ydotoolRelease(held).map(args => ({ file: 'ydotool', args }));
        case 'osascript': return macRelease(held);
        case 'powershell': {
            const body = windowsRelease(held);
            return body ? [{ file: 'powershell.exe', args: powershellArgs(body) }] : [];
        }
        default: return [];
    }
}
/** Text that is pasted rather than typed on Linux: long, or with characters outside ASCII (each of those costs a keymap change). */
export const PASTE_CHARS = 40;
export const pastes = text => text.length >= PASTE_CHARS || /[^\x20-\x7e]/.test(text);
/**
 * Paste `text` through the clipboard: { get, set, paste } commands for the Linux backends (xclip on X11, wl-copy on
 * Wayland), or null where typing is fine as it is. `get` reads what the clipboard held, to put it back after; `set`
 * takes the text on stdin and is `quiet` (xclip keeps serving the selection after it returns).
 */
export function pasteCommands(backend, text) {
    if (backend.tool === 'xdotool') return { get: { file: 'xclip', args: ['-selection', 'clipboard', '-o'] }, set: { file: 'xclip', args: ['-selection', 'clipboard', '-i'], input: text, quiet: true }, paste: { file: 'xdotool', args: ['key', '--clearmodifiers', 'ctrl+v'] } };
    if (backend.tool === 'ydotool') return { get: { file: 'wl-paste', args: ['--no-newline'] }, set: { file: 'wl-copy', args: [], input: text, quiet: true }, paste: { file: 'ydotool', args: ['key', `${LINUX_KEY.ctrl}:1`, `${LINUX_KEY.v}:1`, `${LINUX_KEY.v}:0`, `${LINUX_KEY.ctrl}:0`] } };
    return null;
}
/**
 * Where the real pointer is now: { file, args, parse(stdout) → { x, y } in input units } or null where the backend
 * cannot say (ydotool). A driver that parks the person's pointer reads it before an action and puts it back after.
 */
export function pointerQueryCommand(backend) {
    const num = /(-?\d+)\D+?(-?\d+)/;
    switch (backend.tool) {
        case 'xdotool': return { file: 'xdotool', args: ['getmouselocation', '--shell'], parse: out => { const x = /X=(-?\d+)/.exec(out), y = /Y=(-?\d+)/.exec(out); return x && y ? { x: Number(x[1]), y: Number(y[1]) } : null; } };
        case 'osascript': return { file: 'cliclick', args: ['p'], parse: out => { const m = num.exec(String(out).replace(/^[^\d-]*position:?\s*/i, '')); return m ? { x: Number(m[1]), y: Number(m[2]) } : null; } };
        case 'powershell': return { file: 'powershell.exe', args: powershellArgs('Add-Type -AssemblyName System.Windows.Forms\n$p = [System.Windows.Forms.Cursor]::Position\nWrite-Output "$($p.X) $($p.Y)"'), parse: out => { const m = num.exec(out); return m ? { x: Number(m[1]), y: Number(m[2]) } : null; } };
        default: return null;
    }
}
/** The process that puts the real pointer at (x, y) (input units) without a click: { file, args } or null. */
export function pointerMoveCommand(backend, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    switch (backend.tool) {
        case 'xdotool': case 'ydotool': case 'osascript': case 'powershell': return commandsFor(backend, { verb: 'move', x: Math.round(x), y: Math.round(y) })[0];
        default: return null;
    }
}
/** The action with its coordinates in the input tool's units (./screen-frames.js toInput). */
export function inInputUnits(action, frame, toInput) {
    if (!frame || action.x === undefined)
        return action;
    const [x, y] = toInput(action.x, action.y, frame);
    if (action.verb !== 'drag')
        return { ...action, x, y };
    const [toX, toY] = toInput(action.toX, action.toY, frame);
    return { ...action, x, y, toX, toY };
}
