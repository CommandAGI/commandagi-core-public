/**
 * A COMPANY WHOSE SOURCE OF TRUTH IS CODE — `<Name>.company.tsx` (docs/formats.md § companies, "a company in code").
 * The file runs in the sandbox and declares the company document (the SDK's `commandagi/design`
 * `business.ts`); the company app shows it with the same executive view, commands and form. An edit made there is
 * written back into the code as the smallest text edit (`domain/document/code/write-back.ts` `writeBackTree`): a field rewrites its
 * attribute, a new registration is a new `<Registration>` after the last one, turning the standard on adds its parts.
 *
 * The standard's parts only REF their files: `<Books journal>`, `<CapTable ocf>`, `<People folder>`, `<Calendar
 * folder>`, `<Matters folder>`. The journal (hledger), the cap table (Open Cap Table Format) and the cards (vCard) stay
 * their own files, because those open formats are the faithful records. PURE: text and documents in, text out.
 */
import { attrsOf, restOf, treeMeaning, writeBackTree } from '../../../../domain/document/code/write-back.ts';
import { SIGNATURES } from '../../../../domain/document/code/signatures.ts';
import { l10n } from '../../i18n.js';
import { FINANCE_TAGS, financeParts, financeRest } from './company-finance-code.js';
import { FILING_PAPER_PROPS, FORMATION_CODE_TAGS, FORMATION_KEYS, formationChildren } from './company-formation-code.js';
import { TEAM_TAGS, teamTree } from './company-people-code.js';
import { ROUND_TAGS, roundsTree } from './company-equity-code.js';
import { GOVERNANCE_KEYS, GOVERNANCE_TAGS, PAPER_VOTE_PROPS, governanceParts, voteParts } from './company-governance-code.js';
import { DEAL_TAGS, dealsTree } from './company-deals-code.js';

/** The vocabulary: each tag's attributes in the order they are written, and those written even when they say nothing. */
export const COMPANY_TAGS = Object.freeze({
    Company: { props: ['name', 'about', 'codes', 'tags', 'files', 'dashboard', 'banner'], always: ['name'] },
    Entity: { props: ['jurisdiction', 'form', 'taxClassification', 'name', 'formed', 'fiscalYearEnd', 'ids', 'operatesIn', 'conditions', 'dissolved'], always: ['jurisdiction'] },
    Registration: { props: ['kind', 'jurisdiction', 'id', 'issued', 'expires', 'file'], always: ['kind'] },
    Books: { props: ['journal'], always: ['journal'] },
    CapTable: { props: ['ocf'], always: ['ocf'] },
    People: { props: ['folder'], always: ['folder'] },
    Calendar: { props: ['folder'], always: ['folder'] },
    Matters: { props: ['folder'], always: ['folder'] },
    // docs/company-substrate.md § entities and § documents
    Subsidiary: { props: ['file', 'ownership', 'since', 'method'], always: ['file', 'ownership'] },
    Paper: { props: ['kind', 'title', 'file', 'status', 'parties', 'jurisdiction', 'effective', 'expires', 'renewal', 'noticeDays', ...FILING_PAPER_PROPS, ...PAPER_VOTE_PROPS], always: ['kind', 'file'] },
    Signature: { props: ['party', 'signer', 'capacity', 'date', 'method', 'evidence'], always: ['party'] },
    Version: { props: ['file', 'date', 'note'], always: ['file'] },
    ...FINANCE_TAGS,
    // docs/company-substrate.md § formation and filings
    ...FORMATION_CODE_TAGS,
    // docs/company-substrate.md § people operations
    ...TEAM_TAGS,
    // docs/company-substrate.md § equity instruments (./company-equity-code.js)
    ...ROUND_TAGS,
    // docs/company-substrate.md § the brand surface: each brand is its own `.brand.tsx`
    Brand: { props: ['file'], always: ['file'] },
    // § governance, compliance, IP and insurance
    ...GOVERNANCE_TAGS,
    // docs/formats.md § companies, "deals": the pipeline (./company-deals-code.js)
    ...DEAL_TAGS
});
// Each part's label names it inside a refusal (read when the tree is made, in the viewer's language).
const PARTS = [
    ['books', 'Books', 'journal', () => l10n('workbench.ui.the-books', 'the books')],
    ['captable', 'CapTable', 'ocf', () => l10n('workbench.ui.the-cap-table', 'the cap table')],
    ['people', 'People', 'folder', () => l10n('workbench.ui.the-people-folder', 'the people folder')],
    ['calendar', 'Calendar', 'folder', () => l10n('workbench.ui.the-filing-calendar', 'the filing calendar')],
    ['matters', 'Matters', 'folder', () => l10n('workbench.ui.the-matters-folder', 'the matters folder')]
];
const COMPANY_KEYS = ['format', 'name', 'about', 'codes', 'tags', 'files', 'dashboard', 'banner', 'entity', 'standard', 'subsidiaries', 'papers', 'finance', 'rounds', ...FORMATION_KEYS, 'team', 'brands', ...GOVERNANCE_KEYS, 'pipeline', 'deals'];
const PAPER_KEYS = [...COMPANY_TAGS.Paper.props, 'signatures', 'versions', 'votes'];
const STANDARD_KEYS = ['enabled', 'registrations', ...PARTS.map(p => p[0])];

const part = (tag, label, o, source, rest) => ({ tag, label, attrs: attrsOf(COMPANY_TAGS[tag], o), children: [], source, ...(rest ? { rest } : {}) });

/** A typed document as an element, its signatures and earlier versions its children. */
function paperPart(x, i, sources) {
    const at = `papers/${i}`;
    const node = part('Paper', l10n('workbench.ui.paper-n-kind', 'Document {n} ({kind})', { n: i + 1, kind: x.kind }), x, sources[at], restOf(x, PAPER_KEYS));
    node.children = [
        ...(x.signatures ?? []).map((g, j) => part('Signature', l10n('workbench.ui.signature-n-of-document-m', 'Signature {n} of document {m}', { n: j + 1, m: i + 1 }), g, sources[`${at}/signatures/${j}`], restOf(g, COMPANY_TAGS.Signature.props))),
        ...(x.versions ?? []).map((v, j) => part('Version', l10n('workbench.ui.version-n-of-document-m', 'Version {n} of document {m}', { n: j + 1, m: i + 1 }), v, sources[`${at}/versions/${j}`], restOf(v, COMPANY_TAGS.Version.props))),
        ...voteParts(x, i, sources)
    ];
    return node;
}

/** The company as a tree of elements; `sources` (from the run) say where the declared one was written. */
export function companyTree(c, sources = {}) {
    const s = c.standard?.enabled === true ? c.standard : null;
    const ent = c.entity;
    // One list of children, in the order the file writes them: the entity, the standard's parts, the registrations,
    // the subsidiaries, the documents, the rounds (./company-equity-code.js), then governance (./company-governance-code.js).
    const governance = governanceParts(c, sources);
    const children = [
        ...(ent ? [part('Entity', l10n('workbench.ui.the-entity', 'The entity'), ent, sources.entity, restOf(ent, COMPANY_TAGS.Entity.props))] : []),
        ...PARTS.filter(([f]) => s?.[f]).map(([f, tag, prop, label]) => part(tag, label(), { [prop]: s[f] }, sources[f])),
        ...(s?.registrations ?? []).map((r, i) => part('Registration', l10n('workbench.ui.registration-n-kind', 'Registration {n} ({kind})', { n: i + 1, kind: r.kind }), r, sources[`registrations/${i}`], restOf(r, COMPANY_TAGS.Registration.props))),
        ...(c.subsidiaries ?? []).map((x, i) => part('Subsidiary', l10n('workbench.ui.subsidiary-n', 'Subsidiary {n}', { n: i + 1 }), x, sources[`subsidiaries/${i}`], restOf(x, COMPANY_TAGS.Subsidiary.props))),
        ...(c.papers ?? []).map((x, i) => paperPart(x, i, sources)),
        ...financeParts(c.finance, sources),
        ...formationChildren(c, sources),
        ...(c.team ? [teamTree(c.team, sources)] : []),
        ...roundsTree(c, sources),
        ...(c.brands ?? []).map((x, i) => part('Brand', l10n('workbench.ui.brand-n', 'Brand {n}', { n: i + 1 }), x, sources[`brands/${i}`], restOf(x, COMPANY_TAGS.Brand.props))),
        ...governance.parts,
        ...dealsTree(c, sources)
    ];
    const rest = [restOf(c, COMPANY_KEYS), restOf(c.standard, STANDARD_KEYS), financeRest(c.finance), ...governance.rest].filter(Boolean).join('|');
    return { tag: 'Company', label: l10n('workbench.ui.the-company', 'The company'), attrs: attrsOf(COMPANY_TAGS.Company, c), children, source: sources[''], ...(rest ? { rest } : {}) };
}

/** What a company means, as one comparable text: a written file declares the edited company when these are equal. */
export const companyMeaning = c => treeMeaning(c ? companyTree(c) : null);

/**
 * The file's text with `next` written into it, or why it cannot be: { kind: 'ok', text } | { kind: 'refused', reason }.
 * `declared` is what the file's text declared ({ company, sources } from its run), or null when the file is empty.
 */
export function writeBackCompany(text, declared, next, { name = 'Company', language = 'tsx' } = {}) {
    const s = next.standard;
    if (s?.enabled === true && !PARTS.some(([f]) => s[f]) && !(s.registrations ?? []).length)
        return { kind: 'refused', reason: l10n('workbench.ui.a-standard-that-names-none-of-its-files', 'A standard that names none of its files cannot be written in code: name the books, the cap table or another part') };
    const before = declared?.company ? companyTree(declared.company, declared.sources ?? {}) : null;
    // i18n-ignore: the text of a code file, not of the shell
    const comment = [
        `${name}: a company in code. The company app writes each edit to this file; edit it here as well.`,
        'The books, the cap table and the people stay their own files (an hledger journal, Open Cap Table Format, vCards):',
        'the elements below name them.'
    ];
    return writeBackTree(text, before, companyTree(next), { language, map: declared?.map, signatures: SIGNATURES.business, module: 'business', comment });
}
