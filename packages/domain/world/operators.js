/**
 * The operators catalog (docs/records.md § 6): every operator listed once, from one file per operator in
 * ./operators/, as drivers.js lists drivers. An operator is a pure fold over records in event time:
 *
 *   { id, describe, inputs: { <port>: <class glob> } (a port ending in `?` is optional), params, output: [classes],
 *     propagation: "exact" | "first-order" | "monte-carlo" | "bounds" | "probability", lateness?,
 *     init(params, { ports }) → state, step(state, { port, record, ref }, params) → { state, out } }
 *
 * `step` makes no network call, reads no clock and keeps nothing outside `state` (JSON). `ref` is `{ thread, seq }` of
 * the record in its log. An output record carries `inputs` (`[{ thread, seq, key }]`); the runtime moves them into
 * its provenance (`{ operator, params, inputs, computedAt, reader: "operator:<id>" }`) and measures its latency.
 */
import align from './operators/align.js';
import bars from './operators/bars.js';
import catalogDiff from './operators/catalog-diff.js';
import best from './operators/best.js';
import compare from './operators/compare.js';
import consolidate from './operators/consolidate.js';
import { classMatches, whenHolds, whenProblems } from './predicate.js';
import cross from './operators/cross.js';
import diff from './operators/diff.js';
import emerging from './operators/emerging.js';
import last from './operators/last.js';
import logReturn from './operators/log-return.js';
import microprice from './operators/microprice.js';
import midpoint from './operators/midpoint.js';
import pctChange from './operators/pct-change.js';
import project from './operators/project.js';
import ratio from './operators/ratio.js';
import revision from './operators/revision.js';
import rolling from './operators/rolling.js';
import spread from './operators/spread.js';
import surprise from './operators/surprise.js';
import threshold from './operators/threshold.js';
import twap from './operators/twap.js';
import vwap from './operators/vwap.js';

const LIST = [last, consolidate, midpoint, microprice, best, vwap, twap, bars, spread, ratio, diff, pctChange, logReturn, rolling, align, surprise, revision, threshold, cross, compare, project, emerging, catalogDiff];

export const OPERATORS = Object.freeze(Object.fromEntries(LIST.map(op => [op.id, op])));

/** The operator of an id, or null. */
export const operatorById = id => (typeof id === 'string' && Object.hasOwn(OPERATORS, id) ? OPERATORS[id] : null);

/** Does an operator take any ports a derive names (its one port is named `*`)? */
export const anyPorts = op => { const k = Object.keys(op?.inputs ?? {}); return k.length === 1 && k[0] === '*'; };

/**
 * An operator's ports: `[{ name, glob, optional }]`, in its order. An operator whose one port is named `*` takes the
 * ports a derive names (`named`), each a feed of the same kind (`consolidate`: one observer's records each).
 */
export const portsOf = (op, named = []) =>
    anyPorts(op)
        ? named.map(name => ({ name, glob: op.inputs['*'], optional: false }))
        : Object.entries(op?.inputs ?? {}).map(([name, glob]) => ({ name: name.replace(/\?$/, ''), glob, optional: name.endsWith('?') }));

/** Does a class glob (`*` any run, `?` one character) match a class? One glob for every filter (predicate.js). */
export { classMatches };

const TYPES = {
    string: v => typeof v === 'string' && v.length > 0,
    number: v => typeof v === 'number' && Number.isFinite(v),
    integer: v => Number.isSafeInteger(v) && v > 0,
    boolean: v => typeof v === 'boolean',
    duration: v => typeof v === 'string' && /^\d{1,9}(ms|s|m|h|d)$/.test(v) && !/^0+(ms|s|m|h|d)$/.test(v),
    array: v => Array.isArray(v),
};

/** The param of a port's filter: `when` and the port's name (`whenA`, `whenQuotes`). */
export const whenParam = port => `when${port[0].toUpperCase()}${port.slice(1)}`;

/**
 * Every param a derive of `op` may say: the operator's own, and for each port a filter of the records it takes (a thread
 * may hold several series: SOFR beside EFFR, one FINRA facility beside another). A filter is a record predicate
 * (`predicate.js`): one condition, or a list of them, in the same language a discover's and a follow's `when`
 * are written.
 */
export function paramsOf(op, ports = []) {
    const out = { ...(op?.params ?? {}) };
    for (const p of portsOf(op, ports)) out[whenParam(p.name)] = 'when?';
    return out;
}

/**
 * Why a derive cannot run: its params do not fit the operator's (a type per name, `?` optional; or a list of the
 * values allowed, `null` among them making it optional), or its ports are not the operator's. Empty when it can.
 */
export function checkDerive(op, { params = {}, ports = [] } = {}) {
    if (!op) return ['no such operator'];
    const errors = [];
    if (params === null || typeof params !== 'object' || Array.isArray(params)) return ['params is an object'];
    const all = paramsOf(op, ports);
    for (const [name, type] of Object.entries(all)) {
        const value = params[name];
        if (Array.isArray(type)) {
            if (value === undefined || value === null ? !type.includes(null) : !type.includes(value)) errors.push(`${name} is one of ${type.filter(t => t !== null).map(t => JSON.stringify(t)).join(', ')}`);
            continue;
        }
        const optional = type.endsWith('?'), base = optional ? type.slice(0, -1) : type;
        if (value === undefined || value === null) {
            if (!optional) errors.push(`${name} is required`);
            continue;
        }
        if (base === 'when') { for (const p of whenProblems(value)) errors.push(`${name}: ${p}`); continue; }
        if (!TYPES[base](value)) errors.push(`${name} is a${/^[aeiou]/.test(base) ? 'n' : ''} ${base}`);
    }
    for (const name of Object.keys(params)) if (!Object.hasOwn(all, name)) errors.push(`${name} is not a param of ${op.id}`);
    if (anyPorts(op) && !ports.length) errors.push(`${op.id} needs at least one input port`);
    const declared = portsOf(op, ports);
    for (const p of ports) if (!declared.some(d => d.name === p)) errors.push(`${op.id} has no port ${p} (its ports: ${declared.map(d => d.name + (d.optional ? '?' : '')).join(', ')})`);
    for (const d of declared) if (!d.optional && !ports.includes(d.name)) errors.push(`${op.id} needs an input on port ${d.name}`);
    // What only the operator can read in its params (consolidate's stages).
    if (!errors.length && typeof op.check === 'function') errors.push(...op.check(params));
    return errors;
}

/** The state a derive starts from. */
export const initState = (op, params, ports) => op.init(params ?? {}, { ports: [...ports] });

/**
 * Fold one input into a derive. A record whose class the port does not take, or whose fields miss the port's filter, is
 * skipped (no output, state as it was). Answers `{ state, out }`.
 */
export function stepDerive(op, state, input, params) {
    const port = portsOf(op, [input.port]).find(p => p.name === input.port);
    if (!port || !classMatches(port.glob, input.record?.class)) return { state, out: [] };
    if (!whenHolds(params?.[whenParam(port.name)], input.record ?? {})) return { state, out: [] };
    return op.step(state, input, params ?? {});
}

/** Run an operator over a log of inputs from its start: what a replay gives. */
export function replay(op, params, ports, inputs) {
    let state = initState(op, params, ports);
    const out = [];
    for (const input of inputs) {
        const r = stepDerive(op, state, input, params);
        state = r.state;
        out.push(...r.out);
    }
    return { state, out };
}
