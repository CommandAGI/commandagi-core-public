/**
 * EasyPost, a multi-carrier aggregator (docs.easypost.com; HTTP Basic with the API key; docs/shipping.md § EasyPost).
 * One account rates and buys USPS, UPS, FedEx, DHL Express and about a hundred other carriers, at EasyPost's own
 * rates or through the carrier accounts a person connects there. Pure: each operation is given `send(request) →
 * answer` by the runner, which adds the credential.
 *
 *   quote     POST /shipments: a shipment and its rates (making one costs nothing); its id and each rate's id are kept
 *             on the quote, so a buy of that quote buys that rate
 *   validate  POST /addresses with verify: true (delivery verification)
 *   buy       POST /shipments/{id}/buy with the rate (making the shipment first when the quote is not EasyPost's),
 *             insured for `insurance` when it is given (EasyPost charges for it; it is never added by itself)
 *   shipment  GET /shipments/{id}: the label it holds, if one was bought, and its rates now (a read)
 *   track     POST /trackers (a tracker by tracking code and carrier)
 *   void      POST /shipments/{id}/refund (the refund is submitted; a later read says refunded or rejected)
 *   pickup    POST /pickups, then POST /pickups/{id}/buy with the carrier's pickup rate
 *
 * The account: `easypost.API_KEY`. A test key (EasyPost writes it `EZTK…`) is EasyPost's test mode: its labels are not
 * charged and not carried, so a run that buys with it is simulated. EasyPost gives no duties or taxes in its rates.
 * EasyPost rates a parcel by its weight alone when its size is not known (`sizeless`). A rate names its service by
 * EasyPost's code; the quote's `serviceName` is the name ./service-names.js gives that code ("UPS Ground Saver" for
 * UPSDAP's UPSGroundsaverGreaterThan1lb), else "<carrier> <code>".
 */
import { bodyOf, eventOf, fixed, imperial, international, ozOf, quoteOf } from '../shipping.js';

const BASE = 'https://api.easypost.com/v2';
/** EasyPost's carrier names, as the interface's carrier ids (the others are lower-cased). */
const CARRIER = { USPS: 'usps', UPS: 'ups', UPSDAP: 'ups', FedEx: 'fedex', FedExDefault: 'fedex', DHLExpress: 'dhl-express' };
const TO_EASYPOST = { usps: 'USPS', ups: 'UPS', fedex: 'FedEx', 'dhl-express': 'DHLExpress' };
/** tracker.status, EasyPost's vocabulary. */
const STATUS = { pre_transit: 'label-created', in_transit: 'in-transit', out_for_delivery: 'out-for-delivery', available_for_pickup: 'in-transit', delivered: 'delivered', return_to_sender: 'returned', failure: 'exception', error: 'exception', cancelled: 'cancelled', unknown: 'unknown' };
const CONTENT = { merchandise: 'merchandise', gift: 'gift', documents: 'documents', sample: 'sample', return: 'returned_goods', other: 'other' };
const words = b => b?.error?.message ?? null;
const carrierOf = c => CARRIER[c] ?? String(c ?? '').toLowerCase();

const address = a => ({ ...(a.name ? { name: a.name } : {}), ...(a.company ? { company: a.company } : {}), ...(a.line1 ? { street1: a.line1 } : {}), ...(a.line2 ? { street2: a.line2 } : {}), ...(a.city ? { city: a.city } : {}), ...(a.region ? { state: a.region } : {}), ...(a.postal ? { zip: a.postal } : {}), country: a.country, ...(a.phone ? { phone: a.phone } : {}), ...(a.email ? { email: a.email } : {}), ...(a.residential !== undefined ? { residential: a.residential } : {}) });
const parcel = p => { if (!p.mm) return { weight: String(fixed(ozOf(p.kg), 1)) }; const m = imperial(p); return { length: String(fixed(m.length, 1)), width: String(fixed(m.width, 1)), height: String(fixed(m.height, 1)), weight: String(fixed(m.oz, 1)) }; };
const customs = c => ({ contents_type: CONTENT[c.contents], customs_certify: true, customs_signer: c.signer ?? 'Shipper', eel_pfc: c.eel ?? 'NOEEI 30.37(a)', non_delivery_option: 'return', customs_items: c.items.map(it => ({ description: it.description, quantity: it.qty, value: String(it.value.amount), currency: it.value.currency, weight: fixed(it.kg / 0.028349523125, 1), hs_tariff_number: it.hs, origin_country: it.origin })) });

export function shipmentRequest(s) {
    if (s.parcels.length !== 1) throw Object.assign(Error('an EasyPost shipment is one parcel: quote each parcel'), { status: 400 });
    return { method: 'POST', path: '/shipments', json: { shipment: { to_address: address(s.to), from_address: address(s.from), parcel: parcel(s.parcels[0]), ...(s.customs ? { customs_info: customs(s.customs) } : {}), ...(s.date ? { options: { label_date: s.date } } : {}) } } };
}
export function ratesAnswer(s, body, { account = null } = {}) {
    const intl = international(s);
    const quotes = (body.rates ?? []).filter(r => !s.want?.carrier || carrierOf(r.carrier) === s.want.carrier || s.want.carrier === 'easypost').filter(r => !s.want?.service || r.service === s.want.service).map(r => {
        const days = r.delivery_days ?? r.est_delivery_days;
        return quoteOf({ provider: 'easypost', account, carrier: carrierOf(r.carrier), service: r.service, ...(CARRIER[r.carrier] ? {} : { serviceName: `${r.carrier} ${r.service}` }), cost: { amount: Number(r.rate), currency: r.currency }, transitDays: Number.isFinite(days) ? days : null, deliveryDate: r.delivery_date ? String(r.delivery_date).slice(0, 10) : null, international: intl, source: { name: 'EasyPost rates', url: 'https://docs.easypost.com/docs/shipments' }, rateId: r.id, shipmentId: body.id, notes: intl ? ['duties and taxes: EasyPost gives none in its rates'] : [] });
    });
    return { quotes, refused: (body.messages ?? []).map(m => ({ service: m.carrier ?? null, reason: m.message })) };
}
export async function quote(s, { send, account }) {
    return ratesAnswer(s, bodyOf(await send(shipmentRequest(s)), 'EasyPost', words), { account });
}

export async function validate(a, { send }) {
    const answer = await send({ method: 'POST', path: '/addresses', json: { address: address(a), verify: true } });
    const b = bodyOf(answer, 'EasyPost', words);
    const v = b.verifications?.delivery;
    return {
        valid: v ? v.success === true : null,
        messages: (v?.errors ?? []).map(e => e.message).filter(Boolean),
        address: v?.success ? { country: b.country, line1: b.street1, ...(b.street2 ? { line2: b.street2 } : {}), city: b.city, region: b.state, postal: b.zip, ...(a.name ? { name: a.name } : {}) } : null,
        ...(b.residential !== null && b.residential !== undefined ? { residential: b.residential } : {}),
    };
}

export function labelAnswer(body) {
    return { trackingNumber: body.tracking_code, shipmentId: body.id, ...(body.tracker?.id ? { trackerId: body.tracker.id } : {}), ...(body.tracker?.public_url ? { trackingUrl: body.tracker.public_url } : {}), cost: { amount: Number(body.selected_rate?.rate), currency: body.selected_rate?.currency ?? 'USD' }, carrier: carrierOf(body.selected_rate?.carrier), service: body.selected_rate?.service, ...(body.postage_label?.label_url ? { url: body.postage_label.label_url } : {}), ...(Number(body.insurance) > 0 ? { insured: { amount: Number(body.insurance), currency: 'USD' } } : {}), mode: body.mode };
}
/** A label of the quote's rate: the quote's shipment when it is EasyPost's, else a new shipment and its rate for the service. */
export async function buy(s, { send, service, carrier, quote: q = null, insurance = null }) {
    if (international(s) && !s.customs) throw Object.assign(Error('an international EasyPost label needs its customs declaration'), { status: 400 });
    let shipmentId = q?.provider === 'easypost' ? q.shipmentId : null, rateId = q?.provider === 'easypost' ? q.rateId : null;
    if (!shipmentId || !rateId) {
        const b = bodyOf(await send(shipmentRequest(s)), 'EasyPost', words);
        const r = (b.rates ?? []).find(x => x.service === service && (!carrier || carrierOf(x.carrier) === carrier));
        if (!r) throw Object.assign(Error(`EasyPost gave no ${carrier ? `${TO_EASYPOST[carrier] ?? carrier} ` : ''}${service} rate for this shipment`), { status: 422 });
        shipmentId = b.id; rateId = r.id;
    }
    if (insurance && insurance.currency !== 'USD') throw Object.assign(Error('EasyPost insures in USD'), { status: 400 });
    return labelAnswer(bodyOf(await send({ method: 'POST', path: `/shipments/${encodeURIComponent(shipmentId)}/buy`, json: { rate: { id: rateId }, ...(insurance?.amount > 0 ? { insurance: insurance.amount.toFixed(2) } : {}) } }), 'EasyPost', words));
}

/** A shipment as EasyPost holds it now: its label when one was bought (a lost answer to a buy is read here, never bought again), and its rates. */
export async function shipment(id, { send }) {
    const b = bodyOf(await send({ method: 'GET', path: `/shipments/${encodeURIComponent(id)}` }), 'EasyPost', words);
    return { shipmentId: b.id, label: b.postage_label?.label_url ? labelAnswer(b) : null, rates: (b.rates ?? []).map(r => ({ rateId: r.id, carrier: carrierOf(r.carrier), service: r.service, cost: { amount: Number(r.rate), currency: r.currency } })) };
}

export function trackAnswer(body) {
    const events = (body.tracking_details ?? []).map(d => eventOf({ at: d.datetime ?? null, status: STATUS[d.status] ?? 'unknown', code: d.status_detail ?? d.status, description: d.message, place: [d.tracking_location?.city, d.tracking_location?.state, d.tracking_location?.country].filter(Boolean).join(' ') || null }));
    return { carrier: carrierOf(body.carrier), trackingNumber: body.tracking_code, status: STATUS[body.status] ?? 'unknown', events, ...(body.est_delivery_date ? { deliveryDate: String(body.est_delivery_date).slice(0, 10) } : {}), ...(body.id ? { trackerId: body.id } : {}) };
}
export async function track(number, { send, carrier = null }) {
    return trackAnswer(bodyOf(await send({ method: 'POST', path: '/trackers', json: { tracker: { tracking_code: number, ...(carrier ? { carrier: TO_EASYPOST[carrier] ?? carrier } : {}) } } }), 'EasyPost', words));
}

export async function voidLabel(label, { send }) {
    const b = bodyOf(await send({ method: 'POST', path: `/shipments/${encodeURIComponent(label.shipmentId)}/refund` }), 'EasyPost', words);
    return { state: b.refund_status === 'refunded' ? 'refunded' : b.refund_status === 'submitted' ? 'submitted' : b.refund_status === 'rejected' ? 'refused' : 'unknown' };
}

export async function pickup(p, { send }) {
    const made = bodyOf(await send({ method: 'POST', path: '/pickups', json: { pickup: { min_datetime: `${p.date} ${(p.ready ?? '0900').replace(/(\d\d)(\d\d)/, '$1:$2')}:00`, max_datetime: `${p.date} ${(p.close ?? '1700').replace(/(\d\d)(\d\d)/, '$1:$2')}:00`, shipment: { id: p.shipmentId }, address: address(p.address), ...(p.instructions ? { instructions: p.instructions } : {}) } } }), 'EasyPost', words);
    const rate = (made.pickup_rates ?? []).sort((a, b) => Number(a.rate) - Number(b.rate))[0];
    if (!rate) throw Object.assign(Error('EasyPost offered no pickup for this shipment'), { status: 422 });
    const b = bodyOf(await send({ method: 'POST', path: `/pickups/${encodeURIComponent(made.id)}/buy`, json: { carrier: rate.carrier, service: rate.service } }), 'EasyPost', words);
    return { confirmation: b.confirmation, date: p.date, cost: { amount: Number(rate.rate), currency: rate.currency }, ref: b.id };
}

export default {
    id: 'easypost', name: 'EasyPost', carriers: ['usps', 'ups', 'fedex', 'dhl-express'], service: 'easypost', sizeless: true,
    needs: { quote: ['API_KEY'] },
    operations: ['quote', 'validate', 'buy', 'shipment', 'track', 'void', 'pickup'],
    base: () => BASE,
    /** EasyPost's own grammar of its keys: a test key starts EZTK, a production key EZAK. */
    environment: fields => (String(fields.API_KEY ?? '').startsWith('EZTK') ? 'test' : 'production'),
    auth: { kind: 'basic', user: fields => fields.API_KEY, password: () => '' },
    quote, validate, buy, shipment, track, void: voidLabel, pickup,
};
