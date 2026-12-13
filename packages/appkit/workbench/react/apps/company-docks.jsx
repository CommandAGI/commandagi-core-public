/**
 * THE COMPANY APP'S DOCKS (docs/regions.md § the company's tabs): what the company pane contributes to the shell's
 * docks while it has focus. The left dock gets the company's **Company** tab, its outline (company-views.jsx `Outline`:
 * the sections and their things, with counts); the right dock gets **Details**, the selected thing's facts and the
 * actions on it, or the section's own summary and actions when nothing is selected. Both go through the pane's bridge
 * (react/host.jsx `setPanels`), the one door every React editor's rails take, as portals into elements the shell keeps.
 *
 * A fact the files do not give is "unknown" here, never blank. An action is an icon with its name as tooltip
 * (docs/regions.md § property rows); an action that changes the company writes into its code through the app's save.
 */
import { createElement as h, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useWorkbenchBridge } from '../host.jsx';
import { formatAmount, formatQuantity, amountText } from '../../../../domain/world/company.js';
import { moveDealOperation } from '../../../../domain/world/company-deals-operations.js';
import { personEquity } from '../../../../domain/world/company-people.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { Pill, stageWord, percent } from './company-views.jsx';
import { fieldSmall } from '../fields.js';

/**
 * Contribute `panels` ([{ id, region, label, icon, order?, content }]) to the pane's docks and render each content
 * into its element. Returns the portals (render them in the tree so they keep the app's context). Outside a pane
 * (a test's static render) it renders nothing and contributes nothing.
 */
export function useDockPanels(panels) {
    const bridge = useWorkbenchBridge(), owner = useId();
    const els = useRef(new Map());
    const elFor = id => { let n = els.current.get(id); if (!n) { n = document.createElement('div'); n.className = 'cagi-app cagi-panel'; els.current.set(id, n); } return n; };
    const shape = panels.map(p => `${p.id}|${p.region}|${p.label}|${p.icon ?? ''}|${p.order ?? ''}`).join('\n');
    useEffect(() => {
        if (!bridge) return;
        bridge.setPanels(panels.map(p => ({ id: p.id, region: p.region, label: p.label, icon: p.icon, order: p.order ?? 200, element: elFor(p.id) })), owner);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bridge, shape]);
    useEffect(() => () => bridge?.setPanels([], owner), [bridge, owner]);
    if (!bridge || typeof document === 'undefined') return null;
    return panels.map(p => createPortal(p.content, elFor(p.id), p.id));
}

// ── the details of the selected thing ───────────────────────────────────────────────────────────────────────────────
const unknown = () => h('span', { className: 'text-muted italic' }, l10n('workbench.ui.unknown', 'Unknown'));
const shares = q => formatQuantity(q, 0);
/** One property row: its name and its value (a text, a node, or unknown when the files give none). */
const Prop = ({ name, value, data }) => h(Fragment2, null, h('dt', { className: 'text-muted' }, name), h('dd', { className: 'min-w-0 break-words text-right', 'data-prop': data ?? name }, value === null || value === undefined || value === '' ? unknown() : value));
const Fragment2 = ({ children }) => children;
/** The rows of properties, on the dock's columns (`.rdock dl.props`). */
const Props = ({ children, data }) => h('dl', { className: 'props text-xs', 'data-details': data }, children);
/** A link that opens a file of the company. */
const Open = ({ files, path, children }) => h('button', { type: 'button', className: 'text-accent max-w-full truncate text-left hover:underline', title: path, onClick: () => files.open(path) }, children ?? path.split('/').pop());
/** The head of the details: what is selected, in one line, and its actions as icons. */
function Head({ title, kind, actions }) {
    return h('header', { className: 'flex items-start justify-between gap-2 py-1' },
        h('div', { className: 'flex min-w-0 flex-col' }, h('h2', { className: 'text-text-strong truncate text-sm font-medium', title }, title), kind ? h('span', { className: 'text-muted text-[11px]' }, kind) : null),
        actions?.length ? h('div', { className: 'flex shrink-0 items-center gap-0.5', role: 'toolbar', 'aria-label': l10n('workbench.ui.actions-on-the-selection', 'Actions on the selection') }, actions) : null);
}
/** An action on the selected thing: a glyph, its name the tooltip. */
export const Action = ({ glyph, label, onClick, disabled }) => h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick }, h(glyph, { className: 'h-4 w-4' }));

/**
 * The right dock's body for `selected` ({ kind, id }) in the company's `view`: the thing's facts and actions. With
 * nothing selected, `summary` (the section's own words and actions) is shown.
 */
export function Details({ selected, view, company, files, save, summary, select, ops, setError, section }) {
    const body = selected ? detailsOf(selected, { view, company, files, save, select, ops, setError }) : null;
    return h('div', { className: 'flex flex-col gap-2 px-[var(--rdock-inset)] py-2 text-xs', 'data-company-details': selected ? `${selected.kind}:${selected.id}` : section },
        body ?? summary ?? h('p', { className: 'text-muted' }, l10n('workbench.ui.select-a-row-of-the-company', 'Select a row of the company to see its details here.')),
        selected ? h('div', null, h('button', { type: 'button', className: 'text-muted text-[11px] hover:underline', onClick: () => select(null) }, l10n('workbench.ui.back-to-the-section', 'Back to the section'))) : null);
}

function detailsOf(sel, ctx) {
    const { view, company, files, save, select, ops, setError } = ctx;
    const words = { person: l10n('workbench.ui.person', 'Person'), role: l10n('workbench.ui.role', 'Role'), holder: l10n('workbench.ui.stakeholder', 'Stakeholder'), class: l10n('workbench.ui.stock-class', 'Stock class'), deal: l10n('workbench.ui.deal', 'Deal'), deadline: l10n('workbench.ui.deadline', 'Deadline'), paper: l10n('workbench.ui.document', 'Document'), task: l10n('workbench.ui.task', 'Task'), relationship: l10n('workbench.ui.relationship', 'Relationship'), brand: l10n('workbench.ui.brand', 'Brand') };
    const peopleDir = company.standard?.people ? company.standard.people.replace(/\/?$/, '/') : '';
    const gone = what => h('div', { className: 'flex flex-col gap-2' }, h(Head, { title: what, kind: words[sel.kind] }), h('p', { className: 'text-muted' }, l10n('workbench.ui.it-is-no-longer-in-the-files', 'It is no longer in the files.')));
    if (sel.kind === 'person') {
        const p = view.people?.people.find(x => x.path === sel.id);
        if (!p) return gone(sel.id);
        const eq = personEquity(view.cap, { stakeholder: p.engagements.find(e => e.stakeholder)?.stakeholder ?? null, name: p.name });
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: p.name || p.path, kind: words.person, actions: [h(Action, { key: 'card', glyph: Icons.User, label: l10n('workbench.ui.open-the-contact-card', 'Open the contact card'), onClick: () => files.open(`${peopleDir}${p.path}`) })] }),
            h(Props, { data: 'person' },
                h(Prop, { name: l10n('workbench.ui.email', 'Email'), value: p.email || null }),
                h(Prop, { name: l10n('workbench.ui.card', 'Card'), value: h(Open, { files, path: `${peopleDir}${p.path}` }) }),
                h(Prop, { name: l10n('workbench.ui.engagements', 'Engagements'), value: p.engagements.length ? p.engagements.map(e => `${e.role || e.kind} · ${e.kind}${e.start ? ` · ${e.start}` : ''}${e.end ? ` – ${e.end}` : ''}`).join('; ') : l10n('workbench.ui.none-recorded', 'None recorded') }),
                h(Prop, { name: l10n('workbench.ui.equity', 'Equity'), value: eq ? l10n('workbench.ui.equity-line', 'Cap table: {stock} shares, {options} options ({vested} vested), {pct}% fully diluted', { stock: shares(eq.holder.stock), options: shares(eq.holder.options), vested: shares(eq.holder.vested), pct: eq.holder.pctFullyDiluted }) : l10n('workbench.ui.not-a-stakeholder', 'Not a stakeholder of the cap table') })),
            h('p', { className: 'text-muted' }, l10n('workbench.ui.the-person-is-a-contact-the-company-links', 'The person is a contact (a vCard the Contacts app keeps); the company links to it and copies nothing.')));
    }
    if (sel.kind === 'role') {
        const r = view.chart?.rows.find(x => x.role.id === sel.id);
        if (!r) return gone(sel.id);
        const band = (company.team?.bands ?? []).find(b => b.id === r.role.band);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: r.role.title, kind: words.role }),
            h(Props, { data: 'role' },
                h(Prop, { name: l10n('workbench.ui.id', 'ID'), value: r.role.id }),
                h(Prop, { name: l10n('workbench.ui.department', 'Department'), value: r.role.department ?? null }),
                h(Prop, { name: l10n('workbench.ui.reports-to', 'Reports to'), value: r.role.reportsTo ? (view.chart.rows.find(x => x.role.id === r.role.reportsTo)?.role.title ?? r.role.reportsTo) : l10n('workbench.ui.nobody-the-top', 'Nobody: the top') }),
                h(Prop, { name: l10n('workbench.ui.headcount', 'Headcount'), value: String(r.role.headcount ?? 1) }),
                h(Prop, { name: l10n('workbench.ui.held-by', 'Held by'), value: r.holders.length ? r.holders.map(e => h('button', { key: e.path, type: 'button', className: 'text-accent hover:underline', onClick: () => select('person', e.personPath) }, view.nameOf(e))) : h(Pill, { tone: r.open ? 'warn' : 'quiet' }, r.open ? l10n('workbench.ui.open-n', '{n, plural, one {# open} other {# open}}', { n: r.open }) : l10n('workbench.ui.nobody', 'Nobody')) }),
                h(Prop, { name: l10n('workbench.ui.seats', 'Seats'), value: r.seats.length ? r.seats.map(s => s.principalRef).join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.band', 'Band'), value: band ? `${band.min} – ${band.max} ${band.currency} / ${band.per}` : r.role.band ?? null }),
                h(Prop, { name: l10n('workbench.ui.kind', 'Kind'), value: r.role.kind ?? null })));
    }
    if (sel.kind === 'holder') {
        const x = view.cap?.holders.find(y => y.id === sel.id);
        if (!x) return gone(sel.id);
        const secs = (view.cap.securities ?? []).filter(s => s.stakeholder === x.id), w = view.waterfall?.holders?.find(y => y.id === x.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: x.name, kind: words.holder }),
            h(Props, { data: 'holder' },
                h(Prop, { name: l10n('workbench.ui.shares', 'Shares'), value: shares(x.stock) }),
                h(Prop, { name: l10n('workbench.ui.options', 'Options'), value: x.options ? `${shares(x.options)} (${shares(x.vested)} ${l10n('workbench.ui.vested', 'vested')})` : '0' }),
                h(Prop, { name: l10n('workbench.ui.warrants', 'Warrants'), value: shares(x.warrants) }),
                h(Prop, { name: l10n('workbench.ui.outstanding', 'Outstanding'), value: `${x.pctOutstanding}%` }),
                h(Prop, { name: l10n('workbench.ui.fully-diluted', 'Fully diluted'), value: `${x.pctFullyDiluted}%` }),
                h(Prop, { name: l10n('workbench.ui.at-the-exit-shown', 'At the exit shown'), value: w ? `${formatAmount(w.proceeds, view.waterfall.currency ?? '')} (${w.pct}%)` : null })),
            secs.length ? h('ul', { className: 'text-muted flex flex-col gap-0.5' }, secs.map(s => h('li', { key: s.securityId, className: 'flex justify-between gap-2' }, h('span', { className: 'truncate' }, l10n('workbench.ui.value-kind-value2', '{value} · {kind}{value2}', { value: s.issuance?.custom_id ?? s.tx, kind: s.kind, value2: s.stockClass ? l10n('workbench.ui.value-4', ' · {value}', { value: view.cap.stockClasses.find(c => c.id === s.stockClass)?.name ?? s.stockClass }) : '' })), h('span', { className: 'tabular-nums' }, shares(s.quantity))))) : null);
    }
    if (sel.kind === 'class') {
        const c = view.cap?.stockClasses.find(y => y.id === sel.id);
        if (!c) return gone(sel.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: c.name, kind: words.class }),
            h(Props, { data: 'class' },
                h(Prop, { name: l10n('workbench.ui.kind', 'Kind'), value: c.classType }),
                h(Prop, { name: l10n('workbench.ui.authorized', 'Authorized'), value: c.authorized === null ? null : shares(c.authorized) }),
                h(Prop, { name: l10n('workbench.ui.seniority', 'Seniority'), value: c.seniority === null ? null : String(c.seniority) }),
                h(Prop, { name: l10n('workbench.ui.liquidation-preference', 'Liquidation preference'), value: c.classType === 'PREFERRED' ? (c.liquidationPreference ? `${c.liquidationPreference}×` : null) : l10n('workbench.ui.none-common', 'None: common') }),
                h(Prop, { name: l10n('workbench.ui.participation-cap', 'Participation cap'), value: c.classType === 'PREFERRED' ? (c.participationCap ? `${c.participationCap}×` : l10n('workbench.ui.none-stated-non-participating', 'None stated: non-participating')) : '—' }),
                h(Prop, { name: l10n('workbench.ui.price-per-share', 'Price per share'), value: c.pricePerShare?.amount ? `${c.pricePerShare.amount} ${c.pricePerShare.currency ?? ''}` : null }),
                h(Prop, { name: l10n('workbench.ui.votes-per-share', 'Votes per share'), value: c.votesPerShare ?? null })));
    }
    if (sel.kind === 'deal') {
        const d = view.pipeline?.deals.find(y => y.id === sel.id);
        if (!d) return gone(sel.id);
        // The one move of the pipeline: the operation writes the stage and its <DealMove> (from, to, when, by whom).
        const move = async stage => {
            try { await moveDealOperation.run({ deal: d.id, stage }, ops.ctx); ops.refresh(); }
            catch (e) { setError(e.message); }
        };
        const weighted = d.weighted === null ? null : formatAmount(d.weighted, d.currency ?? '');
        const card = d.counterparty?.card ? (d.counterparty.card.includes('/') ? d.counterparty.card : `${(view.relationshipsDir ?? '')}${d.counterparty.card}`) : null;
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: d.title, kind: words.deal, actions: [card ? h(Action, { key: 'card', glyph: Icons.User, label: l10n('workbench.ui.open-the-counterpartys-card', 'Open the counterparty\'s card'), onClick: () => files.open(card) }) : null] }),
            h(Props, { data: 'deal' },
                h(Prop, { name: l10n('workbench.ui.with', 'With'), value: d.counterparty ? h('span', { className: d.counterparty.known ? '' : 'text-warn', title: d.counterparty.known ? undefined : l10n('workbench.ui.not-in-the-relationships-folder', 'Not in the relationships folder') }, d.counterparty.name) : null }),
                h(Prop, { name: l10n('workbench.ui.stage', 'Stage'), value: h('select', { className: `${fieldSmall} h-6`, value: d.stage, 'aria-label': l10n('workbench.ui.stage', 'Stage'), disabled: !files.writable, onChange: e => void move(e.target.value) }, (view.pipeline?.stages ?? []).map(s => h('option', { key: s.stage, value: s.stage }, stageWord(s.stage, s.label)))) }),
                h(Prop, { name: l10n('workbench.ui.value', 'Value'), value: d.value !== undefined && d.currency ? `${d.value} ${d.currency}` : null }),
                h(Prop, { name: l10n('workbench.ui.probability', 'Probability'), value: d.probability === null ? null : d.from === 'deal' ? l10n('workbench.ui.pct-its-own-reason', '{pct}, its own: {reason}', { pct: percent(d.probability), reason: d.probabilityReason }) : d.from === 'closed' ? percent(d.probability) : l10n('workbench.ui.pct-its-stages', '{pct}, its stage\'s', { pct: percent(d.probability) }) }),
                h(Prop, { name: l10n('workbench.ui.weighted-value', 'Weighted value'), value: weighted }),
                h(Prop, { name: l10n('workbench.ui.last-change', 'Last change'), value: d.lastChange ? (d.stale ? l10n('workbench.ui.date-stale', '{date} (stale)', { date: d.lastChange }) : d.lastChange) : null }),
                h(Prop, { name: l10n('workbench.ui.expected-close', 'Expected close'), value: d.expected ?? (d.closed ? '—' : null) }),
                h(Prop, { name: l10n('workbench.ui.closed', 'Closed'), value: d.closed ?? (d.open ? '—' : null) }),
                h(Prop, { name: l10n('workbench.ui.owner', 'Owner'), value: d.owner ? ((company.team?.roles ?? []).find(r => r.id === d.owner)?.title ?? d.owner) : null }),
                h(Prop, { name: l10n('workbench.ui.since', 'Since'), value: d.since ?? null }),
                h(Prop, { name: l10n('workbench.ui.source', 'Source'), value: d.source ?? null }),
                h(Prop, { name: l10n('workbench.ui.a-note', 'Note'), value: d.note ?? null })),
            (d.moves ?? []).length ? h('ol', { className: 'flex flex-col gap-0.5 text-xs', 'data-deal-moves': '' }, d.moves.map((m, i) => h('li', { key: i, className: 'border-line-soft border-t py-0.5' },
                l10n('workbench.ui.move-from-to-at-by', '{from} → {to}, {at}{by}', { from: m.from ? stageWord(m.from) : '…', to: stageWord(m.to), at: m.at, by: m.by ? ` · ${m.by}` : '' })))) : null,
            h('p', { className: 'text-muted' }, l10n('workbench.ui.a-stage-change-is-recorded-in-the-code', 'A stage change is written into the company\'s code: this deal\'s stage, and a <DealMove> with its time and who moved it.')));
    }
    if (sel.kind === 'deadline') {
        const x = view.deadlines.due.find(y => `${y.key}:${y.date}` === sel.id);
        if (!x) return gone(sel.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: x.name, kind: words.deadline, actions: [x.ref ? h(Action, { key: 'open', glyph: Icons.Doc, label: l10n('workbench.ui.open-the-file-it-comes-from', 'Open the file it comes from'), onClick: () => files.open(x.ref) }) : null, x.url ? h(Action, { key: 'url', glyph: Icons.Globe, label: l10n('workbench.ui.open-the-authoritys-page', 'Open the authority\'s page'), onClick: () => window.open(x.url, '_blank', 'noreferrer') }) : null] }),
            h(Props, { data: 'deadline' },
                h(Prop, { name: l10n('workbench.ui.date', 'Date'), value: `${x.date}${x.movedFrom ? ` (${l10n('workbench.ui.moved-from-date', 'moved from {date}', { date: x.movedFrom })})` : ''}` }),
                h(Prop, { name: l10n('workbench.ui.from', 'From'), value: x.source ?? 'catalog' }),
                h(Prop, { name: l10n('workbench.ui.authority', 'Authority'), value: x.authority ?? null }),
                h(Prop, { name: l10n('workbench.ui.jurisdiction', 'Jurisdiction'), value: x.jurisdictionName ?? x.jurisdiction ?? null }),
                h(Prop, { name: l10n('workbench.ui.amount', 'Amount'), value: amountText(x.amount) || null }),
                h(Prop, { name: l10n('workbench.ui.applies', 'Applies'), value: x.applies === 'unknown' ? h('span', { className: 'text-warn' }, `${l10n('workbench.ui.unknown', 'Unknown')}: ${x.why ?? ''}`) : x.applies ?? 'yes' }),
                h(Prop, { name: l10n('workbench.ui.a-note', 'Note'), value: x.note ?? null })),
            x.sources?.length ? h('ul', { className: 'text-muted flex flex-col gap-0.5' }, x.sources.map((s, i) => h('li', { key: i }, h('a', { href: s.url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, s.title), ` (${s.checked})`))) : null,
            h('p', { className: 'text-muted' }, l10n('workbench.ui.what-falls-due-not-whether-it-was-done', 'What falls due, not whether it was done. Not legal advice.')));
    }
    if (sel.kind === 'paper') {
        const x = (view.papers ?? []).find(y => y.file === sel.id);
        if (!x) return gone(sel.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: x.title || x.file.split('/').pop(), kind: words.paper, actions: [h(Action, { key: 'open', glyph: Icons.Doc, label: l10n('workbench.ui.open-the-document', 'Open the document'), onClick: () => files.open(x.file) })] }),
            h(Props, { data: 'paper' },
                h(Prop, { name: l10n('workbench.ui.kind', 'Kind'), value: x.kind }),
                h(Prop, { name: l10n('workbench.ui.status', 'Status'), value: x.state ?? x.status ?? null }),
                h(Prop, { name: l10n('workbench.ui.parties', 'Parties'), value: x.parties?.length ? x.parties.join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.effective', 'Effective'), value: x.effective ?? null }),
                h(Prop, { name: l10n('workbench.ui.ends', 'Ends'), value: x.ends ?? null }),
                h(Prop, { name: l10n('workbench.ui.signatures', 'Signatures'), value: x.signatures?.length ? x.signatures.map(g => [g.party, g.signer, g.date].filter(Boolean).join(' · ')).join('; ') : l10n('workbench.ui.none-recorded', 'None recorded') }),
                h(Prop, { name: l10n('workbench.ui.file', 'File'), value: h(Open, { files, path: x.file }) })));
    }
    if (sel.kind === 'task') {
        const t = (view.work?.all ?? view.work?.next ?? []).find(y => y.path === sel.id);
        if (!t) return gone(sel.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: t.doc.title ?? t.path, kind: words.task, actions: [h(Action, { key: 'open', glyph: Icons.Doc, label: l10n('workbench.ui.open-the-task', 'Open the task'), onClick: () => files.open(t.path) })] }),
            h(Props, { data: 'task' },
                h(Prop, { name: l10n('workbench.ui.status', 'Status'), value: t.doc.status ?? null }),
                h(Prop, { name: l10n('workbench.ui.due', 'Due'), value: t.doc.dueAt ? new Date(t.doc.dueAt).toISOString().slice(0, 10) : null }),
                h(Prop, { name: l10n('workbench.ui.file', 'File'), value: h(Open, { files, path: t.path }) })));
    }
    if (sel.kind === 'relationship') {
        const r = (view.relationships ?? []).find(y => y.id === sel.id);
        if (!r) return gone(sel.id);
        const card = r.card ? `${view.relationshipsDir ?? ''}${r.card}` : null;
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: r.name ?? r.id, kind: words.relationship, actions: [card ? h(Action, { key: 'card', glyph: Icons.User, label: l10n('workbench.ui.open-the-contact-card', 'Open the contact card'), onClick: () => files.open(card) }) : null, r.publicPage ? h(Action, { key: 'page', glyph: Icons.Globe, label: l10n('workbench.ui.open-its-public-page', 'Open its public page'), onClick: () => window.open(r.publicPage, '_blank', 'noreferrer') }) : null] }),
            h(Props, { data: 'relationship' },
                h(Prop, { name: l10n('workbench.ui.roles', 'Roles'), value: r.roles?.length ? r.roles.join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.status', 'Status'), value: r.status ?? null }),
                h(Prop, { name: l10n('workbench.ui.kind', 'Kind'), value: r.kind ?? null }),
                h(Prop, { name: l10n('workbench.ui.country', 'Country'), value: r.country || null }),
                h(Prop, { name: l10n('workbench.ui.cadence', 'Cadence'), value: r.cadenceDays ? l10n('workbench.ui.every-n-days', 'Every {n} days', { n: r.cadenceDays }) : null }),
                h(Prop, { name: l10n('workbench.ui.what-it-is-to-us', 'What it is to us'), value: r.what || null })),
            r.provenance?.length ? h('p', { className: 'text-muted' }, l10n('workbench.ui.source-way-read-by-at', '{source} · {way} · {readBy} · {at}', { source: r.provenance.at(-1).source, way: r.provenance.at(-1).way, readBy: r.provenance.at(-1).readBy, at: r.provenance.at(-1).observedAt })) : null);
    }
    if (sel.kind === 'brand') {
        const b = (view.brands?.brands ?? []).find(y => y.path === sel.id);
        if (!b) return gone(sel.id);
        return h('div', { className: 'flex flex-col gap-2' },
            h(Head, { title: b.doc.name, kind: words.brand, actions: [h(Action, { key: 'code', glyph: Icons.Code, label: l10n('workbench.ui.open-its-code', 'Open its code'), onClick: () => files.open(b.path) })] }),
            h(Props, { data: 'brand' },
                h(Prop, { name: l10n('workbench.ui.tagline', 'Tagline'), value: b.doc.tagline ?? null }),
                h(Prop, { name: l10n('workbench.ui.domains', 'Domains'), value: b.doc.domains.length ? b.doc.domains.map(d => d.name).join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.sites', 'Sites'), value: b.doc.sites.length ? b.doc.sites.map(s => s.folder).join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.social-handles', 'Social handles'), value: b.doc.handles.length ? b.doc.handles.map(x => `${x.platform} @${x.handle}`).join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.marks', 'Marks'), value: b.doc.marks.length ? b.doc.marks.map(m => m.title).join(', ') : null }),
                h(Prop, { name: l10n('workbench.ui.file', 'File'), value: h(Open, { files, path: b.path }) })));
    }
    return null;
}
