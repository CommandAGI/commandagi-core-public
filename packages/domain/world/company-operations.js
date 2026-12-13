/**
 * THE COMPANY'S OPERATIONS, declared once (docs/operations-and-tools.md § the company app). A company is code
 * (`<Name>.company.tsx`) that points at plain files: an hledger journal, an Open Cap Table Format folder, vCards with
 * one engagement file each, matters and tasks. These are its parameterized one-shot verbs. One declaration each makes
 * the op panel the company app opens (workbench/op-panel.js, from react/apps/company.jsx) and the local host's MCP
 * tool with its validation (`company_add_entry`, `company_add_stakeholder`, `company_add_stock_class`,
 * `company_issue_shares`, `company_add_stock_plan`, `company_add_vesting_terms`, `company_grant_options`,
 * `company_issue_warrant`, `company_issue_convertible`, `company_add_person`, `company_new_matter`, and the equity
 * instruments of ./company-equity-operations.js: `company_issue_safe`, `company_issue_note`, `company_add_valuation`,
 * `company_exercise`, `company_exercise_warrant`, `company_record_vesting_event`, `company_add_round`, `company_pro_forma_round`), and the brands' of
 * ./company-brand.js: `company_add_brand`, `company_add_brand_domain`, `company_add_brand_handle`,
 * `company_add_brand_mark`, `company_brand_check`; and the pipeline's of ./company-deals-operations.js: `company_add_deal`,
 * `company_move_deal`.
 *
 * `run(params, ctx)` is the same function in both places; only `ctx` differs. It reads the files as they are now,
 * checks everything, and only then writes: a refusal writes nothing. The contract of `ctx`:
 *
 *   ctx.company            the company as its code declares it (./company.js `validateCompany` finds no problem). Its
 *                          refs (`standard.books`, `standard.captable` …) are paths from the company file's folder
 *   ctx.read(ref)          → Promise<text | null>: the file that a ref from the company file's folder names; null
 *                          when no file is there
 *   ctx.write(ref, text)   → Promise: writes that file whole (its folders are made); throws when the place is read-only
 *   ctx.today()            → 'YYYY-MM-DD': the calendar day of the one who asks (the cap table's `as_of`)
 *   ctx.now()              → an ISO 8601 instant (the manifest's `generated_at`)
 *   ctx.uuid()             → a new id (an OCF object's `id`, a security's id)
 *   ctx.currency           the currency of the company's jurisdiction: the first `currency` along its chain in the
 *                          jurisdiction catalog (./jurisdictions.js `jurisdictionChain`), or null when it has none
 *   ctx.say(key, english, values)
 *                          a refusal in the reader's language (the shell's resolver, key
 *                          `workbench.company.errors.<key>`); default: the English
 *   ctx.taskFile(dir, title)
 *                          → Promise<{ name, text }>: a free file name in `dir` and the code of a new task. Only
 *                          `newTask` calls it and only the page gives it: an agent makes a task with the platform's
 *                          `task_create`
 *
 * A panel starts from `defaults(ctx)` (today, the jurisdiction's currency); an agent's call does not, so a date is
 * required and an absent currency falls back inside `run` as its description says.
 *
 * Amounts are decimal text ("1234.56"), never a number: the books and the cap table keep exact quantities.
 *
 * Pure: no DOM, no network, and no import of the layer (see ./world-operations.js).
 */
import {
    readJournal, parseQuantity, journalEntry, periodicEntry, appendEntry, withItem, refreshManifest, ocfFile, stakeholderItem,
    stockClassItem, stockIssuanceItem, stockPlanItem, equityCompensationIssuanceItem, vestingTermsItem, vestingStartItem,
    warrantIssuanceItem, convertibleIssuanceItem, readCapTable, validateEngagement, engagementFileName, fileStem, validDate,
    resolveRef, formatQuantity, parseDate, ymd,
    OCF_LISTS, ENGAGEMENT_KINDS, PAY_PER, ENGAGEMENT_FORMAT, COMPENSATION_TYPES, CONVERTIBLE_TYPES, PERIODS,
} from './company.js';
import { SUBSTRATE_MESSAGES, SUBSTRATE_OPERATIONS } from './company-substrate-operations.js';
import { FINANCE_MESSAGES, FINANCE_OPERATIONS } from './company-finance-operations.js';
import { FILING_MESSAGES, FILING_OPERATIONS } from './company-filing-operations.js';
import { EQUITY_MESSAGES, equityOperations } from './company-equity-operations.js';
import { BRAND_FINDINGS, BRAND_MESSAGES, BRAND_OPERATIONS } from './company-brand.js';
import { GOVERNANCE_MESSAGES, GOVERNANCE_OPERATIONS } from './company-governance-operations.js';
import { DEALS_MESSAGES, DEALS_OPERATIONS } from './company-deals-operations.js';

export const COMPANY_ROOT = 'workbench.company';

/** The English catalog of these declarations (the shell's English is its code's; es and zh-Hans are in workbench.json). */
export const COMPANY_MESSAGES = {
    operations: {
        addEntry: {
            label: 'Add a journal entry',
            description: 'Add a transaction to the company\'s books (its hledger journal): two postings or more, each to one account. One posting may have no amount: it is the rest, so the transaction balances.',
            params: { date: 'Date', description: 'Description', postings: 'Postings' },
            items: { postings: { account: 'Account', amount: 'Amount', commodity: 'Commodity' } },
        },
        addRecurring: {
            label: 'Add a recurring entry',
            description: 'Add a periodic transaction to the company\'s books (its hledger journal): the same two postings or more on every date the period gives, from a start date. It is a forecast: it never changes a balance.',
            params: { from: 'From', period: 'Period', description: 'Description', postings: 'Postings' },
            items: { postings: { account: 'Account', amount: 'Amount', commodity: 'Commodity' } },
            values: { period: { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' } },
        },
        addStakeholder: {
            label: 'Add a stakeholder',
            description: 'Add a stakeholder to the company\'s cap table (its Open Cap Table Format folder): a person or an institution that can hold its securities.',
            params: { name: 'Stakeholder name', type: 'Stakeholder type' },
            values: { type: { INDIVIDUAL: 'Individual', INSTITUTION: 'Institution' } },
        },
        addStockClass: {
            label: 'Add a stock class',
            description: 'Add a class of stock to the company\'s cap table, with the number of shares the company may issue of it.',
            params: { name: 'Class name', classType: 'Class type', authorized: 'Authorized shares' },
            values: { classType: { COMMON: 'Common', PREFERRED: 'Preferred' } },
        },
        issueShares: {
            label: 'Issue shares',
            description: 'Issue shares of a stock class to a stakeholder: a stock issuance in the cap table\'s transactions.',
            params: { stakeholder: 'To', stockClass: 'Class', quantity: 'Quantity', price: 'Price per share', currency: 'Currency', date: 'Date' },
        },
        addStockPlan: {
            label: 'Add a stock plan',
            description: 'Add a plan to the company\'s cap table: shares it reserves for equity compensation, which its grants are counted against.',
            params: { name: 'Plan name', reserved: 'Reserved shares', stockClass: 'Class' },
        },
        addVestingTerms: {
            label: 'Add vesting terms',
            description: 'Add a vesting schedule that grants can name: monthly installments from a start date, none vesting before the cliff.',
            params: { name: 'Name', months: 'Months', cliff: 'Cliff (months)' },
        },
        grantOptions: {
            label: 'Grant options',
            description: 'Grant options under a stock plan to a stakeholder: an equity compensation issuance in the cap table\'s transactions. The plan must have that many shares left. With vesting terms, the grant vests on them from its vesting start.',
            params: { stakeholder: 'To', plan: 'Plan', stockClass: 'Class', quantity: 'Options', price: 'Exercise price per share', currency: 'Currency', date: 'Date', compensationType: 'Kind', expires: 'Expires', vesting: 'Vesting terms', vestingStart: 'Vesting starts' },
            values: { compensationType: { OPTION_ISO: 'Incentive stock option', OPTION_NSO: 'Non-statutory option', RSU: 'Restricted stock unit' } },
        },
        issueWarrant: {
            label: 'Issue a warrant',
            description: 'Issue a warrant, the right to buy shares at a stated price: a warrant issuance in the cap table.',
            params: { stakeholder: 'To', quantity: 'Quantity', exercisePrice: 'Exercise price per share', purchasePrice: 'Purchase price', currency: 'Currency', date: 'Date', expires: 'Expires', stockClass: 'Class' },
        },
        issueConvertible: {
            label: 'Issue a convertible',
            description: 'Record a convertible note or SAFE that will become shares on its terms: a convertible issuance in the cap table. Its terms are your words, written as a custom conversion mechanism.',
            params: { stakeholder: 'To', type: 'Kind', amount: 'Amount invested', currency: 'Currency', terms: 'Conversion terms', maturity: 'Matures', date: 'Date' },
            values: { type: { NOTE: 'Note', SAFE: 'SAFE', CONVERTIBLE_SECURITY: 'Convertible security' } },
        },
        addPerson: {
            label: 'Add a person',
            description: 'Record a person who works with the company: a vCard and one engagement file in its people folder.',
            params: { name: 'Name', email: 'Email', role: 'Role', kind: 'Engagement', workJurisdiction: 'Works in', start: 'Start', pay: 'Pay', currency: 'Currency', per: 'Per' },
            values: {
                kind: { employee: 'Employee', contractor: 'Contractor', officer: 'Officer', director: 'Director', advisor: 'Advisor', other: 'Other' },
                per: { hour: 'Hour', day: 'Day', week: 'Week', month: 'Month', year: 'Year', project: 'Project' },
            },
        },
        newMatter: {
            label: 'New matter',
            description: 'Start a matter in the company\'s matters folder: an empty case or RFC file, a draft until it is filed.',
            params: { name: 'Matter name', kind: 'Kind' },
            values: { kind: { case: 'Case', rfc: 'RFC' } },
        },
        newTask: {
            label: 'New task',
            description: 'Make a task file in the Tasks folder of the company\'s own folder.',
            params: { title: 'Title' },
        },
        ...SUBSTRATE_MESSAGES.operations,
        ...FINANCE_MESSAGES.operations,
        ...FILING_MESSAGES.operations,
        ...EQUITY_MESSAGES.operations,
        ...BRAND_MESSAGES.operations,
        ...GOVERNANCE_MESSAGES.operations,
        ...DEALS_MESSAGES.operations,
    },
    errors: {
        ...EQUITY_MESSAGES.errors,
        date: '{date} is not a date',
        noBooks: 'The company names no journal',
        noJournal: 'No journal at {path} yet',
        amount: 'The amount is a positive number (1234.56)',
        period: 'The period is one of daily, weekly, monthly, quarterly, yearly',
        postings: 'A transaction needs two postings or more',
        elided: 'Only one posting may be left without an amount',
        noAccount: 'The journal has no account {account}: declare it in the journal first',
        sameAccount: 'The same account is in two postings',
        noCapTable: 'The company names no cap table folder',
        noManifest: 'No OCF manifest in {dir} yet',
        manifest: 'The cap table in {dir} does not read: {why}',
        authorized: 'Authorized shares is a positive number',
        quantity: 'The quantity is a positive number',
        price: 'The price per share is a number, zero or more',
        noStakeholder: 'The cap table has no stakeholder {name}',
        noStockClass: 'The cap table has no stock class {name}',
        noStockPlan: 'The cap table has no stock plan {name}',
        reserved: 'The reserved shares are a positive number',
        pool: 'The plan {name} has {available} shares left to grant, not {quantity}',
        noVesting: 'The cap table has no vesting terms {name}',
        months: 'The months are a whole number from 1 to 600',
        cliff: 'The cliff is a whole number of months, no more than the months',
        vestingStart: 'Name the vesting terms the vesting start is for',
        noTerms: 'Say the conversion terms in your own words',
        expiry: 'The end date is after the date',
        classNeeded: 'Name the stock class: the plan does not name one class',
        ambiguous: 'The cap table has more than one {name}: give its id',
        noCurrency: 'Name the currency: the jurisdiction catalog gives none for this company',
        noPeople: 'The company names no people folder',
        pay: 'The pay is a positive number',
        engagement: 'The engagement does not fit: {why}',
        noMatters: 'The company names no matters folder',
        exists: '{path} is there already',
        noFolder: 'The company names no folder of its own to keep tasks in',
        ...SUBSTRATE_MESSAGES.errors,
        ...FINANCE_MESSAGES.errors,
        ...FILING_MESSAGES.errors,
        ...BRAND_MESSAGES.errors,
        ...GOVERNANCE_MESSAGES.errors,
        ...DEALS_MESSAGES.errors,
    },
    // A brand check's findings, each read by its code (react/apps/company-brand.jsx): `workbench.company.values.brandFindings.<code>`.
    values: { brandFindings: BRAND_FINDINGS },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, COMPANY_MESSAGES.errors[key], values) : COMPANY_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${COMPANY_ROOT}.operations.${id}.label`;
const folder = ref => String(ref).replace(/\/?$/, '/');
/** A part the standard keeps (`books`, `captable`, `people`, `matters`): its ref, or the refusal `missing`. */
function kept(ctx, part, missing) {
    const s = ctx.company?.standard, ref = s?.enabled ? s[part] : null;
    if (!ref)
        throw refused(ctx, missing, {});
    return ref;
}
/** Decimal text as an exact quantity, or null; `least`: the smallest quantity it may be. */
const quantity = (raw, least = 1n) => { const q = parseQuantity(String(raw).replace(/,/g, ''), '.'); return q === null || q < least ? null : q; };
const plainNumber = raw => String(raw).replace(/[,\s]/g, '');
function day(ctx, date) {
    if (!validDate(date))
        throw refused(ctx, 'date', { date });
    return date;
}

const DECIMAL = '^\\d[\\d,]*(\\.\\d{1,8})?$';
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const CURRENCY = { type: 'string', pattern: '^[A-Z]{3}$' };
/** A transaction's postings, for the ops that write one: each names an account and, all but one of them, an amount. */
const POSTINGS = {
    type: 'array',
    minItems: 2,
    description: 'The transaction\'s postings, two or more: each names an account and, all but one of them, an amount.',
    items: {
        type: 'object',
        properties: {
            account: { type: 'string', pattern: '\\S', 'x-pick': 'account', description: 'An account the journal has (Assets:Cash).' },
            amount: { type: 'string', pattern: `^(${DECIMAL.slice(1, -1)})?$`, default: '', description: 'The amount as decimal text, more than zero (1234.56). Leave one posting empty: it is the rest.' },
            commodity: { type: 'string', pattern: '\\S', description: 'The amount\'s commodity (USD, €). Absent: the journal\'s first commodity, else the currency of the company\'s jurisdiction.' },
        },
        required: ['account'],
        additionalProperties: false,
    },
};
/**
 * The postings of a call, checked against the journal: an account it does not have is refused (a mistyped name must
 * not become an account), no account twice, positive amounts, and at most one posting without one.
 */
function postingsOf(ctx, journal, items) {
    if (!Array.isArray(items) || items.length < 2)
        throw refused(ctx, 'postings', {});
    const fallback = journal.commodities.find(Boolean) || ctx.currency || '', out = [], seen = new Set();
    let elided = 0;
    for (const it of items) {
        const account = String(it?.account ?? '').trim();
        if (!journal.accounts.has(account))
            throw refused(ctx, 'noAccount', { account });
        if (seen.has(account))
            throw refused(ctx, 'sameAccount', {});
        seen.add(account);
        const raw = it?.amount === undefined || it?.amount === null ? '' : String(it.amount).trim();
        if (!raw) {
            if (++elided > 1)
                throw refused(ctx, 'elided', {});
            out.push({ account });
            continue;
        }
        const q = quantity(raw);
        if (q === null)
            throw refused(ctx, 'amount', {});
        out.push({ account, q, commodity: String(it?.commodity ?? '').trim() || fallback });
    }
    return out;
}

// ── books ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const addEntryOperation = Object.freeze({
    id: 'addEntry',
    label: label('addEntry'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            date: { ...DATE, description: 'The transaction\'s date (YYYY-MM-DD).' },
            description: { type: 'string', default: '', description: 'What the transaction is.' },
            postings: POSTINGS,
        },
        required: ['date', 'postings'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), postings: [{}, {}] }),
    async run(p, ctx) {
        const books = kept(ctx, 'books', 'noBooks'), date = day(ctx, p.date);
        const before = await ctx.read(books);
        if (before === null)
            throw refused(ctx, 'noJournal', { path: books });
        // The journal with its includes: an account declared in an included file is one the entry may use.
        const { journal } = await readJournal({ read: path => ctx.read(path), ref: books, text: before });
        const postings = postingsOf(ctx, journal, p.postings);
        const entry = journalEntry({ date, description: p.description, postings });
        await ctx.write(books, appendEntry(before, entry));
        return { journal: books, entry };
    },
});

export const addRecurringOperation = Object.freeze({
    id: 'addRecurring',
    label: label('addRecurring'),
    icon: 'loop',
    params: {
        type: 'object',
        properties: {
            from: { ...DATE, description: 'The first date the entry recurs from (YYYY-MM-DD).' },
            period: { type: 'string', enum: [...PERIODS], 'x-widget': 'select', description: 'How often the entry recurs.' },
            description: { type: 'string', default: '', description: 'What the recurring entry is.' },
            postings: POSTINGS,
        },
        required: ['from', 'period', 'postings'],
        additionalProperties: false,
    },
    defaults: ctx => ({ from: ctx.today(), period: 'monthly', postings: [{}, {}] }),
    async run(p, ctx) {
        const books = kept(ctx, 'books', 'noBooks'), from = day(ctx, p.from);
        if (!PERIODS.includes(p.period))
            throw refused(ctx, 'period', {});
        const before = await ctx.read(books);
        if (before === null)
            throw refused(ctx, 'noJournal', { path: books });
        const { journal } = await readJournal({ read: path => ctx.read(path), ref: books, text: before });
        const postings = postingsOf(ctx, journal, p.postings);
        const entry = periodicEntry({ period: p.period, from, description: p.description, postings });
        await ctx.write(books, appendEntry(before, entry));
        return { journal: books, entry };
    },
});

// ── cap table ───────────────────────────────────────────────────────────────────────────────────────────────────

const LIST_FILE = { stakeholders_files: 'Stakeholders.ocf.json', stock_classes_files: 'StockClasses.ocf.json', stock_plans_files: 'StockPlans.ocf.json', vesting_terms_files: 'VestingTerms.ocf.json', transactions_files: 'Transactions.ocf.json', valuations_files: 'Valuations.ocf.json', financings_files: 'Financings.ocf.json' };
/** The cap table folder as it is now: its manifest and each file the manifest lists that is there. */
async function capTable(ctx) {
    const dir = folder(kept(ctx, 'captable', 'noCapTable')), manifestText = await ctx.read(`${dir}Manifest.ocf.json`);
    if (manifestText === null)
        throw refused(ctx, 'noManifest', { dir });
    try {
        const manifest = JSON.parse(manifestText), texts = {}, items = {}, parsed = {};
        for (const [list, type] of Object.entries(OCF_LISTS))
            for (const f of manifest[list] ?? []) {
                const at = String(f.filepath).replace(/^\.\//, ''), text = await ctx.read(`${dir}${at}`);
                if (text === null)
                    continue;
                texts[at] = text;
                const json = parsed[at] = JSON.parse(text);
                (items[type] ??= []).push(...(json.items ?? []));
            }
        return { dir, manifestText, manifest, texts, parsed, items };
    }
    catch (e) {
        throw refused(ctx, 'manifest', { dir, why: e.message });
    }
}
/** Add `item` (or each of a list) to the first file of `list` (a list with no file gets its file), then the manifest
 * over the files now. */
async function addItem(ctx, cap, list, item) {
    const at = String(cap.manifest[list]?.[0]?.filepath ?? LIST_FILE[list]).replace(/^\.\//, '');
    // A file that is there but not in the manifest keeps its items.
    const had = cap.texts[at] ?? await ctx.read(`${cap.dir}${at}`) ?? JSON.stringify(ocfFile(OCF_LISTS[list]));
    const texts = { ...cap.texts, [at]: [item].flat().reduce(withItem, had) };
    await ctx.write(`${cap.dir}${at}`, texts[at]);
    await ctx.write(`${cap.dir}Manifest.ocf.json`, refreshManifest(cap.manifestText, texts, { asOf: ctx.today(), generatedAt: ctx.now() }));
    return `${cap.dir}${at}`;
}
/** The one item `named` names: by its id, else by its name when one item only has it. */
function oneOf(ctx, list, named, nameOf, missing) {
    const byId = list.find(x => x.id === named), byName = list.filter(x => nameOf(x) === named.trim());
    if (!byId && byName.length > 1)
        throw refused(ctx, 'ambiguous', { name: named });
    const found = byId ?? byName[0];
    if (!found)
        throw refused(ctx, missing, { name: named });
    return found;
}

export const addStakeholderOperation = Object.freeze({
    id: 'addStakeholder',
    label: label('addStakeholder'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The stakeholder\'s legal name.' },
            type: { type: 'string', enum: ['INDIVIDUAL', 'INSTITUTION'], default: 'INDIVIDUAL', description: 'A person (INDIVIDUAL) or an organisation (INSTITUTION).' },
        },
        required: ['name', 'type'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const cap = await capTable(ctx), id = ctx.uuid();
        const file = await addItem(ctx, cap, 'stakeholders_files', stakeholderItem({ id, name: p.name, type: p.type }));
        return { id, file };
    },
});

export const addStockClassOperation = Object.freeze({
    id: 'addStockClass',
    label: label('addStockClass'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The class\'s name (Common Stock, Series A Preferred).' },
            classType: { type: 'string', enum: ['COMMON', 'PREFERRED'], default: 'COMMON', description: 'Common or preferred stock.' },
            authorized: { type: 'string', pattern: DECIMAL, description: 'How many shares of the class the company may issue, as decimal text (10000000).' },
        },
        required: ['name', 'classType', 'authorized'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (quantity(p.authorized) === null)
            throw refused(ctx, 'authorized', {});
        const cap = await capTable(ctx), id = ctx.uuid(), name = p.name.trim();
        const prefix = `${name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || 'CS'}-`;
        const file = await addItem(ctx, cap, 'stock_classes_files', stockClassItem({ id, name, classType: p.classType, authorized: plainNumber(p.authorized), prefix }));
        return { id, file };
    },
});

export const issueSharesOperation = Object.freeze({
    id: 'issueShares',
    label: label('issueShares'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            stakeholder: { type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description: 'Who gets the shares: a stakeholder\'s id, or its legal name when one stakeholder only has it.' },
            stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class of the shares: a stock class\'s id, or its name when one class only has it.' },
            quantity: { type: 'string', pattern: DECIMAL, description: 'How many shares, as decimal text, more than zero (4000000).' },
            price: { type: 'string', pattern: DECIMAL, default: '0', description: 'The price paid for each share, as decimal text (0.0001).' },
            currency: { ...CURRENCY, description: 'The price\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
            date: { ...DATE, description: 'The date of the issuance (YYYY-MM-DD).' },
        },
        required: ['stakeholder', 'stockClass', 'quantity', 'price', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const date = day(ctx, p.date);
        if (quantity(p.quantity) === null)
            throw refused(ctx, 'quantity', {});
        if (quantity(p.price, 0n) === null)
            throw refused(ctx, 'price', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency)
            throw refused(ctx, 'noCurrency', {});
        const cap = await capTable(ctx);
        const holder = oneOf(ctx, cap.items.OCF_STAKEHOLDERS_FILE ?? [], p.stakeholder, x => x.name?.legal_name, 'noStakeholder');
        const stockClass = oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass');
        const id = ctx.uuid(), securityId = ctx.uuid();
        const customId = `${stockClass.default_id_prefix ?? 'CS-'}${(cap.items.OCF_TRANSACTIONS_FILE ?? []).length + 1}`;
        const file = await addItem(ctx, cap, 'transactions_files', stockIssuanceItem({ id, securityId, customId, date, stakeholderId: holder.id, stockClassId: stockClass.id, quantity: plainNumber(p.quantity), price: plainNumber(p.price), currency }));
        return { id, securityId, customId, file };
    },
});

export const addStockPlanOperation = Object.freeze({
    id: 'addStockPlan',
    label: label('addStockPlan'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The plan\'s name (2026 Equity Incentive Plan).' },
            reserved: { type: 'string', pattern: DECIMAL, description: 'How many shares the plan reserves for grants, as decimal text (1000000).' },
            stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class the plan reserves shares of: a stock class\'s id, or its name when one class only has it.' },
        },
        required: ['name', 'reserved', 'stockClass'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (quantity(p.reserved) === null)
            throw refused(ctx, 'reserved', {});
        const cap = await capTable(ctx);
        const stockClass = oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass');
        const id = ctx.uuid();
        const file = await addItem(ctx, cap, 'stock_plans_files', stockPlanItem({ id, name: p.name, reserved: plainNumber(p.reserved), stockClassIds: [stockClass.id] }));
        return { id, file };
    },
});

const WHOLE = '^\\d+$';
export const addVestingTermsOperation = Object.freeze({
    id: 'addVestingTerms',
    label: label('addVestingTerms'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The schedule\'s name (4 years, 1-year cliff).' },
            months: { type: 'string', pattern: WHOLE, default: '48', description: 'How many monthly installments, as a whole number (48).' },
            cliff: { type: 'string', pattern: WHOLE, default: '12', description: 'How many months before anything vests; at the cliff those months vest at once (12; 0 for none).' },
        },
        required: ['name', 'months', 'cliff'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const months = +p.months, cliff = +p.cliff;
        if (!/^\d+$/.test(String(p.months)) || months < 1 || months > 600)
            throw refused(ctx, 'months', {});
        if (!/^\d+$/.test(String(p.cliff)) || cliff > months)
            throw refused(ctx, 'cliff', {});
        const cap = await capTable(ctx), id = ctx.uuid();
        const file = await addItem(ctx, cap, 'vesting_terms_files', vestingTermsItem({ id, name: p.name, months, cliff }));
        return { id, file };
    },
});

export const grantOptionsOperation = Object.freeze({
    id: 'grantOptions',
    label: label('grantOptions'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            stakeholder: { type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description: 'Who is granted the options: a stakeholder\'s id, or its legal name when one stakeholder only has it.' },
            plan: { type: 'string', pattern: '\\S', 'x-pick': 'plan', description: 'The plan the grant is made under: a stock plan\'s id, or its name when one plan only has it.' },
            stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class the grant is for: a stock class\'s id, or its name when one class only has it. Absent: the class the plan names, when it names one.' },
            quantity: { type: 'string', pattern: DECIMAL, description: 'How many shares the options may be exercised for, as decimal text, more than zero (200000).' },
            price: { type: 'string', pattern: DECIMAL, description: 'The exercise price of each share, as decimal text (0.10). An option needs one; a restricted stock unit has none.' },
            currency: { ...CURRENCY, description: 'The exercise price\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
            date: { ...DATE, description: 'The date of the grant (YYYY-MM-DD).' },
            compensationType: { type: 'string', enum: [...COMPENSATION_TYPES], default: 'OPTION_NSO', description: 'An incentive stock option (OPTION_ISO), a non-statutory option (OPTION_NSO) or a restricted stock unit (RSU).' },
            expires: { ...DATE, description: 'The date the grant lapses (YYYY-MM-DD), after the date of the grant. Absent: it does not expire.' },
            vesting: { type: 'string', pattern: '\\S', 'x-pick': 'vesting', description: 'The vesting terms the grant vests on: their id, or their name when one schedule only has it. Absent: vested in full when granted.' },
            vestingStart: { ...DATE, description: 'The day vesting starts (YYYY-MM-DD). Absent: the date of the grant.' },
        },
        required: ['stakeholder', 'plan', 'quantity', 'date'],
        additionalProperties: false,
    },
    // Ten years is the common term of an option; the panel shows the date it would write, and the person changes it.
    defaults: ctx => { const { y, m, d } = parseDate(ctx.today()); return { date: ctx.today(), expires: ymd(y + 10, m, d), ...(ctx.currency ? { currency: ctx.currency } : {}) }; },
    async run(p, ctx) {
        const date = day(ctx, p.date), expires = p.expires === undefined || p.expires === null ? null : day(ctx, p.expires);
        if (expires && expires <= date)
            throw refused(ctx, 'expiry', {});
        const q = quantity(p.quantity);
        if (q === null)
            throw refused(ctx, 'quantity', {});
        const unit = p.compensationType === 'RSU', priced = p.price !== undefined && p.price !== null;
        if ((!unit || priced) && quantity(p.price, 0n) === null)
            throw refused(ctx, 'price', {});
        const currency = p.currency ?? ctx.currency;
        if (priced && !currency)
            throw refused(ctx, 'noCurrency', {});
        const cap = await capTable(ctx);
        const holder = oneOf(ctx, cap.items.OCF_STAKEHOLDERS_FILE ?? [], p.stakeholder, x => x.name?.legal_name, 'noStakeholder');
        const plan = oneOf(ctx, cap.items.OCF_STOCK_PLANS_FILE ?? [], p.plan, x => x.plan_name, 'noStockPlan');
        const stockClass = p.stockClass ? oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass')
            : (plan.stock_class_ids ?? []).length === 1 ? { id: plan.stock_class_ids[0] } : plan.stock_class_id && !plan.stock_class_ids ? { id: plan.stock_class_id } : null;
        if (!stockClass)
            throw refused(ctx, 'classNeeded', {});
        if (p.vestingStart !== undefined && !p.vesting)
            throw refused(ctx, 'vestingStart', {});
        const vesting = p.vesting ? oneOf(ctx, cap.items.OCF_VESTING_TERMS_FILE ?? [], p.vesting, x => x.name, 'noVesting') : null;
        const vestingStart = vesting ? day(ctx, p.vestingStart ?? date) : null;
        // The plan's unissued pool as the reader counts it, so a grant cannot promise shares the plan does not have.
        const pool = readCapTable({ manifest: cap.manifest, files: cap.parsed }).pool.find(x => x.plan === plan.id) ?? { available: 0n };
        if (q > pool.available)
            throw refused(ctx, 'pool', { name: plan.plan_name, available: formatQuantity(pool.available, 0), quantity: formatQuantity(q, 0) });
        const id = ctx.uuid(), securityId = ctx.uuid();
        const customId = `OP-${(cap.items.OCF_TRANSACTIONS_FILE ?? []).length + 1}`;
        const item = equityCompensationIssuanceItem({
            id, securityId, customId, date, stakeholderId: holder.id, stockPlanId: plan.id, stockClassId: stockClass.id,
            quantity: plainNumber(p.quantity), exercisePrice: priced ? plainNumber(p.price) : null, currency,
            compensationType: p.compensationType ?? 'OPTION_NSO', expirationDate: expires, vestingTermsId: vesting?.id ?? null,
        });
        // A grant on vesting terms starts vesting in the same write: the reader counts nothing vested without a start.
        const file = await addItem(ctx, cap, 'transactions_files', vesting ? [item, vestingStartItem({ id: ctx.uuid(), securityId, date: vestingStart })] : item);
        return { id, securityId, customId, file };
    },
});

export const issueWarrantOperation = Object.freeze({
    id: 'issueWarrant',
    label: label('issueWarrant'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            stakeholder: { type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description: 'Who holds the warrant: a stakeholder\'s id, or its legal name when one stakeholder only has it.' },
            quantity: { type: 'string', pattern: DECIMAL, description: 'How many shares the warrant may buy, as decimal text, more than zero (100000).' },
            exercisePrice: { type: 'string', pattern: DECIMAL, description: 'The price of each share when the warrant is exercised (0.50).' },
            purchasePrice: { type: 'string', pattern: DECIMAL, default: '0', description: 'What the holder paid for the warrant itself (0).' },
            currency: { ...CURRENCY, description: 'The prices\' currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
            date: { ...DATE, description: 'The date of the warrant (YYYY-MM-DD).' },
            expires: { ...DATE, description: 'The date the warrant lapses (YYYY-MM-DD). Absent: not recorded.' },
            stockClass: { type: 'string', pattern: '\\S', 'x-pick': 'stockClass', description: 'The class of the shares it buys: a stock class\'s id, or its name when one class only has it. Absent: named when it is exercised.' },
        },
        required: ['stakeholder', 'quantity', 'exercisePrice', 'purchasePrice', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const date = day(ctx, p.date), expires = p.expires === undefined || p.expires === null ? null : day(ctx, p.expires);
        if (expires && expires <= date)
            throw refused(ctx, 'expiry', {});
        if (quantity(p.quantity) === null)
            throw refused(ctx, 'quantity', {});
        for (const price of [p.exercisePrice, p.purchasePrice])
            if (quantity(price, 0n) === null)
                throw refused(ctx, 'price', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency)
            throw refused(ctx, 'noCurrency', {});
        const cap = await capTable(ctx);
        const holder = oneOf(ctx, cap.items.OCF_STAKEHOLDERS_FILE ?? [], p.stakeholder, x => x.name?.legal_name, 'noStakeholder');
        const stockClass = p.stockClass ? oneOf(ctx, cap.items.OCF_STOCK_CLASSES_FILE ?? [], p.stockClass, x => x.name, 'noStockClass') : null;
        const id = ctx.uuid(), securityId = ctx.uuid(), customId = `W-${(cap.items.OCF_TRANSACTIONS_FILE ?? []).length + 1}`;
        const file = await addItem(ctx, cap, 'transactions_files', warrantIssuanceItem({ id, securityId, customId, date, stakeholderId: holder.id, quantity: plainNumber(p.quantity), purchasePrice: plainNumber(p.purchasePrice), exercisePrice: plainNumber(p.exercisePrice), currency, expires, stockClassId: stockClass?.id ?? null }));
        return { id, securityId, customId, file };
    },
});

export const issueConvertibleOperation = Object.freeze({
    id: 'issueConvertible',
    label: label('issueConvertible'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            stakeholder: { type: 'string', pattern: '\\S', 'x-pick': 'stakeholder', description: 'Who holds the convertible: a stakeholder\'s id, or its legal name when one stakeholder only has it.' },
            type: { type: 'string', enum: [...CONVERTIBLE_TYPES], default: 'NOTE', description: 'A note (NOTE), a SAFE or a convertible security.' },
            amount: { type: 'string', pattern: DECIMAL, description: 'The amount invested, as decimal text, more than zero (250000).' },
            currency: { ...CURRENCY, description: 'The amount\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
            terms: { type: 'string', pattern: '\\S', 'x-widget': 'multiline', description: 'The conversion terms in your own words, as the instrument states them (uncapped, converts at the next priced round; 20% discount …). Written as OCF\'s custom conversion mechanism.' },
            maturity: { ...DATE, description: 'The date it matures, when it has one (YYYY-MM-DD).' },
            date: { ...DATE, description: 'The date of the issuance (YYYY-MM-DD).' },
        },
        required: ['stakeholder', 'type', 'amount', 'terms', 'date'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const date = day(ctx, p.date), maturity = p.maturity === undefined || p.maturity === null ? null : day(ctx, p.maturity);
        if (maturity && maturity <= date)
            throw refused(ctx, 'expiry', {});
        if (quantity(p.amount) === null)
            throw refused(ctx, 'amount', {});
        if (!String(p.terms ?? '').trim())
            throw refused(ctx, 'noTerms', {});
        const currency = p.currency ?? ctx.currency;
        if (!currency)
            throw refused(ctx, 'noCurrency', {});
        const cap = await capTable(ctx);
        const holder = oneOf(ctx, cap.items.OCF_STAKEHOLDERS_FILE ?? [], p.stakeholder, x => x.name?.legal_name, 'noStakeholder');
        const id = ctx.uuid(), securityId = ctx.uuid(), customId = `CV-${(cap.items.OCF_TRANSACTIONS_FILE ?? []).length + 1}`;
        const file = await addItem(ctx, cap, 'transactions_files', convertibleIssuanceItem({ id, securityId, customId, date, stakeholderId: holder.id, amount: plainNumber(p.amount), currency, convertibleType: p.type, terms: p.terms, maturity }));
        return { id, securityId, customId, file };
    },
});

// ── people ──────────────────────────────────────────────────────────────────────────────────────────────────────

const vcardText = s => String(s).replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1');
/** A person's vCard 3.0: the formatted name, the name in parts, and the email when there is one. */
export function personCard(name, email) {
    const [first, ...rest] = name.split(/\s+/);
    return ['BEGIN:VCARD', 'VERSION:3.0', `FN:${vcardText(name)}`, `N:${vcardText(rest.join(' '))};${vcardText(first ?? '')};;;`, ...(email ? [`EMAIL;TYPE=INTERNET:${vcardText(email)}`] : []), 'END:VCARD', ''].join('\r\n');
}

export const addPersonOperation = Object.freeze({
    id: 'addPerson',
    label: label('addPerson'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The person\'s name. Their vCard is named after it; a card that is there already is kept and gets one more engagement.' },
            email: { type: 'string', default: '', 'x-widget': 'email', description: 'The person\'s email, for a new vCard.' },
            role: { type: 'string', default: '', description: 'What the person does (Drone pilot).' },
            kind: { type: 'string', enum: [...ENGAGEMENT_KINDS], default: 'employee', description: 'How the person is engaged. An employee makes the company an employer where they work.' },
            workJurisdiction: { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$', description: 'Where the person works, as a jurisdiction code (US-CA). Absent: not recorded.' },
            start: { ...DATE, description: 'The first day of the engagement (YYYY-MM-DD).' },
            pay: { type: 'string', pattern: DECIMAL, description: 'What the person is paid per period, as decimal text. Absent: not recorded.' },
            currency: { ...CURRENCY, description: 'The pay\'s currency (ISO 4217: USD). Absent: the currency of the company\'s jurisdiction.' },
            per: { type: 'string', enum: [...PAY_PER], default: 'year', description: 'The period the pay is for.' },
        },
        required: ['name', 'kind', 'start', 'per'],
        additionalProperties: false,
    },
    defaults: ctx => ({ start: ctx.today(), ...(ctx.company?.entity?.jurisdiction ? { workJurisdiction: ctx.company.entity.jurisdiction } : {}) }),
    async run(p, ctx) {
        const dir = folder(kept(ctx, 'people', 'noPeople')), name = p.name.trim(), stem = fileStem(name), card = `${stem}.vcf`;
        let pay = null;
        if (p.pay !== undefined) {
            if (quantity(p.pay) === null)
                throw refused(ctx, 'pay', {});
            const currency = p.currency ?? ctx.currency;
            if (!currency)
                throw refused(ctx, 'noCurrency', {});
            pay = { amount: plainNumber(p.pay), currency, per: p.per };
        }
        const engagement = { format: ENGAGEMENT_FORMAT, person: card, role: (p.role ?? '').trim(), kind: p.kind, workJurisdiction: p.workJurisdiction ?? null, start: day(ctx, p.start), end: null, pay };
        const bad = validateEngagement(engagement);
        if (bad.length)
            throw refused(ctx, 'engagement', { why: bad.join('; ') });
        const taken = new Set();
        let file = engagementFileName(stem, taken);
        while (await ctx.read(`${dir}${file}`) !== null) {
            taken.add(file);
            file = engagementFileName(stem, taken);
        }
        // Never over the card a person has: the engagement names it as it is.
        if (await ctx.read(`${dir}${card}`) === null)
            await ctx.write(`${dir}${card}`, personCard(name, (p.email ?? '').trim()));
        await ctx.write(`${dir}${file}`, JSON.stringify(engagement, null, 2) + '\n');
        return { person: `${dir}${card}`, engagement: `${dir}${file}` };
    },
});

// ── work ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const newMatterOperation = Object.freeze({
    id: 'newMatter',
    label: label('newMatter'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The matter\'s name; its file is named after it.' },
            kind: { type: 'string', enum: ['case', 'rfc'], default: 'case', description: 'A case (a dispute to be decided) or an RFC (a proposal to be voted on).' },
        },
        required: ['name', 'kind'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const path = `${folder(kept(ctx, 'matters', 'noMatters'))}${fileStem(p.name)}.${p.kind}.tsx`;
        if (await ctx.read(path) !== null)
            throw refused(ctx, 'exists', { path });
        // An empty file: the matter's app asks its first questions when it opens.
        await ctx.write(path, '');
        return { path };
    },
});

export const newTaskOperation = Object.freeze({
    id: 'newTask',
    label: label('newTask'),
    icon: 'plus',
    params: { type: 'object', properties: { title: { type: 'string', pattern: '\\S', description: 'The task\'s title; its file is named after it.' } }, required: ['title'], additionalProperties: false },
    async run(p, ctx) {
        const own = resolveRef('x', (ctx.company?.files ?? []).find(f => f.endsWith('/')) ?? '')?.path;
        if (!own)
            throw refused(ctx, 'noFolder', {});
        const dir = `${folder(own)}Tasks/`, { name, text } = await ctx.taskFile(dir, p.title.trim());
        await ctx.write(`${dir}${name}`, text);
        return { path: `${dir}${name}` };
    },
});

/** SAFEs, notes, 409A valuations, exercises and vesting events (./company-equity-operations.js), on these helpers. */
export const [issueSafeOperation, issueNoteOperation, addValuationOperation, exerciseOperation, exerciseWarrantOperation, recordVestingEventOperation, addRoundOperation, proFormaRoundOperation] = equityOperations({ capTable, addItem, oneOf, refused, day, quantity, plainNumber });
const EQUITY_OPERATIONS = [issueSafeOperation, issueNoteOperation, addValuationOperation, exerciseOperation, exerciseWarrantOperation, recordVestingEventOperation, addRoundOperation, proFormaRoundOperation];
export const COMPANY_OPERATIONS = [addEntryOperation, addRecurringOperation, addStakeholderOperation, addStockClassOperation, issueSharesOperation, addStockPlanOperation, addVestingTermsOperation, grantOptionsOperation, issueWarrantOperation, issueConvertibleOperation, addPersonOperation, newMatterOperation, newTaskOperation, ...SUBSTRATE_OPERATIONS, ...FINANCE_OPERATIONS, ...FILING_OPERATIONS, ...EQUITY_OPERATIONS, ...BRAND_OPERATIONS, ...GOVERNANCE_OPERATIONS, ...DEALS_OPERATIONS];

/** How an agent reaches them (operationAppTool): each tool takes the company it acts on. */
const COMPANY_TARGET = { properties: { company: { type: 'string', description: 'The company: its .company.tsx as an address, an absolute path, or a path relative to the folder.' } }, required: ['company'] };
const NOTE = 'It writes the company\'s plain files (the journal, the Open Cap Table Format folder, the people folder), and, for an operation that adds an element to the company (a subsidiary, a paper, a brand, a round, a seat), the company\'s code in its own language (TSX, Python or Rust), all of them or none; a brand\'s operations write its own .brand.tsx. Amounts are decimal text. A seat, a vote, evidence, an IP asset and a policy are elements too. It files, pays, signs and sends nothing.';
export const COMPANY_AGENT = { prefix: 'company', root: COMPANY_ROOT, messages: COMPANY_MESSAGES, target: COMPANY_TARGET, note: NOTE };
/** Each operation an agent reaches. `newTask` is not one: an agent's task tool is the platform's `task_create`. */
export const COMPANY_DECLARED = [addEntryOperation, addRecurringOperation, addStakeholderOperation, addStockClassOperation, issueSharesOperation, addStockPlanOperation, addVestingTermsOperation, grantOptionsOperation, issueWarrantOperation, issueConvertibleOperation, addPersonOperation, newMatterOperation, ...SUBSTRATE_OPERATIONS, ...FINANCE_OPERATIONS, ...FILING_OPERATIONS, ...EQUITY_OPERATIONS, ...BRAND_OPERATIONS, ...GOVERNANCE_OPERATIONS, ...DEALS_OPERATIONS].map(op => ({ op, agent: COMPANY_AGENT, host: 'company' }));
/** This module as the shell's index lists it (./declared.js). */
export const COMPANY = { root: COMPANY_ROOT, messages: COMPANY_MESSAGES, operations: COMPANY_OPERATIONS, agents: COMPANY_DECLARED };
