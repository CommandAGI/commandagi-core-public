/**
 * A "not enough credits" refusal's top-up as one action (docs/billing.md § a refusal offers a top-up). The platform's
 * refusal carries `topUp: { credits, price: { amount, currency }, checkoutUrl, org? }`: the smallest top-up that covers
 * the refused call, for the purse that was short (`org` names an organisation's purse). The action opens its checkout
 * in a new tab; the credits arrive when Stripe says it is paid, and the person sends the call again (nothing is
 * retried for them).
 *
 * Every place that shows a refusal uses this module: a pane's notice (`errorNotice`, `refusalNotice`), a toolbar
 * (`topUpButton` with `tool: true`: an icon with a tooltip) and the shell's toast (`topUpOf` reads an error). A client
 * that turns an answer into an error calls `attachTopUp(error, body)`. The shell watches every answer (`watchRefusals`),
 * so a refusal that no pane handles still offers its top-up.
 */
import { h, money, notice } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

/** The top-up a refusal carries: on the error, on its body or on its detail; null when it offers none. */
export function topUpOf(e) {
    const t = e?.topUp ?? e?.body?.topUp ?? e?.detail?.topUp ?? e?.refusal?.topUp ?? null;
    return t?.checkoutUrl ? t : null;
}

/** Put the top-up of an answer's `body` on `error` (returned), so every handler of the error can offer it. */
export function attachTopUp(error, body) {
    if (body?.topUp?.checkoutUrl && error && typeof error === 'object')
        error.topUp = body.topUp;
    return error;
}

/** Which purse the top-up fills, in words; none for the person's own. */
export const purseWords = topUp => topUp?.org ? l10n('workbench.ui.top-up-purse-org', 'It fills the purse of {org}.', { org: topUp.org }) : '';

const addWords = topUp => topUp.org
    ? l10n('workbench.ui.top-up-add-credits-org', 'Add {credits} credits to the purse of {org} for {price}', { credits: String(topUp.credits), org: topUp.org, price: money(topUp.price?.amount ?? 0) })
    : l10n('workbench.ui.top-up-add-credits', 'Add {credits} credits for {price}', { credits: String(topUp.credits), price: money(topUp.price?.amount ?? 0) });

/**
 * The action for `topUp`, or null when the refusal offers none (an account that is no purse). In a message it is
 * words (a link in the text); in a toolbar (`tool: true`) it is an icon whose tooltip has the words.
 */
// i18n-ignore: a class name, not words.
export function topUpButton(topUp, { className = 'btn primary', tool = false } = {}) {
    if (!topUp?.checkoutUrl)
        return null;
    const words = addWords(topUp);
    const attrs = { href: topUp.checkoutUrl, target: '_blank', rel: 'noopener', 'data-top-up': String(topUp.credits), ...(topUp.org ? { 'data-top-up-org': topUp.org } : {}) };
    if (tool)
        return h('a', { ...attrs, class: 'tool top-up', title: words, 'aria-label': words, 'data-icon': 'wallet' }, icon('wallet'));
    return h('a', { ...attrs, class: `${className} top-up` }, words);
}

/** A refusal's notice: its words, which purse the top-up fills, and the top-up action when the refusal carries one. */
export function refusalNotice(words, topUp, tone = 'bad', options) {
    const button = topUpButton(topUp, options);
    if (!button)
        return notice(words, tone);
    const purse = purseWords(topUp);
    return h('div', { class: `notice ${tone}` }, words, ' ', ...(purse ? [purse, ' '] : []), button);
}

/** The notice for any error: its words, and its top-up when it carries one. */
export const errorNotice = (e, words = e?.message ?? String(e), tone = 'bad', options) => refusalNotice(words, topUpOf(e), tone, options);

/**
 * Watch every answer of `target.fetch` (the page's fetch): a 402 whose JSON carries a top-up is handed to
 * `offer(topUp, message)` unless a pane already shows that checkout link. It reads a copy; the caller's answer is
 * untouched. Returns the function that puts the original fetch back.
 */
export function watchRefusals(target, offer, { settleMs = 50 } = {}) {
    const original = target.fetch;
    if (typeof original !== 'function')
        return () => { };
    const shown = new Set();
    target.fetch = async function (...args) {
        const r = await original.apply(this, args);
        if (r.status === 402 && (r.headers?.get?.('content-type') ?? '').includes('json'))
            r.clone().json().then(body => {
                const topUp = body?.topUp?.checkoutUrl ? body.topUp : null;
                if (!topUp || shown.has(topUp.checkoutUrl))
                    return;
                shown.add(topUp.checkoutUrl);
                setTimeout(() => {
                    shown.delete(topUp.checkoutUrl);
                    if (![...document.querySelectorAll('a[data-top-up]')].some(a => a.getAttribute('href') === topUp.checkoutUrl && !a.closest('.toast')))
                        offer(topUp, body.message ?? body.detail ?? body.error ?? '');
                }, settleMs);
            }).catch(() => { });
        return r;
    };
    return () => { target.fetch = original; };
}
