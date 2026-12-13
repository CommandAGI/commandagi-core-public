/**
 * THE DEAL OPERATIONS of a company, declared once (docs/formats.md § companies, "deals"; docs/operations-and-tools.md §
 * the company app): a button in the pipeline view and the local host's `company_add_deal` and `company_move_deal`.
 * Each writes one `<Deal>` of the company file, or changes one, through `ctx.saveCompany` (the app's write-back and
 * the host's): the deal lives in the company's code, so the file is the record. A move also writes a `<DealMove>`
 * into the deal: from, to, the instant (`ctx.now()`) and the principal (`ctx.by`), so the conversion between stages is
 * computed from what happened and a forecast can be checked against what closed. `company_set_deal_probability`
 * gives one deal its own chance, with the reason. The contract of `ctx` is ./company-operations.js's, with `ctx.by`
 * the principal who acts. Nothing here sends, invoices or signs: a stage is a word the person or agent chose.
 */
import { validDate } from './company.js';
import { CLOSED_STAGES, stagesOf, validateDeals } from './company-deals.js';

const ROOT = 'workbench.company';

export const DEALS_MESSAGES = {
    operations: {
        addDeal: {
            label: 'Add a deal',
            description: 'Add a deal to the company\'s pipeline: who it is with (a relationship of relationships/relationships.csv by its id, or a card by its ref), its stage, what it is worth as far as is known, when it is expected to close, who owns it and where the facts come from. It is written into the company\'s code.',
            params: { id: 'ID', title: 'Title', counterparty: 'With', stage: 'Stage', value: 'Value', currency: 'Currency', expected: 'Expected close', owner: 'Owner', since: 'Since', probability: 'Probability', probabilityReason: 'Why this probability', source: 'Source', note: 'Note' },
        },
        moveDeal: {
            label: 'Move a deal',
            description: 'Move a deal of the pipeline to another stage. The move is recorded in the deal as a <DealMove>: from, to, when and by whom. A deal moved to won or lost records the day it closed (today when none is given).',
            params: { deal: 'Deal', stage: 'Stage', closed: 'Closed on', note: 'Note' },
        },
        setDealProbability: {
            label: 'Set a deal\'s probability',
            description: 'Give one deal its own chance of being won, from 0 to 1, in place of its stage\'s, and say why. Leave the probability empty to go back to the stage\'s. The weighted value is the probability times the value.',
            params: { deal: 'Deal', probability: 'Probability', reason: 'Why' },
        },
    },
    errors: {
        dealTaken: 'A deal with the id {id} is there already',
        noDeal: 'The company has no deal {id}',
        badDate: '{date} is not a date',
        deals: 'The deal does not fit: {why}',
        sameStage: 'The deal is in {stage} already',
        noReason: 'Say why the deal has its own probability',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, DEALS_MESSAGES.errors[key], values) : DEALS_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values = {}) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${ROOT}.operations.${id}.label`;
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const PROBABILITY = { type: 'string', pattern: '^(0(\\.\\d+)?|1(\\.0+)?|\\.\\d+)$' };
const stageParam = description => ({ type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description });
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'deal';
/** Write the edited company into its code, once its deals fit. */
async function saved(ctx, next, result) {
    const bad = validateDeals(next);
    if (bad.length) throw refused(ctx, 'deals', { why: bad.join(' ') });
    await ctx.saveCompany(next);
    return result;
}

export const addDealOperation = Object.freeze({
    id: 'addDeal',
    label: label('addDeal'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            title: { type: 'string', pattern: '\\S', description: 'What the deal is ("Pilot of ten units").' },
            counterparty: { type: 'string', description: 'Who it is with: the id of a row of relationships/relationships.csv, or a ref to a card (.vcf) from the company file\'s folder.' },
            stage: { ...stageParam('Its stage: one of the company\'s <Pipeline> stages (lead, qualified, proposal, negotiation when it declares none), won or lost.'), default: 'lead' },
            value: { type: 'string', pattern: '^\\d[\\d,]*(\\.\\d+)?$', description: 'What it is worth, as decimal text; leave it empty when unknown.' },
            currency: { type: 'string', pattern: '^[A-Z]{3}$', description: 'The value\'s currency (ISO 4217).' },
            expected: { ...DATE, description: 'The day it is expected to close (YYYY-MM-DD).' },
            owner: { type: 'string', description: 'Who owns it: a role id of the team, or a card ref.' },
            since: { ...DATE, description: 'The day it opened.' },
            probability: { ...PROBABILITY, description: 'Its own chance of being won, from 0 to 1, in place of its stage\'s; leave it empty to use the stage\'s.' },
            probabilityReason: { type: 'string', description: 'Why it has its own probability (required with one).' },
            source: { type: 'string', description: 'Where the facts come from (a call, a message, a file).' },
            note: { type: 'string', description: 'A note.' },
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'Its id in the code; absent: made from the title.' },
        },
        required: ['title', 'stage'],
        additionalProperties: false,
    },
    defaults: ctx => ({ stage: stagesOf(ctx.company).open[0]?.id ?? 'lead', since: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const deals = ctx.company.deals ?? [], id = p.id?.trim() || slug(p.title);
        if (deals.some(d => d.id === id)) throw refused(ctx, 'dealTaken', { id });
        for (const k of ['expected', 'since']) if (p[k] !== undefined && p[k] !== '' && !validDate(p[k])) throw refused(ctx, 'badDate', { date: p[k] });
        if (p.probability && !p.probabilityReason?.trim()) throw refused(ctx, 'noReason');
        const deal = clean({ id, title: p.title, counterparty: p.counterparty, stage: p.stage, value: p.value, currency: p.value ? p.currency : undefined, expected: p.expected, owner: p.owner, since: p.since, probability: p.probability, probabilityReason: p.probability ? p.probabilityReason : undefined, source: p.source, note: p.note });
        return saved(ctx, { ...ctx.company, deals: [...deals, deal] }, { deal });
    },
});

export const moveDealOperation = Object.freeze({
    id: 'moveDeal',
    label: label('moveDeal'),
    icon: 'arrow-right',
    params: {
        type: 'object',
        properties: {
            deal: { type: 'string', pattern: '\\S', description: 'The deal, by its id.' },
            stage: stageParam('The stage it moves to: one of the company\'s stages, won or lost.'),
            closed: { ...DATE, description: 'The day it closed, for won or lost (today when none is given).' },
            note: { type: 'string', description: 'A note that replaces the deal\'s.' },
        },
        required: ['deal', 'stage'],
        additionalProperties: false,
    },
    defaults: () => ({}),
    async run(p, ctx) {
        const deals = ctx.company.deals ?? [], i = deals.findIndex(d => d.id === p.deal.trim());
        if (i < 0) throw refused(ctx, 'noDeal', { id: p.deal });
        if (p.closed !== undefined && p.closed !== '' && !validDate(p.closed)) throw refused(ctx, 'badDate', { date: p.closed });
        const was = deals[i], to = p.stage.trim();
        if (was.stage === to) throw refused(ctx, 'sameStage', { stage: to });
        const closing = CLOSED_STAGES.includes(to);
        const move = clean({ from: was.stage, to, at: ctx.now(), by: ctx.by });
        const deal = clean({ ...was, stage: to, closed: closing ? (p.closed || was.closed || ctx.today()) : undefined, expected: closing ? undefined : was.expected, note: p.note ?? was.note, moves: [...(was.moves ?? []), move] });
        return saved(ctx, { ...ctx.company, deals: deals.map((d, j) => (j === i ? deal : d)) }, { deal, move });
    },
});

export const setDealProbabilityOperation = Object.freeze({
    id: 'setDealProbability',
    label: label('setDealProbability'),
    icon: 'sliders',
    params: {
        type: 'object',
        properties: {
            deal: { type: 'string', pattern: '\\S', description: 'The deal, by its id.' },
            probability: { ...PROBABILITY, description: 'Its chance of being won, from 0 to 1 (0.3 for 30 %); empty: its stage\'s again.' },
            reason: { type: 'string', description: 'Why (required with a probability): what the company knows that its stage does not say.' },
        },
        required: ['deal'],
        additionalProperties: false,
    },
    defaults: () => ({}),
    async run(p, ctx) {
        const deals = ctx.company.deals ?? [], i = deals.findIndex(d => d.id === p.deal.trim());
        if (i < 0) throw refused(ctx, 'noDeal', { id: p.deal });
        const own = p.probability?.trim();
        if (own && !p.reason?.trim()) throw refused(ctx, 'noReason');
        const { probability, probabilityReason, ...rest } = deals[i];
        const deal = clean({ ...rest, ...(own ? { probability: own, probabilityReason: p.reason } : {}) });
        return saved(ctx, { ...ctx.company, deals: deals.map((d, j) => (j === i ? deal : d)) }, { deal });
    },
});

export const DEALS_OPERATIONS = [addDealOperation, moveDealOperation, setDealProbabilityOperation];
