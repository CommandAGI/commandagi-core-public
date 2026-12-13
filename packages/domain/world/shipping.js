/**
 * SHIPPING (docs/shipping.md): one interface over the carriers, pure. A provider is a table of operations; each
 * operation is a request builder and an answer reader, so the same mapping runs on a host, in the api worker and in a
 * test against the provider's documented examples. Nothing here opens a connection or reads a clock of its own: the
 * runner (local-host/shipping.mjs, api-worker routes/shipping.ts) gives the fetch, the account and the time.
 *
 *   quote     from, to, parcels (kg, mm), declared value, a wanted service → quotes: cost, transit days, and the
 *             duties and taxes when the provider gives them (`null`: the provider gave none; never a guess)
 *   validate  an address → { valid, messages, address } as the carrier corrects it
 *   buy       a label: money. Recorded before it is sent, under a shipping grant, made once (never retried)
 *   track     a tracking number → { status, events }; a status the provider does not name is `unknown`. A provider
 *             that tracks a whole order (Alibaba.com) may answer `packages` too: one { carrier, trackingNumber, url,
 *             status, events } per package, the top `status` `delivered` only when every package is
 *   void      a label → requested | refused | unknown (only a later read says it was refunded)
 *   pickup    a pickup where the provider offers one: money at some carriers, so it is an act like a buy
 *
 * Places no shipment goes (./shipping/destinations.js): a quote, a label or a pickup that starts or ends in a place
 * under comprehensive US sanctions or an embargo is refused for every provider, by `destinationRefusal`. A platform
 * rule: nothing turns it off.
 *
 * Units: kilograms and millimetres in, money as a decimal amount and an ISO 4217 currency, as a `<leg>` states its
 * cost (docs/formats.md § logistics). A provider's own units (pounds, ounces, inches) are made in its mapping only.
 */

import DESTINATIONS from './shipping/destinations.js';
import { CARRIER_NAMES, EASYPOST as EASYPOST_NAMES } from './shipping/service-names.js';

/** One parcel's limits that every provider shares: a box a person can lift onto a counter or a truck. */
export const PARCEL_MAX = Object.freeze({ kg: 1000, mm: 5000 });
export const KG_PER_LB = 0.45359237;
export const MM_PER_IN = 25.4;
export const OZ_PER_LB = 16;

/**
 * The providers, by id (each a module of ./shipping/). `usps-retail` is USPS's published retail prices: it works with
 * no account, and its quotes are estimates that are never bought from. The others call the provider with a service
 * account (docs/services.md): `easypost` is a multi-carrier aggregator, the rest are the carriers' own APIs, but for
 * `alibaba`: Alibaba.com's order tracking, which offers only `track` and needs the buyer's connected account. A
 * provider offers the operations its `operations` lists; the runner asks it for no other (./shipping/run.js).
 */
export const PROVIDER_IDS = Object.freeze(['usps-retail', 'usps', 'ups', 'fedex', 'dhl-express', 'easypost', 'alibaba']);

/** The operations of the interface, in the order a shipment meets them. */
export const OPERATIONS = Object.freeze(['quote', 'validate', 'buy', 'track', 'void', 'pickup']);
/** The operations that spend money or change what a carrier will do: recorded before they are sent, never moved. */
export const ACTS = Object.freeze(['buy', 'void', 'pickup']);

/** A tracking event's status, the same for every provider. Anything a provider says that is not one of these is `unknown`. */
export const TRACK_STATUSES = Object.freeze(['label-created', 'in-transit', 'out-for-delivery', 'delivered', 'exception', 'returned', 'cancelled', 'unknown']);

const ISO2 = /^[A-Z]{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const refuse = message => Object.assign(Error(message), { status: 400 });
const finite = x => typeof x === 'number' && Number.isFinite(x);
const text = (x, max = 200) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
export const round2 = x => Math.round(x * 100 + Number.EPSILON * 100) / 100;

/**
 * An address as the interface carries it. `country` is ISO 3166 alpha-2; the rest is what a carrier needs to rate (a
 * postal code) or to deliver (the lines). Text is never read for meaning: it is passed on as the person wrote it.
 */
export function validateAddress(a, what = 'address') {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw refuse(`${what} is an object: { country, postal?, city?, region?, line1? … }`);
    if (!ISO2.test(a.country ?? '')) throw refuse(`${what}.country is ISO 3166 alpha-2 ("US")`);
    for (const k of ['name', 'company', 'line1', 'line2', 'city', 'region', 'postal', 'phone', 'email'])
        if (a[k] !== undefined && a[k] !== null && !(typeof a[k] === 'string' && a[k].length <= 200)) throw refuse(`${what}.${k} is text`);
    if (a.residential !== undefined && typeof a.residential !== 'boolean') throw refuse(`${what}.residential is true or false`);
    const out = { country: a.country };
    for (const k of ['name', 'company', 'line1', 'line2', 'city', 'region', 'postal', 'phone', 'email']) if (text(a[k])) out[k] = a[k].trim();
    if (a.residential !== undefined) out.residential = a.residential;
    return out;
}

/**
 * A parcel: its weight in kilograms and its outside length, width and height in millimetres. A parcel whose size is
 * not known has no `mm`: only a provider that rates by weight alone (`sizeless`, EasyPost) takes it; the others refuse
 * it before anything is sent (run.js `sizeRefusal`).
 */
export function validateParcel(p, what = 'parcel') {
    if (!p || typeof p !== 'object') throw refuse(`${what} is { kg, mm: [length, width, height] }`);
    if (!finite(p.kg) || p.kg <= 0 || p.kg > PARCEL_MAX.kg) throw refuse(`${what}.kg is the weight in kilograms, above 0 and at most ${PARCEL_MAX.kg}`);
    if (p.mm === undefined || p.mm === null) return { kg: p.kg };
    if (!Array.isArray(p.mm) || p.mm.length !== 3 || !p.mm.every(x => finite(x) && x > 0 && x <= PARCEL_MAX.mm)) throw refuse(`${what}.mm is [length, width, height] in millimetres, each above 0`);
    return { kg: p.kg, mm: [...p.mm] };
}

/** An amount of money: a decimal amount and its currency. */
export function validateMoney(m, what = 'value') {
    if (!m || typeof m !== 'object' || !finite(m.amount) || m.amount < 0 || !CURRENCY.test(m.currency ?? '')) throw refuse(`${what} is { amount, currency } (ISO 4217, "USD")`);
    return { amount: round2(m.amount), currency: m.currency };
}

/** What a customs declaration names: the kind of contents, and each item's description, HS code, origin, count, value, weight. */
export const CONTENTS = Object.freeze(['merchandise', 'gift', 'documents', 'sample', 'return', 'other']);
/** Who pays the duties and taxes: the receiver on delivery (DDU, the default of every carrier) or the shipper (DDP). */
export const INCOTERMS = Object.freeze(['DDU', 'DDP']);
export function validateCustoms(c, what = 'customs') {
    if (!c || typeof c !== 'object') throw refuse(`${what} is { contents, items: [{ description, hs, origin, qty, value, kg }] }`);
    if (!CONTENTS.includes(c.contents)) throw refuse(`${what}.contents is one of ${CONTENTS.join(', ')}`);
    if (c.incoterm !== undefined && !INCOTERMS.includes(c.incoterm)) throw refuse(`${what}.incoterm is ${INCOTERMS.join(' or ')}`);
    if (!Array.isArray(c.items) || !c.items.length || c.items.length > 99) throw refuse(`${what}.items names 1 to 99 items`);
    const items = c.items.map((it, i) => {
        const w = `${what}.items[${i}]`;
        if (!text(it?.description, 200)) throw refuse(`${w}.description is what the item is, in words a customs officer reads`);
        if (!/^\d{6,10}$/.test(String(it.hs ?? '').replace(/\./g, ''))) throw refuse(`${w}.hs is the item's HS code, 6 to 10 digits`);
        if (!ISO2.test(it.origin ?? '')) throw refuse(`${w}.origin is the country it was made in, ISO 3166 alpha-2`);
        if (!Number.isInteger(it.qty) || it.qty < 1) throw refuse(`${w}.qty is a whole number, 1 or more`);
        const value = validateMoney(it.value, `${w}.value`);
        if (!finite(it.kg) || it.kg <= 0) throw refuse(`${w}.kg is the weight of all ${it.qty} in kilograms`);
        return { description: it.description.trim(), hs: String(it.hs).replace(/\./g, ''), origin: it.origin, qty: it.qty, value, kg: it.kg };
    });
    const currencies = new Set(items.map(i => i.value.currency));
    if (currencies.size > 1) throw refuse(`${what}: every item states its value in one currency`);
    return { contents: c.contents, incoterm: c.incoterm ?? 'DDU', items, ...(text(c.signer) ? { signer: c.signer.trim() } : {}), ...(text(c.eel, 60) ? { eel: c.eel.trim() } : {}) };
}

/**
 * What a quote asks for. `want` chooses among the quotes: `cheapest`, `fastest`, a carrier (`usps`), or a carrier and
 * its service code (`usps/PRIORITY_MAIL`). An international shipment's `customs` lets a provider that gives duties and
 * taxes give them; without it the quote says the duties are not given.
 */
export function validateShipment(s) {
    if (!s || typeof s !== 'object') throw refuse('a shipment is { from, to, parcels, value?, customs?, want? }');
    const from = validateAddress(s.from, 'from'), to = validateAddress(s.to, 'to');
    const parcels = (Array.isArray(s.parcels) ? s.parcels : s.parcel ? [s.parcel] : []).map((p, i) => validateParcel(p, `parcels[${i}]`));
    if (!parcels.length || parcels.length > 50) throw refuse('parcels names 1 to 50 parcels');
    const out = { from, to, parcels };
    if (s.value !== undefined && s.value !== null) out.value = validateMoney(s.value, 'value');
    if (s.customs !== undefined && s.customs !== null) out.customs = validateCustoms(s.customs);
    if (s.want !== undefined && s.want !== null) out.want = parseWant(s.want);
    if (s.date !== undefined) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date ?? '')) throw refuse('date is the day it ships, YYYY-MM-DD');
        out.date = s.date;
    }
    return out;
}

/** The list `destinationRefusal` reads: its date, its notice, its sources and its places (./shipping/destinations.js). */
export { DESTINATIONS };

/**
 * Why an address is in a place no shipment goes, or null: the place, its lists and their sources. A country refused
 * only in some regions is read by its postal code's grammar; an address there whose postal code does not read is
 * refused, because its region cannot be told.
 */
export function placeRefusal(a, what = 'to') {
    const place = DESTINATIONS.places.find(p => p.country === a?.country);
    if (!place) return null;
    const of = (name, lists) => ({ end: what, country: place.country, place: name, lists, sources: place.sources.map(k => ({ id: k, ...DESTINATIONS.sources[k] })), read: DESTINATIONS.read, notice: DESTINATIONS.notice });
    if (!place.postal) return { ...of(place.name, place.lists), reason: `${place.name} (${place.lists.join('; ')}): CommandAGI quotes and ships nothing ${what} it` };
    const postal = String(a.postal ?? '').replace(/\s/g, '');
    if (postal.length !== place.postal.digits || !/^\d+$/.test(postal)) {
        const names = place.postal.regions.map(r => r.name).join(', ');
        return { ...of(place.name, [...new Set(place.postal.regions.flatMap(r => r.lists))]), reason: `${place.name}: ${names} are sanctioned, and an address there is told by its ${place.postal.digits}-digit postal code; give ${what}.postal` };
    }
    const region = place.postal.regions.find(r => r.prefixes.includes(postal.slice(0, place.postal.prefixLength)));
    return region ? { ...of(`${region.name}, ${place.name}`, region.lists), postal, reason: `${region.name}, ${place.name} (${region.lists.join('; ')}): CommandAGI quotes and ships nothing ${what} it` } : null;
}
/** Why a shipment may not be quoted, bought or picked up: its destination's refusal, else its origin's, else null. */
export const destinationRefusal = s => placeRefusal(s?.to, 'to') ?? placeRefusal(s?.from, 'from');

/**
 * The name a person reads for a service: the provider's own name when it gave one, EasyPost's code by
 * ./shipping/service-names.js, else "<carrier> <code>".
 */
export function serviceNameOf(carrier, code, { given = null, provider = null } = {}) {
    if (provider === 'easypost' && EASYPOST_NAMES[carrier]?.[code]) return EASYPOST_NAMES[carrier][code];
    if (typeof given === 'string' && given.trim()) return given.trim();
    return `${CARRIER_NAMES[carrier] ?? carrier} ${code}`;
}

/** Whether a shipment crosses a border: its customs and its duties apply. */
export const international = s => s.from.country !== s.to.country;

/**
 * The service a leg or a call wants, by its grammar: `cheapest`, `fastest`, `<carrier>`, or `<carrier>/<service code>`
 * (the code as the carrier writes it). → { pick: 'cheapest' | 'fastest' } | { carrier, service? }.
 */
export function parseWant(w) {
    if (w && typeof w === 'object') return w;
    const s = String(w ?? '').trim();
    if (s === 'cheapest' || s === 'fastest') return { pick: s };
    const m = /^([a-z][a-z0-9-]{1,31})(?:\/([A-Za-z0-9_.-]{1,64}))?$/.exec(s);
    if (!m) throw refuse(`want is cheapest, fastest, a carrier (usps) or a carrier and its service code (usps/PRIORITY_MAIL), not ${JSON.stringify(s)}`);
    return { carrier: m[1], ...(m[2] ? { service: m[2] } : {}) };
}
export const wantText = w => (w.pick ? w.pick : w.service ? `${w.carrier}/${w.service}` : w.carrier);

/** The days a quote takes at most (a range's top), or null when the provider gave none. */
export const daysOf = q => (q.transitDays === null || q.transitDays === undefined ? null : typeof q.transitDays === 'number' ? q.transitDays : q.transitDays.max ?? q.transitDays.min ?? null);
/**
 * What reaches the buyer's door: the cost plus the duties and taxes, when the provider gave them in the cost's
 * currency; a domestic shipment's cost alone; else null (nothing converts).
 */
export function landedOf(q) {
    if (!q.cost) return null;
    if (!q.international) return { amount: q.cost.amount, currency: q.cost.currency };
    if (!q.dutiesAndTaxes || q.dutiesAndTaxes.currency !== q.cost.currency) return null;
    return { amount: round2(q.cost.amount + q.dutiesAndTaxes.amount), currency: q.cost.currency };
}

/**
 * Choose among quotes by `want`. Cheapest compares what reaches the door when every quote knows it (landed), else the
 * cost; quotes in two currencies are not compared (nothing converts). Fastest is the fewest days, then the cheapest.
 * → the quote, or null with nothing to choose.
 */
export function pickQuote(quotes, want = { pick: 'cheapest' }) {
    const w = parseWant(want);
    let pool = (quotes ?? []).filter(q => q && q.cost);
    if (w.carrier) pool = pool.filter(q => q.carrier === w.carrier && (!w.service || q.service === w.service));
    if (!pool.length) return null;
    const currencies = new Set(pool.map(q => q.cost.currency));
    if (currencies.size > 1) pool = pool.filter(q => q.cost.currency === pool[0].cost.currency);
    const allLanded = pool.every(q => landedOf(q));
    const price = q => (allLanded ? landedOf(q).amount : q.cost.amount);
    const days = q => daysOf(q) ?? Infinity;
    const order = w.pick === 'fastest' ? (a, b) => days(a) - days(b) || price(a) - price(b) : (a, b) => price(a) - price(b) || days(a) - days(b);
    return [...pool].sort(order)[0];
}

/**
 * One quote, as every provider gives it. `estimate` is true for a published table, never bought from. An
 * international quote carries `dutiesAndTaxes`: what the receiver's country charges on import (duties, taxes such as
 * VAT or GST, and the carrier's import fees), with its parts when the provider names them, or null when the provider
 * gave none. The interface never estimates them itself.
 */
export function quoteOf({ provider, account = null, carrier, service, serviceName, cost, transitDays = null, deliveryDate = null, dutiesAndTaxes = null, international: intl = false, estimate = false, source, rateId = null, shipmentId = null, notes = [] }) {
    const money = m => ({ amount: round2(m.amount), currency: m.currency });
    return {
        provider, ...(account ? { account } : {}), carrier, service, serviceName: serviceNameOf(carrier, service, { given: serviceName, provider }),
        cost: money(cost),
        transitDays, ...(deliveryDate ? { deliveryDate } : {}),
        international: intl,
        ...(intl ? { dutiesAndTaxes: dutiesAndTaxes ? { ...money(dutiesAndTaxes), ...Object.fromEntries(['duties', 'taxes', 'fees'].filter(k => typeof dutiesAndTaxes[k] === 'number').map(k => [k, round2(dutiesAndTaxes[k])])) } : null } : {}),
        estimate, source, ...(rateId ? { rateId } : {}), ...(shipmentId ? { shipmentId } : {}), ...(notes.length ? { notes } : {}),
    };
}

/** The provider answered and refused: nothing happened at the provider (a 4xx with its words). */
export class ProviderRefused extends Error {
    constructor(message, status, body = null) { super(message); this.status = status; this.body = body; }
}
/** The answer of a call a provider made, as an operation reads it: a 2xx body, or a refusal with the provider's words. */
export function bodyOf(answer, provider, words = b => null) {
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    const said = (() => { try { return words(answer.body); } catch { return null; } })();
    throw new ProviderRefused(`${provider} answered ${answer.status}${said ? `: ${said}` : ''}`, answer.status, answer.body);
}
/** A query string from the fields that have a value. */
export const query = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();

// ── units ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const lbOf = kg => kg / KG_PER_LB;
export const ozOf = kg => lbOf(kg) * OZ_PER_LB;
export const inOf = mm => mm / MM_PER_IN;
/** A parcel in the units of a US carrier: pounds and inches, length the longest side. */
export function imperial(p) {
    const [l, w, h] = [...p.mm].sort((a, b) => b - a).map(inOf);
    return { lb: lbOf(p.kg), oz: ozOf(p.kg), length: l, width: w, height: h, girth: 2 * (w + h), cubicIn: l * w * h };
}
/** A parcel in a carrier's metric units: kilograms and centimetres. */
export function metric(p) {
    const [l, w, h] = [...p.mm].sort((a, b) => b - a).map(x => x / 10);
    return { kg: p.kg, length: l, width: w, height: h };
}
/** A number written with at most `d` decimals, as a carrier's text field takes it. */
export const fixed = (x, d = 2) => Number(x.toFixed(d));

// ── tracking ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A tracking event as the interface carries it. `status` is one of TRACK_STATUSES; `code` is the carrier's own word. */
export function eventOf({ at = null, status, code = null, description = null, place = null }) {
    return { at, status: TRACK_STATUSES.includes(status) ? status : 'unknown', ...(code !== null && code !== undefined ? { code: String(code) } : {}), ...(description ? { description: String(description) } : {}), ...(place ? { place } : {}) };
}
/**
 * The shipment's status from its events: the newest event's, and `unknown` with no event. A carrier's reply never
 * says more than its events do (AGENTS.md: an ack never implies the state).
 */
export function trackedStatus(events) {
    const dated = (events ?? []).filter(e => e.at);
    if (!dated.length) return 'unknown';
    return [...dated].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0].status;
}

// ── the shipment's stream (a run's records) ─────────────────────────────────────────────────────────────────────────

/**
 * The stream a shipment is recorded in: one per run, `streams/shipment@<replica>/`. A label bought for real is a
 * physical run (the provider's answers are `src: device`); one bought in a provider's test environment is a simulated
 * run (`src: sim`): a test label never counts as a shipment.
 */
export const SHIPMENT_CHANNEL = Object.freeze({ id: 'shipment', dir: 'duplex', medium: 'records', format: 'shipment' });

/** The command written before a buy, a void or a pickup is sent: who, under which grant, through which account, what. */
export function actRecord({ op, by, grant, provider, account, environment, quote = null, shipment = null, label = null, cost = null }) {
    if (!ACTS.includes(op)) throw Error(`${op} is not an act`);
    return {
        kind: 'command', src: 'operator', verb: op, by, grant, provider, account, environment,
        ...(quote ? { quote: { carrier: quote.carrier, service: quote.service, ...(quote.rateId ? { rateId: quote.rateId } : {}), ...(quote.shipmentId ? { shipmentId: quote.shipmentId } : {}) } } : {}),
        ...(cost ? { cost } : {}), ...(shipment ? { shipment } : {}), ...(label ? { label } : {}),
    };
}

/**
 * What the provider answered to an act: `bought` (a label, its tracking number and what it cost), `refused` (the
 * provider said no: nothing was bought), or `unknown` (no answer, or one that does not read: the provider may have
 * acted, and only a later read can say). Never retried.
 */
export function actReply({ op, src, state, label = null, error = null, status = null }) {
    return { kind: 'reply', src, verb: op, state, ...(label ? { label } : {}), ...(error ? { error: String(error).slice(0, 500) } : {}), ...(status !== null ? { status } : {}) };
}

/** Tracking events not yet in the stream (by time, status and code), as records. */
export function trackingRecords(have, events, src) {
    const seen = new Set((have ?? []).filter(r => r.kind === 'event' && r.tracking).map(r => `${r.tracking.at}|${r.tracking.status}|${r.tracking.code ?? ''}`));
    return (events ?? []).filter(e => !seen.has(`${e.at}|${e.status}|${e.code ?? ''}`)).map(e => ({ kind: 'event', src, tracking: e }));
}

/** The label a shipment's stream holds: the last `bought` reply, voided when a later void was requested. */
export function labelOf(records) {
    let label = null, voided = null;
    for (const r of records ?? []) {
        if (r.kind === 'reply' && r.verb === 'buy' && r.state === 'bought') label = r.label;
        if (r.kind === 'reply' && r.verb === 'void' && r.state === 'requested') voided = r;
    }
    return label ? { ...label, ...(voided ? { void: 'requested' } : {}) } : null;
}

// ── a shipping grant's bounds ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Why a shipping grant does not cover this act, or null. A grant names the providers (`carriers`), and may bound one
 * label's cost (`maxCost`, in `currency`) and the labels a day (`perDay`). A void is safing (it only gives money back):
 * any live shipping grant naming the provider covers it.
 */
export function shippingBoundsRefusal(g, { op, provider, cost = null, boughtToday = 0 }) {
    if (!g.carriers.includes(provider)) return `the grant covers ${g.carriers.join(', ')}, not ${provider}`;
    if (op === 'void') return null;
    if (g.maxCost !== undefined) {
        if (!cost) return `the grant bounds a label at ${g.maxCost} ${g.currency}, and this act's cost is not known before it is sent`;
        if (cost.currency !== g.currency) return `the grant bounds a label in ${g.currency}, and this one costs ${cost.currency}`;
        if (cost.amount > g.maxCost) return `the label costs ${cost.amount} ${cost.currency}, over the grant's ${g.maxCost} ${g.currency}`;
    }
    if (g.perDay !== undefined && boughtToday >= g.perDay) return `the grant's ${g.perDay} labels a day are bought`;
    return null;
}
