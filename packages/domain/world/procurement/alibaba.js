/**
 * Alibaba.com, the buyer's side (openapi.alibaba.com, read 2026-11-23; docs/procurement.md § Alibaba.com). A marketplace:
 * one service, many sellers, many buyers. Every call is signed by the app (service account `alibaba`: APP_KEY,
 * APP_SECRET) and made with ONE buyer's access token, from that buyer's connected Alibaba.com account (`connection`):
 * never a platform credential, never another buyer's. All signing and answer reading is ../alibaba.js `call`.
 *
 *   quote    /eco/buyer/product/description (the SKU's ladder, MOQ, status, the seller's company id), then
 *            /eco/buyer/product/inventory (the SKU's stock from the dispatch country) and /shipping/freight/calculate
 *            (the options to the ship-to). The line is the ladder band that holds the qty; the order cost is the
 *            cheapest freight option in USD. The seller is the quote's `party` (`alibaba:<eCompanyId>`).
 *   order    the three reads again (REVALIDATION: price, MOQ, availability, stock, carrier, dispatch and freight fee
 *            must be as quoted, and the quote must be inside our window), then ONE /buynow/order/create with our
 *            reference as `channel_refer_id`. Creating an order is not paying it: the answer's `pay_url` is where the
 *            buyer pays. Payment by API (/alibaba/dropshipping/order/pay) needs the buyer's browser (IP, user agent,
 *            screen) which an agent cannot truthfully give, so it is not built. No idempotency key is documented: a
 *            lost answer is `unknown` and is never sent again.
 *   status   /alibaba/order/get (the trade status, docId 131), /alibaba/order/pay/result/query (the payment) and
 *            /order/logistics/tracking/get (the packages).
 *   cancel   /alibaba/order/cancel: an act, sent once.
 *
 * A refusal Alibaba.com answered (SYSTEM, ISV, an HTTP 4xx, a 429) is a ProviderRefused below 500: nothing was done.
 * Its back end failing (ISP, a 5xx, no answer) is passed on as it is: on an act the runner reads it as `unknown`.
 * No refund API exists: refunds are not supported here.
 */
import { ProviderRefused } from '../shipping.js';
import { AlibabaRefused, GATEWAY, SERVICE, call, freightOf, inventoryOf, ladderPrice, orderCreated, orderOf, packagesOf, payResultOf, productOf } from '../alibaba.js';

/** How long a quote is good for: ours. Alibaba.com states no validity for a price or a freight quote. */
export const QUOTE_WINDOW_MS = 30 * 60_000;
/** BuyNow refuses an order above USD 5000 (error 480006, docId 104). */
export const BUYNOW_MAX_CENTS = 500_000;
const DEFAULT_FROM = 'CN';

/** A refusal Alibaba.com answered → ProviderRefused (< 500: nothing was done); its back end failing stays as it is. */
const refusalOf = (e) => (e instanceof AlibabaRefused && e.kind !== 'isp' ? new ProviderRefused(`Alibaba.com: ${e.message}`, e.status >= 500 ? 422 : e.status, e.body) : e);

async function ask(ctx, path, params) {
    if (!ctx.connection?.accessToken) throw new ProviderRefused('no Alibaba.com buyer account is connected: nothing was sent', 401);
    try { return await call(ctx.send, path, params, { app: ctx.fields, accessToken: ctx.connection.accessToken, now: ctx.now }); }
    catch (e) { throw refusalOf(e); }
}

/** `skus.alibaba` = `<productId>:<skuId>` → { productId, skuId }, or null when the need names no Alibaba.com SKU. */
export function skuOf(need) {
    const m = /^(\d+):(\d+)$/.exec(String(need?.skus?.alibaba ?? '').trim());
    return m ? { productId: m[1], skuId: m[2] } : null;
}

const cents = (usd) => Math.round(usd * 100);
const refused = (message, body = null) => new ProviderRefused(`Alibaba.com: ${message}`, 422, body);

/**
 * What Alibaba.com says now of one SKU at a qty, shipped from `from` to `to`: { product, sku, band, stock, freight
 * (the USD options from `from`), read }. Refused (ProviderRefused 422) when the product cannot be bought as asked: not
 * online, an inquiry product, a country-risk product, no seller id, the SKU absent or not NORMAL, the qty below the MOQ,
 * no ladder band, or a price not in USD (nothing is converted).
 */
export async function offerOf({ productId, skuId, qty, from, to }, ctx) {
    const country = to?.country ?? null;
    const product = productOf(await ask(ctx, '/eco/buyer/product/description', { query_req: { product_id: productId, ...(country ? { country, ship_to_country: country } : {}), currency: 'USD' } }));
    if (product.online !== true) throw refused(`product ${productId} is not online (${product.status ?? 'no status stated'})`);
    if (product.inquiry === true) throw refused(`product ${productId} is sold by inquiry only, not BuyNow`);
    if (product.countryRisk === true) throw refused(`product ${productId} is restricted for ${country ?? 'the ship-to country'}`);
    if (!product.company) throw refused(`product ${productId} names no seller company (eCompanyId): the seller cannot be pinned`);
    const sku = product.skus.find((s) => s.skuId === skuId);
    if (!sku) throw refused(`product ${productId} has no SKU ${skuId}`);
    if (sku.status !== 'NORMAL') throw refused(`SKU ${skuId} is ${sku.status ?? 'of no stated status'}, not NORMAL`);
    if (product.moq !== null && qty < product.moq) throw refused(`${qty} is below the minimum order of ${product.moq} (MOQ) of product ${productId}`);
    const band = ladderPrice(sku.ladder, qty);
    if (!band) throw refused(`SKU ${skuId} has no ladder price for ${qty}`);
    if (band.currency !== 'USD') throw refused(`SKU ${skuId} is priced in ${band.currency}: only USD is planned (nothing is converted)`);
    const inv = inventoryOf(await ask(ctx, '/eco/buyer/product/inventory', { inv_req: { product_id: productId, shipping_from: from, ...(country ? { ship_to: country } : {}) } }));
    const stock = inv.get(skuId);
    let freight = null, freightWhy = null;
    if (!country) freightWhy = 'no ship-to country';
    else {
        try {
            const all = freightOf(await ask(ctx, '/shipping/freight/calculate', { product_id: productId, quantity: qty, destination_country: country, ...(to?.postal ? { zip_code: to.postal } : {}), dispatch_location: from }));
            freight = all.filter((f) => f.fee && f.fee.currency === 'USD' && (!f.from || f.from === from));
            if (!freight.length) freightWhy = all.length ? `no freight option in USD from ${from} (${[...new Set(all.map((f) => f.fee?.currency ?? 'no fee'))].join(', ')})` : `no freight option from ${from} to ${country}`;
        } catch (e) {
            if (!(e instanceof ProviderRefused)) throw e;
            freightWhy = e.message;
        }
    }
    return { product, sku, band, stock: stock && (!stock.from || stock.from === from) ? stock.count : null, freight: freight?.length ? freight : null, freightWhy, read: new Date(ctx.now()).toISOString() };
}

const cheapest = (options) => [...options].sort((a, b) => a.fee.amount - b.fee.amount || (a.days?.[1] ?? 99) - (b.days?.[1] ?? 99))[0];

export async function quote(need, ctx) {
    const id = skuOf(need);
    if (!id) return null;
    const from = need.shipFrom ?? DEFAULT_FROM;
    const o = await offerOf({ ...id, qty: need.qty, from, to: ctx.shipTo }, ctx);
    const f = o.freight ? cheapest(o.freight) : null;
    // A trade term other than DDP leaves duties and taxes to the buyer at the border: not stated, so unknown (never 0).
    const unknownCosts = [...(f ? [] : ['freight']), ...(f?.tradeTerm === 'DDP' ? [] : ['duties', 'taxes'])];
    return {
        sku: `${id.productId}:${id.skuId}`,
        qty: need.qty,
        unitCents: Math.round(o.band.price * 100 * 1e4) / 1e4,
        cents: cents(o.band.price * need.qty),
        orderCents: f ? cents(f.fee.amount) : null,
        stock: o.stock,
        leadDays: f?.days ?? null,
        door: 'api',
        url: o.product.url ?? undefined,
        party: `alibaba:${o.product.company}`,
        unknownCosts,
        expiresAt: new Date(ctx.now() + QUOTE_WINDOW_MS).toISOString(),
        source: `Alibaba.com product ${id.productId} SKU ${id.skuId} read ${o.read}: ${o.band.price} ${o.band.currency} each at ${need.qty} (MOQ ${o.product.moq ?? 'not stated'}), stock ${o.stock ?? 'not stated'} from ${from}, ${f ? `freight ${f.vendorName ?? f.vendorCode} ${f.fee.amount} USD ${f.tradeTerm ?? ''} ${f.days ? `${f.days[0]}-${f.days[1]} days` : ''}`.trim() : `freight not known (${o.freightWhy})`}; duties and taxes ${f?.tradeTerm === 'DDP' ? 'included (DDP)' : 'not stated'}`,
        detail: {
            productId: id.productId, skuId: id.skuId, company: o.product.company, seller: o.product.seller, moq: o.product.moq,
            unitPrice: o.band.price, currency: o.band.currency, dispatch: from,
            freight: f ? { vendorCode: f.vendorCode, vendorName: f.vendorName, type: f.type, tradeTerm: f.tradeTerm, fee: f.fee, days: f.days, from: f.from ?? from } : null,
            ...(f ? {} : { freightWhy: o.freightWhy }),
        },
    };
}

/** What moved between a quote and the offer now, in words; empty when nothing did. */
export function movedOf(q, o, qty) {
    const d = q.detail ?? {};
    const moved = [];
    if (`alibaba:${o.product.company}` !== q.party) moved.push(`seller ${q.party} → alibaba:${o.product.company}`);
    if (o.band.price !== d.unitPrice || o.band.currency !== d.currency) moved.push(`unit price ${d.unitPrice} ${d.currency} → ${o.band.price} ${o.band.currency}`);
    if ((o.product.moq ?? null) !== (d.moq ?? null)) moved.push(`MOQ ${d.moq ?? 'not stated'} → ${o.product.moq ?? 'not stated'}`);
    if (o.stock !== null && o.stock < qty) moved.push(`stock ${o.stock}, ${qty} needed`);
    const f = d.freight;
    if (!f) moved.push('the quote has no freight option');
    else {
        const now = (o.freight ?? []).find((x) => x.vendorCode === f.vendorCode && (x.from ?? d.dispatch) === f.from);
        if (!now) moved.push(`carrier ${f.vendorCode} from ${f.from} is not offered now`);
        else if (now.fee.amount !== f.fee.amount || now.fee.currency !== f.fee.currency) moved.push(`freight ${f.fee.amount} ${f.fee.currency} → ${now.fee.amount} ${now.fee.currency}`);
    }
    return moved;
}

/** One `/buynow/order/create` request's parameters: our reference, the lines by product and SKU, the carrier and dispatch, the ship-to. */
export function orderParams(o, { vendorCode, dispatch }) {
    const to = o.shipTo ?? {};
    const phone = String(to.phone ?? '').trim();
    return {
        channel_refer_id: o.reference,
        product_list: o.lines.map((l) => ({ product_id: l.quote.detail.productId, sku_id: l.quote.detail.skuId, quantity: String(l.qty) })),
        logistics_detail: {
            carrier_code: vendorCode,
            dispatch_location: dispatch,
            shipment_address: {
                contact_person: to.name,
                address: [to.line1, to.line2].filter(Boolean).join(', '),
                city: to.city,
                ...(to.region ? { province: to.region, province_code: to.region } : {}),
                country: to.countryName ?? to.country,
                country_code: to.country,
                zip: to.postal,
                ...(phone ? { telephone: { country: '', area: '', number: phone } } : {}),
            },
        },
    };
}

export async function order(o, ctx) {
    const now = ctx.now();
    if (!o.lines.length) throw new ProviderRefused('Alibaba.com: an order has no lines', 400);
    const quotes = o.lines.map((l) => l.quote);
    const expired = quotes.find((q) => !q.expiresAt || Date.parse(q.expiresAt) < now);
    if (expired) throw Object.assign(new ProviderRefused(`quote_changed: the Alibaba.com quote of ${expired.sku} expired at ${expired.expiresAt ?? 'an unstated time'}; quote again; nothing was sent`, 409, { code: 'quote_changed', moved: ['expired'] }), { code: 'quote_changed' });
    const carriers = [...new Set(quotes.map((q) => `${q.detail?.freight?.vendorCode}|${q.detail?.dispatch}`))];
    if (carriers.length !== 1 || !quotes[0].detail?.freight) throw new ProviderRefused(`Alibaba.com takes one carrier and one dispatch place per order; these lines were quoted with ${carriers.join(', ')}: nothing was sent`, 409, { code: 'carriers_differ' });
    if (quotes.reduce((s, q) => s + q.cents + (q.orderCents ?? 0), 0) > BUYNOW_MAX_CENTS) throw new ProviderRefused('Alibaba.com BuyNow takes orders up to USD 5000 (480006): nothing was sent', 409, { code: 'buynow_cap' });
    const { vendorCode } = quotes[0].detail.freight;
    const dispatch = quotes[0].detail.dispatch;
    // REVALIDATION: every read again; nothing is sent if anything moved. A read that fails sends nothing too.
    const moved = [];
    for (const l of o.lines) {
        let now2;
        try { now2 = await offerOf({ productId: l.quote.detail.productId, skuId: l.quote.detail.skuId, qty: l.qty, from: dispatch, to: o.shipTo }, ctx); }
        catch (e) { throw new ProviderRefused(`quote_changed: ${l.quote.sku} could not be read again (${e.message}): nothing was sent`, e instanceof ProviderRefused ? 409 : 424, { code: 'quote_changed' }); }
        moved.push(...movedOf(l.quote, now2, l.qty).map((m) => `${l.quote.sku}: ${m}`));
    }
    if (moved.length) throw Object.assign(new ProviderRefused(`quote_changed: ${moved.join('; ')}; nothing was sent`, 409, { code: 'quote_changed', moved }), { code: 'quote_changed' });
    // The one act. An ISP failure or a lost answer is unknown (it may exist): the caller never sends it again.
    const created = orderCreated(await ask(ctx, '/buynow/order/create', orderParams(o, { vendorCode, dispatch })));
    return {
        supplierOrderId: created.tradeId,
        // Created is not paid: the buyer pays at pay_url. No chargedCents: nothing was charged.
        payment: { state: 'due', ...(created.payUrl ? { url: created.payUrl } : {}), at: new Date(now).toISOString() },
        detail: { tradeId: created.tradeId, carrier: vendorCode, dispatch, revalidatedAt: new Date(now).toISOString() },
    };
}

/** An order's packages as procurement keeps them: { carrier, number, url, status, events }. */
export const trackingOf = (body) => packagesOf(body).map((p) => ({ carrier: p.carrier, number: p.trackingNumber, url: p.url, status: p.status, ...(p.said ? { said: p.said } : {}), events: p.events }));

/**
 * One read of an order: { state (null keeps the state it had), payment: { state, said, url? }, tracking, said, detail }.
 * The payment is the pay result's when it reads, else the trade status's. Tracking that cannot be read is left out
 * (the order keeps what it had); the order itself must read.
 */
export async function status(o, ctx) {
    const got = orderOf(await ask(ctx, '/alibaba/order/get', { e_trade_id: o.supplierOrderId }));
    let pay = null, tracking;
    try { pay = payResultOf(await ask(ctx, '/alibaba/order/pay/result/query', { trade_id: o.supplierOrderId })); } catch { /* the trade status says the payment */ }
    try { tracking = trackingOf(await ask(ctx, '/order/logistics/tracking/get', { trade_id: o.supplierOrderId })); } catch { /* kept as it was */ }
    const payState = pay && pay.payment !== 'unknown' ? pay.payment : got.payment;
    return {
        state: got.state,
        ...(payState ? { payment: { state: payState, said: pay?.said ?? got.said, ...(pay?.payUrl ? { url: pay.payUrl } : {}), ...(pay?.reason ? { reason: pay.reason } : {}) } } : {}),
        ...(tracking ? { tracking } : {}),
        said: got.said,
        detail: { total: got.total, products: got.products, shipping: got.shipping, vat: got.vat, duty: got.duty, payStep: got.payStep, carrier: got.carrier },
    };
}

export async function cancel(o, ctx) {
    await ask(ctx, '/alibaba/order/cancel', { trade_id: o.supplierOrderId });
    return { state: 'cancelled' };
}

export default {
    service: SERVICE,
    name: 'Alibaba.com',
    kinds: ['part'],
    /** A buyer supplier: every call is made as the paying owner's connected Alibaba.com account (run.js). */
    buyer: SERVICE,
    /** Only a need that names an Alibaba.com product and SKU is asked. */
    takes: (need) => skuOf(need) !== null,
    access: 'openapi.alibaba.com: an app approved by Alibaba.com GGS operations for the buyer product and transaction API groups (APP_KEY, APP_SECRET), and the paying buyer\'s own Alibaba.com account (registered outside mainland China) connected to CommandAGI',
    needs: { quote: ['APP_KEY', 'APP_SECRET'], order: ['APP_KEY', 'APP_SECRET'], status: ['APP_KEY', 'APP_SECRET'], cancel: ['APP_KEY', 'APP_SECRET'] },
    base: () => GATEWAY,
    quote,
    order,
    status,
    cancel,
};
