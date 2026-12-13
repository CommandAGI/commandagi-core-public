/**
 * Report and block in the shell (docs/moderation.md; Apple App Review guideline 1.2). Beside content another account
 * made (a shared file, a marketplace listing, a thread): "report" sends the content's ref and a reason to the operator's
 * moderation queue; "block" puts the account behind the content in the person's `people.blocked` setting, after which
 * the platform hides that account's listings and invitations and refuses its contact. Settings › blocked lists the
 * blocked accounts with "unblock". The platform resolves who a ref belongs to; the shell never names the account itself.
 */
import { h, button, radio, markLoading } from './dom.js';
import { l10n } from './i18n.js';
import { confirmDialog } from './dialogs.js';
import { ensureEditorStyles } from './editors/save.js';

const REASONS = () => [
    ['spam', l10n('workbench.ui.report-reason-spam', 'Spam or a scam')],
    ['harassment', l10n('workbench.ui.report-reason-harassment', 'Harassment or bullying')],
    ['hate', l10n('workbench.ui.report-reason-hate', 'Hate speech')],
    ['sexual', l10n('workbench.ui.report-reason-sexual', 'Sexual content')],
    ['violence', l10n('workbench.ui.report-reason-violence', 'Violence or threats')],
    ['illegal', l10n('workbench.ui.report-reason-illegal', 'Illegal content')],
    ['copyright', l10n('workbench.ui.report-reason-copyright', 'Copyright infringement')],
    ['privacy', l10n('workbench.ui.report-reason-privacy', 'A privacy violation')],
    ['other', l10n('workbench.ui.report-reason-other', 'Something else')],
];

async function call(method, path, body) {
    const r = await fetch(path, { method, cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json().catch(() => ({}));
    if (!r.ok)
        // i18n-ignore: the platform's own reason (or its status code), shown as it said it
        throw Object.assign(Error(out.detail ?? out.error ?? `HTTP ${r.status}`), { code: out.error, status: r.status });
    return out;
}
export const reportContent = (ref, reason, note = '') => call('POST', '/platform/v1/reports', { ref, reason, note });
export const blockAccountOf = ref => call('POST', '/platform/v1/me/blocked', { ref });
export const unblockAccount = account => call('DELETE', `/platform/v1/me/blocked/${encodeURIComponent(account)}`);
export const blockedAccounts = () => call('GET', '/platform/v1/me/blocked').then(o => o.blocked);
export const invitations = () => call('GET', '/platform/v1/me/invites').then(o => o.invites ?? []);
/** Answer an invitation: "accept" joins its thread, "ignore" leaves it unanswered, "report" opens a case. */
export const respondToInvite = (id, action) => call('POST', `/platform/v1/invites/${encodeURIComponent(id)}/respond`, { action });

/** The report dialog: a reason and an optional note. Resolves true when the report was sent. */
export async function reportDialog({ ref, name = null, toast = () => { } }) {
    await ensureEditorStyles();
    return new Promise(resolve => {
        const dlg = h('dialog', { class: 'ed-dialog cagi-report', 'aria-label': l10n('workbench.ui.report', 'Report') });
        const done = v => { if (!dlg.open)
            return; dlg.close(); dlg.remove(); resolve(v); };
        let reason = null;
        const error = h('p', { class: 'ed-dialog-error', role: 'alert' });
        const send = button(l10n('workbench.ui.send-report', 'Send report'), async () => {
            send.disabled = true;
            try {
                await reportContent(ref, reason, note.value.trim());
                toast(l10n('workbench.ui.report-sent-we-review-every-report', 'Report sent: we review every report within 24 hours'));
                done(true);
            }
            catch (e) {
                error.textContent = e.code === 'too_many_reports' ? l10n('workbench.ui.too-many-reports-today', 'You sent many reports today. Write to hello@commandagi.com.') : e.message;
                send.disabled = false;
            }
        }, { class: 'primary', disabled: true });
        const choices = h('div', { class: 'cagi-report-reasons', role: 'radiogroup' }, REASONS().map(([id, label]) => h('label', {}, radio({ name: 'reason', value: id, onChange: () => { reason = id; send.disabled = false; } }), ' ', label)));
        const note = h('textarea', { rows: 3, maxLength: 2000, placeholder: l10n('workbench.ui.what-is-wrong-optional', 'What is wrong (optional)'), 'aria-label': l10n('workbench.ui.what-is-wrong-optional', 'What is wrong (optional)'), style: { width: '100%' } });
        dlg.addEventListener('cancel', e => { e.preventDefault(); done(false); });
        dlg.append(
            h('div', { class: 'ed-dialog-title' }, name ? l10n('workbench.ui.report-content-by-name', 'Report content by {name}', { name }) : l10n('workbench.ui.report-this-content', 'Report this content')),
            h('p', {}, l10n('workbench.ui.the-operator-reviews-every-report', 'CommandAGI reviews every report within 24 hours. Content that breaks the terms is removed and its author is removed from the platform.')),
            choices, note, error,
            h('div', { class: 'ed-dialog-actions' }, send, button(l10n('workbench.ui.cancel', 'Cancel'), () => done(false))));
        document.body.append(dlg);
        dlg.showModal();
    });
}

/** Ask, then block the account behind `ref`. Resolves true when blocked. */
export async function blockFlow({ ref, name = null, toast = () => { }, onBlocked = () => { } }) {
    const who = name ?? l10n('workbench.ui.this-account', 'this account');
    const ok = await confirmDialog({
        title: l10n('workbench.ui.block-name', 'Block {name}?', { name: who }),
        body: l10n('workbench.ui.block-explained', 'You will not see their listings or invitations, and they cannot invite you, share with you or hire your services. Unblock in settings › blocked.'),
        confirmLabel: l10n('workbench.ui.block', 'Block'),
        danger: true,
    });
    if (!ok)
        return false;
    try {
        const out = await blockAccountOf(ref);
        toast(l10n('workbench.ui.blocked-name', 'Blocked {name}', { name: who }));
        onBlocked(out.account);
        return true;
    }
    catch (e) {
        toast(e.code === 'cannot_block_yourself' ? l10n('workbench.ui.this-is-your-own-content', 'This is your own content') : e.code === 'named_principal_required' ? l10n('workbench.ui.block-needs-your-own-key', 'A program\'s token cannot block an account: use your own key or your agent\'s') : e.message, true);
        return false;
    }
}

/**
 * The two controls beside content another account made. `ref`: `share:<token>`, `listing:<id>`, `thread:<id>`.
 * `name`: the account's name when the page knows it. `toast(text, bad)`: how the page says things.
 */
export function reportBlockControls({ ref, name = null, toast, onBlocked, className = '' }) {
    const say = toast ?? ((text, bad) => (bad ? console.warn : console.info)(text));
    return h('span', { class: `cagi-report-block ${className}`.trim(), 'data-ref': ref },
        button(l10n('workbench.ui.report', 'Report'), () => void reportDialog({ ref, name, toast: say }), { class: 'quiet cagi-report-button', title: l10n('workbench.ui.report-this-content-to-commandagi', 'Report this content to CommandAGI') }),
        button(l10n('workbench.ui.block', 'Block'), () => void blockFlow({ ref, name, toast: say, onBlocked }), { class: 'quiet cagi-block-button', title: l10n('workbench.ui.block-this-account', 'Block this account: hide its content and refuse its contact') }));
}

/** Settings › blocked: the accounts this person blocked, each with "unblock". */
export function blockedView(redraw, { section, row, toast }) {
    const list = h('div', { class: 'st-wait' }, markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
    blockedAccounts().then(blocked => list.replaceChildren(...(blocked.length
        ? blocked.map(b => row(b.name ?? b.account, b.account, button(l10n('workbench.ui.unblock', 'Unblock'), async () => {
            try {
                await unblockAccount(b.account);
                redraw();
            }
            catch (e) {
                toast?.(e.message, true);
            }
        })))
        : [row(l10n('workbench.ui.nobody-blocked', 'Nobody blocked'), l10n('workbench.ui.block-from-content', '"block" beside a listing, a shared file or a thread, or in the ⋯ menu of a pane in another account\'s files, blocks its account.'), null)])), e => list.replaceChildren(row(l10n('workbench.ui.unavailable', 'Unavailable'), e.status === 401 ? l10n('workbench.ui.sign-in-to-see-blocked', 'Sign in to see the accounts you blocked') : e.message, null)));
    return section(l10n('workbench.ui.blocked-accounts', 'Blocked accounts'), h('div', { title: l10n('workbench.ui.blocked-accounts-explained', 'Their listings and invitations are hidden from you, and they cannot invite you, share with you or hire your services. Kept in your settings.json (people.blocked).') }, list));
}

/**
 * Settings › invitations: what another account asked this person to join, with the controls an invitation needs
 * (docs/moderation.md). An invitation is content from another account, so it carries "report" and "block" as a
 * listing or a thread does, and the ref is `invite:<id>`: the sender, who may be a manager rather than the thread's
 * owner. The platform refuses an accept from a blocked sender, so "block" also takes the invitation away.
 */
export function invitationsView(redraw, { section, row, toast }) {
    const say = toast ?? ((text, bad) => (bad ? console.warn : console.info)(text));
    const list = h('div', { class: 'st-wait' }, markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
    const respond = async (inv, action) => {
        try {
            await respondToInvite(inv.id, action);
            say(action === 'accept' ? l10n('workbench.ui.invitation-accepted', 'You joined "{title}"', { title: inv.title }) : l10n('workbench.ui.invitation-ignored', 'Invitation ignored'));
            redraw();
        }
        catch (e) {
            say(e.code === 'blocked' ? l10n('workbench.ui.you-blocked-this-sender', 'You blocked this sender: unblock them in settings › blocked') : e.message, true);
        }
    };
    invitations().then(items => list.replaceChildren(...(items.length
        ? items.map(inv => row(inv.fromName ?? inv.from, l10n('workbench.ui.invited-you-to-thread', '{name} invited you to "{title}"', { name: inv.fromName ?? inv.from, title: inv.title }), h('div', { class: 'st-inline' }, button(l10n('workbench.ui.accept', 'Accept'), () => void respond(inv, 'accept')), button(l10n('workbench.ui.ignore', 'Ignore'), () => void respond(inv, 'ignore')), reportBlockControls({ ref: `invite:${inv.id}`, name: inv.fromName ?? null, toast: say, onBlocked: () => redraw() }))))
        : [row(l10n('workbench.ui.no-invitations', 'No invitations'), l10n('workbench.ui.invitations-appear-here', 'An invitation appears here when another account asks you to join a thread.'), null)])), e => list.replaceChildren(row(l10n('workbench.ui.unavailable', 'Unavailable'), e.status === 401 ? l10n('workbench.ui.sign-in-to-see-invitations', 'Sign in to see your invitations') : e.message, null)));
    return section(l10n('workbench.ui.invitations', 'Invitations'), h('div', { title: l10n('workbench.ui.invitations-explained', 'What another account asked you to join. "accept" joins the thread, "ignore" leaves it unanswered, "report" sends the invitation to CommandAGI, who reviews it within 24 hours, and "block" refuses the sender for good (settings › blocked undoes it).') }, list));
}
