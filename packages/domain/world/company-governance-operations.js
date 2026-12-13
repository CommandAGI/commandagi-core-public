/**
 * THE GOVERNANCE OPERATIONS of a company, declared once (docs/company-substrate.md § the agents' tools,
 * docs/operations-and-tools.md § the company app): a button in the governance, compliance and IP panes, and the local
 * host's `company_add_seat`, `company_record_vote`, `company_record_evidence`, `company_add_ip` and
 * `company_add_policy`. Each adds one element to the company file through `ctx.saveCompany` (the app's write-back, and the local host's)
 * (./company-substrate-operations.js gives the contract of `ctx`).
 *
 * A file an element names as evidence (a vote's signed copy, a filing's receipt) must be there: a status is never
 * met, and a vote never signed, without its file. Nothing here files, pays, signs or sends anything: the filing and the
 * signature stay the owner's. A draft resolution is a paper from a template (`company_new_paper`), not one of these.
 */
import { validDate, resolveRef } from './company.js';
import { CHOICES, POLICY_KINDS, IP_KINDS, IP_STAGES, RESOLUTION_PAPERS, SEAT_BODIES, validateGovernance } from './company-governance.js';

const ROOT = 'workbench.company';

export const GOVERNANCE_MESSAGES = {
    operations: {
        addSeat: {
            label: 'Add a seat',
            description: 'Record a seat of a body (a director on the board, an officer, a committee member) and who holds it, from a day and, if it has one, to the day its term ends. A person or an agent may hold a seat.',
            params: { body: 'Body', title: 'Title', holder: 'Holder', start: 'From', end: 'To', appointedBy: 'Appointed by' },
        },
        recordVote: {
            label: 'Record a vote',
            description: 'Record how a seat holder voted on a consent, resolution or minutes of the company. The vote counts as signed only with its evidence file (the signed copy) there. It signs and sends nothing.',
            params: { paper: 'Document', holder: 'Holder', choice: 'Vote', signed: 'Signed on', evidence: 'Signed copy' },
            values: { choice: { for: 'For', against: 'Against', abstain: 'Abstain' } },
        },
        recordEvidence: {
            label: 'Record evidence',
            description: 'Record that an obligation of the compliance register was done: its key, its due date, the day it was done and the file that shows it (a receipt, the filed copy). The file must be there. It files and pays nothing.',
            params: { obligation: 'Obligation', due: 'Due', done: 'Done on', file: 'Evidence file', note: 'Note' },
        },
        addIp: {
            label: 'Add an IP asset',
            description: 'Record a patent, trademark, copyright, design or trade secret the company holds (a domain name is its brand\'s): its stage, office, number, filing and grant dates, owner and document. Its deadlines come from the office\'s rules in the catalog.',
            params: { kind: 'Kind', stage: 'Stage', title: 'Title', jurisdiction: 'Office', number: 'Number', filed: 'Filed', registered: 'Granted or registered', owner: 'Owner', file: 'Document' },
            values: {
                kind: { patent: 'Patent', trademark: 'Trademark', copyright: 'Copyright', design: 'Design', 'trade-secret': 'Trade secret', other: 'Other' },
                stage: { unregistered: 'Unregistered', provisional: 'Provisional', pending: 'Pending', granted: 'Granted', registered: 'Registered', lapsed: 'Lapsed', abandoned: 'Abandoned' },
            },
        },
        addPolicy: {
            label: 'Add a policy',
            description: 'Record an insurance policy: its kind, carrier, number, the days it covers, its limit and its document. Its renewal is listed in the compliance register.',
            params: { kind: 'Kind', carrier: 'Carrier', number: 'Number', start: 'From', end: 'To', limit: 'Limit', currency: 'Currency', file: 'Document' },
            values: {
                kind: {
                    'general-liability': 'General liability', professional: 'Professional liability', 'directors-and-officers': 'Directors and officers', cyber: 'Cyber',
                    'workers-compensation': 'Workers\' compensation', property: 'Property', product: 'Product liability', aviation: 'Aviation', auto: 'Auto',
                    'key-person': 'Key person', umbrella: 'Umbrella', other: 'Other',
                },
            },
        },
    },
    errors: {
        noFile: 'No file at {path}: the evidence is a file that is there',
        recorded: '{obligation} due {due} has its evidence already (evidence {n})',
        badDate: '{date} is not a date',
        noVotePaper: 'The company names no consent, resolution or minutes at {file}',
        voted: '{holder} has a vote on {file} already',
        governance: 'The element does not fit: {why}',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, GOVERNANCE_MESSAGES.errors[key], values) : GOVERNANCE_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values = {}) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${ROOT}.operations.${id}.label`;
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', 'x-widget': 'date' };
const REF = { type: 'string', pattern: '\\S' };
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
/** A file a row names: it must be there now. */
async function there(ctx, ref) {
    if (!resolveRef('x', ref) || await ctx.read(ref) === null) throw refused(ctx, 'noFile', { path: ref });
}
/** Write the edited company into its code. */
async function saved(ctx, next, result) {
    const bad = validateGovernance(next);
    if (bad.length) throw refused(ctx, 'governance', { why: bad.join(' ') });
    await ctx.saveCompany(next);
    return result;
}
const withList = (company, top, field, item, empty) => ({ ...company, [top]: { ...(company[top] ?? empty), [field]: [...(company[top]?.[field] ?? []), item] } });

export const addSeatOperation = Object.freeze({
    id: 'addSeat',
    label: label('addSeat'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            body: { type: 'string', pattern: '\\S', default: 'board', description: `The body the seat is of: ${SEAT_BODIES.join(', ')}, or a committee's name.` },
            title: { type: 'string', pattern: '\\S', description: 'The seat\'s title (director, chair, CEO, secretary).' },
            holder: { ...REF, description: 'Who holds it: a ref to their card from the company file\'s folder (Acme/people/Lin Chen.vcf), user:<id>, or agent:<the agent\'s folder address>.' },
            start: { ...DATE, description: 'The first day of the term (YYYY-MM-DD). Absent: since before the files.' },
            end: { ...DATE, description: 'The day the term ends. Absent: until replaced.' },
            appointedBy: { ...REF, description: 'The paper that appointed them (a consent or minutes), as a ref.' },
        },
        required: ['body', 'title', 'holder'],
        additionalProperties: false,
    },
    defaults: ctx => ({ body: 'board', start: ctx.today() }),
    async run(p, ctx) {
        const seat = clean({ body: p.body, title: p.title, holder: p.holder, start: p.start, end: p.end, appointedBy: p.appointedBy });
        return saved(ctx, { ...ctx.company, governance: { ...(ctx.company.governance ?? {}), seats: [...(ctx.company.governance?.seats ?? []), seat] } }, { seat });
    },
});

export const recordVoteOperation = Object.freeze({
    id: 'recordVote',
    label: label('recordVote'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            paper: { ...REF, description: `The paper voted on, by its file ref (a ${RESOLUTION_PAPERS.join(', ')}).` },
            holder: { ...REF, description: 'The seat holder who voted, as their seat names them.' },
            choice: { type: 'string', enum: [...CHOICES], default: 'for', description: 'How they voted.' },
            signed: { ...DATE, description: 'The day they signed (YYYY-MM-DD).' },
            evidence: { ...REF, description: 'The signed copy or the signing service\'s certificate, as a ref. It must be there; without it the vote is not signed.' },
        },
        required: ['paper', 'holder', 'choice'],
        additionalProperties: false,
    },
    defaults: () => ({ choice: 'for' }),
    async run(p, ctx) {
        const papers = ctx.company.papers ?? [], i = papers.findIndex(x => x.file === p.paper.trim() && RESOLUTION_PAPERS.includes(x.kind));
        if (i < 0) throw refused(ctx, 'noVotePaper', { file: p.paper });
        if ((papers[i].votes ?? []).some(v => v.holder === p.holder.trim())) throw refused(ctx, 'voted', { holder: p.holder, file: p.paper });
        if (p.signed !== undefined && !validDate(p.signed)) throw refused(ctx, 'badDate', { date: p.signed });
        if (p.evidence) await there(ctx, p.evidence);
        const vote = clean({ holder: p.holder, choice: p.choice, signed: p.signed, evidence: p.evidence });
        const next = { ...ctx.company, papers: papers.map((x, j) => j === i ? { ...x, votes: [...(x.votes ?? []), vote] } : x) };
        return saved(ctx, next, { paper: p.paper, vote });
    },
});

export const recordEvidenceOperation = Object.freeze({
    id: 'recordEvidence',
    label: label('recordEvidence'),
    icon: 'check',
    params: {
        type: 'object',
        properties: {
            obligation: { type: 'string', pattern: '\\S', description: 'The obligation\'s key in the register (US-DE:de-llc-lp-annual-tax, own:soc2-report, ip:US:7123456:us-trademark-section-8-6y).' },
            due: { ...DATE, description: 'The due date of the occurrence it settles, as the register lists it.' },
            done: { ...DATE, description: 'The day it was done (filed, paid, posted).' },
            file: { ...REF, description: 'The file that shows it was done (a receipt, the filed copy), as a ref from the company file\'s folder. It must be there.' },
            note: { type: 'string', default: '', description: 'A remark (a confirmation number).' },
        },
        required: ['obligation', 'due', 'done', 'file'],
        additionalProperties: false,
    },
    defaults: ctx => ({ done: ctx.today() }),
    async run(p, ctx) {
        for (const d of [p.due, p.done]) if (!validDate(d)) throw refused(ctx, 'badDate', { date: d });
        // Never green without evidence: the file the element names must be there now.
        await there(ctx, p.file);
        const rows = ctx.company.compliance?.evidence ?? [], twin = rows.findIndex(r => r.obligation === p.obligation.trim() && r.due === p.due);
        if (twin >= 0) throw refused(ctx, 'recorded', { obligation: p.obligation, due: p.due, n: twin + 1 });
        const evidence = clean({ obligation: p.obligation, due: p.due, done: p.done, file: p.file, note: p.note });
        return saved(ctx, withList(ctx.company, 'compliance', 'evidence', evidence, { obligations: [], evidence: [] }), { evidence });
    },
});

export const addIpOperation = Object.freeze({
    id: 'addIp',
    label: label('addIp'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            kind: { type: 'string', enum: [...IP_KINDS], default: 'trademark', 'x-widget': 'select', description: 'What it is.' },
            stage: { type: 'string', enum: [...IP_STAGES], default: 'pending', 'x-widget': 'select', description: 'Where it is: unregistered (no filing: a copyright, a common-law mark), provisional, pending, granted, registered, lapsed, abandoned.' },
            title: { type: 'string', pattern: '\\S', description: 'The mark, the invention\'s title or the work\'s name.' },
            jurisdiction: { type: 'string', pattern: '^(XX|[A-Z]{2}(-[A-Za-z0-9-]+)?)$', description: 'The office\'s jurisdiction (US, EU, GB …): its rules give the deadlines.' },
            number: { type: 'string', pattern: '\\S', description: 'The application or registration number.' },
            filed: { ...DATE, description: 'The filing date.' },
            registered: { ...DATE, description: 'The grant or registration date.' },
            owner: { type: 'string', pattern: '\\S', description: 'The entity that owns it (its legal name).' },
            file: { ...REF, description: 'The certificate or the filing, as a ref.' },
        },
        required: ['kind', 'stage', 'title'],
        additionalProperties: false,
    },
    defaults: ctx => ({ kind: 'trademark', stage: 'pending', ...(ctx.company?.entity?.name ? { owner: ctx.company.entity.name } : {}) }),
    async run(p, ctx) {
        const asset = clean({ kind: p.kind, stage: p.stage, title: p.title, jurisdiction: p.jurisdiction, number: p.number, filed: p.filed, registered: p.registered, owner: p.owner, file: p.file });
        return saved(ctx, withList(ctx.company, 'ip', 'assets', asset, { assets: [], assignments: [] }), { asset });
    },
});

export const addPolicyOperation = Object.freeze({
    id: 'addPolicy',
    label: label('addPolicy'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            kind: { type: 'string', enum: [...POLICY_KINDS], default: 'general-liability', 'x-widget': 'select', description: 'What the policy covers.' },
            carrier: { type: 'string', pattern: '\\S', description: 'The insurer.' },
            number: { type: 'string', pattern: '\\S', description: 'The policy number.' },
            start: { ...DATE, description: 'The first day it covers.' },
            end: { ...DATE, description: 'The day it ends: its renewal falls due then.' },
            limit: { type: 'string', pattern: '^\\d+(\\.\\d{1,2})?$', description: 'The limit as a number (1000000).' },
            currency: { type: 'string', pattern: '^[A-Z]{3}$', description: 'The limit\'s currency (USD).' },
            file: { ...REF, description: 'The policy document, as a ref.' },
        },
        required: ['kind', 'carrier', 'start', 'end'],
        additionalProperties: false,
    },
    defaults: ctx => ({ kind: 'general-liability', start: ctx.today(), ...(ctx.currency ? { currency: ctx.currency } : {}) }),
    async run(p, ctx) {
        const policy = clean({ kind: p.kind, carrier: p.carrier, number: p.number, start: p.start, end: p.end, limit: p.limit === undefined ? undefined : Number(p.limit), currency: p.currency, file: p.file });
        return saved(ctx, withList(ctx.company, 'insurance', 'policies', policy, { policies: [] }), { policy });
    },
});

export const GOVERNANCE_OPERATIONS = [addSeatOperation, recordVoteOperation, recordEvidenceOperation, addIpOperation, addPolicyOperation];
