/**
 * A company's SEATS as a pane draws them (docs/organization.md § people who work in a physical world,
 * docs/seed-people.md): the rows of its `roles/assignments.csv` that the platform resolved to an account or an agent
 * (`GET /orgs/:id/seats`, `api-worker/src/data/org-seats.ts`).
 *
 * Three things a seat can be, and each is drawn as itself:
 *
 *   an agent   its name, the "AI agent" pill and its harness — never as a person;
 *   an account its name, with the pill when the account's kind is `ai-agent`;
 *   nobody     the ref as written and why it resolved to no one — never dropped, never guessed into a nearby agent.
 */
import { createElement as h } from 'react';
import { l10n } from '../i18n.js';

const HEADERS = () => [l10n('workbench.ui.role', 'Role'), l10n('workbench.ui.who', 'Who'), l10n('workbench.ui.what-the-seat-decides', 'What the seat decides'), l10n('workbench.ui.review-due', 'Review due')];
const pill = () => h('span', { className: 'rounded-pill bg-panel-2 text-text-soft shrink-0 px-2 py-0.5 text-xs font-medium' }, l10n('workbench.ui.ai-agent', 'AI agent'));
const agentMark = p => (p.kind === 'agent' || p.accountKind === 'ai-agent' ? pill() : null);

/** Who a seat names: its principal, or the ref and the reason it names nobody. */
function Who({ seat }) {
    const p = seat.principal;
    if (!p)
        return h('span', { className: 'text-bad' }, l10n('workbench.ui.seat-ref-names-nobody-problem', '{ref} names nobody: {problem}', { ref: seat.principalRef ?? '', problem: seat.problem ?? '' }));
    return h('span', { className: 'flex flex-col gap-0.5' },
        h('span', { className: 'flex items-baseline gap-2' }, h('span', { className: 'text-text-strong' }, p.name ?? p.id), agentMark(p)),
        p.kind === 'agent' ? h('span', { className: 'text-muted font-mono text-xs' }, `cloud://home/${p.account}/agents/${p.folder}${p.harness ? ` · ${p.harness}` : ''}`) : null);
}

function SeatRow({ seat }) {
    return h('tr', { className: 'border-line-soft border-t align-top', 'data-seat': seat.role, 'data-seat-problem': seat.problem ?? undefined },
        h('td', { className: 'py-1.5 pr-3 font-mono text-xs' }, seat.role),
        h('td', { className: 'py-1.5 pr-3 text-sm' }, h(Who, { seat })),
        h('td', { className: 'text-muted max-w-[28rem] py-1.5 pr-3 text-sm' }, seat.decisionScope ?? ''),
        h('td', { className: 'text-muted py-1.5 pr-3 text-sm whitespace-nowrap' }, seat.reviewDue ?? ''));
}

/** The seats of a company: a table, or the plain fact that it names none (`found: false` is no file). */
export function SeatList({ seats = [], found = true, path = '' }) {
    if (!found || !seats.length)
        return h('p', { className: 'text-muted flex items-baseline gap-2 text-sm', 'data-seats': 'none' },
            l10n('workbench.ui.this-company-names-no-seats', 'This company names no seats.'),
            path ? h('span', { className: 'font-mono text-xs' }, path) : null);
    return h('table', { className: 'w-full border-collapse text-left', 'data-seats': String(seats.length) },
        h('thead', null, h('tr', { className: 'text-muted border-line border-b text-xs' }, HEADERS().map(label => h('th', { key: label, className: 'py-1 pr-3 font-medium' }, label)))),
        h('tbody', null, seats.map((seat, i) => h(SeatRow, { key: `${seat.role}-${i}`, seat }))));
}
