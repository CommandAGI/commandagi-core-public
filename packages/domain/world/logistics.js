/**
 * The logistics of a design: how each part is made or bought, by whom, at what price, how soon, and what it must
 * state to be assembled, inspected, cleared and shipped (docs/formats.md § logistics). Pure: no DOM, no network, no
 * files.
 *
 * Every design (a 3D document, a schematic, a board) gives its parts as LINES; a line is one part as the checks and the
 * roll-up read it:
 *
 *   { id, name, partNumber?, qty, unit?, kind: 'body' | 'piece' | 'item' | 'part' | 'board' | 'stock' | 'rod', made: true | false | null,
 *     sub?: true, ref?, data: { process?, make?, suppliers?, alternates?, manufacturer?, mpn?, datasheet?,
 *     inspection?, compliance?, shipping?, lifecycle? } }
 *
 * `unit` says what `qty` counts (`each`, the default, or a measure: g, kg, m, mm, ml; `measured`).
 * `made` is null when the part says neither make nor buy (a 3D part with no `process`). `sub` marks an item that is
 * another design (`<item ref>`): that design's own checks judge its parts, so only the assembly check reads it here.
 * A made part's `make.stock` (the spool, the plate it is made from) is a bought line of its own, `<id>/stock`
 * (`stockLines`), read by the sourcing check and the roll-up.
 * The 3D checks (`3d-core/design-checks.ts`), the circuit checks (`app-eda` `model/logistics.ts`) and the command
 * line's product roll-up call these functions; none of them decides a rule of its own.
 *
 * A schematic part keeps the same data as KiCad `property` forms; `logisticsFields` and `logisticsOfFields` are the
 * one encoder and decoder in the repository (each SDK has its own, held to the same cases).
 */

import { partKeys, samePart } from './part-identity.js';
import { orderedQuantity, breakAt, measured } from './offer-quantity.js';
export { orderedQuantity, unitPriceAt, QUANTITY_UNITS, measured, amountOf, packWords } from './offer-quantity.js';

/** The logistics check kinds, each a facet a design may require. */
export const LOGISTICS_KINDS = ['sourcing', 'process', 'assembly', 'inspection', 'compliance', 'shipping', 'lifecycle', 'chemicals', 'cost'];

/** A 3D process kind → the device definition's `process.<name>` that holds its limits (docs/formats.md § manufacturability checks). */
export const DEVICE_PROCESS = {
    'fdm-printing': 'print', 'sla-printing': 'print', 'sls-printing': 'print', 'mjf-printing': 'print', 'cnc-milling': 'mill',
    'laser-cutting': 'laser', 'sheet-metal-bending': 'sheet',
};
/** The DFM check kinds that judge a device process. */
export const DFM_KIND = { print: 'printability', mill: 'mill' };

// ── the KiCad property forms of a schematic part ─────────────────────────────────────────────────────────────────

const LIFECYCLE_FIELDS = { status: 'Lifecycle', lastTimeBuy: 'Last Time Buy', onHand: 'On Hand', reorderPoint: 'Reorder Point', source: 'Lifecycle Source', date: 'Lifecycle Date' };
const COMPLIANCE_FIELDS = { rohs: 'RoHS', rohsExemption: 'RoHS Exemption', reach: 'REACH', conflictMinerals: 'Conflict Minerals', eccn: 'ECCN', certifications: 'Certifications' };
const SHIPPING_FIELDS = { hsCode: 'HS Code', origin: 'Country of Origin', hazmat: 'Hazmat', packaging: 'Packaging' };
const NUMBER_FIELDS = new Set(['onHand', 'reorderPoint']);
/** The facet arguments that are objects of fields, by argument: field → KiCad property. */
export const FACET_FIELDS = { lifecycle: LIFECYCLE_FIELDS, compliance: COMPLIANCE_FIELDS, shipping: SHIPPING_FIELDS };
/** The scalar arguments, by argument: KiCad property. */
export const LOGISTICS_PROPERTIES = { datasheet: 'Datasheet', alternates: 'Alternates', need: 'Need' };
/** The arguments whose KiCad property holds compact JSON, not text. */
const JSON_PROPERTIES = new Set(['alternates', 'need']);
const OFFER_TERMS = ['currency', 'priceBreaks', 'moq', 'orderMultiple', 'pack', 'leadTimeDays', 'leadTimeDaysHigh', 'stock', 'preorder', 'pool', 'incoming', 'kind', 'confidence', 'samplesDays', 'tooling', 'service', 'via', 'supplier', 'url', 'source', 'date', 'dates'];
/** A price break as a part's `Terms` hold it: [quantity, unitPrice] or [quantity, unitPrice, unitPriceHigh]; a single price has a null quantity. */
const compactBreak = b => { const q = b.quantity ?? null; return b.unitPriceHigh === undefined ? [q, b.unitPrice] : [q, b.unitPrice, b.unitPriceHigh]; };
const looseBreak = ([quantity, unitPrice, unitPriceHigh]) => ({ ...(quantity === null || quantity === undefined ? {} : { quantity }), unitPrice, ...(unitPriceHigh === undefined ? {} : { unitPriceHigh }) });

/** The argument that says a KiCad property, or null when no logistics argument does (`attrs` may hold it). */
export function logisticsArgumentOf(name) {
    for (const [arg, prop] of Object.entries(LOGISTICS_PROPERTIES))
        if (prop === name)
            return arg;
    for (const [arg, fields] of Object.entries(FACET_FIELDS))
        if (Object.values(fields).includes(name))
            return arg;
    return / (Part|Terms)$/.test(name) ? 'suppliers' : null;
}

/**
 * The KiCad property forms of a part's logistics, as [name, value] in a fixed order. `data`: { suppliers, alternates,
 * datasheet, lifecycle, compliance, shipping }. A supplier is `<name> Part` (its sku) and `<name> Terms` (the rest as
 * compact JSON; a price break is [quantity, unitPrice], or [quantity, unitPrice, unitPriceHigh] for an estimate range).
 */
export function logisticsFields(data) {
    const out = [];
    for (const s of data.suppliers ?? []) {
        if (s.sku !== undefined)
            out.push([`${s.name} Part`, String(s.sku)]);
        const terms = {};
        for (const k of OFFER_TERMS)
            if (s[k] !== undefined)
                terms[k] = k === 'priceBreaks' ? s[k].map(compactBreak) : s[k];
        if (Object.keys(terms).length || s.sku === undefined)
            out.push([`${s.name} Terms`, JSON.stringify(terms)]);
    }
    if (data.alternates?.length)
        out.push(['Alternates', JSON.stringify(data.alternates)]);
    if (data.need !== undefined)
        out.push(['Need', JSON.stringify(data.need)]);
    if (data.datasheet !== undefined)
        out.push(['Datasheet', data.datasheet]);
    for (const [arg, fields] of Object.entries(FACET_FIELDS))
        for (const [k, prop] of Object.entries(fields)) {
            const v = data[arg]?.[k];
            if (v !== undefined)
                out.push([prop, Array.isArray(v) ? v.join(', ') : String(v)]);
        }
    return out;
}

/**
 * A part's logistics read back from its KiCad fields (a Map or an object of name → value) → { data, rest }: `data`
 * holds the arguments, `rest` the fields that are not logistics (P3's and `attrs`). A `Terms` that is not JSON is
 * refused with the part's field named.
 */
export function logisticsOfFields(fields) {
    const entries = fields instanceof Map ? [...fields] : Object.entries(fields ?? {});
    const data = {}, rest = {};
    const suppliers = new Map();
    const supplier = name => suppliers.get(name) ?? suppliers.set(name, { name }).get(name);
    for (const [name, value] of entries) {
        if (/. Part$/.test(name))
            supplier(name.slice(0, -5)).sku = value;
        else if (/. Terms$/.test(name)) {
            let terms;
            try {
                terms = JSON.parse(value);
            }
            catch {
                throw Error(`the field ${name} is not the JSON of a supplier's terms: ${value}`);
            }
            const s = supplier(name.slice(0, -6));
            for (const k of OFFER_TERMS)
                if (terms[k] !== undefined)
                    s[k] = k === 'priceBreaks' ? terms[k].map(looseBreak) : terms[k];
        }
        else if (Object.entries(LOGISTICS_PROPERTIES).some(([arg, prop]) => prop === name && JSON_PROPERTIES.has(arg))) {
            try {
                data[logisticsArgumentOf(name)] = JSON.parse(value);
            }
            catch {
                throw Error(`the field ${name} is not JSON: ${value}`);
            }
        }
        else if (name === 'Datasheet')
            data.datasheet = value;
        else {
            const facet = Object.entries(FACET_FIELDS).find(([, f]) => Object.values(f).includes(name));
            if (!facet) {
                rest[name] = value;
                continue;
            }
            const [arg, f] = facet;
            const key = Object.entries(f).find(([, p]) => p === name)[0];
            data[arg] ??= {};
            data[arg][key] = key === 'certifications' ? value.split(',').map(s => s.trim()).filter(Boolean) : NUMBER_FIELDS.has(key) ? Number(value) : value;
        }
    }
    if (suppliers.size)
        data.suppliers = [...suppliers.values()];
    return { data, rest };
}

// ── quoting ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One offer quoted for `required` units → { ordered, unitPrice, extended, extendedHigh, currency } or null when it
 * states no price. A break with `unitPriceHigh` is an estimate range: `extended` is its low end, `extendedHigh` its high.
 */
export function quoteOffer(offer, required) {
    if (!offer.currency || !offer.priceBreaks?.length)
        return null;
    const ordered = orderedQuantity(offer, required);
    const b = breakAt(offer, ordered);
    return b === null ? null : { ordered, unitPrice: b.unitPrice, extended: ordered * b.unitPrice, extendedHigh: ordered * (b.unitPriceHigh ?? b.unitPrice), currency: offer.currency, supplier: offer.name };
}

// ── sourcing: which offers fill a line, and how (docs/formats.md § logistics, sourcing) ──────────────────────────

/** What an offer is: a catalog's stock (the default), a quote for this order, a marketplace listing, a broker's lot. */
export const OFFER_KINDS = ['stock', 'quote', 'listing', 'broker'];
/** How a plan fills a line from its offers (`<source strategy>`). */
export const SOURCING_STRATEGIES = ['single', 'fill', 'split', 'dual'];
/** Whether a person can buy at an offer: a listing and a broker lot are indications unless they say `confidence: "firm"`. */
export const confidenceOf = o => o.confidence ?? (o.kind === 'listing' || o.kind === 'broker' ? 'indication' : 'firm');
/** Days from order to dispatch: samples, then production at the high end of a range; null when the offer states none. */
export function offerLeadDays(o) {
    const lead = o.leadTimeDaysHigh ?? o.leadTimeDays;
    return typeof lead === 'number' ? (o.samplesDays ?? 0) + lead : null;
}

/**
 * WHAT ONE ORDER OF `N` PRODUCTS NEEDS OF A PART (docs/formats.md § logistics, the need): `qty` per product, plus the
 * part's `need` rule, which the design states because it is true of every order: `spares` (a fixed count per order: a
 * second set of boards at any quantity), then `attrition` (a rate of what is fitted, lost at assembly) with at least
 * `attritionMin` extra, then rounded up to `multiple` (the panel the boards come in). No rule: `qty × N`. A count loses
 * whole parts, so its attrition rounds up to a whole part; a measure (`unit`, {@link measured}) loses its share.
 */
export function needAt(qty, rule, N, unit) {
    const use = qty * N;
    if (!rule)
        return use;
    const base = use + (rule.spares ?? 0);
    const lost = base * (rule.attrition ?? 0);
    const measure = measured(qty, unit);
    const extra = Math.max(measure ? lost : Math.ceil(lost - 1e-9), rule.attritionMin ?? 0);
    // A count is whole parts; a measure is rounded only to a multiple it states (an offer rounds it to whole packs).
    const m = rule.multiple ?? (measure ? null : 1);
    return m === null ? base + extra : Math.ceil((base + extra) / m - 1e-9) * m;
}

/**
 * The units an offer can fill now: its `stock` (absent: no limit) with each `incoming` lot due by the day `on` (none
 * without a day), and at most its `preorder` when it states one (JLC's "can pre-order now": what others have not
 * promised; 0 or less fills nothing).
 */
function capOf(o, on) {
    const due = on ? (o.incoming ?? []).filter(l => l.date <= on).reduce((a, l) => a + l.quantity, 0) : 0;
    const stock = typeof o.stock === 'number' ? o.stock + due : Infinity;
    return (typeof o.preorder === 'number' ? Math.min(stock, Math.max(0, o.preorder)) : stock) * packOf(o);
}
/**
 * What one unit an offer sells holds, in the part's unit (`pack`: a 1 kg spool of a part stated in g is 1000). The
 * offer's stock, minimum, multiple and price breaks count these units; the fill counts the part's. Absent: 1.
 */
const packOf = o => o.pack ?? 1;
/** A quantity of the part in an offer's units, rid of the float's error (0.3 m in 0.1 m packs is 3, not 3.0000000000000004). */
const inPacks = (o, qty) => Math.round((qty / packOf(o)) * 1e9) / 1e9;
/** What a shared pool holds: the largest figure any of its offers states (the same warehouse read at another counter). */
const poolKey = o => (o.pool ? `${o.alternate ?? ''}\u0000${o.pool}` : null);
function poolsOf(offers, dayOf) {
    const pools = new Map();
    for (const o of offers) {
        const k = poolKey(o);
        if (!k)
            continue;
        const due = dayOf(o) ? (o.incoming ?? []).filter(l => l.date <= dayOf(o)).reduce((a, l) => a + l.quantity, 0) : 0;
        pools.set(k, Math.max(pools.get(k) ?? 0, typeof o.stock === 'number' ? (o.stock + due) * packOf(o) : Infinity));
    }
    return pools;
}

/**
 * A line's candidate offers: its own, then each alternate's, tagged with the alternate's MPN (`alternate`) and, for a
 * candidate still being qualified, `approved: false`.
 */
export function lineOffers(data) {
    const own = (data?.suppliers ?? []).map(o => ({ ...o }));
    const alt = (data?.alternates ?? []).flatMap(a => (a.suppliers ?? []).map(o => ({ ...o, alternate: a.mpn, ...(a.approved === false ? { approved: false } : {}) })));
    return [...own, ...alt];
}

/**
 * One offer filling `alloc` units: up to its stock, rounded up to its terms (an order that its MOQ or multiple would
 * take over its stock is cut to the whole multiples it holds), priced at the break of what is ordered, a tooling cost
 * added once. → null when the offer cannot fill any (its MOQ is over its stock). `alloc`, `cap` and the use's `qty` are
 * in the part's unit; `ordered` is in the offer's (whole packs, with `pack` when the offer states one).
 */
function useOf(o, alloc, cap = capOf(o)) {
    let ordered = orderedQuantity(o, inPacks(o, alloc));
    if (ordered > inPacks(o, cap)) {
        const m = o.orderMultiple ?? 1;
        ordered = Math.floor(inPacks(o, cap) / m) * m;
        if (ordered <= 0 || ordered < (o.moq ?? 1))
            return null;
    }
    const b = o.currency ? breakAt(o, ordered) : null;
    const tooling = typeof o.tooling === 'number' ? o.tooling : 0;
    return {
        offer: o.name, ...(o.sku ? { sku: o.sku } : {}), ...(o.supplier ? { supplierRef: o.supplier } : {}), kind: o.kind ?? 'stock',
        ...(o.alternate ? { alternate: o.alternate } : {}), qty: Math.min(ordered * packOf(o), alloc), ordered, ...(o.pack !== undefined ? { pack: o.pack } : {}),
        currency: o.currency ?? null, unitPrice: b ? b.unitPrice : null,
        extended: b ? ordered * b.unitPrice + tooling : null, extendedHigh: b ? ordered * (b.unitPriceHigh ?? b.unitPrice) + tooling : null,
        leadTimeDays: offerLeadDays(o), ...(o.tooling !== undefined ? { tooling: o.tooling } : {}), ...(o.service ? { service: o.service } : {}),
        ...(o.via ? { via: o.via } : {}), ...(o.pool ? { pool: o.pool } : {}),
    };
}
/**
 * What a use buys, beside what it uses, where they differ: whole packs of a measure (59 spools for 58.3 kg), or of a
 * pack an offer sells. Nothing for a count bought as it is used, so the textbook line gains no field.
 */
const buyOf = (u, line) => (u.ordered !== undefined && (u.pack !== undefined || measured(line.qty ?? 1, line.unit)) ? { ordered: u.ordered, ...(u.pack !== undefined ? { pack: u.pack } : {}) } : {});
const sameOffer = (o, spec) => (o.name === spec.offer || (o.sku !== undefined && o.sku === spec.offer)) && (spec.mpn ? o.alternate === spec.mpn : !o.alternate);

/**
 * WHICH OFFERS FILL A LINE OF `need` UNITS, AND HOW (docs/formats.md § logistics, sourcing) → { need, covered, short,
 * uses, next, problems }. `offers` are `lineOffers`. With no `uses` (a design's own roll-up, and a plan that states
 * nothing of the line) the line fills from its own firm offers, cheapest per unit first, each up to its stock: one
 * offer is the textbook single source, and a second takes what the first's stock leaves. A plan's `<source>` names
 * the offers and the strategy:
 *   single   one offer fills the line
 *   fill     the named offers in order, each up to its stock (a second source when the first runs out)
 *   split    each offer its `qty`; one offer with no `qty` takes the rest
 *   dual     each offer its `share` of the line, on purpose (the shares sum to 1)
 * An indication (a listing, an unconfirmed broker lot) never fills a line and an alternate that is not approved never
 * does: a plan that names one is told so in `problems`. `next`, when the line is short, lists the offers not used
 * that could fill the rest, in order (own firm offers in another currency, own indications, then the alternates'), each
 * with what it would fill.
 *
 * Offers that name one `pool` draw on one stock (JLCPCB's parts library and LCSC sell from one warehouse): the line
 * fills from a pool at most the largest stock any of its offers states, never their sum. `on` is the day each offer's
 * order is placed (a function of the offer, or one day): an `incoming` lot due by then counts as stock. With no day
 * (a design's own roll-up) nothing incoming counts.
 */
export function sourceLine(offers, need, { strategy = 'fill', uses = null, on = null } = {}) {
    const problems = [], chosen = [];
    const dayOf = typeof on === 'function' ? on : () => on;
    const pools = poolsOf(offers, dayOf);
    const drawn = new Map();
    /** What an offer can fill now: its own cap, and what its pool has left. */
    const capNow = (o, from = drawn) => {
        const k = poolKey(o);
        return Math.min(capOf(o, dayOf(o)), k ? pools.get(k) - (from.get(k) ?? 0) : Infinity);
    };
    let plan;
    if (!uses) {
        const firm = offers.filter(o => !o.alternate && confidenceOf(o) === 'firm');
        const trial = firm.map(o => ({ o, u: useOf(o, need, capNow(o)) })).filter(x => x.u);
        const cur = trial.find(x => x.u.extended !== null)?.u.currency ?? null;
        const priced = trial.filter(x => x.u.extended !== null && x.u.currency === cur).sort((a, b) => a.u.extended / a.u.qty - b.u.extended / b.u.qty);
        const rest = trial.filter(x => x.u.extended === null);
        plan = [...priced, ...rest].map(x => ({ o: x.o, alloc: null }));
    }
    else {
        if (!SOURCING_STRATEGIES.includes(strategy))
            problems.push({ rule: 'unknown-strategy', message: `${strategy} is no sourcing strategy (${SOURCING_STRATEGIES.join(', ')})` });
        if (strategy === 'single' && uses.length !== 1)
            problems.push({ rule: 'single-names-one', message: `a single source names one offer, not ${uses.length}` });
        if (strategy === 'dual' && Math.abs(uses.reduce((a, u) => a + (u.share ?? 0), 0) - 1) > 1e-6)
            problems.push({ rule: 'shares', message: 'the shares of a dual source sum to 1' });
        if (strategy === 'split' && uses.filter(u => u.qty === undefined).length > 1)
            problems.push({ rule: 'split-rest', message: 'one offer of a split takes the rest (no qty); the others state theirs' });
        plan = [];
        for (const spec of uses) {
            const o = offers.find(x => sameOffer(x, spec));
            const what = spec.mpn ? `${spec.offer} (${spec.mpn})` : spec.offer;
            if (!o)
                problems.push({ rule: 'no-such-offer', message: `the line has no offer ${what}` });
            else if (confidenceOf(o) !== 'firm')
                problems.push({ rule: 'indication', message: `${what} is ${o.kind === 'broker' ? 'a broker lot' : 'a listing'}, an indication: nobody can buy at it until it is confirmed (confidence: "firm")` });
            else if (o.approved === false)
                problems.push({ rule: 'not-approved', message: `${spec.mpn} is an alternate not approved yet` });
            else
                plan.push({ o, spec });
        }
        let given = 0;
        plan = plan.map((x, i) => {
            const alloc = strategy === 'split' ? x.spec.qty ?? null : strategy === 'dual' ? (i === plan.length - 1 ? need - given : Math.round((x.spec.share ?? 0) * need)) : strategy === 'single' ? need : null;
            if (typeof alloc === 'number')
                given += alloc;
            return { o: x.o, alloc };
        });
        if (strategy === 'split') {
            const rest = Math.max(0, need - plan.reduce((a, x) => a + (x.alloc ?? 0), 0));
            plan = plan.map(x => ({ ...x, alloc: x.alloc ?? rest }));
        }
    }
    let gap = need;
    for (const { o, alloc } of plan) {
        if (gap <= 0)
            break;
        const u = useOf(o, Math.min(alloc ?? gap, gap), capNow(o));
        if (u && u.qty > 0) {
            chosen.push(u);
            gap -= u.qty;
            const k = poolKey(o);
            if (k)
                drawn.set(k, (drawn.get(k) ?? 0) + u.ordered * packOf(o));
        }
    }
    const covered = need - Math.max(0, gap);
    const next = [];
    if (gap > 0) {
        const used = new Set(chosen.map(u => `${u.offer}\u0000${u.alternate ?? ''}`));
        const order = o => (o.alternate ? (o.approved === false ? 4 : 2) : 0) + (confidenceOf(o) === 'firm' ? 0 : 1);
        let left = gap;
        const listed = new Map(drawn);
        for (const o of offers.filter(x => !used.has(`${x.name}\u0000${x.alternate ?? ''}`)).sort((a, b) => order(a) - order(b))) {
            if (left <= 0)
                break;
            const fills = Math.min(left, capNow(o, listed));
            if (fills <= 0)
                continue;
            if (poolKey(o))
                listed.set(poolKey(o), (listed.get(poolKey(o)) ?? 0) + fills);
            const b = o.currency ? breakAt(o, orderedQuantity(o, inPacks(o, fills))) : null;
            next.push({ offer: o.name, ...(o.sku ? { sku: o.sku } : {}), kind: o.kind ?? 'stock', confidence: confidenceOf(o), fills, ...(o.currency ? { currency: o.currency } : {}), unitPrice: b?.unitPrice ?? null, ...(b?.unitPriceHigh !== undefined ? { unitPriceHigh: b.unitPriceHigh } : {}), leadTimeDays: offerLeadDays(o), ...(o.alternate ? { alternate: o.alternate } : {}), ...(o.approved === false ? { approved: false } : {}), ...(o.supplier ? { supplierRef: o.supplier } : {}), ...(o.via ? { via: o.via } : {}) });
            left -= fills;
        }
    }
    return { need, covered, short: Math.max(0, gap), uses: chosen, next, problems };
}

/**
 * The lines with the stock each made part uses (`make.stock`) as a bought line of its own: `<id>/stock`, its quantity
 * the part's times `perPart` (in the stock's `unit`: 88 g; with none, a share of one unit as sold), priced by the
 * stock's offers. The part's need holds for its stock, in the stock's unit: a print that fails takes its material
 * with it. Lines of one stock part number merge as any part's do; an offer rounds the order up to whole packs.
 */
export function stockLines(lines) {
    const out = [...lines];
    for (const l of lines) {
        const st = l.made === true && !l.sub ? l.data?.make?.stock : undefined;
        if (st && st.perPart > 0) {
            const need = scaledNeed(l.data.need, st.perPart);
            out.push({ id: `${l.id}/stock`, name: st.name, ...(st.partNumber ? { partNumber: st.partNumber } : {}), qty: (l.qty ?? 1) * st.perPart, ...(st.unit ? { unit: st.unit } : {}), kind: 'stock', made: false, data: { ...(st.suppliers ? { suppliers: st.suppliers } : {}), ...(need ? { need } : {}) } });
        }
    }
    return out;
}
/** A part's need rule as its stock's: each count it states, times what one part uses; the rate as it is. */
function scaledNeed(rule, per) {
    if (!rule)
        return undefined;
    const out = {};
    for (const k of ['spares', 'attrition', 'attritionMin', 'multiple'])
        if (rule[k] !== undefined)
            out[k] = k === 'attrition' ? rule[k] : rule[k] * per;
    return out;
}

/** A gas that needs a detector to close its cylinder: a toxic gas (class 2.3) or a pyrophoric one. */
const SHUTOFF_GAS = c => /\b(?:class\s*)?2\.3\b/i.test(c.hazard ?? '') || /pyrophoric/i.test(`${c.hazard ?? ''} ${c.exhaust ?? ''}`);

// ── the checks ───────────────────────────────────────────────────────────────────────────────────────────────────

const text = v => typeof v === 'string' && v.trim().length > 0;
const finding = (line, rule, message, severity = 'error', data = {}) => ({ line: line?.id ?? null, rule, severity, message, data });
/** What a field stated as "unknown" is called in a finding. */
const UNKNOWN_FIELD = { rohs: 'RoHS status', reach: 'REACH status', eccn: 'export classification (ECCN)', datasheet: 'datasheet', hsCode: 'HS code', origin: 'country of origin', hazmat: 'dangerous goods status (hazmat)' };
/** Fields stated as "unknown": one warning per part naming each, never a pass (a warning, where leaving one out is an error). */
const unknown = (l, nm, fields) => {
    const names = fields.map(k => UNKNOWN_FIELD[k]);
    const said = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return finding(l, 'unknown-status', `${nm}: its ${said} ${names.length > 1 ? 'are' : 'is'} not known yet`, 'warning', { fields });
};
const named = line => (line.partNumber && line.partNumber !== line.name ? `${line.name} (${line.partNumber})` : line.name);
const priced = s => !!(s.priceBreaks?.length || s.stock !== undefined);
/** The statements a part makes once for all its instances: what one instance states of each holds for the others. */
const STATED_ONCE = ['compliance', 'shipping', 'lifecycle', 'chemical', 'datasheet', 'mpn', 'suppliers', 'alternates', 'inspection', 'need'];

/**
 * Lines as parts: the instances of one part number are one part (a line with none is its own), stated once. → [{ line,
 * named, count }]: `line` is the first instance with each facet of {@link STATED_ONCE} taken from the first instance
 * that states it, so a statement is written once per part number, never per instance (and a finding is one per part).
 */
function perPart(lines) {
    const groups = new Map();
    for (const l of lines) {
        const key = l.partNumber ? `pn:${l.partNumber}` : `id:${l.id}`;
        groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    return [...groups.values()].map(g => {
        const data = { ...g[0].data };
        for (const k of STATED_ONCE)
            data[k] ??= g.find(x => x.data?.[k] !== undefined)?.data[k];
        const count = g.reduce((n, x) => n + (x.qty ?? 1), 0);
        return { line: { ...g[0], data }, named: `${named(g[0])}${g.length > 1 ? ` (${count} in all)` : ''}`, count };
    });
}

/**
 * Each line with its part number's statements: what one instance states of {@link STATED_ONCE} holds for every
 * instance (an offer written on R1 prices R2 of the same part number). A line keeps its own id, so findings are still
 * counted per instance and grouped per part number.
 */
function statedOnce(lines) {
    const data = new Map(perPart(lines).filter(p => p.line.partNumber).map(p => [p.line.partNumber, p.line.data]));
    return lines.map(l => {
        const d = l.partNumber && data.get(l.partNumber);
        if (!d)
            return l;
        const merged = { ...l.data };
        for (const k of STATED_ONCE)
            merged[k] ??= d[k];
        return { ...l, data: merged };
    });
}

/**
 * The findings of one logistics check. `kind` is one of LOGISTICS_KINDS; `options` the check's own fields.
 *   lines       the design's parts (above)
 *   steps       the 3D assembly steps (`<assemble>`), each { id, parts, fasteners, by, minutes }
 *   stacks      the fastener stacks, each { id, torque? }
 *   selects     (selector, line) → whether a step's selector names the line (the design's own rule: id, name, part number)
 *   devices     ref → a device definition as the caller read it (null: could not be read)
 *   dfm         (line, deviceProcess) → whether a declared DFM check covers the line
 *   fab         a board's `<fab>`, with `design`: { layers, thickness, widths, spaces, drills, rings: [{ what, mm }] }
 *               and `hasParts`; absent on a 3D document and a schematic
 *   products    the product as sold (`<product>`: { id, name, partNumber?, compliance?, shipping? }); with
 *               `options.product`, a compliance or shipping check requires one
 *   rollup      the roll-up (`rollUp`), for the cost kind
 *   today       YYYY-MM-DD, for a last-time-buy
 * Each finding: { line (its id, null for the design), rule, severity, message, data }.
 */
export function logisticsFindings(kind, { options = {}, lines = [], steps = [], stacks = [], selects = (s, l) => s === l.id, devices = {}, dfm = () => false, fab = null, products = [], rollup = null, today = new Date().toISOString().slice(0, 10) } = {}) {
    const out = [];
    const own = statedOnce(stockLines(lines.filter(l => !l.sub)));
    // A stock is consumed in the part made of it: its sourcing and its price are read, not its own clearance.
    const bought = own.filter(l => l.made === false && l.kind !== 'stock');
    // The product as sold (`<product>`): read by the compliance and shipping checks as a bought part is, and more.
    const sold = products.map(p => ({ line: { id: p.id, name: p.name, ...(p.partNumber ? { partNumber: p.partNumber } : {}), qty: 1, kind: 'product', made: false, data: { compliance: p.compliance, shipping: p.shipping } }, named: `the product ${p.name}` }));
    const noProduct = () => {
        if (options.product && !products.length)
            push(finding(null, 'no-product', `the design declares a ${kind} check of the product and states no <product>: its certifications, tariff heading and package`));
    };
    const made = own.filter(l => l.made === true && l.kind !== 'board');
    const board = own.find(l => l.kind === 'board');
    const facet = (f, extra) => ({ ...f, data: { facet: kind, ...f.data, ...extra } });
    const push = (...f) => out.push(...f.map(x => facet(x)));
    const noProcess = l => push(finding(l, 'no-process', `${named(l)} says neither how it is made nor that it is bought: give its engineering a process ("purchased" when it is bought)`));
    switch (kind) {
        case 'sourcing':
            for (const l of own) {
                if (l.made === null) {
                    noProcess(l);
                    continue;
                }
                if (l.made && l.kind === 'board') {
                    if (!fab?.suppliers?.length)
                        push(finding(l, 'no-maker', 'the board names no fab house: give it <fab suppliers={[{ name: … }]}>'));
                }
                else if (l.made && !text(l.data.make?.device) && !text(l.data.make?.shop) && !text(l.data.make?.flow))
                    push(finding(l, 'no-maker', `${named(l)} is made (${l.data.process}) and names neither the device nor the shop that makes it, nor its process flow (make.device, make.shop, make.flow)`));
                const offers = l.kind === 'board' ? fab?.suppliers ?? [] : l.data.suppliers ?? [];
                if (!l.made && !offers.length)
                    push(finding(l, 'no-supplier', `${named(l)} is bought and names no supplier`));
                for (const s of l.kind === 'board' ? offers : lineOffers(l.data)) {
                    // A price needs its currency; a price or a stock needs where and when it was read.
                    const missing = priced(s) ? ['currency', 'source', 'date'].filter(k => !text(s[k]) && (k !== 'currency' || s.priceBreaks?.length)) : [];
                    if (missing.length)
                        push(finding(l, 'unsourced-price', `${named(l)}: the offer of ${s.name}${s.alternate ? ` for its alternate ${s.alternate}` : ''} states a price or stock without ${missing.join(', ')}`, 'error', { supplier: s.name }));
                }
                // A second source is a second firm offer or an approved alternate: an indication is not one.
                if (options.secondSource && !l.made && offers.filter(o => confidenceOf(o) === 'firm').length < 2 && !(l.data.alternates ?? []).some(a => a.approved !== false))
                    push(finding(l, 'single-source', `${named(l)} has one source: name a second supplier or an approved alternate`));
            }
            // One part number is one part: the roll-up merges lines by part number, so two different parts under one
            // number would be ordered and priced as the first.
            for (const [pn, first, l, fields] of partNumberCollisions(own))
                push(finding(l, 'part-number-collision', `${l.name} and ${first.name} share the part number ${pn} but differ in ${fields.join(', ')}: one part number is one part`, 'error', { partNumber: pn, with: first.id, fields }));
            break;
        case 'process':
            for (const l of own) {
                if (l.made === null) {
                    noProcess(l);
                    continue;
                }
                if (!l.made || l.kind === 'board')
                    continue;
                if (l.data.process === 'other' && !text(l.data.processName))
                    push(finding(l, 'unnamed-process', `${named(l)} is made by an "other" process and does not say which (processName: "diamond-wire cutting")`));
                const make = l.data.make ?? {};
                // A part a process flow makes: the flow names its tools, steps and minutes, once (no labour twice).
                if (text(make.flow))
                    continue;
                if (!text(make.device) && !text(make.shop))
                    push(finding(l, 'no-maker', `${named(l)} is made (${l.data.process}) and names neither the device nor the shop that makes it, nor its process flow (make.device, make.shop, make.flow)`));
                if (!(make.cycleMinutes > 0))
                    push(finding(l, 'no-cycle-time', `${named(l)} states no cycle time (make.cycleMinutes)`));
                if (make.ratePerHourHigh !== undefined && !(make.ratePerHourHigh >= (make.ratePerHour ?? Infinity)))
                    push(finding(l, 'rate-range', `${named(l)}: make.ratePerHourHigh ${make.ratePerHourHigh} is the high end of an estimate and needs a make.ratePerHour not over it`));
                if (text(make.device)) {
                    const def = devices[make.device];
                    const proc = DEVICE_PROCESS[l.data.process];
                    if (!def)
                        push(finding(l, 'unknown-device', `${named(l)}: the device ${make.device} could not be read`));
                    else if (proc && def.process?.[proc] && DFM_KIND[proc] && !dfm(l, proc))
                        push(finding(l, 'no-dfm-check', `${named(l)} is made on ${make.device}, which declares ${proc} limits, and no ${DFM_KIND[proc]} check covers it`, 'warning'));
                }
            }
            if (board) {
                if (!fab)
                    push(finding(board, 'no-maker', 'the board has no <fab>: the house that makes it and what it can make'));
                else
                    push(...fabFindings(fab, board));
            }
            break;
        case 'assembly': {
            const assembled = own.filter(l => l.kind === 'body' || l.kind === 'item').concat(lines.filter(l => l.sub));
            if (assembled.length || stacks.length) {
                if (!steps.length)
                    push(finding(null, 'no-steps', 'the design declares an assembly check and no <assemble> step'));
                else {
                    for (const l of assembled)
                        if (!steps.some(s => (s.parts ?? []).some(sel => selects(sel, l))))
                            push(finding(l, 'not-assembled', `${named(l)} is in no assembly step`));
                    for (const st of stacks) {
                        if (!steps.some(s => (s.fasteners ?? []).includes(st.id)))
                            push(finding({ id: st.id }, 'fastener-not-assembled', `the fastener ${st.id} is driven in no assembly step`));
                        if (!(st.torque > 0))
                            push(finding({ id: st.id }, 'no-torque', `the fastener ${st.id} states no torque (N·m)`));
                    }
                    for (const s of steps) {
                        // A step of 0 minutes takes no time (a note, a context step): nobody does it.
                        if (!text(s.by) && s.minutes !== 0)
                            push(finding(null, 'step-no-assembler', `the step ${s.id} says not who does it (by)`, 'error', { step: s.id }));
                        if (!(s.minutes >= 0))
                            push(finding(null, 'step-no-time', `the step ${s.id} says not how long it takes (minutes; 0 for a step that takes no time)`, 'error', { step: s.id }));
                        for (const sel of s.parts ?? [])
                            if (!lines.some(l => selects(sel, l)))
                                push(finding(null, 'unknown-part', `the step ${s.id} names ${sel}, which is no part of the design`, 'error', { step: s.id }));
                        for (const f of s.fasteners ?? [])
                            if (!stacks.some(st => st.id === f))
                                push(finding(null, 'unknown-part', `the step ${s.id} names the fastener ${f}, which the design does not place`, 'error', { step: s.id }));
                    }
                }
            }
            if (board && fab?.hasParts && !(text(fab.assembly?.house) && fab.assembly?.sides?.length))
                push(finding(board, 'no-assembly-house', 'the board has parts and its <fab assembly> names no house and sides'));
            break;
        }
        case 'inspection':
            for (const l of made) {
                const i = l.data.inspection ?? {};
                if (!i.dimensions?.length && !text(i.procedure))
                    push(finding(l, 'no-inspection', `${named(l)} is made and states no critical dimension and no procedure to inspect it`));
                if (!text(i.acceptance))
                    push(finding(l, 'no-acceptance', `${named(l)} states no acceptance criteria (inspection.acceptance)`));
            }
            if (board) {
                const i = fab?.inspection ?? {};
                if (!i.electrical)
                    push(finding(board, 'no-electrical-test', 'the board states no electrical test (<fab inspection={{ electrical }}>)'));
                if (!text(i.acceptance))
                    push(finding(board, 'no-acceptance', 'the board states no acceptance criteria (<fab inspection={{ acceptance }}>)'));
            }
            break;
        case 'compliance':
            noProduct();
            for (const { line: l, named: nm } of [...perPart(bought), ...(board ? [{ line: board, named: named(board) }] : []), ...sold]) {
                const c = (l.kind === 'board' ? fab?.compliance : l.data.compliance) ?? {};
                for (const [k, rule] of [['rohs', 'no-rohs'], ['reach', 'no-reach'], ['eccn', 'no-eccn']])
                    if (!text(c[k]))
                        push(finding(l, rule, `${nm} states no ${k === 'rohs' ? 'RoHS status' : k === 'reach' ? 'REACH status' : 'export classification (ECCN; EAR99 when none)'}`));
                const vague = ['rohs', 'reach', 'eccn'].filter(k => c[k] === 'unknown');
                if (l.kind !== 'board' && l.kind !== 'product' && l.data.datasheet === 'unknown')
                    vague.push('datasheet');
                if (vague.length)
                    push(unknown(l, nm, vague));
                if (c.rohs === 'non-compliant' || c.reach === 'non-compliant')
                    push(finding(l, 'non-compliant', `${nm} is not ${c.rohs === 'non-compliant' ? 'RoHS' : 'REACH'} compliant`));
                if (l.kind === 'product' && !Array.isArray(c.certifications))
                    push(finding(l, 'no-certifications', `${nm} states not the certifications it holds (compliance.certifications: ["FCC ID …", "CE"]; [] for none yet)`));
                if (l.kind !== 'board' && text(l.data.mpn) && !text(l.data.datasheet))
                    push(finding(l, 'no-datasheet', `${nm} names its MPN ${l.data.mpn} and no datasheet`));
            }
            break;
        case 'shipping':
            noProduct();
            for (const { line: l, named: nm } of [...perPart(bought), ...(board ? [{ line: board, named: named(board) }] : []), ...sold]) {
                const s = (l.kind === 'board' ? fab?.shipping : l.data.shipping) ?? {};
                const vague = ['hsCode', 'origin', 'hazmat'].filter(k => s[k] === 'unknown');
                if (vague.length)
                    push(unknown(l, nm, vague));
                if (!text(s.hsCode))
                    push(finding(l, 'no-hs-code', `${nm} states no HS code`));
                if (!text(s.origin))
                    push(finding(l, 'no-origin', `${nm} states no country of origin`));
                if (!text(s.hazmat))
                    push(finding(l, 'no-hazmat', `${nm} says not whether it is dangerous goods (hazmat: "none" or its UN number and class)`));
                if (l.kind === 'product' && !(s.packaged && text(s.packaging)))
                    push(finding(l, 'no-package', `${nm} states not ${s.packaged ? 'how it is packed (shipping.packaging)' : text(s.packaging) ? 'its packed size and mass (shipping.packaged)' : 'its packed size and mass and how it is packed (shipping.packaged, shipping.packaging)'}`));
            }
            break;
        case 'chemicals':
            for (const { line: l, named: nm } of perPart(own.filter(x => x.data?.chemical))) {
                const c = l.data.chemical;
                const what = `${nm} (${c.substance})`;
                if (!text(c.hazard))
                    push(finding(l, 'no-hazard', `${what} states not its hazard (hazard: "none", or its UN number and class)`));
                if (!(c.litres > 0) && !(c.kilograms > 0))
                    push(finding(l, 'no-quantity', `${what} states not how much is on hand (litres or kilograms)`));
                if (c.litres > 0 && typeof c.containmentLitres !== 'number')
                    push(finding(l, 'no-containment', `${what}: ${c.litres} L of liquid and no secondary containment stated (containmentLitres)`));
                else if (c.litres > 0 && c.containmentLitres < c.litres)
                    push(finding(l, 'containment-too-small', `${what}: its containment holds ${c.containmentLitres} L, less than the ${c.litres} L on hand`, 'error', { litres: c.litres, containmentLitres: c.containmentLitres }));
                if (!text(c.exhaust))
                    push(finding(l, 'no-exhaust', `${what} states not the exhaust it needs (exhaust: "acid", "solvent", "toxic gas" …)`));
                if (text(c.exhaust) && !(c.exhaustFlow > 0))
                    push(finding(l, 'no-exhaust-flow', `${what} needs ${c.exhaust.trim()} exhaust and states not its flow (exhaustFlow, m3/h): a class gives no flow by itself`));
                if (text(c.hazard) && c.hazard.trim().toLowerCase() !== 'none' && !c.interlocks?.length)
                    push(finding(l, 'no-interlock', `${what} is a hazard (${c.hazard}) and names no interlock that guards it`, 'warning'));
                if (SHUTOFF_GAS(c) && !text(c.shutoff))
                    push(finding(l, 'no-gas-shutoff', `${what} is a toxic or pyrophoric gas (${c.hazard ?? c.exhaust}) and states no detector that closes its cylinder (shutoff)`));
            }
            break;
        case 'lifecycle':
            for (const { line: l, named: nm } of perPart(bought)) {
                const c = l.data.lifecycle;
                if (!c?.status) {
                    push(finding(l, 'no-lifecycle', `${nm} states no lifecycle status`));
                    continue;
                }
                if (c.status === 'eol' || c.status === 'obsolete')
                    push(finding(l, 'end-of-life', `${nm} is ${c.status === 'eol' ? 'at end of life' : 'obsolete'}`));
                if (c.status === 'nrnd')
                    push(finding(l, 'not-recommended', `${nm} is not recommended for new designs`, 'warning'));
                if (text(c.lastTimeBuy) && c.lastTimeBuy < today)
                    push(finding(l, 'last-time-buy-passed', `${nm}: its last-time-buy date ${c.lastTimeBuy} has passed`));
                if (typeof c.onHand === 'number' && typeof c.reorderPoint === 'number' && c.onHand < c.reorderPoint)
                    push(finding(l, 'reorder', `${nm}: ${c.onHand} on hand, under its reorder point ${c.reorderPoint}`, 'warning'));
            }
            break;
        case 'cost':
            if (rollup)
                push(...costFindings(rollup, options));
            break;
        default:
            throw Error(`no logistics check of the kind ${kind} (the kinds: ${LOGISTICS_KINDS.join(', ')})`);
    }
    // Each placed part needs its own assembly step; any other finding is about the part, said once.
    return kind === 'assembly' ? out : onePerPartNumber(out, stockLines(lines));
}

/**
 * The findings of one rule about lines of one part number, as one finding: the first line's, with the count and the
 * ids of all (`data.count`, `data.lines`). A part placed 40 times that names no supplier is one finding, not 40.
 */
function onePerPartNumber(found, lines) {
    const byId = new Map(lines.map(l => [l.id, l]));
    const groups = new Map(), out = [];
    for (const f of found) {
        const pn = f.line ? byId.get(f.line)?.partNumber : undefined;
        if (!pn || f.rule === 'part-number-collision') {
            out.push(f);
            continue;
        }
        const key = JSON.stringify([f.rule, f.severity, pn, f.data?.supplier ?? null, f.data?.quantity ?? null]);
        const have = groups.get(key);
        if (have)
            have.ids.push(f.line);
        else {
            const g = { f, ids: [f.line] };
            groups.set(key, g);
            out.push(g);
        }
    }
    return out.map(x => {
        if (!x.ids)
            return x;
        if (x.ids.length === 1)
            return x.f;
        // Each part by its name, or by its id where names repeat (four screws are all "ISO 4762 M4×12").
        const names = x.ids.map(id => byId.get(id)?.name ?? id);
        const shown = (new Set(names).size === names.length ? names : x.ids).slice(0, 5).join(', ');
        const pn = byId.get(x.f.line).partNumber;
        return { ...x.f, message: `${x.f.message} (${x.ids.length} parts of the part number ${pn}: ${shown}${x.ids.length > 5 ? ', …' : ''})`, data: { ...x.f.data, count: x.ids.length, lines: x.ids } };
    });
}

/**
 * The cost check's findings, a function of the roll-up alone, so a caller that completes a roll-up with its
 * sub-designs (`completeRollUp`) judges it again. A line still pending (a sub-design nobody priced) has no price.
 */
export function costFindings(rollup, options = {}) {
    const out = [];
    const byId = new Map(rollup.lines.map(l => [l.id, l]));
    const line = id => byId.get(id) ?? { id, name: id };
    // A design an item names is priced by its own roll-up, which only a caller that reads files adds (`commandagi check`).
    for (const p of rollup.pending ?? [])
        out.push(finding(p, 'no-price', p.flow ? `${p.name} is made by the process flow ${p.ref}: its price is the flow's roll-up, which a check that reads files adds` : `${p.name} is the design ${p.ref}: its price is its own roll-up, which a check that reads files adds`, 'warning'));
    for (const q of rollup.quantities) {
        // A design is not wrong when today's stock is low: a short line is a warning here, and an error only in a
        // logistics plan, which has a quantity and a build date (owner's delegate, 2026-11-03).
        for (const id of q.short ?? []) {
            const l = line(id), at = l.sourcing?.[q.quantity];
            out.push(finding(l, 'short', at ? shortWords(l, at, q.quantity) : `${named(l)} is short at ${q.quantity} product${q.quantity === 1 ? '' : 's'}: its design's roll-up says by how much`, 'warning', { quantity: q.quantity, ...(at ? { need: at.need, covered: at.covered, short: at.short } : {}) }));
        }
        // A rod (a cable, a head of hair) is listed with its holds whether or not anyone priced it; it stays unpriced,
        // never zero, and is a warning: its price is stated on it (`<body id engineering>`) or elsewhere.
        for (const id of q.unpriced)
            out.push(finding(line(id), 'no-price', `${named(line(id))} has no price at ${q.quantity} product${q.quantity === 1 ? '' : 's'}`, line(id).rod ? 'warning' : 'error', { quantity: q.quantity }));
        if (q.byCurrency)
            out.push(finding(null, 'mixed-currency', `the cost at ${q.quantity} is in ${Object.keys(q.byCurrency).join(' and ')}: nothing converts them`, 'warning', { quantity: q.quantity }));
        // A target is judged on the high end of the estimate ranges: a range that may cross it is over it.
        const t = options.target, judged = q.totalHigh ?? q.total;
        if (t && t.quantity === q.quantity && q.currency === t.currency && judged > t.unitPrice)
            out.push(finding(null, 'over-target', `the unit cost at ${q.quantity} is ${q.totalHigh !== undefined ? `${round(q.total)} to ${round(q.totalHigh)}` : round(q.total)} ${q.currency}, over the target ${t.unitPrice}`, 'error', { quantity: q.quantity, total: round(q.total), ...(q.totalHigh !== undefined ? { totalHigh: round(q.totalHigh) } : {}), target: t.unitPrice }));
    }
    for (const l of rollup.lines)
        if (Object.values(l.sourcing ?? {}).some(at => at.uses.some(u => u.tooling === 'unknown')))
            out.push(finding(l, 'unknown-tooling', `${named(l)}: the tooling of ${[...new Set(Object.values(l.sourcing).flatMap(at => at.uses.filter(u => u.tooling === 'unknown').map(u => u.offer)))].join(', ')} is not quoted yet, so the price leaves it out`, 'warning'));
    const max = options.maxLeadTimeDays;
    if (typeof max === 'number') {
        const cp = rollup.criticalPath;
        if (cp.leadTimeDays !== null && cp.leadTimeDays > max)
            out.push(finding(line(cp.line), 'over-lead-time', `the longest lead time is ${cp.leadTimeDays} days (${line(cp.line).name}), over ${max}`, 'error', { leadTimeDays: cp.leadTimeDays }));
        for (const id of cp.unknown)
            out.push(finding(line(id), 'no-lead-time', `${named(line(id))} states no lead time, so the lead time cannot be held to ${max} days`));
    }
    return out.map(f => ({ ...f, data: { facet: 'cost', ...f.data } }));
}

/** A finding's words are English, so its counts are grouped the English way (14,620). */
const count = n => new Intl.NumberFormat('en-US').format(n);
/** A short line in words: what its offers cover, by whom, what is short, and what the next offers would fill. */
export function shortWords(l, at, quantity) {
    const by = at.uses.map(u => `${u.offer}${u.alternate ? ` (${u.alternate})` : ''} ${count(u.qty)}`).join(', ');
    const nx = (at.next ?? []).map(n => `${n.offer}${n.alternate ? ` (${n.alternate}${n.approved === false ? ', not approved' : ''})` : ''} ${count(n.fills)}${n.confidence === 'indication' ? ` (${n.kind === 'broker' ? 'a broker lot' : 'a listing'}, an indication)` : ''}`).join(', ');
    return `${named(l)} at ${quantity}: ${count(at.covered)} of ${count(at.need)} covered${by ? ` (${by})` : ''}, ${count(at.short)} short${nx ? `; next: ${nx}` : '; no other offer fills it'}`;
}

/**
 * A board held to its fab house's capabilities: each design rule and copper item finer than the house makes, a layer
 * count over its most, a thickness it does not offer. A fab that states no capability is a warning: nothing was compared.
 */
export function fabFindings(fab, board) {
    const out = [];
    const d = fab.design ?? {};
    const stated = ['minTrack', 'minSpace', 'minDrill', 'minAnnularRing', 'maxLayers', 'thicknesses'].filter(k => fab[k] !== undefined);
    if (!stated.length)
        return [finding(board, 'no-capabilities', 'the board\'s <fab> states no capability (minTrack, minSpace, minDrill, minAnnularRing, maxLayers, thicknesses): nothing is compared', 'warning')];
    const finer = (cap, items, word) => {
        if (fab[cap] === undefined)
            return;
        for (const it of items ?? [])
            if (it.mm < fab[cap] - 1e-9)
                out.push(finding(board, 'finer-than-fab', `${it.what}: ${word} ${round(it.mm)} mm is finer than the fab's ${cap} ${fab[cap]} mm`, 'error', { what: it.what, mm: round(it.mm), limit: fab[cap] }));
    };
    finer('minTrack', d.widths, 'width');
    finer('minSpace', d.spaces, 'clearance');
    finer('minDrill', d.drills, 'drill');
    finer('minAnnularRing', d.rings, 'annular ring');
    if (fab.maxLayers !== undefined && d.layers > fab.maxLayers)
        out.push(finding(board, 'too-many-layers', `the board has ${d.layers} copper layers; the fab makes at most ${fab.maxLayers}`));
    if (fab.thicknesses?.length && typeof d.thickness === 'number' && !fab.thicknesses.some(t => Math.abs(t - d.thickness) < 1e-6))
        out.push(finding(board, 'thickness-not-offered', `the board is ${d.thickness} mm thick; the fab offers ${fab.thicknesses.join(', ')} mm`));
    return out;
}

// ── the roll-up ──────────────────────────────────────────────────────────────────────────────────────────────────

const round = x => Math.round(x * 10000) / 10000;
const hours = (minutes, rate) => (minutes > 0 && rate >= 0 ? (minutes / 60) * rate : null);
const BUCKETS = ['parts', 'process', 'assembly', 'inspection'];

/**
 * One quantity's row from its amounts by bucket and currency: one currency gives numbers, more give `byCurrency`.
 * `spread` is what the estimate ranges add at their high ends, by currency: a row with one currency and a spread has
 * `totalHigh`, the total with every range at its top; a row in more currencies has `byCurrencyHigh` beside `byCurrency`.
 */
function rowOf(quantity, amounts, unpriced, spread = {}, short = []) {
    const shortOf = short.length ? { short } : {};
    const currencies = [...new Set(BUCKETS.flatMap(b => Object.keys(amounts[b])))];
    if (currencies.length > 1) {
        const byCurrency = Object.fromEntries(currencies.map(c => [c, round(BUCKETS.reduce((a, b) => a + (amounts[b][c] ?? 0), 0))]));
        // The high ends by currency, beside the low ends, when any range spreads: each currency's total at its top.
        const high = currencies.some(c => spread[c] > 0) ? { byCurrencyHigh: Object.fromEntries(currencies.map(c => [c, round(byCurrency[c] + (spread[c] ?? 0))])) } : {};
        return { quantity, currency: null, parts: null, process: null, assembly: null, inspection: null, total: null, byCurrency, ...high, unpriced, ...shortOf };
    }
    const c = currencies[0] ?? null;
    const sum = b => round(c ? amounts[b][c] ?? 0 : 0);
    const total = round(BUCKETS.reduce((a, b) => a + sum(b), 0));
    return { quantity, currency: c, parts: sum('parts'), process: sum('process'), assembly: sum('assembly'), inspection: sum('inspection'), total, ...(c && spread[c] > 0 ? { totalHigh: round(total + spread[c]) } : {}), unpriced, ...shortOf };
}
/** A row's amounts by bucket and currency, back from the row. */
function amountsOf(row) {
    const out = Object.fromEntries(BUCKETS.map(b => [b, {}]));
    if (row.byCurrency)
        for (const [c, v] of Object.entries(row.byCurrency))
            out.parts[c] = v;
    else if (row.currency)
        for (const b of BUCKETS)
            out[b][row.currency] = row[b];
    return out;
}

/**
 * Cost at each product quantity and the critical path (docs/formats.md § logistics, the roll-up).
 *   lines        as above; a `sub` line (another design) is not priced here: it is listed in `pending`, and
 *                `completeRollUp` adds that design's own roll-up
 *   quantities   the product quantities (default [1])
 *   steps        assembly steps, each { minutes, ratePerHour, currency }
 *   fab          a board's `<fab>`: its first suppliers price the board, its inspection's minutes and rate its test
 */
export function rollUp(lines, { quantities = [1], steps = [], fab = null } = {}) {
    // A part made by a process flow (`make.flow`) is priced by the flow's own roll-up, as a sub-design is.
    const byFlow = l => !l.sub && l.made === true && text(l.data?.make?.flow);
    const merged = mergeLines(stockLines(lines.filter(l => !l.sub && !byFlow(l))));
    // A sub-design's own `make.leadTimeDays` is the time to build it once its parts are in: it adds to its parts' path.
    const lead = l => (typeof l.data?.make?.leadTimeDays === 'number' ? { leadTimeDays: l.data.make.leadTimeDays } : {});
    const pending = [
        ...lines.filter(l => l.sub).map(l => ({ id: l.id, name: l.name, qty: l.qty, ref: l.ref, ...lead(l) })),
        ...mergeLines(lines.filter(byFlow)).map(l => ({ id: l.id, name: l.name, qty: l.qty, ref: l.data.make.flow, flow: true, ...lead(l) })),
    ];
    const chosen = new Map(merged.map(l => [l.id, { leadTimeDays: null, unitPrice: {}, unitPriceHigh: {}, extended: {}, sourcing: {} }]));
    const rows = quantities.map(N => {
        const amounts = Object.fromEntries(BUCKETS.map(b => [b, {}]));
        const add = (bucket, currency, amount) => { amounts[bucket][currency] = (amounts[bucket][currency] ?? 0) + amount; };
        const spread = {};
        const unpriced = [], short = [];
        for (const l of merged) {
            // Rounded as every need a person reads is: 530 g × 10 + 10 % is 5830 g, not 5830.000000000001.
            const need = round(needAt(l.qty, l.data.need, N, l.unit));
            // What the order makes per product: `qty`, or what the need rule adds (spares, attrition, a panel) over N.
            const units = l.data.need ? need / N : l.qty;
            const pick = chosen.get(l.id);
            const offers = l.kind === 'board' ? fab?.suppliers ?? [] : lineOffers(l.data);
            const make = l.data.make;
            const perPart = make && hours(make.cycleMinutes, make.ratePerHour);
            const src = offers.length ? sourceLine(offers, need) : null;
            const uses = src?.uses ?? [];
            const cur = uses[0]?.currency ?? null;
            const priced = uses.length > 0 && uses.every(u => u.extended !== null && u.currency === cur);
            // A measure, or a line bought in packs, keeps its fill too: what is used and what is bought differ.
            if (src && (uses.length > 1 || src.short > 0 || uses[0]?.tooling !== undefined || uses[0]?.alternate || uses[0]?.pack !== undefined || (uses.length && measured(l.qty, l.unit)))) {
                pick.sourcing[N] = { need, covered: src.covered, short: src.short, uses: uses.map(u => ({ ...u, extended: u.extended === null ? null : round(u.extended), extendedHigh: u.extendedHigh === null ? null : round(u.extendedHigh) })), ...(src.next.length ? { next: src.next } : {}) };
                if (src.short > 0)
                    short.push(l.id);
            }
            const leads = uses.map(u => u.leadTimeDays);
            if (priced) {
                const ext = uses.reduce((a, u) => a + u.extended, 0), high = uses.reduce((a, u) => a + u.extendedHigh, 0);
                add(l.made ? 'process' : 'parts', cur, ext / N);
                Object.assign(pick, { supplier: uses[0].offer, ...(uses[0].sku ? { sku: uses[0].sku } : {}), currency: cur, leadTimeDays: leads.includes(null) ? null : Math.max(...leads), supplierRef: uses[0].supplierRef, service: uses[0].service, via: uses[0].via });
                // What is covered, per unit; a short line's missing units have no price and are not counted as zero.
                pick.unitPrice[N] = round(ext / src.covered);
                // What the line adds to one product, unrounded by the unit price: 4552 pieces at 0.0015 over 3510 is not 3510 × 0.0019.
                pick.extended[N] = round(ext / N);
                if (high > ext) {
                    spread[cur] = (spread[cur] ?? 0) + (high - ext) / N;
                    pick.unitPriceHigh[N] = round(high / src.covered);
                }
            }
            else if (l.made && perPart !== null && perPart !== undefined && text(make.currency)) {
                const each = perPart + (hours(make.setupMinutes, make.ratePerHour) ?? 0) / need;
                add('process', make.currency, units * each);
                Object.assign(pick, { supplier: make.device ?? make.shop, currency: make.currency, leadTimeDays: make.leadTimeDays ?? null });
                pick.unitPrice[N] = round(each);
                pick.extended[N] = round(units * each);
                // A rate given as an estimate range (`ratePerHourHigh`): its top end is the line's `unitPriceHigh`.
                if (make.ratePerHourHigh > make.ratePerHour) {
                    const high = hours(make.cycleMinutes, make.ratePerHourHigh) + (hours(make.setupMinutes, make.ratePerHourHigh) ?? 0) / need;
                    spread[make.currency] = (spread[make.currency] ?? 0) + units * (high - each);
                    pick.unitPriceHigh[N] = round(high);
                }
            }
            else {
                unpriced.push(l.id);
                // A bought line filled from offers that state no price still ships from them: a plan routes it.
                if (!l.made && uses.length)
                    Object.assign(pick, { supplier: uses[0].offer, ...(uses[0].sku ? { sku: uses[0].sku } : {}), leadTimeDays: leads.includes(null) ? null : Math.max(...leads), supplierRef: uses[0].supplierRef, service: uses[0].service, via: uses[0].via });
                if (l.made && pick.leadTimeDays === null)
                    pick.leadTimeDays = make?.leadTimeDays ?? null;
            }
            const insp = l.kind === 'board' ? fab?.inspection : l.data.inspection;
            const t = insp && hours(insp.minutes, insp.ratePerHour);
            if (t && text(insp.currency))
                add('inspection', insp.currency, units * t);
        }
        for (const s of steps) {
            const t = hours(s.minutes, s.ratePerHour);
            if (t !== null && text(s.currency))
                add('assembly', s.currency, t);
        }
        return rowOf(N, amounts, unpriced, spread, short);
    });
    const out = {
        lines: merged.map(l => {
            const pick = chosen.get(l.id);
            return { id: l.id, name: l.name, ...(l.partNumber ? { partNumber: l.partNumber } : {}), ...(l.data.mpn ? { mpn: l.data.mpn } : {}), ...(l.data.manufacturer ? { manufacturer: l.data.manufacturer } : {}), qty: l.qty, ...(l.unit && l.unit !== 'each' ? { unit: l.unit } : {}), make: !!l.made, ...(l.data.process ? { process: l.data.process } : {}), ...(pick.supplier ? { supplier: pick.supplier } : {}), ...(pick.sku ? { sku: pick.sku } : {}), ...(pick.supplierRef ? { supplierRef: pick.supplierRef } : {}), ...(pick.service ? { service: pick.service } : {}), ...(pick.via ? { via: pick.via } : {}), ...(pick.currency ? { currency: pick.currency } : {}), leadTimeDays: pick.leadTimeDays, ...(l.rod ? { rod: l.rod } : {}), ...(l.data.need ? { need: l.data.need } : {}), ...(Object.keys(pick.unitPrice).length ? { unitPrice: pick.unitPrice, extended: pick.extended } : {}), ...(Object.keys(pick.unitPriceHigh).length ? { unitPriceHigh: pick.unitPriceHigh } : {}), ...(Object.keys(pick.sourcing).length ? { sourcing: pick.sourcing } : {}), ...(carriesOffers(l.data, l) ? { offers: lineOffers(l.data) } : {}) };
        }),
        quantities: rows,
        criticalPath: criticalPath(merged.map(l => [l.id, chosen.get(l.id).leadTimeDays])),
    };
    return pending.length ? { ...out, pending } : out;
}

/** A plan fills a line its own way from the offers the roll-up carries: more than one, or one with stock on its way. */
/**
 * Whether a roll-up line carries its offers, for a plan that fills it its own way: more than one offer, stock on its
 * way, or terms whose rounding a plan of several designs counts once on the sum (a stock bought in whole units, a pack
 * or a minimum, price breaks).
 */
const carriesOffers = (data, line = {}) => {
    const all = lineOffers(data);
    return all.length > 1 || all.some(o => o.incoming?.length) || (all.length === 1 && (line.kind === 'stock' || measured(line.qty ?? 1, line.unit) || all[0].pack !== undefined || (all[0].moq ?? 1) > 1 || (all[0].orderMultiple ?? 1) > 1 || (all[0].priceBreaks?.length ?? 0) > 1));
};

function criticalPath(leads) {
    let longest = null;
    const unknown = [];
    for (const [id, lead] of leads) {
        if (lead === null || lead === undefined)
            unknown.push(id);
        else if (!longest || lead > longest.leadTimeDays)
            longest = { leadTimeDays: lead, line: id };
    }
    return { leadTimeDays: longest?.leadTimeDays ?? null, line: longest?.line ?? null, unknown };
}

/**
 * A roll-up with its sub-designs priced: `subs` maps a pending line's id to that design's own roll-up at the
 * quantities `qty × N`. Each adds its total per unit × qty to `parts`, its unpriced lines as `<id>/<line>`, and its
 * critical path to this one's: a sub-design is ready its own longest lead after order, plus its own build time (the
 * item's `make.leadTimeDays`), so the path runs through every level. `criticalPath.path` lists the lines on it, from
 * this design's line down (`["stage1", "stage1/stage0", "stage1/stage0/lamp"]`). A sub-design's line keeps that
 * design's own lines (`rollup.lines`). A part a process flow makes
 * (`flow: true`) adds to `process`, not `parts`. A sub's estimate ranges carry into `totalHigh`. A pending line with no
 * sub stays pending.
 */
export function completeRollUp(rollup, subs) {
    const pending = (rollup.pending ?? []).filter(p => !subs[p.id]);
    const done = (rollup.pending ?? []).filter(p => subs[p.id]);
    const priced = new Map(done.map(p => [p.id, { unitPrice: {}, unitPriceHigh: {}, extended: {} }]));
    const quantities = rollup.quantities.map(row => {
        const amounts = amountsOf(row);
        const unpriced = [...row.unpriced], short = [...(row.short ?? [])];
        const spread = row.currency && row.totalHigh !== undefined ? { [row.currency]: row.totalHigh - row.total } : Object.fromEntries(Object.entries(row.byCurrencyHigh ?? {}).map(([c, v]) => [c, v - row.byCurrency[c]]));
        for (const p of done) {
            const sub = subs[p.id].quantities.find(q => q.quantity === p.qty * row.quantity);
            if (!sub || sub.currency === null || sub.total === null)
                unpriced.push(p.id);
            else {
                const bucket = p.flow ? 'process' : 'parts';
                amounts[bucket][sub.currency] = (amounts[bucket][sub.currency] ?? 0) + p.qty * sub.total;
                Object.assign(priced.get(p.id), { currency: sub.currency });
                priced.get(p.id).unitPrice[row.quantity] = round(sub.total);
                priced.get(p.id).extended[row.quantity] = round(p.qty * sub.total);
                if (sub.totalHigh !== undefined)
                    priced.get(p.id).unitPriceHigh[row.quantity] = round(sub.totalHigh);
                if (sub.totalHigh !== undefined)
                    spread[sub.currency] = (spread[sub.currency] ?? 0) + p.qty * (sub.totalHigh - sub.total);
            }
            for (const id of sub?.unpriced ?? [])
                unpriced.push(`${p.id}/${id}`);
            for (const id of sub?.short ?? [])
                short.push(`${p.id}/${id}`);
        }
        return rowOf(row.quantity, amounts, unpriced, spread, short);
    });
    const subLead = p => {
        const inner = subs[p.id].criticalPath.leadTimeDays;
        return inner === null || inner === undefined ? (p.leadTimeDays ?? null) : inner + (p.leadTimeDays ?? 0);
    };
    const leads = [...rollup.lines.map(l => [l.id, l.leadTimeDays]), ...done.map(p => [p.id, subLead(p)])];
    const priceOf = p => {
        const { currency, unitPrice, unitPriceHigh, extended } = priced.get(p.id);
        return { ...(currency ? { currency } : {}), ...(Object.keys(unitPrice).length ? { unitPrice, extended } : {}), ...(Object.keys(unitPriceHigh).length ? { unitPriceHigh } : {}) };
    };
    // A sub-design's line carries its own lines (`rollup.lines`, priced at `qty ×` this design's quantities) and its
    // rows (`rollup.quantities`, for its assembly and inspection), so a cost budget can open it to what makes up its price.
    const lines = [...rollup.lines, ...done.map(p => ({ id: p.id, name: p.name, qty: p.qty, make: true, ref: p.ref, leadTimeDays: subLead(p), ...priceOf(p), ...(subs[p.id].lines?.length ? { rollup: { lines: subs[p.id].lines, quantities: subs[p.id].quantities } } : {}) }))];
    const cp = criticalPath(leads);
    const sub = done.find(p => p.id === cp.line);
    const inner = sub ? subs[sub.id].criticalPath : null;
    const path = !cp.line ? [] : inner?.line ? [cp.line, ...(inner.path ?? [inner.line]).map(id => `${cp.line}/${id}`)] : [cp.line];
    for (const p of done)
        for (const id of subs[p.id].criticalPath.unknown)
            cp.unknown.push(`${p.id}/${id}`);
    return { lines, quantities, criticalPath: { ...cp, path }, ...(pending.length ? { pending } : {}) };
}

/**
 * A DESIGN'S REPORT WITH ITS PENDING LINES PRICED: what `commandagi check` and the page's Checks tab both show. `subs`
 * (a pending line's id → that design's own roll-up) completes the roll-up, the cost check is judged again on it (its
 * acceptances kept, by rule and body), and the checks' statuses, the counts and `problems` are told again: `problems`
 * starts from the caller's (the design's own plus its sub-designs'). `designs` is what a report says of the designs its
 * items named, when the caller read them. A pending line with no sub stays pending, and its cost finding says so.
 */
export function withSubDesigns(report, subs, problems = report.problems ?? 0, designs = null) {
    const { cost, ...rest } = report.logistics ?? {};
    const logistics = { ...completeRollUp(rest, subs), ...(cost ? { cost } : {}) };
    let findings = report.findings ?? [];
    const accepted = report.accepts ? report.accepts.map(a => ({ ...a })) : null;
    if (cost) {
        // The cost check is a function of the roll-up: judged again on the product's.
        const named = new Map(logistics.lines.map(l => [l.id, l]));
        const again = costFindings(logistics, cost.options).map(f => ({
            check: cost.check, kind: 'cost', rule: f.rule, severity: f.severity, message: f.message, data: f.data,
            ...(f.line ? { body: { id: f.line, name: named.get(f.line)?.name ?? f.line, ...(named.get(f.line)?.partNumber ? { partNumber: named.get(f.line).partNumber } : {}) } } : {}),
        }));
        const accepts = new Map(findings.filter(f => f.check === cost.check && f.suppressedBy).map(f => [`${f.rule}\u0000${f.body?.id}`, f.suppressedBy]));
        // An accept that covered nothing before may cover what the completed roll-up adds (a sub-design's short line).
        const waiting = (accepted ?? []).filter(a => a.status === 'unused' && a.check === cost.check && a.rule);
        const glob = b => new RegExp(`^${String(b ?? '*').split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
        for (const f of again) {
            const late = !accepts.has(`${f.rule}\u0000${f.body?.id}`) && f.body ? waiting.find(a => a.rule === f.rule && glob(a.body).test(f.body.id)) : undefined;
            if (late)
                late.status = 'used';
            const by = accepts.get(`${f.rule}\u0000${f.body?.id}`) ?? late?.id;
            if (by) {
                f.suppressedBy = by;
                f.coveredSeverity = f.severity;
                f.severity = 'suppressed';
            }
        }
        findings = [...findings.filter(f => f.check !== cost.check), ...again];
    }
    const standing = findings.filter(f => !f.suppressedBy && !f.permittedBy);
    const checks = (report.checks ?? []).map(c => {
        if (c.status === 'skipped')
            return c;
        const mine = standing.filter(f => f.check === c.id);
        return { ...c, findings: mine.length, status: mine.some(f => f.severity === 'error') ? 'failed' : mine.length ? 'warned' : 'passed' };
    });
    const errors = standing.filter(f => f.severity === 'error').length;
    problems += errors - (report.errors ?? 0);
    return {
        report: {
            ...report, checks, findings, errors, problems, logistics, suppressed: findings.length - standing.length, ...(accepted ? { accepts: accepted } : {}),
            warnings: standing.filter(f => f.severity === 'warning').length, ...(designs ? { designs } : {}),
        },
        problems,
    };
}

/** What says which part a line is; two lines of one part number must agree on each. Shape is not compared. */
const IDENTITY = ['process', 'material', 'finish', 'description', 'designation', 'manufacturer', 'mpn'];

/** Each line whose part number an earlier line holds with other identity fields: [partNumber, first, line, fields]. */
export function partNumberCollisions(lines) {
    const firsts = new Map();
    const out = [];
    for (const l of lines) {
        if (!l.partNumber)
            continue;
        const first = firsts.get(l.partNumber);
        if (!first) {
            firsts.set(l.partNumber, l);
            continue;
        }
        const fields = IDENTITY.filter(k => JSON.stringify(first.data?.[k] ?? null) !== JSON.stringify(l.data?.[k] ?? null));
        if (fields.length)
            out.push([l.partNumber, first, l, fields]);
    }
    return out;
}

/**
 * Identical parts as one line with their quantity: by part number, else by id. A line of fastener pieces is named by
 * its part number, not by the id of its first screw: it stands for every screw of that size.
 */
export function mergeLines(lines) {
    const out = new Map();
    for (const l of lines) {
        const key = l.partNumber ? `pn:${l.partNumber}` : `id:${l.id}`;
        const was = out.get(key);
        if (was) {
            was.qty += l.qty;
            // A statement of one instance holds for its part number: the first instance that states it gives it.
            for (const k of STATED_ONCE)
                if (was.data?.[k] === undefined && l.data?.[k] !== undefined)
                    was.data = { ...was.data, [k]: l.data[k] };
        }
        else
            out.set(key, l.kind === 'piece' && l.partNumber ? { ...l, id: l.partNumber } : { ...l });
    }
    return [...out.values()];
}

// ── the roll-up as a person reads it ─────────────────────────────────────────────────────────────────────────────

/**
 * THE BILL OF MATERIALS OF A ROLL-UP AT ONE QUANTITY (docs/formats.md § logistics, the BOM tab): its lines with the
 * unit price the roll-up chose at that quantity, the extended price for one product (unit × qty) and each line's part
 * keys (part-identity.js), the extended prices summed by currency, and the roll-up's own row (`row.total` counts
 * process, assembly and inspection too). Nothing is priced here: a line the roll-up did not price has null prices.
 */
export function bomTable(rollup, quantity) {
    const rows = rollup?.quantities ?? [];
    const row = rows.find(q => q.quantity === quantity) ?? rows[0] ?? null;
    const N = row?.quantity ?? quantity ?? 1;
    const extended = {};
    const lines = (rollup?.lines ?? []).map(l => {
        const unit = l.unitPrice?.[N];
        const ext = typeof l.extended?.[N] === 'number' ? l.extended[N] : typeof unit === 'number' ? round(unit * l.qty) : null;
        if (ext !== null && l.currency)
            extended[l.currency] = round((extended[l.currency] ?? 0) + ext);
        // How the line is filled at N: the roll-up's sourcing when it split or fell short, else its one offer for all.
        const at = l.sourcing?.[N];
        const need = round(needAt(l.qty, l.need, N, l.unit));
        const supply = at ? { need, covered: at.covered, short: at.short, uses: at.uses.map(u => ({ offer: u.offer, qty: u.qty, kind: u.kind, ...(u.alternate ? { alternate: u.alternate } : {}), ...(u.via ? { via: u.via } : {}), ...buyOf(u, l) })), next: at.next ?? [] }
            : { need, covered: l.supplier ? need : null, short: 0, uses: l.supplier && !l.make ? [{ offer: l.supplier, qty: need, kind: 'stock', ...(l.via ? { via: l.via } : {}) }] : [], next: [] };
        return {
            id: l.id, name: l.name, ...(l.partNumber ? { partNumber: l.partNumber } : {}), ...(l.mpn ? { mpn: l.mpn } : {}), ...(l.manufacturer ? { manufacturer: l.manufacturer } : {}),
            qty: l.qty, ...(l.unit ? { unit: l.unit } : {}), make: !!l.make, ...(l.process ? { process: l.process } : {}), ...(l.supplier ? { supplier: l.supplier } : {}), ...(l.sku ? { sku: l.sku } : {}), ...(l.rod ? { rod: l.rod } : {}), ...(l.ref ? { ref: l.ref } : {}), ...(l.rod ? { rod: l.rod } : {}),
            currency: l.currency ?? null, unitPrice: typeof unit === 'number' ? unit : null, unitPriceHigh: l.unitPriceHigh?.[N] ?? null, extended: ext, leadTimeDays: l.leadTimeDays ?? null,
            ...supply, keys: partKeys(l),
        };
    });
    return { quantity: N, quantities: rows.map(q => q.quantity), lines, extended, row, short: row?.short ?? [], pending: rollup?.pending ?? [] };
}

const placeKey = p => `${p.name}@${p.lat},${p.lon}`;
const dirOf = p => (String(p ?? '').includes('/') ? String(p).slice(0, String(p).lastIndexOf('/')) : '');
/** A drive path from a folder and a ref (`..` climbs; a ref with a scheme stands as it is). */
export function joinRef(dir, ref) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref))
        return ref;
    const out = dir && !ref.startsWith('/') ? dir.split('/').filter(Boolean) : [];
    for (const s of ref.split('/')) {
        if (s === '..')
            out.pop();
        else if (s && s !== '.')
            out.push(s);
    }
    return out.join('/');
}
const addTo = (by, currency, amount) => { by[currency] = round((by[currency] ?? 0) + amount); };

const DAY_MS = 86400000;
/** A YYYY-MM-DD date moved by a number of days. */
export const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** A YYYY-MM-DD date moved by a number of business days (Monday to Friday; public holidays are not known here). */
export function addBusinessDays(date, days) {
    let d = date;
    for (let left = Math.abs(days); left > 0;) {
        d = addDays(d, Math.sign(days));
        const w = new Date(`${d}T00:00:00Z`).getUTCDay();
        if (w !== 0 && w !== 6)
            left--;
    }
    return d;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
/** What a service's fees come to: each fee is per order, per line (a part type) or per unit, in groups of `each`. */
function serviceFees(svc, lines, units) {
    const out = {};
    for (const f of svc.fees ?? []) {
        const n = f.per === 'line' ? lines : f.per === 'unit' ? units : 1;
        if (f.currency && n > 0)
            addTo(out, f.currency, f.amount * Math.ceil(n / (f.each ?? 1)));
    }
    return out;
}

/** The supplier files a line's offers name (their own supplier and the one they are bought through), by drive path. */
function supplierPaths(l, base, into) {
    if (l.rollup?.lines?.length) {
        const sub = l.ref ? joinRef(base, l.ref) : base;
        for (const s of l.rollup.lines)
            supplierPaths(s, dirOf(sub), into);
        return into;
    }
    const refs = [l.supplierRef, l.via, ...Object.values(l.sourcing ?? {}).flatMap(at => [...at.uses, ...(at.next ?? [])].flatMap(u => [u.supplierRef, u.via])), ...(l.offers ?? []).flatMap(o => [o.supplier, o.via])];
    for (const r of refs)
        if (typeof r === 'string' && r)
            into.add(joinRef(base, r));
    return into;
}
/**
 * The files a logistics plan reads beside itself, by drive path, so `commandagi check` and the page read the same:
 * `suppliers`, each route's supplier and every supplier file an offer of the BOM names (an offer bought through
 * another supplier's service names two); `plans`, each earlier plan a `<stock from>` takes stock bought ahead from.
 * `boms` as {@link logisticsPlan} takes them (their roll-ups priced).
 */
export function planReads(plan, planPath = '', boms = []) {
    const here = dirOf(planPath);
    const suppliers = new Set((plan?.routes ?? []).map(r => joinRef(here, r.supplier)));
    for (const b of boms)
        for (const l of b.rollup?.lines ?? [])
            supplierPaths(l, dirOf(b.path), suppliers);
    const plans = [...new Set((plan?.stocks ?? []).filter(s => s.from).map(s => joinRef(here, s.from)))];
    return { suppliers: [...suppliers], plans };
}

/**
 * A LOGISTICS PLAN, READ (docs/formats.md § logistics, a logistics plan): the plan (`<name>.logistics.tsx`), the
 * supplier files it reads (`planReads`: its routes' and its offers', by drive path), the earlier plans its `<stock
 * from>`s name, and the roll-up of each design its `<bom>`s name, at `quantity × qty` (the roll-up `commandagi check`
 * makes).
 *
 * A line is filled as the roll-up filled it, unless the plan states how (`<source part strategy>` with its `<use>`s:
 * `sourceLine`), holds stock of it (`<stock>`), buys ahead of it (`<source><ahead qty for>`), or one of its offers
 * has stock on its way (`incoming`, counted when it is due by the day the order is placed); the goods then count the
 * plan's fill in place of the roll-up's. Stock on hand fills the line first, at no cost to this order (an earlier order
 * paid for it). Units bought ahead are bought after the line's own need, by the same offers, and are in this order's
 * goods; the later plan they serve (`for`) counts them as stock on hand (`<stock from>`).
 *
 * Each offer a line is filled from follows the route of the supplier it ships from: its own (`supplierRef`, by the
 * design's folder; a sub-design's lines by that design's folder), or the supplier it is bought through (`via`: DigiKey's
 * part bought by JLCPCB's global sourcing ships with JLCPCB's boards). So a split line rides more than one route, each
 * with its share. Each route is one shipment of the order: its legs run from the supplier's location to the builder,
 * and their cost counts once. An offer bought through a `<service>` (of its `via` supplier, else of its own: pre-order,
 * global sourcing, consignment) adds its review and buying days and its fees. The landed cost of the order is the goods
 * plus the shipping plus the services' fees, by currency (nothing converts); `perProduct` is that over the quantity.
 *
 * The timing: each order (one offer of one line) takes its offer's lead (samples, then production, at the high end of
 * a range; its own supplier's lead when the offer states none), its service's days and its route's transit. A service
 * that counts `businessDays` skips Saturdays and Sundays: with the plan's `build` date its days are counted back from
 * the build, else forward from `today`. With a `build` date each order has the day it must be placed by (`orderBy`),
 * and `late` when that day is before `today`. The critical path is the order that must be placed first.
 *   plan       the plan's document; planPath its drive path
 *   suppliers  { [drive path]: the supplier's document }
 *   plans      { [drive path]: an earlier plan's document } (`<stock from>`)
 *   boms       [{ path, qty, rollup, error? }] in the plan's order
 *   today      YYYY-MM-DD
 *   → { quantity, build, builder, places, legs, routes, goods, shipping, services, landed, perProduct, orders,
 *       criticalPath, short, ahead, stock, lines, unrouted, unsourced, problems }
 */
export function logisticsPlan({ plan, planPath = '', suppliers = {}, plans = {}, boms = [], today = new Date().toISOString().slice(0, 10) }) {
    const quantity = plan?.quantity ?? 1;
    const build = plan?.build ?? null;
    const here = dirOf(planPath);
    const places = new Map(), legs = [], problems = [], goods = {}, shipping = {}, unsourced = [];
    const place = (p, role, route) => {
        const id = placeKey(p);
        const have = places.get(id) ?? { id, name: p.name, lat: p.lat, lon: p.lon, ...(p.country ? { country: p.country } : {}), ...(p.postal ? { postal: p.postal } : {}), roles: [], routes: [] };
        if (!have.roles.includes(role))
            have.roles.push(role);
        if (route !== undefined && !have.routes.includes(route))
            have.routes.push(route);
        places.set(id, have);
        return id;
    };
    const builder = plan?.builder ?? null;
    if (!builder)
        problems.push({ rule: 'no-builder', message: 'the plan names no <builder>: the legs end nowhere' });
    const sources = plan?.sources ?? [];
    const matched = new Set();
    // Each route's transit by its supplier's drive path: an order's days need it before the routes are drawn.
    const transitOf = new Map((plan?.routes ?? []).map(r => [joinRef(here, r.supplier), r.legs.reduce((a, leg) => a + (leg.transitDays ?? 0), 0)]));
    /**
     * One order's days: its lead, its service's days and its route's transit, and the day it must be placed by.
     * `use` holds drive paths (`supplier`, `via`).
     */
    const timing = use => {
        const own = use.supplier ? suppliers[use.supplier] : null;
        const from = use.via ?? use.supplier;
        const svc = use.service ? (from ? suppliers[from] : null)?.services?.find(x => x.id === use.service) ?? null : null;
        const svcDays = svc ? (svc.reviewDaysHigh ?? svc.reviewDays ?? 0) + (svc.leadTimeDaysHigh ?? svc.leadTimeDays ?? 0) : 0;
        const lead = use.leadTimeDays ?? own?.leadTimeDays ?? null;
        const transit = from && transitOf.has(from) ? transitOf.get(from) : null;
        if (lead === null || transit === null)
            return { svc, lead, serviceDays: svcDays, transit, days: null, orderBy: null };
        let serviceDays = svcDays;
        if (svc?.businessDays && svcDays > 0) {
            // Counted on the calendar from the build back (else from today on): the weekends it spans are days too.
            if (build) {
                const end = addDays(build, -transit);
                serviceDays = daysBetween(addBusinessDays(end, -svcDays), end);
            }
            else {
                const start = addDays(today, lead);
                serviceDays = daysBetween(start, addBusinessDays(start, svcDays));
            }
        }
        const days = lead + serviceDays + transit;
        return { svc, lead, serviceDays, transit, days, orderBy: build ? addDays(build, -days) : null };
    };

    // Stock on hand: what this order already holds, stated or bought ahead for it by an earlier plan (`<stock from>`).
    const held = [];
    for (const st of plan?.stocks ?? []) {
        if (!st.from) {
            held.push({ part: st.part, qty: st.qty, ...(st.arrives ? { arrives: st.arrives } : {}), ...(st.note ? { note: st.note } : {}) });
            continue;
        }
        const at = joinRef(here, st.from);
        const earlier = plans[at];
        if (!earlier) {
            problems.push({ rule: 'plan-not-read', message: `${st.from} is not a logistics plan this plan could read` });
            continue;
        }
        const ahead = (earlier.sources ?? []).filter(s => s.ahead && joinRef(dirOf(at), s.ahead.for) === planPath && (!st.part || s.part === st.part));
        if (!ahead.length)
            problems.push({ rule: 'no-ahead', message: `${st.from} buys nothing ahead for this plan${st.part ? ` of ${st.part}` : ''} (<source><ahead for>)` });
        for (const s of ahead)
            held.push({ part: s.part, qty: s.ahead.qty, from: at, ...(st.arrives ?? earlier.build ? { arrives: st.arrives ?? earlier.build } : {}) });
    }
    const stock = held.map(h => ({ ...h, line: null, used: 0 }));
    for (const s of stock)
        if (build && s.arrives && s.arrives > build)
            problems.push({ rule: 'stock-late', message: `${s.part}: the ${count(s.qty)} on hand${s.from ? ` from ${s.from}` : ''} arrive on ${s.arrives}, after the build (${build})` });

    // Every bought line of the BOM, each offer it is filled from with the supplier files that offer names (drive paths).
    const lines = [], ahead = [];
    /** Each plan line's roll-up line, read where: what a plan of several designs merges by part. */
    const from = new Map();
    let rowPriced = false;
    /** `n`: the roll-up's quantity at this level (the order's units of this design); `per`: units per product. */
    const read = (l, prefix, base, per, n) => {
        const id = prefix + l.id;
        if (l.rollup?.lines?.length) {
            const sub = l.ref ? joinRef(base, l.ref) : base;
            for (const s of l.rollup.lines)
                read(s, `${id}/`, dirOf(sub), per * l.qty, n * l.qty);
            return;
        }
        if (l.make)
            return;
        const need = round(needAt(l.qty, l.need, n, l.unit));
        const at = l.sourcing?.[n];
        let fill = at ? { covered: at.covered, short: at.short, uses: at.uses, next: at.next ?? [] }
            : { covered: l.supplier ? need : 0, short: 0, uses: l.supplier ? [{ offer: l.supplier, ...(l.sku ? { sku: l.sku } : {}), ...(l.supplierRef ? { supplierRef: l.supplierRef } : {}), ...(l.service ? { service: l.service } : {}), ...(l.via ? { via: l.via } : {}), kind: 'stock', qty: need, leadTimeDays: l.leadTimeDays ?? null }] : [], next: [] };
        const keys = [l.id, id, l.partNumber, l.mpn];
        const k = sources.findIndex(src => keys.includes(src.part));
        const src = k >= 0 ? sources[k] : null;
        if (src)
            matched.add(k);
        const mine = stock.filter(s => s.line === null && (!build || !s.arrives || s.arrives <= build) && keys.includes(s.part));
        const onHand = mine.reduce((a, s) => a + s.qty, 0);
        const used = Math.min(onHand, need);
        let left = used;
        for (const s of mine) {
            s.line = id;
            s.used = Math.min(s.qty, left);
            left -= s.used;
        }
        const extra = src?.ahead?.qty ?? 0;
        const incoming = (l.offers ?? []).some(o => o.incoming?.length);
        const want = need - used + extra;
        // A single offer the roll-up does not carry, with nothing on hand and nothing ahead: the roll-up's fill stands.
        const refill = src || onHand > 0 || incoming ? (l.offers || want !== need) : false;
        if (src && !l.offers && src.uses?.length && !(src.uses.length === 1 && src.uses[0].offer === l.supplier && !src.uses[0].mpn))
            problems.push({ rule: 'no-such-offer', message: `${l.name} has one offer, ${l.supplier ?? 'none'}: the plan names another`, lines: [id] });
        if (refill) {
            const before = typeof l.extended?.[n] === 'number' ? l.extended[n] * n : null;
            let again, ext = null, cur = null;
            if (l.offers) {
                // The day each offer's order is placed, for the stock it has on its way: by its order-by date, else today.
                const on = o => {
                    const t = timing({ supplier: o.supplier ? joinRef(base, o.supplier) : null, via: o.via ? joinRef(base, o.via) : null, service: o.service, leadTimeDays: offerLeadDays(o) });
                    return t.orderBy ?? today;
                };
                again = sourceLine(l.offers, want, { strategy: src?.strategy ?? 'fill', uses: src?.uses?.length ? src.uses : null, on });
                problems.push(...again.problems.map(p => ({ ...p, message: `${l.name}: ${p.message}`, lines: [id] })));
                cur = again.uses[0]?.currency ?? null;
                if (again.uses.length && again.uses.every(u => u.extended !== null && u.currency === cur))
                    ext = again.uses.reduce((a, u) => a + u.extended, 0);
            }
            else {
                // One offer, which the roll-up does not carry: what is not on hand is bought from it at the roll-up's
                // unit price for the whole order (a smaller order may cost more a unit).
                const unit = l.unitPrice?.[n], u0 = fill.uses[0];
                again = { covered: u0 ? want : 0, uses: u0 && want > 0 ? [{ ...u0, qty: want }] : [], next: fill.next };
                cur = l.currency ?? null;
                ext = typeof unit === 'number' ? unit * want : null;
            }
            if (want === 0)
                ext = 0;
            // The goods count the plan's fill in place of the roll-up's.
            if (rowPriced && before !== null && l.currency)
                addTo(goods, l.currency, -before);
            if (rowPriced && ext !== null) {
                if (cur && ext)
                    addTo(goods, cur, ext);
            }
            else
                problems.push({ rule: 'source-unpriced', message: `${l.name}: the plan's fill has no price`, lines: [id] });
            const bought = again.covered;
            // The line's own need first, from what is on hand and then what is bought; what is bought past it is ahead.
            const covered = Math.min(need, used + bought);
            fill = { covered, short: need - covered, uses: again.uses, next: again.next };
            if (extra) {
                const got = Math.max(0, used + bought - need);
                ahead.push({ line: id, name: l.name, part: src.part, qty: extra, covered: got, for: joinRef(here, src.ahead.for) });
                if (got < extra)
                    problems.push({ rule: 'ahead-short', message: `${l.name}: ${count(got)} of the ${count(extra)} bought ahead for ${src.ahead.for} can be filled`, lines: [id] });
            }
        }
        const uses = fill.uses.map(u => ({ offer: u.offer, ...(u.sku ? { sku: u.sku } : {}), kind: u.kind ?? 'stock', ...(u.alternate ? { alternate: u.alternate } : {}), supplier: u.supplierRef ? joinRef(base, u.supplierRef) : null, ...(u.via ? { via: joinRef(base, u.via) } : {}), qty: u.qty, ...buyOf(u, l), leadTimeDays: u.leadTimeDays ?? null, ...(u.service ? { service: u.service } : {}) }));
        from.set(id, { l, base, n, refilled: !!refill, before: typeof l.extended?.[n] === 'number' ? l.extended[n] * n : null });
        lines.push({ id, keys: partKeys({ ...l, id }), name: l.name, supplier: uses[0]?.via ?? uses[0]?.supplier ?? null, supplierName: uses[0]?.offer ?? l.supplier ?? null, leadTimeDays: l.leadTimeDays ?? null, qty: round(l.qty * per), ...(l.unit ? { unit: l.unit } : {}), need, covered: fill.covered, short: fill.short, uses, next: fill.next, ...(used ? { onHand: used } : {}), ...(extra ? { ahead: extra } : {}) });
        if ((!uses.length && !used) || uses.some(u => !u.supplier && !u.via))
            unsourced.push(id);
    };
    for (const b of boms) {
        const units = quantity * (b.qty ?? 1);
        const row = b.rollup?.quantities?.find(q => q.quantity === units) ?? null;
        rowPriced = !!row && !b.error;
        if (b.error || !b.rollup)
            problems.push({ rule: 'bom-not-read', message: `${b.path}: ${b.error ?? 'no roll-up'}` });
        else if (!row)
            problems.push({ rule: 'bom-not-priced', message: `${b.path} has no price at ${units}` });
        else {
            const by = row.byCurrency ?? (row.currency ? { [row.currency]: row.total } : {});
            for (const [c, v] of Object.entries(by))
                addTo(goods, c, v * units);
            if (row.unpriced?.length)
                problems.push({ rule: 'bom-unpriced', message: `${b.path}: ${row.unpriced.length} lines have no price`, lines: row.unpriced });
        }
        for (const l of b.rollup?.lines ?? [])
            read(l, boms.length > 1 ? `${b.path}#` : '', dirOf(b.path), 1, units);
    }
    if (boms.length > 1)
        mergeParts();
    /**
     * ONE PART, ONE LINE, FOR THE WHOLE ORDER: a plan of several designs sums each part's need over them (each design's
     * own need, its spares and attrition, as that design states it) and only then fills it, so a pack, a minimum, a
     * stock bought in whole units and a price break count once on the sum. A part is one part by its part number or
     * MPN (part-identity.js). A line the plan fills its own way (a <source>, stock on hand, bought ahead) keeps its own.
     */
    function mergeParts() {
        const groups = [];
        for (const line of lines) {
            const at = from.get(line.id);
            if (!at || at.refilled)
                continue;
            const named = line.keys.filter(k => !k.startsWith('id:'));
            const g = groups.find(x => samePart(x.keys, named));
            if (g) {
                g.members.push(line);
                g.keys = [...new Set([...g.keys, ...named])];
            }
            else
                groups.push({ keys: named, members: [line] });
        }
        for (const g of groups.filter(x => x.members.length > 1)) {
            const first = g.members[0], at = from.get(first.id);
            const need = round(g.members.reduce((a, m) => a + m.need, 0));
            let fill;
            if (at.l.offers) {
                const on = o => timing({ supplier: o.supplier ? joinRef(at.base, o.supplier) : null, via: o.via ? joinRef(at.base, o.via) : null, service: o.service, leadTimeDays: offerLeadDays(o) }).orderBy ?? today;
                const again = sourceLine(at.l.offers, need, { on });
                const cur = again.uses[0]?.currency ?? null;
                if (!again.uses.length || again.uses.some(u => u.extended === null || u.currency !== cur))
                    continue;
                for (const m of g.members) {
                    const was = from.get(m.id);
                    if (was.before !== null && was.l.currency)
                        addTo(goods, was.l.currency, -was.before);
                }
                addTo(goods, cur, again.uses.reduce((a, u) => a + u.extended, 0));
                fill = { covered: again.covered, short: again.short, next: again.next, uses: again.uses.map(u => ({ offer: u.offer, ...(u.sku ? { sku: u.sku } : {}), kind: u.kind ?? 'stock', ...(u.alternate ? { alternate: u.alternate } : {}), supplier: u.supplierRef ? joinRef(at.base, u.supplierRef) : null, ...(u.via ? { via: joinRef(at.base, u.via) } : {}), qty: u.qty, ...buyOf(u, at.l), leadTimeDays: u.leadTimeDays ?? null, ...(u.service ? { service: u.service } : {}) })) };
            }
            else {
                // One offer at one price, no pack: the sum costs what the parts did; its orders are one.
                const uses = [];
                for (const u of g.members.flatMap(m => m.uses)) {
                    const same = uses.find(x => x.offer === u.offer && x.supplier === u.supplier && x.via === u.via);
                    if (same)
                        same.qty = round(same.qty + u.qty);
                    else
                        uses.push({ ...u });
                }
                fill = { covered: round(g.members.reduce((a, m) => a + m.covered, 0)), short: round(g.members.reduce((a, m) => a + m.short, 0)), next: first.next, uses };
            }
            const merged = { ...first, keys: [...new Set(g.members.flatMap(m => m.keys))], of: g.members.map(m => m.id), qty: round(g.members.reduce((a, m) => a + m.qty, 0)), need, ...fill, supplier: fill.uses[0]?.via ?? fill.uses[0]?.supplier ?? null, supplierName: fill.uses[0]?.offer ?? first.supplierName };
            lines.splice(lines.indexOf(first), 1, merged);
            for (const m of g.members.slice(1))
                lines.splice(lines.indexOf(m), 1);
            for (let i = unsourced.length - 1; i >= 0; i--)
                if (g.members.some(m => m.id === unsourced[i]))
                    unsourced.splice(i, 1);
            if (!fill.uses.length || fill.uses.some(u => !u.supplier && !u.via))
                unsourced.push(merged.id);
        }
    }
    sources.forEach((src, k) => {
        if (!matched.has(k))
            problems.push({ rule: 'source-unmatched', message: `<source part="${src.part}"> names no bought line of the BOM` });
    });
    for (const s of stock)
        if (s.line === null && !(build && s.arrives && s.arrives > build))
            problems.push({ rule: 'stock-unmatched', message: `<stock part="${s.part}"> names no bought line of the BOM` });
    const uses = lines.flatMap(l => l.uses.map(u => ({ line: l, use: u })));
    /** The supplier a use ships from: the one it is bought through, else its own. */
    const shipsFrom = u => u.via ?? u.supplier;
    const routes = (plan?.routes ?? []).map((r, i) => {
        const path = joinRef(here, r.supplier);
        const s = suppliers[path] ?? null;
        const mine = uses.filter(x => shipsFrom(x.use) === path);
        const ids = [...new Set(mine.map(x => x.line.id))];
        const qty = {};
        for (const x of mine)
            qty[x.line.id] = round((qty[x.line.id] ?? 0) + x.use.qty);
        const out = { id: `route-${i + 1}`, supplier: path, name: s?.name ?? r.supplier, lines: ids, qty, keys: [...new Set(mine.flatMap(x => x.line.keys))], places: [], legs: [], transitDays: 0, leadTimeDays: null, cost: {} };
        if (!s) {
            problems.push({ rule: 'supplier-not-read', message: `${r.supplier} is not a supplier file this plan could read`, route: out.id });
            return out;
        }
        if (!s.location) {
            problems.push({ rule: 'no-location', message: `${s.name} states no <location>: its route starts nowhere`, route: out.id });
            return out;
        }
        if (!mine.length)
            problems.push({ rule: 'route-unused', message: `no line of the BOM is bought from ${s.name}`, route: out.id });
        let at = place(s.location, 'source', out.id);
        out.places.push(at);
        r.legs.forEach((leg, k) => {
            const end = leg.to ?? builder;
            if (!end)
                return;
            const to = place(end, leg.to ? 'via' : 'builder', out.id);
            const id = `${out.id}/leg-${k + 1}`;
            legs.push({ id, route: out.id, from: at, to, carrier: leg.carrier, ...(leg.service ? { service: leg.service } : {}), ...(leg.transitDays !== undefined ? { transitDays: leg.transitDays } : {}), ...(leg.cost !== undefined ? { cost: leg.cost, currency: leg.currency } : {}), ...(leg.quote ? { quote: leg.quote, ...(leg.kg !== undefined ? { kg: leg.kg } : {}), ...(leg.mm ? { mm: leg.mm } : {}) } : {}), lines: out.lines });
            out.legs.push(id);
            out.places.push(to);
            out.transitDays += leg.transitDays ?? 0;
            if (leg.cost !== undefined && mine.length)
                addTo(out.cost, leg.currency, leg.cost);
            at = to;
        });
        if (builder && r.legs.length && r.legs[r.legs.length - 1].to)
            problems.push({ rule: 'route-short', message: `the route from ${s.name} ends at ${r.legs[r.legs.length - 1].to.name}, not at the builder`, route: out.id });
        // A part bought through this supplier's service is ready its own supplier's lead after order.
        const leads = mine.map(x => x.use.leadTimeDays ?? (x.use.supplier ? suppliers[x.use.supplier]?.leadTimeDays : undefined) ?? s.leadTimeDays ?? null);
        out.leadTimeDays = leads.length && leads.every(d => d !== null) ? Math.max(...leads) : (s.leadTimeDays ?? null);
        out.arrivalDays = out.leadTimeDays === null ? null : out.leadTimeDays + out.transitDays;
        for (const [c, v] of Object.entries(out.cost))
            addTo(shipping, c, v);
        return out;
    });
    if (builder)
        place(builder, 'builder');
    const routeOf = new Map(routes.map(r => [r.supplier, r]));
    const unrouted = [...new Set(uses.filter(x => shipsFrom(x.use) && !routeOf.has(shipsFrom(x.use))).map(x => x.line.id))];
    // The services the offers are bought through: their days on each order, their fees once for the plan.
    const services = {}, bought = new Map();
    const orders = uses.map(({ line, use }) => {
        const from = shipsFrom(use);
        const s = use.supplier ? suppliers[use.supplier] : null;
        const t = timing(use);
        if (use.via && !use.service)
            problems.push({ rule: 'via-no-service', message: `${line.name}: ${use.offer} is bought through ${suppliers[use.via]?.name ?? use.via} and names none of its services`, lines: [line.id] });
        if (use.service) {
            if (!t.svc)
                problems.push({ rule: 'no-such-service', message: `${line.name}: ${use.offer} is bought through ${use.service}, which ${suppliers[from]?.name ?? from ?? 'its supplier'} does not offer`, lines: [line.id] });
            else {
                const key = `${from}\u0000${t.svc.id}`;
                const b = bought.get(key) ?? bought.set(key, { supplier: from, name: suppliers[from].name, service: t.svc, lines: new Set(), units: 0 }).get(key);
                b.lines.add(line.id);
                // A fee per unit is per unit bought: a spool, not a gram.
                b.units += use.ordered ?? use.qty;
            }
        }
        const route = from ? routeOf.get(from) : undefined;
        const days = route ? t.days : null;
        const orderBy = build && days !== null ? t.orderBy : null;
        return { line: line.id, name: line.name, offer: use.offer, ...(use.alternate ? { alternate: use.alternate } : {}), supplier: s?.name ?? use.offer, ...(use.via ? { via: suppliers[use.via]?.name ?? use.via } : {}), qty: use.qty, ...(line.unit ? { unit: line.unit } : {}), ...(use.ordered !== undefined ? { ordered: use.ordered, ...(use.pack !== undefined ? { pack: use.pack } : {}) } : {}), leadTimeDays: t.lead, serviceDays: t.svc ? t.serviceDays : 0, transitDays: route?.transitDays ?? null, days, ...(build ? { orderBy, late: orderBy !== null && orderBy < today } : {}), keys: line.keys };
    }).sort((a, b) => (b.days ?? -1) - (a.days ?? -1));
    const serviceRows = [...bought.values()].map(b => {
        const fees = serviceFees(b.service, b.lines.size, b.units);
        for (const [c, v] of Object.entries(fees))
            addTo(services, c, v);
        return { supplier: b.supplier, name: b.name, service: b.service.id, ...(b.service.name ? { title: b.service.name } : {}), lines: [...b.lines], units: b.units, fees };
    });
    const landed = { ...goods };
    for (const [c, v] of [...Object.entries(shipping), ...Object.entries(services)])
        addTo(landed, c, v);
    const perProduct = Object.fromEntries(Object.entries(landed).map(([c, v]) => [c, round(v / quantity)]));
    const arrivals = routes.filter(r => r.lines.length).map(r => r.arrivalDays);
    const first = orders.find(o => o.days !== null) ?? null;
    return {
        quantity, build, builder, places: [...places.values()], legs, routes, goods, shipping, services, serviceRows, landed, perProduct,
        arrivalDays: arrivals.length && arrivals.every(d => d !== null && d !== undefined) ? Math.max(...arrivals) : null,
        orders, criticalPath: { line: first?.line ?? null, offer: first?.offer ?? null, days: first?.days ?? null, ...(build ? { orderBy: first?.orderBy ?? null } : {}), unknown: [...new Set(orders.filter(o => o.days === null).map(o => o.line))] },
        short: lines.filter(l => l.short > 0).map(l => ({ line: l.id, name: l.name, need: l.need, covered: l.covered, short: l.short, next: l.next })),
        ahead, stock: stock.map(({ line, used, ...s }) => ({ ...s, line, used })),
        lines, unrouted, unsourced, problems,
    };
}

/**
 * THE SHIPMENT A LEG ASKS TO QUOTE (docs/formats.md § logistics, a leg that says "quote this"; docs/shipping.md): a leg
 * with `quote` (`cheapest`, `fastest`, a carrier, or a carrier and its service code), its parcel (`kg`, `mm`) and its
 * two ends (each place's country and postal code). → { shipment } for the shipping interface's `quote`, or { refused }
 * naming what the plan does not say. The leg's stated `cost` stays the plan's estimate; a quote is shown beside it.
 */
export function legShipment(plan, legId) {
    const leg = plan.legs.find(l => l.id === legId);
    if (!leg?.quote) return { refused: `${legId} asks for no quote` };
    const at = id => plan.places.find(p => p.id === id);
    const from = at(leg.from), to = at(leg.to);
    for (const [end, p] of [['from', from], ['to', to]]) {
        if (!p?.country) return { refused: `${p?.name ?? end} states no country, so no carrier can rate the leg` };
        if (!p.postal) return { refused: `${p.name} states no postal code, so no carrier can rate the leg` };
    }
    if (leg.kg === undefined || !leg.mm) return { refused: `${legId} states no parcel: kg and mm ([length, width, height])` };
    const address = p => ({ country: p.country, postal: p.postal, name: p.name });
    return { shipment: { from: address(from), to: address(to), parcels: [{ kg: leg.kg, mm: leg.mm }], want: leg.quote } };
}
