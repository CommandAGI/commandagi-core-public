/**
 * The arithmetic of a record's quality (docs/records.md § 3), pure. An uncertainty is one standard uncertainty (1σ) in
 * its field's unit, or says how to get one: `{ sd }`, `{ half }` (uniform half-width), `{ lo, hi }` (hard bounds),
 * `{ rel }`, `"exact"`, `"unknown"`. An unknown uncertainty is never read as zero: it makes every result it enters
 * unknown, and the functions here answer `null` for it.
 *
 * An operator declares one of three rules and uses the matching function: `combine` (first order, from the partial
 * derivatives it gives), `sample` (deterministic Monte Carlo, seeded from its inputs' keys, so a replay gives the same
 * result) or the interval functions (`toBounds`, `ival`). The rules every operator keeps (correlation, time, coverage,
 * status, assertion, clock) are the functions after them.
 */

const SQRT3 = Math.sqrt(3);
const SQRT12 = Math.sqrt(12);

/** The standard uncertainty of `u` for `value`, or null when it is unknown (or not an uncertainty). */
export function toSd(u, value) {
    if (u === 'exact') return 0;
    if (u === 'unknown' || u === undefined || u === null) return null;
    if (typeof u === 'number') return Number.isFinite(u) && u >= 0 ? u : null;
    if (typeof u !== 'object') return null;
    // A form that keeps bounds beside its sd (a midpoint's `{ sd, lo, hi }`): the sd is its standard uncertainty.
    if (Number.isFinite(u.sd)) return Math.abs(u.sd);
    if (Number.isFinite(u.half)) return Math.abs(u.half) / SQRT3;
    if (Number.isFinite(u.lo) && Number.isFinite(u.hi)) return Math.abs(u.hi - u.lo) / SQRT12;
    if (Number.isFinite(u.rel) && Number.isFinite(value)) return Math.abs(u.rel * value);
    return null;
}

/** An sd as an uncertainty: `"exact"` for 0, `"unknown"` for null, else `{ sd }`. */
export const fromSd = sd => (sd === null || sd === undefined || !Number.isFinite(sd) ? 'unknown' : sd === 0 ? 'exact' : { sd });

/** Half the last digit a figure was printed with: 4.12 → 0.005, 322 → 0.5. A number keeps its shortest decimal form. */
export function halfLastDigit(value) {
    if (!Number.isFinite(value)) return null;
    const text = String(Math.abs(value));
    if (/e/i.test(text)) {
        const [mant, exp] = text.toLowerCase().split('e');
        const decimals = (mant.split('.')[1] ?? '').length;
        return 0.5 * 10 ** (Number(exp) - decimals);
    }
    const decimals = (text.split('.')[1] ?? '').length;
    return 0.5 * 10 ** -decimals;
}

/**
 * A schema field's default uncertainty (`docs/records.md` § 2.1) for `value`: `exact`, `tick` (half the instrument's
 * tick, uniform; `tick` defaults to a cent), `published` (half the last printed digit, uniform), `none-given` (unknown).
 */
export function defaultU(kind, value, { tick = 0.01 } = {}) {
    if (kind === 'exact') return 'exact';
    if (kind === 'tick') return { half: tick / 2 };
    if (kind === 'published') {
        const half = halfLastDigit(value);
        return half === null ? 'unknown' : { half };
    }
    return 'unknown';
}

/**
 * First-order propagation (GUM): `u(y)² = Σ (∂f/∂xᵢ)² u(xᵢ)²` for independent inputs; `u(y) = Σ |∂f/∂xᵢ| u(xᵢ)` when they
 * are correlated (the conservative bound for full correlation). `sds` are the inputs' standard uncertainties (null:
 * unknown). Answers the output's sd, or null when any input that enters (a partial that is not 0) is unknown.
 */
export function combine(partials, sds, { correlated = false } = {}) {
    let sum = 0;
    for (let i = 0; i < partials.length; i++) {
        const d = partials[i];
        if (d === 0) continue;
        const u = sds[i];
        if (u === null || u === undefined || !Number.isFinite(u) || !Number.isFinite(d)) return null;
        sum += correlated ? Math.abs(d) * u : (d * u) ** 2;
    }
    return correlated ? sum : Math.sqrt(sum);
}

/** FNV-1a over the input keys: the seed of a Monte Carlo run, so a replay of the same inputs draws the same samples. */
export function seedOf(keys) {
    let h = 0x811c9dc5;
    for (const k of keys) {
        const text = `${k}\u0000`;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
    }
    return h >>> 0;
}

/** A small seeded PRNG (mulberry32): uniform in [0, 1). */
export function prng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One draw of an input around `value` from its uncertainty's distribution (normal for an sd, uniform for a width). */
function draw(rand, value, u) {
    if (u === 'exact' || u === 0) return value;
    if (u && typeof u === 'object' && !Number.isFinite(u.sd)) {
        if (Number.isFinite(u.half)) return value + (2 * rand() - 1) * u.half;
        if (Number.isFinite(u.lo) && Number.isFinite(u.hi)) return u.lo + rand() * (u.hi - u.lo);
    }
    const sd = toSd(u, value);
    // Box–Muller: two uniforms make one standard normal.
    const r1 = Math.max(rand(), 1e-300), r2 = rand();
    return value + sd * Math.sqrt(-2 * Math.log(r1)) * Math.cos(2 * Math.PI * r2);
}

/** The minimum number of Monte Carlo samples (docs/records.md § 3.3). */
export const MIN_SAMPLES = 200;

/**
 * Deterministic Monte Carlo. `inputs` is `[{ value, u }]` (a value may be a number or a list of numbers, each with its
 * own `u` or one `u` for all); `f` takes the drawn values in the same shape and gives a number or a list of numbers.
 * The seed comes from `keys`. Answers `{ mean, sd }` (lists for a list output), or null when an input is unknown.
 */
export function sample(f, inputs, { n = MIN_SAMPLES, keys = [] } = {}) {
    if (!Number.isSafeInteger(n) || n < MIN_SAMPLES) throw new Error(`a Monte Carlo run takes at least ${MIN_SAMPLES} samples`);
    const uOf = (inp, i) => (Array.isArray(inp.u) ? inp.u[i] : inp.u);
    for (const inp of inputs) {
        const values = Array.isArray(inp.value) ? inp.value : [inp.value];
        if (values.some((v, i) => toSd(uOf(inp, i), v) === null)) return null;
    }
    const rand = prng(seedOf(keys));
    const first = f(inputs.map(inp => inp.value));
    const list = Array.isArray(first);
    const width = list ? first.length : 1;
    // Welford's running mean and variance, per output.
    const mean = new Array(width).fill(0), m2 = new Array(width).fill(0);
    for (let s = 1; s <= n; s++) {
        const drawn = inputs.map(inp => (Array.isArray(inp.value) ? inp.value.map((v, i) => draw(rand, v, uOf(inp, i))) : draw(rand, inp.value, inp.u)));
        const y = f(drawn);
        const ys = list ? y : [y];
        for (let j = 0; j < width; j++) {
            const delta = ys[j] - mean[j];
            mean[j] += delta / s;
            m2[j] += delta * (ys[j] - mean[j]);
        }
    }
    const sd = m2.map(v => Math.sqrt(v / (n - 1)));
    return list ? { mean, sd } : { mean: mean[0], sd: sd[0] };
}

// ── bounds ────────────────────────────────────────────────────────────────────────────────────────

/** The hard bounds an uncertainty keeps, `[lo, hi]`, or null when it keeps none (`"exact"` keeps `[value, value]`). */
export function toBounds(u, value) {
    if (u === 'exact') return [value, value];
    if (u && typeof u === 'object' && Number.isFinite(u.lo) && Number.isFinite(u.hi)) return [u.lo, u.hi];
    if (u && typeof u === 'object' && Number.isFinite(u.half) && Number.isFinite(value)) return [value - u.half, value + u.half];
    return null;
}

/** Interval arithmetic on `[lo, hi]` pairs. */
export const ival = Object.freeze({
    add: (a, b) => [a[0] + b[0], a[1] + b[1]],
    sub: (a, b) => [a[0] - b[1], a[1] - b[0]],
    scale: (a, k) => (k >= 0 ? [a[0] * k, a[1] * k] : [a[1] * k, a[0] * k]),
    mul: (a, b) => {
        const p = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
        return [Math.min(...p), Math.max(...p)];
    },
    div: (a, b) => {
        if (b[0] <= 0 && b[1] >= 0) return [-Infinity, Infinity];
        return ival.mul(a, [1 / b[1], 1 / b[0]]);
    },
    mid: (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
});

// ── the rules every operator keeps ────────────────────────────────────────────────────────────────

/** A record's identity in lineage: `<thread>:<key>` (a record without a thread: its key). */
export const recordId = (thread, key) => (thread ? `${thread}:${key}` : key);

/**
 * The ancestors an input shows: itself and the direct inputs its provenance names (`provenance.inputs`). The check
 * sees what the records carry, and the full walk is through the logs (docs/next.md § records).
 */
export function ancestorsOf({ thread, record }) {
    const out = new Set([recordId(thread, record?.key)]);
    for (const i of record?.provenance?.inputs ?? []) out.add(recordId(i.thread, i.key));
    return out;
}

/** Do two or more of these inputs (`[{ thread, record }]`) share an ancestor? Then they are correlated. */
export function sharesAncestor(inputs) {
    const seen = new Set();
    for (const inp of inputs) {
        const mine = ancestorsOf(inp);
        for (const a of mine) if (seen.has(a)) return true;
        for (const a of mine) seen.add(a);
    }
    return false;
}

/**
 * The drift of a value used `dtSeconds` after its `at` (an as-of join): `d · √Δt` for a random walk (`d` per √s), or
 * `v · Δt` for a known rate (`v` per s), added in quadrature to `sd`. Null stays null. A drift of nothing declared is
 * unknown unless the gap is 0.
 */
export function drift(sd, { dtSeconds, d, v }) {
    if (sd === null || sd === undefined) return null;
    if (!(dtSeconds > 0)) return sd;
    const step = Number.isFinite(v) ? Math.abs(v) * dtSeconds : Number.isFinite(d) ? Math.abs(d) * Math.sqrt(dtSeconds) : null;
    return step === null ? null : Math.sqrt(sd ** 2 + step ** 2);
}

/**
 * The output's coverage: the smallest of its inputs' (`how: "min"`), or their product when the parts are independent
 * samples of one population (`how: "product"`). Absent on every input: complete (null).
 */
export function coverageOf(coverages, { how = 'min' } = {}) {
    const given = coverages.filter(c => c && Number.isFinite(c.share));
    if (!given.length) return null;
    if (how === 'product') return { share: given.reduce((p, c) => p * c.share, 1), of: given.map(c => c.of).filter((x, i, a) => a.indexOf(x) === i).join(' × ') };
    return given.reduce((m, c) => (c.share < m.share ? c : m));
}

/** Statuses from strongest to weakest. */
const STANDING = ['final', 'revised', 'estimate', 'preliminary', 'forecast'];

/** The output's status: `preliminary` when any input is, `forecast` when any input is, else the weakest of them. */
export function statusOf(statuses) {
    const given = statuses.filter(Boolean);
    if (!given.length) return null;
    if (given.includes('forecast')) return 'forecast';
    if (given.includes('preliminary')) return 'preliminary';
    return given.reduce((w, s) => (STANDING.indexOf(s) > STANDING.indexOf(w) ? s : w));
}

/**
 * The output's assertion. A derived statement is `verified` only when two or more independent sources agree:
 * `sources` are `[{ holder, assertion }]`, and two sources of one holder (two adapters that read the same publisher)
 * count once. `agree` says the values agree. `retracted` anywhere wins; else `alleged` when any input is.
 */
export function assertionOf(sources, { agree = false } = {}) {
    const said = sources.map(s => s.assertion).filter(Boolean);
    if (said.includes('retracted')) return 'retracted';
    const holders = new Set(sources.map(s => s.holder).filter(Boolean));
    if (agree && holders.size >= 2) return 'verified';
    if (said.includes('alleged')) return 'alleged';
    return said.length ? 'reported' : null;
}

/** The output's clock uncertainty: the largest of its inputs' (`{ sd }` in ms), or null when none says. */
export function clockOf(clocks) {
    const given = clocks.filter(c => c && Number.isFinite(c.sd));
    return given.length ? { sd: Math.max(...given.map(c => c.sd)) } : null;
}

/** The output's latency in ms: measured from its `at` to when it was computed, never inherited. */
export const latencyOf = (at, computedAt) => {
    const ms = Date.parse(computedAt) - Date.parse(at);
    return Number.isFinite(ms) ? Math.max(0, ms) : null;
};

/** The standard normal CDF (Abramowitz–Stegun 7.1.26 through erf), for "the probability of being on the far side". */
export function normalCdf(z) {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}
