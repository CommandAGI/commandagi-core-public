/**
 * Asking for edit, in the shell (docs/shares.md § asking for edit). A person who may read a file and not change it asks
 * its owner from the file's read-only note; the owner is told by a notice here (and the platform's inbox, and mail where
 * their settings say so) and approves or declines in the sheet `/app/edit-requests`. The page that asked follows its
 * open requests: when one is approved, `onApproved` takes the share up in the page, so the file writes without a reload.
 *
 * Every request goes through the platform's door (`/platform/v1/drive/edit-requests`), with the page's credential: the
 * platform judges who may ask and who decides, here as for an agent's MCP call.
 */
import { h, button, markLoading } from './dom.js';
import { l10n } from './i18n.js';

/** How often the page asks after its open requests, and after requests to it, while it is shown. */
export const FOLLOW_MS = 15_000, INBOX_MS = 60_000;

/**
 * The requests this page made and the ones it decides, kept fresh. `fetch` is the platform door's (`/platform/v1/…`
 * with the page's headers); `onApproved(request)` runs once for each request of this page that is approved, and
 * `onAsked(request)` once for each new open request to this person; `onWaiting(requests)` once, with the open requests the
 * page found when it first asked (none: not called). `visible()` says whether the page is shown.
 */
export function editRequests({ fetch: call, onApproved = () => { }, onDecided = () => { }, onAsked = () => { }, onWaiting = () => { }, onChange = () => { }, visible = () => true, every = (fn, ms) => setInterval(fn, ms), stop = id => clearInterval(id) }) {
    const mine = new Map(), toMe = new Map();
    let following = 0, inbox = 0, primed = false;
    const json = async (method, path, body) => {
        const r = await call(`/platform/v1/drive/edit-requests${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Object.assign(Error(refusal(j, r.status)), { status: r.status, code: j.error });
        return j;
    };
    const keep = (map, request) => { map.set(request.id, request); };
    /** The page's open requests, asked again: a decided one is told once and leaves the follow. */
    async function check() {
        const { requests = [] } = await json('GET', '?as=requester');
        for (const r of requests) {
            const was = mine.get(r.id);
            keep(mine, r);
            if (was?.status === 'open' && r.status !== 'open') {
                if (r.status === 'approved')
                    onApproved(r);
                onDecided(r);
            }
        }
        onChange();
        follow();
        return requests;
    }
    /** The open requests to this person; a new one is told once (not those the page found when it opened). */
    async function checkInbox() {
        const { requests = [] } = await json('GET', '?status=open');
        const open = new Set(requests.map(r => r.id));
        for (const id of [...toMe.keys()])
            if (!open.has(id))
                toMe.delete(id);
        for (const r of requests) {
            const fresh = !toMe.has(r.id);
            keep(toMe, r);
            if (fresh && primed)
                onAsked(r);
        }
        if (!primed && requests.length)
            onWaiting(requests);
        primed = true;
        onChange();
        return requests;
    }
    /** Follow while a request of this page is open; stop when none is. */
    function follow() {
        const open = [...mine.values()].some(r => r.status === 'open');
        if (open && !following)
            following = every(() => { if (visible())
                void check().catch(() => { }); }, FOLLOW_MS);
        else if (!open && following) {
            stop(following);
            following = 0;
        }
    }
    return {
        check, checkInbox,
        /** Start asking after requests to this person (each INBOX_MS while shown), and after the page's own. */
        start() {
            void check().catch(() => { });
            void checkInbox().catch(() => { });
            if (!inbox)
                inbox = every(() => { if (visible())
                    void checkInbox().catch(() => { }); }, INBOX_MS);
        },
        /** The page is shown again: both are asked at once. */
        shown() {
            void check().catch(() => { });
            void checkInbox().catch(() => { });
        },
        dispose() {
            if (following)
                stop(following);
            if (inbox)
                stop(inbox);
            following = inbox = 0;
        },
        /** The open request of this page for the file or folder at `address`, or one above it. */
        openFor(address) {
            return [...mine.values()].find(r => r.status === 'open' && (address === r.address || String(address).startsWith(`${r.address}/`))) ?? null;
        },
        /** The requests to this person, open first, newest first. */
        toMe: () => [...toMe.values()].sort((a, b) => (a.status === 'open') === (b.status === 'open') ? b.updatedAt - a.updatedAt : a.status === 'open' ? -1 : 1),
        mine: () => [...mine.values()].sort((a, b) => b.updatedAt - a.updatedAt),
        async ask(address, message) {
            const { request } = await json('POST', '', { address, ...(message ? { message } : {}) });
            keep(mine, request);
            onChange();
            follow();
            return request;
        },
        async get(id) {
            const { request } = await json('GET', `/${encodeURIComponent(id)}`);
            keep(mine.has(id) ? mine : toMe, request);
            return request;
        },
        async decide(id, verb) {
            const { request } = await json('POST', `/${encodeURIComponent(id)}/${verb}`);
            keep(toMe, request);
            onChange();
            return request;
        },
        async withdraw(id) {
            const { request } = await json('DELETE', `/${encodeURIComponent(id)}`);
            keep(mine, request);
            onChange();
            follow();
            return request;
        },
    };
}

/** A refusal in the person's words. */
function refusal(j, status) {
    if (j.error === 'already_edit')
        return l10n('workbench.ui.edit-request-already-edit', 'You may already change this');
    if (j.error === 'not_open')
        return l10n('workbench.ui.edit-request-not-open', 'This request was already answered');
    if (j.error === 'blocked')
        return l10n('workbench.ui.edit-request-blocked', 'The owner cannot be asked');
    if (j.error === 'message_too_long')
        return l10n('workbench.ui.edit-request-message-too-long', 'The message is at most {max} characters', { max: j.max ?? 1000 });
    if (status === 404)
        return l10n('workbench.ui.edit-request-not-found', 'There is no such request, or it is not yours to see');
    if (status === 403)
        return l10n('workbench.ui.edit-request-forbidden', 'You may not do that here');
    return l10n('workbench.ui.edit-request-failed', 'The request did not go through ({status})', { status });
}

/** One request's words: who asks for what, and when. */
const statusWords = r => r.status === 'approved'
    ? l10n('workbench.ui.edit-request-approved', 'Approved')
    : r.status === 'declined'
        ? l10n('workbench.ui.edit-request-declined', 'Declined')
        : r.status === 'withdrawn'
            ? l10n('workbench.ui.edit-request-withdrawn', 'Taken back')
            : l10n('workbench.ui.edit-request-waiting', 'Waiting for an answer');

/**
 * The sheet of requests for edit: those to this person (approve, decline, open the file) and those it made (open, take
 * back). `id`: the request a link names, shown first and marked. `open(request)` opens its file or folder.
 */
export function renderEditRequestsSheet(body, sheet, { store, id = null, open, toast }) {
    let busy = null;
    const draw = () => {
        const toMe = store.toMe(), mine = store.mine();
        const row = (r, mineRow) => {
            const act = (verb, label, cls = '') => button(label, async () => {
                busy = r.id;
                draw();
                try {
                    if (verb === 'withdraw')
                        await store.withdraw(r.id);
                    else
                        await store.decide(r.id, verb);
                    toast(verb === 'approve'
                        ? l10n('workbench.ui.edit-request-you-approved', '{who} may now change {name}', { who: r.requester.name, name: r.name })
                        : verb === 'decline'
                            ? l10n('workbench.ui.edit-request-you-declined', '{name} stays read-only for {who}', { who: r.requester.name, name: r.name })
                            : l10n('workbench.ui.edit-request-you-withdrew', 'Your request for {name} is taken back', { name: r.name }));
                }
                catch (e) {
                    toast(e.message, true);
                }
                busy = null;
                draw();
            }, { class: cls, 'data-edit-request-action': verb, disabled: busy === r.id });
            const words = mineRow
                ? l10n('workbench.ui.edit-request-you-asked', 'You asked {owner} for edit on {name}', { owner: r.owner.name, name: r.name })
                : l10n('workbench.ui.edit-request-asks', '{who} asks to edit {name}', { who: r.requester.name, name: r.name });
            return h('li', { class: 'edit-request' + (r.id === id ? ' named' : ''), 'data-edit-request': r.id, 'data-status': r.status },
                h('div', { class: 'edit-request-words' },
                    h('div', { class: 'edit-request-title' }, words),
                    h('div', { class: 'edit-request-where', title: r.address }, r.address),
                    r.message ? h('blockquote', { class: 'edit-request-message' }, r.message) : null,
                    h('div', { class: 'edit-request-status' }, statusWords(r))),
                h('div', { class: 'edit-request-actions' },
                    button(l10n('workbench.ui.edit-request-open', 'Open'), () => { sheet.close(); open(r); }, { 'data-edit-request-action': 'open' }),
                    ...(r.status !== 'open' ? [] : mineRow
                        ? [act('withdraw', l10n('workbench.ui.edit-request-take-back', 'Take back'))]
                        : [act('decline', l10n('workbench.ui.edit-request-decline', 'Decline')), act('approve', l10n('workbench.ui.edit-request-approve', 'Approve'), 'primary')])));
        };
        const named = id ? [...toMe, ...mine].find(r => r.id === id) : null;
        const list = (items, mineRows) => h('ul', { class: 'edit-request-list' }, items.map(r => row(r, mineRows)));
        body.replaceChildren(
            ...(toMe.length || !mine.length ? [h('div', { class: 'sheet-label' }, l10n('workbench.ui.edit-requests-to-you', 'Asked of you')), toMe.length ? list(toMe, false) : h('p', { class: 'sheet-intro' }, l10n('workbench.ui.edit-requests-none', 'Nobody is waiting for an answer from you.'))] : []),
            ...(mine.length ? [h('div', { class: 'sheet-label' }, l10n('workbench.ui.edit-requests-yours', 'Asked by you')), list(mine, true)] : []),
            ...(id && !named ? [h('p', { class: 'sheet-intro' }, l10n('workbench.ui.edit-request-not-found', 'There is no such request, or it is not yours to see'))] : []));
        body.querySelector('.edit-request.named')?.scrollIntoView?.({ block: 'nearest' });
    };
    const hasCached = store.toMe().length > 0 || store.mine().length > 0;
    if (hasCached)
        draw();
    else
        body.replaceChildren(markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
    // A request a link names may be older than what the lists hold, or decided: it is asked by its id.
    const fetches = [store.checkInbox().catch(() => { }), store.check().catch(() => { })];
    if (id)
        fetches.push(store.get(id).catch(() => { }));
    void Promise.all(fetches).then(draw);
}

/** The notice of the requests waiting when the page opened: one is named, several are counted. */
export function editRequestsWaitingNotice(requests, { review }) {
    if (requests.length === 1)
        return editRequestNotice(requests[0], { review });
    const n = h('div', { class: 'toast', role: 'status', 'data-late': 'edit-request', 'data-edit-request': '' },
        l10n('workbench.ui.edit-requests-waiting', '{count} requests for edit wait for your answer', { count: requests.length }), ' ',
        button(l10n('workbench.ui.edit-request-review', 'Review'), () => { n.remove(); review(null); }, { class: 'toast-action' }), ' ',
        button(l10n('workbench.ui.edit-request-later', 'Later'), () => n.remove(), { class: 'toast-action' }));
    document.body.append(n);
    return n;
}
/** The notice of a new request to this person: who asks for what, and a way to the sheet. Stays until answered. */
export function editRequestNotice(r, { review }) {
    document.querySelector(`.toast[data-edit-request="${CSS.escape(r.id)}"]`)?.remove();
    const n = h('div', { class: 'toast', role: 'status', 'data-late': 'edit-request', 'data-edit-request': r.id },
        l10n('workbench.ui.edit-request-asks', '{who} asks to edit {name}', { who: r.requester.name, name: r.name }), ' ',
        button(l10n('workbench.ui.edit-request-review', 'Review'), () => { n.remove(); review(r); }, { class: 'toast-action' }), ' ',
        button(l10n('workbench.ui.edit-request-later', 'Later'), () => n.remove(), { class: 'toast-action' }));
    document.body.append(n);
    return n;
}
