/**
 * The company app's governance panes (docs/formats.md § companies, "governance, compliance, IP and insurance"), one
 * part each (a pane's `view.part`; the `company-governance` dashboard opens them, global/dashboards):
 *
 *   governance   the seats of each body with their terms ("add a seat…"), and each consent, resolution and minutes with
 *                its tally ("record a vote…")
 *   compliance   the register: every obligation the catalog, the company's business codes, its own obligations, its IP and
 *                its policies make due, with its evidence and status ("record evidence…" on a row)
 *   ip           IP assets with their filings, owners and next deadline ("add an IP asset…"), inventions assignments,
 *                and insurance policies ("add a policy…")
 *
 * `loadGovernance` reads what these parts show from the company's files; `GovernanceEditor` is their part of the
 * company's form (each edit is written into the code, ./company-governance-code.js). Everything shown is computed on
 * view (packages/domain/world/company-governance.js); nothing derived is written, and nothing is filed, paid, signed
 * or sent. A status is "met" only with its evidence file there. Not legal advice.
 *
 * The small parts (Section, Block, OpButton …) are company.jsx's, handed in as `ui`.
 */
import { createElement as h } from 'react';
import { MarkLoading } from '../mark-loading.jsx';
import {
    seatStates, tallyResolution, resolutionPapers, complianceRegister, policyStates, ipKey, holderName,
    SEAT_BODIES, POLICY_KINDS, IP_KINDS, IP_STAGES
} from '../../../../domain/world/company-governance.js';
import { addSeatOperation, recordVoteOperation, recordEvidenceOperation, addIpOperation, addPolicyOperation } from '../../../../domain/world/company-governance-operations.js';
import { l10n } from '../../i18n.js';
import { businessCodes } from '../../../../domain/world/classification.js';
import { Icons } from '../../../ui/src/components/icons.tsx';


/** What the governance parts show, read from the company's files: `{ seats, resolutions, register, policies, problems }`. */
export async function loadGovernance({ files, company, fileName, view, all, catalogFor }) {
    const on = view.on, there = new Set(all), exists = p => there.has(p), problems = [];
    const resolutions = resolutionPapers(company).map(({ paper, index }) => ({ paper, index, tally: tallyResolution(paper, company, { companyPath: fileName, exists }) }));
    // The register reads the catalog files of each IP asset's office too.
    const ipCodes = (company.ip?.assets ?? []).map(a => a.jurisdiction).filter(Boolean);
    const catalog = { ...view.catalog, ...(ipCodes.length ? await catalogFor(files, ipCodes) : {}) };
    return {
        seats: seatStates(company, { on }), resolutions, problems,
        register: complianceRegister(company, catalog, { on, to: view.to, companyPath: fileName, exists, people: view.people ?? null }),
        policies: policyStates(company, { on, companyPath: fileName, exists })
    };
}

/** What the governance parts add to the overview's "needs attention". */
export function governanceAttentionItems(g) {
    if (!g) return [];
    const out = [];
    const overdue = g.register.entries.filter(e => e.status === 'overdue');
    if (overdue.length) out.push({ tone: 'bad', text: l10n('workbench.ui.count-obligations-are-overdue-no-evidence', '{count, plural, one {# obligation is overdue} other {# obligations are overdue}}: no evidence is recorded (compliance)', { count: overdue.length }) });
    for (const s of g.seats.filter(s => s.state === 'ending')) out.push({ tone: 'warn', text: l10n('workbench.ui.title-holder-term-ends-on-date', '{title} {holder}: the term ends on {date}', { title: s.title, holder: holderName(s.holder), date: s.end }) });
    for (const p of g.policies.filter(p => p.state === 'expiring' || (p.state === 'expired' && !p.renewed)))
        out.push({ tone: p.state === 'expired' ? 'bad' : 'warn', text: l10n('workbench.ui.the-kind-policy-carrier-ends-date', 'The {kind} policy ({carrier}) ends on {date}, and no next policy is recorded', { kind: p.kind, carrier: p.carrier, date: p.end }) });
    for (const r of g.resolutions.filter(r => r.tally.state === 'unknown'))
        out.push({ tone: 'warn', text: l10n('workbench.ui.resolution-title-is-not-settled', '{title}: the files do not settle the resolution', { title: r.paper.title ?? r.paper.file.split('/').pop() }), open: r.paper.file });
    return out;
}

const STATE_TONE = { met: 'text-good', adopted: 'text-good', current: 'text-text-soft', 'in-force': 'text-text-soft', overdue: 'text-bad', failed: 'text-bad', expired: 'text-bad', unknown: 'text-warn', ending: 'text-warn', expiring: 'text-warn', open: 'text-text-soft', draft: 'text-muted', ended: 'text-muted', future: 'text-muted' };
const stateWord = s => ({
    met: l10n('workbench.ui.status-met', 'Met'), open: l10n('workbench.ui.status-open', 'Open'), overdue: l10n('workbench.ui.status-overdue', 'Overdue'), unknown: l10n('workbench.ui.status-unknown', 'Unknown'),
    adopted: l10n('workbench.ui.status-adopted', 'Adopted'), failed: l10n('workbench.ui.status-failed', 'Failed'), draft: l10n('workbench.ui.status-draft', 'Draft'),
    current: l10n('workbench.ui.status-current', 'Current'), ending: l10n('workbench.ui.status-ending', 'Ending'), ended: l10n('workbench.ui.status-ended', 'Ended'), future: l10n('workbench.ui.status-future', 'Future'),
    'in-force': l10n('workbench.ui.status-in-force', 'In force'), expiring: l10n('workbench.ui.status-expiring', 'Expiring'), expired: l10n('workbench.ui.status-expired', 'Expired')
}[s] ?? s);
const State = ({ state }) => h('span', { className: `shrink-0 text-xs ${STATE_TONE[state] ?? 'text-text-soft'}`, 'data-state': state }, stateWord(state));
const row = 'border-line-soft flex flex-col gap-0.5 border-t py-1'; // i18n-ignore: Tailwind classes

// ── governance: seats and resolutions ───────────────────────────────────────────────────────────────────────────────
export function Governance({ view, files, company, ops, ui }) {
    const g = view.governance, { Section, Block, Muted, OpButton, Problems } = ui;
    if (!g) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') });
    const bodies = [...new Set(g.seats.map(s => s.body))];
    return h(Section, { title: l10n('workbench.ui.governance', 'Governance'), action: h(OpButton, { op: addSeatOperation, ops }) },
        bodies.length ? bodies.map(body => h(Block, { key: body, title: body },
            h('ul', { className: 'text-sm' }, g.seats.filter(s => s.body === body).map(s => h('li', { key: s.index, className: row, 'data-seat-title': s.title },
                h('div', { className: 'flex justify-between gap-2' },
                    h('span', { className: 'font-medium' }, s.title),
                    h(State, { state: s.state })),
                h('div', { className: 'flex flex-wrap gap-2 text-xs' },
                    /\.vcf$/i.test(s.holder) ? h('button', { type: 'button', className: 'hover:underline', onClick: () => files.open(s.holder) }, holderName(s.holder)) : h('span', null, holderName(s.holder)),
                    h('span', { className: 'text-muted tabular-nums' }, `${s.start ?? '…'} – ${s.end ?? l10n('workbench.ui.until-replaced', 'Until replaced')}`),
                    s.appointedBy ? h('button', { type: 'button', className: 'text-muted hover:underline', onClick: () => files.open(s.appointedBy) }, l10n('workbench.ui.appointed-by-name', 'Appointed by {name}', { name: s.appointedBy.split('/').pop() })) : null))))))
            : h(Muted, null, l10n('workbench.ui.the-company-names-no-seats-add', 'The company names no seats: add a <Seat> for each director and officer (edit).')),
        h(Block, { title: l10n('workbench.ui.resolutions', 'Resolutions') },
            g.resolutions.length ? h('ul', { className: 'text-sm' }, g.resolutions.map(r => h('li', { key: r.index, className: row, 'data-resolution': r.paper.file },
                h('div', { className: 'flex justify-between gap-2' },
                    h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => files.open(r.paper.file) }, r.paper.title || r.paper.file.split('/').pop()),
                    h(State, { state: r.tally.state })),
                h('div', { className: 'text-muted flex flex-wrap gap-2 text-xs' },
                    h('span', null, [r.tally.body, r.paper.kind, r.tally.date].filter(Boolean).join(' · ')),
                    h('span', { className: 'tabular-nums' }, l10n('workbench.ui.tally-for-against-abstain-absent', '{for} for, {against} against, {abstain} abstain, {absent} absent', { for: r.tally.for, against: r.tally.against, abstain: r.tally.abstain, absent: r.tally.absent })),
                    r.tally.unsigned.length ? h('span', { className: 'text-warn' }, l10n('workbench.ui.count-unsigned', '{count} unsigned', { count: r.tally.unsigned.length })) : null),
                h(Problems, { list: r.tally.why }),
                h('div', null, h(OpButton, { op: recordVoteOperation, ops, initial: { paper: r.paper.file } })))))
                : h(Muted, null, l10n('workbench.ui.no-consents-or-resolutions-yet', 'No consents, resolutions or minutes yet: each is a document (<Paper kind="board-consent">) with its votes.'))),
        h(Muted, null, l10n('workbench.ui.the-tally-is-the-files-count', 'The tally is the files\' count: a vote is signed only with its signature file there. Not legal advice; nothing is signed or sent here.')));
}

// ── compliance: the register ────────────────────────────────────────────────────────────────────────────────────────
export function Compliance({ view, files, company, ops, ui }) {
    const g = view.governance, { Section, Block, Muted, OpButton, Problems } = ui;
    if (!g) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') });
    const { entries, counts, problems } = g.register;
    return h(Section, { title: l10n('workbench.ui.compliance', 'Compliance') },
        h('p', { className: 'text-text-soft flex flex-wrap gap-3 text-xs', 'data-register-counts': JSON.stringify(counts) },
            [l10n('workbench.ui.status-overdue', 'Overdue'), l10n('workbench.ui.open', 'Open'), l10n('workbench.ui.unknown', 'Unknown'), l10n('workbench.ui.status-met', 'Met')].map(s => h('span', { key: s, className: STATE_TONE[s] }, `${counts[s]} ${stateWord(s)}`))),
        businessCodes(company.codes).length ? null : h(Muted, null, l10n('workbench.ui.no-business-codes-are-recorded', 'No business codes are recorded (<Company codes>, naics:541370): obligations of an industry are unknown.')),
        h(Block, { title: l10n('workbench.ui.the-register', 'The register') },
            entries.length ? h('ul', { className: 'text-sm' }, entries.map((e, i) => h('li', { key: `${e.key}:${e.date ?? i}`, className: row, 'data-register-key': e.key, 'data-status': e.status },
                h('div', { className: 'flex items-center gap-2' },
                    h('span', { className: 'text-muted shrink-0 text-xs tabular-nums' }, e.date ?? '—'),
                    e.url ? h('a', { href: e.url, target: '_blank', rel: 'noreferrer', className: 'text-accent min-w-0 truncate text-xs hover:underline', title: e.authority ?? '' }, e.name) : h('span', { className: 'min-w-0 truncate text-xs' }, e.name),
                    h('span', { className: 'ml-auto' }), h(State, { state: e.status })),
                e.why ? h('div', { className: 'text-muted text-xs' }, e.why) : null,
                e.graceUntil && e.status === 'overdue' ? h('div', { className: 'text-warn text-xs' }, l10n('workbench.ui.grace-until-date', 'In its grace period until {date}', { date: e.graceUntil })) : null,
                e.evidence?.file ? h('button', { type: 'button', className: 'text-muted text-left text-xs hover:underline', onClick: () => files.open(e.evidence.file) }, l10n('workbench.ui.evidence-ref', 'Evidence: {ref}', { ref: e.evidence.file })) : null,
                e.date && e.status !== 'met' && !['insurance', 'assignment'].includes(e.source) ? h('div', null, h(OpButton, { op: recordEvidenceOperation, ops, initial: { obligation: e.key, due: e.date } })) : null)))
                : h(Muted, null, l10n('workbench.ui.nothing-falls-due-in-the-register', 'Nothing in the register falls due from a year ago to a year ahead.'))),
        h(Problems, { list: [...problems, ...g.problems] }),
        h(Muted, null, l10n('workbench.ui.met-only-with-its-evidence-file', 'An obligation is met only with its evidence file there. From the files and the jurisdiction catalog; not legal advice. Nothing is filed or paid here.')));
}

// ── IP and insurance ────────────────────────────────────────────────────────────────────────────────────────────────
export function IpInsurance({ view, files, company, ops, ui }) {
    const g = view.governance, { Section, Block, Muted, OpButton } = ui;
    if (!g) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') });
    const ip = company.ip ?? { assets: [], assignments: [] }, next = new Map();
    for (const e of g.register.entries) if (e.source === 'ip' && e.status !== 'met' && e.date && !next.has(e.key.split(':').slice(0, 3).join(':'))) next.set(e.key.split(':').slice(0, 3).join(':'), e);
    const open = ref => ref ? () => files.open(ref) : undefined;
    return h(Section, { title: l10n('workbench.ui.ip-and-insurance', 'IP and insurance'), action: [h(OpButton, { key: 'ip', op: addIpOperation, ops }), h(OpButton, { key: 'policy', op: addPolicyOperation, ops })] },
        h(Block, { title: l10n('workbench.ui.ip-assets', 'IP assets') },
            ip.assets.length ? h('ul', { className: 'text-sm' }, ip.assets.map((a, i) => {
                const due = next.get(ipKey(a));
                return h('li', { key: i, className: row, 'data-ip': a.title },
                    h('div', { className: 'flex justify-between gap-2' },
                        h('button', { type: 'button', className: 'min-w-0 truncate text-left font-medium hover:underline', disabled: !a.file, onClick: open(a.file) }, a.title),
                        h('span', { className: 'text-text-soft text-xs' }, [a.kind, a.stage].filter(Boolean).join(' · '))),
                    h('div', { className: 'text-muted flex flex-wrap gap-2 text-xs' },
                        a.jurisdiction ? h('span', null, a.jurisdiction) : null,
                        a.number ? h('span', null, a.number) : null,
                        a.filed ? h('span', null, l10n('workbench.ui.filed-date', 'Filed {date}', { date: a.filed })) : null,
                        a.registered ? h('span', null, l10n('workbench.ui.granted-or-registered-date', 'Granted or registered {date}', { date: a.registered })) : null,
                        h('span', null, a.owner ? l10n('workbench.ui.owned-by-owner', 'Owned by {owner}', { owner: a.owner }) : l10n('workbench.ui.owner-not-recorded', 'Owner not recorded'))),
                    due ? h('div', { className: 'flex gap-2 text-xs' }, h('span', { className: 'tabular-nums' }, due.date), h('span', { className: 'min-w-0 truncate' }, due.name), h('span', { className: 'ml-auto' }), h(State, { state: due.status })) : null);
            })) : h(Muted, null, l10n('workbench.ui.no-ip-assets-recorded', 'No IP assets recorded (<IpAsset>).'))),
        h(Block, { title: l10n('workbench.ui.inventions-assignments', 'Inventions assignments') },
            company.ip?.assignments ? h('ul', { className: 'text-xs' }, g.register.entries.filter(e => e.source === 'assignment').map(e => h('li', { key: e.key, className: 'flex gap-2 py-0.5' }, h('span', { className: 'min-w-0 truncate' }, e.name), h('span', { className: 'ml-auto' }), h(State, { state: e.status }))))
                : h(Muted, null, l10n('workbench.ui.no-assignments-are-recorded', 'No assignments are recorded (<Assignment>): whether each person assigned their inventions is unknown.'))),
        h(Block, { title: l10n('workbench.ui.insurance-policies', 'Insurance policies') },
            g.policies.length ? h('ul', { className: 'text-sm' }, g.policies.map(p => h('li', { key: p.index, className: row, 'data-policy': p.kind },
                h('div', { className: 'flex justify-between gap-2' },
                    h('button', { type: 'button', className: 'min-w-0 truncate text-left font-medium hover:underline', disabled: !p.file, onClick: open(p.file) }, `${p.kind} · ${p.carrier}`),
                    h(State, { state: p.state })),
                h('div', { className: 'text-muted flex flex-wrap gap-2 text-xs' },
                    p.number ? h('span', null, p.number) : null,
                    h('span', { className: 'tabular-nums' }, `${p.start} – ${p.end}`),
                    p.limit !== undefined ? h('span', null, l10n('workbench.ui.limit-amount', 'Limit {amount}', { amount: `${p.limit} ${p.currency ?? ''}`.trim() })) : null,
                    p.documented ? null : h('span', { className: 'text-warn' }, l10n('workbench.ui.no-policy-document-there', 'No policy document there')))))) : h(Muted, null, l10n('workbench.ui.no-policies-recorded', 'No policies recorded (<Policy>).'))),
        h(Muted, null, l10n('workbench.ui.ip-deadlines-come-from-the-catalog', 'IP deadlines come from the catalog of each asset\'s office; a coverage need is a question for a broker. Not legal advice.')));
}

// ── the company's form: seats, the register's settings, IP and policies ────────────────────────────────────────────
const LISTS = {
    seats: { at: ['governance', 'seats'], fields: ['body', 'title', 'holder', 'start', 'end', 'appointedBy'], blank: () => ({ body: SEAT_BODIES[0], title: '', holder: '' }) },
    obligations: { at: ['compliance', 'obligations'], fields: ['id', 'name', 'due', 'every', 'authority', 'url'], blank: () => ({ id: '', name: '', due: '' }) },
    evidence: { at: ['compliance', 'evidence'], fields: ['obligation', 'due', 'done', 'file', 'note'], blank: () => ({ obligation: '', due: '' }) },
    assets: { at: ['ip', 'assets'], fields: ['kind', 'stage', 'title', 'jurisdiction', 'number', 'filed', 'registered', 'owner', 'file'], blank: () => ({ kind: 'trademark', stage: 'pending', title: '' }) },
    assignments: { at: ['ip', 'assignments'], fields: ['person', 'signed', 'file'], blank: () => ({ person: '' }) },
    policies: { at: ['insurance', 'policies'], fields: ['kind', 'carrier', 'number', 'start', 'end', 'limit', 'currency', 'file'], blank: () => ({ kind: 'general-liability', carrier: '', start: '', end: '' }) }
};
const CHOICES = { body: SEAT_BODIES, kind: null, stage: IP_STAGES, every: ['', 'month', 'quarter', 'year'] };
const DATES = new Set(['start', 'end', 'due', 'done', 'filed', 'registered', 'signed']);
const EMPTY = { governance: () => ({ seats: [] }), compliance: () => ({ obligations: [], evidence: [] }), ip: () => ({ assets: [], assignments: [] }), insurance: () => ({ policies: [] }) };
const fieldLabel = f => ({
    body: l10n('workbench.ui.body', 'Body'), title: l10n('workbench.ui.title', 'Title'), holder: l10n('workbench.ui.holder', 'Holder'), start: l10n('workbench.ui.start', 'Start'), end: l10n('workbench.ui.end', 'End'),
    appointedBy: l10n('workbench.ui.appointed-by', 'Appointed by'), id: l10n('workbench.ui.id', 'ID'), name: l10n('workbench.ui.name', 'Name'), due: l10n('workbench.ui.due', 'Due'), every: l10n('workbench.ui.every', 'Every'),
    authority: l10n('workbench.ui.authority', 'Authority'), url: l10n('workbench.ui.web-address', 'Web address'), kind: l10n('workbench.ui.kind', 'Kind'), stage: l10n('workbench.ui.stage', 'Stage'),
    jurisdiction: l10n('workbench.ui.jurisdiction', 'Jurisdiction'), number: l10n('workbench.ui.number', 'Number'), filed: l10n('workbench.ui.filed', 'Filed'), registered: l10n('workbench.ui.registered', 'Granted or registered'),
    owner: l10n('workbench.ui.owner', 'Owner'), file: l10n('workbench.ui.document', 'Document'), person: l10n('workbench.ui.person', 'Person'), signed: l10n('workbench.ui.signed', 'Signed'),
    obligation: l10n('workbench.ui.obligation', 'Obligation'), done: l10n('workbench.ui.done-on', 'Done on'), note: l10n('workbench.ui.a-note', 'Note'),
    carrier: l10n('workbench.ui.carrier', 'Carrier'), limit: l10n('workbench.ui.limit', 'Limit'), currency: l10n('workbench.ui.currency', 'Currency')
}[f] ?? f);
/** The form's list of `key`: its rows, each field an input, a trash icon to remove one and a plus to add one. */
function ListEditor({ draft, setDraft, name, title, ui }) {
    const spec = LISTS[name], [top, field] = spec.at, list = draft[top]?.[field] ?? [];
    const set = rows => setDraft(d => ({ ...d, [top]: { ...(d[top] ?? EMPTY[top]()), [field]: rows } }));
    const kinds = name === 'policies' ? POLICY_KINDS : name === 'assets' ? IP_KINDS : null;
    const edit = (i, f) => ev => set(list.map((r, j) => j === i ? { ...r, [f]: ev.target.value } : r));
    return h('div', { className: 'flex flex-col gap-2', 'data-form-list': name },
        h('div', { className: 'flex items-center gap-2' },
            h('h3', { className: 'text-text-soft text-xs font-medium' }, title),
            h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded', 'aria-label': l10n('workbench.ui.add-one-to-title', 'Add one to {title}', { title }), title: l10n('workbench.ui.add-one-to-title', 'Add one to {title}', { title }), onClick: () => set([...list, spec.blank()]) }, h(Icons.Plus, { className: 'h-4 w-4' }))),
        list.map((r, i) => h('div', { key: i, className: 'flex flex-wrap items-end gap-2' },
            spec.fields.map(f => {
                const options = f === 'kind' ? kinds : CHOICES[f];
                return h(ui.Field, { key: f, label: fieldLabel(f) }, options
                    ? h('select', { className: ui.input, value: r[f] ?? '', onChange: edit(i, f) }, options.map(o => h('option', { key: o, value: o }, o)))
                    : h('input', { className: `${ui.input} ${DATES.has(f) ? '' : 'w-40'}`, type: DATES.has(f) ? 'date' : 'text', value: r[f] ?? '', onChange: edit(i, f) }));
            }),
            h('button', { type: 'button', className: 'text-text-soft hover:text-bad grid h-8 w-8 place-items-center rounded', 'aria-label': l10n('workbench.ui.remove', 'Remove'), title: l10n('workbench.ui.remove', 'Remove'), onClick: () => set(list.filter((_, j) => j !== i)) }, h(Icons.Trash, { className: 'h-4 w-4' })))));
}
/** The governance part of the company's form. */
export function GovernanceEditor({ draft, setDraft, ui }) {
    return h('div', { className: 'flex flex-col gap-3', 'data-governance-form': '' },
        h(ListEditor, { draft, setDraft, ui, name: 'seats', title: l10n('workbench.ui.seats-of-the-board-and-officers', 'Seats (the board, the officers, committees)') }),
        h(ListEditor, { draft, setDraft, ui, name: 'obligations', title: l10n('workbench.ui.the-company-s-own-obligations', 'The company\'s own obligations') }),
        h(ListEditor, { draft, setDraft, ui, name: 'evidence', title: l10n('workbench.ui.evidence-of-what-was-done', 'Evidence of what was done') }),
        h(ListEditor, { draft, setDraft, ui, name: 'assets', title: l10n('workbench.ui.ip-assets', 'IP assets') }),
        h(ListEditor, { draft, setDraft, ui, name: 'assignments', title: l10n('workbench.ui.inventions-assignments', 'Inventions assignments') }),
        h(ListEditor, { draft, setDraft, ui, name: 'policies', title: l10n('workbench.ui.insurance-policies', 'Insurance policies') }));
}

/** The governance parts of a draft as the file can say them: empty fields left out, empty parts removed. */
export function governanceDraftOut(draft) {
    const out = { ...draft }, clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined));
    const lists = { governance: ['seats'], compliance: ['obligations', 'evidence'], ip: ['assets', 'assignments'], insurance: ['policies'] };
    for (const [top, fields] of Object.entries(lists)) {
        if (!out[top]) continue;
        const next = { ...out[top] };
        for (const f of fields) next[f] = (next[f] ?? []).map(clean).map(r => f === 'policies' && r.limit !== undefined && /^\d+(\.\d+)?$/.test(String(r.limit)) ? { ...r, limit: Number(r.limit) } : r);
        const empty = fields.every(f => !next[f].length) && !next.horizon;
        if (empty) delete out[top];
        else out[top] = next;
    }
    return out;
}
