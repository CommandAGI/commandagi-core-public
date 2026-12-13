/**
 * DHL Express, through the MyDHL API at developer.dhl.com (HTTP Basic with the API key and secret; docs/shipping.md §
 * DHL Express). Pure: each operation is given `send(request) → answer` by the runner, which adds the credential.
 *
 *   quote     POST /rates (every product, the days in transit); with a customs declaration, POST /landed-cost for
 *             the duties, taxes and fees of the destination country
 *   validate  GET /address-validate: whether DHL serves the place (a city and postal code), not a street address
 *   buy       POST /shipments (international: its export declaration, the customs data)
 *   track     GET /shipments/{number}/tracking
 *   void      not offered: the MyDHL API has no call that cancels a shipment (a label not shipped is not charged)
 *   pickup    POST /pickups
 *
 * DHL Express carries international shipments: it sells no service inside the United States. The account:
 * `dhl-express.API_KEY`, `dhl-express.API_SECRET` (the MyDHL API's), `dhl-express.ACCOUNT_NUMBER` (the shipper's DHL
 * Express account). `ENVIRONMENT` `test` uses express.api.dhl.com/mydhlapi/test.
 */
import { bodyOf, eventOf, international, quoteOf } from '../shipping.js';

const BASE = { production: 'https://express.api.dhl.com/mydhlapi', test: 'https://express.api.dhl.com/mydhlapi/test' };
const VERSION = '3.4.1';
const headers = { 'x-version': VERSION };
/** DHL's tracking event codes (GET /reference-data, trackingEventCode) that name a status; every other one is unknown. */
const EVENT = { DUMMY_PU: 'label-created', SA: 'in-transit', PU: 'in-transit', AF: 'in-transit', DF: 'in-transit', PL: 'in-transit', AR: 'in-transit', CR: 'in-transit', CU: 'in-transit', TR: 'in-transit', WC: 'out-for-delivery', OK: 'delivered', PD: 'delivered', BA: 'exception', CA: 'exception', CM: 'exception', DD: 'exception', DM: 'exception', MD: 'exception', ND: 'exception', NH: 'exception', OH: 'exception', RD: 'exception', HP: 'exception', CD: 'exception', UD: 'exception', TD: 'exception', RT: 'returned' };
const words = b => b?.detail ?? b?.title ?? null;
const cm = mm => Math.ceil(mm / 10);
const timeOf = (date) => `${date ?? new Date().toISOString().slice(0, 10)}T12:00:00 GMT+00:00`;

const place = a => ({ ...(a.postal ? { postalCode: a.postal } : {}), cityName: a.city ?? '', countryCode: a.country, ...(a.line1 ? { addressLine1: a.line1 } : {}), ...(a.line2 ? { addressLine2: a.line2 } : {}), ...(a.region ? { provinceCode: a.region } : {}) });
const contact = a => ({ ...(a.email ? { email: a.email } : {}), phone: a.phone ?? '', companyName: a.company ?? a.name ?? '', fullName: a.name ?? a.company ?? '' });
const packages = s => s.parcels.map(p => ({ typeCode: '3BX', weight: p.kg, dimensions: { length: cm(p.mm[0]), width: cm(p.mm[1]), height: cm(p.mm[2]) } }));
const declared = s => s.value ?? (s.customs ? { amount: s.customs.items.reduce((t, i) => t + i.value.amount, 0), currency: s.customs.items[0].value.currency } : null);

export function rateRequest(s, fields) {
    const v = declared(s);
    return { method: 'POST', path: '/rates', headers, json: { customerDetails: { shipperDetails: place(s.from), receiverDetails: place(s.to) }, accounts: [{ typeCode: 'shipper', number: fields.ACCOUNT_NUMBER }], ...(s.want?.service ? { productCode: s.want.service } : {}), plannedShippingDateAndTime: timeOf(s.date), unitOfMeasurement: 'metric', isCustomsDeclarable: international(s), ...(v ? { monetaryAmount: [{ typeCode: 'declaredValue', value: v.amount, currency: v.currency }] } : {}), estimatedDeliveryDate: { isRequested: true, typeCode: 'QDDC' }, packages: packages(s) } };
}
export function landedRequest(s, fields, product, currency) {
    const where = a => ({ ...(a.postal ? { postalCode: a.postal } : {}), cityName: a.city ?? '', countryCode: a.country });
    return { method: 'POST', path: '/landed-cost', headers, json: { customerDetails: { shipperDetails: where(s.from), receiverDetails: where(s.to) }, accounts: [{ typeCode: 'shipper', number: fields.ACCOUNT_NUMBER }], productCode: product, unitOfMeasurement: 'metric', currencyCode: currency, isCustomsDeclarable: true, isDTPRequested: s.customs.incoterm === 'DDP', isInsuranceRequested: false, getCostBreakdown: true, shipmentPurpose: s.customs.contents === 'gift' ? 'personal' : 'commercial', transportationMode: 'air', merchantSelectedCarrierName: 'DHL', packages: packages(s), items: s.customs.items.map((it, i) => ({ number: i + 1, name: it.description.slice(0, 35), description: it.description, manufacturerCountry: it.origin, quantity: it.qty, quantityType: 'prt', unitPrice: Math.round((it.value.amount / it.qty) * 100) / 100, unitPriceCurrencyCode: it.value.currency, customsValue: it.value.amount, customsValueCurrencyCode: it.value.currency, commodityCode: it.hs, weight: it.kg, weightUnitOfMeasurement: 'metric', estimatedTariffRateType: 'default_rate' })) } };
}
/** Duties, taxes and fees from a landed-cost answer: its named totals (TOTAL DUTIES, TOTAL TAXES, TOTAL FEES). */
export function landedAnswer(body) {
    const b = body?.products?.[0]?.detailedPriceBreakdown?.[0];
    if (!b) return null;
    const total = type => b.breakdown.filter(x => x.typeCode === type && /^TOTAL /.test(x.name ?? '')).reduce((t, x) => t + x.price, 0);
    const currency = b.priceCurrency;
    const duties = total('DUTY'), taxes = total('TAX'), fees = total('FEE');
    return { amount: duties + taxes + fees, currency, duties, taxes, fees };
}
export function rateAnswer(s, body, { account = null, landed = null } = {}) {
    const intl = international(s);
    const quotes = (body?.products ?? []).map(p => {
        // BILLC: the price in the billing currency (the account's); else the first price given.
        const price = p.totalPrice.find(x => x.currencyType === 'BILLC') ?? p.totalPrice[0];
        const days = p.deliveryCapabilities?.totalTransitDays;
        return quoteOf({ provider: 'dhl-express', account, carrier: 'dhl-express', service: p.productCode, serviceName: p.productName, cost: { amount: price.price, currency: price.priceCurrency }, transitDays: Number.isFinite(Number(days)) ? Number(days) : null, deliveryDate: (p.deliveryCapabilities?.estimatedDeliveryDateAndTime ?? '').slice(0, 10) || null, international: intl, dutiesAndTaxes: landed && landed.product === p.productCode && landed.currency === price.priceCurrency ? landed.value : null, source: { name: 'MyDHL API rates', url: 'https://developer.dhl.com/api-reference/dhl-express-mydhl-api' }, notes: intl && !(landed && landed.product === p.productCode) ? ['duties and taxes: not asked (no customs declaration) or not given for this product'] : [] });
    });
    return { quotes, refused: [] };
}
export async function quote(s, { send, fields, account }) {
    if (!international(s)) return { quotes: [], refused: [{ service: null, reason: 'DHL Express carries international shipments only' }] };
    const body = bodyOf(await send(rateRequest(s, fields)), 'DHL Express', words);
    let landed = null;
    const first = body?.products?.[0];
    if (s.customs && first) {
        const price = first.totalPrice.find(x => x.currencyType === 'BILLC') ?? first.totalPrice[0];
        const a = await send(landedRequest(s, fields, first.productCode, price.priceCurrency));
        const value = a.status === 200 ? landedAnswer(a.body) : null;
        if (value) landed = { product: first.productCode, currency: value.currency, value };
    }
    return rateAnswer(s, body, { account, landed });
}

export async function validate(a, { send }) {
    const answer = await send({ method: 'GET', path: `/address-validate?${new URLSearchParams(Object.fromEntries(Object.entries({ type: 'delivery', countryCode: a.country, postalCode: a.postal, cityName: a.city, strictValidation: 'true' }).filter(([, v]) => v)))}`, headers });
    if (answer.status === 404 || answer.status === 400) return { valid: false, messages: [words(answer.body) ?? 'DHL Express serves no such place'], address: null };
    const x = bodyOf(answer, 'DHL Express', words).address?.[0];
    return { valid: !!x, messages: ['DHL Express checks that it delivers to the city and postal code, not the street address'], address: x ? { ...a, country: x.countryCode, postal: x.postalCode ?? a.postal, city: x.cityName ?? a.city } : null };
}

export function shipRequest(s, service, fields) {
    const c = s.customs, v = declared(s);
    return { method: 'POST', path: '/shipments', headers, json: { plannedShippingDateAndTime: timeOf(s.date), pickup: { isRequested: false }, productCode: service, accounts: [{ typeCode: 'shipper', number: fields.ACCOUNT_NUMBER }], outputImageProperties: { encodingFormat: 'pdf', imageOptions: [{ typeCode: 'label', templateName: 'ECOM26_84_001' }, ...(c ? [{ typeCode: 'invoice', templateName: 'COMMERCIAL_INVOICE_P_10', isRequested: true, invoiceType: 'commercial' }] : [])] }, customerDetails: { shipperDetails: { postalAddress: place(s.from), contactInformation: contact(s.from) }, receiverDetails: { postalAddress: place(s.to), contactInformation: contact(s.to) } }, content: { packages: packages(s), isCustomsDeclarable: international(s), ...(v ? { declaredValue: v.amount, declaredValueCurrency: v.currency } : {}), description: c ? c.items.map(i => i.description).join('; ').slice(0, 70) : 'Goods', ...(international(s) ? { incoterm: c.incoterm === 'DDP' ? 'DDP' : 'DAP', exportDeclarations: [{ lineItems: c.items.map((it, i) => ({ number: i + 1, description: it.description.slice(0, 512), price: Math.round((it.value.amount / it.qty) * 100) / 100, quantity: { value: it.qty, unitOfMeasurement: 'PCS' }, commodityCodes: [{ typeCode: 'outbound', value: it.hs }], exportReasonType: c.contents === 'return' ? 'return' : 'permanent', manufacturerCountry: it.origin, weight: { netValue: it.kg, grossValue: it.kg } })), exportReason: c.contents, invoice: { number: 'commandagi', date: s.date ?? new Date().toISOString().slice(0, 10) } }] } : {}), unitOfMeasurement: 'metric' } } };
}
export function shipAnswer(body) {
    const label = (body.documents ?? []).find(d => d.typeCode === 'label');
    const charge = (body.shipmentCharges ?? []).find(x => x.currencyType === 'BILLC') ?? body.shipmentCharges?.[0];
    return { trackingNumber: body.shipmentTrackingNumber, ...(charge ? { cost: { amount: charge.price, currency: charge.priceCurrency } } : { cost: null }), ...(label ? { image: { format: 'base64', type: label.imageFormat, data: label.content } } : {}), ...(body.packages?.length > 1 ? { pieces: body.packages.map(p => p.trackingNumber) } : {}), ...(body.estimatedDeliveryDate?.estimatedDeliveryDate ? { deliveryDate: body.estimatedDeliveryDate.estimatedDeliveryDate.slice(0, 10) } : {}) };
}
export async function buy(s, { send, fields, service }) {
    if (!international(s)) throw Object.assign(Error('DHL Express carries international shipments only'), { status: 400 });
    if (!s.customs) throw Object.assign(Error('an international DHL Express label needs its customs declaration'), { status: 400 });
    return shipAnswer(bodyOf(await send(shipRequest(s, service, fields)), 'DHL Express', words));
}

export function trackAnswer(body) {
    const x = body?.shipments?.[0];
    if (!x) return { carrier: 'dhl-express', trackingNumber: null, status: 'unknown', events: [] };
    const events = (x.events ?? []).map(e => eventOf({ at: e.date ? `${e.date}T${e.time ?? '00:00:00'}` : null, status: EVENT[e.typeCode] ?? 'unknown', code: e.typeCode, description: e.description, place: e.serviceArea?.[0]?.description ?? null }));
    const dated = events.filter(e => e.at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { carrier: 'dhl-express', trackingNumber: x.shipmentTrackingNumber, status: dated[0]?.status ?? 'unknown', events, ...(x.estimatedDeliveryDate ? { deliveryDate: String(x.estimatedDeliveryDate).slice(0, 10) } : {}) };
}
export async function track(number, { send }) {
    return trackAnswer(bodyOf(await send({ method: 'GET', path: `/shipments/${encodeURIComponent(number)}/tracking?trackingView=all-checkpoints&levelOfDetail=all`, headers }), 'DHL Express', words));
}

export async function pickup(p, { send, fields }) {
    const a = p.address;
    const b = bodyOf(await send({ method: 'POST', path: '/pickups', headers, json: { plannedPickupDateAndTime: `${p.date}T${(p.ready ?? '0900').replace(/(\d\d)(\d\d)/, '$1:$2')}:00 GMT+00:00`, closeTime: (p.close ?? '1700').replace(/(\d\d)(\d\d)/, '$1:$2'), location: p.location ?? 'reception', accounts: [{ typeCode: 'shipper', number: fields.ACCOUNT_NUMBER }], customerDetails: { shipperDetails: { postalAddress: place(a), contactInformation: contact(a) } }, shipmentDetails: [{ productCode: p.service ?? 'P', isCustomsDeclarable: true, unitOfMeasurement: 'metric', packages: [{ weight: p.kg ?? 1, dimensions: { length: 30, width: 25, height: 22 } }] }] } }), 'DHL Express', words);
    return { confirmation: b.dispatchConfirmationNumbers?.[0], date: p.date };
}

export default {
    id: 'dhl-express', name: 'DHL Express', carriers: ['dhl-express'], service: 'dhl-express',
    needs: { quote: ['API_KEY', 'API_SECRET', 'ACCOUNT_NUMBER'], buy: ['API_KEY', 'API_SECRET', 'ACCOUNT_NUMBER'], pickup: ['API_KEY', 'API_SECRET', 'ACCOUNT_NUMBER'] },
    operations: ['quote', 'validate', 'buy', 'track', 'pickup'],
    base: env => BASE[env],
    auth: { kind: 'basic', user: fields => fields.API_KEY, password: fields => fields.API_SECRET },
    quote, validate, buy, track, pickup,
};
