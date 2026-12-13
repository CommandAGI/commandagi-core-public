/**
 * `consolidate`: observations into events (docs/mirrors.md § 1, docs/records.md § 6.1). Every record a source makes is
 * an observation from one vantage by one way of reading; five vantages that saw one promotion, or a notification mail
 * and the API that both showed one message, are several observations of one event. This operator groups them by the
 * class's `identity` (schemas/*.js: rules of data fields, best first; `<field>@1m` compares a time to the minute) and
 * makes one event record per group, in the observations' class.
 *
 * - An observation joins the group that any of its complete rules already names; else it starts one. So a mail without
 *   a message id joins the API's observation of the same message by conversation and minute.
 * - The event's data is the fullest observation's: a whole message replaces an excerpt (`excerpt: false` over `true`),
 *   and a field one observation leaves null another fills.
 * - The event is made when its group starts (key `event:<identity>`) and again each time an observer it had not seen
 *   joins (`event:<identity>:o<n>`, n observers): an event seen from more places is a new statement, never an
 *   overwrite.
 * - Its assertion follows docs/records.md § 3.3: `verified` only when observations from two holders agree (two ways of
 *   reading one platform are one source); else what the observations say.
 * - An observer is the record's vantage, else its adapter and path (`provenance.vantage`, `source`, `via`).
 * - It takes any ports a derive names: each is a feed of observations (a script's own records, a feed it shares).
 *
 * **Stages** (`stages: [{ stage, when, at? }]`, `subject`): a lifecycle. Each observation that satisfies a stage's
 * `when` (predicate.js) is an observation of the event "<subject> reached <stage>" (`derived.stage`). So an exploit's
 * NVD record, its KEV entry and an advisory each say which of disclosed → patched → exploited → KEV → in campaigns they
 * show, and those events are consolidated across them as any other. A stage's time is the data path `at` names (KEV's
 * `added`), else the observation's; an event keeps the earliest, and an observation that moves it earlier is a new
 * event (`:<digits of the time>` after its key) even from an observer already counted. `subject` names the thing
 * (absent: the record's `about`). A stage may be listed more than once (one `when` and `at` per kind of evidence); `step` is the place of its
 * first listing, so the stages read in order.
 */
import { assertionOf } from '../quality.js';
import { schemaOf } from '../schemas.js';
import { DATA_PATH, valueAt, whenHolds, whenProblems } from '../predicate.js';
import { atMs, entryOf, hashKeys, holderOf, output } from './common.js';

/** The groups a derive keeps; the oldest by `at` goes first. */
const KEEP = 1000;
/** The observations one group remembers; more are counted in its event's lineage. */
const GROUP_ENTRIES = 32;
/** A stage's name. */
const STAGE_WORD = /^[a-z][a-z0-9-]{0,39}$/;

/** A field's value as an identity compares it: `<name>@1m` floors a time to its minute. */
function valueOf(data, field) {
    const [name, unit] = field.split('@');
    const v = data?.[name];
    if (v === null || v === undefined || v === '') return null;
    if (unit === '1m') {
        const ms = Date.parse(v);
        return Number.isFinite(ms) ? new Date(Math.floor(ms / 60000) * 60000).toISOString() : null;
    }
    return String(v);
}

/** The identity keys of a record, one per complete rule, best first; a class without rules is its own key. */
export function identitiesOf(record) {
    const rules = schemaOf(record.class)?.identity ?? [];
    const out = [];
    for (const [i, rule] of rules.entries()) {
        const values = rule.map(f => valueOf(record.data, f));
        if (values.every(v => v !== null)) out.push(`${record.class}#${i}:${values.join('|')}`);
    }
    return out.length ? out : [`${record.class}#key:${record.key}`];
}

/** Who saw it: the vantage, else the adapter and the path it read by. */
const observerOf = record => {
    const p = record.provenance ?? {};
    return p.vantage ?? `${p.source ?? record.key}${p.via ? `@${p.via}` : ''}`;
};

/** A readable key part of an identity, or its hash when it is long. */
const keyPart = identity => (identity.length <= 160 ? identity.replace(/^[^#]+#\d+:/, '') : hashKeys([identity]));

/** The fuller of two data: a whole message over an excerpt, and each null filled from the other. */
function merged(held, next) {
    const base = held.excerpt === true && next.excerpt === false ? next : held;
    const other = base === held ? next : held;
    const out = { ...base };
    for (const [k, v] of Object.entries(other)) if ((out[k] === null || out[k] === undefined) && v !== null && v !== undefined) out[k] = v;
    return out;
}

/** A time as an event keeps it (ISO, UTC): a day is its start; null when it is no time. */
function timeOf(v) {
    if (typeof v !== 'string') return null;
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v;
    return Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : null;
}

/** The stage observations a record makes: one per stage whose `when` it satisfies (the first listing that holds). */
function stagesOf(record, params) {
    const subject = params.subject ?? record.about ?? null;
    if (!subject) return [];
    const out = [];
    const taken = new Set();
    for (const s of params.stages) {
        if (taken.has(s.stage) || !whenHolds(s.when ?? null, record)) continue;
        taken.add(s.stage);
        out.push({
            key: `${record.key}#${s.stage}`,
            class: 'derived.stage',
            at: (s.at ? timeOf(valueAt(record, s.at)) : null) ?? timeOf(record.at) ?? record.at,
            about: subject,
            title: `${subject}: ${s.stage}`,
            data: { subject, stage: s.stage, step: params.stages.findIndex(x => x.stage === s.stage), evidence: record.class },
        });
    }
    return out;
}

/** Fold one observation into its group; answers the event record it makes, or null. */
function fold(state, record, entry, observer, params) {
    const ids = identitiesOf(record);
    let group = state.groups.find(g => g.ids.some(id => ids.includes(id)));
    if (group && group.keys.includes(record.key)) return null;
    if (!group) {
        group = { ids: [...ids], keys: [], observers: [], entries: [], counted: 0, data: record.data, at: record.at, about: record.about ?? null, cls: record.class, title: record.title, key: keyPart(ids[0]) };
        state.groups.push(group);
        state.groups.sort((a, b) => atMs(a.at) - atMs(b.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        const keep = params.keep ?? KEEP;
        if (state.groups.length > keep) state.groups.splice(0, state.groups.length - keep);
    }
    else {
        for (const id of ids) if (!group.ids.includes(id)) group.ids.push(id);
        group.data = merged(group.data, record.data);
        if (record.data?.excerpt === false) group.title = record.title;
        // A stage is reached when it was first seen to be.
        if (params.stages && atMs(record.at) < atMs(group.at)) group.at = record.at;
    }
    group.keys.push(record.key);
    if (group.keys.length > GROUP_ENTRIES) group.keys.shift();
    if (group.entries.length < GROUP_ENTRIES) group.entries.push(entry);
    else group.counted++;
    const seen = group.observers.includes(observer);
    if (!seen) group.observers.push(observer);
    // A known observer that saw it again adds nothing to the statement, unless it shows a stage was reached earlier.
    const earlier = !!params.stages && group.said !== undefined && group.at !== group.said;
    if (seen && !earlier) return null;
    if (params.stages) group.said = group.at;
    const n = group.observers.length;
    const assertion = assertionOf(group.entries.map(e => ({ holder: holderOf(e), assertion: e.assertion })), { agree: true });
    const base = n === 1 ? `event:${group.key}` : `event:${group.key}:o${n}`;
    const made = output({
        key: seen ? `${base}:${group.at.replace(/[^0-9]/g, '')}` : base,
        cls: group.cls,
        at: group.at,
        about: group.about,
        title: group.title,
        data: group.data,
        entries: group.entries,
        ...(assertion && schemaOf(group.cls)?.quality?.assertion ? { assertion } : {}),
    });
    if (group.counted) made.inputsOmitted = (made.inputsOmitted ?? 0) + group.counted;
    return made;
}

export default {
    id: 'consolidate',
    describe: 'Observations of one event (from several vantages or ways of reading) grouped into one event record by its class\'s identity; with stages, the lifecycle stages a thing reached',
    inputs: { '*': '*' },
    params: { keep: 'integer?', stages: 'array?', subject: 'string?' },
    output: ['*'],
    propagation: 'exact',
    check(params) {
        const out = [];
        if (params.subject !== undefined && params.subject !== null && !params.stages) out.push('subject names the thing of a lifecycle: it goes with stages');
        if (params.stages === undefined || params.stages === null) return out;
        if (!params.stages.length || params.stages.length > 32) out.push('stages lists one to 32 stages');
        for (const [i, s] of params.stages.entries()) {
            if (s === null || typeof s !== 'object' || Array.isArray(s)) { out.push(`stages[${i}] is { stage, when, at? }`); continue; }
            for (const k of Object.keys(s)) if (!['stage', 'when', 'at'].includes(k)) out.push(`stages[${i}] says stage, when and at, not ${k}`);
            if (!STAGE_WORD.test(s.stage ?? '')) out.push(`stages[${i}].stage is a word (disclosed, in-campaigns), not ${JSON.stringify(s.stage)}`);
            if (s.at !== undefined && (typeof s.at !== 'string' || !DATA_PATH.test(s.at))) out.push(`stages[${i}].at is a data path (data.added), not ${JSON.stringify(s.at)}`);
            out.push(...whenProblems(s.when ?? null).map(p => `stages[${i}].${p}`));
        }
        return out;
    },
    init: () => ({ groups: [] }),
    step(state, input, params = {}) {
        const { record } = input;
        if (record.data === undefined) return { state, out: [] };
        const entry = entryOf(input);
        const observer = observerOf(record);
        const out = [];
        for (const o of params.stages ? stagesOf(record, params) : [record]) {
            const made = fold(state, o, entry, observer, params);
            if (made) out.push(made);
        }
        return { state, out };
    },
};
