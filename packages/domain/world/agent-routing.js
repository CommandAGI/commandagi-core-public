/**
 * RATING AGENTS' WORK AND ROUTING BY IT (docs/agent-routing.md; pure). A finished task gets ratings. Each rating becomes
 * an observation in a pool of experience: per task region (a cell of a fixed codebook) and per agent configuration
 * (harness, model, effort), the weighted outcome and cost. A new task is embedded, finds its cell with a fixed number of
 * dot products (the lookup is O(1) in the number of tasks the pool has learned from), and the router picks the free
 * member configuration with the best expected work per dollar, with exploration.
 *
 *   rating     { task, config, source, rater: { kind, id }, score 0…1, precision, confidence, importance, cost?, about }
 *              kept as a `rated` event in the thread's `tasks` stream. Its weight in the pool is
 *              importance × precision × confidence.
 *   embedding  a hashed bag of the task's words and the folders of its paths (no model, no network: the same text gives
 *              the same vector on every host).
 *   pool       CELLS cells of DIM numbers. A cell keeps its centroid, a sample of its tasks, running weighted sums per
 *              configuration, and the owner's prior. Learning is O(CELLS × DIM) per rating; splitting and merging cells
 *              is {@link maintain}, run off the lookup path.
 *   routing    {@link route}: score = (expected quality + exploration bonus) × importance / expected cost. The expected quality of a
 *              configuration in a cell is its observations shrunk toward the cell's prior, else toward the
 *              configuration's mean over every cell, else 0.5.
 */

// ── the rating record ──

/** What a rating came from. `outcome`: the task ended done or blocked; the others are later judgements. */
export const RATING_SOURCES = Object.freeze(['outcome', 'merge', 'gate', 'revert', 'owner', 'review', 'person']);
/** Who rated: a model (an LLM judge), a person, or the system (a merge, a gate or a revert read from the repository). */
export const RATER_KINDS = Object.freeze(['model', 'person', 'system']);
/** A task's importance when its rater gives none, by its priority. */
export const IMPORTANCE = Object.freeze({ urgent: 3, high: 2, medium: 1, low: 0.5, none: 0.5 });

const inRange = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
// A model name may carry a context suffix in brackets (Claude Code's `deepseek/deepseek-flash[1m]`): 2026-10-25, every
// DeepSeek member's rating was refused and the work after it (reviews, the branch note) skipped.
const CONFIG = /^[a-z0-9][a-z0-9._-]*\/(?:[A-Za-z0-9._:[\]-]+\/)+[A-Za-z0-9._:[\]-]+$/;

/** The key of an agent configuration: `<harness>/<model>/<effort>` (`default` where the agent file names none). */
export const configKey = m => `${m.cli}/${m.model ?? 'default'}/${m.effort ?? 'default'}`;
/** The harness of a configuration key (`claude`, `codex` …). */
export const familyOf = key => String(key).split('/')[0];

/** A rating's weight in the pool: how much it counts. */
export const ratingWeight = r => r.importance * r.precision * r.confidence;

/**
 * Check a rating (throws a refusal naming the field). → the rating, with only its own fields.
 * `precision`: how finely the rater measures (a test run 0.9, a glance 0.3); `confidence`: how sure the rater is of this score.
 */
export function ratingRecord(r) {
    const bad = why => { throw Object.assign(Error(`a rating ${why}`), { status: 400 }); };
    if (typeof r?.task !== 'string' || !r.task) bad('names its task (the task file\'s address)');
    if (!CONFIG.test(r.config ?? '')) bad('names the configuration that did the task: <harness>/<model>/<effort>');
    if (!RATING_SOURCES.includes(r.source)) bad(`has a source: ${RATING_SOURCES.join(', ')}`);
    if (!RATER_KINDS.includes(r.rater?.kind) || typeof r.rater?.id !== 'string' || !r.rater.id) bad(`names who rated: { kind: ${RATER_KINDS.join(' | ')}, id }`);
    if (!inRange(r.score, 0, 1)) bad('has a score from 0 to 1');
    if (!inRange(r.precision, 0.01, 1)) bad('has a precision from 0.01 to 1');
    if (!inRange(r.confidence, 0.01, 1)) bad('has a confidence from 0.01 to 1');
    if (!inRange(r.importance, 0.1, 10)) bad('has an importance from 0.1 to 10');
    if (r.cost !== undefined && !inRange(r.cost, 0, 1e6)) bad('has a cost in USD, or none');
    const about = r.about ?? {};
    return {
        task: r.task, config: r.config, source: r.source, rater: { kind: r.rater.kind, id: r.rater.id },
        score: r.score, precision: r.precision, confidence: r.confidence, importance: r.importance,
        ...(r.cost !== undefined ? { cost: r.cost } : {}),
        about: { title: String(about.title ?? '').slice(0, 200), excerpt: String(about.excerpt ?? '').slice(0, 600), paths: (about.paths ?? []).slice(0, 200).map(String), labels: (about.labels ?? []).slice(0, 20).map(String) },
        ...(typeof r.note === 'string' && r.note ? { note: r.note.slice(0, 400) } : {}),
    };
}

/**
 * The ratings the first sources give an attempt (from agent-cost.js `attemptsOf`, judged by task-gates.mjs): a task
 * that ended blocked, a merge, the gate's verdict on it, a revert. `base`: { task, config, importance, cost?, about }.
 * Each is a system rating: the precision is that of the evidence, the confidence is lower where the evidence is a
 * suspect (a failed gate counts against every task merged in its range: agent-cost.js gateAfter).
 */
export function ratingsOfAttempt(a, base, { reverted = false } = {}) {
    const system = { kind: 'system', id: 'task-gates' };
    const make = (source, score, precision, confidence, note) => ratingRecord({ ...base, source, rater: system, score, precision, confidence, note });
    if (a.outcome === 'blocked') return [make('outcome', 0.1, 0.6, 0.6, `blocked: ${a.why ?? 'no reason given'}`)];
    if (a.outcome !== 'done') return [];
    const out = [];
    if (!a.gate?.merged) return [make('outcome', 0.6, 0.3, 0.5, 'done, not merged yet')];
    out.push(make('merge', 0.8, 0.5, 0.7, 'merged'));
    const judged = Object.keys(a.gate.gates ?? {}).length > 0;
    if (judged) out.push(a.gate.broke.length ? make('gate', 0.2, 0.8, 0.5, `the merge broke ${a.gate.broke.join(', ')} (a suspect)`) : make('gate', 1, 0.8, 0.8, 'the gate passed after the merge'));
    if (reverted) out.push(make('revert', 0, 0.9, 0.9, 'the merge was reverted'));
    return out;
}

/** The owner's reaction to a task's work as a rating: `up` or `down`, or a score 0…1. */
export function ownerRating(reaction, base, owner = 'owner') {
    const score = reaction === 'up' ? 1 : reaction === 'down' ? 0 : reaction;
    return ratingRecord({ ...base, source: 'owner', rater: { kind: 'person', id: owner }, score, precision: 0.95, confidence: 0.9 });
}

// ── the embedding ──

/** The embedding's size and the codebook's size: fixed, so a lookup is CELLS × DIM operations whatever the pool has learned. */
export const DIM = 128;
export const CELLS = 256;
const SAMPLE = 8;

const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
const STOP = new Set('the and for with that this from are was but not you all can has have its into use used using out one two new add make when then than also each any task tasks should must will never only else see per via'.split(' '));
const words = text => (String(text ?? '').toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []).filter(w => !STOP.has(w)).map(w => w.length > 5 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/**
 * The features of a task, before they become a vector: its title's words (twice the weight), its text's words, its
 * labels, and for each path the folders from the top down (a path in `packages/domain/world` counts for `packages`,
 * `packages/domain` and `packages/domain/world`) and the words of its file name. → Map (token → count). A candidate
 * vectorizer ({@link embedTask} is the shipped one) weights these its own way.
 */
export function taskTokens({ title = '', text = '', labels = [], paths = [] } = {}) {
    const bag = new Map();
    const add = (tok, w) => bag.set(tok, (bag.get(tok) ?? 0) + w);
    for (const w of words(title)) add(`w:${w}`, 2);
    for (const w of words(text)) add(`w:${w}`, 1);
    for (const l of labels) add(`l:${String(l).toLowerCase()}`, 1.5);
    for (const p of paths) {
        const parts = String(p).split('/').filter(Boolean);
        parts.slice(0, -1).forEach((_, i) => add(`p:${parts.slice(0, i + 1).join('/')}`, 1));
        for (const w of words(parts.at(-1)?.replace(/\.[a-z0-9]+$/i, '').replace(/[-_.]/g, ' '))) add(`w:${w}`, 1);
    }
    return bag;
}
/**
 * A task's vector: its tokens ({@link taskTokens}) hashed into `DIM` numbers, each count square-rooted. The vector has
 * length 1, so a lookup is a dot product (an empty task: all zeros).
 */
export function embedTask(task) {
    const v = new Array(DIM).fill(0);
    for (const [tok, c] of taskTokens(task)) {
        const h = fnv(tok);
        v[h % DIM] += (h >>> 16 & 1 ? 1 : -1) * Math.sqrt(c);
    }
    return unit(v);
}
/**
 * What a vectorizer says about itself: its `name` and `version`, and, when it learns its weights, the `state` that builds
 * it again in another process. A pool's centroids are only meaningful to the vectorizer that made them, so the pool
 * records this ({@link createPool}) and a reader checks it ({@link sameEmbedding}).
 */
export const SHIPPED_EMBEDDING = { name: 'hashed-words', version: 1 };
embedTask.embedding = SHIPPED_EMBEDDING;
/** The marker a vectorizer carries (`embed.embedding`), or null for one that names none (a candidate in the fitter). */
export const embeddingOf = embed => embed?.embedding ?? null;
/** Whether two markers name the same vectorizer: the version too, since one version's vectors mean nothing to another. */
export const sameEmbedding = (a, b) => !!a && !!b && a.name === b.name && (a.version ?? 1) === (b.version ?? 1);
/** A vector of length 1, rounded to 1e-4: what every vectorizer returns, so a lookup is one dot product. */
export function unit(v) {
    const n = Math.hypot(...v);
    return n ? v.map(x => Math.round(x / n * 1e4) / 1e4) : v;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** How many observations a prior is worth. */
export const PRIOR_WEIGHT = 3;
const DEFAULT_QUALITY = 0.5;
/** A task joins a cell when its cosine to the cell's centroid is at least this, else it opens a cell (while one is free). */
export const JOIN_SIM = 0.15;
/** Observations count half after this long (configurations change: a model is updated, a prompt is rewritten). */
export const HALF_LIFE_MS = 60 * 86400000;
/** The exploration bonus: EXPLORE × sqrt(ln(observed weight in the cell + 2) / (the configuration's weight + 1)). */
export const EXPLORE = 0.3;

/** Merge routing layers from broad to local. A matching record key is replaced; unrelated records accumulate. */
export function mergeRoutingKnowledge(...layers) {
    const merged = { priors: [], rules: [], prices: [], observations: [] };
    for (const layer of layers) for (const group of Object.keys(merged)) {
        const byId = new Map(merged[group].map(row => [row.id, row]));
        for (const row of layer?.[group] ?? []) {
            if (typeof row?.id !== 'string' || !row.id) throw Object.assign(Error(`routing ${group} entry needs an id`), { status: 400 });
            byId.set(row.id, { ...byId.get(row.id), ...row });
        }
        merged[group] = [...byId.values()];
    }
    return merged;
}

/**
 * The cost per task a knowledge states for configurations: { <config>: USD }, from its `<price>` entries that name a
 * `config` and a `cost` in USD (a price in another currency prices nothing: the pool and the readings are in dollars).
 * It fills a cost nothing measured: a configuration with no rating that carried a cost and no reading of its spend.
 */
export function statedCosts(knowledge) {
    const out = {};
    for (const p of knowledge?.prices ?? []) {
        if (typeof p.config !== 'string' || !p.config || !Number.isFinite(p.cost) || p.cost < 0) continue;
        if (p.currency && String(p.currency).toUpperCase() !== 'USD') continue;
        out[p.config] = p.cost;
    }
    return out;
}

// ── the pool ──

const emptyCell = () => ({ centroid: null, n: 0, prior: null, arms: {}, sample: [] });
const emptyArm = () => ({ w: 0, sq: 0, sc: 0, wc: 0, n: 0, t: 0 });

/** A pool with the owner's priors in their anchor cells. `embed`: the vectorizer (a candidate, for the fitter). */
export function createPool(knowledge = null, { embed = embedTask } = {}) {
    const pool = { dim: DIM, embedding: embeddingOf(embed), cells: Array.from({ length: CELLS }, emptyCell), global: {}, seen: 0 };
    applyKnowledge(pool, knowledge, { embed });
    return pool;
}
/**
 * Write knowledge into a pool: each prior takes the cell that already carries it (by id or region name), else a free
 * cell; each observation adds its arms to its region's cell (else a free cell, else nothing). A pool being created and
 * a local layer laid over one the host already learned both go through here. `observations: false` lays only the
 * priors over an existing pool (a persisted pool already counted the observations it was created from). `embed`: the
 * vectorizer (a candidate, for the fitter).
 */
export function applyKnowledge(pool, knowledge = null, { observations = true, embed = embedTask } = {}) {
    const cells = pool.cells;
    let priors = [];
    if (knowledge?.priors?.length) {
        const byRegion = new Map();
        for (const p of knowledge.priors) {
            const name = p.region ?? p.name;
            if (!name) continue;
            const prior = byRegion.get(name) ?? { id: name, name, text: p.text ?? name, quality: {}, weight: p.weight ?? PRIOR_WEIGHT };
            const family = p.harness ?? (p.config ? familyOf(p.config) : null);
            Object.assign(prior.quality, typeof p.quality === 'number' && family ? { [family]: p.quality } : p.qualityByHarness ?? {});
            prior.text = p.text ?? prior.text;
            byRegion.set(name, prior);
        }
        priors = [...byRegion.values()];
    }
    for (const p of priors) {
        const known = cells.find(c => c.prior && ((p.id && c.prior.id === p.id) || c.prior.name === p.name));
        if (known) { known.prior = { ...known.prior, quality: { ...p.quality } }; known.n = Math.max(known.n, p.weight ?? PRIOR_WEIGHT); continue; }
        const free = cells.findIndex(c => !c.centroid);
        if (free < 0) continue;
        cells[free].centroid = embed({ title: p.name, text: p.text });
        cells[free].prior = { id: p.id ?? `default:${free}`, name: p.name, quality: { ...p.quality } };
        cells[free].n = p.weight ?? PRIOR_WEIGHT;
    }
    if (!observations) return pool;
    for (const o of knowledge?.observations ?? []) {
        if (!Number.isFinite(o.quality) || typeof o.config !== 'string' || !o.config) continue;
        // A region no prior names gets one cell, named and anchored on the region's words as a prior's is, so its other
        // rows join it and a task of that region finds it.
        const name = o.region ?? 'general work';
        let cell = cells.find(c => c.prior?.name === name);
        if (!cell) {
            const free = cells.findIndex(c => !c.centroid);
            if (free < 0) continue;
            cell = cells[free]; cell.centroid = embed({ title: name, text: o.text ?? '' }); cell.n = 0;
            cell.prior = { id: `region:${name}`, name, quality: {} };
        }
        const count = Number.isFinite(o.count) && o.count > 0 ? o.count : 1;
        const w = Number.isFinite(o.weight) && o.weight > 0 ? o.weight : count;
        const arm = { w, sq: w * o.quality, sc: Number.isFinite(o.cost) ? w * o.cost : 0, wc: Number.isFinite(o.cost) ? w : 0, n: count, t: 0 };
        cell.arms[o.config] = { ...(cell.arms[o.config] ?? emptyArm()), w: (cell.arms[o.config]?.w ?? 0) + arm.w, sq: (cell.arms[o.config]?.sq ?? 0) + arm.sq, sc: (cell.arms[o.config]?.sc ?? 0) + arm.sc, wc: (cell.arms[o.config]?.wc ?? 0) + arm.wc, n: (cell.arms[o.config]?.n ?? 0) + arm.n };
        pool.global[o.config] = { ...(pool.global[o.config] ?? emptyArm()), w: (pool.global[o.config]?.w ?? 0) + arm.w, sq: (pool.global[o.config]?.sq ?? 0) + arm.sq, sc: (pool.global[o.config]?.sc ?? 0) + arm.sc, wc: (pool.global[o.config]?.wc ?? 0) + arm.wc, n: (pool.global[o.config]?.n ?? 0) + arm.n };
        // `seen` counts the ratings this pool learned, so a person reads this account's work, not the shipped summary's;
        // a row's own counts stay on its arm and its cell.
        cell.n += count;
    }
    return pool;
}
/**
 * A pool that lays `knowledge` over `pool` without changing it: the host's routing copy for one folder's knowledge.
 * `embed`: the vectorizer the pool's centroids were made with, so a region only the folder names lands in its space.
 */
export function poolWithKnowledge(pool, knowledge, { embed = embedTask } = {}) {
    if (!knowledge?.priors?.length && !knowledge?.observations?.length) return pool;
    // The maps are copied because laying arms in writes keys into them; the arms themselves are replaced, never changed.
    const copy = { ...pool, global: { ...pool.global }, cells: pool.cells.map(c => ({ ...c, arms: { ...c.arms }, ...(c.prior ? { prior: { ...c.prior, quality: { ...c.prior.quality } } } : {}) })) };
    applyKnowledge(copy, knowledge, { embed });
    return copy;
}

const decay = (arm, now) => {
    if (!arm.t || now <= arm.t) return arm;
    const f = 0.5 ** ((now - arm.t) / HALF_LIFE_MS);
    return { ...arm, w: arm.w * f, sq: arm.sq * f, sc: arm.sc * f, wc: arm.wc * f };
};
const touch = (map, key, rating, w, now) => {
    const a = decay(map[key] ?? emptyArm(), now);
    a.w += w; a.sq += w * rating.score; a.n += 1; a.t = now;
    if (typeof rating.cost === 'number') { a.sc += w * rating.cost; a.wc += w; }
    map[key] = a;
};

/** The cell a vector belongs to: { index, sim } for the nearest non-empty cell (CELLS dot products), or null for an empty pool. */
export function lookup(pool, vec) {
    let best = null;
    for (let i = 0; i < pool.cells.length; i++) {
        const c = pool.cells[i].centroid;
        if (!c) continue;
        const sim = dot(c, vec);
        if (!best || sim > best.sim) best = { index: i, sim };
    }
    return best;
}

/**
 * Learn one rating. The rating's task opens a cell when no cell is near it and one is free; otherwise it joins the
 * nearest cell and moves its centroid a step towards it. → the cell's index. O(CELLS × DIM).
 */
export function observe(pool, rating, { now = Date.now(), embed = embedTask } = {}) {
    const r = ratingRecord(rating);
    const vec = embed({ title: r.about.title, text: r.about.excerpt, labels: r.about.labels, paths: r.about.paths });
    let hit = lookup(pool, vec);
    if (!hit || (hit.sim < JOIN_SIM && pool.cells.some(c => !c.centroid))) {
        const free = pool.cells.findIndex(c => !c.centroid);
        if (free >= 0) { pool.cells[free].centroid = vec; hit = { index: free, sim: 1 }; }
    }
    if (!hit) return -1;
    const cell = pool.cells[hit.index];
    const w = ratingWeight(r);
    if (cell.n > 0 && vec.some(x => x)) {
        const step = Math.max(1 / (cell.n + 1), 0.02);
        cell.centroid = unit(cell.centroid.map((x, i) => x * (1 - step) + vec[i] * step));
    }
    cell.n += 1;
    cell.sample.push(vec);
    if (cell.sample.length > SAMPLE) cell.sample.shift();
    touch(cell.arms, r.config, r, w, now);
    touch(pool.global, r.config, r, w, now);
    pool.seen += 1;
    return hit.index;
}

/**
 * The expected quality of a configuration in a cell: its observed weighted mean shrunk toward its prior, which is the
 * cell's prior for the harness (the owner's), else the configuration's mean over all cells, else 0.5. → { quality, weight, prior }.
 */
export function expectedQuality(pool, index, config, { now = Date.now(), priorWeight = PRIOR_WEIGHT } = {}) {
    const cell = index >= 0 ? pool.cells[index] : null;
    const arm = cell?.arms[config] ? decay(cell.arms[config], now) : null;
    const g = pool.global[config] ? decay(pool.global[config], now) : null;
    const prior = cell?.prior?.quality?.[familyOf(config)] ?? (g && g.w > 0 ? g.sq / g.w : DEFAULT_QUALITY);
    const w = arm?.w ?? 0;
    return { quality: ((arm?.sq ?? 0) + priorWeight * prior) / (w + priorWeight), weight: w, prior };
}
/** The mean cost of a configuration in USD (in the cell, else over all cells), or null when no rating carried a cost. */
export function expectedCost(pool, index, config, { now = Date.now() } = {}) {
    const arm = index >= 0 && pool.cells[index].arms[config] ? decay(pool.cells[index].arms[config], now) : null;
    if (arm?.wc > 0) return arm.sc / arm.wc;
    const g = pool.global[config] ? decay(pool.global[config], now) : null;
    return g?.wc > 0 ? g.sc / g.wc : null;
}

/** What a rule matches a member by: its configuration, its model and its channel, lower case. */
export const memberKey = m => `${m.config ?? ''} ${m.model ?? ''} ${m.channel ?? ''}`.toLowerCase();
const isUncensored = key => /uncensored/.test(key);
/**
 * Whether a member is an uncensored model under the hard rules: one the rules name with `uncensored`. Every branch such
 * a member touches receives an audit, whatever the task (`docs/agent-routing.md` § hard rules).
 */
export const auditedConfig = (rules, key) => (rules ?? []).some(rule => rule.uncensored && isUncensored(String(key).toLowerCase()));
/**
 * Whether a routing rule takes a member out for a task. A rule denies only where each of its conditions holds: its
 * `harness`, `channel` (`api` or `cli`), `model` and `deny` words are substrings of the member's key ({@link memberKey});
 * `uncensored` matches only an uncensored configuration; `sensitive` only a task whose title, text or labels name one of
 * its words (a task's own words count: a security task is denied the uncensored member whoever routed it).
 */
export function ruleDenies(rule, member, sensitiveText = '') {
    if (!rule?.deny) return false;
    const key = memberKey(member);
    if (Array.isArray(rule.deny) && !rule.deny.some(x => key.includes(String(x).toLowerCase()))) return false;
    if (rule.harness && !key.includes(String(rule.harness).toLowerCase())) return false;
    if (rule.channel && !key.includes(String(rule.channel).toLowerCase())) return false;
    if (rule.model && !String(member.model ?? '').toLowerCase().includes(String(rule.model).toLowerCase())) return false;
    if (rule.uncensored && !isUncensored(key)) return false;
    if (rule.sensitive && ![].concat(rule.sensitive).some(word => sensitiveText.includes(String(word).toLowerCase()))) return false;
    return true;
}

/**
 * Which of `members` ({ id, config }) should do a task: the one with the best expected work per dollar, exploration
 * included. `costs`: configuration → USD a task costs when the pool has not seen a cost (agent-cost.js `usdPerTask`);
 * `prices`: configuration → USD the knowledge in force states ({@link statedCosts}), which fills only what no rating
 * and no reading priced. A configuration with no cost anywhere is priced at the mean of those with one (1 when none
 * has), so cost never decides what it does not know. → { member, cell, sim, ranked: [{ member, config, quality, weight,
 * bonus, cost, score }] } (best first; ties go to the member listed first). A task whose region the pool has no cell for
 * scores by prior alone. A rule takes a member out before scoring ({@link ruleDenies}); when the rules take out every
 * member, the routing names each one and the rules that denied it (`refusedBy`) and picks none, so the caller waits for
 * a member a rule allows instead of handing the work to a denied one.
 */
export function route(pool, task, members, { costs = {}, prices = {}, now = Date.now(), importance = 1, rules = [], priorWeight = PRIOR_WEIGHT, explore = EXPLORE, embed = embedTask } = {}) {
    if (!members.length) return { member: null, cell: -1, sim: 0, ranked: [] };
    const sensitiveText = `${task.title ?? ''} ${task.text ?? ''} ${(task.labels ?? []).join(' ')}`.toLowerCase();
    const rawImportance = Number.isFinite(task.importance) ? task.importance : importance;
    importance = Number.isFinite(rawImportance) && rawImportance > 0 ? rawImportance : 1;
    const denials = members.map((m, i) => ({ member: m.id, i, rules: rules.filter(rule => ruleDenies(rule, m, sensitiveText)).map(rule => rule.id ?? 'rule') }))
        .filter(d => d.rules.length);
    const candidates = members.filter((m, i) => !denials.some(d => d.i === i));
    if (!candidates.length) return { member: null, cell: -1, sim: 0, ranked: [], refused: true, refusedBy: denials.map(({ member, rules: ids }) => ({ member, rules: ids })) };
    const vec = embed(task);
    const hit = vec.some(x => x) ? lookup(pool, vec) : null;
    const index = hit && hit.sim >= JOIN_SIM ? hit.index : -1;
    const cell = index >= 0 ? pool.cells[index] : null;
    const observed = cell ? Object.values(cell.arms).reduce((s, a) => s + a.w, 0) : 0;
    members = candidates;
    const known = members.map(m => expectedCost(pool, index, m.config, { now }) ?? costs[m.config] ?? prices[m.config] ?? null);
    const priced = known.filter(c => c !== null && c > 0);
    const fill = priced.length ? priced.reduce((s, c) => s + c, 0) / priced.length : 1;
    const ranked = members.map((m, i) => {
        const q = expectedQuality(pool, index, m.config, { now, priorWeight });
        // A rank, not a probability: a cap at 1 ties every configuration whose sum passes it, so in a cell that has learned
        // (its weight raises the bonus) two untried configurations score alike however their priors differ.
        const bonus = explore * Math.sqrt(Math.log(observed + 2) / (q.weight + 1));
        const cost = known[i] > 0 ? known[i] : fill;
        return { member: m.id, config: m.config, quality: q.quality, weight: q.weight, prior: q.prior, bonus, cost, importance, score: (q.quality + bonus) * importance / cost };
    });
    const order = ranked.map((r, i) => [r, i]).sort((a, b) => b[0].score - a[0].score || a[1] - b[1]).map(x => x[0]);
    const chosen = members.find(m => m.id === order[0].member);
    return { member: order[0].member, cell: index, sim: hit?.sim ?? 0, region: cell?.prior?.name ?? null, audited: chosen ? auditedConfig(rules, memberKey(chosen)) : false, ranked: order };
}

// ── off the lookup path ──

/** Cells this near are one region. */
export const MERGE_SIM = 0.92;
/** A cell whose sample is this spread out (mean cosine to its centroid below) is two regions, once it has SPLIT_MIN tasks. */
export const SPLIT_SIM = 0.75;
export const SPLIT_MIN = 24;

const addArms = (into, from, scale = 1) => {
    for (const [k, a] of Object.entries(from)) {
        const t = into[k] ?? emptyArm();
        into[k] = { w: t.w + a.w * scale, sq: t.sq + a.sq * scale, sc: t.sc + a.sc * scale, wc: t.wc + a.wc * scale, n: t.n + a.n * scale, t: Math.max(t.t, a.t) };
    }
};

/**
 * Merge cells that became one region and split cells that became two, so the codebook of CELLS cells keeps its
 * resolution as the pool grows. Not on the lookup path: the host runs it after a number of ratings. A merged cell keeps
 * both cells' statistics; a split gives each child half of the parent's weight (its means stay, its confidence is
 * shared). → { merged, split }.
 */
export function maintain(pool) {
    let merged = 0, split = 0;
    const live = () => pool.cells.map((c, i) => [c, i]).filter(([c]) => c.centroid);
    for (const [a, i] of live()) {
        if (!a.centroid) continue;
        for (const [b, j] of live()) {
            if (j <= i || !b.centroid || dot(a.centroid, b.centroid) < MERGE_SIM) continue;
            const wa = a.n || 1, wb = b.n || 1;
            a.centroid = unit(a.centroid.map((x, k) => (x * wa + b.centroid[k] * wb) / (wa + wb)));
            a.n += b.n;
            a.prior ??= b.prior;
            addArms(a.arms, b.arms);
            a.sample = [...a.sample, ...b.sample].slice(-SAMPLE);
            pool.cells[j] = emptyCell();
            merged++;
        }
    }
    for (const [c, i] of live()) {
        const free = pool.cells.findIndex(x => !x.centroid);
        if (free < 0) break;
        if (c.n < SPLIT_MIN || c.sample.length < 4) continue;
        if (c.sample.reduce((s, v) => s + dot(c.centroid, v), 0) / c.sample.length >= SPLIT_SIM) continue;
        // 2-means on the sample, seeded by the pair farthest apart.
        let [p, q] = [0, 1], far = 2;
        for (let x = 0; x < c.sample.length; x++) for (let y = x + 1; y < c.sample.length; y++) { const s = dot(c.sample[x], c.sample[y]); if (s < far) { far = s; [p, q] = [x, y]; } }
        let ca = c.sample[p], cb = c.sample[q], A = [], B = [];
        for (let round = 0; round < 4; round++) {
            A = c.sample.filter(v => dot(v, ca) >= dot(v, cb));
            B = c.sample.filter(v => dot(v, ca) < dot(v, cb));
            if (!A.length || !B.length) break;
            ca = unit(A[0].map((_, k) => A.reduce((s, v) => s + v[k], 0)));
            cb = unit(B[0].map((_, k) => B.reduce((s, v) => s + v[k], 0)));
        }
        if (!A.length || !B.length) continue;
        const child = (centroid, sample) => ({ centroid, n: Math.ceil(c.n / 2), prior: c.prior, arms: {}, sample });
        const kid = child(cb, B);
        addArms(kid.arms, c.arms, 0.5);
        for (const k of Object.keys(c.arms)) for (const f of ['w', 'sq', 'sc', 'wc', 'n']) c.arms[k][f] *= 0.5;
        Object.assign(c, { centroid: ca, n: Math.ceil(c.n / 2), sample: A });
        pool.cells[free] = kid;
        split++;
    }
    return { merged, split };
}

/**
 * What the pool knows, for a person: the cells with their best configuration, the configurations over all cells, and the
 * vectorizer that made its centroids (`embedding`: its name and version, never the learned weights).
 */
export function describePool(pool, { now = Date.now() } = {}) {
    const cells = pool.cells.map((c, index) => ({ c, index })).filter(({ c }) => c.centroid).map(({ c, index }) => ({
        cell: index, region: c.prior?.name ?? null, tasks: c.n,
        configs: Object.keys(c.arms).map(config => ({ config, ...expectedQuality(pool, index, config, { now }), cost: expectedCost(pool, index, config, { now }) })).sort((a, b) => b.quality - a.quality),
    }));
    const configs = Object.keys(pool.global).map(config => { const g = decay(pool.global[config], now); return { config, weight: g.w, quality: g.w ? g.sq / g.w : null, cost: g.wc ? g.sc / g.wc : null, ratings: pool.global[config].n }; });
    const embedding = pool.embedding ? { name: pool.embedding.name, version: pool.embedding.version ?? 1 } : null;
    return { cells: pool.cells.length, used: cells.length, ratings: pool.seen, embedding, configs, regions: cells };
}

// ── factor-productivity economics ──

const posFinite = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Verified capability gain per total dollar (API spend + GPU-hour cost).
 * Returns a finite non-negative number (`0` when cost or gain is zero, missing, or non-finite),
 * never `NaN` or `Infinity`.
 */
export function capabilityPerDollar({ quality = 0, verifiedOutcomes = 1, spendUsd = 0, gpuHours = 0, gpuHourUsd = 0 } = {}) {
    const q = posFinite(quality);
    const outcomes = verifiedOutcomes === undefined ? 1 : posFinite(verifiedOutcomes);
    const totalCostUsd = posFinite(spendUsd) + posFinite(gpuHours) * posFinite(gpuHourUsd);
    const gain = q * outcomes;
    if (!(totalCostUsd > 0) || !Number.isFinite(totalCostUsd) || !(gain > 0) || !Number.isFinite(gain))
        return 0;
    const ratio = gain / totalCostUsd;
    return Number.isFinite(ratio) ? ratio : 0;
}

/**
 * Rank entries by verified capability gain per total dollar (API spend + GPU-hour cost), descending.
 * Attaches `capabilityGain`, `totalCostUsd`, and `capabilityPerDollar` to shallow copies without
 * mutating inputs. Ties break by higher `capabilityGain`, lower `totalCostUsd`, then input order.
 */
export function rankByFactorEconomics(entries = []) {
    if (!Array.isArray(entries) || !entries.length)
        return [];
    return entries
        .map((entry, index) => {
            const src = entry && typeof entry === 'object' ? entry : {};
            const q = posFinite(src.quality);
            const outcomes = src.verifiedOutcomes === undefined ? 1 : posFinite(src.verifiedOutcomes);
            const totalCostUsd = posFinite(src.spendUsd) + posFinite(src.gpuHours) * posFinite(src.gpuHourUsd);
            const capabilityGain = q * outcomes;
            const score = capabilityPerDollar(src);
            return {
                index,
                row: {
                    ...src,
                    totalCostUsd: Number.isFinite(totalCostUsd) ? totalCostUsd : 0,
                    capabilityGain: Number.isFinite(capabilityGain) ? capabilityGain : 0,
                    capabilityPerDollar: score,
                },
            };
        })
        .sort((a, b) =>
            b.row.capabilityPerDollar - a.row.capabilityPerDollar
            || b.row.capabilityGain - a.row.capabilityGain
            || a.row.totalCostUsd - b.row.totalCostUsd
            || a.index - b.index
        )
        .map(x => x.row);
}

// ── perishable continuous capacity vs. marginal cash spend ──

/** Capacity pool classes: fixed-cost decaying windows/hardware vs. metered marginal cash. */
export const CAPACITY_CLASSES = Object.freeze({ PERISHABLE: 'perishable', MARGINAL: 'marginal' });

const PERISHABLE_MARKERS = new Set(['perishable', 'subscription', 'owned', 'reserved', 'fixed', 'fixed-capacity', 'local', 'lab-gpu', 'cli']);
const MARGINAL_MARKERS = new Set(['marginal', 'pay-per-token', 'on-demand', 'api', 'cloud-api', 'usage', 'metered', 'payg', 'spot']);
const BACKGROUND_WORKLOAD_KINDS = new Set(['eval', 'audit', 'fanout', 'indexing']);
const PERISHABLE_HALF_DECAY_MS = 6 * 3600_000;
const CONTINUOUS_PERISHABLE_TIME_FACTOR = 0.5;

const clamp01 = (v, fallback = 0) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    if (v <= 0) return 0;
    if (v >= 1) return 1;
    return v;
};

const normalizeTags = raw => {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    for (const item of raw) {
        const tag = String(item ?? '').trim().toLowerCase();
        if (tag) seen.add(tag);
    }
    return [...seen];
};

const hasMarker = (values, set) => values.some(v => v && set.has(v));

/**
 * Classify and normalize a provider/account/device capacity pool as `'perishable'`
 * (subscription window, owned GPU, reserved host) or `'marginal'` (pay-per-token API,
 * on-demand cloud). Pure and non-mutating.
 */
export function classifyCapacityPool(pool) {
    const src = pool && typeof pool === 'object' ? pool : {};
    const id = String(src.id ?? src.name ?? src.config ?? 'unknown');
    const tags = normalizeTags(src.tags);
    const explicitClass = typeof src.capacityClass === 'string' ? src.capacityClass.trim().toLowerCase() : '';

    const rawCost = typeof src.marginalUsdPerUnit === 'number' && Number.isFinite(src.marginalUsdPerUnit) && src.marginalUsdPerUnit >= 0
        ? src.marginalUsdPerUnit
        : (typeof src.costPerUnit === 'number' && Number.isFinite(src.costPerUnit) && src.costPerUnit >= 0
            ? src.costPerUnit
            : (typeof src.usdPerUnit === 'number' && Number.isFinite(src.usdPerUnit) && src.usdPerUnit >= 0 ? src.usdPerUnit : null));

    const resetsAtMs = typeof src.resetsAtMs === 'number' && Number.isFinite(src.resetsAtMs) && src.resetsAtMs >= 0
        ? src.resetsAtMs
        : null;

    const descriptors = [src.billing, src.kind, src.type, src.channel]
        .filter(v => typeof v === 'string')
        .map(v => v.trim().toLowerCase())
        .concat(tags);

    let capacityClass;
    if (explicitClass === CAPACITY_CLASSES.PERISHABLE || explicitClass === CAPACITY_CLASSES.MARGINAL) {
        capacityClass = explicitClass;
    } else if (src.subscription === true || src.owned === true || src.reserved === true || hasMarker(descriptors, PERISHABLE_MARKERS)) {
        capacityClass = CAPACITY_CLASSES.PERISHABLE;
    } else if (hasMarker(descriptors, MARGINAL_MARKERS)) {
        capacityClass = CAPACITY_CLASSES.MARGINAL;
    } else if (resetsAtMs !== null && !(rawCost > 0)) {
        capacityClass = CAPACITY_CLASSES.PERISHABLE;
    } else {
        capacityClass = CAPACITY_CLASSES.MARGINAL;
    }

    const hasRemaining = typeof src.remainingRatio === 'number' && Number.isFinite(src.remainingRatio);
    const hasUtilization = typeof src.utilizationRatio === 'number' && Number.isFinite(src.utilizationRatio);
    const remainingRatio = hasRemaining
        ? clamp01(src.remainingRatio, 1)
        : (hasUtilization ? clamp01(1 - clamp01(src.utilizationRatio, 0), 1) : 1);
    const utilizationRatio = hasUtilization
        ? clamp01(src.utilizationRatio, 0)
        : clamp01(1 - remainingRatio, 0);

    const marginalUsdPerUnit = rawCost !== null ? rawCost : 0;
    const capabilityScore = typeof src.capabilityScore === 'number' && Number.isFinite(src.capabilityScore)
        ? clamp01(src.capabilityScore, 0.5)
        : (typeof src.quality === 'number' && Number.isFinite(src.quality) ? clamp01(src.quality, 0.5) : 0.5);
    const healthy = src.healthy === undefined ? true : Boolean(src.healthy);

    return {
        id,
        capacityClass,
        remainingRatio,
        resetsAtMs,
        utilizationRatio,
        marginalUsdPerUnit,
        capabilityScore,
        healthy,
        tags,
    };
}

/**
 * Bounded urgency score in `[0, 1]` for utilizing a perishable capacity pool before it decays.
 * High remaining capacity combined with a near-term reset produces high urgency; owned/reserved
 * pools with no reset timestamp receive a steady mid-range time factor scaled by idle capacity.
 * Returns `0` for marginal, unhealthy, exhausted, or already-expired pools.
 */
export function scorePerishableUrgency(pool, nowMs = Date.now()) {
    const norm = classifyCapacityPool(pool);
    if (norm.capacityClass !== CAPACITY_CLASSES.PERISHABLE) return 0;
    if (!norm.healthy || !(norm.remainingRatio > 0)) return 0;

    let timeFactor;
    if (norm.resetsAtMs === null) {
        timeFactor = CONTINUOUS_PERISHABLE_TIME_FACTOR;
    } else {
        const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
        const remainingMs = norm.resetsAtMs - now;
        if (!(remainingMs > 0)) return 0;
        timeFactor = 1 / (1 + remainingMs / PERISHABLE_HALF_DECAY_MS);
    }

    return clamp01(norm.remainingRatio * timeFactor, 0);
}

/**
 * Select the best capacity pool for a workload, balancing decaying perishable capacity against
 * metered marginal cash spend gated by `opts.remainingGrantUsd`.
 *
 * - Background/elastic workloads (`eval`, `audit`, `fanout`, `indexing`) strongly prefer healthy
 *   perishable pools with remaining capacity (ordered by urgency + capability), falling back to
 *   marginal pools ranked by `capabilityPerDollar` only when perishable pools are unavailable and
 *   spend stays within `remainingGrantUsd`.
 * - Interactive workloads balance capability and perishable availability, using perishable pools
 *   when `capabilityScore >= task.minCapability` and falling back to marginal pools within grant.
 *
 * Never throws on empty pools; returns `{ selected: null, reason: 'no_eligible_pool', capacityClass: null, candidates: [] }`.
 */
export function selectCapacityPool(pools, task = {}, opts = {}) {
    if (!Array.isArray(pools) || !pools.length) {
        return { selected: null, reason: 'no_eligible_pool', capacityClass: null, candidates: [] };
    }

    const t = task && typeof task === 'object' ? task : {};
    const o = opts && typeof opts === 'object' ? opts : {};
    const kind = typeof t.kind === 'string' && t.kind.trim() ? t.kind.trim().toLowerCase() : 'general';
    const requiredTags = normalizeTags(t.requiredTags);
    const minCapability = typeof t.minCapability === 'number' && Number.isFinite(t.minCapability) && t.minCapability >= 0
        ? t.minCapability
        : 0;
    const estimatedUnits = posFinite(t.estimatedUnits) || 1;
    const verifiedOutcomes = posFinite(t.verifiedOutcomes) || 1;
    const nowMs = typeof o.nowMs === 'number' && Number.isFinite(o.nowMs) ? o.nowMs : Date.now();
    const hasGrantCap = typeof o.remainingGrantUsd === 'number' && Number.isFinite(o.remainingGrantUsd);
    const remainingGrantUsd = hasGrantCap ? o.remainingGrantUsd : Infinity;
    const isBackground = BACKGROUND_WORKLOAD_KINDS.has(kind);
    const isInteractive = kind === 'interactive';

    const evaluated = pools.map((raw, index) => {
        const pool = classifyCapacityPool(raw);
        const urgency = scorePerishableUrgency(pool, nowMs);
        const isMarginal = pool.capacityClass === CAPACITY_CLASSES.MARGINAL;
        const estimatedCostUsd = isMarginal ? pool.marginalUsdPerUnit * estimatedUnits : 0;
        const capPerDollar = isMarginal
            ? capabilityPerDollar({
                quality: pool.capabilityScore,
                verifiedOutcomes,
                spendUsd: pool.marginalUsdPerUnit,
            })
            : 0;
        const meetsMinCapability = pool.capabilityScore >= minCapability;

        let ineligibleReason = null;
        if (!pool.healthy) {
            ineligibleReason = 'unhealthy';
        } else if (!(pool.remainingRatio > 0)) {
            ineligibleReason = 'exhausted';
        } else if (requiredTags.length && !requiredTags.every(tag => pool.tags.includes(tag))) {
            ineligibleReason = 'missing_required_tags';
        } else if (isMarginal && hasGrantCap && (!(remainingGrantUsd > 0) || estimatedCostUsd > remainingGrantUsd)) {
            ineligibleReason = 'grant_exhausted';
        }

        const eligible = ineligibleReason === null;
        let score = 0;
        if (eligible) {
            if (!isMarginal) {
                if (isBackground) score = 0.7 * urgency + 0.3 * pool.capabilityScore;
                else if (isInteractive) score = 0.7 * pool.capabilityScore + 0.3 * urgency;
                else score = 0.5 * urgency + 0.5 * pool.capabilityScore;
            } else {
                score = capPerDollar;
            }
        }

        return {
            index,
            pool,
            eligible,
            ineligibleReason,
            urgency,
            capPerDollar,
            estimatedCostUsd,
            meetsMinCapability,
            score,
        };
    });

    const sortPerishable = (a, b) =>
        b.score - a.score
        || (isInteractive
            ? b.pool.capabilityScore - a.pool.capabilityScore || b.urgency - a.urgency
            : b.urgency - a.urgency || b.pool.capabilityScore - a.pool.capabilityScore)
        || b.pool.remainingRatio - a.pool.remainingRatio
        || a.index - b.index;

    const sortMarginal = (a, b) =>
        (isInteractive && minCapability > 0
            ? b.pool.capabilityScore - a.pool.capabilityScore || b.capPerDollar - a.capPerDollar
            : b.capPerDollar - a.capPerDollar || b.pool.capabilityScore - a.pool.capabilityScore)
        || a.pool.marginalUsdPerUnit - b.pool.marginalUsdPerUnit
        || a.index - b.index;

    const eligiblePerishable = evaluated.filter(e => e.eligible && e.pool.capacityClass === CAPACITY_CLASSES.PERISHABLE);
    const eligibleMarginal = evaluated.filter(e => e.eligible && e.pool.capacityClass === CAPACITY_CLASSES.MARGINAL);
    const capPerishable = eligiblePerishable.filter(e => e.meetsMinCapability).sort(sortPerishable);
    const capMarginal = eligibleMarginal.filter(e => e.meetsMinCapability).sort(sortMarginal);
    const grantBlocked = evaluated.some(e => e.ineligibleReason === 'grant_exhausted' && e.meetsMinCapability);

    let chosen = null;
    let reason = 'no_eligible_pool';

    if (isBackground) {
        if (capPerishable.length) {
            chosen = capPerishable[0];
            reason = 'perishable_urgency';
        } else if (capMarginal.length) {
            chosen = capMarginal[0];
            reason = 'marginal_fallback_perishable_exhausted';
        } else if (grantBlocked) {
            reason = 'grant_exhausted';
        } else if (minCapability > 0 && (eligiblePerishable.length || eligibleMarginal.length)) {
            reason = 'below_min_capability';
        }
    } else if (isInteractive) {
        if (capPerishable.length) {
            chosen = capPerishable[0];
            reason = 'perishable_meets_capability';
        } else if (capMarginal.length) {
            chosen = capMarginal[0];
            reason = eligiblePerishable.length > 0 ? 'marginal_for_capability_threshold' : 'marginal_interactive';
        } else if (grantBlocked) {
            reason = 'grant_exhausted';
        } else if (minCapability > 0 && (eligiblePerishable.length || eligibleMarginal.length)) {
            reason = 'below_min_capability';
        }
    } else {
        if (capPerishable.length) {
            chosen = capPerishable[0];
            reason = 'perishable_preferred';
        } else if (capMarginal.length) {
            chosen = capMarginal[0];
            reason = 'marginal_fallback';
        } else if (grantBlocked) {
            reason = 'grant_exhausted';
        } else if (minCapability > 0 && (eligiblePerishable.length || eligibleMarginal.length)) {
            reason = 'below_min_capability';
        }
    }

    const orderedCandidates = [
        ...capPerishable,
        ...capMarginal,
        ...evaluated.filter(e => e.eligible && !e.meetsMinCapability).sort((a, b) => b.pool.capabilityScore - a.pool.capabilityScore || a.index - b.index),
        ...evaluated.filter(e => !e.eligible).sort((a, b) => a.index - b.index),
    ].map(e => ({
        id: e.pool.id,
        capacityClass: e.pool.capacityClass,
        eligible: e.eligible,
        ineligibleReason: e.ineligibleReason,
        urgency: e.urgency,
        capabilityScore: e.pool.capabilityScore,
        capabilityPerDollar: e.capPerDollar,
        remainingRatio: e.pool.remainingRatio,
        marginalUsdPerUnit: e.pool.marginalUsdPerUnit,
        estimatedCostUsd: e.estimatedCostUsd,
        meetsMinCapability: e.meetsMinCapability,
        score: e.score,
    }));

    return {
        selected: chosen ? chosen.pool : null,
        reason,
        capacityClass: chosen ? chosen.pool.capacityClass : null,
        candidates: orderedCandidates,
    };
}
