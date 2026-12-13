/**
 * A COMPANY'S TEAM IN CODE — the `<Team>` element of a `<Name>.company.tsx` and its children (docs/formats.md §
 * companies, "people operations"; the SDK's `people-ops.ts`). The company's vocabulary (`./company-code.js`) takes
 * these tags as its own, so an edit of the team in the company app is written back as the smallest text edit: a role's
 * field rewrites its attribute, a new band is a new `<Band>` after the last one, a removed benefit loses its lines.
 * Roles, bands, benefits and checklists are matched by their ids. PURE: documents in, trees out.
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

/** The vocabulary of a team: each tag's attributes in the order they are written, and those written even when empty. */
export const TEAM_TAGS = Object.freeze({
    Team: { props: ['hiring', 'offerLetter'], always: [] },
    Role: { props: ['id', 'title', 'department', 'reportsTo', 'band', 'headcount', 'kind'], always: ['id', 'title'] },
    Band: { props: ['id', 'title', 'level', 'currency', 'per', 'min', 'mid', 'max'], always: ['id', 'currency', 'per', 'min', 'max'] },
    Benefit: { props: ['id', 'kind', 'name', 'provider', 'policy', 'starts', 'renews', 'file', 'eligible', 'waitingDays', 'employerShare'], always: ['kind'] },
    Checklist: { props: ['id', 'title', 'when', 'kinds', 'steps'], always: ['id', 'when', 'steps'] },
});
const TEAM_KEYS = ['hiring', 'offerLetter', 'roles', 'bands', 'benefits', 'checklists'];

const node = (tag, label, o, source, id) => {
    const rest = restOf(o, TEAM_TAGS[tag].props);
    return { tag, label, ...(id ? { id } : {}), attrs: attrsOf(TEAM_TAGS[tag], o), children: [], source, ...(rest ? { rest } : {}) };
};

/** The team as one element of the company's tree, or null when the company declares none. */
export function teamTree(team, sources = {}) {
    if (!team) return null;
    const at = (list, i) => sources[`team/${list}/${i}`];
    const children = [
        ...(team.roles ?? []).map((r, i) => node('Role', l10n('workbench.ui.role-title', 'The role {title}', { title: r.title ?? r.id }), r, at('roles', i), r.id)),
        ...(team.bands ?? []).map((b, i) => node('Band', l10n('workbench.ui.band-id', 'The band {id}', { id: b.id }), b, at('bands', i), b.id)),
        ...(team.benefits ?? []).map((b, i) => node('Benefit', l10n('workbench.ui.benefit-name', 'The benefit {name}', { name: b.name ?? b.kind }), b, at('benefits', i), b.id)),
        ...(team.checklists ?? []).map((c, i) => node('Checklist', l10n('workbench.ui.checklist-id', 'The checklist {id}', { id: c.id }), c, at('checklists', i), c.id)),
    ];
    const rest = restOf(team, TEAM_KEYS);
    return { tag: 'Team', label: l10n('workbench.ui.the-team', 'The team'), attrs: attrsOf(TEAM_TAGS.Team, team), children, source: sources.team, ...(rest ? { rest } : {}) };
}
