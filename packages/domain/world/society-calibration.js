/**
 * The society's calibration to national accounts (docs/research/social-sim-surrogate.md § calibrated to national
 * accounts). Pure: it reads value rows of the statistics shape (docs/statistics.md § the values file) and steps the
 * society kernel (sim-society.js); the caller reads the rows from the Drive.
 *
 *   annualAccounts   the newest value of each period of each series → a calendar year's mean (complete years only)
 *   yearlyMeans      the same for one series (an input of a path: a rate, the unemployment rate)
 *   accountTargets   a year's ratios to GDP (consumption, investment, government purchases, tax, exports, imports) and
 *                    its CPI inflation
 *   modelMoments     the same seven numbers from a run of the society, `stepsPerYear` steps a year after `burn`
 *   calibrate        Nelder-Mead on the training years' means, then the held-out years against two naive baselines:
 *                    persistence (the last training year) and trend (a least-squares line over the training years)
 *   pathMoments      the seven numbers a year from one run whose parameters follow a path (the society's `schedule`)
 *   fitPath          parameters that move: a latent path inferred year by year on the training years, and a rule that
 *                    forecasts it from the year before's observations; scored on the held-out years
 *
 * The held-out years are read only to score, and, by the rule of a path, as the year before's observations of the
 * year it forecasts (one year ahead): no fit, bound or choice reads them. Every simulation here is `reality: simulation`
 * (a model of the accounts), never an observation of them.
 */
import { createSociety } from './sim-society.js';

/** The national-account quantities a calibration reads, and the five targets it fits. */
export const ACCOUNT_ROLES = Object.freeze(['gdp', 'consumption', 'investment', 'government', 'tax', 'exports', 'imports', 'cpi']);
export const TARGETS = Object.freeze(['consumption', 'investment', 'government', 'tax', 'exports', 'imports', 'inflation']);

const PERIODS = { Q: 4, M: 12, A: 1 };
/** How many periods a year a series has, from its rows' valid_from (a month, a quarter or a year apart). */
function periodsAYear(rows) {
    const days = rows.slice(0, 2).map(r => Date.parse(r.valid_from));
    const gap = days.length === 2 ? (days[1] - days[0]) / 86400000 : 365;
    return gap < 40 ? PERIODS.M : gap < 120 ? PERIODS.Q : PERIODS.A;
}

/**
 * One series' calendar-year means, from value rows (`series`, `valid_from`, `value`, `observed_at`; any order). A
 * period read twice (a revision, a second read) keeps its newest row (the latest `observed_at`, then the later row).
 * A year is kept only with every period of it. → Map(year → mean).
 */
export function yearlyMeans(rows, id) {
    const newest = new Map();
    for (const r of rows) {
        if (r.series !== id || r.value === '' || r.value === null || r.value === undefined)
            continue;
        const v = Number(r.value);
        if (!Number.isFinite(v))
            continue;
        const had = newest.get(r.valid_from);
        if (!had || String(r.observed_at ?? '') >= had.observed)
            newest.set(r.valid_from, { v, observed: String(r.observed_at ?? '') });
    }
    const periods = [...newest.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([valid_from, x]) => ({ valid_from, value: x.v }));
    if (!periods.length)
        throw Error(`yearlyMeans: no values of ${id}`);
    const per = periodsAYear(periods), years = new Map();
    for (const p of periods) {
        const y = Number(p.valid_from.slice(0, 4));
        years.set(y, [...(years.get(y) ?? []), p.value]);
    }
    return new Map([...years].filter(([, v]) => v.length === per).map(([y, v]) => [y, v.reduce((a, b) => a + b, 0) / per]));
}

/**
 * Each role's calendar-year mean (`yearlyMeans`), for the years every series has whole.
 * → [{ year, gdp, consumption, investment, government, tax, exports, imports, cpi }].
 */
export function annualAccounts(rows, series) {
    for (const role of ACCOUNT_ROLES)
        if (!series[role])
            throw Error(`annualAccounts: series.${role} names the series of ${role}`);
    const byRole = Object.fromEntries(ACCOUNT_ROLES.map(role => [role, yearlyMeans(rows, series[role])]));
    const years = [...byRole.gdp.keys()].filter(y => ACCOUNT_ROLES.every(r => byRole[r].has(y))).sort((a, b) => a - b);
    return years.map(year => Object.fromEntries([['year', year], ...ACCOUNT_ROLES.map(r => [r, byRole[r].get(year)])]));
}

/**
 * A household layer's regions from value rows of households a subdivision (`iso3166-2:<country>-<code>`, the census'
 * households a state): the newest row of each in `year`, in the order of their codes, `leave` left out.
 */
export function householdRegions(rows, year, { country, leave = [] }) {
    const newest = new Map(), prefix = `iso3166-2:${country}-`;
    for (const r of rows)
        if (r.period === String(year) && r.subject.startsWith(prefix) && !leave.includes(r.subject.slice('iso3166-2:'.length)) && Number(r.value) > 0)
            newest.set(r.subject, r);
    return [...newest.values()].sort((a, b) => a.subject.localeCompare(b.subject)).map(r => {
        const code = r.subject.slice('iso3166-2:'.length);
        return { id: code.toLowerCase().replace(/[^a-z0-9]+/g, '_'), label: code, households: Number(r.value) };
    });
}

/** A year's targets: consumption, investment, government purchases, tax, exports and imports as shares of GDP, and CPI inflation on the year before. */
export function accountTargets(annual) {
    const out = [];
    for (let i = 1; i < annual.length; i++) {
        const a = annual[i], b = annual[i - 1];
        if (a.year !== b.year + 1)
            continue;
        out.push({ year: a.year, consumption: a.consumption / a.gdp, investment: a.investment / a.gdp, government: a.government / a.gdp, tax: a.tax / a.gdp, exports: a.exports / a.gdp, imports: a.imports / a.gdp, inflation: a.cpi / b.cpi - 1 });
    }
    return out;
}

const FLOWS = ['gdp', 'consumption', 'investment', 'government', 'tax', 'exports', 'imports'];
/** A kernel measured a year at a time: each year's shares (its flows' sums over GDP's) and its inflation (the price index at its end over the year before's). */
function yearly(k, stepsPerYear) {
    const at = Object.fromEntries(k.names.map((n, i) => [n, i]));
    const vars = new Float64Array(k.names.length), slots = k.names.map((_, i) => i);
    const read = () => { k.write(vars, slots); return vars; };
    let lastPrice = read()[at.price_index];
    return {
        start() { lastPrice = read()[at.price_index]; },
        year() {
            const sum = Object.fromEntries(FLOWS.map(n => [n, 0]));
            for (let s = 0; s < stepsPerYear; s++) {
                k.step();
                const v = read();
                for (const n of FLOWS)
                    sum[n] += v[at[n]];
            }
            const price = read()[at.price_index], gdp = sum.gdp || NaN;
            const m = { ...Object.fromEntries(FLOWS.slice(1).map(n => [n, sum[n] / gdp])), inflation: lastPrice > 0 ? price / lastPrice - 1 : NaN };
            lastPrice = price;
            return m;
        },
        get lastPrice() { return lastPrice; },
        set lastPrice(v) { lastPrice = v; }
    };
}
function measure(k, { stepsPerYear, burn, years }) {
    for (let s = 0; s < burn; s++)
        k.step();
    const y = yearly(k, stepsPerYear);
    return Array.from({ length: years }, () => y.year());
}

/**
 * The seven targets from a run of the society `spec` (resolved: numbers, not "$name") with `params` over its own: a
 * year is `stepsPerYear` steps, the first `burn` steps are left out, then `years` years are measured.
 */
export function modelMoments(spec, params, { stepsPerYear = 4, burn = 120, years = 15 } = {}) {
    const out = measure(createSociety({ ...spec, params: { ...(spec.params ?? {}), ...params } }), { stepsPerYear, burn, years });
    return { years: out, mean: meanOf(out) };
}

/** The schedule of a path ([{ year, params }], consecutive years): each year's parameters from its first step, after `burn` steps at the spec's own. */
export const pathSchedule = (path, { stepsPerYear = 4, burn = 120 } = {}) => path.map((p, i) => ({ step: burn + i * stepsPerYear, params: p.params, label: String(p.year) }));

/**
 * The seven targets a year from one run whose parameters follow `path` (the society's `schedule`, `pathSchedule`):
 * `burn` steps at the spec's parameters, then a year of each entry. → [{ year, ...targets }].
 */
export function pathMoments(spec, path, { stepsPerYear = 4, burn = 120 } = {}) {
    const out = measure(createSociety({ ...spec, schedule: pathSchedule(path, { stepsPerYear, burn }) }), { stepsPerYear, burn, years: path.length });
    return out.map((m, i) => ({ year: path[i].year, ...m }));
}

/**
 * A path stepped a year at a time, as `pathMoments` steps it: `attempt(params)` is the next year's targets with
 * `params` (the run goes back after), `commit(params)` steps that year and stays.
 */
function pathRunner(spec, { stepsPerYear, burn }) {
    const k = createSociety(spec);
    for (let s = 0; s < burn; s++)
        k.step();
    const y = yearly(k, stepsPerYear);
    return {
        attempt(params) {
            const saved = k.snapshot(), price = y.lastPrice;
            k.set(params);
            const m = y.year();
            k.restore(saved);
            y.lastPrice = price;
            return m;
        },
        commit(params) { k.set(params); return y.year(); }
    };
}

const meanOf = list => Object.fromEntries(TARGETS.map(t => [t, list.reduce((s, x) => s + x[t], 0) / list.length]));
const sdOf = (list, t) => { const m = list.reduce((s, x) => s + x[t], 0) / list.length; return Math.sqrt(list.reduce((s, x) => s + (x[t] - m) ** 2, 0) / Math.max(1, list.length - 1)); };

/** Nelder-Mead (the standard coefficients 1, 2, ½, ½) from `x0` with first steps `scale`; minimises `f`. */
export function nelderMead(f, x0, { scale, maxEvals = 200, tol = 1e-6 } = {}) {
    const n = x0.length;
    let evals = 0;
    const F = x => { evals++; return f(x); };
    let simplex = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + (scale?.[i] ?? 0.1) : v)))].map(x => ({ x, y: F(x) }));
    const add = (a, b, k) => a.map((v, i) => v + k * (b[i] - v));
    while (evals < maxEvals) {
        simplex.sort((a, b) => a.y - b.y);
        const best = simplex[0], worst = simplex[n], second = simplex[n - 1];
        if (Math.abs(worst.y - best.y) <= tol * (Math.abs(best.y) + tol))
            break;
        const centroid = simplex.slice(0, n).reduce((c, p) => c.map((v, i) => v + p.x[i] / n), new Array(n).fill(0));
        const xr = add(centroid, worst.x, -1), yr = F(xr);
        if (yr < best.y) {
            const xe = add(centroid, worst.x, -2), ye = F(xe);
            simplex[n] = ye < yr ? { x: xe, y: ye } : { x: xr, y: yr };
        }
        else if (yr < second.y)
            simplex[n] = { x: xr, y: yr };
        else {
            const outside = yr < worst.y;
            const xc = add(centroid, outside ? xr : worst.x, 0.5), yc = F(xc);
            if (yc < (outside ? yr : worst.y))
                simplex[n] = { x: xc, y: yc };
            else
                simplex = simplex.map((p, i) => (i === 0 ? p : { x: add(best.x, p.x, 0.5), y: F(add(best.x, p.x, 0.5)) }));
        }
    }
    simplex.sort((a, b) => a.y - b.y);
    return { x: simplex[0].x, y: simplex[0].y, evals };
}

/** A least-squares line through (year, value) points: { a, b } of value = a + b · year. */
function line(points) {
    const n = points.length, mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
    const sxx = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0), sxy = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0);
    const b = sxx ? sxy / sxx : 0;
    return { a: my - b * mx, b };
}
const rmse = (pred, actual) => Math.sqrt(pred.reduce((s, p, i) => s + (p - actual[i]) ** 2, 0) / pred.length);

/**
 * Fit `fit` (parameter names) of the society `spec` so the model's mean targets match the training years' means.
 * `bounds[name]` is [lo, hi]; `start[name]` the first guess; `derive(params)` adds parameters that follow the fitted
 * ones (a tax band around a fitted floor). The loss is Σ over the targets of ((model − data) / spread)², the spread
 * the target's standard deviation over the training years (at least `floor`). → the report: the fitted parameters,
 * the training fit, and each held-out year against the model, persistence and trend.
 */
export function calibrate({ spec, targets, train, test, fit, bounds, start, derive = () => ({}), moments: mopts = {}, floor = 0.002, maxEvals = 300 }) {
    const inRange = ([lo, hi], y) => y >= lo && y <= hi;
    const training = targets.filter(t => inRange(train, t.year)), held = targets.filter(t => inRange(test, t.year));
    if (training.length < 3)
        throw Error(`calibrate: ${training.length} training years; at least 3`);
    if (!held.length)
        throw Error('calibrate: no held-out year');
    if (Math.max(...training.map(t => t.year)) >= Math.min(...held.map(t => t.year)))
        throw Error('calibrate: the held-out years come after the training years');
    const data = meanOf(training), spread = Object.fromEntries(TARGETS.map(t => [t, Math.max(floor, sdOf(training, t))]));
    const clampTo = x => fit.map((n, i) => Math.min(bounds[n][1], Math.max(bounds[n][0], x[i])));
    const paramsOf = x => { const p = Object.fromEntries(fit.map((n, i) => [n, x[i]])); return { ...p, ...derive(p) }; };
    const loss = x => {
        const c = clampTo(x);
        // Outside the bounds the loss grows with the distance, so the simplex walks back in.
        const out = x.reduce((s, v, i) => s + (v - c[i]) ** 2, 0) * 1e4;
        const m = modelMoments(spec, paramsOf(c), mopts).mean;
        const l = TARGETS.reduce((s, t) => s + ((Number.isFinite(m[t]) ? m[t] : 10) - data[t]) ** 2 / spread[t] ** 2, 0);
        return l + out;
    };
    const x0 = fit.map(n => start[n]);
    const scale = fit.map(n => (bounds[n][1] - bounds[n][0]) / 10);
    const best = nelderMead(loss, x0, { scale, maxEvals });
    const x = clampTo(best.x), params = paramsOf(x);
    const model = modelMoments(spec, params, mopts);
    const last = training[training.length - 1];
    const lines = Object.fromEntries(TARGETS.map(t => [t, line(training.map(r => [r.year, r[t]]))]));
    const heldOut = {};
    for (const t of TARGETS) {
        const actual = held.map(r => r[t]);
        const predictions = {
            model: held.map(() => model.mean[t]),
            persistence: held.map(() => last[t]),
            trend: held.map(r => lines[t].a + lines[t].b * r.year)
        };
        heldOut[t] = { actual, ...Object.fromEntries(Object.entries(predictions).map(([k, p]) => [k, { predicted: p, rmse: rmse(p, actual) }])) };
    }
    const mean = k => TARGETS.reduce((s, t) => s + heldOut[t][k].rmse / spread[t], 0) / TARGETS.length;
    return {
        fitted: Object.fromEntries(fit.map((n, i) => [n, x[i]])),
        params,
        loss: best.y,
        evaluations: best.evals,
        train: { years: training.map(t => t.year), data, spread, model: model.mean, years_model: model.years },
        test: { years: held.map(t => t.year), ...heldOut },
        // Each target's held-out RMSE over its training spread, averaged over the targets: one number a way.
        score: { model: mean('model'), persistence: mean('persistence'), trend: mean('trend') }
    };
}

/** Solve A x = b (n × n) by Gaussian elimination with partial pivoting. */
function solve(A, b) {
    const n = b.length, M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let i = c + 1; i < n; i++)
            if (Math.abs(M[i][c]) > Math.abs(M[p][c]))
                p = i;
        [M[c], M[p]] = [M[p], M[c]];
        if (Math.abs(M[c][c]) < 1e-14)
            M[c][c] = 1e-14;
        for (let i = c + 1; i < n; i++) {
            const f = M[i][c] / M[c][c];
            for (let j = c; j <= n; j++)
                M[i][j] -= f * M[c][j];
        }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--)
        x[i] = (M[i][n] - M[i].slice(i + 1, n).reduce((s, v, j) => s + v * x[i + 1 + j], 0)) / M[i][i];
    return x;
}

/** Ridge regression of y on the rows of X (a constant is added, not penalised). → { coef: [c0, …] }. */
function ridge(X, y, lambda) {
    const n = X.length, k = X[0].length + 1, Z = X.map(r => [1, ...r]);
    const A = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => Z.reduce((s, r) => s + r[i] * r[j], 0) + (i === j && i > 0 ? lambda : 0)));
    const b = Array.from({ length: k }, (_, i) => Z.reduce((s, r, m) => s + r[i] * y[m], 0));
    return { coef: n ? solve(A, b) : new Array(k).fill(0) };
}
const predictRidge = (coef, x) => coef[0] + x.reduce((s, v, i) => s + v * coef[i + 1], 0);

/** The penalty a rule's ridge chooses from, by leave-one-out error over the training years only. */
export const RIDGE_GRID = Object.freeze([0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000]);

/** The stiffness a path's filter chooses from (`fitPath`), by its forecasts a year ahead over the training years. */
export const STIFFNESS = Object.freeze([0.02, 0.05, 0.1, 0.2]);

/**
 * Parameters that follow a path (docs/research/social-sim-surrogate.md § a path, not constants), from `base` (the
 * constants' fit, which also runs the burn-in).
 *
 *   A latent state: the parameters, inferred a year at a time as a filter infers a state. Each year's parameters
 *   start from the year before's and move by Gauss-Newton steps on that year's miss (weighted by the training
 *   spreads), the year's response to each parameter measured by a forward difference from where the run is (the
 *   economy carries its state from year to year). A move of `stiffness` of a parameter's range costs as much as a
 *   miss of one spread, so the latent moves slowly; a step is kept only when it lowers the year's cost. Of the
 *   `stiffness` values given, the one whose forecasts a year ahead miss the training years least is kept (each
 *   training year's forecast is its first try, from the year before's latent): chosen on the training years only.
 *
 * Three forecasts of the held-out years, each scored as `calibrate` scores (RMSE over the training spread, mean of the
 * targets):
 *
 *   held     the latent held at the last training year's value, the run going on from there: a forecast of every
 *            held-out year from the training years only (the information persistence and trend have)
 *   filter   each held-out year predicted with the year before's latent, then the filter takes that year in: one year
 *            ahead (the information persistence a year ahead has). The held-out years enter only after their forecast
 *   rule     each parameter a ridge regression, on the training years, of the latent on the observations of the year
 *            before (the seven targets and `inputs.at(year)`, the series `inputs.names`), its penalty chosen by
 *            leave-one-out error on the training years; one run of the rule's path: one year ahead
 *
 * Baselines: persistence (the last training year), persistence a year ahead (the year before's value) and trend.
 */
export function fitPath({ spec, targets, inputs, train, test, base, fit, bounds, derive = () => ({}), moments: mopts = {}, iterations = 2, stiffness = STIFFNESS, floor = 0.002, ridgeGrid = RIDGE_GRID }) {
    const stepsPerYear = mopts.stepsPerYear ?? 4, burn = mopts.burn ?? 120;
    const byYear = new Map(targets.map(t => [t.year, t]));
    // A year counts when its targets and the year before's observations (targets and inputs) are known.
    const usable = y => byYear.has(y) && byYear.has(y - 1) && inputs.at(y - 1) !== null;
    const inRange = ([lo, hi], y) => y >= lo && y <= hi;
    const trainYears = targets.map(t => t.year).filter(y => inRange(train, y) && usable(y));
    const testYears = targets.map(t => t.year).filter(y => inRange(test, y) && usable(y));
    if (trainYears.length < 4)
        throw Error(`fitPath: ${trainYears.length} training years with the year before observed; at least 4`);
    if (!testYears.length)
        throw Error('fitPath: no held-out year');
    if (Math.max(...trainYears) >= Math.min(...testYears))
        throw Error('fitPath: the held-out years come after the training years');
    const allYears = [...trainYears, ...testYears];
    allYears.forEach((y, i) => { if (i && y !== allYears[i - 1] + 1) throw Error(`fitPath: ${allYears[i - 1] + 1} is not observed; a path is consecutive years`); });
    const training = trainYears.map(y => byYear.get(y));
    const spread = Object.fromEntries(TARGETS.map(t => [t, Math.max(floor, sdOf(training, t))]));
    const W = TARGETS.map(t => 1 / spread[t]);
    const range = fit.map(n => bounds[n][1] - bounds[n][0]);
    const clampTo = x => fit.map((n, i) => Math.min(bounds[n][1], Math.max(bounds[n][0], x[i])));
    const full = x => { const p = Object.fromEntries(fit.map((n, i) => [n, x[i]])); return { ...p, ...derive(p) }; };
    const x0 = fit.map(n => base[n]);
    const based = { ...spec, params: { ...(spec.params ?? {}), ...full(x0) } };
    const missOf = (m, d) => TARGETS.reduce((a, t, i) => a + ((Number.isFinite(m[t]) ? m[t] : 10) - d[t]) ** 2 * W[i] ** 2, 0);
    // The filter over every year; each year's forecast is taken before the year is.
    const filterAll = stiff => {
        const runner = pathRunner(based, { stepsPerYear, burn });
        const latent = [], forecast = new Map(), committed = [];
        let evaluations = 0;
        for (const year of allYears) {
            const prior = latent.length ? latent.at(-1) : x0, d = byYear.get(year);
            const tryYear = x => { evaluations++; return runner.attempt(full(x)); };
            const costOf = (x, m) => missOf(m, d) + x.reduce((s, v, j) => s + ((v - prior[j]) / (stiff * range[j])) ** 2, 0);
            let x = prior, m = tryYear(x), cost = costOf(x, m);
            forecast.set(year, m);
            for (let it = 0; it < iterations; it++) {
                const J = TARGETS.map(() => new Array(fit.length).fill(0));
                fit.forEach((n, j) => {
                    const h = range[j] / 50 * (x[j] + range[j] / 50 > bounds[n][1] ? -1 : 1), xh = [...x];
                    xh[j] += h;
                    const mh = tryYear(xh);
                    TARGETS.forEach((t, i) => { J[i][j] = (mh[t] - m[t]) / h; });
                });
                // Gauss-Newton on the year's miss and the prior, in units of each range.
                const r = TARGETS.map(t => d[t] - m[t]), u = x.map((v, j) => (v - prior[j]) / range[j]);
                const A = fit.map((_, a) => fit.map((_, b) => TARGETS.reduce((s, _, i) => s + W[i] ** 2 * J[i][a] * range[a] * J[i][b] * range[b], 0) + (a === b ? 1 / stiff ** 2 : 0)));
                const rhs = fit.map((_, a) => TARGETS.reduce((s, _, i) => s + W[i] ** 2 * J[i][a] * range[a] * r[i], 0) - u[a] / stiff ** 2);
                const delta = solve(A, rhs).map((v, j) => v * range[j]);
                let kept = false;
                for (const f of [1, 0.5, 0.25]) {
                    const xn = clampTo(x.map((v, j) => v + f * delta[j])), mn = tryYear(xn), cn = costOf(xn, mn);
                    if (cn < cost) {
                        [x, m, cost, kept] = [xn, mn, cn, true];
                        break;
                    }
                }
                if (!kept)
                    break;
            }
            committed.push({ year, ...runner.commit(full(x)) });
            latent.push(x);
        }
        // Its forecasts a year ahead over the training years but the first (the first starts from `base`).
        const ahead = trainYears.slice(1);
        const score = TARGETS.reduce((s, t, i) => s + rmse(ahead.map(y => forecast.get(y)[t]), ahead.map(y => byYear.get(y)[t])) * W[i], 0) / TARGETS.length;
        return { stiffness: stiff, latent, forecast, committed, evaluations, score };
    };
    const tried = (Array.isArray(stiffness) ? stiffness : [stiffness]).map(filterAll);
    const chosen = tried.reduce((a, b) => (b.score < a.score ? b : a));
    const { latent, forecast, committed, evaluations } = chosen;
    const latentTrain = latent.slice(0, trainYears.length);
    // held: the training latent, then its last value.
    const held = pathMoments(based, allYears.map((year, i) => ({ year, params: full(latentTrain[Math.min(i, trainYears.length - 1)]) })), { stepsPerYear, burn });
    // rule: the latent on the observations of the year before.
    const raw = y => [...TARGETS.map(t => byYear.get(y)[t]), ...inputs.at(y)];
    const Xtrain = trainYears.map(y => raw(y - 1));
    const mu = Xtrain[0].map((_, j) => Xtrain.reduce((s, r) => s + r[j], 0) / Xtrain.length);
    const sd = Xtrain[0].map((_, j) => Math.sqrt(Xtrain.reduce((s, r) => s + (r[j] - mu[j]) ** 2, 0) / Math.max(1, Xtrain.length - 1)) || 1);
    const z = y => raw(y - 1).map((v, j) => (v - mu[j]) / sd[j]);
    const Z = trainYears.map(z);
    const rule = fit.map((n, k) => {
        const yk = latentTrain.map(x => x[k]);
        const loo = lambda => yk.reduce((s, v, i) => {
            const { coef } = ridge(Z.filter((_, j) => j !== i), yk.filter((_, j) => j !== i), lambda);
            return s + (predictRidge(coef, Z[i]) - v) ** 2;
        }, 0) / yk.length;
        const errs = ridgeGrid.map(loo), best = errs.indexOf(Math.min(...errs));
        return { name: n, lambda: ridgeGrid[best], loo: Math.sqrt(errs[best]), coef: ridge(Z, yk, ridgeGrid[best]).coef };
    });
    const rulePath = allYears.map(year => ({ year, params: full(clampTo(rule.map(r => predictRidge(r.coef, z(year))))) }));
    const ruled = pathMoments(based, rulePath, { stepsPerYear, burn });
    const heldAt = new Map(held.map(m => [m.year, m])), ruleAt = new Map(ruled.map(m => [m.year, m]));
    const last = training.at(-1);
    const lines = Object.fromEntries(TARGETS.map(t => [t, line(training.map(r => [r.year, r[t]]))]));
    const heldOut = {}, trainFit = {};
    for (const t of TARGETS) {
        const actual = testYears.map(y => byYear.get(y)[t]);
        const predictions = {
            held: testYears.map(y => heldAt.get(y)[t]),
            filter: testYears.map(y => forecast.get(y)[t]),
            rule: testYears.map(y => ruleAt.get(y)[t]),
            persistence: testYears.map(() => last[t]),
            persistence_1y: testYears.map(y => byYear.get(y - 1)[t]),
            trend: testYears.map(y => lines[t].a + lines[t].b * y)
        };
        heldOut[t] = { actual, ...Object.fromEntries(Object.entries(predictions).map(([k, p]) => [k, { predicted: p, rmse: rmse(p, actual) }])) };
        const ta = training.map(r => r[t]);
        trainFit[t] = { latent: rmse(trainYears.map(y => heldAt.get(y)[t]), ta), rule: rmse(trainYears.map(y => ruleAt.get(y)[t]), ta) };
    }
    const mean = k => TARGETS.reduce((s, t) => s + heldOut[t][k].rmse / spread[t], 0) / TARGETS.length;
    const asParams = (year, x) => ({ year, ...Object.fromEntries(fit.map((n, k) => [n, x[k]])) });
    return {
        fit, base: Object.fromEntries(fit.map((n, k) => [n, x0[k]])), evaluations,
        stiffness: { chosen: chosen.stiffness, tried: tried.map(f => ({ stiffness: f.stiffness, train_ahead: f.score, evaluations: f.evaluations })) },
        latent: allYears.map((year, i) => asParams(year, latent[i])),
        inputs: { names: [...TARGETS.map(t => `${t}(y-1)`), ...inputs.names], mean: mu, sd },
        rule: rule.map(r => ({ name: r.name, lambda: r.lambda, loo: r.loo, coef: r.coef })),
        // The path the recorded run steps: the training latent, then held (the forecast from the training years only).
        path: allYears.map((year, i) => ({ year, params: full(latentTrain[Math.min(i, trainYears.length - 1)]) })),
        train: { years: trainYears, spread, fit: trainFit, filtered: committed.slice(0, trainYears.length), loss: trainYears.reduce((s, y) => s + missOf(heldAt.get(y), byYear.get(y)), 0) },
        test: { years: testYears, ...heldOut },
        score: Object.fromEntries(['held', 'filter', 'rule', 'persistence', 'persistence_1y', 'trend'].map(k => [k, mean(k)]))
    };
}
