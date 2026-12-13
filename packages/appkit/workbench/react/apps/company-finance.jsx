/**
 * THE FINANCE PART OF A COMPANY — the `finance` pane of the company app (`view.part: "finance"`, docs/formats.md §
 * companies, "finance"; docs/company-substrate.md § finance operations). Everything here is computed from the files on
 * view (domain/world/company-finance.js): cash, burn and runway from the books, the budget against the actuals, each
 * bank account and payroll as the books see it, the dated investor updates and the data rooms.
 *
 *   commands   add a budget line… · draft an investor update… (op panel, the same operations an agent's `company_*`
 *              tools run) · ask an agent to write the update · new data room (written into the company's code)
 *
 * Nothing is sent, filed or paid from here: an investor update is a draft page, and a data room's link is made by a
 * person's or an agent's own act through the Drive's share links (docs/shares.md). Not financial or legal advice.
 */
import { createElement as h, useEffect, useState } from 'react';
import { MarkLoading } from '../mark-loading.jsx';
import { navigateTo } from 'next/navigation';
import { formatAmount, readJournal, resolveRef, validDate, ymd } from '../../../../domain/world/company.js';
import {
    runway, runwayText, monthlyCash, budgetReport, bankAccountStates, payrollStates, investorUpdates, dataRoomStates, accessLogs, accessSummary
} from '../../../../domain/world/company-finance.js';
import { COMPANY_MESSAGES } from '../../../../domain/world/company-operations.js';
import { runCodeDocument } from '../../../../domain/document/code/documents.ts';
import { addBudgetOperation, draftInvestorUpdateOperation, postSalesHereOperation, salesBooks } from '../../../../domain/world/company-finance-operations.js';
import { SalesBooks } from './company-views.jsx';
import { l10n } from '../../i18n.js';
import { createShareLink } from '../../shares.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { field as input, pillButton as btn } from '../fields.js';

// The company file's own folder is '' (a path from it), never '/'.
const folderOf = ref => (ref ? ref.replace(/\/?$/, '/') : '');
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
function Block({ title, children, actions }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-1' },
        h('div', { className: 'flex items-center justify-between gap-2' }, h('h3', { className: 'text-muted text-xs font-medium' }, title),
            actions ? h('div', { className: 'flex gap-1', role: 'toolbar', 'aria-label': title }, actions) : null),
        children);
}
/** A bar's tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
function Tool({ glyph, label, disabled, onClick, op }) {
    return h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick, ...(op ? { 'data-operation-open': op } : {}) }, h(glyph, { className: 'h-4 w-4' }));
}
/** A tool that opens a declared operation in this pane's op panel (the shell's own, as company.jsx's OpButton). */
function OpTool({ op, ops, glyph, pick, initial, onDone }) {
    const label = `${l10n(op.label, COMPANY_MESSAGES.operations[op.id].label)}…`;
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_MESSAGES, pick, initial, anchor, onDone: result => { ops.refresh(); onDone?.(result); } }).catch(err => ops.setError(err.message));
    };
    return h(Tool, { glyph, label, op: op.id, disabled: !ops.files.writable, onClick: open });
}
const amount = (q, c) => (q === null || q === undefined ? l10n('workbench.ui.unknown', 'Unknown') : formatAmount(q, c));
const money = o => { const e = Object.entries(o ?? {}).filter(([, q]) => q !== 0n); return e.length ? e.map(([c, q]) => formatAmount(q, c)).join(' · ') : '0'; };
const problemText = p => p.key === 'unknownAccount' ? l10n('workbench.ui.the-books-have-no-account-account', 'The books have no account {account}', p.values)
    : p.key === 'notCash' ? l10n('workbench.ui.account-is-not-a-cash-account', '{account} is not a cash account (type C), so runway leaves it out', p.values)
    : p.key === 'missingMoneyFile' ? l10n('workbench.ui.money-file-does-not-read', 'The money account {file} is not there, or its code does not run', p.values) : p.key;

// ── what the pane reads ─────────────────────────────────────────────────────────────────────────────────────────────
/** The finance on view, from the company view the other panes share (its books, cap table and people) and the listing. */
async function loadFinance(files, company, fileName, view, months, ctx) {
    const on = view.on, listed = (await files.listed()).map(e => e.path), f = company.finance ?? null;
    const pathOf = ref => { const r = resolveRef(fileName, ref); return r && 'path' in r ? r.path : null; };
    const dirOf = ref => { const p = pathOf(ref); return p === null ? null : folderOf(p); };
    const b = view.books && !view.books.missing ? view.books : null, journal = b?.journal ?? null, base = b?.base ?? null;
    const out = { on, months, journal: !!journal };
    if (journal) {
        out.runway = runway(journal, { on, months, base });
        // This month (so far) and the six before it.
        const thisMonth = on.slice(0, 7);
        out.cash = monthlyCash(journal, { from: ymd(+on.slice(0, 4), +on.slice(5, 7) - 6, 1).slice(0, 7), to: thisMonth, base });
        // The budget: its own journal when the company names one, else the books' periodic transactions.
        let budget = journal, budgetMissing = null;
        if (f?.budget) {
            const text = await files.read(f.budget);
            if (text === null) budgetMissing = f.budget;
            else budget = (await readJournal({ read: p => files.read(p), ref: f.budget, text })).journal;
        }
        out.budgetMissing = budgetMissing;
        out.budget = budgetMissing || !(budget.periodic ?? []).length ? null : budgetReport(budget, journal, { from: b.from, to: on, base });
    }
    out.sales = await salesBooks(ctx).catch(() => null);
    // A <BankAccount file> takes its fields from the money account's code (company-finance.js bankAccountsOf).
    const money = new Map();
    for (const ref of new Set((f?.bankAccounts ?? []).map(x => x.file).filter(Boolean))) {
        const path = pathOf(ref), text = path === null ? null : await files.read(ref);
        const d = text === null ? null : await runCodeDocument(path, text).catch(() => null);
        money.set(ref, d?.format === 'money' ? d.doc : null);
    }
    out.banks = bankAccountStates(f, journal, { on, listed, dirOf, moneyOf: ref => money.get(ref) ?? null });
    out.payroll = payrollStates(f, journal, { on, fiscalFrom: b?.from ?? `${on.slice(0, 4)}-01-01`, listed, dirOf, people: view.people ?? null });
    out.updates = investorUpdates(listed);
    out.rooms = dataRoomStates(f, { on, listed, pathOf });
    // Each room's access log: the runs its links record into beside the company file (the platform writes them).
    const reads = new Map();
    for (const log of accessLogs(listed)) {
        let room = null;
        try { room = JSON.parse((await files.read(log.run)) ?? 'null')?.dataRoom ?? null; } catch { /* a run.json that does not read names no room */ }
        if (!room) continue;
        const lines = log.records ? ((await files.read(log.records)) ?? '').split('\n').filter(Boolean) : [];
        const records = lines.flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
        const had = reads.get(room) ?? { links: 0, records: [] };
        reads.set(room, { links: had.links + 1, records: [...had.records, ...records] });
    }
    for (const r of out.rooms) {
        const log = reads.get(r.name);
        r.links = log?.links ?? 0;
        r.access = log ? accessSummary(log.records) : null;
    }
    out.documents = (view.files?.documents ?? []);
    return out;
}

// ── the part ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function Finance({ view, files, company, props, ops, save, setError }) {
    const [months, setMonths] = useState(3);
    const [fin, setFin] = useState(null);
    const [adding, setAdding] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [posting, setPosting] = useState(false);
    useEffect(() => {
        let live = true;
        loadFinance(files, company, props.fileName, view, months, ops.ctx).then(x => { if (live) setFin(x); }, e => setError(e.message));
        return () => { live = false; };
    }, [files, company, props.fileName, view, months, ops.ctx, setError]);
    if (!fin) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') });
    const accounts = fin.journal ? [...view.books.journal.accounts.keys()].sort().map(a => ({ value: a, label: a })) : [];
    const ask = directive => navigateTo(`/app/new?intent=${encodeURIComponent(directive)}`, { beside: true });
    const latest = fin.updates[0] ?? null;
    // The person confirmed: the operation writes the include line and the comment that names who made it.
    const postSales = async () => {
        setPosting(true);
        try { await postSalesHereOperation.run({}, ops.ctx); setConfirming(false); ops.refresh(); }
        catch (e) { setError(e.message); }
        finally { setPosting(false); }
    };
    const writeDirective = l10n('workbench.ui.write-the-investor-update-directive', 'Write the words of the investor update {file} of the company {name}: its highlights, lowlights and asks, from the company\'s files (its books, cap table, people, tasks and documents), each claim with its source. Keep the numbers the page already states. Write only into that page, and send it to no one: it stays a draft for me to read.', { file: latest?.path ?? '', name: company.name });
    const draftTool = h(OpTool, { key: 'draft', op: draftInvestorUpdateOperation, ops, glyph: Icons.FileText, onDone: r => r?.path && files.open(r.path) });
    return h('section', { 'aria-label': l10n('workbench.ui.finance', 'Finance'), className: 'flex flex-col gap-4', 'data-company-finance': '' },
        fin.journal ? h(Runway, { r: fin.runway, cash: fin.cash, months, setMonths }) : h(Muted, null, l10n('workbench.ui.no-books-no-runway', 'The company has no journal yet, so there is no cash, burn or runway to show.')),
        h(Block, {
            title: l10n('workbench.ui.budget', 'Budget'),
            actions: fin.journal ? [
                h(OpTool, { key: 'add', op: addBudgetOperation, ops, glyph: Icons.Plus, pick: { account: { options: () => accounts }, against: { options: () => accounts } } }),
                h(Tool, { key: 'open', glyph: Icons.Doc, label: l10n('workbench.ui.open-the-budget-journal', 'Open the budget journal'), onClick: () => files.open(company.finance?.budget ?? company.standard.books) })] : null
        }, h(Budget, { b: fin.budget, missing: fin.budgetMissing })),
        fin.journal ? h(Block, { title: l10n('workbench.ui.sales-journal', 'Sales journal') },
            h(SalesBooks, { sales: fin.sales, by: ops.ctx.by, confirming, busy: posting, writable: files.writable, onAsk: () => setConfirming(true), onConfirm: postSales, onCancel: () => setConfirming(false) })) : null,
        h(Block, { title: l10n('workbench.ui.bank-accounts', 'Bank accounts') }, h(Banks, { list: fin.banks, files })),
        h(Block, { title: l10n('workbench.ui.payroll', 'Payroll') }, h(Payrolls, { list: fin.payroll, files })),
        h(Block, {
            title: l10n('workbench.ui.investor-updates', 'Investor updates'),
            actions: [draftTool, latest ? h(Tool, { key: 'ask', glyph: Icons.Robot, label: l10n('workbench.ui.ask-an-agent-to-write-the-latest-update', 'Ask an agent to write the latest update'), onClick: () => ask(writeDirective) }) : null]
        },
            fin.updates.length ? h('ul', { className: 'text-xs', 'data-investor-updates': '' }, fin.updates.slice(0, 8).map(u => h('li', { key: u.path, className: 'border-line-soft flex gap-2 border-t py-1' },
                h('span', { className: 'tabular-nums text-muted shrink-0' }, u.date),
                h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => files.open(u.path) }, u.path.split('/').pop())))) : h(Muted, null, l10n('workbench.ui.no-investor-updates-yet', 'No investor updates yet.')),
            h(Muted, null, l10n('workbench.ui.an-update-is-a-draft-nothing-sends-it', 'An update is a draft page with its figures from the files. Nothing here sends it.'))),
        h(Block, {
            title: l10n('workbench.ui.data-rooms', 'Data rooms'),
            actions: [h(Tool, { key: 'new', glyph: Icons.Plus, label: l10n('workbench.ui.new-data-room', 'New data room…'), disabled: !files.writable || adding, onClick: () => setAdding(true) })]
        },
            adding ? h(NewDataRoom, { fin, company, props, onCancel: () => setAdding(false), onSave: async room => { await save({ ...company, finance: { budget: null, bankAccounts: [], payroll: [], ...(company.finance ?? {}), dataRooms: [...(company.finance?.dataRooms ?? []), room] } }); setAdding(false); } }) : null,
            h(Rooms, { list: fin.rooms, files, props, setError })),
        h(Muted, null, l10n('workbench.ui.finance-computed-not-advice', 'Computed from the files on view, never written. Not financial or legal advice.')));
}

function Runway({ r, cash, months, setMonths }) {
    const c = r.commodity, state = r.state === 'burning' ? null
        : r.state === 'not-burning' ? l10n('workbench.ui.cash-grew-no-runway-to-count', 'Cash grew over these months: there is no runway to count.')
            : r.why === 'mixed' ? l10n('workbench.ui.cash-in-commodities-with-no-price', 'Cash is in commodities the journal has no price for ({list}), so burn and runway are unknown.', { list: r.unpriced.join(', ') || '—' })
                : l10n('workbench.ui.no-whole-month-of-cash-movements', 'No whole month of cash movements yet, so burn and runway are unknown.');
    return h(Block, { title: l10n('workbench.ui.runway', 'Runway') },
        h('dl', { className: 'grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4', 'data-runway': r.state },
            ...[[l10n('workbench.ui.cash', 'Cash'), amount(r.cash, c), 'cash'], [l10n('workbench.ui.net-burn-a-month', 'Net burn a month'), amount(r.burn, c), 'burn'], [l10n('workbench.ui.gross-burn-a-month', 'Gross burn a month'), amount(r.grossBurn, c), 'gross'],
                [l10n('workbench.ui.runway', 'Runway'), r.runwayMonths ? l10n('workbench.ui.months-to-date', '{months} months, to {date}', { months: runwayText(r.runwayMonths), date: r.outOfCashOn }) : '—', 'runway']]
                .map(([k, v, id]) => h('div', { key: id, 'data-figure': id }, h('dt', { className: 'text-muted text-xs' }, k), h('dd', { className: 'tabular-nums' }, v)))),
        state ? h(Muted, null, state) : null,
        h('label', { className: 'text-muted flex items-center gap-2 text-xs' }, l10n('workbench.ui.burn-over', 'Burn over'),
            h('select', { className: input, value: months, onChange: e => setMonths(+e.target.value), 'aria-label': l10n('workbench.ui.burn-over', 'Burn over') },
                [1, 3, 6, 12].map(n => h('option', { key: n, value: n }, l10n('workbench.ui.n-months', '{n, plural, one {# month} other {# months}}', { n })))),
            r.counted ? l10n('workbench.ui.counted-from-to', '({counted} counted, {from} to {to})', { counted: r.counted, from: r.from, to: r.to }) : null),
        h('table', { className: 'w-full text-sm', 'data-cash-months': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.month', 'Month'), l10n('workbench.ui.in', 'In'), l10n('workbench.ui.out', 'Out'), l10n('workbench.ui.net', 'Net')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, cash.map(m => h('tr', { key: m.month, className: 'border-line-soft border-t tabular-nums' },
                h('td', { className: 'py-2.5 pr-4' }, m.month), h('td', { className: 'pr-2' }, formatAmount(m.in, m.commodity)), h('td', { className: 'pr-2' }, formatAmount(m.out, m.commodity)),
                h('td', { className: m.net < 0n ? 'text-bad' : '' }, formatAmount(m.net, m.commodity)))))),
        h(Muted, null, l10n('workbench.ui.runway-how', 'Cash is the balance of the cash accounts (type C). Burn is the mean net outflow of the whole months before this one; a transfer between cash accounts is neither in nor out.')));
}

function Budget({ b, missing }) {
    if (missing) return h(Muted, null, l10n('workbench.ui.no-budget-journal-at-path-yet', 'No budget journal at {path} yet: add a budget line to start it.', { path: missing }));
    if (!b) return h(Muted, null, l10n('workbench.ui.no-budget-lines-yet', 'No budget lines yet. A budget line is a periodic transaction, as hledger reads budgets.'));
    const c = b.commodity, last = b.months.at(-1);
    return h('div', { className: 'flex flex-col gap-1' },
        h('table', { className: 'w-full text-sm', 'data-budget': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.account', 'Account'), l10n('workbench.ui.this-month-actual-of-goal', 'This month'), l10n('workbench.ui.year-actual', 'Year: actual'), l10n('workbench.ui.goal', 'Goal'), l10n('workbench.ui.used', 'Used')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, b.rows.map(r => {
                const now = r.cells.find(x => x.month === last), over = r.used !== null && (r.type === 'X' ? r.used > 100 : r.used < 100);
                return h('tr', { key: r.account, 'data-budget-account': r.account, className: 'border-line-soft border-t tabular-nums' },
                    h('td', { className: 'py-2.5 pr-4' }, r.account),
                    h('td', { className: 'pr-2' }, now ? l10n('workbench.ui.actual-of-goal', '{actual} of {goal}', { actual: formatAmount(now.actual, c), goal: formatAmount(now.goal, c) }) : ''),
                    h('td', { className: 'pr-2' }, formatAmount(r.actual, c)), h('td', { className: 'pr-2' }, formatAmount(r.goal, c)),
                    h('td', { className: over ? 'text-warn' : '' }, r.used === null ? '—' : `${r.used}%`));
            }))),
        b.unbudgeted.length ? h(Muted, null, l10n('workbench.ui.no-goal-for-list', 'No goal for: {list}', { list: b.unbudgeted.join(', ') })) : null,
        b.unpriced.length ? h(Muted, null, l10n('workbench.ui.no-price-for-list-so-they', 'No price for {list}, so they are left out of it.', { list: b.unpriced.join(', ') })) : null,
        h(Muted, null, l10n('workbench.ui.budget-how', 'The fiscal year from {from}, by month. Revenue and expenses read as positive.', { from: b.months[0] })));
}

function Banks({ list, files }) {
    if (!list.length) return h(Muted, null, l10n('workbench.ui.no-bank-accounts', 'No bank accounts. Write a <BankAccount> in the company\'s code: its journal account and the folder of its statements, never its number.'));
    return h('ul', { className: 'flex flex-col text-xs', 'data-bank-accounts': '' }, list.map(b => h('li', { key: b.name, className: 'border-line-soft flex flex-col gap-0.5 border-t py-1' },
        h('div', { className: 'flex justify-between gap-2' },
            h('span', { className: b.open ? '' : 'text-muted' }, [b.name, b.provider, b.kind, b.last4 ? `…${b.last4}` : null, b.open ? null : l10n('workbench.ui.closed-on-date', 'Closed {date}', { date: b.closed })].filter(Boolean).join(' · ')),
            h('span', { className: 'tabular-nums' }, b.balance ? money(b.balance) : '')),
        b.statements ? h('span', { className: 'text-muted' }, b.statements.latest
            ? h('button', { type: 'button', className: 'hover:underline', onClick: () => files.open(b.statements.latest) }, l10n('workbench.ui.statements-count-latest', '{count, plural, one {# statement} other {# statements}}; the last: {name}', { count: b.statements.count, name: b.statements.latest.split('/').pop() }))
            : l10n('workbench.ui.no-statements-yet', 'No statements yet')) : null,
        b.problems.map((p, i) => h('span', { key: i, className: 'text-warn' }, problemText(p))))));
}

function Payrolls({ list, files }) {
    if (!list.length) return h(Muted, null, l10n('workbench.ui.no-payroll', 'No payroll. Write a <Payroll> in the company\'s code: the provider, the journal account it is booked to and the folder of its registers.'));
    return h('ul', { className: 'flex flex-col text-xs', 'data-payroll': '' }, list.map((p, i) => h('li', { key: i, className: 'border-line-soft flex flex-col gap-0.5 border-t py-1' },
        h('div', { className: 'flex justify-between gap-2' },
            h('span', null, [p.provider, p.schedule, p.jurisdiction].filter(Boolean).join(' · ')),
            p.employees === null ? null : h('span', { className: 'text-muted' }, l10n('workbench.ui.employees-contractors', '{employees} employees · {contractors} contractors', { employees: p.employees, contractors: p.contractors }))),
        p.lastMonth ? h('span', { className: 'tabular-nums' }, l10n('workbench.ui.payroll-month-year', '{month}: {amount} · this fiscal year {year}', { month: p.month, amount: money(p.lastMonth), year: money(p.yearToDate) })) : null,
        p.registers?.latest ? h('button', { type: 'button', className: 'text-muted text-left hover:underline', onClick: () => files.open(p.registers.latest) }, l10n('workbench.ui.registers-count-latest', '{count, plural, one {# register} other {# registers}}; the last: {name}', { count: p.registers.count, name: p.registers.latest.split('/').pop() })) : null,
        p.problems.map((x, j) => h('span', { key: j, className: 'text-warn' }, problemText(x))))));
}

const roomState = r => r.state === 'ended' ? l10n('workbench.ui.ended-on-date', 'Ended {date}', { date: r.expires })
    : r.state === 'ending' ? l10n('workbench.ui.ends-soon-on-date', 'Ends soon, {date}', { date: r.expires })
        : r.state === 'open' ? l10n('workbench.ui.open-to-date', 'Open to {date}', { date: r.expires }) : l10n('workbench.ui.no-end-of-its-own', 'No end of its own');
/**
 * The company file in an account's drive: `{ uuid, path }` from the pane's source (`cloud://home/<uuid>:<path>`), or null
 * for a file this computer or this browser holds (no platform link can be made from it).
 */
function cloudFileOf(props) {
    const m = /^cloud:\/\/home\/([^:/]+):(.*)$/.exec(String(props.source?.id ?? ''));
    return m ? { uuid: m[1], path: m[2] } : null;
}
/**
 * Make a data room's link (shares.js createShareLink, the route the share dialog and the links app use too, docs/shares.md § a data room): the
 * person's own act, from this button only. The drive's address names its account by uuid alone, so a person's account
 * is asked first and an organisation's after a refusal.
 */
async function makeRoomLink(cloud, room) {
    let first = null;
    for (const account of [`acct:user:${cloud.uuid}`, `acct:org:${cloud.uuid}`]) {
        try { return await createShareLink({ account, path: cloud.path, dataRoom: room }); }
        catch (e) { first ??= e; }
    }
    throw first;
}
function Rooms({ list, files, props, setError }) {
    const [made, setMade] = useState({});
    const [busy, setBusy] = useState(null);
    if (!list.length) return h(Muted, null, l10n('workbench.ui.no-data-rooms', 'No data rooms. A data room names the documents a share of it reaches, and the day it ends.'));
    const cloud = cloudFileOf(props);
    const make = async room => {
        setBusy(room);
        try { const share = await makeRoomLink(cloud, room); setMade(m => ({ ...m, [room]: share })); }
        catch (e) { setError(e.message); }
        finally { setBusy(null); }
    };
    const urlOf = share => `${location.origin}/?share=${share.token}`;
    return h('ul', { className: 'flex flex-col text-xs', 'data-data-rooms': '' }, list.map(r => h('li', { key: r.name, 'data-data-room': r.name, className: 'border-line-soft flex flex-col gap-0.5 border-t py-1' },
        h('div', { className: 'flex items-center justify-between gap-2' }, h('span', { className: 'font-medium' }, r.name),
            h('span', { className: 'flex items-center gap-1' },
                h('span', { className: r.state === 'ended' ? 'text-bad' : r.state === 'ending' ? 'text-warn' : 'text-muted' }, roomState(r)),
                cloud && r.state !== 'ended' ? h(Tool, { glyph: Icons.Link, label: l10n('workbench.ui.make-the-data-room-s-link', 'Make the data room\'s link (anyone with it reads its documents until it ends)'), disabled: busy === r.name, onClick: () => make(r.name) }) : null)),
        made[r.name]?.token ? h('div', { className: 'flex items-center gap-1', 'data-data-room-link': '' },
            h('input', { className: `${input} min-w-0 flex-1`, readOnly: true, value: urlOf(made[r.name]), 'aria-label': l10n('workbench.ui.the-data-room-s-link', 'The data room\'s link'), onFocus: e => e.target.select() }),
            h(Tool, { glyph: Icons.Copy, label: l10n('workbench.ui.copy-the-link', 'Copy the link'), onClick: () => navigator.clipboard?.writeText(urlOf(made[r.name])) })) : null,
        r.about ? h('span', { className: 'text-text-soft' }, r.about) : null,
        h('ul', { className: 'pl-2' }, r.include.map(x => h('li', { key: x.document, className: 'flex gap-2' },
            x.section ? h('span', { className: 'text-muted shrink-0' }, x.section) : null,
            h('button', { type: 'button', className: `min-w-0 truncate text-left hover:underline ${x.missing ? 'text-warn' : ''}`, title: x.missing ? l10n('workbench.ui.no-file-there-now', 'No file there now') : x.document, onClick: () => files.open(x.document) }, x.document)))),
        h(Muted, null, l10n('workbench.ui.documents-count-missing', '{count, plural, one {# document} other {# documents}}{missing, plural, =0 {} other {, # missing}}', { count: r.include.length, missing: r.include.filter(x => x.missing).length })),
        r.access?.reads ? h(Muted, null, l10n('workbench.ui.data-room-reads', '{reads, plural, one {# read} other {# reads}} of {documents, plural, one {# document} other {# documents}} by {visitors, plural, one {# visitor} other {# visitors}} through {links, plural, one {# link} other {# links}}; the last on {last}', { reads: r.access.reads, documents: r.access.documents, visitors: r.access.visitors, links: r.links, last: new Date(r.access.last).toISOString().slice(0, 10) }))
            : r.links ? h(Muted, null, l10n('workbench.ui.no-reads-recorded-yet', 'No reads recorded yet.')) : null)));
}

/** A new data room: its name, its last day and the documents it includes, chosen among the company's documents. */
function NewDataRoom({ fin, company, props, onCancel, onSave }) {
    const [name, setName] = useState('');
    const [expires, setExpires] = useState('');
    const [chosen, setChosen] = useState(() => new Set());
    const [busy, setBusy] = useState(false);
    const taken = new Set((company.finance?.dataRooms ?? []).map(r => r.name));
    const stem = name.trim(), bad = !stem ? l10n('workbench.ui.name-the-data-room', 'Name the data room') : taken.has(stem) ? l10n('workbench.ui.a-data-room-has-that-name', 'A data room has that name') : expires && (!validDate(expires) || expires <= fin.on) ? l10n('workbench.ui.the-end-is-a-later-day', 'The end is a day after today') : null;
    const base = String(props.fileName ?? '').split('/').slice(0, -1).join('/');
    // A document's ref from the company file's folder: its path in the listing, made relative when the file is in a folder.
    const refOf = path => base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
    const toggle = p => setChosen(s => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
    const submit = async e => {
        e.preventDefault();
        if (bad) return;
        setBusy(true);
        try { await onSave({ name: stem, ...(expires ? { expires } : {}), include: [...chosen].sort().map(p => ({ document: refOf(p) })) }); }
        finally { setBusy(false); }
    };
    return h('form', { className: 'border-line flex flex-col gap-3 border-t pt-3', onSubmit: submit, onKeyDown: e => { if (e.key === 'Escape') onCancel(); }, 'data-new-data-room': '' },
        h('label', { className: 'text-text-soft flex flex-col gap-1 text-xs' }, l10n('workbench.ui.the-data-room-s-name', 'The data room\'s name'), h('input', { className: input, value: name, autoFocus: true, onChange: e => setName(e.target.value) })),
        h('label', { className: 'text-text-soft flex flex-col gap-1 text-xs' }, l10n('workbench.ui.ends-on', 'Ends on'), h('input', { className: input, type: 'date', value: expires, onChange: e => setExpires(e.target.value) })),
        h('fieldset', { className: 'flex max-h-48 flex-col gap-0.5 overflow-auto text-xs' },
            h('legend', { className: 'text-muted' }, l10n('workbench.ui.documents-it-includes', 'Documents it includes')),
            fin.documents.length ? fin.documents.map(p => h('label', { key: p, className: 'flex items-center gap-2' }, h('input', { type: 'checkbox', checked: chosen.has(p), onChange: () => toggle(p) }), h('span', { className: 'truncate' }, p)))
                : h(Muted, null, l10n('workbench.ui.no-documents-under-the-company-s-folders', 'No documents under the company\'s folders yet.'))),
        bad && stem ? h('p', { className: 'text-warn text-xs' }, bad) : null,
        h('div', { className: 'flex gap-2' },
            h('button', { type: 'submit', className: btn, disabled: !!bad || busy }, l10n('workbench.ui.add-the-data-room', 'Add the data room')),
            h('button', { type: 'button', className: btn, onClick: onCancel }, l10n('workbench.ui.cancel', 'Cancel'))),
        h(Muted, null, l10n('workbench.ui.a-data-room-shares-nothing-yet', 'It is written into the company\'s code. Nothing is shared until a link is made for it.')));
}
