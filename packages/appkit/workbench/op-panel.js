/**
 * THE SHELL'S OP PANEL (docs/operations-and-tools.md § one panel, one form). The shell is plain JavaScript with no
 * React, so it cannot mount the kit's `OpPanel` + `OperationPanelBody`. It uses what they are made of: the panel's
 * controller (appkit-ui/operations/panel.ts) and the form's model (appkit-ui/operations/form.ts), loaded bundled as
 * code/operations.js with the declarations' reads and the SDK's validator. This file is the shell's side only:
 *
 *   - it DRAWS the fields the model lists, in plain DOM with the kit's markup and classes (`data-schema-form`,
 *     `data-field`, `data-widget`, `data-apply`, `data-issue`, the studio fields' classes), inside a `.cagi-app` root so
 *     the kit's stylesheet (dist-apps/appkit.css, scanned for these classes through apps.json `styles.content`) draws it;
 *   - it WORDS them in the shell's catalog (`workbench.ui.op-*`);
 *   - it NAMES a root by its pane id, because the shell draws its panes again on every render (attachOpPanels,
 *     keepOpPanels).
 *
 * Which fields show, each one's widget, its checkbox, its pick and the choices that follow another field, the check,
 * Apply, the failure, the preview, a panel that stays open, and every rule of the panel itself (one per id and root,
 * the cascade, the stacking, the clamp, the bottom sheet, the dock, the keys, where focus goes, an exclusive group)
 * are the model's and the controller's: nothing of them is written here.
 *
 *   openOperation(at, op, ctx, { messages, pick?, initial?, anchor?, onDone?, aside?, applyLabel? })
 *                                                    a declared operation's panel
 *   openParams(at, { id, title, description?, schema, labelOf, valueLabel, initial?, pick?, anchor?, apply, aside?,
 *                    applyLabel?, exclusive?, keepOpen?, preview? })
 *                                                    any object schema: a shell command's `params`, a driver's fields
 *   operationForm(op, ctx, { messages, pick?, initial?, onDone?, aside?, applyLabel? })
 *                                                    the same form in the page, not in a panel: an editor whose
 *                                                    main surface is the operation (a search, an order ticket)
 *   paneOf(element)                                  the `at` of the pane an element is drawn in
 *
 * A bundled app of the shell (dist-apps: the company app) calls these through `globalThis.commandagiOpPanel`, set at
 * the end of this file, so its forms are drawn and worded by the shell as every other shell form.
 *
 * `at` is `{ key, element }`: the element the panel stays inside (a pane) and the key that names it across the shell's
 * renders (its pane id). A pick source per `x-pick` kind is the model's `PickSource`: `options(values)` (the values to
 * choose from, for the form's values now), `value(multiple)` (the selection now), `choose(multiple, value, { values,
 * anchor, field })` (a chooser), `describe(value)`, `none`, `parse(text)`, `arm(…)`. Apply runs once with the shown
 * fields; a run that fails says why and the panel stays open. `aside(params, state)` is drawn above Apply for the
 * values now (a warning, a quote, the preview, the last result).
 */
import { h, tool, checkbox } from './dom.js';
import { l10n, label as say } from './i18n.js';
import { appStyles, operationsLayer } from './apps.js';
/** The layer (code/operations.js), loaded when the first panel opens. */
let L = null;
/** The layer, for a caller that needs its reads before a panel (the palette's command arguments). */
export const layer = async () => L ??= await operationsLayer();

/** An issue under its field, in the reader's language (the kit's words: editors.kit.operations.errors.*). */
function issueText(issue) {
    const v = { expected: L.issueWord(issue.expected), actual: L.issueWord(issue.actual) };
    switch (issue.code) {
        case 'required': return l10n('workbench.ui.op-issue-required', 'Required.');
        case 'type': return l10n('workbench.ui.op-issue-type', 'Must be {expected}.', v);
        case 'integer': return l10n('workbench.ui.op-issue-integer', 'Must be a whole number.');
        case 'enum': return l10n('workbench.ui.op-issue-enum', 'Must be one of: {expected}.', v);
        case 'const': return l10n('workbench.ui.op-issue-const', 'Must be {expected}.', v);
        case 'minimum': return l10n('workbench.ui.op-issue-minimum', 'Must be at least {expected}.', v);
        case 'maximum': return l10n('workbench.ui.op-issue-maximum', 'Must be at most {expected}.', v);
        case 'exclusiveMinimum': return l10n('workbench.ui.op-issue-exclusive-minimum', 'Must be more than {expected}.', v);
        case 'exclusiveMaximum': return l10n('workbench.ui.op-issue-exclusive-maximum', 'Must be less than {expected}.', v);
        case 'minItems': return l10n('workbench.ui.op-issue-min-items', 'Needs at least {expected}.', v);
        case 'maxItems': return l10n('workbench.ui.op-issue-max-items', 'Takes at most {expected}.', v);
        case 'additional': return l10n('workbench.ui.op-issue-additional', 'Not a field of this operation.');
        case 'pattern': return l10n('workbench.ui.op-issue-pattern', 'Has the wrong form.');
        default: return l10n('workbench.ui.op-issue-any-of', 'Does not match an allowed shape.');
    }
}

// ── the studio's fields, as the kit draws them ──────────────────────────────────────────────────────────────────

const BUTTON = 'border-line hover:bg-panel-3 h-6 shrink-0 rounded-sm border px-1.5 text-[11px]';
const FIELD = 'border-line hover:border-line-strong focus:border-accent text-text h-6 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none';
/** A text that is long by its kind (an address of the web): it takes the panel's width. */
const isLong = s => L.typeOf(s) === 'string' && !s.enum && s['x-widget'] === 'url';
/** A row whose control takes the panel's whole width under its label: a list to choose from, lines of text. */
function wideRow(text, toggle, control) {
    return h('div', { class: 'flex flex-col gap-1 py-1' },
        h('div', { class: 'flex items-center justify-between gap-2' }, h('span', { class: 'text-text-soft truncate text-[11.5px]' }, text), toggle),
        control ? h('div', { class: 'flex min-w-0 items-center justify-end gap-1.5' }, control) : null);
}
function fieldRow(text, ...controls) {
    return h('div', { class: 'grid min-h-7 grid-cols-[minmax(64px,40%)_1fr] items-center gap-2 py-0.5' },
        h('span', { class: 'text-text-soft truncate text-[11.5px]' }, text),
        h('div', { class: 'flex min-w-0 items-center justify-end gap-1.5' }, ...controls));
}

/**
 * A number with its unit: typed, or stepped with the arrow keys; Enter or leaving the field commits it. A field with
 * no value yet (required while it is shown) is empty until a number is typed.
 */
function numberField({ value, onChange, unit, step = 1, min, max, width = 60, ariaLabel, axis }) {
    const clamp = n => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    const text = n => n === undefined ? '' : String(Math.round(n * 1e6) / 1e6);
    const input = h('input', { type: 'text', inputMode: 'decimal', role: 'spinbutton', 'aria-label': ariaLabel, value: text(value), class: 'text-text min-w-0 flex-1 border-0 bg-transparent p-0 text-right font-mono text-[11px] tabular-nums outline-none' });
    const commit = () => {
        const n = Number(input.value.replace(',', '.'));
        if (Number.isFinite(n) && input.value.trim() !== '') {
            input.value = text(clamp(n));
            onChange(clamp(n));
        }
        else
            input.value = text(value);
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            commit();
        }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const n = clamp((Number(input.value) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
            input.value = text(n);
            onChange(n);
        }
    });
    return h('span', { class: 'inline-flex min-w-0 items-center gap-1' },
        axis ? h('span', { class: 'text-muted shrink-0 select-none text-[11px]' }, axis) : null,
        h('span', { class: 'border-line hover:border-line-strong focus-within:border-accent inline-flex h-6 items-center rounded-sm border bg-transparent px-1.5', style: { width: `${width}px` } },
            input, unit ? h('span', { class: 'text-muted ml-0.5 shrink-0 font-mono text-[10px]' }, unit) : null));
}

function selectField({ value, options, onChange, ariaLabel, wide = false }) {
    const select = h('select', { 'aria-label': ariaLabel, class: 'text-text h-full w-full min-w-0 cursor-pointer appearance-none truncate border-0 bg-transparent py-0 pl-1.5 pr-5 text-[11.5px] outline-none', onChange: e => onChange(e.target.value) },
        options.map(o => h('option', { value: o.value, selected: o.value === value, ...(o.title ? { title: o.title } : {}) }, o.label)));
    return h('span', { class: `border-line hover:border-line-strong relative inline-flex h-6 min-w-0 items-center rounded-sm border ${wide ? 'w-full' : 'max-w-[130px]'}` }, select);
}

function segmentedField({ value, options, onChange, ariaLabel }) {
    return h('span', { role: 'radiogroup', 'aria-label': ariaLabel, class: 'border-line inline-flex h-6 overflow-hidden rounded-sm border' },
        options.map(o => h('button', { type: 'button', role: 'radio', 'aria-checked': String(o.value === value), 'aria-label': o.label, title: o.label, onClick: () => onChange(o.value),
            class: `border-line grid min-w-6 place-items-center border-l px-1.5 text-[11px] first:border-l-0 ${o.value === value ? 'bg-accent-soft text-text-strong' : 'text-text-soft hover:bg-panel-3'}` }, o.label)));
}

const textInput = (value, onChange, ariaLabel, kind = 'text', wide = false) => h('input', { type: kind, ...(kind === 'password' ? { autocomplete: 'new-password', 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true', 'data-form-type': 'other' } : {}), 'aria-label': ariaLabel, value: typeof value === 'string' ? value : '', onInput: e => onChange(e.target.value),
    class: `${FIELD} ${wide ? 'w-full flex-1' : 'w-[140px] text-right'}` });

// ── the form: the model's fields, drawn ─────────────────────────────────────────────────────────────────────────

/** Whether a field's control takes the panel's width: a list to choose from, a file to choose, lines of text. A long name is read whole. */
const isWide = f => f.widget === 'multiline' || f.widget === 'list' || isLong(f.schema) || (f.widget === 'pick' && (f.multiple ? !!(f.options.length || f.source?.parse) : !!(f.options.length || f.source?.choose)));

/**
 * The fields of a form (the model's `form.fields(pick)`), each in its row: an optional field has a checkbox that sets
 * it or leaves it out, each issue shows under its field. `local` keeps what a field's own controls hold between two
 * draws (a list's filter).
 */
function schemaForm({ form, schema, labelOf, valueLabel, pick, local }) {
    const defs = schema.$defs ?? {};
    const el = h('div', { class: 'flex min-w-[240px] flex-col', 'data-schema-form': '' });
    for (const f of form.fields(pick)) {
        const { field, schema: s, optional, picking } = f, text = labelOf(field, s);
        const word = l10n('workbench.ui.op-set-field', 'Set {field}', { field: text });
        const toggle = optional ? checkbox({ 'aria-label': word, title: word, checked: f.value !== undefined || picking, onChange: e => e.target.checked ? L.switchOn(f, defs, form.arming, form.set) : L.switchOff(f, form.arming, form.set) }) : null;
        const control = !optional || f.value !== undefined || s['x-pick'] ? controlOf({ f, defs, form, text, onChange: v => form.set(field, v), valueLabel, local }) : null;
        el.append(h('div', { 'data-field': field, 'data-widget': f.widget, title: s.description ?? '', ...(picking ? { 'data-picking': '' } : {}) },
            isWide(f) ? wideRow(text, toggle, control) : fieldRow(text, toggle, control),
            f.widget === 'items' ? itemsControl({ f, defs, form, text, labelOf, valueLabel, pick, local }) : null,
            f.widget === 'group' && (!optional || f.value !== undefined) ? groupControl({ f, defs, form, text, labelOf, valueLabel, pick, local }) : null,
            f.widget === 'record' ? recordControl({ f, defs, form, text }) : null,
            f.issues.map(i => h('p', { role: 'alert', class: 'text-bad -mt-0.5 pb-1 text-right text-[10.5px]', 'data-issue': i.code }, issueText(i)))));
    }
    return el;
}

function controlOf({ f, defs, form, text, onChange, valueLabel, local }) {
    const { field, schema: s, raw, value } = f;
    switch (f.widget) {
        case 'pick': return pickControl({ f, form, onChange, text, local });
        case 'checkbox': return checkbox({ 'aria-label': text, checked: value === true, onChange: e => onChange(e.target.checked ? true : s.default === undefined ? undefined : false) });
        case 'select':
        case 'segmented': {
            // A number choice reads as the number with its unit (the model's choiceOptions).
            const c = L.choiceOptions(s, v => valueLabel(field, raw, v));
            return (f.widget === 'select' || !L.segmentsFit(c.options.map(o => o.label)) ? selectField : segmentedField)({ value: c.current(value), options: c.options, onChange: v => onChange(c.read(v)), ariaLabel: text });
        }
        case 'number':
        case 'slider': {
            const d = L.numberDisplay(s), shown = typeof value === 'number' ? value * d.scale : undefined;
            // A number of any magnitude, typed in full: each keystroke that reads as a number is the value.
            if (s['x-widget'] === 'scientific')
                return h('span', { class: 'inline-flex items-center gap-1' }, h('input', { type: 'text', inputMode: 'decimal', 'aria-label': text, value: typeof value === 'number' ? String(value) : '', onInput: e => onChange(L.readScientific(e.target.value)), class: `${FIELD} w-[84px] text-right font-mono` }),
                    d.unit ? h('span', { class: 'text-muted shrink-0 font-mono text-[10px]' }, d.unit) : null);
            const number = numberField({ value: shown, onChange: v => onChange(d.read(v)), unit: d.unit, ariaLabel: text, width: d.unit ? 72 : 60, min: d.min, max: d.max, step: d.step });
            if (f.widget !== 'slider')
                return number;
            // A slider commits when it is let go: the form is drawn again then, not under the pointer.
            return h('span', { class: 'inline-flex min-w-0 items-center gap-1.5' },
                h('input', { type: 'range', 'aria-label': text, min: d.min, max: d.max, step: d.step, value: shown ?? d.min, class: 'min-w-0 flex-1 accent-[var(--accent)]', onChange: e => onChange(d.read(Number(e.target.value))) }), number);
        }
        case 'datetime': return h('input', { type: 'datetime-local', 'aria-label': text, value: L.localDateTime(value), class: `${FIELD} w-[180px]`, onChange: e => { const ms = L.epochOf(e.target.value); if (ms !== undefined)
                onChange(ms); } });
        case 'color': return h('input', { type: 'color', 'aria-label': text, value: /^#[0-9a-f]{6}$/i.test(value ?? '') ? value : '#000000', onInput: e => onChange(e.target.value) });
        case 'text': {
            const input = textInput(value, onChange, text, L.TEXT_KINDS.includes(s['x-widget']) ? s['x-widget'] : 'text', isLong(s));
            // `x-suggest`: a typed text that the source's chooser can also fill.
            return s['x-suggest'] && f.source?.choose ? h('span', { class: 'inline-flex min-w-0 items-center gap-1.5' }, input, chooseButton({ f, form, text, onChange: v => { input.value = v; onChange(v); } })) : input;
        }
        case 'multiline': return h('textarea', { 'aria-label': text, rows: 3, value: typeof value === 'string' ? value : '', onInput: e => onChange(e.target.value), class: 'border-line hover:border-line-strong focus:border-accent text-text min-h-[52px] w-full flex-1 resize-y rounded-sm border bg-transparent px-1.5 py-1 text-[11.5px] outline-none' });
        // Texts in one line, a comma between them (domains, number prefixes): an empty line is no text.
        case 'list': return h('input', { type: 'text', 'aria-label': text, value: Array.isArray(value) ? value.join(', ') : '', onInput: e => onChange(L.listParts(e.target.value)), class: `${FIELD} w-full flex-1` });
        case 'items': return h('button', { type: 'button', class: BUTTON, 'data-add-item': '', 'aria-label': l10n('workbench.ui.op-add-item', 'Add to {field}', { field: text }), onClick: () => onChange([...(Array.isArray(value) ? value : []), L.newItem(L.itemSchema(s, defs))]) }, l10n('workbench.ui.op-add', 'Add'));
        // Its fields are a form of their own, under the row (groupControl).
        case 'group': return null;
        // Its names and values are rows of their own, under the row (recordControl).
        case 'record': return null;
        case 'vector': {
            const items = L.resolve(s.items, defs), vec = Array.isArray(value) ? [...value] : Array(s.minItems).fill(0), { scale, unit } = L.displayOf({ ...items, 'x-unit': items['x-unit'] ?? s['x-unit'] });
            // One unit after the three numbers: the panel is 300 px wide.
            return h('span', { class: 'inline-flex items-center gap-1', role: 'group', 'aria-label': text }, vec.map((n, i) => numberField({ value: n * scale, axis: L.AXES[i], ariaLabel: `${text} ${L.AXES[i]}`, step: s['x-step'] ?? 1, width: 40, onChange: x => { vec[i] = x / scale; onChange([...vec]); } })),
                unit ? h('span', { class: 'text-muted shrink-0 font-mono text-[10px]' }, unit) : null);
        }
        default: {
            const area = h('textarea', { 'aria-label': text, title: l10n('workbench.ui.op-json-value', 'JSON value'), rows: 2, value: value === undefined ? '' : JSON.stringify(value), class: 'border-line focus:border-accent text-text w-[180px] rounded-sm border bg-transparent px-1.5 py-1 font-mono text-[10.5px] outline-none' });
            area.addEventListener('blur', () => {
                const t = area.value.trim();
                if (!t)
                    return onChange(undefined);
                try {
                    onChange(JSON.parse(t));
                    area.setCustomValidity('');
                }
                catch {
                    area.setCustomValidity(l10n('workbench.ui.op-invalid-json', 'This is not valid JSON.'));
                    area.reportValidity();
                }
            });
            return area;
        }
    }
}

/**
 * The items of a list of objects, under the field's row: each one's own form (the model's fields of the item's
 * schema) and Remove. An item's issues show in its own form.
 */
function itemsControl({ f, defs, form, text, labelOf, valueLabel, pick, local }) {
    const schema = L.itemSchema(f.schema, defs), list = Array.isArray(f.value) ? f.value : [];
    return h('div', { class: 'flex flex-col gap-1 pb-1', 'data-items': f.field }, list.map((item, i) => {
        const name = l10n('workbench.ui.op-item', '{field} {index}', { field: text, index: i + 1 });
        const set = (field, v) => { const next = { ...(item ?? {}) }; if (v === undefined)
            delete next[field];
        else
            next[field] = v; form.set(f.field, list.map((x, j) => j === i ? next : x)); };
        const issues = L.itemIssues(form.issues, f.field, i);
        const sub = { value: item ?? {}, set, arming: form.arming, issues, fields: p => L.formFields(schema, item ?? {}, { pick: p, issues, armed: null }) };
        return h('fieldset', { 'aria-label': name, 'data-item': String(i), class: 'border-line rounded-sm border px-1.5 pt-0.5' },
            schemaForm({ form: sub, schema, labelOf: field => labelOf(`${f.field}.${field}`), valueLabel, pick, local: local[`${f.field}/${i}`] ??= {} }),
            h('div', { class: 'flex justify-end pb-1' }, tool('trash', l10n('workbench.ui.op-remove-item', 'Remove {item}', { item: name }), () => form.set(f.field, list.filter((_, j) => j !== i)))));
    }));
}

/** An object field's own fields, under the field's row; a field it leaves empty is left out of the object. */
function groupControl({ f, defs, form, text, labelOf, valueLabel, pick, local }) {
    const schema = L.groupSchema(f.schema, defs), value = f.value && typeof f.value === 'object' && !Array.isArray(f.value) ? f.value : {};
    const set = (field, v) => { const next = { ...value }; if (v === undefined)
        delete next[field];
    else
        next[field] = v; form.set(f.field, next); };
    const issues = L.groupIssues(form.issues, f.field);
    const sub = { value, set, arming: form.arming, issues, fields: p => L.formFields(schema, value, { pick: p, issues, armed: null }) };
    return h('fieldset', { 'aria-label': text, 'data-group': f.field, class: 'border-line mb-1 rounded-sm border px-1.5 pt-0.5' },
        schemaForm({ form: sub, schema, labelOf: field => labelOf(`${f.field}.${field}`), valueLabel, pick, local: local[f.field] ??= {} }));
}

/**
 * A record's rows, under the field's row: each name with its value, and a row to add one (the value read by the
 * kinds the entry's schema allows). A name typed empty removes its entry; a name another entry holds is not taken.
 */
function recordControl({ f, defs, form, text }) {
    const entry = f.schema.additionalProperties && typeof f.schema.additionalProperties === 'object' ? f.schema.additionalProperties : undefined;
    const enter = e => { if (e.key === 'Enter')
        e.currentTarget.blur(); };
    const remove = item => tool('trash', l10n('workbench.ui.op-remove-item', 'Remove {item}', { item }), () => form.set(f.field, L.withoutRecordEntry(f.value, item)));
    const row = ([name, value]) => h('div', { role: 'group', 'aria-label': name, 'data-record-entry': name, class: 'flex items-center justify-end gap-1' },
        h('input', { type: 'text', 'aria-label': l10n('workbench.ui.op-record-name', 'Name in {field}', { field: text }), value: name, class: `${FIELD} w-[84px]`, onBlur: e => {
                const to = e.target.value.trim();
                if (to !== name)
                    form.set(f.field, L.renameRecordEntry(f.value, name, to));
            }, onKeyDown: enter }),
        h('input', { type: 'text', 'aria-label': l10n('workbench.ui.op-record-value', 'Value of {name}', { name }), value: L.recordText(value), class: `${FIELD} w-[104px] text-right font-mono`, onBlur: e => form.set(f.field, L.withRecordEntry(f.value, name, L.readRecordValue(e.target.value, entry, defs))), onKeyDown: enter }),
        remove(name));
    // An entry needs a name: a new row is typed into, and is not a value until it has one.
    const newRows = h('div', { class: 'flex flex-col gap-1', 'data-record-new-rows': '' });
    const blankRow = () => {
        const input = h('input', { type: 'text', 'aria-label': l10n('workbench.ui.op-record-new-name', 'New name in {field}', { field: text }), placeholder: l10n('workbench.ui.op-record-new-name', 'New name in {field}', { field: text }), class: `${FIELD} w-[84px]`, onBlur: () => {
                const name = input.value.trim();
                wrap.remove();
                if (name)
                    form.set(f.field, L.withRecordEntry(f.value, name, L.readRecordValue('', entry, defs)));
            }, onKeyDown: enter });
        const wrap = h('div', { 'data-record-new': '', class: 'flex items-center justify-end gap-1' }, input,
            tool('trash', l10n('workbench.ui.op-remove-item', 'Remove {item}', { item: input.getAttribute('aria-label') }), () => wrap.remove()));
        newRows.append(wrap);
        input.focus();
    };
    return h('div', { class: 'flex flex-col gap-1 pb-1', 'data-record': f.field },
        L.recordEntries(f.value).map(row),
        newRows,
        h('div', { class: 'flex justify-end' },
            h('button', { type: 'button', class: BUTTON, 'data-add-record': f.field, 'aria-label': l10n('workbench.ui.op-add-item', 'Add to {field}', { field: text }), onClick: blankRow }, l10n('workbench.ui.op-add', 'Add'))));
}

/** "Choose…": the source's chooser, told the form's values now, the button it opens from and the field's name. */
function chooseButton({ f, form, text, onChange }) {
    return h('button', { type: 'button', class: BUTTON, 'data-choose': '', 'aria-label': l10n('workbench.ui.op-choose-for', 'Choose {field}', { field: text }), onClick: async e => {
            const v = await f.source.choose(f.multiple, form.value[f.field], { values: form.value, anchor: e.currentTarget, field: f.field });
            if (v !== undefined)
                onChange(v);
        } }, l10n('workbench.ui.op-choose', 'Choose…'));
}

function pickControl({ f, form, onChange, text, local }) {
    const { source, options, value, multiple, picking } = f;
    if (multiple && (options.length || source?.parse))
        return pickList({ f, onChange, text, local });
    const nothing = source?.none ?? l10n('workbench.ui.op-nothing-picked', 'Nothing picked'), says = L.pickSays(f);
    const described = says.say === 'prompt' ? says.text ?? l10n('workbench.ui.op-pick-in-view', 'Pick in the view…') : says.say === 'nothing' ? nothing : says.say === 'text' ? says.text : l10n('workbench.ui.op-picked-count', '{count} picked', { count: says.count });
    const chosen = options.findIndex(o => L.sameValue(o.value, value)), listed = options.length > 0, cleared = L.pickCleared(f);
    const shownValue = f.typed
        // A path or an address may be typed; the chooser fills it too.
        ? textInput(value, v => onChange(v || undefined), text, 'text', true)
        : listed
        // The first row stays when a value is chosen: the rows do not move under a keyboard that steps through them. That
        // row leaves an optional field out again, or puts a field back at its default (the model's pickCleared).
        ? selectField({ wide: true, value: chosen < 0 ? '' : String(chosen), options: [{ value: '', label: chosen < 0 ? described : !cleared ? '—' : cleared.value === undefined ? nothing : source?.describe?.(cleared.value) ?? nothing }, ...options.map((o, i) => ({ value: String(i), label: o.label, title: o.title ?? (typeof o.value === 'string' && o.value !== o.label ? o.value : '') }))], onChange: i => { if (i !== '')
                onChange(options[Number(i)].value);
            else if (cleared)
                onChange(cleared.value); }, ariaLabel: text })
        : h('span', { class: `max-w-[140px] truncate text-[11.5px] ${picking ? 'text-accent' : value === undefined ? 'text-muted' : 'text-text'}`, ...(picking ? { role: 'status' } : {}) }, described);
    const use = l10n('workbench.ui.op-use-selection', 'Use selection');
    // A list takes the row's whole width, its buttons the line under it: a definition's name is read whole.
    return h('span', { class: listed ? 'flex w-full min-w-0 flex-wrap items-center justify-end gap-1.5' : 'inline-flex min-w-0 items-center gap-1.5', 'data-pick': f.kind }, shownValue,
        source?.choose ? chooseButton({ f, form, text, onChange: f.typed ? v => { shownValue.value = v; onChange(v); } : onChange })
            // While its pick is armed the field says what to click, and the click in the view is the pick.
            : source?.value && !picking ? h('button', { type: 'button', class: BUTTON, title: use, 'aria-label': l10n('workbench.ui.op-use-selection-for', 'Use selection for {field}', { field: text }), onClick: () => L.takeSelection(f, form.arming, form.set) }, use) : null);
}

/**
 * Several values from a list (a task's assignees): one checkbox each, in the order they are ticked. A value the form
 * holds that the list does not offer keeps a row of its own. A long list scrolls in its own box and has a field that
 * narrows it; a source that reads typed values (`parse`) has a field that adds one. A list whose schema says
 * `minItems: 0` keeps an empty list as its value; any other is unset when its last value is unticked.
 */
function pickList({ f, onChange, text, local }) {
    const { source, options, value } = f, emptyIsValue = f.schema.minItems === 0;
    const held = local[f.field] ??= { filter: '', typed: '' };
    const list = Array.isArray(value) ? value : [], has = v => list.some(x => L.sameValue(x, v));
    const rows = [...options, ...list.filter(v => !options.some(o => L.sameValue(o.value, v))).map(v => ({ value: v, label: source?.describe?.(v) ?? String(v) }))];
    const box = h('span', { class: 'flex max-h-[132px] w-full flex-col items-end gap-0.5 overflow-y-auto' });
    const drawRows = () => {
        const needle = held.filter.trim().toLowerCase();
        box.replaceChildren(...(needle ? rows.filter(o => `${o.label} ${typeof o.value === 'string' ? o.value : ''}`.toLowerCase().includes(needle)) : rows).map(o => h('label', { class: 'inline-flex items-center gap-1.5 text-[11.5px]' }, o.label,
            checkbox({ 'aria-label': o.label, checked: has(o.value), onChange: e => {
                    const next = e.target.checked ? [...list, o.value] : list.filter(x => !L.sameValue(x, o.value));
                    onChange(next.length || emptyIsValue ? next : undefined);
                } }))));
    };
    drawRows();
    const filterWord = l10n('workbench.ui.op-filter-field', 'Filter {field}', { field: text }), addWord = l10n('workbench.ui.op-add-to-field', 'Add to {field}', { field: text });
    const parsed = () => held.typed.trim() ? source.parse(held.typed.trim()) : undefined;
    const add = () => {
        const v = parsed();
        if (v === undefined)
            return;
        held.typed = '';
        if (has(v))
            typed.value = '';
        else
            onChange([...list, v]);
    };
    const addButton = h('button', { type: 'button', class: `${BUTTON} disabled:opacity-50`, title: addWord, 'aria-label': addWord, disabled: parsed?.() === undefined, onClick: add }, '+');
    const typed = h('input', { type: 'text', 'aria-label': addWord, placeholder: addWord, value: held.typed, class: `${FIELD} min-w-0 flex-1`, 'data-pick-add': '', onInput: e => { held.typed = e.target.value; addButton.disabled = parsed() === undefined; },
        // Enter adds the typed value; it does not press Apply (the panel's own Enter).
        onKeydown: e => { if (e.key !== 'Enter')
            return; e.preventDefault(); e.stopPropagation(); add(); } });
    return h('span', { class: 'flex w-full min-w-0 flex-col items-end gap-0.5', 'data-pick': f.kind, role: 'group', 'aria-label': text },
        rows.length > L.FILTER_ABOVE ? h('input', { type: 'search', 'aria-label': filterWord, placeholder: filterWord, value: held.filter, class: `${FIELD} w-full`, onInput: e => { held.filter = e.target.value; drawRows(); } }) : null,
        rows.length === 0 ? h('span', { class: 'text-muted text-[11.5px]' }, source?.none ?? l10n('workbench.ui.op-nothing-picked', 'Nothing picked')) : null,
        box,
        source?.parse ? h('span', { class: 'inline-flex w-full items-center gap-1' }, typed, addButton) : null);
}

// ── the form's body: the fields, what the caller shows beside them, and Apply ─────────────────────────────────────

/**
 * The form of an operation with its Apply button, as the kit's OperationPanelBody: the model (`formState`) holds the
 * values and runs it; this draws the model again when what the form looks like changed. `op` is `{ params, run,
 * preview?, keepOpen? }`; `applied(result, params)` hears a run that did not fail.
 * → { element, form, merge(values), focusFirst(), stop() }.
 */
function formBody({ id, description, op, ctx, labelOf, valueLabel, initial = {}, pick, aside, applied, applyLabel }) {
    const schema = op.params;
    const form = L.formState(op, { ctx, initial: { ...L.defaultsOf(schema), ...initial }, onApplied: (result, params) => applied?.(result, params) });
    const element = h('div', { 'data-operation': id, title: description ?? '', class: 'flex flex-col gap-1' });
    const local = {};
    let drawn = null;
    /**
     * What the form looks like now: the fields shown and set, each issue, the choices a pick offers, and the value of a
     * control that draws its value itself (a segmented choice, a pick, a list of several). A change that leaves it the
     * same draws nothing again, so a field that commits as the pointer goes down on another control does not replace
     * that control, and a text field is typed into, not drawn again under the cursor.
     */
    const shape = () => JSON.stringify([form.running, form.failure, form.issues.map(i => [i.path, i.code]), form.fields(pick).map(f => [f.field, f.value !== undefined, f.picking, f.options.map(o => o.label),
            // A pick drawn as a select shows its own value: stepping through its rows by keyboard draws nothing again.
            f.widget === 'segmented' || f.widget === 'items' || f.widget === 'group' || (f.widget === 'pick' && !f.typed && (f.multiple || !f.options.length)) ? f.value : null])]);
    const button = h('button', { type: 'button', class: 'primary', 'data-apply': '', onClick: () => form.apply() }, applyLabel ?? l10n('workbench.ui.op-apply', 'Apply'));
    const beside = h('div', { 'data-op-aside': '' });
    const drawAside = () => {
        const node = aside?.(form.params, { ...(form.preview ? { preview: form.preview } : {}), ...(form.result !== undefined ? { result: form.result } : {}), set: form.set }) ?? null;
        beside.replaceChildren(...(node ? [node] : []));
        beside.hidden = !node;
    };
    const state = () => {
        button.disabled = !form.ready;
        if (form.running)
            button.setAttribute('aria-busy', 'true');
        else
            button.removeAttribute('aria-busy');
        drawAside();
    };
    function draw() {
        drawn = shape();
        const active = document.activeElement;
        const keep = active && element.contains(active) ? { label: active.getAttribute('aria-label'), at: active.selectionStart } : null;
        state();
        element.replaceChildren(
            schemaForm({ form, schema, labelOf, valueLabel, pick, local }),
            beside,
            ...(form.failure ? [h('p', { role: 'alert', class: 'text-bad text-[11px]' }, l10n('workbench.ui.op-could-not-apply', 'Could not apply: {message}', { message: form.failure }))] : []),
            h('div', { class: 'flex justify-end pt-1' }, button));
        if (keep?.label) {
            const el = [...element.querySelectorAll('[aria-label]')].find(e => e.getAttribute('aria-label') === keep.label);
            if (el) {
                el.focus({ preventScroll: true });
                try {
                    if (keep.at !== null && keep.at !== undefined)
                        el.setSelectionRange(keep.at, keep.at);
                }
                catch { /* a field with no text selection */ }
            }
        }
    }
    form.subscribe(() => { if (shape() !== drawn)
        draw();
    else
        state(); });
    draw();
    return { element, form, merge: form.merge, focusFirst: () => L.focusFirst(element), stop: form.start() };
}

/** What a declared operation's form reads: its labels and values by message key, its first values, its run. */
function operationParts(op, ctx, { messages, pick, initial = {} }) {
    const { root: ns, prefix } = L.operationMessages(op);
    const english = key => { let node = messages; for (const part of key.slice(ns.length + 1).split('.'))
        node = node?.[part]; return typeof node === 'string' ? node : key.split('.').pop(); };
    const t = key => say(key, english(key));
    return {
        id: `${ns}.${op.id}`, title: t(op.label), description: t(`${prefix}.description`), op, ctx, exclusive: op.exclusive,
        // A field of an item of a list of objects, or of an object field, is `<field>.<its field>`: its words are
        // `<prefix>.items.<field>.<its field>`.
        labelOf: field => t(field.includes('.') ? `${prefix}.items.${field}` : `${prefix}.params.${field}`),
        valueLabel: (field, raw, v) => t(L.valueKey(ns, prefix, field, raw, v)),
        initial: { ...L.initialParams(op, ctx, L.pickedParams(op, pick)), ...initial }, pick,
    };
}

/**
 * A declared operation's form in the page (not in a panel), for an editor whose main surface is the operation: the
 * same fields, checks and Apply. It stays after a run (`onDone(result, params)` hears it). `applyLabel` names the
 * button for what the editor does ("search", "place order"). → Promise<{ element, merge(values), focusFirst() }>.
 */
export async function operationForm(op, ctx, { messages, pick, initial, onDone, aside, applyLabel } = {}) {
    await layer();
    appStyles();
    const parts = operationParts(op, ctx, { messages, pick, initial });
    const body = formBody({ ...parts, aside, applyLabel, applied: onDone });
    const element = h('div', { class: 'cagi-app cagi-op-inline', 'data-op-form': parts.id }, body.element);
    // Enter in a field presses Apply, as in a panel.
    element.addEventListener('keydown', e => L.enterApplies(e, body.element));
    return { element, merge: body.merge, focusFirst: body.focusFirst };
}

// ── the panel: the controller's, in a pane ──────────────────────────────────────────────────────────────────────

const PAGE = 'page';
/** The pane `key` was drawn again as `el`: its open panels move into it, as they were. */
export function attachOpPanels(key, el) {
    L?.attachPanels(String(key), el);
}
/** Panes that are gone close their panels: `keys` are the panes there are now. */
export function keepOpPanels(keys) {
    L?.keepPanels(keys.map(String), PAGE);
}
/** The element of pane `key` as the shell draws it now, or null. */
const paneElement = key => [...document.querySelectorAll('.pane[data-pane]')].find(p => p.dataset.pane === String(key)) ?? null;
/**
 * The `at` of the pane an element is drawn in (an editor's container, a button). An element in no pane (a dock's tab,
 * a menu) stands for the focused pane; with no pane at all, the page.
 */
export function paneOf(element) {
    const pane = element?.closest?.('.pane[data-pane]') ?? document.querySelector('.pane-area > .pane.focused[data-pane]') ?? document.querySelector('.pane-area > .pane[data-pane]');
    return pane ? { key: pane.dataset.pane, element: pane } : { key: PAGE, element: document.querySelector('.pane-area') ?? document.body };
}

const panelWords = name => ({
    minimize: l10n('workbench.ui.op-minimize', 'Minimize'), restore: l10n('workbench.ui.op-restore', 'Restore'), close: l10n('workbench.ui.op-close', 'Close'),
    minimizeOp: l10n('workbench.ui.op-minimize-name', 'Minimize {name}', { name }), restoreOp: l10n('workbench.ui.op-restore-name', 'Restore {name}', { name }), closeOp: l10n('workbench.ui.op-close-name', 'Close {name}', { name }),
});
/** Each open panel's form and handle, by its frame. */
const opened = new WeakMap();

/**
 * A panel over `at.element` for one object schema. `apply(params)` runs it (it may return a promise); the panel closes
 * after a run that does not throw, unless `keepOpen`. → Promise<{ element, close }> (the layer loads first). The panel
 * starts from the schema's defaults under `initial`. A panel of the same id that is open in this root comes to the
 * front instead, restored, with `initial` set in its form (what the place that opened it says: a preset).
 */
export async function openParams({ key, element: root }, { id, title, description, schema, labelOf, valueLabel, initial = {}, pick, anchor = null, apply, onDone, aside, applyLabel, exclusive, keepOpen, preview, op, ctx }) {
    await layer();
    appStyles();
    // The shell may have drawn the pane again while the layer loaded: the panel goes into the pane as it is now.
    if (!root.isConnected)
        root = paneElement(key) ?? root;
    const s = L.panelStore(root, { name: String(key), dockClass: 'cagi-app' }), had = s.panels.get(id);
    if (had) {
        if (Object.keys(initial).length)
            opened.get(had)?.body.merge(initial);
        L.openPanel(s, id, { anchor });
        return opened.get(had).handle;
    }
    const running = op ?? { params: schema, run: params => apply(params), preview, keepOpen };
    const { panel } = L.openPanel(s, id, { anchor, title, exclusive, words: () => panelWords(title), fill(p) {
            const close = () => { if (s.panels.get(id) === p)
                L.closePanel(s, id); };
            const body = formBody({ id, description, op: running, ctx, labelOf, valueLabel, initial, pick, aside, applyLabel, applied: (result, params) => { if (!running.keepOpen)
                    close(); onDone?.(result, params); } });
            p.body.append(body.element);
            // The form goes with its panel: its preview's timer and its armed pick.
            p.release.push(body.stop);
            opened.set(p, { body, handle: { element: p.element, close, key: s.name } });
        } });
    return opened.get(panel).handle;
}

/**
 * A declared operation's panel: labels and values from its message keys (`<root>.operations.<id>.params.<field>`, the
 * English from `messages`, the declaration's English catalog), its first value from the schema's defaults, the
 * operation's defaults for `ctx`, what is picked now and `initial`. Apply runs `op.run(params, ctx)`; an operation's
 * `exclusive` group, `preview` and `keepOpen` hold here as in an editor.
 */
export async function openOperation(at, op, ctx, { messages, pick, initial = {}, anchor = null, onDone, aside, applyLabel } = {}) {
    await layer();
    return openParams(at, { ...operationParts(op, ctx, { messages, pick, initial }), anchor, onDone, aside, applyLabel });
}

// A bundled app (dist-apps) draws its shell forms with the shell's own copy of this module, as it reads the shell's
// locale: the form's words are the shell's catalog, and the layer is the shell's code/operations.js. The first one stays.
globalThis.commandagiOpPanel ??= { openOperation, operationForm, paneOf };
