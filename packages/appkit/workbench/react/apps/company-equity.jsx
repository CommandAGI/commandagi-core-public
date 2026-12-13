/**
 * The company's equity pane (`view.part: "equity"`; docs/formats.md § companies, "equity instruments"): its SAFEs,
 * notes and warrants with their terms, every vesting schedule with what vested and what vests next, the 409A
 * valuations and each option's price against them, and each `<Round>` of the company's code as a pro-forma cap table.
 * Everything is computed from the files on view (domain/world/company-equity.js); nothing derived is written back.
 *
 * Its tools record what happened in the Open Cap Table Format folder (declared operations: a SAFE, a note, a 409A
 * valuation, an exercise, a vesting event) or write a round into the company's code (`save`, as every edit of the
 * company). Nothing here signs, files, pays or sends; the figures are a model of the stated terms, not legal or tax
 * advice. The small parts (sections, buttons, the operation panel's door) are company.jsx's, passed as `ui`.
 */
import { createElement as h } from 'react';
import { formatAmount, formatQuantity } from '../../../../domain/world/company.js';
import { convertibleTerms, conversionAmount, grantPricing, roundOf, proFormaRound, decimalText, APPRAISAL_MONTHS } from '../../../../domain/world/company-equity.js';
import {
    COMPANY_MESSAGES, issueSafeOperation, issueNoteOperation, addValuationOperation, exerciseOperation, exerciseWarrantOperation, recordVestingEventOperation, addRoundOperation,
} from '../../../../domain/world/company-operations.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';

const shares = q => formatQuantity(q, 0);
const money = (q, c) => formatAmount(q, c ?? '');
const fracMoney = (f, c) => (f ? `${decimalText(f, 2)}${c ? ` ${c}` : ''}` : '—');
const pct = f => (f ? `${decimalText({ n: f.n * 100n, d: f.d }, 2).replace(/\.?0+$/, '')}%` : '—');

/** A declared operation behind an icon: the shell's panel opens it in this pane (as company.jsx `OpButton`). */
function OpGlyph({ ui, op, ops, glyph, pick, initial }) {
    const label = l10n(op.label, COMPANY_MESSAGES.operations[op.id].label);
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_MESSAGES, pick, initial, anchor, onDone: () => ops.refresh() }).catch(err => ops.setError(err.message));
    };
    return h('span', { 'data-operation-open': op.id }, h(ui.GlyphButton, { glyph, label, disabled: !ops.files.writable, onClick: open }));
}

/** The SAFEs, notes and other convertibles, with their structured terms and what a note has accrued today. */
function Instruments({ ui, cap, on }) {
    const rows = (cap.convertibles ?? []).map(c => ({ c, t: convertibleTerms(c.issuance) }));
    const warrants = (cap.securities ?? []).filter(s => s.kind === 'warrant');
    const kind = t => ({ safe: l10n('workbench.ui.safe', 'SAFE'), note: l10n('workbench.ui.convertible-note', 'Convertible note'), custom: l10n('workbench.ui.custom-terms', 'Custom terms') }[t.mechanism.kind] ?? t.mechanism.type ?? '—');
    const timing = t => (t.mechanism.timing === 'POST_MONEY' ? l10n('workbench.ui.post-money', 'Post-money') : t.mechanism.timing === 'PRE_MONEY' ? l10n('workbench.ui.pre-money', 'Pre-money') : '');
    return h(ui.Block, { title: l10n('workbench.ui.instruments', 'Instruments') },
        rows.length ? h('table', { className: 'w-full text-sm', 'data-equity-instruments': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.holder', 'Holder'), l10n('workbench.ui.kind', 'Kind'), l10n('workbench.ui.invested', 'Invested'), l10n('workbench.ui.cap', 'Cap'), l10n('workbench.ui.discount', 'Discount'), l10n('workbench.ui.accrued-today', 'Accrued today')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, rows.map(({ c, t }) => {
                const accrued = t.mechanism.kind === 'note' ? conversionAmount(t, on) : null;
                return h('tr', { key: c.securityId, className: 'border-line-soft border-t align-top' },
                    h('td', { className: 'py-2.5 pr-4' }, c.stakeholder),
                    h('td', { className: 'py-2.5 pr-4' }, kind(t), t.mechanism.mfn ? h('div', { className: 'text-muted' }, l10n('workbench.ui.mfn', 'MFN')) : null, t.mechanism.kind === 'custom' ? h('div', { className: 'text-muted' }, t.mechanism.description) : null),
                    h('td', { className: 'py-2.5 pr-4 tabular-nums' }, fracMoney(t.amount, t.currency)),
                    h('td', { className: 'py-2.5 pr-4 tabular-nums' }, t.mechanism.cap ? fracMoney(t.mechanism.cap, t.mechanism.capCurrency) : '—', timing(t) ? h('div', { className: 'text-muted' }, timing(t)) : null),
                    h('td', { className: 'py-2.5 pr-4 tabular-nums' }, pct(t.mechanism.discount)),
                    h('td', { className: 'py-2.5 tabular-nums' }, accrued ? (accrued.problems.length ? h('span', { className: 'text-warn', title: accrued.problems.join('; ') }, l10n('workbench.ui.not-computed', 'Not computed')) : fracMoney(accrued.interest, t.currency)) : ''));
            }))) : h(ui.Muted, null, l10n('workbench.ui.no-safes-or-notes', 'No SAFEs or notes.')),
        warrants.length ? h('ul', { className: 'text-xs' }, warrants.map(w => h('li', { key: w.securityId, className: 'border-line-soft flex justify-between gap-2 border-t py-1' },
            h('span', null, l10n('workbench.ui.warrant-of-name', 'Warrant of {name} ({id})', { name: w.name, id: w.issuance?.custom_id ?? w.tx })),
            h('span', { className: 'tabular-nums' }, l10n('workbench.ui.shares-at-price', '{shares} at {price}', { shares: shares(w.quantity), price: w.issuance?.exercise_price ? `${w.issuance.exercise_price.amount} ${w.issuance.exercise_price.currency}` : '—' }), w.issuance?.warrant_expiration_date ? ` · ${l10n('workbench.ui.expires-date', 'Expires {date}', { date: w.issuance.warrant_expiration_date })}` : '')))) : null);
}

/** Each security on vesting terms: vested of granted, the next tranche, and what it waits on. */
function Vesting({ ui, cap }) {
    const rows = cap.vesting ?? [];
    if (!rows.length) return h(ui.Block, { title: l10n('workbench.ui.vesting', 'Vesting') }, h(ui.Muted, null, l10n('workbench.ui.nothing-vests-on-terms', 'Nothing vests on terms.')));
    return h(ui.Block, { title: l10n('workbench.ui.vesting', 'Vesting') },
        h('table', { className: 'w-full text-sm', 'data-equity-vesting': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.holder', 'Holder'), l10n('workbench.ui.terms', 'Terms'), l10n('workbench.ui.vested', 'vested'), l10n('workbench.ui.next', 'Next')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, rows.map(v => h('tr', { key: v.securityId, className: 'border-line-soft border-t align-top' },
                h('td', { className: 'py-2.5 pr-4' }, v.stakeholder),
                h('td', { className: 'py-2.5 pr-4' }, v.terms ?? l10n('workbench.ui.its-own-dates', 'Its own dates'), v.start ? h('div', { className: 'text-muted' }, l10n('workbench.ui.from-date', 'From {date}', { date: v.start })) : null),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, v.vested === null ? h('span', { className: 'text-warn' }, l10n('workbench.ui.not-computed', 'Not computed')) : l10n('workbench.ui.vested-of-quantity', '{vested} of {quantity}', { vested: shares(v.vested), quantity: shares(v.quantity) })),
                h('td', { className: 'py-2.5 tabular-nums' },
                    v.next ? l10n('workbench.ui.shares-on-date', '{shares} on {date}', { shares: shares(v.next.quantity), date: v.next.date }) : v.lastTranche ? l10n('workbench.ui.fully-vested-on-date', 'All vested {date}', { date: v.lastTranche }) : v.ended ? l10n('workbench.ui.ended-date', 'Ended {date}', { date: v.ended }) : '',
                    v.pending.length ? h('div', { className: 'text-muted' }, l10n('workbench.ui.waits-on-list', 'Waits on {list}', { list: v.pending.map(p => p.condition).join(', ') })) : null))))));
}

/** The 409A valuations, and each option's exercise price against the valuation of its class on its grant day. */
function Valuations({ ui, cap, on }) {
    const classes = new Map((cap.stockClasses ?? []).map(c => [c.id, c.name]));
    const grants = (cap.securities ?? []).filter(s => s.kind === 'equity-compensation').map(s => s.issuance);
    const rows = grantPricing(grants, cap.valuations ?? []), names = new Map((cap.stakeholders ?? []).map(s => [s.id, s.name]));
    const state = {
        'at-or-above': [l10n('workbench.ui.at-or-above-the-409a', 'At or above the 409A'), 'text-text-soft'],
        below: [l10n('workbench.ui.below-the-409a-value', 'Below the 409A value'), 'text-bad'],
        'no-valuation': [l10n('workbench.ui.no-409a-on-its-grant-day', 'No 409A on its grant day'), 'text-warn'],
        'appraisal-older': [l10n('workbench.ui.the-409a-was-older-than-months', 'The 409A was more than {months} months old', { months: APPRAISAL_MONTHS }), 'text-warn'],
        'no-price': [l10n('workbench.ui.no-exercise-price', 'No exercise price'), 'text-warn'],
    };
    const latest = [...(cap.valuations ?? [])].reverse().filter((v, i, all) => all.findIndex(x => x.stockClass === v.stockClass) === i);
    return h(ui.Block, { title: l10n('workbench.ui.409a-valuations', '409A valuations') },
        latest.length ? h('ul', { className: 'text-xs', 'data-equity-valuations': '' }, latest.map(v => h('li', { key: v.id, className: 'border-line-soft flex justify-between gap-2 border-t py-1' },
            h('span', null, `${classes.get(v.stockClass) ?? v.stockClass} · ${v.provider ?? ''}`),
            h('span', { className: 'tabular-nums' }, l10n('workbench.ui.price-from-date', '{price} from {date}', { price: fracMoney(v.price, v.currency), date: v.effective }))))) : h(ui.Muted, null, l10n('workbench.ui.no-409a-valuation-recorded', 'No 409A valuation recorded.')),
        rows.length ? h('ul', { className: 'text-xs' }, rows.map(r => h('li', { key: r.securityId, className: 'flex justify-between gap-2 py-0.5' },
            h('span', null, `${names.get(r.stakeholder) ?? r.stakeholder} · ${r.date} · ${fracMoney(r.price, r.currency)}`),
            h('span', { className: state[r.state][1] }, state[r.state][0])))) : null,
        h(ui.Muted, null, l10n('workbench.ui.409a-read-what-the-files-show', 'What the files show, by the date of each grant ({on}): the price against the latest valuation in effect. Not tax advice.', { on })));
}

/** One `<Round>` of the code, pro forma against the cap table as it reads today. */
function RoundView({ ui, cap, round, on, onRemove, writable }) {
    const model = roundOf(round), r = model.problems.length ? { problems: model.problems } : proFormaRound(cap, model, { on });
    const head = h('div', { className: 'flex items-center justify-between gap-2' },
        h('h4', { className: 'text-text-strong text-sm font-medium' }, round.name),
        h(ui.GlyphButton, { glyph: Icons.Trash, label: l10n('workbench.ui.remove-the-round-from-the-code', 'Remove the round from the code'), disabled: !writable, onClick: onRemove }));
    if (r.problems?.length && !r.table) return h('div', { className: 'flex flex-col gap-1', 'data-equity-round': round.name }, head, h(ui.Problems, { list: r.problems }));
    const cur = r.currency ?? '';
    return h('div', { className: 'flex flex-col gap-1', 'data-equity-round': round.name }, head,
        h('dl', { className: 'grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4' },
            ...[[l10n('workbench.ui.price-per-share', 'Price per share'), money(r.price, cur)], [l10n('workbench.ui.pre-money', 'Pre-money'), money(r.preMoney, cur)], [l10n('workbench.ui.new-money', 'New money'), money(r.newMoney, cur)], [l10n('workbench.ui.post-money', 'Post-money'), money(r.postMoney, cur)], [l10n('workbench.ui.pool-after', 'Pool after'), `${shares(r.totals.pool)} (${r.totals.poolPct}%)`], [l10n('workbench.ui.pool-increase', 'Pool increase'), shares(r.poolIncrease)], [l10n('workbench.ui.fully-diluted-after', 'Fully diluted after'), shares(r.totals.after)], [l10n('workbench.ui.closes', 'Closes'), r.date ?? '—']]
                .map(([k, v]) => h('div', { key: k }, h('dt', { className: 'text-muted' }, k), h('dd', { className: 'tabular-nums' }, v)))),
        r.conversions.length ? h('table', { className: 'w-full text-sm' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.converts', 'Converts'), l10n('workbench.ui.amount', 'Amount'), l10n('workbench.ui.at', 'At'), l10n('workbench.ui.shares', 'Shares')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, r.conversions.map(c => h('tr', { key: c.securityId, className: 'border-line-soft border-t' },
                h('td', { className: 'py-2.5 pr-4' }, `${c.holder} · ${c.kind === 'note' ? l10n('workbench.ui.convertible-note', 'Convertible note') : l10n('workbench.ui.safe', 'SAFE')}`),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, money(c.amount, cur)),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, c.price === null ? '—' : money(c.price, cur), h('span', { className: 'text-muted' }, ` (${{ cap: l10n('workbench.ui.the-cap', 'The cap'), discount: l10n('workbench.ui.the-discount', 'The discount'), round: l10n('workbench.ui.the-round-price', 'The round price'), fixed: l10n('workbench.ui.fixed-shares', 'Fixed shares'), percent: l10n('workbench.ui.a-percent-of-the-company', 'A percent of the company') }[c.basis]})`)),
                h('td', { className: 'py-2.5 tabular-nums' }, shares(c.shares)))))) : null,
        h('table', { className: 'w-full text-sm' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.holder', 'Holder'), l10n('workbench.ui.before', 'Before'), l10n('workbench.ui.after', 'After'), '%'].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, r.table.map(t => h('tr', { key: t.holder, className: 'border-line-soft border-t' },
                h('td', { className: 'py-2.5 pr-4' }, t.holder), h('td', { className: 'py-2.5 pr-4 tabular-nums' }, shares(t.before)), h('td', { className: 'py-2.5 pr-4 tabular-nums' }, shares(t.after)), h('td', { className: 'py-2.5 tabular-nums' }, `${t.pct}%`))))),
        r.notConverted.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, r.notConverted.map((x, i) => h('li', { key: i }, l10n('workbench.ui.holder-not-converted-why', '{holder}: not converted, {why}', { holder: x.holder, why: x.why })))) : null,
        h(ui.Muted, null, r.readings.join('; ')),
        h(ui.Problems, { list: r.problems }));
}

export default function Equity({ ui, view, files, company, save, setError, ops }) {
    const c = view.cap;
    if (!c || c.missing) return h(ui.Section, { title: l10n('workbench.ui.equity', 'Equity') }, h(ui.Muted, null, c?.missing ? l10n('workbench.ui.no-ocf-manifest-in-dir-yet', 'No OCF manifest in {dir} yet.', { dir: c.missing }) : l10n('workbench.ui.the-company-names-no-cap-table', 'The company names no cap table folder.')));
    const named = list => (list ?? []).map(x => ({ value: x.id, label: x.name }));
    const live = kind => (c.securities ?? []).filter(s => s.kind === kind).map(s => ({ value: s.securityId, label: `${s.name} · ${s.issuance?.custom_id ?? s.tx} · ${shares(s.quantity)}` }));
    const events = (c.vestingTerms ?? []).length ? [...new Set((c.vesting ?? []).flatMap(v => v.pending.filter(p => p.kind === 'event').map(p => p.condition)))].map(x => ({ value: x, label: x })) : [];
    const pick = { stakeholder: { options: () => named(c.stakeholders) }, stockClass: { options: () => named(c.stockClasses) }, grant: { options: () => [...live('equity-compensation'), ...live('stock').filter(s => (c.vesting ?? []).some(v => v.securityId === s.value))] }, warrant: { options: () => live('warrant') }, condition: { options: () => events } };
    const only = (field, list) => (list?.length === 1 ? { [field]: list[0].id } : {});
    const rounds = company.rounds ?? [];
    const remove = i => save({ ...company, rounds: rounds.filter((_, j) => j !== i) }).catch(e => setError(e.message));
    const tools = [
        c.stakeholders?.length ? h(OpGlyph, { key: 'safe', ui, op: issueSafeOperation, ops, glyph: Icons.Doc, pick, initial: only('stakeholder', c.stakeholders) }) : null,
        c.stakeholders?.length ? h(OpGlyph, { key: 'note', ui, op: issueNoteOperation, ops, glyph: Icons.FileText, pick, initial: only('stakeholder', c.stakeholders) }) : null,
        c.stockClasses?.length ? h(OpGlyph, { key: 'valuation', ui, op: addValuationOperation, ops, glyph: Icons.Scale, pick, initial: only('stockClass', c.stockClasses) }) : null,
        live('equity-compensation').length ? h(OpGlyph, { key: 'exercise', ui, op: exerciseOperation, ops, glyph: Icons.Check, pick }) : null,
        live('warrant').length ? h(OpGlyph, { key: 'warrant', ui, op: exerciseWarrantOperation, ops, glyph: Icons.Key, pick }) : null,
        events.length ? h(OpGlyph, { key: 'event', ui, op: recordVestingEventOperation, ops, glyph: Icons.Bookmark, pick }) : null,
        h(OpGlyph, { key: 'round', ui, op: addRoundOperation, ops, glyph: Icons.Chart, pick: { stakeholder: pick.stakeholder } }),
    ];
    return h(ui.Section, { title: l10n('workbench.ui.equity', 'Equity'), action: h('div', { className: 'flex flex-wrap gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.equity-tools', 'Equity tools') }, tools) },
        h(Instruments, { ui, cap: c, on: view.on }),
        h(Vesting, { ui, cap: c }),
        h(Valuations, { ui, cap: c, on: view.on }),
        h(ui.Block, { title: l10n('workbench.ui.rounds-pro-forma', 'Rounds, pro forma') },
            rounds.length ? rounds.map((r, i) => h(RoundView, { key: `${r.name}:${i}`, ui, cap: c, round: r, on: view.on, writable: files.writable, onRemove: () => remove(i) }))
                : h(ui.Muted, null, l10n('workbench.ui.no-round-is-modeled', 'No round is modeled. A <Round> in the company\'s code is one.'))),
        h(ui.Problems, { list: c.problems }),
        h(ui.Muted, null, l10n('workbench.ui.equity-is-a-model-not-advice', 'A model of the terms the files state, computed on view. It is not legal or tax advice, and nothing here signs, files or pays.')));
}
