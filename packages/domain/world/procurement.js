/**
 * PROCUREMENT (docs/procurement.md): buying what a build needs from fabs and suppliers, pure. A build needs bought
 * parts, boards (fabricated, maybe assembled) and printed parts; a supplier is a provider module of ./procurement/
 * (DigiKey, Mouser, JLCPCB, PCBWay, Craftcloud …) that quotes, orders and reads an order's status through a service
 * account (docs/services.md). Nothing here opens a connection or reads a clock: the runner (./procurement/run.js) is
 * given the fetch, the accounts and the time, as the shipping runner is.
 *
 *   need      what the build must have: { id, kind: part | board | print, qty, … } (validateNeed)
 *   quote     one supplier's live offer for one need: unit and line cents, stock, lead days, the supplier's own SKU,
 *             and the cost of an order at that supplier (its shipping and handling), read at a time from a source
 *   plan      the cheapest set of suppliers that covers every need it can (choosePlan), each need's quote, and each
 *             need no supplier quoted with every supplier's reason
 *   order     one supplier order: recorded before it is sent, sent once, never moved to another account, never sent
 *             again; a refusal is `refused`, a lost answer `unknown` (AGENTS.md § autonomy, safety and authority)
 *   grant     a purchase grant's bounds: the services a principal may buy from, the most one order may cost and the
 *             most a day of orders may cost (purchaseBoundsRefusal)
 *
 * Money is integer US cents. A quote in another currency is refused by name here, never converted.
 */

/** What a build can need. A part is bought as it is; a board is made from fabrication files; a print from a mesh. */
export const NEED_KINDS = Object.freeze(['part', 'board', 'print']);

/**
 * The states of one supplier order. `recorded` is written before anything is sent. `submitted` means the supplier
 * took it (its order id is kept); `refused` that it said no and nothing happened there; `unknown` that no answer
 * reads (it may exist: only a status read or a person says). The later states come from the supplier's status.
 * `link` is not an order: a supplier with no ordering door gives a cart or a page a person completes, and it says so.
 */
export const ORDER_STATES = Object.freeze(['recorded', 'submitted', 'refused', 'unknown', 'confirmed', 'in_production', 'shipped', 'delivered', 'cancelled', 'link']);
/** States after which the order costs money (or may): they count against a grant's day. */
export const SPENDING_STATES = Object.freeze(['recorded', 'submitted', 'unknown', 'confirmed', 'in_production', 'shipped', 'delivered']);
/** States a status read may still change. */
export const OPEN_STATES = Object.freeze(['submitted', 'unknown', 'confirmed', 'in_production', 'shipped']);

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const SERVICE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const refuse = (message) => Object.assign(Error(message), { status: 400 });
const whole = (x, min = 1) => Number.isInteger(x) && x >= min;
const text = (x, max = 300) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;

/**
 * A need as the planner carries it, or a 400 naming what is wrong.
 *
 *   part   { mpn, manufacturer?, skus?: { <service>: <the supplier's own part number> }, name? }
 *   board  { files: { gerbers, bom?, cpl? } (Drive paths), layers, widthMm, heightMm, thicknessMm?, assembly?: boolean }
 *   print  { file (a mesh's Drive path: .stl .3mf .step .obj), material, process?, massG?, sizeMm?: [x, y, z] }
 */
export function validateNeed(n) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) throw refuse('a need is an object { id, kind, qty, … }');
    if (!ID.test(n.id ?? '')) throw refuse('need.id is a short word (letters, digits, . _ : -)');
    if (!NEED_KINDS.includes(n.kind)) throw refuse(`need ${n.id}: kind is one of ${NEED_KINDS.join(', ')}`);
    if (!whole(n.qty)) throw refuse(`need ${n.id}: qty is a whole number from 1`);
    const out = { id: n.id, kind: n.kind, qty: n.qty, ...(text(n.name) ? { name: n.name.trim() } : {}) };
    if (n.kind === 'part') {
        if (!text(n.mpn, 80) && !(n.skus && Object.keys(n.skus).length)) throw refuse(`need ${n.id}: a part names its mpn or a supplier's part number (skus)`);
        if (text(n.mpn, 80)) out.mpn = n.mpn.trim();
        if (text(n.manufacturer, 120)) out.manufacturer = n.manufacturer.trim();
        // The country a marketplace seller dispatches from (Alibaba.com's `dispatch_location`); its default is the seller's.
        if (n.shipFrom !== undefined) {
            if (typeof n.shipFrom !== 'string' || !/^[A-Z]{2}$/.test(n.shipFrom)) throw refuse(`need ${n.id}: shipFrom is a country's two-letter code`);
            out.shipFrom = n.shipFrom;
        }
        if (n.skus !== undefined) {
            if (!n.skus || typeof n.skus !== 'object' || Array.isArray(n.skus) || !Object.entries(n.skus).every(([k, v]) => SERVICE.test(k) && text(v, 80)))
                throw refuse(`need ${n.id}: skus is { <service>: <part number> }`);
            out.skus = { ...n.skus };
        }
        return out;
    }
    if (n.kind === 'board') {
        const f = n.files;
        if (!f || !text(f.gerbers, 500)) throw refuse(`need ${n.id}: a board names its fabrication files (files.gerbers, a zip of Gerbers and drill files)`);
        if (!whole(n.layers) || n.layers > 32 || (n.layers > 1 && n.layers % 2)) throw refuse(`need ${n.id}: layers is 1, 2, 4, 6 …`);
        for (const k of ['widthMm', 'heightMm']) if (!(typeof n[k] === 'number' && n[k] > 0 && n[k] <= 1000)) throw refuse(`need ${n.id}: ${k} is the board's size in mm`);
        out.files = { gerbers: f.gerbers, ...(text(f.bom, 500) ? { bom: f.bom } : {}), ...(text(f.cpl, 500) ? { cpl: f.cpl } : {}) };
        out.layers = n.layers;
        out.widthMm = n.widthMm;
        out.heightMm = n.heightMm;
        out.thicknessMm = typeof n.thicknessMm === 'number' && n.thicknessMm > 0 ? n.thicknessMm : 1.6;
        out.assembly = n.assembly === true;
        if (out.assembly && !(out.files.bom && out.files.cpl)) throw refuse(`need ${n.id}: an assembled board names its BOM and its placement file (files.bom, files.cpl)`);
        return out;
    }
    if (!text(n.file, 500) || !/\.(stl|3mf|step|stp|obj)$/i.test(n.file)) throw refuse(`need ${n.id}: a print names its mesh (file: .stl .3mf .step .obj)`);
    if (!text(n.material, 60)) throw refuse(`need ${n.id}: a print names its material`);
    out.file = n.file;
    out.material = n.material.trim();
    if (text(n.process, 40)) out.process = n.process.trim();
    if (typeof n.massG === 'number' && n.massG > 0) out.massG = n.massG;
    if (Array.isArray(n.sizeMm) && n.sizeMm.length === 3 && n.sizeMm.every((x) => typeof x === 'number' && x > 0)) out.sizeMm = n.sizeMm;
    return out;
}

/**
 * One supplier's offer for one need, as every provider gives it. `cents` is the line (qty × unit, at the break the
 * qty reaches, or the supplier's own total). `orderCents` is what an order at that supplier adds once (its shipping
 * and handling to the address of the plan) when the supplier states it, else null: the planner then counts none and
 * says the order's shipping is not in the figure. `door` says how it is bought: `api` (an order call), `link` (a
 * cart or a page a person completes) or `own` (the studio makes it itself: nothing is ordered).
 */
/**
 * The costs a quote may name as not stated (`unknownCosts`): never counted as 0. A quote whose `freight` is unknown is
 * not planned (choosePlan); duties and taxes a supplier does not state ride with the plan's order as unknown.
 */
export const UNKNOWN_COSTS = Object.freeze(['freight', 'duties', 'taxes']);
/** The unknown costs that keep a quote out of a plan: the plan would otherwise read them as 0. */
export const UNPLANNED_COSTS = Object.freeze(['freight']);

export function quoteOf(q) {
    if (!SERVICE.test(q.service ?? '')) throw refuse('quote.service is a service name');
    if (q.unknownCosts !== undefined && !(Array.isArray(q.unknownCosts) && q.unknownCosts.every((c) => UNKNOWN_COSTS.includes(c))))
        throw refuse(`${q.service}: quote.unknownCosts is a list of ${UNKNOWN_COSTS.join(', ')}`);
    if (q.currency && q.currency !== 'USD') throw refuse(`${q.service} quoted in ${q.currency}: only USD is planned (nothing is converted)`);
    if (!whole(q.cents, 0)) throw refuse(`${q.service}: quote.cents is whole cents`);
    return {
        service: q.service,
        need: q.need,
        account: q.account ?? null,
        sku: q.sku ?? null,
        qty: q.qty,
        unitCents: q.unitCents ?? Math.round(q.cents / Math.max(1, q.qty)),
        cents: q.cents,
        orderCents: Number.isInteger(q.orderCents) ? q.orderCents : null,
        currency: 'USD',
        stock: Number.isInteger(q.stock) ? q.stock : null,
        leadDays: Array.isArray(q.leadDays) ? q.leadDays : null,
        door: q.door === 'link' || q.door === 'own' ? q.door : 'api',
        source: q.source,
        readAt: q.readAt,
        ...(q.detail ? { detail: q.detail } : {}),
        ...(q.url ? { url: q.url } : {}),
        // A relisted store's quote names its storefront file: the store is the seller, its holder the booking agent.
        ...(typeof q.storefront === 'string' && q.storefront ? { storefront: q.storefront } : {}),
        // The upstream seller on a marketplace (`alibaba:<company id>`); a single-seller supplier names none.
        ...(typeof q.party === 'string' && q.party ? { party: q.party } : {}),
        // The buyer's connected account the quote was read through; a platform-account supplier names none.
        ...(typeof q.connection === 'string' && q.connection ? { connection: q.connection } : {}),
        ...(Array.isArray(q.unknownCosts) && q.unknownCosts.length ? { unknownCosts: [...new Set(q.unknownCosts)] } : {}),
        // Our revalidation window: an order past it is refused (the supplier states none).
        ...(typeof q.expiresAt === 'string' && q.expiresAt ? { expiresAt: q.expiresAt } : {}),
    };
}

/**
 * Who one order is placed with and as: the service, the upstream seller (`party`), the buyer's connection and the
 * service account. Two sellers on one marketplace are two orders; one seller bought by two buyer accounts is two.
 */
export const orderGroupOf = (q) => [q.service, q.party ?? '', q.connection ?? '', q.account ?? ''].join('|');

/**
 * The idempotency key of a subject's order: one order per service (and per seller and buyer connection, when the
 * quote names them) per attempt. A single-seller, platform-account supplier's key is `<subject>:<service>:<attempt>`.
 */
export const orderKey = (subject, service, attempt = 1, party = null, connection = null) =>
    [subject, service, ...(party ? [party] : []), ...(connection ? [`@${connection}`] : []), attempt].join(':');

/** The number of subsets the planner tries before it falls back to the cheapest supplier per need. */
const SUBSET_LIMIT = 4096;

/**
 * The cheapest set of orders that covers every need some supplier quoted. An order is one group (`orderGroupOf`: the
 * service, its upstream seller, the buyer's connection and the account). For each set of groups, every need takes its
 * cheapest quote among the set, and the set costs those lines plus each group's order cost: for a single-seller
 * supplier one `orderCents` of the service (the first quote that states one); for a marketplace seller (`party`) the
 * sum of its chosen lines' own `orderCents`, since its freight is quoted per product. Ties go to the fewer orders,
 * then to the shorter lead. A quote with too little stock does not cover its need; `stock: null` (not stated) does.
 * A quote whose freight is unknown (`unknownCosts`) is not planned: it would count its freight as 0. → { lines: [{
 * need, quote }], orders: [{ service, party?, connection?, account, needs, cents, orderCents, unknownCosts? }],
 * uncovered: [{ need, reasons }], totalCents, leadDays }. `refusals` is [{ service, need?, reason }] from the runner:
 * each uncovered need names every supplier's reason.
 */
export function choosePlan(needs, quotes, refusals = []) {
    const unplanned = (q) => (q.unknownCosts ?? []).filter((c) => UNPLANNED_COSTS.includes(c));
    const usable = quotes.filter((q) => (q.stock === null || q.stock >= q.qty) && !unplanned(q).length);
    const covered = needs.filter((n) => usable.some((q) => q.need === n.id));
    const groups = [...new Set(usable.map(orderGroupOf))].sort();
    const orderCostOf = (group, lines) => {
        const mine = usable.filter((q) => orderGroupOf(q) === group);
        if (mine[0]?.party) {
            const chosen = lines.filter((l) => orderGroupOf(l.quote) === group);
            return chosen.every((l) => l.quote.orderCents !== null) ? chosen.reduce((s, l) => s + l.quote.orderCents, 0) : null;
        }
        return mine.find((q) => q.orderCents !== null)?.orderCents ?? null;
    };
    const cost = (set) => {
        let total = 0;
        const lines = [];
        const used = new Set();
        for (const n of covered) {
            const best = usable.filter((q) => q.need === n.id && set.has(orderGroupOf(q))).sort((a, b) => a.cents - b.cents || (a.leadDays?.[1] ?? 99) - (b.leadDays?.[1] ?? 99))[0];
            if (!best) return null;
            total += best.cents;
            used.add(orderGroupOf(best));
            lines.push({ need: n.id, quote: best });
        }
        for (const g of used) total += orderCostOf(g, lines) ?? 0;
        return { total, lines, used };
    };
    let best = null;
    const consider = (set) => {
        const c = cost(set);
        if (c && (!best || c.total < best.total || (c.total === best.total && c.used.size < best.used.size))) best = c;
    };
    if (2 ** groups.length <= SUBSET_LIMIT) for (let m = 1; m < 2 ** groups.length; m++) consider(new Set(groups.filter((_, i) => m & (1 << i))));
    else consider(new Set(groups));
    const lines = best?.lines ?? [];
    const orders = [...new Set(lines.map((l) => orderGroupOf(l.quote)))].map((group) => {
        const mine = lines.filter((l) => orderGroupOf(l.quote) === group);
        const first = mine[0].quote;
        const orderCents = orderCostOf(group, lines);
        const unknownCosts = [...new Set(mine.flatMap((l) => l.quote.unknownCosts ?? []))];
        return {
            service: first.service,
            ...(first.party ? { party: first.party } : {}),
            ...(first.connection ? { connection: first.connection } : {}),
            account: first.account,
            door: mine.every((l) => l.quote.door === 'own') ? 'own' : mine.some((l) => l.quote.door === 'link') ? 'link' : 'api',
            needs: mine.map((l) => l.need),
            cents: mine.reduce((s, l) => s + l.quote.cents, 0) + (orderCents ?? 0),
            orderCents,
            ...(unknownCosts.length ? { unknownCosts } : {}),
        };
    });
    const uncovered = needs
        .filter((n) => !lines.some((l) => l.need === n.id))
        .map((n) => ({
            need: n.id,
            reasons: [
                ...refusals.filter((r) => !r.need || r.need === n.id).map((r) => `${r.service}: ${r.reason}`),
                ...quotes.filter((q) => q.need === n.id && q.stock !== null && q.stock < q.qty).map((q) => `${q.service}: ${q.stock} in stock, ${q.qty} needed`),
                ...quotes.filter((q) => q.need === n.id && unplanned(q).length).map((q) => `${q.service}${q.party ? ` (${q.party})` : ''}: its ${unplanned(q).join(' and ')} is not known, so it is not planned (never counted as 0)`),
            ],
        }));
    const leads = lines.map((l) => l.quote.leadDays).filter(Boolean);
    return {
        lines,
        orders,
        uncovered,
        totalCents: best?.total ?? 0,
        leadDays: leads.length ? [Math.max(...leads.map((d) => d[0])), Math.max(...leads.map((d) => d[1]))] : null,
    };
}

// ── the purchase grant ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A purchase grant's `purchase` as an account sends it → the stored shape, or a 400 naming what is wrong.
 * `services` are the suppliers the principal may order from; `maxOrderCents` the most one order may cost;
 * `perDayCents` the most its orders may cost in a UTC day; `automatic` lets the platform's procurement program place
 * a paid build's orders for this principal (the program's acts name the program and the principal).
 */
export function validatePurchaseBounds(raw) {
    const m = raw;
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw refuse('purchase is { services, maxOrderCents, perDayCents, automatic? }');
    if (!Array.isArray(m.services) || !m.services.length || m.services.length > 40 || !m.services.every((s) => typeof s === 'string' && SERVICE.test(s)))
        throw refuse('purchase.services is a non-empty list of supplier services (digikey, mouser, jlcpcb …)');
    for (const k of ['maxOrderCents', 'perDayCents'])
        if (!whole(m[k]) || m[k] > 100_000_000) throw refuse(`purchase.${k} is whole cents from 1 to 100000000`);
    if (m.maxOrderCents > m.perDayCents) throw refuse('purchase.maxOrderCents is at most purchase.perDayCents');
    if (m.automatic !== undefined && typeof m.automatic !== 'boolean') throw refuse('purchase.automatic is true or false');
    return { services: [...new Set(m.services)], maxOrderCents: m.maxOrderCents, perDayCents: m.perDayCents, ...(m.automatic ? { automatic: true } : {}) };
}

/**
 * Why a grant's bounds do not allow one more order, or null. `todayCents` is what the principal's orders under the
 * account cost in this UTC day already (orders in a SPENDING_STATE).
 */
export function purchaseBoundsRefusal(bounds, { service, cents, todayCents }) {
    if (!bounds.services.includes(service)) return `${service} is not one of the grant's services (${bounds.services.join(', ')})`;
    if (cents > bounds.maxOrderCents) return `the order costs ${cents} cents, above the grant's ${bounds.maxOrderCents} per order`;
    if (todayCents + cents > bounds.perDayCents) return `today's orders would cost ${todayCents + cents} cents, above the grant's ${bounds.perDayCents} a day`;
    return null;
}

/** The UTC day of a time, as a grant's day counts it. */
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// ── a board's facts from its fabrication files ────────────────────────────────────────────────────────────────

/** A Gerber file's name says its layer: KiCad's `-F_Cu.gbr`, `-In1_Cu.gbr`, `-Edge_Cuts.gbr`; Protel's `.gtl .gbl .g1 .gm1 .gko`. */
const COPPER = /(?:[-_.](?:F|B|In\d+)[._]Cu\.(?:gbr|g\w{1,2})|\.(?:gtl|gbl|g\d{1,2}))$/i;
const OUTLINE = /(?:[-_.]Edge[._]Cuts\.(?:gbr|gm1)|\.(?:gm1|gko|gml))$/i;

/**
 * The size and copper layers of a board, read from its fabrication zip (Gerbers and drill files) with the pure Gerber
 * reader: the outline's extent between its strokes' centres, and the number of copper layers. → { widthMm, heightMm,
 * layers } or a 400 naming what the zip lacks. `readZip` and `parseGerber` are given (./zip.js, ./gerber.js).
 */
export async function boardFacts(bytes, { readZip, parseGerber, inflateRaw = null }) {
    const entries = readZip(bytes, { inflateRaw });
    const names = [...entries.keys()].filter((n) => !n.endsWith('/'));
    const outline = names.find((n) => OUTLINE.test(n));
    if (!outline) throw refuse('the board zip has no outline (an Edge_Cuts or .gm1 Gerber)');
    const layers = names.filter((n) => COPPER.test(n)).length;
    if (!layers) throw refuse('the board zip has no copper layer Gerbers');
    const shapes = parseGerber(await entries.get(outline).text()).shapes;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of shapes) for (const [x, y] of [[s.x1, s.y1], [s.x2, s.y2], [s.x, s.y], [s.cx, s.cy]]) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    if (!Number.isFinite(x0)) throw refuse('the board outline has no shapes');
    const r = (v) => Math.round(v * 100) / 100;
    return { widthMm: r(x1 - x0), heightMm: r(y1 - y0), layers };
}
