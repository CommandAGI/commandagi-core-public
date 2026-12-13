/**
 * Mouser (api.mouser.com, its Swagger at /api/docs/V1, read 2026-11-08; docs/procurement.md § Mouser). Pure: each
 * operation is given `send(request) → answer` by the runner. Mouser takes its key as the `apiKey` query parameter.
 *
 *   quote    POST /api/v1/search/partnumber (the Search key): each part's price breaks, stock, minimum and multiple
 *   order    POST /api/v1/cart/items/insert (a cart of the lines), then POST /api/v1/order with SubmitOrder true and
 *            the account's payment method and shipping method (the Order key): one order, its OrderID kept
 *   status   GET /api/v1/orderhistory/webOrderNumber
 *
 * The account: `mouser.API_KEY` (Search), and for orders `mouser.ORDER_KEY`, `mouser.PAYMENT_METHOD` (the method's
 * code from POST /order/options/query: the account's terms or its card on file) and `mouser.SHIPPING_METHOD` (a code
 * from the same answer). All are made in My Mouser → APIs by the account's owner.
 */
import { relistedStorefront } from '../storefront.js';
import { bodyOf, ProviderRefused } from '../shipping.js';

const words = (b) => (Array.isArray(b?.Errors) && b.Errors.length ? b.Errors.map((e) => e.Message).join('; ') : b?.Message ?? null);
const usd = (s) => {
    const n = Number(String(s ?? '').replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) && n > 0 ? n : null;
};
/** A Mouser answer with `Errors` is a refusal even with a 200. */
function okBody(answer) {
    const b = bodyOf(answer, 'Mouser', words);
    if (Array.isArray(b?.Errors) && b.Errors.length) throw new ProviderRefused(`Mouser: ${words(b)}`, 422, b);
    return b;
}

/** Mouser's search answer → one quote per in-stock part that sells `qty` at a stated break (pure; tested on its shape). */
export function searchAnswer(body, need) {
    const parts = (body.SearchResults?.Parts ?? []).filter((p) => !need.manufacturer || String(p.Manufacturer ?? '').toLowerCase().includes(need.manufacturer.toLowerCase().split(/\s+/)[0]));
    const out = [];
    for (const p of parts) {
        if (p.IsDiscontinued === 'true' || !p.MouserPartNumber || p.MouserPartNumber === 'N/A') continue;
        const min = Number(p.Min) || 1, mult = Number(p.Mult) || 1;
        const qty = Math.max(min, Math.ceil(need.qty / mult) * mult);
        const breaks = (p.PriceBreaks ?? []).filter((b) => b.Currency === 'USD' && b.Quantity <= qty).sort((a, b) => b.Quantity - a.Quantity);
        const unit = usd(breaks[0]?.Price);
        if (unit === null) continue;
        const stock = Number(String(p.AvailabilityInStock ?? '').replace(/\D/g, '')) || 0;
        const weeks = Number(/(\d+)/.exec(p.LeadTime ?? '')?.[1]);
        out.push({
            sku: p.MouserPartNumber,
            qty,
            unitCents: Math.round(unit * 100 * 1e4) / 1e4,
            cents: Math.round(unit * qty * 100),
            stock,
            leadDays: stock >= qty ? [1, 2] : Number.isFinite(weeks) ? [weeks * 7, weeks * 7 + 7] : null,
            door: 'api',
            url: p.ProductDetailUrl,
            source: `Mouser Search API, ${p.ManufacturerPartNumber} (break ${breaks[0].Quantity})`,
            detail: { mpn: p.ManufacturerPartNumber, manufacturer: p.Manufacturer, minimum: min, multiple: mult },
        });
    }
    return out.sort((a, b) => a.cents - b.cents);
}

export async function quote(need, { send, fields }) {
    const part = need.skus?.mouser ?? need.mpn;
    const body = okBody(await send({ method: 'POST', path: `/api/v1/search/partnumber?apiKey=${encodeURIComponent(fields.API_KEY)}`, json: { SearchByPartRequest: { mouserPartNumber: part, partSearchOptions: 'Exact' } } }));
    const quotes = searchAnswer(body, need);
    if (!quotes.length) throw new ProviderRefused(`Mouser lists no ${part} that sells ${need.qty} at a stated USD price`, 404);
    return quotes.find((q) => q.stock >= q.qty) ?? quotes[0];
}

const name = (full = '') => {
    const parts = String(full).trim().split(/\s+/);
    return { FirstName: parts.slice(0, -1).join(' ') || parts[0] || '', LastName: parts.length > 1 ? parts.at(-1) : '' };
};
export function orderBody(o, fields, cartKey) {
    const to = o.shipTo;
    return {
        Order: {
            CartKey: cartKey,
            CurrencyCode: 'USD',
            SubmitOrder: true,
            ShippingAddress: { CountryCode: to.country, ...name(to.name), Company: to.company ?? '', AddressOne: to.line1, AddressTwo: to.line2 ?? '', City: to.city, StateOrProvince: to.region ?? '', PostalCode: to.postal, PhoneNumber: to.phone ?? '', EmailAddress: to.email ?? '' },
            PrimaryShipping: { Code: Number(fields.SHIPPING_METHOD) },
            Payment: { Method: Number(fields.PAYMENT_METHOD), PoNumber: o.reference },
        },
    };
}

export async function order(o, { send, fields }) {
    const key = encodeURIComponent(fields.ORDER_KEY);
    const cart = okBody(await send({ method: 'POST', path: `/api/v1/cart/items/insert?apiKey=${key}&countryCode=${encodeURIComponent(o.shipTo.country)}&currencyCode=USD`, json: { CartItems: o.lines.map((l) => ({ MouserPartNumber: l.sku, Quantity: l.qty, CustomerPartNumber: l.need })) } }));
    if (!cart.CartKey) throw new ProviderRefused('Mouser made no cart', 422, cart);
    // The cart holds nothing yet: a refusal here is a refusal. The order call is the one that spends.
    const body = okBody(await send({ method: 'POST', path: `/api/v1/order?apiKey=${key}`, json: orderBody(o, fields, cart.CartKey) }));
    const id = body.Order?.OrderID;
    if (!id) throw Object.assign(Error('Mouser answered without an order id'), { status: 502 });
    const total = Number(body.Order?.OrderTotal);
    return { supplierOrderId: String(id), ...(Number.isFinite(total) ? { chargedCents: Math.round(total * 100) } : {}), detail: { cartKey: cart.CartKey, total: body.Order?.OrderTotal } };
}

const STATUS = { Open: 'confirmed', 'In Process': 'in_production', Shipped: 'shipped', 'Partially Shipped': 'shipped', Invoiced: 'shipped', Cancelled: 'cancelled', Canceled: 'cancelled' };
export async function status(o, { send, fields }) {
    const b = okBody(await send({ method: 'GET', path: `/api/v1/orderhistory/webOrderNumber?apiKey=${encodeURIComponent(fields.ORDER_KEY)}&webOrderNumber=${encodeURIComponent(o.supplierOrderId)}` }));
    const s = b.OrderStatusDisplay ?? b.OrderStatus ?? null;
    const tracking = (b.DeliveryDetail ?? b.OrderLines?.flatMap((l) => l.Shipments ?? []) ?? []).map((x) => ({ carrier: x.ShippingMethodName ?? x.Carrier ?? null, number: x.TrackingNumber ?? null, url: x.TrackingUrl ?? null })).filter((t) => t.number);
    return { state: STATUS[s] ?? 'submitted', tracking, said: s };
}

export default {
    service: 'mouser',
    // The store CommandAGI relists, as its booking agent: every quote names its storefront file (docs/stores.md § 1).
    storefront: relistedStorefront('org-commandagi', 'mouser'),
    name: 'Mouser',
    kinds: ['part'],
    access: 'mouser.com → My Mouser → APIs: a Search key and an Order key, self-serve to an account holder',
    needs: { quote: ['API_KEY'], order: ['ORDER_KEY', 'PAYMENT_METHOD', 'SHIPPING_METHOD'], status: ['ORDER_KEY'] },
    base: () => 'https://api.mouser.com',
    quote,
    order,
    status,
};
