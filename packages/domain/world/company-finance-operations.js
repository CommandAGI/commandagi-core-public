/**
 * A COMPANY'S FINANCE OPERATIONS, declared once (docs/operations-and-tools.md § the company app; docs/formats.md §
 * companies, "finance"; docs/company-substrate.md § finance operations). They join the company's own
 * (./company-operations.js `COMPANY_OPERATIONS`): the company app's op panel and the local host's `company_*` tools run
 * the same `run(params, ctx)`, with the `ctx` that module describes and, where a ctx gives it, `ctx.list(ref)` →
 * Promise<[name]>: the names of the files directly in the folder a ref names (without it, the people are not counted).
 *
 *   addBudget              (`company_add_budget`) a goal of the budget: a periodic transaction in the budget journal
 *                          (`finance.budget`, else the books), as hledger reads budgets
 *   runway                 (`company_runway`) cash, burn and runway on a day, from the books; it writes nothing
 *   postSalesHere          (`company_post_sales_here`) the books include the journal the seller's `books.sales` setting names:
 *                          one `include` line, with a comment that names who added it and the day; a person confirms it
 *   draftInvestorUpdate    (`company_draft_investor_update`) a dated investor update, a page in code in the company's
 *                          `Documents/` folder, with its figures from the books, the cap table and the people; the
 *                          words are left for a person or an agent; and its `<Paper kind="investor-update"
 *                          status="draft">` through `ctx.saveCompany`. It is a draft: nothing sends it
 *
 * Each reads the files as they are now and checks everything before it writes: a refusal writes nothing. Amounts in a
 * result are text ("12,000.00 USD"). Pure.
 */
import { readJournal, parseQuantity, readCapTable, readPeople, resolveRef, validDate, addDays, accountType, formatAmount, OCF_LISTS, PERIODS } from './company.js';
import { relativeRef, salesJournalHeader, salesJournalPath } from './company-sales.js';
import { budgetLine, investorUpdateFigures, investorUpdateName, investorUpdatePage, runway, runwayText } from './company-finance.js';

const ROOT = 'workbench.company';

/** The English of these declarations; ./company-operations.js merges it into the company's catalog. */
export const FINANCE_MESSAGES = {
    operations: {
        addBudget: {
            label: 'Add a budget line',
            description: 'Add a goal to the company\'s budget: a periodic transaction (hledger\'s budget form) for one revenue or expense account, balanced by another account, from a start date. It is a goal, not a record: no balance changes.',
            params: { from: 'From', period: 'Period', account: 'Account', amount: 'Amount each period', commodity: 'Commodity', against: 'Balanced by', description: 'Description' },
            values: { period: { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' } },
        },
        runway: {
            label: 'Runway',
            description: 'Say the company\'s cash, net and gross burn and runway on a day, from its books: the burn is the mean net outflow of the whole months before that day. It writes nothing.',
            params: { date: 'Date', months: 'Burn over (months)' },
        },
        postSalesHere: {
            label: 'Post my sales here',
            description: 'Add the one line to the company\'s books that includes the journal your paid orders post to (the books.sales setting names it), so the sales count in the cash, burn and runway. The line carries a comment that names who added it. Nothing else changes; the platform adds each sale to that journal.',
            params: {},
        },
        draftInvestorUpdate: {
            label: 'Draft an investor update',
            description: 'Write a dated investor update as a page in the company\'s Documents folder: cash, burn and runway, revenue, people and shares, computed from its files on that day, and empty sections for the words. It is a draft. Nothing sends it.',
            params: { date: 'Date', months: 'Burn over (months)' },
        },
    },
    errors: {
        noBudgetBooks: 'The company names no budget journal and no books',
        budgetAccount: '{account} is not a revenue or expense account of the books: a budget line is a goal for one of those',
        burnMonths: 'The burn is the mean of 1 to 24 months',
        noSalesJournal: 'No sales journal is set: the books.sales setting of your account names the journal your sales post to',
        salesOutsideBooks: '{path} is not in the books\' folder, and a journal includes only files under its own folder: set books.sales to a journal there',
        salesIncluded: 'The books include {path} already',
        noPrincipal: 'This change is recorded with who made it, and no one is signed in here',
        noDocumentsFolder: 'The company names no folder of its own to keep documents in',
    },
};
// The company's own refusals (./company-operations.js) that these say too, by the same keys.
const SHARED = { noBooks: 'the company names no journal', date: '{date} is not a date', noJournal: 'no journal at {path} yet', amount: 'the amount is a positive number (1234.56)', period: 'the period is one of daily, weekly, monthly, quarterly, yearly', noAccount: 'the journal has no account {account}: declare it in the journal first', sameAccount: 'the same account is in two postings', exists: '{path} is there already' };
const english = key => FINANCE_MESSAGES.errors[key] ?? SHARED[key] ?? key;
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(ctx.say ? ctx.say(key, english(key), values) : fill(english(key), values)), { human: true });
const label = id => `${ROOT}.operations.${id}.label`;
const folder = ref => String(ref).replace(/\/?$/, '/');
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const DECIMAL = '^\\d[\\d,]*(\\.\\d{1,8})?$';
const MONTHS = { type: 'integer', minimum: 1, maximum: 24, default: 3, description: 'How many whole months before that day the burn is the mean of.' };
const day = (ctx, date) => { if (!validDate(date)) throw refused(ctx, 'date', { date }); return date; };
const burnMonths = (ctx, months = 3) => { if (!Number.isInteger(months) || months < 1 || months > 24) throw refused(ctx, 'burnMonths', {}); return months; };

/** The books journal, read with its includes: { ref, text, journal }, a refusal (`missing`), or null. */
async function books(ctx, missing) {
    const ref = ctx.company?.standard?.enabled ? ctx.company.standard.books : null;
    if (!ref) {
        if (missing) throw refused(ctx, missing, {});
        return null;
    }
    const text = await ctx.read(ref);
    if (text === null) {
        if (missing) throw refused(ctx, 'noJournal', { path: ref });
        return null;
    }
    return { ref, text, journal: (await readJournal({ read: p => ctx.read(p), ref, text })).journal };
}
/** The journal's own money: the place's currency when the journal keeps it, else its first commodity. */
const baseOf = (journal, currency) => journal.commodities.includes(currency) ? currency : journal.commodities.find(Boolean) ?? currency ?? null;

// ── the budget ──────────────────────────────────────────────────────────────────────────────────────────────────

export const addBudgetOperation = Object.freeze({
    id: 'addBudget',
    label: label('addBudget'),
    icon: 'target',
    params: {
        type: 'object',
        properties: {
            from: { ...DATE, description: 'The first day the goal applies (YYYY-MM-DD).' },
            period: { type: 'string', enum: [...PERIODS], 'x-widget': 'select', default: 'monthly', description: 'How often the goal recurs.' },
            account: { type: 'string', pattern: '\\S', 'x-pick': 'account', description: 'The revenue or expense account of the books the goal is for (Expenses:Rent).' },
            amount: { type: 'string', pattern: DECIMAL, description: 'The goal each period as decimal text, more than zero (2000).' },
            commodity: { type: 'string', pattern: '\\S', description: 'The goal\'s commodity (USD, €). Absent: the journal\'s first commodity, else the currency of the company\'s jurisdiction.' },
            against: { type: 'string', pattern: '\\S', 'x-pick': 'account', description: 'The account that balances the goal (Assets:Cash). Absent: the books\' first cash account.' },
            description: { type: 'string', default: '', description: 'What the goal is.' },
        },
        required: ['from', 'period', 'account', 'amount'],
        additionalProperties: false,
    },
    defaults: ctx => ({ from: ctx.today(), period: 'monthly' }),
    async run(p, ctx) {
        const from = day(ctx, p.from);
        if (!PERIODS.includes(p.period)) throw refused(ctx, 'period', {});
        const b = await books(ctx, null), target = ctx.company?.finance?.budget ?? b?.ref ?? null;
        if (!target && !ctx.company?.standard?.books) throw refused(ctx, 'noBudgetBooks', {});
        if (!b) throw refused(ctx, 'noJournal', { path: ctx.company.standard.books });
        const account = String(p.account ?? '').trim();
        if (!b.journal.accounts.has(account)) throw refused(ctx, 'noAccount', { account });
        if (!['R', 'X'].includes(accountType(b.journal, account))) throw refused(ctx, 'budgetAccount', { account });
        const against = String(p.against ?? '').trim() || [...b.journal.accounts.keys()].find(a => accountType(b.journal, a) === 'C') || '';
        if (!b.journal.accounts.has(against)) throw refused(ctx, 'noAccount', { account: against });
        if (against === account) throw refused(ctx, 'sameAccount', {});
        const q = parseQuantity(String(p.amount).replace(/,/g, ''), '.');
        if (q === null || q <= 0n) throw refused(ctx, 'amount', {});
        const commodity = String(p.commodity ?? '').trim() || b.journal.commodities.find(Boolean) || ctx.currency || '';
        const entry = budgetLine({ period: p.period, from, account, amount: q, commodity, against, description: p.description });
        const before = target === b.ref ? b.text : await ctx.read(target);
        // A budget journal that is not there yet starts with a header that says what it is and how hledger reads it.
        const name = ref => ref.split('/').pop();
        // i18n-ignore: the text of a journal file, not of the shell
        const head = `; ${ctx.company.name}: budget (hledger periodic transactions; https://hledger.org/budgeting.html)\n; read beside the books: hledger -f ${name(b.ref)} -f ${name(target)} balance --budget --monthly\n`;
        await ctx.write(target, before === null ? `${head}\n${entry}` : `${before.replace(/\s*$/, '')}\n\n${entry}`);
        return { journal: target, entry };
    },
});

// ── the sales journal ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where the seller's paid orders post and whether the books include it (the pane reads the same). `ctx.salesSetting`: the
 * value of the account's `books.sales' setting; `ctx.companyPath`: the company file's path from the Drive's root.
 * → { ref (from the company's folder), include (the line's path, from the books' folder), included } or null.
 */
export async function salesBooks(ctx) {
    const setting = ctx.salesSetting, path = setting ? salesJournalPath(setting.journal) : null, b = await books(ctx, null);
    if (!path || !b || !ctx.companyPath) return null;
    const ref = relativeRef(ctx.companyPath, path), include = relativeRef(b.ref, ref);
    const { files } = await readJournal({ read: p => ctx.read(p), ref: b.ref, text: b.text });
    return { ref, include, included: files.includes(ref), outside: include.startsWith('..'), books: b, setting };
}

export const postSalesHereOperation = Object.freeze({
    id: 'postSalesHere',
    label: label('postSalesHere'),
    icon: 'link',
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run(p, ctx) {
        if (!ctx.by) throw refused(ctx, 'noPrincipal', {});
        if (!(await books(ctx, 'noBooks'))) throw refused(ctx, 'noBooks', {});
        const s = await salesBooks(ctx);
        if (!s) throw refused(ctx, 'noSalesJournal', {});
        if (s.outside) throw refused(ctx, 'salesOutsideBooks', { path: s.ref });
        if (s.included) throw refused(ctx, 'salesIncluded', { path: s.ref });
        // The journal is made with its header when no sale has made it yet: an include of a file that is not there stops hledger.
        if (await ctx.read(s.ref) === null) await ctx.write(s.ref, salesJournalHeader({ seller: ctx.company.name, accounts: s.setting.accounts }));
        // i18n-ignore: the text of a journal file, not of the shell
        const note = `; ${s.include}: included by ${ctx.by} on ${ctx.today()} (post my sales here)`;
        await ctx.write(s.books.ref, `${s.books.text.replace(/\s*$/, '')}\n\n${note}\ninclude ${s.include}\n`);
        return { books: s.books.ref, journal: s.ref, include: `include ${s.include}`, by: ctx.by, on: ctx.today() };
    },
});

// ── runway ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const runwayOperation = Object.freeze({
    id: 'runway',
    label: label('runway'),
    icon: 'chart',
    params: {
        type: 'object',
        properties: { date: { ...DATE, description: 'The day to say it on (YYYY-MM-DD): the books up to that day.' }, months: MONTHS },
        required: ['date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), months: 3 }),
    async run(p, ctx) {
        const on = day(ctx, p.date), months = burnMonths(ctx, p.months), b = await books(ctx, 'noBooks');
        const r = runway(b.journal, { on, months, base: baseOf(b.journal, ctx.currency) });
        const m = q => (q === null || q === undefined ? null : formatAmount(q, r.commodity));
        return {
            on, commodity: r.commodity, state: r.state, ...(r.why ? { why: r.why } : {}), cash: m(r.cash), netBurn: m(r.burn), grossBurn: m(r.grossBurn),
            runwayMonths: r.runwayMonths ? runwayText(r.runwayMonths) : null, outOfCashOn: r.outOfCashOn, window: { from: r.from, to: r.to, months: r.counted },
            perMonth: r.months.map(x => ({ month: x.month, in: m(x.in), out: m(x.out), net: m(x.net) })), unpriced: r.unpriced,
        };
    },
});

// ── investor updates ────────────────────────────────────────────────────────────────────────────────────────────

/** The cap table as `readCapTable` gives it, or null (no cap table, or one that does not read). */
async function capTable(ctx, on) {
    const ref = ctx.company?.standard?.enabled ? ctx.company.standard.captable : null;
    if (!ref) return null;
    const dir = folder(ref), mt = await ctx.read(`${dir}Manifest.ocf.json`);
    if (mt === null) return null;
    try {
        const manifest = JSON.parse(mt), files = {};
        for (const list of Object.keys(OCF_LISTS))
            for (const f of manifest[list] ?? []) {
                const at = String(f.filepath).replace(/^\.\//, ''), t = await ctx.read(`${dir}${at}`);
                if (t !== null) try { files[at] = JSON.parse(t); } catch { /* the cap table pane says it */ }
            }
        return readCapTable({ manifest, files, on });
    }
    catch { return null; }
}
/** The people as `readPeople` gives them, when the ctx can list their folder; else null. */
async function people(ctx, on) {
    const ref = ctx.company?.standard?.enabled ? ctx.company.standard.people : null;
    if (!ref || !ctx.list) return null;
    const dir = folder(ref), cards = [], engagements = [];
    for (const n of await ctx.list(dir)) {
        if (!/\.vcf$/i.test(n) && !n.endsWith('.engagement.json')) continue;
        const t = await ctx.read(`${dir}${n}`);
        if (t === null) continue;
        if (/\.vcf$/i.test(n)) cards.push({ path: n, text: t });
        else try { engagements.push({ path: n, json: JSON.parse(t) }); } catch { /* the people pane says it */ }
    }
    return readPeople({ cards, engagements, on });
}
/** The first day of the fiscal year `on` is in, from the entity's fiscal year end ("12-31" when it states none). */
export function fiscalYearStart(company, on) {
    const [fm, fd] = String(company?.entity?.fiscalYearEnd || '12-31').split('-').map(Number), y = +on.slice(0, 4);
    let lastEnd = `${y}-${String(fm).padStart(2, '0')}-${String(fd).padStart(2, '0')}`;
    if (lastEnd >= on) lastEnd = `${y - 1}${lastEnd.slice(4)}`;
    return addDays(lastEnd, 1);
}
/** The company's documents folder: `Documents/` in the first folder of its `files` (as the lead's documents keep them). */
export function documentsFolder(company) {
    const own = resolveRef('x', (company?.files ?? []).find(f => f.endsWith('/')) ?? '')?.path;
    return own ? `${folder(own)}Documents/` : null;
}

export const draftInvestorUpdateOperation = Object.freeze({
    id: 'draftInvestorUpdate',
    label: label('draftInvestorUpdate'),
    icon: 'file',
    params: {
        type: 'object',
        properties: {
            date: { ...DATE, description: 'The day the update is of (YYYY-MM-DD): its figures are the files on that day, and its file is named after it.' },
            months: MONTHS,
        },
        required: ['date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), months: 3 }),
    async run(p, ctx) {
        const on = day(ctx, p.date), months = burnMonths(ctx, p.months), dir = documentsFolder(ctx.company);
        if (!dir) throw refused(ctx, 'noDocumentsFolder', {});
        const path = `${dir}${investorUpdateName(on)}`;
        if (await ctx.read(path) !== null) throw refused(ctx, 'exists', { path });
        const b = await books(ctx, null);
        const figures = investorUpdateFigures({ journal: b?.journal ?? null, base: b ? baseOf(b.journal, ctx.currency) : null, cap: await capTable(ctx, on), people: await people(ctx, on), on, fiscalFrom: fiscalYearStart(ctx.company, on), months });
        await ctx.write(path, investorUpdatePage(figures, { company: ctx.company.name }));
        // The page is a typed document of the company: a draft paper that refs it (docs/company-substrate.md § documents).
        const paper = { kind: 'investor-update', title: `${ctx.company.name} investor update, ${on}`, file: path, status: 'draft' };
        const next = { ...ctx.company, papers: [...(ctx.company.papers ?? []), paper] }, result = { path, unknown: figures.unknown, paper };
        await ctx.saveCompany(next);
        return result;
    },
});

export const FINANCE_OPERATIONS = [addBudgetOperation, postSalesHereOperation, runwayOperation, draftInvestorUpdateOperation];
