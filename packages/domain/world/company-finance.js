/**
 * A COMPANY'S FINANCE OPERATIONS (docs/formats.md § companies, § finance; docs/company-substrate.md § finance). The
 * company file names them, and holds none of their data:
 *
 *   finance.budget            a ref to a journal of periodic transactions (hledger's budget goals, `~ monthly …`);
 *                             null: the books journal's own periodic transactions are the budget
 *   finance.bankAccounts      [{ name, provider, last4, currency, ledger, kind, statements, opened, closed }]: an account
 *                             of the journal (`ledger`) and a ref to the folder its statements are kept in. At most the
 *                             last four digits of its number, never the number. Or [{ file }]: a ref to a money account
 *                             (`<name>.money.tsx`, ./money.js) that says every other field (bankAccountsOf)
 *   finance.payroll           [{ provider, ledger, register, schedule, jurisdiction }]: the journal account payroll is
 *                             booked to and a ref to the provider's exported registers
 *   finance.dataRooms         [{ name, about, expires, include: [{ document, section }] }]: the documents a share of the
 *                             data room reaches, each a ref, and the last day it opens
 *
 * Investor updates are dated pages in the company's `Documents/` folder (`<YYYY-MM-DD> investor update.page.tsx`).
 *
 * Everything here is computed from the files on view: burn and runway from the journal's cash accounts, the budget
 * against the actuals, a bank account's balance, payroll's cost, an investor update's figures. Nothing is written back
 * but what a person asks for (a budget line, a draft update). Nothing is sent, filed or paid: an investor update is a
 * draft page, and a data room is shared only by a person's or an agent's own act (docs/shares.md). Not financial or
 * legal advice. Pure: no DOM, no storage, no network.
 */
import { accountType, addDays, balances, convert, daysIn, formatAmount, formatQuantity, parseDate, periodDates, validDate, ymd } from './company.js';
import { codeFile } from './catalogs.js';

export const BANK_KINDS = Object.freeze(['checking', 'savings', 'money-market', 'card', 'loan', 'payments', 'other']);
export const PAYROLL_SCHEDULES = Object.freeze(['weekly', 'biweekly', 'semimonthly', 'monthly']);
/** A company file holds no bank or card number (`last4` is four digits at most): these keys are refused by name. */
export const NUMBER_KEYS = Object.freeze(['number', 'accountNumber', 'routingNumber', 'routing', 'iban', 'bic', 'swift', 'sortCode', 'bsb', 'clabe', 'ifsc', 'mask', 'cardNumber']);
export const UPDATE_EXT = ' investor update.page.tsx';

const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const text = s => typeof s === 'string' && s.trim().length > 0;
const optText = v => v === undefined || v === null || text(v);
const ACCOUNT = /^[^\s;][^;\t\r\n]*$/;
const CURRENCY = /^[A-Z]{3}$/;
const MONEY_FILE = codeFile('\\.money', 'i');

// ── the file ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The problems with a company's `finance` (absent: none) as sentences, as `validateCompany` lists them. */
export function validateFinance(f) {
    if (f === undefined || f === null) return [];
    if (!plain(f)) return ['finance must be an object.'];
    const out = [];
    if (!optText(f.budget)) out.push('finance.budget must be a ref or null.');
    const list = (k, check) => {
        if (f[k] === undefined) return;
        if (!Array.isArray(f[k])) return void out.push(`finance.${k} must be a list.`);
        f[k].forEach((x, i) => plain(x) ? check(x, `finance.${k} ${i + 1}`) : out.push(`finance.${k} ${i + 1} must be an object.`));
    };
    const numbers = (x, at) => { for (const k of NUMBER_KEYS) if (k in x) out.push(`${at} names a ${k}: a company file holds no bank or card number. Name the account and the folder of its statements.`); };
    list('bankAccounts', (b, at) => {
        if (b.file !== undefined) {
            // The money account says every field once: a second copy here would drift from it.
            if (!(text(b.file) && MONEY_FILE.test(b.file))) out.push(`${at} file must be a ref to a money account (<name>.money.tsx).`);
            for (const k of Object.keys(b)) if (k !== 'file' && !NUMBER_KEYS.includes(k)) out.push(`${at} names a file and ${k}: the money account says its ${k}, and a second copy is refused.`);
            return void numbers(b, at);
        }
        if (!text(b.name)) out.push(`${at} needs a name, or the file of a money account.`);
        if (!optText(b.provider)) out.push(`${at} provider must be text.`);
        if (b.last4 !== undefined && b.last4 !== null && !/^\d{4}$/.test(b.last4)) out.push(`${at} last4 must be the last four digits, and no more.`);
        if (b.ledger !== undefined && b.ledger !== null && !(text(b.ledger) && ACCOUNT.test(b.ledger))) out.push(`${at} ledger must be an account of the journal (Assets:Cash:Checking).`);
        if (b.currency !== undefined && b.currency !== null && !CURRENCY.test(b.currency)) out.push(`${at} currency must be a three-letter code.`);
        if (b.kind !== undefined && b.kind !== null && !BANK_KINDS.includes(b.kind)) out.push(`${at} kind must be one of ${BANK_KINDS.join(', ')}.`);
        if (!optText(b.statements)) out.push(`${at} statements must be a ref.`);
        for (const k of ['opened', 'closed']) if (b[k] !== undefined && b[k] !== null && !validDate(b[k])) out.push(`${at} ${k} must be a date.`);
        numbers(b, at);
    });
    list('payroll', (p, at) => {
        if (!text(p.provider)) out.push(`${at} needs a provider (the payroll service, or "self").`);
        if (p.ledger !== undefined && p.ledger !== null && !(text(p.ledger) && ACCOUNT.test(p.ledger))) out.push(`${at} ledger must be an account of the journal (Expenses:Payroll).`);
        if (!optText(p.register)) out.push(`${at} register must be a ref.`);
        if (p.schedule !== undefined && p.schedule !== null && !PAYROLL_SCHEDULES.includes(p.schedule)) out.push(`${at} schedule must be one of ${PAYROLL_SCHEDULES.join(', ')}.`);
        if (!optText(p.jurisdiction)) out.push(`${at} jurisdiction must be a code.`);
        numbers(p, at);
    });
    list('dataRooms', (r, at) => {
        if (!text(r.name)) out.push(`${at} needs a name.`);
        if (r.about !== undefined && typeof r.about !== 'string') out.push(`${at} about must be text.`);
        if (r.expires !== undefined && r.expires !== null && !validDate(r.expires)) out.push(`${at} expires must be a date.`);
        if (!Array.isArray(r.include ?? [])) return void out.push(`${at} include must be a list.`);
        const seen = new Set();
        (r.include ?? []).forEach((x, i) => {
            if (!plain(x) || !text(x.document)) return void out.push(`${at} include ${i + 1} needs a document (a ref).`);
            if (seen.has(x.document)) out.push(`${at} includes ${x.document} twice.`);
            seen.add(x.document);
            if (!optText(x.section)) out.push(`${at} include ${i + 1} section must be text.`);
        });
    });
    const names = (f.dataRooms ?? []).map(r => r?.name).filter(text);
    for (const n of new Set(names)) if (names.filter(x => x === n).length > 1) out.push(`finance has two data rooms named ${n}.`);
    return out;
}
/** Whether a company file names any part of its finance. */
export const hasFinance = c => !!c?.finance && (!!c.finance.budget || !!c.finance.bankAccounts?.length || !!c.finance.payroll?.length || !!c.finance.dataRooms?.length);

// ── money, exactly ─────────────────────────────────────────────────────────────────────────────────────────────────
const add = (o, c, q) => { o[c] = (o[c] ?? 0n) + q; return o; };
const amountsOf = p => p.amounts ?? (p.amount ? [p.amount] : []);
const under = (account, parent) => account === parent || account.startsWith(`${parent}:`);
const monthOf = date => date.slice(0, 7);
const monthEnd = month => ymd(+month.slice(0, 4), +month.slice(5, 7), 31);
const monthsBefore = (month, n) => { const y = +month.slice(0, 4), m = +month.slice(5, 7); return ymd(y, m - n, 1).slice(0, 7); };
/** `{ commodity: q }` valued in `base` at the journal's prices on `to` (absent base: one commodity, else null). */
function valued(amounts, journal, to, base) {
    if (base) return convert(amounts, journal, { to, base });
    const live = Object.entries(amounts).filter(([, q]) => q !== 0n);
    if (live.length > 1) return null;
    return { [live[0]?.[0] ?? '']: live[0]?.[1] ?? 0n, unpriced: [] };
}
const isCash = (journal, account) => accountType(journal, account) === 'C';

// ── burn and runway ────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What each transaction did to cash: the sum of its postings to cash accounts (type C), per commodity. A transfer
 * between two cash accounts comes to zero, so it is no inflow and no outflow. → [{ date, description, line, file, net }]
 */
export function cashMovements(journal, { from = null, to = null } = {}) {
    const out = [];
    for (const t of journal.transactions) {
        if ((from && t.date < from) || (to && t.date > to)) continue;
        const net = {};
        for (const p of t.postings) if (isCash(journal, p.account)) for (const a of amountsOf(p)) add(net, a.commodity, a.q);
        if (Object.values(net).some(q => q !== 0n)) out.push({ date: t.date, description: t.description, line: t.line, file: t.file ?? null, net });
    }
    return out;
}
/**
 * Cash in, out and net for each calendar month from `from` to `to` (months 'YYYY-MM', both included), valued in
 * `base` at the journal's prices at each month's end. → [{ month, in, out, net, unpriced }] (BigInt; `out` is positive).
 */
export function monthlyCash(journal, { from, to, base = null }) {
    const months = [];
    for (let m = from; m <= to; m = monthsBefore(m, -1)) months.push(m);
    const per = new Map(months.map(m => [m, { in: {}, out: {} }]));
    for (const mv of cashMovements(journal, { from: `${from}-01`, to: monthEnd(to) })) {
        const cell = per.get(monthOf(mv.date));
        if (!cell) continue;
        // Each transaction is one inflow or one outflow in its own money: valued first, so a sale paid in two
        // commodities is one receipt.
        for (const [c, q] of Object.entries(mv.net)) add(q > 0n ? cell.in : cell.out, c, q > 0n ? q : -q);
    }
    return months.map(month => {
        const cell = per.get(month), end = monthEnd(month);
        const i = valued(cell.in, journal, end, base), o = valued(cell.out, journal, end, base);
        const c = base ?? Object.keys({ ...cell.in, ...cell.out })[0] ?? '';
        const inQ = i?.[c] ?? 0n, outQ = o?.[c] ?? 0n;
        return { month, commodity: c, in: inQ, out: outQ, net: inQ - outQ, unpriced: [...new Set([...(i?.unpriced ?? []), ...(o?.unpriced ?? [])])], mixed: !i || !o };
    });
}
/**
 * Burn and runway on `on`: cash is the balance of the cash accounts (type C) that day; the burn is the mean net
 * outflow of the `months` whole calendar months before `on`'s month (fewer when the books start later: `counted`).
 * Gross burn is the mean outflow alone. Runway is cash ÷ net burn, in months, and the day cash would end at that burn
 * (`outOfCashOn`). With no net outflow there is no runway to count: `state: 'not-burning'`. With no cash movement in
 * the window, or money the journal cannot value, `state: 'unknown'` and why. Exact: BigInt at the journal's scale.
 */
export function runway(journal, { on, months = 3, base = null }) {
    const thisMonth = monthOf(on), last = monthsBefore(thisMonth, 1);
    const first = cashMovements(journal).map(mv => mv.date).sort()[0] ?? null;
    let start = monthsBefore(thisMonth, months);
    if (first && monthOf(first) > start) start = monthOf(first);
    const window = start <= last ? monthlyCash(journal, { from: start, to: last, base }) : [];
    const cashNow = {};
    for (const [account, per] of balances(journal, { to: on })) if (isCash(journal, account)) for (const [c, q] of per) add(cashNow, c, q);
    const cv = valued(cashNow, journal, on, base);
    const commodity = base ?? Object.keys(cashNow).find(c => cashNow[c] !== 0n) ?? window.find(w => w.commodity)?.commodity ?? '';
    const unpriced = [...new Set([...(cv?.unpriced ?? []), ...window.flatMap(w => w.unpriced)])];
    const out = { on, commodity, cash: cv?.[commodity] ?? null, cashByCommodity: cashNow, months: window, counted: window.length, from: window[0]?.month ?? null, to: window.at(-1)?.month ?? null, burn: null, grossBurn: null, runwayMonths: null, outOfCashOn: null, state: 'unknown', why: null, unpriced };
    // Money the journal cannot value would make any figure a guess.
    if (!cv || unpriced.length || window.some(w => w.mixed)) return { ...out, why: 'mixed' };
    if (!window.length) return { ...out, why: 'no-months' };
    const n = BigInt(window.length), net = window.reduce((a, w) => a + w.net, 0n), gross = window.reduce((a, w) => a + w.out, 0n);
    out.grossBurn = gross / n;
    out.burn = net < 0n ? -net / n : 0n;
    if (out.burn === 0n) return { ...out, state: 'not-burning' };
    out.state = 'burning';
    if (out.cash <= 0n) return { ...out, runwayMonths: { num: 0n, den: 1n }, outOfCashOn: on };
    out.runwayMonths = { num: out.cash, den: out.burn };
    out.outOfCashOn = monthsAfter(on, out.cash, out.burn);
    return out;
}
/** The day `num/den` months after `date`: whole months by the calendar (clamped), the rest as days of the month it lands in. */
function monthsAfter(date, num, den) {
    const whole = num / den, rest = num % den, { y, m, d } = parseDate(date);
    if (whole > 1200n) return null;
    const at = ymd(y, m + Number(whole), d), p = parseDate(at);
    return addDays(at, Number((rest * BigInt(daysIn(p.y, p.m))) / den));
}
/** Months of runway as a person reads them, rounded down to one decimal ("14.2"): the cautious figure. */
export const runwayText = r => r ? formatQuantity((r.num * 10n / r.den) * (10n ** 7n), 1) : '';

// ── the budget (hledger's periodic transactions as goals) ──────────────────────────────────────────────────────────
/**
 * The budget against the books, as `hledger balance --budget --monthly` reads it: each periodic transaction of
 * `budget` is a goal on every date its period gives between `from` and `to`; the actual of a budgeted account is the
 * books' postings to it and to its subaccounts that have no goal of their own, per calendar month. Only revenue and
 * expense accounts (types R and X) are budgeted lines; signs are as a person reads them (revenue and expense both
 * positive). → { months, rows: [{ account, type, cells: [{ month, goal, actual }], goal, actual, used }], commodity,
 * unbudgeted, problems }. `used` is actual ÷ goal in whole percent, null without a goal. One commodity (`base`, else the
 * goals' own); an amount in another is valued at the journal's prices, and one with no price is named in `unpriced`.
 */
export function budgetReport(budget, books, { from, to, base = null }) {
    const months = [];
    for (let m = monthOf(from); m <= monthOf(to); m = monthsBefore(m, -1)) months.push(m);
    const goals = new Map(), problems = [];
    // An account's type is the books' (the budget journal need not declare its accounts), else the budget's.
    const typeOf = account => accountType(books, account) ?? accountType(budget, account);
    const sign = (_, account) => typeOf(account) === 'R' ? -1n : 1n;
    const budgeted = (_, account) => ['R', 'X'].includes(typeOf(account));
    const commodities = new Set();
    for (const p of budget.periodic ?? [])
        for (const date of periodDates(p.period, { from, to }))
            for (const posting of p.postings) {
                if (!budgeted(budget, posting.account)) continue;
                for (const a of amountsOf(posting)) {
                    const row = goals.get(posting.account) ?? new Map();
                    add(row.get(monthOf(date)) ?? row.set(monthOf(date), {}).get(monthOf(date)), a.commodity, sign(budget, posting.account) * a.q);
                    goals.set(posting.account, row);
                    commodities.add(a.commodity);
                }
            }
    const commodity = base ?? [...commodities][0] ?? '';
    const accounts = [...goals.keys()].sort();
    const nearest = account => accounts.filter(a => under(account, a)).sort((a, b) => b.length - a.length)[0] ?? null;
    const actual = new Map(), unbudgeted = new Set();
    for (const t of books.transactions) {
        if (t.date < from || t.date > to) continue;
        for (const p of t.postings) {
            if (!budgeted(books, p.account)) continue;
            const at = nearest(p.account);
            if (!at) { unbudgeted.add(p.account); continue; }
            const row = actual.get(at) ?? new Map();
            for (const a of amountsOf(p)) add(row.get(monthOf(t.date)) ?? row.set(monthOf(t.date), {}).get(monthOf(t.date)), a.commodity, sign(books, at) * a.q);
            actual.set(at, row);
        }
    }
    const unpriced = new Set();
    const one = (journal, amounts, month) => {
        const v = convert(amounts ?? {}, journal, { to: monthEnd(month), base: commodity });
        v.unpriced.forEach(c => unpriced.add(c));
        return v[commodity];
    };
    const rows = accounts.map(account => {
        const cells = months.map(month => ({ month, goal: one(budget, goals.get(account).get(month), month), actual: one(books, actual.get(account)?.get(month), month) }));
        const goal = cells.reduce((s, c) => s + c.goal, 0n), act = cells.reduce((s, c) => s + c.actual, 0n);
        return { account, type: typeOf(account), cells, goal, actual: act, used: goal === 0n ? null : Number((act * 100n) / goal) };
    });
    for (const p of budget.problems ?? []) problems.push(p);
    return { months, commodity, rows, unbudgeted: [...unbudgeted].sort(), unpriced: [...unpriced], problems };
}
/**
 * One budget line as hledger journal text: a periodic transaction of one goal and its balancing posting
 * (`~ monthly from 2026-01-01  budget: rent` / `Expenses:Rent  2000 USD` / `Assets:Cash`).
 */
export function budgetLine({ period, from, account, amount, commodity, against, description = '' }) {
    const q = typeof amount === 'bigint' ? amount : null;
    if (q === null || q <= 0n) throw Error('a goal is a positive amount');
    if (!ACCOUNT.test(account ?? '') || /\s{2}/.test(account) || !ACCOUNT.test(against ?? '') || /\s{2}/.test(against)) throw Error('a goal names two accounts');
    if (!validDate(from)) throw Error(`not a date: ${from}`);
    const words = String(description ?? '').replace(/[\r\n;]/g, ' ').trim();
    return [`~ ${period} from ${from}  ${words || `budget: ${account}`}`, `    ${account.padEnd(40)}  ${formatAmount(q, commodity ?? '', 2).replace(/,/g, '')}`, `    ${against}`].join('\n') + '\n';
}

// ── bank accounts and payroll ──────────────────────────────────────────────────────────────────────────────────────
/** Files directly in a folder ref (resolved by the caller to `dir`, ending in '/'), and the last by name (dated names sort). */
function folderFiles(listed, dir) {
    if (!dir) return null;
    const inside = listed.filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/') && p.length > dir.length).sort();
    return { count: inside.length, latest: inside.at(-1) ?? null };
}
/** Sum of an account and its subaccounts' postings, per commodity, for transactions with from ≤ date ≤ to. */
export function accountTotal(journal, account, { from = null, to = null } = {}) {
    const out = {};
    for (const [a, per] of balances(journal, { from, to })) if (under(a, account)) for (const [c, q] of per) add(out, c, q);
    return out;
}
/**
 * A ref written in `file` as the file that holds `file` reads it: a relative ref is joined to `file`'s folder
 * (`money/Operating.money.tsx` and `statements/` → `money/statements/`); an address stays as it is.
 */
export function refBeside(file, ref) {
    if (!text(ref) || /^[a-z]+:\/\//.test(ref) || ref.startsWith('/')) return ref ?? null;
    const parts = [...String(file).split('/').slice(0, -1), ...ref.split('/')], out = [];
    parts.forEach((p, i) => {
        if (p === '.' || (p === '' && i < parts.length - 1)) return;
        if (p === '..' && out.length && out.at(-1) !== '..') out.pop();
        else out.push(p);
    });
    return out.join('/');
}
const stemOf = file => String(file).split('/').pop().replace(codeFile('\\.money', 'i'), '') || String(file);
/**
 * The company's bank accounts with each `<BankAccount file>` read from its money account: `moneyOf(ref)` gives the
 * money account's document (packages/domain/world/money.js) or null. A line read from a file has its `file`, the money
 * account's fields (`institution` as `provider`, its refs as the company file reads them) and `money`, the document;
 * one whose file does not read is `{ file, name, missing: true }`.
 */
export function bankAccountsOf(finance, moneyOf = () => null) {
    return (finance?.bankAccounts ?? []).map(b => {
        if (b.file === undefined) return b;
        const m = moneyOf(b.file);
        if (!plain(m)) return { file: b.file, name: stemOf(b.file), missing: true };
        const row = { file: b.file, name: m.name, provider: m.institution ?? null, last4: m.last4 ?? null, currency: m.currency ?? null, ledger: m.ledger ?? null, kind: m.kind ?? null, statements: m.statements ? refBeside(b.file, m.statements) : null, opened: m.opened ?? null, closed: m.closed ?? null, money: m };
        return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
    });
}
const known = (journal, account) => journal.accounts.has(account) || journal.transactions.some(t => t.postings.some(p => under(p.account, account)));
/**
 * Each bank account as the books see it on `on`: its balance (the journal account and its subaccounts), and its
 * statements folder (how many files, the last by name). A journal account the books do not know, or one that is not a
 * cash account (so runway leaves it out), is a problem; so is a money account's file that does not read. `dirOf(ref)`:
 * the ref as a folder path, or null. `moneyOf(ref)`: a money account's document, or null (bankAccountsOf).
 */
export function bankAccountStates(finance, journal, { on, listed = [], dirOf = () => null, moneyOf = () => null }) {
    return bankAccountsOf(finance, moneyOf).map(b => {
        const problems = [];
        if (b.missing) problems.push({ key: 'missingMoneyFile', values: { file: b.file } });
        let balance = null;
        if (b.ledger && journal) {
            if (!known(journal, b.ledger)) problems.push({ key: 'unknownAccount', values: { account: b.ledger } });
            else {
                balance = accountTotal(journal, b.ledger, { to: on });
                if (!isCash(journal, b.ledger) && !['card', 'loan', 'credit-line'].includes(b.kind)) problems.push({ key: 'notCash', values: { account: b.ledger } });
            }
        }
        const open = !(b.closed && b.closed <= on);
        return { ...b, open, balance, statements: b.statements ? folderFiles(listed, dirOf(b.statements)) : null, problems };
    });
}
/**
 * Each payroll as the books see it: its cost last calendar month and in the fiscal year so far (`fiscalFrom` to `on`)
 * from its journal account, its registers folder, and the employees the people folder says are active (one count for
 * the company: a payroll does not say whom it pays). Wages are never computed here: the provider's registers say them.
 */
export function payrollStates(finance, journal, { on, fiscalFrom, listed = [], dirOf = () => null, people = null }) {
    const lastMonth = monthsBefore(monthOf(on), 1);
    const employees = people ? new Set(people.engagements.filter(e => e.kind === 'employee').map(e => e.personPath)).size : null;
    const contractors = people ? new Set(people.engagements.filter(e => e.kind === 'contractor').map(e => e.personPath)).size : null;
    return (finance?.payroll ?? []).map(p => {
        const problems = [];
        let month = null, year = null;
        if (p.ledger && journal) {
            if (!known(journal, p.ledger)) problems.push({ key: 'unknownAccount', values: { account: p.ledger } });
            else {
                month = accountTotal(journal, p.ledger, { from: `${lastMonth}-01`, to: monthEnd(lastMonth) });
                year = accountTotal(journal, p.ledger, { from: fiscalFrom, to: on });
            }
        }
        return { ...p, lastMonth: month, month: lastMonth, yearToDate: year, registers: p.register ? folderFiles(listed, dirOf(p.register)) : null, employees, contractors, problems };
    });
}

// ── investor updates (dated drafts, never sent) ─────────────────────────────────────────────────────────────────────
/** An investor update's file name for a day. */
export const investorUpdateName = on => `${on}${UPDATE_EXT}`;
/** The dated investor updates among `listed` paths (`<YYYY-MM-DD> investor update.page.<code>` anywhere), newest first: [{ path, date }]. */
export function investorUpdates(listed) {
    return listed.map(p => ({ path: p, m: /(?:^|\/)(\d{4}-\d{2}-\d{2}) investor update\.page\.(?:tsx|jsx|py|rs)$/i.exec(p) }))
        .filter(u => u.m).map(u => ({ path: u.path, date: u.m[1] }))
        .sort((a, b) => b.date.localeCompare(a.date) || b.path.localeCompare(a.path));
}
/**
 * The figures of an investor update on `on`, from the books (`journal`, valued in `base`), the cap table (`cap`, as
 * `readCapTable` gives it) and the people (`people`, as `readPeople` gives it). Each figure the files cannot give is
 * null and named in `unknown`, never estimated.
 */
export function investorUpdateFigures({ journal = null, base = null, cap = null, people = null, on, fiscalFrom, months = 3 }) {
    const unknown = [], out = { on, base, fiscalFrom };
    if (journal) {
        const r = runway(journal, { on, months, base });
        Object.assign(out, { commodity: r.commodity, cash: r.cash, burn: r.burn, grossBurn: r.grossBurn, runwayMonths: r.runwayMonths, outOfCashOn: r.outOfCashOn, runwayState: r.state, window: { from: r.from, to: r.to, counted: r.counted } });
        const lastMonth = monthsBefore(monthOf(on), 1);
        const sum = (from, to, type) => {
            const o = {};
            for (const [a, per] of balances(journal, { from, to })) if (accountType(journal, a) === type) for (const [c, q] of per) add(o, c, type === 'R' ? -q : q);
            const v = valued(o, journal, to, base);
            return v ? v[r.commodity] ?? 0n : null;
        };
        out.revenueLastMonth = sum(`${lastMonth}-01`, monthEnd(lastMonth), 'R');
        out.revenueYearToDate = sum(fiscalFrom, on, 'R');
        out.expensesYearToDate = sum(fiscalFrom, on, 'X');
        out.netIncomeYearToDate = out.revenueYearToDate === null || out.expensesYearToDate === null ? null : out.revenueYearToDate - out.expensesYearToDate;
        out.lastMonth = lastMonth;
        if (r.state === 'unknown') unknown.push('runway');
    }
    else unknown.push('books');
    if (cap && !cap.missing && cap.totals) out.cap = { holders: cap.holders.length, outstanding: cap.totals.outstanding, fullyDiluted: cap.totals.fullyDiluted, pool: cap.totals.pool };
    else unknown.push('cap table');
    if (people) {
        const kinds = k => new Set(people.engagements.filter(e => e.kind === k).map(e => e.personPath)).size;
        out.people = { employees: kinds('employee'), contractors: kinds('contractor'), active: people.people.filter(p => p.active).length };
    }
    else unknown.push('people');
    out.unknown = unknown;
    return out;
}
/** A JS string literal for a page's text (escapes quotes, backslashes and line breaks). */
const lit = s => `{${JSON.stringify(String(s))}}`;
/**
 * An investor update as a page in code (`.page.tsx`, docs/formats.md § a workbook, a page and a deck in code): the
 * figures from `investorUpdateFigures`, each with where it comes from, then the sections a person or an agent writes
 * (highlights, lowlights, asks), empty. It says it is a draft. It is written as a new file and never sent: sharing or
 * mailing it stays a person's act.
 */
export function investorUpdatePage(figures, { company }) {
    const c = figures.commodity ?? figures.base ?? '', m = q => (q === null || q === undefined ? 'unknown' : formatAmount(q, c));
    const shares = q => formatQuantity(q, 0);
    const lines = [];
    if ('cash' in figures) {
        lines.push(`Cash on ${figures.on}: ${m(figures.cash)}`);
        const w = figures.window?.counted ? ` (the mean of ${figures.window.counted} month${figures.window.counted === 1 ? '' : 's'}, ${figures.window.from} to ${figures.window.to})` : '';
        lines.push(figures.runwayState === 'not-burning' ? `Net burn: none: cash grew${w}` : `Net burn: ${m(figures.burn)} a month${w}`);
        if (figures.grossBurn !== null) lines.push(`Gross burn: ${m(figures.grossBurn)} a month`);
        if (figures.runwayMonths) lines.push(`Runway: ${runwayText(figures.runwayMonths)} months at that burn, to about ${figures.outOfCashOn}`);
        lines.push(`Revenue in ${figures.lastMonth}: ${m(figures.revenueLastMonth)}`);
        lines.push(`Revenue this fiscal year (from ${figures.fiscalFrom}): ${m(figures.revenueYearToDate)}`);
        lines.push(`Net income this fiscal year: ${m(figures.netIncomeYearToDate)}`);
    }
    if (figures.people) lines.push(`People: ${figures.people.employees} employees, ${figures.people.contractors} contractors`);
    if (figures.cap) lines.push(`Shares: ${shares(figures.cap.outstanding)} outstanding, ${shares(figures.cap.fullyDiluted)} fully diluted, ${figures.cap.holders} holders`);
    const unknown = figures.unknown?.length ? [`    <p>${lit(`Not in this draft, because the company's files do not give it: ${figures.unknown.join(', ')}.`)}</p>`] : [];
    const title = `${company} investor update, ${figures.on}`;
    // i18n-ignore: the text of a code file, not of the shell
    return [
        `// ${title}: a draft page. The figures come from the company's books, cap table and people on ${figures.on}`,
        '// (the company app computed them). The sections below are for a person or an agent to write. Nothing sends this',
        '// page: sharing it or mailing it is your own act.',
        'export default () => (',
        `  <page title=${JSON.stringify(title)}>`,
        `    <h1>${lit(title)}</h1>`,
        `    <p>${lit(`A draft of ${figures.on}. Not sent.`)}</p>`,
        '    <h2>Numbers</h2>',
        ...lines.map(l => `    <bullet>${lit(l)}</bullet>`),
        ...unknown,
        '    <h2>Highlights</h2>',
        '    <p />',
        '    <h2>Lowlights</h2>',
        '    <p />',
        '    <h2>Asks</h2>',
        '    <p />',
        '  </page>',
        ');',
        ''
    ].join('\n');
}

// ── data rooms ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Each data room on `on`: open (its end is later, or it has none), ending soon (within `soonDays`), or ended; and each
 * document it includes, with `missing` when no file is there now (a share of it would reach nothing there). `pathOf(ref)`:
 * the ref as a path in the listing, or null for an address elsewhere (shown, not checked).
 */
export function dataRoomStates(finance, { on, listed = [], pathOf = () => null, soonDays = 14 }) {
    const have = new Set(listed);
    return (finance?.dataRooms ?? []).map(r => {
        const state = !r.expires ? 'no-end' : r.expires < on ? 'ended' : r.expires <= addDays(on, soonDays) ? 'ending' : 'open';
        const include = (r.include ?? []).map(x => {
            const path = pathOf(x.document);
            return { ...x, path, missing: path !== null && !have.has(path) };
        });
        return { ...r, state, include, sections: [...new Set(include.map(x => x.section).filter(Boolean))] };
    });
}
/**
 * The accesses of a data room's link, from its access log's records (each `{ t, event: "read", path, visitor }`, `t` an
 * ISO 8601 instant or milliseconds since the epoch, `visitor` an opaque key; the platform writes them, docs/shares.md §
 * a data room): how many reads, of how many documents, by how many visitors, the first and the last (milliseconds), and
 * the reads per document. A record that is no read is skipped. No record is no read recorded, never "nobody looked".
 */
export function accessSummary(records = []) {
    const time = r => typeof r?.t === 'number' ? r.t : typeof r?.t === 'string' ? Date.parse(r.t) : NaN;
    const rows = records.filter(r => r && Number.isFinite(time(r)) && (r.event === undefined || r.event === 'read'));
    const per = new Map(), visitors = new Set();
    for (const r of rows) {
        if (r.visitor) visitors.add(r.visitor);
        if (r.path) per.set(r.path, (per.get(r.path) ?? 0) + 1);
    }
    const times = rows.map(time).sort((a, b) => a - b);
    return { reads: rows.length, documents: per.size, visitors: visitors.size, first: times[0] ?? null, last: times.at(-1) ?? null, perDocument: [...per.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([path, reads]) => ({ path, reads })) };
}
/**
 * The access logs among `listed` paths: each run a data room's link records into (`runs/data-room-<link id>/`, its
 * `run.json` names the room), → [{ run, records }] for the caller to read: `run` the run.json's path, `records` its
 * access stream's records file (pure).
 */
export function accessLogs(listed = []) {
    const have = new Set(listed);
    return listed.filter(p => /(^|\/)runs\/data-room-[^/]+\/run\.json$/.test(p))
        .map(run => ({ run, records: `${run.slice(0, -'run.json'.length)}streams/access@cloud/records.jsonl` }))
        .map(x => ({ ...x, records: have.has(x.records) ? x.records : null }));
}

// ── what falls due ─────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The finance's dates between `from` and `to`, in the shape `deadlines()` gives (./company.js): each data room's last
 * day, and the day cash ends at the current burn (`runway`, from `runway()`; a forecast, said so in its note).
 */
export function financeDeadlines(company, { from, to, runway: r = null }) {
    const out = [];
    for (const room of company?.finance?.dataRooms ?? [])
        if (room.expires && room.expires >= from && room.expires <= to)
            out.push({ key: `finance:data-room:${room.name}`, date: room.expires, name: `data room ${room.name} ends`, jurisdiction: null, applies: 'yes', note: 'its share stops opening after this day', sources: [], ref: null, source: 'finance' });
    if (r?.state === 'burning' && r.outOfCashOn && r.outOfCashOn >= from && r.outOfCashOn <= to)
        out.push({ key: 'finance:out-of-cash', date: r.outOfCashOn, name: 'cash ends at the current burn', jurisdiction: null, applies: 'yes', note: `a forecast: ${runwayText(r.runwayMonths)} months of cash at the mean net burn of ${r.counted} months`, sources: [], ref: null, source: 'finance' });
    return out.sort((a, b) => a.date.localeCompare(b.date));
}
