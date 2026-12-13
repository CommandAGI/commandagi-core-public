/**
 * Keyboard shortcuts: the shell's keymap (domain/world/keybindings.js) and the app that edits it — VS Code's keyboard
 * shortcuts editor, in a pane. It lists every command in the registry (domain/world/commands.js) with its keys, the
 * `when` clause of each, and their origin: the default, or the settings level that remaps it.
 * `workbench.keybindings` follows the settings levels like every setting (global → user → project, merged command by
 * command; the most specific wins). The app writes a change to the level chosen in its header: by default your personal
 * settings.json (~/.commandagi/settings.json locally, your user folder when hosted), or this folder's
 * `settings.json` for a per-project remap. Nothing else stores keys.
 *
 *   search        words match a command's title, id, category, keys and clause; `@user`, `@default`, `@conflicts`,
 *                 `@unbound`, `@bound`, `@level:project`, `@when:paneKind`, `@id:pane` narrow it. "record keys" makes
 *                 the keyboard the query (one combination, or a chord) and finds what is bound to it.
 *   a binding     press "change"/"add" (or double-click / Enter on a row). A dialog records the combination (or a
 *                 chord, two in a row) or takes it typed. It edits the `when` clause with completion of the context
 *                 keys and of their values, marks a malformed clause, and warns of keys that nothing sets. It says
 *                 whether the clause holds now, lists the other bindings of the keys (and which runs first), and
 *                 names the level it saves to.
 *   conflicts     a view of every place where two bindings can both apply (the same key, or a key that starts a
 *                 chord, under clauses that can hold together; domain `bindingOverlaps` finds a context where both
 *                 do), with the one that runs first, and a way to change or remove either.
 *   levels        each settings level: its file, the commands it remaps, and reset-all for it.
 *
 * configureKeybindings({ commands, header, render, toast, mac, current, context, values }) once; then:
 *   currentKeymap()          the keymap now (defaults + the merged setting), rebuilt when settings change
 *   renderKeybindings(ctx)   the app's render({ detail })
 */
import { h, button, notice } from './dom.js';
import { createKeymap, keyOfEvent, keyLabel, keybindingsWith, normalizeSequence, writtenBinding, isShortcut, checkWhen, whenHolds, whenOverlap, completeWhen, CONTEXT_KEYS } from '../../domain/world/keybindings.js';
import { confirmDialog } from './dialogs.js';
import { shownLabel } from './commands.js';
import { l10n, levelLabel } from './i18n.js';
import { ensureEditorStyles } from './editors/save.js';
import { setting, onSettings, updateSetting, personalLevel, writableLevels, settingsLayer, settingsFileOf, settingsOrder } from './prefs.js';
const KEY = 'workbench.keybindings';
/** Combinations that a browser tab keeps for itself. The page never sees them (the desktop app does). */
const BROWSER_KEPT = new Set(['Mod+W', 'Mod+T', 'Mod+N', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+Shift+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Mod+Q', 'Mod+L', 'Mod+R', 'Mod+Shift+R', 'F5', 'F11', 'F12', 'Mod+Tab']);
let services = null, cached = null, recording = null, liveTable = null;
onSettings(() => { cached = null; });
export function configureKeybindings(s) { services = s; cached = null; }
/** The keymap now: every command's default keys, remapped by the merged `workbench.keybindings`. */
export function currentKeymap() {
    if (!services)
        return createKeymap();
    // Providers compute some commands (one per world, per editor), and these come and go. Rebuild when their ids change.
    const all = services.commands.all(), ids = all.map(c => c.id).join('\n');
    if (!cached || cached.ids !== ids)
        cached = { ids, map: createKeymap({ commands: all, user: setting(KEY), mac: services.mac }) };
    return cached.map;
}
/** How a combination reads on this platform. */
export const showKey = combo => keyLabel(combo, { mac: services?.mac });
/** A key sequence as keycaps: one per combination, so a chord shows as two. */
const caps = seq => h('span', { class: 'kb-caps' }, String(seq).split(' ').map(c => h('kbd', {}, showKey(c))));
let stylesReady = null;
function ensureStyles() {
    const href = new URL('./keybindings.css', import.meta.url).href;
    if (!stylesReady && ![...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href)) {
        const link = h('link', { rel: 'stylesheet', href });
        stylesReady = new Promise(res => { link.onload = res; link.onerror = res; });
        document.head.append(link);
    }
    return Promise.all([stylesReady ?? Promise.resolve(), ensureEditorStyles()]);
}
/** The settings level whose file sets a command's keys (most specific first), or null for the default. */
function levelOf(id) {
    for (const r of [...settingsOrder()].reverse())
        if (Object.prototype.hasOwnProperty.call(settingsLayer(r)?.[KEY] ?? {}, id))
            return r;
    return null;
}
/** The level that gets a change: the one chosen in the header (any writable level, including the project's), else your personal one. */
let chosen = null;
const target = () => chosen && writableLevels().includes(chosen) ? chosen : writableLevels().includes(personalLevel()) ? personalLevel() : writableLevels().at(-1) ?? personalLevel();
const describe = b => showKey(b.key) + (b.when ? l10n('workbench.keys.when-suffix', ' when {when}', { when: b.when }) : '');
/** Bind `id` to `keys` (a list of { key, when }; [] = no key). With null, remove this level's entry, so a broader level or the default applies. */
async function save(id, keys, level = target()) {
    const before = settingsLayer(level)?.[KEY] ?? {}, next = keybindingsWith(before, id, keys === null ? null : keys.map(writtenBinding));
    try {
        await updateSetting(level, KEY, Object.keys(next).length ? next : null);
        services.toast(keys === null ? l10n('workbench.keys.back-to-default', '{id}: back to its default keys', { id }) : keys.length ? `${id}: ${keys.map(describe).join(', ')}` : l10n('workbench.keys.no-keys', '{id}: no keys', { id }));
    }
    catch (e) {
        services.toast(e, true);
    }
    services.render();
}
/**
 * Waits for a key sequence (Escape cancels); the shell does not act on it in the meantime. With `chords`, after the
 * first combination, a second one makes a chord, and a lone Enter keeps only the first. `onFirst(combo)` says it is waiting.
 */
function record(onKeys, { chords = false, onFirst = () => { }, alive = () => liveTable?.isConnected, onCancel = () => services.render(), root = window } = {}) {
    stopRecording();
    let first = null;
    const listener = e => {
        // The pane closed or was replaced during the wait: stop, and let the key do its normal action.
        if (!alive())
            return void stopRecording();
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
            stopRecording();
            onCancel();
            return;
        }
        const combo = keyOfEvent(e, { mac: services.mac });
        if (!combo)
            return; // a modifier on its own: keep waiting
        if (chords && !first) {
            first = combo;
            return onFirst(combo);
        }
        stopRecording();
        onKeys(first ? (combo === 'Enter' ? first : `${first} ${combo}`) : combo);
    };
    root.addEventListener('keydown', listener, true);
    recording = { listener, root };
}
function stopRecording() {
    if (recording)
        recording.root.removeEventListener('keydown', recording.listener, true);
    recording = null;
}
// ---------------------------------------------------------------------------------------------------------------
// the rows
/** One row per binding of every command (a command with no binding has one empty row): the table's model. */
function buildRows(km) {
    const all = services.commands.all(), byId = new Map(all.map(c => [c.id, c])), clashes = new Map();
    for (const g of km.overlaps())
        for (const e of g.entries)
            clashes.set(`${e.command}\n${e.key}\n${e.when ?? ''}`, g.entries.filter(x => x.command !== e.command).map(x => x.command));
    const rows = [], seen = new Set();
    for (const b of km.bindings()) {
        seen.add(b.command);
        const command = byId.get(b.command) ?? null, level = levelOf(b.command), base = { id: b.command, command, entries: b.entries, defaults: b.defaults, source: b.source, level };
        if (!b.entries.length)
            rows.push({ ...base, entry: null, index: null, clashes: [] });
        else
            b.entries.forEach((entry, index) => rows.push({ ...base, entry, index, clashes: clashes.get(`${b.command}\n${entry.key}\n${entry.when ?? ''}`) ?? [] }));
    }
    for (const c of all)
        if (!seen.has(c.id))
            rows.push({ id: c.id, command: c, entries: [], defaults: [], source: 'default', level: null, entry: null, index: null, clashes: [] });
    return rows;
}
const titleOf = row => row.command ? shownLabel(row.command) : row.id;
/** A query: `@filters` and words. */
function parseQuery(q) {
    const filters = [], words = [];
    for (const tok of String(q ?? '').trim().split(/\s+/).filter(Boolean)) {
        const m = /^@([a-z]+)(?::(.*))?$/i.exec(tok);
        if (m)
            filters.push([m[1].toLowerCase(), (m[2] ?? '').toLowerCase()]);
        else
            words.push(tok.toLowerCase());
    }
    return { filters, words };
}
function matcher(q) {
    const { filters, words } = parseQuery(q);
    let combo = null;
    try {
        combo = normalizeSequence(String(q).trim(), { mac: services.mac });
    }
    catch { }
    return row => {
        for (const [name, arg] of filters) {
            if (name === 'user' && row.source !== 'user')
                return false;
            if (name === 'default' && row.source !== 'default')
                return false;
            if (name === 'conflicts' && !row.clashes.length)
                return false;
            if (name === 'unbound' && row.entry)
                return false;
            if (name === 'bound' && !row.entry)
                return false;
            if (name === 'when' && !(row.entry?.when ?? '').toLowerCase().includes(arg))
                return false;
            if (name === 'id' && !row.id.toLowerCase().includes(arg))
                return false;
            if (name === 'level' && !(row.level && (row.level.toLowerCase().includes(arg) || levelLabel(row.level).toLowerCase().includes(arg))))
                return false;
            if (name === 'key' && !(row.entry && showKey(row.entry.key).toLowerCase().includes(arg)))
                return false;
        }
        if (!words.length)
            return true;
        if (combo && row.entry && (row.entry.key === combo || row.entry.key.startsWith(combo + ' ')))
            return true;
        const text = `${titleOf(row)} ${row.id} ${row.command?.category ?? ''} ${row.entry ? showKey(row.entry.key) + ' ' + row.entry.key : ''} ${row.entry?.when ?? ''}`.toLowerCase();
        return words.every(w => text.includes(w));
    };
}
// ---------------------------------------------------------------------------------------------------------------
// the binding dialog
/**
 * "Change keybinding" for one command: `entry` is the binding to change ({ key, when }), or null for a new one
 * (`index` is its place among the command's bindings). → resolves when the dialog closes.
 */
async function defineBinding(row, entry, index) {
    await ensureStyles();
    const km = currentKeymap(), title = titleOf(row);
    let seq = entry?.key ?? '', when = entry?.when ?? '', level = target(), recordingKeys = !entry, pieces = 0, hi = -1, suggestions = [];
    const dlg = h('dialog', { class: 'ed-dialog kb-dialog', 'aria-label': l10n('workbench.keys.change-keybinding', 'Change keybinding for {title}', { title }) });
    const finish = () => { stopRecording(); if (dlg.open)
        dlg.close(); dlg.remove(); };
    // sequence: recorded or typed
    const seqBox = h('div', { class: 'kb-recorder', tabIndex: 0, role: 'textbox', 'aria-label': l10n('workbench.keys.the-keys', 'The keys') });
    // i18n-ignore: the placeholders are examples of the syntax, not words
    const seqInput = h('input', { class: 'kb-typed', spellcheck: false, placeholder: 'Mod+K Mod+S', 'aria-label': l10n('workbench.keys.type-the-keys', 'Type the keys, e.g. Mod+K Mod+S'), value: seq, hidden: true });
    const seqNote = h('p', { class: 'kb-note', role: 'status' });
    const recordBtn = button('', () => { recordingKeys = !recordingKeys; startRecording(); paintSeq(); paintChecks(); }, { class: 'quiet' });
    const clearBtn = button(l10n('workbench.keys.clear', 'Clear'), () => { seq = ''; pieces = 0; if (recordingKeys)
        startRecording(); paintSeq(); paintChecks(); }, { class: 'quiet' });
    function startRecording() {
        stopRecording();
        pieces = 0;
        if (!recordingKeys)
            return;
        seqBox.focus();
        record(keys => { seq = keys; recordingKeys = false; paintSeq(); paintChecks(); saveBtn.focus(); }, {
            chords: true, root: dlg, alive: () => dlg.isConnected,
            onFirst: combo => { seq = combo; pieces = 1; paintSeq(); paintChecks(); },
            onCancel: () => { recordingKeys = false; paintSeq(); }
        });
    }
    function paintSeq() {
        seqBox.replaceChildren(...(seq ? [caps(seq)] : []), ...(recordingKeys ? [h('span', { class: 'kb-prompt' }, pieces ? l10n('workbench.keys.second-key', 'Press a second combination for a chord, or Enter to keep this one') : l10n('workbench.keys.press-keys', 'Press the keys… (Esc stops)'))] : seq ? [] : [h('span', { class: 'kb-prompt' }, l10n('workbench.keys.no-keys-yet', 'No keys yet'))]));
        seqBox.classList.toggle('recording', recordingKeys);
        seqInput.hidden = recordingKeys || !typing;
        seqBox.hidden = !recordingKeys && typing;
        recordBtn.textContent = recordingKeys ? l10n('workbench.keys.stop-recording', 'Stop recording') : l10n('workbench.keys.record-keys', 'Record keys');
    }
    let typing = false;
    const typeBtn = button('', () => { typing = !typing; recordingKeys = false; stopRecording(); paintSeq(); if (typing)
        seqInput.focus(); typeBtn.textContent = typing ? l10n('workbench.keys.use-recorder', 'Show as keys') : l10n('workbench.keys.type-instead', 'Type instead'); }, { class: 'quiet' });
    typeBtn.textContent = l10n('workbench.keys.type-instead', 'Type instead');
    seqInput.addEventListener('input', () => { seq = seqInput.value.trim(); paintChecks(); });
    // when clause
    // i18n-ignore: the placeholders are examples of the syntax, not words
    const whenInput = h('input', { class: 'kb-when-input', spellcheck: false, autocomplete: 'off', placeholder: 'paneKind == world && !inputFocus', value: when, 'aria-label': l10n('workbench.keys.when-clause', 'When clause'), role: 'combobox', 'aria-expanded': 'false' });
    const whenMsg = h('p', { class: 'kb-note', role: 'status' }), whenMark = h('pre', { class: 'kb-mark', hidden: true }), suggest = h('div', { class: 'kb-suggest', role: 'listbox', hidden: true });
    const chosenLevel = writableLevels().length > 1 ? h('select', { 'aria-label': l10n('workbench.keys.saved-to', 'Saved to'), onChange: e => { level = e.target.value; paintChecks(); } }, writableLevels().map(l => h('option', { value: l, selected: l === level }, l === personalLevel() ? l10n('workbench.keys.level-yours', '{level} (yours)', { level: levelLabel(l) }) : levelLabel(l)))) : null;
    const checks = h('div', { class: 'kb-checks' });
    const saveBtn = button(l10n('workbench.keys.save', 'Save'), () => void commit(), { class: 'primary' });
    let sequenceProblem = null;
    function paintWhen() {
        when = whenInput.value.trim();
        const c = checkWhen(when);
        whenMark.hidden = c.ok;
        whenMark.replaceChildren();
        if (!c.ok) {
            const t = whenInput.value.trimStart();
            whenMark.append(t.slice(0, c.at), h('mark', {}, t.slice(c.at, c.to) || ' '), t.slice(c.to));
            whenMsg.className = 'kb-note bad';
            whenMsg.textContent = l10n('workbench.keys.when-error', 'Not a when clause: {message} (at {at})', { message: c.message, at: c.at + 1 });
        }
        else if (!c.tree) {
            whenMsg.className = 'kb-note';
            whenMsg.textContent = l10n('workbench.keys.when-empty', 'No clause: the keys apply wherever the command does');
        }
        else {
            const holds = whenHolds(when, services.context?.() ?? {});
            whenMsg.className = 'kb-note' + (c.unknown.length ? ' warn' : '');
            whenMsg.textContent = (c.unknown.length ? l10n('workbench.keys.when-unknown', 'Nothing sets {keys}: an unknown key is always false. ', { keys: c.unknown.join(', ') }) : '') + (holds ? l10n('workbench.keys.when-holds', 'Holds in this pane now') : l10n('workbench.keys.when-not-holding', 'Does not hold in this pane now'));
        }
        return c;
    }
    function paintSuggest() {
        const caret = whenInput.selectionStart ?? whenInput.value.length, r = completeWhen(whenInput.value, caret, { values: services.values?.() ?? {} });
        // Offer completions while the person types a word, or a value after a comparison; not at the moment an operator is typed.
        const wants = r.to > r.from || /(==|!=|<=|>=|<|>)\s*$/.test(whenInput.value.slice(0, r.from));
        suggestions = wants ? r.items : [];
        hi = suggestions.length ? Math.min(Math.max(hi, -1), suggestions.length - 1) : -1;
        suggest.hidden = !suggestions.length;
        whenInput.setAttribute('aria-expanded', String(!!suggestions.length));
        suggest.replaceChildren(...suggestions.map((s, i) => h('button', { type: 'button', role: 'option', class: i === hi ? 'on' : '', 'aria-selected': String(i === hi), onMousedown: e => { e.preventDefault(); apply(i, r); } }, h('span', {}, s.label), s.detail ? h('small', {}, s.detail) : null)));
        suggest.dataset.from = String(r.from);
        suggest.dataset.to = String(r.to);
    }
    function apply(i, r) {
        const s = suggestions[i], from = Number(suggest.dataset.from), to = Number(suggest.dataset.to);
        void r;
        whenInput.value = whenInput.value.slice(0, from) + s.insert + whenInput.value.slice(to);
        const at = from + s.insert.length;
        whenInput.setSelectionRange(at, at);
        hi = -1;
        paintWhen();
        paintChecks();
        paintSuggest();
    }
    whenInput.addEventListener('input', () => { hi = -1; paintWhen(); paintChecks(); paintSuggest(); });
    whenInput.addEventListener('click', paintSuggest);
    whenInput.addEventListener('blur', () => setTimeout(() => { suggest.hidden = true; }, 120));
    whenInput.addEventListener('keydown', e => {
        if (suggestions.length && !suggest.hidden && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(e.key)) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
                return paintSuggest();
            }
            if (e.key === 'Escape') {
                e.stopPropagation();
                e.preventDefault();
                suggest.hidden = true;
                return;
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && hi >= 0)) {
                e.preventDefault();
                return apply(hi < 0 ? 0 : hi, null);
            }
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            void commit();
        }
    });
    // what the keys clash with, and whether they will fire
    function paintChecks() {
        const notes = [], c = checkWhen(whenInput.value);
        sequenceProblem = null;
        if (!seq.trim())
            sequenceProblem = l10n('workbench.keys.need-keys', 'Give the keys first');
        else
            try {
                seq = normalizeSequence(seq, { mac: services.mac });
            }
            catch (e) {
                sequenceProblem = e.message;
            }
        seqNote.className = 'kb-note' + (sequenceProblem && (seq.trim() || typing) ? ' bad' : '');
        seqNote.textContent = sequenceProblem && seq.trim() ? sequenceProblem : '';
        if (!sequenceProblem) {
            const firstKey = seq.split(' ')[0];
            if (!isShortcut(firstKey))
                notes.push(h('li', { class: 'warn' }, l10n('workbench.keys.types-text', 'It has no Ctrl/⌘/Alt (and is not an F key): it never fires while you type in a field')));
            if (!globalThis.commandagi && seq.split(' ').some(k => BROWSER_KEPT.has(k)))
                notes.push(h('li', { class: 'warn' }, l10n('workbench.keys.browser-keeps', 'A browser tab keeps this combination for itself: the page never sees it (the desktop app does)')));
            // The shell tries a person's remaps before defaults, and the remaps in the order the commands were registered.
            const ids = km.bindings().map(x => x.command), others = km.tried().filter(b => b.command !== row.id && (b.key === seq || (b.key.includes(' ') && b.key.split(' ')[0] === seq) || (seq.includes(' ') && seq.split(' ')[0] === b.key)) && (!c.ok || whenOverlap(c.ok ? when || null : null, b.when).overlap));
            for (const b of others) {
                const cmd = services.commands.all().find(x => x.id === b.command);
                notes.push(h('li', { class: 'warn' }, l10n('workbench.keys.also-bound', 'Also bound to {command} ({keys}{when}): {order}', { command: cmd ? shownLabel(cmd) : b.command, keys: showKey(b.key), when: b.when ? ` when ${b.when}` : '', order: b.source === 'default' || ids.indexOf(row.id) < ids.indexOf(b.command) ? l10n('workbench.keys.order-yours', 'Yours runs first') : l10n('workbench.keys.order-theirs', 'That one is also a remap and is tried first') })));
            }
            const wider = levelOf(row.id);
            if (wider && settingsOrder().indexOf(wider) > settingsOrder().indexOf(level))
                notes.push(h('li', { class: 'warn' }, l10n('workbench.keys.more-specific', '{level} also remaps this command and is more specific: it wins over what is saved here', { level: levelLabel(wider) })));
        }
        if (!writableLevels().includes(level))
            notes.push(h('li', { class: 'warn' }, l10n('workbench.keys.unwritable', '{level} has no writable settings file here; the change lives in this browser until it has one', { level: levelLabel(level) })));
        checks.replaceChildren(...(notes.length ? [h('ul', {}, notes)] : []));
        saveBtn.disabled = !!sequenceProblem || !c.ok;
    }
    async function commit() {
        paintChecks();
        if (saveBtn.disabled)
            return;
        const next = { key: seq, when: whenInput.value.trim() || null }, list = row.entries.map(x => ({ ...x }));
        if (index === null || index === undefined)
            list.push(next);
        else
            list[index] = next;
        const seen = new Set();
        finish();
        await save(row.id, list.filter(b => !seen.has(`${b.key}\n${b.when ?? ''}`) && seen.add(`${b.key}\n${b.when ?? ''}`)), level);
    }
    const contextTable = h('details', { class: 'kb-context' }, h('summary', {}, l10n('workbench.keys.context-keys', 'Context keys')), h('table', {}, h('tbody', {}, CONTEXT_KEYS.map(k => h('tr', {}, h('td', {}, button(k.key, () => { whenInput.value += (whenInput.value && !/[\s(!]$/.test(whenInput.value) ? ' ' : '') + k.key; whenInput.focus(); paintWhen(); paintChecks(); paintSuggest(); }, { class: 'quiet kb-key' })), h('td', {}, k.type), h('td', {}, l10n(`workbench.contextKey.${k.key}`, k.doc)), h('td', { class: 'kb-now' }, (() => { const v = services.context?.()?.[k.key]; return v === undefined || v === null || v === '' ? '—' : String(v); })()))))));
    dlg.append(h('div', { class: 'ed-dialog-title' }, l10n('workbench.keys.change-keybinding', 'Change keybinding for {title}', { title })), h('p', { class: 'kb-id' }, row.id), h('div', { class: 'kb-field' }, h('label', {}, l10n('workbench.keys.the-keys', 'The keys')), h('div', { class: 'kb-seq' }, seqBox, seqInput, recordBtn, typeBtn, clearBtn), seqNote), h('div', { class: 'kb-field' }, h('label', {}, l10n('workbench.keys.when-clause', 'When clause')), h('div', { class: 'kb-when' }, whenInput, suggest), whenMark, whenMsg, contextTable), chosenLevel ? h('div', { class: 'kb-field' }, h('label', {}, l10n('workbench.keys.saved-to', 'Saved to')), chosenLevel) : '', checks, h('div', { class: 'ed-dialog-actions' }, saveBtn, entry ? button(l10n('workbench.keys.remove-binding', 'Remove this binding'), () => { finish(); void save(row.id, row.entries.filter((_, i) => i !== index), level); }, { class: 'danger' }) : null, button(l10n('workbench.keys.cancel', 'Cancel'), finish)));
    dlg.addEventListener('cancel', e => { e.preventDefault(); if (recording) {
        stopRecording();
        recordingKeys = false;
        paintSeq();
    }
    else
        finish(); });
    // The shell's own keys must not fire while a question is open (the recorder takes the keys it needs in the capture phase).
    dlg.addEventListener('keydown', e => { if (e.key !== 'Escape')
        e.stopPropagation(); });
    document.body.append(dlg);
    dlg.showModal();
    paintSeq();
    paintWhen();
    paintChecks();
    if (recordingKeys)
        startRecording();
    else
        (when ? whenInput : seqBox).focus();
    recordBtn.hidden = false;
}
// ---------------------------------------------------------------------------------------------------------------
// the app
/** The keyboard shortcuts app: one row per binding, filtered by words or by a press of the keys; conflicts and levels views. */
export function renderKeybindings({ detail }) {
    const pane = services.current(), km = currentKeymap();
    void ensureStyles();
    pane.view ??= 'bindings';
    pane.only ??= 'all';
    const rows = buildRows(km), conflictGroups = km.overlaps(), r = target(), file = settingsFileOf(r), levels = writableLevels();
    const levelPicker = levels.length > 1 ? h('select', { 'aria-label': l10n('workbench.keys.level-aria', 'Settings level a change is saved to'), title: l10n('workbench.keys.level-title-folder', 'The settings level a change is saved to (a folder\'s level remaps keys for that folder only)'), onChange: e => { chosen = e.target.value; services.render(); } }, levels.map(l => h('option', { value: l, selected: l === r }, l === personalLevel() ? l10n('workbench.keys.level-yours', '{level} (yours)', { level: levelLabel(l) }) : levelLabel(l)))) : null;
    detail.append(services.header(l10n('workbench.keys.title', 'Keyboard shortcuts'), l10n('workbench.keys.subtitle', '{key} · saved in {file}', { key: KEY, file: file ?? r }), [levelPicker]));
    const seg = (label, options, value, set) => h('div', { class: 'st-seg kb-seg', role: 'radiogroup', 'aria-label': label }, options.map(([v, text]) => button(text, () => { set(v); services.render(); }, { role: 'radio', 'aria-checked': String(v === value), class: v === value ? 'on' : '' })));
    const views = seg(l10n('workbench.keys.view', 'View'), [['bindings', l10n('workbench.keys.view-bindings', 'Bindings')], ['conflicts', l10n('workbench.keys.view-conflicts', 'Conflicts {count}', { count: conflictGroups.length })], ['levels', l10n('workbench.keys.view-levels', 'Levels')]], pane.view, v => { pane.view = v; });
    const body = h('div', { class: 'detail-body stack kb-app' });
    const unwritable = !writableLevels().includes(r) ? notice(l10n('workbench.keys.level-unwritable', '{level} has no writable settings file here; a change lives in this browser until it has one', { level: levelLabel(r) }), 'warn') : null;
    detail.append(body);
    liveTable = body;
    if (pane.view === 'conflicts') {
        body.append(...[h('div', { class: 'kb-bar' }, views), unwritable, conflictsView(conflictGroups, rows)].filter(Boolean));
        return;
    }
    if (pane.view === 'levels') {
        body.append(...[h('div', { class: 'kb-bar' }, views), unwritable, levelsView(rows)].filter(Boolean));
        return;
    }
    // bindings
    const input = h('input', { class: 'search kb-search', placeholder: l10n('workbench.keys.filter-placeholder', 'Filter by command, id, keys or clause — @user @conflicts @unbound @level: @when:'), value: pane.filter ?? '', 'aria-label': l10n('workbench.keys.filter-aria', 'Filter shortcuts'), onInput: e => { pane.filter = e.target.value; paint(); } });
    const recordFind = button(pane.byKeys ? l10n('workbench.keys.recording', 'Recording keys… (esc)') : l10n('workbench.keys.find-by-keys', 'Record keys'), () => {
        if (pane.byKeys) {
            pane.byKeys = false;
            stopRecording();
            return services.render();
        }
        pane.byKeys = true;
        record(combo => { pane.byKeys = false; pane.filter = combo; services.render(); }, { chords: true, onFirst: combo => { pane.filter = combo; input.value = combo; paint(); }, onCancel: () => { pane.byKeys = false; services.render(); } });
        services.render();
    }, { class: 'quiet', 'aria-pressed': String(!!pane.byKeys), title: l10n('workbench.keys.find-by-keys-title', 'Press a key combination (or two, for a chord) to see what is bound to it') });
    const only = seg(l10n('workbench.keys.show', 'Show'), [['all', l10n('workbench.keys.only-all', 'All')], ['user', l10n('workbench.keys.only-remapped', 'Remapped')], ['conflicts', l10n('workbench.keys.only-conflicts', 'Conflicts')], ['unbound', l10n('workbench.keys.only-unbound', 'No keys')]], pane.only, v => { pane.only = v; });
    const table = h('table', { class: 'kb-table' }), tbody = h('tbody');
    table.append(h('thead', {}, h('tr', {}, [l10n('workbench.keys.col-command', 'Command'), l10n('workbench.keys.col-keys', 'Keybinding'), l10n('workbench.keys.col-when', 'When'), l10n('workbench.keys.col-source', 'Source'), ''].map(s => h('th', {}, s)))), tbody);
    const count = h('small', { class: 'muted kb-count', role: 'status' });
    body.append(...[h('div', { class: 'kb-bar' }, views, h('div', { class: 'kb-search-wrap' }, input, recordFind), only), unwritable, notice(l10n('workbench.keys.help', 'A combination without Ctrl/⌘ or Alt never fires while you type in a field. A chord is two combinations in a row (Ctrl+K Ctrl+S). Escape and the pane menus are not remappable. Double-click a row to change it.'), 'muted'), count, h('div', { class: 'table-wrap' }, table)].filter(Boolean));
    const openEdit = (row, add) => void defineBinding(row, add ? null : row.entry, add ? null : row.index);
    function paint() {
        const q = (pane.filter ?? '').trim(), match = matcher(q);
        const shown = rows.filter(row => match(row) && (pane.only === 'all' || (pane.only === 'user' && row.source === 'user') || (pane.only === 'conflicts' && row.clashes.length) || (pane.only === 'unbound' && !row.entry)));
        count.textContent = l10n('workbench.keys.count', '{shown} of {total}', { shown: shown.length, total: rows.length });
        tbody.replaceChildren(...shown.map(row => {
            const title = titleOf(row), keysCell = h('td', { class: 'kb-keys' }), whenCell = h('td', { class: 'kb-when-cell' }), clash = row.clashes.length ? row.clashes.map(id => { const c = services.commands.all().find(x => x.id === id); return c ? shownLabel(c) : id; }) : null;
            if (row.entry) {
                keysCell.append(caps(row.entry.key), ...(clash ? [h('span', { class: 'badge warn', title: l10n('workbench.keys.clash-title', 'Also bound to {commands}; the first tried runs (see the conflicts view)', { commands: clash.join(', ') }) }, l10n('workbench.keys.conflict', 'Conflict'))] : []));
                whenCell.append(row.entry.when ? h('code', { class: 'kb-when-text' }, row.entry.when) : h('span', { class: 'muted' }, '—'));
            }
            else {
                keysCell.append(h('span', { class: 'muted' }, row.defaults.length ? l10n('workbench.keys.none-removed', 'None (removed)') : '—'));
                whenCell.append(h('span', { class: 'muted' }, '—'));
            }
            const level = row.level;
            const actions = h('div', { class: 'toolbar kb-actions' }, button(row.entry ? l10n('workbench.keys.change', 'Change') : l10n('workbench.keys.add-keys', 'Add keys'), () => openEdit(row, !row.entry), { class: 'quiet', title: l10n('workbench.keys.change-title', 'Record a combination (or a chord) and edit its when clause') }), row.entry ? button(l10n('workbench.keys.add', 'Add'), () => openEdit(row, true), { class: 'quiet', title: l10n('workbench.keys.add-title', 'Add another combination for this command') }) : null, row.entry ? button(l10n('workbench.keys.remove', 'Remove'), () => save(row.id, row.entries.filter((_, i) => i !== row.index)), { class: 'quiet', title: l10n('workbench.keys.remove-title', 'Take this combination off the command') }) : null, level ? button(l10n('workbench.keys.reset', 'Reset'), () => save(row.id, null, level), { class: 'quiet', title: l10n('workbench.keys.reset-title', 'Drop the {level} entry: a broader level or the default applies', { level: levelLabel(level) }) }) : null, button(l10n('workbench.keys.copy-id', 'Copy id'), () => { void navigator.clipboard?.writeText(row.id).then(() => services.toast(l10n('workbench.keys.copied', 'Copied {id}', { id: row.id })), () => services.toast(l10n('workbench.keys.copy-failed', 'Copy failed'), true)); }, { class: 'quiet' }));
            const tr = h('tr', { class: (level ? 'kb-user ' : '') + (clash ? 'kb-clash' : ''), tabIndex: 0, 'aria-label': `${title} ${row.entry ? showKey(row.entry.key) : ''}`, onDblclick: e => { if (!e.target.closest('button'))
                    openEdit(row, !row.entry); }, onKeydown: e => { if (e.key === 'Enter' && e.target === tr) {
                    e.preventDefault();
                    openEdit(row, !row.entry);
                } } }, h('td', {}, h('div', {}, title), h('small', { class: 'muted' }, row.id, row.command ? '' : l10n('workbench.keys.not-available', ' · not available now'))), keysCell, whenCell, h('td', { class: 'kb-source' }, h('small', { class: 'muted' }, level ? levelLabel(level) : l10n('workbench.keys.default', 'Default'))), h('td', { class: 'kb-actions-cell' }, actions));
            return tr;
        }));
        if (!tbody.children.length)
            tbody.append(h('tr', {}, h('td', { colSpan: 5, class: 'muted' }, l10n('workbench.keys.no-match', 'No command matches'))));
    }
    paint();
}
/** Every place where two bindings can both apply: the key, the commands bound to it, and which runs first. */
function conflictsView(groups, rows) {
    const byId = new Map(services.commands.all().map(c => [c.id, c]));
    if (!groups.length)
        return notice(l10n('workbench.keys.no-conflicts', 'No two bindings can apply together: every key is bound once in any state, or under clauses that never hold at the same time'), 'success');
    const rowOf = (command, key, when) => rows.find(x => x.id === command && x.entry?.key === key && (x.entry.when ?? '') === (when ?? ''));
    return h('div', { class: 'kb-conflicts' }, notice(l10n('workbench.keys.conflicts-help', 'The binding marked "runs first" is the one a press does when they all apply: your remaps are tried before defaults, then in registration order; a key that starts a chord waits for the second combination.'), 'muted'), groups.map(g => h('section', { class: 'kb-group' }, h('div', { class: 'kb-group-head' }, caps(g.key), g.chord ? h('span', { class: 'badge neutral' }, l10n('workbench.keys.starts-chord', 'Starts a chord')) : null, h('small', { class: 'muted' }, g.approximate ? l10n('workbench.keys.may-overlap', 'The clauses may overlap') : Object.keys(g.example ?? {}).length ? l10n('workbench.keys.example', 'Both apply when {context}', { context: Object.entries(g.example).map(([k, v]) => `${k} = ${v}`).join(', ') }) : l10n('workbench.keys.always', 'Both apply wherever their commands do'))), h('ul', {}, g.entries.map(e => { const row = rowOf(e.command, e.key, e.when), c = byId.get(e.command); return h('li', { class: e.first ? 'first' : '' }, h('span', { class: 'kb-cmd' }, c ? shownLabel(c) : e.command, h('small', { class: 'muted' }, ` ${e.command}`)), caps(e.key), e.when ? h('code', { class: 'kb-when-text' }, e.when) : null, e.first ? h('span', { class: 'badge ok' }, l10n('workbench.keys.runs-first', 'Runs first')) : null, row ? button(l10n('workbench.keys.change', 'Change'), () => void defineBinding(row, row.entry, row.index), { class: 'quiet' }) : null, row ? button(l10n('workbench.keys.remove', 'Remove'), () => save(row.id, row.entries.filter((_, i) => i !== row.index)), { class: 'quiet' }) : null); })))));
}
/** Each settings level: its file, its remaps, and reset-all. */
function levelsView(rows) {
    const chosenLevel = target();
    return h('div', { class: 'kb-levels' }, notice(l10n('workbench.keys.levels-help', 'workbench.keybindings is merged command by command, broad to specific: the most specific level that names a command sets its keys. A change is saved to the level chosen in the header.'), 'muted'), h('table', { class: 'kb-table' }, h('thead', {}, h('tr', {}, [l10n('workbench.keys.col-level', 'Level'), l10n('workbench.keys.col-file', 'File'), l10n('workbench.keys.col-remaps', 'Commands it remaps'), ''].map(s => h('th', {}, s)))), h('tbody', {}, settingsOrder().map(level => {
        const own = settingsLayer(level)?.[KEY] ?? {}, ids = Object.keys(own), writable = writableLevels().includes(level);
        return h('tr', { class: level === chosenLevel ? 'kb-user' : '' }, h('td', {}, h('div', {}, levelLabel(level)), h('small', { class: 'muted' }, level, writable ? '' : l10n('workbench.keys.read-only', ' · read-only here'))), h('td', {}, h('code', { class: 'kb-when-text' }, settingsFileOf(level) ?? l10n('workbench.keys.no-file', 'Not available here'))), h('td', {}, ids.length ? h('span', {}, `${ids.length}: `, ids.slice(0, 6).join(', '), ids.length > 6 ? ' …' : '') : h('span', { class: 'muted' }, '—')), h('td', { class: 'kb-actions-cell' }, h('div', { class: 'toolbar kb-actions' }, button(l10n('workbench.keys.show-them', 'Show them'), () => { const pane = services.current(); pane.view = 'bindings'; pane.only = 'all'; pane.filter = `@level:${level}`; services.render(); }, { class: 'quiet', disabled: !ids.length }), button(l10n('workbench.keys.copy-json', 'Copy as JSON'), () => { void navigator.clipboard?.writeText(JSON.stringify(own, null, 2)).then(() => services.toast(l10n('workbench.keys.copied-json', 'Copied the {level} keybindings', { level: levelLabel(level) })), () => services.toast(l10n('workbench.keys.copy-failed', 'Copy failed'), true)); }, { class: 'quiet', disabled: !ids.length }), button(l10n('workbench.keys.reset-all', 'Reset all'), async () => {
            if (!await confirmDialog({ title: l10n('workbench.keys.reset-all-title', 'Reset every keybinding saved at {level}?', { level: levelLabel(level) }), body: l10n('workbench.keys.reset-all-body', 'Its {count} remapped commands go back to what a broader level or the default gives them. Other settings in that file are kept.', { count: ids.length }), confirmLabel: l10n('workbench.keys.reset-all', 'Reset all'), danger: true }))
                return;
            try {
                await updateSetting(level, KEY, null);
                services.toast(l10n('workbench.keys.reset-done', 'Reset the {level} keybindings', { level: levelLabel(level) }));
            }
            catch (e) {
                services.toast(e, true);
            }
            services.render();
        }, { class: 'quiet', disabled: !ids.length || !writable }))));
    }))), rows.some(x => !x.command && x.entry) ? notice(l10n('workbench.keys.orphans', 'Some remapped commands are not available now (an app or world that provides them is not open); their keys are kept.'), 'muted') : null);
}
