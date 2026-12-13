/**
 * `email-notifications` (docs/sources.md § mailbox adapters, docs/mirrors.md § 3): the notification mails a platform
 * sends to the account's own mailbox, read as observations of the account's conversations and orders. A mailbox
 * adapter: the runtime lists the thread owner's inbound mail from the platforms' sender domains after the watermark,
 * oldest first (source-read.js `readMailbox`); this file only reads the mails. Pure: no clock, no network.
 *
 * A mail is a notification, not the conversation: its text is a preview (`excerpt: true`) unless the platform puts the
 * whole message in it, and it carries no message id unless the platform prints one. A mail from a platform's domain
 * that matches none of its patterns makes no record and says so (`gap: not_observed`), so a change in a platform's mail
 * format shows as a gap, not as silence. No mail is never `empty`: notifications may be off.
 *
 * The patterns were written to each platform's notification forms by hand (fixtures/email-notifications/README.md);
 * none was checked against a captured mail: unverified-live.
 */
import { PLATFORMS } from './email-notifications/platforms.js';
import { seedOf } from '../quality.js';

const hash = text => seedOf([String(text ?? '')]).toString(36).padStart(7, '0');
const iso = date => new Date(Date.parse(date)).toISOString();
const clip = (text, n) => (text == null ? null : String(text).trim().slice(0, n) || null);
const domainOf = address => String(address ?? '').toLowerCase().split('@').pop() ?? '';
const fromPlatform = (p, address) => p.domains.some(d => domainOf(address) === d || domainOf(address).endsWith(`.${d}`));

const CURRENCY = { 'US $': 'USD', US$: 'USD', $: 'USD', USD: 'USD', '€': 'EUR', EUR: 'EUR', '£': 'GBP', GBP: 'GBP', '¥': 'CNY', CNY: 'CNY', '₹': 'INR', INR: 'INR', 'S$': 'SGD', SGD: 'SGD' };
/** The first amount a text prints (`US $12.34`, `$1,204.00`, `EUR 9.50`), as `{ amount, currency }`, or nulls. */
export function moneyIn(text) {
    const m = /(US \$|US\$|S\$|USD|EUR|GBP|CNY|INR|SGD|\$|€|£|¥|₹)\s?([\d,]+(?:\.\d{1,2})?)/.exec(String(text ?? ''));
    return m ? { amount: Number(m[2].replace(/,/g, '')), currency: CURRENCY[m[1]] } : { amount: null, currency: null };
}

const first = (re, text) => (re ? re.exec(String(text ?? ''))?.[1]?.trim() ?? null : null);

/** The records one mail makes for one platform, or null when it matches none of the platform's patterns. */
function readMail(p, m) {
    const body = `${m.subject}\n${m.text ?? ''}`;
    const at = iso(m.date);
    const order = first(p.order, body);
    const url = first(p.url, m.text) ?? first(p.url, m.html);
    const account = m.address || null;
    const common = { platform: p.id, ...(account ? { account } : {}) };
    const message = p.message && p.message.subject.exec(m.subject);
    if (message) {
        // The sender's name: the subject's, else the body's, else the platform's own (a store's service desk).
        const who = message.groups?.who?.trim() || first(p.message.whoText, m.text) || p.message.who || null;
        const listing = first(p.listing, body);
        // A relay address (Craigslist) is one conversation: its local part is the conversation's id.
        const relay = p.message.bySender ? String(m.from).toLowerCase().split('@')[0] : null;
        const conversation = first(p.conversation, url) ?? first(p.message.case, m.subject) ?? relay ?? order ?? (listing && who ? `${listing}:${who}` : null) ?? who ?? `mail:${hash(m.subject)}`;
        const text = clip(first(p.message.text, m.text), 4000);
        const messageId = first(p.message.id, m.text) ?? first(p.message.id, url);
        const data = {
            ...common, conversation,
            ...(messageId ? { messageId } : {}),
            ...(who ? { fromName: who } : {}),
            ...(first(p.message.from, m.text) ? { from: first(p.message.from, m.text) } : {}),
            ...(text ? { text } : {}),
            excerpt: p.message.whole ? false : true,
            sentAt: at,
            ...(order ? { order } : {}),
            ...(listing ? { listing } : {}),
            ...(url ? { url } : {}),
            way: 'email-notification',
        };
        const key = messageId ? `${p.id}:${conversation}:${messageId}` : `${p.id}:${conversation}:${at}:${hash(text ?? m.subject)}`;
        const out = [{ key, class: 'message.received', at, about: `conversation:${p.id}:${conversation}`, title: `${p.name}: ${who ?? 'a message'}${text ? ` — ${text.slice(0, 80)}` : ''}`, data }];
        // An offer stated in a message mail (eBay): one record, linked to the message by its key.
        for (const [re, cls, kind] of p.offers ?? []) if (re.test(m.subject)) out.push(commerce(p, m, cls, kind, { conversation, order, listing, by: who, message: key, common, at }));
        return out;
    }
    for (const [re, cls, kind] of [...(p.offers ?? []), ...p.kinds]) {
        if (!re.test(m.subject)) continue;
        // An order mail's conversation is its order; an offer's is the chat its link names, else its listing.
        const conversation = order ?? first(p.conversation, url) ?? first(p.listing, body) ?? `mail:${hash(m.subject)}`;
        return [commerce(p, m, cls, kind, { conversation, order, listing: first(p.listing, body), by: null, message: null, common, at })];
    }
    return null;
}

function commerce(p, m, cls, kind, { conversation, order, listing, by, message, common, at }) {
    const body = `${m.subject}\n${m.text ?? ''}`;
    const { amount, currency } = moneyIn(first(p.amount, m.text) ?? body);
    const carrier = kind === 'shipment' ? first(/Carrier:\s*([^\n]+)/i, m.text) ?? first(/shipped (?:via|with) ([A-Za-z][\w .-]{1,40}?)(?:[.,\n]| tracking)/i, m.text) : null;
    const tracking = kind === 'shipment' ? first(/Tracking (?:number|No\.?|ID)\s*[:#]?\s*([A-Z0-9]{8,40})/i, m.text) : null;
    const status = clip(first(/Status:\s*([^\n]+)/i, m.text), 200);
    const item = clip(first(p.item, body), 300);
    const data = {
        ...common, conversation, kind, at,
        ...(order ? { order } : {}),
        ...(listing ? { listing } : {}),
        ...(item ? { item } : {}),
        ...(amount !== null && currency ? { amount, currency } : {}),
        ...(by ? { by } : {}),
        ...(message ? { message } : {}),
        ...(carrier ? { carrier: clip(carrier, 100) } : {}),
        ...(tracking ? { tracking } : {}),
        ...(status ? { status } : {}),
    };
    return {
        key: `${p.id}:${order ?? conversation}:${kind}:${at}`,
        class: cls,
        at,
        about: `conversation:${p.id}:${conversation}`,
        title: `${p.name}: ${kind}${order ? ` of order ${order}` : ''}${amount !== null && currency ? ` (${currency} ${amount})` : ''}`,
        data,
    };
}

/** The adapter's own read of a list of mails: what the tests and the runtime's `readMailbox` call. */
export function parseMails(platforms, messages) {
    const asked = PLATFORMS.filter(p => platforms.includes(p.id));
    const records = [], unmatched = new Map();
    for (const m of messages ?? []) {
        // Two platforms may share a sender domain (facebookmail.com: Marketplace and Messenger): the mail is the first
        // one's whose patterns read it, and a mail neither reads is one gap.
        const candidates = asked.filter(x => fromPlatform(x, m.from));
        if (!candidates.length) continue;
        let made = null;
        for (const p of candidates) if ((made = readMail(p, m))) break;
        if (made) records.push(...made);
        else {
            const id = candidates.map(p => p.id).join('/');
            unmatched.set(id, (unmatched.get(id) ?? 0) + 1);
        }
    }
    const gap = [...unmatched].map(([id, n]) => `${n} mail(s) from ${id} matched no pattern`).join('; ');
    return gap ? { records, gap: { state: 'not_observed', reason: gap } } : { records };
}

const IDS = PLATFORMS.map(p => p.id);

export default {
    id: 'email-notifications',
    describe: `Notification mails of the account's own mailbox from ${IDS.join(', ')}: messages, offers, orders and shipments, read as observations (unverified-live)`,
    classes: ['message.received', 'commerce.offer', 'commerce.counteroffer', 'commerce.commitment', 'commerce.fulfillment'],
    needs: [],
    optional: [],
    minEvery: '5m',
    params: { platforms: 'string[]' },
    terms: 'own-conversations',
    mailbox: {
        query(params) {
            const unknown = (params.platforms ?? []).filter(id => !IDS.includes(id));
            if (unknown.length) throw new Error(`no mail patterns for ${unknown.join(', ')} (known: ${IDS.join(', ')})`);
            return { from: [...new Set(PLATFORMS.filter(p => params.platforms.includes(p.id)).flatMap(p => p.domains))] };
        },
        parse: (params, messages) => parseMails(params.platforms ?? [], messages),
    },
};
