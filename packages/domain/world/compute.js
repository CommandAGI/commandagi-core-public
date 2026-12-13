// The compute pool (docs/compute.md): a compute account is data. A provider kind (aws, gcp, azure, a GPU cloud, a
// model provider) says what its credential holds and what it can offer; an account of it (its service-account lines
// and one row of infra/services/compute.csv) says what it does offer, where, at what price and how many at once.
// Placement chooses among all enabled accounts by capability, region, price and health. Pure: no network, no clock.
import { accountId, heldAt, signalOf } from './services.js';

/**
 * The capability families. `vm` and `container` are by the hour; `serverless` by the request; `model` by million
 * tokens. `device:<engine>` is a simulated device a provider starts on demand, by the hour (computaco's
 * `device:computerworld-<platform>`, docs/providers/computaco.md): it is not a VM, and what it does is never physical.
 */
export const CAPABILITIES = Object.freeze(['vm', 'gpu', 'container', 'serverless', 'model', 'device']);
export const PRICE_UNITS = Object.freeze({ h: 'hour', req: 'request', Mtok: 'million tokens' });
const DEFAULT_UNIT = Object.freeze({ vm: 'h', gpu: 'h', container: 'h', serverless: 'req', model: 'Mtok', device: 'h' });

const CLOUD = ['vm', 'gpu', 'container', 'serverless'];
const GPU_CLOUD = ['vm', 'gpu', 'container', 'serverless'];
const MODEL = ['model'];

/**
 * The provider kinds. A kind is the name of a service (`SVC__<KIND>__…`): `needs` are the fields an account must hold
 * to be placed on; `can` the capability families its API can provision. Adding a kind is a row here and the code that
 * calls its API at the edge (a launcher); an account of a kind is never code.
 */
export const KINDS = Object.freeze({
    aws: { class: 'cloud', can: CLOUD, needs: ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'] },
    gcp: { class: 'cloud', can: CLOUD, needs: ['SERVICE_ACCOUNT_JSON', 'PROJECT_ID'] },
    // An owned machine is a service account too. HOST names an SSH config entry; it is never a key. A machine with a
    // GPU offers it (`gpu:<type>*<count>`): a pool job runs there (runtime/local-host/pool-jobs.mjs).
    ssh: { class: 'owned-host', can: ['vm', 'gpu'], needs: ['HOST'] },
    azure: { class: 'cloud', can: CLOUD, needs: ['CLIENT_ID', 'CLIENT_SECRET', 'TENANT_ID', 'SUBSCRIPTION_ID'] },
    hetzner: { class: 'cloud', can: ['vm'], needs: ['TOKEN'] },
    vultr: { class: 'cloud', can: ['vm', 'gpu'], needs: ['API_KEY'] },
    runpod: { class: 'gpu-cloud', can: GPU_CLOUD, needs: ['API_KEY'] },
    lambda: { class: 'gpu-cloud', can: ['vm', 'gpu'], needs: ['API_KEY'] },
    vast: { class: 'gpu-cloud', can: ['vm', 'gpu', 'container'], needs: ['API_KEY'] },
    coreweave: { class: 'gpu-cloud', can: GPU_CLOUD, needs: ['API_KEY'] },
    modal: { class: 'gpu-cloud', can: ['gpu', 'container', 'serverless'], needs: ['TOKEN_ID', 'TOKEN_SECRET'] },
    openrouter: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    deepseek: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    fireworks: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    dashscope: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    together: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    groq: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    deepinfra: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    anthropic: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    openai: { class: 'model', can: MODEL, needs: ['API_KEY'] },
    // Computaco (docs/providers/computaco.md): simulated computers (ComputerWorld) as a hosted API, and its agents' models.
    // URL is its door (https://computaco.ai when left out), never a key. `offers` is what an account held with no
    // compute row offers: each platform's computer; its capacity is what the account's plan has left (GET /v1/me).
    computaco: { class: 'device-cloud', can: ['device', 'model'], needs: ['API_KEY'], offers: Object.freeze(['computerworld-macos', 'computerworld-windows', 'computerworld-ubuntu', 'computerworld-ios', 'computerworld-android'].map(e => parseOffer(`device:${e}`))) },
});

const COLUMNS = ['service', 'account', 'region', 'capacity', 'offers', 'note'];
const WORD = /^[a-z][a-z0-9-]*$/;

/**
 * One capability, written `vm`, `container`, `serverless`, `gpu:h100*8` (a type, `*` and a count; 1 when left out) or
 * `model:deepseek-chat`, then `@<price>/<h|req|Mtok>` (the unit has a default per family). → offer | { problem }.
 */
export function parseOffer(text) {
    const m = /^([a-z]+)(?::([A-Za-z0-9._/-]+?)(?:\*(\d+))?)?(?:@(\d+(?:\.\d+)?)(?:\/(h|req|Mtok))?)?$/.exec(String(text).trim());
    if (!m || !CAPABILITIES.includes(m[1])) return { problem: `${JSON.stringify(text)} is <vm|gpu:type*count|container|serverless|model:name|device:engine>@<price>/<h|req|Mtok>` };
    const [, kind, name, count, price, unit] = m;
    const named = kind === 'gpu' || kind === 'model' || kind === 'device';
    if (named && !name) return { problem: `${kind} needs a name (${kind}:…)` };
    if (!named && name) return { problem: `${kind} takes no name` };
    if (count !== undefined && kind !== 'gpu') return { problem: `only a gpu has a count` };
    const u = unit ?? DEFAULT_UNIT[kind];
    return { kind, name: name ?? null, count: kind === 'gpu' ? Number(count ?? 1) : 1, price: price === undefined ? null : Number(price), unit: u };
}

/**
 * The declaration of what an account offers (`infra/services/compute.csv`): rows `[service, account, region, capacity,
 * offers, note]` as a CSV reader gives them. `region`: names apart by `;` (none: anywhere); `capacity`: how many units
 * the account may run at once (empty: no bound; 0: in the pool, serving nothing). → { declared, problems }.
 */
export function declaredCompute(rows) {
    const problems = [];
    const declared = [];
    const [header, ...body] = (rows ?? []).filter(r => r.some(c => String(c).trim() !== ''));
    if (!header) return { declared, problems };
    if (header.map(c => String(c).trim()).join(',') !== COLUMNS.join(',')) return { declared, problems: [`the header is ${COLUMNS.join(',')}`] };
    const seen = new Set();
    for (const cells of body) {
        const row = Object.fromEntries(COLUMNS.map((k, i) => [k, String(cells[i] ?? '').trim()]));
        const at = `${row.service}/${row.account}`;
        if (!WORD.test(row.service) || !WORD.test(row.account)) { problems.push(`${at}: a service and an account are lower-case words`); continue; }
        if (seen.has(at)) { problems.push(`${at} is declared twice`); continue; }
        seen.add(at);
        const kind = KINDS[row.service];
        if (!kind) { problems.push(`${at}: ${row.service} is not a provider kind (add it to KINDS in compute.js)`); continue; }
        const capacity = row.capacity === '' ? null : Number(row.capacity);
        if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) { problems.push(`${at}: capacity is a whole number, 0 or more`); continue; }
        const offers = [];
        let bad = null;
        for (const part of row.offers.split(';').map(p => p.trim()).filter(Boolean)) {
            const o = parseOffer(part);
            if (o.problem) { bad = o.problem; break; }
            if (!kind.can.includes(o.kind)) { bad = `${row.service} cannot offer ${o.kind}`; break; }
            offers.push(o);
        }
        if (bad) { problems.push(`${at}: ${bad}`); continue; }
        if (!offers.length) { problems.push(`${at}: offers nothing`); continue; }
        declared.push({ id: accountId(row.service, row.account), service: row.service, account: row.account, regions: row.region.split(';').map(r => r.trim()).filter(Boolean), capacity, offers, note: row.note || null });
    }
    return { declared, problems };
}

/** What an account of `kind` offers when no compute row says: every family its API can start, unpriced, a GPU as
 *  the generic `gpu:gpu*1` of the provisioner's catalog. */
const defaultOffers = kind => KINDS[kind].offers ?? KINDS[kind].can.filter(c => c !== 'model' && c !== 'device').map(c => parseOffer(c === 'gpu' ? 'gpu:gpu*1' : c));

/**
 * The pool: every compute row joined to its service account (`accountsFrom`'s). An account in the pool is
 * `{ id, kind, class, regions, capacity, offers, priority, enabled, entity, limits }`. A row with no credential lines
 * is not placed on, and is listed in `missing` (what the owner must still create); an account lacking a field of its
 * kind's `needs` is listed too. `enabled: false` stays in the pool and is never chosen.
 *
 * With `purpose`, the pool is the accounts of a provider kind whose declaration names that purpose: one row of
 * accounts.csv puts an account in it. A compute row then only narrows it (region, capacity, priced offers); without
 * one the account offers what its kind can start, anywhere, with no bound.
 */
export function computePool({ services, declared, purpose }) {
    const pool = [];
    const missing = [];
    if (purpose) {
        const rows = new Map((declared ?? []).map(d => [d.id, d]));
        const serving = Object.entries(services ?? {}).filter(([kind]) => KINDS[kind]).flatMap(([, list]) => list).filter(a => a.purposes?.includes(purpose));
        return computePool({
            services,
            declared: serving.map(a => rows.get(a.id) ?? { id: a.id, service: a.service, account: a.name, regions: [], capacity: null, offers: defaultOffers(a.service), note: null }),
        });
    }
    for (const d of declared ?? []) {
        const account = (services?.[d.service] ?? []).find(a => a.id === d.id);
        if (!account) { missing.push({ id: d.id, why: 'no credential lines (SVC__' + d.service.toUpperCase().replace(/-/g, '_') + '__…)' }); continue; }
        const lacking = KINDS[d.service].needs.filter(f => !account.fields[f]);
        if (lacking.length) { missing.push({ id: d.id, why: `lacks ${lacking.join(', ')}` }); continue; }
        pool.push({ id: d.id, kind: d.service, class: KINDS[d.service].class, regions: d.regions, capacity: d.capacity, offers: d.offers, priority: account.priority ?? 0, enabled: account.enabled !== false, entity: account.entity ?? null, limits: account.limits ?? [], fields: account.fields });
    }
    return { pool, missing };
}

const regionOk = (entry, region) => !region || !entry.regions.length || entry.regions.some(r => r === region || region.startsWith(r) || r.startsWith(region));

/** Whether `offer` meets `want` (`{ kind, name?, count?, region? }`): the same family and name, at least the count. */
const meets = (offer, want) => offer.kind === want.kind && (want.name ? offer.name === want.name : true) && (want.kind !== 'gpu' || offer.count >= (want.count ?? 1));

const HEALTH_RANK = { ok: 0, degraded: 1 };

/**
 * Where a request can run, best first.
 *
 *   want     { kind: 'vm'|'gpu'|'container'|'serverless'|'model', name?, count?, region?, maxPrice? }
 *   marks    { <account id>: { state, until } } an account a provider limited, refused or ran out (services.js)
 *   health   { <account id>: 'ok' | 'degraded' | 'down' } what a probe says (none: ok). `down` is never chosen
 *   inUse    { <account id>: units running now }: an account at its capacity is passed
 *   exclude  account ids already tried
 *   by       'price' (default): the cheapest healthy first, priority breaks a tie; 'priority': the lowest priority
 *            first, then the cheapest (docs/services.md's rule)
 *
 * An offer with no price ranks last among the priced, so a free-text account is never chosen by an accident of price.
 * → { candidates: [{ id, kind, offer, price, unit, priority, health }], why: [{ id, reason }] } — `why` says what
 * left each other account out, for a record and for the owner.
 */
export function place({ pool, want, marks = {}, health = {}, inUse = {}, exclude = [], now, by = 'price' }) {
    const candidates = [];
    const why = [];
    for (const entry of pool ?? []) {
        const out = reason => why.push({ id: entry.id, reason });
        if (!entry.enabled) { out('disabled'); continue; }
        if (exclude.includes(entry.id)) { out('already tried'); continue; }
        if (heldAt(marks[entry.id], now)) { out(`held: ${marks[entry.id].state} until ${new Date(marks[entry.id].until).toISOString()}`); continue; }
        if ((health[entry.id] ?? 'ok') === 'down') { out('down'); continue; }
        // A VM request with cores consumes that many capacity units. Without cores, retain the
        // one-placement unit used by providers whose declared capacity counts instances.
        const demand = want.kind === 'vm' && Number.isFinite(want.cores) ? want.cores : 1;
        if (entry.capacity !== null && (inUse[entry.id] ?? 0) + demand > entry.capacity) { out(entry.capacity === 0 ? 'capacity 0' : 'at capacity'); continue; }
        if (!regionOk(entry, want.region)) { out('other region'); continue; }
        const offers = entry.offers.filter(o => meets(o, want) && (want.maxPrice === undefined || o.price === null || o.price <= want.maxPrice));
        if (!offers.length) { out(`offers no ${want.kind}${want.name ? `:${want.name}` : ''} within the price`); continue; }
        const offer = offers.reduce((a, b) => ((a.price ?? Infinity) <= (b.price ?? Infinity) ? a : b));
        candidates.push({ id: entry.id, kind: entry.kind, fields: entry.fields, regions: entry.regions, capacity: entry.capacity, offer, price: offer.price, unit: offer.unit, priority: entry.priority, health: health[entry.id] ?? 'ok' });
    }
    const cost = c => c.price ?? Infinity;
    const order = by === 'priority'
        ? (a, b) => a.priority - b.priority || HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || cost(a) - cost(b) || (a.id < b.id ? -1 : 1)
        : (a, b) => HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || cost(a) - cost(b) || a.priority - b.priority || (a.id < b.id ? -1 : 1);
    candidates.sort(order);
    return { candidates, why };
}

/**
 * Place a request and start it through the edge `launch(candidate) → value`, which calls the cloud's own API. A launch
 * that throws `{ status, headers, body }` (the provider's refusal) marks the account (`signalOf`) and, when the
 * request is `repeatable`, goes on to the next candidate. Starting a machine costs money, so by default it is made
 * once: the account is marked, the error goes back, and the next request chooses another account. A launch that
 * throws anything else is not about the account and goes back at once.
 * → { value, id, moves } | { unavailable: why[], moves }
 */
export async function placeAndLaunch({ pool, want, marks, health, inUse, now, by, launch, repeatable = false, onMove }) {
    const moves = [];
    const tried = [];
    let last = null;
    for (;;) {
        const held = await marks.get(pool.map(p => p.id));
        const { candidates, why } = place({ pool, want, marks: held, health, inUse, exclude: tried, now: now(), by });
        if (!candidates.length) {
            if (last) throw last.error;
            return { unavailable: why, moves };
        }
        const pick = candidates[0];
        if (last) {
            const move = { ...last.move, to: pick.id };
            moves.push(move);
            onMove?.(move);
        }
        try {
            return { value: await launch(pick), id: pick.id, offer: pick.offer, moves };
        }
        catch (error) {
            const sig = error && typeof error === 'object' && 'status' in error ? signalOf(error, now()) : null;
            if (!sig) throw error;
            if (sig.until !== null) await marks.put(pick.id, { state: sig.state, status: sig.status, until: sig.until, given: sig.given, at: now() });
            if (!repeatable) throw error;
            tried.push(pick.id);
            last = { error, move: { from: pick.id, state: sig.state, status: sig.status, until: sig.until } };
        }
    }
}

/**
 * What a probe history says of one account: `ok`, `degraded` or `down`, the `health` that `place` reads.
 * `history` is the account's probes, oldest first, `{ at, ok, ms? }`; only the last `window` count, and a probe older
 * than `maxAge` ms is no evidence. No fresh probe is `ok` (nothing says otherwise). All fresh probes failed: `down`.
 * Some failed, or the last one answered slower than `slowMs`: `degraded`.
 */
export function healthOf(history, { now, window = 3, maxAge = 15 * 60_000, slowMs = 5_000 } = {}) {
    const fresh = (history ?? []).filter(p => now - p.at <= maxAge).slice(-window);
    if (!fresh.length) return 'ok';
    const failed = fresh.filter(p => !p.ok).length;
    if (failed === fresh.length) return 'down';
    if (failed || (fresh[fresh.length - 1].ms ?? 0) > slowMs) return 'degraded';
    return 'ok';
}

/**
 * Probe every enabled account of the pool through the edge `probe(entry)` (one cheap authenticated call to the cloud: a
 * list, never a start) and fold the answer into `histories` (`{ <id>: probe[] }`, kept by the caller). A probe that
 * throws is a failed probe; a provider's refusal (`status`) is too. Starts nothing and costs no machine.
 * → { health: { <id>: 'ok'|'degraded'|'down' }, histories }
 */
export async function probePool({ pool, probe, histories = {}, now, keep = 10, ...rule }) {
    const next = { ...histories };
    await Promise.all((pool ?? []).filter(e => e.enabled).map(async entry => {
        const start = now();
        let ok = true;
        try { await probe(entry); }
        catch { ok = false; }
        next[entry.id] = [...(next[entry.id] ?? []), { at: start, ok, ms: now() - start }].slice(-keep);
    }));
    const health = {};
    for (const [id, h] of Object.entries(next)) health[id] = healthOf(h, { now: now(), ...rule });
    return { health, histories: next };
}
