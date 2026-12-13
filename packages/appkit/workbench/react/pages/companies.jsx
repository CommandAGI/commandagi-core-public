/**
 * Companies: the orgs this account belongs to, and one company's SEATS (docs/organization.md § people who work in a
 * physical world, docs/seed-people.md). A seat is a row of the company's `roles/assignments.csv`; the platform
 * resolves each row to the account or the agent it names, or says which seat names nobody
 * (`GET /orgs/:id/seats`, `api-worker/src/data/org-seats.ts`, `packages/domain/world/org-seats.js`). The page reads
 * that route through this host's platform link (`/platform/v1/*`); it keeps no second copy of the rule.
 *
 *   /app/companies        the invitations waiting for the person's address, answered here with their own sign-in (an
 *                         invitation's mail and notice land here; docs/api-worker.md § account authority), then the
 *                         orgs the person is a member of, and the role they hold in each;
 *   /app/companies/:id    one company: its name and its seats, drawn by ../company-seats.js.
 */
import { createElement as h, useEffect, useState } from 'react';
import { pageApp } from '../pages.jsx';
import { pageToken } from '../platform.js';
import { MarkLoading } from '../mark-loading.jsx';
import { l10n } from '../../i18n.js';
import { SeatList } from '../company-seats.js';

const Back = ({ workbench }) => h('button', { type: 'button', className: 'text-muted hover:underline self-start text-xs', onClick: () => workbench.navigate?.('/app/companies') }, `← ${l10n('core.apps.companies', 'Companies')}`);

/**
 * A call to the platform through this host's one door (packages/runtime/local-host/account.mjs). The host acts as the
 * account this window is signed in to; a page never holds the credential.
 */
async function platformCall(path, { method = 'GET', body } = {}) {
    const r = await fetch(`/platform/v1${path}`, {
        method,
        cache: 'no-store',
        headers: { 'x-commandagi-window': pageToken(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await r.text();
    let answer = text;
    try {
        answer = text ? JSON.parse(text) : null;
    }
    catch { /* a text answer stays text */ }
    return { status: r.status, body: answer };
}
const errorOf = r => (typeof r.body === 'string' && r.body) || r.body?.detail || r.body?.error || String(r.status);

/** The invitations waiting for this person. An agent key never answers here: the respond route asks for a person. */
function Invitations({ invites, onAnswered }) {
    const [busy, setBusy] = useState(null);
    const [problem, setProblem] = useState(null);
    const answer = async (id, action) => {
        setBusy(id);
        setProblem(null);
        const r = await platformCall(`/org-invites/${encodeURIComponent(id)}/respond`, { method: 'POST', body: { action } }).catch(e => ({ status: 0, body: e.message }));
        setBusy(null);
        if (r.status !== 200)
            setProblem(l10n('workbench.ui.the-invitation-could-not-be-answered-error', 'The invitation could not be answered: {error}', { error: errorOf(r) }));
        onAnswered();
    };
    const button = (i, action, label) => h('button', { type: 'button', disabled: busy === i.id, 'data-invite-answer': action, className: 'text-text-strong shrink-0 px-2 text-xs hover:underline', onClick: () => answer(i.id, action) }, label);
    return h('section', { className: 'flex flex-col gap-2', 'aria-label': l10n('workbench.ui.invitations', 'Invitations') },
        h('h2', { className: 'text-text-strong text-sm font-medium' }, l10n('workbench.ui.invitations', 'Invitations')),
        h('ul', { className: 'border-line divide-line divide-y border', 'data-invites': '' }, invites.map(i => h('li', { key: i.id, 'data-invite': i.id, className: 'flex items-baseline gap-3 px-3 py-2 text-sm' },
            h('span', { className: 'text-text-strong min-w-0 flex-1 truncate' }, i.orgName),
            h('span', { className: 'text-muted shrink-0 font-mono text-xs' }, i.role),
            button(i, 'accept', l10n('workbench.ui.accept', 'Accept')),
            button(i, 'ignore', l10n('workbench.ui.decline', 'Decline'))))),
        problem && h('p', { className: 'text-bad text-sm' }, problem));
}

function Companies({ workbench }) {
    const [orgs, setOrgs] = useState(null);
    const [invites, setInvites] = useState([]);
    const [problem, setProblem] = useState(null);
    const [reads, setReads] = useState(0);
    useEffect(() => {
        let alive = true;
        Promise.all([platformCall('/me/orgs'), platformCall('/me/org-invites')]).then(([r, i]) => {
            if (!alive)
                return;
            if (r.status !== 200)
                return setProblem(l10n('workbench.ui.the-companies-could-not-be-read-error', 'The companies could not be read: {error}', { error: errorOf(r) }));
            if (i.status !== 200)
                return setProblem(l10n('workbench.ui.the-invitations-could-not-be-read-error', 'The invitations could not be read: {error}', { error: errorOf(i) }));
            setOrgs(Array.isArray(r.body?.orgs) ? r.body.orgs : []);
            setInvites(Array.isArray(i.body?.invites) ? i.body.invites : []);
        }, e => alive && setProblem(e.message));
        return () => { alive = false; };
    }, [reads]);
    if (problem)
        return h('p', { className: 'text-bad p-4 text-sm' }, problem);
    if (!orgs)
        return h(MarkLoading, { ariaLabel: l10n('workbench.ui.loading', 'Loading…') });
    return h('div', { className: 'mx-auto flex max-w-3xl flex-col gap-3 px-4 py-6' },
        h('h1', { className: 'text-text-strong text-lg font-medium' }, l10n('core.apps.companies', 'Companies')),
        invites.length > 0 && h(Invitations, { invites, onAnswered: () => setReads(n => n + 1) }),
        !orgs.length ? h('p', { className: 'text-muted text-sm' }, l10n('workbench.ui.you-belong-to-no-company-yet', 'You belong to no company yet.')) : h('ul', { className: 'border-line divide-line divide-y border', 'data-companies': '' }, orgs.map(o => h('li', { key: o.id },
            h('button', { type: 'button', 'data-company': o.id, className: 'hover:bg-panel-2 flex w-full items-baseline gap-3 px-3 py-2 text-left text-sm', onClick: () => workbench.navigate?.(`/app/companies/${encodeURIComponent(o.id)}`) },
                h('span', { className: 'text-text-strong min-w-0 flex-1 truncate' }, o.name),
                h('span', { className: 'text-muted shrink-0 font-mono text-xs' }, o.role))))));
}

function Company({ id, workbench }) {
    const [profile, setProfile] = useState(null);
    const [seats, setSeats] = useState(null);
    const [problem, setProblem] = useState(null);
    useEffect(() => {
        let alive = true;
        const org = `/orgs/${encodeURIComponent(id)}`;
        Promise.all([platformCall(org), platformCall(`${org}/seats`)]).then(([p, s]) => {
            if (!alive)
                return;
            if (p.status !== 200)
                return setProblem(l10n('workbench.ui.the-company-could-not-be-read-error', 'The company could not be read: {error}', { error: errorOf(p) }));
            if (s.status !== 200)
                return setProblem(l10n('workbench.ui.the-seats-could-not-be-read-error', 'The seats could not be read: {error}', { error: errorOf(s) }));
            setProfile(p.body);
            setSeats(s.body);
        }, e => alive && setProblem(e.message));
        return () => { alive = false; };
    }, [id]);
    if (problem)
        return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6' }, h(Back, { workbench }), h('p', { className: 'text-bad text-sm' }, problem));
    return h('div', { className: 'mx-auto flex max-w-5xl flex-col gap-4 px-4 py-6' },
        h(Back, { workbench }),
        h('h1', { className: 'text-text-strong text-lg font-medium', 'data-company-name': id }, profile?.org?.name ?? id),
        h('section', { className: 'flex flex-col gap-2', 'aria-label': l10n('workbench.ui.seats', 'Seats') },
            h('h2', { className: 'text-text-strong text-sm font-medium' }, l10n('workbench.ui.seats', 'Seats')),
            seats ? h(SeatList, { seats: seats.seats ?? [], found: !!seats.found, path: seats.path ?? '' })
                : h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.loading', 'Loading…') })));
}

export default pageApp({
    home: '/app/companies',
    routes: [
        { pattern: '/app/companies', needsAccount: true, render: ({ workbench }) => h(Companies, { workbench }) },
        { pattern: '/app/companies/:id', needsAccount: true, render: ({ params, workbench }) => h(Company, { id: params.id, workbench }) }
    ]
});
