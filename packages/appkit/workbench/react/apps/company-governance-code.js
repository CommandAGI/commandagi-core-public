/**
 * The governance part of a company's code vocabulary (docs/company-substrate.md § governance, compliance, IP and
 * insurance): `<Seat>`, `<Compliance>`, `<Obligation>`, `<Evidence>`, `<IpAsset>`, `<Assignment>` and `<Policy>`
 * children of a `<Company>`, and `<Vote>` children of a `<Paper>` (the SDK's `company-governance.ts`).
 * `./company-code.js` adds these parts to the company's tree, so an edit in the governance panes is written into the
 * code as the smallest text edit, like any other part. PURE.
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

/** Each tag's attributes in the order they are written, and those written even when they say nothing. */
export const GOVERNANCE_TAGS = Object.freeze({
    Seat: { props: ['body', 'title', 'holder', 'start', 'end', 'appointedBy'], always: ['body', 'title', 'holder'] },
    Compliance: { props: ['horizon'], always: [] },
    Obligation: { props: ['id', 'name', 'authority', 'url', 'due', 'every', 'note'], always: ['id', 'name', 'due'] },
    Evidence: { props: ['obligation', 'due', 'done', 'file', 'note'], always: ['obligation', 'due'] },
    IpAsset: { props: ['kind', 'stage', 'title', 'jurisdiction', 'number', 'filed', 'registered', 'expires', 'owner', 'classes', 'file'], always: ['kind', 'title'] },
    Assignment: { props: ['person', 'signed', 'file'], always: ['person'] },
    Policy: { props: ['kind', 'carrier', 'number', 'start', 'end', 'limit', 'currency', 'broker', 'file'], always: ['kind', 'carrier', 'start', 'end'] },
    Vote: { props: ['holder', 'choice', 'signed', 'evidence'], always: ['holder', 'choice'] }
});
/** The company document's keys these parts fill, and what a paper gains for a vote on it. */
export const GOVERNANCE_KEYS = Object.freeze(['governance', 'compliance', 'ip', 'insurance']);
export const PAPER_VOTE_PROPS = Object.freeze(['body', 'threshold', 'quorum']);

const part = (tag, label, o, source) => {
    const rest = restOf(o, GOVERNANCE_TAGS[tag].props);
    return { tag, label, attrs: attrsOf(GOVERNANCE_TAGS[tag], o), children: [], source, ...(rest ? { rest } : {}) };
};
const many = (list, tag, field, label, sources) => (list ?? []).map((o, i) => part(tag, label(o, i), o, sources[`${field}/${i}`]));

/** The company's governance parts as elements, in the order the file writes them; `sources` from the run. */
export function governanceParts(c, sources = {}) {
    const g = c.governance, k = c.compliance, ip = c.ip, ins = c.insurance;
    // Each key's own fields beyond the ones these parts write are named, as the company's own keys are.
    const rest = [restOf(g, ['seats']), restOf(k, ['horizon', 'obligations', 'evidence']), restOf(ip, ['assets', 'assignments']), restOf(ins, ['policies'])].filter(Boolean);
    const parts = [
        ...many(g?.seats, 'Seat', 'seats', (s, i) => l10n('workbench.ui.seat-n-title', 'Seat {n} ({title})', { n: i + 1, title: s.title }), sources),
        ...(k?.horizon ? [part('Compliance', l10n('workbench.ui.the-compliance-register', 'The compliance register'), { horizon: k.horizon }, sources.compliance)] : []),
        ...many(k?.obligations, 'Obligation', 'obligations', o => l10n('workbench.ui.obligation-id', 'Obligation {id}', { id: o.id }), sources),
        ...many(k?.evidence, 'Evidence', 'evidence', (e, i) => l10n('workbench.ui.evidence-n', 'Evidence {n}', { n: i + 1 }), sources),
        ...many(ip?.assets, 'IpAsset', 'ipAssets', a => l10n('workbench.ui.ip-asset-title', 'IP asset {title}', { title: a.title }), sources),
        ...many(ip?.assignments, 'Assignment', 'assignments', (a, i) => l10n('workbench.ui.assignment-n', 'Assignment {n}', { n: i + 1 }), sources),
        ...many(ins?.policies, 'Policy', 'policies', p => l10n('workbench.ui.policy-kind', 'Policy ({kind})', { kind: p.kind }), sources)
    ];
    return { parts, rest };
}

/** The votes of paper `i` as its child elements. */
export const voteParts = (paper, i, sources) => (paper.votes ?? []).map((v, j) => part('Vote', l10n('workbench.ui.vote-n-on-document-m', 'Vote {n} on document {m}', { n: j + 1, m: i + 1 }), v, sources[`papers/${i}/votes/${j}`]));
