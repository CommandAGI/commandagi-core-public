/**
 * UPS, through its REST APIs at developer.ups.com (OAuth 2.0 client credentials; docs/shipping.md § UPS). Pure: each
 * operation is given `send(request) → answer` by the runner, which adds the bearer token.
 *
 *   quote     POST /api/rating/v2403/Shoptimeintransit (every service, with days in transit); international with
 *             customs: POST /api/landedcost/v1/quotes for the duties and taxes
 *   validate  POST /api/addressvalidation/v2/3 (US and Puerto Rico addresses)
 *   buy       POST /api/shipments/v2403/ship (international: its commercial invoice, the customs data)
 *   track     GET /api/track/v1/details/{number}
 *   void      DELETE /api/shipments/v2/void/cancel/{shipment id}
 *   pickup    POST /api/pickupcreation/v2403/pickup (UPS charges for some pickups: its rate is in the answer)
 *
 * The account: `ups.CLIENT_ID`, `ups.CLIENT_SECRET` (the app's), `ups.ACCOUNT_NUMBER` (the shipper number that pays).
 * `ENVIRONMENT` `test` uses UPS's customer integration environment (wwwcie.ups.com).
 */
import { bodyOf, eventOf, fixed, imperial, international, quoteOf } from '../shipping.js';

const BASE = { production: 'https://onlinetools.ups.com', test: 'https://wwwcie.ups.com' };
/** UPS's service codes (Rating API, Service.Code) and their names. */
export const SERVICES = Object.freeze({ '01': 'UPS Next Day Air', '02': 'UPS 2nd Day Air', '03': 'UPS Ground', '07': 'UPS Worldwide Express', '08': 'UPS Worldwide Expedited', '11': 'UPS Standard', '12': 'UPS 3 Day Select', '13': 'UPS Next Day Air Saver', '14': 'UPS Next Day Air Early', '54': 'UPS Worldwide Express Plus', '59': 'UPS 2nd Day Air A.M.', '65': 'UPS Worldwide Saver', '96': 'UPS Worldwide Express Freight' });
/** activity[].status.type: UPS's own letters. */
const STATUS = { M: 'label-created', P: 'in-transit', I: 'in-transit', O: 'out-for-delivery', D: 'delivered', X: 'exception', RS: 'returned' };
const words = b => b?.response?.errors?.[0]?.message ?? b?.errors?.[0]?.message ?? null;
const list = x => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const headers = { transId: 'commandagi', transactionSrc: 'commandagi' };
const date8 = d => (d ? d.replace(/-/g, '') : undefined);
const iso8 = d => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null);

const address = a => ({ AddressLine: [a.line1, a.line2].filter(Boolean), ...(a.city ? { City: a.city } : {}), ...(a.region ? { StateProvinceCode: a.region } : {}), ...(a.postal ? { PostalCode: a.postal } : {}), CountryCode: a.country, ...(a.residential ? { ResidentialAddressIndicator: '' } : {}) });
const party = (a, extra = {}) => ({ Name: a.company ?? a.name ?? '', ...(a.name ? { AttentionName: a.name } : {}), ...(a.phone ? { Phone: { Number: a.phone } } : {}), Address: address(a), ...extra });
// The Rating API names a package's packaging PackagingType; the Shipping API names it Packaging.
const packages = (s, packaging = 'PackagingType') => s.parcels.map(p => { const m = imperial(p); return { [packaging]: { Code: '02' }, Dimensions: { UnitOfMeasurement: { Code: 'IN' }, Length: String(fixed(m.length, 1)), Width: String(fixed(m.width, 1)), Height: String(fixed(m.height, 1)) }, PackageWeight: { UnitOfMeasurement: { Code: 'LBS' }, Weight: String(fixed(m.lb, 1)) } }; });
const value = s => s.value ?? (s.customs ? { amount: s.customs.items.reduce((t, i) => t + i.value.amount, 0), currency: s.customs.items[0].value.currency } : null);

export function rateRequest(s, fields) {
    const v = value(s);
    return { method: 'POST', path: '/api/rating/v2403/Shoptimeintransit', headers, json: { RateRequest: { Request: { TransactionReference: { CustomerContext: 'commandagi quote' } }, Shipment: {
        Shipper: party(s.from, { ShipperNumber: fields.ACCOUNT_NUMBER }), ShipFrom: party(s.from), ShipTo: party(s.to),
        PaymentDetails: { ShipmentCharge: [{ Type: '01', BillShipper: { AccountNumber: fields.ACCOUNT_NUMBER } }] },
        ShipmentRatingOptions: { NegotiatedRatesIndicator: '' },
        DeliveryTimeInformation: { PackageBillType: '03', ...(s.date ? { Pickup: { Date: date8(s.date) } } : {}) },
        ...(international(s) && v ? { InvoiceLineTotal: { CurrencyCode: v.currency, MonetaryValue: String(v.amount) } } : {}),
        NumOfPieces: String(s.parcels.length), Package: packages(s),
    } } } };
}
/** UPS Landed Cost: the duties and taxes of a declared shipment, in the cost's currency. */
export function landedRequest(s, currency) {
    return { method: 'POST', path: '/api/landedcost/v1/quotes', headers, json: { currencyCode: currency, transID: 'commandagi', allowPartialLandedCostResult: false, shipment: { id: 'quote', importCountryCode: s.to.country, exportCountryCode: s.from.country, ...(s.date ? { shipDate: s.date } : {}), incoterms: s.customs.incoterm === 'DDP' ? 'DDP' : '', shipmentItems: s.customs.items.map((it, i) => ({ commodityId: String(i + 1), grossWeight: String(it.kg), grossWeightUnit: 'KG', priceEach: String(fixed(it.value.amount / it.qty, 2)), hsCode: it.hs, quantity: it.qty, UOM: 'Each', originCountryCode: it.origin, commodityCurrencyCode: it.value.currency, description: it.description })), shipmentType: s.customs.contents === 'gift' ? 'Gift' : 'Sale' } } };
}
export function rateAnswer(s, body, { account = null, landed = null } = {}) {
    const intl = international(s);
    const quotes = list(body?.RateResponse?.RatedShipment).filter(r => !s.want?.service || r.Service?.Code === s.want.service).map(r => {
        const charge = r.NegotiatedRateCharges?.TotalCharge ?? r.TotalCharges;
        const summary = r.TimeInTransit?.ServiceSummary;
        const days = Number(summary?.EstimatedArrival?.BusinessDaysInTransit ?? r.GuaranteedDelivery?.BusinessDaysInTransit);
        return quoteOf({ provider: 'ups', account, carrier: 'ups', service: r.Service?.Code, serviceName: SERVICES[r.Service?.Code] ?? summary?.Service?.Description ?? null, cost: { amount: Number(charge.MonetaryValue), currency: charge.CurrencyCode }, transitDays: Number.isFinite(days) ? days : null, deliveryDate: iso8(summary?.EstimatedArrival?.Arrival?.Date ?? r.GuaranteedDelivery?.ScheduledDeliveryDate), international: intl, dutiesAndTaxes: landed && landed.currency === charge.CurrencyCode ? landed : null, source: { name: 'UPS Rating API', url: 'https://developer.ups.com/api/reference/rating' }, notes: intl && !landed ? ['duties and taxes: not asked (no customs declaration) or not given by UPS Landed Cost'] : [] });
    });
    return { quotes, refused: [] };
}
/** The duties and taxes of a Landed Cost answer: duties, VAT and the other taxes, and the brokerage fees. */
export function landedAnswer(body) {
    const x = body?.shipment;
    if (!x || body.error) return null;
    return { amount: Number(x.grandTotal ?? x.totalDutyandTax), currency: x.currencyCode, duties: Number(x.totalDuties ?? 0), taxes: Number(x.totalVAT ?? 0) + Number(x.totalCommodityLevelTaxesAndFees ?? 0) + Number(x.totalShipmentLevelTaxesAndFees ?? 0), fees: Number(x.totalBrokerageFees ?? 0) };
}
export async function quote(s, { send, fields, account }) {
    const body = bodyOf(await send(rateRequest(s, fields)), 'UPS', words);
    let landed = null;
    if (international(s) && s.customs) {
        const currency = list(body?.RateResponse?.RatedShipment)[0]?.TotalCharges?.CurrencyCode ?? 'USD';
        const a = await send(landedRequest(s, currency));
        landed = a.status === 200 ? landedAnswer(a.body) : null;
    }
    return rateAnswer(s, body, { account, landed });
}

export async function validate(a, { send }) {
    if (!['US', 'PR'].includes(a.country)) return { valid: null, messages: ['UPS validates street addresses in the US and Puerto Rico only'], address: null };
    const b = bodyOf(await send({ method: 'POST', path: '/api/addressvalidation/v2/3', headers, json: { XAVRequest: { AddressKeyFormat: { ...(a.name ? { ConsigneeName: a.name } : {}), AddressLine: [a.line1, a.line2].filter(Boolean), PoliticalDivision2: a.city, PoliticalDivision1: a.region, PostcodePrimaryLow: (a.postal ?? '').slice(0, 5), CountryCode: a.country } } } }), 'UPS', words).XAVResponse;
    const c = list(b.Candidate)[0]?.AddressKeyFormat;
    const valid = b.ValidAddressIndicator !== undefined ? true : b.NoCandidatesIndicator !== undefined ? false : b.AmbiguousAddressIndicator !== undefined ? false : !!c;
    return {
        valid,
        messages: b.AmbiguousAddressIndicator !== undefined ? ['UPS found more than one address that matches'] : b.NoCandidatesIndicator !== undefined ? ['UPS found no such address'] : [],
        address: c ? { country: c.CountryCode, line1: list(c.AddressLine)[0], ...(list(c.AddressLine)[1] ? { line2: list(c.AddressLine)[1] } : {}), city: c.PoliticalDivision2, region: c.PoliticalDivision1, postal: c.PostcodeExtendedLow ? `${c.PostcodePrimaryLow}-${c.PostcodeExtendedLow}` : c.PostcodePrimaryLow, ...(a.name ? { name: a.name } : {}) } : null,
    };
}

export function shipRequest(s, service, fields) {
    const c = s.customs;
    return { method: 'POST', path: '/api/shipments/v2403/ship', headers, json: { ShipmentRequest: { Request: { RequestOption: 'nonvalidate', TransactionReference: { CustomerContext: 'commandagi label' } }, Shipment: {
        Description: c ? c.items.map(i => i.description).join('; ').slice(0, 50) : 'Goods',
        Shipper: party(s.from, { ShipperNumber: fields.ACCOUNT_NUMBER }), ShipTo: party(s.to), ShipFrom: party(s.from),
        PaymentInformation: { ShipmentCharge: [{ Type: '01', BillShipper: { AccountNumber: fields.ACCOUNT_NUMBER } }] },
        Service: { Code: service }, Package: packages(s, 'Packaging'),
        ...(international(s) && c ? { ShipmentServiceOptions: { InternationalForms: { FormType: '01', InvoiceDate: date8(s.date ?? new Date().toISOString().slice(0, 10)), ReasonForExport: c.contents === 'gift' ? 'GIFT' : c.contents === 'sample' ? 'SAMPLE' : c.contents === 'return' ? 'RETURN' : 'SALE', CurrencyCode: c.items[0].value.currency, Product: c.items.map(it => ({ Description: it.description.slice(0, 35), CommodityCode: it.hs, OriginCountryCode: it.origin, Unit: { Number: String(it.qty), Value: String(fixed(it.value.amount / it.qty, 2)), UnitOfMeasurement: { Code: 'PCS' } }, ProductWeight: { UnitOfMeasurement: { Code: 'KGS' }, Weight: String(it.kg) } })) } } } : {}),
    }, LabelSpecification: { LabelImageFormat: { Code: 'GIF' } } } } };
}
export function shipAnswer(body) {
    const r = body.ShipmentResponse.ShipmentResults;
    const pkgs = list(r.PackageResults);
    const charge = r.NegotiatedRateCharges?.TotalCharge ?? r.ShipmentCharges?.TotalCharges;
    return { trackingNumber: pkgs[0]?.TrackingNumber, shipmentId: r.ShipmentIdentificationNumber, cost: { amount: Number(charge?.MonetaryValue), currency: charge?.CurrencyCode }, ...(pkgs[0]?.ShippingLabel?.GraphicImage ? { image: { format: 'base64', type: pkgs[0].ShippingLabel.ImageFormat?.Code, data: pkgs[0].ShippingLabel.GraphicImage } } : {}), ...(pkgs.length > 1 ? { pieces: pkgs.map(p => p.TrackingNumber) } : {}) };
}
export async function buy(s, { send, fields, service }) {
    if (international(s) && !s.customs) throw Object.assign(Error('an international UPS label needs its customs declaration'), { status: 400 });
    return shipAnswer(bodyOf(await send(shipRequest(s, service, fields)), 'UPS', words));
}

export function trackAnswer(body) {
    const pkg = list(list(body?.trackResponse?.shipment)[0]?.package)[0];
    if (!pkg) return { carrier: 'ups', trackingNumber: null, status: 'unknown', events: [] };
    const at = (d, t) => (d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${(t ?? '000000').replace(/(\d\d)(\d\d)(\d\d)/, '$1:$2:$3')}` : null);
    const events = list(pkg.activity).map(a => eventOf({ at: at(a.date, a.time), status: STATUS[a.status?.type] ?? 'unknown', code: a.status?.code, description: a.status?.description?.trim(), place: [a.location?.address?.city, a.location?.address?.stateProvince, a.location?.address?.countryCode].filter(Boolean).join(' ') || null }));
    return { carrier: 'ups', trackingNumber: pkg.trackingNumber, status: events.length ? events[0].status : 'unknown', events, ...(list(pkg.deliveryDate)[0]?.date ? { deliveryDate: iso8(list(pkg.deliveryDate)[0].date) } : {}) };
}
export async function track(number, { send }) {
    return trackAnswer(bodyOf(await send({ method: 'GET', path: `/api/track/v1/details/${encodeURIComponent(number)}?locale=en_US&returnSignature=false`, headers }), 'UPS', words));
}

export async function voidLabel(label, { send }) {
    const b = bodyOf(await send({ method: 'DELETE', path: `/api/shipments/v2/void/cancel/${encodeURIComponent(label.shipmentId ?? label.trackingNumber)}`, headers }), 'UPS', words);
    return { state: b?.VoidShipmentResponse?.SummaryResult?.Status?.Code === '1' ? 'requested' : 'unknown' };
}

export async function pickup(p, { send, fields }) {
    const a = p.address;
    const b = bodyOf(await send({ method: 'POST', path: '/api/pickupcreation/v2403/pickup', headers, json: { PickupCreationRequest: { RatePickupIndicator: 'Y', Shipper: { Account: { AccountNumber: fields.ACCOUNT_NUMBER, AccountCountryCode: a.country } }, PickupDateInfo: { CloseTime: p.close ?? '1700', ReadyTime: p.ready ?? '0900', PickupDate: date8(p.date) }, PickupAddress: { CompanyName: a.company ?? a.name ?? '', ContactName: a.name ?? a.company ?? '', AddressLine: a.line1, City: a.city, StateProvince: a.region, PostalCode: a.postal, CountryCode: a.country, ResidentialIndicator: a.residential ? 'Y' : 'N', Phone: { Number: a.phone ?? '' } }, AlternateAddressIndicator: 'N', PickupPiece: [{ ServiceCode: String(p.service ?? '003').padStart(3, '0'), Quantity: String(p.count ?? 1), DestinationCountryCode: p.to ?? a.country, ContainerCode: '01' }], OverweightIndicator: 'N', PaymentMethod: '01' } } }), 'UPS', words).PickupCreationResponse;
    const total = Number(b.RateResult?.GrandTotalOfAllCharge);
    return { confirmation: b.PRN, date: p.date, ...(Number.isFinite(total) ? { cost: { amount: total, currency: b.RateResult.CurrencyCode } } : {}) };
}

export default {
    id: 'ups', name: 'UPS', carriers: ['ups'], service: 'ups',
    needs: { quote: ['CLIENT_ID', 'CLIENT_SECRET', 'ACCOUNT_NUMBER'], buy: ['CLIENT_ID', 'CLIENT_SECRET', 'ACCOUNT_NUMBER'], pickup: ['CLIENT_ID', 'CLIENT_SECRET', 'ACCOUNT_NUMBER'] },
    operations: ['quote', 'validate', 'buy', 'track', 'void', 'pickup'],
    base: env => BASE[env],
    auth: {
        kind: 'bearer',
        request: fields => ({ method: 'POST', path: '/security/v1/oauth/token', basic: [fields.CLIENT_ID, fields.CLIENT_SECRET], form: { grant_type: 'client_credentials' }, ...(fields.ACCOUNT_NUMBER ? { headers: { 'x-merchant-id': fields.ACCOUNT_NUMBER } } : {}) }),
        parse: answer => { const b = bodyOf(answer, 'UPS', words); return { token: b.access_token, ttlMs: Number(b.expires_in ?? 0) * 1000 }; },
    },
    quote, validate, buy, track, void: voidLabel, pickup,
};
