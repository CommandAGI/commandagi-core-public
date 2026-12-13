/**
 * FedEx, through its REST APIs at developer.fedex.com (OAuth 2.0 client credentials; docs/shipping.md § FedEx). Pure:
 * each operation is given `send(request) → answer` by the runner, which adds the bearer token.
 *
 *   quote     POST /rate/v1/rates/quotes: every service, the days in transit; with a customs declaration whose items
 *             name their HS codes, FedEx estimates the duties and taxes (`totalDutiesAndTaxes`); when it says it could
 *             not (an `EDT.` message), the quote says they are not given
 *   validate  POST /address/v1/addresses/resolve
 *   buy       POST /ship/v1/shipments (international: its customs clearance detail)
 *   track     POST /track/v1/trackingnumbers
 *   void      PUT /ship/v1/shipments/cancel
 *   pickup    POST /pickup/v1/pickups
 *
 * The account: `fedex.API_KEY`, `fedex.SECRET_KEY` (the project's), `fedex.ACCOUNT_NUMBER` (the account that pays).
 * `ENVIRONMENT` `test` uses FedEx's sandbox (apis-sandbox.fedex.com: its answers are canned).
 */
import { bodyOf, eventOf, international, quoteOf } from '../shipping.js';

const BASE = { production: 'https://apis.fedex.com', test: 'https://apis-sandbox.fedex.com' };
/** FedEx's tracking status codes (derivedCode) that name a status; every other code is unknown. */
const STATUS = { OC: 'label-created', PU: 'in-transit', IT: 'in-transit', AR: 'in-transit', DP: 'in-transit', AF: 'in-transit', CC: 'in-transit', OD: 'out-for-delivery', DL: 'delivered', DE: 'exception', SE: 'exception', CD: 'exception', CA: 'cancelled', RS: 'returned' };
/** transitTime words FedEx gives, as days. */
const DAYS = { ONE_DAY: 1, TWO_DAYS: 2, THREE_DAYS: 3, FOUR_DAYS: 4, FIVE_DAYS: 5, SIX_DAYS: 6, SEVEN_DAYS: 7, EIGHT_DAYS: 8, NINE_DAYS: 9, TEN_DAYS: 10, ELEVEN_DAYS: 11, TWELVE_DAYS: 12, THIRTEEN_DAYS: 13, FOURTEEN_DAYS: 14, FIFTEEN_DAYS: 15 };
const words = b => b?.errors?.[0]?.message ?? null;
const out = b => b?.output ?? b;

const address = a => ({ streetLines: [a.line1, a.line2].filter(Boolean), ...(a.city ? { city: a.city } : {}), ...(a.region ? { stateOrProvinceCode: a.region } : {}), ...(a.postal ? { postalCode: a.postal } : {}), countryCode: a.country, ...(a.residential !== undefined ? { residential: a.residential } : {}) });
const party = a => ({ contact: { ...(a.name ? { personName: a.name } : {}), ...(a.company ? { companyName: a.company } : {}), ...(a.phone ? { phoneNumber: a.phone } : {}), ...(a.email ? { emailAddress: a.email } : {}) }, address: address(a) });
const lines = s => s.parcels.map(p => ({ weight: { units: 'KG', value: p.kg }, dimensions: { length: Math.ceil(p.mm[0] / 10), width: Math.ceil(p.mm[1] / 10), height: Math.ceil(p.mm[2] / 10), units: 'CM' } }));
const customs = c => ({ dutiesPayment: { paymentType: c.incoterm === 'DDP' ? 'SENDER' : 'RECIPIENT' }, commodities: c.items.map(it => ({ description: it.description, countryOfManufacture: it.origin, harmonizedCode: it.hs, quantity: it.qty, quantityUnits: 'PCS', unitPrice: { amount: Math.round((it.value.amount / it.qty) * 100) / 100, currency: it.value.currency }, customsValue: { amount: it.value.amount, currency: it.value.currency }, weight: { units: 'KG', value: it.kg } })) });

export function rateRequest(s, fields) {
    return { method: 'POST', path: '/rate/v1/rates/quotes', json: { accountNumber: { value: fields.ACCOUNT_NUMBER }, rateRequestControlParameters: { returnTransitTimes: true }, requestedShipment: { shipper: { address: address(s.from) }, recipient: { address: address(s.to) }, ...(s.date ? { shipDateStamp: s.date } : {}), pickupType: 'DROPOFF_AT_FEDEX_LOCATION', ...(s.want?.service ? { serviceType: s.want.service } : {}), rateRequestType: ['ACCOUNT', 'LIST'], ...(international(s) && s.customs ? { customsClearanceDetail: customs(s.customs) } : {}), requestedPackageLineItems: lines(s) } } };
}
export function rateAnswer(s, body, { account = null } = {}) {
    const intl = international(s);
    const quotes = (out(body).rateReplyDetails ?? []).map(r => {
        const d = (r.ratedShipmentDetails ?? []).find(x => x.rateType === 'ACCOUNT') ?? r.ratedShipmentDetails?.[0];
        const currency = d.currency ?? d.shipmentRateDetail?.currency;
        // FedEx says when it did not estimate the duties and taxes (an EDT. message); a 0 then is not a 0.
        const edtMissing = (r.customerMessages ?? []).some(m => String(m.code ?? '').startsWith('EDT.'));
        const duties = intl && s.customs && !edtMissing && Number.isFinite(d.totalDutiesAndTaxes) ? { amount: d.totalDutiesAndTaxes, currency, ...(Number.isFinite(d.totalVatCharge) ? { taxes: d.totalVatCharge } : {}) } : null;
        const transit = DAYS[r.operationalDetail?.transitTime ?? r.commit?.transitDays?.minimumTransitTime];
        return quoteOf({ provider: 'fedex', account, carrier: 'fedex', service: r.serviceType, serviceName: r.serviceName, cost: { amount: d.totalNetCharge, currency }, transitDays: transit ?? null, deliveryDate: (r.commit?.dateDetail?.dayCxsFormat ?? r.operationalDetail?.deliveryDate ?? '').slice(0, 10) || null, international: intl, dutiesAndTaxes: duties, source: { name: 'FedEx Rate API', url: 'https://developer.fedex.com/api/en-us/catalog/rate/v1/docs.html' }, notes: intl && !duties ? [edtMissing ? 'duties and taxes: FedEx did not estimate them (it named an item without a usable HS code)' : 'duties and taxes: not asked (no customs declaration)'] : [] });
    });
    return { quotes, refused: [] };
}
export async function quote(s, { send, fields, account }) {
    return rateAnswer(s, bodyOf(await send(rateRequest(s, fields)), 'FedEx', words), { account });
}

export async function validate(a, { send }) {
    const r = out(bodyOf(await send({ method: 'POST', path: '/address/v1/addresses/resolve', json: { addressesToValidate: [{ address: address(a) }] } }), 'FedEx', words)).resolvedAddresses?.[0];
    if (!r) return { valid: false, messages: ['FedEx resolved no address'], address: null };
    const at = r.attributes ?? {};
    const yes = v => v === true || v === 'true';
    const messages = [...(yes(at.SuiteRequiredButMissing) ? ['a suite number is required'] : []), ...(yes(at.InvalidSuiteNumber) ? ['the suite number is not valid'] : [])];
    // Delivery point validation is the confirmation; an address FedEx only standardized is not confirmed.
    return {
        valid: yes(at.DPV) && messages.length === 0,
        messages: yes(at.DPV) ? messages : [...messages, 'FedEx could not confirm the address (no delivery point validation)'],
        address: { country: r.countryCode, line1: r.streetLinesToken?.[0], ...(r.streetLinesToken?.[1] ? { line2: r.streetLinesToken[1] } : {}), city: r.city, region: r.stateOrProvinceCode, postal: r.parsedPostalCode?.addOn ? `${r.parsedPostalCode.base}-${r.parsedPostalCode.addOn}` : r.parsedPostalCode?.base, ...(a.name ? { name: a.name } : {}) },
        ...(r.classification && r.classification !== 'UNKNOWN' ? { residential: r.classification === 'RESIDENTIAL' } : {}),
    };
}

export function shipRequest(s, service, fields) {
    return { method: 'POST', path: '/ship/v1/shipments', json: { labelResponseOptions: 'LABEL', accountNumber: { value: fields.ACCOUNT_NUMBER }, requestedShipment: { shipper: party(s.from), recipients: [party(s.to)], ...(s.date ? { shipDatestamp: s.date } : {}), serviceType: service, packagingType: 'YOUR_PACKAGING', pickupType: 'DROPOFF_AT_FEDEX_LOCATION', shippingChargesPayment: { paymentType: 'SENDER' }, labelSpecification: { imageType: 'PDF', labelStockType: 'PAPER_4X6' }, ...(international(s) ? { customsClearanceDetail: customs(s.customs), shippingDocumentSpecification: { shippingDocumentTypes: ['COMMERCIAL_INVOICE'], commercialInvoiceDetail: { documentFormat: { stockType: 'PAPER_LETTER', docType: 'PDF' } } } } : {}), requestedPackageLineItems: lines(s) } } };
}
export function shipAnswer(body) {
    const t = out(body).transactionShipments?.[0] ?? {};
    const rate = t.completedShipmentDetail?.shipmentRating?.shipmentRateDetails?.[0];
    const doc = t.pieceResponses?.[0]?.packageDocuments?.[0];
    return { trackingNumber: t.masterTrackingNumber ?? t.pieceResponses?.[0]?.trackingNumber, cost: { amount: Number(rate?.totalNetCharge ?? t.pieceResponses?.[0]?.netChargeAmount), currency: rate?.currency ?? 'USD' }, ...(doc?.encodedLabel ? { image: { format: 'base64', type: doc.docType, data: doc.encodedLabel } } : doc?.url ? { url: doc.url } : {}), ...(t.pieceResponses?.length > 1 ? { pieces: t.pieceResponses.map(p => p.trackingNumber) } : {}) };
}
export async function buy(s, { send, fields, service }) {
    if (international(s) && !s.customs) throw Object.assign(Error('an international FedEx label needs its customs declaration'), { status: 400 });
    return shipAnswer(bodyOf(await send(shipRequest(s, service, fields)), 'FedEx', words));
}

export function trackAnswer(body) {
    const r = out(body).completeTrackResults?.[0]?.trackResults?.[0];
    if (!r) return { carrier: 'fedex', trackingNumber: null, status: 'unknown', events: [] };
    const events = (r.scanEvents ?? []).map(e => eventOf({ at: e.date ?? null, status: STATUS[e.derivedStatusCode ?? e.eventType] ?? 'unknown', code: e.eventType, description: e.eventDescription, place: [e.scanLocation?.city, e.scanLocation?.stateOrProvinceCode, e.scanLocation?.countryCode].filter(Boolean).join(' ') || null }));
    return { carrier: 'fedex', trackingNumber: r.trackingNumberInfo?.trackingNumber, status: STATUS[r.latestStatusDetail?.derivedCode ?? r.latestStatusDetail?.code] ?? 'unknown', events };
}
export async function track(number, { send }) {
    return trackAnswer(bodyOf(await send({ method: 'POST', path: '/track/v1/trackingnumbers', json: { includeDetailedScans: true, trackingInfo: [{ trackingNumberInfo: { trackingNumber: number } }] } }), 'FedEx', words));
}

export async function voidLabel(label, { send, fields }) {
    const b = out(bodyOf(await send({ method: 'PUT', path: '/ship/v1/shipments/cancel', json: { accountNumber: { value: fields.ACCOUNT_NUMBER }, trackingNumber: label.trackingNumber, deletionControl: 'DELETE_ALL_PACKAGES' } }), 'FedEx', words));
    return { state: b.cancelledShipment === true ? 'requested' : 'refused', ...(b.message ? { message: b.message } : {}) };
}

export async function pickup(p, { send, fields }) {
    const b = out(bodyOf(await send({ method: 'POST', path: '/pickup/v1/pickups', json: { associatedAccountNumber: { value: fields.ACCOUNT_NUMBER }, originDetail: { pickupLocation: party(p.address), readyDateTimestamp: `${p.date}T${(p.ready ?? '0900').replace(/(\d\d)(\d\d)/, '$1:$2')}:00Z`, customerCloseTime: `${(p.close ?? '1700').replace(/(\d\d)(\d\d)/, '$1:$2')}:00` }, carrierCode: p.service === 'FDXG' ? 'FDXG' : 'FDXE', totalWeight: { units: 'KG', value: p.kg ?? 1 }, packageCount: p.count ?? 1 } }), 'FedEx', words));
    return { confirmation: b.pickupConfirmationCode, date: p.date, ...(b.location ? { location: b.location } : {}) };
}

export default {
    id: 'fedex', name: 'FedEx', carriers: ['fedex'], service: 'fedex',
    needs: { quote: ['API_KEY', 'SECRET_KEY', 'ACCOUNT_NUMBER'], buy: ['API_KEY', 'SECRET_KEY', 'ACCOUNT_NUMBER'], void: ['API_KEY', 'SECRET_KEY', 'ACCOUNT_NUMBER'], pickup: ['API_KEY', 'SECRET_KEY', 'ACCOUNT_NUMBER'] },
    operations: ['quote', 'validate', 'buy', 'track', 'void', 'pickup'],
    base: env => BASE[env],
    auth: {
        kind: 'bearer',
        request: fields => ({ method: 'POST', path: '/oauth/token', form: { grant_type: 'client_credentials', client_id: fields.API_KEY, client_secret: fields.SECRET_KEY } }),
        parse: answer => { const b = bodyOf(answer, 'FedEx', words); return { token: b.access_token, ttlMs: Number(b.expires_in ?? 0) * 1000 }; },
    },
    quote, validate, buy, track, void: voidLabel, pickup,
};
