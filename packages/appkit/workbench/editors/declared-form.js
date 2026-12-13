/**
 * A declared document as a form (docs/regions.md § every document opens its surface): the generic view of any file
 * whose code declares an ontology document (`<name>.<kind>.tsx`, `.py`, `.rs`, or a file named by its folder; the kinds
 * of packages/domain/world/document-kinds.js marked `declared`). It is the floor of the editor registry
 * (packages/domain/world/editors.js `floor`): a kind with a surface of its own opens there, and a kind with none opens
 * here, never as code. It is also what a pane shows when a document's own surface failed to load.
 *
 * The document's fields are its root element's attributes; each list of records is one section, a row a record and its
 * cells the record's attributes. Every change is written into the code at once as the smallest edit, in the file's
 * language (plan-shared.js openCode, the shared layer's session); a change the code cannot say (a computed value, a
 * loop) is refused with the code's reason, and the form shows the file as it is. "View code" stays in the pane's ⋯.
 */
import { h, tool, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { kindOf, declaredFormatOf } from '../../../domain/world/document-kinds.js';
import { openCode, put } from './plan-shared.js';

const isRecordList = v => Array.isArray(v) && v.length > 0 && v.every(x => x && typeof x === 'object' && !Array.isArray(x));
const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** A cell's control for one value: text, a number, a check box, or the value as JSON (a list, an object, an unknown fact). */
function valueField(value, label, onChange) {
    if (typeof value === 'boolean') {
        const box = h('input', { type: 'checkbox', 'aria-label': label, checked: value });
        box.addEventListener('change', () => onChange(box.checked));
        return box;
    }
    if (isScalar(value) || value === undefined) {
        const input = h('input', { 'aria-label': label, value: value === undefined || value === null ? '' : String(value), ...(typeof value === 'number' ? { inputMode: 'decimal' } : {}) });
        input.addEventListener('change', () => {
            const t = input.value.trim();
            if (!t)
                return onChange(undefined);
            if (typeof value === 'number') {
                const n = Number(t);
                return Number.isFinite(n) ? onChange(n) : onChange(Error(l10n('workbench.ui.declared-not-a-number', '{value} is not a number', { value: t })));
            }
            onChange(t);
        });
        return input;
    }
    const area = h('textarea', { 'aria-label': label, rows: Math.min(6, JSON.stringify(value, null, 1).split('\n').length), class: 'tp-mono' }, JSON.stringify(value));
    area.addEventListener('change', () => {
        try {
            onChange(area.value.trim() ? JSON.parse(area.value) : undefined);
        }
        catch {
            onChange(Error(l10n('workbench.ui.declared-not-json', 'This value is a list or a set of fields: write it as JSON.')));
        }
    });
    return area;
}

export function mountDeclaredForm(container, file, ctx, { failed = null } = {}) {
    const path = ctx.path ?? file.path ?? file.name, kind = kindOf(path);
    let doc = {}, code = null, stopped = false;
    const notes = h('div', { class: 'ed-notes', 'data-declared-notes': '' });
    const say = (text, tone = 'muted') => put(notes, text ? notice(text, tone) : null);
    const root = h('div', { class: 'ev-flow tp-plan declared-form', 'data-declared-form': 'loading', 'data-format': declaredFormatOf(path) ?? '' });
    const why = failed ? notice(l10n('workbench.ui.declared-surface-failed', 'The {surface} did not open ({message}). These are the document\'s fields, and each edit is written into its file.', { surface: failed.editor, message: failed.message }), 'warn') : null;
    const bar = ctx?.surface?.header ? null : h('div', { class: 'ed-bar' }, h('strong', {}, kind.label ? l10n(`workbench.kind.${kind.id}`, kind.label) : l10n('workbench.ui.declared-a-document', 'A document')), h('span', { class: 'ed-ro' }, kind.stem));
    container.append(...[bar, why, notes, root].filter(Boolean));

    function write(next) {
        const refused = code?.session.refusal(next);
        if (refused) {
            say(refused, 'error');
            draw();
            return;
        }
        doc = next;
        code?.session.write(next);
        say('');
        draw();
    }
    const set = (obj, key, v) => {
        const next = { ...obj };
        if (v === undefined)
            delete next[key];
        else
            next[key] = v;
        return next;
    };
    const changeTo = apply => v => v instanceof Error ? say(v.message, 'error') : write(apply(v));

    function draw() {
        if (stopped)
            return;
        root.dataset.declaredForm = 'ready';
        const fields = Object.entries(doc).filter(([, v]) => !isRecordList(v) && !(Array.isArray(v) && !v.length));
        const lists = Object.entries(doc).filter(([, v]) => isRecordList(v));
        const empty = Object.entries(doc).filter(([, v]) => Array.isArray(v) && !v.length).map(([k]) => k);
        const head = h('section', { class: 'tp-section', 'aria-label': l10n('workbench.ui.declared-fields', 'Fields') },
            h('div', { class: 'tp-row' }, fields.map(([k, v]) => h('label', { class: 'tp-field', 'data-field': k }, k, valueField(v, k, changeTo(x => set(doc, k, x)))))));
        const sections = lists.map(([k, list]) => {
            const cols = [...new Set(list.flatMap(r => Object.keys(r)))];
            const rows = list.map((r, i) => h('tr', { 'data-record': `${k}#${i}` },
                cols.map(c => h('td', {}, valueField(r[c], `${k} ${i + 1} ${c}`, changeTo(x => ({ ...doc, [k]: list.map((y, j) => j === i ? set(y, c, x) : y) }))))),
                h('td', {}, h('div', { class: 'toolbar' }, tool('row-minus', l10n('workbench.ui.declared-remove-record', 'Remove this record'), () => write({ ...doc, [k]: list.filter((_, j) => j !== i) }))))));
            return h('section', { class: 'tp-section', 'aria-label': k, 'data-list': k },
                h('h3', {}, k),
                h('table', { class: 'ev-trials-table tp-table' }, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)), h('th', {}))), h('tbody', {}, rows)),
                h('div', { class: 'toolbar' }, tool('row-plus', l10n('workbench.ui.declared-add-record', 'Add a record like the last one'), () => write({ ...doc, [k]: [...list, { ...list.at(-1) }] }))));
        });
        put(root, head, sections, empty.length ? h('p', { class: 'muted' }, l10n('workbench.ui.declared-empty-lists', 'Nothing yet: {lists}', { lists: empty.join(', ') })) : null);
    }

    (async () => {
        try {
            code = await openCode(ctx, file, {
                shown: () => doc,
                outside: next => { if (stopped) return; doc = next ?? {}; say(''); draw(); },
                refused: (reason, declared) => { if (declared) doc = declared; say(reason, 'error'); draw(); },
                problem: message => { if (message) say(message, 'error'); },
            });
            if (stopped)
                return code.stop();
            doc = code.doc ?? {};
            draw();
        }
        catch (e) {
            root.dataset.declaredForm = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); };
}

export default {
    id: 'declared-form', name: 'Document form', icon: 'form', extensions: [], floor: true, match: path => declaredFormatOf(String(path ?? '')) !== null, capabilities: { edit: true },
    mount: (container, file, ctx) => mountDeclaredForm(container, file, ctx),
};
