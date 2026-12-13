/**
 * ALIBABA.COM OPEN PLATFORM, ONE PROTOCOL (docs/alibaba.md). Pure: no network, no clock of its own. Every caller gives
 * its `send` (request → `{ status, headers, body }`), the app's fields and the buyer's token; this module builds the
 * signed request and reads the answer. The catalog adapter (api-worker `supplier-connectors/alibaba.ts`), the purchase
 * module (`procurement/alibaba.js`), the tracking provider (`shipping/alibaba.js`), the connected account's token calls
 * and the generic `integration_call` signer all sign through `signedForm`, so there is one signature in the tree.
 *
 * What is read from where (openapi.alibaba.com, read 2026-11-23; docs/alibaba.md § sources):
 *
 *   gateway     https://openapi-api.alibaba.com/rest<api path>; the API is named by its path, never a `method`
 *               parameter (docId 57–61, 2025-07-21)
 *   signature   every parameter but `sign` and file bytes, empty values dropped, sorted by name (ASCII), written
 *               `k1v1k2v2…`, the API path in front; HMAC-SHA256 keyed by the app secret, hex in upper case
 *               (docId 59; its worked example is a test vector in tests/workbench/alibaba.test.mjs)
 *   envelope    a failed call answers its request id and an error `code` of one of three kinds (docId 63): SYSTEM
 *               (the platform refused the request: authority, frequency, parameters), ISV (a business rule refused
 *               it: nothing was done), ISP (the back end failed: for an act, it may have been done)
 *   push        `Authorization: hex(HMAC-SHA256(app_key + raw body, app_secret))`, lower case (docId 132, 2025-05-15)
 *
 * What is NOT documented and so is not assumed here: the codes inside each kind (only their kinds), the event codes of
 * a shipment's tracking other than `DELIVERED`, the serialization of a nested parameter (sent as JSON text, which the
 * official Java SDK does; unverified), rate limits (set per app category, unpublished), and a sandbox (none).
 */

export const GATEWAY = 'https://openapi-api.alibaba.com';
export const REST = '/rest';
export const AUTHORIZE_URL = 'https://openapi-auth.alibaba.com/oauth/authorize';
/** The service whose account holds the app's key and secret (docs/services.md): `alibaba.APP_KEY`, `alibaba.APP_SECRET`. */
export const SERVICE = 'alibaba';
export const APP_FIELDS = Object.freeze(['APP_KEY', 'APP_SECRET']);

/**
 * THE OPERATIONS THIS TREE CALLS, AND WHAT EACH DOES. The classification is the authority boundary's
 * (`integration-guard.ts`): an RPC is classed by its path, never by its HTTP verb (every Alibaba.com API answers GET
 * and POST alike), and a path not listed here is `sensitive`, so an unknown call never passes as a read.
 */
export const OPERATIONS = Object.freeze({
    '/eco/buyer/product/description': { kind: 'read', what: 'one product: its SKUs, ladder prices, MOQ, status (docId: cid 7)' },
    '/eco/buyer/product/batch/description': { kind: 'read', what: 'products by id, in a batch' },
    '/eco/buyer/product/inventory': { kind: 'read', what: "one product's SKU stock from one dispatch country" },
    '/eco/buyer/product/batch/inventory': { kind: 'read', what: 'stock of products by id, in a batch' },
    '/eco/buyer/product/search': { kind: 'read', what: 'a keyword search (a partial list)' },
    '/eco/buyer/product/check': { kind: 'read', what: 'the ids of the products the app may sell, by product type, paged' },
    '/eco/buyer/product/keyattributes': { kind: 'read', what: "a product's key attributes" },
    '/shipping/freight/calculate': { kind: 'read', what: 'freight for one product and quantity to a country' },
    '/order/freight/calculate': { kind: 'read', what: 'freight for SKUs and quantities to an address' },
    '/alibaba/order/get': { kind: 'read', what: 'one order: status, amounts, lines' },
    '/alibaba/order/list': { kind: 'read', what: "the buyer's orders, paged" },
    '/alibaba/order/pay/result/query': { kind: 'read', what: "an order's payment status" },
    '/order/merge/pay/query': { kind: 'read', what: 'which orders may be paid together' },
    '/order/logistics/tracking/get': { kind: 'read', what: "an order's packages and their events" },
    '/order/logistics/query': { kind: 'read', what: "an order's logistics status" },
    '/alibaba/order/fund/query': { kind: 'read', what: "an order's fees" },
    '/buynow/order/create': { kind: 'sensitive', what: 'creates an order (money is then due)' },
    '/alibaba/dropshipping/order/pay': { kind: 'sensitive', what: "pays orders with the buyer's saved card or PayPal" },
    '/alibaba/order/cancel': { kind: 'sensitive', what: 'cancels an order' },
    '/auth/token/create': { kind: 'sensitive', what: 'exchanges an authorization code for tokens' },
    '/auth/token/refresh': { kind: 'write', what: "renews the buyer's tokens" },
    '/alibaba/icbu/product/listing/v2': { kind: 'sensitive', what: "seller: publishes a listing on the seller's store" },
    '/alibaba/icbu/product/update/v2': { kind: 'sensitive', what: "seller: changes a listing" },
    '/alibaba/icbu/product/delete': { kind: 'sensitive', what: 'seller: deletes a listing' },
    '/alibaba/icbu/product/get/v2': { kind: 'read', what: "seller: one of the seller's listings" },
    '/alibaba/icbu/product/search/v2': { kind: 'read', what: "seller: the seller's listings" },
});

/** How an RPC path is classed: `read`, `write` or `sensitive`; an unknown path is `sensitive`. */
export const operationKind = path => OPERATIONS[normalPath(path)]?.kind ?? 'sensitive';
/** A path as the platform names it: `/rest` and a query stripped, one leading slash. */
export function normalPath(path) {
    let p = String(path ?? '').split('?')[0].trim();
    try { if (/^https?:\/\//i.test(p)) p = new URL(p).pathname; } catch { /* not a URL */ }
    if (p.startsWith(REST + '/')) p = p.slice(REST.length);
    return `/${p.replace(/^\/+/, '').replace(/\/+$/, '')}`;
}

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
async function hmac(secret, text) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

/** A parameter's value as it is signed and sent: an object or a list is JSON text (the official SDK's way; unverified). */
export const paramText = v => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The text a request is signed over: the API path, then each non-empty parameter but `sign`, sorted, `k` then `v`. */
export function stringToSign(path, params) {
    const kept = Object.entries(params).filter(([k, v]) => k !== 'sign' && v !== undefined && v !== null && v !== '');
    kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return normalPath(path) + kept.map(([k, v]) => `${k}${paramText(v)}`).join('');
}

/** The signature of a request: HMAC-SHA256 of {@link stringToSign} keyed by the app secret, upper-case hex. */
export async function sign(path, params, secret) {
    if (!secret) throw Object.assign(Error('alibaba: the app secret is not set (alibaba.APP_SECRET)'), { status: 503 });
    return (await hmac(secret, stringToSign(path, params))).toUpperCase();
}

/**
 * The signed form of one call: the system parameters (`app_key`, `timestamp` in ms, `sign_method`, the buyer's
 * `access_token` when given) beside the business parameters, and `sign`. → the request `{ method: 'POST', path,
 * form }` a runner's `send` takes (its base is {@link GATEWAY}).
 */
export async function signedForm(path, params, { appKey, appSecret, accessToken = null, now }) {
    if (!appKey) throw Object.assign(Error('alibaba: the app key is not set (alibaba.APP_KEY)'), { status: 503 });
    if (typeof now !== 'function') throw Error('alibaba: signedForm needs the caller\'s clock');
    const p = normalPath(path);
    const all = { ...Object.fromEntries(Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '')), app_key: appKey, timestamp: String(now()), sign_method: 'sha256', ...(accessToken ? { access_token: accessToken } : {}) };
    const form = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, paramText(v)]));
    form.sign = await sign(p, form, appSecret);
    return { method: 'POST', path: `${REST}${p}`, form };
}

/** The push signature: lower-case hex HMAC-SHA256 of app key + the raw body, keyed by the app secret (docId 132). */
export const pushSignature = (appKey, rawBody, appSecret) => hmac(appSecret, `${appKey}${rawBody}`);

/** A refusal or a failure Alibaba.com answered, with its kind (docId 63), its code and request id as it said them. */
export class AlibabaRefused extends Error {
    constructor(message, { status, kind, code = null, requestId = null, body = null }) {
        super(message);
        this.name = 'AlibabaRefused';
        this.status = status;
        /** `system` (the platform refused the request), `isv` (a business rule refused it), `isp` (its back end failed), `http`, `rate`. */
        this.kind = kind;
        this.code = code;
        this.requestId = requestId;
        this.body = body;
    }
}

const KIND = { SYSTEM: 'system', ISV: 'isv', ISP: 'isp' };
/**
 * The body of an answer, or the refusal it is. HTTP 429 is `rate`; another 4xx is `http` (refused); a 5xx is `isp`
 * (it may have acted). A 2xx body that carries an error `code` (anything but "0") is refused by its `type`'s kind;
 * an eco API's `result.result_code` other than "200" is a business refusal (`isv`), with its `result_msg`.
 */
export function answerBody(answer, what = 'Alibaba.com') {
    const b = answer?.body;
    const rid = b && typeof b === 'object' ? b.request_id ?? null : null;
    if (answer.status === 429) throw new AlibabaRefused(`${what}: limited (429)`, { status: 429, kind: 'rate', requestId: rid, body: b });
    if (answer.status >= 500) throw new AlibabaRefused(`${what}: answered ${answer.status}`, { status: answer.status, kind: 'isp', requestId: rid, body: b });
    if (answer.status >= 400) throw new AlibabaRefused(`${what}: answered ${answer.status}${b?.message ? `: ${b.message}` : ''}`, { status: answer.status, kind: 'http', code: b?.code ?? null, requestId: rid, body: b });
    if (!b || typeof b !== 'object') throw new AlibabaRefused(`${what}: the answer is not JSON`, { status: 502, kind: 'isp', body: b });
    if (b.code !== undefined && b.code !== null && String(b.code) !== '0') {
        const kind = KIND[String(b.type ?? '').toUpperCase()] ?? 'isv';
        const status = kind === 'isp' ? 502 : kind === 'system' ? 403 : 422;
        throw new AlibabaRefused(`${what}: ${b.code}${b.message ? ` ${b.message}` : ''}${rid ? ` (request ${rid})` : ''}`, { status, kind, code: String(b.code), requestId: rid, body: b });
    }
    const r = b.result;
    if (r && typeof r === 'object' && r.result_code !== undefined && String(r.result_code) !== '200')
        throw new AlibabaRefused(`${what}: ${r.result_code}${r.result_msg ? ` ${r.result_msg}` : ''}`, { status: 422, kind: 'isv', code: String(r.result_code), requestId: rid, body: b });
    return b;
}

/** Make one signed call and read its answer. `send` is the runner's; `app` the service account's fields. */
export async function call(send, path, params, { app, accessToken = null, now }) {
    const req = await signedForm(path, params, { appKey: app?.APP_KEY, appSecret: app?.APP_SECRET, accessToken, now });
    return answerBody(await send(req), normalPath(path));
}

// ── the catalog ──────────────────────────────────────────────────────────────────────────────────────────────────

const num = v => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/** A flag as the answers write it: a boolean, or the text "true"/"false" (the documented samples do both). */
const flag = v => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : null);
const str = v => (v === undefined || v === null || v === '' ? null : String(v));

/**
 * One product from `/eco/buyer/product/description` (`result.result_data`) → { productId, title, url, description,
 * category, images, currency, moq, online, inquiry, countryRisk, company, seller, skus } with each SKU `{ skuId, status,
 * unit, image, ladder: [{ min, max, price, currency }], options }`. A field the answer lacks stays null; a SKU's
 * options are read from `sku_attr_list` (name → value).
 */
export function productOf(body) {
    const d = body?.result?.result_data;
    if (!d || typeof d !== 'object') throw new AlibabaRefused('Alibaba.com: the product answer has no result_data', { status: 502, kind: 'isp', body });
    const skus = (Array.isArray(d.skus) ? d.skus : []).map(s => ({
        skuId: str(s.sku_id),
        status: str(s.status),
        unit: str(s.unit),
        image: str(s.image),
        ladder: (Array.isArray(s.ladder_price) ? s.ladder_price : [])
            .map(l => ({ min: num(l.min_quantity), max: num(l.max_quantity), price: num(l.price), currency: str(l.currency) }))
            .filter(l => l.min !== null && l.min > 0 && l.price !== null && l.currency),
        options: Object.fromEntries((Array.isArray(s.sku_attr_list) ? s.sku_attr_list : []).filter(a => a?.attr_name_desc && a?.attr_value_desc).map(a => [String(a.attr_name_desc), String(a.attr_value_desc)])),
    })).filter(s => s.skuId);
    return {
        productId: str(d.product_id),
        title: str(d.title),
        url: str(d.detail_url),
        description: str(d.description),
        category: str(d.category),
        images: (Array.isArray(d.images) ? d.images : []).map(String).filter(Boolean),
        currency: str(d.currency),
        moq: num(d.min_order_quantity),
        online: d.status === undefined ? null : d.status === 'PRODUCT_ONLINE',
        status: str(d.status),
        inquiry: flag(d.is_inquiry),
        countryRisk: flag(d.is_country_risk),
        /** The seller's company id: what the advanced freight quote takes, and the purchasing party. */
        company: str(d.eCompanyId),
        seller: str(d.supplier),
        skus,
    };
}

/** `/eco/buyer/product/inventory` → Map skuId → { count, unit, from }. A SKU the answer does not list is absent (unknown). */
export function inventoryOf(body) {
    const out = new Map();
    for (const g of Array.isArray(body?.result?.result_data) ? body.result.result_data : [])
        for (const i of Array.isArray(g?.inventory_list) ? g.inventory_list : []) {
            const count = num(i.inventory_count);
            if (i.sku_id === undefined || count === null) continue;
            out.set(String(i.sku_id), { count, unit: str(i.inventory_unit), from: str(g.shipping_from) });
        }
    return out;
}

/** `/eco/buyer/product/check` → { ids, total }: one page of the ids the app may sell (`result_total` when given). */
export function productIdsOf(body) {
    const ids = (Array.isArray(body?.result?.result_data) ? body.result.result_data : []).map(String);
    return { ids, total: num(body?.result?.result_total) };
}

/**
 * The unit price of `qty` on a SKU's ladder: the break whose range holds it (`max` −1: no top), else null. A ladder
 * band has a top here, unlike the quantity terms' floors; a quantity past every band is not priced (no guess).
 */
export function ladderPrice(ladder, qty) {
    const band = (ladder ?? []).find(l => qty >= l.min && (l.max === null || l.max === -1 || qty <= l.max));
    return band ? { price: band.price, currency: band.currency } : null;
}

// ── freight ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `/shipping/freight/calculate` or `/order/freight/calculate` (`value`) → [{ vendorCode, vendorName, type, tradeTerm, fee, days, from, to }]. */
export function freightOf(body) {
    return (Array.isArray(body?.value) ? body.value : []).map(v => {
        const m = /^(\d+)\s*[~-]\s*(\d+)$/.exec(String(v.delivery_time ?? '').trim());
        const one = num(v.delivery_time);
        return {
            vendorCode: str(v.vendor_code),
            vendorName: str(v.vendor_name),
            type: str(v.shipping_type),
            tradeTerm: str(v.trade_term),
            fee: v.fee && num(v.fee.amount) !== null && v.fee.currency ? { amount: num(v.fee.amount), currency: String(v.fee.currency) } : null,
            days: m ? [Number(m[1]), Number(m[2])] : one !== null ? [one, one] : null,
            from: str(v.dispatch_country),
            to: str(v.destination_country),
        };
    }).filter(f => f.vendorCode);
}

// ── orders ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * An order's status (docId 131, 2026-02-27) as the procurement states (`ORDER_STATES`) and a payment state. A status
 * the table does not name keeps the order where it was (`state: null`) and is kept as said. `wait_confirm_receipt` and
 * `trade_success` say the seller's part is done, never that our warehouse received the goods (receiving is its own act).
 */
export const TRADE_STATUS = Object.freeze({
    to_be_audited: { state: 'submitted', payment: 'not_due' },
    intention_processing: { state: 'submitted', payment: 'not_due' },
    wait_confirm_modify: { state: 'submitted', payment: null },
    unpay: { state: 'submitted', payment: 'due' },
    paying: { state: 'submitted', payment: 'processing' },
    relating: { state: 'submitted', payment: 'processing' },
    paid: { state: 'confirmed', payment: 'paid' },
    captured: { state: 'confirmed', payment: 'paid' },
    undeliver: { state: 'confirmed', payment: 'paid' },
    delivering: { state: 'shipped', payment: 'paid' },
    wait_confirm_receipt: { state: 'shipped', payment: 'paid' },
    trade_success: { state: 'delivered', payment: 'paid' },
    trade_close: { state: 'cancelled', payment: null },
    frozen: { state: null, payment: 'disputed' },
    charge_back: { state: null, payment: 'charged_back' },
    trade_unavailable: { state: null, payment: null },
});
/** A payment result's status (`/alibaba/order/pay/result/query`, `/alibaba/dropshipping/order/pay`). */
export const PAY_STATUS = Object.freeze({ UNPAY: 'due', PAYING: 'processing', PAY_SUCCESS: 'paid', PAY_FAILED: 'failed' });
/** The payment states an order can be in. `not_due` and `due` are not money moved; only `paid` is. */
export const PAYMENT_STATES = Object.freeze(['not_due', 'due', 'processing', 'paid', 'failed', 'disputed', 'charged_back', 'refunded', 'unknown']);

const money = m => (m && num(m.amount) !== null && m.currency ? { amount: num(m.amount), currency: String(m.currency) } : null);

/** `/buynow/order/create` → { tradeId, payUrl }. An answer with no trade id is not an order: it throws (unknown). */
export function orderCreated(body) {
    const v = body?.value ?? {};
    const tradeId = str(v.trade_id);
    if (!tradeId) throw new AlibabaRefused('Alibaba.com answered the order without a trade id', { status: 502, kind: 'isp', body });
    return { tradeId, payUrl: str(v.pay_url) };
}

/** `/alibaba/order/get` → the order as procurement reads it: its status mapped, its amounts, its lines and its seller. */
export function orderOf(body) {
    const v = body?.value;
    if (!v || typeof v !== 'object') throw new AlibabaRefused('Alibaba.com: the order answer has no value', { status: 502, kind: 'isp', body });
    const said = str(v.trade_status) ?? str(v.status_action?.status);
    const mapped = said ? TRADE_STATUS[said] ?? null : null;
    return {
        tradeId: str(v.trade_id),
        said,
        state: mapped?.state ?? null,
        payment: mapped?.payment ?? null,
        payStep: str(v.pay_step),
        total: money(v.total_amount),
        products: money(v.product_total_amount),
        shipping: money(v.shipment_fee),
        advance: money(v.advance_amount),
        balance: money(v.balance_amount),
        discount: money(v.discount_amount),
        vat: money(v.vat_amount),
        duty: money(v.duty_amount),
        seller: v.seller?.immutable_eid ? { id: String(v.seller.immutable_eid), name: str(v.seller.full_name) } : null,
        lines: (Array.isArray(v.order_products) ? v.order_products : []).map(p => ({ productId: str(p.product_id), skuId: str(p.sku_id), qty: num(p.quantity), unit: str(p.unit), unitPrice: money(p.unit_price), options: Object.fromEntries((p.sku_attributes ?? []).filter(a => a?.key).map(a => [String(a.key), String(a.value ?? '')])) })),
        carrier: v.carrier?.code ? { code: String(v.carrier.code), name: str(v.carrier.name) } : null,
    };
}

/** `/alibaba/order/pay/result/query` → { payment, said, payUrl, reason }. */
export function payResultOf(body) {
    const v = body?.value ?? {};
    const said = str(v.status);
    return { payment: said ? PAY_STATUS[said] ?? 'unknown' : 'unknown', said, payUrl: str(v.pay_url), reason: v.reason_code ? `${v.reason_code}${v.reason_message ? ` ${v.reason_message}` : ''}` : null };
}

// ── tracking ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Event codes with a documented meaning. Only `DELIVERED` is (the API page's example); every other code is `unknown`, kept as said. */
export const EVENT_STATUS = Object.freeze({ DELIVERED: 'delivered' });

/** `/order/logistics/tracking/get` → the packages of an order: [{ carrier, trackingNumber, url, status, said, events }]. */
export function packagesOf(body) {
    return (Array.isArray(body?.tracking_list) ? body.tracking_list : body?.value?.tracking_list ?? []).map(t => ({
        carrier: str(t.carrier),
        trackingNumber: str(t.tracking_number),
        url: str(t.tracking_url),
        said: str(t.current_event_code),
        status: EVENT_STATUS[String(t.current_event_code ?? '')] ?? 'unknown',
        events: (Array.isArray(t.event_list) ? t.event_list : []).map(e => ({ at: str(e.event_time), status: EVENT_STATUS[String(e.event_code ?? '')] ?? 'unknown', ...(e.event_code ? { code: String(e.event_code) } : {}), ...(e.event_name ? { description: String(e.event_name) } : {}), ...(e.event_location ? { place: String(e.event_location) } : {}) })),
    })).filter(p => p.trackingNumber || p.events.length);
}

// ── the buyer's tokens ───────────────────────────────────────────────────────────────────────────────────────────

/** The authorization page a buyer opens (docId 99): the app's key, our callback, and the state that names the connect. */
export const authorizeUrl = ({ appKey, redirectUri, state }) => `${AUTHORIZE_URL}?${new URLSearchParams({ response_type: 'code', redirect_uri: redirectUri, client_id: appKey, ...(state ? { state } : {}) })}`;

/**
 * `/auth/token/create` or `/auth/token/refresh` → { accessToken, refreshToken, expiresAt, refreshExpiresAt, account,
 * accountPlatform, buyerId, userId }. Lifetimes are read from the answer (the docs' samples disagree); the times are
 * absolute ms. A refresh keeps the refresh token's own end (docId 27: its lifetime does not reset).
 */
export function tokensOf(body, now) {
    const t = Number(now());
    const at = str(body?.access_token);
    if (!at) throw new AlibabaRefused('Alibaba.com answered the token call without an access token', { status: 502, kind: 'isp', body });
    const exp = num(body.expire_time) ?? (num(body.expires_in) !== null ? t + num(body.expires_in) * 1000 : null);
    const rexp = num(body.refresh_token_valid_time) ?? (num(body.refresh_expires_in) !== null ? t + num(body.refresh_expires_in) * 1000 : null);
    return { accessToken: at, refreshToken: str(body.refresh_token), expiresAt: exp, refreshExpiresAt: rexp, account: str(body.account), accountPlatform: str(body.account_platform), buyerId: str(body.buyer_id), userId: str(body.user_id), havanaId: str(body.havana_id) };
}
