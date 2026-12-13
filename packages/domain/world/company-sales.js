/**
 * Sales into the books (docs/formats.md § companies, sales into the books): an order paid through the platform (a
 * market good, a maker site's cart, a site's Payment Link) and what Stripe says of it afterwards (a refund, a dispute
 * opened, won or lost) as hledger journal entries in the selling account's books.
 *
 * One entry set per order event. Each entry carries the tag `entry:<key>`, its key: `sale-<order id>` for the sale (one
 * an order, whichever event paid it) and the Stripe event id for a refund or a dispute. A key the journal already holds
 * is never posted again, so a redelivered webhook writes nothing. Every entry balances in the order's currency, and
 * names its order, its Stripe ids and the principal that posted it (`by:`) for the seller (`for:`).
 *
 * The seller's side of each charge kind (docs/api-worker.md § refunds and disputes of a seller's good):
 *  - `platform`: the seller's own Stripe balance takes the whole charge, less Stripe's fee.
 *  - `destination`, `destination_on_behalf_of`: the seller's connected account takes the transfer; what the buyer paid
 *    over it is the platform's fee. A refund or a lost dispute takes back the reversed share of the transfer; the rest
 *    of what went back to the buyer was the platform's to bear, so it lowers the fee. A dispute opened or won moves
 *    none of the seller's money (the transfer stays in place), so it posts nothing; the platform pays its dispute fee.
 * Tax goes back in proportion to the part of the charge that goes back. Pure: no storage, no network.
 */
/** The accounts sales post to, unless the setting names others. Each one's hledger type is in `SALES_ACCOUNT_TYPES`. */
export const SALES_ACCOUNTS = Object.freeze({
    cash: 'Assets:Stripe',
    disputed: 'Assets:Disputed',
    deposits: 'Liabilities:Customer Deposits',
    tax: 'Liabilities:Sales Tax',
    revenue: 'Revenue:Sales',
    shipping: 'Revenue:Shipping',
    refunds: 'Revenue:Refunds',
    chargebacks: 'Revenue:Chargebacks',
    platformFees: 'Expenses:Platform Fees',
    paymentFees: 'Expenses:Payment Fees',
    disputeFees: 'Expenses:Dispute Fees',
    applicationFees: 'Revenue:Application Fees',
    bank: 'Assets:Cash',
});
export const SALES_ACCOUNT_TYPES = Object.freeze({ cash: 'C', disputed: 'A', deposits: 'L', tax: 'L', revenue: 'R', shipping: 'R', refunds: 'R', chargebacks: 'R', platformFees: 'X', paymentFees: 'X', disputeFees: 'X', applicationFees: 'R', bank: 'C' });
/** Accounts the books own (the bank's ledger is declared in the books, not by the sales journal's header). */
const NOT_DECLARED = new Set(['bank']);

const ACCOUNT = /^[^\s;][^;\t\r\n]*[^\s;]$/;
const TAG_VALUE = /^[^,\s;]{1,200}$/;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);

/**
 * The `books.sales` setting's value is null, or { journal, accounts?, commodities? }. `journal`: a ref to the journal
 * the sales post to, relative to the `.commandagi/` folder that holds settings.json (`../companies/acme/books/sales.journal`).
 */
export function salesSettingOk(v) {
    if (v === null) return true;
    if (!plain(v) || !Object.keys(v).every(k => ['journal', 'accounts', 'commodities'].includes(k))) return false;
    if (!salesJournalPath(v.journal)) return false;
    if (v.accounts !== undefined && !(plain(v.accounts) && Object.entries(v.accounts).every(([k, a]) => k in SALES_ACCOUNTS && typeof a === 'string' && a.length <= 200 && ACCOUNT.test(a) && !/\s{2}/.test(a)))) return false;
    if (v.commodities !== undefined && !(plain(v.commodities) && Object.entries(v.commodities).every(([k, c]) => /^[a-z]{3}$/.test(k) && typeof c === 'string' && /^[^\s\d.,;"@=+\-*()]{1,12}$/.test(c)))) return false;
    return true;
}
export const SALES_SETTING_DESCRIBE = 'null, or { "journal": a ref to an .journal file from the .commandagi/ folder ("../companies/acme/books/sales.journal"), "accounts"?: { ' +
    Object.keys(SALES_ACCOUNTS).map(k => `"${k}"`).join(', ') + ': an account name }, "commodities"?: { "usd": "$" } }';

/** The ref's path from the Drive's root (`.commandagi/` is the folder it is relative to), or null when it leaves it. */
export function salesJournalPath(ref) {
    if (typeof ref !== 'string' || ref.length > 512 || !ref.endsWith('.journal') || ref.startsWith('/') || /[\r\n\\]/.test(ref)) return null;
    const out = ['.commandagi'];
    for (const s of ref.split('/')) {
        if (!s || s === '.') return null;
        if (s === '..') { if (!out.length) return null; out.pop(); }
        else out.push(s);
    }
    return out.length && out[0] !== '.commandagi' ? out.join('/') : null;
}

/** The ref from the folder of the file `fromPath` to the file `toPath` (both paths from the Drive's root): `books/sales.journal`, `../x.journal`. */
export function relativeRef(fromPath, toPath) {
    const from = String(fromPath).split('/').slice(0, -1).filter(Boolean), to = String(toPath).split('/').filter(Boolean);
    let i = 0;
    while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
    return [...from.slice(i).map(() => '..'), ...to.slice(i)].join('/');
}

/** Cents as an hledger amount: a one-character symbol before the number ("$92.00"), a code after it ("92.00 USD"). */
export function centsAmount(c, commodity) {
    const neg = c < 0, abs = Math.abs(c), n = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
    if (commodity.length === 1 && !/[A-Za-z]/.test(commodity)) return `${neg ? '-' : ''}${commodity}${n}`;
    return `${neg ? '-' : ''}${n} ${commodity}`;
}
const dateOf = ms => new Date(ms).toISOString().slice(0, 10);
const share = (part, of, whole) => (whole > 0 ? Math.round((part * of) / whole) : 0);

function tags(pairs) {
    const out = [];
    for (const [k, v] of pairs) {
        if (v === null || v === undefined || v === '') continue;
        const s = String(v);
        if (!TAG_VALUE.test(s)) throw Error(`not a tag value: ${k}:${s}`);
        out.push(`${k}:${s}`);
    }
    return out.join(', ');
}

function entryText({ date, description, tagLine, postings, accounts, commodity }) {
    const lines = postings.filter(p => p.cents !== 0);
    if (lines.length < 2) return null;
    if (!lines.every(p => Number.isSafeInteger(p.cents))) throw Error(`not a whole number of cents: ${description}`);
    const sum = lines.reduce((s, p) => s + p.cents, 0);
    if (sum !== 0) throw Error(`an entry that does not balance (${sum}): ${description}`);
    const head = `${date} * ${description.replace(/[\r\n;|]/g, ' ').trim()}  ; ${tagLine}`;
    return [head, ...lines.map(p => `    ${accounts[p.account].padEnd(40)}  ${centsAmount(p.cents, commodity)}`)].join('\n') + '\n';
}

/**
 * The entries of one order: its sale, then each payment event in order. → [{ key, date, text }] (an event that moves
 * none of the seller's money has no entry).
 *
 * order: { id, number, currency, totalCents, taxCents, shippingCents, charge, platformFeeCents, sellerTransferCents,
 *   seller, paymentIntent, session, placedAt, paidEvent?, paymentFeeCents? }
 * events: the order's `order_payment_events` rows: { id, kind, chargeId, disputeId, amountCents, feeCents,
 *   transferReversedCents, at }
 * posted: the journal's `postedReversals`; source: the Stripe event being delivered, { event, at }, named by a
 *   correction as the event that completed an earlier row.
 */
export function orderEntries(order, events = [], { accounts = {}, commodities = {}, by = 'program:stripe-webhook', posted = new Map(), source = null } = {}) {
    const a = { ...SALES_ACCOUNTS, ...accounts };
    const currency = String(order.currency || 'usd').toLowerCase();
    const commodity = commodities[currency] ?? currency.toUpperCase();
    const total = order.totalCents, tax = order.taxCents ?? 0, shipping = order.shippingCents ?? 0;
    const platform = order.charge === 'platform' || order.sellerTransferCents === null || order.sellerTransferCents === undefined;
    const common = [['order', order.id], ['number', order.number], ['payment_intent', order.paymentIntent], ['by', by], ['for', order.seller]];
    const out = [];
    const push = (key, date, description, extra, postings) => {
        const text = entryText({ date, description, tagLine: tags([['entry', key], ...extra, ...common]), postings, accounts: a, commodity });
        if (text) out.push({ key, date, text });
    };
    const pushReversal = (e, reversed, postings) => push(`${e.id}+${reversed}`, dateOf(source?.at ?? e.at), `Order ${order.number} transfer reversal completed`,
        [['event', source?.event ?? e.id], ['of', e.id], ['charge', e.chargeId], ['dispute', e.disputeId], ['reversed', reversed]], postings);

    // The sale. A pre-order (`order.preorder`) is two entries: the deposit is a liability to deliver (Customer Deposits)
    // until the balance is paid, and then the balance's entry releases it to revenue with the rest of the sale. Each
    // payment carries its own tax, Stripe's fee (`depositFeeCents`, `balanceFeeCents`) and seller share.
    const pre = order.preorder ?? null;
    const feeOf = (charged, sellerCents, stripeFee) => (platform ? Math.max(0, stripeFee ?? 0) : charged - sellerCents);
    if (pre) {
        const depositCharged = pre.depositCents + pre.depositTaxCents;
        if (pre.depositEvent) {
            const fee = feeOf(depositCharged, pre.depositSellerCents, pre.depositFeeCents);
            push(pre.depositEvent, dateOf(pre.depositAt), `Order ${order.number} deposit paid`, [['event', pre.depositEvent], ['session', order.session], ['charge_for', 'deposit']], [
                { account: 'cash', cents: depositCharged - fee },
                { account: platform ? 'paymentFees' : 'platformFees', cents: fee },
                { account: 'tax', cents: -pre.depositTaxCents },
                { account: 'deposits', cents: -pre.depositCents },
            ]);
        }
        if (pre.balanceEvent) {
            const balanceCharged = pre.balanceCents + pre.balanceTaxCents;
            const fee = feeOf(balanceCharged, pre.balanceSellerCents, pre.balanceFeeCents);
            push(`sale-${order.id}`, dateOf(pre.balanceAt), `Order ${order.number} paid (balance of a pre-order)`, [['event', pre.balanceEvent], ['session', order.session], ['charge_for', 'balance']], [
                { account: 'cash', cents: balanceCharged - fee },
                { account: platform ? 'paymentFees' : 'platformFees', cents: fee },
                { account: 'deposits', cents: pre.depositCents },
                { account: 'tax', cents: -pre.balanceTaxCents },
                { account: 'shipping', cents: -shipping },
                { account: 'revenue', cents: -(pre.depositCents + pre.balanceCents - shipping) },
            ]);
        }
    } else {
        const fee = platform ? Math.max(0, order.paymentFeeCents ?? 0) : total - order.sellerTransferCents;
        push(`sale-${order.id}`, dateOf(order.placedAt), `Order ${order.number} paid`, [['event', order.paidEvent], ['session', order.session]], [
            { account: 'cash', cents: total - fee },
            { account: platform ? 'paymentFees' : 'platformFees', cents: fee },
            { account: 'tax', cents: -tax },
            { account: 'shipping', cents: -shipping },
            { account: 'revenue', cents: -(total - tax - shipping) },
        ]);
    }

    const held = new Set();
    for (const e of events) {
        const date = dateOf(e.at), ids = [['event', e.id], ['charge', e.chargeId], ['dispute', e.disputeId]];
        const back = e.amountCents;
        // A pre-order's refund is of one of its two charges, taxed as that charge was. Money back of the deposit before
        // the balance was paid is a liability released, not revenue given back.
        const onBalance = !!pre && !!e.paymentIntent && e.paymentIntent === pre.balancePaymentIntent;
        const taxBack = pre
            ? share(back, onBalance ? pre.balanceTaxCents : pre.depositTaxCents, onBalance ? pre.balanceCents + pre.balanceTaxCents : pre.depositCents + pre.depositTaxCents)
            : share(back, tax, total);
        const beforeSale = !!pre && !onBalance && !(pre.balanceAt != null && e.at >= pre.balanceAt);
        if (e.kind === 'refund' || e.kind === 'dispute_lost') {
            const contra = beforeSale ? 'deposits' : e.kind === 'refund' ? 'refunds' : 'chargebacks';
            const postings = [{ account: contra, cents: back - taxBack }, { account: 'tax', cents: taxBack }];
            let late = null;
            if (platform) {
                const from = e.kind === 'dispute_lost' && held.has(e.disputeId) ? 'disputed' : 'cash';
                postings.push({ account: from, cents: -back });
                if (e.feeCents) postings.push({ account: 'disputeFees', cents: e.feeCents }, { account: 'cash', cents: -e.feeCents });
            } else {
                const reversed = e.transferReversedCents ?? 0;
                postings.push({ account: 'cash', cents: -reversed }, { account: 'platformFees', cents: -(back - reversed) });
                ids.push(['reversed', reversed]);
                // A later event (refund.created after charge.refunded) raised the reversal of a row already posted:
                // the difference is its own entry, so the first reversal stays as it was posted and nothing counts twice.
                const had = posted.get(e.id);
                if (had !== undefined && reversed > had) late = [reversed, had];
            }
            push(e.id, date, e.kind === 'refund' ? `Order ${order.number} refunded` : `Order ${order.number} dispute lost`, ids, postings);
            if (late) pushReversal(e, late[0], [{ account: 'platformFees', cents: late[0] - late[1] }, { account: 'cash', cents: late[1] - late[0] }]);
        } else if (platform && e.kind === 'dispute_opened') {
            held.add(e.disputeId);
            push(e.id, date, `Order ${order.number} disputed`, ids, [{ account: 'disputed', cents: back }, { account: 'cash', cents: -back }]);
        } else if (platform && e.kind === 'dispute_won' && held.has(e.disputeId)) {
            held.delete(e.disputeId);
            push(e.id, date, `Order ${order.number} dispute won`, ids, [{ account: 'cash', cents: back }, { account: 'disputed', cents: -back }]);
        }
    }
    return out;
}

/**
 * The platform's side of a connected seller's charge, for the platform's own books (the account that took the charge):
 * what it keeps of the sale is its application fee (the charge less the seller's transfer), less Stripe's fee on the
 * charge when the platform pays it (`destination`; with `destination_on_behalf_of` the connected account is the
 * settlement merchant and pays it); a refund or a lost dispute that the reversed transfer does not cover lowers what
 * it kept, and a lost dispute's fee is its expense. A platform charge has no platform side (the seller's entries are all
 * there is). → [{ key, date, text }] with the keys `fee-<order id>`, the Stripe event id for each correction, and
 * `<event id>+<reversed cents>` for a transfer reversal completed later (as `orderEntries`).
 *
 * `account`: the account whose books these are (the `for:` tag). Same order and events as `orderEntries`.
 */
export function platformEntries(order, events = [], { accounts = {}, commodities = {}, by = 'program:stripe-webhook', account, posted = new Map(), source = null } = {}) {
    if (order.charge === 'platform' || order.sellerTransferCents === null || order.sellerTransferCents === undefined) return [];
    const a = { ...SALES_ACCOUNTS, ...accounts };
    const currency = String(order.currency || 'usd').toLowerCase();
    const commodity = commodities[currency] ?? currency.toUpperCase();
    const common = [['order', order.id], ['number', order.number], ['payment_intent', order.paymentIntent], ['by', by], ['for', account], ['seller', order.seller]];
    const out = [];
    const push = (key, date, description, extra, postings) => {
        const text = entryText({ date, description, tagLine: tags([['entry', key], ...extra, ...common]), postings, accounts: a, commodity });
        if (text) out.push({ key, date, text });
    };
    const feeEntry = (key, date, description, event, charged, sellerCents, stripeFeeCents) => {
        const kept = charged - sellerCents;
        const stripeFee = order.charge === 'destination' ? Math.max(0, stripeFeeCents ?? 0) : 0;
        push(key, date, description, [['event', event], ['session', order.session]], [
            { account: 'cash', cents: kept - stripeFee },
            { account: 'paymentFees', cents: stripeFee },
            { account: 'applicationFees', cents: -kept },
        ]);
    };
    // A pre-order has two charges: the platform keeps its application fee of each when that charge is received, with
    // Stripe's fee on it (the seller's liability to deliver is the seller's books' side).
    const pre = order.preorder ?? null;
    if (pre) {
        if (pre.depositEvent)
            feeEntry(`fee-${pre.depositEvent}`, dateOf(pre.depositAt), `Order ${order.number} application fee (deposit)`, pre.depositEvent, pre.depositCents + pre.depositTaxCents, pre.depositSellerCents, pre.depositFeeCents);
        if (pre.balanceEvent)
            feeEntry(`fee-${order.id}`, dateOf(pre.balanceAt), `Order ${order.number} application fee (balance)`, pre.balanceEvent, pre.balanceCents + pre.balanceTaxCents, pre.balanceSellerCents, pre.balanceFeeCents);
    } else feeEntry(`fee-${order.id}`, dateOf(order.placedAt), `Order ${order.number} application fee`, order.paidEvent, order.totalCents, order.sellerTransferCents, order.paymentFeeCents);
    for (const e of events) {
        if (e.kind !== 'refund' && e.kind !== 'dispute_lost') continue;
        const ids = [['event', e.id], ['charge', e.chargeId], ['dispute', e.disputeId]];
        const reversed = e.transferReversedCents ?? 0, bear = e.amountCents - reversed, lost = e.kind === 'dispute_lost';
        const contra = lost ? 'chargebacks' : 'refunds';
        push(e.id, dateOf(e.at), `Order ${order.number} ${lost ? 'dispute lost' : 'refunded'} (platform share)`, [...ids, ['reversed', reversed]], [
            { account: contra, cents: bear },
            { account: 'cash', cents: -bear },
            ...(lost && e.feeCents ? [{ account: 'disputeFees', cents: e.feeCents }, { account: 'cash', cents: -e.feeCents }] : []),
        ]);
        const had = posted.get(e.id);
        if (had !== undefined && reversed > had)
            push(`${e.id}+${reversed}`, dateOf(source?.at ?? e.at), `Order ${order.number} transfer reversal completed (platform share)`,
                [['event', source?.event ?? e.id], ['of', e.id], ['charge', e.chargeId], ['dispute', e.disputeId], ['reversed', reversed]],
                [{ account: contra, cents: had - reversed }, { account: 'cash', cents: reversed - had }]);
    }
    return out;
}

/**
 * A Stripe payout (`payout.paid`) as a transfer from the Stripe balance to the bank's ledger. The key is the event id.
 * payout: { eventId, payoutId, amountCents, currency, at, account }
 */
export function payoutEntry(payout, { accounts = {}, commodities = {}, by = 'program:stripe-webhook' } = {}) {
    const a = { ...SALES_ACCOUNTS, ...accounts };
    const currency = String(payout.currency || 'usd').toLowerCase();
    const commodity = commodities[currency] ?? currency.toUpperCase();
    const tagLine = tags([['entry', payout.eventId], ['event', payout.eventId], ['payout', payout.payoutId], ['by', by], ['for', payout.account]]);
    const text = entryText({ date: dateOf(payout.at), description: `Payout ${payout.payoutId} to the bank`, tagLine, postings: [{ account: 'bank', cents: payout.amountCents }, { account: 'cash', cents: -payout.amountCents }], accounts: a, commodity });
    return text ? { key: payout.eventId, date: dateOf(payout.at), text } : null;
}

/** The transfer reversal each posted refund or lost dispute carries: Map of the row's key → the most cents its entries hold. */
export function postedReversals(journalText) {
    const out = new Map();
    for (const m of String(journalText ?? '').matchAll(/^\d{4}-\d\d-\d\d[^\n;]*;([^\n]*)$/gm)) {
        const tag = name => new RegExp(`(?:^|[\\s,])${name}:([^,\\s]+)`).exec(m[1])?.[1];
        const reversed = tag('reversed'), key = tag('of') ?? tag('entry');
        if (reversed !== undefined && key) out.set(key, Math.max(out.get(key) ?? 0, Number(reversed)));
    }
    return out;
}

/** The keys a journal's text already holds (its `entry:` tags). */
export function postedKeys(journalText) {
    const keys = new Set();
    for (const m of String(journalText ?? '').matchAll(/^\d{4}-\d\d-\d\d[^\n;]*;[^\n]*?\bentry:([^,\s]+)/gm)) keys.add(m[1]);
    return keys;
}

/** The text to append to the journal: the entries it does not hold yet, each after one blank line ('' when none). */
export function entriesToAppend(journalText, entries) {
    const have = postedKeys(journalText);
    const fresh = entries.filter(e => !have.has(e.key));
    if (!fresh.length) return '';
    const sep = !journalText || journalText.endsWith('\n\n') ? '' : journalText.endsWith('\n') ? '\n' : '\n\n';
    return sep + fresh.map(e => e.text).join('\n');
}

/** A sales journal's first text: what it is, the accounts it posts to with their types, and the commodity. */
export function salesJournalHeader({ seller, accounts = {}, commodity = null }) {
    const a = { ...SALES_ACCOUNTS, ...accounts };
    return [
        `; Sales of ${seller}, posted by the platform from its orders (hledger journal; https://hledger.org/journal.html).`,
        '; One entry set per order event, keyed by its entry: tag; each names its order, its Stripe ids and who posted it.',
        '; Include it from the books: include sales.journal (docs/formats.md § companies, sales into the books).',
        ...(commodity ? [`commodity ${commodity}`] : []),
        ...Object.keys(SALES_ACCOUNTS).filter(k => !NOT_DECLARED.has(k)).map(k => `account ${a[k].padEnd(38)}  ; type: ${SALES_ACCOUNT_TYPES[k]}`),
        '',
    ].join('\n');
}
