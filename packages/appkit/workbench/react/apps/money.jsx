/**
 * A MONEY ACCOUNT — `<name>.money.tsx` (docs/financial-accounts.md § the workbench; docs/regions.md § a money account's
 * pane). One pane: the account's header, then what needs a person first (a transfer whose state is unknown or that
 * waits for the bank's approval), the balance, transactions, transfers, recurring payments, payees, connections, who
 * may move money, and the audit trail. The figures are computed in ./money-view.js; the platform's money routes
 * (`/money/*` through the one platform door /platform/v1, ./money-client.js) say what the institution says.
 *
 *   toolbar   Sync · Send money · Reconcile into the books · ⋯ (Connect a bank…, Who may move money, Open the code)
 *
 * The file alone is enough: with no connection, or no platform here, the account reads "not connected", a state and
 * not an error. A transfer is never drawn as done until it settled; a sandbox connection reads "test mode". Nothing is
 * sent without a grant a person made, and a refusal says the bound in a sentence. Every edit of the account (its
 * description, a new connection) is written into its code (`writeBackDocument`).
 */
import { createElement as h, useCallback, useEffect, useMemo, useState } from 'react';
import { runCodeDocument, writeBackDocument } from '../../../../domain/document/code/documents.ts';
import { MONEY_KINDS, MONEY_PROVIDERS, reconcile, validateMoneyAccount } from '../../../../domain/world/money.js';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { field as input, pillButtonPrimary as primary, pillButtonSmall as small } from '../fields.js';
import { Block, Empty, Muted, Pill, Tile, Tiles } from './company-views.jsx';
import { moneyCall, STATE_WORDS } from './money-client.js';
import { pageToken, platformNow } from '../platform.js';
import { useWorkbenchBridge } from '../host.jsx';
import {
    accountHeader, balanceRows, transactionRows, transferRows, connectionRows, providerChoices, moneyGrants, boundsSummary,
    moneyGrantBody, sendChoices, sendRefusal, transferBody, transferSums, formatMinor, settingsChoices, grantableSettings, cardLimitValue,
} from './money-view.js';

const dec = new TextDecoder(), enc = new TextEncoder();
const when = t => { const ms = typeof t === 'number' ? t : Date.parse(t ?? ''); return Number.isFinite(ms) ? new Date(ms).toLocaleString() : l10n('workbench.ui.unknown', 'Unknown'); };
const amountWords = (minor, currency) => formatMinor(minor, currency) ?? l10n('workbench.ui.unknown', 'Unknown');
const fileName = path => String(path ?? '').split('/').pop();

// ── words ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const KIND_WORDS = () => ({
    checking: l10n('workbench.ui.money-kind-checking', 'Checking'), savings: l10n('workbench.ui.money-kind-savings', 'Savings'),
    'money-market': l10n('workbench.ui.money-kind-money-market', 'Money market'), card: l10n('workbench.ui.money-kind-card', 'Card'),
    loan: l10n('workbench.ui.money-kind-loan', 'Loan'), 'credit-line': l10n('workbench.ui.money-kind-credit-line', 'Credit line'),
    brokerage: l10n('workbench.ui.money-kind-brokerage', 'Brokerage'), payments: l10n('workbench.ui.money-kind-payments', 'Payments balance'),
    wallet: l10n('workbench.ui.money-kind-wallet', 'Wallet'), other: l10n('workbench.ui.money-kind-other', 'Other'),
});
const CONNECTION_WORDS = () => ({
    connected: l10n('workbench.ui.money-connected', 'Connected'),
    'not-connected': l10n('workbench.ui.money-not-connected', 'Not connected'),
    'sign-in-ended': l10n('workbench.ui.money-sign-in-ended', 'Sign-in ended: connect again'),
    refused: l10n('workbench.ui.money-refused-last-read', 'The bank refused the last read'),
    unknown: l10n('workbench.ui.money-connection-not-checked', 'Not checked here'),
});
const SETTING_WORDS = () => ({
    'account-name': l10n('workbench.ui.money-setting-account-name', 'Account name at the bank'),
    'card-lock': l10n('workbench.ui.money-setting-card-lock', 'Lock or unlock a card'),
    'card-limit': l10n('workbench.ui.money-setting-card-limit', 'A card\'s spending limit'),
    features: l10n('workbench.ui.money-setting-features', 'Which ways of moving money are turned on'),
});
const TONE = { good: 'ok', warn: 'warn', bad: 'bad', quiet: 'quiet' };
const grantProblem = e => ({
    principal: l10n('workbench.ui.money-grant-who', 'Who is a person (person:<id>) or an agent (agent:<id>)'),
    rails: l10n('workbench.ui.money-grant-rails', 'Choose at least one way to send (ACH, wire …)'),
    counterparties: l10n('workbench.ui.money-grant-payees', 'Choose at least one payee'),
    amount: l10n('workbench.ui.money-grant-amount', 'Each limit is an amount above 0 with at most the currency\'s cents'),
    order: l10n('workbench.ui.money-grant-order', 'One transfer\'s limit is at most the day\'s, and the day\'s at most the month\'s'),
    count: l10n('workbench.ui.money-grant-count', 'Transfers a day is a whole number from 1 to 1000'),
    hours: l10n('workbench.ui.money-grant-hours', 'For how long: a number of hours up to a year, or empty until revoked'),
})[e.code] ?? e.message;

// ── small parts ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** A toolbar tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
const Tool = ({ glyph, label, onClick, disabled, data }) => h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-8 w-8 place-items-center rounded disabled:opacity-40', 'aria-label': label, title: label, disabled, onClick, ...data }, h(glyph, { className: 'h-4 w-4' }));
const Row = ({ children, data }) => h('li', { className: 'border-line flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b py-2 text-sm', ...data }, children);
// The words are the label's own text, so the control is named by them (a person's screen reader, a journey's `control`).
const Field = ({ label, children }) => h('label', { className: 'text-muted flex flex-col gap-1 text-xs' }, label, children);
const Problem = ({ children }) => (children ? h('p', { role: 'alert', className: 'text-bad text-sm', 'data-money-problem': '' }, children) : null);

/** The account described from nothing: the form an empty file opens on. */
function Describe({ initial, onSave, busy }) {
    const [f, setF] = useState({ name: '', kind: 'checking', institution: '', last4: '', currency: 'USD', ledger: '', books: '', ...initial });
    const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
    const kinds = KIND_WORDS();
    return h('form', { className: 'flex max-w-xl flex-col gap-3', 'data-money-describe': '', onSubmit: e => { e.preventDefault(); onSave(f); } },
        h(Muted, null, l10n('workbench.ui.money-describe-hint', 'Describe the account as the bank names it. Never its full number: the last four digits are the most this file holds.')),
        h(Field, { label: l10n('workbench.ui.money-account-name', 'Account name') }, h('input', { className: input, value: f.name, onChange: set('name'), required: true, 'data-field': 'name' })),
        h(Field, { label: l10n('workbench.ui.money-kind', 'Kind') }, h('select', { className: input, value: f.kind, onChange: set('kind'), 'data-field': 'kind' }, MONEY_KINDS.map(k => h('option', { key: k, value: k }, kinds[k])))),
        h(Field, { label: l10n('workbench.ui.money-institution', 'Bank or institution') }, h('input', { className: input, value: f.institution, onChange: set('institution'), 'data-field': 'institution' })),
        h(Field, { label: l10n('workbench.ui.money-last4', 'Last four digits') }, h('input', { className: input, value: f.last4, onChange: set('last4'), inputMode: 'numeric', maxLength: 4, pattern: '\\d{4}', 'data-field': 'last4' })),
        h(Field, { label: l10n('workbench.ui.money-currency', 'Currency') }, h('input', { className: input, value: f.currency, onChange: set('currency'), maxLength: 3, 'data-field': 'currency' })),
        h(Field, { label: l10n('workbench.ui.money-ledger-optional', 'Account in the books (optional)') }, h('input', { className: input, value: f.ledger, onChange: set('ledger'), placeholder: 'Assets:Cash:Operating', 'data-field': 'ledger' })),
        h(Field, { label: l10n('workbench.ui.money-books-optional', 'The books\' journal (optional)') }, h('input', { className: input, value: f.books, onChange: set('books'), placeholder: '../books/main.journal', 'data-field': 'books' })),
        h('div', null, h('button', { type: 'submit', className: primary, disabled: busy, 'data-money-save': '' }, l10n('workbench.ui.money-save-account', 'Save the account'))));
}
/** The described fields as a document: an empty field is absent, never "". */
const described = f => Object.fromEntries(Object.entries({ name: f.name.trim(), kind: f.kind, institution: f.institution.trim(), last4: f.last4.trim(), currency: f.currency.trim().toUpperCase(), ledger: f.ledger.trim(), books: f.books.trim() }).filter(([, v]) => v));

/** A provider's own sign-in script, loaded once, only when a person presses Connect (the page's CSP admits these three). */
const SIGN_IN_SCRIPTS = { plaid: 'https://cdn.plaid.com/link/v2/stable/link-initialize.js', stripe: 'https://js.stripe.com/v3/', teller: 'https://cdn.teller.io/connect/connect.js' };
const scripts = new Map();
function loadScript(src) {
    if (!scripts.has(src))
        scripts.set(src, new Promise((ok, no) => {
            const el = document.createElement('script');
            el.src = src; el.async = true; el.onload = ok;
            el.onerror = () => { scripts.delete(src); no(Error(l10n('workbench.ui.money-script-failed', 'The bank\'s sign-in window did not load ({src})', { src }))); };
            document.head.append(el);
        }));
    return scripts.get(src);
}
const nonceOf = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/**
 * Connect: the provider's own sign-in, ending in the file's code.
 *
 *   a key (Mercury)            our form takes the holder's token; `POST /money/connect/complete` keeps it encrypted
 *   Plaid Link, Stripe's sheet the provider's script, loaded now, opens its window; its answer completes the connect
 *   an OAuth page (Increase,   the platform's site opens the provider's page in a window (`/api/money/connect`); the
 *   Brex, Stripe Treasury)     provider returns to the platform's one callback, which finishes it; this pane reads what
 *                              was made by its nonce (`GET /money/connect/result`)
 *
 * Then the person picks which of the accounts the sign-in reaches this file is, and the file gets its `<Connection>`.
 */
function Connect({ doc, file, holder, onConnected, setError }) {
    const choices = providerChoices().filter(p => p.connect !== 'connection');
    const [provider, setProvider] = useState(choices[0].id), [mode, setMode] = useState('sandbox'), [secret, setSecret] = useState(''), [busy, setBusy] = useState(false);
    const [started, setStarted] = useState(null), [accounts, setAccounts] = useState(null), [said, setSaid] = useState(null), [address, setAddress] = useState('');
    const p = MONEY_PROVIDERS[provider];
    const complete = async (ticket, extra) => {
        setBusy(true); setError(null);
        try { const done = await moneyCall('/money/connect/complete', { method: 'POST', body: JSON.stringify({ ticket, file, ...extra }) }); setSecret(''); setAccounts(done.connection); }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
    };
    // An OAuth page: the platform's site starts it and its callback finishes it; this pane asks for the result.
    const byPage = async nonce => {
        const site = pageToken() ? platformNow()?.web ?? null : '';
        if (site === null) return setError(l10n('workbench.ui.money-no-site', 'This computer\'s host knows no platform site for the bank to return to, so {provider} cannot be connected from here.', { provider: p.label }));
        const q = new URLSearchParams({ provider, mode, holder: holder ?? '', file, nonce, popup: '1' });
        const win = window.open(`${site}/api/money/connect?${q}`, 'cagi-money-connect', 'width=640,height=760');
        if (!win) return setError(l10n('workbench.ui.money-popup-blocked', 'The browser blocked the window for {provider}\'s page: allow it, then press Connect again.', { provider: p.label }));
        setSaid(l10n('workbench.ui.money-finish-at-provider', 'Finish signing in on {provider}\'s page; it brings you back here.', { provider: p.label }));
        // Asked every 2 s while the window is open (at most 10 minutes), and once more after it closed.
        const ask = () => moneyCall(`/money/connect/result?${new URLSearchParams({ holder: holder ?? '', provider, nonce })}`).then(r => r?.connection ?? null, () => null);
        const until = Date.now() + 10 * 60_000;
        for (let closed = false; ;) {
            await new Promise(r => setTimeout(r, 2000));
            const made = await ask();
            if (made) return setAccounts(made);
            if (closed || Date.now() > until) return setSaid(l10n('workbench.ui.money-connect-not-finished', 'The connect was not finished on {provider}\'s page. Press Connect to start again.', { provider: p.label }));
            closed = win.closed;
        }
    };
    const start = async () => {
        setBusy(true); setError(null); setAccounts(null); setSaid(null);
        const nonce = nonceOf();
        try {
            if (p.connect === 'oauth') return void (await byPage(nonce));
            // A wallet on a public chain has nothing to sign in to: its file names the address.
            if (p.connect === 'address') {
                const a = address.trim();
                if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return setError(l10n('workbench.ui.money-not-solana', 'A Solana address is 32 to 44 letters and digits (base58)'));
                return void (await onConnected({ id: idFor(), provider, account: `solana:${a}`, ...(mode === 'sandbox' ? { mode } : {}) }));
            }
            const s = await moneyCall('/money/connect', { method: 'POST', body: JSON.stringify({ file, holder, provider, mode, nonce }) });
            setStarted(s);
            if (s.kind === 'plaid-link') {
                await loadScript(SIGN_IN_SCRIPTS.plaid);
                globalThis.Plaid.create({ token: s.linkToken, onSuccess: publicToken => void complete(s.ticket, { publicToken }), onExit: err => { if (err) setError(err.display_message ?? err.error_message ?? err.error_code); } }).open();
            }
            else if (s.kind === 'teller-connect') {
                await loadScript(SIGN_IN_SCRIPTS.teller);
                globalThis.TellerConnect.setup({ applicationId: s.applicationId, environment: s.environment, products: ['balance', 'transactions'], onSuccess: e => void complete(s.ticket, { accessToken: e.accessToken, enrollment: e.enrollment?.id }), onFailure: f => setError(f?.message ?? String(f?.type ?? '')) }).open();
            }
            else if (s.kind === 'stripe-financial-connections') {
                if (!s.publishableKey) return setError(l10n('workbench.ui.money-no-stripe-key', 'Stripe\'s window needs the platform\'s publishable key, which is not set on this platform.'));
                await loadScript(SIGN_IN_SCRIPTS.stripe);
                const r = await globalThis.Stripe(s.publishableKey).collectFinancialConnectionsAccounts({ clientSecret: s.clientSecret });
                if (r.error) setError(r.error.message);
                else if (!(r.financialConnectionsSession?.accounts ?? []).length) setSaid(l10n('workbench.ui.money-no-account-chosen', 'No account was chosen in Stripe\'s window.'));
                else await complete(s.ticket, {});
            }
        }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
    };
    const used = new Set((doc.connections ?? []).map(c => c.id));
    const idFor = () => { const base = provider.replace(/[^a-z0-9]+/g, '-').slice(0, 20); let id = base, n = 2; while (used.has(id)) id = `${base}-${n++}`; return id; };
    return h('div', { className: 'flex max-w-xl flex-col gap-3', 'data-money-connect-form': '' },
        h(Field, { label: l10n('workbench.ui.money-provider', 'Connect through') }, h('select', { className: input, value: provider, disabled: !!started || busy, onChange: e => setProvider(e.target.value), 'data-field': 'provider' }, choices.map(c => h('option', { key: c.id, value: c.id }, c.label)))),
        h(Field, { label: l10n('workbench.ui.money-mode', 'Money') }, h('select', { className: input, value: mode, disabled: !!started || busy, onChange: e => setMode(e.target.value), 'data-field': 'mode' },
            p.sandbox ? h('option', { value: 'sandbox' }, l10n('workbench.ui.money-mode-sandbox', 'Test mode: no real money')) : null,
            h('option', { value: 'live' }, l10n('workbench.ui.money-mode-live', 'Real money')))),
        h(Muted, null, p.rails.length ? l10n('workbench.ui.money-provider-sends', '{provider} reads balances and transactions and can send {rails}.', { provider: p.label, rails: p.rails.join(', ').toUpperCase() })
            : l10n('workbench.ui.money-provider-reads', '{provider} reads balances and transactions only.', { provider: p.label })),
        p.connect === 'address' ? h(Field, { label: l10n('workbench.ui.money-wallet-address', 'The wallet\'s public address (Solana); nothing to sign in to') }, h('input', { className: input, value: address, onChange: e => setAddress(e.target.value), 'data-field': 'address' })) : null,
        !started ? h('div', null, h('button', { type: 'button', className: primary, disabled: busy, onClick: start, 'data-money-connect-go': '' }, l10n('workbench.ui.money-connect', 'Connect'))) : null,
        started?.kind === 'api-key' ? h(Field, { label: l10n('workbench.ui.money-token', '{provider} API token (kept encrypted by the platform, never in this file)', { provider: p.label }) }, h('input', { className: input, type: 'password', autoComplete: 'off', value: secret, onChange: e => setSecret(e.target.value), 'data-field': 'token' })) : null,
        started?.kind === 'api-key' && !accounts ? h('div', null, h('button', { type: 'button', className: primary, disabled: busy || !secret, onClick: () => complete(started.ticket, { token: secret }), 'data-money-connect-finish': '' }, l10n('workbench.ui.money-connect-finish', 'Finish connecting'))) : null,
        said && !accounts ? h(Muted, null, said) : null,
        accounts ? h('div', { className: 'flex flex-col gap-2', 'data-money-connect-accounts': '' },
            h(Muted, null, l10n('workbench.ui.money-which-account', 'Connected to {provider}. Which of its accounts is this one?', { provider: p.label })),
            (accounts.accounts ?? []).length ? h('ul', null, accounts.accounts.map(a => h(Row, { key: a.id, data: { 'data-money-provider-account': a.id } },
                h('span', { className: 'text-text-strong' }, a.name), h('span', { className: 'text-muted' }, [a.kind, a.last4 ? `··${a.last4}` : null, a.currency].filter(Boolean).join(' · ')),
                h('button', { type: 'button', className: `${small} ml-auto`, onClick: () => onConnected({ id: idFor(), provider, account: a.id, ...(mode === 'sandbox' ? { mode } : {}) }), 'data-money-use-account': a.id }, l10n('workbench.ui.money-this-one', 'This one')))))
                : h(Muted, null, l10n('workbench.ui.money-no-accounts', 'The sign-in reaches no account.'))) : null);
}

/**
 * Add a payee: the payees each connection's provider already holds (`POST /money/payees`: Mercury's recipients,
 * Increase's external accounts and the holder's other accounts, Brex vendors, Stripe Treasury's customers' bank
 * accounts), each by the provider's own id; the chosen one is written into the file as `<Counterparty>` with its
 * `<At connection recipient>`. A payee is made on the provider's page (`makeAt`), never from bank numbers typed here.
 */
function AddPayee({ doc, file, onAdd }) {
    const sending = (doc.connections ?? []).filter(c => MONEY_PROVIDERS[c.provider]?.rails.length);
    const [found, setFound] = useState(null), [busy, setBusy] = useState(false);
    useEffect(() => {
        let alive = true;
        void Promise.all(sending.map(c => moneyCall('/money/payees', { method: 'POST', body: JSON.stringify({ file, connection: c.id }) })
            .then(r => ({ connection: c.id, label: MONEY_PROVIDERS[c.provider].label, makeAt: r.makeAt, payees: r.payees ?? [] }), e => ({ connection: c.id, label: MONEY_PROVIDERS[c.provider].label, error: e.message, payees: [] }))))
            .then(lists => alive && setFound(lists));
        return () => { alive = false; };
    }, [file, doc]);
    if (!sending.length) return h(Muted, null, l10n('workbench.ui.money-payees-no-sender', 'None of this account\'s connections sends money, so it has no payees to add.'));
    if (!found) return h(Muted, null, l10n('workbench.ui.reading', 'Reading…'));
    const used = new Set((doc.counterparties ?? []).map(c => c.id));
    const idOf = name => { const base = String(name).toLowerCase().replace(/\(.*\)/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'payee'; let id = base, n = 2; while (used.has(id)) id = `${base}-${n++}`; return id; };
    return h('div', { className: 'flex flex-col gap-3', 'data-money-bank-payees': '' }, found.map(list => h('div', { key: list.connection, className: 'flex flex-col gap-1' },
        h(Muted, null, l10n('workbench.ui.money-payees-at', 'At {provider}, through {connection}', { provider: list.label, connection: list.connection })),
        list.error ? h(Problem, null, list.error) : null,
        h('ul', null, list.payees.map(r => h(Row, { key: r.id, data: { 'data-money-bank-payee': r.id } },
            h('span', { className: 'text-text-strong' }, r.name), r.rails ? h('span', { className: 'text-muted text-xs' }, r.rails.join(', ').toUpperCase()) : null,
            r.inFile ? h('span', { className: 'text-muted ml-auto text-xs' }, l10n('workbench.ui.money-payee-in-file', 'In this account as {id}', { id: r.inFile }))
                : h('button', { type: 'button', className: `${small} ml-auto`, disabled: busy, onClick: async () => { setBusy(true); try { await onAdd({ id: idOf(r.name), name: r.name, at: [{ connection: list.connection, recipient: r.id }] }); } finally { setBusy(false); } }, 'data-money-add-payee': r.id }, l10n('workbench.ui.money-add-payee', 'Add'))))),
        list.makeAt ? h('a', { href: list.makeAt, target: '_blank', rel: 'noopener', className: 'text-accent text-xs hover:underline', 'data-money-make-payee': list.connection }, l10n('workbench.ui.money-make-payee-at', 'Make a new payee on {provider}\'s page, then come back here', { provider: list.label })) : null)));
}

/**
 * The bank's settings for one connection (`POST /money/settings`): read with no value, changed with one, only the names
 * the provider has (money-view.js settingsChoices). A change needs a grant whose `settings` names it; the platform's
 * refusal is shown as its own sentence.
 */
function Settings({ doc, file, choice, onChanged }) {
    const [read, setRead] = useState(null), [busy, setBusy] = useState(false), [said, setSaid] = useState(null), [name, setName] = useState(''), [limits, setLimits] = useState({});
    const ask = useCallback(() => moneyCall('/money/settings', { method: 'POST', body: JSON.stringify({ file, connection: choice.connection }) }).then(r => { setRead(r.settings ?? {}); if (typeof r.settings?.['account-name'] === 'string') setName(r.settings['account-name']); }, e => setSaid(e.message)), [file, choice.connection]);
    useEffect(() => { void ask(); }, [ask]);
    const set = async (setting, value) => {
        setBusy(true); setSaid(null);
        try { await moneyCall('/money/settings', { method: 'POST', body: JSON.stringify({ file, connection: choice.connection, name: setting, value }) }); await ask(); onChanged?.(); }
        catch (e) { setSaid(l10n('workbench.ui.money-setting-refused', 'Not changed: {why}', { why: e.message })); }
        finally { setBusy(false); }
    };
    const words = SETTING_WORDS();
    if (!read) return h('div', { 'data-money-settings': choice.connection }, said ? h(Problem, null, said) : h(Muted, null, l10n('workbench.ui.reading', 'Reading…')));
    return h('div', { className: 'flex flex-col gap-3', 'data-money-settings': choice.connection },
        h(Muted, null, l10n('workbench.ui.money-settings-of', '{provider}, through {connection}', { provider: choice.label, connection: choice.connection })),
        choice.settings.includes('account-name') ? h('div', { className: 'flex flex-wrap items-end gap-2' },
            h(Field, { label: words['account-name'] }, h('input', { className: input, value: name, maxLength: 200, onChange: e => setName(e.target.value), 'data-field': 'account-name' })),
            h('button', { type: 'button', className: small, disabled: busy || !name.trim(), onClick: () => set('account-name', name.trim()), 'data-money-set': 'account-name' }, l10n('workbench.ui.money-setting-save', 'Change it at the bank'))) : null,
        choice.settings.includes('features') ? h('ul', null, Object.entries(read.features ?? {}).map(([feature, v]) => h(Row, { key: feature, data: { 'data-money-feature': feature } },
            h('span', { className: 'text-text-strong' }, feature), h('span', { className: 'text-muted text-xs' }, v.status ?? ''),
            h('button', { type: 'button', className: `${small} ml-auto`, disabled: busy, onClick: () => set('features', { feature, requested: !v.requested }) }, v.requested ? l10n('workbench.ui.money-feature-off', 'Ask to turn it off') : l10n('workbench.ui.money-feature-on', 'Ask to turn it on'))))) : null,
        choice.settings.some(x => x === 'card-lock' || x === 'card-limit') ? h('ul', null, (read.cards ?? []).map(card => h(Row, { key: card.id, data: { 'data-money-card': card.id } },
            h('span', { className: 'text-text-strong' }, card.name || card.id), card.last4 ? h('span', { className: 'text-muted' }, `··${card.last4}`) : null, h('span', { className: 'text-muted text-xs' }, card.status ?? ''),
            choice.settings.includes('card-lock') ? h('button', { type: 'button', className: small, disabled: busy, onClick: () => set('card-lock', { card: card.id, locked: card.status !== 'LOCKED' }) }, card.status === 'LOCKED' ? l10n('workbench.ui.money-card-unlock', 'Unlock') : l10n('workbench.ui.money-card-lock', 'Lock')) : null,
            choice.settings.includes('card-limit') ? h('span', { className: 'ml-auto flex items-center gap-1' },
                h('input', { className: input, inputMode: 'decimal', 'aria-label': l10n('workbench.ui.money-card-limit-of', 'Monthly limit of {card}', { card: card.name || card.id }), value: limits[card.id] ?? '', onChange: e => setLimits(x => ({ ...x, [card.id]: e.target.value })) }),
                h('button', { type: 'button', className: small, disabled: busy || !limits[card.id], onClick: () => { try { void set('card-limit', cardLimitValue(card.id, limits[card.id], doc.currency ?? 'USD')); } catch { setSaid(l10n('workbench.ui.money-card-limit-amount', 'A limit is an amount of 0 or more with at most the currency\'s cents')); } } }, l10n('workbench.ui.money-card-limit-set', 'Set the monthly limit'))) : null)))
            : null,
        h(Problem, null, said));
}

/** Who may move money: the grants that cover this file, and the form a person makes one with. */
function Grants({ doc, file, grants, onChange, setError }) {
    const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
    const [f, setF] = useState({ principal: '', rails: [], counterparties: [], settings: [], maxTransfer: '', perDay: '', perMonth: '', perDayCount: '5', hours: '' });
    const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
    const toggle = (k, v) => setF(x => ({ ...x, [k]: x[k].includes(v) ? x[k].filter(y => y !== v) : [...x[k], v] }));
    const rails = [...new Set((doc.connections ?? []).flatMap(c => MONEY_PROVIDERS[c.provider]?.rails ?? []))];
    const make = async () => {
        setBusy(true); setError(null);
        try { await moneyCall('/accounts/me/standing-grants', { method: 'POST', body: JSON.stringify(moneyGrantBody(f, { file, currency: doc.currency ?? 'USD' })) }); setOpen(false); await onChange(); }
        catch (e) { setError(grantProblem(e)); }
        finally { setBusy(false); }
    };
    const revoke = async g => { try { await moneyCall(`/standing-grants/${encodeURIComponent(g.id)}`, { method: 'DELETE' }); await onChange(); } catch (e) { setError(e.message); } };
    return h(Block, { title: l10n('workbench.ui.money-who-may-move', 'Who may move money'), data: { 'data-money-section': 'grants' }, action: h(Tool, { glyph: Icons.Plus, label: l10n('workbench.ui.money-make-grant', 'Let someone move money'), onClick: () => setOpen(o => !o), data: { 'data-money-grant-open': '' } }) },
        grants.length ? h('ul', null, grants.map(g => { const s = boundsSummary(g.bounds); return h(Row, { key: g.id, data: { 'data-money-grant': g.principal } },
            h('span', { className: 'text-text-strong font-medium' }, g.principal),
            h('span', { className: 'text-text-soft' }, l10n('workbench.ui.money-grant-bounds', 'Up to {max} a transfer, {day} a day, {month} a month, {count} transfers a day; {rails} to {payees}', { max: s.maxTransfer, day: s.perDay, month: s.perMonth, count: s.perDayCount, rails: s.rails.join(', ').toUpperCase(), payees: s.counterparties.join(', ') })),
            h('span', { className: 'ml-auto' }, h(Tool, { glyph: Icons.Trash, label: l10n('workbench.ui.money-revoke', 'Revoke'), onClick: () => revoke(g) }))); }))
            : h(Muted, null, l10n('workbench.ui.money-no-grant', 'No one may move money from this account yet. A person makes the first grant, for themselves or for an agent.')),
        open ? h('div', { className: 'flex max-w-xl flex-col gap-3', 'data-money-grant-form': '' },
            h(Field, { label: l10n('workbench.ui.money-grant-principal', 'Who (person:<id> or agent:<id>)') }, h('input', { className: input, value: f.principal, onChange: set('principal'), 'data-field': 'principal' })),
            h('fieldset', { className: 'flex flex-wrap gap-3 text-xs' }, h('legend', { className: 'text-muted pb-1' }, l10n('workbench.ui.money-grant-ways', 'Ways to send')),
                rails.length ? rails.map(r => h('label', { key: r, className: 'flex items-center gap-1' }, h('input', { type: 'checkbox', checked: f.rails.includes(r), onChange: () => toggle('rails', r), 'data-rail': r }), r.toUpperCase()))
                    : h(Muted, null, l10n('workbench.ui.money-no-rail', 'No connection of this account sends money: connect one that does.'))),
            h('fieldset', { className: 'flex flex-wrap gap-3 text-xs' }, h('legend', { className: 'text-muted pb-1' }, l10n('workbench.ui.money-grant-payees-label', 'To these payees')),
                (doc.counterparties ?? []).length ? doc.counterparties.map(c => h('label', { key: c.id, className: 'flex items-center gap-1' }, h('input', { type: 'checkbox', checked: f.counterparties.includes(c.id), onChange: () => toggle('counterparties', c.id), 'data-payee': c.id }), c.name))
                    : h(Muted, null, l10n('workbench.ui.money-no-payee', 'The account names no payee yet.'))),
            h('div', { className: 'grid grid-cols-2 gap-3 sm:grid-cols-4' },
                h(Field, { label: l10n('workbench.ui.money-grant-max', 'Most a transfer') }, h('input', { className: input, inputMode: 'decimal', value: f.maxTransfer, onChange: set('maxTransfer'), 'data-field': 'maxTransfer' })),
                h(Field, { label: l10n('workbench.ui.money-grant-day', 'Most a day') }, h('input', { className: input, inputMode: 'decimal', value: f.perDay, onChange: set('perDay'), 'data-field': 'perDay' })),
                h(Field, { label: l10n('workbench.ui.money-grant-month', 'Most a month') }, h('input', { className: input, inputMode: 'decimal', value: f.perMonth, onChange: set('perMonth'), 'data-field': 'perMonth' })),
                h(Field, { label: l10n('workbench.ui.money-grant-count-label', 'Transfers a day') }, h('input', { className: input, inputMode: 'numeric', value: f.perDayCount, onChange: set('perDayCount'), 'data-field': 'perDayCount' }))),
            grantableSettings(doc).length ? h('fieldset', { className: 'flex flex-wrap gap-3 text-xs' }, h('legend', { className: 'text-muted pb-1' }, l10n('workbench.ui.money-grant-settings', 'Settings it may change (optional)')),
                grantableSettings(doc).map(x => h('label', { key: x, className: 'flex items-center gap-1' }, h('input', { type: 'checkbox', checked: (f.settings ?? []).includes(x), onChange: () => toggle('settings', x), 'data-setting': x }), SETTING_WORDS()[x] ?? x))) : null,
            h(Field, { label: l10n('workbench.ui.money-grant-hours-label', 'For how many hours (empty: until revoked)') }, h('input', { className: input, inputMode: 'numeric', value: f.hours, onChange: set('hours'), 'data-field': 'hours' })),
            h('div', null, h('button', { type: 'button', className: primary, disabled: busy, onClick: make, 'data-money-grant-make': '' }, l10n('workbench.ui.money-grant-make', 'Make the grant')))) : null);
}

/** Send money: only the payees and ways a grant allows here; the grant's own bound is checked before the send. */
function Send({ doc, file, grants, transfers, onSent }) {
    const choices = useMemo(() => sendChoices(doc, grants), [doc, grants]);
    const [to, setTo] = useState(choices[0]?.id ?? ''), [route, setRoute] = useState(0), [amount, setAmount] = useState(''), [memo, setMemo] = useState(''), [busy, setBusy] = useState(false), [refusal, setRefusal] = useState(null);
    // One key for this form's transfer: a second press of Send is the same transfer, never a second one.
    const [key, setKey] = useState(() => `app:${crypto.randomUUID()}`);
    if (!choices.length) return h(Muted, null, l10n('workbench.ui.money-send-none', 'No grant lets anyone send from this account to a payee it can reach. Make a grant first.'));
    const payee = choices.find(c => c.id === to) ?? choices[0], r = payee.routes[route] ?? payee.routes[0];
    const go = async () => {
        setRefusal(null);
        const grant = grants.find(g => g.bounds.counterparties.includes(payee.id) && g.bounds.rails.includes(r.rail));
        const on = new Date().toISOString().slice(0, 10);
        const why = sendRefusal(grant, { file, rail: r.rail, counterparty: payee.id, amount, currency: doc.currency ?? 'USD', sums: transferSums(transfers, { on, by: grant.principal }) });
        if (why) return setRefusal(why.code === 'amount' ? l10n('workbench.ui.money-send-amount', 'The amount is a number above 0 with at most the currency\'s cents') : l10n('workbench.ui.money-send-refused', 'The grant does not allow it: {why}', { why: why.sentence }));
        setBusy(true);
        try {
            await moneyCall('/money/transfers', { method: 'POST', body: JSON.stringify(transferBody({ connection: r.connection, to: payee.id, amount, rail: r.rail, memo, key }, { file, currency: doc.currency ?? 'USD' })) });
            setKey(`app:${crypto.randomUUID()}`); setAmount(''); setMemo('');
            await onSent();
        }
        catch (e) { setRefusal(l10n('workbench.ui.money-send-refused-platform', 'Not sent: {why}', { why: e.message })); }
        finally { setBusy(false); }
    };
    return h('div', { className: 'flex max-w-xl flex-col gap-3', 'data-money-send-form': '' },
        h(Field, { label: l10n('workbench.ui.money-send-to', 'To') }, h('select', { className: input, value: payee.id, onChange: e => { setTo(e.target.value); setRoute(0); }, 'data-field': 'to' }, choices.map(c => h('option', { key: c.id, value: c.id }, c.name)))),
        h(Field, { label: l10n('workbench.ui.money-send-way', 'Way') }, h('select', { className: input, value: String(route), onChange: e => setRoute(+e.target.value), 'data-field': 'rail' }, payee.routes.map((x, i) => h('option', { key: i, value: String(i) }, l10n('workbench.ui.touppercase-connection-value', '{toUpperCase} · {connection}{value}', { toUpperCase: x.rail.toUpperCase(), connection: x.connection, value: x.sandbox ? l10n('workbench.ui.l10n', ' · {l10n}', { l10n: l10n('workbench.ui.money-test-mode', 'Test mode') }) : '' }))))),
        h(Field, { label: l10n('workbench.ui.money-send-amount-label', 'Amount ({currency})', { currency: doc.currency ?? 'USD' }) }, h('input', { className: input, inputMode: 'decimal', value: amount, onChange: e => setAmount(e.target.value), 'data-field': 'amount' })),
        h(Field, { label: l10n('workbench.ui.money-send-memo', 'Memo') }, h('input', { className: input, value: memo, maxLength: 140, onChange: e => setMemo(e.target.value), 'data-field': 'memo' })),
        h(Problem, null, refusal),
        h('div', null, h('button', { type: 'button', className: primary, disabled: busy || !amount, onClick: go, 'data-money-send-go': '' }, l10n('workbench.ui.money-send', 'Send'))),
        h(Muted, null, l10n('workbench.ui.money-send-once', 'Sent once. If the bank does not answer, the transfer reads "unknown" until its state is read: it is never sent again by itself.')));
}

/**
 * Reconcile: the entries money.js `reconcile` would append, computed here from the journal and the lines on view, shown
 * first; `POST /money/reconcile` writes them when the person says so (the platform computes them again from the same
 * records and appends to exactly the journal it read).
 */
function Reconcile({ doc, view, readJournal, file, onDone, setError }) {
    const [plan, setPlan] = useState(null), [busy, setBusy] = useState(false);
    useEffect(() => {
        let alive = true;
        void (async () => {
            const text = (await readJournal(doc.books)) ?? '';
            const live = (doc.connections ?? []).filter(c => c.mode !== 'sandbox'), conns = new Set((live.length ? live : doc.connections ?? []).map(c => c.id));
            const lines = (view?.transactions ?? []).filter(t => conns.has(t.connection));
            const balance = Object.entries(view?.balances ?? {}).filter(([id]) => conns.has(id)).map(([, b]) => b).sort((a, b) => String(b.asOf).localeCompare(String(a.asOf)))[0] ?? null;
            try { const p = reconcile(text, lines, { ledger: doc.ledger, balance }); if (alive) setPlan(p); }
            catch (e) { if (alive) setError(e.message); }
        })();
        return () => { alive = false; };
    }, [doc, view, readJournal, setError]);
    if (!plan) return h(Muted, null, l10n('workbench.ui.reading', 'Reading…'));
    const write = async () => { setBusy(true); setError(null); try { await moneyCall('/money/reconcile', { method: 'POST', body: JSON.stringify({ file }) }); await onDone(); } catch (e) { setError(e.message); } finally { setBusy(false); } };
    return h('div', { className: 'flex flex-col gap-3', 'data-money-reconcile': '' },
        plan.entries.length ? h('pre', { className: 'bg-panel-2 max-h-72 overflow-auto rounded p-3 text-xs', 'data-money-entries': plan.entries.length }, plan.entries.map(e => e.text).join('\n'))
            : h(Muted, null, l10n('workbench.ui.money-reconcile-nothing', 'The books already hold every posted line.')),
        plan.disagreement ? h('p', { className: 'text-warn text-sm', 'data-money-disagreement': '' }, l10n('workbench.ui.money-reconcile-disagree', 'The books say {books} on {on} and the bank says {bank}: {difference} apart. Nothing is forced; find the missing line first.', { books: plan.disagreement.books, on: plan.disagreement.on, bank: plan.disagreement.institution, difference: plan.disagreement.difference }))
            : plan.assertion ? h(Muted, null, l10n('workbench.ui.money-reconcile-agrees', 'The books will agree with the bank\'s balance, and say so.')) : null,
        plan.pending.length ? h(Muted, null, l10n('workbench.ui.money-reconcile-pending', '{n, plural, one {# pending line waits} other {# pending lines wait}}: only posted lines are booked.', { n: plan.pending.length })) : null,
        plan.entries.length || plan.assertion ? h('div', null, h('button', { type: 'button', className: primary, disabled: busy, onClick: write, 'data-money-reconcile-write': '' }, l10n('workbench.ui.money-reconcile-write', 'Write these into the books'))) : null);
}

// ── the app ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A money account on this computer (`local://…`): the platform reads a bank and writes what it says beside the file,
 * and the hourly recurring payments run there, so the account belongs in the holder's Drive; a file here would need
 * this computer to be on for each of them (AGENTS.md: no feature may need a person's own computer). The pane shows the
 * file, says so, and moves it to the Drive (the shell's copy, then this file to its Trash).
 */
function OnThisComputer({ file, setError }) {
    const bridge = useWorkbenchBridge(), move = bridge?.live().services?.moveToDrive;
    const [busy, setBusy] = useState(false);
    return h(Block, { title: l10n('workbench.ui.money-on-this-computer', 'On this computer'), data: { 'data-money-section': 'local' } },
        h(Muted, null, l10n('workbench.ui.money-local-why', 'This account is a file on this computer. Its bank is read, its transfers are sent and its records are kept only for an account in your Drive, so that none of it waits for this computer to be on.')),
        move ? h('div', null, h('button', { type: 'button', className: primary, disabled: busy, onClick: async () => { setBusy(true); try { await move(file); } catch (e) { setError(e.message); } finally { setBusy(false); } }, 'data-money-move-to-drive': '' }, l10n('workbench.ui.money-move-to-drive', 'Move it to your Drive'))) : null);
}

export default function MoneyApp(props) {
    const [state, setState] = useState(null), [tick, setTick] = useState(0), [panel, setPanel] = useState(null), [error, setError] = useState(null), [busy, setBusy] = useState(false), [more, setMore] = useState(false);
    const refresh = useCallback(() => setTick(n => n + 1), []);
    useEffect(() => props.watchFile?.(refresh), [props.watchFile, refresh]);
    const file = props.untitled ? null : props.siblingAddress?.(fileName(props.fileName)) ?? props.fileName;
    useEffect(() => {
        let alive = true;
        void (async () => {
            const text = dec.decode(await props.source.read());
            if (!text.trim()) return alive && setState({ blank: true, text, declared: null });
            let declared;
            try { declared = await runCodeDocument(props.fileName, text); }
            catch (e) { return alive && setState({ error: e.message }); }
            const doc = declared?.doc;
            if (!doc || typeof doc !== 'object') return alive && setState({ error: l10n('workbench.ui.money-not-an-account', 'The code does not declare a money account') });
            if (alive) setState(s => ({ text, declared, doc, problems: validateMoneyAccount(doc), view: s?.view ?? null, grants: s?.grants ?? [] }));
            if (!file || !String(file).startsWith('cloud://')) return;
            // What the platform says: the view (balances, transactions, transfers, audit) and the grants that cover the file.
            const view = await moneyCall(`/money/view?file=${encodeURIComponent(file)}`).catch(e => ({ unreachable: e.message, status: e.status }));
            const listed = view.unreachable ? [] : await moneyCall('/accounts/me/standing-grants').then(r => r?.grants ?? [], () => []);
            if (alive) setState(s => ({ ...s, view, grants: moneyGrants(listed, file) }));
        })();
        return () => { alive = false; };
    }, [props.source, props.fileName, file, tick]);

    /** The account as `doc`, written into its code (the one write-back of documents in code). */
    const writeDoc = async doc => {
        const r = writeBackDocument('money', state.text ?? '', state.declared ?? null, doc, doc.name ?? l10n('workbench.ui.money-tools', 'Money account'));
        if (r.kind !== 'ok') throw Error(r.reason);
        if (props.source.write) await props.source.write(enc.encode(r.text));
        else await props.onSave?.(enc.encode(r.text), 'text/plain');
        refresh();
    };
    const openCode = () => props.onOpenPart?.(props.fileName, 'code');
    const readJournal = useCallback(async ref => { const b = await props.readSibling?.(ref); return b ? dec.decode(b) : null; }, [props.readSibling]);
    if (state === null) return h('p', { className: 'text-muted p-4 text-sm' }, l10n('workbench.ui.reading', 'Reading…'));
    if (state.blank) return h('div', { className: 'mx-auto max-w-3xl px-6 py-6', 'data-money-app': 'blank' },
        h('h2', { className: 'text-text-strong pb-3 text-lg font-semibold' }, l10n('workbench.ui.money-new', 'A new money account')),
        h(Problem, null, error),
        h(Describe, { busy, initial: { name: props.untitled ? '' : fileName(props.fileName).replace(/\.money\.[a-z]+$/i, '') }, onSave: async f => { setBusy(true); setError(null); try { await writeDoc(described(f)); } catch (e) { setError(e.message); } finally { setBusy(false); } } }));
    if (state.error) return h('div', { className: 'p-4' }, h('p', { role: 'alert', className: 'text-bad pb-2 text-sm' }, l10n('workbench.ui.money-does-not-read', 'This money account does not read: {message}', { message: state.error })), h(Tool, { glyph: Icons.Code, label: l10n('workbench.ui.open-the-code', 'Open the code'), onClick: openCode }));

    const { doc, view, grants, problems } = state;
    const head = accountHeader(doc), kinds = KIND_WORDS(), states = STATE_WORDS(), conWords = CONNECTION_WORDS();
    const platform = view && !view.unreachable ? view : null;
    const balances = balanceRows(doc, platform?.balances ?? {}), txs = transactionRows(platform?.transactions ?? []), transfers = transferRows(platform?.transfers ?? []);
    const conns = connectionRows(doc, platform ? platform.connections ?? [] : null);
    const attention = transfers.filter(t => t.look.attention <= 1);
    const counterparty = id => doc.counterparties?.find(c => c.id === id)?.name ?? id;
    const toggle = id => setPanel(p => (p === id ? null : id));
    const sync = async () => { setBusy(true); setError(null); try { await moneyCall('/money/sync', { method: 'POST', body: JSON.stringify({ file }) }); refresh(); } catch (e) { setError(e.message); } finally { setBusy(false); } };
    const connected = async made => { try { await writeDoc({ ...doc, connections: [...(doc.connections ?? []), made] }); setPanel(null); } catch (e) { setError(e.message); } };
    const cancel = async t => { try { await moneyCall(`/money/transfers/${encodeURIComponent(t.id)}/cancel`, { method: 'POST' }); refresh(); } catch (e) { setError(e.message); } };
    const readState = async t => { try { await moneyCall(`/money/transfers/${encodeURIComponent(t.id)}/state`, { method: 'POST' }); refresh(); } catch (e) { setError(e.message); } };
    const transferLine = t => h(Row, { key: t.id, data: { 'data-money-transfer': t.id, 'data-state': t.look.state, 'data-done': String(t.look.done) } },
        h('span', { className: 'text-text-strong tabular-nums' }, amountWords(t.amount, t.currency ?? doc.currency)),
        h('span', null, l10n('workbench.ui.money-to-by', 'To {to} by {rail}', { to: counterparty(t.to), rail: String(t.rail ?? '').toUpperCase() })),
        h(Pill, { tone: TONE[t.look.tone] }, states[t.look.state]),
        t.mode === 'sandbox' ? h(Pill, { tone: 'warn' }, l10n('workbench.ui.money-test-mode', 'Test mode')) : null,
        t.look.approveAt ? h('span', { className: 'text-warn text-xs', 'data-money-approve-at': '' }, l10n('workbench.ui.money-approve-at', 'Approve it at {where}', { where: t.look.approveAt })) : null,
        t.look.state === 'refused' || t.look.state === 'returned' ? h('span', { className: 'text-text-soft text-xs' }, t.why ?? '') : null,
        h('span', { className: 'text-muted ml-auto text-xs' }, l10n('workbench.ui.money-sent-by-at', '{by} · {at}', { by: t.by ?? l10n('workbench.ui.unknown', 'Unknown'), at: when(t.recordedAt) })),
        t.look.state === 'unknown' ? h('button', { type: 'button', className: small, onClick: () => readState(t), 'data-money-read-state': '' }, l10n('workbench.ui.money-read-state', 'Ask the bank')) : null,
        t.look.canCancel ? h('button', { type: 'button', className: small, onClick: () => cancel(t) }, l10n('workbench.ui.money-cancel', 'Cancel')) : null);
    const menuItem = (label, onClick, data = {}) => h('button', { type: 'button', role: 'menuitem', className: 'hover:bg-panel-2 px-3 py-1.5 text-left', onClick, ...data }, label);

    return h('div', { className: 'h-full overflow-auto', 'data-money-app': doc.name ?? '' },
        h('div', { className: 'mx-auto flex max-w-4xl flex-col gap-8 px-6 py-6 text-sm' },
            h('header', { className: 'flex flex-wrap items-start gap-3' },
                h('div', { className: 'min-w-0 flex-1' },
                    h('h2', { className: 'text-text-strong truncate text-xl font-semibold', 'data-money-name': '' }, doc.name),
                    h('p', { className: 'text-text-soft' }, [doc.institution ?? l10n('workbench.ui.money-no-institution', 'No bank named'), kinds[doc.kind] ?? doc.kind, doc.last4 ? `··${doc.last4}` : null, doc.currency].filter(Boolean).join(' · ')),
                    head.testMode ? h('p', { className: 'pt-1', 'data-money-test-mode': '' }, h(Pill, { tone: 'warn' }, l10n('workbench.ui.money-test-mode-long', 'Test mode: no real money moves'))) : null,
                    head.mixed ? h(Muted, null, l10n('workbench.ui.money-mixed', 'Some connections are in test mode: their figures are marked and never added to real ones.')) : null),
                h('div', { className: 'relative flex items-center gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.money-tools', 'Money account') },
                    h(Tool, { glyph: Icons.Refresh, label: l10n('workbench.ui.money-sync', 'Sync with the bank'), onClick: sync, disabled: busy || head.notConnected || !platform, data: { 'data-money-sync': '' } }),
                    h(Tool, { glyph: Icons.Send, label: l10n('workbench.ui.money-send-money', 'Send money'), onClick: () => toggle('send'), disabled: !platform, data: { 'data-money-send': '' } }),
                    h(Tool, { glyph: Icons.Sheet, label: l10n('workbench.ui.money-reconcile', 'Reconcile into the books'), onClick: () => toggle('reconcile'), disabled: !doc.ledger || !doc.books || !platform, data: { 'data-money-reconcile-open': '' } }),
                    h(Tool, { glyph: Icons.More, label: l10n('workbench.ui.more', 'More'), onClick: () => setMore(m => !m), data: { 'data-money-more': '' } }),
                    more ? h('div', { role: 'menu', className: 'bg-panel border-line absolute right-0 top-9 z-10 flex min-w-48 flex-col rounded border py-1 shadow-lg', onClick: () => setMore(false) },
                        platform ? menuItem(l10n('workbench.ui.money-connect-bank', 'Connect a bank…'), () => toggle('connect'), { 'data-money-connect': '' }) : null,
                        platform && settingsChoices(doc).length ? menuItem(l10n('workbench.ui.money-bank-settings', 'Bank settings…'), () => toggle('settings'), { 'data-money-settings-open': '' }) : null,
                        menuItem(l10n('workbench.ui.money-who-may-move', 'Who may move money'), () => document.querySelector('[data-money-section="grants"]')?.scrollIntoView()),
                        menuItem(l10n('workbench.ui.open-the-code', 'Open the code'), openCode)) : null)),
            h(Problem, null, error),
            file && !String(file).startsWith('cloud://') ? h(OnThisComputer, { file, setError }) : null,
            problems.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs', 'data-money-problems': '' }, problems.map((p, i) => h('li', { key: i }, p))) : null,
            panel === 'connect' ? h(Block, { title: l10n('workbench.ui.money-connect-bank', 'Connect a bank…') }, h(Connect, { doc, file, holder: platform?.holder, onConnected: connected, setError })) : null,
            panel === 'settings' ? h(Block, { title: l10n('workbench.ui.money-bank-settings', 'Bank settings…') }, settingsChoices(doc).map(choice => h(Settings, { key: choice.connection, doc, file, choice, onChanged: refresh }))) : null,
            panel === 'send' ? h(Block, { title: l10n('workbench.ui.money-send-money', 'Send money') }, h(Send, { doc, file, grants, transfers, onSent: async () => { setPanel(null); refresh(); } })) : null,
            panel === 'reconcile' ? h(Block, { title: l10n('workbench.ui.money-reconcile', 'Reconcile into the books') }, h(Reconcile, { doc, view: platform, readJournal, file, onDone: async () => { setPanel(null); refresh(); }, setError })) : null,

            attention.length ? h(Block, { title: l10n('workbench.ui.money-needs-you', 'Needs you'), data: { 'data-money-section': 'attention' } }, h('ul', null, attention.map(transferLine))) : null,

            h(Block, { title: l10n('workbench.ui.money-balance', 'Balance'), data: { 'data-money-section': 'balances' } },
                balances.length ? h(Tiles, null, balances.map(b => h(Tile, { key: b.connection, label: b.sandbox ? l10n('workbench.ui.money-balance-test', '{provider} · test mode', { provider: MONEY_PROVIDERS[b.provider]?.label ?? b.provider }) : MONEY_PROVIDERS[b.provider]?.label ?? b.provider, value: amountWords(b.current, b.currency), tone: b.sandbox ? 'warn' : null,
                    note: [b.available !== null ? l10n('workbench.ui.money-available', '{amount} available', { amount: amountWords(b.available, b.currency) }) : null, l10n('workbench.ui.money-as-of', 'As of {when}', { when: when(b.asOf) })].filter(Boolean).join(' · '), data: { 'data-money-balance': b.connection } })))
                    : h(Empty, null, !platform ? l10n('workbench.ui.money-no-platform', 'Not connected here: the bank is asked only for a money account in your cloud Drive, with your platform account signed in. The file is enough to describe the account.')
                        : head.notConnected ? l10n('workbench.ui.money-not-connected-yet', 'Not connected: connect the bank to see its balance. The file is enough to describe the account.')
                            : l10n('workbench.ui.money-no-balance', 'No balance read yet: press Sync.'))),

            h(Block, { title: l10n('workbench.ui.money-transactions', 'Transactions'), data: { 'data-money-section': 'transactions' } },
                txs.length ? h('ul', null, txs.map(t => h(Row, { key: `${t.provider}:${t.id}`, data: { 'data-money-transaction': t.id, 'data-pending': String(t.pending) } },
                    h('span', { className: 'text-muted w-24 tabular-nums' }, t.posted ?? ''), h('span', { className: 'min-w-0 flex-1 truncate' }, t.description),
                    t.pending ? h(Pill, { tone: 'quiet' }, l10n('workbench.ui.money-state-pending', 'Pending')) : null,
                    h('span', { className: `tabular-nums ${String(t.amount).startsWith('-') ? '' : 'text-ok'}` }, amountWords(t.amount, t.currency)))))
                    : h(Empty, null, l10n('workbench.ui.money-no-transactions', 'No transactions read yet.'))),

            h(Block, { title: l10n('workbench.ui.money-transfers', 'Transfers'), data: { 'data-money-section': 'transfers' } },
                transfers.length ? h('ul', null, transfers.map(transferLine)) : h(Empty, null, l10n('workbench.ui.money-no-transfers', 'No transfers from this account.'))),

            (doc.recurring ?? []).length ? h(Block, { title: l10n('workbench.ui.money-recurring', 'Recurring payments'), data: { 'data-money-section': 'recurring' } }, h('ul', null, doc.recurring.map(r => h(Row, { key: r.id, data: { 'data-money-recurring': r.id } },
                h('span', { className: 'text-text-strong tabular-nums' }, `${r.amount} ${doc.currency ?? ''}`), h('span', null, l10n('workbench.ui.money-recurring-line', 'To {to} every {every}, by {rail}, made by {by} from {starts}', { to: counterparty(r.to), every: r.every, rail: r.rail.toUpperCase(), by: r.by, starts: r.starts })), r.memo ? h('span', { className: 'text-muted' }, r.memo) : null)))) : null,

            h(Block, { title: l10n('workbench.ui.money-payees', 'Payees'), data: { 'data-money-section': 'counterparties' }, action: platform && !head.notConnected ? h(Tool, { glyph: Icons.Plus, label: l10n('workbench.ui.money-add-payee-long', 'Add a payee the bank holds'), onClick: () => toggle('payee'), data: { 'data-money-payee-open': '' } }) : null },
                panel === 'payee' ? h(AddPayee, { doc, file, onAdd: async cp => { try { await writeDoc({ ...doc, counterparties: [...(doc.counterparties ?? []), cp] }); setPanel(null); } catch (e) { setError(e.message); } } }) : null,
                (doc.counterparties ?? []).length ? h('ul', null, doc.counterparties.map(c => h(Row, { key: c.id, data: { 'data-money-counterparty': c.id } }, h('span', { className: 'text-text-strong' }, c.name), c.kind ? h('span', { className: 'text-muted' }, c.kind) : null,
                    h('span', { className: 'text-muted ml-auto text-xs' }, c.file ? c.file : (c.at ?? []).map(a => a.connection).join(', ')))))
                    : h(Empty, null, l10n('workbench.ui.money-no-payees', 'No payees. A payee is made on the bank\'s own page; the file then names it with the bank\'s id.'))),

            h(Block, { title: l10n('workbench.ui.money-connections', 'Connections'), data: { 'data-money-section': 'connections' }, action: platform ? h(Tool, { glyph: Icons.Link, label: l10n('workbench.ui.money-connect-bank', 'Connect a bank…'), onClick: () => toggle('connect') }) : null },
                conns.length ? h('ul', null, conns.map(c => h(Row, { key: c.id, data: { 'data-money-connection': c.id, 'data-state': c.state } },
                    h('span', { className: 'text-text-strong' }, c.label), c.sandbox ? h(Pill, { tone: 'warn' }, l10n('workbench.ui.money-test-mode', 'Test mode')) : null,
                    h(Pill, { tone: c.state === 'connected' ? 'ok' : c.state === 'sign-in-ended' || c.state === 'refused' ? 'warn' : 'quiet' }, conWords[c.state]),
                    c.lastAnswered ? h('span', { className: 'text-muted text-xs' }, l10n('workbench.ui.money-last-answered', 'Last answered {when}', { when: when(c.lastAnswered) }))
                        : c.state === 'connected' ? h('span', { className: 'text-muted text-xs' }, l10n('workbench.ui.money-not-read-yet', 'Not read yet: press Sync')) : null,
                    c.state === 'refused' && c.error ? h('span', { className: 'text-warn text-xs' }, c.error) : null,
                    h('span', { className: 'text-muted ml-auto text-xs' }, c.rails.length ? c.rails.join(', ').toUpperCase() : l10n('workbench.ui.money-reads-only', 'Reads only')))))
                    : h(Empty, null, l10n('workbench.ui.money-not-connected-state', 'Not connected. Connect a bank to read balances and transactions, or keep the account as the file describes it.'))),

            platform ? h(Grants, { doc, file, grants, onChange: async () => refresh(), setError }) : null,

            h(Block, { title: l10n('workbench.ui.money-audit', 'Audit trail'), data: { 'data-money-section': 'audit' } },
                (platform?.audit ?? []).length ? h('ul', null, platform.audit.slice(0, 100).map((a, i) => h(Row, { key: i, data: { 'data-money-audit': a.act ?? '' } },
                    h('span', { className: 'text-muted w-40 text-xs' }, when(a.t)), h('span', { className: 'text-text-strong' }, a.act ?? ''), h('span', { className: 'text-text-soft' }, a.detail ?? a.why ?? ''), h('span', { className: 'text-muted ml-auto text-xs' }, a.by ?? ''))))
                    : h(Empty, null, l10n('workbench.ui.money-no-audit', 'Nothing has been done on this account yet.')))));
}
