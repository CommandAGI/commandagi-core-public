/**
 * DigiKey (developer.digikey.com; docs/procurement.md § DigiKey). Pure: each operation is given `send(request) →
 * answer` by the runner, which adds the credential.
 *
 *   quote    GET /products/v4/search/{part}/pricing?requestedQuantity=: Product Information v4, the app's two-legged
 *            token (client credentials). Each package variation's price breaks, stock and minimum; the line is the
 *            unit price at the highest break the quantity reaches. A Digi-Reel is left out (DigiKey adds a reeling
 *            fee the answer does not state) and so is a Marketplace seller's variation (another seller's terms).
 *   order    Ordering v3 (POST /Ordering/v3/Orders) takes only a three-legged token: a DigiKey customer's consent to
 *            this app, kept as the account's refresh token. DigiKey queues the order on the customer's credit account
 *            (net terms): no card is taken by the API. The app must be subscribed to Ordering in the developer portal.
 *   status   GET /orderstatus/v4/salesorder/{id} with the customer's account id (X-DIGIKEY-Account-ID).
 *
 * The account: `digikey.CLIENT_ID`, `digikey.CLIENT_SECRET` (the app, docs/services.md), and for orders
 * `digikey.REFRESH_TOKEN` and `digikey.ACCOUNT_ID`. `ENVIRONMENT=test` calls sandbox-api.digikey.com.
 */
import { relistedStorefront } from '../storefront.js';
import { bodyOf, ProviderRefused } from '../shipping.js';

const words = (b) => b?.detail ?? b?.title ?? b?.ErrorMessage ?? null;
/** Package types whose price the answer does not fully state (a Digi-Reel carries a reeling fee). */
const LEFT_OUT = new Set([243]);
const cents = (usd) => Math.round(usd * 100);

/** The line for `qty` from one variation's breaks, or null when the quantity reaches no break. */
export function lineAt(variation, qty) {
    const breaks = (variation.StandardPricing ?? []).filter((b) => b.BreakQuantity <= qty).sort((a, b) => b.BreakQuantity - a.BreakQuantity);
    if (!breaks.length || qty < (variation.MinimumOrderQuantity || 0)) return null;
    const unit = breaks[0].UnitPrice;
    return { unitCents: Math.round(unit * 100 * 1e4) / 1e4, cents: cents(unit * qty), breakQty: breaks[0].BreakQuantity };
}

/** DigiKey's pricing answer → quotes for `need` (pure; tested against a real answer). */
export function pricingAnswer(body, need) {
    const products = (body.ProductPricings ?? []).filter((p) => !need.manufacturer || !p.Manufacturer?.Name || p.Manufacturer.Name.toLowerCase().includes(need.manufacturer.toLowerCase().split(/\s+/)[0]));
    const quotes = [];
    for (const p of products) {
        if (p.IsObsolete || p.IsDiscontinued) continue;
        for (const v of p.ProductVariations ?? []) {
            if (v.MarketPlace || LEFT_OUT.has(v.PackageType?.Id)) continue;
            const line = lineAt(v, need.qty);
            if (!line) continue;
            const stock = v.QuantityAvailableforPackageType ?? 0;
            const weeks = Number(p.ManufacturerLeadWeeks);
            quotes.push({
                sku: v.DigiKeyProductNumber,
                qty: need.qty,
                unitCents: line.unitCents,
                cents: line.cents,
                stock,
                // In stock ships from DigiKey's warehouse; short of stock waits on the maker's lead weeks.
                leadDays: stock >= need.qty ? [1, 2] : Number.isFinite(weeks) && weeks > 0 ? [weeks * 7, weeks * 7 + 7] : null,
                door: 'api',
                source: `DigiKey Product Information v4 pricing, ${p.ManufacturerProductNumber} ${v.PackageType?.Name ?? ''} (break ${line.breakQty})`,
                detail: { mpn: p.ManufacturerProductNumber, manufacturer: p.Manufacturer?.Name, package: v.PackageType?.Name, minimum: v.MinimumOrderQuantity },
            });
        }
    }
    return quotes.sort((a, b) => a.cents - b.cents);
}

export async function quote(need, { send }) {
    const part = need.skus?.digikey ?? need.mpn;
    const answer = await send({ method: 'GET', path: `/products/v4/search/${encodeURIComponent(part)}/pricing?requestedQuantity=${need.qty}`, headers: {} });
    const body = bodyOf(answer, 'DigiKey', words);
    const quotes = pricingAnswer(body, need);
    if (!quotes.length) throw new ProviderRefused(`DigiKey lists no ${part} that sells ${need.qty} at a stated price`, 404);
    // The cheapest variation in stock, else the cheapest: one quote per need, so the plan orders one SKU.
    return quotes.find((q) => q.stock >= need.qty) ?? quotes[0];
}

/**
 * An order's request body (Ordering v3, its Swagger read 2026-11-08: POST /Ordering/v3/Orders, three-legged): the lines
 * by DigiKey part number at the quoted unit price, the ship-to, our reference as the purchase order number.
 */
export function orderRequest(order) {
    const to = order.shipTo;
    const [first, ...rest] = String(to.name ?? '').trim().split(/\s+/);
    return {
        method: 'POST',
        path: '/Ordering/v3/Orders',
        json: {
            PurchaseOrderNumber: order.reference,
            Currency: 'USD',
            ShippingContact: { Name: to.name, Telephone: to.phone ?? '', Address: { Company: to.company ?? '', FirstName: first ?? '', LastName: rest.join(' '), Email: to.email ?? '', AddressLineOne: to.line1, AddressLineTwo: to.line2 ?? '', City: to.city, Province: to.region ?? '', PostalCode: to.postal, Country: to.country } },
            LineItems: order.lines.map((l) => ({ DigiKeyPartNumber: l.sku, RequestedQuantity: l.qty, UnitPrice: l.quote.unitCents / 100, CustomerLineItemId: l.need })),
        },
    };
}

/**
 * The customer's three-legged token, from the account's refresh token. DigiKey: "The refresh token is regenerated each
 * time you get a new access token. You must use the latest refresh token to get a new access token. Previous refresh
 * tokens will no longer be valid" (developer.digikey.com/tutorials-and-resources/oauth-20-3-legged-flow, read
 * 2026-11-08); it lasts 90 days unless it is exchanged for a new one (developer.digikey.com/faq/oauth-authentication-and-authorization).
 * So the new refresh token is made durable (`keep`) BEFORE the access token is used: if the write fails nothing is
 * ordered, and the newest token stays in the runner's `pending`. Without a place to keep it the refresh is not made:
 * it would spend the only token the account has.
 */
async function customerToken(send, f, keep) {
    if (!keep) throw new ProviderRefused('DigiKey replaces the refresh token on each use and this host has no place to keep the new one; nothing was sent', 424);
    const a = await send({ method: 'POST', path: '/v1/oauth2/token', auth: false, form: { client_id: f.CLIENT_ID, client_secret: f.CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: f.REFRESH_TOKEN } });
    if (a.status === 400 || a.status === 401) {
        const said = a.body?.error_description ?? a.body?.error ?? words(a.body) ?? 'refused';
        throw new ProviderRefused(`DigiKey refused the refresh token (${said}): it was replaced or revoked, so the owner consents again (scripts/release/supplier-accounts.mjs digikey-consent); nothing was sent`, a.status, a.body);
    }
    const body = bodyOf(a, 'DigiKey OAuth', words);
    if (body.refresh_token && body.refresh_token !== f.REFRESH_TOKEN) {
        try { await keep('REFRESH_TOKEN', body.refresh_token); }
        catch (e) { throw new ProviderRefused(`DigiKey issued a new refresh token and it could not be kept (${e.message}); nothing was ordered`, 424); }
    }
    return body.access_token;
}

export async function order(o, { send, fields, keep }) {
    const token = await customerToken(send, fields, keep);
    const req = orderRequest(o);
    const body = bodyOf(await send({ ...req, auth: false, headers: { authorization: `Bearer ${token}` } }), 'DigiKey', words);
    // An order of DigiKey's own stock has SalesOrderId; a Marketplace line would add SalesOrderIds_DKPlus (never planned).
    const id = body.SalesOrderId || body.SalesOrderIds_DKPlus?.[0];
    if (!id) throw Object.assign(Error(`DigiKey queued the order without a sales order id (${body.Message ?? 'no message'})`), { status: 502 });
    return { supplierOrderId: String(id), detail: body };
}

const STATUS = { Open: 'confirmed', InProcess: 'in_production', Processing: 'in_production', Shipped: 'shipped', PartiallyShipped: 'shipped', Delivered: 'delivered', Canceled: 'cancelled', Cancelled: 'cancelled' };
export async function status(o, { send, fields }) {
    const body = bodyOf(await send({ method: 'GET', path: `/orderstatus/v4/salesorder/${encodeURIComponent(o.supplierOrderId)}`, headers: { 'X-DIGIKEY-Account-ID': fields.ACCOUNT_ID } }), 'DigiKey', words);
    const s = body.Status?.SalesOrderStatus ?? body.SalesOrderStatus ?? body.Status;
    const shipments = body.Shipments ?? body.ShippingDetails ?? [];
    return {
        state: STATUS[s] ?? 'submitted',
        tracking: shipments.map((x) => ({ carrier: x.Carrier ?? x.ShippingMethod ?? null, number: x.TrackingNumber ?? null, url: x.TrackingUrl ?? null })).filter((t) => t.number),
        said: s ?? null,
    };
}

export default {
    service: 'digikey',
    // The store CommandAGI relists, as its booking agent: every quote names its storefront file (docs/stores.md § 1).
    storefront: relistedStorefront('org-commandagi', 'digikey'),
    name: 'DigiKey',
    kinds: ['part'],
    access: 'developer.digikey.com: an app with Product Information v4 (open to every registered app); ordering needs the app subscribed to Ordering v3, a DigiKey credit account and that customer\'s three-legged consent (a refresh token)',
    // Fields DigiKey replaces on each use; the runner keeps the newest (run.js `rotates`).
    rotates: ['REFRESH_TOKEN'],
    needs: { quote: ['CLIENT_ID', 'CLIENT_SECRET'], order: ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN'], status: ['CLIENT_ID', 'CLIENT_SECRET', 'ACCOUNT_ID'] },
    base: (environment) => (environment === 'test' ? 'https://sandbox-api.digikey.com' : 'https://api.digikey.com'),
    auth: {
        kind: 'bearer',
        // The app's own two-legged token for every read; an order gets the customer's token itself (customerToken).
        request: (f) => ({ method: 'POST', path: '/v1/oauth2/token', form: { client_id: f.CLIENT_ID, client_secret: f.CLIENT_SECRET, grant_type: 'client_credentials' } }),
        parse: (a) => ({ token: bodyOf(a, 'DigiKey OAuth', words).access_token, ttlMs: (Number(a.body?.expires_in) || 600) * 1000 }),
    },
    headers: (f) => ({ 'X-DIGIKEY-Client-Id': f.CLIENT_ID, 'X-DIGIKEY-Locale-Site': 'US', 'X-DIGIKEY-Locale-Currency': 'USD' }),
    quote,
    order,
    status,
};
