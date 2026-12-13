/**
 * THE COMPANY'S FILING OPERATIONS (docs/company-substrate.md § formation and filings), declared once as
 * ./company-operations.js declares the rest, which joins them to its list and catalog: one declaration is the op panel
 * of the company app's filings pane and the local host's MCP tool (`company_formation_plan`, `company_draft_filing`,
 * `company_draft_annual_filing`).
 *
 * They DRAFT. A draft is a Markdown file in the company's `filings/` folder, filled from its files and the jurisdiction
 * catalog; nothing is submitted, filed or paid, by the app or by an agent: the submit step is a person's, at the
 * authority's door. A draft is recorded in the company's code as `<Paper kind="filing" … status="draft"/>`, through
 * `ctx.saveCompany`, which writes the element in the file's own language (TSX, Python, Rust).
 *
 * Besides the contract of `ctx` in ./company-operations.js and ./company-substrate-operations.js (`saveCompany`):
 *   ctx.catalog   the jurisdiction catalog's files, code → file, for the company's places and every place above them
 *   ctx.by        who drafts (a principal), named in the draft
 *
 * Pure: no DOM, no network, and no import of the layer.
 */
import { addDays, readJournal, readCapTable, deadlines, fiscalYearEndOf, validDate, formatQuantity, OCF_LISTS } from './company.js';
import { md5Hex } from './protocols/digest.js';
import { jurisdictionChain } from './jurisdictions.js';
import { formationPlan, draftFiling, draftAnnualFiling, withFiling } from './company-formation.js';
import { factsFromFiles, withGivenFacts, priced, reportedYear, FACTS } from './company-filing-taxes.js';

const ROOT = 'workbench.company';

/** The English of these declarations; ./company-operations.js joins them to its catalog. */
export const FILING_MESSAGES = {
    operations: {
        formationPlan: {
            label: 'Formation plan',
            description: 'What the company\'s places ask of it, step by step: forming it, its tax id, an election, a publication, qualifying where it operates, and dissolving once its dissolution is recorded. Each step has its state from the company file (to do, draft, submitted, accepted, done, unknown), its authority, fee and sources. It writes nothing. It is not legal advice.',
            params: {},
        },
        draftFiling: {
            label: 'Draft a filing',
            description: 'Draft one filing of the formation plan (a certificate of incorporation, an EIN application, a foreign qualification, a certificate of dissolution …) as a Markdown file in the company\'s filings folder: every field the files settle is filled, the rest says "to fill". It submits nothing: a person signs, submits and pays at the authority. Add the returned <Filing> element to the company\'s code.',
            params: { filing: 'Filing', jurisdiction: 'Jurisdiction' },
        },
        draftAnnualFiling: {
            label: 'Draft an annual filing',
            description: 'Draft a recurring filing that falls due (an annual report, a franchise tax) with what it costs: the amount its published rule gives for the facts in the cap table and the books, or the figures given here, with each step of the arithmetic and its sources. A fact that is not known leaves the amount unknown. It submits and pays nothing. Add the returned <Filing> element to the company\'s code.',
            params: {
                obligation: 'Obligation', jurisdiction: 'Jurisdiction', due: 'Due', grossAssets: 'Gross assets', issuedShares: 'Issued shares', totalRevenue: 'Total revenue',
                costOfGoodsSold: 'Cost of goods sold', compensation: 'Compensation', netIncome: 'Net income', californiaIncome: 'California income', californiaNetIncome: 'California net income',
                texasReceiptsShare: 'Share of receipts from Texas', wyomingAssets: 'Wyoming assets', firstTaxableYear: 'First taxable year', retailOrWholesale: 'Retail or wholesale', largeCorporateFiler: 'Large Corporate Filer',
            },
        },
    },
    errors: {
        filingNoStep: 'The formation plan has no filing {filing}{where}: see the plan for what the places ask',
        filingNoObligation: 'Nothing the catalog knows called {obligation} falls due in the next year{where}',
        filingNoEntity: 'The company names no entity: record where it is formed and its form first',
        filingNoFolder: 'The company names no folder to write its filings in',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, FILING_MESSAGES.errors[key], values) : FILING_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${ROOT}.operations.${id}.label`;
/** Record the draft in the company's code. */
async function saved(ctx, filing, result) {
    await ctx.saveCompany(withFiling(ctx.company, filing));
    return result;
}
const folder = ref => String(ref).replace(/\/?$/, '/');
const CODE = { type: 'string', pattern: '^[A-Z]{2}(-[A-Za-z0-9-]+)?$' };
const DECIMAL = { type: 'string', pattern: '^-?\\d[\\d,]*(\\.\\d{1,8})?$' };

/** The `<Paper kind="filing" …/>` element of a draft, as the company's code writes it. */
export const filingElement = f => `<Paper ${Object.entries(f).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${JSON.stringify(String(v))}`).join(' ')} />`;

/** The cap table as the company's files have it now (`readCapTable`), or null when it names none or none is there. */
async function capTableOf(ctx) {
    const ref = ctx.company?.standard?.enabled ? ctx.company.standard.captable : null;
    if (!ref) return null;
    const dir = folder(ref), mt = await ctx.read(`${dir}Manifest.ocf.json`);
    if (mt === null) return null;
    try {
        const manifest = JSON.parse(mt), files = {}, md5 = {};
        for (const list of Object.keys(OCF_LISTS))
            for (const f of manifest[list] ?? []) {
                const at = String(f.filepath).replace(/^\.\//, ''), t = await ctx.read(`${dir}${at}`);
                if (t === null) continue;
                md5[at] = md5Hex(t);
                try { files[at] = JSON.parse(t); } catch { /* the reader says it was not read */ }
            }
        return readCapTable({ manifest, files, md5, on: ctx.today() });
    }
    catch { return null; }
}
/** The journal as the company's files have it now, with its includes, or null. */
async function journalOf(ctx) {
    const ref = ctx.company?.standard?.enabled ? ctx.company.standard.books : null, text = ref ? await ctx.read(ref) : null;
    return text === null ? null : (await readJournal({ read: p => ctx.read(p), ref, text })).journal;
}
/** A path no file holds yet, from the draft's own and the next ones (`… 2.md`). */
async function freePath(ctx, make) {
    const taken = new Set();
    for (let i = 0; i < 64; i++) {
        const d = make(taken);
        if (await ctx.read(d.path) === null) return d;
        taken.add(d.path);
    }
    throw Error('no free file name');
}
const places = company => [company.entity?.jurisdiction, ...(company.entity?.operatesIn ?? [])].filter(Boolean);
const chainOf = (code, catalog) => { try { return jurisdictionChain(code, c => catalog[c]); } catch { return []; } };

export const formationPlanOperation = Object.freeze({
    id: 'formationPlan',
    label: label('formationPlan'),
    icon: 'list',
    readOnly: true,
    params: { type: 'object', properties: {}, additionalProperties: false },
    async run(_p, ctx) {
        return formationPlan(ctx.company, ctx.catalog ?? {});
    },
});

export const draftFilingOperation = Object.freeze({
    id: 'draftFiling',
    label: label('draftFiling'),
    icon: 'file',
    params: {
        type: 'object',
        properties: {
            filing: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', description: 'The filing, as the formation plan names it (its `rule`: de-certificate-of-incorporation, us-ss-4, ca-foreign-llc-registration …).' },
            jurisdiction: { ...CODE, description: 'The place it is filed in, when the plan has the filing in more than one.' },
        },
        required: ['filing'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (!ctx.company?.entity) throw refused(ctx, 'filingNoEntity', {});
        const plan = formationPlan(ctx.company, ctx.catalog ?? {});
        const step = plan.steps.find(s => s.rule === p.filing && (!p.jurisdiction || s.jurisdiction === p.jurisdiction));
        if (!step) throw refused(ctx, 'filingNoStep', { filing: p.filing, where: p.jurisdiction ? ` in ${p.jurisdiction}` : '' });
        if (!(ctx.company.files ?? []).some(f => f.endsWith('/')) && !ctx.company.standard?.matters) throw refused(ctx, 'filingNoFolder', {});
        const facts = factsFromFiles({ cap: await capTableOf(ctx) });
        const d = await freePath(ctx, taken => draftFiling({ company: ctx.company, catalog: ctx.catalog ?? {}, step, facts, on: ctx.today(), by: ctx.by ?? 'the company app', taken }));
        await ctx.write(d.path, d.text);
        return saved(ctx, d.filing, { path: d.path, paper: d.filing, element: filingElement(d.filing), stage: plan.stage });
    },
});

const FACT_PARAMS = Object.fromEntries(Object.keys(FACTS).filter(k => k !== 'stockClasses' && k !== 'authorizedShares').map(k => [k,
    ['firstTaxableYear', 'retailOrWholesale', 'largeCorporateFiler'].includes(k) ? { type: 'boolean', description: `${FACTS[k][0].toUpperCase()}${FACTS[k].slice(1)}. Absent: what the files say, else unknown.` }
        : { ...DECIMAL, description: `${FACTS[k][0].toUpperCase()}${FACTS[k].slice(1)}, as decimal text. Absent: what the files say, else unknown.` }]));

export const draftAnnualFilingOperation = Object.freeze({
    id: 'draftAnnualFiling',
    label: label('draftAnnualFiling'),
    icon: 'file',
    params: {
        type: 'object',
        properties: {
            obligation: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$', description: 'The obligation of the jurisdiction catalog (de-corp-franchise-tax, ca-llc-fee, tx-franchise-tax-report …), as the company\'s deadlines name it.' },
            jurisdiction: { ...CODE, description: 'Its place, when two have one of that id.' },
            due: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date', description: 'Which time it falls due (YYYY-MM-DD). Absent: the next.' },
            ...FACT_PARAMS,
        },
        required: ['obligation'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const company = ctx.company, e = company?.entity;
        if (!e) throw refused(ctx, 'filingNoEntity', {});
        const catalog = ctx.catalog ?? {}, today = ctx.today();
        const due = deadlines(company, catalog, { from: today, to: addDays(today, 400) }).due
            .filter(d => d.id === p.obligation && (!p.jurisdiction || d.jurisdiction === p.jurisdiction) && (!p.due || d.date === p.due));
        if (!due.length) throw refused(ctx, 'filingNoObligation', { obligation: p.obligation, where: p.jurisdiction ? ` in ${p.jurisdiction}` : '' });
        const entry = due[0], fye = e.fiscalYearEnd || fiscalYearEndOf(chainOf(entry.jurisdiction, catalog).map(j => j.fiscalYearDefault).find(Boolean)) || '12-31';
        const period = reportedYear(entry.date, fye);
        const base = chainOf(e.jurisdiction, catalog).map(j => j.currency).find(Boolean) ?? 'USD';
        const typed = Object.fromEntries(Object.keys(FACT_PARAMS).filter(k => p[k] !== undefined).map(k => [k, p[k]]));
        const facts = withGivenFacts(factsFromFiles({ cap: await capTableOf(ctx), journal: await journalOf(ctx), base, period: validDate(period.to) ? period : null, places: places(company) }), typed);
        const d = await freePath(ctx, taken => draftAnnualFiling({ company, entry: priced(entry, facts), facts, on: today, by: ctx.by ?? 'the company app', taken }));
        await ctx.write(d.path, d.text);
        const computed = priced(entry, facts).computed;
        return saved(ctx, d.filing, { path: d.path, paper: d.filing, element: filingElement(d.filing), due: entry.date, amount: computed?.amount === null || computed?.amount === undefined ? null : `${formatQuantity(computed.amount, 2)} ${computed.currency}`, lacks: computed?.lacks ?? [] });
    },
});

/** These operations, in the order the op panel lists them; ./company-operations.js joins them to the company's. */
export const FILING_OPERATIONS = [formationPlanOperation, draftFilingOperation, draftAnnualFilingOperation];
