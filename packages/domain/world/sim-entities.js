/**
 * Entities, relations and the economic systems of the simulation format (docs/formats.md § simulations, "entities").
 *
 * Geoeconomics is not a second runtime: it is three more parts of the one `.sim.json`. The one engine steps them, and
 * the one run records them.
 *
 *   entities    the actors and places of a model — states, firms, markets, households, banks, blocs, regions, … (the
 *               entity types below, after ~/Documents/world-model's ontology). Each is a node with its own state
 *               (named numbers), its own model (`update`: how its state moves, as equations) and its own
 *               FIRST-PERSON VIEW: `sees` lists the names of the scene it observes, and everything it computes —
 *               its updates and its predictions — may read only those names and its own state. `predicts` is what it
 *               forecasts for the next step (an equation over its view, or a model: persistence, trend, ewma). The
 *               engine records every prediction and, a step later, its error, in the run's frames.
 *   relations   directed edges between entities: `kind` (trade, supplies, rivalry, member_of …), `from`, `to`, and a
 *               `rate` (a flow per period, an interindustry delivery, an interaction weight).
 *   systems     three kinds read the entities and relations of one kind:
 *                 ledger    a conserved stock-and-flow ledger (dS/dt = inflow − outflow, a restriction withholding a share
 *                           of an entity's outbound flows; flows to or from a `boundary` entity go in its ledger,
 *                           so Σ stocks + Σ ledgers stays conserved to round-off)
 *                 leontief  the open static Leontief model: x = (I − A)⁻¹ f, summed as a Neumann series; a
 *                           requirements calculation, not a forecast; refuses (throws) when ρ(A) ≥ 1
 *                 game      the linear-quadratic network game's interior Nash equilibrium x* = (I − λG)⁻¹ a
 *                           (Ballester, Calvó-Armengol & Zenou 2006); refuses when λ·ρ(G) ≥ 1
 *               They couple through entity state and the one expression language: a ledger reads each entity's
 *               `restriction`, a leontief its `final_demand`, `total_output` (declared) and `restriction`, a game its
 *               `stake`; an entity's `update` equations write those from what it sees (a game's effort, a ledger's
 *               supply loss …).
 *
 * The three kernels are the geoeconomics applet's old solvers (flow ledger, Leontief, network game), moved here whole:
 * the same arithmetic, the same refusals. What they compute is structural (an accounting identity, a requirements
 * calculation, a fixed point of declared payoffs), never a calibrated forecast of anything.
 *
 * Pure: no DOM, no files, no engine (readTables reads through the function its caller gives).
 */
import { csvRows } from './sources/text.js';
import { sha256Parts } from './sha256.js';

const finite = x => typeof x === 'number' && Number.isFinite(x);
/** An entity id: an equation must be able to name it, so no hyphen (it would read as a minus). */
export const ENTITY_ID = /^[a-z][a-z0-9_]{0,47}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const KIND = /^[a-z][a-z0-9_-]{0,47}$/;

/**
 * The entity types, each with its parent (after world-model's `ontology.py` PARENTS, cut to what an economic or
 * geopolitical model names). `isA(type, parent)` walks it.
 */
export const ENTITY_TYPES = Object.freeze({
    entity: null,
    agent: 'entity', person: 'agent', household: 'agent', organization: 'agent',
    firm: 'organization', bank: 'firm', fund: 'organization', institution: 'organization',
    government: 'institution', 'central-bank': 'institution', agency: 'institution',
    state: 'agent', bloc: 'agent',
    market: 'entity', sector: 'entity', commodity: 'entity', product: 'entity',
    location: 'entity', region: 'location', city: 'location', port: 'location', chokepoint: 'location', facility: 'location'
});
export function isA(type, parent) {
    for (let t = type; t; t = ENTITY_TYPES[t])
        if (t === parent)
            return true;
    return false;
}
/** The economic system kinds this module adds to the format's `systems`. */
export const ECONOMIC_SYSTEMS = Object.freeze(['ledger', 'leontief', 'game']);
/** Prediction models an entity may name instead of an equation. */
export const PREDICTORS = Object.freeze(['persistence', 'trend', 'ewma']);
/** What each economic system records per member entity (then its totals). */
export const ECONOMIC_QUANTITIES = Object.freeze({
    ledger: ['stock', 'inflow', 'outflow', 'withheld', 'supply_loss'],
    leontief: ['output', 'demand', 'share'],
    game: ['effort', 'stake']
});
/** The one quantity of each kind worth drawing on a map. */
export const HEADLINE = Object.freeze({ ledger: 'inflow', leontief: 'output', game: 'effort' });
/** What an economic system's numbers mean: carried with every surface that shows them, so none reads as a forecast. */
export const SEMANTICS = Object.freeze({ ledger: 'structural-accounting-identity', leontief: 'structural-leontief-requirements', game: 'structural-equilibrium-of-declared-payoffs' });

const isNum = x => finite(x) || (typeof x === 'string' && /^\$[A-Za-z_]\w*$/.test(x));
const isExpr = x => finite(x) || (typeof x === 'string' && x.trim() !== '');
const unknown = (obj, allowed, where) => { for (const k of Object.keys(obj))
    if (!allowed.includes(k))
        throw Error(`${where}: unknown field ${k}`); };

/**
 * Validate `entities` and `relations` (called by world/sim.js validateSim, which owns the namespace). `claim(id, what)`
 * reserves an id in the scene's one namespace. Returns the entity map.
 */
export function validateEntities(s, claim) {
    const entities = new Map();
    if (s.entities !== undefined && !Array.isArray(s.entities))
        throw Error('simulation: entities is a list');
    for (const e of s.entities ?? []) {
        if (!e || typeof e !== 'object')
            throw Error('entity: an object');
        if (!ENTITY_ID.test(e.id ?? ''))
            throw Error(`entity ${e.id}: an id is lower-case letters, digits and underscores, starting with a letter (an equation names it)`);
        claim(e.id, 'entity', ENTITY_ID);
        const where = `entity ${e.id}`;
        unknown(e, ['id', 'type', 'label', 'at', 'boundary', 'path', 'state', 'update', 'sees', 'predicts'], where);
        if (!(e.type in ENTITY_TYPES))
            throw Error(`${where}: type must be one of ${Object.keys(ENTITY_TYPES).join(', ')}`);
        if (e.label !== undefined && typeof e.label !== 'string')
            throw Error(`${where}: label is text`);
        if (e.path !== undefined && typeof e.path !== 'string')
            throw Error(`${where}: path is a project path`);
        if (e.at !== undefined && !(Array.isArray(e.at) && e.at.length === 2 && finite(e.at[0]) && finite(e.at[1]) && Math.abs(e.at[0]) <= 90 && Math.abs(e.at[1]) <= 180))
            throw Error(`${where}: at is [latitude, longitude] in degrees`);
        if (e.boundary !== undefined && typeof e.boundary !== 'boolean')
            throw Error(`${where}: boundary is true or false`);
        const state = e.state ?? {};
        if (typeof state !== 'object' || Array.isArray(state))
            throw Error(`${where}: state is { name: number }`);
        for (const [k, v] of Object.entries(state))
            if (!NAME.test(k) || !isNum(v))
                throw Error(`${where}: state.${k} must be a number (a plain name)`);
        for (const [k, v] of Object.entries(e.update ?? {})) {
            if (!(k in state))
                throw Error(`${where}: update.${k} names no state variable of this entity`);
            if (!isExpr(v))
                throw Error(`${where}: update.${k} is a number or an equation`);
        }
        if (e.sees !== undefined && !(Array.isArray(e.sees) && e.sees.every(n => typeof n === 'string' && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(n)) && new Set(e.sees).size === e.sees.length))
            throw Error(`${where}: sees is a list of distinct names of the scene (us.stock, oil.us.inflow, t …)`);
        for (const [target, p] of Object.entries(e.predicts ?? {})) {
            if (!(e.sees ?? []).includes(target) && !(target in state) && !(target.startsWith(e.id + '.') && target.slice(e.id.length + 1) in state))
                throw Error(`${where}: predicts ${target}, which it does not see (add it to sees)`);
            if (typeof p === 'string' || finite(p)) {
                if (!isExpr(p))
                    throw Error(`${where}: predicts.${target} is an equation or a model`);
            }
            else if (p && typeof p === 'object') {
                unknown(p, ['model', 'alpha'], `${where} predicts.${target}`);
                if (!PREDICTORS.includes(p.model))
                    throw Error(`${where}: predicts.${target}.model must be one of ${PREDICTORS.join(', ')}`);
                if (p.alpha !== undefined && !(p.model === 'ewma' && finite(p.alpha) && p.alpha > 0 && p.alpha <= 1))
                    throw Error(`${where}: predicts.${target}.alpha (0 < alpha <= 1) belongs to an ewma`);
            }
            else
                throw Error(`${where}: predicts.${target} is an equation or a model`);
        }
        entities.set(e.id, e);
    }
    if (s.relations !== undefined && !Array.isArray(s.relations))
        throw Error('simulation: relations is a list');
    for (const [i, r] of (s.relations ?? []).entries()) {
        const where = `relation ${i + 1}`;
        if (!r || typeof r !== 'object')
            throw Error(`${where}: an object`);
        unknown(r, ['kind', 'from', 'to', 'rate', 'label'], where);
        if (!KIND.test(r.kind ?? ''))
            throw Error(`${where}: kind is a lower-case name (trade, supplies, rivalry …)`);
        for (const k of ['from', 'to'])
            if (!entities.has(r[k]))
                throw Error(`${where}: ${k} must name an entity`);
        if (r.rate !== undefined && (!isNum(r.rate) || (finite(r.rate) && r.rate < 0)))
            throw Error(`${where}: rate must be a non-negative number`);
        if (r.label !== undefined && typeof r.label !== 'string')
            throw Error(`${where}: label is text`);
    }
    return entities;
}

/**
 * The names an entity's equations may read — its first-person view: its own state (bare, or `<id>.<name>`), what it
 * `sees`, `t`, and the scene's parameters. The validator refuses any other name and says which.
 */
export function entityView(e) {
    const own = Object.keys(e.state ?? {});
    return { own, names: new Set([...own.map(k => `${e.id}.${k}`), ...(e.sees ?? []), 't']) };
}

/** The member entities and boundary entities of an economic system, and the relations it reads. */
export function economyMembers(y, scene) {
    const ents = new Map((scene.entities ?? []).map(e => [e.id, e]));
    const rels = (scene.relations ?? []).filter(r => r.kind === y.relations);
    const boundary = new Set(), members = [];
    const seen = new Set();
    const add = id => { if (!seen.has(id)) {
        seen.add(id);
        members.push(id);
    } };
    if (y.entities)
        for (const id of y.entities)
            add(id);
    for (const r of rels)
        for (const id of [r.from, r.to]) {
            if (ents.get(id)?.boundary)
                boundary.add(id);
            else if (!y.entities)
                add(id);
        }
    return { members, boundary: [...boundary], relations: rels };
}

/** Validate an economic system against the scene's entities and relations. */
export function validateEconomy(y, scene, entities) {
    const where = `system ${y.id}`;
    const common = ['id', 'kind', 'relations', 'entities', 'unit', 'record'];
    if (y.kind === 'ledger')
        unknown(y, [...common, 'period', 'table'], where);
    else if (y.kind === 'leontief')
        unknown(y, [...common, 'tolerance', 'max_rounds', 'table'], where);
    else
        unknown(y, [...common, 'complementarity', 'tolerance', 'max_rounds'], where);
    if (!KIND.test(y.relations ?? ''))
        throw Error(`${where}: relations names the kind of relation it reads (trade, supplies …)`);
    if (y.table !== undefined)
        (y.kind !== 'ledger' ? validateTable : y.table?.flows !== undefined ? validateFlowTable : validateStockTable)(y, where, entities);
    // A table's relations are written when its files are read (withTables); before that the system has none.
    if (!(y.table && !y.table.read) && !(scene.relations ?? []).some(r => r.kind === y.relations))
        throw Error(`${where}: no relation is of kind ${y.relations}`);
    if (y.unit !== undefined && typeof y.unit !== 'string')
        throw Error(`${where}: unit is text (what its stocks and rates are counted in)`);
    if (y.entities !== undefined) {
        if (!(Array.isArray(y.entities) && y.entities.length && new Set(y.entities).size === y.entities.length))
            throw Error(`${where}: entities is a list of distinct entity ids`);
        for (const id of y.entities) {
            if (!entities.has(id))
                throw Error(`${where}: entities names ${id}, which is not an entity`);
            if (entities.get(id).boundary)
                throw Error(`${where}: ${id} is a boundary (outside the model); it is not a member`);
        }
        // An endpoint that is neither a member nor a boundary is a topology error, never a silent "rest of the world".
        // Otherwise a mistyped id would balance the ledger around a country that does not exist.
        for (const r of scene.relations.filter(r => r.kind === y.relations))
            for (const id of [r.from, r.to])
                if (!y.entities.includes(id) && !entities.get(id).boundary)
                    throw Error(`${where}: relation ${r.from} -> ${r.to} names ${id}, which is neither a member of this system nor a boundary entity`);
    }
    if (y.kind === 'ledger' && y.period !== undefined && !(isNum(y.period) && (!finite(y.period) || y.period > 0)))
        throw Error(`${where}: period (engine seconds in one rate period) must be positive`);
    if (y.kind === 'game' && !isNum(y.complementarity))
        throw Error(`${where}: complementarity (lambda) is required and has no default: a default would be an invented behavioural parameter`);
    if (y.tolerance !== undefined && !(isNum(y.tolerance) && (!finite(y.tolerance) || y.tolerance > 0)))
        throw Error(`${where}: tolerance must be positive`);
    if (y.max_rounds !== undefined && !(Number.isInteger(y.max_rounds) && y.max_rounds >= 1 && y.max_rounds <= 100000))
        throw Error(`${where}: max_rounds must be an integer from 1 to 100000`);
}

/** A leontief system's `table`: the use and make flow files by ref, a year, a level, and what a read stamped on it. */
function validateTable(y, where) {
    const t = y.table;
    if (!t || typeof t !== 'object' || Array.isArray(t))
        throw Error(`${where}: table is { use, make } (refs of the use and make flow files)`);
    unknown(t, ['use', 'make', 'period', 'level', 'read'], `${where} table`);
    for (const k of ['use', 'make'])
        if (typeof t[k] !== 'string' || !t[k].trim())
            throw Error(`${where}: table.${k} is the ref of a flow file (flows/input-output/bea-${k}.csv)`);
    if (t.period !== undefined && !/^\d{4}$/.test(String(t.period)))
        throw Error(`${where}: table.period is a year`);
    if (t.level !== undefined && !['summary', 'sector', 'detail'].includes(t.level))
        throw Error(`${where}: table.level is summary, sector or detail`);
    if (t.read !== undefined && !(t.read && typeof t.read === 'object' && /^\d{4}$/.test(String(t.read.period)) && ['use', 'make'].every(k => typeof t.read[k]?.sha256 === 'string')))
        throw Error(`${where}: table.read is what a read of the files stamps (withTables), never written by hand`);
}

/**
 * A ledger's `table`: a series file of year-end stocks by ref (`statistics/<topic>/<scheme>/<series>.csv`), the boundary
 * entity its net changes come from and go to, a year, and what a read stamped on it.
 */
function validateStockTable(y, where, entities) {
    const t = y.table;
    if (!t || typeof t !== 'object' || Array.isArray(t))
        throw Error(`${where}: table is { stocks, boundary } (the ref of a series file of stocks, and a boundary entity)`);
    unknown(t, ['stocks', 'boundary', 'period', 'read'], `${where} table`);
    if (typeof t.stocks !== 'string' || !t.stocks.trim())
        throw Error(`${where}: table.stocks is the ref of a series file (statistics/population/unhcr/refugees-by-asylum.csv)`);
    if (!entities.get(t.boundary)?.boundary)
        throw Error(`${where}: table.boundary names a boundary entity (where a year's net change comes from and goes to)`);
    if (t.period !== undefined && !/^\d{4}$/.test(String(t.period)))
        throw Error(`${where}: table.period is a year`);
    if (!t.read && y.entities !== undefined)
        throw Error(`${where}: its members are its table's subjects; the world names none (entities)`);
    if (t.read !== undefined && !(t.read && typeof t.read === 'object' && /^\d{4}$/.test(String(t.read.period)) && /^\d{4}$/.test(String(t.read.from)) && typeof t.read.stocks?.sha256 === 'string'))
        throw Error(`${where}: table.read is what a read of the file stamps (withTables), never written by hand`);
}

/**
 * A ledger's flow `table`: a flow file by ref (`flows/<kind>/<dataset>.csv`, statistics.js FLOW_COLUMNS), the boundary
 * entity its flows with everyone else come from and go to, which of the world's entities each of the file's ends is
 * (`members`: an entity id → one id of the file, or several, as a bloc), the rows it reads (`select`: a dimension →
 * its value, `{ hs2: "27" }`), its metric when the file has several, a period, and what a read stamped on it.
 */
function validateFlowTable(y, where, entities) {
    const t = y.table;
    unknown(t, ['flows', 'boundary', 'members', 'select', 'metric', 'period', 'read'], `${where} table`);
    if (typeof t.flows !== 'string' || !t.flows.trim())
        throw Error(`${where}: table.flows is the ref of a flow file (flows/trade/baci-hs2.csv)`);
    if (!entities.get(t.boundary)?.boundary)
        throw Error(`${where}: table.boundary names a boundary entity (where the flows with every other end come from and go to)`);
    if (!t.members || typeof t.members !== 'object' || Array.isArray(t.members) || !Object.keys(t.members).length)
        throw Error(`${where}: table.members maps entities to the ends of the file ({ sa: "iso3:SAU", eu: ["iso3:DEU", …] })`);
    const seen = new Set();
    for (const [id, ends] of Object.entries(t.members)) {
        if (!entities.has(id) || entities.get(id).boundary)
            throw Error(`${where}: table.members names ${id}, which is not a member entity of the world`);
        for (const end of Array.isArray(ends) ? ends : [ends]) {
            if (typeof end !== 'string' || !/^[a-z][a-z0-9_-]*:\S+$/i.test(end))
                throw Error(`${where}: table.members.${id} names the file's ends (iso3:SAU), not ${JSON.stringify(end)}`);
            if (seen.has(end))
                throw Error(`${where}: ${end} is the end of two entities`);
            seen.add(end);
        }
    }
    if (t.select !== undefined && !(t.select && typeof t.select === 'object' && !Array.isArray(t.select) && Object.values(t.select).every(v => typeof v === 'string')))
        throw Error(`${where}: table.select maps a dimension of the rows to its value ({ hs2: "27" })`);
    if (t.metric !== undefined && typeof t.metric !== 'string')
        throw Error(`${where}: table.metric names what the rows counted (trade_value)`);
    if (y.entities !== undefined)
        throw Error(`${where}: its members are its table's (table.members); the world names none (entities)`);
    if (t.read !== undefined && !(t.read && typeof t.read === 'object' && typeof t.read.period === 'string' && typeof t.read.flows?.sha256 === 'string'))
        throw Error(`${where}: table.read is what a read of the file stamps (withTables), never written by hand`);
}

/** The names an economic system records (and equations read as `<system>.<name>`), in order. */
export function economyState(y, scene) {
    const { members, boundary } = economyMembers(y, scene), q = ECONOMIC_QUANTITIES[y.kind];
    const out = [];
    for (const m of members)
        for (const k of q)
            out.push(`${m}.${k}`);
    if (y.kind === 'ledger') {
        for (const b of boundary)
            out.push(`${b}.ledger`);
        out.push('total', 'residual');
    }
    else
        out.push('rounds', 'converged', 'residual');
    return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The kernels. `slotOf(name)` is the index of a scene name in the engine's vars (undefined when absent).

const clamp01 = v => (!finite(v) ? 0 : v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * x = Σₖ Mᵏ·seed, one round at a time. Round k is a meaningful intermediate in both readings (the k-th tier of
 * suppliers; the k-th round of "I respond to your response"). `advance` returns the L1 norm of the term just added, or
 * +Infinity once the accumulation leaves the representable range. The check uses the partial sum's L1, because a sum
 * overflows before any one component does, and an infinite l1 would make the convergence test read "converged".
 */
class Neumann {
    constructor(n, applyM) {
        this.n = n;
        this.applyM = applyM;
        this.sum = new Float64Array(n);
        this.term = new Float64Array(n);
        this.scratch = new Float64Array(n);
        this.rounds = 0;
    }
    reset(seed) { this.sum.set(seed); this.term.set(seed); this.rounds = 0; }
    advance() {
        this.applyM(this.term, this.scratch);
        let norm = 0, acc = 0;
        for (let i = 0; i < this.n; i++) {
            const t = this.scratch[i];
            if (!Number.isFinite(t))
                return Infinity;
            this.term[i] = t;
            this.sum[i] += t;
            norm += Math.abs(t);
            acc += Math.abs(this.sum[i]);
        }
        if (!Number.isFinite(norm) || !Number.isFinite(acc))
            return Infinity;
        this.rounds++;
        return norm;
    }
    l1() { let s = 0; for (let i = 0; i < this.n; i++)
        s += Math.abs(this.sum[i]); return s; }
}
/** Sum to `tolerance` within `maxRounds`: { converged }. A non-finite term is divergence: it throws `describe(rounds)`. */
function solveSeries(series, tolerance, maxRounds, describe) {
    for (let k = 0; k < maxRounds; k++) {
        const c = series.advance();
        if (!Number.isFinite(c))
            throw Error(describe(k + 1));
        if (c <= tolerance * (1 + series.l1()))
            return true;
    }
    return false;
}
/** The default solve request of a leontief or a game: tolerance 1e-10 within 10,000 rounds. */
export const DEFAULT_SOLVE = Object.freeze({ tolerance: 1e-10, max_rounds: 10000 });

/** Build an economic system's kernel: { names, step(vars, dt), write(vars, slots), reset(), prime(vars) }. */
export function createEconomy(spec, scene, slotOf) {
    if (spec.table && !spec.table.read)
        throw Error(`system ${spec.id}: its numbers are the table${tableFiles(spec).length > 1 ? 's' : ''} ${tableFiles(spec).join(' and ')}; read ${tableFiles(spec).length > 1 ? 'them' : 'it'} first (readTables), the engine reads no files`);
    const { members, boundary, relations } = economyMembers(spec, scene), names = economyState(spec, scene);
    const ents = new Map((scene.entities ?? []).map(e => [e.id, e]));
    const index = new Map(members.map((m, i) => [m, i])), bIndex = new Map(boundary.map((b, i) => [b, i]));
    const n = members.length;
    const edges = relations.map(r => ({ from: index.get(r.from) ?? -1, to: index.get(r.to) ?? -1, fromB: bIndex.get(r.from) ?? -1, toB: bIndex.get(r.to) ?? -1, rate: r.rate ?? 0 }));
    for (const e of edges)
        if (!finite(e.rate) || e.rate < 0)
            throw Error(`system ${spec.id}: a relation's rate must be a finite non-negative number`);
    const input = key => members.map(m => slotOf(`${m}.${key}`));
    const declared = key => members.map(m => ents.get(m)?.state?.[key]);
    if (spec.kind === 'ledger')
        // A ledger of a flow table counts what moved since t = 0: an entity's declared stock is another ledger's quantity.
        return ledger(spec, names, n, edges, boundary.length, spec.table?.flows !== undefined ? members.map(() => 0) : declared('stock'), input('restriction'));
    if (spec.kind === 'leontief')
        return leontief(spec, names, n, edges, declared('final_demand'), declared('total_output'), input('restriction'));
    return game(spec, names, n, edges, input('stake'), declared('stake'));
}
const read = (vars, slot) => (slot === undefined ? 0 : vars[slot]);

/**
 * `ledger`: dSᵢ/dt = Σⱼ rⱼᵢ·σⱼ − Σⱼ rᵢⱼ·σᵢ, σᵢ = 1 − withheldᵢ (the entity's `restriction`, clamped to [0, 1]).
 * One engine step moves rate × dt / period. Every debit has one matching credit, including the boundary ledgers, so
 * Σ stocks + Σ ledgers stays conserved (`residual` is its drift from t0, round-off only). Rates are exogenous. Nothing
 * reroutes or rations, and a stock may go negative (clamping would break the identity). `supply_loss` is the share of
 * an entity's baseline inflow that restrictions elsewhere removed.
 */
function ledger(spec, names, n, edges, nb, stock0, restrictionSlots) {
    const period = spec.period ?? 1;
    const stock = new Float64Array(n), book = new Float64Array(nb), inflow = new Float64Array(n), outflow = new Float64Array(n), withheld = new Float64Array(n), baseIn = new Float64Array(n);
    for (const e of edges)
        if (e.to >= 0)
            baseIn[e.to] += e.rate;
    let initial = 0;
    const reset = () => {
        for (let i = 0; i < n; i++)
            stock[i] = finite(stock0[i]) ? stock0[i] : 0;
        book.fill(0);
        inflow.fill(0);
        outflow.fill(0);
        withheld.fill(0);
        initial = stock.reduce((a, b) => a + b, 0);
    };
    reset();
    const total = () => { let s = 0; for (let i = 0; i < n; i++)
        s += stock[i]; for (let i = 0; i < nb; i++)
        s += book[i]; return s; };
    /** The rates flowing now, under each entity's restriction; `scale` > 0 also moves one step's worth. */
    const flow = (vars, scale) => {
        for (let i = 0; i < n; i++)
            withheld[i] = clamp01(read(vars, restrictionSlots[i]));
        inflow.fill(0);
        outflow.fill(0);
        for (const e of edges) {
            const survive = e.from >= 0 ? 1 - withheld[e.from] : 1, rate = e.rate * survive, q = rate * scale;
            if (e.from >= 0) {
                stock[e.from] -= q;
                outflow[e.from] += rate;
            }
            else if (e.fromB >= 0)
                book[e.fromB] -= q;
            if (e.to >= 0) {
                stock[e.to] += q;
                inflow[e.to] += rate;
            }
            else if (e.toB >= 0)
                book[e.toB] += q;
        }
    };
    return {
        names, reset,
        /** Step 0: the declared stocks, and the rates as they stand under the declared restrictions (nothing has moved yet). */
        prime(vars) { flow(vars, 0); },
        step(vars, dt) {
            if (dt > 0)
                flow(vars, dt / period);
        },
        write(vars, slots) {
            let k = 0;
            for (let i = 0; i < n; i++) {
                vars[slots[k++]] = stock[i];
                vars[slots[k++]] = inflow[i];
                vars[slots[k++]] = outflow[i];
                vars[slots[k++]] = withheld[i];
                vars[slots[k++]] = baseIn[i] > 0 ? clamp01((baseIn[i] - inflow[i]) / baseIn[i]) : 0;
            }
            for (let i = 0; i < nb; i++)
                vars[slots[k++]] = book[i];
            const tot = total();
            vars[slots[k++]] = tot;
            vars[slots[k++]] = tot - initial;
        },
        /** Members whose declared opening stock the declared rates have overdrawn (the kernel reports them and never clamps). */
        deficits: () => stock0.map((s, i) => (finite(s) && stock[i] < 0 ? i : -1)).filter(i => i >= 0)
    };
}

/**
 * `leontief`: x = A x + f. zᵢⱼ is the rate of a relation between two members (deliveries of i's output to j); fᵢ is the
 * entity's declared `final_demand` plus its deliveries to a boundary (exports are final demand; a relation from a
 * boundary is an import and takes no part); xⱼ is the declared `total_output`, else the row balance Σⱼ zᵢⱼ + fᵢ;
 * aᵢⱼ = zᵢⱼ / xⱼ. A shock enters only as a change in final demand: f × (1 − restriction). The kernel solves again only
 * when that moves. Fixed proportions, constant returns, no prices, no capacity, no time: a requirements calculation.
 */
function leontief(spec, names, n, edges, fDeclared, xDeclared, restrictionSlots) {
    const tol = spec.tolerance ?? DEFAULT_SOLVE.tolerance, maxRounds = spec.max_rounds ?? DEFAULT_SOLVE.max_rounds;
    const z = Array.from({ length: n }, () => new Float64Array(n)), f0 = new Float64Array(n);
    for (let i = 0; i < n; i++)
        f0[i] = finite(fDeclared[i]) ? fDeclared[i] : 0;
    for (const e of edges) {
        if (e.from >= 0 && e.to >= 0)
            z[e.from][e.to] += e.rate;
        else if (e.from >= 0 && e.toB >= 0)
            f0[e.from] += e.rate;
    }
    const xRow = z.map((row, i) => row.reduce((s, v) => s + v, 0) + f0[i]);
    const xUsed = xRow.map((x, i) => (finite(xDeclared[i]) ? xDeclared[i] : x));
    const a = Array.from({ length: n }, (_, i) => Float64Array.from({ length: n }, (_, j) => (xUsed[j] > 0 ? z[i][j] / xUsed[j] : 0)));
    const applyA = (v, out) => { for (let i = 0; i < n; i++) {
        let s = 0;
        const row = a[i];
        for (let j = 0; j < n; j++)
            s += row[j] * v[j];
        out[i] = s;
    } };
    const series = new Neumann(n, applyA), f = new Float64Array(n), scratch = new Float64Array(n);
    let converged = false, solved = false;
    const describe = rounds => `system ${spec.id}: the Leontief series did not converge in ${rounds} rounds — the declared network is not productive (Hawkins–Simon fails, rho(A) >= 1). The partial sum is not returned: a truncated requirements series has the shape of an answer and none of its meaning. Check each entity's total_output against the row balance.`;
    const residual = () => { const x = series.sum; applyA(x, scratch); let worst = 0; for (let i = 0; i < n; i++)
        worst = Math.max(worst, Math.abs(f[i] + scratch[i] - x[i])); return worst; };
    const reset = () => { f.set(f0); series.reset(f); converged = false; solved = false; };
    reset();
    return {
        names, reset,
        /** The kernel also solves step 0: the fixed point for the declared (and step-0) inputs, not the bare seed. */
        prime(vars) { this.step(vars); },
        step(vars) {
            let changed = !solved;
            for (let i = 0; i < n; i++) {
                const v = f0[i] * (1 - clamp01(read(vars, restrictionSlots[i])));
                if (v !== f[i]) {
                    f[i] = v;
                    changed = true;
                }
            }
            if (!changed)
                return;
            series.reset(f);
            converged = solveSeries(series, tol, maxRounds, describe);
            solved = true;
        },
        write(vars, slots) {
            let k = 0, total = 0;
            for (let i = 0; i < n; i++)
                total += series.sum[i];
            for (let i = 0; i < n; i++) {
                vars[slots[k++]] = series.sum[i];
                vars[slots[k++]] = f[i];
                vars[slots[k++]] = total > 0 ? series.sum[i] / total : 0;
            }
            vars[slots[k++]] = series.rounds;
            vars[slots[k++]] = converged ? 1 : 0;
            vars[slots[k++]] = residual();
        },
        /** ‖x_declared − x_rowBalance‖∞ over entities that declared a total_output: a defect in the source table, reported. */
        balanceResidual: () => xRow.reduce((w, x, i) => (finite(xDeclared[i]) ? Math.max(w, Math.abs(xDeclared[i] - x)) : w), 0),
        /** Baseline final demand per member (declared plus exports). */
        finalDemand: () => Array.from(f0)
    };
}

/** The end of an input-output flow, `bea_io:<level>:<class>:<code>` (statistics.js flowsOfBeaInputOutput). */
const ioEnd = id => { const [, level, cls, ...code] = String(id).split(':'); return { level, cls, code: code.join(':') }; };
/** BEA's scrap and noncomparable imports (statistics.js IO_SCRAP, IO_NONCOMPARABLE; not imported: this module stays pure of the statistics module). */
const SCRAP = 'Used', NONCOMPARABLE = 'Other';

/**
 * The industry-by-industry requirements of one year's make and use tables, by BEA's method (Concepts and Methods of
 * the U.S. Input-Output Accounts, ch. 12): B = U ĝ⁻¹ (a commodity's use a dollar of an industry's output), D = V q̂⁻¹
 * (an industry's share of a commodity's output), scrap set apart, W = (I − p̂)⁻¹ D (pᵢ: the share of industry i's
 * output that is scrap), and A = W B. `use` and `make` are the flow rows (`io_use`, `io_make`) of one period.
 * `domestic` (the default) takes imports out of B in proportion to each commodity's use (rₖ = qₖ / its total use:
 * intermediate and final); `domestic: false` keeps them, as BEA's total requirements tables do. Final demand is the
 * one that makes the table's output the model's answer, f = (I − A) g, so x = (I − A)⁻¹ f is g at the baseline. The
 * use table's final-use columns do not give it: the summary use table folds trade and transport margins into its
 * goods' values (BEA's API, table 259, 2025: the model's x from them is 18 % under g), and the import-inclusive A
 * makes f negative where an industry's commodity is mostly imported.
 * → { level, period, domestic, industries: [code], output: g, finalDemand: f, a: [[aᵢⱼ]] }.
 */
export function inputOutputModel({ use, make }, { domestic = true } = {}) {
    const period = String(make[0]?.period ?? use[0]?.period ?? '');
    for (const r of [...use, ...make])
        if (String(r.period) !== period || r.unit !== 'USD')
            throw Error(`input-output: one period in USD, not ${r.period} ${r.unit}`);
    const level = ioEnd(make[0]?.from).level, q = Number;
    const V = new Map(), commodityOutput = new Map();
    for (const r of make) {
        const i = ioEnd(r.from), c = ioEnd(r.to);
        if (i.cls !== 'industry' || c.cls !== 'commodity')
            throw Error(`input-output: a make row goes from an industry to a commodity, not ${r.from} → ${r.to}`);
        (V.get(i.code) ?? V.set(i.code, new Map()).get(i.code)).set(c.code, q(r.quantity));
        commodityOutput.set(c.code, (commodityOutput.get(c.code) ?? 0) + q(r.quantity));
    }
    const industries = [...V.keys()].sort(), at = new Map(industries.map((c, i) => [c, i])), n = industries.length;
    const output = industries.map(i => [...V.get(i).values()].reduce((s, v) => s + v, 0));
    const scrap = industries.map((i, k) => (output[k] > 0 ? (V.get(i).get(SCRAP) ?? 0) / output[k] : 0));
    // W[i][c]: industry i's share of commodity c's output, scrap set apart.
    const W = industries.map((i, k) => new Map([...V.get(i)].filter(([c]) => c !== SCRAP && c !== NONCOMPARABLE && commodityOutput.get(c) > 0).map(([c, v]) => [c, v / commodityOutput.get(c) / (1 - scrap[k])])));
    const intermediate = new Map(), final = new Map();
    for (const r of use) {
        const c = ioEnd(r.from), j = ioEnd(r.to);
        if (c.cls !== 'commodity' || c.code === SCRAP || c.code === NONCOMPARABLE)
            continue;
        if (j.cls === 'industry' && at.has(j.code))
            (intermediate.get(c.code) ?? intermediate.set(c.code, new Map()).get(c.code)).set(j.code, q(r.quantity));
        else if (j.cls === 'final_use')
            final.set(c.code, (final.get(c.code) ?? 0) + q(r.quantity));
    }
    // rₖ: the share of commodity k's use made at home (its output over its total use); 1 when imports stay in.
    const used = c => [...(intermediate.get(c)?.values() ?? [])].reduce((s, v) => s + v, 0) + (final.get(c) ?? 0);
    const home = c => (domestic && used(c) > 0 ? Math.min(1, (commodityOutput.get(c) ?? 0) / used(c)) : 1);
    const a = industries.map(() => new Array(n).fill(0));
    W.forEach((shares, i) => {
        for (const [c, w] of shares) {
            const r = home(c);
            for (const [j, u] of intermediate.get(c) ?? [])
                a[i][at.get(j)] += w * r * u / output[at.get(j)];
        }
    });
    const finalDemand = a.map((row, i) => output[i] - row.reduce((s, x, j) => s + x * output[j], 0));
    return { level, period, domestic, industries, output, finalDemand, a };
}

/**
 * The row and column sums of the Leontief inverse L = (I − A)⁻¹, each by the same Neumann series as the kernel:
 * L·1 (rowSums: industry i's output when every industry's final demand is one dollar) and 1ᵀL (columnSums: the output
 * of all industries that a dollar of j's final demand requires, BEA's "total industry output requirement"). Throws
 * when the series diverges (ρ(A) ≥ 1). → { rowSums, columnSums, rounds }.
 */
export function leontiefSums(a, { tolerance = DEFAULT_SOLVE.tolerance, maxRounds = DEFAULT_SOLVE.max_rounds } = {}) {
    const n = a.length, sums = transpose => {
        const series = new Neumann(n, (v, out) => { for (let i = 0; i < n; i++) {
            let s = 0;
            for (let j = 0; j < n; j++)
                s += (transpose ? a[j][i] : a[i][j]) * v[j];
            out[i] = s;
        } });
        series.reset(new Float64Array(n).fill(1));
        if (!solveSeries(series, tolerance, maxRounds, rounds => `the Leontief series did not converge in ${rounds} rounds: rho(A) >= 1`))
            throw Error(`the Leontief series did not reach ${tolerance} in ${maxRounds} rounds`);
        return { sums: Array.from(series.sum), rounds: series.rounds };
    };
    const rows = sums(false), cols = sums(true);
    return { rowSums: rows.sums, columnSums: cols.sums, rounds: Math.max(rows.rounds, cols.rounds) };
}

/**
 * A leontief scene of an input-output model (inputOutputModel): one `sector` entity an industry (id `i_<code>`, its
 * BEA code in lower case), its `final_demand` and `total_output` in billions of the table's dollars a year, and one
 * `supplies` relation a non-zero aᵢⱼ (rate aᵢⱼ·xⱼ, so the kernel's aᵢⱼ = rate / total_output is the table's). `shock`:
 * { codes, parameter, at (s, default 1) } withholds that parameter's share of those industries' final demand
 * (`restriction`) from time `at` on, the one way a shock enters a Leontief model; before it, the frames are the
 * baseline. A requirements calculation of a real table, recorded as a simulation.
 */
export function inputOutputScene(model, { name = 'input-output', labels = {}, shock = null, hz = 1 } = {}) {
    const id = code => `i_${code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`.slice(0, 48);
    const bn = x => x / 1e9, hit = new Set(shock?.codes ?? []);
    const entities = model.industries.map((code, i) => ({
        id: id(code), type: 'sector', label: labels[code] ?? code,
        state: { final_demand: bn(model.finalDemand[i]), total_output: bn(model.output[i]), ...(hit.has(code) ? { restriction: 0 } : {}) },
        ...(hit.has(code) ? { update: { restriction: `${shock.parameter} * clamp(t - ${(shock.at ?? 1) - 1}, 0, 1)` } } : {}),
    }));
    const relations = [];
    model.a.forEach((row, i) => row.forEach((x, j) => { if (x > 0)
        relations.push({ kind: 'supplies', from: id(model.industries[i]), to: id(model.industries[j]), rate: x * bn(model.output[j]) }); }));
    return {
        name, hz,
        ...(shock ? { parameters: { [shock.parameter]: { value: 0, min: 0, max: 1, label: `share of ${[...hit].join(', ')} final demand withheld` } } } : {}),
        entities, relations,
        systems: [{ id: 'io', kind: 'leontief', relations: 'supplies', unit: `USD bn/yr (${model.period})` }],
    };
}

/** The files a system's `table` names: a leontief's use and make flow files, a ledger's series file of stocks. */
const tableFiles = y => (y.kind === 'ledger' ? [y.table.flows ?? y.table.stocks] : [y.table.use, y.table.make]);
/** The refs of the tables a scene's systems name and have not read yet: [{ system, refs }]. */
export function tableRefs(scene) {
    return (scene.systems ?? []).filter(y => y.table && !y.table.read).map(y => ({ system: y.id, refs: tableFiles(y) }));
}

/**
 * The scene with each system's `table` read (a ledger's: withStockTable). A leontief's: `tables` maps a ref to { rows (flow rows, statistics.js csvObjects),
 * sha256 }. The year is the table's `period`, else the newest both files hold; the level its `level`, else summary.
 * The system's members become the table's industries (inputOutputScene: `i_<code>`, final demand and total output in
 * billions of the year's dollars, one relation of the system's kind a non-zero aᵢⱼ). An entity the world declares
 * with such an id keeps its label, view, updates and forecasts (how a world couples a shock to an industry); the
 * table gives its final_demand and total_output, so the world may not. The read is stamped on the system
 * (`table.read`: the year and each file's sha256), and a run records it (sim.js simulatorOf). Pure.
 */
export function withTables(scene, tables) {
    let entities = [...(scene.entities ?? [])], relations = [...(scene.relations ?? [])];
    const systems = (scene.systems ?? []).map(y => {
        if (!y.table || y.table.read)
            return y;
        if (y.kind === 'ledger') {
            const got = (y.table.flows !== undefined ? withFlowTable : withStockTable)(y, tables, entities, relations);
            ({ entities, relations } = got);
            return got.system;
        }
        const where = `system ${y.id}`, got = {};
        for (const k of ['use', 'make']) {
            got[k] = tables[y.table[k]];
            if (!got[k]?.rows)
                throw Error(`${where}: table.${k} ${y.table[k]} was not read`);
        }
        const level = y.table.level ?? 'summary', levelOf = r => { try {
            return JSON.parse(r.dimensions || '{}').level;
        }
        catch {
            return undefined;
        } };
        const at = rows => rows.filter(r => levelOf(r) === level);
        const years = rows => new Set(at(rows).map(r => String(r.period)));
        const shared = [...years(got.make.rows)].filter(p => years(got.use.rows).has(p)).sort();
        const period = y.table.period !== undefined ? String(y.table.period) : shared.at(-1);
        if (!period || !shared.includes(period))
            throw Error(`${where}: the use and make files share no ${level} table${y.table.period !== undefined ? ` of ${period}` : ''} (they share ${shared.join(', ') || 'no year'})`);
        const of = rows => at(rows).filter(r => String(r.period) === period).map(r => ({ ...r, quantity: Number(r.quantity) }));
        const model = inputOutputModel({ use: of(got.use.rows), make: of(got.make.rows) });
        const io = inputOutputScene(model);
        if (relations.some(r => r.kind === y.relations))
            throw Error(`${where}: its ${y.relations} relations are its table's; the world declares none of that kind`);
        const fromTable = new Map(io.entities.map(e => [e.id, e])), had = new Set(entities.map(e => e.id));
        entities = entities.map(d => {
            const e = fromTable.get(d.id);
            if (!e)
                return d;
            if (['final_demand', 'total_output'].some(k => k in (d.state ?? {})))
                throw Error(`entity ${d.id}: its final_demand and total_output are the table's (${y.table.make}, ${period})`);
            return { ...e, ...d, state: { ...e.state, ...d.state } };
        });
        entities.push(...io.entities.filter(e => !had.has(e.id)));
        relations = [...relations, ...io.relations.map(r => ({ ...r, kind: y.relations }))];
        return { ...y, unit: y.unit ?? `USD bn/yr (${period})`, table: { ...y.table, read: { period, level, use: { sha256: got.use.sha256 }, make: { sha256: got.make.sha256 } } } };
    });
    return { ...scene, entities, relations, systems };
}

/**
 * A ledger's `table` read (withTables): the series file's year-end stocks of `period` (else the newest year it holds) and
 * of the year before. Each subject of either year is a member, `<subject>` with every run of other characters an
 * underscore (`iso3:TUR` → `iso3_tur`), its stock the year before's, and its net change over the year one relation of
 * the system's kind with the boundary entity: from it when the stock grew, to it when it fell. One rate period of the
 * ledger moves the stocks from one year-end to the next. A subject a year does not hold is 0 there: a publisher that
 * prints a zero and a missing figure alike (UNHCR) has no row for either. A row later in the file replaces an earlier
 * one of the same subject and year (a revision is a second row). An entity the world declares with a member's id keeps
 * its label, view and equations; the table gives its stock, so the world may not.
 */
function withStockTable(y, tables, entities, relations) {
    const where = `system ${y.id}`, got = tables[y.table.stocks];
    if (!got?.rows)
        throw Error(`${where}: table.stocks ${y.table.stocks} was not read`);
    const byYear = new Map(), units = new Set(), series = new Set();
    for (const r of got.rows) {
        const v = Number(r.value);
        if (!/^\d{4}$/.test(String(r.period)) || r.value === '' || !finite(v))
            continue;
        units.add(r.unit);
        series.add(r.series);
        if (!byYear.has(r.period))
            byYear.set(r.period, new Map());
        byYear.get(r.period).set(r.subject, v);
    }
    if (series.size > 1 || units.size > 1)
        throw Error(`${where}: ${y.table.stocks} holds ${series.size} series in ${units.size} units; a ledger reads one series of one unit`);
    const years = [...byYear.keys()].sort(), period = y.table.period !== undefined ? String(y.table.period) : years.at(-1);
    const from = period && String(Number(period) - 1);
    if (!period || !byYear.has(period) || !byYear.has(from))
        throw Error(`${where}: ${y.table.stocks} holds no stocks of ${period ?? 'any year'} and the year before (it holds ${years.join(', ') || 'no year'})`);
    if (relations.some(r => r.kind === y.relations))
        throw Error(`${where}: its ${y.relations} relations are its table's; the world declares none of that kind`);
    const s0 = byYear.get(from), s1 = byYear.get(period), [unit] = units;
    const subjects = [...new Set([...s0.keys(), ...s1.keys()])].sort();
    const idOf = new Map(), ids = new Set();
    for (const subject of subjects) {
        const id = subject.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        if (!ENTITY_ID.test(id) || ids.has(id))
            throw Error(`${where}: the subject ${subject} makes no distinct entity id (${id})`);
        if (id === y.table.boundary)
            throw Error(`${where}: the subject ${subject} is its boundary entity ${id}`);
        idOf.set(subject, id);
        ids.add(id);
    }
    const declared = new Map(entities.map(e => [e.id, e]));
    for (const id of ids)
        if (declared.get(id)?.boundary || 'stock' in (declared.get(id)?.state ?? {}))
            throw Error(`entity ${id}: its stock is the table's (${y.table.stocks}, ${from}); it is a member, not a boundary`);
    const fromTable = subjects.map(subject => ({ id: idOf.get(subject), type: subject.startsWith('iso3:') ? 'state' : 'region', label: subject, state: { stock: s0.get(subject) ?? 0 } }));
    const byId = new Map(fromTable.map(e => [e.id, e]));
    entities = [...entities.map(d => (byId.has(d.id) ? { ...byId.get(d.id), ...d, state: { ...byId.get(d.id).state, ...d.state } } : d)),
        ...fromTable.filter(e => !declared.has(e.id))];
    const moves = [];
    for (const subject of subjects) {
        const d = (s1.get(subject) ?? 0) - (s0.get(subject) ?? 0), id = idOf.get(subject);
        if (d > 0)
            moves.push({ kind: y.relations, from: y.table.boundary, to: id, rate: d });
        else if (d < 0)
            moves.push({ kind: y.relations, from: id, to: y.table.boundary, rate: -d });
    }
    const system = { ...y, entities: subjects.map(s => idOf.get(s)), unit: y.unit ?? unit, table: { ...y.table, read: { period, from, stocks: { sha256: got.sha256 } } } };
    return { entities, relations: [...relations, ...moves], system };
}

/**
 * A ledger's flow table read (withTables): the rows of the file that `select` keeps, of one metric, unit and measure
 * `flow`, in `period` (else the newest the rows hold). Each row's ends are the entities `members` names, any other end
 * the boundary; the rows of one pair of entities are one relation of the system's kind, its rate their sum in the
 * file's unit a period (a bloc's flows within itself and the boundary's with itself are not the ledger's). So a closure
 * that withholds a share of an exporter's flows takes that share of each partner's real imports: `supply_loss` is the
 * share of a member's imports, from everyone, it no longer gets. An entity's state and equations are the world's: the
 * table gives only the relations, so the world declares none of that kind.
 */
function withFlowTable(y, tables, entities, relations) {
    const where = `system ${y.id}`, t = y.table, got = tables[t.flows];
    if (!got?.rows)
        throw Error(`${where}: table.flows ${t.flows} was not read`);
    if (relations.some(r => r.kind === y.relations))
        throw Error(`${where}: its ${y.relations} relations are its table's; the world declares none of that kind`);
    const entityOf = new Map(Object.entries(t.members).flatMap(([id, ends]) => (Array.isArray(ends) ? ends : [ends]).map(end => [end, id])));
    const picked = got.rows.filter(r => {
        let d = {};
        try { d = r.dimensions ? JSON.parse(r.dimensions) : {}; }
        catch { return false; }
        return Object.entries(t.select ?? {}).every(([k, v]) => String(d?.[k] ?? '') === v) && (t.metric === undefined || r.metric === t.metric) && r.measure === 'flow';
    });
    const metrics = new Set(picked.map(r => r.metric)), units = new Set(picked.map(r => r.unit));
    if (metrics.size > 1 || units.size > 1)
        throw Error(`${where}: ${t.flows} holds ${metrics.size} metrics in ${units.size} units for the rows it selects; name one (table.metric, table.select)`);
    const periods = [...new Set(picked.map(r => String(r.period)))].sort(), period = t.period !== undefined ? String(t.period) : periods.at(-1);
    if (!period || !periods.includes(period))
        throw Error(`${where}: ${t.flows} holds no selected flows of ${period ?? 'any period'} (it holds ${periods.join(', ') || 'none'})`);
    const rates = new Map();
    let rows = 0;
    for (const r of picked) {
        const q = Number(r.quantity);
        if (String(r.period) !== period || !finite(q) || q <= 0)
            continue;
        const from = entityOf.get(r.from) ?? t.boundary, to = entityOf.get(r.to) ?? t.boundary;
        if (from === to)
            continue;
        const k = `${from}\n${to}`;
        rates.set(k, (rates.get(k) ?? 0) + q);
        rows++;
    }
    const [unit] = units;
    const moves = [...rates].map(([k, rate]) => { const [from, to] = k.split('\n'); return { kind: y.relations, from, to, rate }; });
    const system = { ...y, unit: y.unit ?? `${unit} (${period})`, table: { ...t, read: { period, rows, flows: { sha256: got.sha256 } } } };
    return { entities, relations: [...relations, ...moves], system };
}

/**
 * The scene with its systems' tables read (withTables): `read(ref)` gives a file's bytes or text (the caller resolves
 * the ref from the world's address), or null when it cannot. → { scene, read: [{ ref, sha256, rows }], unread }. A
 * file that cannot be read throws, naming it: a table's numbers have no stand-in. With `partial`, a system whose table
 * cannot be read is left out of the scene instead, and `unread` names it and why ([{ system, ref, error }]): the
 * others still read theirs.
 */
/** CSV text as row objects by its header (statistics.js csvObjects). */
const csvObjects = text => { const [head, ...rows] = csvRows(String(text ?? '')); return head ? rows.map(r => Object.fromEntries(head.map((k, i) => [k, r[i] ?? '']))) : []; };
export async function readTables(scene, read, { partial = false } = {}) {
    const wanted = tableRefs(scene), refs = [...new Set(wanted.flatMap(t => t.refs))], tables = {}, out = [], failed = new Map();
    for (const ref of refs) {
        let got;
        try { got = await read(ref); }
        catch (e) {
            if (!partial)
                throw e;
            failed.set(ref, e?.message ?? String(e));
            continue;
        }
        if (got === null || got === undefined) {
            if (!partial)
                throw Error(`the table ${ref} could not be read here`);
            failed.set(ref, `the table ${ref} could not be read here`);
            continue;
        }
        const bytes = typeof got === 'string' ? new TextEncoder().encode(got) : got instanceof Uint8Array ? got : new Uint8Array(got);
        const h = sha256Parts();
        h.update(bytes);
        tables[ref] = { rows: csvObjects(new TextDecoder().decode(bytes)), sha256: h.hex() };
        out.push({ ref, sha256: tables[ref].sha256, rows: tables[ref].rows.length });
    }
    const unread = wanted.flatMap(t => t.refs.filter(r => failed.has(r)).slice(0, 1).map(ref => ({ system: t.system, ref, error: failed.get(ref) })));
    const left = new Set(unread.map(u => u.system));
    const kept = left.size ? { ...scene, systems: (scene.systems ?? []).filter(y => !left.has(y.id)) } : scene;
    return { scene: refs.length ? withTables(kept, tables) : scene, read: out, unread };
}

/**
 * The rounds of a demand change Δf through A: [Δf, AΔf, A²Δf, …] (`rounds` + 1 terms), and the total (I − A)⁻¹Δf by the
 * kernel's series. Round 0 is the change itself, round 1 what its suppliers must make, round 2 their suppliers. Pure.
 */
export function leontiefRounds(a, df, { rounds = 2, tolerance = DEFAULT_SOLVE.tolerance, maxRounds = DEFAULT_SOLVE.max_rounds } = {}) {
    const n = a.length, applyA = (v, out) => { for (let i = 0; i < n; i++) {
        let s = 0;
        for (let j = 0; j < n; j++)
            s += a[i][j] * v[j];
        out[i] = s;
    } };
    const terms = [Float64Array.from(df)];
    for (let k = 0; k < rounds; k++) {
        const next = new Float64Array(n);
        applyA(terms[k], next);
        terms.push(next);
    }
    const series = new Neumann(n, applyA);
    series.reset(Float64Array.from(df));
    if (!solveSeries(series, tolerance, maxRounds, r => `the Leontief series did not converge in ${r} rounds: rho(A) >= 1`))
        throw Error(`the Leontief series did not reach ${tolerance} in ${maxRounds} rounds`);
    return { rounds: terms.map(t => Array.from(t)), total: Array.from(series.sum) };
}

/**
 * `game`: Uᵢ(x) = aᵢ xᵢ − ½ xᵢ² + λ Σⱼ gᵢⱼ xᵢ xⱼ, whose first-order condition gives x* = (I − λG)⁻¹ a, the Katz–Bonacich
 * centrality of the interaction network, summed by simultaneous best response from 0. G is the relations' rates over
 * the largest rate (a unit choice, not a row normalisation, which would erase the network). aᵢ is the entity's live
 * `stake`; λ is `complementarity`, declared, never defaulted. The kernel solves again only when the stakes move. An
 * equilibrium calculator over declared payoffs, not a theory of how anyone behaves.
 */
function game(spec, names, n, edges, stakeSlots, stakeDeclared) {
    const tol = spec.tolerance ?? DEFAULT_SOLVE.tolerance, maxRounds = spec.max_rounds ?? DEFAULT_SOLVE.max_rounds, lambda = spec.complementarity;
    if (!finite(lambda))
        throw Error(`system ${spec.id}: complementarity must be a finite number`);
    let maxRate = 0;
    for (const e of edges)
        if (e.from >= 0 && e.to >= 0)
            maxRate = Math.max(maxRate, e.rate);
    const g = Array.from({ length: n }, () => new Float64Array(n));
    for (const e of edges)
        if (e.from >= 0 && e.to >= 0)
            g[e.from][e.to] += maxRate > 0 ? e.rate / maxRate : 0;
    const apply = (v, out) => { for (let i = 0; i < n; i++) {
        let s = 0;
        const row = g[i];
        for (let j = 0; j < n; j++)
            s += row[j] * v[j];
        out[i] = lambda * s;
    } };
    const series = new Neumann(n, apply), a = new Float64Array(n), scratch = new Float64Array(n);
    let converged = false, solved = false;
    const describe = rounds => `system ${spec.id}: best response did not converge in ${rounds} rounds — with lambda ${lambda} the game has no interior Nash equilibrium (lambda * rho(G) >= 1). The partial sum is not returned: it is not an approximate equilibrium. Lower the complementarity or scale the interaction rates.`;
    const residual = () => { const x = series.sum; apply(x, scratch); let worst = 0; for (let i = 0; i < n; i++)
        worst = Math.max(worst, Math.abs(a[i] + scratch[i] - x[i])); return worst; };
    const reset = () => { for (let i = 0; i < n; i++)
        a[i] = finite(stakeDeclared[i]) ? stakeDeclared[i] : 0; series.reset(a); converged = false; solved = false; };
    reset();
    return {
        names, reset,
        /** The kernel also solves step 0: the fixed point for the declared (and step-0) inputs, not the bare seed. */
        prime(vars) { this.step(vars); },
        step(vars) {
            let changed = !solved;
            for (let i = 0; i < n; i++) {
                const v = stakeSlots[i] === undefined ? 0 : vars[stakeSlots[i]];
                if (v !== a[i]) {
                    a[i] = v;
                    changed = true;
                }
            }
            if (!changed)
                return;
            series.reset(a);
            converged = solveSeries(series, tol, maxRounds, describe);
            solved = true;
        },
        write(vars, slots) {
            let k = 0;
            for (let i = 0; i < n; i++) {
                vars[slots[k++]] = series.sum[i];
                vars[slots[k++]] = a[i];
            }
            vars[slots[k++]] = series.rounds;
            vars[slots[k++]] = converged ? 1 : 0;
            vars[slots[k++]] = residual();
        },
        /** The payoff member i gets from playing `own` against the current profile: for checking the Nash property against its definition. */
        payoff(i, own) { const x = series.sum; let s = 0; for (let j = 0; j < n; j++)
            s += g[i][j] * x[j]; return a[i] * own - 0.5 * own * own + lambda * own * s; },
        effort: () => Array.from(series.sum)
    };
}

// ---------------------------------------------------------------------------------------------------------------
// Predictions: an entity's forecast of the next step, from its own view.

/**
 * A predictor for one `predicts` entry: `next(vars)` is the forecast of `target` one step ahead, from what the entity
 * sees now. `fn` is the compiled equation (when the entry is one) and `slot` the target's slot. Models keep their own
 * memory (the trend's last value, the ewma's level): a belief built only from what the entity was shown.
 */
export function createPredictor(spec, { fn, slot }) {
    if (typeof spec === 'string' || finite(spec))
        return { next: vars => fn(vars), reset() { }, save: () => ({}), load() { } };
    let prev = NaN, level = NaN;
    const alpha = spec.alpha ?? 0.5;
    return {
        next(vars) {
            const x = vars[slot];
            if (spec.model === 'persistence')
                return x;
            if (spec.model === 'trend') {
                const p = Number.isNaN(prev) ? x : 2 * x - prev;
                prev = x;
                return p;
            }
            level = Number.isNaN(level) ? x : alpha * x + (1 - alpha) * level;
            return level;
        },
        reset() { prev = NaN; level = NaN; },
        /** Its memory, and back to it (sim-save.js). */
        save: () => ({ prev, level }),
        load(s) { prev = s.prev; level = s.level; }
    };
}

// ---------------------------------------------------------------------------------------------------------------
// The scene as a graph (for the graph explorer, the globe and tables): entities are nodes, relations are edges.

/** The values of one recorded frame by field name: `fields` from the stream's encoding, `bytes` its data.bin. `at`: 'end' | a time in seconds (the last frame at or before it). Returns { t, values } or null. */
export function frameAt(fields, data, at = 'end') {
    const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data), size = fields.length * 8, count = Math.floor(bytes.byteLength / size);
    if (!count)
        return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * size);
    let index = count - 1;
    if (at !== 'end' && finite(at)) {
        index = 0;
        for (let i = 0; i < count; i++)
            if (view.getFloat64(i * size, true) <= at)
                index = i;
            else
                break;
    }
    const values = {};
    fields.forEach((f, k) => { values[f] = view.getFloat64(index * size + k * 8, true); });
    return { t: values.t, frame: index, frames: count, values };
}
const num = v => (Number.isFinite(v) ? v : null);

/**
 * Each forecast's error over a run: one row per `err.<entity>.<target>` column of the run's frames, with the steps it
 * was scored on, the mean absolute error, the root mean square and the bias (the mean signed error, actual − forecast).
 * A frame whose error is not known is not scored: the first frame's forecasts are NaN, and a model that produced no
 * value for a step leaves a NaN too. Order is the layout's, so two views of one run list the forecasts alike.
 */
export function forecastScores(fields, frames) {
    const rows = [];
    for (const [i, field] of fields.entries()) {
        const m = /^err\.([A-Za-z_]\w*)\.(.+)$/.exec(field);
        if (!m)
            continue;
        let n = 0, abs = 0, sq = 0, sum = 0;
        for (const f of frames) {
            const e = f[i];
            if (!finite(e))
                continue;
            n++;
            abs += Math.abs(e);
            sq += e * e;
            sum += e;
        }
        if (n)
            rows.push({ entity: m[1], target: m[2], n, mae: abs / n, rmse: Math.sqrt(sq / n), bias: sum / n });
    }
    return rows;
}
/**
 * Nodes and edges of a scene's entities and relations: a node's `data` is its type, place, declared state, and — when
 * `values` (a recorded frame's, by field name) is given — its state, every economic system's quantities for it
 * (`<system>.<quantity>`) and its predictions (`pred <target>`, `error <target>`) at that frame. An edge's data is its
 * rate and, over a ledger's relations, the flow that moved along it; what an entity sees is an edge of kind `sees`
 * from it to the entity each name is about.
 */
export function simGraph(scene, values = null) {
    const v = name => (values ? num(values[name]) : null);
    const nodes = (scene.entities ?? []).map(e => {
        const data = { type: e.type };
        if (e.at) {
            data.lat = e.at[0];
            data.lon = e.at[1];
        }
        if (e.boundary)
            data.boundary = true;
        for (const [k, x] of Object.entries(e.state ?? {}))
            data[k] = values ? v(`ent.${e.id}.${k}`) : (finite(x) ? x : null);
        if (values) {
            for (const y of scene.systems ?? [])
                if (ECONOMIC_SYSTEMS.includes(y.kind))
                    for (const q of [...ECONOMIC_QUANTITIES[y.kind], 'ledger'])
                        if (`sys.${y.id}.${e.id}.${q}` in values)
                            data[`${y.id}.${q}`] = v(`sys.${y.id}.${e.id}.${q}`);
            for (const target of Object.keys(e.predicts ?? {})) {
                data[`pred ${target}`] = v(`pred.${e.id}.${target}`);
                data[`error ${target}`] = v(`err.${e.id}.${target}`);
            }
        }
        return { id: e.id, label: e.label ?? e.id, kind: e.type, ...(e.path ? { path: e.path } : {}), data };
    });
    const ledgers = (scene.systems ?? []).filter(y => y.kind === 'ledger');
    const edges = (scene.relations ?? []).map(r => {
        const data = { rate: finite(r.rate) ? r.rate : null };
        const lg = ledgers.find(y => y.relations === r.kind);
        if (values && lg && finite(r.rate)) {
            const w = values[`sys.${lg.id}.${r.from}.withheld`];
            data.flow = r.rate * (1 - (Number.isFinite(w) ? w : 0));
        }
        return { from: r.from, to: r.to, kind: r.kind, ...(r.label ? { label: r.label } : {}), data };
    });
    // What an entity sees is an edge too (kind `sees`): its first-person view reaches the entity a name is about —
    // `cn.stock` is China's, `oil.cn.inflow` is China's as the oil ledger computes it.
    const ids = new Set(nodes.map(n => n.id)), econ = new Set((scene.systems ?? []).filter(y => ECONOMIC_SYSTEMS.includes(y.kind)).map(y => y.id));
    for (const e of scene.entities ?? []) {
        const seen = new Map();
        for (const name of e.sees ?? []) {
            const [head, second] = name.split('.'), to = ids.has(head) ? head : econ.has(head) && ids.has(second) ? second : null;
            if (!to || to === e.id)
                continue;
            seen.set(to, [...(seen.get(to) ?? []), name]);
        }
        for (const [to, names] of seen)
            edges.push({ from: e.id, to, kind: 'sees', label: names.join(', '), data: { sees: names } });
    }
    return { nodes, edges };
}
