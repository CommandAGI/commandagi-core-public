/**
 * THE OFFLINE PROVIDER, `usps-retail` (docs/shipping.md § the offline provider): USPS's published retail prices, read
 * from Notice 123 and the domestic zone charts (./usps-retail.js, ./usps-zones.js, written by
 * scripts/workbench/usps-retail.mjs). It needs no account and makes no request. Each quote is an estimate, says its
 * source and the date its prices take effect, and is never bought from: the price at a counter is the retail price,
 * and a label bought online is cheaper (USPS's commercial prices), so an estimate is high, not low.
 *
 * What it rates: from a US ZIP code, Priority Mail Express, Priority Mail and USPS Ground Advantage to a US ZIP code
 * (zone from the origin's chart, its 5-digit exceptions; dimensional weight over one cubic foot, the length and volume
 * surcharges), and Priority Mail Express International and Priority Mail International to a country (its price group
 * and its maximum weight). What it cannot say: duties and taxes (USPS publishes none), a delivery date (only the
 * service's advertised range), and the extra services (insurance, signature).
 */
import RETAIL from './usps-retail.js';
import ZONES from './usps-zones.js';
import { imperial, quoteOf } from '../shipping.js';

/** Places USPS serves as domestic mail (DMM 608.2): the states, the territories and the freely associated states. */
export const USPS_DOMESTIC = Object.freeze(['US', 'PR', 'VI', 'GU', 'AS', 'MP', 'FM', 'MH', 'PW']);
/**
 * Each service by USPS's own mail class code (what the USPS APIs call it, so `usps/PRIORITY_MAIL` names one service on
 * both providers): its table in Notice 123, its advertised days in transit from its page at usps.com (read
 * 2026-11-03), and its surcharges.
 */
export const SERVICES = Object.freeze({
    PRIORITY_MAIL_EXPRESS: { table: 'priority-mail-express', name: 'Priority Mail Express', days: { min: 1, max: 3 }, url: 'https://www.usps.com/ship/priority-mail-express.htm', domestic: true, surcharges: { over22: 4.5, over30: 21, over2cuft: 35 } },
    PRIORITY_MAIL: { table: 'priority-mail', name: 'Priority Mail', days: { min: 2, max: 3 }, url: 'https://www.usps.com/ship/priority-mail.htm', domestic: true, surcharges: { over22: 4.5, over30: 21, over2cuft: 35 } },
    USPS_GROUND_ADVANTAGE: { table: 'ground-advantage', name: 'USPS Ground Advantage', days: { min: 2, max: 5 }, url: 'https://www.usps.com/ship/ground-advantage.htm', domestic: true, surcharges: { over22: 4.5, over30: 10, over2cuft: 21 } },
    PRIORITY_MAIL_EXPRESS_INTERNATIONAL: { table: 'priority-mail-express-international', name: 'Priority Mail Express International', days: { min: 3, max: 5 }, url: 'https://www.usps.com/international/priority-mail-express-international.htm', domestic: false, group: 'pmei' },
    PRIORITY_MAIL_INTERNATIONAL: { table: 'priority-mail-international', name: 'Priority Mail International', days: { min: 6, max: 10 }, url: 'https://www.usps.com/international/priority-mail-international.htm', domestic: false, group: 'pmi' },
});
/** DMM 123.1.3: a domestic parcel over one cubic foot pays the greater of its weight and its cubic inches over 166. */
const DIM_OVER_CUBIC_IN = 1728, DIM_DIVISOR = 166;
/** The largest a domestic parcel may be, length plus girth (DMM 101.1.1); Ground Advantage takes up to 130 at its oversized price. */
const MAX_LENGTH_GIRTH = 108, GA_OVERSIZED = 130, MAX_LB = 70;

const unrle = s => s.split(',').flatMap(r => Array(r.length > 1 ? parseInt(r.slice(1), 16) : 1).fill(Number(r[0])));
const VALID = unrle(ZONES.valid);
const decoded = new Map();
const chartOf = origin => {
    if (!decoded.has(origin)) decoded.set(origin, ZONES.charts[origin] ? unrle(ZONES.charts[origin]) : null);
    return decoded.get(origin);
};

/**
 * The domestic zone from one ZIP code to another, as the origin's chart gives it, or why not. `service` picks the
 * 5-digit exceptions that apply to it (the chart lists some per service). → { zone } | { refused }.
 */
export function uspsZone(fromZip, toZip, { service = null, lb = 1 } = {}) {
    const f = /^(\d{5})/.exec(String(fromZip ?? '')), t = /^(\d{5})/.exec(String(toZip ?? ''));
    if (!f || !t) return { refused: 'a domestic USPS price needs the 5-digit ZIP code of both ends' };
    const chart = chartOf(f[1].slice(0, 3));
    if (!chart) return { refused: `USPS publishes no zone chart for ZIP codes ${f[1].slice(0, 3)}xx` };
    const d3 = Number(t[1].slice(0, 3));
    if (!VALID[d3]) return { refused: `USPS uses no ZIP codes ${t[1].slice(0, 3)}xx` };
    let zone = chart[d3];
    const list = ZONES.zip5[f[1].slice(0, 3)];
    for (const [a, b, z, svc] of list === undefined ? [] : ZONES.zip5Lists[list]) {
        if (t[1] < a || t[1] > b) continue;
        if (svc === '' || svc === service || (svc === 'ground-advantage-under-1lb' && service === 'ground-advantage' && lb < 1)) zone = z;
    }
    return { zone };
}

/** The price at the first weight of a table that is not under `lb`, in cents, or null over the table. */
const priceAt = (table, lb, column) => {
    const i = table.weightsLb.findIndex(w => w >= lb - 1e-9);
    return i < 0 ? null : table.prices[i][column] ?? null;
};
const source = (svc) => ({ name: RETAIL.source.name, url: RETAIL.source.url, effective: RETAIL.source.effective, read: RETAIL.source.read, zones: ZONES.source.effective[0], service: svc.url });

function domestic(s, id, notes) {
    const svc = SERVICES[id];
    let total = 0;
    for (const p of s.parcels) {
        const m = imperial(p);
        const size = m.length + m.girth;
        const ground = svc.table === 'ground-advantage';
        if (size > (ground ? GA_OVERSIZED : MAX_LENGTH_GIRTH)) return { refused: `${svc.name} takes a parcel up to ${ground ? GA_OVERSIZED : MAX_LENGTH_GIRTH} inches in length and girth; this one is ${size.toFixed(1)}` };
        const lb = Math.max(m.lb, m.cubicIn > DIM_OVER_CUBIC_IN ? m.cubicIn / DIM_DIVISOR : 0);
        if (lb > MAX_LB) return { refused: `${svc.name} takes up to ${MAX_LB} lb; this parcel is ${lb.toFixed(1)} lb${lb > m.lb ? ' by its dimensional weight' : ''}` };
        const z = uspsZone(s.from.postal, s.to.postal, { service: svc.table, lb });
        if (z.refused) return z;
        const table = RETAIL.services[svc.table];
        let c = ground && size > MAX_LENGTH_GIRTH ? table.oversized[z.zone - 1] : priceAt(table, lb, z.zone - 1);
        if (c === null) return { refused: `Notice 123 gives ${svc.name} no price for ${lb.toFixed(2)} lb in zone ${z.zone}` };
        if (m.length > 30) c += Math.round(svc.surcharges.over30 * 100);
        else if (m.length > 22) c += Math.round(svc.surcharges.over22 * 100);
        if (m.cubicIn > 2 * DIM_OVER_CUBIC_IN) c += Math.round(svc.surcharges.over2cuft * 100);
        if (lb > m.lb) notes.push(`priced at its dimensional weight, ${Math.ceil(lb)} lb`);
        notes.push(`zone ${z.zone}`);
        total += c;
    }
    return { cents: total };
}

function abroad(s, id, notes) {
    const svc = SERVICES[id];
    const g = RETAIL.groups[s.to.country];
    if (!g || g[svc.group] === null) return { refused: `USPS does not send ${svc.name} to ${s.to.country}` };
    let total = 0;
    for (const p of s.parcels) {
        const m = imperial(p);
        if (m.length + m.girth > MAX_LENGTH_GIRTH) return { refused: `${svc.name} takes a parcel up to ${MAX_LENGTH_GIRTH} inches in length and girth` };
        if (m.lb > g[`${svc.group}MaxLb`]) return { refused: `${svc.name} to ${g.name} takes up to ${g[`${svc.group}MaxLb`]} lb` };
        const c = priceAt(RETAIL.services[svc.table], m.lb, g[svc.group] - 1);
        if (c === null) return { refused: `Notice 123 gives ${svc.name} to price group ${g[svc.group]} no price for ${m.lb.toFixed(2)} lb` };
        total += c;
    }
    notes.push(`price group ${g[svc.group]} (${g.name})`);
    return { cents: total };
}

/**
 * Quote a shipment from USPS's retail tables: every service that takes it. → { quotes, refused: [{ service, reason }] }.
 * A shipment that does not start in a USPS domestic place gets none: USPS carries mail from its own network only.
 */
export function quoteRetail(s) {
    const quotes = [], refused = [];
    if (!USPS_DOMESTIC.includes(s.from.country)) return { quotes, refused: [{ service: null, reason: `USPS's prices are for mail sent from the United States, not from ${s.from.country}` }] };
    const intl = !USPS_DOMESTIC.includes(s.to.country);
    for (const [id, svc] of Object.entries(SERVICES)) {
        if (svc.domestic === intl || (s.want?.service && s.want.service !== id)) continue;
        const notes = [];
        const r = intl ? abroad(s, id, notes) : domestic(s, id, notes);
        if (r.refused) { refused.push({ service: id, reason: r.refused }); continue; }
        if (intl) notes.push('duties and taxes: USPS publishes none; the receiver pays them on delivery');
        quotes.push(quoteOf({ provider: 'usps-retail', carrier: 'usps', service: id, serviceName: svc.name, cost: { amount: r.cents / 100, currency: 'USD' }, transitDays: svc.days, international: intl, estimate: true, source: source(svc), notes }));
    }
    return { quotes, refused };
}

export default {
    id: 'usps-retail',
    name: 'USPS retail prices (Notice 123)',
    carriers: ['usps'],
    service: null,
    estimate: true,
    operations: ['quote'],
    quote: quoteRetail,
};
