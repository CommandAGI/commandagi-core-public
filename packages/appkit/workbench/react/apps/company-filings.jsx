/**
 * The company app's filings part (`view.part: "filings"`; docs/company-substrate.md § formation and filings): the
 * formation plan in order (forming, the tax id, an election, a publication, qualifying where the company operates,
 * dissolving), each step with its state from the company file; the name check; a registered agent per place; and what
 * the recurring filings cost, from the published rule and the company's cap table and books.
 *
 * Each step's tool drafts its filing (a declared operation, domain/world/company-filing-operations.js) and records it in
 * the code as `<Filing status="draft"/>`; "record submitted" and "record accepted" are a person's record of what they
 * did at the authority. Nothing here submits, files or pays. Everything shown is computed from the files on view.
 */
import { createElement as h, useMemo, useState } from 'react';
import { fiscalYearEndOf, validDate, amountText } from '../../../../domain/world/company.js';
import { jurisdictionChain } from '../../../../domain/world/jurisdictions.js';
import { formationPlan, withFiling } from '../../../../domain/world/company-formation.js';
import { factsFromFiles, priced, reportedYear, money, CALCULATORS } from '../../../../domain/world/company-filing-taxes.js';
import { draftFilingOperation, draftAnnualFilingOperation } from '../../../../domain/world/company-filing-operations.js';
import { COMPANY_MESSAGES } from '../../../../domain/world/company-operations.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { field as input } from '../fields.js';

const tone = { todo: 'text-warn', unknown: 'text-warn', rejected: 'text-bad', draft: 'text-text-soft', submitted: 'text-text-soft', accepted: 'text-good', done: 'text-good' };
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
function Block({ title, children }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-1' }, h('h3', { className: 'text-muted text-xs font-medium' }, title), children);
}
/** A bar's tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
function Tool({ glyph, label, disabled, onClick, data }) {
    return h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 shrink-0 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick, ...(data ? { 'data-filing-tool': data } : {}) }, h(glyph, { className: 'h-4 w-4' }));
}
const stateWord = () => ({
    todo: l10n('workbench.ui.to-do', 'To do'), draft: l10n('workbench.ui.draft', 'Draft'), submitted: l10n('workbench.ui.submitted', 'Submitted'),
    accepted: l10n('workbench.ui.accepted', 'Accepted'), rejected: l10n('workbench.ui.rejected', 'Rejected'), done: l10n('workbench.ui.done', 'Done'), unknown: l10n('workbench.ui.unknown', 'Unknown'),
});
const stageWord = () => ({ forming: l10n('workbench.ui.forming', 'Forming'), formed: l10n('workbench.ui.formed', 'Formed'), dissolving: l10n('workbench.ui.dissolving', 'Dissolving'), dissolved: l10n('workbench.ui.dissolved', 'Dissolved'), unknown: l10n('workbench.ui.unknown', 'Unknown') });

/** Open a declared filing operation in this pane's op panel; its result's record goes into the code. */
function openOp(e, op, ctx, initial, after, setError) {
    const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
    void shell.openOperation(shell.paneOf(anchor), op, ctx, { messages: COMPANY_MESSAGES, initial, anchor, onDone: result => void after(result).catch(err => setError(err.message)) }).catch(err => setError(err.message));
}

export function Filings({ view, files, company, save, ops, setError }) {
    const [agent, setAgent] = useState(null);
    const [dissolving, setDissolving] = useState(null);
    const catalog = view.catalog ?? {}, e = company.entity;
    const plan = useMemo(() => formationPlan(company, catalog), [company, catalog]);
    const words = stateWord();
    // What the operations get: the company operations' context (its saveCompany writes the draft's <Paper> into the code) and the catalog.
    const ctx = useMemo(() => ({ ...ops.ctx, catalog }), [ops.ctx, catalog]);
    const record = async () => ops.refresh();
    const mark = (filing, status) => save(withFiling(company, { ...filing, status, ...(status === 'submitted' ? { submitted: ops.ctx.today() } : { accepted: ops.ctx.today() }) })).catch(err => setError(err.message));
    // What the recurring filings of the next year cost: their rule over the cap table and the books at the year they report.
    const chain = (() => { try { return jurisdictionChain(e?.jurisdiction, c => catalog[c]); } catch { return []; } })();
    const fye = e?.fiscalYearEnd || fiscalYearEndOf(chain.map(j => j.fiscalYearDefault).find(Boolean)) || '12-31';
    const base = chain.map(j => j.currency).find(Boolean) ?? 'USD';
    const recurring = (view.deadlines?.due ?? []).filter(d => CALCULATORS[d.key] || typeof d.amount?.fixed === 'number')
        .filter((d, i, all) => all.findIndex(x => x.key === d.key) === i)
        .map(d => priced(d, factsFromFiles({ cap: view.cap?.totals ? view.cap : null, journal: view.books?.journal ?? null, base, period: reportedYear(d.date, fye), places: [e?.jurisdiction, ...(e?.operatesIn ?? [])].filter(Boolean) })));
    if (!e) return h(Muted, null, l10n('workbench.ui.no-entity-recorded-record-where-the', 'No entity recorded: record where the company is formed (or will be) and its form, in the overview\'s edit.'));
    const step = s => h('li', { key: s.key, className: 'border-line-soft flex items-start gap-2 border-t py-1', 'data-filing-step': s.key },
        h('span', { className: `${tone[s.state] ?? ''} w-20 shrink-0 text-xs`, title: s.why ?? '' }, words[s.state] ?? s.state),
        h('div', { className: 'min-w-0 flex-1 text-xs' },
            s.url ? h('a', { href: s.url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, s.name) : h('span', null, s.name),
            h('div', { className: 'text-muted' }, [s.jurisdictionName ?? s.jurisdiction, s.authority, s.fee ? amountText(s.fee) : null, s.due ? l10n('workbench.ui.due-date', 'Due {date}', { date: s.due }) : s.dueUnknown ?? null, s.optional ? l10n('workbench.ui.optional', 'Optional') : null, s.applies === 'unknown' ? s.why : null].filter(Boolean).join(' · '))),
        s.rule ? h(Tool, { glyph: Icons.Doc, label: l10n('workbench.ui.draft-this-filing', 'Draft this filing'), data: 'draft', disabled: !files.writable, onClick: ev => openOp(ev, draftFilingOperation, ctx, { filing: s.rule, jurisdiction: s.jurisdiction }, record, setError) }) : null,
        s.filing?.file ? h(Tool, { glyph: Icons.FileText, label: l10n('workbench.ui.open-the-draft', 'Open the draft'), onClick: () => files.open(s.filing.file) }) : null,
        s.filing && s.filing.status === 'draft' ? h(Tool, { glyph: Icons.Send, label: l10n('workbench.ui.record-that-a-person-submitted-it-today', 'Record that a person submitted it today'), data: 'submitted', disabled: !files.writable, onClick: () => mark(s.filing, 'submitted') }) : null,
        s.filing && s.filing.status === 'submitted' ? h(Tool, { glyph: Icons.CheckCircle, label: l10n('workbench.ui.record-that-the-authority-accepted-it-today', 'Record that the authority accepted it today'), data: 'accepted', disabled: !files.writable, onClick: () => mark(s.filing, 'accepted') }) : null);
    const name = plan.name;
    return h('section', { 'aria-label': l10n('workbench.ui.filings', 'Filings'), className: 'flex flex-col gap-3', 'data-company-filings': plan.stage },
        h('header', { className: 'flex items-center gap-2' },
            h('span', { className: 'text-text-strong text-sm font-medium' }, stageWord()[plan.stage] ?? plan.stage),
            h('span', { className: 'text-muted min-w-0 flex-1 truncate text-xs' }, [e.name ?? company.name, e.form, e.jurisdiction].filter(Boolean).join(' · ')),
            !validDate(e.dissolved) ? h(Tool, { glyph: Icons.Archive, label: l10n('workbench.ui.record-a-dissolution', 'Record a dissolution'), disabled: !files.writable, onClick: () => setDissolving(ops.ctx.today()) }) : null),
        dissolving !== null ? h('div', { className: 'flex flex-wrap items-end gap-2' },
            h('label', { className: 'text-text-soft flex flex-col gap-1 text-xs' }, l10n('workbench.ui.the-day-the-dissolution-was-authorized', 'The day the dissolution was authorized'), h('input', { type: 'date', className: input, value: dissolving, onChange: ev => setDissolving(ev.target.value) })),
            h(Tool, { glyph: Icons.Check, label: l10n('workbench.ui.record-it', 'Record it'), disabled: !validDate(dissolving), onClick: () => save({ ...company, entity: { ...e, dissolved: dissolving } }).then(() => setDissolving(null), err => setError(err.message)) }),
            h(Tool, { glyph: Icons.X, label: l10n('workbench.ui.cancel', 'Cancel'), onClick: () => setDissolving(null) })) : null,
        name ? h(Block, { title: l10n('workbench.ui.the-name', 'The name') },
            h('p', { className: `text-xs ${name.state === 'missing' ? 'text-warn' : 'text-text-soft'}` },
                name.state === 'ok' ? l10n('workbench.ui.it-holds-a-word-the-place-asks-for', 'It holds a word the place asks for.')
                    : name.state === 'missing' ? l10n('workbench.ui.it-holds-none-of-the-words-the-place', 'It holds none of the words the place asks for: {words}.', { words: name.words.join(', ') })
                        : l10n('workbench.ui.unknown-why', 'Unknown: {why}', { why: name.why })),
            name.search ? h('a', { href: name.search.url, target: '_blank', rel: 'noreferrer', className: 'text-accent text-xs hover:underline' }, l10n('workbench.ui.whether-it-is-free-is-the-registry-s', 'Whether it is free is the registry\'s to say: {title}', { title: name.search.title })) : null) : null,
        h(Block, { title: l10n('workbench.ui.the-plan', 'The plan') },
            plan.steps.length ? h('ul', null, plan.steps.map(step)) : h(Muted, null, l10n('workbench.ui.the-catalog-lists-no-filing-for-this', 'The catalog lists no filing for this place yet.')),
            plan.problems.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, plan.problems.map((p, i) => h('li', { key: i }, p))) : null),
        plan.agents.length ? h(Block, { title: l10n('workbench.ui.registered-agents', 'Registered agents') },
            h('ul', null, plan.agents.map(a => h('li', { key: a.jurisdiction, className: 'border-line-soft flex items-center gap-2 border-t py-1 text-xs' },
                h('span', { className: `${tone[a.state]} w-20 shrink-0` }, words[a.state]),
                h('span', { className: 'min-w-0 flex-1' }, a.agent ? l10n('workbench.ui.name-value', '{name}{value}', { name: a.agent.name, value: a.agent.address ? l10n('workbench.ui.address-2', ' · {address}', { address: a.agent.address }) : '' }) : a.jurisdictionName),
                !a.agent ? h(Tool, { glyph: Icons.Plus, label: l10n('workbench.ui.record-the-registered-agent', 'Record the registered agent'), disabled: !files.writable, onClick: () => setAgent({ jurisdiction: a.jurisdiction, name: '', address: '' }) }) : null))),
            agent ? h('div', { className: 'flex flex-wrap items-end gap-2' },
                h('input', { className: input, 'aria-label': l10n('workbench.ui.name', 'Name'), placeholder: l10n('workbench.ui.name', 'Name'), value: agent.name, onChange: ev => setAgent({ ...agent, name: ev.target.value }) }),
                h('input', { className: `${input} min-w-0 flex-1`, 'aria-label': l10n('workbench.ui.street-address', 'Street address'), placeholder: l10n('workbench.ui.street-address', 'Street address'), value: agent.address, onChange: ev => setAgent({ ...agent, address: ev.target.value }) }),
                h(Tool, { glyph: Icons.Check, label: l10n('workbench.ui.record-it', 'Record it'), disabled: !agent.name.trim(), onClick: () => save({ ...company, registeredAgents: [...(company.registeredAgents ?? []), { jurisdiction: agent.jurisdiction, name: agent.name.trim(), ...(agent.address.trim() ? { address: agent.address.trim() } : {}) }] }).then(() => setAgent(null), err => setError(err.message)) }),
                h(Tool, { glyph: Icons.X, label: l10n('workbench.ui.cancel', 'Cancel'), onClick: () => setAgent(null) })) : null) : null,
        recurring.length ? h(Block, { title: l10n('workbench.ui.what-the-recurring-filings-cost', 'What the recurring filings cost') },
            h('ul', null, recurring.map(d => h('li', { key: d.key, className: 'border-line-soft flex items-start gap-2 border-t py-1 text-xs', 'data-filing-cost': d.key },
                h('span', { className: 'w-20 shrink-0 tabular-nums' }, d.date),
                h('div', { className: 'min-w-0 flex-1' }, h('a', { href: d.url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, d.name),
                    h('div', { className: 'text-muted' }, d.computed?.amount !== null && d.computed?.amount !== undefined ? money(d.computed.amount, d.computed.currency)
                        : d.computed?.atMost ? l10n('workbench.ui.unknown-at-most-amount', 'Unknown, at most {amount}', { amount: money(d.computed.atMost, d.computed.currency) })
                            : l10n('workbench.ui.unknown-it-needs-what', 'Unknown: it needs {what}', { what: (d.computed?.lacks ?? []).join(', ') }))),
                h(Tool, { glyph: Icons.Doc, label: l10n('workbench.ui.draft-this-filing', 'Draft this filing'), data: 'draft-annual', disabled: !files.writable, onClick: ev => openOp(ev, draftAnnualFilingOperation, ctx, { obligation: d.id, jurisdiction: d.jurisdiction, due: d.date }, record, setError) }))))) : null,
        h(Muted, null, l10n('workbench.ui.drafts-only-a-person-submits-signs-and', 'Drafts only: a person signs, submits and pays at the authority, then records it here. From the files and the jurisdiction catalog. Not legal advice.')));
}
