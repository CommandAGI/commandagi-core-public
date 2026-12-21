/**
 * The Home (docs/home.md): one view for the new tab and for every document app with no file. From the top: the app's
 * icon, the line (what the user agent's awareness of the folder asks, else the shell's own words), the prompt bar (with
 * a mic: dictation.js), one row of suggestions that sharpen the line, then a list — "My <things>" with a sort
 * (A–Z, Created, Updated) for an app, "Recent" with no sort for the new tab — five rows, then "more". The map of the
 * files (a sphere, by what they are about: embeddings-view.js) is not in this stack: it is a view of its own, which
 * the pane's ⋯ menu opens ("Map", `homeMenu`). On the desktop the new tab adds a button for
 * the system's folder dialog. Each suggestion is a verb and a ref; its tile shows the ref's picture (previews.js), or
 * the picture of a shipped example of what it makes (`shows`, kind-samples.js), or its poster.
 *
 * domain/world/home.js, newtab.js and recents.js decide the content; this module draws it and gives each choice to the
 * shell (`go`, `ask`, `openRow`, `setSort`, `retry`, `openFolder`).
 *
 * Style: the shell's tokens. Tiles have the file browser's size and shape, with the one accent on hover; the list uses
 * hairlines and mono for names and paths.
 */
import { fileName } from './file-names.js';
import { kindOf } from '../../domain/world/document-kinds.js';
/** A row that is one file (its ref a path or an address of a file), shown by the shell's one name rule. */
const isFileRow = r => typeof r.ref === 'string' && !r.route && !String(r.ref).startsWith('page:') && kindOf(r.ref).id !== null;
import { HOME_FIRST, HOME_SORTS } from '../../domain/world/home.js';
import { sortNeedsALookFirst } from '../../domain/world/artifacts.js';
import { h, markLoading } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { dictation } from './dictation.js';
import { openMenu } from './menu.js';
import { CATEGORY_IDS } from '../../domain/world/capabilities.js';
import { categoryLabel, hostNeeds } from './react/capabilities.js';

const UNITS = [[60, 's'], [60, 'm'], [24, 'h'], [7, 'd'], [4.35, 'w'], [12, 'mo']];
/** "just now", "5m", "3h", "2d": how long ago, in the shell's terse mono. */
export function ago(t, now = Date.now()) {
    let n = Math.max(0, (now - t) / 1000);
    if (n < 45)
        return 'now';
    for (const [k, u] of UNITS) {
        if (n < k * 1.5 || u === 'mo')
            return `${Math.round(n)}${u}`;
        n /= k;
    }
    return '';
}
const dirOf = p => p.split('/').slice(0, -1).join('/');
/**
 * A suggestion's words in the shown locale (docs/suggestions.md § the rule). Its name is data (a world's name, a
 * file's title, a template's filled phrase); the shell translates only the verb. `data`: no word is the shell's, so the
 * tile is marked translate="no".
 */
export function tileWords(t) {
    const name = t.name ?? '';
    switch (t.verb) {
        // A template's phrase already says what opening it does ("Set up a Bloomberg monitor on nyse texas").
        // A template's name is what it is ("Meeting notes"): choosing it starts a document from it.
        case 'open': return { title: t.values || t.template ? name : l10n('workbench.ui.open-name', 'Open {name}', { name }), hint: t.hint ?? '', data: !!(t.values || t.template) };
        // An app's Home leads with its Blank (docs/home.md § suggestions).
        case 'new': return { title: t.blank ? l10n('workbench.ui.home-blank', 'Blank') : l10n('workbench.ui.new-name', 'New {name}', { name }), hint: t.hint ?? '' };
        case 'app': return { title: name, hint: t.hint ?? '', data: true };
        // An agent's fork: a new agent from it, in the pane's folder (docs/home.md § Agents).
        case 'fork': return { title: l10n('workbench.ui.home-fork-name', 'Fork {name}', { name }), hint: t.hint ?? l10n('workbench.ui.home-fork-hint', 'A new agent from it, in this folder') };
        case 'ask': return { title: name, hint: t.hint ?? l10n('workbench.ui.ask-an-agent', 'Ask an agent'), data: t.hint != null };
        // An app's recommended action: a new file and the agent's composer holding the prompt, unsent.
        case 'start': return { title: l10n('workbench.ui.start-name', 'Start {name}', { name }), hint: t.hint ?? l10n('workbench.ui.start-hint', 'A new file, and a prompt for an agent that waits for you to send it'), data: t.hint != null };
        case 'review': return { title: l10n('workbench.ui.review-name', 'Review {name}', { name }), hint: t.hint ?? l10n('workbench.ui.a-proposal-to-review', 'A proposal: what it asks to do, and its sketch') };
        default: return { title: name, hint: t.hint ?? '', data: true };
    }
}
/**
 * The tile's picture (docs/suggestions.md § a picture for every suggestion): an image or first lines as live text,
 * drawn from the tile's own file, else from the shipped example of what it makes (`shows`). A picture that is not the
 * thing itself carries a badge: chat on an ask (it still reads as a question), plus on an example (the click makes a
 * new one). A tile with nothing to draw, or whose draw gave nothing, shows its poster: its own words set large on the
 * plate, with its glyph in the badge's place. The glyph alone stands only while a picture is being drawn.
 *
 * `lazy`: { asked (ids whose picture was asked for), watch(el, then) (calls `then` once `el` is near the view) } or
 * null. A picture is asked for when its tile comes near the view, so a row of forty tiles draws the few a person sees;
 * a tile asked once is asked at once on the next paint (the preview answers from its cache, with no flash).
 */
function plate(t, ctx, words, lazy = null) {
    const glyph = () => h('span', { class: 'action-glyph' }, icon(ctx.glyph?.(t) ?? 'dot', 24));
    const mark = t.verb === 'ask' ? 'chat' : t.shows ? 'plus' : null;
    const badge = () => mark ? h('span', { class: 'action-badge', 'data-badge': t.verb === 'ask' ? 'ask' : 'example' }, icon(mark, 12)) : null;
    const drawn = v => v?.url ? h('span', { class: 'action-glyph action-picture' }, h('img', { src: v.url, alt: '', draggable: false, 'data-preview': t.shows ?? t.ref }), badge())
        : v?.text ? h('span', { class: 'action-glyph action-text', 'data-preview': t.shows ?? t.ref }, h('pre', {}, v.text), badge()) : null;
    // A file that could not be drawn says why on its poster (what the preview said when it threw).
    const poster = () => { const el = h('span', { class: 'action-glyph action-poster', 'data-poster': '' }, h('span', { class: 'action-poster-words', 'aria-hidden': 'true' }, words), h('span', { class: 'action-badge' }, icon(ctx.glyph?.(t) ?? 'dot', 12))); const reason = ctx.why?.(t); if (reason) {
        el.title = l10n('workbench.ui.no-picture-reason', 'No picture: {reason}', { reason });
        el.dataset.noPicture = '';
    } return el; };
    const settle = (el, shot) => { if (!shot || typeof shot.then !== 'function')
        return el.replaceWith(drawn(shot) ?? poster()); void shot.then(v => { if (el.isConnected)
        el.replaceWith(drawn(v) ?? poster()); }, () => { if (el.isConnected)
        el.replaceWith(poster()); }); };
    if (lazy && !lazy.asked.has(t.id)) {
        const el = glyph();
        lazy.watch(el, () => { lazy.asked.add(t.id); settle(el, ctx.picture?.(t) ?? null); });
        return el;
    }
    const shot = ctx.picture?.(t) ?? null;
    if (!shot || typeof shot.then !== 'function')
        return drawn(shot) ?? poster();
    const el = glyph();
    settle(el, shot);
    return el;
}
/** A suggestion: its picture on a rounded plate above its words. */
const action = (t, ctx, onClick, lazy) => {
    const w = tileWords(t);
    return h('button', { type: 'button', class: 'action-tile', title: w.hint ? `${w.title}\n${w.hint}` : w.title, ...(w.data ? { translate: false } : {}), 'data-start': t.id, 'data-verb': t.verb, ...(t.ref ? { 'data-ref': t.ref } : {}), ...(t.aware ? { 'data-aware': '' } : {}), onClick },
        plate(t, ctx, w.title, lazy), h('span', { class: 'action-title' }, w.title), h('small', { class: 'action-hint' }, w.hint));
};
/**
 * A row's actions (a skill's Delete, an agent's Fork): one ⋯ button beside the row, which opens the shell's menu with an
 * icon and a tooltip for each (docs/home.md § the list), then, for a row that is a file, the file menu the shell gives
 * (`ctx.fileMenu(row)`, file-menu.js). Never red text: what an action does is in its words.
 */
function rowMenu(r, ctx) {
    if (!r.actions?.length)
        return null;
    const more = h('button', { type: 'button', class: 'row-more', 'data-row-menu': r.id, title: l10n('workbench.ui.home-row-actions', 'Actions'), 'aria-label': l10n('workbench.ui.home-row-actions-of', 'Actions of {name}', { name: r.name }), 'aria-haspopup': 'menu', onClick: () => openMenu(more, [...r.actions.map(a => ({ icon: a.icon, label: a.label, title: a.title ?? a.label, run: () => ctx.act?.(r, a.id) })), ...(ctx.fileMenu?.(r) ?? [])], { align: 'end' }) }, icon('more', 14));
    return more;
}
const sortWords = () => ({ name: l10n('workbench.ui.home-sort-a-z', 'A–Z'), created: l10n('workbench.ui.home-sort-created', 'Created'), updated: l10n('workbench.ui.home-sort-updated', 'Updated') });
/** The hosts a row needs (`needs`: `desktop`, `phone`, `this-computer`; docs/capabilities.md § hosts), each its glyph with its tooltip. */
const HOST_GLYPH = { desktop: 'laptop', phone: 'phone', 'this-computer': 'monitor' };
const rowNeeds = r => (r.needs?.length ? h('span', { class: 'recent-needs' }, r.needs.map(host => h('span', { title: hostNeeds(host), 'aria-label': hostNeeds(host), role: 'img', 'data-needs': host }, icon(HOST_GLYPH[host] ?? 'monitor', 12)))) : null);
const ATTENTION_SEVERITIES = new Set(['halt', 'escalate', 'warn', 'info']);
const ATTENTION_STATUSES = new Set([
    'blocked',
    'waiting',
    'failed',
    'halted',
    'escalated',
    'needs_attention',
    'needs-attention',
    'attention',
    'error',
    'stalled',
]);
const rowStatus = r => typeof r?.status === 'string' ? r.status.trim().toLowerCase() : '';
const rowSeverity = r => {
    const raw = r?.attentionSeverity ?? r?.attention_severity ?? r?.severity;
    return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
};
/** Whether a row carries an explicit attention signal that activates "needs a look" ordering. */
export function hasAttentionSignal(r) {
    if (!r || typeof r !== 'object')
        return false;
    if (r.needsAttention === false || r.needs_attention === false)
        return false;
    if (r.needsAttention === true || r.needs_attention === true || r.blocked === true)
        return true;
    const sev = rowSeverity(r);
    if (sev && ATTENTION_SEVERITIES.has(sev))
        return true;
    return ATTENTION_STATUSES.has(rowStatus(r));
}
function rowNeedsAttention(r) {
    if (!r || typeof r !== 'object')
        return false;
    if (r.needsAttention === false || r.needs_attention === false)
        return false;
    if (r.needsAttention === true || r.needs_attention === true || r.blocked === true)
        return true;
    const sev = rowSeverity(r);
    if (sev === 'halt' || sev === 'escalate' || sev === 'warn')
        return true;
    return ATTENTION_STATUSES.has(rowStatus(r));
}
/**
 * Order Home list rows using `sortNeedsALookFirst` when any row carries an
 * attention signal (`needsAttention`, `attentionSeverity`, or an attention
 * status such as `blocked`, `waiting`, or `failed`). When no row carries an
 * attention signal, preserves the exact original row order.
 */
export function orderHomeRows(rows) {
    if (!Array.isArray(rows) || rows.length <= 1)
        return Array.isArray(rows) ? rows : [];
    if (!rows.some(hasAttentionSignal))
        return rows;
    const original = new WeakMap();
    const keyed = rows.map(r => {
        if (!r || typeof r !== 'object')
            return r;
        const needs = rowNeedsAttention(r);
        if (!needs || typeof r.needsAttention === 'boolean' || typeof r.needs_attention === 'boolean')
            return r;
        const clone = { ...r, needsAttention: true };
        original.set(clone, r);
        return clone;
    });
    return sortNeedsALookFirst(keyed).map(item => original.get(item) ?? item);
}
/** Minimal attention indicator pill when a row needs a look, using existing `.badge` tokens. */
function rowAttention(r) {
    if (!rowNeedsAttention(r))
        return null;
    const sev = rowSeverity(r);
    const tone = sev === 'halt' || sev === 'escalate' ? 'bad' : 'warn';
    const label = l10n('workbench.ui.needs-attention', 'Needs attention');
    const title = (typeof r.attentionReason === 'string' && r.attentionReason.trim())
        || (typeof r.attention_reason === 'string' && r.attention_reason.trim())
        || label;
    return h('span', { class: `badge ${tone}`, 'data-needs-attention': sev || 'true', title }, label);
}
/**
 * Rows grouped by `group` (a category of the capabilities' vocabulary, docs/capabilities.md), in its order, rows with
 * none last: each group's heading, then its rows in the order given. Rows that carry no group are one list as given.
 */
function grouped(rows) {
    if (!rows.some(r => r.group))
        return [{ label: null, rows }];
    const rank = g => { const i = CATEGORY_IDS.indexOf(g); return i < 0 ? CATEGORY_IDS.length : i; };
    const groups = new Map();
    for (const r of rows)
        (groups.get(r.group ?? null) ?? groups.set(r.group ?? null, []).get(r.group ?? null)).push(r);
    return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([g, list]) => ({ label: categoryLabel(g), rows: list }));
}

const kepts = new WeakMap();
/** Suggestions shown in the first row before downward "More" expansion. */
const SUGGESTIONS_FIRST = 4;
/**
 * `ctx`: { key (what the draft and the fold are kept by: the pane), app (null: the new tab; else { id, name, icon,
 * things }), line() (what the user agent's awareness of the folder asks above the prompt bar: { text, focus? }, or null
 * until it has answered, for a guest and where no agent is asked: the shell's own words stand then), tiles() (the
 * suggestions, domain/world/home.js `homeSuggestions`), picture(tile), why(tile), glyph(tile), list() → { status: 'ready' | 'loading' | 'error', rows, error? } where a
 * row is { id, name, hint?, t?, state?, group? (a category: the list draws headings), needs? (hosts: their glyphs),
 * actions?: [{ id, icon, label, title? }] }, sort (an app's: one of HOME_SORTS),
 * setSort(sort), listOpen() and setListOpen(open) (an app's list folds from its head; absent: it never folds), retry(), openRow(row), act(row, action id) (a row action was chosen), where
 * (text: where the new tab's recents are kept), failure, go(tile), ask(text), openFolder (the desktop's folder dialog,
 * or null) }. Returns { paint } so the shell can redraw when the rows, recents or openers change. The draft, a running
 * dictation and "more" survive a repaint and a render of the shell.
 */
export function renderHome(el, ctx) {
    const key = ctx.key ?? el;
    let kept = kepts.get(key);
    if (!kept) {
        kept = { draft: '', el, more: false, moreTiles: false, asked: new Set(), watcher: null };
        kept.mic = dictation({ field: () => kept.el.querySelector('[data-start=prompt]'), onInput: v => { kept.draft = v; } });
        kepts.set(key, kept);
    }
    kept.el = el;
    const { mic } = kept, app = ctx.app ?? null;
    const paint = () => {
        if (!el.isConnected && el.dataset.painted)
            return;
        el.dataset.painted = '1';
        const tiles = ctx.tiles();
        // A picture is drawn when its tile comes near the view (plate). Each paint watches its own tiles.
        kept.watcher?.disconnect();
        kept.watcher = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => { for (const e of entries)
            if (e.isIntersecting) {
                kept.watcher?.unobserve(e.target);
                e.target.whenNear?.();
            } }, { rootMargin: '160px' }) : null;
        const lazy = kept.watcher ? { asked: kept.asked, watch: (node, then) => { node.whenNear = then; kept.watcher.observe(node); } } : null;
        const shownTiles = kept.moreTiles ? tiles : tiles.slice(0, SUGGESTIONS_FIRST);
        const cards = shownTiles.map(t => action(t, ctx, () => ctx.go(t), lazy));
        const foldTiles = tiles.length <= SUGGESTIONS_FIRST ? null : h('button', { type: 'button', class: 'start-more', 'data-more': 'suggested', 'aria-expanded': String(kept.moreTiles), onClick: () => { kept.moreTiles = !kept.moreTiles; paint(); } }, kept.moreTiles ? l10n('workbench.ui.less', 'Less') : l10n('workbench.ui.more', 'More'), icon(kept.moreTiles ? 'chevron-up' : 'chevron-down', 12));
        // The line: the agent's own words are data (the model wrote them); the shell's words stand until it answers.
        const said = ctx.line?.() ?? null;
        const line = h('h2', { class: 'start-line', 'data-home-line': said ? 'aware' : 'shell', ...(said ? { translate: false, ...(said.focus ? { title: said.focus } : {}) } : {}) },
            said?.text ?? (app ? l10n('workbench.ui.home-line-app', 'What do you want done in {app}?', { app: app.name }) : l10n('workbench.ui.home-line', 'What do you want done?')));
        const field = h('input', { type: 'text', class: 'start-prompt-field', 'data-start': 'prompt', placeholder: app ? l10n('workbench.ui.home-ask-in-app', 'Ask an agent to do something in {app}…', { app: app.name }) : l10n('workbench.ui.ask-an-agent-to-do-something', 'Ask an agent to do something…'), 'aria-label': l10n('workbench.ui.prompt', 'Prompt'), value: kept.draft, autocomplete: 'off', onInput: () => { kept.draft = field.value; } });
        const send = () => { const text = field.value.trim(); if (text) { void mic.stop(); kept.draft = ''; ctx.ask(text); } };
        const bar = h('form', { class: 'start-prompt', onSubmit: e => { e.preventDefault(); send(); } }, field, mic.button(), h('button', { type: 'submit', class: 'start-prompt-send', title: l10n('workbench.ui.send', 'Send'), 'aria-label': l10n('workbench.ui.send', 'Send') }, icon('arrow-up', 14)));
        const { status = 'ready', rows = [], error = null } = ctx.list() ?? {};
        const fold = rows.length <= HOME_FIRST ? null : h('button', { type: 'button', class: 'start-more', 'data-more': 'rows', 'aria-expanded': String(kept.more), onClick: () => { kept.more = !kept.more; paint(); } }, kept.more ? l10n('workbench.ui.less', 'Less') : l10n('workbench.ui.more', 'More'), icon(kept.more ? 'chevron-up' : 'chevron-down', 12));
        const words = sortWords();
        const sort = app ? h('select', { class: 'home-sort', 'data-home-sort': '', 'aria-label': l10n('workbench.ui.home-sort', 'Sort'), onChange: e => ctx.setSort(e.target.value) }, HOME_SORTS.map(s => h('option', { value: s, ...(s === (ctx.sort ?? 'name') ? { selected: true } : {}) }, words[s]))) : null;
        const title = app ? l10n('workbench.ui.home-my-things', 'My {things}', { things: app.things }) : l10n('workbench.ui.home-recent', 'Recent');
        const foldable = typeof ctx.setListOpen === 'function', listOpen = !foldable || ctx.listOpen?.() !== false;
        const head = foldable ? h('button', { type: 'button', class: 'home-list-fold', 'data-home-fold': '', 'aria-expanded': String(listOpen), title: listOpen ? l10n('workbench.ui.home-list-fold', 'Fold {title}', { title }) : l10n('workbench.ui.home-list-unfold', 'Unfold {title}', { title }), onClick: () => { ctx.setListOpen(!listOpen); paint(); } }, title, icon('chevron-down', 12)) : title;
        const note = !app && ctx.where ? l10n('workbench.ui.kept-in-where', 'Kept in {where}', { where: ctx.where }) : null;
        const ordered = orderHomeRows(rows);
        const shown = kept.more ? ordered : ordered.slice(0, HOME_FIRST);
        // A list that did not load says so, with a retry, in the list's place: never the empty words, which would
        // say that there is nothing (a failed sites load once read "No sites yet").
        const body = status === 'error'
            ? h('div', { class: 'start-fail', role: 'alert', 'data-home-error': '' }, h('span', {}, l10n('workbench.ui.home-list-failed', 'The list did not load: {reason}', { reason: String(error ?? '') })), h('button', { type: 'button', class: 'start-more', 'data-home-retry': '', onClick: () => ctx.retry?.() }, l10n('workbench.ui.home-retry', 'Retry')))
            : status === 'loading' && !rows.length
                ? markLoading(null, { compact: true, 'aria-busy': 'true', ariaLabel: l10n('workbench.ui.loading', 'Loading…') })
                : rows.length
                    ? h('ul', { class: 'start-recent' }, grouped(shown).flatMap(g => [
                        g.label ? h('li', { class: 'start-group-head', 'data-group': g.label, role: 'presentation' }, g.label) : null,
                        ...g.rows.map(r => h('li', { class: r.actions?.length ? 'home-row has-actions' : 'home-row' }, h('button', { type: 'button', class: 'recent-row', title: r.title ?? r.name, 'data-row': r.id, ...(app ? {} : { 'data-recent': r.id }), ...(r.state ? { 'data-row-state': r.state } : {}), ...(ctx.hoverRow?.(r) ?? {}), onClick: () => ctx.openRow(r) }, h('span', { class: 'recent-name' }, isFileRow(r) ? fileName(r.ref, { among: shown.filter(isFileRow).map(x => x.ref) }) : r.name), h('small', { class: 'recent-dir' }, r.hint ?? ''), rowAttention(r), rowNeeds(r), Number.isFinite(r.t) ? h('time', { class: 'recent-when', datetime: new Date(r.t).toISOString() }, ago(r.t)) : null), rowMenu(r, ctx))),
                    ]))
                    : h('p', { class: 'start-none' }, app ? l10n('workbench.ui.home-none-of-things', 'None here yet. What you make shows here.') : l10n('workbench.ui.nothing-opened-yet-files-you-open', 'Nothing opened yet. Files you open show here, newest first.'));
        el.replaceChildren(h('div', { class: 'start', 'data-home': app?.id ?? '' },
            app ? h('div', { class: 'home-icon', 'aria-hidden': 'true' }, icon(app.icon ?? 'dot', 28)) : null,
            h('div', { class: 'start-ask' }, line, bar, mic.note()),
            cards.length ? h('section', { class: 'start-group home-suggestions' }, h('div', { class: 'action-grid action-row' + (kept.moreTiles ? ' is-expanded' : '') }, cards), foldTiles ? h('div', { class: 'start-more-foot' }, foldTiles) : null) : null,
            // A list filled from more than one source says which part did not load, above the rows that did.
            // An app's list folds from its head (`listOpen`/`setListOpen`: the pane keeps it); folded, only the head shows.
            h('section', { class: 'start-group home-list' + (listOpen ? '' : ' folded') }, h('h3', {}, head, note ? h('span', { class: 'start-note' }, note) : null, listOpen ? sort : null), listOpen && status === 'ready' && error ? h('p', { class: 'start-fail', role: 'status', 'data-home-partial': '' }, l10n('workbench.ui.home-list-part-failed', 'A part of the list did not load: {reason}', { reason: String(error) })) : null, listOpen ? body : null, listOpen && fold ? h('div', { class: 'start-more-foot' }, fold) : null),
            ctx.openFolder ? h('button', { type: 'button', class: 'start-open', 'data-start': 'open-folder', onClick: () => ctx.openFolder() }, icon('folder', 14), l10n('workbench.ui.open-folder', 'Open folder…')) : null,
            ctx.failure ? h('p', { class: 'start-fail' }, ctx.failure) : null));
        ctx.onRows?.(ordered);
    };
    paint();
    return { paint };
}
/**
 * The Home's own rows of the pane's ⋯ menu (the hidden `[data-pane-menu]` the header reads): "Map" and "Graph", the
 * two views of the files (docs/home.md § the map, docs/graph.md § the viewer), each a view of its own. `openView(of)`
 * is the shell's: it shows the view ('map' | 'graph') in this pane, with the Home's kinds checked in its filter.
 */
export function homeMenu(openView) {
    const menu = h('button', { type: 'button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1 });
    menu.paneMenu = () => openView ? [
        { icon: 'orbit', label: l10n('workbench.ui.home-map-open', 'Map'), title: l10n('workbench.ui.home-map-open-title', 'The files on a sphere, by what they are about'), run: () => openView('map') },
        { icon: 'graph', label: l10n('workbench.ui.home-graph-open', 'Graph'), title: l10n('workbench.ui.home-graph-open-title', 'The files and what they name: placements, runs, imports, links'), run: () => openView('graph') },
    ] : [];
    return menu;
}
