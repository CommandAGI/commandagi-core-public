/**
 * The forecaster and its scorer (docs/capital.md § the forecaster and its scorer). A forecaster (a model agent) writes
 * dated, checkable forecasts over the capital and statistics files; the scorer (this file's arithmetic, run by
 * scripts/drive/capital-forecasts.mjs) resolves each one when its day has passed, against the series or records its rule names,
 * and scores it. Pure: no clock, no I/O. The caller gives the day and a reader of the files.
 *
 *   a forecast   `records/forecasts/<yyyy>-W<ww>.json` (the ISO week of the forecaster's wake): an expected value, never
 *                an observation. Its `rule` says which file decides it and how, by structured fields only, so a
 *                program resolves it: a series' value for one period, or a count of records in a day window.
 *                Its `answer` is a probability of the rule's test, or an interval of the quantity.
 *   a surrogate  where a trained surrogate serves the series, its answer stands beside the model's, labelled as from a
 *                surrogate (packages/domain/world/surrogates.js `surrogateOf`)
 *   an outcome   `records/forecasts/scores/<yyyy>-W<ww>.json` (the forecast file's week): what the rule's file said,
 *                and the score: a Brier score for a probability; for an interval its hit, its width, the interval
 *                score (Gneiting and Raftery 2007) and the median's absolute error. An outcome once resolved is kept.
 *   a seal       `records/forecasts/seals/<yyyy>-W<ww>.jsonl`: written with the forecast file (`sealForecastFile`), a sealed
 *                stream of one note a forecast, naming the forecast's key and the digest of its record, under a seal of
 *                seals.js. The scorer scores a forecast only when a valid seal covers a note whose digest is the record's
 *                and the seal's time is before the outcome's publication (`sealedTimes`); any other is `unsealed`.
 *   Augury       its forecast stream (./forecasts.js, docs/forecasts.md) is the other forecast record: a yes/no question
 *                under a stream's seals, resolved by an outcome a principal writes. These forecasts take its bounds of a
 *                probability and its Brier score; their rules are read by a program, so they resolve themselves.
 *   calibration  value rows of `statistics/forecasts/forecasts/<metric>.<by>.csv` (docs/statistics.md): each metric's
 *                mean over the forecasts resolved on a day, by forecaster, by topic and model against surrogate
 *   a market     a prediction market's expectations (`statistics/expected/<venue>/<market>.csv`, docs/statistics.md §
 *                expectations) are scored as a forecaster, `market:<venue>`: its last price before the market closed,
 *                against the venue's settlement. Its outcome is found again on each run from the file, which only grows;
 *                its calibration rows are the group `market`, in their own files, private when the venue's terms are
 */
import { isoWeekOf, combineLines } from './capital.js';
import { whenProblems, whenHolds } from './predicate.js';
import { appendValues, csvObjects, checkValue, EXPECTED_TOPIC, SETTLED, isExpected } from './statistics.js';
import { TERMS } from './terms.js';
import { brier, P_MIN, P_MAX } from './forecasts.js';
import { sealer, verifySeals, lines, canonical, sha256, hex } from './seals.js';

export const FORECAST_CLASS = 'capital.forecast';
export const OUTCOME_CLASS = 'capital.forecast-outcome';
export const FORECAST_RULE = 'docs/capital.md § the forecaster and its scorer';
export const FORECASTER_README = 'capital/forecaster/README.md';
/** The news forecaster's procedure (docs/world-events.md § the forecaster): its forecasts are in `records/forecasts/news/`, scored by this same scorer. */
export const NEWS_FORECASTER_README = 'news/forecaster/README.md';
/** A forecaster's procedure → the folder under `records/forecasts/` its files go to. */
export const FORECAST_FAMILIES = Object.freeze({ [FORECASTER_README]: '', [NEWS_FORECASTER_README]: 'news/' });
export const SCORER_READER = 'program:scripts/drive/capital-forecasts.mjs';
/** An outcome its file has not given this many days after its resolution day is void: it is not scored. */
export const VOID_DAYS = 30;
export const TESTS = Object.freeze(['gt', 'gte', 'lt', 'lte']);
/** The metrics of the calibration series, and the groups each is kept by. */
export const METRICS = Object.freeze(['brier', 'interval-score', 'hit', 'abs-error']);
export const GROUPS = Object.freeze(['forecaster', 'topic', 'answer', 'market']);
/** The topic of a market's outcome: its rule is the venue's, not one of the forecaster's topics. */
export const MARKET_TOPIC = 'markets';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const text = v => typeof v === 'string' && v.trim() !== '';
const num = v => typeof v === 'number' && Number.isFinite(v);
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** The forecast file of a wake's day, and the score file of a forecast file. */
export const forecastPathOf = (day, readme = FORECASTER_README) => `records/forecasts/${FORECAST_FAMILIES[readme] ?? ''}${isoWeekOf(day)}.json`;
/** A forecast file of either family: `records/forecasts/<yyyy>-W<ww>.json` or `records/forecasts/news/<yyyy>-W<ww>.json`. */
const FORECAST_FILE = /^records\/forecasts\/(news\/)?\d{4}-W\d{2}\.json$/;
const SCORE_FILE = /^records\/forecasts\/scores\/(news\/)?\d{4}-W\d{2}\.json$/;
/** The world events' day files, which a count rule may count (docs/world-events.md § the record). */
const WORLD_EVENT_FILE = /^records\/world-events\/(private\/)?[a-z-]+\/\d{4}\/\d{4}-\d{2}-\d{2}\.json$/;
export const scorePathOf = forecastPath => forecastPath.replace(/^records\/forecasts\//, 'records/forecasts/scores/');
/** The sealed stream of a forecast file. */
export const sealPathOf = forecastPath => forecastPath.replace(/^records\/forecasts\//, 'records/forecasts/seals/').replace(/\.json$/, '.jsonl');
/** The file of one calibration series, under the Drive's `statistics/`. */
export const calibrationFile = (metric, by) => `forecasts/forecasts/${metric}.${by}.csv`;

function ruleProblems(rule) {
    const out = [];
    if (!isObj(rule)) return ['rule is an object'];
    if (rule.kind === 'series') {
        if (!(text(rule.file) && rule.file.startsWith('statistics/') && rule.file.endsWith('.csv'))) out.push('rule.file is a values file (statistics/<topic>/<scheme>/<id>.csv)');
        if (!/^[a-z][a-z0-9-]*:\S+$/.test(String(rule.series ?? ''))) out.push('rule.series is <scheme>:<id>');
        if (!/^[a-z0-9-]+:\S+$/i.test(String(rule.subject ?? ''))) out.push('rule.subject is a namespaced id (iso3:USA)');
        if (!DAY.test(String(rule.period ?? ''))) out.push('rule.period is the period\'s first day (the row\'s valid_from)');
    } else if (rule.kind === 'count') {
        if (!(Array.isArray(rule.files) && rule.files.length > 0 && rule.files.every(f => text(f) && ((/^(events\/)?capital\//.test(f) && /\.(json|jsonl)$/.test(f)) || WORLD_EVENT_FILE.test(f))))) out.push('rule.files lists capital files, capital events files (.json or .jsonl) or the world events\' day files');
        out.push(...whenProblems(rule.when ?? null).map(p => `rule.${p}`));
        if (!(rule.day === 'at' || rule.day === 'occurred_at' || /^data(\.[A-Za-z_]\w*)+$/.test(String(rule.day ?? '')))) out.push('rule.day is `at`, `occurred_at` (an event) or a data path (data.filed)');
        if (!(DAY.test(String(rule.from ?? '')) && DAY.test(String(rule.to ?? '')) && rule.to > rule.from)) out.push('rule.from and rule.to are days, from before to (a half-open window)');
    } else out.push('rule.kind is series or count');
    if (rule.test !== undefined && !(isObj(rule.test) && TESTS.includes(rule.test.op) && num(rule.test.value))) out.push(`rule.test is { op: ${TESTS.join(' | ')}, value: <number> }`);
    return out;
}

function answerProblems(answer, rule, at) {
    if (!isObj(answer)) return [`${at} is an object`];
    if (answer.kind === 'probability') {
        const out = [];
        if (!(num(answer.p) && answer.p >= P_MIN && answer.p <= P_MAX)) out.push(`${at}.p is a probability from ${P_MIN} to ${P_MAX} (forecasts.js: nobody is certain)`);
        if (!rule?.test) out.push('a probability needs rule.test: what it is the probability of');
        return out;
    }
    if (answer.kind === 'interval') {
        const out = [];
        if (!(num(answer.lo) && num(answer.hi) && answer.lo <= answer.hi)) out.push(`${at}.lo and .hi are numbers, lo at most hi`);
        if (!(num(answer.level) && answer.level > 0 && answer.level < 1)) out.push(`${at}.level is the interval's probability, between 0 and 1 (0.8)`);
        if (!(num(answer.median) && answer.median >= answer.lo && answer.median <= answer.hi)) out.push(`${at}.median is a number inside the interval`);
        return out;
    }
    return [`${at}.kind is probability or interval`];
}

/** What is wrong with one forecast record: [] when it holds its fields, its rule, its answer and its provenance. */
export function forecastProblems(r) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(why); };
    need(r?.class === FORECAST_CLASS, `class is ${FORECAST_CLASS}`);
    need(r?.expected === true, 'expected is true: a forecast is an expected value, never an observation');
    need(text(r?.key) && text(r?.about) && text(r?.title) && text(r?.question), 'key, about, title and question are words');
    need(DAY.test(String(r?.at ?? '')), 'at is the day it was made');
    need(DAY.test(String(r?.resolves ?? '')) && String(r?.resolves) > String(r?.at), 'resolves is a day after the day it was made');
    need(text(r?.topic), 'topic names what it is about (finance, capital …)');
    out.push(...ruleProblems(r?.rule));
    if (r?.rule?.kind === 'count') need(String(r?.resolves ?? '') >= String(r.rule.to ?? ''), 'a count resolves on or after the end of its window');
    if (r?.rule?.kind === 'series') need(String(r?.resolves ?? '') > String(r.rule.period ?? ''), 'a series forecast resolves after its period starts');
    out.push(...answerProblems(r?.answer, r?.rule, 'answer'));
    need(Array.isArray(r?.reasons) && r.reasons.length > 0 && r.reasons.every(text), 'reasons is a list of sentences');
    need(Array.isArray(r?.rests_on) && r.rests_on.length > 0 && r.rests_on.every(x => isObj(x) && text(x.file)), 'rests_on lists the files (and keys or periods) it was made from');
    if (r?.surrogate !== null) {
        const s = r?.surrogate;
        need(isObj(s) && s.reality === 'surrogate' && s.label === 'from a surrogate', 'surrogate is null, or labelled: { reality: surrogate, label: from a surrogate, … }');
        need(isObj(s?.from) && text(s.from.surrogate) && text(s.from.problem) && text(s.from.run), 'surrogate.from names the surrogate, its problem and its run');
        need(isObj(s?.answer) && (num(s.answer.value) || (num(s.answer.p) && s.answer.p >= P_MIN && s.answer.p <= P_MAX)), 'surrogate.answer is { value } or { p }');
    }
    const p = r?.provenance ?? {};
    need(p.source === 'forecaster' && p.via === 'agent', 'provenance.source is forecaster, via agent');
    need(/^agent:\S+$/.test(String(p.reader ?? '')), 'provenance.reader is the agent that made it (agent:<id>)');
    need(ISO_TIME.test(String(p.madeAt ?? '')), 'provenance.madeAt is an ISO time');
    need(p.readme in FORECAST_FAMILIES, `provenance.readme is ${Object.keys(FORECAST_FAMILIES).join(' or ')}`);
    // A market beside a forecast asks the same question: its price as of the forecast's making is scored against the
    // same outcome, so the model's answer and the market's meet on one proposition.
    if (r?.market !== undefined && r?.market !== null) {
        need(isObj(r.market) && /^(polymarket|kalshi):\S+$/.test(String(r.market.series ?? '')) && /^statistics\/expected\/[a-z0-9-]+\/\S+\.csv$/.test(String(r.market.file ?? '')), 'market is null, or { series: polymarket:<id> | kalshi:<id>, file: statistics/expected/<venue>/<market>.csv }');
        need(r?.answer?.kind === 'probability', 'a forecast beside a market is a probability, as the market\'s price is');
    }
    return out;
}

/** What is wrong with a forecast file: its own fields, and each record's problems named by its key. */
export function forecastFileProblems(file) {
    const out = [];
    if (!/^\d{4}-W\d{2}$/.test(String(file?.week ?? ''))) out.push('week is <yyyy>-W<ww>');
    if (file?.rule !== FORECAST_RULE) out.push(`rule is ${FORECAST_RULE}`);
    if (!(file?.readme in FORECAST_FAMILIES)) out.push(`readme is ${Object.keys(FORECAST_FAMILIES).join(' or ')}: it names the folder the file goes to`);
    if (!Array.isArray(file?.records) || !file.records.length) return [...out, 'records lists the forecasts'];
    for (const r of file.records) if (r?.provenance?.readme !== file.readme) out.push(`${r?.key ?? '?'}: provenance.readme is the file's readme`);
    const keys = new Set();
    for (const r of file.records) {
        for (const p of forecastProblems(r)) out.push(`${r?.key ?? '?'}: ${p}`);
        if (keys.has(r?.key)) out.push(`${r.key}: a key is used once`);
        keys.add(r?.key);
        if (DAY.test(String(r?.at ?? '')) && isoWeekOf(r.at) !== file.week) out.push(`${r.key}: made on ${r.at}, not in ${file.week}`);
    }
    return out;
}

const dayOf = (record, path) => {
    const v = path === 'at' || path === 'occurred_at' ? record?.[path] : path.replace(/^data\./, '').split('.').reduce((o, k) => (isObj(o) ? o[k] : undefined), record?.data);
    return typeof v === 'string' && DAY.test(v.slice(0, 10)) ? v.slice(0, 10) : null;
};
/** The records of a capital file's text: a round's `records`, or a stream's lines. */
export function recordsOfText(path, body) {
    if (body === null || body === undefined) return null;
    if (path.endsWith('.jsonl')) return String(body).split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
    return JSON.parse(body).records ?? [];
}

const digestOf = async record => hex(await sha256(canonical(record)));

/**
 * The sealed stream of a forecast file, written when the file is: one note a forecast ({ sealed: { key, digest } }, the
 * digest of its record), then one seal over them, signed by `signer` ({ alg, key, spki, sign }, a host's key) at `now`
 * (an ISO time). A forecast edited afterwards no longer matches its note.
 */
export async function sealForecastFile(file, { signer, now }) {
    const s = sealer({ ...signer, clock: 'host' });
    const out = [];
    for (const [i, r] of file.records.entries()) out.push(await s.line(JSON.stringify({ t: now, seq: i + 1, src: 'operator', kind: 'note', sealed: { key: r.key, digest: await digestOf(r) } }), i + 1));
    out.push(await s.seal({ t: now, seq: file.records.length + 1, src: 'operator' }));
    return `${out.join('\n')}\n`;
}

/**
 * When each forecast of a file was sealed: key → the time of the valid seal that covers its note, for the notes whose
 * digest is the record's digest now. A forecast with no note, an edited one, or one under no valid seal is absent. The
 * time is the sealer's own clock; an anchor of the seal (forecasts.js, docs/integrity.md § time) would prove it.
 */
export async function sealedTimes(file, sealText) {
    const out = new Map();
    if (!sealText) return out;
    const seals = await verifySeals(sealText);
    const byKey = new Map(file.records.map(r => [r.key, r]));
    for (const { rec } of lines(sealText)) {
        const n = rec?.kind === 'note' ? rec.sealed : null;
        if (!n || out.has(n.key) || !byKey.has(n.key)) continue;
        const at = seals.covered.get(rec.seq), seal = at === undefined ? null : seals.seals.find(x => x.seq === at && x.valid);
        if (seal && n.digest === await digestOf(byKey.get(n.key))) out.set(n.key, seal.t);
    }
    return out;
}

const testHolds = ({ op, value }, x) => (op === 'gt' ? x > value : op === 'gte' ? x >= value : op === 'lt' ? x < value : x <= value);

/**
 * What the rule's files say now. `read(path)` gives a file's text, or null when the Drive has none.
 *   { quantity, from }   the value, and where it was read (the row, or the files, the count and the newest read)
 *   { awaiting }         why not yet: the period has no row; or no record was read after the window closed
 */
export function observe(rule, read, { readThrough = () => null } = {}) {
    if (rule.kind === 'series') {
        const rows = csvObjects(read(rule.file) ?? '');
        const match = rows.filter(r => r.series === rule.series && r.subject === rule.subject && r.valid_from === rule.period && r.value !== '' && Number.isFinite(Number(r.value)));
        if (!match.length) return { awaiting: `${rule.file} has no value of ${rule.series} for ${rule.subject}, ${rule.period}` };
        // The first release decides: the row read first (a later revision is a second row, and does not move the outcome).
        const first = [...match].sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)))[0];
        return { quantity: Number(first.value), from: { file: rule.file, series: rule.series, subject: rule.subject, period: first.period, valid_from: first.valid_from, published_at: first.published_at || undefined, source: first.source, evidence: first.evidence, observed_at: first.observed_at } };
    }
    let count = 0, newest = '';
    const missing = [];
    for (const f of rule.files) {
        const records = recordsOfText(f, read(f));
        if (!records) { missing.push(f); continue; }
        // A stream's lines of one key (a record and the amounts lines that add to it) are one record.
        for (const r of Array.isArray(records) && records.every(x => x?.key !== undefined) ? combineLines(records).values() : records) {
            const fetched = String(r?.provenance?.fetchedAt ?? r?.provenance?.extractedAt ?? r?.observed_at ?? '');
            if (fetched > newest) newest = fetched;
            const d = dayOf(r, rule.day);
            if (d && d >= rule.from && d < rule.to && whenHolds(rule.when ?? null, r)) count++;
        }
    }
    // A faucet read to the end of the window (its keeper's log says so) leaves no file for a month with no record: that
    // read is the answer "none", and a count of nothing is 0.
    for (const f of rule.files) { const through = String(readThrough(f) ?? ''); if (through > newest) newest = through; }
    // A count is complete only when its source was read after the window closed: until then a record may be missing.
    if (newest.slice(0, 10) < rule.to) return { awaiting: `no record of ${rule.files.join(', ')} was read on or after ${rule.to}${missing.length ? ` (${missing.join(', ')}: no file yet)` : ''}` };
    return { quantity: count, from: { files: rule.files, count, newest_read: newest, ...(missing.length ? { missing } : {}) } };
}

const round = x => Math.round(x * 1e6) / 1e6;
/** The score of an answer for the quantity observed: { brier } for a probability; { hit, width, interval_score, abs_error } for an interval. */
export function scoreOf(answer, rule, quantity) {
    if (answer.p !== undefined && answer.kind !== 'interval') {
        const yes = testHolds(rule.test, quantity);
        return { happened: yes, brier: round(brier(answer.p, yes)) };
    }
    if (answer.kind === 'interval') {
        const a = 1 - answer.level, { lo, hi } = answer;
        const is = (hi - lo) + (2 / a) * Math.max(0, lo - quantity) + (2 / a) * Math.max(0, quantity - hi);
        return { hit: quantity >= lo && quantity <= hi, width: round(hi - lo), interval_score: round(is), abs_error: round(Math.abs(answer.median - quantity)) };
    }
    // A surrogate's point value beside an interval: its absolute error only.
    return { abs_error: round(Math.abs(answer.value - quantity)) };
}

/**
 * The outcome of one forecast on `today`, or null when its resolution day has not come. `held` is the outcome the
 * score file holds already: a resolved, unsealed or void one is kept as it is. `sealedAt`: when a valid seal covered it
 * (sealedTimes), or null. `readThrough(path)`: the time a file's faucet was last read to its end (a keeper's log), or null.
 */
export function resolveForecast(forecast, { today, read, readThrough, held = null, scoredAt, sealedAt = null, reader = SCORER_READER }) {
    if (held && held.state !== 'awaiting') return held;
    if (today < forecast.resolves) return null;
    const base = { key: forecast.key, class: OUTCOME_CLASS, about: forecast.about, forecast: forecast.key, topic: forecast.topic, forecaster: forecast.provenance.reader, resolves: forecast.resolves };
    const provenance = { source: 'forecast-scorer', via: 'program', reader, scoredAt, rule: FORECAST_RULE };
    const seen = observe(forecast.rule, read, { readThrough });
    if (seen.awaiting) {
        const state = today >= addDays(forecast.resolves, VOID_DAYS) ? 'void' : 'awaiting';
        return { ...base, at: today, state, why: seen.awaiting, provenance };
    }
    // Only a forecast whose seal came before the outcome's publication is scored: a count is published when its window
    // closes; a series' value when it was published, or first read.
    const published = forecast.rule.kind === 'count' ? `${forecast.rule.to}T00:00:00.000Z` : [seen.from.published_at, seen.from.observed_at].filter(Boolean).sort()[0];
    const why = !sealedAt ? 'no valid seal covers this forecast' : !(published && sealedAt < published) ? `its seal (${sealedAt}) is not before the outcome was published (${published})` : null;
    if (why) return { ...base, at: today, state: 'unsealed', why, provenance };
    const score = scoreOf(forecast.answer, forecast.rule, seen.quantity);
    const surrogate = forecast.surrogate ? { from: forecast.surrogate.from, score: scoreOf(forecast.surrogate.answer.p !== undefined ? { p: forecast.surrogate.answer.p } : forecast.surrogate.answer, forecast.rule, seen.quantity) } : null;
    const market = forecast.market ? marketBeside(forecast, read, seen.quantity) : null;
    return { ...base, at: today, state: 'resolved', observed: { quantity: seen.quantity, ...seen.from }, score, surrogate, ...(forecast.market ? { market } : {}), provenance };
}

/**
 * The market's answer to a forecast's question: the newest price of `forecast.market.series` whose as-of time is at or
 * before the forecast was made, scored against the same outcome. null when the file holds no such price.
 */
function marketBeside(forecast, read, quantity) {
    const madeAt = String(forecast.provenance?.madeAt ?? '');
    const prices = csvObjects(read(forecast.market.file) ?? '').filter(r => isExpected(r) && r.series === forecast.market.series && r.missing_reason !== SETTLED && String(dims(r)?.as_of ?? '') <= madeAt && Number.isFinite(Number(r.value)))
        .sort((a, b) => String(dims(a).as_of).localeCompare(String(dims(b).as_of)));
    const last = prices.at(-1);
    if (!last) return null;
    return { series: forecast.market.series, p: Number(last.value), as_of: dims(last).as_of, evidence: last.evidence, score: scoreOf({ p: Number(last.value) }, forecast.rule, quantity) };
}

/**
 * The scorer's pass over forecast files. `files`: [{ path, file }] (the forecast files); `held`: the score files as
 * they are, by forecast path; `sealed`: by forecast path, the sealedTimes of its file (a file with none scores nothing). → [{ path (the score file), file, changed }].
 */
export function scoreFiles(files, { today, read, readThrough, held = new Map(), scoredAt, sealed = new Map(), reader = SCORER_READER }) {
    const out = [];
    for (const { path, file } of files) {
        const scorePath = scorePathOf(path), was = held.get(scorePath) ?? null;
        const before = new Map((was?.outcomes ?? []).map(o => [o.key, o]));
        const outcomes = [];
        for (const f of file.records) {
            const o = resolveForecast(f, { today, read, readThrough, held: before.get(f.key) ?? null, scoredAt, sealedAt: sealed.get(path)?.get(f.key) ?? null, reader });
            if (o) outcomes.push(o);
        }
        const same = JSON.stringify(outcomes.map(o => [o.key, o.state, o.score ?? null])) === JSON.stringify((was?.outcomes ?? []).map(o => [o.key, o.state, o.score ?? null]));
        out.push({ path: scorePath, changed: !same, file: { week: file.week, forecasts: path, rule: FORECAST_RULE, scoredAt: same && was ? was.scoredAt : scoredAt, outcomes } });
    }
    return out;
}

const dims = r => { try { return typeof r.dimensions === 'string' ? JSON.parse(r.dimensions || 'null') : r.dimensions; } catch { return null; } };

/**
 * The outcomes of one expected/ file's markets (docs/statistics.md § expectations): one a series and subject. A market
 * the venue has not settled is `awaiting`; one settled as neither yes nor no, or with no price before it closed, is
 * `void`. A settled one is `resolved` and scored like a probability forecast: its forecast is the newest price whose
 * as-of time is before both the scheduled close and the settlement (a price read after the outcome was published is
 * no expectation of it), and its Brier score is that price against the venue's result. The forecaster is
 * `market:<venue>`. `file` is the file's path under `statistics/`.
 */
export function marketOutcomes(rows, { file }) {
    const groups = new Map();
    for (const r of rows.filter(isExpected)) {
        const id = `${r.series}\u0001${r.subject}`;
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(r);
    }
    const out = [];
    for (const list of groups.values()) {
        const { series, subject } = list[0], first = dims(list[0]);
        const base = { key: series, class: OUTCOME_CLASS, about: series, forecast: series, topic: MARKET_TOPIC, forecaster: `market:${first.venue}`, market: true, subject, file };
        const settle = list.filter(r => r.missing_reason === SETTLED).sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)))[0];
        if (!settle) { out.push({ ...base, state: 'awaiting', why: `${first.venue} has not settled ${first.market}` }); continue; }
        const d = dims(settle), settledAt = String(d.settled_at ?? settle.published_at), day = settledAt.slice(0, 10);
        if (d.result !== 'yes' && d.result !== 'no') { out.push({ ...base, at: day, resolves: day, state: 'void', why: `${first.venue} settled ${first.market} as neither yes nor no` }); continue; }
        const closes = String(d.resolution?.closes ?? '') || settledAt;
        const before = closes < settledAt ? closes : settledAt;
        const prices = list.filter(r => r.missing_reason !== SETTLED && String(dims(r).as_of) < before)
            .sort((a, b) => String(dims(a).as_of).localeCompare(String(dims(b).as_of)) || String(a.observed_at).localeCompare(String(b.observed_at)));
        const last = prices.at(-1);
        if (!last) { out.push({ ...base, at: day, resolves: day, state: 'void', why: `no price of ${first.market} is from before ${before}` }); continue; }
        const p = Number(last.value), asOf = dims(last).as_of, yes = d.result === 'yes';
        out.push({
            ...base, at: day, resolves: day, state: 'resolved',
            expectation: { p, as_of: asOf, hours_before: round((Date.parse(before) - Date.parse(asOf)) / 3600000), evidence: last.evidence },
            observed: { result: d.result, settled_at: settledAt, rests_on: d.resolution?.rests_on ?? null, evidence: settle.evidence },
            score: { happened: yes, brier: round(brier(p, yes)) },
        });
    }
    return out;
}

const mean = xs => round(xs.reduce((a, b) => a + b, 0) / xs.length);
/** One metric of one outcome's answer, model's or surrogate's: a number, or undefined when the answer has no such score. */
const metricOf = (score, metric) => {
    if (!score) return undefined;
    if (metric === 'hit') return score.hit === undefined ? undefined : (score.hit ? 1 : 0);
    const k = { brier: 'brier', 'interval-score': 'interval_score', 'abs-error': 'abs_error' }[metric];
    return score[k];
};

/**
 * The calibration series' rows of the resolved outcomes: for each metric, group and day of resolution, the mean over
 * the outcomes resolved that day (`n` in dimensions). `answer` compares model and surrogate on the forecasts that have
 * both, and only those. `evidenceOf(group)` gives the rows' { source, evidence }.
 */
export function calibrationRows(outcomes, { observedAt, evidenceOf, reader = SCORER_READER }) {
    const groups = new Map();
    const add = (metric, by, subject, day, x, keys) => {
        if (x === undefined) return;
        const id = `${metric}\u0001${by}\u0001${subject}\u0001${day}`;
        if (!groups.has(id)) groups.set(id, { metric, by, subject, day, xs: [], keys: [] });
        const g = groups.get(id);
        g.xs.push(x); g.keys.push(keys);
    };
    for (const o of outcomes.filter(o => o.state === 'resolved')) {
        for (const metric of METRICS) {
            const m = metricOf(o.score, metric);
            // A market is a benchmark beside the forecasters, in its own group and files: its prices are the venue's.
            if (o.market) { add(metric, 'market', o.forecaster, o.at, m, o.key); continue; }
            add(metric, 'forecaster', o.forecaster, o.at, m, o.key);
            add(metric, 'topic', `topic:${o.topic}`, o.at, m, o.key);
            const s = metricOf(o.surrogate?.score, metric);
            if (m !== undefined && s !== undefined) {
                add(metric, 'answer', 'answer:model', o.at, m, o.key);
                add(metric, 'answer', 'answer:surrogate', o.at, s, o.key);
            }
        }
    }
    const files = new Map();
    for (const g of [...groups.values()].sort((a, b) => (a.day + a.subject).localeCompare(b.day + b.subject))) {
        const file = calibrationFile(g.metric, g.by), series = `forecasts:${g.metric}.${g.by}`;
        const row = {
            series, subject: g.subject, period: g.day, valid_from: g.day, valid_to: addDays(g.day, 1), value: mean(g.xs),
            unit: { brier: 'Brier score (0 best, 1 worst)', 'interval-score': 'interval score (the quantity\'s unit)', hit: 'share of intervals that held the outcome', 'abs-error': 'absolute error (the quantity\'s unit)' }[g.metric],
            missing_reason: '', vintage: '', published_at: '', dimensions: { n: g.xs.length, forecasts: g.keys.sort() },
            ...evidenceOf(g), observed_at: observedAt, reader
        };
        const problems = checkValue(row);
        if (problems.length) throw new Error(`${series} ${g.subject} ${g.day}: ${problems.join('; ')}`);
        if (!files.has(file)) files.set(file, []);
        files.get(file).push(row);
    }
    return files;
}

/**
 * How many observations of a daily series lie after its last observation up to `period` (YYYY-MM-DD), from the days it
 * was observed on (`times`, oldest first): every day when its last 30 observations hold a Saturday or a Sunday (the
 * federal funds rate), else the weekdays. A market holiday is counted, so the horizon may be one more than the series'.
 */
export function observationsAhead(times, period) {
    const last = String(times.at(-1)).slice(0, 10), weekday = d => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).getUTCDay();
    const everyDay = times.slice(-30).some(d => weekday(d) === 0 || weekday(d) === 6);
    let n = 0;
    for (let d = addDays(last, 1); d <= period; d = addDays(d, 1))
        if (everyDay || (weekday(d) !== 0 && weekday(d) !== 6)) n++;
    return n;
}

/** The standard normal distribution function (Abramowitz and Stegun 7.1.26: error below 1.5e-7). */
const normalCdf = z => {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
    return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
};

/**
 * A forecast's `surrogate` slot from a series surrogate's answer (surrogates.js predictionAnswer): its point value, and
 * for a rule with a test the probability of the test under a normal spread whose width is the surrogate's held-out
 * RMSE at that horizon (`rmse`, from its card). Labelled as from a surrogate; never the model's answer.
 */
export function surrogateSlot(answer, rule, { rmse, horizon, last, choice = null }) {
    const value = answer.values[Object.keys(answer.values)[0]];
    const s = answer.surrogate;
    let p;
    if (rule.test && Number.isFinite(rmse) && rmse > 0) {
        const above = 1 - normalCdf((rule.test.value - value) / rmse);
        p = Math.min(P_MAX, Math.max(P_MIN, Math.round((rule.test.op === 'gt' || rule.test.op === 'gte' ? above : 1 - above) * 1000) / 1000));
    }
    return {
        reality: 'surrogate', label: 'from a surrogate', from: { surrogate: s.model, problem: s.problem, run: s.run },
        held_out_error: s.held_out_error, persistence_error: s.persistence_error,
        answer: { value: Math.round(value * 1e6) / 1e6, ...(p !== undefined ? { p } : {}) },
        horizon, last, ...(p !== undefined ? { spread: { rmse, why: 'the surrogate\'s held-out RMSE at this horizon, as a normal spread' } } : {}),
        ...(choice ? { choice } : {}),
    };
}

/**
 * Which surrogate fills the slot when more than one problem predicts the series (docs/capital.md § the forecaster and
 * its scorer, "connected series"): the series' own problem (`own`), unless a problem over connected series beats both
 * it and persistence at this horizon on the same held-out windows (`compared`: surrogates.js compareOnHeldOut, whose
 * names are the problems' ids). → { problem, why, held_out: { from, windows, rmse } }, the slot's `choice`.
 */
export function chooseSurrogate(compared, own, horizon) {
    const h = compared.horizons.find(x => x.ahead === horizon);
    if (!h)
        throw Error(`the comparison has no horizon ${horizon}`);
    const fmt = v => (v === null ? 'n/a' : v.toFixed(4)), others = Object.keys(h.rmse).filter(n => n !== own && n !== 'persistence');
    const winner = others.filter(n => h.rmse[n] < h.rmse.persistence && h.rmse[n] < h.rmse[own]).sort((a, b) => h.rmse[a] - h.rmse[b])[0];
    const held_out = { from: compared.from, windows: h.n, rmse: h.rmse };
    if (winner)
        return { problem: winner, why: `${winner} beats ${own} (${fmt(h.rmse[own])}) and persistence (${fmt(h.rmse.persistence)}) at ${horizon} ahead on the same held-out windows: ${fmt(h.rmse[winner])}`, held_out };
    return { problem: own, why: `no problem over connected series beats both ${own} and persistence at ${horizon} ahead on the same held-out windows (${others.map(n => `${n} ${fmt(h.rmse[n])}`).join(', ')}; ${own} ${fmt(h.rmse[own])}, persistence ${fmt(h.rmse.persistence)})`, held_out };
}

/**
 * The scorer's whole run over an account's Drive, read through `port` (docs/capital.md § the forecaster and its scorer).
 * The same pass runs on the api worker's cron and from scripts/drive/capital-forecasts.mjs: it reads and plans, and the
 * caller writes. `port`: { list(prefix) → the full paths under it, text(path) → its text or null }; `reader`: the program
 * that runs it, named in each outcome and calibration row.
 * → { counts, log: [lines], writes: [{ path, body }] (score files, public), appends: [{ file, append, expectSize, visibility }]
 *   (under `statistics/`: the calibration rows the files do not hold; a market group's file is private when its venue's terms are) }.
 */
export async function scoreForecasts(port, { today, scoredAt, drive = 'cloud://home/user-commandagi', reader = SCORER_READER }) {
    const held = (await port.list('records/forecasts')).sort();
    const forecastFiles = [], scores = new Map(), log = [];
    for (const p of held) {
        if (FORECAST_FILE.test(p)) forecastFiles.push({ path: p, file: JSON.parse(await port.text(p)) });
        else if (SCORE_FILE.test(p)) scores.set(p, JSON.parse(await port.text(p)));
    }
    // Every file a rule names, read once.
    const needed = new Set();
    for (const { file } of forecastFiles) for (const f of file.records) for (const p of [...(f.rule.kind === 'series' ? [f.rule.file] : f.rule.files), ...(f.market ? [f.market.file] : [])]) needed.add(p);
    const bodies = new Map();
    for (const p of needed) bodies.set(p, await port.text(p));
    const sealed = new Map();
    for (const { path, file } of forecastFiles) sealed.set(path, await sealedTimes(file, await port.text(sealPathOf(path))));
    // How far each faucet was read, by its keeper's log: a read that found no record of a month is the answer "none".
    const reads = new Map();
    for (const p of await port.list('events/keepers'))
        for (const l of String((await port.text(p)) ?? '').split('\n').filter(Boolean)) {
            const line = JSON.parse(l);
            if (line.job === 'capital-faucets' && line.exit === 0) for (const [faucet, at] of Object.entries(line.reads ?? {})) if (at > (reads.get(faucet) ?? '')) reads.set(faucet, at);
        }
    const readThrough = path => reads.get(path.split('/')[1]) ?? null;

    const counts = { forecastFiles: forecastFiles.length, resolved: 0, awaiting: 0, unsealed: 0, void: 0, notDue: 0, written: 0, calibrationRows: 0 };
    const passes = scoreFiles(forecastFiles, { today, read: p => bodies.get(p) ?? null, readThrough, held: scores, scoredAt, sealed, reader });
    const tally = o => o.reduce((t, x) => ({ ...t, [x.state]: (t[x.state] ?? 0) + 1 }), {});
    const writes = [];
    for (const { path, file, changed } of passes) {
        const t = tally(file.outcomes), pending = forecastFiles.find(f => scorePathOf(f.path) === path).file.records.length - file.outcomes.length;
        counts.resolved += t.resolved ?? 0; counts.awaiting += t.awaiting ?? 0; counts.unsealed += t.unsealed ?? 0; counts.void += t.void ?? 0; counts.notDue += pending;
        log.push(`${path}: ${t.resolved ?? 0} resolved, ${t.awaiting ?? 0} awaiting data, ${t.unsealed ?? 0} unsealed, ${t.void ?? 0} void, ${pending} not due`);
        for (const o of file.outcomes.filter(x => x.state === 'resolved')) log.push(`  ${o.key}: ${o.observed.quantity} → ${JSON.stringify(o.score)}${o.surrogate ? ` surrogate ${JSON.stringify(o.surrogate.score)}` : ''}`);
        for (const o of file.outcomes.filter(x => x.state !== 'resolved')) log.push(`  ${o.key}: ${o.state}: ${o.why}`);
        if (changed) writes.push({ path, body: `${JSON.stringify(file, null, 1)}\n` });
        else log.push('  = unchanged');
    }
    // The markets' expectations, scored from their files: nothing is written but the calibration rows.
    const markets = [];
    for (const p of (await port.list(`statistics/${EXPECTED_TOPIC}`)).filter(f => f.endsWith('.csv')).sort())
        markets.push(...marketOutcomes(csvObjects((await port.text(p)) ?? ''), { file: p.replace(/^statistics\//, '') }));
    const mtally = tally(markets);
    counts.marketsResolved = mtally.resolved ?? 0; counts.marketsAwaiting = mtally.awaiting ?? 0; counts.marketsVoid = mtally.void ?? 0;
    if (markets.length) log.push(`statistics/${EXPECTED_TOPIC}/: ${markets.length} market(s), ${counts.marketsResolved} resolved, ${counts.marketsAwaiting} awaiting settlement, ${counts.marketsVoid} void`);
    for (const o of markets.filter(x => x.state === 'resolved')) log.push(`  ${o.key}: ${o.expectation.p} as of ${o.expectation.as_of} → ${o.observed.result} ${JSON.stringify(o.score)}`);
    for (const o of markets.filter(x => x.state === 'void')) log.push(`  ${o.key}: void: ${o.why}`);
    // A market group's file is private unless every venue in it lets its prices, and what is derived from them, be passed on.
    const venuePublic = venue => (TERMS[venue]?.redistribute ?? 'no') !== 'no';
    const outcomes = [...passes.flatMap(p => p.file.outcomes), ...markets];
    // A row's evidence is the sha256 of its outcomes' keys and scores; the hash is async, so it is put in after the grouping.
    const rows = calibrationRows(outcomes, { observedAt: scoredAt, reader, evidenceOf: g => ({ source: g.by === 'market' ? `${drive}/statistics/${EXPECTED_TOPIC}/` : `${drive}/records/forecasts/scores/`, evidence: 'sha256:' }) });
    const appends = [];
    for (const [file, list] of rows) {
        for (const row of list) row.evidence = `sha256:${hex(await sha256(JSON.stringify(outcomes.filter(o => row.dimensions.forecasts.includes(o.key)).map(o => [o.key, o.score, o.surrogate?.score ?? null]))))}`;
        const before = (await port.text(`statistics/${file}`)) ?? '';
        const { text: after, added } = appendValues(before, list);
        if (!added) { log.push(`= statistics/${file}: no new row`); continue; }
        const visibility = list.every(r => !r.subject.startsWith('market:') || venuePublic(r.subject.slice('market:'.length))) ? 'public' : 'private';
        appends.push({ file, append: after.slice(before.length), expectSize: new TextEncoder().encode(before).byteLength, visibility });
        counts.calibrationRows += added;
    }
    if (!rows.size) log.push('no outcome resolved yet: no calibration row');
    return { counts, log, writes, appends };
}
