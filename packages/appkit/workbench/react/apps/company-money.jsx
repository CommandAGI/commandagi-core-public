/**
 * THE MONEY PART OF A COMPANY — the `money` section of the company pane (`view.part: "money"`; docs/financial-accounts.md
 * § the workbench; docs/formats.md § companies). Every money account the company names (`<BankAccount file>` and the
 * inline `<BankAccount>` the books know), cash by account and in total, runway (company-finance.js `runway`, through
 * money.js `moneyOverview`), then what needs a person first: a transfer whose state is unknown or that waits for
 * approval, then the pending ones, then the audit trail across the accounts. Each row opens its money file.
 *
 * The figures are the files' and the platform's (`GET /money/overview?company=`); with no platform here, a file's
 * balance is what the books say of its ledger account, and the account reads "not connected".
 */
import { createElement as h, useEffect, useState } from 'react';
import { MarkLoading } from '../mark-loading.jsx';
import { runCodeDocument } from '../../../../domain/document/code/documents.ts';
import { moneyOverview } from '../../../../domain/world/money.js';
import { runwayText } from '../../../../domain/world/company-finance.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { Block, Empty, Muted, Pill, Tile, Tiles } from './company-views.jsx';
import { companyMoneyFiles, transferRows, formatMinor } from './money-view.js';
import { moneyCall, STATE_WORDS } from './money-client.js';

const sumWords = o => { const e = Object.entries(o ?? {}); return e.length ? e.map(([c, q]) => formatMinor(q, c)).join(' · ') : formatMinor(0n, 'USD'); };
const when = t => { const ms = Date.parse(t ?? ''); return Number.isFinite(ms) ? new Date(ms).toLocaleString() : ''; };

/** The company's money accounts: each named file read and run, each inline account as the company states it. */
async function loadMoney(files, company, props) {
    const rows = companyMoneyFiles(company), accounts = [];
    for (const r of rows) {
        if (!r.file) { accounts.push({ file: null, doc: { name: r.name, kind: r.kind, institution: r.provider, last4: r.last4, currency: r.currency, ledger: r.ledger }, inline: true }); continue; }
        const text = await files.read(r.file).catch(() => null);
        let doc = null, problem = null;
        if (text === null) problem = 'missing';
        else try { doc = (await runCodeDocument(r.file, text)).doc; } catch (e) { problem = e.message; }
        accounts.push({ file: r.file, address: props.siblingAddress?.(r.file) ?? r.file, doc: doc ?? { name: r.file.split('/').pop() }, problem });
    }
    const company_ = props.siblingAddress?.(props.fileName) ?? props.fileName;
    const platform = await moneyCall(`/money/overview?company=${encodeURIComponent(company_)}`).catch(e => ({ unreachable: e.message }));
    // Each file's own view: the transfers that need a person and the audit trail (the overview lists only pending ones).
    const views = platform.unreachable ? [] : await Promise.all(accounts.filter(a => a.file && !a.problem).map(a => moneyCall(`/money/view?file=${encodeURIComponent(a.address)}`).catch(() => null)));
    return { accounts, platform, views: views.filter(Boolean) };
}

/** The money files under the company's folder that its code does not name yet (each a ref from the company file). */
async function unnamedMoneyFiles(files, company) {
    const named = new Set((company.finance?.bankAccounts ?? []).map(b => b.file).filter(Boolean));
    return (await files.listed()).map(e => e.path).filter(p => /\.money\.(tsx|jsx|py|rs)$/i.test(p) && !p.split('/').includes('runs') && !named.has(p)).sort();
}

export function Money({ view, files, company, props, save, setError }) {
    const [adding, setAdding] = useState(null);
    const [state, setState] = useState(null);
    useEffect(() => {
        let alive = true;
        loadMoney(files, company, props).then(x => alive && setState(x), e => setError(e.message));
        return () => { alive = false; };
    }, [files, company, props, setError]);
    if (!state) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') });
    const on = view.on, journal = view.books && !view.books.missing ? view.books.journal : null;
    const p = state.platform && !state.platform.unreachable ? state.platform : null;
    // The platform's newest balance of each file (the connection that answered), keyed by the file's address; the
    // books' figure stays the fallback, computed here.
    const said = new Map((p?.accounts ?? []).map(a => [a.file, a.balance]));
    const balancesOf = address => { const b = said.get(address); return b && b.from !== 'books' ? { [b.from]: { current: b.current, available: b.available, currency: b.currency, asOf: b.asOf, provider: b.provider } } : {}; };
    // A sandbox balance the platform read: listed with its row and marked test mode, never counted in cash.
    const sandboxOf = new Map((p?.accounts ?? []).map(a => [a.file, a.sandbox?.[0] ?? null]));
    const payee = (file, id) => state.accounts.find(a => a.address === file)?.doc?.counterparties?.find(c => c.id === id)?.name ?? id;
    const overview = moneyOverview(state.accounts.map(a => ({ file: a.file, doc: a.doc, balances: balancesOf(a.address) })), journal, { on });
    const transfers = transferRows(state.views.flatMap(v => v.transfers ?? []));
    const audit = state.views.flatMap(v => (v.audit ?? []).map(a => ({ ...a, file: v.file }))).sort((a, b) => String(b.t).localeCompare(String(a.t)));
    const attention = transfers.filter(t => t.look.attention <= 1), inFlight = transfers.filter(t => t.look.attention >= 2 && t.look.attention <= 4);
    const states = STATE_WORDS();
    const r = overview.runway;
    const open = file => file && files.open(file);
    const transferLine = t => h('li', { key: t.id, className: 'border-line flex flex-wrap items-baseline gap-x-3 border-b py-2', 'data-company-money-transfer': t.id, 'data-state': t.look.state },
        h('span', { className: 'text-text-strong tabular-nums' }, formatMinor(t.amount, t.currency) ?? ''), h('span', null, payee(t.file, t.to) ?? ''),
        h(Pill, { tone: t.look.tone === 'good' ? 'ok' : t.look.tone }, states[t.look.state]),
        t.look.approveAt ? h('span', { className: 'text-warn text-xs' }, l10n('workbench.ui.money-approve-at', 'Approve it at {where}', { where: t.look.approveAt })) : null,
        h('button', { type: 'button', className: 'text-muted ml-auto text-xs hover:underline', onClick: () => open(state.accounts.find(a => a.address === t.file)?.file) }, String(t.file ?? '').split('/').pop()));
    return h('section', { 'aria-label': l10n('workbench.ui.money', 'Money'), className: 'flex flex-col gap-8', 'data-company-money': '' },
        attention.length ? h(Block, { title: l10n('workbench.ui.money-needs-you', 'Needs you'), data: { 'data-company-money-attention': '' } }, h('ul', null, attention.map(transferLine))) : null,
        h(Tiles, null,
            h(Tile, { label: l10n('workbench.ui.cash', 'Cash'), value: sumWords(overview.cash), note: l10n('workbench.ui.money-cash-note', 'Checking, savings and payments balances'), data: { 'data-company-money-cash': '' } }),
            Object.keys(overview.owed).length ? h(Tile, { label: l10n('workbench.ui.money-owed', 'Owed on cards and loans'), value: sumWords(overview.owed) }) : null,
            h(Tile, { label: l10n('workbench.ui.runway', 'Runway'), value: r?.runwayMonths ? l10n('workbench.ui.n-months-short', '{months} months', { months: runwayText(r.runwayMonths) }) : l10n('workbench.ui.unknown', 'Unknown'), tone: r?.runwayMonths ? null : 'unknown',
                note: !journal ? l10n('workbench.ui.no-books-no-runway', 'The company has no journal yet, so there is no cash, burn or runway to show.') : r?.outOfCashOn ? l10n('workbench.ui.money-out-of-cash', 'Out of cash on {date}', { date: r.outOfCashOn }) : null, data: { 'data-company-money-runway': '' } }),
            h(Tile, { label: l10n('workbench.ui.money-pending-transfers', 'Pending transfers'), value: String(inFlight.length) })),
        h(Block, { title: l10n('workbench.ui.money-accounts', 'Accounts'), data: { 'data-company-money-accounts': '' }, action: files.writable ? h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded', 'aria-label': l10n('workbench.ui.money-name-account', 'Name a money account of this company'), title: l10n('workbench.ui.money-name-account', 'Name a money account of this company'), onClick: () => (adding ? setAdding(null) : unnamedMoneyFiles(files, company).then(setAdding, e => setError(e.message))), 'data-company-money-add': '' }, h(Icons.Plus, { className: 'h-4 w-4' })) : null },
            adding ? (adding.length ? h('ul', { 'data-company-money-candidates': '' }, adding.map(ref => h('li', { key: ref, className: 'border-line flex items-center gap-2 border-b py-1.5' },
                h('span', { className: 'min-w-0 flex-1 truncate' }, ref),
                h('button', { type: 'button', className: 'border-line hover:border-line-strong h-7 rounded-pill border px-3 text-xs', onClick: async () => { try { await save({ ...company, finance: { budget: null, payroll: [], dataRooms: [], ...(company.finance ?? {}), bankAccounts: [...(company.finance?.bankAccounts ?? []), { file: ref }] } }); setAdding(null); } catch (e) { setError(e.message); } }, 'data-company-money-name': ref }, l10n('workbench.ui.money-name-it', 'Name it')))))
                : h(Muted, null, l10n('workbench.ui.money-no-unnamed', 'Every money file in the company\'s folder is named already. Make one with New Money document.'))) : null,
            overview.accounts.length ? h('ul', null, overview.accounts.map((a, i) => {
                const acc = state.accounts[i], b = a.balance;
                return h('li', { key: acc.file ?? `inline-${i}`, className: 'border-line flex flex-wrap items-baseline gap-x-3 border-b py-2', 'data-company-money-account': a.name ?? '' },
                    acc.file ? h('button', { type: 'button', className: 'text-text-strong font-medium hover:underline', onClick: () => open(acc.file) }, a.name ?? acc.file) : h('span', { className: 'text-text-strong font-medium' }, a.name),
                    h('span', { className: 'text-text-soft' }, [a.institution, a.kind, a.last4 ? `··${a.last4}` : null].filter(Boolean).join(' · ')),
                    a.sandbox.length ? h(Pill, { tone: 'warn' }, l10n('workbench.ui.money-test-mode', 'Test mode')) : null,
                    acc.inline ? h(Pill, { tone: 'quiet' }, l10n('workbench.ui.money-no-file', 'No money file')) : null,
                    acc.problem ? h(Pill, { tone: 'bad' }, acc.problem === 'missing' ? l10n('workbench.ui.money-file-missing', 'The file is missing') : l10n('workbench.ui.money-file-cannot-read', 'Does not read')) : null,
                    // No live balance, a test one read: shown as the test mode's figure, the books' never claimed.
                    !b?.from || b.from === 'books' ? (sandboxOf.get(acc.address) ? h('span', { className: 'text-warn ml-auto tabular-nums', 'data-company-money-test-balance': '' }, l10n('workbench.ui.money-test-balance', '{amount} in test mode', { amount: formatMinor(sandboxOf.get(acc.address).current, sandboxOf.get(acc.address).currency) })) : null) : null,
                    h('span', { className: sandboxOf.get(acc.address) ? 'text-muted tabular-nums' : 'ml-auto tabular-nums' }, b ? formatMinor(b.current, b.currency) : l10n('workbench.ui.money-not-connected', 'Not connected')),
                    b ? h('span', { className: 'text-muted text-xs' }, b.from === 'books' ? l10n('workbench.ui.money-from-books', 'From the books') : l10n('workbench.ui.money-as-of', 'As of {when}', { when: when(b.asOf) })) : null);
            })) : h(Empty, null, l10n('workbench.ui.money-company-none', 'The company names no money account. Add a <BankAccount file="money/Operating.money.tsx"> to its code.'))),
        inFlight.length ? h(Block, { title: l10n('workbench.ui.money-pending-transfers', 'Pending transfers') }, h('ul', null, inFlight.map(transferLine))) : null,
        h(Block, { title: l10n('workbench.ui.money-audit', 'Audit trail') },
            audit.length ? h('ul', { className: 'text-xs' }, audit.slice(0, 50).map((a, i) => h('li', { key: i, className: 'border-line flex gap-3 border-b py-1.5' },
                h('span', { className: 'text-muted w-40' }, when(a.t)), h('span', { className: 'text-text-strong' }, a.act ?? ''), h('span', { className: 'text-text-soft' }, String(a.file ?? '').split('/').pop()), h('span', { className: 'text-muted ml-auto' }, a.by ?? ''))))
                : h(Muted, null, p ? l10n('workbench.ui.money-no-audit', 'Nothing has been done on this account yet.') : l10n('workbench.ui.money-no-platform-company', 'No platform account answers here, so no bank is asked: balances are the books\'.'))),
        h(Muted, null, l10n('workbench.ui.finance-computed-not-advice', 'Computed from the files on view, never written. Not financial or legal advice.')));
}
