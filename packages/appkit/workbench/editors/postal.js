/**
 * Postal mail (docs/postal.md § the postal pane), laid out like an email client. A letter or a postcard is code
 * (`<name>.letter.tsx`, the SDK's `<letter>`; `<name>.postcard.tsx`, its `<postcard>`; the same in `.py` and `.rs`, each
 * edit written back in the file's language).
 *
 *   left dock   the pane's "postal mail" tab: Letter and Postcard (compose), then the folders Inbox, Drafts, Sent and
 *               Returned with their counts.
 *   centre      the folder's list (who, what, a status chip, the date), or one piece: a sent piece's tracking timeline,
 *               a received piece's scans and actions, or the compose view of a draft.
 *
 * Two ways in, one view (`mountPostal`): the shell app `postal` (app.js; no file: it starts in the inbox) and this editor
 * for a `.letter.tsx` or `.postcard.tsx` file (it starts on that letter). A draft is a file of the account's drive in
 * `postal/drafts/`; compose writes it there, and every change in the view is written into its code at once (the shared
 * layer's session loop, dist-apps/code/documents.js).
 *
 * Money: Send opens the declared `send` operation (domain/world/postal-operations.js) with each provider's price; its
 * Apply asks the person to agree to the price in one dialog, then sends once. Nothing here replaces a gate of the
 * worker (credits, an agent's postal grant, a person only for a mailbox).
 *
 * The page reaches the api worker through the one platform door (`/platform/v1/postal/…`, the window token). The worker
 * reads a letter from the account's cloud files and runs TSX only (it refuses a .letter.py or .letter.rs by name).
 *
 * The account is the one the window works in (cloud-levels.js workingAccount): the person's own, or an organisation
 * they manage (`ctx.workingOrganisation`, sent as `ownerId`). Its drive holds the drafts and the address book; a letter
 * in another drive is not sent from here.
 */
import { h, button, notice, checkbox } from '../dom.js';
import { icon } from '../icons.js';
import { codeDocuments } from '../apps.js';
import { ensureEditorStyles } from './save.js';
import { l10n, inLine, label as declared } from '../i18n.js';
import { attachTopUp, errorNotice, refusalNotice, topUpOf } from '../top-up.js';
import { confirmDialog } from '../dialogs.js';
import { openOperation, paneOf } from '../op-panel.js';
import { setting, updateSetting, personalLevel } from '../prefs.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { vcardRows } from '../../../domain/world/graph-formats.js';
import { palette, htmlPage, dataUrl, sheetRules } from '../picture.js';
import {
    POSTAL_ROOT, POSTAL_MESSAGES, POSTAL_PROVIDERS, POSTAL_ADDRESS as ADDRESS, POSTAL_FOLDERS, POSTAL_DRAFTS, TRACK_ENDS,
    quoteOperation, sendOperation, forwardOperation, rentMailboxOperation, folderOfPiece, trackingSteps, addressIssues, addressFromCard,
} from '../../../domain/world/postal-operations.js';

const OPEN = ['queued', 'unknown', 'submitted', 'in_transit', 'out_for_delivery'];
const token = () => document.querySelector('meta[name="commandagi-window"]')?.content ?? '';

/** The platform door → the body, or throws the worker's own words (`code`: its refusal name). */
export async function postal(path, init = {}) {
    const r = await fetch(`/platform/v1${path}`, { ...init, cache: 'no-store', headers: { 'x-commandagi-window': token(), ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    const text = await r.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!r.ok && !(body && typeof body === 'object' && Array.isArray(body.records)))
        // i18n-ignore: the worker's own sentence, shown as it said it
        throw attachTopUp(Object.assign(Error(body?.message ?? body?.error ?? `HTTP ${r.status}`), { code: body?.error ?? null, status: r.status }), body);
    return body;
}
const post = (path, body) => postal(path, { method: 'POST', body: JSON.stringify(body) });
/** A route that acts for "the account" names the organisation the window works in; none names the person's own. */
const ownedPath = (ownerId, path) => ownerId ? `${path}?ownerId=${encodeURIComponent(ownerId)}` : path;
const ownedBody = (ownerId, body) => ownerId ? { ...body, ownerId } : body;

/** Micro-dollars as money, rounded up to the cent (what the account pays). */
export const dollars = micros => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(Math.ceil(micros / 10_000) / 100);

/** A piece's state in a person's words: the chip of a list row and the step of a timeline. */
const stateName = s => ({
    queued: l10n('workbench.ui.postal-state-queued', 'Queued'),
    submitted: l10n('workbench.ui.postal-state-at-the-printer', 'At the printer'),
    in_transit: l10n('workbench.ui.postal-state-mailed', 'Mailed'),
    out_for_delivery: l10n('workbench.ui.postal-state-out-for-delivery', 'Out for delivery'),
    delivered: l10n('workbench.ui.postal-state-delivered', 'Delivered'),
    returned: l10n('workbench.ui.postal-state-returned', 'Returned to sender'),
    refused: l10n('workbench.ui.postal-state-not-sent', 'Not sent'),
    canceled: l10n('workbench.ui.postal-state-canceled', 'Cancelled'),
    unknown: l10n('workbench.ui.postal-state-unknown', 'Unknown: the provider did not answer'),
})[s] ?? s;
/** What each step of the timeline means, under its name. */
const stepHint = s => ({
    queued: l10n('workbench.ui.postal-step-queued', 'Paid and recorded. The provider is asked next.'),
    submitted: l10n('workbench.ui.postal-step-submitted', 'The provider has it and prints it. You can still cancel it.'),
    in_transit: l10n('workbench.ui.postal-step-in-transit', 'Printed and handed to the postal service. It cannot be cancelled now.'),
    out_for_delivery: l10n('workbench.ui.postal-step-out-for-delivery', 'With the carrier on its last trip.'),
    delivered: l10n('workbench.ui.postal-step-delivered', 'The postal service reported it delivered. Standard mail often has no such scan.'),
    returned: l10n('workbench.ui.postal-step-returned', 'The postal service could not deliver it and sent it back.'),
    refused: l10n('workbench.ui.postal-step-refused', 'The provider refused it. Nothing was mailed, and the charge came back.'),
    canceled: l10n('workbench.ui.postal-step-canceled', 'Cancelled before printing. The charge came back to your credits.'),
    unknown: l10n('workbench.ui.postal-step-unknown', 'The provider did not answer. It may be mailed: look again before you send it again.'),
})[s] ?? '';
const folderName = f => ({
    inbox: l10n('workbench.ui.postal-folder-inbox', 'Inbox'),
    drafts: l10n('workbench.ui.postal-folder-drafts', 'Drafts'),
    sent: l10n('workbench.ui.postal-folder-sent', 'Sent'),
    returned: l10n('workbench.ui.postal-folder-returned', 'Returned'),
})[f];
const fieldName = k => ({
    name: l10n('workbench.ui.postal-field-name', 'Name'),
    company: l10n('workbench.ui.postal-field-company', 'Company'),
    line1: l10n('workbench.ui.postal-field-line1', 'Street'),
    line2: l10n('workbench.ui.postal-field-line2', 'Street, line 2'),
    city: l10n('workbench.ui.postal-field-city', 'City'),
    region: l10n('workbench.ui.postal-field-region', 'State or region'),
    postalCode: l10n('workbench.ui.postal-field-postal-code', 'Postal code'),
    country: l10n('workbench.ui.postal-field-country', 'Country (two letters)'),
})[k];
const issueText = code => ({
    required: l10n('workbench.ui.postal-issue-required', 'Needed'),
    tooLong: l10n('workbench.ui.postal-issue-too-long', 'Too long'),
    control: l10n('workbench.ui.postal-issue-control', 'Has a character that cannot be printed'),
    country: l10n('workbench.ui.postal-issue-country', 'Two capital letters: US, GB, DE'),
    region: l10n('workbench.ui.postal-issue-region', 'Needed for this country'),
    zip: l10n('workbench.ui.postal-issue-zip', 'A ZIP code: 12345 or 12345-6789'),
})[code] ?? code;
const kindName = k => k === 'postcard' ? l10n('workbench.ui.postal-kind-postcard', 'Postcard') : l10n('workbench.ui.postal-kind-letter', 'Letter');
const when = ms => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const shortWhen = ms => { const d = new Date(ms), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString(undefined, { timeStyle: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
/** What every postal operation's `ctx` has: its refusals in the reader's language. */
const words = { say: (key, english, values) => declared(`${POSTAL_ROOT}.errors.${key}`, english, values) };
/** A call that got no answer: nothing is known about what it did, and the page says so. */
const unknownOutcome = r => l10n('workbench.ui.postal-outcome-unknown', 'No answer ({reason}). It is unknown whether this was done: look before you ask again.', { reason: r.reason });
/** An address on one line: who, then where. */
const oneLine = a => [a?.name, a?.company, a?.line1, a?.line2, [a?.city, a?.region, a?.postalCode].filter(Boolean).join(' '), a?.country].filter(Boolean).join(', ');
const filled = a => !!a && Object.values(a).some(v => String(v ?? '').trim());

const PIECE = codeFile('\\.(letter|postcard)', 'i');
const POSTCARD = codeFile('\\.postcard', 'i');
const IMAGE = /\.(jpe?g|png)$/i;
const folderOf = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
const imageType = name => /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
const enc = new TextEncoder(), dec = new TextDecoder();
/** Replace an element's children, leaving out the parts that are not there (null, undefined, false). */
const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));

/**
 * The printed piece, as the compose view shows it and as its picture: a letter's page (the address zone the provider
 * prints, then the paragraphs), or a postcard's front (`front`: the image's URL) and back (the message and the address).
 * `body` replaces the paragraphs with an element (the compose view's text area on the page). → the children of a
 * `.pm-page` element (a postcard's has the class `pm-card` too).
 */
function printed(doc, { card, front = null, body = null, frontSlot = null }) {
    const line = a => a ? [a.name, a.company, a.line1, a.line2, [a.city, a.region, a.postalCode].filter(Boolean).join(' '), a.country].filter(Boolean) : [];
    const paragraphs = body ? [body] : (doc.paragraphs ?? []).filter(p => p.trim()).map(p => h('p', {}, p));
    const printsHere = l10n('workbench.ui.postal-the-provider-prints-the-addresses-here', 'The provider prints the addresses here');
    if (card) {
        const s = cardSize(doc.size), shape = { aspectRatio: `${s.width} / ${s.height}` };
        return [h('div', { class: 'pm-card-front', style: shape, 'aria-label': l10n('workbench.ui.postal-the-front', 'The front') }, front ? h('img', { src: front, alt: doc.front }) : null, frontSlot),
            h('div', { class: 'pm-card-back', style: { ...shape, gridTemplateColumns: `${s.message}% ${100 - s.message}%` }, 'aria-label': l10n('workbench.ui.postal-the-back', 'The back') },
                h('div', { class: 'pm-card-message' }, ...paragraphs),
                h('div', { class: 'pm-card-address', title: printsHere }, ...line(doc.to).map(t => h('div', {}, t))))];
    }
    return [h('div', { class: 'pm-zone', title: printsHere },
        h('div', { class: 'pm-from' }, ...line(doc.from).map(t => h('div', {}, t))),
        h('div', { class: 'pm-window' }, ...line(doc.to).map(t => h('div', {}, t)))),
    ...paragraphs];
}
/** The printed page's own rules (editors.css, `.pm-page` and what is inside it): its paper, type and zones. */
const PAGE_RULE = /^\.pm-(page|zone|window|from|card)/;
const printedCss = () => sheetRules(new URL('../editors.css', import.meta.url), PAGE_RULE);
/** A letter's page is US Letter (8.5 × 11 in), at 72 CSS pixels an inch. */
const LETTER = { width: 612, height: 792 };
/**
 * A postcard's sizes, in inches (the trim), and the share of the back's width the message gets: right of it the
 * provider prints the address and the postage (Lob's ink-free zone, docs/postal.md § Lob). A card that names no size
 * is 4x6, the size every postcard printer takes.
 */
const CARD_SIZES = [
    { id: '4x6', width: 6, height: 4, message: 39 },
    { id: '6x9', width: 9, height: 6, message: 51 },
    { id: '6x11', width: 11, height: 6, message: 60 },
];
const cardSize = id => CARD_SIZES.find(s => s.id === (id ?? '4x6')) ?? CARD_SIZES[0];

// ── the account's mail ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the folders hold, read from the worker and the account's drive. Each read replaces its part; `changed` draws
 * again. A sent piece's addresses are in its first record, so each listed piece is read once (pieces never change
 * their addresses), and again only for its state.
 */
function mailStore(home, ownerId, changed) {
    const detail = new Map();
    const s = { pieces: null, drafts: null, inbox: null, error: null };
    const run = async (part, fn) => { try { s[part] = await fn(); } catch (e) { s.error = `${part}: ${e.message}`; s.topUp = topUpOf(e); console.warn('postal', part, e); } changed(); };
    s.readPieces = () => run('pieces', async () => {
        const { pieces } = await postal(ownedPath(ownerId, '/postal/pieces'));
        return Promise.all(pieces.map(async p => {
            const was = detail.get(p.id);
            if (!was || was.state !== p.state) detail.set(p.id, await postal(`/postal/pieces/${encodeURIComponent(p.id)}`).catch(() => ({ records: [] })));
            const first = detail.get(p.id).records?.find(r => r.kind === 'piece')?.piece;
            return { ...p, to: first?.to ?? null, source: first?.source ?? null };
        }));
    });
    s.readDrafts = () => run('drafts', async () => {
        if (!home) return [];
        const list = await home.list(POSTAL_DRAFTS).catch(() => []);
        const m = await codeDocuments();
        const files = list.filter(e => e.kind !== 'directory' && PIECE.test(e.name));
        return (await Promise.all(files.map(async e => {
            const path = `${POSTAL_DRAFTS}/${e.name}`;
            const f = await home.read(path).catch(() => null);
            const doc = f ? (await m.runCodeDocument(path, dec.decode(f.bytes)).catch(() => ({}))).doc ?? {} : {};
            return { path, name: e.name, kind: POSTCARD.test(e.name) ? 'postcard' : 'letter', to: doc.to ?? null, first: (doc.paragraphs ?? []).find(p => p.trim()) ?? '', at: e.modified ?? e.mtime ?? null };
        }))).sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.name.localeCompare(a.name));
    });
    s.readInbox = () => run('inbox', async () => {
        const [{ mailboxes }, providers] = await Promise.all([postal(ownedPath(ownerId, '/postal/mailboxes')), postal('/postal/providers')]);
        const pieces = (await Promise.all(mailboxes.map(async m => (await postal(`/postal/mailboxes/${encodeURIComponent(m.id)}/pieces`)).pieces.map(p => ({ ...p, mailbox: m }))))).flat();
        return { mailboxes, providers, pieces: pieces.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
    });
    /** A draft is unsent while no sent piece names it as its source. */
    s.unsent = () => (s.drafts ?? []).filter(d => !(s.pieces ?? []).some(p => p.source && (p.source === d.path || p.source.endsWith(`/${d.path}`))));
    s.counts = () => ({
        inbox: s.inbox?.pieces.length ?? null,
        drafts: s.drafts ? s.unsent().length : null,
        sent: s.pieces ? s.pieces.filter(p => folderOfPiece(p.state) === 'sent').length : null,
        returned: s.pieces ? s.pieces.filter(p => folderOfPiece(p.state) === 'returned').length : null,
    });
    s.readAll = () => Promise.all([s.readPieces(), s.readDrafts(), s.readInbox()]);
    return s;
}

/** The left dock's tab: compose, then each folder with its count. */
function drawNav(nav, { counts, folder, compose, open }) {
    put(nav, 
        h('div', { class: 'pm-compose-buttons' },
            button([icon('pen', 14), h('span', {}, l10n('workbench.ui.postal-new-letter', 'Letter'))], () => compose('letter'), { class: 'primary pm-compose-button', 'data-compose': 'letter', title: l10n('workbench.ui.postal-write-a-new-letter', 'Write a new letter') }),
            button([icon('image', 14), h('span', {}, l10n('workbench.ui.postal-new-postcard', 'Postcard'))], () => compose('postcard'), { class: 'pm-compose-button', 'data-compose': 'postcard', title: l10n('workbench.ui.postal-write-a-new-postcard', 'Write a new postcard') })),
        h('nav', { class: 'pm-folders', 'aria-label': l10n('workbench.ui.postal-folders', 'Postal mail folders') },
            ...POSTAL_FOLDERS.map(f => button([h('span', { class: 'pm-folder-name' }, folderName(f)), counts[f] ? h('span', { class: 'pm-count' }, String(counts[f])) : null],
                () => open(f), { class: 'pm-folder', 'data-folder': f, 'aria-current': String(folder === f) }))));
}

/** A list of rows like an email client: who, what, a status chip, the date. An empty list says what to do next. */
function rows(items, empty) {
    return items.length ? h('div', { class: 'pm-list', role: 'list' }, ...items) : empty;
}
const row = ({ who, what, chip, state, at, price, kind, onOpen, id }) => h('button', { type: 'button', class: 'pm-row', role: 'listitem', onClick: onOpen, ...(id ? { 'data-row': id } : {}) },
    h('span', { class: 'pm-row-who' }, who),
    h('span', { class: 'pm-row-what' }, h('span', { class: 'pm-kind' }, kind), what ? ` ${what}` : ''),
    chip ? h('span', { class: 'pm-chip', 'data-state': state }, chip) : h('span'),
    h('span', { class: 'pm-row-price' }, price ?? ''),
    h('span', { class: 'pm-row-when' }, at ?? ''));
const emptyState = (title, ...body) => h('div', { class: 'pm-empty' }, h('div', { class: 'pm-empty-icon' }, icon('mail', 28)), h('div', { class: 'pm-empty-title' }, title), ...body);

// ── the view ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Mount postal mail in `root`. `file`: the letter or postcard this pane opened (the editor), or null (the app). → dispose.
 * The pane's state (`ctx.onState`) keeps the folder, the piece shown and the draft open.
 */
function mountPostal(root, ctx, file = null) {
    const home = ctx.accountDrive?.() ?? null;
    const ownerId = ctx.workingOrganisation?.() ?? null;
    const ownFile = file && ctx.path ? { path: ctx.path, source: ctx.source } : null;
    let view = { folder: file ? null : 'inbox', piece: null, draft: null, ...(ctx.state ?? {}) };
    if (file && !ctx.state?.folder && !ctx.state?.piece) view = { folder: null, piece: null, draft: null };
    const remember = () => ctx.onState?.({ ...(ctx.state ?? {}), folder: view.folder, piece: view.piece, draft: view.draft });
    const nav = h('div', { class: 'pm-nav' });
    const centre = h('div', { class: 'pm-centre' });
    put(root, centre);
    root.classList.add('pm-root');
    let disposeCompose = null, poll = null, alive = true;
    const store = mailStore(home, ownerId, () => { if (alive) { drawLeft(); if (view.folder) drawFolder(); } });

    const drawLeft = () => drawNav(nav, { counts: store.counts(), folder: view.folder ?? (view.piece ? null : 'drafts'), compose, open: f => show({ folder: f }) });
    ctx.surface?.setPanels([{ id: 'mailbox', region: 'left', label: () => l10n('workbench.ui.postal-mail', 'Postal mail'), icon: 'mail', order: 5, element: nav }]);
    ctx.surface?.reveal?.('left', 'mailbox');

    /** Show a folder (`folder`), a sent piece (`piece`), the draft at `draft` (a path of the account's drive), or this file. */
    function show(next) {
        disposeCompose?.(); disposeCompose = null;
        clearInterval(poll);
        view = { folder: null, piece: null, draft: null, ...next };
        remember();
        drawLeft();
        if (view.folder) { drawFolder(); store[view.folder === 'inbox' ? 'readInbox' : view.folder === 'drafts' ? 'readDrafts' : 'readPieces'](); }
        else if (view.piece) drawPiece(view.piece);
        else if (view.draft && home) disposeCompose = composeView(centre, ctx, { source: home, path: view.draft, io: driveFile(home, view.draft) }, afterSend);
        else if (ownFile) disposeCompose = composeView(centre, ctx, { source: ownFile.source, path: ownFile.path, io: editorFile(ctx, file), cloud: cloudPath(ctx) }, afterSend);
        else show({ folder: 'inbox' });
    }
    const afterSend = id => { store.readPieces(); store.readDrafts(); show({ piece: id }); };

    async function compose(kind) {
        if (!home) return ctx.toast?.(l10n('workbench.ui.postal-sign-in-to-send', 'Sign in to send paper mail: letters are sent from your account\'s cloud files.'), true);
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
        const path = `${POSTAL_DRAFTS}/${kind}-${stamp}.${kind}.tsx`;
        try { await home.write(path, new Uint8Array(0), { expect: null }); }
        catch (e) { return ctx.toast?.(e.message, true); }
        store.readDrafts();
        show({ draft: path, fresh: true });
    }

    function drawFolder() {
        const f = view.folder;
        put(centre, h('header', { class: 'pm-head' }, h('h2', {}, folderName(f)), button(icon('history', 14), () => { store.error = null; store.readAll(); }, { class: 'quiet', title: l10n('workbench.ui.postal-refresh', 'Read again'), 'aria-label': l10n('workbench.ui.postal-refresh', 'Read again') })),
            store.error ? refusalNotice(store.error, store.topUp, 'bad') : null,
            f === 'inbox' ? inboxList() : f === 'drafts' ? draftList() : pieceList(f));
    }
    const reading = () => notice(l10n('workbench.ui.postal-reading', 'Reading…'));
    const writeOne = kind => button(kind === 'postcard' ? l10n('workbench.ui.postal-write-a-postcard', 'Write a postcard') : l10n('workbench.ui.postal-write-a-letter', 'Write a letter'), () => compose(kind), { class: kind === 'letter' ? 'primary' : '' });

    function pieceList(f) {
        if (!store.pieces) return reading();
        const mine = store.pieces.filter(p => folderOfPiece(p.state) === f);
        return rows(mine.map(p => row({
            id: p.id, kind: kindName(p.kind), who: p.to?.name ?? l10n('workbench.ui.unknown', 'Unknown'), what: p.to ? [p.to.city, p.to.country].filter(Boolean).join(', ') : '',
            chip: stateName(p.state), state: p.state, at: shortWhen(p.createdAt), price: dollars(p.quotedMicros), onOpen: () => show({ piece: p.id }),
        })), f === 'sent'
            ? emptyState(l10n('workbench.ui.postal-nothing-sent-yet', 'Nothing sent yet'), h('p', {}, l10n('workbench.ui.postal-nothing-sent-hint', 'Write a letter or a postcard. A provider prints it and posts it; you see the price before it is sent, and you follow it here until it is delivered.')), h('div', { class: 'pm-actions' }, writeOne('letter'), writeOne('postcard')))
            : emptyState(l10n('workbench.ui.postal-nothing-returned', 'Nothing came back'), h('p', {}, l10n('workbench.ui.postal-nothing-returned-hint', 'A piece the postal service cannot deliver is sent back and shows here.'))));
    }
    function draftList() {
        if (!home) return emptyState(l10n('workbench.ui.postal-sign-in', 'Sign in to use postal mail'), h('p', {}, l10n('workbench.ui.postal-sign-in-to-send', 'Sign in to send paper mail: letters are sent from your account\'s cloud files.')));
        if (!store.drafts) return reading();
        return rows(store.unsent().map(d => row({
            id: d.path, kind: kindName(d.kind), who: d.to?.name || l10n('workbench.ui.postal-no-recipient-yet', '(no recipient yet)'), what: d.first,
            at: d.at ? shortWhen(d.at) : '', onOpen: () => ownFile && home && ownFile.source?.id === home.id && ownFile.path === d.path ? show({}) : show({ draft: d.path }),
        })), emptyState(l10n('workbench.ui.postal-no-drafts', 'No drafts'), h('p', {}, l10n('workbench.ui.postal-no-drafts-hint', 'A letter or postcard you start is kept here until you send it.')), h('div', { class: 'pm-actions' }, writeOne('letter'), writeOne('postcard'))));
    }
    function inboxList() {
        if (!store.inbox) return reading();
        const { mailboxes, providers, pieces } = store.inbox;
        const rentable = providers.some(p => p.capabilities.includes('mailbox'));
        const parts = [];
        for (const m of mailboxes.filter(m => m.state === 'pending_verification'))
            parts.push(h('div', { class: 'pm-actions' }, notice(l10n('workbench.ui.postal-the-mailbox-takes-mail-once', 'The mailbox takes mail once the provider approves who you are (USPS Form 1583).'), 'warn'),
                button(l10n('workbench.ui.postal-prove-who-you-are', 'Prove who you are'), () => postal(`/postal/mailboxes/${encodeURIComponent(m.id)}/onboarding`, { method: 'POST' }).then(r => window.open(r.url, '_blank', 'noopener'), e => ctx.toast?.(e.message, true)))));
        if (pieces.length)
            return h('div', {}, ...parts, rows(pieces.map(p => row({
                id: p.piece, kind: p.mailbox.label ?? p.mailbox.id, who: p.sender ?? l10n('workbench.ui.postal-unknown-sender', 'Unknown sender'), what: '',
                chip: p.events.at(-1) ?? l10n('workbench.ui.postal-new', 'New'), state: p.events.at(-1) ?? 'new', at: shortWhen(Date.parse(p.at)), onOpen: () => drawReceived(p, providers),
            })), null));
        if (mailboxes.length)
            return h('div', {}, ...parts, emptyState(l10n('workbench.ui.postal-no-mail-received-yet', 'No mail received yet'), ...mailboxes.map(m => h('p', { class: 'selectable' }, `${m.label ?? m.id}: ${oneLine(m.address)}`))));
        // No mailbox: say what one is, what it costs, and why it cannot be rented when no provider offers one.
        const rent = button(`${declared(rentMailboxOperation.label, POSTAL_MESSAGES.operations.rentMailbox.label)}…`, async () => {
            const terms = () => h('p', { class: 'st-hint' }, declared(`${POSTAL_ROOT}.operations.rentMailbox.description`, POSTAL_MESSAGES.operations.rentMailbox.description));
            held.rent = await openOperation(paneOf(rent), rentMailboxOperation, { ...words, rent: body => post('/postal/mailboxes', ownedBody(ownerId, body)) }, {
                messages: POSTAL_MESSAGES, anchor: rent, aside: terms,
                onDone: r => { if (!r.mailbox) ctx.toast?.(unknownOutcome(r), true); store.readInbox(); },
            });
        }, { class: 'primary', 'data-operation-open': rentMailboxOperation.id, ...(rentable ? {} : { disabled: true, 'aria-describedby': 'pm-rent-why' }) });
        return emptyState(l10n('workbench.ui.postal-receive-paper-mail-here', 'Receive paper mail here'),
            h('p', {}, l10n('workbench.ui.postal-inbox-what', 'To receive letters you need a mailbox: a real street address at a mail-scanning company. It scans the envelope of each piece that arrives. Here you then choose for each piece: scan what is inside, forward it to another address, or shred it.')),
            h('p', {}, l10n('workbench.ui.postal-inbox-cost', 'A mailbox costs a monthly fee from your credits. The US Postal Service also needs a signed Form 1583 that proves who you are, before the mailbox takes mail.')),
            h('div', { class: 'pm-actions' }, rent),
            rentable ? null : h('p', { class: 'pm-why', id: 'pm-rent-why' }, l10n('workbench.ui.postal-no-inbound-provider', 'Not available yet: no mail-scanning company is set up in CommandAGI, so a mailbox cannot be rented.')),
            h('p', { class: 'st-hint' }, l10n('workbench.ui.postal-sending-works', 'Sending works now.')),
            h('div', { class: 'pm-actions' }, writeOne('letter'), writeOne('postcard')));
    }

    /** One received piece: its scans (opened in the shell's own image and PDF views) and what may be asked of it. */
    function drawReceived(p, providers) {
        const mailbox = p.mailbox, provider = providers.find(x => x.id === mailbox.provider);
        const can = c => provider?.capabilities?.includes(c);
        const cannot = c => l10n('workbench.ui.postal-provider-cannot', '{provider} does not offer {what}', { provider: provider?.name ?? mailbox.provider, what: c });
        const thumb = h('div', { class: 'pm-thumb' });
        const envelope = p.files.find(f => f.startsWith('envelope.')), contents = p.files.find(f => f.startsWith('contents.'));
        const drive = home && home.id === `cloud://home/${mailbox.owner.replace(/^acct:(user|org):/, '')}` ? home : null;
        if (envelope && drive)
            drive.read(`${p.dir}/${envelope}`).then(r => put(thumb, h('img', { src: URL.createObjectURL(new Blob([r.bytes], { type: envelope.endsWith('.png') ? 'image/png' : envelope.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg' })), alt: l10n('workbench.ui.postal-envelope-scan', 'Envelope scan') })), () => { });
        const open = name => drive && ctx.openFile ? ctx.openFile(`${drive.id}/${p.dir}/${name}`) : ctx.toast?.(l10n('workbench.ui.postal-open-it-from-your-cloud-files', 'Open {path} from your cloud files', { path: `${p.dir}/${name}` }));
        const act = action => postal(`/postal/mailboxes/${encodeURIComponent(mailbox.id)}/pieces/${encodeURIComponent(p.piece)}/${action}`, { method: 'POST' })
            .then(r => { ctx.toast?.(r.records?.at(-1)?.reason ?? l10n('workbench.ui.postal-asked', 'Asked')); store.readInbox(); }, e => ctx.toast?.(e.message, true));
        const forward = button(`${declared(forwardOperation.label, POSTAL_MESSAGES.operations.forward.label)}…`, async () => {
            held.forward?.close();
            held.forward = await openOperation(paneOf(forward), forwardOperation, { ...words, forward: body => post(`/postal/mailboxes/${encodeURIComponent(mailbox.id)}/pieces/${encodeURIComponent(p.piece)}/forward`, body) }, {
                messages: POSTAL_MESSAGES, anchor: forward, aside: () => h('p', { class: 'st-hint' }, `${p.sender ?? ''} · ${when(Date.parse(p.at))}`),
                onDone: r => { ctx.toast?.(r.records ? r.records.at(-1)?.reason ?? l10n('workbench.ui.postal-asked', 'Asked') : unknownOutcome(r), !r.records); store.readInbox(); },
            });
        }, { 'data-operation-open': forwardOperation.id, ...(can('mailbox-forward') ? {} : { disabled: true, title: cannot('mailbox-forward') }) });
        put(centre, h('header', { class: 'pm-head' }, button(`← ${folderName('inbox')}`, () => show({ folder: 'inbox' }), { class: 'quiet pm-back', title: l10n('workbench.ui.postal-back-to-folder', 'Back to {folder}', { folder: folderName('inbox') }) }),
            h('h2', {}, p.sender ?? l10n('workbench.ui.postal-unknown-sender', 'Unknown sender'))),
        h('div', { class: 'pm-piece' }, thumb, h('div', {},
            h('div', { class: 'st-hint' }, `${mailbox.label ?? mailbox.id} · ${when(Date.parse(p.at))}`),
            h('div', { class: 'st-hint' }, p.events.length ? p.events.join(' · ') : l10n('workbench.ui.postal-received', 'Received')),
            h('div', { class: 'pm-actions' },
                envelope ? button(l10n('workbench.ui.postal-open-envelope', 'Open the envelope scan'), () => open(envelope)) : null,
                contents ? button(l10n('workbench.ui.postal-open-contents', 'Open the contents scan'), () => open(contents)) : null,
                button(l10n('workbench.ui.postal-scan', 'Scan the contents'), () => act('scan'), can('mailbox-scan') ? {} : { disabled: true, title: cannot('mailbox-scan') }),
                forward,
                button(l10n('workbench.ui.postal-shred', 'Shred'), () => act('shred'), can('mailbox-shred') ? {} : { disabled: true, title: cannot('mailbox-shred') })))));
    }

    /** A sent piece: who it went to, what it cost, and its timeline. Followed until it stops. */
    async function drawPiece(id) {
        const tick = async () => {
            let p;
            try { p = await postal(`/postal/pieces/${encodeURIComponent(id)}`); }
            catch (e) { return put(centre, errorNotice(e)); }
            if (!alive || view.piece !== id) return;
            const first = p.records.find(r => r.kind === 'piece'), piece = first?.piece ?? {}, charge = p.records.filter(r => r.kind === 'charge').at(-1);
            const { steps, end } = trackingSteps(p.records, p.state);
            const back = folderOfPiece(p.state);
            put(centre, 
                h('header', { class: 'pm-head' }, button(`← ${folderName(back)}`, () => show({ folder: back }), { class: 'quiet pm-back', title: l10n('workbench.ui.postal-back-to-folder', 'Back to {folder}', { folder: folderName(back) }) }),
                    h('h2', {}, l10n('workbench.ui.postal-piece-to', '{kind} to {name}', { kind: kindName(piece.kind ?? 'letter'), name: piece.to?.name ?? '' })),
                    h('span', { class: 'pm-chip', 'data-state': p.state }, stateName(p.state))),
                h('dl', { class: 'pm-facts' },
                    h('dt', {}, l10n('workbench.ui.postal-to', 'To')), h('dd', { class: 'selectable' }, oneLine(piece.to)),
                    h('dt', {}, l10n('workbench.ui.postal-from', 'From')), h('dd', { class: 'selectable' }, oneLine(piece.from)),
                    h('dt', {}, l10n('workbench.ui.postal-sent-on', 'Sent')), h('dd', {}, first ? `${when(Date.parse(first.at))} · ${first.by}` : ''),
                    h('dt', {}, l10n('workbench.ui.postal-price', 'Price')), h('dd', {}, charge ? dollars(charge.chargedMicros) : first ? dollars(first.quotedMicros) : ''),
                    h('dt', {}, l10n('workbench.ui.postal-provider', 'Provider')), h('dd', {}, first?.provider ?? '')),
                h('ol', { class: 'pm-timeline', 'aria-label': l10n('workbench.ui.postal-tracking', 'Tracking') },
                    ...steps.filter(s => s.done || !end).map(s => h('li', { 'data-state': s.state, 'data-done': String(s.done), ...(s.current ? { 'aria-current': 'step' } : {}) },
                        h('span', { class: 'pm-dot' }, s.done ? icon('check-mark', 12) : null),
                        h('div', {}, h('b', {}, stateName(s.state)), s.at ? h('span', { class: 'pm-when' }, ` · ${when(Date.parse(s.at))}`) : null, s.current || (s.done && s === steps.filter(x => x.done).at(-1)) ? h('div', { class: 'st-hint' }, stepHint(s.state)) : null))),
                    end ? h('li', { 'data-state': end.state, 'data-done': 'true', 'aria-current': 'step', class: 'pm-end' }, h('span', { class: 'pm-dot' }, icon('x', 12)),
                        h('div', {}, h('b', {}, stateName(end.state)), end.at ? h('span', { class: 'pm-when' }, ` · ${when(Date.parse(end.at))}`) : null, h('div', { class: 'st-hint' }, p.records.filter(r => r.reason).at(-1)?.reason ?? stepHint(end.state)))) : null),
                h('div', { class: 'pm-actions' },
                    p.state === 'submitted' ? button(l10n('workbench.ui.postal-cancel-refund', 'Cancel before printing (refund {price})', { price: charge ? dollars(charge.chargedMicros) : '' }), async () => {
                        if (!await confirmDialog({ title: l10n('workbench.ui.postal-cancel-this', 'Cancel this piece?'), body: l10n('workbench.ui.postal-cancel-body', 'The provider is asked to stop it before it is printed. When the provider confirms, the charge comes back to your credits.'), confirmLabel: l10n('workbench.ui.postal-cancel-it', 'Cancel it'), cancelLabel: l10n('workbench.ui.postal-keep-it', 'Keep it'), danger: true })) return;
                        postal(`/postal/pieces/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).then(tick, e => ctx.toast?.(e.message, true));
                    }, { class: 'quiet' }) : null,
                    home && p.folder ? button(l10n('workbench.ui.postal-open-printed', 'Open the printed pages'), () => ctx.openFile?.(`${home.id}/${p.folder}/sent.pdf`)) : null));
            if (!OPEN.includes(p.state)) clearInterval(poll);
        };
        put(centre, reading());
        await tick();
        clearInterval(poll);
        poll = setInterval(tick, 3000);
    }

    const held = {};
    drawLeft();
    store.readAll();
    show(view);
    return () => { alive = false; clearInterval(poll); disposeCompose?.(); for (const panel of Object.values(held)) panel?.close(); ctx.surface?.setPanels([]); };
}

/** Where the letter is in the account's cloud files (the `source` a send names), or null when it is elsewhere. */
function cloudPath(ctx) {
    const home = ctx.accountDrive?.();
    return home && ctx.source?.id === home.id && ctx.path ? ctx.path : null;
}
/** A draft of the account's drive as the code session reads and writes it: each write names the version it replaces. */
function driveFile(drive, path) {
    let version;
    return {
        read: async () => { const f = await drive.read(path); version = f.version ?? null; return dec.decode(f.bytes); },
        write: async next => { const r = await drive.write(path, enc.encode(next), { expect: version }); version = r?.version ?? null; },
    };
}
/** The file this editor opened, written through the pane (its version, its conflicts). */
function editorFile(ctx, file) {
    let text = dec.decode(file.bytes);
    return {
        read: async () => text,
        write: async next => {
            const r = await ctx.save(enc.encode(next), { type: 'text/plain' });
            if (!r?.written) throw Error(l10n('workbench.ui.postal-the-letter-was-not-saved', 'The letter was not saved'));
            text = next;
        },
    };
}

/**
 * Compose a letter or a postcard: To and From as address blocks (an address-book pick, or the fields when they are
 * needed), the options in one row, the text written on the page itself, and one Send button with the price on it.
 * `draft`: { source (its drive), path, io (read, write), cloud? (the path a send names; for a draft: its path) }.
 */
function composeView(root, ctx, draft, afterSend) {
    const card = POSTCARD.test(draft.path);
    const dir = folderOf(draft.path);
    const home = ctx.accountDrive?.() ?? null, ownerId = ctx.workingOrganisation?.() ?? null;
    const sendSource = draft.cloud ?? (home && draft.source?.id === home.id ? draft.path : null);
    let doc = { paragraphs: [] }, session = null, images = [], editing = { to: false, from: false };
    const status = h('div', { class: 'pm-status', 'aria-live': 'polite' });
    const say = (text, tone = 'muted') => put(status, text ? notice(text, tone) : '');
    let names = {}, quote = null, quoting = 0;
    const providerName = id => names[id] ?? id;

    const write = next => {
        const why = session?.refusal(next);
        if (why) { ctx.toast?.(why, true); draw(); return; }
        doc = next;
        session.write(next);
        drawPage();
        askQuote();
    };

    // ── To and From ──
    const toBlock = h('section', { class: 'pm-addr', 'data-side': 'to' }), fromBlock = h('section', { class: 'pm-addr', 'data-side': 'from' });
    const sideName = side => side === 'to' ? l10n('workbench.ui.postal-to', 'To') : l10n('workbench.ui.postal-from', 'From');
    async function contacts() {
        const drive = home;
        if (!drive) return [];
        const list = await drive.list('contacts').catch(() => []);
        const cards = await Promise.all(list.filter(e => /\.vcf$/i.test(e.name)).map(e => drive.read(`contacts/${e.name}`).then(f => vcardRows(dec.decode(f.bytes)), () => [])));
        return cards.flat().map(r => addressFromCard(r)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    }
    const pickContact = async (side, anchor) => {
        const found = await contacts();
        ctx.openMenu?.(anchor, found.length
            ? [{ head: l10n('workbench.ui.postal-address-book', 'Address book') }, ...found.map(a => ({ label: a.name, hint: [a.line1, a.city, a.country].filter(Boolean).join(', '), run: () => { editing[side] = !!Object.keys(addressIssues(a)).length; write({ ...doc, [side]: a }); drawAddresses(); } }))]
            : [{ note: l10n('workbench.ui.postal-no-contact-addresses', 'No contact has a postal address yet. A contact\'s card (contacts/*.vcf) needs an ADR line.') }, { label: l10n('workbench.ui.postal-open-contacts', 'Open contacts'), icon: 'contacts', run: () => ctx.openApp?.('contacts') }]);
    };
    function addressBlock(el, side) {
        const a = doc[side] ?? {}, issues = filled(a) ? addressIssues(a) : {}, open = editing[side] || (filled(a) && Object.keys(issues).length);
        const head = h('div', { class: 'pm-addr-head' },
            h('span', { class: 'pm-addr-label' }, sideName(side)),
            filled(a) && !open ? h('span', { class: 'pm-addr-line selectable' }, oneLine(a)) : !filled(a) && !open ? h('span', { class: 'pm-addr-empty' }, side === 'to' ? l10n('workbench.ui.postal-who-receives-it', 'Who receives it?') : l10n('workbench.ui.postal-your-return-address', 'Your return address')) : h('span', { class: 'pm-addr-line' }),
            h('span', { class: 'pm-addr-tools' },
                side === 'to' ? button([icon('contacts', 14), h('span', {}, l10n('workbench.ui.postal-contacts', 'Contacts'))], e => pickContact(side, e.currentTarget), { class: 'quiet', 'data-pick-contact': side }) : null,
                button(open ? l10n('workbench.ui.postal-done', 'Done') : filled(a) ? l10n('workbench.ui.postal-edit', 'Edit') : l10n('workbench.ui.postal-type-it', 'Type it'), () => { editing[side] = !open; drawAddresses(); }, { class: 'quiet', 'data-edit-address': side })));
        // The fields stay while they are typed in (a redraw would take the focus from the next one): each change
        // updates the issues in place, and "done" draws the block again.
        const showIssues = () => {
            const now = addressIssues(doc[side] ?? {});
            for (const label of fields?.querySelectorAll('[data-field]') ?? []) {
                const k = label.dataset.field, small = label.querySelector('.pm-issue');
                if (now[k]) label.dataset.issue = now[k]; else delete label.dataset.issue;
                small.textContent = now[k] ? issueText(now[k]) : '';
            }
        };
        const fields = open ? h('div', { class: 'pm-addr-fields' }, ...ADDRESS.map(k => h('label', { class: 'pm-field', 'data-field': k, ...(issues[k] ? { 'data-issue': issues[k] } : {}) },
            h('span', {}, fieldName(k)),
            h('input', {
                value: a[k] ?? '', 'aria-label': `${sideName(side)} ${fieldName(k)}`, ...(k === 'country' ? { maxlength: 2, autocapitalize: 'characters' } : {}),
                onChange: e => { const v = e.target.value.trim(); const next = { ...(doc[side] ?? {}) }; if (v) next[k] = k === 'country' ? v.toUpperCase() : v; else delete next[k]; if (k === 'country') e.target.value = next[k] ?? ''; write({ ...doc, [side]: next }); showIssues(); },
            }),
            h('small', { class: 'pm-issue', role: 'alert' }, issues[k] ? issueText(issues[k]) : '')))) : null;
        const saveReturn = side === 'from' && filled(a) && !Object.keys(issues).length && JSON.stringify(setting('postal.returnAddress') ?? null) !== JSON.stringify(a)
            ? button(l10n('workbench.ui.postal-use-as-return-address', 'Use as my return address'), async () => {
                try { await updateSetting(personalLevel(), 'postal.returnAddress', a); ctx.toast?.(l10n('workbench.ui.postal-return-address-saved', 'New letters and postcards start with this return address.')); }
                catch (e) { ctx.toast?.(e.message, true, topUpOf(e)); }
                drawAddresses();
            }, { class: 'quiet pm-save-return' }) : null;
        put(el, head, fields, saveReturn);
    }
    const drawAddresses = () => { addressBlock(toBlock, 'to'); addressBlock(fromBlock, 'from'); };

    // ── options ──
    const options = h('div', { class: 'pm-options' });
    // A card that names no size is 4x6: picking the default again takes the attribute out of the file.
    const sizeField = () => h('label', { class: 'pm-check' }, l10n('workbench.ui.postal-postcard-size', 'Size'), h('select', {
        'aria-label': l10n('workbench.ui.postal-postcard-size', 'Size'),
        onChange: e => { const next = { ...doc }; if (e.target.value === '4x6') delete next.size; else next.size = e.target.value; write(next); },
    }, ...CARD_SIZES.map(s => h('option', { value: s.id, selected: cardSize(doc.size).id === s.id }, l10n('workbench.ui.postal-size-inches', '{size} in', { size: `${s.width} × ${s.height}` })))));
    const drawOptions = () => put(options, ...(card ? [
        sizeField(),
        h('span', { class: 'st-hint' }, l10n('workbench.ui.postal-postcard-options', 'Colour · first class. Lob prints 4x6, 6x9 and 6x11; Click2Mail prints 4.25 x 6 only.')),
    ] : [
        h('label', { class: 'pm-check' }, l10n('workbench.ui.postal-mail-class', 'Mail class'), h('select', { 'aria-label': l10n('workbench.ui.postal-mail-class', 'Mail class'), onChange: e => write({ ...doc, mailClass: e.target.value }) },
            h('option', { value: 'first', selected: (doc.mailClass ?? 'first') === 'first' }, l10n('workbench.ui.postal-first-class', 'First class')),
            h('option', { value: 'standard', selected: doc.mailClass === 'standard' }, l10n('workbench.ui.postal-standard-class', 'Standard')))),
        h('label', { class: 'pm-check' }, checkbox({ checked: !!doc.color, onChange: e => write({ ...doc, color: e.target.checked }) }), l10n('workbench.ui.postal-color', 'Colour')),
        h('label', { class: 'pm-check' }, checkbox({ checked: !!doc.doubleSided, onChange: e => write({ ...doc, doubleSided: e.target.checked }) }), l10n('workbench.ui.postal-double-sided', 'Double-sided')),
    ]));

    // ── the page: the text is written where it is printed ──
    const page = h('div', { class: 'pm-page', 'aria-label': l10n('workbench.ui.postal-preview', 'The printed page') });
    const bodyText = h('textarea', {
        class: 'pm-body-text', 'aria-label': card ? l10n('workbench.ui.postal-message', 'Message') : l10n('workbench.ui.postal-letter-text', 'Letter text'),
        placeholder: card ? l10n('workbench.ui.postal-message-placeholder', 'Write your message. Each line is a paragraph.') : l10n('workbench.ui.postal-letter-placeholder', 'Write your letter here. Each line is a paragraph.'),
        onChange: e => write({ ...doc, paragraphs: e.target.value.split('\n').map(s => s.trim()).filter(Boolean) }),
        onInput: e => { e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; },
    });
    let frontUrl = null, frontOf = null;
    const frontSlot = () => {
        const choose = h('select', { 'aria-label': l10n('workbench.ui.postal-front-image', 'Front image'), onChange: e => { const v = e.target.value; const next = { ...doc }; if (v) next.front = v; else delete next.front; write(next); } },
            h('option', { value: '', selected: !doc.front }, l10n('workbench.ui.postal-no-front-image', 'No front image yet')),
            ...[...new Set([...images, ...(doc.front ? [doc.front] : [])])].map(n => h('option', { value: n, selected: doc.front === n }, n)));
        const upload = h('input', { type: 'file', accept: 'image/jpeg,image/png', class: 'pm-upload-input', 'aria-label': l10n('workbench.ui.postal-upload-a-photo', 'Upload a photo'), onChange: async e => {
            const f = e.target.files?.[0];
            if (!f) return;
            const taken = new Set(images), stem = f.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-') || 'photo', ext = /\.png$/i.test(f.name) ? '.png' : '.jpg';
            let name = `${stem}${ext}`;
            for (let n = 2; taken.has(name); n++) name = `${stem}-${n}${ext}`;
            try { await draft.source.write(dir ? `${dir}/${name}` : name, new Uint8Array(await f.arrayBuffer()), { expect: null }); }
            catch (err) { return ctx.toast?.(err.message, true); }
            images = [...images, name].sort();
            write({ ...doc, front: name });
            drawPage();
        } });
        return h('div', { class: doc.front ? 'pm-front-tools' : 'pm-front-tools pm-front-empty' },
            doc.front ? null : h('p', {}, l10n('workbench.ui.postal-front-hint', 'A JPEG, or a PNG in RGB without transparency. It covers the front, edge to edge.')),
            h('div', { class: 'pm-actions' }, h('label', { class: 'pm-upload' }, icon('upload', 14), h('span', {}, l10n('workbench.ui.postal-upload-a-photo', 'Upload a photo')), upload), images.length ? choose : null));
    };
    const drawPage = () => {
        if (card && doc.front && doc.front !== frontOf && draft.source?.read) {
            const want = doc.front;
            draft.source.read(dir ? `${dir}/${want}` : want).then(r => {
                if (frontUrl) URL.revokeObjectURL(frontUrl);
                frontUrl = URL.createObjectURL(new Blob([r.bytes], { type: imageType(want) }));
                frontOf = want;
                if (doc.front === want) drawPage();
            }, () => { });
        }
        if (document.activeElement !== bodyText) bodyText.value = (doc.paragraphs ?? []).join('\n');
        page.classList.toggle('pm-card', card);
        if (card) { const s = cardSize(doc.size); page.style.setProperty('--pm-card-ratio', `${s.width} / ${s.height}`); }
        put(page, ...printed(doc, { card, front: doc.front && doc.front === frontOf ? frontUrl : null, body: bodyText, frontSlot: card ? frontSlot() : null }));
        requestAnimationFrame(() => { bodyText.style.height = 'auto'; bodyText.style.height = `${bodyText.scrollHeight}px`; });
    };

    // ── the price and Send ──
    const sendButton = button(l10n('workbench.ui.postal-send', 'Send…'), () => openSend(), { class: 'primary pm-send', 'data-operation-open': sendOperation.id, disabled: true });
    const priceNote = h('div', { class: 'pm-price-note', 'aria-live': 'polite' });
    const missing = () => {
        const out = [];
        if (!filled(doc.to) || Object.keys(addressIssues(doc.to)).length) out.push(l10n('workbench.ui.postal-missing-to', 'Who it goes to'));
        if (!filled(doc.from) || Object.keys(addressIssues(doc.from)).length) out.push(l10n('workbench.ui.postal-missing-from', 'Your return address'));
        if (!(doc.paragraphs ?? []).some(p => p.trim())) out.push(card ? l10n('workbench.ui.postal-missing-message', 'A message') : l10n('workbench.ui.postal-missing-text', 'The letter\'s text'));
        if (card && !doc.front) out.push(l10n('workbench.ui.postal-missing-front', 'A front photo'));
        return out;
    };
    const pieceContext = () => ({
        ...words, source: sendSource,
        settled: () => session?.settled(),
        quote: body => post('/postal/quote', ownedBody(ownerId, body)),
        send: body => post('/postal/pieces', ownedBody(ownerId, body)),
        // The one agreement to pay: the price asked for just now, of these values, and what cannot be undone.
        confirm: q => confirmDialog({
            title: card ? l10n('workbench.ui.postal-send-this-postcard-for', 'Send this postcard for {price}?', { price: dollars(q.micros) }) : l10n('workbench.ui.postal-send-this-letter-for', 'Send this letter for {price}?', { price: dollars(q.micros) }),
            body: [l10n('workbench.ui.postal-confirm-body', '{provider} prints it and mails it to {name} ({country}). {price} is charged to your credits now. You can cancel only until it is printed; after that it cannot be undone.', { provider: providerName(q.provider), name: doc.to?.name ?? '', country: q.to?.country ?? doc.to?.country ?? '', price: dollars(q.micros) }), ...(q.confirmed ? [] : [estimate()])].join(' '),
            confirmLabel: l10n('workbench.ui.postal-pay-and-send', 'Pay {price} and send', { price: dollars(q.micros) }),
        }),
    });
    const quoteDetail = q => l10n('workbench.ui.postal-quote-detail', '{provider} · {pages, plural, one {# page} other {# pages}} · to {country}', { provider: providerName(q.provider), pages: q.pages, country: q.to.country });
    const estimate = () => l10n('workbench.ui.postal-this-price-is-an-estimate', 'This price is an estimate: it could not be read on the provider\'s page. You pay what the quote says.');
    // A photo smaller than 300 dpi on the card prints soft; nothing else measures it (the worker counts it while it
    // writes the pages).
    const softFront = q => (q.frontDpi && q.frontDpi < 300
        ? [notice(l10n('workbench.ui.postal-front-prints-soft', 'The front photo is about {dpi} dpi at this size; it prints sharp from 300 dpi.', { dpi: q.frontDpi }), 'warn')]
        : []);
    let quoteTimer = null;
    function askQuote() {
        clearTimeout(quoteTimer);
        const need = missing();
        sendButton.disabled = true;
        quote = null;
        if (!sendSource) return void put(priceNote, notice(l10n('workbench.ui.postal-a-letter-is-sent-from-your-cloud-files', 'A letter is sent from your account\'s cloud files. Save it there to quote and send it.'), 'warn'));
        if (need.length) {
            sendButton.textContent = l10n('workbench.ui.postal-send', 'Send…');
            return void put(priceNote, h('span', { class: 'st-hint' }, l10n('workbench.ui.postal-still-needed', 'Still needed: {list}.', { list: need.join(', ') })));
        }
        put(priceNote, h('span', { class: 'st-hint' }, l10n('workbench.ui.postal-asking-for-a-quote', 'Asking for a quote…')));
        const mine = ++quoting;
        quoteTimer = setTimeout(async () => {
            try {
                const [q, providers] = await Promise.all([quoteOperation.run({}, pieceContext()), postal('/postal/providers').catch(() => [])]);
                if (mine !== quoting) return;
                names = Object.fromEntries(providers.map(p => [p.id, p.name]));
                quote = q;
                sendButton.disabled = false;
                sendButton.textContent = l10n('workbench.ui.postal-send-for', 'Send… {price}', { price: dollars(q.micros) });
                put(priceNote, h('span', { class: 'st-hint' }, quoteDetail(q)), ...(q.confirmed ? [] : [notice(estimate(), 'warn')]), ...softFront(q));
            } catch (e) {
                if (mine !== quoting) return;
                put(priceNote, errorNotice(e, l10n('workbench.ui.postal-cannot-send-reason', 'It cannot be sent like this: {reason}', { reason: e.message })));
            }
        }, 400);
    }

    /**
     * The quote above the send panel's Apply, for the provider its form names now (not set: automatic), with each
     * provider's own price; a provider that cannot mail the piece says why instead of a price.
     */
    const quotes = () => {
        const box = h('div', { class: 'pm-quote', 'aria-live': 'polite' }), c = pieceContext();
        let auto = null, each = [], failed = null, provider;
        const drawQ = () => {
            if (failed) return put(box, notice(failed, 'bad'));
            if (!auto) return put(box, notice(l10n('workbench.ui.postal-asking-for-a-quote', 'Asking for a quote…')));
            const q = provider ? each.find(x => x.provider === provider) : auto;
            const line = (id, label, price) => h('div', { class: 'pm-provider', 'data-provider': id ?? 'automatic', 'aria-current': String(provider === id) }, h('span', {}, label), h('span', { class: 'pm-provider-price' }, price));
            put(box, 
                ...(q.error ? [notice(q.error, 'bad')] : [h('div', { class: 'pm-price' }, dollars(q.micros)), h('div', { class: 'st-hint' }, quoteDetail(q)), ...(q.confirmed ? [] : [notice(estimate(), 'warn')]), ...softFront(q)]),
                h('div', { class: 'pm-providers' },
                    line(undefined, l10n('workbench.ui.postal-provider-automatic', 'Automatic ({provider} first)', { provider: providerName(auto.choices?.[0] ?? auto.provider) }), dollars(auto.micros)),
                    ...(auto.choices ?? []).map(id => { const x = each.find(e => e.provider === id); return line(id, providerName(id), x.error ?? dollars(x.micros)); })));
        };
        (async () => {
            drawQ();
            try {
                const a = await quoteOperation.run({}, c);
                each = await Promise.all(POSTAL_PROVIDERS.map(id => id === a.provider ? a : quoteOperation.run({ provider: id }, c).catch(e => ({ provider: id, error: e.message }))));
                auto = a;
            } catch (e) { failed = e.message; }
            drawQ();
        })();
        return { box, aside(params) { if (provider !== params?.provider) { provider = params?.provider; drawQ(); } return box; } };
    };
    let sendPanel = null;
    async function openSend() {
        if (!sendSource) return;
        await session?.settled();
        say('');
        const shown = quotes();
        sendPanel = await openOperation(paneOf(root), sendOperation, pieceContext(), {
            messages: POSTAL_MESSAGES, anchor: sendButton, applyLabel: l10n('workbench.ui.postal-continue', 'Continue…'), aside: params => shown.aside(params),
            onDone: sent => {
                // No piece in the answer: nothing to follow. A piece whose state is unknown is followed and says so.
                if (!sent.piece) return say(unknownOutcome(sent), 'bad');
                if (sent.error && sent.state !== 'unknown') ctx.toast?.(l10n('workbench.ui.postal-not-sent-reason', 'Not sent: {reason}', { reason: sent.records?.at(-1)?.reason ?? sent.error }), true);
                else ctx.toast?.(sent.state === 'unknown' ? unknownOutcome({ reason: sent.records?.at(-1)?.reason ?? sent.error }) : card ? l10n('workbench.ui.postal-sent-postcard', 'Sent. Your postcard is {state}.', { state: inLine(stateName(sent.state)) }) : l10n('workbench.ui.postal-sent', 'Sent. Your letter is {state}.', { state: inLine(stateName(sent.state)) }), sent.state === 'unknown');
                afterSend(sent.piece);
            },
        });
    }

    const title = h('h2', {}, card ? l10n('workbench.ui.postal-new-postcard-title', 'Postcard') : l10n('workbench.ui.postal-new-letter-title', 'Letter'));
    function draw() { drawAddresses(); drawOptions(); drawPage(); askQuote(); }
    put(root, h('div', { class: 'pm-compose' },
        h('header', { class: 'pm-head' }, title, h('span', { class: 'pm-draft-name st-hint', title: draft.path }, draft.path.split('/').pop())),
        toBlock, fromBlock, options, page,
        h('div', { class: 'pm-send-row' }, sendButton, priceNote), status));

    let stopped = false;
    (async () => {
        const m = await codeDocuments();
        session = m.documentSession(draft.path, draft.io, { shown: () => doc, onRefused: reason => ctx.toast?.(reason, true), onProblem: message => { if (message) say(message, 'bad'); } });
        if (card && draft.source?.list) images = (await draft.source.list(dir).catch(() => [])).filter(e => e.kind !== 'directory' && IMAGE.test(e.name)).map(e => e.name).sort();
        doc = await session.open() ?? { paragraphs: [] };
        doc = { ...doc, paragraphs: doc.paragraphs ?? [] };
        if (stopped) return;
        // A new piece starts with the person's return address and printing choice (settings → apps → postal mail).
        const start = {};
        const returnAddress = setting('postal.returnAddress');
        if (!filled(doc.from) && returnAddress) start.from = returnAddress;
        if (!card && doc.doubleSided === undefined && setting('postal.doubleSided')) start.doubleSided = true;
        if (Object.keys(start).length) write({ ...doc, ...start });
        editing = { to: false, from: false };
        draw();
        if (!filled(doc.to)) toBlock.querySelector('[data-pick-contact]')?.focus();
    })().catch(e => say(e.message, 'bad'));
    return () => { stopped = true; clearTimeout(quoteTimer); sendPanel?.close?.(); if (frontUrl) URL.revokeObjectURL(frontUrl); };
}

/** The shell app `postal` (app.js): the account's paper mail with no file chosen. */
export async function mountMailbox(container, ctx) {
    await ensureEditorStyles();
    const root = h('div', { class: 'ev ev-postal' });
    container.append(root);
    return mountPostal(root, ctx, null);
}

export default {
    id: 'postal', name: 'Postal mail', icon: 'mail', extensions: [], match: path => PIECE.test(String(path ?? '')), defaults: true, capabilities: { edit: true }, keepAlive: true,
    settings: { app: 'postal' },
    /**
     * The printed piece as the pane draws it (docs/suggestions.md § previews): a letter's page from its top (the
     * address zone and the first paragraphs), a postcard's front: its front image, or the blank front (the card's shape,
     * empty) until one is chosen.
     */
    async preview(file, ctx) {
        const card = POSTCARD.test(file.name), m = await codeDocuments();
        const run = await m.runCodeDocument(file.path || file.name, dec.decode(file.bytes));
        const doc = { paragraphs: [], ...(run.doc ?? {}) };
        const image = card && doc.front ? await ctx.read(doc.front) : null;
        const front = image ? await dataUrl(image.bytes, imageType(doc.front)) : null;
        const page = h('div', { class: card ? 'pm-page pm-card' : 'pm-page' }, ...(card ? printed(doc, { card, front }).slice(0, 1) : printed(doc, { card })));
        const shape = cardSize(doc.size);
        const size = card ? { width: shape.width * 72, height: shape.height * 72 } : LETTER;
        // The card's edge is drawn inside it: a blank front is the card's shape on the backdrop, in either theme.
        const html = `<style>${await printedCss()}\n.pm-page { width: ${size.width}px; height: ${size.height}px; box-sizing: border-box; box-shadow: none; }\n.pm-card-front, .pm-card-back { height: 100%; box-shadow: inset 0 0 0 1px rgb(0 0 0 / .14); }</style>${new XMLSerializer().serializeToString(page)}`;
        return htmlPage(html, { width: ctx.width, height: ctx.height, pageWidth: size.width, pageHeight: size.height, crop: card ? 'fit' : 'top', backdrop: palette(ctx.theme).bg, pad: 10 });
    },
    mount(container, file, ctx) {
        return mountPostal(container, ctx, file);
    },
};
