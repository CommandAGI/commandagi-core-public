// Augury's forecast stream (docs/forecasts.md, docs/research/forecasting.md). Pure: no DOM, network or clock.
//
// A forecast is a `note` record of a stream carrying `forecast`; its outcome is a later `note` carrying `outcome`.
// Nothing is signed here: the stream's seals sign the lines (seals.js) and a seal's hash is anchored (anchors.js,
// docs/integrity.md § time, "not after"). This module reads a stream's text, the seals' verdict and the anchors' times,
// and says which forecasts count in a track record and how they score. A forecast that cannot be shown to predate its
// outcome is listed and never scored.
import { parseRecords } from './streams.js';
import { verifySeals } from './seals.js';
import { verifyAnchor } from './anchors.js';

/** The least and the most a probability may be. The log score of 0 or 1 would be infinite, so a forecaster is never certain. */
export const P_MIN = 0.001;
export const P_MAX = 0.999;
export const OUTCOMES = ['yes', 'no', 'void'];
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
const text = (x, max) => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const only = (o, keys, what) => {
    const extra = Object.keys(o).filter(k => !keys.includes(k));
    if (extra.length)
        throw Error(`${what}: unknown field ${extra.join(', ')}`);
};

/** The comparisons a check may make between the value its source answers and its own value. */
export const CHECK_OPS = ['<', '<=', '>', '>=', '==', '!='];
/**
 * A check: the rule in a form a program resolves. At the forecast's `closes` (or later), read `source` (an https URL
 * that answers JSON), take the value at `read` (a JSON pointer, RFC 6901) and compare it with `value` by `op`: true is
 * yes, false is no. The words of `rule` say the same for people; the check is what a program runs.
 */
export function validateCheck(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c))
        throw Error('a check is an object');
    only(c, ['source', 'read', 'op', 'value'], 'check');
    let url = null;
    try {
        url = new URL(c.source);
    }
    catch { /* not a URL: refused below */ }
    if (url?.protocol !== 'https:' || c.source.length > 2000)
        throw Error('check.source is the https URL of a JSON answer');
    if (typeof c.read !== 'string' || !(c.read === '' || c.read.startsWith('/')) || c.read.length > 500)
        throw Error('check.read is a JSON pointer (RFC 6901): "" or a path that starts with /');
    if (!CHECK_OPS.includes(c.op))
        throw Error(`check.op is one of ${CHECK_OPS.join(' ')}`);
    if (!['number', 'string', 'boolean'].includes(typeof c.value) || (typeof c.value === 'number' && !Number.isFinite(c.value)))
        throw Error('check.value is a number, a string or a boolean');
    if (typeof c.value !== 'number' && !['==', '!='].includes(c.op))
        throw Error('check.op compares a string or a boolean only with == or !=');
    return c;
}

/** The value at a JSON pointer (RFC 6901) in a parsed JSON document. → { found, value } */
export function jsonPointer(doc, pointer) {
    if (pointer === '')
        return { found: true, value: doc };
    let at = doc;
    for (const raw of pointer.slice(1).split('/')) {
        const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
        if (Array.isArray(at) ? !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= at.length : !(at && typeof at === 'object' && Object.hasOwn(at, key)))
            return { found: false };
        at = at[Array.isArray(at) ? Number(key) : key];
    }
    return { found: true, value: at };
}

const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?$/;
/**
 * What a check says of a source's answer (`doc`, parsed JSON). A number compares with a number, or with a string that
 * is a decimal number (APIs often send amounts as strings). → { result: yes | no, value } or { result: void, why }:
 * the pointer finds nothing, or the value is of another kind than the check's.
 */
export function checkResult(check, doc) {
    const c = validateCheck(check);
    const got = jsonPointer(doc, c.read);
    if (!got.found)
        return { result: 'void', why: `the answer has nothing at ${c.read}` };
    let v = got.value;
    if (typeof c.value === 'number' && typeof v === 'string' && DECIMAL.test(v.trim()))
        v = Number(v.trim());
    if (typeof v !== typeof c.value)
        return { result: 'void', why: `the value at ${c.read} is ${v === null ? 'null' : typeof v}, not a ${typeof c.value}` };
    const yes = { '<': v < c.value, '<=': v <= c.value, '>': v > c.value, '>=': v >= c.value, '==': v === c.value, '!=': v !== c.value }[c.op];
    return { result: yes ? 'yes' : 'no', value: v };
}

/**
 * A forecast: a probability that a yes/no question resolves yes, by a rule written before the outcome.
 * `basis` lists the records it rests on (refs, docs/addresses.md); `closes` is when the question resolves at the latest;
 * `check` is the rule as a program runs it (validateCheck).
 */
export function validateForecast(f) {
    if (!f || typeof f !== 'object' || Array.isArray(f))
        throw Error('a forecast is an object');
    only(f, ['id', 'question', 'rule', 'p', 'closes', 'basis', 'by', 'check'], 'forecast');
    if (!ID.test(f.id ?? ''))
        throw Error('forecast id is lowercase words joined by hyphens');
    if (!text(f.question, 500))
        throw Error('a forecast needs a question');
    if (!text(f.rule, 2000))
        throw Error('a forecast needs a resolution rule: what counts as yes, what as no, and who says');
    if (typeof f.p !== 'number' || !(f.p >= P_MIN && f.p <= P_MAX))
        throw Error(`probability p is a number from ${P_MIN} to ${P_MAX}`);
    if (!time(f.closes))
        throw Error('a forecast needs closes, the time the question resolves at the latest');
    if (f.basis !== undefined && !(Array.isArray(f.basis) && f.basis.every(r => text(r, 1000))))
        throw Error('basis is a list of refs');
    if (f.by !== undefined && !text(f.by, 200))
        throw Error('by names the forecaster');
    if (f.check !== undefined)
        validateCheck(f.check);
    return f;
}

/** An outcome: what the question resolved to, when that was known, and the record that shows it. `void`: it cannot resolve. */
export function validateOutcome(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o))
        throw Error('an outcome is an object');
    only(o, ['forecast', 'result', 'at', 'basis'], 'outcome');
    if (!ID.test(o.forecast ?? ''))
        throw Error('an outcome names its forecast');
    if (!OUTCOMES.includes(o.result))
        throw Error(`result is one of ${OUTCOMES.join(', ')}`);
    if (!time(o.at))
        throw Error('an outcome needs at, the time the result was known');
    if (o.basis !== undefined && !(Array.isArray(o.basis) && o.basis.every(r => text(r, 1000))))
        throw Error('basis is a list of refs');
    return o;
}

/**
 * The stream a run carries a forecast track record on (`streams/forecasts@<replica>/records.jsonl`): the run's own
 * stream, as its conversation is (`runs.js` CHAT). It belongs to a thread run — Augury's executive thread holds the
 * questions, and this stream holds every forecast and outcome. An out channel: a note is said, never read back as a
 * command.
 */
export const FORECASTS = Object.freeze({ id: 'forecasts', dir: 'out', medium: 'records', format: 'forecast' });

const note = (r, key, validate) => ({ t: r.t, seq: r.seq, src: r.src ?? 'operator', kind: 'note', [key]: validate(r[key]) });
/** The stream record of a forecast (append it with appendRecord; the host seals the stream). */
export const forecastRecord = ({ t, seq, src = 'operator', ...forecast }) => note({ t, seq, src, forecast }, 'forecast', validateForecast);
export const outcomeRecord = ({ t, seq, src = 'operator', ...outcome }) => note({ t, seq, src, outcome }, 'outcome', validateOutcome);

/** The log score of a probability p of yes against what happened (natural log; 0 is perfect, lower is worse, so negated: a loss). */
export const logLoss = (p, yes) => -Math.log(yes ? p : 1 - p);
export const brier = (p, yes) => (p - (yes ? 1 : 0)) ** 2;

/**
 * Reads a forecast stream. `seals` is verifySeals(text); `anchored` maps a seal's hash to the time its anchor proves
 * (verifyAnchor's `time`), for the seals that were anchored and checked.
 *
 * A forecast has a standing:
 *   open       no outcome yet
 *   void       its outcome says it cannot resolve; it is not scored
 *   scored     committed before its outcome: its line is under a valid seal, that seal is anchored, and the anchor's time
 *              is before the time the result was known (outcome.at), which is after the forecast's own time
 *   unproven   an outcome exists but nothing shows the forecast predates it (no valid seal, no anchor, or an anchor
 *              later than the outcome); listed in the record, never scored
 * Problems are never repaired: a duplicate id keeps the first forecast; an outcome with no forecast, or two outcomes
 * for one forecast, is a problem and the first outcome counts.
 * → { forecasts: [{ id, seq, t, p, question, closes, standing, why?, result?, sealSeq?, anchoredAt? }], problems: [string] }
 */
export function readTrack(streamText, { seals, anchored = new Map() }) {
    const problems = [], byId = new Map(), outcomes = new Map();
    const parsed = parseRecords(streamText);
    for (const p of parsed.problems)
        problems.push(`line ${p.line}: ${p.message}`);
    for (const rec of parsed.records) {
        try {
            if (rec.forecast !== undefined) {
                const f = validateForecast(rec.forecast);
                if (byId.has(f.id))
                    problems.push(`forecast ${f.id}: seq ${rec.seq} repeats it; the first one counts`);
                else if (Date.parse(rec.t) >= Date.parse(f.closes))
                    problems.push(`forecast ${f.id}: written at ${rec.t}, not before it closes (${f.closes}); it is not recorded`);
                else
                    byId.set(f.id, { ...f, seq: rec.seq, t: rec.t });
            }
            else if (rec.outcome !== undefined) {
                const o = validateOutcome(rec.outcome);
                if (outcomes.has(o.forecast))
                    problems.push(`forecast ${o.forecast}: a second outcome at seq ${rec.seq}; the first one counts`);
                else
                    outcomes.set(o.forecast, { ...o, seq: rec.seq, t: rec.t });
            }
        }
        catch (e) {
            problems.push(`seq ${rec.seq}: ${e.message}`);
        }
    }
    for (const id of outcomes.keys())
        if (!byId.has(id))
            problems.push(`outcome for ${id}: there is no such forecast`);
    const sealOf = seq => {
        const at = seals.covered.get(seq);
        return at === undefined ? null : seals.seals.find(s => s.seq === at && s.valid) ?? null;
    };
    const forecasts = [...byId.values()].map(f => {
        const o = outcomes.get(f.id);
        const out = { id: f.id, seq: f.seq, t: f.t, p: f.p, question: f.question, rule: f.rule, closes: f.closes, ...(f.check ? { check: f.check } : {}), ...(f.basis ? { basis: f.basis } : {}), ...(f.by ? { by: f.by } : {}) };
        const seal = sealOf(f.seq);
        if (seal)
            out.sealSeq = seal.seq;
        const at = seal ? anchored.get(seal.hash) : undefined;
        if (at !== undefined)
            out.anchoredAt = at;
        if (!o)
            return { ...out, standing: 'open' };
        if (o.seq < f.seq)
            return { ...out, standing: 'unproven', why: 'the outcome is written before the forecast' };
        if (o.result === 'void')
            return { ...out, standing: 'void', result: 'void' };
        const why = !seal ? 'no valid seal covers the forecast'
            : at === undefined ? 'its seal is not anchored'
                : !(Date.parse(at) < Date.parse(o.at)) ? `its anchor (${at}) is not before the result was known (${o.at})`
                    : !(Date.parse(f.t) < Date.parse(o.at)) ? 'the forecast is not before the result was known'
                        : null;
        return why ? { ...out, standing: 'unproven', why, result: o.result } : { ...out, standing: 'scored', result: o.result };
    });
    return { forecasts, problems };
}

/**
 * The scores of a track record, over the scored forecasts only (every resolved one, the wrong ones too), and its
 * calibration table: forecasts grouped by the tenth their probability is in, with the share that came true.
 * → { n, brier, logLoss, baseline, calibration: [{ from, to, n, meanP, hitRate }] }
 * `baseline` is the Brier score of always saying 0.5 (0.25), the line a forecaster must beat.
 */
export function scoreTrack(forecasts, { bins = 10 } = {}) {
    const scored = forecasts.filter(f => f.standing === 'scored');
    const n = scored.length;
    const table = Array.from({ length: bins }, (_, i) => ({ from: i / bins, to: (i + 1) / bins, n: 0, meanP: null, hitRate: null, p: 0, hits: 0 }));
    for (const f of scored) {
        const b = table[Math.min(bins - 1, Math.floor(f.p * bins))];
        b.n++;
        b.p += f.p;
        b.hits += f.result === 'yes' ? 1 : 0;
    }
    const mean = fn => (n ? scored.reduce((s, f) => s + fn(f.p, f.result === 'yes'), 0) / n : null);
    return {
        n,
        brier: mean(brier),
        logLoss: mean(logLoss),
        baseline: 0.25,
        calibration: table.map(({ p, hits, ...b }) => ({ ...b, meanP: b.n ? p / b.n : null, hitRate: b.n ? hits / b.n : null })),
    };
}

/**
 * A stream's track record with its proofs (docs/forecasts.md § the track record with its proofs): verify the seals,
 * fetch each valid seal's anchor proof (`proof(hash)` → the proof route's answer, or null when the platform holds no
 * such seal), check it with `verifyAnchor` (`transaction` reads the chain; without it nothing is checked against a
 * chain), then read and score the track. Only an anchor checked on a chain with no problem gives a seal its time: a
 * seal that is only in the contract log is listed with that verdict, and the forecasts it covers are not scored, since
 * the log's time rests on the platform's word.
 * → { forecasts, problems, seals: [{ seq, hash, valid, anchor: verifyAnchor's answer | null }], score }
 */
export async function anchoredTrack(streamText, { proof, transaction = null, registry = null, submitters = [] }) {
    const seals = await verifySeals(streamText);
    const anchored = new Map(), list = [];
    for (const s of seals.seals) {
        const p = s.valid ? await proof(s.hash) : null;
        const anchor = p ? await verifyAnchor(p, s.hash, { transaction, registry, submitters }) : null;
        if (anchor?.checked && !anchor.problems.length && anchor.tx && anchor.time)
            anchored.set(s.hash, anchor.time);
        list.push({ seq: s.seq, hash: s.hash, valid: s.valid, anchor });
    }
    const { forecasts, problems } = readTrack(streamText, { seals, anchored });
    return { forecasts, problems: [...seals.problems, ...problems], seals: list, score: scoreTrack(forecasts) };
}
