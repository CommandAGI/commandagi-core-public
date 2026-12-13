/**
 * Keybindings: which key sequence runs which command (core/commands.js). Pure: no DOM.
 *
 * Write a combination as VS Code does, with `Mod` for Command on macOS and Control elsewhere:
 * `Mod+Shift+P`, `Ctrl+Tab`, `Mod+Alt+ArrowLeft`, `F2`, `Mod+1`. Modifiers come first in the order Mod, Ctrl, Alt,
 * Shift; the key is a letter or digit (upper case), a punctuation character, or a named key (Enter, Escape, Tab,
 * Space, Backspace, Delete, Insert, Home, End, PageUp, PageDown, ArrowLeft/Right/Up/Down, F1–F24).
 *
 * A **chord** is two combinations in a row, separated by a space, as VS Code writes them: `Mod+K Mod+S`. After the
 * first, the shell waits for the second (any other key, or Escape, abandons it). When a combination starts a chord
 * that applies now, the shell does not run that combination on its own.
 *
 * A **binding** is a key sequence, optionally with a `when` clause — `{ "key": "Mod+K Mod+G", "when": "paneKind ==
 * world" }` — that says in which state it applies (`parseWhen` below: context keys, `!`, `&&`, `||`, comparisons,
 * parentheses). Without `when` a binding applies wherever its command does.
 *
 * The defaults are the `keys` each command declares (strings or { key, when }). The person remaps them with one
 * setting (core/settings.js), `workbench.keybindings`, an object keyed by command id. There is no keybindings.json:
 * one settings model.
 *
 *   "workbench.keybindings": {
 *     "pane.split-right": "Mod+\\",                          // replaces the command's default keys
 *     "pane.split-down": ["Mod+Shift+\\", "F6"],             // several
 *     "tab.new": null,                                       // no key at all (also [])
 *     "world.open.fab-cell": "Mod+K Mod+1",                   // a chord; any command, including computed ones
 *     "pane.zoom": { "key": "F11", "when": "panes > 1 && !phone" }   // only in that state
 *   }
 *
 * Levels merge key by key (merge rule `entries`), broad → specific, like every other setting.
 */
const NAMED = ['Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ContextMenu'];
const NAMED_LOWER = new Map(NAMED.map(k => [k.toLowerCase(), k]));
const ALIASES = { esc: 'Escape', return: 'Enter', del: 'Delete', ins: 'Insert', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', pgup: 'PageUp', pgdn: 'PageDown', ' ': 'Space', spacebar: 'Space' };
const MODS = ['Mod', 'Ctrl', 'Alt', 'Shift'];
const MOD_ALIASES = { mod: 'Mod', cmd: 'Mod', command: 'Mod', meta: 'Mod', super: 'Mod', ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', option: 'Alt', opt: 'Alt', shift: 'Shift' };
const PUNCT = /^[`~!@#$%^&*()\-_=+[\]{}\\|;:'",.<>/?]$/;
function keyName(k) {
    if (/^[a-z0-9]$/i.test(k))
        return k.toUpperCase();
    if (PUNCT.test(k))
        return k;
    const lower = k.toLowerCase();
    if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower))
        return lower.toUpperCase();
    return NAMED_LOWER.get(lower) ?? ALIASES[lower] ?? null;
}
/**
 * The canonical spelling of a combination ("shift+mod+k" → "Mod+Shift+K"). `mac: false` folds Ctrl into Mod (on
 * Windows and Linux they are the same key); `mac: true` keeps them apart; `mac` undefined keeps the spelling as written.
 * Throws on anything that is not one combination.
 */
export function normalizeKey(text, { mac } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 64)
        throw Error(`not a key combination: ${JSON.stringify(text)}`);
    // "+" as the key itself: "Mod++" or a lone "+".
    const raw = text.trim(), parts = raw === '+' ? ['+'] : raw.endsWith('++') ? [...raw.slice(0, -2).split('+'), '+'] : raw.split('+');
    const mods = new Set();
    let key = null;
    parts.forEach((p, i) => {
        const part = p.trim(), mod = MOD_ALIASES[part.toLowerCase()];
        if (i < parts.length - 1) {
            if (!mod)
                throw Error(`${raw}: ${JSON.stringify(part)} is not a modifier (Mod, Ctrl, Alt, Shift)`);
            if (mods.has(mod))
                throw Error(`${raw}: ${mod} twice`);
            mods.add(mod);
            return;
        }
        key = part ? keyName(part) : null;
        if (!key)
            throw Error(`${raw}: ${JSON.stringify(part)} is not a key`);
    });
    if (mac === false && mods.delete('Ctrl'))
        mods.add('Mod');
    return [...MODS.filter(m => mods.has(m)), key].join('+');
}
/** Whether a combination holds a modifier that makes it a shortcut rather than typing (Mod, Ctrl or Alt), or an F key. */
export const isShortcut = combo => /(^|\+)(Mod|Ctrl|Alt)\+/.test(combo) || /(^|\+)F\d+$/.test(combo);
const CODE_KEY = /^(?:Key([A-Z])|Digit([0-9]))$/;
/**
 * The combination a keydown event is, or null (a lone modifier, a dead key). `event` is anything with key, code,
 * metaKey, ctrlKey, altKey, shiftKey. Letters and digits come from `code`, so Shift+1 is "Shift+1" and Alt+K is
 * "Alt+K" whatever character the layout makes of them.
 */
export function keyOfEvent(event, { mac = false } = {}) {
    const { key = '', code = '' } = event ?? {};
    if (['Meta', 'Control', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(key))
        return null;
    const m = CODE_KEY.exec(code);
    const name = m ? (m[1] ?? m[2]) : keyName(key === ' ' ? 'Space' : key);
    if (!name)
        return null;
    const mods = [];
    if (mac ? event.metaKey : event.ctrlKey)
        mods.push('Mod');
    if (mac && event.ctrlKey)
        mods.push('Ctrl');
    if (event.altKey)
        mods.push('Alt');
    // Shift is part of a punctuation character already ("?" is Shift+/). Keep it for letters, digits and named keys.
    if (event.shiftKey && !(PUNCT.test(name) && !m))
        mods.push('Shift');
    return [...mods, name].join('+');
}
/** A combination as the platform shows it: ⌘⇧P on macOS, Ctrl+Shift+P elsewhere. */
export function keyLabel(combo, { mac = false } = {}) {
    if (/\S\s+\S/.test(String(combo).trim())) // a chord: each combination as the platform shows it
        return String(combo).trim().split(/\s+/).map(c => keyLabel(c, { mac })).join(' ');
    const parts = String(combo).split('+').filter((p, i, a) => p || i === a.length - 1).map(p => p || '+');
    const arrows = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
    if (mac) {
        const sym = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↩', Escape: '⎋', Backspace: '⌫', Tab: '⇥', ...arrows };
        return parts.map(p => sym[p] ?? p).join('');
    }
    return parts.map(p => ({ Mod: 'Ctrl', ...arrows })[p] ?? p).join('+');
}
/** A key sequence's canonical spelling: one combination, or a chord of two ("mod+k  mod+s" → "Mod+K Mod+S"). */
export function normalizeSequence(text, { mac } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 130)
        throw Error(`not a key sequence: ${JSON.stringify(text)}`);
    const parts = text.trim().split(/\s+/);
    if (parts.length > 2)
        throw Error(`${text.trim()}: a chord is two combinations ("Mod+K Mod+S"), not ${parts.length}`);
    return parts.map(p => normalizeKey(p, { mac })).join(' ');
}
/*
 * `when` clauses: VS Code's small expression language over the shell's context keys (app.js `keyContext`, listed in
 * docs/regions.md): panes (how many panes the tab shows), phone, cinema, zoomed, inputFocus, paneKind (what the
 * focused pane shows: files, world, devices, an app id …), file (the focused project file, or null), fileExt (".gcode"),
 * editor (the editor showing it), world (the focused world's id).
 * Grammar: or := and ("||" and)* · and := unary ("&&" unary)* · unary := "!" unary | "(" or ")" | compare ·
 * compare := operand (("==" | "!=" | "<" | "<=" | ">" | ">=") operand)? · operand := key | 'string' | "string" |
 * number | true | false. A bare key is its truthiness; on the right of a comparison a bare word is a string (VS Code's
 * `paneKind == world`). An unknown key is undefined (falsy). Parsing never evaluates code.
 */
const WHEN_TOKEN = /\s*(?:(\|\||&&|==|!=|<=|>=|[<>!()])|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w.-]*))/y;
/** Parse a `when` clause into a tree (throws on a malformed one). */
export function parseWhen(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 500)
        throw Error(`not a when clause: ${JSON.stringify(text)}`);
    const src = text.trim(), tokens = [];
    const re = new RegExp(WHEN_TOKEN.source, 'y');
    // An error says where: `.at` and `.to` are offsets into the trimmed clause, so an editor can mark the place.
    const failAt = (why, at, to) => { throw Object.assign(Error(`when "${src}": ${why}`), { at, to: Math.max(to, at + 1), reason: why }); };
    while (re.lastIndex < src.length) {
        const at = re.lastIndex, m = re.exec(src), start = at + (src.slice(at).length - src.slice(at).trimStart().length);
        if (!m) {
            if (!src.slice(at).trim())
                break;
            const bad = src.slice(start).match(/^\S+/)[0];
            failAt(`cannot read "${bad}"`, start, start + bad.length);
        }
        const pos = { at: start, to: re.lastIndex };
        if (m[1])
            tokens.push({ op: m[1], ...pos });
        else if (m[2])
            tokens.push({ value: m[2].slice(1, -1).replace(/\\(.)/g, '$1'), ...pos });
        else if (m[3])
            tokens.push({ value: Number(m[3]), ...pos });
        else
            tokens.push({ ...(m[4] === 'true' ? { value: true } : m[4] === 'false' ? { value: false } : { key: m[4] }), ...pos });
    }
    let i = 0;
    const isOp = op => tokens[i]?.op === op;
    const fail = why => { const t = tokens[Math.min(i, tokens.length - 1)]; failAt(why, t ? (i >= tokens.length ? t.to : t.at) : 0, t ? (i >= tokens.length ? t.to + 1 : t.to) : 1); };
    function operand(right) {
        const t = tokens[i++];
        if (!t || t.op)
            fail('expected a key or a value');
        return t.key !== undefined ? (right ? { value: t.key } : { key: t.key }) : { value: t.value };
    }
    function unary() {
        if (isOp('!')) {
            i++;
            return { not: unary() };
        }
        if (isOp('(')) {
            i++;
            const inner = or();
            if (!isOp(')'))
                fail('a ( is not closed');
            i++;
            return inner;
        }
        const left = operand(false), op = tokens[i]?.op;
        if (['==', '!=', '<', '<=', '>', '>='].includes(op)) {
            i++;
            return { cmp: op, left, right: operand(true) };
        }
        return left;
    }
    function and() {
        const all = [unary()];
        while (isOp('&&')) {
            i++;
            all.push(unary());
        }
        return all.length === 1 ? all[0] : { and: all };
    }
    function or() {
        const any = [and()];
        while (isOp('||')) {
            i++;
            any.push(and());
        }
        return any.length === 1 ? any[0] : { or: any };
    }
    const tree = or();
    if (i < tokens.length)
        fail(`unexpected "${tokens[i].op ?? tokens[i].key ?? tokens[i].value}"`);
    return tree;
}
/** Evaluate a parsed `when` clause against a context object (context key → value). */
export function evalWhen(tree, ctx = {}) {
    const val = n => n.key !== undefined ? ctx?.[n.key] : n.value;
    if (tree.not)
        return !evalWhen(tree.not, ctx);
    if (tree.and)
        return tree.and.every(t => evalWhen(t, ctx));
    if (tree.or)
        return tree.or.some(t => evalWhen(t, ctx));
    if (tree.cmp) {
        const a = val(tree.left), b = val(tree.right), same = a === b || (a != null && String(a) === String(b));
        switch (tree.cmp) {
            case '==': return same;
            case '!=': return !same;
            case '<': return Number(a) < Number(b);
            case '<=': return Number(a) <= Number(b);
            case '>': return Number(a) > Number(b);
            default: return Number(a) >= Number(b);
        }
    }
    return !!val(tree);
}
/** One binding as written ("Mod+K", or { key, when? }) → { key, when } in canonical spelling, or throws. */
export function normalizeBinding(b, { mac } = {}) {
    if (typeof b === 'string')
        return { key: normalizeSequence(b, { mac }), when: null };
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.key !== 'string' || Object.keys(b).some(k => k !== 'key' && k !== 'when'))
        throw Error(`a binding is "Mod+K" or { "key": "Mod+K", "when": "…" }: ${JSON.stringify(b)}`);
    if (b.when !== undefined && b.when !== null)
        parseWhen(b.when);
    return { key: normalizeSequence(b.key, { mac }), when: b.when == null ? null : String(b.when).trim() };
}
/** The value check for the `workbench.keybindings` setting: { command id: binding | [bindings] | null }. */
export function checkKeybindings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 500)
        return false;
    for (const [id, keys] of Object.entries(value)) {
        if (!/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9_-]*)+$/.test(id))
            return false;
        if (keys === null)
            continue;
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.length > 8)
            return false;
        try {
            list.forEach(k => normalizeBinding(k));
        }
        catch {
            return false;
        }
    }
    return true;
}
const firstOf = seq => seq.split(' ')[0];
const whenTest = when => {
    if (!when)
        return () => true;
    const tree = parseWhen(when);
    return ctx => { try {
        return evalWhen(tree, ctx);
    }
    catch {
        return false;
    } };
};
/**
 * The keymap: defaults from `commands` ([{ id, keys?, editing? }], keys being bindings) overridden by `user`
 * ({ id: bindings | null }). `editing: false` on a command stops its keys while the person types in a field. A
 * sequence whose first combination has no Mod/Ctrl/Alt (and is not an F key) never fires while the person types,
 * whatever the command says.
 * → { bindings(), keysFor(id), bindingsFor(id), commandFor(sequence), resolve(pressed, ctx, accept?), conflicts(),
 *     firesWhileEditing(id, sequence) }
 */
export function createKeymap({ commands = [], user = {}, mac = false } = {}) {
    const norm = b => { const n = normalizeBinding(b, { mac }); return { ...n, test: whenTest(n.when) }; };
    const defaults = new Map(), editing = new Map(), order = [];
    for (const c of commands) {
        if (!c?.id || defaults.has(c.id))
            continue;
        order.push(c.id);
        const list = [];
        for (const k of c.keys ?? [])
            try {
                list.push(norm(k));
            }
            catch { /* validateCommand reports a bad default; a keymap never throws over one */ }
        defaults.set(c.id, list);
        editing.set(c.id, c.editing !== false);
    }
    const own = new Map();
    for (const [id, keys] of Object.entries(user ?? {})) {
        const list = keys === null ? [] : Array.isArray(keys) ? keys : [keys];
        try {
            const seen = new Set(), out = [];
            for (const b of list.map(norm))
                if (!seen.has(`${b.key}\n${b.when ?? ''}`)) {
                    seen.add(`${b.key}\n${b.when ?? ''}`);
                    out.push(b);
                }
            own.set(id, out);
        }
        catch { /* the settings schema reports a bad value; a keymap never throws over one */ }
        if (!defaults.has(id))
            order.push(id);
    }
    const entriesFor = id => own.get(id) ?? defaults.get(id) ?? [];
    // Every binding, a person's first, then defaults in registration order: the first that applies runs.
    const all = [];
    for (const pass of ['user', 'default'])
        for (const id of order)
            if ((pass === 'user') === own.has(id))
                for (const b of entriesFor(id))
                    all.push({ command: id, ...b });
    const plainOf = b => ({ key: b.key, when: b.when });
    return {
        /** Every command with keys or a remapping: [{ command, keys, entries, defaults, source: 'default' | 'user' }]. */
        bindings: () => order.map(id => ({ command: id, keys: entriesFor(id).map(b => b.key), entries: entriesFor(id).map(plainOf), defaults: (defaults.get(id) ?? []).map(b => b.key), source: own.has(id) ? 'user' : 'default' })),
        /** A command's key sequences (whatever their `when`). */
        keysFor: id => entriesFor(id).map(b => b.key),
        /** A command's bindings: [{ key, when }]. */
        bindingsFor: id => entriesFor(id).map(plainOf),
        /** The command a sequence runs, ignoring `when` (null when none). A person's binding wins over a default. */
        commandFor: seq => all.find(b => b.key === seq)?.command ?? null,
        /**
         * What `pressed` (the combinations so far: one, or the two of a chord) does in state `ctx`: { command, binding }
         * to run, { pending: true } when it starts a chord that applies here (the chord wins over a key of its own), or
         * null. `accept(command id, binding)` filters further (the command applies here; typing in a field).
         */
        resolve(pressed, ctx = {}, accept = () => true) {
            const seq = pressed.join(' '), ok = b => b.test(ctx) && accept(b.command, plainOf(b));
            if (pressed.length === 1 && all.some(b => b.key.includes(' ') && firstOf(b.key) === seq && ok(b)))
                return { pending: true };
            const hit = all.find(b => b.key === seq && ok(b));
            return hit ? { command: hit.command, binding: plainOf(hit) } : null;
        },
        /**
         * Sequences bound to more than one command under the same `when` (or both without): [{ key, when?, commands }];
         * the first one runs. A key that also starts a chord under the same `when` appears with the chord's command
         * (the chord wins).
         */
        conflicts: () => {
            const groups = new Map(), at = b => `${b.key}\n${b.when ?? ''}`;
            for (const b of all) {
                const g = groups.get(at(b)) ?? { key: b.key, when: b.when, commands: [] };
                if (!g.commands.includes(b.command))
                    g.commands.push(b.command);
                groups.set(at(b), g);
            }
            for (const b of all)
                if (b.key.includes(' ')) {
                    const g = groups.get(at({ key: firstOf(b.key), when: b.when }));
                    if (g && !g.commands.includes(b.command))
                        g.commands.push(b.command);
                }
            return [...groups.values()].filter(g => g.commands.length > 1).map(g => g.when ? g : { key: g.key, commands: g.commands });
        },
        /** Every place two bindings can both apply (same key, or a key that starts a chord, under clauses that can hold together): see bindingOverlaps. */
        overlaps: () => bindingOverlaps(all.map(b => ({ command: b.command, key: b.key, when: b.when }))),
        /** Every binding in the order the keymap tries them: [{ command, key, when, source: 'user' | 'default' }]. */
        tried: () => all.map(b => ({ command: b.command, key: b.key, when: b.when, source: own.has(b.command) ? 'user' : 'default' })),
        firesWhileEditing: (id, seq) => isShortcut(firstOf(seq)) && (editing.get(id) ?? true)
    };
}
/** The user map after binding `command` to `keys` (a list of bindings; [] unbinds), or with null removing the entry. */
export function keybindingsWith(user, command, keys) {
    const next = { ...(user ?? {}) };
    if (keys === null || keys === undefined)
        delete next[command];
    else
        next[command] = keys.length === 1 ? keys[0] : [...keys];
    return next;
}
/** A binding as settings write it: the sequence alone, or { key, when } when it has a clause. */
export const writtenBinding = b => b.when ? { key: b.key, when: b.when } : b.key;

/*
 * What the keyboard shortcuts app needs to edit a binding well (pure, so it is tested under node): the context keys a
 * `when` clause may read and what each means, a lint of a clause (where it is malformed, which keys nothing sets),
 * whether two clauses can hold at once, completions for the clause being typed, and every place two bindings overlap.
 */
/** The context keys `when` clauses read: what app.js keyContext() answers. The words are the app's (workbench.contextKey.<key>). */
export const CONTEXT_KEYS = [
    { key: 'panes', type: 'number', doc: 'How many panes the tab shows' },
    { key: 'phone', type: 'boolean', doc: 'The phone layout is on' },
    { key: 'cinema', type: 'boolean', doc: 'Cinema mode is on' },
    { key: 'zoomed', type: 'boolean', doc: 'A pane of the tab is zoomed' },
    { key: 'inputFocus', type: 'boolean', doc: 'A text field, list or editor has the keyboard' },
    { key: 'paneKind', type: 'string', doc: 'What the focused pane shows: files, world, devices, or an app id' },
    { key: 'file', type: 'string', doc: 'The project file the focused pane shows, or nothing' },
    { key: 'fileExt', type: 'string', doc: 'That file\'s extension, lower case (".gcode")' },
    { key: 'editor', type: 'string', doc: 'The editor showing that file' },
    { key: 'world', type: 'string', doc: 'The id of the world the focused pane shows' }
];
const CONTEXT_KEY_NAMES = new Set(CONTEXT_KEYS.map(k => k.key));
/** The context keys a parsed clause reads, in order of first use. */
export function whenKeys(tree, out = []) {
    if (!tree)
        return out;
    if (tree.key !== undefined && !out.includes(tree.key))
        out.push(tree.key);
    if (tree.not)
        whenKeys(tree.not, out);
    for (const t of tree.and ?? tree.or ?? [])
        whenKeys(t, out);
    if (tree.cmp) {
        whenKeys(tree.left, out);
        whenKeys(tree.right, out);
    }
    return out;
}
/**
 * A clause as the editor reports it: { ok: true, tree, keys, unknown } or { ok: false, message, at, to } (offsets into
 * the trimmed clause). `unknown` are keys that no context sets. They are legal (an unknown key is false, as in VS
 * Code) but almost always a typo, so the editor warns. An empty clause is no clause: { ok: true, tree: null }.
 */
export function checkWhen(text, { known = CONTEXT_KEY_NAMES } = {}) {
    if (text === undefined || text === null || !String(text).trim())
        return { ok: true, tree: null, keys: [], unknown: [] };
    try {
        const tree = parseWhen(String(text)), keys = whenKeys(tree);
        return { ok: true, tree, keys, unknown: keys.filter(k => !known.has(k)) };
    }
    catch (e) {
        return { ok: false, message: e.reason ?? e.message, at: e.at ?? 0, to: e.to ?? 1 };
    }
}
/** Whether a clause holds in `ctx` ('' or null: always). Malformed clauses hold nowhere. */
export function whenHolds(text, ctx) {
    const c = checkWhen(text);
    return c.ok && (!c.tree || evalWhen(c.tree, ctx));
}
const literals = (tree, key, out = new Set()) => {
    if (!tree)
        return out;
    if (tree.cmp) {
        const sides = [tree.left, tree.right];
        for (const [i, side] of sides.entries()) {
            const other = sides[1 - i];
            if (side.key === key && other.value !== undefined) {
                out.add(other.value);
                if (typeof other.value === 'number') {
                    out.add(other.value - 1);
                    out.add(other.value + 1);
                }
            }
        }
    }
    if (tree.not)
        literals(tree.not, key, out);
    for (const t of tree.and ?? tree.or ?? [])
        literals(t, key, out);
    return out;
};
/** A clause's value in a context where only `ctx`'s own keys are known: true, false, or undefined (not known yet). */
function evalKnown(tree, ctx) {
    const known = n => n.key === undefined || Object.hasOwn(ctx, n.key);
    if (tree.not) {
        const v = evalKnown(tree.not, ctx);
        return v === undefined ? undefined : !v;
    }
    if (tree.and || tree.or) {
        const all = tree.and ?? tree.or, stop = !!tree.or;
        let open = false;
        for (const t of all) {
            const v = evalKnown(t, ctx);
            if (v === stop)
                return stop;
            open ||= v === undefined;
        }
        return open ? undefined : !stop;
    }
    if (tree.cmp ? !known(tree.left) || !known(tree.right) : !known(tree))
        return undefined;
    return evalWhen(tree, ctx);
}
const extOf = file => /\.[^./]+$/.exec(file)?.[0].toLowerCase() ?? null;
const isSet = v => v !== undefined && v !== null;
const typeOf = Object.fromEntries(CONTEXT_KEYS.map(k => [k.key, k.type]));
/**
 * The contexts the shell can be in (app.js keyContext): a key holds a value of its type; a world is named only while the
 * focused pane is a world view; a file, its extension and its editor only while it shows a file (an editor also for an
 * untitled document), and the extension is the file's. → whether `ctx` (its keys assigned so far) can occur.
 */
function possible(ctx) {
    const has = k => Object.hasOwn(ctx, k), v = k => ctx[k];
    for (const [k, value] of Object.entries(ctx)) {
        const type = typeOf[k];
        if (!isSet(value) || !type)
            continue;
        if (type === 'boolean' ? typeof value !== 'boolean' : type === 'number' ? !(Number.isInteger(value) && value >= 1) : typeof value === 'boolean')
            return false;
    }
    if (has('paneKind') && has('world') && isSet(v('world')) && v('paneKind') !== 'world')
        return false;
    if (has('paneKind') && has('file') && isSet(v('file')) && v('paneKind') !== 'files')
        return false;
    if (has('file') && has('fileExt')) {
        const file = v('file'), ext = v('fileExt') ?? null;
        if (!isSet(file) ? ext !== null : file !== 'other' && ext !== extOf(String(file)))
            return false;
    }
    if (has('editor') && has('file') && has('paneKind') && isSet(v('editor')) && !isSet(v('file')) && v('paneKind') !== 'untitled')
        return false;
    return true;
}
/** Keys that decide whether another key can be set (possible), and the values they take for it. */
const IMPLIED = { world: { paneKind: ['world'] }, file: { paneKind: ['files'] }, fileExt: { file: [], paneKind: ['files'] }, editor: { file: [], paneKind: ['files', 'untitled'] } };
/**
 * Whether two clauses (text or null) can hold at once in a context the shell can be in (possible): → { overlap,
 * example?, approximate? }. It tries the values each key is compared with (and the ones around a number, true/false,
 * nothing and "something else") over every key either clause reads, and the keys those depend on; a branch where either
 * clause is already false, or that cannot occur, is not walked further. `example` is a context where both hold. A
 * search that walks more than `limit` branches says { overlap: true, approximate: true } (they may overlap).
 */
export function whenOverlap(a, b, { limit = 200000 } = {}) {
    const ca = checkWhen(a), cb = checkWhen(b);
    if (!ca.ok || !cb.ok)
        return { overlap: false };
    if (!ca.tree || !cb.tree)
        return { overlap: true, example: {} };
    const read = [...new Set([...ca.keys, ...cb.keys])], keys = [...read], extra = {};
    for (const k of read)
        for (const [dep, vals] of Object.entries(IMPLIED[k] ?? {})) {
            if (!keys.includes(dep))
                keys.push(dep);
            extra[dep] ??= new Set();
            for (const val of vals)
                extra[dep].add(val);
        }
    const domains = keys.map(k => {
        const vals = new Set([undefined, null, true, false, 'other', 0, 1, 2, ...(extra[k] ?? [])]);
        for (const l of [...literals(ca.tree, k), ...literals(cb.tree, k)])
            vals.add(l);
        if (k === 'fileExt')
            for (const f of [...literals(ca.tree, 'file'), ...literals(cb.tree, 'file')])
                vals.add(extOf(String(f)));
        return [...vals];
    });
    let walked = 0;
    const ctx = {}, walk = i => {
        if (++walked > limit)
            throw walk;
        if (!possible(ctx) || evalKnown(ca.tree, ctx) === false || evalKnown(cb.tree, ctx) === false)
            return false;
        if (i === keys.length)
            return evalWhen(ca.tree, ctx) && evalWhen(cb.tree, ctx);
        for (const v of domains[i]) {
            ctx[keys[i]] = v;
            if (walk(i + 1))
                return true;
        }
        delete ctx[keys[i]];
        return false;
    };
    try {
        if (!walk(0))
            return { overlap: false };
    }
    catch (e) {
        if (e !== walk)
            throw e;
        return { overlap: true, approximate: true };
    }
    return { overlap: true, example: Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== undefined)) };
}
/**
 * Completions for the clause being typed, at `caret`: { from, to, items: [{ label, detail?, insert }] } — replace
 * text[from..to] by an item's `insert`. After a comparison operator it offers the values the key is known to take
 * (`values`: { key: [..] } from the shell: app ids for paneKind, editor ids, world ids …). Elsewhere it offers context
 * keys and `true`/`false`; the person types the operators.
 */
export function completeWhen(text, caret = String(text).length, { values = {}, keys = CONTEXT_KEYS } = {}) {
    const before = String(text).slice(0, caret), word = /([A-Za-z_][\w.-]*)?$/.exec(before)[1] ?? '', from = caret - word.length, head = before.slice(0, from);
    const cmp = /([A-Za-z_][\w.-]*)\s*(==|!=|<=|>=|<|>)\s*$/.exec(head);
    if (cmp) {
        const pool = values[cmp[1]] ?? (keys.find(k => k.key === cmp[1])?.type === 'boolean' ? [true, false] : []);
        return { from, to: caret, items: pool.map(String).filter(v => v.toLowerCase().startsWith(word.toLowerCase())).slice(0, 12).map(v => ({ label: v, insert: /^[A-Za-z_][\w.-]*$/.test(v) ? v : `'${v.replace(/'/g, "\\'")}'` })) };
    }
    const wantsKey = /(^|&&|\|\||!|\()\s*$/.test(head);
    if (!wantsKey && !word)
        return { from, to: caret, items: [] };
    const items = keys.filter(k => k.key.toLowerCase().startsWith(word.toLowerCase()) && k.key !== word).slice(0, 12).map(k => ({ label: k.key, detail: k.type, insert: k.key }));
    if (wantsKey && 'true'.startsWith(word.toLowerCase()) && word && word !== 'true')
        items.push({ label: 'true', insert: 'true' });
    return { from, to: caret, items };
}
/**
 * Every place two bindings can both apply, for the conflicts view: [{ key, entries: [{ command, key, when, first }],
 * example, approximate? }], where `first` marks the binding that runs when they all apply (a person's remap, then
 * defaults in registration order). Two bindings overlap when they have the same key and clauses that can hold
 * together, or when one key is also the first combination of another binding's chord (the chord wins over the lone
 * key). Bindings of one command never conflict.
 * `list` is [{ command, key, when }] in the order the keymap tries them.
 */
export function bindingOverlaps(list) {
    const firstOf = seq => seq.split(' ')[0], groups = new Map();
    list.forEach((a, i) => {
        for (const b of list.slice(i + 1)) {
            if (a.command === b.command)
                continue;
            const same = a.key === b.key, chord = !same && ((a.key.includes(' ') && firstOf(a.key) === b.key) || (b.key.includes(' ') && firstOf(b.key) === a.key));
            if (!same && !chord)
                continue;
            const o = whenOverlap(a.when, b.when);
            if (!o.overlap)
                continue;
            // One group per lone key (or per exact sequence): the chords that start with it join the commands bound to it.
            const id = same ? a.key : (a.key.includes(' ') ? b.key : a.key), g = groups.get(id) ?? { key: id, entries: [], example: o.example, ...(o.approximate ? { approximate: true } : {}), chord: false };
            g.chord = g.chord || chord;
            for (const e of [a, b])
                if (!g.entries.some(x => x.command === e.command && x.key === e.key && (x.when ?? '') === (e.when ?? '')))
                    g.entries.push({ command: e.command, key: e.key, when: e.when ?? null, first: false });
            groups.set(id, g);
        }
    });
    const order = new Map(list.map((b, i) => [`${b.command}\n${b.key}\n${b.when ?? ''}`, i]));
    return [...groups.values()].map(g => {
        g.entries.sort((x, y) => (order.get(`${x.command}\n${x.key}\n${x.when ?? ''}`) ?? 0) - (order.get(`${y.command}\n${y.key}\n${y.when ?? ''}`) ?? 0));
        // A lone key that starts a chord loses to the chord; among the rest the first tried runs.
        const chordEntry = g.chord ? g.entries.find(e => e.key.includes(' ')) : null;
        (chordEntry ?? g.entries[0]).first = true;
        return g;
    });
}
