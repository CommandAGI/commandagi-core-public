/**
 * USPS, through its APIs at developers.usps.com (OAuth 2.0 client credentials; docs/shipping.md § USPS). Pure: each
 * operation is given `send(request) → answer` by the runner, which adds the bearer token.
 *
 *   quote     POST /prices/v3/base-rates/search (international: /international-prices/v3/base-rates/search), one
 *             request per mail class and parcel; the days in transit from GET /service-standards/v3/standards
 *   validate  GET /addresses/v3/address (US addresses only)
 *   buy       POST /payments/v3/payment-authorization, then POST /labels/v3/label (international:
 *             /international-labels/v3/international-label with its customs form)
 *   track     GET /tracking/v3/tracking/{number}?expand=DETAIL
 *   void      DELETE /labels/v3/label/{number} (international: /international-labels/v3/international-label/{number})
 *   pickup    POST /pickup/v3/carrier-pickup (free at USPS)
 *
 * The account: `usps.CLIENT_ID`, `usps.CLIENT_SECRET` (the app's consumer key and secret); a label also needs the
 * payer's `CRID`, `MID`, `MANIFEST_MID` and `ACCOUNT_NUMBER` (its Enterprise Payment System account). `ENVIRONMENT`
 * `test` uses USPS's test environment (apis-tem.usps.com: its labels are watermarked and not charged).
 */
import { bodyOf, eventOf, fixed, imperial, international, quoteOf } from '../shipping.js';
import { USPS_DOMESTIC } from './usps-retail-provider.js';

const BASE = { production: 'https://apis.usps.com', test: 'https://apis-tem.usps.com' };
export const MAIL_CLASSES = Object.freeze({
    domestic: { PRIORITY_MAIL_EXPRESS: 'Priority Mail Express', PRIORITY_MAIL: 'Priority Mail', USPS_GROUND_ADVANTAGE: 'USPS Ground Advantage' },
    international: { PRIORITY_MAIL_EXPRESS_INTERNATIONAL: 'Priority Mail Express International', PRIORITY_MAIL_INTERNATIONAL: 'Priority Mail International' },
});
/** customsContentType, by the interface's contents. */
const CONTENT = { merchandise: 'MERCHANDISE', gift: 'GIFT', documents: 'DOCUMENT', sample: 'SAMPLE', return: 'RETURN', other: 'OTHER' };
/** USPS's tracking event codes (Publication 199, Appendix G) that name a status; every other code is unknown. */
const EVENT = { '01': 'delivered', '03': 'in-transit', '10': 'in-transit', '07': 'in-transit', '14': 'in-transit', 'T1': 'in-transit', 'OF': 'out-for-delivery', 'MA': 'label-created', 'GX': 'label-created', '04': 'exception', '05': 'exception', '21': 'exception', '22': 'exception', '28': 'returned', '29': 'returned', '31': 'returned' };
const CATEGORY = { Delivered: 'delivered', 'In Transit': 'in-transit', Accepted: 'in-transit', 'Out for Delivery': 'out-for-delivery', 'Pre-Shipment': 'label-created', Alert: 'exception', 'Return to Sender': 'returned' };
const words = b => b?.error?.message ?? b?.error_description ?? null;
const zip5 = p => /^(\d{5})/.exec(p ?? '')?.[1] ?? null;
const domestic = s => USPS_DOMESTIC.includes(s.to.country) && USPS_DOMESTIC.includes(s.from.country);

function packageOf(p) {
    const m = imperial(p);
    return { weight: fixed(m.lb, 2), length: fixed(m.length, 2), width: fixed(m.width, 2), height: fixed(m.height, 2) };
}
const usAddress = a => ({ ...(a.name ? { firstName: a.name } : {}), ...(a.company ? { firm: a.company } : {}), streetAddress: a.line1, ...(a.line2 ? { secondaryAddress: a.line2 } : {}), city: a.city, state: a.region, ZIPCode: zip5(a.postal), ...(a.phone ? { phone: a.phone } : {}), ...(a.email ? { email: a.email } : {}) });
const foreignAddress = a => ({ ...(a.name ? { firstName: a.name } : {}), ...(a.company ? { firm: a.company } : {}), ...(a.phone ? { phone: a.phone } : {}), streetAddress: a.line1, ...(a.line2 ? { secondaryAddress: a.line2 } : {}), city: a.city, ...(a.postal ? { postalCode: a.postal } : {}), ...(a.region ? { province: a.region } : {}), countryISOAlpha2Code: a.country });

/** The requests of a quote: one per mail class and parcel, then one service standard per domestic class. */
export function quoteRequests(s, { fields = {} } = {}) {
    const intl = !domestic(s);
    const classes = Object.keys(intl ? MAIL_CLASSES.international : MAIL_CLASSES.domestic).filter(c => !s.want?.service || s.want.service === c);
    const account = fields.ACCOUNT_NUMBER ? { accountType: 'EPS', accountNumber: fields.ACCOUNT_NUMBER } : {};
    const out = [];
    for (const mailClass of classes) {
        s.parcels.forEach((p, i) => out.push({ key: `${mailClass}#${i}`, method: 'POST', path: intl ? '/international-prices/v3/base-rates/search' : '/prices/v3/base-rates/search', json: { originZIPCode: zip5(s.from.postal), ...(intl ? { foreignPostalCode: s.to.postal, destinationCountryCode: s.to.country } : { destinationZIPCode: zip5(s.to.postal) }), ...packageOf(p), mailClass, processingCategory: 'MACHINABLE', rateIndicator: 'SP', destinationEntryFacilityType: 'NONE', priceType: 'COMMERCIAL', ...account, ...(s.date ? { mailingDate: s.date } : {}) } }));
        if (!intl) out.push({ key: `${mailClass}#days`, method: 'GET', path: `/service-standards/v3/standards?${new URLSearchParams({ originZIPCode: zip5(s.from.postal), destinationZIPCode: zip5(s.to.postal), mailClass })}` });
    }
    return out;
}
/** Quotes from the answers to `quoteRequests`, in its order. A class whose price was refused is left out, said in `refused`. */
export function quoteAnswers(s, requests, answers, { account = null } = {}) {
    const intl = !domestic(s), names = intl ? MAIL_CLASSES.international : MAIL_CLASSES.domestic;
    const by = {};
    requests.forEach((r, i) => { const [cls, part] = r.key.split('#'); (by[cls] ??= { prices: [], days: null, refused: null }); const a = answers[i];
        if (part === 'days') { if (a.status === 200 && Array.isArray(a.body) && Number.isFinite(a.body[0]?.days)) by[cls].days = a.body[0].days; return; }
        if (a.status !== 200) { by[cls].refused = `USPS answered ${a.status}${words(a.body) ? `: ${words(a.body)}` : ''}`; return; }
        by[cls].prices.push(Number(a.body.totalBasePrice ?? a.body.rates?.[0]?.price)); });
    const quotes = [], refused = [];
    for (const [cls, r] of Object.entries(by)) {
        if (r.refused || !r.prices.length || r.prices.some(x => !Number.isFinite(x))) { refused.push({ service: cls, reason: r.refused ?? 'USPS gave no price' }); continue; }
        quotes.push(quoteOf({ provider: 'usps', account, carrier: 'usps', service: cls, serviceName: names[cls], cost: { amount: r.prices.reduce((a, b) => a + b, 0), currency: 'USD' }, transitDays: r.days, international: intl, source: { name: 'USPS Prices API (commercial base prices)', url: 'https://developers.usps.com/domesticpricesv3' }, notes: intl ? ['duties and taxes: USPS gives none; the receiver pays them on delivery'] : [] }));
    }
    return { quotes, refused };
}

export async function quote(s, { send, fields, account }) {
    const requests = quoteRequests(s, { fields });
    const answers = [];
    for (const r of requests) answers.push(await send(r));
    return quoteAnswers(s, requests, answers, { account });
}

export async function validate(a, { send }) {
    if (a.country !== 'US') return { valid: null, messages: ['USPS validates US addresses only'], address: null };
    const answer = await send({ method: 'GET', path: `/addresses/v3/address?${new URLSearchParams(Object.fromEntries(Object.entries({ streetAddress: a.line1, secondaryAddress: a.line2, city: a.city, state: a.region, ZIPCode: zip5(a.postal) }).filter(([, v]) => v)))}` });
    if (answer.status === 404 || answer.status === 400) return { valid: false, messages: [words(answer.body) ?? 'USPS found no such address'], address: null };
    const b = bodyOf(answer, 'USPS', words), x = b.address ?? {};
    const dpv = b.additionalInfo?.DPVConfirmation;
    return {
        valid: dpv === 'Y',
        messages: [...(b.matches ?? []).map(m => m.text).filter(Boolean), ...(dpv && dpv !== 'Y' ? [`delivery point confirmation ${dpv}`] : [])],
        address: { country: 'US', line1: x.streetAddress, ...(x.secondaryAddress ? { line2: x.secondaryAddress } : {}), city: x.city, region: x.state, postal: x.ZIPPlus4 ? `${x.ZIPCode}-${x.ZIPPlus4}` : x.ZIPCode, ...(a.name ? { name: a.name } : {}) },
        ...(b.additionalInfo?.business ? { residential: b.additionalInfo.business !== 'Y' } : {}),
    };
}

/** The payment authorization a label is paid with (not itself a charge): the payer's EPS account. */
export const paymentRequest = fields => ({ method: 'POST', path: '/payments/v3/payment-authorization', json: { roles: [{ roleName: 'PAYER', CRID: fields.CRID, MID: fields.MID, manifestMID: fields.MANIFEST_MID, accountType: 'EPS', accountNumber: fields.ACCOUNT_NUMBER }, { roleName: 'LABEL_OWNER', CRID: fields.CRID, MID: fields.MID, manifestMID: fields.MANIFEST_MID }] } });
export function labelRequest(s, service, token) {
    const intl = !domestic(s);
    const packageDescription = { mailClass: service, rateIndicator: 'SP', weightUOM: 'lb', ...packageOf(s.parcels[0]), dimensionsUOM: 'in', processingCategory: 'MACHINABLE', destinationEntryFacilityType: 'NONE', ...(s.date ? { mailingDate: s.date } : {}) };
    const headers = { 'X-Payment-Authorization-Token': token };
    if (!intl) return { method: 'POST', path: '/labels/v3/label', headers, json: { toAddress: usAddress(s.to), fromAddress: usAddress(s.from), packageDescription } };
    const c = s.customs;
    return { method: 'POST', path: '/international-labels/v3/international-label', headers, json: { imageInfo: { imageType: 'PDF', labelType: '4X6LABEL' }, toAddress: foreignAddress(s.to), fromAddress: { ...usAddress(s.from), countryISOAlpha2Code: 'US' }, packageDescription, customsForm: { customsContentType: CONTENT[c.contents], ...(c.eel ? { AESITN: c.eel } : {}), contents: c.items.map(it => ({ itemDescription: it.description, itemQuantity: it.qty, itemValue: it.value.amount, weightUOM: 'lb', itemWeight: fixed(it.kg / 0.45359237, 2), HSTariffNumber: it.hs, countryofOrigin: it.origin })) } } };
}
export function labelOf(body) {
    return { trackingNumber: body.trackingNumber ?? body.internationalTrackingNumber, cost: { amount: Number(body.postage), currency: 'USD' }, ...(body.labelImage ? { image: { format: 'base64', data: body.labelImage } } : {}), ...(body.commitment?.scheduleDeliveryDate ? { deliveryDate: body.commitment.scheduleDeliveryDate } : {}) };
}
/** A label: one payment authorization, then the label, sent once (the runner records before and never retries). */
export async function buy(s, { send, fields, service }) {
    if (s.parcels.length !== 1) throw Object.assign(Error('a USPS label is one parcel: buy one label per parcel'), { status: 400 });
    if (international(s) && !s.customs) throw Object.assign(Error('an international USPS label needs its customs declaration'), { status: 400 });
    const auth = bodyOf(await send(paymentRequest(fields)), 'USPS', words);
    const answer = await send(labelRequest(s, service, auth.paymentAuthorizationToken));
    return labelOf(bodyOf(answer, 'USPS', words));
}

export function trackAnswer(body) {
    const events = (body.trackingEvents ?? []).map(e => eventOf({ at: e.eventTimestamp ?? null, status: EVENT[e.eventCode] ?? 'unknown', code: e.eventCode, description: e.eventType, place: [e.eventCity, e.eventState, e.eventZIP].filter(Boolean).join(' ') || null }));
    return { carrier: 'usps', trackingNumber: body.trackingNumber, status: CATEGORY[body.statusCategory] ?? 'unknown', events };
}
export async function track(number, { send }) {
    return trackAnswer(bodyOf(await send({ method: 'GET', path: `/tracking/v3/tracking/${encodeURIComponent(number)}?expand=DETAIL` }), 'USPS', words));
}

/** A void: `requested` when USPS cancelled it, `submitted` when it opened a refund (a dispute) that a later read settles. */
export async function voidLabel(label, { send, fields }) {
    const auth = bodyOf(await send(paymentRequest(fields)), 'USPS', words);
    const path = label.international ? `/international-labels/v3/international-label/${encodeURIComponent(label.trackingNumber)}` : `/labels/v3/label/${encodeURIComponent(label.trackingNumber)}`;
    const b = bodyOf(await send({ method: 'DELETE', path, headers: { 'X-Payment-Authorization-Token': auth.paymentAuthorizationToken } }), 'USPS', words);
    return { state: b.status === 'CANCELED' ? 'requested' : b.status === 'DISPUTED' ? 'submitted' : 'unknown', ...(b.disputeId ? { ref: b.disputeId } : {}) };
}

export async function pickup(p, { send }) {
    const a = p.address;
    const b = bodyOf(await send({ method: 'POST', path: '/pickup/v3/carrier-pickup', json: { pickupDate: p.date, pickupAddress: { ...(a.name ? { firstName: a.name } : {}), ...(a.company ? { firm: a.company } : {}), address: { streetAddress: a.line1, ...(a.line2 ? { secondaryAddress: a.line2 } : {}), city: a.city, state: a.region, ZIPCode: zip5(a.postal) }, contact: [...(a.email ? [{ email: a.email }] : []), ...(a.phone ? [{ phone: a.phone }] : [])] }, packages: [{ packageType: p.service ?? 'PRIORITY_MAIL', packageCount: p.count ?? 1 }], estimatedWeight: Math.ceil((p.kg ?? 1) / 0.45359237), pickupLocation: { packageLocation: p.location ?? 'FRONT_DOOR', ...(p.instructions ? { specialInstructions: p.instructions } : {}) } } }), 'USPS', words);
    return { confirmation: b.confirmationNumber, date: b.pickupDate ?? p.date, cost: { amount: 0, currency: 'USD' } };
}

export default {
    id: 'usps', name: 'USPS', carriers: ['usps'], service: 'usps',
    needs: { quote: ['CLIENT_ID', 'CLIENT_SECRET'], buy: ['CLIENT_ID', 'CLIENT_SECRET', 'CRID', 'MID', 'MANIFEST_MID', 'ACCOUNT_NUMBER'], void: ['CLIENT_ID', 'CLIENT_SECRET', 'CRID', 'MID', 'MANIFEST_MID', 'ACCOUNT_NUMBER'] },
    operations: ['quote', 'validate', 'buy', 'track', 'void', 'pickup'],
    base: env => BASE[env],
    auth: {
        kind: 'bearer',
        request: fields => ({ method: 'POST', path: '/oauth2/v3/token', json: { grant_type: 'client_credentials', client_id: fields.CLIENT_ID, client_secret: fields.CLIENT_SECRET } }),
        parse: answer => { const b = bodyOf(answer, 'USPS', w => w?.error_description ?? w?.error ?? null); return { token: b.access_token, ttlMs: Number(b.expires_in ?? 0) * 1000 }; },
    },
    quote, validate, buy, track, void: voidLabel, pickup,
};
