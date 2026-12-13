/**
 * The society system of the simulation format (docs/formats.md § simulations, "society"; the design and its honesty in
 * docs/research/social-sim-surrogate.md): an agent-based model of economic, social, political and ideological
 * interaction among declared actors — people, companies, organisations and one government — stepped by the one engine
 * as one more `systems` kind, recorded in the run's frames as aggregates (`sys.<id>.<name>`).
 *
 * Each step is one period, in a fixed order, every random choice from the system's seed:
 *
 *   production     Cobb-Douglas output per company, y = A_sector · K^α · L^(1−α) (Cobb & Douglas 1928)
 *   wages          each company pays each employee its wage; a company that cannot pay lets its newest hire go
 *   investment     a company invests `invest` of its last step's surplus (sales less wages) in capital from the
 *                  industry sector, out of its cash above its buffer; capital depreciates
 *   consumption    each person and organisation spends `spend` of its last step's income after tax (wages, dividends,
 *                  transfers) and `spend_cash` of its cash above a buffer of `cash_buffer` steps of that income (a
 *                  buffer-stock rule, Carroll 1997; the consumption function of Godley & Lavoie 2007, ch. 3), split
 *                  over sectors by fixed budget shares (Cobb-Douglas utility); within a sector, spending goes to
 *                  companies by a logit of price (a CES market share); what is not bought stays with the buyer.
 *                  Spending out of income is why a share of GDP holds with its parameter: out of cash alone, a change
 *                  of `spend` moved the share for a year or two and then the cash stocks settled it back
 *   prices         Walrasian tâtonnement per company: p ← p · (1 + η · excess demand / supply), bounded per step
 *   dividends      a company pays a share of what it holds above its buffer to the people who own it
 *   taxes          the government takes the policy tax rate of every wage and dividend at source, and pays its income
 *                  back as equal transfers to every person (the Meltzer & Richard 1981 redistribution); `gov_buy` of
 *                  what it pays out buys goods instead (government purchases), and `money_growth` is new money it
 *                  issues each step (a deficit financed by money: the quantity theory's nominal anchor)
 *   trade          a share of every purchase (`import_share`) is bought abroad: its money goes to the rest of the
 *                  world, one account that is not an actor; the rest of the world spends `export_spend` of what it
 *                  holds on the country's goods each step, as households buy (exports). Its holdings are what the
 *                  country's deficits leave abroad (a current account financed by foreign holdings of its money)
 *   hiring         random search with a Cobb-Douglas matching function m = μ · U^½ · V^½ (Pissarides 2000)
 *   influence      bounded confidence over the influence relations (Deffuant, Neau, Amblard & Weisbuch 2000):
 *                  two actors closer than ε move μ_op toward each other
 *   drift          each actor's ideology follows an Ornstein-Uhlenbeck process toward its material interest: its
 *                  economic axis is pulled by its wealth rank (poorer → more redistribution), plus seeded noise
 *   elections      every `election_every` steps each person votes for the nearest organisation's platform (Downs
 *                  1957 proximity voting); the minimal connected winning coalition along the economic axis
 *                  (Axelrod 1970) takes power, and its vote-weighted platform sets the tax rate; platforms then
 *                  move toward their voters (Downs convergence)
 *
 * Money only moves between actors, so Σ cash is the same at every step to round-off (`money_total`; the
 * conservation test holds it; the rest of the world's account counts), except what the government issues (`issued`, 0 unless `money_growth` is set). Goods
 * and capital are not money: output, depreciation and consumption create and use them.
 *
 * Households (`households`): representative households drawn by region from a public count (census households a
 * state), each a person actor with a `weight`, the households it stands for. Weights count in votes and in the
 * population's aggregates (unemployment, opinion); money flows are the actors' own.
 *
 * A schedule (`schedule: [{ step, params }]`) changes parameters at the start of the steps it names: a parameter path
 * (a calibration's, docs/research/social-sim-surrogate.md), declared in the file, so a run of it steps the same frames.
 *
 * A principal may decide for an actor between steps (`act`): a company's price, wage, hiring and investment, an
 * organisation's platform, the government's transfer share. The engine records the command before the system sees
 * it (sim-run.js), and an act overrides the classical rule for that quantity until the actor's next act. An agreement
 * of a negotiation between actors (society-negotiation.js) is an act too (`SOCIETY_AGREEMENTS`): a wage contract, a
 * supply contract, a merger, a coalition for the next election.
 *
 * Pure: no DOM, no files, no engine. What it computes is a declared toy model with initial conditions drawn from the
 * records; it is evidence about the model, never about the people, companies or politics it names.
 */
import { rng } from './sim-particles.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const isNum = x => finite(x) || (typeof x === 'string' && /^\$[A-Za-z_]\w*$/.test(x));
const ACTOR_ID = /^[a-z][a-z0-9_]{0,63}$/;
const SECTOR = /^[a-z][a-z0-9_]{0,23}$/;
export const ACTOR_KINDS = Object.freeze(['person', 'company', 'org', 'government']);
export const SOCIETY_RELATIONS = Object.freeze(['employs', 'owns', 'influences']);
/** What an act may set, by the actor's kind (layer 2: a model agent decides through these). */
export const SOCIETY_ACTS = Object.freeze({
    company: Object.freeze(['set_price', 'set_wage', 'hire', 'fire', 'invest']),
    org: Object.freeze(['set_platform']),
    government: Object.freeze(['set_transfer_share']),
    person: Object.freeze(['set_stance'])
});
/**
 * The acts an agreement of a negotiation becomes (society-negotiation.js), by the kind of the actor that opened it. They
 * are admitted as every act is, and name the negotiation they close (`negotiation`): a company's `contract` (a person
 * hired at an agreed wage for `steps`), `supply` (capital bought from an industry company at an agreed price and
 * quantity a step, for `steps`) and `merge` (another company of its sector bought for `price`, paid to its owners); an
 * organisation's `coalition` (its members govern together at the next election if their votes are a majority, at the
 * agreed `policy`, and the persons in `voters` vote for the nearest member).
 */
export const SOCIETY_AGREEMENTS = Object.freeze({
    company: Object.freeze(['contract', 'supply', 'merge']),
    org: Object.freeze(['coalition'])
});
const CONTRACT_STEPS = 48;
/** The model's parameters and their defaults (each may be a number or "$name" of a scene parameter). */
export const SOCIETY_PARAMS = Object.freeze({
    alpha: 0.33, // capital share of output (Cobb-Douglas)
    spend: 0.9, // share of its last step's income after tax a person or an organisation spends a step
    spend_cash: 0.02, // share of its cash above the buffer it spends a step as well (about 8 % a year when a step is a quarter: a wealth effect)
    cash_buffer: 2, // the cash a person or an organisation keeps, in steps of its income, before it spends out of cash
    price_eta: 0.08, // tâtonnement speed
    price_step: 0.1, // the most a price moves in one step (a share)
    logit: 4, // price sensitivity of a sector's market shares
    buffer: 8, // cash a company keeps before it invests or pays out
    invest: 0.25, // share of its last step's surplus (sales less wages) a company invests, out of its cash above the buffer
    payout: 0.2, // share of the cash above the buffer a company pays to its owners
    depreciation: 0.02, // capital lost a step
    match: 0.35, // matching efficiency μ
    epsilon: 0.35, // bounded-confidence threshold ε
    mu_op: 0.25, // bounded-confidence convergence μ
    meetings: 2, // influence meetings a step, per actor (on average)
    drift: 0.02, // OU pull toward material interest
    interest: 0.6, // how far wealth rank pulls the economic axis
    noise: 0.03, // OU noise
    election_every: 12, // steps between elections
    tax_min: 0.05, tax_max: 0.5, // the tax-rate range the economic axis maps onto
    tax_rate: 0.2, // the rate before the first election
    transfer_share: 0.5, // share of its cash the government pays out a step
    platform_pull: 0.1, // Downs convergence toward voters
    gov_buy: 0, // share of the government's outlay a step that buys goods (by budget shares); the rest is transfers
    money_growth: 0, // new money the government issues a step, as a share of all money
    wage_index: 0, // how far a wage follows the price index each step (0 fixed, 1 fully indexed)
    import_share: 0, // share of every purchase bought abroad (imports)
    export_spend: 0, // share of its holdings the rest of the world spends on the country's goods a step (exports)
    shock: 0 // a productivity shock: the share A falls by in step `shock_at`
});
const PARAM_NAMES = [...Object.keys(SOCIETY_PARAMS), 'shock_at'];
/** The rest of the world's account: what imports pay and exports earn. Not an actor; an id no actor may take. */
export const FOREIGN = 'rest_of_world';

const unknown = (obj, allowed, where) => { for (const k of Object.keys(obj))
    if (!allowed.includes(k))
        throw Error(`${where}: unknown field ${k}`); };

/** Validate a `society` system (called by sim.js validateSystem). */
export function validateSociety(y) {
    const where = `system ${y.id}`;
    unknown(y, ['id', 'kind', 'seed', 'dims', 'sectors', 'actors', 'relations', 'households', 'params', 'schedule', 'record'], where);
    if (y.seed !== undefined && !(typeof y.seed === 'string' ? isNum(y.seed) : Number.isInteger(y.seed) && y.seed >= 0))
        throw Error(`${where}: seed must be a non-negative integer`);
    const dims = y.dims ?? 2;
    if (!Number.isInteger(dims) || dims < 1 || dims > 4)
        throw Error(`${where}: dims (ideology dimensions) must be an integer from 1 to 4`);
    if (!y.sectors || typeof y.sectors !== 'object' || Array.isArray(y.sectors) || !Object.keys(y.sectors).length)
        throw Error(`${where}: sectors is { <name>: { productivity, share } }`);
    let shares = 0;
    for (const [s, v] of Object.entries(y.sectors)) {
        if (!SECTOR.test(s))
            throw Error(`${where}: sector ${s}: a name is lower-case letters, digits and underscores`);
        unknown(v ?? {}, ['productivity', 'share', 'label'], `${where} sector ${s}`);
        if (!isNum(v.productivity) || !isNum(v.share))
            throw Error(`${where}: sector ${s} needs productivity and share (its budget share)`);
        if (finite(v.share))
            shares += v.share;
    }
    if (Object.values(y.sectors).every(v => finite(v.share)) && Math.abs(shares - 1) > 1e-6)
        throw Error(`${where}: the sectors' budget shares sum to ${shares}, not 1`);
    if (!('industry' in y.sectors))
        throw Error(`${where}: an industry sector is required: companies buy their capital from it`);
    if (!Array.isArray(y.actors) || !y.actors.length)
        throw Error(`${where}: actors required`);
    const ids = new Map();
    let governments = 0;
    for (const [i, a] of y.actors.entries()) {
        const aw = `${where} actor ${a?.id ?? i + 1}`;
        if (!a || typeof a !== 'object')
            throw Error(`${aw}: an object`);
        unknown(a, ['id', 'kind', 'label', 'ref', 'group', 'cash', 'x', 'sector', 'capital', 'price', 'wage', 'weight'], aw);
        if (!ACTOR_ID.test(a.id ?? '') || ids.has(a.id))
            throw Error(`${aw}: a unique id of lower-case letters, digits and underscores`);
        if (a.id === FOREIGN)
            throw Error(`${aw}: ${FOREIGN} is the rest of the world's account`);
        if (!ACTOR_KINDS.includes(a.kind))
            throw Error(`${aw}: kind must be one of ${ACTOR_KINDS.join(', ')}`);
        ids.set(a.id, a);
        if (a.ref !== undefined && typeof a.ref !== 'string')
            throw Error(`${aw}: ref is a ref to the record the actor is drawn from`);
        if (a.group !== undefined && typeof a.group !== 'string')
            throw Error(`${aw}: group is text`);
        if (!isNum(a.cash) || (finite(a.cash) && a.cash < 0))
            throw Error(`${aw}: cash must be a non-negative number`);
        if (!(Array.isArray(a.x) && a.x.length === dims && a.x.every(v => finite(v) && v >= -1 && v <= 1)))
            throw Error(`${aw}: x (its ideology) is ${dims} numbers from -1 to 1`);
        if (a.kind === 'company') {
            if (!(a.sector in y.sectors))
                throw Error(`${aw}: sector must name a declared sector`);
            for (const k of ['capital', 'price', 'wage'])
                if (!isNum(a[k]) || (finite(a[k]) && a[k] <= 0))
                    throw Error(`${aw}: ${k} must be a positive number`);
        }
        else
            for (const k of ['sector', 'capital', 'price', 'wage'])
                if (a[k] !== undefined)
                    throw Error(`${aw}: ${k} belongs to a company`);
        if (a.weight !== undefined && (a.kind !== 'person' || !finite(a.weight) || a.weight <= 0))
            throw Error(`${aw}: weight (the households a person stands for) is a positive number of a person`);
        if (a.kind === 'government')
            governments++;
    }
    if (y.households !== undefined)
        validateHouseholds(y.households, `${where} households`, ids);
    if (governments !== 1)
        throw Error(`${where}: one government (it collects the taxes and pays the transfers); found ${governments}`);
    if (!y.actors.some(a => a.kind === 'company' && a.sector === 'industry'))
        throw Error(`${where}: at least one company of the industry sector`);
    if (!y.actors.some(a => a.kind === 'org'))
        throw Error(`${where}: at least one organisation (the platforms people vote for)`);
    const employer = new Map();
    for (const [i, r] of (y.relations ?? []).entries()) {
        const rw = `${where} relation ${i + 1}`;
        unknown(r ?? {}, ['kind', 'from', 'to', 'weight'], rw);
        if (!SOCIETY_RELATIONS.includes(r.kind))
            throw Error(`${rw}: kind must be one of ${SOCIETY_RELATIONS.join(', ')}`);
        if (!ids.has(r.from) || !ids.has(r.to) || r.from === r.to)
            throw Error(`${rw}: from and to name two different actors`);
        if (r.weight !== undefined && !(finite(r.weight) && r.weight > 0))
            throw Error(`${rw}: weight must be a positive number`);
        if (r.kind === 'employs') {
            if (ids.get(r.from).kind !== 'company' || ids.get(r.to).kind !== 'person')
                throw Error(`${rw}: a company employs a person`);
            if (employer.has(r.to))
                throw Error(`${rw}: ${r.to} has one employer (${employer.get(r.to)})`);
            employer.set(r.to, r.from);
        }
        if (r.kind === 'owns' && (ids.get(r.from).kind !== 'person' || ids.get(r.to).kind !== 'company'))
            throw Error(`${rw}: a person owns a company`);
    }
    for (const [k, v] of Object.entries(y.params ?? {})) {
        if (!PARAM_NAMES.includes(k))
            throw Error(`${where}: params.${k} is not a parameter of the society model (${PARAM_NAMES.join(', ')})`);
        if (!isNum(v))
            throw Error(`${where}: params.${k} must be a number`);
    }
    if (y.schedule !== undefined) {
        if (!Array.isArray(y.schedule))
            throw Error(`${where}: schedule is [{ step, params }]`);
        let last = -1;
        for (const [i, e] of y.schedule.entries()) {
            const ew = `${where} schedule ${i + 1}`;
            unknown(e ?? {}, ['step', 'params', 'label'], ew);
            if (!Number.isInteger(e.step) || e.step <= last)
                throw Error(`${ew}: step is a whole number after the entry before's`);
            last = e.step;
            if (!e.params || typeof e.params !== 'object' || Array.isArray(e.params))
                throw Error(`${ew}: params is { <parameter>: <number> }`);
            for (const [k, v] of Object.entries(e.params))
                if (!PARAM_NAMES.includes(k) || !finite(v))
                    throw Error(`${ew}: params.${k} is a number of a parameter of the society model`);
        }
    }
    if (y.record !== undefined && typeof y.record !== 'boolean')
        throw Error(`${where}: record is true or false`);
    return y;
}

/** A household layer: `{ count, cash?, source?, regions: [{ id, label?, ref?, households }] }`. */
function validateHouseholds(h, where, ids) {
    if (!h || typeof h !== 'object' || Array.isArray(h))
        throw Error(`${where}: { count, cash?, regions: [{ id, households }] }`);
    unknown(h, ['count', 'cash', 'regions', 'source'], where);
    if (!Number.isInteger(h.count) || h.count < 1 || h.count > 5000)
        throw Error(`${where}: count (the representative households) is a whole number from 1 to 5000`);
    if (h.cash !== undefined && !(finite(h.cash) && h.cash >= 0))
        throw Error(`${where}: cash must be a non-negative number`);
    if (h.source !== undefined && typeof h.source !== 'string')
        throw Error(`${where}: source names the series the counts are read from`);
    if (!Array.isArray(h.regions) || !h.regions.length || h.regions.length > 500)
        throw Error(`${where}: regions is 1 to 500 { id, households }`);
    const seen = new Set();
    for (const r of h.regions) {
        unknown(r ?? {}, ['id', 'label', 'ref', 'households'], `${where} region ${r?.id}`);
        if (!SECTOR.test(r.id ?? '') || seen.has(r.id))
            throw Error(`${where}: a region's id is unique, of lower-case letters, numbers and underscores`);
        seen.add(r.id);
        if (!(finite(r.households) && r.households > 0))
            throw Error(`${where}: region ${r.id}: households is a positive number`);
    }
    for (const { id } of allocateHouseholds(h).households)
        if (ids.has(id))
            throw Error(`${where}: ${id} is also an actor's id`);
}

/**
 * The representative households of each region: `count` split over the regions by their counts (the largest
 * remainder method, ties by declared order), each standing for its region's households over its representatives.
 * A region too small for one representative has none, and its households are counted in `uncovered`.
 */
export function allocateHouseholds(h) {
    const total = h.regions.reduce((s, r) => s + r.households, 0);
    const quota = h.regions.map(r => h.count * r.households / total);
    const n = quota.map(Math.floor);
    let left = h.count - n.reduce((a, b) => a + b, 0);
    const order = quota.map((q, i) => [q - Math.floor(q), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (const [, i] of order) {
        if (left <= 0)
            break;
        n[i]++;
        left--;
    }
    const out = [];
    let uncovered = 0;
    h.regions.forEach((r, i) => {
        if (!n[i])
            uncovered += r.households;
        for (let k = 0; k < n[i]; k++)
            out.push({ id: `h_${r.id}_${k + 1}`, region: r.id, weight: r.households / n[i] });
    });
    return { households: out, total, uncovered };
}

/** The names a society system records each frame (and an equation reads as `<system>.<name>`). */
export function societyState(y) {
    const dims = y.dims ?? 2, sectors = Object.keys(y.sectors);
    return [
        'money_total', 'money_people', 'money_companies', 'money_orgs', 'money_government',
        'money_foreign',
        'gdp', 'consumption', 'investment', 'exports', 'imports', 'wages', 'dividends', 'tax', 'transfers', 'government', 'issued',
        'price_index', 'inflation', 'employment', 'unemployment', 'vacancies', 'capital',
        'households', 'gini', 'polarization', ...Array.from({ length: dims }, (_, d) => `opinion_${d}`), 'clusters',
        'tax_rate', 'transfer_share', 'coalition_share', 'coalition_size', ...Array.from({ length: dims }, (_, d) => `policy_${d}`), 'elections',
        'acts',
        ...sectors.flatMap(s => [`price_${s}`, `output_${s}`])
    ];
}

/** Gini coefficient of non-negative values (0 equal … 1 one holds everything). */
export function gini(values) {
    const v = [...values].sort((a, b) => a - b), n = v.length, total = v.reduce((a, b) => a + b, 0);
    if (!n || total <= 0)
        return 0;
    let acc = 0;
    v.forEach((x, i) => { acc += (2 * (i + 1) - n - 1) * x; });
    return acc / (n * total);
}

/**
 * Build the kernel. `spec` is resolved (numbers, not "$name"). Returns { step(vars, dt), write(vars, slots), reset(),
 * act(cmd), view(actorId), actors(), relations(), set(params), snapshot(), restore(state), names }. `set` changes
 * parameters from the next step, as a schedule entry does; `snapshot` and `restore` save and put back the whole state (a
 * filter tries a year from where a path is, then goes back).
 *
 * `flows: true` keeps the money each pair of actors moved in the last step, by kind (`trade`, `wage`, `dividend`, `tax`,
 * `transfer`), for `relations()`. It changes no number the kernel computes; the engine leaves it off, so a run's frames
 * cost nothing more.
 */
export function createSociety(spec, { flows = false } = {}) {
    const names = societyState(spec), dims = spec.dims ?? 2, sectors = Object.keys(spec.sectors);
    const BASE = { ...SOCIETY_PARAMS, shock_at: -1, ...(spec.params ?? {}) }, schedule = spec.schedule ?? [];
    let P, S, r, pending, next, draws;
    let ledger = new Map();
    // A company that buys its own goods (its capital, when it is the industry sector's only company) moves no money.
    const led = flows ? (kind, from, to, m) => { if (from === to) return; const k = `${kind}\u0000${from.id}\u0000${to.id}`; ledger.set(k, (ledger.get(k) ?? 0) + m); } : null;
    // The seeded generator, counting its draws so a saved state can put it back where it was.
    const seedRng = n => { const g = rng(Math.round(spec.seed ?? 1)); for (let i = 0; i < n; i++)
        g(); draws = n; r = () => { draws++; return g(); }; };
    const gauss = () => { const u = Math.max(r(), 1e-300), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    function reset() {
        seedRng(0);
        pending = [];
        ledger = new Map();
        P = { ...BASE };
        next = 0;
        const declared = [...spec.actors];
        const extra = [];
        if (spec.households) {
            // Each representative household's ideology is a draw from the seed, never a claim about the region.
            const draw = () => Math.round((r() * 2 - 1) * 0.8 * 1000) / 1000;
            const orgs = spec.actors.filter(a => a.kind === 'org');
            let prev = null;
            for (const h of allocateHouseholds(spec.households).households) {
                declared.push({ id: h.id, kind: 'person', group: `region:${h.region}`, cash: spec.households.cash ?? 5, x: Array.from({ length: dims }, draw), weight: h.weight });
                // Neighbours in one region, and two organisations heard by each household, as the records' people.
                if (prev && prev.region === h.region)
                    extra.push({ kind: 'influences', from: prev.id, to: h.id });
                const a = orgs[Math.floor(r() * orgs.length)], b = orgs[Math.floor(r() * orgs.length)];
                extra.push({ kind: 'influences', from: a.id, to: h.id });
                if (b !== a)
                    extra.push({ kind: 'influences', from: b.id, to: h.id });
                prev = h;
            }
        }
        const actors = declared.map((a, i) => ({
            i, id: a.id, kind: a.kind, cash: a.cash, x: [...a.x], weight: a.weight ?? 1,
            sector: a.sector ?? null, capital: a.capital ?? 0, price: a.price ?? 0, wage: a.wage ?? 0,
            inventory: 0, sold: 0, wanted: 0, output: 0, employer: null, owners: [], employees: [], vote: null,
            override: {}, income: 0, earned: 0, revenue: 0, wagesPaid: 0, surplus: 0, contract: null, merged: null
        }));
        const byId = new Map(actors.map(a => [a.id, a]));
        const influence = [];
        for (const rel of [...(spec.relations ?? []), ...extra]) {
            const f = byId.get(rel.from), t = byId.get(rel.to);
            if (rel.kind === 'employs') {
                t.employer = f;
                f.employees.push(t);
            }
            else if (rel.kind === 'owns')
                t.owners.push({ who: f, w: rel.weight ?? 1 });
            else
                influence.push([f, t]);
        }
        for (const a of actors)
            if (a.owners.length) {
                const tot = a.owners.reduce((s, o) => s + o.w, 0);
                a.owners.forEach(o => { o.w /= tot; });
            }
        S = {
            actors, byId, influence,
            companies: actors.filter(a => a.kind === 'company'), people: actors.filter(a => a.kind === 'person'),
            orgs: actors.filter(a => a.kind === 'org'), gov: actors.find(a => a.kind === 'government'),
            foreign: { id: FOREIGN, kind: FOREIGN, cash: 0, x: new Array(dims).fill(0), income: 0 },
            tax: P.tax_rate, transferShare: P.transfer_share, policy: new Array(dims).fill(0), coalition: [], coalitionShare: 0,
            elections: 0, step: 0, priceIndex: 0, lastPriceIndex: 0, flow: {}, vacancies: 0, acts: 0, supply: [], pact: null,
            sectorPrice: Object.fromEntries(sectors.map(s => [s, 0])), sectorOutput: Object.fromEntries(sectors.map(s => [s, 0]))
        };
        S.priceIndex = S.lastPriceIndex = priceIndex();
        S.flow = { gdp: 0, consumption: 0, investment: 0, exports: 0, imports: 0, wages: 0, dividends: 0, tax: 0, transfers: 0, government: 0, issued: 0 };
    }
    // A move of money from one actor to another: the only way cash changes, so Σ cash is conserved.
    const pay = (from, to, amount, kind = null) => {
        const m = Math.min(amount, from.cash);
        if (!(m > 0))
            return 0;
        from.cash -= m;
        to.cash += m;
        if (led && kind)
            led(kind, from, to, m);
        return m;
    };
    // Income that is taxed at source: the payee gets (1 − τ), the government τ. The ledger keeps the gross under `kind`.
    const payTaxed = (from, to, amount, kind) => {
        const m = Math.min(amount, from.cash);
        if (!(m > 0))
            return 0;
        const t = m * S.tax;
        pay(from, S.gov, t, 'tax');
        pay(from, to, m - t);
        led?.(kind, from, to, m);
        to.income += m - t;
        S.flow.tax += t;
        return m;
    };
    function priceIndex() {
        let num = 0, den = 0;
        for (const s of sectors) {
            const cs = S.companies.filter(c => c.sector === s);
            const p = cs.length ? cs.reduce((a, c) => a + c.price, 0) / cs.length : 0;
            S.sectorPrice[s] = p;
            // A sector with no company has no price; it is left out of the index.
            if (cs.length) {
                num += spec.sectors[s].share * p;
                den += spec.sectors[s].share;
            }
        }
        return den ? num / den : 0;
    }
    function produce() {
        for (const c of S.companies) {
            let A = spec.sectors[c.sector].productivity;
            if (S.step >= P.shock_at && P.shock_at >= 0)
                A *= 1 - P.shock;
            const L = c.employees.length;
            c.output = L ? A * Math.pow(c.capital, P.alpha) * Math.pow(L, 1 - P.alpha) : 0;
            c.inventory += c.output;
            c.sold = 0;
            c.wanted = 0;
            S.flow.gdp += c.output * c.price;
        }
        for (const s of sectors)
            S.sectorOutput[s] = S.companies.filter(c => c.sector === s).reduce((a, c) => a + c.output, 0);
    }
    const dueWage = (c, w) => (w.contract && w.contract.company === c ? w.contract.wage : c.wage);
    // Supply contracts: each step the buyer takes the agreed quantity of capital at the agreed price, as far as the
    // seller has it and the buyer can pay; it counts as investment, and as demand in the seller's price.
    function deliver() {
        for (const s of S.supply) {
            const q = Math.min(s.quantity, s.seller.inventory), m = pay(s.buyer, s.seller, q * s.price, 'trade');
            s.seller.wanted += s.quantity;
            s.seller.inventory -= m / s.price;
            s.seller.sold += m / s.price;
            s.seller.revenue += m;
            s.buyer.capital += m / s.price;
            S.flow.investment += m;
        }
    }
    function payWages() {
        // An indexed wage follows the price index of the step before (`wage_index`), unless a principal set it.
        const index = P.wage_index && S.lastPriceIndex > 0 ? Math.pow(S.priceIndex / S.lastPriceIndex, P.wage_index) : 1;
        for (const c of S.companies) {
            const wage = c.override.wage ?? c.wage * index;
            c.wage = wage;
            // A person under contract is paid the contract's wage; the bill of a company with none is the one product,
            // so a run with no contract computes the numbers it always did.
            const bill = () => c.employees.some(w => w.contract) ? c.employees.reduce((s, w) => s + dueWage(c, w), 0) : wage * c.employees.length;
            // Newest hires go first when the company cannot pay them all.
            while (c.employees.length && c.cash < bill()) {
                const w = c.employees.pop();
                w.employer = null;
                w.contract = null;
            }
            for (const w of c.employees) {
                const m = payTaxed(c, w, dueWage(c, w), 'wage');
                c.wagesPaid += m;
                S.flow.wages += m;
            }
        }
    }
    // Spending of one buyer: its budget split over the sectors, within each over the companies by a logit of price.
    // `import_share` of each sector's money buys abroad (the rest of the world has every good); the rest of the world
    // buys only the country's goods.
    function buy(buyer, budget, only = null) {
        let spent = 0;
        for (const s of only ? [only] : sectors) {
            let money = only ? budget : budget * spec.sectors[s].share;
            if (P.import_share > 0 && buyer !== S.foreign && money > 0) {
                const m = pay(buyer, S.foreign, money * P.import_share, 'trade');
                S.flow.imports += m;
                spent += m;
                money -= m;
            }
            const cs = S.companies.filter(c => c.sector === s && c.inventory > 1e-9);
            if (!cs.length || money <= 0)
                continue;
            const pMin = Math.min(...cs.map(c => c.price));
            const w = cs.map(c => Math.exp(-P.logit * (c.price / pMin - 1)));
            const W = w.reduce((a, b) => a + b, 0);
            cs.forEach((c, k) => {
                const want = money * w[k] / W, q = Math.min(c.inventory, want / c.price), m = pay(buyer, c, q * c.price, 'trade');
                c.revenue += m;
                c.wanted += want / c.price;
                c.inventory -= m / c.price;
                c.sold += m / c.price;
                spent += m;
            });
        }
        return spent;
    }
    function consume() {
        // Out of last step's income, and out of the cash above a buffer of that income.
        for (const a of [...S.people, ...S.orgs])
            S.flow.consumption += buy(a, Math.min(a.cash, P.spend * a.earned + P.spend_cash * Math.max(0, a.cash - P.cash_buffer * a.earned)));
        // Government purchases: `gov_buy` of what the government pays out this step, bought as households buy.
        if (P.gov_buy > 0)
            S.flow.government += buy(S.gov, S.gov.cash * S.transferShare * P.gov_buy);
        if (P.export_spend > 0)
            S.flow.exports += buy(S.foreign, S.foreign.cash * P.export_spend);
    }
    function invest() {
        for (const c of S.companies) {
            const spare = c.cash - P.buffer;
            const share = c.override.invest ?? P.invest, budget = Math.min(spare, share * c.surplus);
            if (budget > 0) {
                const before = c.cash, spent = buy(c, budget, 'industry');
                c.capital += spent / Math.max(S.sectorPrice.industry, 1e-9);
                S.flow.investment += before - c.cash;
            }
            c.capital *= 1 - P.depreciation;
        }
    }
    function adjustPrices() {
        for (const c of S.companies) {
            if (c.override.price !== undefined) {
                c.price = c.override.price;
                continue;
            }
            // Excess demand: what buyers wanted at this price beyond what the company had to sell.
            const supply = c.output + 1e-9, excess = (c.wanted - c.output) / supply;
            const move = clamp(P.price_eta * excess, -P.price_step, P.price_step);
            // Unsold stock pushes the price down too: inventory beyond one period's output is excess supply.
            const stock = c.inventory > c.output ? -P.price_eta * Math.min(1, (c.inventory - c.output) / supply) : 0;
            c.price = Math.max(0.05, c.price * (1 + move + clamp(stock, -P.price_step, 0)));
        }
        S.lastPriceIndex = S.priceIndex;
        S.priceIndex = priceIndex();
    }
    function payDividends() {
        for (const c of S.companies) {
            const spare = c.cash - P.buffer;
            if (spare <= 0 || !c.owners.length)
                continue;
            const total = spare * P.payout;
            for (const o of c.owners)
                S.flow.dividends += payTaxed(c, o.who, total * o.w, 'dividend');
        }
    }
    function transfer() {
        // New money first: the government issues it, and pays it out with the rest of its cash.
        if (P.money_growth) {
            const m = P.money_growth * (S.actors.reduce((s, a) => s + a.cash, 0) + S.foreign.cash);
            S.gov.cash += m;
            S.flow.issued += m;
        }
        const total = S.gov.cash * S.transferShare * (1 - P.gov_buy), each = S.people.length ? total / S.people.length : 0;
        for (const p of S.people) {
            const m = pay(S.gov, p, each, 'transfer');
            p.income += m;
            S.flow.transfers += m;
        }
    }
    function hire() {
        const unemployed = S.people.filter(p => !p.employer);
        // A vacancy: a company that sold all it made and can pay one more wage for a few steps, or one a principal told to hire.
        const open = [];
        for (const c of S.companies) {
            const want = c.override.hire ?? ((c.inventory < 0.25 * c.output || !c.employees.length) && c.cash > 3 * c.wage * (c.employees.length + 1) ? 1 : 0);
            for (let k = 0; k < want; k++)
                open.push(c);
            for (let k = 0; k < (c.override.fire ?? 0) && c.employees.length; k++) {
                const w = c.employees.pop();
                w.employer = null;
                w.contract = null;
            }
            delete c.override.hire;
            delete c.override.fire;
        }
        S.vacancies = open.length;
        if (!unemployed.length || !open.length)
            return;
        const m = Math.min(unemployed.length, open.length, Math.floor(P.match * Math.sqrt(unemployed.length * open.length) + r()));
        for (let k = 0; k < m; k++) {
            const i = Math.floor(r() * unemployed.length), j = Math.floor(r() * open.length);
            const w = unemployed.splice(i, 1)[0], c = open.splice(j, 1)[0];
            w.employer = c;
            c.employees.push(w);
        }
    }
    const dist = (a, b) => Math.sqrt(a.reduce((s, v, k) => s + (v - b[k]) ** 2, 0));
    function influence() {
        const E = S.influence;
        if (!E.length)
            return;
        const meetings = Math.round(P.meetings * S.actors.length);
        for (let k = 0; k < meetings; k++) {
            const [a, b] = E[Math.floor(r() * E.length)];
            if (dist(a.x, b.x) < P.epsilon) {
                const xa = [...a.x];
                for (let d = 0; d < dims; d++) {
                    if (a.override.stance === undefined && a.kind !== 'government')
                        a.x[d] += P.mu_op * (b.x[d] - a.x[d]);
                    if (b.override.stance === undefined && b.kind !== 'government')
                        b.x[d] += P.mu_op * (xa[d] - b.x[d]);
                }
            }
        }
    }
    function drift() {
        const ranked = [...S.people].sort((a, b) => a.cash - b.cash || a.i - b.i), n = ranked.length;
        ranked.forEach((p, k) => { p.rank = n > 1 ? k / (n - 1) : 0.5; });
        for (const a of S.actors) {
            if (a.kind === 'government')
                continue;
            if (a.override.stance !== undefined) {
                a.x = [...a.override.stance];
                continue;
            }
            for (let d = 0; d < dims; d++) {
                // Axis 0 is economic: + favours redistribution. A person's interest is its wealth rank; others drift to 0.
                const target = d === 0 && a.kind === 'person' ? P.interest * (1 - 2 * a.rank) : 0;
                a.x[d] = clamp(a.x[d] + P.drift * (target - a.x[d]) + P.noise * gauss(), -1, 1);
            }
        }
    }
    function elect() {
        const votes = new Map(S.orgs.map(o => [o, 0])), voters = new Map(S.orgs.map(o => [o, []]));
        // A coalition agreed for this election: the persons who pledged vote for its nearest member.
        const pact = S.pact;
        S.pact = null;
        for (const p of S.people) {
            let best = null, bd = Infinity;
            for (const o of pact?.voters.includes(p) ? pact.members : S.orgs) {
                const d = dist(p.x, o.x);
                if (d < bd) {
                    bd = d;
                    best = o;
                }
            }
            p.vote = best;
            // A vote counts the households its person stands for.
            votes.set(best, votes.get(best) + p.weight);
            voters.get(best).push(p);
        }
        // The minimal connected winning coalition: parties in order along the economic axis, the contiguous run with
        // a majority whose span on that axis is smallest (ties: more votes, then the earlier run).
        const order = [...S.orgs].filter(o => votes.get(o) > 0).sort((a, b) => a.x[0] - b.x[0] || a.i - b.i);
        const total = S.people.reduce((s, p) => s + p.weight, 0);
        let best = null;
        for (let i = 0; i < order.length; i++) {
            let v = 0;
            for (let j = i; j < order.length; j++) {
                v += votes.get(order[j]);
                if (v * 2 > total) {
                    const span = order[j].x[0] - order[i].x[0];
                    if (!best || span < best.span - 1e-12 || (Math.abs(span - best.span) <= 1e-12 && v > best.v))
                        best = { span, v, members: order.slice(i, j + 1) };
                    break;
                }
            }
        }
        // An agreed coalition with a majority governs at its agreed policy, in place of the minimal connected one.
        const pactVotes = pact ? pact.members.reduce((s, o) => s + votes.get(o), 0) : 0;
        if (pact && pactVotes * 2 > total)
            best = { v: pactVotes, members: [...pact.members].sort((a, b) => a.x[0] - b.x[0] || a.i - b.i), policy: pact.policy };
        if (!best)
            return;
        S.coalition = best.members;
        S.coalitionShare = best.v / total;
        S.policy = best.policy ? [...best.policy] : new Array(dims).fill(0).map((_, d) => best.members.reduce((s, o) => s + o.x[d] * votes.get(o), 0) / best.v);
        S.tax = P.tax_min + (P.tax_max - P.tax_min) * (S.policy[0] + 1) / 2;
        S.elections++;
        for (const o of S.orgs) {
            const vs = voters.get(o);
            if (!vs.length || o.override.platform !== undefined)
                continue;
            const w = vs.reduce((s, p) => s + p.weight, 0);
            for (let d = 0; d < dims; d++) {
                const mean = vs.reduce((s, p) => s + p.weight * p.x[d], 0) / w;
                o.x[d] = clamp(o.x[d] + P.platform_pull * (mean - o.x[d]), -1, 1);
            }
        }
    }
    // A scheduled change. A new tax band moves the rate the last election set to the same place in the band.
    function setParams(p) {
        const band = P.tax_max - P.tax_min, at = band > 0 ? (S.tax - P.tax_min) / band : 0.5;
        Object.assign(P, p);
        if ('tax_min' in p || 'tax_max' in p)
            S.tax = S.elections ? P.tax_min + (P.tax_max - P.tax_min) * at : P.tax_rate;
        if ('transfer_share' in p)
            S.transferShare = P.transfer_share;
    }
    function applyActs() {
        S.acts = pending.length;
        for (const { actor, action, value } of pending) {
            const a = S.byId.get(actor);
            if (action === 'set_price')
                a.override.price = value;
            else if (action === 'set_wage')
                a.override.wage = value;
            else if (action === 'hire')
                a.override.hire = value;
            else if (action === 'fire')
                a.override.fire = value;
            else if (action === 'invest')
                a.override.invest = value;
            else if (action === 'set_platform') {
                a.override.platform = value;
                a.x = [...value];
            }
            else if (action === 'set_transfer_share')
                S.transferShare = value;
            else if (action === 'set_stance')
                a.override.stance = value;
            else if (action === 'contract')
                employ(a, S.byId.get(value.person), value.wage, value.steps);
            else if (action === 'supply')
                S.supply.push({ buyer: a, seller: S.byId.get(value.seller), price: value.price, quantity: value.quantity, until: S.step + value.steps });
            else if (action === 'merge')
                merge(a, S.byId.get(value.target), value.price);
            else if (action === 'coalition')
                S.pact = { members: value.members.map(id => S.byId.get(id)), voters: value.voters.map(id => S.byId.get(id)), policy: [...value.policy] };
        }
        pending = [];
    }
    // A contract: the person leaves the employer it has for this company, at the agreed wage until `steps` have passed.
    function employ(c, p, wage, steps) {
        if (c.merged)
            return;
        if (p.employer !== c) {
            if (p.employer)
                p.employer.employees.splice(p.employer.employees.indexOf(p), 1);
            p.employer = c;
            c.employees.push(p);
        }
        p.contract = { company: c, wage, until: S.step + steps };
    }
    // A merger: the price goes to the target's owners by their shares (to the target itself if it has none), then its
    // cash, capital, stock, employees and contracts are the buyer's; it leaves the market and its acts are refused.
    function merge(a, t, price) {
        if (a.merged || t.merged)
            return;
        const m = Math.min(price, a.cash);
        if (t.owners.length)
            for (const o of t.owners)
                pay(a, o.who, m * o.w, 'merger');
        else
            pay(a, t, m, 'merger');
        pay(t, a, t.cash);
        a.capital += t.capital;
        a.inventory += t.inventory;
        t.capital = t.inventory = t.output = 0;
        for (const e of t.employees) {
            e.employer = a;
            a.employees.push(e);
            if (e.contract?.company === t)
                e.contract.company = a;
        }
        t.employees = [];
        t.owners = [];
        t.merged = a.id;
        S.companies = S.companies.filter(c => c !== t);
        S.supply = S.supply.filter(s => s.buyer !== t && s.seller !== t);
    }
    function step() {
        for (const k of Object.keys(S.flow))
            S.flow[k] = 0;
        ledger = new Map();
        // What each actor spends or invests out of is what it earned in the step before.
        for (const a of S.actors) {
            a.earned = a.income;
            a.surplus = a.revenue - a.wagesPaid;
            a.income = a.revenue = a.wagesPaid = 0;
        }
        while (next < schedule.length && schedule[next].step <= S.step)
            setParams(schedule[next++].params);
        // A contract ends after its steps: the person stays, at the company's wage.
        for (const p of S.people)
            if (p.contract && S.step >= p.contract.until)
                p.contract = null;
        if (S.supply.length)
            S.supply = S.supply.filter(s => S.step < s.until);
        applyActs();
        produce();
        payWages();
        deliver();
        // Companies buy their capital before households shop, so investment is not crowded out by the order of the step.
        invest();
        consume();
        adjustPrices();
        payDividends();
        transfer();
        hire();
        influence();
        drift();
        S.step++;
        if (P.election_every > 0 && S.step % P.election_every === 0)
            elect();
    }
    function values() {
        const sum = list => list.reduce((s, a) => s + a.cash, 0);
        // Population aggregates weigh each person by the households it stands for (1 without a household layer).
        const people = S.people, W = people.reduce((s, p) => s + p.weight, 0) || 1;
        const mean = d => people.reduce((s, p) => s + p.weight * p.x[d], 0) / W;
        const m0 = mean(0);
        const sorted = people.map(p => p.x[0]).sort((a, b) => a - b);
        let clusters = sorted.length ? 1 : 0;
        for (let k = 1; k < sorted.length; k++)
            if (sorted[k] - sorted[k - 1] > P.epsilon / 2)
                clusters++;
        const employed = people.filter(p => p.employer).length, employedW = people.reduce((s, p) => s + (p.employer ? p.weight : 0), 0);
        const v = {
            money_total: sum(S.actors) + S.foreign.cash, money_foreign: S.foreign.cash, money_people: sum(people), money_companies: sum(S.companies), money_orgs: sum(S.orgs), money_government: S.gov.cash,
            ...S.flow,
            price_index: S.priceIndex, inflation: S.lastPriceIndex ? S.priceIndex / S.lastPriceIndex - 1 : 0,
            employment: employed, unemployment: people.length ? 1 - employedW / W : 0, vacancies: S.vacancies,
            capital: S.companies.reduce((s, c) => s + c.capital, 0), households: people.reduce((s, p) => s + p.weight, 0),
            gini: gini(people.map(p => p.cash)), polarization: people.reduce((s, p) => s + p.weight * (p.x[0] - m0) ** 2, 0) / W,
            clusters, tax_rate: S.tax, transfer_share: S.transferShare, coalition_share: S.coalitionShare, coalition_size: S.coalition.length,
            elections: S.elections, acts: S.acts
        };
        for (let d = 0; d < dims; d++) {
            v[`opinion_${d}`] = mean(d);
            v[`policy_${d}`] = S.policy[d];
        }
        for (const s of sectors) {
            v[`price_${s}`] = S.sectorPrice[s];
            v[`output_${s}`] = S.sectorOutput[s];
        }
        return names.map(k => v[k]);
    }
    // An agreement's act, held to the bounds a principal's act is held to; → the value, only its own fields.
    function admitAgreement(a, action, v) {
        if (!v || typeof v !== 'object' || Array.isArray(v))
            throw Error(`${action} takes an object of its terms`);
        const actor = (id, kind, what) => { const x = S.byId.get(id); if (!x || x.kind !== kind || x === a) throw Error(`${action}: ${what} names another ${kind}`); if (x.merged) throw Error(`${action}: ${id} merged into ${x.merged}`); return x; };
        const steps = x => { if (!(Number.isInteger(x) && x >= 1 && x <= CONTRACT_STEPS)) throw Error(`${action}: steps is a whole number from 1 to ${CONTRACT_STEPS}`); return x; };
        const near = (x, now, what) => { if (!(finite(x) && x > 0)) throw Error(`${action}: ${what} is a positive number`); if (x > now * 1.5 || x < now * 0.5) throw Error(`${action}: ${what} ${x} is more than half away from ${now.toFixed(4)}`); return x; };
        if (action === 'contract') {
            const p = actor(v.person, 'person', 'person');
            return { person: p.id, wage: near(v.wage, a.wage, 'wage'), steps: steps(v.steps) };
        }
        if (action === 'supply') {
            const s = actor(v.seller, 'company', 'seller');
            if (s.sector !== 'industry')
                throw Error(`supply: ${s.id} is not of the industry sector, which sells capital`);
            if (!(finite(v.quantity) && v.quantity > 0 && v.quantity <= 1000))
                throw Error('supply: quantity is a positive number a step, at most 1000');
            return { seller: s.id, price: near(v.price, s.price, 'price'), quantity: v.quantity, steps: steps(v.steps) };
        }
        if (action === 'merge') {
            const t = actor(v.target, 'company', 'target');
            if (t.sector !== a.sector)
                throw Error(`merge: ${t.id} is of the ${t.sector} sector, not ${a.sector}`);
            if (!(finite(v.price) && v.price >= 0 && v.price <= a.cash))
                throw Error(`merge: price is a number from 0 to the buyer's cash, ${a.cash.toFixed(4)}`);
            return { target: t.id, price: v.price };
        }
        // coalition
        const ids = list => Array.isArray(list) ? list : [];
        const members = ids(v.members), voters = ids(v.voters);
        if (!members.includes(a.id))
            throw Error('coalition: members name the organisation that gives the act');
        if (new Set([...members, ...voters]).size !== members.length + voters.length || members.length + voters.length < 2)
            throw Error('coalition: two or more parties, each named once');
        for (const id of members)
            if (S.byId.get(id)?.kind !== 'org')
                throw Error(`coalition: member ${id} is not an organisation`);
        for (const id of voters)
            if (S.byId.get(id)?.kind !== 'person')
                throw Error(`coalition: voter ${id} is not a person`);
        const policy = v.policy;
        if (!(Array.isArray(policy) && policy.length === dims && policy.every(x => finite(x) && x >= -1 && x <= 1)))
            throw Error(`coalition: policy is ${dims} numbers from -1 to 1`);
        for (const id of members)
            if (dist(policy, S.byId.get(id).x) > 0.3)
                throw Error(`coalition: the policy is more than 0.3 from ${id}'s platform`);
        return { members: [...members], voters: [...voters], policy: [...policy] };
    }
    function act(cmd) {
        const a = S.byId.get(cmd.actor);
        if (!a)
            throw Error(`no actor ${cmd.actor}`);
        if (a.merged)
            throw Error(`${a.id} merged into ${a.merged}; it no longer acts`);
        const allowed = [...SOCIETY_ACTS[a.kind], ...(SOCIETY_AGREEMENTS[a.kind] ?? [])];
        if (!allowed.includes(cmd.action))
            throw Error(`a ${a.kind} may ${allowed.join(', ')}; not ${cmd.action}`);
        let value = cmd.value;
        if (SOCIETY_AGREEMENTS[a.kind]?.includes(cmd.action)) {
            if (typeof cmd.negotiation !== 'string' || !cmd.negotiation)
                throw Error(`${cmd.action} is an agreement: it names the negotiation it closes`);
            pending.push({ actor: a.id, action: cmd.action, value: admitAgreement(a, cmd.action, value) });
            return;
        }
        if (['set_price', 'set_wage'].includes(cmd.action)) {
            const now = cmd.action === 'set_price' ? a.price : a.wage;
            if (!(finite(value) && value > 0))
                throw Error(`${cmd.action} takes a positive number`);
            // A step is bounded, as the classical rule is: a decider moves a price at most half of it at once.
            if (value > now * 1.5 || value < now * 0.5)
                throw Error(`${cmd.action} ${value} is more than half away from ${now.toFixed(4)}`);
        }
        else if (['hire', 'fire'].includes(cmd.action)) {
            if (!(Number.isInteger(value) && value >= 0 && value <= 5))
                throw Error(`${cmd.action} takes a whole number from 0 to 5`);
        }
        else if (['invest', 'set_transfer_share'].includes(cmd.action)) {
            if (!(finite(value) && value >= 0 && value <= 1))
                throw Error(`${cmd.action} takes a share from 0 to 1`);
        }
        else if (!(Array.isArray(value) && value.length === dims && value.every(v => finite(v) && v >= -1 && v <= 1)))
            throw Error(`${cmd.action} takes ${dims} numbers from -1 to 1`);
        else if (cmd.action === 'set_platform' && dist(value, a.x) > 0.3)
            throw Error(`set_platform moves a platform at most 0.3 at once`);
        pending.push({ actor: a.id, action: cmd.action, value: Array.isArray(value) ? [...value] : value });
    }
    /** What one actor sees: its own state, its relations and the public aggregates (layer 2's first-person view). */
    function view(id) {
        const a = S.byId.get(id);
        if (!a)
            throw Error(`no actor ${id}`);
        const now = values(), pub = Object.fromEntries(names.map((k, i) => [k, now[i]]).filter(([k]) => !k.startsWith('money_') || k === 'money_government'));
        const own = { id: a.id, kind: a.kind, cash: a.cash, x: a.x };
        if (a.kind === 'company')
            Object.assign(own, { sector: a.sector, price: a.price, wage: a.wage, capital: a.capital, inventory: a.inventory, output: a.output, sold: a.sold, employees: a.employees.length, sector_price: S.sectorPrice[a.sector], rivals: S.companies.filter(c => c.sector === a.sector && c !== a).length });
        if (a.kind === 'org')
            Object.assign(own, { in_coalition: S.coalition.includes(a), voters: S.people.filter(p => p.vote === a).length });
        if (a.kind === 'person')
            Object.assign(own, { employed: !!a.employer, ...(a.employer ? { employer: a.employer.id, wage: dueWage(a.employer, a) } : {}), ...(a.contract ? { contract_until: a.contract.until } : {}) });
        return { step: S.step, actor: own, public: pub, may: SOCIETY_ACTS[a.kind] };
    }
    reset();
    return {
        names,
        step() { step(); },
        write(vars, slots) { const v = values(); slots.forEach((s, i) => { vars[s] = v[i]; }); },
        reset,
        act,
        view,
        set(params) {
            for (const [k, v] of Object.entries(params))
                if (!PARAM_NAMES.includes(k) || !finite(v))
                    throw Error(`set: ${k} is a number of a parameter of the society model`);
            setParams(params);
        },
        snapshot: () => ({ S: structuredClone(S), P: { ...P }, pending: structuredClone(pending), next, draws }),
        restore(state) {
            S = structuredClone(state.S);
            P = { ...state.P };
            pending = structuredClone(state.pending);
            next = state.next;
            seedRng(state.draws);
        },
        /**
         * Every actor's state, and the rest of the world's account last, for the conservation check and a viewer: its
         * cash, ideology, employer and weight; a company's sector, price, wage, capital, inventory, output and
         * employees; an organisation's place in the coalition.
         */
        actors: () => [...S.actors.map(a => ({
            id: a.id, kind: a.kind, cash: a.cash, x: [...a.x], employer: a.employer?.id ?? null, weight: a.weight,
            ...(a.kind === 'company' ? { sector: a.sector, price: a.price, wage: a.wage, capital: a.capital, inventory: a.inventory, output: a.output, employees: a.employees.length, ...(a.merged ? { merged_into: a.merged } : {}) } : {}),
            ...(a.kind === 'org' ? { in_coalition: S.coalition.includes(a) } : {})
        })), { id: FOREIGN, kind: FOREIGN, cash: S.foreign.cash }],
        /**
         * The relations now, each `{ kind, from, to, weight }`: what holds (`employs` a company's contract with a person,
         * weight its wage; `owns` a person's share of a company; `votes` a person's vote at the last election, weight the
         * households it stands for; `influences`, weight the ties declared) and, with `flows`, the money each pair moved
         * in the last step (`trade` a purchase, the rest of the world on either side; `wage`, `dividend` gross of tax;
         * `tax`; `transfer`). Sorted by kind, then from, then to, so two reads of one state list it alike.
         */
        relations() {
            const out = new Map(), add = (kind, from, to, w) => { const k = `${kind}\u0000${from}\u0000${to}`; out.set(k, { kind, from, to, weight: (out.get(k)?.weight ?? 0) + w }); };
            for (const c of S.companies) {
                for (const e of c.employees)
                    add('employs', c.id, e.id, dueWage(c, e));
                for (const o of c.owners)
                    add('owns', o.who.id, c.id, o.w);
            }
            for (const p of S.people)
                if (p.vote)
                    add('votes', p.id, p.vote.id, p.weight);
            for (const [a, b] of S.influence)
                add('influences', a.id, b.id, 1);
            for (const [k, m] of ledger) {
                const [kind, from, to] = k.split('\u0000');
                add(kind, from, to, m);
            }
            return [...out.values()].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
        },
        get steps() { return S.step; }
    };
}
