/**
 * What the document surfaces share (docs/regions.md § every document opens its surface): a script, a skill, a supplier
 * and an agent harness each open a surface of their own, made for what a person does with that kind, and each edit is
 * written into the file's code at once as the smallest edit, in the file's language (plan-shared.js openCode, the SDK's
 * vocabulary of the kind). Its code is "View code" in the pane's ⋯.
 *
 * `codeSurface` opens the code, keeps the document, writes each change and draws again; a change the code cannot say
 * (a computed value, a loop) is refused with the code's reason and the surface shows the file as it is. The rest are
 * the pieces every surface draws with: a header with the kind's glyph, cards (the panel radius, and the control radius
 * inside them: radii nest), fields that write one attribute, rows with a trash tool, and the agents near a file.
 */
import { h, tool, notice, button } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { equipPath } from '../../../domain/world/capabilities.js';
import { codeDocuments } from '../apps.js';
import { shownName, kindIcon } from '../file-names.js';
import { bannerStyle } from '../picture.js';
import { openCode, put, dirOf } from './plan-shared.js';

const dec = new TextDecoder();

/**
 * Run another code file of the drive in the shared layer's worker: the whole answer (`document`: `{ format, document }`
 * for a document of the ontology; `graph` for a design), or null when it cannot be read or run.
 */
export async function runFile(source, at) {
    const f = await source?.read?.(at).catch(() => null);
    if (!f)
        return null;
    const m = await codeDocuments();
    return await m.runInWorker({ path: at, source: dec.decode(f.bytes), inputs: {} }).catch(() => null);
}

/**
 * Mount a surface over a document in code. `render(s)` returns the surface's elements from `s.doc`; it is called again
 * after each write and each change of the file on disk. `validate(doc)` → the problems to say after a write (a warning,
 * not a refusal). `ready(s)` runs once the document is read (find what is beside it, then `s.draw()`). → unmount.
 */
export function codeSurface(container, file, ctx, { id, render, validate = () => [], ready = null }) {
    const path = ctx.path ?? file.path ?? file.name;
    let doc = {}, code = null, stopped = false;
    const stops = [];
    const notes = h('div', { class: 'ed-notes', 'data-surface-notes': '' });
    const root = h('div', { class: `ev-flow ds-view ${id}-view`, 'data-surface': id, 'data-state': 'loading' });
    container.append(notes, root);
    const say = (text, tone = 'muted') => put(notes, text ? notice(text, tone) : null);
    const s = {
        path, ctx, say,
        get doc() { return doc; },
        get stopped() { return stopped; },
        list: k => (Array.isArray(doc[k]) ? doc[k] : []),
        /** Write `next` into the code; false when the code cannot say it (the reason is shown). */
        write(next) {
            const refused = code?.session.refusal(next);
            if (refused) {
                say(refused, 'error');
                draw();
                return false;
            }
            doc = next;
            code?.session.write(next);
            const problems = validate(next);
            say(problems.length ? problems.join(' ') : '', problems.length ? 'warn' : 'muted');
            draw();
            return true;
        },
        /** One field of the document: an empty value removes the attribute. */
        set: (k, v) => s.write(without(doc, k, v)),
        /** One field of one record of a list. */
        setIn: (k, i, field, v) => s.write({ ...doc, [k]: s.list(k).map((r, j) => (j === i ? without(r, field, v) : r)) }),
        remove: (k, i) => s.write({ ...doc, [k]: s.list(k).filter((_, j) => j !== i) }),
        add: (k, record) => s.write({ ...doc, [k]: [...s.list(k), record] }),
        /** What another code file declares ({ format, document }), or null when it cannot be read or run. */
        declared: async at => (await runFile(ctx.source, at))?.document ?? null,
        open: p => p && ctx.openFile?.(p),
        onStop: f => stops.push(f),
        draw,
    };
    function draw() {
        if (stopped)
            return;
        root.dataset.state = 'ready';
        put(root, render(s));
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
            await ready?.(s);
        }
        catch (e) {
            root.dataset.state = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); for (const f of stops) f(); };
}

/** `obj` with `k` set to `v`, or without `k` when `v` is empty. */
export function without(obj, k, v) {
    const next = { ...obj };
    if (v === undefined || v === null || v === '')
        delete next[k];
    else
        next[k] = v;
    return next;
}

/**
 * The surface's header: the kind's glyph on a tile, the name, a line under it, chips, and the surface's tools. With
 * `banner` (the words its colour comes from) it is a profile's head: a band across the top whose lower edge passes
 * through the middle of the mark, and the name under it. `bannerColour` or `bannerUrl` (a picture the surface read) is
 * what the file names for it; with neither, the colour comes from the words.
 */
export function surfaceHead({ glyph, title, data = {}, sub = null, chips = [], tools = [], banner = null, bannerColour = null, bannerUrl = null }) {
    const mark = h('span', { class: 'ds-mark' }, icon(glyph, banner === null ? 24 : 30));
    const names = h('div', { class: 'ds-names' }, h('h2', { 'data-surface-title': '', ...data }, title), sub ? h('p', { class: 'muted' }, sub) : null,
        chips.filter(Boolean).length ? h('div', { class: 'ds-chips' }, chips.filter(Boolean)) : null);
    const bar = tools.filter(Boolean).length ? h('div', { class: 'toolbar ds-tools' }, tools.filter(Boolean)) : null;
    if (banner === null)
        return h('header', { class: 'ds-head' }, mark, names, bar);
    return h('header', { class: 'ds-head ds-profile' },
        h('div', { class: 'ds-banner profile-banner', 'data-banner': '', 'aria-hidden': 'true', 'data-banner-kind': bannerUrl ? 'picture' : bannerColour ? 'colour' : 'derived', style: bannerStyle({ words: banner, colour: bannerColour, url: bannerUrl }) }),
        h('div', { class: 'ds-profile-row' }, mark, names, bar));
}
/**
 * A chip: a short fact, with its glyph and its full words as the tooltip. With `onClick` it is a button: the press
 * opens what the chip stands for (the files that share it), and the tooltip says so.
 */
export const chip = (text, { glyph = null, title = null, tone = '', data = {}, onClick = null } = {}) => {
    const el = h(onClick ? 'button' : 'span', { ...(onClick ? { type: 'button' } : {}), class: l10n('workbench.ui.ds-chip-tone-value', 'ds-chip {tone}{value}', { tone, value: onClick ? l10n('workbench.ui.ds-chip-button', ' ds-chip-button') : '' }).trim(), title: title ?? text, ...data }, glyph ? icon(glyph, 12) : null, text);
    if (onClick)
        el.addEventListener('click', () => onClick(el));
    return el;
};
/** Tools at the end of a card's title line (how the card shows its rows). */
export function cardTools(cardEl, ...tools) {
    cardEl.querySelector('h3')?.append(h('span', { class: 'toolbar ds-card-tools' }, tools.filter(Boolean)));
    return cardEl;
}
/**
 * A part of a card a person opens when they want it: its title, and its body under it. `open` is a Set of the ids
 * open now, kept by the surface, so a part stays as the person left it when the surface draws again.
 */
export function more(id, title, open, ...body) {
    const el = h('details', { class: 'ds-more', 'data-more': id, ...(open.has(id) ? { open: true } : {}) },
        h('summary', {}, icon('chevron-right', 12), title), h('div', { class: 'ds-more-body' }, ...body.flat().filter(x => x !== null && x !== undefined && x !== false)));
    el.addEventListener('toggle', () => { if (el.open) open.add(id); else open.delete(id); });
    return el;
}
/** Facts as a list of names and values: `pairs` [[name, value]], a pair with no value left out. */
export const facts = (pairs, attrs = {}) => h('dl', { class: 'ds-facts', ...attrs }, pairs.filter(p => p && p[1] !== null && p[1] !== undefined && p[1] !== '').flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
/** A card of the surface: its title (with a glyph) and its body. */
export function card(id, glyph, title, ...body) {
    return h('section', { class: 'ds-card', 'aria-label': title, 'data-card': id }, h('h3', {}, glyph ? icon(glyph, 14) : null, title), ...body.flat().filter(x => x !== null && x !== undefined && x !== false));
}
/** A field that writes one attribute when it changes. `kind`: text, long (a textarea), number. */
export function field(label, value, onChange, { kind = 'text', data = null, placeholder = null } = {}) {
    const shown = value === undefined || value === null ? '' : String(value);
    const input = h(kind === 'long' ? 'textarea' : 'input', { 'aria-label': label, value: shown, ...(kind === 'number' ? { inputMode: 'decimal' } : {}), ...(kind === 'long' ? { rows: 3 } : {}), ...(placeholder ? { placeholder } : {}), ...(data ? { 'data-field': data } : {}) });
    if (kind === 'long')
        input.textContent = shown;
    input.addEventListener('change', () => {
        const t = input.value.trim();
        if (kind !== 'number' || !t)
            return onChange(t);
        const n = Number(t);
        if (Number.isFinite(n))
            onChange(n);
        else
            input.value = shown;
    });
    return h('label', { class: `tp-field ds-field${kind === 'long' ? ' long' : ''}` }, label, input);
}
/** A check box that writes one attribute: true, or the attribute gone. */
export function flag(label, value, onChange, { data = null } = {}) {
    const box = h('input', { type: 'checkbox', class: 'cagi-check', 'aria-label': label, checked: value === true, ...(data ? { 'data-field': data } : {}) });
    box.addEventListener('change', () => onChange(box.checked || undefined));
    return h('label', { class: 'ds-flag' }, box, label);
}
/** A select that writes one attribute: `options` [[value, words]]; a value the file has that is not an option is kept. */
export function choice(label, value, options, onChange, { data = null } = {}) {
    const all = value === undefined || value === null || options.some(([v]) => v === value) ? options : [[value, String(value)], ...options];
    const el = h('select', { 'aria-label': label, ...(data ? { 'data-field': data } : {}) }, all.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    el.addEventListener('change', () => onChange(el.value));
    return h('label', { class: 'tp-field ds-field' }, label, el);
}
/** A table: `cols` its headings, `rows` [{ data, cells }]. */
export function table(cols, rows, attrs = {}) {
    return h('table', { class: 'ev-trials-table tp-table ds-table', ...attrs },
        h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))),
        h('tbody', {}, rows.map(r => h('tr', r.data ?? {}, r.cells.map(c => h('td', {}, c))))));
}
/** The trash tool of a row (docs: a row is removed by its trash icon, never by red words). */
export const removeTool = (what, run) => tool('trash', l10n('workbench.ui.surface-remove-what', 'Remove {what}', { what }), run);
/** A row that adds a record: its inputs and a plus tool. `fields` [[label, placeholder]]. */
export function addRow(label, fields, onAdd) {
    const inputs = fields.map(([name, placeholder]) => h('input', { 'aria-label': name, placeholder }));
    const form = h('form', { class: 'tp-row ds-add' }, ...inputs, h('div', { class: 'toolbar' }, tool('row-plus', label, null, { type: 'submit' })));
    form.addEventListener('submit', ev => { ev.preventDefault(); const values = inputs.map(i => i.value.trim()); if (values[0]) onAdd(values); });
    return form;
}
/** A link to another file of the drive: its name as the shell shows it (no extension outside developer mode). */
export const fileLink = (s, p, text = null) => button([icon(kindIcon(p) ?? 'doc', 12), ' ', text ?? shownName(p)], () => s.open(p), { class: 'quiet ds-link', 'data-open': p, title: p });
/** Nothing yet, said plainly. */
export const none = text => h('p', { class: 'muted ds-none' }, text);
/** A value the file does not state, said to be unknown (with why as its tooltip), never left blank as if it were fine. */
export const unknown = why => h('span', { class: 'ds-unknown', 'data-unknown': '', title: why }, l10n('workbench.ui.surface-unknown', 'Unknown'));

/**
 * The folders from `path`'s own up to the drive's root, nearest first (at most `levels`): where a surface looks for
 * what names its file (the agents that use a skill, the designs that buy from a supplier).
 */
export function foldersUp(path, levels = 6) {
    const out = [];
    let d = dirOf(path);
    for (let i = 0; i < levels; i++) {
        out.push(d);
        if (!d)
            break;
        d = dirOf(d);
    }
    return out;
}

/**
 * The agents near a file: `agents/<name>/agent.tsx` in its folder and in each folder above it, each run as code, and
 * those `uses(agent, agentPath)` keeps. → [{ path, id, name, model, harness, doc }]. At most `max` agent files are read.
 */
export async function agentsNear(s, uses, { max = 120 } = {}) {
    const found = [], seen = new Set();
    let read = 0;
    for (const d of foldersUp(s.path)) {
        const folder = d ? `${d}/agents` : 'agents';
        const entries = await s.ctx.source?.list?.(folder).catch(() => []) ?? [];
        const paths = entries.filter(e => e.kind === 'directory').map(e => `${folder}/${e.name}/agent.tsx`).filter(p => !seen.has(p));
        for (let i = 0; i < paths.length && read < max && !s.stopped; i += 8) {
            const batch = paths.slice(i, i + 8);
            read += batch.length;
            const outs = await Promise.all(batch.map(p => s.declared(p)));
            batch.forEach((p, j) => {
                seen.add(p);
                const a = outs[j]?.format === 'agent' ? outs[j].document : null;
                if (a && uses(a, p))
                    found.push({ path: p, id: p.split('/').slice(-2)[0], name: a.name ?? p.split('/').slice(-2)[0], model: a.model ?? null, harness: a.harness ?? null, doc: a });
            });
        }
    }
    return found;
}
/** The Drive path a ref in `fromPath` names (relative to its folder), or null. */
export const refFrom = (fromPath, ref) => (typeof ref === 'string' && ref && !/^[a-z]+:\/\//.test(ref) ? equipPath(fromPath, ref) : null);

/** The agents found, as rows: each opens its agent file. `state` null while they are being read. */
export function agentList(s, agents, { empty, extra = () => null } = {}) {
    if (agents === null)
        return none(l10n('workbench.ui.surface-finding-agents', 'Finding the agents near this file…'));
    if (!agents.length)
        return none(empty);
    return h('ul', { class: 'ds-list', 'data-agents': '' }, agents.map(a => h('li', { 'data-agent': a.id },
        h('span', { class: 'ds-avatar' }, icon('bot', 14)),
        button(a.name, () => s.open(a.path), { class: 'quiet ds-link', title: a.path }),
        a.model ? h('span', { class: 'muted' }, a.model) : null,
        extra(a))));
}
