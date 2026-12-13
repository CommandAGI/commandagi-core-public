/**
 * Phone (docs/phone.md): an editor over a conversation file, `phone/<line e164>/<correspondent e164>.jsonl` in the
 * account's drive, like the mailbox viewer over an `.mbox`. It shows the file's records (each text and call with only
 * the state its status records said) and sends through the platform's `/phone-lines` API, which records each action
 * in the file before the provider is asked. It reads what is new with `?after=` when the platform says the file
 * changed (the file's live channel, `ctx.watch`), never on a timer.
 *
 * With no file (a new tab's "new phone conversation"), it shows the account's lines: why one cannot text now and what
 * to do, its conversations (each opens its file by address), a new conversation, getting a number (with the exact
 * charge before the purchase), a line's settings (label, a forward-to number proved by a code, the realtime agent that
 * answers its calls, the agents that may use it under a phone grant, release) and the way to the A2P registration in
 * settings. A refusal is shown with its reason; nothing is retried.
 *
 * Its forms with parameters are declared operations (domain/world/phone-operations.js), drawn from their declarations
 * (op-panel.js): a new text and a phone grant open a panel; the number search, the line's settings and the forward-to
 * code and the answering agent are the form of their page. Buying a number and releasing one are not operations: each keeps its own
 * confirmation (the charge; the typed number).
 */
import { h, notice, markLoading, tool } from '../dom.js';
import { refusalNotice } from '../top-up.js';
import { foldConversation } from './phone-records.js';
import { l10n, label as message } from '../i18n.js';
import { openOperation, operationForm, paneOf } from '../op-panel.js';
import { MEDIA_MAX, PHONE_ROOT, PHONE_MESSAGES, sendTextOperation, searchNumbersOperation, updateLineOperation, confirmForwardToOperation, grantLineOperation, useLineOperation, answerLineOperation, answeringAgent } from '../../../domain/world/phone-operations.js';

const CONVERSATION = /(^|\/)phone\/(\+\d{7,15})\/(\+\d{7,15})\.jsonl$/;

/** A refusal from the platform: `code` is the API's `error`, `detail` its words, `body` the whole answer. */
class Refusal extends Error {
    constructor(status, code, detail, body) { super(detail || code); this.status = status; this.code = code; this.body = body; }
}
/** One call to the platform API (`<api>/v1<path>`) through this page's platform door. Never retries. */
async function api(path, { method = 'GET', body, headers } = {}) {
    const base = globalThis.__COMMANDAGI_API_URL ?? `${location.origin}/platform`;
    const r = await fetch(`${base}/v1${path}`, { method, cache: 'no-store', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data = null;
    try {
        data = text ? JSON.parse(text) : null;
    }
    catch { }
    if (!r.ok)
        throw new Refusal(r.status, data?.error ?? `http_${r.status}`, data?.detail ?? data?.message ?? data?.reason ?? (data ? '' : text.slice(0, 300)), data);
    return data ?? {};
}
const enc = encodeURIComponent;
const usd = (micros, digits = 2) => `$${(Number(micros) / 1e6).toFixed(digits)}`;
/** A record's moment as a messages app says it: the date and the minute (the record keeps the millisecond). */
const when = at => { const d = new Date(at); return Number.isNaN(d.getTime()) ? String(at ?? '') : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); };
const tel = v => String(v ?? '').replace(/[\s().-]/g, '');

// ── words ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const lineStateLabel = s => ({
    pending_carrier: l10n('workbench.ui.phone-state-pending-carrier', 'Waiting for the carrier'),
    active: l10n('workbench.ui.phone-state-active', 'Active'),
    suspended: l10n('workbench.ui.phone-state-suspended', 'Suspended'),
    porting_out: l10n('workbench.ui.phone-state-porting-out', 'Porting out'),
    released: l10n('workbench.ui.phone-state-released', 'Released')
})[s] ?? s;
const recordStateLabel = s => ({
    none: l10n('workbench.ui.phone-no-status-yet', 'No status yet'),
    received: l10n('workbench.ui.phone-received', 'Received'),
    queued: l10n('workbench.ui.phone-queued', 'Queued'),
    sending: l10n('workbench.ui.phone-sending', 'Sending'),
    sent: l10n('workbench.ui.phone-sent-not-confirmed', 'Sent (delivery not confirmed)'),
    delivered: l10n('workbench.ui.phone-delivered', 'Delivered'),
    undelivered: l10n('workbench.ui.phone-undelivered', 'Not delivered'),
    failed: l10n('workbench.ui.phone-failed', 'Failed'),
    unknown: l10n('workbench.ui.phone-state-unknown', 'State unknown'),
    forwarded: l10n('workbench.ui.phone-call-forwarded', 'Forwarded'),
    ringing: l10n('workbench.ui.phone-call-ringing', 'Ringing'),
    'in-progress': l10n('workbench.ui.phone-call-in-progress', 'In progress'),
    completed: l10n('workbench.ui.phone-call-completed', 'Ended'),
    busy: l10n('workbench.ui.phone-call-busy', 'Busy'),
    'no-answer': l10n('workbench.ui.phone-call-no-answer', 'No answer'),
    canceled: l10n('workbench.ui.phone-call-canceled', 'Canceled')
})[s] ?? s;
/** Why a line cannot carry texts now, and what to do. */
function unavailable(reason) {
    switch (reason) {
        case 'brand_not_verified': return l10n('workbench.ui.phone-brand-not-verified-do', 'Your business identity (brand) is not verified. Register it in settings → account → phone registration.');
        case 'campaign_not_verified': return l10n('workbench.ui.phone-campaign-not-verified-do', 'Your campaign (use case) is not verified. Register one in settings → account → phone registration.');
        case 'device_disconnected': return l10n('workbench.ui.phone-device-disconnected-do', 'The phone that carries this number is not connected. Turn it on and connect it to your account.');
        case 'line_not_carrying': return l10n('workbench.ui.phone-line-not-carrying-do', 'The carrier has not finished setting up this number. This can take some minutes.');
        case 'line_released': return l10n('workbench.ui.phone-state-released', 'Released');
        default: return l10n('workbench.ui.phone-line-unavailable-reason', 'This line is not available: {reason}.', { reason: String(reason ?? 'unknown') });
    }
}
/** A send whose outcome nobody knows: it is never called a failure, and never sent again by the editor. */
const outcomeUnknown = () => l10n('workbench.ui.phone-outcome-unknown', 'The provider did not answer, so it is not known whether this went out. It is recorded as unknown and is not retried. Read the conversation before you send again.');
/** A refusal in words: what the platform said, and what to do. */
function refusalText(e) {
    const code = e?.code ?? '';
    const say = {
        named_principal_required: l10n('workbench.ui.phone-named-principal-required', 'A program\'s token cannot do this. Sign in with your own key, or your agent\'s.'),
        recipient_opted_out: l10n('workbench.ui.phone-recipient-opted-out', 'This person replied STOP. You cannot text them until they reply START.'),
        no_bridge_number: l10n('workbench.ui.phone-no-bridge-number-proved', 'There is no number to ring first. Set a forward-to number in the line settings and confirm it with the code sent to it.'),
        bridge_not_allowed: l10n('workbench.ui.phone-bridge-not-allowed', 'A call rings the line\'s confirmed forward-to number first, never another number.'),
        carrier_not_configured: l10n('workbench.ui.phone-provider-not-configured-refusal', 'The phone provider is not configured on this platform. The platform operator must add its account.'),
        insufficient_credits: l10n('workbench.ui.phone-insufficient-credits', 'Your credits do not cover this, so nothing was sent. Add credits in settings → account → billing.'),
        grant_required: l10n('workbench.ui.phone-grant-required', 'This agent has no phone grant that covers this. The line\'s owner gives one in the line settings. {detail}', { detail: e?.message ?? '' }),
        grant_bound_reached: l10n('workbench.ui.phone-grant-bound-reached', 'The phone grant\'s limit for today is used.'),
        no_price: l10n('workbench.ui.phone-no-price', 'There is no price for this yet (only US numbers and +1 destinations are sold), so it is refused. {detail}', { detail: e?.message ?? '' }),
        provider_required: l10n('workbench.ui.phone-provider-required', 'Two providers are configured. Choose one, or set phone.provider in your settings.'),
        step_up_required: l10n('workbench.ui.phone-step-up-required', 'The platform asks you to confirm who you are before this. Sign in again and retry.'),
        price_changed: l10n('workbench.ui.phone-price-changed', 'The price went up to {now} since you saw it, so nothing was bought or charged. Search again to see the price now.', { now: usd(e?.body?.now ?? 0) }),
        code_mismatch: l10n('workbench.ui.phone-code-mismatch', 'That code is not correct. Type the code from the text again.'),
        verification_expired: l10n('workbench.ui.phone-verification-expired', 'The code expired. Save the number again to get a new code.'),
        too_many_attempts: l10n('workbench.ui.phone-too-many-attempts', 'Too many codes were asked for or typed wrong for this number. Wait ten minutes, then save the number again.'),
        no_pending_verification: l10n('workbench.ui.phone-no-pending-verification', 'No code is waiting for this number. Save the number again to get a code.'),
        number_cannot_receive: l10n('workbench.ui.phone-number-cannot-receive', 'No code could go to this number: {detail}. Use a mobile number that receives texts.', { detail: e?.message ?? '' }),
        verification_refused: l10n('workbench.ui.phone-verification-refused', 'The provider did not send a code: {detail}. Nothing was charged.', { detail: e?.message ?? '' }),
        not_a_phone: l10n('workbench.ui.phone-not-a-phone', 'That device is not a phone.'),
        not_your_device: l10n('workbench.ui.phone-not-your-device', 'That phone does not belong to this account.'),
        no_such_device: l10n('workbench.ui.phone-no-such-device', 'That phone is not known to the platform.'),
        provider_outcome_unknown: outcomeUnknown()
    }[code];
    if (say)
        return say;
    if (code === 'brand_not_verified' || code === 'campaign_not_verified' || code === 'device_disconnected' || code === 'line_not_carrying')
        return unavailable(code);
    return l10n('workbench.ui.phone-refused', 'Refused ({code}): {message}', { code: code || String(e?.status ?? ''), message: e?.message ?? String(e) });
}
const capabilityLabel = c => ({ sms: 'SMS', mms: 'MMS', voice: l10n('workbench.ui.phone-voice', 'Voice') })[c] ?? c;

// ── small parts ─────────────────────────────────────────────────────────────────────────────────────────────────────
const input = (attrs = {}) => h('input', { class: 'ph-input', ...attrs });
const act = (label, onClick, attrs = {}) => h('button', { type: 'button', class: 'ph-btn', onClick, ...attrs }, label);
/** A refusal's notice; one for credits carries its top-up as a button (docs/billing.md § a refusal offers a top-up). */
export const refusedNotice = e => refusalNotice(refusalText(e), e?.body?.topUp, 'bad', { className: 'ph-btn' });
const bad = (e, where) => where.replaceChildren(refusedNotice(e));

// ── one conversation (a file) ───────────────────────────────────────────────────────────────────────────────────────
/** Who sent an outgoing record, as its reader says it: the page's own account is "you"; another principal by its id. */
const byLabel = (by, me) => by === me ? l10n('workbench.ui.phone-by-you', 'By you') : l10n('workbench.ui.phone-by', 'By {who}', { who: by });
/** A sent file's name; the line's contact card (cards/<its hash>.vcf, docs/phone.md § the contact card) is said as one. */
const mediaLabel = ref => /(^|\/)cards\/[^/]+\.vcf$/i.test(ref) ? l10n('workbench.ui.phone-contact-card', 'Contact card') : ref.split('/').pop();
function recordRow(r, ctx, me = null) {
    if (r.kind === 'opt-out' || r.kind === 'opt-in')
        return h('li', { class: 'ph-note' }, `${when(r.at)} · `, r.kind === 'opt-out' ? l10n('workbench.ui.phone-opted-out', 'Opted out (replied STOP)') : l10n('workbench.ui.phone-opted-in', 'Opted in again (replied START)'));
    const out = r.direction === 'out';
    const content = r.kind === 'call'
        ? (out ? l10n('workbench.ui.phone-outgoing-call', 'Outgoing call') : l10n('workbench.ui.phone-incoming-call', 'Incoming call')) + (r.duration !== undefined ? ` · ${l10n('workbench.ui.phone-seconds', '{count} s', { count: r.duration })}` : '')
        : r.body ?? '';
    const media = (r.media ?? []).map(ref => h('button', { type: 'button', class: 'ph-media', title: ref, onClick: () => ctx.openFile?.(ref) }, mediaLabel(ref)));
    return h('li', { class: `ph-rec ${out ? 'out' : 'in'}`, 'data-record-state': r.state ?? '', 'data-record': r.id },
        h('div', { class: 'ph-bubble' },
            h('div', { class: 'ph-body selectable' }, content),
            media.length ? h('div', { class: 'ph-medias' }, ...media) : null,
            h('div', { class: 'ph-meta' }, when(r.at), r.by && out ? ` · ${byLabel(r.by, me)}` : '', r.state ? ' · ' : '', r.state ? h('span', { class: `ph-state ${r.state}` }, recordStateLabel(r.state)) : null, r.reason ? ` (${r.reason})` : '')));
}

function mountConversation(container, file, ctx, lineE164, correspondent) {
    let records = parse(new TextDecoder().decode(file.bytes)), line = null, stopWatch = null, alive = true, picked = [], me = null;
    const list = h('ol', { class: 'ph-records', 'data-phone-records': '' }), status = h('div', { class: 'ph-status', role: 'status' });
    const body = h('textarea', { class: 'ph-input ph-compose-body', maxLength: 1600, placeholder: l10n('workbench.ui.phone-text-message', 'Text message'), 'aria-label': l10n('workbench.ui.phone-text-message', 'Text message') });
    // MMS media: files chosen in the browser's file dialog, kept in the drive beside the conversation when the text is sent.
    const chips = h('ul', { class: 'ph-chips', 'data-phone-picked': '' });
    const drawPicked = () => chips.replaceChildren(...picked.map((f, n) => h('li', { class: 'ph-chip', 'data-picked': f.name }, h('span', {}, f.name), tool('x', l10n('workbench.ui.phone-remove-file', 'Do not attach {name}', { name: f.name }), () => { picked = picked.filter((_, k) => k !== n); drawPicked(); }))));
    const chooser = h('input', { type: 'file', multiple: true, hidden: true, 'data-phone-attach-input': '', 'aria-label': l10n('workbench.ui.phone-attach-files', 'Attach files'), onChange: () => { picked = [...picked, ...chooser.files].slice(0, MEDIA_MAX); chooser.value = ''; drawPicked(); } });
    const attach = tool('paperclip', l10n('workbench.ui.phone-attach-files', 'Attach files'), () => chooser.click(), { 'data-phone-attach': '', title: l10n('workbench.ui.phone-attach-files-detail', 'Pick files to send with this text (an MMS). Each is kept in your drive beside this conversation.') });
    // Where a sent file lives: beside the conversation file, as the files that arrive do (docs/phone.md § media).
    const keptAt = name => `${String(ctx.path).replace(/\.jsonl$/, '')}/${name}`;
    const driveRef = at => at.slice(at.lastIndexOf('phone/'));
    const upload = async () => {
        const refs = [], stamp = Date.now();
        for (const [n, f] of picked.entries()) {
            const at = keptAt(`out-${stamp}-${n + 1}-${f.name.replace(/[^\w.-]+/g, '-')}`);
            await ctx.source.write(at, new Uint8Array(await f.arrayBuffer()), { expect: null });
            refs.push(driveRef(at));
        }
        return refs;
    };
    const draw = () => {
        const rows = foldConversation(records);
        list.replaceChildren(...(rows.length ? rows.map(r => recordRow(r, ctx, me)) : [h('li', { class: 'ph-note' }, l10n('workbench.ui.phone-no-records', 'Nothing yet. Send a text or start a call.'))]));
        list.scrollTop = list.scrollHeight;
    };
    const readNew = async () => {
        if (!line)
            return;
        const last = records.at(-1)?.id;
        try {
            const { records: more = [] } = await api(`/phone-lines/${enc(line.id)}/conversations/${enc(correspondent)}${last ? `?after=${enc(last)}` : ''}`);
            if (more.length && alive) {
                records = [...records, ...more.filter(m => !records.some(r => r.id === m.id))];
                draw();
            }
        }
        catch { }
    };
    const send = async () => {
        const text = body.value;
        if (!line || (!text.trim() && !picked.length))
            return;
        status.replaceChildren(l10n('workbench.ui.phone-sending', 'Sending'));
        try {
            const paths = await upload();
            await api(`/phone-lines/${enc(line.id)}/messages`, { method: 'POST', body: { to: correspondent, body: text, ...(paths.length ? { media: paths } : {}) } });
            body.value = '';
            picked = [];
            drawPicked();
            status.replaceChildren();
        }
        catch (e) {
            bad(e, status);
        }
        await readNew();
    };
    const call = async () => {
        if (!line)
            return;
        status.replaceChildren(l10n('workbench.ui.phone-calling', 'Calling…'));
        try {
            await api(`/phone-lines/${enc(line.id)}/calls`, { method: 'POST', body: { to: correspondent } });
            status.replaceChildren(l10n('workbench.ui.phone-call-asked', 'The provider took the call request. Your phone rings first; the call state below says what happened.'));
        }
        catch (e) {
            bad(e, status);
        }
        await readNew();
    };
    const head = h('div', { class: 'ph-head' }, h('b', { class: 'ph-num' }, correspondent), h('span', { class: 'ph-sub' }, l10n('workbench.ui.phone-from-line', 'From {number}', { number: lineE164 })));
    const compose = h('form', { class: 'ph-compose', 'data-phone-compose': '', onSubmit: e => { e.preventDefault(); void send(); } }, body, chips, chooser, h('div', { class: 'ph-row' }, attach, h('button', { type: 'submit', class: 'ph-btn primary' }, l10n('workbench.ui.phone-send', 'Send')), act(l10n('workbench.ui.phone-call-button', 'Call'), () => void call(), { 'data-phone-call': '' })));
    container.append(h('div', { class: 'ph' }, head, status, list, compose));
    draw();
    void (async () => {
        try {
            const [{ owned = [], granted = [] }, who] = await Promise.all([api('/phone-lines'), api('/me').catch(() => null)]);
            line = [...owned, ...granted].find(l => l.e164 === lineE164) ?? null;
            if (who?.id) {
                me = `acct:user:${who.id}`;
                draw();
            }
            if (!line)
                status.replaceChildren(notice(l10n('workbench.ui.phone-no-such-line', 'This account has no line {id}.', { id: lineE164 }), 'bad'));
            else if (line.availability && !line.availability.ok)
                status.replaceChildren(notice(unavailable(line.availability.reason), 'warn'));
            await readNew();
            // The platform tells the page when anything wrote this file (a text arriving, a status): read what is new then.
            if (alive && typeof ctx.watch === 'function')
                stopWatch = ctx.watch(() => void readNew());
        }
        catch (e) {
            bad(e, status);
        }
    })();
    return () => { alive = false; stopWatch?.(); };
}

function parse(text) {
    const out = [];
    for (const line of text.split('\n'))
        try {
            const r = line.trim() ? JSON.parse(line) : null;
            if (r && typeof r.id === 'string' && typeof r.kind === 'string')
                out.push(r);
        }
        catch { /* a torn last line is not a record */ }
    return out;
}

// ── the account's lines (no file) ───────────────────────────────────────────────────────────────────────────────────
function mountLines(container, ctx) {
    const root = h('div', { class: 'ph ph-home' });
    container.append(root);
    /** Whose lines this pane shows: '' is the caller's own account, else an organisation's id the caller belongs to
     *  (docs/phone.md § the phone editor). Every read and purchase names it, so a member works an org's lines here. */
    let scope = '', orgs = [];
    const scoped = path => (scope ? `${path}${path.includes('?') ? '&' : '?'}ownerId=${enc(scope)}` : path);
    const scopeSelect = () => {
        const select = h('select', { class: 'ph-input ph-scope', 'data-phone-scope': '', 'aria-label': l10n('workbench.ui.phone-scope-label', 'Whose lines'), onChange: e => {
                scope = e.currentTarget.value;
                void home();
            } }, h('option', { value: '' }, l10n('workbench.ui.phone-scope-mine', 'Your own lines')), ...orgs.map(o => h('option', { value: o.id }, o.name)));
        select.value = scope;
        return select;
    };
    const openSettings = () => ctx.services?.openRoute ? ctx.services.openRoute('/app/settings?tab=apps&app=phones') : ctx.toast?.(l10n('workbench.ui.phone-registration-in-settings', 'The registration is in settings → account → phone registration.'));
    const show = (...nodes) => root.replaceChildren(h('div', { class: 'ph-bar' }, h('b', {}, l10n('workbench.ui.phone', 'Phone')), h('span', { class: 'ph-sub' }, l10n('workbench.ui.phone-subtitle', 'Phone lines of your account, for calls and texts of your business. Not for advertising.')), scopeSelect(), h('span', { class: 'ph-grow' }), act(l10n('workbench.ui.phone-your-lines', 'Your lines'), () => void home(), { 'data-phone-home': '' }), act(l10n('workbench.ui.phone-get-a-number', 'Get a number'), () => void getNumber(), { 'data-phone-get': '' }), tool('phone', l10n('workbench.ui.phone-claim-own-number', 'Claim your own number'), () => void claimNumber(), { 'data-phone-claim': '', title: l10n('workbench.ui.phone-claim-own-number-detail', 'Use the number of a phone you have connected. A code goes to it, and you type it back.') }), act(l10n('workbench.ui.phone-registration', 'Registration'), openSettings, { 'data-phone-registration': '' })), ...nodes);

    /** What an operation of a line runs with (phone-operations.js): the line, the platform's door, a refusal's words. */
    const opCtx = line => ({ line, api, explain: refusalText, say: (key, english) => message(`${PHONE_ROOT}.errors.${key}`, english) });
    const panels = new Map();
    /** The panel of an operation for one line. A pane holds one panel per operation: one open for another line closes first, so no text or grant goes to the line a person is not looking at. */
    async function panel(op, line, anchor, options) {
        const had = panels.get(op.id);
        if (had && had.line !== line.id)
            had.handle.close();
        panels.set(op.id, { line: line.id, handle: await openOperation(paneOf(root), op, opCtx(line), { messages: PHONE_MESSAGES, anchor, ...options }) });
    }

    /** The account's lines, under `said` (what the last act left to say: a send whose outcome is unknown). */
    async function home(...said) {
        show(markLoading(null, { ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
        let lines, providers;
        try {
            const [list, listProviders, mine] = await Promise.all([api(scoped('/phone-lines')), api('/phone-lines/providers'), api('/me/orgs').catch(() => ({ orgs: [] }))]);
            orgs = mine.orgs ?? [];
            if (scope && !orgs.some(o => o.id === scope))
                scope = '';
            [lines, providers] = [list, listProviders];
        }
        catch (e) {
            return show(notice(e.status === 401 ? l10n('workbench.ui.phone-lines-need-an-account', 'Phone lines belong to a signed-in account. Sign in to get a number, register it, call and text.') : refusalText(e), 'bad'));
        }
        const configured = (providers ?? []).filter(p => p.configured);
        const row = (line, owned) => h('li', { class: 'ph-line', 'data-line': line.e164 },
            h('div', { class: 'ph-line-head' }, h('b', { class: 'ph-num' }, line.e164), line.label ? h('span', {}, line.label) : null, h('span', { class: `ph-state ${line.state}` }, lineStateLabel(line.state))),
            h('div', { class: 'ph-sub' }, [line.provider, ...(line.capabilities ?? []).map(capabilityLabel), line.forwardTo ? l10n('workbench.ui.phone-forwards-to', 'Calls ring {number}', { number: line.forwardTo }) : null].filter(Boolean).join(' · ')),
            line.availability?.ok ? h('div', { class: 'ph-good' }, l10n('workbench.ui.phone-ready-to-use', 'Ready to call and text')) : line.availability ? h('div', { class: 'ph-warn' }, unavailable(line.availability.reason)) : null,
            h('div', { class: 'ph-row' }, act(l10n('workbench.ui.phone-conversations', 'Conversations'), () => void conversations(line)), act(l10n('workbench.ui.phone-new-text', 'New text'), e => void newText(line, e.currentTarget), { 'data-phone-new-text': line.e164, 'data-operation-open': sendTextOperation.id }), owned ? act(l10n('workbench.ui.phone-line-settings', 'Line settings'), () => void settings(line), { 'data-phone-settings': line.e164 }) : null));
        show(...[
            ...said,
            configured.length ? null : notice(l10n('workbench.ui.phone-no-provider-configured-any', 'No phone provider is configured on this platform, so you cannot get a number now. The platform operator must add a provider account.'), 'warn'),
            h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-your-lines', 'Your lines')),
            lines.owned?.length ? h('ul', { class: 'ph-lines', 'data-phone-lines': 'owned' }, ...lines.owned.map(l => row(l, true))) : h('p', { class: 'ph-note', 'data-phone-empty': '' }, l10n('workbench.ui.phone-no-lines-yet', 'This account has no phone lines yet. Get a number to call and text from it.')),
            lines.granted?.length ? h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-lines-you-may-use', 'Lines you may use')) : null,
            lines.granted?.length ? h('ul', { class: 'ph-lines', 'data-phone-lines': 'granted' }, ...lines.granted.map(l => row(l, false))) : null
        ].filter(Boolean));
    }

    async function conversations(line) {
        show(markLoading(null, { ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
        try {
            const { conversations: list = [] } = await api(`/phone-lines/${enc(line.id)}/conversations`);
            show(h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-conversations-of', 'Conversations of {number}', { number: line.e164 })),
                list.length ? h('ul', { class: 'ph-lines', 'data-phone-conversations': '' }, ...list.map(c => h('li', { class: 'ph-line' },
                    h('button', { type: 'button', class: 'ph-open', 'data-correspondent': c.correspondent, onClick: () => ctx.openFile?.(c.address) },
                        h('b', { class: 'ph-num' }, c.correspondent),
                        h('span', { class: 'ph-sub' }, `${c.last?.direction === 'in' ? '←' : '→'} ${c.last?.kind === 'call' ? l10n('workbench.ui.phone-call', 'Call') : c.last?.body ?? ''}`),
                        c.optedOut ? h('span', { class: 'ph-warn' }, l10n('workbench.ui.phone-opted-out', 'Opted out (replied STOP)')) : null,
                        h('span', { class: 'ph-sub' }, `${when(c.last?.at)} · ${l10n('workbench.ui.phone-record-count', '{count, plural, one {# record} other {# records}}', { count: c.count ?? 0 })}`))))) : h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-no-conversations', 'No calls or texts on this line yet.')));
        }
        catch (e) {
            show(refusedNotice(e));
        }
    }

    function newText(line, anchor) {
        return panel(sendTextOperation, line, anchor, {
            aside: () => h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-new-text-from', 'New text from {number}', { number: line.e164 })),
            onDone: result => {
                const file = `${line.folder}/${result.to}.jsonl`;
                if (result.outcome === 'unknown')
                    return void home(notice(outcomeUnknown(), 'warn'), h('div', { class: 'ph-row' }, act(l10n('workbench.ui.phone-open-conversation', 'Open the conversation with {number}', { number: result.to }), () => ctx.openFile?.(file), { 'data-phone-unknown': result.to })));
                ctx.openFile?.(file);
                void home();
            }
        });
    }

    async function getNumber() {
        let providers = [];
        try {
            providers = await api('/phone-lines/providers');
        }
        catch (e) {
            return show(refusedNotice(e));
        }
        const configured = providers.filter(p => p.configured);
        const found = h('div', { 'data-phone-available': '' });
        const drawFound = res => found.replaceChildren(
            res.usage ? h('p', { class: 'ph-note', 'data-phone-usage': '' }, l10n('workbench.ui.phone-usage-rates', 'Use is charged on your credits at the provider\'s price: {sms} a text segment, {mms} an MMS, {call} a minute of a call (two legs), {inbound} a text received.', { sms: usd(res.usage.smsSegmentOutbound, 4), mms: usd(res.usage.mmsOutbound, 4), call: usd(res.usage.callMinuteBridge, 4), inbound: usd(res.usage.smsSegmentInbound, 4) })) : null,
            res.numbers.length ? h('ul', { class: 'ph-lines' }, ...res.numbers.map(n => h('li', { class: 'ph-line', 'data-number': n.e164 },
                h('div', { class: 'ph-line-head' }, h('b', { class: 'ph-num' }, n.e164), h('span', { class: 'ph-sub' }, [n.locality, n.region, ...(n.capabilities ?? []).map(capabilityLabel)].filter(Boolean).join(' · '))),
                n.quote ? h('div', { class: 'ph-quote', 'data-quote': '' }, l10n('workbench.ui.phone-number-quote', '{now} now (one-time and the first month), then {monthly} a month', { now: usd(n.quote.now), monthly: usd(n.quote.monthly) })) : h('div', { class: 'ph-warn' }, l10n('workbench.ui.phone-no-price-number', 'No price for this number: it cannot be bought here.')),
                n.quote ? act(l10n('workbench.ui.phone-buy-this-number', 'Buy this number'), () => void buy(res, n), { class: 'ph-btn primary', 'data-buy': n.e164 }) : null)))
                : h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-no-numbers-found', 'The provider has no numbers that match. Try another area code.')));
        // Buying is not an operation: it spends money, so it is this button and its confirmation with the exact charge.
        const buy = async (res, n) => {
            const ok = await ctx.services.confirm({ title: l10n('workbench.ui.phone-buy-number-question', 'Buy {number}?', { number: n.e164 }), body: l10n('workbench.ui.phone-buy-charge', 'Your credits are charged {now} now (one-time and the first month), then {monthly} at the start of each month until you release the number. A month your credits cannot pay suspends the line. To send texts, you must also register a brand and a campaign.', { now: usd(n.quote.now), monthly: usd(n.quote.monthly) }), confirmLabel: l10n('workbench.ui.phone-buy-for', 'Buy for {now}', { now: usd(n.quote.now) }) });
            if (!ok)
                return;
            found.replaceChildren(notice(l10n('workbench.ui.phone-buying', 'Buying…')));
            try {
                // The charge the person confirmed: the route refuses a higher one (price_changed).
                await api('/phone-lines', { method: 'POST', body: { e164: n.e164, country: res.country, provider: res.provider, quote: n.quote.now, ...(scope ? { ownerId: scope } : {}) } });
                void home();
            }
            catch (e) {
                bad(e, found);
            }
        };
        // A search that starts takes away what the search before it found.
        const searching = { explain: refusalText, api: (path, options) => { found.replaceChildren(); return api(scoped(path), options); } };
        const form = await operationForm(searchNumbersOperation, searching, {
            messages: PHONE_MESSAGES, applyLabel: l10n('workbench.ui.phone-search', 'Search'), onDone: drawFound,
            initial: configured.length === 1 ? { provider: configured[0].id } : {},
            pick: { provider: { options: () => configured.map(p => ({ value: p.id, label: p.name })), describe: id => id ? providers.find(p => p.id === id)?.name ?? id : l10n('workbench.ui.phone-provider-from-settings', 'From your settings (phone.provider)') } }
        });
        show(h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-get-a-number', 'Get a number')),
            notice(l10n('workbench.ui.phone-buying-costs-credits', 'A number is charged on your credits: the provider\'s price, one-time and each month, with no margin. You see the charge before you buy. Only a person can buy a number.'), 'muted'),
            h('div', { class: 'ph-op', 'data-phone-search': '' }, form.element), found);
    }

    // A number on a phone of the account (byo_mobile): a code goes to the number, and the line is the account's after the code comes back.
    // No provider carries it, so the phone sends and calls; nothing is bought.
    async function claimNumber() {
        let phones = [];
        try {
            phones = ((await api('/me/embodiments')).embodiments ?? []).filter(e => e.kind === 'phone');
        }
        catch (e) {
            return show(refusedNotice(e));
        }
        const out = h('div', { class: 'ph-status', role: 'status' }), step = h('div', { 'data-phone-claim-step': '' });
        const number = input({ placeholder: '+15551234567', 'aria-label': l10n('workbench.ui.phone-claim-number', 'The number of the phone'), 'data-claim-number': '' });
        const which = h('select', { class: 'ph-input', 'data-claim-phone': '', 'aria-label': l10n('workbench.ui.phone-claim-which-phone', 'Which phone carries it') }, ...phones.map(p => h('option', { value: p.id, disabled: !p.live }, p.live ? p.name : l10n('workbench.ui.phone-claim-phone-offline', '{name} (not connected)', { name: p.name }))));
        const code = input({ inputmode: 'numeric', autocomplete: 'one-time-code', 'aria-label': l10n('workbench.ui.phone-claim-code', 'The code the phone received'), 'data-claim-code': '' });
        const verify = lineId => async () => {
            try {
                await api(`/phone-lines/mobile/${enc(lineId)}/verify`, { method: 'POST', body: { code: code.value } });
                void home(notice(l10n('workbench.ui.phone-claim-done', 'The number is yours. It sends and calls through the phone.'), 'good'));
            }
            catch (e) {
                bad(e, out);
            }
        };
        const ask = async () => {
            out.replaceChildren(l10n('workbench.ui.phone-claim-sending', 'Sending a code…'));
            try {
                const { lineId } = await api('/phone-lines/mobile', { method: 'POST', body: { e164: tel(number.value), embodimentId: which.value, ...(scope ? { ownerId: scope } : {}) } });
                out.replaceChildren(notice(l10n('workbench.ui.phone-claim-code-sent', 'A code went to {number}. Read it on the phone and type it here.', { number: tel(number.value) }), 'warn'));
                step.replaceChildren(code, tool('check-mark', l10n('workbench.ui.phone-claim-confirm', 'Confirm the code'), () => void verify(lineId)(), { 'data-claim-confirm': '' }));
                code.focus();
            }
            catch (e) {
                bad(e, out);
            }
        };
        show(h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-claim-own-number', 'Claim your own number')),
            notice(l10n('workbench.ui.phone-claim-hint', 'The phone must be connected to your account now. The number is not bought or moved: its code goes to it and you read it back.'), 'muted'),
            phones.length ? null : notice(l10n('workbench.ui.phone-claim-no-phone', 'No phone is connected to this account. Connect one in the phone app, then claim its number.'), 'warn'),
            out, h('div', { class: 'ph-row' }, number, which, tool('arrow-right', l10n('workbench.ui.phone-claim-send-code', 'Send a code to the number'), () => void ask(), { 'data-claim-send': '', disabled: !phones.length })), step);
    }

    async function settings(line) {
        const out = h('div', { class: 'ph-status', role: 'status' }), on = opCtx(line);
        const codeBox = h('div', { class: 'ph-op', hidden: true, 'data-phone-code': '' });
        // What became of a code that is still waiting (docs/phone.md § grants): a send answers "pending", and a code
        // the provider could not deliver says so here instead of leaving the person waiting for it.
        const deliveryBox = h('div', { 'data-phone-delivery': '' });
        const drawDelivery = async () => {
            let state = null;
            try {
                state = await api(`/phone-lines/${enc(line.id)}/forward-to`);
            }
            catch { return; }
            const d = state?.delivery ?? { state: 'pending' };
            if (!state?.pending || !['delivered', 'undelivered'].includes(d.state)) return;
            deliveryBox.replaceChildren(d.state === 'delivered'
                ? notice(l10n('workbench.ui.phone-code-delivered', 'The code reached {number}. Type it below.', { number: state.pending }), 'good')
                : notice(l10n('workbench.ui.phone-code-undelivered', 'The code did not arrive at {number} ({reason}). Save the number again to get a new one.', { number: state.pending, reason: d.reason ?? l10n('workbench.ui.phone-no-reason-given', 'The provider gave no reason') }), 'bad'));
        };
        const askCode = async () => {
            const form = await operationForm(confirmForwardToOperation, on, { messages: PHONE_MESSAGES, applyLabel: l10n('workbench.ui.phone-confirm', 'Confirm'), onDone: () => {
                    out.replaceChildren(notice(l10n('workbench.ui.phone-forward-confirmed', 'Confirmed: calls ring this phone now.'), 'good'));
                    codeBox.hidden = true;
                    codeBox.replaceChildren();
                } });
            codeBox.replaceChildren(form.element);
            codeBox.hidden = false;
            form.focusFirst();
        };
        const lineForm = await operationForm(updateLineOperation, on, { messages: PHONE_MESSAGES, applyLabel: l10n('workbench.ui.save', 'Save'), onDone: async result => {
                if (!result.pending)
                    return out.replaceChildren(notice(l10n('workbench.ui.phone-saved', 'Saved'), 'good'));
                out.replaceChildren(notice(l10n('workbench.ui.phone-code-sent', 'A code went to {number}. Type it below: calls ring that phone only after it comes back.', { number: result.pending }), 'warn'));
                void drawDelivery();
                await askCode();
            } });
        // Agents that may text and call from this line: phone grants (the account's explicit act).
        const grantsBox = h('div', { 'data-phone-grants': '' });
        const drawGrants = async () => {
            try {
                const [{ grants = [] }, agentsRes] = await Promise.all([api(`/accounts/${enc(line.owner ?? 'me')}/standing-grants`), api('/agents').catch(() => ({ agents: [] }))]);
                const mine = grants.filter(g => g.phone?.lines?.includes(line.id) && !g.revokedAt);
                const agents = agentsRes.agents ?? agentsRes ?? [];
                const give = e => panel(grantLineOperation, line, e.currentTarget, {
                    initial: { principal: `agent:${agents[0].id}` },
                    pick: { agent: { options: () => agents.map(a => ({ value: `agent:${a.id}`, label: a.name ?? a.id })) } },
                    aside: () => h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-on-line', 'On the line {number}', { number: line.e164 })),
                    onDone: () => void drawGrants()
                });
                grantsBox.replaceChildren(
                    h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-agents-on-line', 'Agents that may use this line')),
                    mine.length ? h('ul', { class: 'ph-lines' }, ...mine.map(g => h('li', { class: 'ph-line', 'data-grant': g.id }, h('b', {}, g.principal), h('span', { class: 'ph-sub' }, [g.phone.verbs?.join(' + '), g.phone.perDay ? l10n('workbench.ui.phone-n-texts-a-day', '{count} texts a day', { count: g.phone.perDay }) : null, g.phone.callMinutesPerDay ? l10n('workbench.ui.phone-n-minutes-a-day', '{count} call minutes a day', { count: g.phone.callMinutesPerDay }) : null, g.phone.to ? l10n('workbench.ui.phone-to-prefixes', 'To {prefixes}', { prefixes: g.phone.to.join(', ') }) : null].filter(Boolean).join(' · ')), act(l10n('workbench.ui.revoke', 'Revoke'), async () => { try {
                        await api(`/standing-grants/${enc(g.id)}`, { method: 'DELETE' });
                        void drawGrants();
                    }
                    catch (e) {
                        bad(e, out);
                    } })))) : h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-no-agent-grants', 'No agent may text or call from this line. An agent asks; you decide here.')),
                    agents.length ? h('div', { class: 'ph-row' }, act(l10n('workbench.ui.phone-give-grant', 'Let this agent use the line'), give, { class: 'ph-btn primary', 'data-phone-grant': '', 'data-operation-open': grantLineOperation.id })) : null);
            }
            catch (e) {
                bad(e, grantsBox);
            }
        };
        // The realtime agent that answers the line's calls: the account's setting `phone.answer`.
        const answerBox = h('div', { class: 'ph-op', 'data-phone-answer': '' });
        const drawAnswer = async () => {
            try {
                const [answer, agentsRes] = await Promise.all([answeringAgent(on), api('/agents').catch(() => ({ agents: [] }))]);
                const agents = agentsRes.agents ?? agentsRes ?? [];
                const options = [{ value: '', label: l10n('workbench.ui.phone-no-answering-agent', 'No agent: calls ring the forward-to number') }, ...agents.map(a => ({ value: `agent:${a.id}`, label: a.name ?? a.id }))];
                const form = await operationForm(answerLineOperation, { ...on, answer }, {
                    messages: PHONE_MESSAGES, applyLabel: l10n('workbench.ui.save', 'Save'),
                    pick: { agent: { options: () => options, describe: v => options.find(o => o.value === v)?.label ?? v } },
                    onDone: result => void out.replaceChildren(notice(result.agent ? l10n('workbench.ui.phone-agent-answers', '{agent} answers this line\'s calls now.', { agent: options.find(o => o.value === result.agent)?.label ?? result.agent }) : l10n('workbench.ui.phone-no-agent-answers', 'No agent answers this line now.'), 'good')),
                });
                answerBox.replaceChildren(h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-who-answers', 'Who answers this line')), form.element);
            }
            catch (e) {
                bad(e, answerBox);
            }
        };
        // People of the account that owns the line, and which of them may use it (a member's use grant, an org's gift).
        // A personal line has no other members to name here; its agents hold phone grants above instead.
        const useBox = h('div', { 'data-phone-use': '' });
        const drawUse = async () => {
            const owner = line.owner ?? '';
            if (line.ownerKind !== 'org' || !owner.startsWith('acct:org:'))
                return useBox.replaceChildren();
            const orgId = owner.slice('acct:org:'.length);
            const nameOf = m => m.name || m.email || m.handle || m.userId;
            let members = [], use = [], readable = true;
            try {
                const [membersRes, useRes] = await Promise.all([api(`/orgs/${enc(orgId)}/members`), api(`/phone-lines/${enc(line.id)}/grants`)]);
                members = membersRes.members ?? [];
                use = useRes.use ?? [];
            }
            catch (e) {
                if (e?.status !== 403)
                    return bad(e, useBox);
                readable = false;
            }
            const uses = id => use.some(u => u.operator === `acct:user:${id}`);
            const give = e => panel(useLineOperation, line, e.currentTarget, {
                initial: { member: members[0]?.userId ?? '' },
                pick: { member: { options: () => members.map(m => ({ value: m.userId, label: nameOf(m) })) } },
                aside: () => h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-use-on-line', 'Use of the line {number}', { number: line.e164 })),
                onDone: () => void drawUse()
            });
            const revoke = async member => {
                try {
                    await api(`/phone-lines/${enc(line.id)}/grants/${enc(member.userId)}`, { method: 'DELETE' });
                    void drawUse();
                }
                catch (e) {
                    bad(e, out);
                }
            };
            useBox.replaceChildren(
                h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-use-people', 'People who may use this line')),
                readable ? (members.length ? h('ul', { class: 'ph-lines', 'data-phone-members': '' }, ...members.map(m => h('li', { class: 'ph-line', 'data-member': m.userId }, h('b', {}, nameOf(m)), h('span', { class: 'ph-sub' }, uses(m.userId) ? l10n('workbench.ui.phone-use-holder', 'May read and send from this line') : l10n('workbench.ui.phone-use-not-holder', 'Cannot use this line yet')), uses(m.userId) ? act(l10n('workbench.ui.phone-use-revoke', 'Remove their use'), () => void revoke(m), { 'data-phone-use-revoke': m.userId }) : act(l10n('workbench.ui.phone-use-give', 'Let them use it'), give, { 'data-phone-use-grant': m.userId, 'data-operation-open': useLineOperation.id })))) : h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-use-no-members', 'This organisation has no members besides you.'))) : h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-use-names-hidden', 'Only an owner or an admin of this organisation can see its members.')));
        };
        const typed = input({ placeholder: line.e164, 'aria-label': l10n('workbench.ui.phone-type-the-number', 'Type the number to confirm') });
        const release = async () => {
            if (tel(typed.value) !== line.e164)
                return out.replaceChildren(notice(l10n('workbench.ui.phone-type-the-number', 'Type the number to confirm'), 'bad'));
            try {
                await api(`/phone-lines/${enc(line.id)}`, { method: 'DELETE', headers: { 'x-cagi-step-up': '1' } });
                void home();
            }
            catch (e) {
                bad(e, out);
            }
        };
        // A port-out records our state only: sending stops, and only the carrier receiving the number can confirm it.
        const portOut = async () => {
            const ok = await ctx.services.confirm({ title: l10n('workbench.ui.phone-port-out-question', 'Port {number} to another carrier?', { number: line.e164 }), body: l10n('workbench.ui.phone-port-out-detail', 'The number is moved to the carrier you name there, not here. This records your request and stops this line sending; the line keeps working until that carrier confirms the move.'), confirmLabel: l10n('workbench.ui.phone-port-out-start', 'Start the port') });
            if (!ok)
                return;
            try {
                await api(`/phone-lines/${enc(line.id)}/port-out`, { method: 'POST', headers: { 'x-cagi-step-up': '1' } });
                void home(notice(l10n('workbench.ui.phone-port-out-started', 'Port started: this line stopped sending. Only the carrier that receives the number can confirm the move.'), 'warn'));
            }
            catch (e) {
                bad(e, out);
            }
        };
        show(h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-settings-of', 'Settings of {number}', { number: line.e164 })), out,
            h('div', { class: 'ph-op', 'data-phone-line-settings': '' }, lineForm.element),
            h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-forward-to-proved-hint', 'Incoming calls ring this number, and a call you start rings it first. A code goes to it, and it is used only after you type the code.')),
            deliveryBox, codeBox, answerBox, useBox, grantsBox,
            h('div', { class: 'ph-danger', 'data-phone-release': '' }, h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-release-number', 'Release this number')), h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-release-detail', 'Releasing gives the number back to the provider. You cannot undo this: the number stops working and someone else can get it. The records of its calls and texts stay in your files. Type the number to confirm.')), h('div', { class: 'ph-row' }, typed, act(l10n('workbench.ui.phone-release', 'Release'), () => void release(), { class: 'ph-btn danger' }))),
            line.state === 'active' ? h('div', { class: 'ph-danger', 'data-phone-port-out': '' }, h('h3', { class: 'ph-h' }, l10n('workbench.ui.phone-port-out', 'Port this number to another carrier')), h('p', { class: 'ph-note' }, l10n('workbench.ui.phone-port-out-note', 'Moving the number to another carrier starts there. This stops the line sending and records your request; the carrier that receives the number confirms the move.')), h('div', { class: 'ph-row' }, act(l10n('workbench.ui.phone-port-out-start', 'Start the port'), () => void portOut(), { class: 'ph-btn danger', 'data-phone-port-out-start': '' }))) : null);
        void drawGrants();
        void drawAnswer();
        void drawDelivery();
        void drawUse();
    }

    void home();
    return () => { for (const { handle } of panels.values())
        handle.close(); };
}

export default {
    id: 'phone', name: 'Phone conversation', icon: 'phone', settings: { app: 'phone' }, extensions: [], match: path => CONVERSATION.test(String(path ?? '')), defaults: true,
    capabilities: { edit: false }, untitled: '.jsonl', needsAccount: true,
    // A new phone pane is the account's lines, not a document: it writes no file where it opens.
    paneTitle: () => l10n('workbench.ui.phone', 'Phone'),
    newTabHint: () => l10n('workbench.ui.phone-new-tab-hint', 'Your lines: text and call from your business number'),
    /** The conversation's last texts and calls, one a line, → sent and ← received (docs/suggestions.md § previews). */
    preview(file) {
        const records = new TextDecoder().decode(file.bytes).split('\n').flatMap(line => { try {
            return line.trim() ? [JSON.parse(line)] : [];
        }
        catch {
            return [];
        } });
        const rows = foldConversation(records).filter(r => r.kind === 'sms' || r.kind === 'mms' || r.kind === 'call').slice(-12);
        return rows.length ? { text: rows.map(r => `${r.direction === 'out' ? '→' : '←'} ${r.kind === 'call' ? (r.direction === 'out' ? l10n('workbench.ui.phone-outgoing-call', 'Outgoing call') : l10n('workbench.ui.phone-incoming-call', 'Incoming call')) : (r.body ?? '').replace(/\s+/g, ' ')}`).join('\n') } : null;
    },
    mount(container, file, ctx) {
        const m = CONVERSATION.exec(String(ctx.path ?? ''));
        return m ? mountConversation(container, file, ctx, m[2], m[3]) : mountLines(container, ctx);
    }
};
