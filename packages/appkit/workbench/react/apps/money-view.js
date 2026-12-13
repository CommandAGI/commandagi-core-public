/**
 * WHAT THE MONEY APP SHOWS, COMPUTED (docs/financial-accounts.md § the workbench; docs/regions.md § the money app).
 * Pure: no DOM, no network, no words. The app (./money.jsx) and the company's money part (./company-money.jsx) draw
 * these and say them through l10n; tests/workbench/money-app.test.mjs holds them.
 *
 *   the header         accountHeader: name, institution, kind, ·last4, test mode when every connection is a sandbox
 *   balances           balanceRows: the newest balance each connection read, a sandbox one marked
 *   transactions       transactionRows: the newest record of each line, pending marked pending
 *   transfers          transferLook, transferRows: the newest state of each transfer; only `settled` reads as done
 *   connections        connectionRows: each connection of the file and what the platform says of it
 *   a grant            moneyGrants (the grants that cover the file), moneyGrantBody (the form → the grant's body)
 *   send money         sendChoices (the payees and rails a grant allows here), transferBody, sendRefusal
 *   a company          companyMoneyFiles (every money account a company names), attentionFirst
 *
 * Amounts are whole minor units as decimal strings or BigInt, never floats (money.js).
 */
import { MONEY_PROVIDERS, RAILS, fromMinor, toMinor, moneyBoundsRefusal } from '../../../../domain/world/money.js';
import { ACTOR_PRINCIPAL, MAX_HOURS } from '../../../../domain/world/grants.js';
import { l10n } from '../../i18n.js';

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const asMinor = x => (typeof x === 'bigint' ? x : typeof x === 'number' && Number.isSafeInteger(x) ? BigInt(x) : typeof x === 'string' && /^-?\d{1,20}$/.test(x) ? BigInt(x) : null);

/** Whole minor units as the currency reads ("$4,200.00"), exact: Intl formats the decimal string, never a float. */
export function formatMinor(minor, currency, locale = undefined) {
    const q = asMinor(minor);
    if (q === null || !/^[A-Z]{3}$/.test(currency ?? '')) return null;
    const text = fromMinor(q, currency);
    try { return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(text); }
    catch { return `${text} ${currency}`; }
}

// ── the header ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `testMode`: every connection is a sandbox (its records are a simulation and never count as money). `mixed`: some
 * are. With no connection the account is `notConnected`, a state, not an error.
 */
export function accountHeader(doc) {
    const connections = Array.isArray(doc?.connections) ? doc.connections.filter(plain) : [];
    const sandbox = connections.filter(c => c.mode === 'sandbox').length;
    return {
        name: doc?.name ?? null, institution: doc?.institution ?? null, kind: doc?.kind ?? null, last4: doc?.last4 ?? null, currency: doc?.currency ?? null,
        notConnected: connections.length === 0,
        testMode: connections.length > 0 && sandbox === connections.length,
        mixed: sandbox > 0 && sandbox < connections.length,
        closed: !!doc?.closed,
    };
}

// ── balances and transactions ──────────────────────────────────────────────────────────────────────────────────────
/**
 * The newest balance record of each connection. `balances`: records (money.balance) each with its `connection`, or a
 * map { <connection id>: record | [records] }. → [{ connection, provider, current, available, currency, asOf, sandbox }],
 * newest first.
 */
export function balanceRows(doc, balances) {
    const modes = new Map((doc?.connections ?? []).filter(plain).map(c => [c.id, c.mode ?? 'live']));
    const list = Array.isArray(balances) ? balances
        : plain(balances) ? Object.entries(balances).flatMap(([connection, r]) => (Array.isArray(r) ? r : [r]).map(x => ({ connection, ...x }))) : [];
    const newest = new Map();
    for (const r of list) {
        if (!plain(r) || asMinor(r.current) === null) continue;
        const id = r.connection ?? r.from ?? null, have = newest.get(id);
        if (!have || String(r.asOf ?? '') >= String(have.asOf ?? '')) newest.set(id, r);
    }
    return [...newest.entries()].map(([connection, r]) => ({
        connection, provider: r.provider ?? null, current: String(asMinor(r.current)), available: asMinor(r.available ?? null) === null ? null : String(asMinor(r.available)),
        currency: r.currency ?? doc?.currency ?? null, asOf: r.asOf ?? null, sandbox: modes.get(connection) === 'sandbox',
    })).sort((a, b) => String(b.asOf).localeCompare(String(a.asOf)));
}

/** The newest record of each line (a pending line that posts is a second record), newest day first. */
export function transactionRows(records, { limit = 200 } = {}) {
    const byId = new Map();
    for (const r of records ?? []) {
        if (!plain(r) || typeof r.id !== 'string') continue;
        const key = `${r.provider ?? ''}:${r.id}`, have = byId.get(key);
        // A posted record wins over a pending one of the same line; otherwise the later write.
        if (!have || (have.state === 'pending' && r.state === 'posted') || (have.state === r.state && String(r.t ?? '') >= String(have.t ?? ''))) byId.set(key, r);
    }
    return [...byId.values()]
        .map(r => ({ id: r.id, provider: r.provider ?? null, posted: r.posted ?? null, amount: asMinor(r.amount) === null ? null : String(asMinor(r.amount)), currency: r.currency ?? null, description: r.description ?? '', counterparty: r.counterparty ?? null, pending: r.state !== 'posted' }))
        .sort((a, b) => String(b.posted).localeCompare(String(a.posted)) || a.id.localeCompare(b.id))
        .slice(0, limit);
}

// ── transfers ──────────────────────────────────────────────────────────────────────────────────────────────────────
const LOOK = {
    settled: { tone: 'good', done: true, attention: 9 },
    unknown: { tone: 'warn', done: false, attention: 0 },
    'needs-approval': { tone: 'warn', done: false, attention: 1 },
    recorded: { tone: 'quiet', done: false, attention: 2 },
    submitted: { tone: 'quiet', done: false, attention: 3 },
    pending: { tone: 'quiet', done: false, attention: 4 },
    returned: { tone: 'bad', done: false, attention: 5 },
    refused: { tone: 'bad', done: false, attention: 6 },
    canceled: { tone: 'quiet', done: false, attention: 7 },
};
/**
 * How one transfer reads. Only `settled` is done; `unknown` says it may have happened; `needs-approval` names where
 * (the record's `why`, or the provider). A state this page does not know is unknown, never done.
 */
export function transferLook(t) {
    const state = Object.hasOwn(LOOK, t?.state) ? t.state : 'unknown';
    const look = LOOK[state];
    return { state, done: look.done, tone: look.tone, attention: look.attention, approveAt: state === 'needs-approval' ? (t?.why ?? t?.detail?.where ?? t?.detail?.approveAt ?? MONEY_PROVIDERS[t?.provider]?.label ?? null) : null, canCancel: ['recorded', 'submitted', 'pending', 'needs-approval'].includes(state) && !!MONEY_PROVIDERS[t?.provider]?.cancel };
}
/**
 * Each transfer's newest state, from its records (money.transfer, one per state reached, `transfer` its id) or from
 * the platform's rows (`GET /money/view`: { id, state, cents, to, createdAt, updatedAt, … }, one a transfer). Attention
 * first: unknown, then needs-approval, then the in-flight ones, newest first within each. `amount` is whole minor units.
 */
export function transferRows(records) {
    const byId = new Map();
    for (const r of records ?? []) {
        const id = plain(r) ? r.transfer ?? r.id : null;
        if (typeof id === 'string') byId.set(id, [...(byId.get(id) ?? []), r]);
    }
    return attentionFirst([...byId.entries()].map(([id, list]) => {
        // Each state's record carries the command's fields again or not: the later fills over the earlier.
        const ordered = [...list].sort((a, b) => iso(a.t ?? a.updatedAt).localeCompare(iso(b.t ?? b.updatedAt)));
        const row = Object.assign({}, ...ordered);
        const amount = row.amount ?? (row.cents === undefined || row.cents === null ? null : String(row.cents));
        return { ...row, id, amount, why: row.why ?? row.error ?? null, recordedAt: iso(row.recordedAt ?? row.createdAt ?? ordered[0].t), look: transferLook(row) };
    }));
}
/** A time as an ISO string: ms numbers and ISO strings alike ('' when it is neither). */
const iso = t => (typeof t === 'number' && Number.isFinite(t) ? new Date(t).toISOString() : typeof t === 'string' ? t : '');
/** Rows with a `look` (or a state), what needs a person first, then newest. */
export function attentionFirst(rows) {
    const look = r => r.look ?? transferLook(r);
    return [...rows].sort((a, b) => look(a).attention - look(b).attention || iso(b.t ?? b.updatedAt ?? b.recordedAt).localeCompare(iso(a.t ?? a.updatedAt ?? a.recordedAt)));
}

// ── connections ────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Each connection the file declares, with what the platform says of it (`GET /money/view` `connections`: [{ id, state,
 * lastAnswered, error? }]; absent when no platform answered). state: `connected`, `sign-in-ended` (the provider refused
 * the holder's sign-in: connect again), `refused` (the provider refused the last read, `error` says why),
 * `not-connected` (the holder has no sign-in that reaches the account), or `unknown` (no platform here). Never
 * `connected` without the platform saying so.
 */
export function connectionRows(doc, platform) {
    const said = new Map((Array.isArray(platform) ? platform : []).filter(plain).map(c => [c.id, c]));
    return (doc?.connections ?? []).filter(plain).map(c => {
        const p = said.get(c.id), provider = MONEY_PROVIDERS[c.provider] ?? null;
        const state = !platform ? 'unknown' : !p ? 'not-connected' : ['connected', 'not-connected', 'sign-in-ended', 'refused'].includes(p.state) ? p.state : 'unknown';
        return { id: c.id, provider: c.provider, label: provider?.label ?? c.provider, account: c.account ?? null, sandbox: c.mode === 'sandbox', state, lastAnswered: p?.lastAnswered ?? null, error: p?.error ?? null, rails: provider?.rails ?? [], connect: provider?.connect ?? null };
    });
}
/** The providers a holder may connect, in the catalog's order: { id, label, connect, sandbox, rails, read }. */
export const providerChoices = () => Object.entries(MONEY_PROVIDERS).map(([id, p]) => ({ id, label: p.label, connect: p.connect, sandbox: p.sandbox, rails: [...p.rails], read: [...p.read] }));

// ── a money grant ──────────────────────────────────────────────────────────────────────────────────────────────────
/** A grant as the platform lists it, its bounds lifted (a money grant's bounds are `money` or its own fields). */
const boundsOf = g => (plain(g?.money) ? g.money : plain(g) && Array.isArray(g.accounts) ? g : null);
/** The grants in force that cover `file` (its absolute address), for `principal` when given. */
export function moneyGrants(grants, file, { principal = null, now = Date.now() } = {}) {
    return (grants ?? []).filter(g => {
        const b = boundsOf(g);
        if (!b || !b.accounts.includes(file)) return false;
        if (principal && g.principal !== principal) return false;
        if (g.revokedAt || g.revoked) return false;
        const ends = typeof g.expiresAt === 'number' ? g.expiresAt : g.expires ? Date.parse(g.expires) : null;
        return !(ends !== null && Number.isFinite(ends) && ends <= now);
    }).map(g => ({ ...g, bounds: boundsOf(g) }));
}
/** A grant's bounds as figures a person reads: { maxTransfer, perDay, perMonth } in the currency, the count and lists. */
export function boundsSummary(b) {
    if (!plain(b)) return null;
    return {
        accounts: [...b.accounts], rails: [...b.rails], counterparties: [...b.counterparties], currency: b.currency, perDayCount: b.perDayCount,
        maxTransfer: formatMinor(b.maxTransferCents, b.currency), perDay: formatMinor(b.perDayCents, b.currency), perMonth: formatMinor(b.perMonthCents, b.currency),
        settings: b.settings ? [...b.settings] : [],
    };
}
/**
 * The grant form → the body of POST /accounts/me/standing-grants: `{ principal, money: { accounts: [file], rails,
 * counterparties, maxTransferCents, perDayCents, perMonthCents, perDayCount, currency }, expiresAt?, note? }`. Amounts
 * are entered as decimals in the account's currency. Throws { code, values } (the app says it); never repairs a value.
 */
export function moneyGrantBody(form, { file, currency }, now = Date.now()) {
    const fail = (code, values = {}) => { throw Object.assign(Error(code), { code, values }); };
    const principal = String(form.principal ?? '').trim();
    if (!ACTOR_PRINCIPAL.test(principal)) fail('principal');
    const rails = [...new Set(form.rails ?? [])].filter(r => RAILS.includes(r));
    if (!rails.length) fail('rails');
    const counterparties = [...new Set(form.counterparties ?? [])].filter(Boolean);
    if (!counterparties.length) fail('counterparties');
    const cents = {};
    for (const [k, f] of [['maxTransferCents', 'maxTransfer'], ['perDayCents', 'perDay'], ['perMonthCents', 'perMonth']]) {
        const q = toMinor(String(form[f] ?? '').trim(), currency);
        if (q === null || q <= 0n || q > 100_000_000_000n) fail('amount', { bound: f });
        cents[k] = Number(q);
    }
    if (cents.maxTransferCents > cents.perDayCents) fail('order', { small: 'maxTransfer', large: 'perDay' });
    if (cents.perDayCents > cents.perMonthCents) fail('order', { small: 'perDay', large: 'perMonth' });
    const perDayCount = Number(form.perDayCount);
    if (!(Number.isInteger(perDayCount) && perDayCount >= 1 && perDayCount <= 1000)) fail('count');
    const settings = [...new Set(form.settings ?? [])].filter(x => /^[a-z][a-z0-9-]{0,47}$/.test(x));
    const body = { principal, money: { accounts: [file], rails, counterparties, ...cents, perDayCount, currency, ...(settings.length ? { settings } : {}) } };
    if (form.hours !== undefined && form.hours !== null && form.hours !== '') {
        const hours = Number(form.hours);
        if (!(hours > 0 && hours <= MAX_HOURS)) fail('hours');
        body.expiresAt = now + Math.round(hours * 3600000);
    }
    if (form.note) body.note = String(form.note).slice(0, 300);
    return body;
}

// ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The settings a person may change on this file: per connection, the ones its provider has (`MONEY_PROVIDERS`), never
 * `recipients` (a list the bank keeps: Add a payee reads it). → [{ connection, provider, label, settings: [names] }]
 */
export function settingsChoices(doc) {
    return (doc?.connections ?? []).filter(plain).map(c => ({ connection: c.id, provider: c.provider, label: MONEY_PROVIDERS[c.provider]?.label ?? c.provider, settings: (MONEY_PROVIDERS[c.provider]?.settings ?? []).filter(x => x !== 'recipients') })).filter(x => x.settings.length);
}
/** The setting names a grant may name for this file (the union of `settingsChoices`). */
export const grantableSettings = doc => [...new Set(settingsChoices(doc).flatMap(x => x.settings))];
/** A card's limit typed as a decimal → the value `card-limit` takes ({ card, cents, duration }); throws { code: 'amount' }. */
export function cardLimitValue(card, amount, currency = 'USD', duration = 'MONTHLY') {
    const q = toMinor(String(amount ?? '').trim(), currency);
    if (q === null || q < 0n || q > 100_000_000_000n) throw Object.assign(Error(l10n('workbench.ui.amount-3', 'Amount')), { code: 'amount' });
    return { card, cents: Number(q), duration };
}

// ── send money ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What Send money may offer on this file under these grants: each counterparty a grant names that the file reaches,
 * with the rails a grant allows and a connection of the file sends. → [{ id, name, routes: [{ connection, rail }] }]
 */
export function sendChoices(doc, grants) {
    const conns = new Map((doc?.connections ?? []).filter(plain).map(c => [c.id, c]));
    const out = [];
    for (const cp of (doc?.counterparties ?? []).filter(plain)) {
        const allowed = grants.filter(g => g.bounds.counterparties.includes(cp.id));
        if (!allowed.length) continue;
        const routes = [];
        for (const at of Array.isArray(cp.at) ? cp.at : []) {
            const c = conns.get(at?.connection), sends = MONEY_PROVIDERS[c?.provider]?.rails ?? [];
            for (const rail of sends) if (allowed.some(g => g.bounds.rails.includes(rail)) && !routes.some(r => r.connection === c.id && r.rail === rail)) routes.push({ connection: c.id, rail, sandbox: c.mode === 'sandbox' });
        }
        if (routes.length) out.push({ id: cp.id, name: cp.name, routes });
    }
    return out;
}
/**
 * Why this transfer would be refused before it is sent, as the grant's own sentence (money.js moneyBoundsRefusal,
 * the bound named), or null. `sums`: what the principal's transfers under the grant came to today and this month.
 */
export function sendRefusal(grant, { file, rail, counterparty, amount, currency, sums = {} }) {
    const cents = toMinor(String(amount ?? '').trim(), currency);
    if (cents === null || cents <= 0n) return { code: 'amount' };
    const why = moneyBoundsRefusal(grant.bounds, { file, rail, counterparty, cents, currency, dayCents: sums.dayCents ?? 0, monthCents: sums.monthCents ?? 0, dayCount: sums.dayCount ?? 0 });
    return why ? { code: 'bound', sentence: why } : null;
}
/**
 * The Send money form → the body of POST /money/transfers. `key` is the one unique key that makes a second click the
 * same transfer, never a second one.
 */
export function transferBody(form, { file, currency }) {
    const cents = toMinor(String(form.amount ?? '').trim(), currency);
    if (cents === null || cents <= 0n) throw Object.assign(Error(l10n('workbench.ui.amount-2', 'Amount')), { code: 'amount' });
    return { file, connection: form.connection, to: form.to, amount: fromMinor(cents, currency), currency, rail: form.rail, ...(form.memo ? { memo: String(form.memo).slice(0, 140) } : {}), key: form.key };
}
/** What the principal's transfers under a grant came to on `on` (UTC day) and its month: every state but refused and canceled. */
export function transferSums(rows, { on, by = null }) {
    let dayCents = 0n, monthCents = 0n, dayCount = 0;
    for (const r of rows ?? []) {
        const state = r.look?.state ?? r.state;
        if (state === 'refused' || state === 'canceled') continue;
        if (by && r.by && r.by !== by) continue;
        // A record's amount is whole minor units (schemas/money.js).
        const q = asMinor(r.amount);
        if (q === null) continue;
        const day = iso(r.recordedAt ?? r.t).slice(0, 10);
        if (day === on) { dayCents += q; dayCount++; }
        if (day.slice(0, 7) === on.slice(0, 7)) monthCents += q;
    }
    return { dayCents: String(dayCents), monthCents: String(monthCents), dayCount };
}

// ── a company ──────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Every money account a company names: each `<BankAccount file>` (a money file) and each inline `<BankAccount>` (an
 * account the books know, with no file). → [{ file | null, name, kind, provider, last4, currency, ledger }]
 */
export function companyMoneyFiles(company) {
    return (company?.finance?.bankAccounts ?? []).filter(plain).map(b => ({ file: typeof b.file === 'string' && b.file ? b.file : null, name: b.name ?? null, kind: b.kind ?? null, provider: b.provider ?? null, last4: b.last4 ?? null, currency: b.currency ?? null, ledger: b.ledger ?? null }));
}
