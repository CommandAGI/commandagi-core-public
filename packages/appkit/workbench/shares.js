/**
 * Share links in the shell (docs/shares.md): the strip over a shared file (`/?share=<token>`), the page for a dead
 * link, the dialog that makes and hands over a link, and the "share links" app (copy, open, revoke). A link is an
 * access grant the platform holds, never a file; every call goes through the one platform door
 * (`/platform/v1/shares…`). The shared view's layout and what it hides: app.js (share mode) and domain/world/shares.js.
 */
import { h, button, checkbox, tool, markLoading } from './dom.js';
import { icon } from './icons.js';
import { ensureEditorStyles } from './editors/save.js';
import { l10n } from './i18n.js';
import { sharePath, shareUrl, embedFrameUrl, embedSnippet } from '../../domain/world/shares.js';
import { reportBlockControls } from './moderation.js';
import { keepFocus } from './dialogs.js';

const kindWord = kind => ({
    run: l10n('workbench.ui.share-kind-run', 'Run'),
    recording: l10n('workbench.ui.share-kind-recording', 'Recording'),
    world: l10n('workbench.ui.share-kind-world', 'World'),
    folder: l10n('workbench.ui.share-kind-folder', 'Folder'),
    'data-room': l10n('workbench.ui.share-kind-data-room', 'Data room'),
    file: l10n('workbench.ui.share-kind-file', 'File'),
})[kind] ?? kind;

/** The address a link opens at, on this page's own origin and the shell's own path. */
export const linkUrl = token => shareUrl(location.origin, token);

/**
 * The strip over a shared file: its name, owner, kind, read-only, report and block (signed in), and the next step. Signed in: "Open in my
 * workspace" (the file in a tab beside the person's own). Signed out: "Sign up" and "Log in" (they return here).
 * `worldToken`: the world's own link a run was handed over with (`?world=`); the strip offers it in another tab. The
 * parameter grants nothing — the world link opens by its own grant, read-only, as the run's link stays the run's.
 * `kind`: what the view shows, when the manifest's kind names only the grant (a run under a world's `runs/` folder is a
 * run, not a folder); null: the manifest's own kind.
 * `tools`: the region buttons the shared view keeps.
 * `onCopyToMyFiles`: saves what the link reaches into the person's own drive (copyShareToMyFiles). It is offered only
 * when there is an account to write to (`canCopy`: the platform is signed in as this person) — a visitor with no
 * account has nowhere for a copy to go.
 */
export function shareStrip({ manifest, token = null, worldToken = null, kind = null, signedIn, canCopy = false, signUp = '/signup', signIn = '/login', onOpenInWorkspace, onCopyToMyFiles = null, toast, tools = [] }) {
    const back = encodeURIComponent(location.pathname + location.search);
    const who = manifest.owner?.name ? l10n('workbench.ui.shared-by-name', 'Shared by {name}', { name: manifest.owner.name }) : l10n('workbench.ui.shared', 'Shared');
    return h('header', { class: 'strip share-strip' },
        h('span', { class: 'share-name', title: manifest.path }, manifest.title),
        h('span', { class: 'share-meta' }, who),
        h('span', { class: 'badge neutral' }, kindWord(kind ?? manifest.kind)),
        h('span', { class: 'badge neutral', title: l10n('workbench.ui.nothing-here-can-be-changed-through', 'Nothing here can be changed through this link') }, l10n('workbench.ui.read-only-badge', 'Read-only')),
        worldToken ? h('a', { class: 'button share-cta', href: shareUrl(location.origin, worldToken, '/'), target: '_blank', rel: 'noopener', title: l10n('workbench.ui.its-world-own-link-read-only', 'The world this run is of, in its own link (read-only)') }, l10n('workbench.ui.its-world', 'Its world')) : null,
        h('div', { class: 'strip-spacer' }),
        // Another account's content: report it, or block its owner (moderation.js). A report needs an account.
        signedIn && token ? reportBlockControls({ ref: `share:${token}`, name: manifest.owner?.name ?? null, toast }) : null,
        signedIn && canCopy && token && onCopyToMyFiles
            ? button(l10n('workbench.ui.save-a-copy-to-my-files', 'Save a copy to my files'), onCopyToMyFiles, { class: 'share-cta', title: l10n('workbench.ui.a-copy-of-what-this-link-reaches', 'A copy of what this link reaches, in your own files, where you can edit it') })
            : null,
        signedIn
            ? button(l10n('workbench.ui.open-in-my-workspace', 'Open in my workspace'), onOpenInWorkspace, { class: 'primary share-cta', title: l10n('workbench.ui.your-own-workspace-with-this-shared', 'Your own workspace, with this shared file in a tab beside your own (still read-only)') })
            : h('span', { class: 'share-ctas' }, h('a', { class: 'button primary share-cta', href: `${signUp}?callbackUrl=${back}` }, l10n('workbench.ui.sign-up', 'Sign up')), h('a', { class: 'button share-cta', href: `${signIn}?callbackUrl=${back}` }, l10n('workbench.ui.log-in', 'Log in'))),
        h('div', { class: 'strip-cluster' }, ...tools));
}

/** The page for a dead link (revoked, expired or never made): one sentence and the way to the workbench. */
export function shareGone(home) {
    return h('div', { class: 'boot share-gone' },
        h('h1', {}, l10n('workbench.ui.this-link-does-not-open-anything', 'This link does not open anything')),
        h('p', {}, l10n('workbench.ui.it-was-revoked-it-expired-or', 'It was revoked, it expired, or it never existed. Ask whoever sent it for a new one.')),
        h('a', { class: 'button primary', href: home }, l10n('workbench.ui.open-the-workbench', 'Platform')));
}

async function call(method, path, body) {
    const r = await fetch(path, { method, cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json().catch(() => ({}));
    if (!r.ok)
        // i18n-ignore: the platform's own sentence (or its status code), shown as it said it
        throw Error(out.detail ?? out.error ?? `HTTP ${r.status}`);
    return out;
}
/** Make a link to a file or folder of a cloud account's drive → the link ({ id, token, path, kind, … }). */
export const createShareLink = ({ account, path, title = null, indexable, expiresAt, dashboard = null, revokeWith = null, embed = null, dataRoom = null }) => call('POST', '/platform/v1/shares', { account, path, ...(title ? { title } : {}), ...(dataRoom ? { dataRoom } : {}), ...(indexable ? { indexable: true } : {}), ...(expiresAt ? { expiresAt } : {}), ...(dashboard ? { dashboard } : {}), ...(revokeWith ? { revokeWith } : {}), ...(embed ? { embed } : {}) }).then(o => o.share);
/** The origins a person typed for an embed (pure): split at commas and spaces; none for the account's own sites. */
export const embedOriginsOf = text => String(text ?? '').split(/[\s,]+/).filter(Boolean);

/** How long a new link lasts, in days (null: until revoked). */
export const EXPIRY_DAYS = [null, 1, 7, 30];
/** The epoch ms a link made at `now` ends after `days` days, or null (pure). */
export const expiryOf = (days, now = Date.now()) => days ? now + days * 86_400_000 : null;

/** A path's file name: the last segment. */
const nameOf = path => path.split('/').filter(Boolean).pop() ?? path;
/**
 * The head of a share dialog: the file's name as the title, and its path below it, small and muted, cut in the middle
 * when it is long (the start fades out, the last two segments stay) with the whole path on hover.
 */
function shareHead(path, name = nameOf(path)) {
    const segs = path.split('/').filter(Boolean), cut = Math.max(0, segs.length - 2);
    const head = segs.slice(0, cut).join('/'), tail = segs.slice(cut).join('/');
    return [
        h('div', { class: 'ed-dialog-title share-title', title: name }, name),
        h('div', { class: 'share-path', title: path }, head ? h('span', { class: 'share-path-head' }, head) : null, h('span', { class: 'share-path-tail' }, head ? `/${tail}` : tail)),
    ];
}
/**
 * One labelled setting of a share dialog: its label, its control, and an optional hint below the control. A select's
 * label names it (`for`); a checkbox carries its own words, so its row's label is a caption.
 */
let rowSeq = 0;
function shareRow(label, control, hint = null) {
    const field = control instanceof HTMLSelectElement;
    if (field) {
        control.id = `share-setting-${++rowSeq}`;
        control.setAttribute('aria-label', label);
    }
    return h('div', { class: 'share-setting' }, field ? h('label', { class: 'share-label', for: control.id }, label) : h('span', { class: 'share-label' }, label), h('div', { class: 'share-control' }, control, hint ? h('div', { class: 'share-hint' }, hint) : null));
}
/** A modal of the shell (`ed-dialog`): Escape cancels, the focus goes back where it was when it closes. */
function shareModal(build) {
    return new Promise(resolve => {
        const dlg = h('dialog', { class: 'ed-dialog share-dialog', 'aria-label': l10n('workbench.ui.share-link-title', 'Share link') }), restore = keepFocus();
        const done = value => { if (!dlg.open)
            return; dlg.close(); dlg.remove(); restore(); resolve(value); };
        dlg.addEventListener('cancel', e => { e.preventDefault(); done(null); });
        const focus = build(dlg, done);
        document.body.append(dlg);
        dlg.showModal();
        focus?.focus();
    });
}

/**
 * Asks how a new link behaves (who opens it, said as text; search engines may list it; when it ends; the dashboard it opens in) →
 * { indexable, expiresAt, dashboard, world, embed } | null when cancelled (`embed`: null, `{}` for the account's own
 * sites, or `{ origins }`). `dashboards` (domain/world/shares.js
 * `shareDashboardChoices`): the templates a viewer can resolve from the link's root, offered by name; none when only the
 * default is possible. `world`: the world folder a run is of (domain/world/shares.js `worldOfRun`), offered as its own
 * link in the same act and with the same expiry; null when the thing shared is not a run of a world, or the world is out
 * of reach. `uploadTo`: the name of the person's own account, which a local or browser selection of `count` files is
 * copied into first; the dialog says so. `dataRooms`: the names of the `<DataRoom>`s a company file declares that have not
 * ended (docs/shares.md § a data room); with some, the dialog offers the whole file or one room, and a room's link has
 * no dashboard, world or embed. Enter makes the link (outside a select), Escape cancels.
 */
export async function shareOptionsDialog(path, { dashboards = [], world = null, uploadTo = null, count = 0, dataRooms = [] } = {}) {
    await ensureEditorStyles();
    return shareModal((dlg, done) => {
        // One audience today, so it is said as text: a select with one choice is noise (owner, 2026-11-04). It becomes a
        // control when a second audience exists.
        const who = h('span', { class: 'share-who' }, l10n('workbench.ui.share-anyone-with-the-link-read-only', 'Anyone with the link · read-only, signed in or not'));
        const indexable = checkbox({ 'aria-label': l10n('workbench.ui.share-search-engines-may-list-it', 'Search engines may list this link') });
        const indexRow = h('label', { class: 'share-check' }, indexable, h('span', {}, l10n('workbench.ui.share-search-engines-may-list-it', 'Search engines may list this link')));
        const days = h('select', {}, ...EXPIRY_DAYS.map(d => h('option', { value: String(d ?? '') }, d ? l10n('workbench.ui.share-after-days', '{days, plural, one {After # day} other {After # days}}', { days: d }) : l10n('workbench.ui.share-never-expires', 'Never (until you revoke it)'))));
        // The viewer lays the link out in this dashboard: the same one the default for the kind names, unless chosen.
        const dashboard = dashboards.length
            ? h('select', {}, h('option', { value: '' }, l10n('workbench.ui.share-default-dashboard', 'Default for this file')), ...dashboards.map(d => h('option', { value: d.id }, d.group ? `${d.name} · ${d.group}` : d.name)))
            : null;
        // A run is of a world; its link covers `runs/<run>/` only, so the world's scene needs the world's own link.
        const alsoWorld = world ? checkbox({ checked: true, 'aria-label': l10n('workbench.ui.share-also-share-world', 'Also share {path}', { path: world }) }) : null;
        // An embed share (docs/site-hosting.md § embedding your own design): sites may show it live in a frame. Its
        // origins are the account's own sites unless the person names others.
        const embedOn = checkbox({ 'aria-label': l10n('workbench.ui.share-sites-may-show-it-live', 'Sites may show it live in a frame') });
        const origins = h('input', { type: 'text', class: 'share-origins', hidden: true, placeholder: l10n('workbench.ui.share-embed-origins-placeholder', 'https://your.site (empty: your own sites)'), 'aria-label': l10n('workbench.ui.share-embed-origins', 'Sites that may show it') });
        embedOn.addEventListener('change', () => { origins.hidden = !embedOn.checked; });
        const room = dataRooms.length
            ? h('select', {}, h('option', { value: '' }, l10n('workbench.ui.share-the-whole-file', 'The whole file')), ...dataRooms.map(name => h('option', { value: name }, name)))
            : null;
        const make = () => done({ indexable: indexable.checked, expiresAt: expiryOf(Number(days.value) || null), dataRoom: room?.value || null,
            dashboard: room?.value ? null : dashboard?.value || null, world: !room?.value && !!alsoWorld?.checked,
            embed: embedOn.checked && !room?.value ? (embedOriginsOf(origins.value).length ? { origins: embedOriginsOf(origins.value) } : {}) : null });
        const primary = button(l10n('workbench.ui.share-make-link', 'Make link'), make, { class: 'primary' });
        // Enter makes the link from any field but a select (where Enter picks an option) or a button (which presses).
        dlg.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLButtonElement)) {
            e.preventDefault();
            make();
        } });
        // Native append writes null as text: the note goes in only when there is one.
        dlg.append(...shareHead(path), ...(uploadTo ? [h('p', { class: 'share-note' }, l10n('workbench.ui.share-upload-note', '{count, plural, one {This file is uploaded} other {These # files are uploaded}} to your CommandAGI Drive ({name}) and the link shares that copy. Changes you make on this computer later do not reach the link.', { count, name: uploadTo }))] : []),
            h('div', { class: 'share-settings' },
                room ? shareRow(l10n('workbench.ui.share-data-room', 'Data room'), room, l10n('workbench.ui.share-data-room-hint', 'A data room\'s link reaches only the documents it includes, and ends on its last day.')) : null,
                shareRow(l10n('workbench.ui.share-who-can-open-it', 'Who can open it'), who),
                shareRow(l10n('workbench.ui.share-search-engines', 'Search engines'), indexRow),
                shareRow(l10n('workbench.ui.share-link-expires', 'Link expires'), days),
                dashboard ? shareRow(l10n('workbench.ui.share-opens-in', 'Opens in'), dashboard) : null,
                alsoWorld ? shareRow(l10n('workbench.ui.share-its-world', 'Its world'), h('label', { class: 'share-check' }, alsoWorld, h('span', { title: world }, l10n('workbench.ui.share-also-share-world', 'Also share {path}', { path: world })))) : null,
                shareRow(l10n('workbench.ui.share-embed-on-a-site', 'Embed on a site'), h('label', { class: 'share-check' }, embedOn, h('span', {}, l10n('workbench.ui.share-sites-may-show-it-live', 'Sites may show it live in a frame'))), origins)),
            h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.share-cancel', 'Cancel'), () => done(null), { class: 'secondary' }), primary));
        return primary;
    });
}
/** The links this person made. */
export const myShareLinks = () => call('GET', '/platform/v1/shares').then(o => o.shares);
/**
 * Save what a link reaches into this account's own drive: a copy at the paths the link lists, never over a file that
 * is there (the platform's `POST /shares/:token/copy`; docs/shares.md § a copy in your own files) →
 * { folder, files: [{ path, size }], skipped }.
 */
export const copyShareToMyFiles = token => call('POST', `/platform/v1/shares/${encodeURIComponent(token)}/copy`, {});
/** Revokes one and the link it was made with; both answer 404 from then on. → { ok, revoked, also }. */
export const revokeShareLink = id => call('DELETE', `/platform/v1/shares/${encodeURIComponent(id)}`);
/** What to say after a revoke: one link, or both when the server ended a pair (`also` names the partner). */
export const revokedWords = also => also
    ? l10n('workbench.ui.revoked-both-links-neither-opens-anything', 'Revoked both links: neither opens anything now')
    : l10n('workbench.ui.revoked-the-link-no-longer-opens', 'Revoked: the link no longer opens anything');

/** Copies a link to the clipboard and says so → whether it was copied. */
async function copy(text, toast) {
    try {
        await navigator.clipboard.writeText(text);
        toast?.(l10n('workbench.ui.link-copied', 'Link copied'));
        return true;
    }
    catch {
        toast?.(l10n('workbench.ui.select-the-link-to-copy-it', 'Select the link to copy it: this page may not use the clipboard'), true);
        return false;
    }
}

/**
 * Hands over a new link: its address with Copy, what it shares, how long it lasts, and how to end it (Revoke here, or
 * the "share links" app later). Resolves when closed. `world`: the link made for the world a run is of
 * ({ id, token, path }) in the same act — the address carries both tokens, and revoking this one ends both rows on the
 * platform (`revokeWith`), so one act hands over and ends both. `path`: the path to show (the file as the person knows
 * it; a local file's copy lives under `shared/<uuid>/`); `copied`: the link shares an uploaded copy of a local file.
 */
export async function shareLinkDialog(link, { toast, onRevoked = () => { }, world = null, path = link.path, copied = false, embedFile = null } = {}) {
    await ensureEditorStyles();
    return shareModal((dlg, done) => {
        const url = link.token ? shareUrl(location.origin, link.token, '/', world?.token ?? null) : null;
        // An embed share hands over the frame a site pastes: the file the person shared from, inside the link's scope.
        const framed = link.embed && link.token ? embedFrameUrl(location.origin, link.token, embedFile && (embedFile === link.path || embedFile.startsWith(`${link.path}/`)) ? embedFile : link.path) : null;
        const snippet = framed ? embedSnippet(framed, nameOf(embedFile ?? link.path)) : null;
        const snippetField = snippet ? h('textarea', { class: 'share-url share-snippet', readOnly: true, rows: 3, 'aria-label': l10n('workbench.ui.share-the-embed-snippet', 'The frame to paste in a page'), onFocus: e => e.target.select() }, snippet) : null;
        const copySnippet = snippet ? button(l10n('workbench.ui.share-copy', 'Copy'), async () => {
            if (await copy(snippet, toast))
                copySnippet.textContent = l10n('workbench.ui.share-copied', 'Copied');
        }, { class: 'secondary' }) : null;
        const field = h('input', { value: url ?? '', readOnly: true, class: 'share-url', 'aria-label': l10n('workbench.ui.share-the-link', 'The link'), onFocus: e => e.target.select() });
        const copyButton = button(l10n('workbench.ui.share-copy', 'Copy'), async () => {
            if (await copy(url, toast))
                copyButton.textContent = l10n('workbench.ui.share-copied', 'Copied');
        }, { class: 'primary', disabled: !url });
        const until = link.expiresAt
            ? l10n('workbench.ui.share-it-works-until-time', 'It works until {time}.', { time: new Date(link.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) })
            : l10n('workbench.ui.share-it-works-until-you-revoke-it', 'It works until you revoke it.');
        const revoke = tool('trash', l10n('workbench.ui.share-revoke', 'Revoke'), async () => {
            let answer;
            try {
                // The link made with it (the world's) goes in the same act, on the platform.
                answer = await revokeShareLink(link.id);
            }
            catch (e) {
                toast?.(e.message, true);
                return;
            }
            onRevoked(link);
            toast?.(revokedWords(answer.also));
            done();
        }, { title: l10n('workbench.ui.share-revoke-tooltip', 'The link stops opening at once') });
        dlg.append(...shareHead(path),
            h('div', { class: 'share-link-row' }, field, copyButton),
            h('p', { class: 'share-note' }, l10n('workbench.ui.share-anyone-with-this-link-opens-it', 'Anyone with this link opens it read-only, signed in or not.'), ' ', copied
                ? l10n('workbench.ui.share-it-shares-the-uploaded-copy', 'It shares the copy in your CommandAGI Drive, not the file on this computer: later changes here do not reach it.')
                : l10n('workbench.ui.share-it-shows-the-file-as-it-is', 'It shows the file as it is in your Drive, with your later changes.'), ' ', until),
            ...(snippet ? [
                h('p', { class: 'share-note' }, l10n('workbench.ui.share-embed-note', 'Sites that may show it live: {origins}. Paste this frame in a page of one of them:', { origins: link.embed.origins.join(', ') })),
                h('div', { class: 'share-link-row' }, snippetField, copySnippet),
            ] : []),
            h('p', { class: 'share-note' }, l10n('workbench.ui.share-to-stop-it-revoke', 'To stop it, choose Revoke. You can also revoke it later in Share links (command palette: “open share links”).')),
            h('div', { class: 'ed-dialog-actions' },
                revoke,
                h('div', { class: 'share-actions-spacer' }),
                button(l10n('workbench.ui.share-open', 'Open'), () => window.open(url, '_blank', 'noopener'), { class: 'secondary', disabled: !url }),
                button(l10n('workbench.ui.share-done', 'Done'), () => done(), { class: 'secondary' })));
        // The link is selected: Ctrl+C copies it at once, and Enter on Copy copies it.
        requestAnimationFrame(() => field.select());
        return copyButton;
    });
}

/**
 * The "share links" app: each link this person made (what it opens, when made, expiry) with copy, open and revoke.
 * `signedIn()`: links live on the platform, so signed out there is nothing to list (it says so).
 */
export function renderShareLinks({ detail }, { header, signedIn, toast, openSettings, dataRoomChoices = null }) {
    const body = h('div', { class: 'detail-body stack share-links' });
    detail.append(header(l10n('workbench.ui.share-links', 'Share links'), l10n('workbench.ui.links-you-made-anyone-with-one', 'Links you made: anyone with one opens that file or folder, read-only')), body);
    if (!signedIn()) {
        body.append(h('div', { class: 'empty' }, h('p', {}, l10n('workbench.ui.share-links-are-made-from-your', 'Share links are made from your cloud files: sign in to make one and to see yours.')), button(l10n('workbench.ui.sign-in', 'Sign in'), () => openSettings('account'), { class: 'primary' })));
        return;
    }
    const list = h('div', { class: 'share-list' }, markLoading(null, { ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
    // A data room's link from here is the same route as the dialog's (createShareLink with `dataRoom`).
    const newRoom = dataRoomChoices ? tool('plus', l10n('workbench.ui.new-data-room-link', 'New data room link…'), async () => {
        let choices;
        try {
            choices = await dataRoomChoices();
        }
        catch (e) {
            return void toast(e.message, true);
        }
        const made = await dataRoomLinkDialog(choices);
        if (!made)
            return;
        try {
            const link = await createShareLink({ account: made.account, path: made.path, dataRoom: made.dataRoom, expiresAt: made.expiresAt });
            await shareLinkDialog(link, { toast, path: made.path, onRevoked: () => void draw() });
        }
        catch (e) {
            toast(e.message, true);
        }
        void draw();
    }, { class: 'share-new-room' }) : null;
    body.append(...(newRoom ? [h('div', { class: 'toolbar' }, newRoom)] : []), list);
    const draw = async () => {
        let links;
        try {
            links = await myShareLinks();
        }
        catch (e) {
            return void list.replaceChildren(h('div', { class: 'event error' }, e.message));
        }
        if (!links.length)
            return void list.replaceChildren(h('p', {}, l10n('workbench.ui.no-share-links-yet-a-cloud', 'No share links yet. A cloud file\'s pane menu has "share link…".')));
        list.replaceChildren(...links.map(l => {
            const url = l.token ? linkUrl(l.token) : null;
            const when = new Date(l.createdAt).toISOString().slice(0, 16).replace('T', ' ');
            const until = l.expiresAt ? l10n('workbench.ui.until-time', 'Until {time}', { time: new Date(l.expiresAt).toISOString().slice(0, 16).replace('T', ' ') }) : null;
            return h('div', { class: 'item share-row' },
                h('span', { class: 'item-title' }, l.title ?? l.path, h('span', { class: 'badge neutral' }, l.dataRoom ? `${kindWord('data-room')} · ${l.dataRoom}` : kindWord(l.kind))),
                h('small', {}, [l.path, when, until].filter(Boolean).join(' · ')),
                h('div', { class: 'toolbar' },
                    tool('link', l10n('workbench.ui.copy', 'Copy'), () => void copy(url, toast), { disabled: !url, title: url ? url : l10n('workbench.ui.this-link-was-shown-once-when', 'This link was shown once, when it was made') }),
                    tool('external', l10n('workbench.ui.open', 'Open'), () => window.open(url, '_blank', 'noopener'), { disabled: !url }),
                    tool('trash', l10n('workbench.ui.revoke', 'Revoke'), async () => { try {
                        // Either row of a pair ends both, on the platform.
                        toast(revokedWords((await revokeShareLink(l.id)).also));
                    }
                    catch (e) {
                        toast(e.message, true);
                    } void draw(); }, { title: l10n('workbench.ui.revoking-this-also-ends-the-link', 'Revoking this also ends the link it was made with, if any') })));
        }));
    };
    void draw();
}

/** The manifest of a share (`GET /platform/v1/shares/<token>`), or null when the link answers nothing. */
export async function readShare(token) {
    const r = await fetch(sharePath(token), { cache: 'no-store' }).catch(() => null);
    return r?.ok ? r.json() : null;
}

/**
 * Asks which data room to make a link for → { account, path, dataRoom, expiresAt } | null when cancelled. `choices`: the
 * company files of the person's drives with their rooms that have not ended ([{ account, path, rooms: [name] }]); the
 * link is made by the one route every share uses (createShareLink).
 */
export async function dataRoomLinkDialog(choices) {
    await ensureEditorStyles();
    const rows = choices.flatMap(c => c.rooms.map(name => ({ account: c.account, path: c.path, dataRoom: name })));
    return shareModal((dlg, done) => {
        const pick = h('select', {}, ...rows.map((r, i) => h('option', { value: String(i) }, `${r.dataRoom} · ${r.path}`)));
        const days = h('select', {}, ...EXPIRY_DAYS.map(d => h('option', { value: String(d ?? '') }, d ? l10n('workbench.ui.share-after-days', '{days, plural, one {After # day} other {After # days}}', { days: d }) : l10n('workbench.ui.share-ends-on-its-last-day', 'On the room\'s last day'))));
        const make = button(l10n('workbench.ui.share-make-link', 'Make link'), () => done({ ...rows[Number(pick.value)], expiresAt: expiryOf(Number(days.value) || null) }), { class: 'primary', disabled: !rows.length });
        dlg.append(h('div', { class: 'ed-dialog-title' }, l10n('workbench.ui.new-data-room-link-title', 'New data room link')),
            rows.length ? h('div', { class: 'share-settings' }, shareRow(l10n('workbench.ui.share-data-room', 'Data room'), pick), shareRow(l10n('workbench.ui.share-link-expires', 'Link expires'), days))
                : h('p', { class: 'share-note' }, l10n('workbench.ui.no-open-data-rooms', 'No company file of yours declares a data room that is still open.')),
            h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.share-cancel', 'Cancel'), () => done(null), { class: 'secondary' }), make));
        return make;
    });
}
