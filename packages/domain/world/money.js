/**
 * MONEY ACCOUNTS (docs/financial-accounts.md, docs/formats.md § money accounts): a bank, card or brokerage account as a
 * file, `<name>.money.tsx`, in the Drive of the person or the org that holds it. Pure: no DOM, network, clock or
 * dependency. The api worker's drivers (`api-worker/src/money/drivers/<provider>.ts`) implement the provider interface;
 * this module holds what every part checks the same way:
 *
 *   the catalog         MONEY_KINDS, MONEY_PROVIDERS (each provider's capabilities), RAILS, TRANSFER_STATES
 *   the file            validateMoneyAccount: sentences, as validateFinance gives them
 *   a money grant       validateMoneyBounds, moneyBoundsRefusal (each bound refuses by name)
 *   a transfer          nextTransferState, replacementRefusal (a transfer is sent once; never resent)
 *   recurring payments  dueOccurrences (each occurrence is its own transfer, key `recurring:<id>:<period>`)
 *   the books           reconcile (journal entries tagged `; money: <provider>:<id>`, then a balance assertion)
 *   the overview        moneyOverview (balances by kind, cash, runway through company-finance.js)
 *
 * Amounts are decimal strings ("4200.00") in a file and whole minor units (BigInt, or a decimal string of them in a
 * record) everywhere else. Never a float: a float cannot hold every cent.
 */
import { accountType, addDays, balances, parseDate, parseJournal, validDate, weekday, ymd, SCALE } from './company.js';
import { NUMBER_KEYS, accountTotal, runway } from './company-finance.js';
import { address, parseAddress } from './addresses.js';
import { codeFile } from './catalogs.js';

// ── the catalog ────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a money account is. `payments` is a processor's balance; `wallet` is read only. */
export const MONEY_KINDS = Object.freeze(['checking', 'savings', 'money-market', 'card', 'loan', 'credit-line', 'brokerage', 'payments', 'wallet', 'other']);
/** Kinds whose balance is money the holder owes: the overview counts them as debt, never as cash. */
export const DEBT_KINDS = Object.freeze(['card', 'loan', 'credit-line']);
/** Kinds whose balance is cash. */
export const CASH_KINDS = Object.freeze(['checking', 'savings', 'money-market', 'payments']);
/** The ways a transfer moves. */
export const RAILS = Object.freeze(['ach', 'wire', 'book', 'rtp', 'check']);
/**
 * The states of one transfer. `recorded` is written before anything is sent. Only `settled` reads as done. `unknown`
 * means no answer reads (a lost reply, a timeout): it may have happened, it blocks a replacement, and only a read of
 * its state (`transferState`) clears it.
 */
export const TRANSFER_STATES = Object.freeze(['recorded', 'submitted', 'pending', 'settled', 'needs-approval', 'refused', 'returned', 'canceled', 'unknown']);
/** States after which nothing more happens to a transfer. */
export const FINAL_STATES = Object.freeze(['refused', 'returned', 'canceled']);
/** A connection's modes: a sandbox connection's records are a simulation and never count as real money. */
export const CONNECTION_MODES = Object.freeze(['live', 'sandbox']);
/** How often a recurring payment repeats. */
export const EVERY = Object.freeze(['week', 'month', 'quarter', 'year']);

/**
 * The providers, one interface (docs/financial-accounts.md § the providers). Per provider: `connect` is how a holder
 * signs in (`link`: the provider's own sheet; `oauth`; `token`: the holder's key pasted on our form; `connection`: a
 * connection that exists already; `address`: none, the file names a public address), `read` what it reads, `rails` the transfers it sends, `cancel` whether a transfer
 * may be canceled there, `settings` the settings it allows by name, `sandbox` whether it has a sandbox, and `service`
 * the fields of our own service accounts it needs (docs/services.md): only an app registration is ours. A call a
 * provider lacks is refused by name, never approximated. Each row says exactly what its api-worker driver does: a test
 * walks every row against the drivers (api-worker src/money/catalog.test.ts), so the two cannot drift.
 */
export const MONEY_PROVIDERS = Object.freeze({
    'stripe-financial-connections': Object.freeze({ label: 'Stripe Financial Connections', connect: 'link', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze([]), cancel: false, settings: Object.freeze([]), sandbox: true, service: Object.freeze([]) }),
    plaid: Object.freeze({ label: 'Plaid', connect: 'link', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze([]), cancel: false, settings: Object.freeze([]), sandbox: true, service: Object.freeze(['plaid.CLIENT_ID', 'plaid.SECRET']) }),
    'stripe-treasury': Object.freeze({ label: 'Stripe Treasury', connect: 'oauth', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze(['ach', 'wire', 'book']), cancel: true, settings: Object.freeze(['features']), sandbox: true, service: Object.freeze([]) }),
    increase: Object.freeze({ label: 'Increase', connect: 'oauth', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze(['ach', 'wire', 'rtp', 'book']), cancel: true, settings: Object.freeze(['account-name']), sandbox: true, service: Object.freeze(['increase.CLIENT_ID', 'increase.CLIENT_SECRET']) }),
    mercury: Object.freeze({ label: 'Mercury', connect: 'token', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze(['ach', 'wire', 'check', 'rtp', 'book']), cancel: false, settings: Object.freeze(['recipients']), sandbox: true, service: Object.freeze([]) }),
    brex: Object.freeze({ label: 'Brex', connect: 'oauth', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze(['ach', 'wire', 'check']), cancel: false, settings: Object.freeze(['card-lock', 'card-limit']), sandbox: false, service: Object.freeze(['brex.CLIENT_ID', 'brex.CLIENT_SECRET']) }),
    teller: Object.freeze({ label: 'Teller', connect: 'link', read: Object.freeze(['balances', 'transactions']), rails: Object.freeze([]), cancel: false, settings: Object.freeze([]), sandbox: true, service: Object.freeze(['teller.APPLICATION_ID']) }),
    // A wallet by its public address: no sign-in (`address`), its balance through the platform's chain RPC.
    chain: Object.freeze({ label: 'A Solana address', connect: 'address', read: Object.freeze(['balances']), rails: Object.freeze([]), cancel: false, settings: Object.freeze([]), sandbox: true, service: Object.freeze([]) }),
    venue: Object.freeze({ label: 'A trading venue', connect: 'connection', read: Object.freeze(['balances']), rails: Object.freeze([]), cancel: false, settings: Object.freeze([]), sandbox: true, service: Object.freeze([]) }),
});

// ── amounts ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** ISO 4217's minor digits where they are not 2, and SOL's (lamports, 9: a chain's own unit, not ISO 4217). */
const MINOR = { SOL: 9, BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0, BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3, CLF: 4, UYW: 4 };
/** How many digits a currency's minor unit has (2 unless ISO 4217 says otherwise). */
export const minorDigits = currency => MINOR[currency] ?? 2;
const DECIMAL = /^-?\d{1,15}(\.\d{1,4})?$/;
/** A decimal string ("4200.00") in whole minor units (420000n), or null when it is not one or has more digits than the currency's minor unit. */
export function toMinor(amount, currency) {
    if (typeof amount !== 'string' || !DECIMAL.test(amount)) return null;
    const neg = amount.startsWith('-'), [int, frac = ''] = amount.replace(/^-/, '').split('.'), digits = minorDigits(currency);
    if (frac.length > digits) return null;
    const q = BigInt(int) * 10n ** BigInt(digits) + BigInt(frac.padEnd(digits, '0') || '0');
    return neg ? -q : q;
}
/** Whole minor units (a BigInt, an integer or a decimal string of one) as a decimal string in the currency ("4200.00"). */
export function fromMinor(minor, currency) {
    const q = BigInt(minor), digits = minorDigits(currency), neg = q < 0n, abs = neg ? -q : q, one = 10n ** BigInt(digits);
    const frac = digits ? '.' + (abs % one).toString().padStart(digits, '0') : '';
    return `${neg ? '-' : ''}${abs / one}${frac}`;
}
const MINOR_TEXT = /^-?\d{1,20}$/;
const asMinor = x => typeof x === 'bigint' ? x : Number.isSafeInteger(x) ? BigInt(x) : typeof x === 'string' && MINOR_TEXT.test(x) ? BigInt(x) : null;

// ── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const optText = v => v === undefined || v === null || text(v);
const ACCOUNT = /^[^\s;][^;\t\r\n]*$/;
const CURRENCY = /^[A-Z]{3}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BY = /^(person|agent):[A-Za-z0-9._@-]{1,64}$/;
/** A key that names a secret: no file holds one (a sign-in is a connection of the holder, docs/services.md § connected accounts). */
const CREDENTIAL = /token|secret|password|passwd|passphrase|api[-_]?key|private[-_]?key|credential|cookie|otp|^pin$|^cvv$|^cvc$|^key$/i;
const MONEY_FILE = codeFile('\\.money', 'i');
const fields = {
    account: ['name', 'kind', 'institution', 'last4', 'currency', 'ledger', 'books', 'statements', 'opened', 'closed', 'holder', 'connections', 'counterparties', 'recurring'],
    connection: ['id', 'provider', 'account', 'mode'],
    counterparty: ['id', 'name', 'kind', 'file', 'at'],
    at: ['connection', 'recipient'],
    recurring: ['id', 'to', 'amount', 'rail', 'every', 'day', 'by', 'starts', 'ends', 'memo'],
};

/**
 * The problems with a money account's document (what `<MoneyAccount>` declares) as sentences; [] when it is sound.
 *
 *   { name, kind, institution?, last4?, currency?, ledger?, books?, statements?, opened?, closed?, holder?,
 *     connections: [{ id, provider, account, mode? }],
 *     counterparties: [{ id, name, kind?, file? | at: [{ connection, recipient }] }],
 *     recurring: [{ id, to, amount, rail, every, day?, by, starts, ends?, memo? }] }
 */
export function validateMoneyAccount(doc) {
    if (!plain(doc)) return ['a money account must be an object.'];
    const out = [];
    // A number or a secret is refused by name wherever it is put, before any other check of that element.
    const secrets = (x, at) => {
        for (const k of Object.keys(x)) {
            if (NUMBER_KEYS.includes(k)) out.push(`${at} names a ${k}: a money account holds no bank or card number. last4 is the most it says.`);
            else if (CREDENTIAL.test(k)) out.push(`${at} names a ${k}: a money account holds no credential. The sign-in is a connection of the holder.`);
        }
    };
    const unknown = (x, at, allowed) => { for (const k of Object.keys(x)) if (!allowed.includes(k) && !NUMBER_KEYS.includes(k) && !CREDENTIAL.test(k)) out.push(`${at} has no field ${k}.`); };
    secrets(doc, 'the account');
    unknown(doc, 'the account', fields.account);
    if (!text(doc.name)) out.push('the account needs a name.');
    if (!MONEY_KINDS.includes(doc.kind)) out.push(`the account kind must be one of ${MONEY_KINDS.join(', ')}.`);
    if (!optText(doc.institution)) out.push('the account institution must be text.');
    if (doc.last4 !== undefined && doc.last4 !== null && !(typeof doc.last4 === 'string' && /^\d{4}$/.test(doc.last4))) out.push('the account last4 must be the last four digits, and no more.');
    if (doc.currency !== undefined && doc.currency !== null && !CURRENCY.test(doc.currency)) out.push('the account currency must be a three-letter code.');
    if (doc.ledger !== undefined && doc.ledger !== null && !(text(doc.ledger) && ACCOUNT.test(doc.ledger))) out.push('the account ledger must be an account of the journal (Assets:Cash:Operating).');
    if (doc.ledger && !doc.books) out.push('the account names a ledger account: name the journal it is in (books).');
    for (const k of ['books', 'statements', 'holder']) if (!optText(doc[k])) out.push(`the account ${k} must be ${k === 'holder' ? 'text' : 'a ref'}.`);
    for (const k of ['opened', 'closed']) if (doc[k] !== undefined && doc[k] !== null && !validDate(doc[k])) out.push(`the account ${k} must be a date.`);
    if (validDate(doc.opened) && validDate(doc.closed) && doc.closed < doc.opened) out.push('the account closed before it opened.');
    const list = (k, check) => {
        if (doc[k] === undefined) return [];
        if (!Array.isArray(doc[k])) { out.push(`the account ${k} must be a list.`); return []; }
        const ids = new Set();
        doc[k].forEach((x, i) => {
            const at = `${k} ${i + 1}`;
            if (!plain(x)) return void out.push(`${at} must be an object.`);
            secrets(x, at);
            if (!ID.test(x.id ?? '')) out.push(`${at} needs an id (letters, digits, . _ -).`);
            else if (ids.has(x.id)) out.push(`${k} has two with the id ${x.id}.`);
            else ids.add(x.id);
            check(x, x.id && ID.test(x.id) ? `${at} (${x.id})` : at);
        });
        return doc[k].filter(plain);
    };
    const connections = list('connections', (c, at) => {
        unknown(c, at, fields.connection);
        const p = MONEY_PROVIDERS[c.provider];
        if (!p) out.push(`${at} provider must be one of ${Object.keys(MONEY_PROVIDERS).join(', ')}.`);
        if (!text(c.account)) out.push(`${at} needs the provider's own id of the account (account).`);
        if (c.mode !== undefined && !CONNECTION_MODES.includes(c.mode)) out.push(`${at} mode must be live or sandbox.`);
        if (p && c.mode === 'sandbox' && !p.sandbox) out.push(`${at}: ${p.label} has no sandbox.`);
    });
    const byId = new Map(connections.map(c => [c.id, c]));
    const counterparties = list('counterparties', (c, at) => {
        unknown(c, at, fields.counterparty);
        if (!text(c.name)) out.push(`${at} needs a name.`);
        if (!optText(c.kind)) out.push(`${at} kind must be text.`);
        if (c.file !== undefined && c.at !== undefined) out.push(`${at} names a file and a way to reach it (at): another money account of the holder is its file alone.`);
        if (c.file !== undefined && !(text(c.file) && MONEY_FILE.test(c.file))) out.push(`${at} file must be a ref to a money account (.money.tsx).`);
        if (c.file === undefined && (!Array.isArray(c.at) || !c.at.length)) out.push(`${at} needs a way to reach it: an <At connection recipient>, or the file of another money account.`);
        if (c.at !== undefined && Array.isArray(c.at)) {
            const seen = new Set();
            c.at.forEach((a, j) => {
                const where = `${at} at ${j + 1}`;
                if (!plain(a)) return void out.push(`${where} must be an object.`);
                secrets(a, where);
                unknown(a, where, fields.at);
                if (!byId.has(a.connection)) out.push(`${where} connection must be the id of a connection of this account.`);
                else if (seen.has(a.connection)) out.push(`${at} names the connection ${a.connection} twice.`);
                seen.add(a.connection);
                if (!text(a.recipient)) out.push(`${where} needs the provider's id of the payee (recipient).`);
            });
        }
    });
    const parties = new Map(counterparties.map(c => [c.id, c]));
    list('recurring', (r, at) => {
        unknown(r, at, fields.recurring);
        if (doc.kind === 'wallet') out.push(`${at}: a wallet is read only; it makes no payment.`);
        const party = parties.get(r.to);
        if (!party) out.push(`${at} to must be the id of a counterparty of this account.`);
        if (!(typeof r.amount === 'string' && toMinor(r.amount, doc.currency ?? 'USD') !== null && toMinor(r.amount, doc.currency ?? 'USD') > 0n))
            out.push(`${at} amount must be a positive decimal ("4200.00") with no more digits than the currency's cents.`);
        if (!RAILS.includes(r.rail)) out.push(`${at} rail must be one of ${RAILS.join(', ')}.`);
        else if (party && Array.isArray(party.at) && !party.at.some(a => MONEY_PROVIDERS[byId.get(a?.connection)?.provider]?.rails.includes(r.rail)))
            out.push(`${at}: no connection that reaches ${party.id} sends ${r.rail}.`);
        if (!EVERY.includes(r.every)) out.push(`${at} every must be one of ${EVERY.join(', ')}.`);
        const most = r.every === 'week' ? 7 : 31;
        if (r.day !== undefined && !(Number.isInteger(r.day) && r.day >= 1 && r.day <= most)) out.push(`${at} day must be a whole number from 1 to ${most}${r.every === 'week' ? ' (1 is Monday)' : ' (a day of the month)'}.`);
        if (!(typeof r.by === 'string' && BY.test(r.by))) out.push(`${at} by must be the principal whose grant makes each payment (person:<id> or agent:<id>).`);
        if (!validDate(r.starts)) out.push(`${at} starts must be a date.`);
        if (r.ends !== undefined && r.ends !== null && !validDate(r.ends)) out.push(`${at} ends must be a date.`);
        if (validDate(r.starts) && validDate(r.ends) && r.ends < r.starts) out.push(`${at} ends before it starts.`);
        if (r.memo !== undefined && typeof r.memo !== 'string') out.push(`${at} memo must be text.`);
    });
    return out;
}

// ── a money grant ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The fields of a money grant's bounds; a grant's other fields (id, principal, who made it, when it ends) are the grants file's. */
export const MONEY_BOUND_KEYS = Object.freeze(['accounts', 'rails', 'counterparties', 'maxTransferCents', 'perDayCents', 'perMonthCents', 'perDayCount', 'currency', 'settings']);
const refuse = message => Object.assign(Error(message), { status: 400 });
const MOST = 100_000_000_000;
const SETTING = /^[a-z][a-z0-9-]{0,47}$/;
const isMoneyAddress = a => {
    if (typeof a !== 'string' || a.length > 1024 || !MONEY_FILE.test(a)) return false;
    try { const p = parseAddress(a); return address(p.drive, p.path) === a; } catch { return false; }
};

/**
 * A money grant's bounds as one grant holds them, or a 400 naming the bound that is wrong (docs/financial-accounts.md
 * § a transfer, step 2):
 *
 *   { accounts: [money files by absolute address], rails, counterparties: [ids], maxTransferCents, perDayCents,
 *     perMonthCents, perDayCount, currency, settings?: [setting names] }
 *
 * Amounts are whole minor units of `currency` (the name says cents; a currency with other minor digits counts its own).
 */
export function validateMoneyBounds(raw) {
    const m = raw;
    if (!plain(m)) throw refuse('money is { accounts, rails, counterparties, maxTransferCents, perDayCents, perMonthCents, perDayCount, currency, settings? }');
    if (!Array.isArray(m.accounts) || !m.accounts.length || m.accounts.length > 100 || !m.accounts.every(isMoneyAddress))
        throw refuse('money.accounts is a non-empty list of money files by absolute address (cloud://home/<account>/…/<name>.money.tsx)');
    if (!Array.isArray(m.rails) || !m.rails.length || !m.rails.every(r => RAILS.includes(r)))
        throw refuse(`money.rails is a non-empty list of ${RAILS.join(', ')}`);
    if (!Array.isArray(m.counterparties) || !m.counterparties.length || m.counterparties.length > 500 || !m.counterparties.every(c => typeof c === 'string' && ID.test(c)))
        throw refuse('money.counterparties is a non-empty list of counterparty ids of the accounts');
    for (const k of ['maxTransferCents', 'perDayCents', 'perMonthCents'])
        if (!(Number.isSafeInteger(m[k]) && m[k] >= 1 && m[k] <= MOST)) throw refuse(`money.${k} is whole minor units from 1 to ${MOST}`);
    if (m.maxTransferCents > m.perDayCents) throw refuse('money.maxTransferCents is at most money.perDayCents');
    if (m.perDayCents > m.perMonthCents) throw refuse('money.perDayCents is at most money.perMonthCents');
    if (!(Number.isInteger(m.perDayCount) && m.perDayCount >= 1 && m.perDayCount <= 1000)) throw refuse('money.perDayCount is a whole number from 1 to 1000');
    if (typeof m.currency !== 'string' || !CURRENCY.test(m.currency)) throw refuse('money.currency is a three-letter code (ISO 4217)');
    if (m.settings !== undefined && (!Array.isArray(m.settings) || !m.settings.length || !m.settings.every(s => typeof s === 'string' && SETTING.test(s))))
        throw refuse('money.settings is a non-empty list of setting names, or absent');
    for (const k of Object.keys(m))
        if (!MONEY_BOUND_KEYS.includes(k)) throw refuse(`money has no bound ${k}`);
    return {
        accounts: [...new Set(m.accounts)], rails: [...new Set(m.rails)], counterparties: [...new Set(m.counterparties)],
        maxTransferCents: m.maxTransferCents, perDayCents: m.perDayCents, perMonthCents: m.perMonthCents, perDayCount: m.perDayCount,
        currency: m.currency, ...(m.settings ? { settings: [...new Set(m.settings)] } : {}),
    };
}

/**
 * Why a grant's bounds do not allow one more transfer, or null. `dayCents`, `monthCents` and `dayCount` are what the
 * principal's transfers under the grant already came to this UTC day and month (every state but refused and canceled:
 * an `unknown` transfer may have moved money). Amounts are whole minor units (BigInt, integer or decimal string).
 */
export function moneyBoundsRefusal(bounds, { file, rail, counterparty, cents, currency, dayCents = 0, monthCents = 0, dayCount = 0 }) {
    if (!bounds.accounts.includes(file)) return `${file} is not one of the grant's accounts`;
    if (!bounds.rails.includes(rail)) return `${rail} is not one of the grant's rails (${bounds.rails.join(', ')})`;
    if (!bounds.counterparties.includes(counterparty)) return `${counterparty} is not one of the grant's counterparties`;
    if (currency !== bounds.currency) return `the transfer is in ${currency}; the grant's bounds are in ${bounds.currency}`;
    const c = asMinor(cents), day = asMinor(dayCents), month = asMinor(monthCents);
    if (c === null || c <= 0n) return 'the amount is not a positive whole number of minor units';
    if (day === null || month === null) return 'the day and month so far are not whole minor units';
    if (c > BigInt(bounds.maxTransferCents)) return `the transfer is ${c}, above the grant's maxTransferCents ${bounds.maxTransferCents}`;
    if (day + c > BigInt(bounds.perDayCents)) return `today's transfers would come to ${day + c}, above the grant's perDayCents ${bounds.perDayCents}`;
    if (month + c > BigInt(bounds.perMonthCents)) return `this month's transfers would come to ${month + c}, above the grant's perMonthCents ${bounds.perMonthCents}`;
    if (dayCount + 1 > bounds.perDayCount) return `today's transfers would number ${dayCount + 1}, above the grant's perDayCount ${bounds.perDayCount}`;
    return null;
}

// ── a transfer ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** What may follow each state. An event is the state a send or a read says, or `lost`: no answer (→ unknown). */
const NEXT = Object.freeze({
    recorded: ['submitted', 'pending', 'settled', 'needs-approval', 'refused', 'unknown'],
    submitted: ['pending', 'settled', 'needs-approval', 'refused', 'returned', 'canceled'],
    'needs-approval': ['submitted', 'pending', 'settled', 'refused', 'canceled'],
    pending: ['settled', 'refused', 'returned', 'canceled'],
    // An ACH debit can come back after it settled.
    settled: ['returned'],
    // Only a read of the state leaves unknown; it may say anything happened, or that nothing did (refused).
    unknown: ['submitted', 'pending', 'settled', 'needs-approval', 'refused', 'returned', 'canceled'],
    refused: [], returned: [], canceled: [],
});
/**
 * The state a transfer is in after `event`: a state a send or a read reported, or `lost` (no answer: only from
 * `recorded`, the send). The same state again is no change. A move the life of a transfer does not allow throws
 * (status 409), naming both: a read never invents a path.
 */
export function nextTransferState(state, event) {
    if (!TRANSFER_STATES.includes(state)) throw Object.assign(Error(`${state} is not a transfer state`), { status: 400 });
    const to = event === 'lost' ? 'unknown' : event;
    if (!TRANSFER_STATES.includes(to)) throw Object.assign(Error(`${event} is not a transfer state or lost`), { status: 400 });
    if (to === state) return state;
    if (event === 'lost' && state !== 'recorded') throw Object.assign(Error(`a lost answer is only the send's: the transfer is ${state}, and a failed read leaves it so`), { status: 409 });
    if (!NEXT[state].includes(to)) throw Object.assign(Error(`a transfer that is ${state} cannot become ${to}`), { status: 409 });
    return to;
}
/**
 * Why a new transfer may not replace `first` (the transfer its `after` names), or null. A replacement is a new
 * command on another connection or rail; it is allowed only when the first did not move money and never will:
 * refused, returned or canceled. An `unknown` first may have happened: read its state first.
 */
export function replacementRefusal(first) {
    if (!plain(first) || !TRANSFER_STATES.includes(first.state)) return 'after names no transfer';
    if (FINAL_STATES.includes(first.state)) return null;
    if (first.state === 'unknown') return `the transfer ${first.id ?? ''} is unknown: it may have happened. Read its state before you replace it.`.replace('  ', ' ');
    if (first.state === 'settled') return `the transfer ${first.id ?? ''} settled: a replacement would pay twice`.replace('  ', ' ');
    return `the transfer ${first.id ?? ''} is ${first.state}: it may still happen. Cancel it, or wait for it to be refused or returned.`.replace('  ', ' ');
}

// ── recurring payments ─────────────────────────────────────────────────────────────────────────────────────────────
const pad = n => String(n).padStart(2, '0');
/**
 * The occurrences of a recurring payment with from ≤ date ≤ to (both 'YYYY-MM-DD'), inside starts…ends. A day past a
 * month's end falls on its last day; `week` counts day 1 as Monday; `quarter` and `year` repeat from the month of
 * `starts`. Without `day`: the day of `starts` (its weekday for `week`). Each occurrence carries the transfer's key,
 * `recurring:<id>:<period>`, so a cron pass that runs twice makes one transfer.
 * → [{ id, date, period, key, to, amount, rail, by, memo }]
 */
export function dueOccurrences(recurring, { from, to }) {
    const r = recurring;
    if (!plain(r) || !validDate(r.starts) || !EVERY.includes(r.every) || !validDate(from) || !validDate(to)) return [];
    const lo = from > r.starts ? from : r.starts, hi = validDate(r.ends) && r.ends < to ? r.ends : to;
    if (lo > hi) return [];
    const s = parseDate(r.starts), out = [];
    const push = (date, period) => { if (date >= lo && date <= hi) out.push({ id: r.id, date, period, key: `recurring:${r.id}:${period}`, to: r.to, amount: r.amount, rail: r.rail, by: r.by, memo: r.memo ?? null }); };
    if (r.every === 'week') {
        const want = (r.day ?? (weekday(r.starts) || 7)) % 7;
        let d = r.starts;
        while (weekday(d) !== want) d = addDays(d, 1);
        // Start near `lo` without walking every week from `starts`.
        const skip = Math.max(0, Math.floor((Date.parse(lo) - Date.parse(d)) / (7 * 86400000)) - 1);
        for (d = addDays(d, skip * 7); d <= hi; d = addDays(d, 7)) push(d, d);
        return out;
    }
    const step = { month: 1, quarter: 3, year: 12 }[r.every], day = r.day ?? s.d, l = parseDate(lo);
    const skip = Math.max(0, Math.floor(((l.y - s.y) * 12 + l.m - s.m) / step) - 1);
    for (let k = skip; ; k++) {
        const date = ymd(s.y, s.m + k * step, day);
        if (date > hi) break;
        const [y, m] = date.split('-').map(Number);
        push(date, r.every === 'month' ? `${y}-${pad(m)}` : r.every === 'quarter' ? `${y}-Q${Math.floor((m - 1) / 3) + 1}` : `${y}`);
    }
    return out;
}

// ── the books ──────────────────────────────────────────────────────────────────────────────────────────────────────
const TAG = /;\s*money:\s*([^\s,;]+)/g;
const UNIT = 10n ** BigInt(SCALE);
const quantity = (minor, currency) => asMinor(minor) * UNIT / 10n ** BigInt(minorDigits(currency));
const amountText = (q, commodity) => {
    const neg = q < 0n, abs = neg ? -q : q, int = abs / UNIT, frac = (abs % UNIT).toString().padStart(SCALE, '0').replace(/0+$/, '').padEnd(2, '0');
    const n = `${neg ? '-' : ''}${int}.${frac}`;
    return commodity.length === 1 && !/[A-Za-z]/.test(commodity) ? (neg ? `-${commodity}${n.slice(1)}` : `${commodity}${n}`) : `${n} ${commodity}`;
};
/** The newest record of each transaction id (a pending line that posts is a second record with the same id). */
const newestById = transactions => {
    const out = new Map();
    for (const t of transactions ?? []) if (plain(t) && text(t.id) && text(t.provider)) out.set(`${t.provider}:${t.id}`, t);
    return out;
};

/**
 * What reconciliation appends to the journal (docs/financial-accounts.md § reconciliation): one entry per posted
 * transaction the journal does not hold yet (each tagged `; money: <provider>:<id>`), between `ledger` and a counter
 * account (`Expenses:Uncategorized` for money out, `Income:Uncategorized` for money in, unless `counter` names
 * others), then a balance assertion from `balance` (the newest balance record) when the books agree with it. A pending
 * transaction is not booked. A balance that does not agree is reported in `disagreement`, never forced: no assertion
 * is written then. Running it again on the journal it produced adds nothing.
 *
 * `transactions`: transaction records ({ id, posted, amount (minor units, signed from the holder's side: money out is
 * negative), currency, description, state, provider }). `balance`: { current, currency, asOf, provider } or null.
 * `commodity`: how the journal writes the currency; by default what the ledger account already uses, else the code.
 * → { text, entries: [{ key, date, text }], assertion, disagreement, booked: [keys already in the journal], pending: [keys] }
 */
export function reconcile(journalText, transactions, { ledger, balance = null, counter = {}, commodity = null }) {
    if (!(text(ledger) && ACCOUNT.test(ledger))) throw refuse('reconcile needs the ledger account of the money account');
    const source = String(journalText ?? ''), held = new Set([...source.matchAll(TAG)].map(m => m[1]));
    const journal = parseJournal(source);
    const usedCommodity = currency => {
        if (commodity) return commodity;
        const seen = new Set();
        for (const t of journal.transactions) for (const p of t.postings) if (p.account === ledger || p.account.startsWith(`${ledger}:`)) for (const a of p.amounts ?? (p.amount ? [p.amount] : [])) seen.add(a.commodity);
        return seen.size === 1 ? [...seen][0] : currency;
    };
    const entries = [], booked = [], pending = [];
    for (const [key, t] of newestById(transactions)) {
        if (held.has(key)) { booked.push(key); continue; }
        if (t.state !== 'posted') { pending.push(key); continue; }
        const minor = asMinor(t.amount), date = String(t.posted ?? '').slice(0, 10);
        if (minor === null || !validDate(date) || !CURRENCY.test(t.currency ?? '')) throw refuse(`the transaction ${key} has no posted date, whole minor amount or currency`);
        const q = quantity(minor, t.currency), c = usedCommodity(t.currency);
        const other = q < 0n ? (counter.out ?? 'Expenses:Uncategorized') : (counter.in ?? 'Income:Uncategorized');
        const description = String(t.description ?? '').replace(/[\r\n;]/g, ' ').trim();
        const body = `${date} ${description}`.trimEnd() + `  ; money: ${key}\n    ${ledger.padEnd(40)}  ${amountText(q, c)}\n    ${other.padEnd(40)}  ${amountText(-q, c)}\n`;
        entries.push({ key, date, text: body });
    }
    entries.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    let assertion = null, disagreement = null;
    if (balance && asMinor(balance.current) !== null && validDate(String(balance.asOf ?? '').slice(0, 10))) {
        const on = String(balance.asOf).slice(0, 10), c = usedCommodity(balance.currency);
        const after = parseJournal(`${source}\n\n${entries.map(e => e.text).join('\n')}`);
        // A card's or a loan's institution says what is owed; the books hold that as a negative liability.
        const sign = accountType(after, ledger) === 'L' ? -1n : 1n;
        // `=` asserts the account's own postings, without its subaccounts: the figure compared is the same one.
        const want = sign * quantity(balance.current, balance.currency), have = balances(after, { to: on }).get(ledger)?.get(c) ?? 0n;
        const tag = `balance:${balance.provider ?? 'institution'}:${balance.asOf}`;
        if (held.has(tag)) booked.push(tag);
        else if (have === want) assertion = `${on} balance at ${balance.provider ?? 'the institution'}  ; money: ${tag}\n    ${ledger.padEnd(40)}  ${amountText(0n, c)} = ${amountText(want, c)}\n`;
        else disagreement = { on, commodity: c, books: amountText(have, c), institution: amountText(want, c), difference: amountText(want - have, c) };
    }
    const parts = [...entries.map(e => e.text), ...(assertion ? [assertion] : [])];
    return { text: parts.join('\n'), entries, assertion, disagreement, booked, pending };
}

// ── the overview ───────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Every money account of a holder or a company on `on`: each account's balance (the newest live balance record of its
 * connections; without one, what the books say of its ledger account), the totals by kind and currency, cash (the
 * cash kinds), what is owed (the debt kinds), and runway from the journal (company-finance.js `runway`). A sandbox
 * connection's balance is listed and never counted.
 *
 * accounts: [{ file, doc, balances: { <connection id>: the newest balance record } }]. Totals are whole minor units
 * as BigInt: { byKind: { <kind>: { <currency>: n } }, cash: { <currency>: n }, owed: { <currency>: n } }.
 */
export function moneyOverview(accounts, journal, { on }) {
    const byKind = {}, cash = {}, owed = {}, rows = [];
    const add = (o, c, n) => { o[c] = (o[c] ?? 0n) + n; };
    for (const a of accounts ?? []) {
        const doc = a?.doc ?? {}, problems = validateMoneyAccount(doc), modes = new Map((doc.connections ?? []).map(c => [c.id, c.mode ?? 'live']));
        const records = Object.entries(a?.balances ?? {}).filter(([, b]) => plain(b) && asMinor(b.current) !== null && String(b.asOf ?? '') <= `${on}￿`);
        const live = records.filter(([id]) => modes.get(id) === 'live').sort(([, x], [, y]) => String(y.asOf).localeCompare(String(x.asOf)));
        const sandbox = records.filter(([id]) => modes.get(id) === 'sandbox').map(([id, b]) => ({ connection: id, current: String(b.current), currency: b.currency, asOf: b.asOf }));
        let balance = null;
        if (live.length) {
            const [id, b] = live[0];
            balance = { current: asMinor(b.current), available: asMinor(b.available ?? null), currency: b.currency, asOf: b.asOf, from: id, provider: b.provider ?? null };
        }
        else if (journal && doc.ledger && doc.currency) {
            const per = accountTotal(journal, doc.ledger, { to: on }), digits = 10n ** BigInt(minorDigits(doc.currency));
            const q = per[doc.currency] ?? Object.values(per)[0] ?? 0n, sign = accountType(journal, doc.ledger) === 'L' ? -1n : 1n;
            balance = { current: sign * q * digits / UNIT, available: null, currency: doc.currency, asOf: on, from: 'books', provider: null };
        }
        const closed = validDate(doc.closed) && doc.closed <= on;
        if (balance && !closed && MONEY_KINDS.includes(doc.kind)) {
            add(byKind[doc.kind] ??= {}, balance.currency, balance.current);
            if (CASH_KINDS.includes(doc.kind)) add(cash, balance.currency, balance.current);
            if (DEBT_KINDS.includes(doc.kind)) add(owed, balance.currency, balance.current);
        }
        rows.push({ file: a?.file ?? null, name: doc.name ?? null, kind: doc.kind ?? null, institution: doc.institution ?? null, last4: doc.last4 ?? null, currency: doc.currency ?? null, closed, balance, sandbox, problems });
    }
    return { on, accounts: rows, byKind, cash, owed, runway: journal ? runway(journal, { on }) : null };
}
