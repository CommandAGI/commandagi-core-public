/**
 * A SEMANTIC DIFF OF A FLOW, A SYSTEM, REQUIREMENTS OR AN INTERFACE (docs/engineering.md § what changed between two
 * versions). These documents declare records with an id (a flow's steps, tools and measurements; a system's budgets,
 * rails, loads and modes; a requirement; an interface's sides and holes) and a step's parameters by name. A change
 * is said by the record it touches: `step etch_marks: param gases SF6 / O2 → CF4 / O2; param time_s 60 → 150 s;
 * minutes 31 → 32`, never by the line of code. A flow also says what the change does to its roll-up (labour, minutes,
 * tool visits).
 *
 *   documentDiff(a, b)      `a`, `b`: what the two versions declare ({ format, document }) → the diff (JSON)
 *   documentDiffLines(diff) → the lines a person reads
 *
 * Records are matched by `id` (a parameter by `name`, a step's visit by its `tool`); a list of plain values (a requirement's `verifiedBy`) by its
 * values (a list of numbers, a point, is one value). Pure: no DOM, no network, no files.
 */
import { rollUpFlow } from './flows.js';

export const DOCUMENT_FORMATS = Object.freeze(['flow', 'system', 'requirements', 'interface']);
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const keyOf = x => x && typeof x === 'object' && !Array.isArray(x) ? (typeof x.id === 'string' ? x.id : typeof x.name === 'string' ? x.name : typeof x.tool === 'string' ? x.tool : null) : null;
const keyed = list => Array.isArray(list) && list.length > 0 && list.every(x => keyOf(x) !== null) && new Set(list.map(keyOf)).size === list.length;
const isRecord = x => x && typeof x === 'object' && !Array.isArray(x);
/** The word for one member of a list: `steps` → `step`, `measures` → `measure`, `requirements` → `requirement`. */
export const singular = k => k.endsWith('ies') ? `${k.slice(0, -3)}y` : k.endsWith('s') ? k.slice(0, -1) : k;

/**
 * The changes of two values at one place → [{ path, from, to }] for scalars and lists of values, and
 * { list, key, how: 'added' | 'removed', value } or { list, key, how: 'changed', changes } for keyed records.
 */
function changesOf(a, b) {
    const out = [];
    for (const k of [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])]) {
        if (k === 'id')
            continue;
        let x = a?.[k], y = b?.[k];
        if (same(x, y))
            continue;
        if ((keyed(x) || x === undefined || (Array.isArray(x) && !x.length)) && (keyed(y) || y === undefined || (Array.isArray(y) && !y.length)) && (keyed(x) || keyed(y))) {
            out.push(...listChanges(k, x ?? [], y ?? []));
            continue;
        }
        if (isRecord(x) && isRecord(y)) {
            for (const c of changesOf(x, y))
                out.push(c.path ? { ...c, path: `${k}.${c.path}` } : c);
            continue;
        }
        // A list of names (refs, ids) is a set, and one name where the other version has a list is a list of one; a
        // list of numbers is one value (a point, a size).
        if (typeof x === 'string' && Array.isArray(y))
            x = [x];
        if (typeof y === 'string' && Array.isArray(x))
            y = [y];
        if ((Array.isArray(x) || Array.isArray(y)) && [...(x ?? []), ...(y ?? [])].every(v => typeof v === 'string') && [x, y].every(v => v === undefined || Array.isArray(v))) {
            x ??= [];
            y ??= [];
            const added = y.filter(v => !x.some(w => same(v, w))), removed = x.filter(v => !y.some(w => same(v, w)));
            out.push({ path: k, ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}), ...(!added.length && !removed.length ? { from: x, to: y } : {}) });
            continue;
        }
        out.push({ path: k, from: x, to: y });
    }
    return out;
}

/** The changes of two keyed lists (`list`: the field's name): records added, removed, and changed. */
function listChanges(list, a, b) {
    const ka = new Map(a.map(x => [keyOf(x), x])), kb = new Map(b.map(x => [keyOf(x), x]));
    const out = [];
    for (const [key, x] of ka)
        if (!kb.has(key))
            out.push({ list, key, how: 'removed', value: x });
    for (const [key, y] of kb) {
        if (!ka.has(key))
            out.push({ list, key, how: 'added', value: y });
        else if (!same(ka.get(key), y))
            out.push({ list, key, how: 'changed', changes: changesOf(ka.get(key), y), unit: y.unit });
    }
    // The order of a list is part of what it says only for a flow's steps (their order): a step that moved is named.
    if (list === 'steps') {
        const order = xs => xs.map(keyOf).filter(k => ka.has(k) && kb.has(k));
        const oa = order(a), ob = order(b);
        if (!same(oa, ob))
            out.push({ path: 'steps', reordered: { from: oa, to: ob } });
    }
    return out;
}

/** A flow's roll-up before and after, where it moved: { minutes, setupMinutes, steps, cost, toolVisits }. */
function rollupChanges(a, b) {
    const ra = rollUpFlow(a ?? {}), rb = rollUpFlow(b ?? {});
    const out = {};
    for (const k of ['steps', 'minutes', 'setupMinutes'])
        if (ra[k] !== rb[k])
            out[k] = { from: ra[k], to: rb[k] };
    const cost = {};
    for (const c of new Set([...Object.keys(ra.cost), ...Object.keys(rb.cost)]))
        if (ra.cost[c] !== rb.cost[c])
            cost[c] = { from: ra.cost[c] ?? 0, to: rb.cost[c] ?? 0 };
    if (Object.keys(cost).length)
        out.cost = cost;
    const va = new Map(ra.toolVisits.map(v => [v.tool, v])), vb = new Map(rb.toolVisits.map(v => [v.tool, v]));
    const visits = [];
    for (const t of new Set([...va.keys(), ...vb.keys()])) {
        const x = va.get(t), y = vb.get(t);
        if (x?.visits !== y?.visits || x?.minutes !== y?.minutes)
            visits.push({ tool: t, visits: { from: x?.visits ?? 0, to: y?.visits ?? 0 }, minutes: { from: x?.minutes ?? 0, to: y?.minutes ?? 0 } });
    }
    if (visits.length)
        out.toolVisits = visits;
    return out;
}

/**
 * The diff of two versions of one document. `a`, `b`: { format, document } as the code declares it. → { kind (the
 * format), same, changes, rollup? (a flow's) }. Throws when the two are not of one format.
 */
export function documentDiff(a, b) {
    if (!DOCUMENT_FORMATS.includes(a?.format) || a?.format !== b?.format)
        throw Error(`the two versions are not one kind of document: ${a?.format ?? 'nothing'} and ${b?.format ?? 'nothing'}`);
    const changes = changesOf(a.document ?? {}, b.document ?? {});
    const rollup = a.format === 'flow' ? rollupChanges(a.document, b.document) : null;
    return { kind: a.format, same: !changes.length, changes, ...(rollup && Object.keys(rollup).length ? { rollup } : {}) };
}

const show = v => v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v);
const withUnit = (v, unit) => `${show(v)}${unit && v !== undefined ? ` ${unit}` : ''}`;

/** One record as a few words: what it is and, for a step, its tool and time. */
function brief(list, key, x) {
    const facts = [x.tool && `tool ${x.tool}`, x.minutes !== undefined && `${x.minutes} min`, x.value !== undefined && withUnit(x.value, x.unit), x.limit !== undefined && `limit ${withUnit(x.limit, x.unit)}`, typeof x.text === 'string' && x.text].filter(Boolean);
    return `${singular(list)} ${key} added${facts.length ? ` (${facts.join(', ')})` : ''}`;
}

/** The fragments of one record's changes: `minutes 31 → 32`, `param gases SF6 / O2 → CF4 / O2`. */
function fragments(changes) {
    const out = [];
    for (const c of changes) {
        if (c.reordered)
            continue;
        if (c.list) {
            const what = `${singular(c.list)} ${c.key}`;
            if (c.how === 'added')
                out.push(brief(c.list, c.key, c.value));
            else if (c.how === 'removed')
                out.push(`${what} removed`);
            else {
                const only = c.changes.length === 1 && c.changes[0].path === 'value' ? c.changes[0] : null;
                out.push(only ? `${what} ${show(only.from)} → ${withUnit(only.to, typeof c.unit === 'string' ? c.unit : undefined)}` : `${what}: ${fragments(c.changes).join(', ')}`);
            }
            continue;
        }
        if (c.added || c.removed)
            out.push([c.added && `${c.path} + ${c.added.map(show).join(', ')}`, c.removed && `${c.path} − ${c.removed.map(show).join(', ')}`].filter(Boolean).join('; '));
        else
            out.push(`${c.path} ${show(c.from)} → ${show(c.to)}`);
    }
    return out;
}

/** The fields of one changed record as one text of data (`minutes 31 → 32; param gases SF6 / O2 → CF4 / O2`). */
export const changeFields = changes => fragments(changes).join('; ');

/** The diff as the lines a person reads: one line per record that changed, then a flow's roll-up. */
export function documentDiffLines(d) {
    const lines = [];
    for (const c of d.changes) {
        if (c.reordered) {
            lines.push(`steps reordered: ${c.reordered.to.join(', ')}`);
            continue;
        }
        if (!c.list) {
            lines.push(...fragments([c]));
            continue;
        }
        const what = `${singular(c.list)} ${c.key}`;
        if (c.how === 'added')
            lines.push(brief(c.list, c.key, c.value));
        else if (c.how === 'removed')
            lines.push(`${what} removed`);
        else
            lines.push(`${what}: ${fragments(c.changes).join('; ')}`);
    }
    const r = d.rollup;
    if (r) {
        const parts = [
            r.steps && `steps ${r.steps.from} → ${r.steps.to}`,
            r.minutes && `time ${r.minutes.from} → ${r.minutes.to} min`,
            r.setupMinutes && `setup ${r.setupMinutes.from} → ${r.setupMinutes.to} min`,
            ...Object.entries(r.cost ?? {}).map(([c, v]) => `labour ${v.from} → ${v.to} ${c}`),
        ].filter(Boolean);
        if (parts.length)
            lines.push(`roll-up: ${parts.join('; ')}`);
        for (const v of r.toolVisits ?? [])
            lines.push(`tool ${v.tool}: ${v.visits.from !== v.visits.to ? `visits ${v.visits.from} → ${v.visits.to}; ` : ''}${v.minutes.from} → ${v.minutes.to} min`);
    }
    return lines.length ? lines : ['no semantic change'];
}
