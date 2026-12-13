/**
 * THE SUBSTRATE'S OPERATIONS (docs/company-substrate.md § the agents' tools): a group's subsidiaries and intercompany
 * entries, and the company's papers (typed documents). Declared once, as ./company-operations.js declares the rest:
 * one declaration is both the op panel and the local host's `company_*` tool, with the same `run(params, ctx)`.
 *
 * Besides the contract of `ctx` in ./company-operations.js, these read:
 *
 *   ctx.companyFile        the company file's name in its folder ("Acme Holdings.company.tsx"): the refs of its
 *                          subsidiaries are read from it
 *   ctx.companyAt(ref)     → Promise<company | null>: the company the file at a ref declares (its code run)
 *   ctx.saveCompany(next)  → Promise: writes the edited company into its code, in the file's language (the app's
 *                          write-back; the local host holds it with the plain files and writes all or none)
 *   ctx.companyCode(company, name)
 *                          → the code of a new company file
 *   ctx.scaffold(company)  → Promise: the standard's files of a new company (its journal from its chart); optional
 *   ctx.template(kind)     → Promise<text | null>: a paper template, `document-templates/<kind>.md` along the search path
 *
 * Pure: no DOM, no network.
 */
import { readJournal, journalEntry, appendEntry, parseQuantity, validDate, resolveRef, newCompany, fileStem } from './company.js';
import { readGroup, ownershipFraction, intercompanyAccount, SUBSIDIARY_METHODS } from './company-entities.js';
import { PAPER_KINDS, PAPER_STATUSES, SIGNATURE_METHODS, fillTemplate, templateValues, paperFileName } from './company-papers.js';

const ROOT = 'workbench.company';

/** The English of these declarations; ./company-operations.js joins them to its catalog. */
export const SUBSTRATE_MESSAGES = {
    operations: {
        addSubsidiary: {
            label: 'Add a subsidiary',
            description: 'Make a subsidiary: a new company file beside this one, for its own legal entity, books and cap table, and a <Subsidiary> in this file that says how much of it this company holds.',
            params: { name: 'Name', legalName: 'Legal name', jurisdiction: 'Jurisdiction', form: 'Entity form', formed: 'Formed', ownership: 'Ownership (percent)', since: 'Held since', method: 'Consolidation' },
            values: { method: { full: 'In full', equity: 'By the equity method', cost: 'At cost' } },
        },
        intercompanyEntry: {
            label: 'Intercompany entry',
            description: 'Record a balance between this entity and another entity of its group in both journals at once: the matching transactions, each under an Intercompany:<the other entity> account, with the same date, description and amount.',
            params: { other: 'With', side: 'This entity', date: 'Date', description: 'Description', amount: 'Amount', commodity: 'Commodity', account: 'This entity\'s account', otherAccount: 'The other entity\'s account' },
            values: { side: { receivable: 'Is owed the amount', payable: 'Owes the amount' } },
        },
        newPaper: {
            label: 'New document from template',
            description: 'Start a document of the company from a template: a Markdown file in the Documents folder of the company\'s own folder, filled with what the company says (its name, entity, place, today), and a draft <Paper> that describes it. A template is a starting point, not legal advice.',
            params: { kind: 'Kind', title: 'Title', parties: 'Parties' },
            values: {
                kind: {
                    charter: 'Charter (articles, certificate of incorporation)', bylaws: 'Bylaws', 'operating-agreement': 'Operating agreement',
                    'board-consent': 'Board consent', 'stockholder-consent': 'Stockholder consent', minutes: 'Minutes', resolution: 'Resolution',
                    agreement: 'Agreement', nda: 'NDA', employment: 'Employment agreement', 'offer-letter': 'Offer letter',
                    contractor: 'Contractor agreement', advisor: 'Advisor agreement', 'ip-assignment': 'Invention assignment',
                    'stock-purchase': 'Stock purchase', 'option-grant': 'Option grant', safe: 'SAFE', note: 'Convertible note', policy: 'Policy',
                    filing: 'Filing', certificate: 'Certificate', 'investor-update': 'Investor update', other: 'Other',
                },
            },
        },
        signPaper: {
            label: 'Record a signature',
            description: 'Record that a party signed a document: who signed for it, when, how, and the file that shows it (the signed copy, a provider\'s certificate). The document is signed when every party it names has a signature.',
            params: { paper: 'Document', party: 'Party', signer: 'Signer', capacity: 'Capacity', date: 'Date', method: 'Method', evidence: 'Evidence' },
            values: { method: { wet: 'On paper', electronic: 'Electronically', sealed: 'With a sealed record' } },
        },
        paperStatus: {
            label: 'Set a document\'s status',
            description: 'Set what a document is now: a draft, in review, out for signature, signed, terminated or superseded. A terminated or superseded document gives no more deadlines.',
            params: { paper: 'Document', status: 'Status' },
            values: { status: { draft: 'Draft', review: 'In review', 'out-for-signature': 'Out for signature', signed: 'Signed', terminated: 'Terminated', superseded: 'Superseded', submitted: 'Submitted', accepted: 'Accepted', rejected: 'Rejected' } },
        },
    },
    errors: {
        noTemplate: 'No template for {kind} along the search path',
        noPaper: 'The company has no document {name}',
        paperAmbiguous: 'The company has more than one document {name}: give its file',
        notAParty: '{party} is not a party of {name}',
        alreadySigned: '{party} has signed {name} already',
        subsidiaryExists: '{file} is there already',
        subsidiaryNamed: 'This company names {file} already',
        ownership: 'The ownership is a percentage more than 0 and at most 100',
        noCode: 'This place cannot write a company\'s code',
        notInGroup: '{name} is not an entity of this company\'s group',
        noOtherBooks: '{name} keeps no journal',
        sameEntity: 'An intercompany entry is between two entities',
    },
};

const say = (ctx, key, values) => {
    const english = SUBSTRATE_MESSAGES.errors[key];
    return ctx.say ? ctx.say(key, english, values) : english.replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
};
const refused = (ctx, key, values = {}) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${ROOT}.operations.${id}.label`;
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const DECIMAL = '^\\d[\\d,]*(\\.\\d{1,8})?$';
const quantity = raw => { const q = parseQuantity(String(raw).replace(/,/g, ''), '.'); return q === null || q <= 0n ? null : q; };
const day = (ctx, d) => { if (!validDate(d)) throw Object.assign(Error(ctx.say ? ctx.say('date', '{date} is not a date', { date: d }) : `${d} is not a date`), { human: true }); return d; };

/** Write the edited company into its code. */
async function saved(ctx, next, result) {
    await ctx.saveCompany(next);
    return result;
}

// ── a group of entities ─────────────────────────────────────────────────────────────────────────────────────────

export const addSubsidiaryOperation = Object.freeze({
    id: 'addSubsidiary',
    label: label('addSubsidiary'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The subsidiary\'s name; its company file is named after it, beside this one.' },
            legalName: { type: 'string', default: '', description: 'Its legal name (Acme UK Ltd). Absent: the name. The group reads intercompany accounts by it.' },
            jurisdiction: { type: 'string', pattern: '^(XX|[A-Z]{2}(-[A-Za-z0-9-]+)?)$', description: 'Where it is formed, as a jurisdiction code (GB, US-DE).' },
            form: { type: 'string', default: '', description: 'Its entity form, an id of that jurisdiction\'s catalog (ltd, llc, corporation).' },
            formed: { ...DATE, description: 'The day it was formed (YYYY-MM-DD). Absent: not known yet.' },
            ownership: { type: 'string', pattern: DECIMAL, default: '100', description: 'The percentage of it this company holds, more than 0 and at most 100.' },
            since: { ...DATE, description: 'The day this company came to hold it (YYYY-MM-DD).' },
            method: { type: 'string', enum: [...SUBSIDIARY_METHODS], description: 'How the group consolidates it. Absent: by the ownership (more than 50 in full, 20 or more by the equity method, else at cost).' },
        },
        required: ['name', 'jurisdiction', 'ownership'],
        additionalProperties: false,
    },
    defaults: ctx => ({ ownership: '100', since: ctx.today() }),
    async run(p, ctx) {
        const name = p.name.trim(), file = `${fileStem(name)}.company.tsx`;
        if (ownershipFraction(p.ownership) === null) throw refused(ctx, 'ownership');
        if ((ctx.company.subsidiaries ?? []).some(s => s.file === file)) throw refused(ctx, 'subsidiaryNamed', { file });
        if (await ctx.read(file) !== null) throw refused(ctx, 'subsidiaryExists', { file });
        const formed = p.formed ? day(ctx, p.formed) : null, since = p.since ? day(ctx, p.since) : null;
        const subsidiary = newCompany({ name, fileName: file, jurisdiction: p.jurisdiction, form: p.form || null, legalName: (p.legalName ?? '').trim() || null, formed });
        const entry = { file, ownership: String(p.ownership).replace(/,/g, ''), ...(since ? { since } : {}), ...(p.method ? { method: p.method } : {}) };
        const next = { ...ctx.company, subsidiaries: [...(ctx.company.subsidiaries ?? []), entry] };
        await ctx.write(file, ctx.companyCode(subsidiary, name));
        await ctx.scaffold?.(subsidiary);
        return saved(ctx, next, { file });
    },
});

/** The group as this company sees it: itself and every entity below it, by refs from its folder. */
const groupOf = ctx => readGroup({ path: ctx.companyFile, company: ctx.company, load: ref => ctx.companyAt(ref), above: true });
/** An entity's journal as a ref from this company's folder. */
const booksOf = entity => entity.company.standard?.enabled && entity.company.standard.books ? resolveRef(entity.path, entity.company.standard.books, { above: true })?.path ?? null : null;

/** A journal's text with `account` declared (with its type) when it is not, then `entry` appended. */
async function withEntry(ctx, ref, account, type, entry) {
    const before = await ctx.read(ref);
    if (before === null) throw Object.assign(Error(ctx.say ? ctx.say('noJournal', 'no journal at {path} yet', { path: ref }) : `no journal at ${ref} yet`), { human: true });
    const { journal } = await readJournal({ read: path => ctx.read(path), ref, text: before });
    const declared = journal.accounts.has(account) ? before : `${before.replace(/\s*$/, '')}\n\naccount ${account}  ; type: ${type}\n`;
    return { journal, text: appendEntry(declared, entry) };
}
/** A transaction with a comment line that names the pair (hledger keeps a comment in the transaction). */
const pairEntry = (t, pair) => t.replace('\n', `\n    ; intercompany: ${pair}\n`);

export const intercompanyEntryOperation = Object.freeze({
    id: 'intercompanyEntry',
    label: label('intercompanyEntry'),
    icon: 'link',
    params: {
        type: 'object',
        properties: {
            other: { type: 'string', pattern: '\\S', 'x-pick': 'entity', description: 'The other entity of the group, by its legal name.' },
            side: { type: 'string', enum: ['receivable', 'payable'], default: 'receivable', description: 'Whether this entity is owed the amount (receivable) or owes it (payable).' },
            date: { ...DATE, description: 'The day of both transactions (YYYY-MM-DD).' },
            description: { type: 'string', default: '', description: 'What the balance is for; both transactions say it.' },
            amount: { type: 'string', pattern: DECIMAL, description: 'The amount as decimal text, more than zero.' },
            commodity: { type: 'string', pattern: '\\S', description: 'The amount\'s commodity (USD). Absent: this journal\'s first commodity.' },
            account: { type: 'string', pattern: '\\S', 'x-pick': 'account', description: 'The account of this entity\'s journal on the other side (Revenue:Services, Assets:Cash).' },
            otherAccount: { type: 'string', pattern: '\\S', description: 'The account of the other entity\'s journal on the other side (Expenses:Services, Assets:Cash).' },
        },
        required: ['other', 'side', 'date', 'amount', 'account', 'otherAccount'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), side: 'receivable' }),
    async run(p, ctx) {
        const date = day(ctx, p.date), q = quantity(p.amount);
        if (q === null) throw Object.assign(Error(ctx.say ? ctx.say('amount', 'the amount is a positive number (1234.56)', {}) : 'the amount is a positive number (1234.56)'), { human: true });
        const { entities } = await groupOf(ctx), self = entities[0], other = entities.find(e => e.name === p.other.trim());
        if (!other) throw refused(ctx, 'notInGroup', { name: p.other });
        if (other === self) throw refused(ctx, 'sameEntity');
        const mine = booksOf(self), theirs = booksOf(other);
        if (!mine) throw refused(ctx, 'noOtherBooks', { name: self.name });
        if (!theirs) throw refused(ctx, 'noOtherBooks', { name: other.name });
        const here = intercompanyAccount(p.side, other.name), there = intercompanyAccount(p.side === 'receivable' ? 'payable' : 'receivable', self.name);
        const pair = `${self.name} / ${other.name}`;
        // The other side of each transaction must be an account its journal has: a mistyped name never becomes one.
        const first = await readJournal({ read: path => ctx.read(path), ref: mine, text: (await ctx.read(mine)) ?? '' });
        const second = await readJournal({ read: path => ctx.read(path), ref: theirs, text: (await ctx.read(theirs)) ?? '' });
        for (const [j, a] of [[first.journal, p.account.trim()], [second.journal, p.otherAccount.trim()]])
            if (!j.accounts.has(a)) throw Object.assign(Error(ctx.say ? ctx.say('noAccount', 'the journal has no account {account}: declare it in the journal first', { account: a }) : `the journal has no account ${a}: declare it in the journal first`), { human: true });
        const commodity = (p.commodity ?? '').trim() || first.journal.commodities.find(Boolean) || ctx.currency || '';
        const sign = p.side === 'receivable' ? 1n : -1n;
        const a = await withEntry(ctx, mine, here, p.side === 'receivable' ? 'A' : 'L', pairEntry(journalEntry({ date, description: p.description, postings: [{ account: here, q: sign * q, commodity }, { account: p.account.trim() }] }), pair));
        const b = await withEntry(ctx, theirs, there, p.side === 'receivable' ? 'L' : 'A', pairEntry(journalEntry({ date, description: p.description, postings: [{ account: there, q: -sign * q, commodity }, { account: p.otherAccount.trim() }] }), pair));
        await ctx.write(mine, a.text);
        await ctx.write(theirs, b.text);
        return { journals: [mine, theirs], accounts: [here, there] };
    },
});

// ── papers: the company's typed documents ───────────────────────────────────────────────────────────────────────

/** The company's own folder (the first folder of `files`), from its file's folder. */
const ownFolder = ctx => { const own = (ctx.company.files ?? []).find(f => f.endsWith('/')); return own ? resolveRef('x', own)?.path ?? null : null; };
/** The one paper `named` names: by its file, else by its title when one paper only has it. → its index. */
function paperIndex(ctx, named) {
    const papers = ctx.company.papers ?? [], n = String(named ?? '').trim();
    const byFile = papers.findIndex(x => x.file === n);
    if (byFile >= 0) return byFile;
    const byTitle = papers.map((x, i) => [x, i]).filter(([x]) => (x.title ?? '') === n);
    if (byTitle.length > 1) throw refused(ctx, 'paperAmbiguous', { name: n });
    if (!byTitle.length) throw refused(ctx, 'noPaper', { name: n });
    return byTitle[0][1];
}
const withPaper = (company, i, paper) => ({ ...company, papers: company.papers.map((x, j) => j === i ? paper : x) });

export const newPaperOperation = Object.freeze({
    id: 'newPaper',
    label: label('newPaper'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            kind: { type: 'string', enum: [...PAPER_KINDS], default: 'board-consent', description: 'The kind of document. A kind with no template along the search path is refused.' },
            title: { type: 'string', pattern: '\\S', description: 'The document\'s title; its file is named after it.' },
            parties: { type: 'array', items: { type: 'string', pattern: '\\S' }, default: [], description: 'The legal names of its parties. Absent: the company\'s entity alone.' },
        },
        required: ['kind', 'title'],
        additionalProperties: false,
    },
    defaults: () => ({ kind: 'board-consent', parties: [] }),
    async run(p, ctx) {
        const own = ownFolder(ctx);
        if (!own) throw Object.assign(Error(ctx.say ? ctx.say('noFolder', 'the company names no folder of its own to keep tasks in', {}) : 'the company names no folder of its own'), { human: true });
        const template = await ctx.template?.(p.kind);
        if (template === null || template === undefined) throw refused(ctx, 'noTemplate', { kind: p.kind });
        const dir = `${own.replace(/\/?$/, '/')}Documents/`, title = p.title.trim();
        const taken = new Set();
        let name = paperFileName(title, taken);
        while (await ctx.read(`${dir}${name}`) !== null) { taken.add(name); name = paperFileName(title, taken); }
        const parties = (p.parties ?? []).map(x => x.trim()).filter(Boolean);
        const named = parties.length ? parties : [ctx.company.entity?.name || ctx.company.name];
        const file = `${dir}${name}`;
        await ctx.write(file, fillTemplate(template, templateValues(ctx.company, { date: ctx.today(), title, parties: named })));
        const paper = { kind: p.kind, title, file, status: 'draft', parties: named };
        return saved(ctx, { ...ctx.company, papers: [...(ctx.company.papers ?? []), paper] }, { path: file, paper });
    },
});

export const signPaperOperation = Object.freeze({
    id: 'signPaper',
    label: label('signPaper'),
    icon: 'pencil',
    params: {
        type: 'object',
        properties: {
            paper: { type: 'string', pattern: '\\S', 'x-pick': 'paper', description: 'The document, by its file (a ref from the company file\'s folder) or by its title.' },
            party: { type: 'string', pattern: '\\S', 'x-pick': 'party', description: 'The party it was signed for, one the document names.' },
            signer: { type: 'string', default: '', description: 'Who signed (Ada Park).' },
            capacity: { type: 'string', default: '', description: 'In what capacity (director, chief executive).' },
            date: { ...DATE, description: 'The day it was signed (YYYY-MM-DD).' },
            method: { type: 'string', enum: [...SIGNATURE_METHODS], default: 'electronic', description: 'How it was signed.' },
            evidence: { type: 'string', default: '', description: 'A ref to the file that shows it: the signed copy, a provider\'s certificate of completion, a sealed record. Absent: the view says it has no evidence.' },
        },
        required: ['paper', 'party', 'date', 'method'],
        additionalProperties: false,
    },
    defaults: ctx => ({ date: ctx.today(), method: 'electronic' }),
    async run(p, ctx) {
        const i = paperIndex(ctx, p.paper), paper = ctx.company.papers[i], party = p.party.trim(), name = paper.title || paper.file;
        if ((paper.parties ?? []).length && !paper.parties.includes(party)) throw refused(ctx, 'notAParty', { party, name });
        if ((paper.signatures ?? []).some(x => x.party === party)) throw refused(ctx, 'alreadySigned', { party, name });
        const signature = { party, ...(p.signer?.trim() ? { signer: p.signer.trim() } : {}), ...(p.capacity?.trim() ? { capacity: p.capacity.trim() } : {}), date: day(ctx, p.date), method: p.method, ...(p.evidence?.trim() ? { evidence: p.evidence.trim() } : {}) };
        const signatures = [...(paper.signatures ?? []), signature];
        // Signed once every party it names has signed; the person sets any other status.
        const all = (paper.parties ?? []).every(x => signatures.some(g => g.party === x));
        const next = { ...paper, signatures, ...(all && ['draft', 'review', 'out-for-signature', undefined].includes(paper.status) ? { status: 'signed' } : {}) };
        return saved(ctx, withPaper(ctx.company, i, next), { paper: next });
    },
});

export const paperStatusOperation = Object.freeze({
    id: 'paperStatus',
    label: label('paperStatus'),
    icon: 'tag',
    params: {
        type: 'object',
        properties: {
            paper: { type: 'string', pattern: '\\S', 'x-pick': 'paper', description: 'The document, by its file or by its title.' },
            status: { type: 'string', enum: [...PAPER_STATUSES], description: 'What the document is now.' },
        },
        required: ['paper', 'status'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const i = paperIndex(ctx, p.paper), next = { ...ctx.company.papers[i], status: p.status };
        return saved(ctx, withPaper(ctx.company, i, next), { paper: next });
    },
});

export const SUBSTRATE_OPERATIONS = [addSubsidiaryOperation, intercompanyEntryOperation, newPaperOperation, signPaperOperation, paperStatusOperation];
