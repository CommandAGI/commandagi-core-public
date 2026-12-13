/**
 * THE COMPANY APP'S VIEWS (docs/formats.md § companies, "the company app"): the pieces the one company pane draws for
 * the section the outline chose, each a pure function of the figures the domain computed (company.js, company-deals.js,
 * company-waterfall.js, company-people.js) and of the selection. No file is read here and nothing is written: a row's
 * click only selects the thing (the right dock's Details shows it) or opens its file. The outline the left dock shows is
 * here too. `tests/workbench/company-views-dom.test.mjs` renders each on the fixtures.
 *
 * Unknown stays unknown: a figure the files do not give is drawn as "unknown", never as nothing; a total says how many
 * rows it had to leave out; a model (the waterfall) lists its assumptions beside its numbers.
 */
import { createElement as h, Fragment } from 'react';
import { formatAmount, formatQuantity, balances, accountType, amountText, addDays, parseDate } from '../../../../domain/world/company.js';
import { openRoles } from '../../../../domain/world/company-people.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { pillButton as btn, fieldSmall } from '../fields.js';

export const Muted = ({ children, className = '' }) => h('p', { className: `text-muted text-xs ${className}` }, children);
const TONES = { ok: 'bg-ok/15 text-ok', warn: 'bg-warn/15 text-warn', bad: 'bg-bad/15 text-bad', quiet: 'bg-panel-2 text-text-soft', accent: 'bg-accent/15 text-accent' }; // i18n-ignore: Tailwind classes
/** A short state in a pill (open, won, unknown). */
export const Pill = ({ tone = 'quiet', children, title }) => h('span', { className: `rounded-pill px-2 py-0.5 text-[10px] font-medium ${TONES[tone] ?? TONES.quiet}`, title }, children);
/** What a view says when it has nothing: the reason, never a blank. */
export const Empty = ({ children }) => h('p', { className: 'text-muted py-6 text-sm' }, children);
/**
 * A titled part of a section: its title and its actions on one line, a hairline under them, then its rows. No box
 * holds it: the line and the space around it say where it starts and ends.
 */
export function Block({ title, action, children, data = {} }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-4', ...data },
        h('div', { className: 'border-line flex min-h-9 flex-wrap items-center gap-2 border-b pb-3' }, h('h3', { className: 'text-text-strong text-base font-semibold' }, title), action ? h('div', { className: 'ml-auto flex flex-wrap items-center gap-1', role: 'toolbar', 'aria-label': title }, action) : null),
        children);
}
/**
 * A figure a person reads first: its label, its value and one quiet note, on the page's ground with no box around it.
 * `tone` colours the value; a click goes to its section (the value underlines under the pointer).
 */
export function Tile({ label, value, note, tone = null, onClick, data = {} }) {
    const body = [h('div', { className: 'text-muted text-sm' }, label), h('div', { className: `text-text-strong text-xl font-semibold tabular-nums ${onClick ? 'group-hover:underline' : ''} ${tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : tone === 'unknown' ? 'text-muted font-normal italic' : ''}` }, value), note ? h('div', { className: 'text-text-soft truncate text-xs', title: note }, note) : null];
    const cls = 'flex min-w-0 flex-col gap-1 text-left'; // i18n-ignore: Tailwind classes
    return onClick ? h('button', { type: 'button', className: `${cls} group`, onClick, 'data-tile': label, ...data }, ...body) : h('div', { className: cls, 'data-tile': label, ...data }, ...body);
}
export const Tiles = ({ children, columns = 4 }) => h('div', { className: `grid grid-cols-2 gap-x-10 gap-y-6 ${columns === 2 ? '' : 'sm:grid-cols-4'}`, 'data-company-tiles': '' }, children);
/** A horizontal bar, `pct` of its row (0–100), in the row's tone. */
export const Bar = ({ pct, tone = 'accent', title }) => h('span', { className: 'bg-panel-2 block h-1.5 w-full overflow-hidden rounded', title, 'aria-hidden': true }, h('span', { className: 'block h-full rounded', style: { width: `${Math.max(0, Math.min(100, pct))}%`, background: BAR[tone] ?? BAR.accent } }));
const BAR = { accent: 'hsl(var(--brand))', ok: 'hsl(var(--ok))', warn: 'hsl(var(--warn))', bad: 'hsl(var(--danger))', quiet: 'hsl(var(--text-3))' };
/** The palette of a stacked bar: the brand at full strength, then lighter. */
const shade = i => `hsl(var(--brand) / ${Math.max(0.18, 1 - i * 0.14)})`;
const unknownWord = () => l10n('workbench.ui.unknown', 'Unknown');
const money = (q, c) => formatAmount(q, c ?? '');
const shares = q => formatQuantity(q, 0);
/** Is this thing the selected one? `kind` is the selection's own word (company.jsx `select`), not a text a person reads. */
const chosen = (selected, kind, id) => selected?.kind === kind && selected?.id === id;
/** A column's heading: small capitals in the quiet colour, so the figures under it are what a person reads. */
const th = (words, cls = '') => h('th', { className: `py-2 pr-4 text-left text-[11px] font-medium uppercase tracking-wide ${cls}` }, words);

// ── the outline: the sections of the company, in the left dock ───────────────────────────────────────────────────────
/**
 * The company's outline, a tab of the left dock: one group row a section, with the rows of its things under it, each
 * with one quiet token (a count, a state). `groups`: [{ id, label, token?, dot?, children: [{ id, label, token? }] }].
 */
export function Outline({ groups, section, onSection, name }) {
    const rowOf = (g, child) => h('button', {
        type: 'button', key: g.id, className: `outline-row${g.id === section ? ' selected' : ''}${child ? ' child' : ' group'}`, 'aria-selected': String(g.id === section), 'data-section': g.id, title: g.title ?? undefined, onClick: () => onSection(g.id),
    }, g.dot ? h('span', { className: 'outline-dot', 'data-state': g.dot }) : null, h('span', { className: 'outline-name' }, g.label), g.token ? h('span', { className: 'outline-token' }, g.token) : null);
    return h('nav', { 'aria-label': l10n('workbench.ui.name-its-outline', '{name} · its outline', { name }), 'data-company-outline': '', className: 'flex flex-col py-1' },
        groups.flatMap(g => [rowOf(g, false), ...(g.children ?? []).map(c => rowOf(c, true))]));
}

// ── the org chart ───────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The org chart as a tree of cards: each role with who holds it and the seats that name it, an open role marked open
 * (its card dashed, a pill with how many), a person's name a button to the card. `chart` is `orgChart()`'s.
 */
export function OrgChart({ chart, nameOf, select, selected, openCard }) {
    const byParent = new Map();
    for (const r of chart.rows) { const p = r.role.reportsTo && chart.rows.some(x => x.role.id === r.role.reportsTo) ? r.role.reportsTo : null; if (!byParent.has(p)) byParent.set(p, []); byParent.get(p).push(r); }
    const card = r => {
        const unknown = /unknown/i.test(r.role.title);
        return h('li', { key: r.role.id, className: 'flex flex-col gap-1', 'data-role': r.role.id, 'data-open': r.open > 0 ? r.open : undefined },
            h('div', { className: `flex flex-wrap items-center gap-2 rounded border px-3 py-1.5 ${r.open > 0 ? 'border-warn/60 border-dashed' : 'border-line'} ${chosen(selected, 'role', r.role.id) ? 'bg-panel-2' : 'bg-panel'}` },
                h('button', { type: 'button', className: `text-left text-sm ${unknown ? 'text-muted italic' : 'text-text-strong'} hover:underline`, onClick: () => select('role', r.role.id) }, r.role.title),
                r.role.department ? h('span', { className: 'text-muted text-xs' }, r.role.department) : null,
                ...r.holders.map(e => h('button', { key: e.path, type: 'button', className: 'text-accent flex items-center gap-1 text-xs hover:underline', onClick: () => select('person', e.personPath) }, h(Icons.User, { className: 'h-3 w-3' }), nameOf(e))),
                ...r.seats.map(s => h(Pill, { key: s.principalRef, title: s.principalRef, tone: 'quiet' }, s.principalRef.startsWith('agent:') ? l10n('workbench.ui.ai-agent', 'AI agent') : s.principalRef)),
                r.open > 0 ? h(Pill, { tone: 'warn' }, l10n('workbench.ui.open-n', '{n, plural, one {# open} other {# open}}', { n: r.open })) : null),
            byParent.get(r.role.id)?.length ? h('ul', { className: 'border-line-soft ml-4 flex flex-col gap-1 border-l pl-4' }, byParent.get(r.role.id).map(card)) : null);
    };
    const roots = byParent.get(null) ?? [];
    return h('div', { className: 'flex flex-col gap-2', 'data-org-chart': '' },
        roots.length ? h('ul', { className: 'flex flex-col gap-1' }, roots.map(card)) : h(Empty, null, l10n('workbench.ui.no-roles-yet', 'No roles yet: edit the team to add them.')),
        chart.unplaced.length ? h(Muted, null, l10n('workbench.ui.in-no-role-list', 'In no role: {list}', { list: chart.unplaced.map(nameOf).join(', ') })) : null,
        openRoles(chart).length ? h(Muted, null, l10n('workbench.ui.open-roles-list', 'Open roles: {list}', { list: openRoles(chart).map(r => `${r.title} (${r.open})`).join(', ') })) : null);
}

// ── the cap table: ownership, the classes, the waterfall ────────────────────────────────────────────────────────────
/** Who owns what: a stacked bar of the fully diluted shares, then each holder with its bar. */
export function Ownership({ cap, select, selected }) {
    const holders = cap.holders ?? [], fd = cap.totals?.fullyDiluted ?? 0n;
    const pool = cap.pool.filter(p => p.available > 0n);
    const poolPct = fd > 0n ? Number((cap.totals.pool * 10000n) / fd) / 100 : 0;
    if (!holders.length) return h(Empty, null, l10n('workbench.ui.nothing-issued-yet', 'Nothing issued yet.'));
    return h('div', { className: 'flex flex-col gap-2', 'data-ownership': '' },
        h('div', { className: 'bg-panel-2 flex h-3 w-full overflow-hidden rounded', role: 'img', 'aria-label': l10n('workbench.ui.fully-diluted-ownership', 'Fully diluted ownership') },
            ...holders.map((x, i) => h('span', { key: x.id, title: `${x.name} ${x.pctFullyDiluted}%`, className: 'block h-full', style: { width: `${x.pctFullyDiluted}%`, background: shade(i) } })),
            poolPct ? h('span', { title: l10n('workbench.ui.unissued-pool-pct', 'Unissued pool {pct}%', { pct: poolPct }), className: 'block h-full', style: { width: `${poolPct}%`, background: 'repeating-linear-gradient(135deg, hsl(var(--text-3) / .5) 0 3px, transparent 3px 6px)' } }) : null),
        h('table', { className: 'w-full text-sm' },
            h('thead', null, h('tr', { className: 'text-muted' }, th(l10n('workbench.ui.holder', 'Holder')), th(l10n('workbench.ui.shares', 'Shares'), 'text-right'), th(l10n('workbench.ui.options', 'Options'), 'text-right'), th(l10n('workbench.ui.vested', 'vested'), 'text-right'), th(l10n('workbench.ui.fully-diluted', 'Fully diluted'), 'text-right'), th('', 'w-1/4'))),
            h('tbody', null, holders.map((x, i) => h('tr', { key: x.id, 'data-holder': x.id, className: `border-line-soft border-t ${chosen(selected, 'holder', x.id) ? 'bg-panel-2' : ''}` },
                h('td', { className: 'py-2.5 pr-4' }, h('button', { type: 'button', className: 'flex items-center gap-2 text-left hover:underline', onClick: () => select('holder', x.id) }, h('span', { className: 'inline-block h-2.5 w-2.5 rounded-sm', style: { background: shade(i) } }), x.name)),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, shares(x.stock)),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, x.options + x.warrants ? shares(x.options + x.warrants) : ''),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, x.options ? shares(x.vested) : ''),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, `${x.pctFullyDiluted}%`),
                h('td', { className: 'py-2.5' }, h(Bar, { pct: x.pctFullyDiluted, title: `${x.pctFullyDiluted}%` })))),
                pool.map(p => h('tr', { key: p.plan, className: 'border-line-soft text-muted border-t' }, h('td', { className: 'py-2.5 pr-4' }, l10n('workbench.ui.unissued-pool-name', 'Unissued pool: {name}', { name: p.name })), h('td'), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, shares(p.available)), h('td'), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, fd > 0n ? `${Number((p.available * 10000n) / fd) / 100}%` : ''), h('td'))))),
        h(Muted, null, l10n('workbench.ui.outstanding-out-fully-diluted-fd', 'Outstanding {out} · fully diluted {fd} (Open Cap Table Format, {dir})', { out: shares(cap.totals.outstanding), fd: shares(fd), dir: cap.dir })));
}
/** The stock classes and the terms the files state for each; a term the file does not state is unknown. */
export function Classes({ cap, select, selected }) {
    const list = cap.stockClasses ?? [];
    if (!list.length) return h(Empty, null, l10n('workbench.ui.no-stock-classes-yet', 'No stock classes yet.'));
    const issued = id => (cap.securities ?? []).filter(s => s.kind === 'stock' && s.stockClass === id).reduce((a, s) => a + s.quantity, 0n);
    const term = v => (v === null || v === undefined || v === '' ? h('span', { className: 'text-muted italic' }, unknownWord()) : String(v));
    return h('table', { className: 'w-full text-sm', 'data-stock-classes': '' },
        h('thead', null, h('tr', { className: 'text-muted' }, th(l10n('workbench.ui.class', 'Class')), th(l10n('workbench.ui.kind', 'Kind')), th(l10n('workbench.ui.authorized', 'Authorized'), 'text-right'), th(l10n('workbench.ui.issued', 'Issued'), 'text-right'), th(l10n('workbench.ui.seniority', 'Seniority'), 'text-right'), th(l10n('workbench.ui.preference', 'Preference'), 'text-right'), th(l10n('workbench.ui.price', 'Price'), 'text-right'))),
        h('tbody', null, list.map(c => h('tr', { key: c.id, 'data-stock-class': c.id, className: `border-line-soft border-t ${chosen(selected, 'class', c.id) ? 'bg-panel-2' : ''}` },
            h('td', { className: 'py-2.5 pr-4' }, h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => select('class', c.id) }, c.name)),
            h('td', { className: 'py-2.5 pr-4' }, c.classType === 'PREFERRED' ? l10n('workbench.ui.preferred', 'Preferred') : c.classType === 'COMMON' ? l10n('workbench.ui.common', 'Common') : c.classType),
            h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, c.authorized === null || c.authorized === undefined ? term(null) : shares(c.authorized)),
            h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, shares(issued(c.id))),
            h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, term(c.seniority)),
            h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, c.classType === 'PREFERRED' ? (c.liquidationPreference ? [`${c.liquidationPreference}×`, c.participationCap ? l10n('workbench.ui.takes-part-to-cap', 'Takes part to {cap}×', { cap: c.participationCap }) : null].filter(Boolean).join(' · ') : term(null)) : '—'), // i18n-ignore: a multiple as the file writes it
            h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, c.pricePerShare?.amount ? money(BigInt(0), '') && `${c.pricePerShare.amount} ${c.pricePerShare.currency ?? ''}` : term(null))))));
}
/** The exit waterfall at a value the person chooses: each holder's proceeds, the classes' terms as applied, and the model's assumptions. */
export function Waterfall({ result, exit, setExit, presets, currency, selected, select }) {
    const w = result;
    const field = h('div', { className: 'flex flex-wrap items-center gap-2 text-xs' },
        h('label', { className: 'text-text-soft flex items-center gap-2' }, l10n('workbench.ui.if-the-company-sold-for', 'if the company sold for'),
            h('input', { className: `${fieldSmall} w-36 text-right text-sm tabular-nums`, value: exit, inputMode: 'decimal', 'aria-label': l10n('workbench.ui.exit-value', 'Exit value'), onChange: e => setExit(e.target.value) }),
            h('span', { className: 'text-muted' }, currency ?? '')),
        ...presets.map(p => h('button', { key: p.label, type: 'button', className: `rounded-pill border px-2 py-0.5 text-[11px] ${p.value === exit ? 'border-accent text-accent' : 'border-line text-text-soft hover:border-line-strong'}`, onClick: () => setExit(p.value), title: [p.value, p.currency].filter(Boolean).join(' ') }, p.label))); // i18n-ignore: an amount and its currency, as the files write them
    if (!w || w.problems.length) return h('div', { className: 'flex flex-col gap-2', 'data-waterfall': 'unknown' }, field,
        h('p', { className: 'text-warn text-xs' }, l10n('workbench.ui.the-waterfall-is-unknown', 'The waterfall is unknown: the files do not state a term the model needs.')),
        h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, (w?.problems ?? []).map((p, i) => h('li', { key: i }, p))));
    const total = w.exit;
    return h('div', { className: 'flex flex-col gap-2', 'data-waterfall': '' }, field,
        h('div', { className: 'bg-panel-2 flex h-3 w-full overflow-hidden rounded', role: 'img', 'aria-label': l10n('workbench.ui.proceeds-by-holder', 'Proceeds by holder') },
            ...w.holders.map((x, i) => h('span', { key: x.id, title: `${x.name} ${x.pct}%`, className: 'block h-full', style: { width: `${x.pct}%`, background: shade(i) } }))),
        h('table', { className: 'w-full text-sm' },
            h('thead', null, h('tr', { className: 'text-muted' }, th(l10n('workbench.ui.holder', 'Holder')), th(l10n('workbench.ui.preference', 'Preference'), 'text-right'), th(l10n('workbench.ui.as-common', 'As common'), 'text-right'), th(l10n('workbench.ui.proceeds', 'Proceeds'), 'text-right'), th(l10n('workbench.ui.of-the-exit', 'of the exit'), 'text-right'))),
            h('tbody', null, w.holders.map((x, i) => h('tr', { key: x.id, 'data-waterfall-holder': x.id, className: `border-line-soft border-t ${chosen(selected, 'holder', x.id) ? 'bg-panel-2' : ''}` },
                h('td', { className: 'py-2.5 pr-4' }, h('button', { type: 'button', className: 'flex items-center gap-2 text-left hover:underline', onClick: () => select('holder', x.id) }, h('span', { className: 'inline-block h-2.5 w-2.5 rounded-sm', style: { background: shade(i) } }), x.name)),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, x.preference ? money(x.preference, w.currency) : ''),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, x.common ? money(x.common, w.currency) : ''),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, money(x.proceeds, w.currency)),
                h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, `${x.pct}%`))),
                w.unpaid > 0n ? h('tr', { className: 'border-line-soft text-muted border-t' }, h('td', { className: 'py-2.5 pr-4', colSpan: 3 }, l10n('workbench.ui.not-paid-out', 'Not paid out')), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, money(w.unpaid, w.currency)), h('td')) : null)),
        w.classes.some(c => c.classType === 'PREFERRED') ? h('table', { className: 'w-full text-sm', 'data-waterfall-classes': '' },
            h('thead', null, h('tr', { className: 'text-muted' }, th(l10n('workbench.ui.class', 'Class')), th(l10n('workbench.ui.preference-claim', 'Preference claim'), 'text-right'), th(l10n('workbench.ui.paid', 'Paid'), 'text-right'), th(l10n('workbench.ui.takes-part', 'Takes part'), 'text-right'), th(l10n('workbench.ui.outcome', 'Outcome')))),
            h('tbody', null, w.classes.filter(c => c.classType === 'PREFERRED').map(c => h('tr', { key: c.id, className: 'border-line-soft border-t' },
                h('td', { className: 'py-2.5 pr-4' }, c.name), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, money(c.preference, w.currency)), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, money(c.preferencePaid, w.currency)), h('td', { className: 'py-2.5 pr-4 text-right tabular-nums' }, c.participation ? money(c.participation, w.currency) : ''),
                h('td', { className: 'py-2.5 pr-4' }, c.converted ? l10n('workbench.ui.converts-to-common', 'Converts to common') : c.capped ? l10n('workbench.ui.capped', 'Capped') : c.participating ? l10n('workbench.ui.takes-its-preference-and-a-share', 'Takes its preference and a share') : l10n('workbench.ui.takes-its-preference', 'Takes its preference')))))) : null,
        h(Muted, null, l10n('workbench.ui.per-common-share-amount', 'Per common share: {amount}', { amount: money(w.perShare, w.currency) })),
        [...w.assumptions, ...w.leftOut].length ? h('ul', { className: 'text-muted list-disc pl-4 text-xs', 'data-waterfall-assumptions': '' }, [...w.assumptions, ...w.leftOut].map((a, i) => h('li', { key: i }, a))) : null,
        h(Muted, null, l10n('workbench.ui.a-model-of-the-stated-terms', 'A model of the terms the files state. Not legal, tax or financial advice.')));
}

// ── the pipeline ────────────────────────────────────────────────────────────────────────────────────────────────────
const STAGE_WORDS = () => ({ lead: l10n('workbench.ui.lead', 'Lead'), qualified: l10n('workbench.ui.qualified', 'Qualified'), proposal: l10n('workbench.ui.proposal', 'Proposal'), negotiation: l10n('workbench.ui.negotiation', 'Negotiation'), won: l10n('workbench.ui.won', 'Won'), lost: l10n('workbench.ui.lost', 'Lost') });
/** A stage as a person reads it: the `<Pipeline>`'s label, else the word of a default stage, else its id. */
export const stageWord = (stage, label = null) => label ?? STAGE_WORDS()[stage] ?? stage;
const totalsText = t => { const parts = Object.entries(t.by).map(([c, q]) => money(q, c)); if (t.unknown) parts.push(l10n('workbench.ui.n-with-no-value', '{n, plural, one {# with no value} other {# with no value}}', { n: t.unknown })); return parts.join(' · '); };
/** The amounts of a total, one line a currency: amounts of two currencies are never added. */
const byCurrency = t => (Object.keys(t.by).length ? h('span', { className: 'flex flex-col' }, Object.entries(t.by).map(([c, q]) => h('span', { key: c }, money(q, c)))) : h('span', { className: 'text-muted' }, '—'));
/** A probability (BigInt at 10⁻⁸) as a percent: 0.25 → "25 %". */
export const percent = q => (q === null || q === undefined ? unknownWord() : l10n('workbench.ui.n-percent', '{n} %', { n: String(Number(q / 100000n) / 10) }));
const share = (n, of) => (of ? l10n('workbench.ui.n-of-m-percent', '{n} of {m} ({pct} %)', { n, m: of, pct: Math.round((n / of) * 100) }) : '—');
const CLOSED = ['won', 'lost'];
/** The pipeline as a board: one column a stage with its chance, one card a deal, the totals raw and weighted on top. */
export function PipelineBoard({ pipe, select, selected }) {
    const stale = pipe.deals.filter(d => d.stale), late = pipe.deals.filter(d => d.late);
    return h('div', { className: 'flex flex-col gap-3', 'data-pipeline': '' },
        h(Tiles, null,
            h(Tile, { label: l10n('workbench.ui.open-deals', 'Open deals'), value: String(pipe.open.count), note: totalsText(pipe.open.totals) || l10n('workbench.ui.no-value-stated', 'No value stated'), data: { 'data-raw-total': '' } }),
            h(Tile, { label: l10n('workbench.ui.weighted-forecast', 'Weighted (forecast)'), value: Object.entries(pipe.open.weighted.by).map(([c, q]) => money(q, c)).join(' · ') || '—', note: pipe.open.weighted.unknown ? l10n('workbench.ui.n-not-weighted', '{n, plural, one {# deal not weighted: no value} other {# deals not weighted: no value}}', { n: pipe.open.weighted.unknown }) : l10n('workbench.ui.probability-times-value', 'Probability × value'), data: { 'data-weighted-total': '' } }),
            h(Tile, { label: l10n('workbench.ui.won', 'Won'), value: String(pipe.won.count), note: totalsText(pipe.won.totals) }),
            h(Tile, { label: l10n('workbench.ui.late-or-stale', 'Late · stale'), value: `${late.length} · ${stale.length}`, tone: late.length || stale.length ? 'warn' : null, note: l10n('workbench.ui.past-their-close-or-quiet-n-days', 'Past their expected close · no change in {n} days', { n: pipe.staleDays }), data: { 'data-stale-count': String(stale.length) } })),
        pipe.deals.length ? h('div', { className: 'grid gap-2', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(6.5rem, 1fr))' }, 'data-pipeline-board': '' }, pipe.stages.map(col => {
            const stage = col.stage;
            return h('div', { key: stage, className: `flex min-w-0 flex-col gap-2 border-t-2 pt-2 ${stage === 'won' ? 'border-ok/60' : stage === 'lost' ? 'border-line-soft' : 'border-line'}`, 'data-stage': stage },
                h('div', { className: 'flex items-baseline justify-between gap-1 px-1' }, h('span', { className: 'text-text-strong text-xs font-medium' }, stageWord(stage, col.label)), h('span', { className: 'text-muted text-[11px] tabular-nums' }, col.deals.length)),
                h('div', { className: 'text-muted px-1 text-[11px] tabular-nums', 'data-stage-probability': String(Number(col.probability / 100000n) / 10), title: col.declared ? l10n('workbench.ui.declared-in-the-pipeline', 'Declared in the company\'s <Pipeline>') : CLOSED.includes(stage) ? undefined : l10n('workbench.ui.the-default-probability', 'The default: the company declares no <Pipeline>') }, percent(col.probability)),
                col.totals.by && Object.keys(col.totals.by).length ? h('div', { className: 'text-muted px-1 text-[11px] tabular-nums' }, totalsText(col.totals)) : null,
                ...col.deals.map(d => h('button', {
                    key: d.id, type: 'button', 'data-deal': d.id, ...(d.stale ? { 'data-stale': '' } : {}), className: `flex flex-col gap-0.5 rounded-xl px-3 py-2 text-left ${chosen(selected, 'deal', d.id) ? 'bg-panel-2 ring-accent ring-1' : 'bg-panel hover:bg-panel-2'}`, onClick: () => select('deal', d.id),
                }, h('span', { className: 'text-text-strong text-xs' }, d.title),
                    h('span', { className: `text-xs ${d.counterparty?.known === false ? 'text-warn' : 'text-text-soft'}`, title: d.counterparty?.known === false ? l10n('workbench.ui.not-in-the-relationships-folder', 'Not in the relationships folder') : undefined }, d.counterparty?.name ?? l10n('workbench.ui.counterparty-unknown', 'Counterparty unknown')),
                    h('span', { className: 'text-muted text-[11px] tabular-nums' }, d.value !== undefined && d.currency ? `${d.value} ${d.currency}` : l10n('workbench.ui.value-unknown', 'Value unknown')),
                    d.open && d.from === 'deal' ? h('span', { className: 'text-accent text-[11px] tabular-nums', 'data-own-probability': '', title: d.probabilityReason }, l10n('workbench.ui.own-probability-n', 'Its own chance: {pct}', { pct: percent(d.probability) })) : null,
                    d.expected && d.open ? h('span', { className: `text-[11px] tabular-nums ${d.late ? 'text-bad' : 'text-muted'}` }, d.late ? l10n('workbench.ui.expected-date-late', 'Expected {date}, late', { date: d.expected }) : l10n('workbench.ui.expected-date', 'Expected {date}', { date: d.expected })) : d.closed ? h('span', { className: 'text-muted text-[11px] tabular-nums' }, l10n('workbench.ui.closed-date', 'Closed {date}', { date: d.closed })) : null,
                    d.stale ? h('span', { className: 'text-warn text-[11px] tabular-nums' }, l10n('workbench.ui.stale-n-days', 'Stale: no change in {n} days', { n: d.quietDays })) : null)));
        })) : h(Empty, null, l10n('workbench.ui.no-deals-yet-add-one', 'No deals yet. Add one: it is written into the company\'s code as a <Deal>.')),
        h(Muted, null, l10n('workbench.ui.weighted-value-is-probability-times-value', 'A deal\'s weighted value is its probability × its value: its stage\'s probability ({source}), or its own when it states one with a reason. Amounts in different currencies are never added. A deal with no value is unknown, never nothing.', { source: pipe.declared ? l10n('workbench.ui.the-companys-pipeline', 'The company\'s <Pipeline>') : l10n('workbench.ui.the-defaults-no-pipeline', 'The defaults: the company declares no <Pipeline>') })));
}
const monthWord = m => (m === null ? l10n('workbench.ui.no-expected-close', 'No expected close') : m);
/** The forecast: the open deals' value and weighted value by the month each is expected to close, by currency. */
export function Forecast({ pipe, on }) {
    const rows = pipe.forecast, thisMonth = on ? on.slice(0, 7) : null, past = r => r.month !== null && thisMonth && r.month < thisMonth;
    return h(Block, { title: l10n('workbench.ui.forecast-by-expected-close-month', 'Forecast by expected close month'), data: { 'data-forecast': '' }, action: h(Pill, { tone: 'warn' }, l10n('workbench.ui.forecast', 'Forecast')) },
        rows.length ? h('table', { className: 'w-full text-sm tabular-nums' },
            h('thead', { className: 'text-muted' }, h('tr', null, th(l10n('workbench.ui.month', 'Month')), th(l10n('workbench.ui.deals', 'Deals'), 'text-right'), th(l10n('workbench.ui.value', 'Value'), 'text-right'), th(l10n('workbench.ui.weighted', 'Weighted'), 'text-right'))),
            h('tbody', null, rows.map(r => h('tr', { key: r.month ?? 'none', className: 'border-line-soft border-t', 'data-forecast-month': r.month ?? '' },
                h('td', { className: `py-2.5 pr-4 ${past(r) ? 'text-bad' : ''}` }, past(r) ? l10n('workbench.ui.month-late', '{month}, late', { month: r.month }) : monthWord(r.month)),
                h('td', { className: 'py-2.5 pr-4 text-right' }, r.count),
                h('td', { className: 'py-2.5 pr-4 text-right' }, byCurrency(r.totals), r.totals.unknown ? h('span', { className: 'text-muted block' }, l10n('workbench.ui.n-with-no-value', '{n, plural, one {# with no value} other {# with no value}}', { n: r.totals.unknown })) : null),
                h('td', { className: 'py-2.5 pr-4 text-right', 'data-forecast-weighted': '' }, byCurrency(r.weighted)))))) : h(Empty, null, l10n('workbench.ui.no-open-deal-nothing-to-forecast', 'No open deal: nothing to forecast.')),
        h(Muted, null, l10n('workbench.ui.a-forecast-is-what-is-expected', 'A forecast: what the open deals are expected to bring, by the month each expects to close. Not what happened, and not financial advice.')));
}
/** The conversion between stages, from the recorded moves, beside each stage's probability. */
export function Conversion({ pipe }) {
    const st = Object.fromEntries(pipe.stages.map(s => [s.stage, s]));
    return h(Block, { title: l10n('workbench.ui.conversion-between-stages', 'Conversion between stages'), data: { 'data-conversion': '' } },
        h('table', { className: 'w-full text-sm tabular-nums' },
            h('thead', { className: 'text-muted' }, h('tr', null, th(l10n('workbench.ui.stage', 'Stage')), th(l10n('workbench.ui.probability', 'Probability'), 'text-right'), th(l10n('workbench.ui.entered', 'Entered'), 'text-right'), th(l10n('workbench.ui.moved-on', 'Moved on'), 'text-right'), th(l10n('workbench.ui.lost-from-here', 'Lost from here'), 'text-right'), th(l10n('workbench.ui.still-there', 'Still there'), 'text-right'), th(l10n('workbench.ui.won-of-closed', 'Won, of those closed'), 'text-right'))),
            h('tbody', null, pipe.conversion.map(c => h('tr', { key: c.stage, className: 'border-line-soft border-t', 'data-conversion-stage': c.stage },
                h('td', { className: 'py-2.5 pr-4' }, stageWord(c.stage, st[c.stage]?.label)),
                h('td', { className: 'py-2.5 pr-4 text-right' }, percent(st[c.stage]?.probability)),
                h('td', { className: 'py-2.5 pr-4 text-right' }, c.entered),
                h('td', { className: 'py-2.5 pr-4 text-right' }, share(c.advanced, c.advanced + c.lost)),
                h('td', { className: 'py-2.5 pr-4 text-right' }, c.lost),
                h('td', { className: 'py-2.5 pr-4 text-right' }, c.still),
                h('td', { className: 'py-2.5 pr-4 text-right' }, share(c.won, c.closed)))))),
        h(Muted, null, pipe.moves ? l10n('workbench.ui.from-n-recorded-stage-changes', '{n, plural, one {From # recorded stage change} other {From # recorded stage changes}}: each move of a deal writes a <DealMove> with its time and who moved it. A deal with no move counts in the stage it is in.', { n: pipe.moves }) : l10n('workbench.ui.no-stage-change-recorded-yet', 'No stage change is recorded yet: each move of a deal writes a <DealMove> with its time and who moved it, so these rates fill in as the deals move. A deal with no move counts in the stage it is in.')));
}
/** The relationships of the folder by role: who the company stays connected to, each with its status. */
export function Relationships({ groups, select, selected }) {
    if (!groups.length) return h(Empty, null, l10n('workbench.ui.no-relationships-folder', 'No relationships folder beside the company: relationships/relationships.csv, one row an observation.'));
    return h('div', { className: 'flex flex-col gap-3', 'data-relationships': '' }, groups.map(g => h('div', { key: g.role, className: 'flex flex-col gap-1', 'data-relationship-role': g.role },
        h('div', { className: 'flex items-baseline gap-2' }, h('span', { className: 'text-text-strong text-xs font-medium' }, g.role), h('span', { className: 'text-muted text-[11px] tabular-nums' }, g.rows.length)),
        h('ul', { className: 'grid grid-cols-1 gap-x-4 sm:grid-cols-2' }, g.rows.map(r => h('li', { key: r.id, className: `border-line-soft flex items-baseline justify-between gap-2 border-t py-0.5 ${chosen(selected, 'relationship', r.id) ? 'bg-panel-2' : ''}` },
            h('button', { type: 'button', className: 'min-w-0 truncate text-left text-xs hover:underline', title: r.what, onClick: () => select('relationship', r.id) }, r.name ?? r.id),
            h('span', { className: `shrink-0 text-[11px] ${r.status === 'active' ? 'text-ok' : r.status === 'do-not-contact' ? 'text-bad' : 'text-muted'}` }, r.status ?? unknownWord())))))));
}

// ── the books: a profit and loss and a balance ──────────────────────────────────────────────────────────────────────
/** The accounts of one type with their balances: [{ account, amounts: { commodity: BigInt } }], signs as a person reads them. */
function accountsOf(journal, types, { from, to }, sign) {
    const out = [];
    for (const [account, per] of balances(journal, { from, to })) {
        const t = accountType(journal, account);
        if (!types.includes(t)) continue;
        const amounts = Object.fromEntries([...per].filter(([, q]) => q !== 0n).map(([c, q]) => [c, sign * q]));
        if (Object.keys(amounts).length) out.push({ account, type: t, amounts });
    }
    return out.sort((a, b) => a.account.localeCompare(b.account));
}
const sumOf = rows => { const o = {}; for (const r of rows) for (const [c, q] of Object.entries(r.amounts)) o[c] = (o[c] ?? 0n) + q; return o; };
const abs = q => (q < 0n ? -q : q);
const amountsText = o => { const e = Object.entries(o).filter(([, q]) => q !== 0n); return e.length ? e.map(([c, q]) => money(q, c)).join(' · ') : '0'; };
/** A statement: its sections' rows with a bar each against the largest, and a total line. */
function Statement({ title, sections, total, data }) {
    const largest = sections.flatMap(s => s.rows).reduce((m, r) => Object.values(r.amounts).reduce((n, q) => (abs(q) > n ? abs(q) : n), m), 0n);
    const pctOf = r => (largest > 0n ? Number((Object.values(r.amounts).reduce((n, q) => n + abs(q), 0n) * 100n) / largest) : 0);
    return h('div', { className: 'flex flex-col gap-1', 'data-statement': data },
        h('h4', { className: 'text-text-strong text-xs font-medium' }, title),
        h('table', { className: 'w-full text-sm' }, h('tbody', null,
            ...sections.flatMap(s => [
                h('tr', { key: `h:${s.title}`, className: 'text-muted' }, h('td', { className: 'pt-2 pb-0.5', colSpan: 3 }, s.title)),
                ...(s.rows.length ? s.rows.map(r => h('tr', { key: r.account, className: 'border-line-soft border-t', 'data-account': r.account },
                    h('td', { className: 'py-2 pr-4 truncate', title: r.account }, r.account.includes(':') ? r.account.slice(r.account.indexOf(':') + 1) : r.account),
                    h('td', { className: 'w-1/3 py-2 pr-4' }, h(Bar, { pct: pctOf(r), tone: s.tone ?? 'accent' })),
                    h('td', { className: 'py-2 text-right tabular-nums' }, amountsText(r.amounts)))) : [h('tr', { key: `e:${s.title}`, className: 'border-line-soft text-muted border-t' }, h('td', { className: 'py-2 italic', colSpan: 3 }, l10n('workbench.ui.no-postings', 'No postings')))]),
                h('tr', { key: `t:${s.title}`, className: 'border-line-soft text-text-soft border-t' }, h('td', { className: 'py-2 pr-4' }, l10n('workbench.ui.total-of-title', 'Total {title}', { title: s.title })), h('td'), h('td', { className: 'py-2 text-right tabular-nums' }, amountsText(sumOf(s.rows))))]),
            h('tr', { className: 'border-line border-t-2 font-medium' }, h('td', { className: 'py-2.5 pr-4' }, total.label), h('td'), h('td', { className: 'py-2.5 text-right tabular-nums' }, amountsText(total.amounts))))));
}
/** The books as two statements: the profit and loss for the fiscal year so far, and the balance as of today. */
export function Ledger({ books, on }) {
    const j = books.journal;
    if (!j.transactions.length) return h('div', { className: 'flex flex-col gap-2', 'data-ledger': 'empty' },
        h(Empty, null, l10n('workbench.ui.the-journal-has-no-transactions-yet', 'The journal has no transactions yet: {count} accounts declared, nothing posted.', { count: j.accounts.size })),
        books.recurring?.length ? null : h(Muted, null, l10n('workbench.ui.add-a-journal-entry-to-start', 'Add a journal entry to start the books, or ask an agent to infer them from the documents.')));
    const year = { from: books.from, to: on };
    const revenue = accountsOf(j, ['R'], year, -1n), expenses = accountsOf(j, ['X'], year, 1n);
    const assets = accountsOf(j, ['A', 'C'], { to: on }, 1n), liabilities = accountsOf(j, ['L'], { to: on }, -1n), equity = accountsOf(j, ['E'], { to: on }, -1n);
    const net = {}; for (const [c, q] of Object.entries(sumOf(revenue))) net[c] = (net[c] ?? 0n) + q; for (const [c, q] of Object.entries(sumOf(expenses))) net[c] = (net[c] ?? 0n) - q;
    const netAssets = {}; for (const [c, q] of Object.entries(sumOf(assets))) netAssets[c] = (netAssets[c] ?? 0n) + q; for (const [c, q] of Object.entries(sumOf(liabilities))) netAssets[c] = (netAssets[c] ?? 0n) - q;
    return h('div', { className: 'grid grid-cols-1 gap-4 lg:grid-cols-2', 'data-ledger': '' },
        h(Statement, { data: 'profit-and-loss', title: l10n('workbench.ui.profit-and-loss-from-date', 'Profit and loss, from {date}', { date: books.from }), sections: [{ title: l10n('workbench.ui.revenue', 'Revenue'), rows: revenue, tone: 'ok' }, { title: l10n('workbench.ui.expenses', 'Expenses'), rows: expenses, tone: 'warn' }], total: { label: l10n('workbench.ui.net-income', 'Net income'), amounts: net } }),
        h(Statement, { data: 'balance', title: l10n('workbench.ui.balance-as-of-date', 'Balance, as of {date}', { date: on }), sections: [{ title: l10n('workbench.ui.assets', 'Assets'), rows: assets }, { title: l10n('workbench.ui.liabilities', 'Liabilities'), rows: liabilities, tone: 'warn' }, { title: l10n('workbench.ui.equity', 'Equity'), rows: equity, tone: 'quiet' }], total: { label: l10n('workbench.ui.net-assets', 'Net assets'), amounts: netAssets } }));
}

// ── the deadlines on a timeline ─────────────────────────────────────────────────────────────────────────────────────
const SOURCE_TONE = { catalog: 'hsl(var(--brand))', papers: 'hsl(var(--text-2))', brands: 'hsl(var(--ok))', equity: 'hsl(var(--warn))', deals: 'hsl(var(--danger))', calendar: 'hsl(var(--text-3))', people: 'hsl(var(--text-2))', compliance: 'hsl(var(--brand))' };
const sourceWord = s => ({ catalog: l10n('workbench.ui.the-jurisdiction-catalog', 'The jurisdiction catalog'), papers: l10n('workbench.ui.documents', 'Documents'), brands: l10n('workbench.ui.brands', 'Brands'), equity: l10n('workbench.ui.equity', 'Equity'), deals: l10n('workbench.ui.deals', 'Deals'), calendar: l10n('workbench.ui.the-calendar', 'The calendar'), compliance: l10n('workbench.ui.compliance', 'Compliance'), people: l10n('workbench.ui.people', 'People') }[s] ?? s);
const daysBetween = (a, b) => { const x = parseDate(a), y = parseDate(b); return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86400000); };
/**
 * The next year's deadlines on one line: a tick a month, a dot a deadline at its day (those on one day stacked), in
 * the colour of where it comes from; a dot that applies unknown is hollow. A click selects it.
 */
export function Timeline({ due, from, to = addDays(from, 365), select, selected }) {
    const W = 1000, left = 8, right = 8, span = Math.max(1, daysBetween(from, to));
    const x = date => left + ((W - left - right) * Math.max(0, Math.min(span, daysBetween(from, date)))) / span;
    const months = [];
    for (let d = parseDate(from), i = 0; i < 13; i++) { const y = d.y + Math.floor((d.m - 1 + i) / 12), m = ((d.m - 1 + i) % 12) + 1; const day = `${y}-${String(m).padStart(2, '0')}-01`; if (day >= from && day <= to) months.push({ day, label: new Date(Date.UTC(y, m - 1, 1)).toLocaleString(undefined, { month: 'short', timeZone: 'UTC' }) }); }
    const lanes = [], placed = [];
    for (const d of [...due].sort((a, b) => a.date.localeCompare(b.date))) {
        const px = x(d.date);
        let lane = 0;
        while ((lanes[lane] ?? -Infinity) > px - 14) lane++;
        lanes[lane] = px;
        placed.push({ d, px, lane });
    }
    const laneCount = Math.max(1, lanes.length), top = 22, H = top + laneCount * 14 + 6;
    const sources = [...new Set(due.map(d => d.source ?? 'catalog'))];
    return h('div', { className: 'flex flex-col gap-1', 'data-timeline': '' },
        h('svg', { viewBox: `0 0 ${W} ${H}`, className: 'w-full', style: { height: `${H}px` }, role: 'img', 'aria-label': l10n('workbench.ui.the-next-years-deadlines', 'The next year\'s deadlines') },
            h('line', { x1: left, x2: W - right, y1: top - 8, y2: top - 8, stroke: 'hsl(var(--text-4))', strokeWidth: 1 }),
            ...months.map(m => h('g', { key: m.day }, h('line', { x1: x(m.day), x2: x(m.day), y1: top - 11, y2: top - 5, stroke: 'hsl(var(--text-3))', strokeWidth: 1 }), h('text', { x: x(m.day) + 3, y: top - 12, fontSize: 9, fill: 'hsl(var(--text-3))' }, m.label))),
            h('line', { x1: x(from), x2: x(from), y1: top - 14, y2: H, stroke: 'hsl(var(--brand))', strokeWidth: 1, strokeDasharray: '2 2' }),
            ...placed.map(({ d, px, lane }) => h('circle', {
                key: `${d.key}:${d.date}`, cx: px, cy: top + lane * 14 + 4, r: chosen(selected, 'deadline', `${d.key}:${d.date}`) ? 6 : 4.5,
                fill: d.applies === 'unknown' ? 'transparent' : SOURCE_TONE[d.source ?? 'catalog'] ?? SOURCE_TONE.catalog, stroke: SOURCE_TONE[d.source ?? 'catalog'] ?? SOURCE_TONE.catalog, strokeWidth: 1.5,
                className: 'cursor-pointer', 'data-deadline': d.key, tabIndex: 0, onClick: () => select('deadline', `${d.key}:${d.date}`), onKeyDown: e => { if (e.key === 'Enter') select('deadline', `${d.key}:${d.date}`); },
            }, h('title', null, [d.date, d.name, d.applies === 'unknown' ? l10n('workbench.ui.applies-unknown', 'Applies: unknown') : null].filter(Boolean).join(' · '))))), // i18n-ignore: a date and a name joined
        h('div', { className: 'text-muted flex flex-wrap gap-3 text-[11px]' }, sources.map(s => h('span', { key: s, className: 'flex items-center gap-1' }, h('span', { className: 'inline-block h-2 w-2 rounded-full', style: { background: SOURCE_TONE[s] ?? SOURCE_TONE.catalog } }), sourceWord(s))),
            due.some(d => d.applies === 'unknown') ? h('span', { className: 'flex items-center gap-1' }, h('span', { className: 'inline-block h-2 w-2 rounded-full border', style: { borderColor: 'hsl(var(--text-2))' } }), l10n('workbench.ui.applies-unknown', 'Applies: unknown')) : null));
}
/** The deadline's amount, or its note, as the deadlines table shows it. */
/**
 * The journal the seller's paid orders post to (the account's `books.sales` setting) and whether the books include it. The
 * offer "post my sales here" writes one `include` line into the books and only after a person confirms it, who is named in
 * the comment that line carries. `sales`: null when no journal is set, else { ref, include, included, outside }.
 */
export function SalesBooks({ sales, by, confirming, busy, writable = true, onAsk, onConfirm, onCancel }) {
    if (!sales) return h(Muted, null, l10n('workbench.ui.no-sales-journal-set', 'No sales journal is set. The books.sales setting of your account names the journal your paid orders post to.'));
    const offer = !sales.included && !sales.outside;
    return h('div', { className: 'flex flex-col gap-1', 'data-sales-journal': sales.included ? 'included' : sales.outside ? 'outside' : 'apart' },
        h('div', { className: 'flex items-center justify-between gap-2 text-xs' },
            h('span', { className: 'min-w-0 truncate', title: sales.ref }, sales.ref),
            h('span', { className: 'flex items-center gap-1' },
                h(Pill, { tone: sales.included ? 'ok' : 'warn' }, sales.included ? l10n('workbench.ui.the-books-include-it', 'In the books') : l10n('workbench.ui.the-books-do-not-include-it', 'Not in the books')),
                offer && !confirming ? h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': l10n('workbench.ui.post-my-sales-here', 'Post my sales here'), title: l10n('workbench.ui.post-my-sales-here', 'Post my sales here'), disabled: !writable || busy, onClick: onAsk, 'data-post-sales-here': '' }, h(Icons.Link, { className: 'h-4 w-4' })) : null)),
        offer && confirming ? h('div', { className: 'border-line flex flex-col gap-3 border-t pt-3', role: 'group', 'data-confirm-post-sales': '', 'aria-label': l10n('workbench.ui.post-my-sales-here', 'Post my sales here') },
            h('p', { className: 'text-xs' }, l10n('workbench.ui.post-sales-confirm', 'Add the line "include {path}" to the books, recorded as made by {by}? The platform then adds each paid order, refund and dispute to that journal.', { path: sales.include, by: by ?? '—' })),
            h('div', { className: 'flex gap-2' },
                h('button', { type: 'button', className: btn, disabled: busy || !by, onClick: onConfirm, 'data-confirm': '' }, l10n('workbench.ui.post-my-sales-here', 'Post my sales here')),
                h('button', { type: 'button', className: btn, onClick: onCancel, 'data-cancel': '' }, l10n('workbench.ui.cancel', 'Cancel')))) : null,
        sales.outside ? h(Muted, null, l10n('workbench.ui.sales-journal-outside-books', 'The journal is not in the books\' folder, and a journal includes only files under its own folder. Set books.sales to a journal there.')) : null,
        sales.included ? h(Muted, null, l10n('workbench.ui.sales-journal-included', 'Your sales count in the cash, burn and runway above.')) : null);
}
export const deadlineAmount =x => (x.applies === 'unknown' ? null : amountText(x.amount));
export { Fragment };
