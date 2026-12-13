/**
 * RELATIONSHIPS (docs/outreach.md § relationships): the people and organisations an account stays connected to (event
 * partners, co-founders, advisors, investors, press, suppliers, communities …), as plain files in one folder, and the
 * cadence that says who is due a touch. Pure: the caller reads the files.
 *
 *   relationships/relationships.csv    one row an observation; a later row of the same relationship restates the fields
 *                                      it fills (status, cadence, an address …); every row says its source, way,
 *                                      reader and time. The file only grows.
 *   relationships/cards/<id>.vcf       one card a relationship (vCard 3.0), or a ref to a card elsewhere
 *   relationships/touches.jsonl        one line a touch that no outreach run records (met at an event, a call)
 *
 * A touch is also every message an outreach campaign sent to the relationship's node (`relationship:<id>`): the
 * campaign's runs are the record of it, so nothing is written twice. A message whose outcome is unknown is not a touch.
 */
import { parseDelimited } from './table.js';

export const RELATIONSHIPS_DIR = 'relationships';
export const RELATIONSHIPS_FILE = `${RELATIONSHIPS_DIR}/relationships.csv`;
export const TOUCHES_FILE = `${RELATIONSHIPS_DIR}/touches.jsonl`;
/** The campaign whose messages keep relationships warm, unless the caller names another. */
export const KEEP_IN_TOUCH = 'keep-in-touch';
/** What a relationship is to the account. One relationship may be several. */
/** `funder`: gives money that is not equity (a grant, a prize); `manufacturer`: makes what the account sells or a part of it. */
export const ROLES = Object.freeze(['event-partner', 'co-founder', 'advisor', 'investor', 'funder', 'press', 'supplier', 'manufacturer', 'service-provider', 'community', 'customer', 'peer', 'channel']);
/** `do-not-contact` is final: a later row cannot undo it (an objection is never undone). */
export const STATUSES = Object.freeze(['prospect', 'active', 'dormant', 'ended', 'do-not-contact']);
export const KINDS = Object.freeze(['organization', 'person']);
export const TOUCH_WAYS = Object.freeze(['met', 'event', 'mail', 'message', 'call', 'meeting']);
export const COLUMNS = Object.freeze(['relationship', 'card', 'name', 'kind', 'roles', 'what', 'public_page', 'email', 'email_page', 'country', 'status', 'cadence_days', 'reach', 'source', 'way', 'read_by', 'observed_at']);
const PROVENANCE = ['source', 'way', 'read_by', 'observed_at'];
const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/;
const DAY = 86_400_000;

/** The node id of a relationship in a graph and in an outreach campaign. */
export const relationshipNode = (id) => `relationship:${id}`;

/**
 * The relationships as they stand: each id's fields from its rows in order (a later non-empty field wins; `roles`
 * accumulate), with every row's provenance. → { relationships: [...], problems: [{ line, error }] }. A row without its
 * provenance, or with a value outside the vocabulary, is a problem and is left out.
 */
export function readRelationships(text) {
    const { rows } = parseDelimited(String(text ?? ''));
    const header = rows.shift() ?? [];
    const problems = [];
    const missing = COLUMNS.filter(c => !header.includes(c));
    if (missing.length) return { relationships: [], problems: [{ line: 1, error: `the header lacks ${missing.join(', ')}` }] };
    const by = new Map();
    rows.forEach((cells, i) => {
        if (!cells.some(c => c.trim())) return;
        const r = Object.fromEntries(header.map((h, j) => [h, (cells[j] ?? '').trim()]));
        const line = i + 2;
        const error = rowProblem(r);
        if (error) return problems.push({ line, error });
        const cur = by.get(r.relationship) ?? { id: r.relationship, roles: [], provenance: [] };
        if (cur.status === 'do-not-contact' && r.status && r.status !== 'do-not-contact')
            return problems.push({ line, error: `${r.relationship} is do-not-contact: a later row cannot undo it` });
        for (const c of COLUMNS) if (r[c] && !['relationship', 'roles', ...PROVENANCE].includes(c)) cur[camel(c)] = r[c];
        for (const role of split(r.roles)) if (!cur.roles.includes(role)) cur.roles.push(role);
        cur.provenance.push(Object.fromEntries(PROVENANCE.map(c => [camel(c), r[c]])));
        by.set(r.relationship, cur);
    });
    const relationships = [...by.values()].map(x => ({ ...x, cadenceDays: x.cadenceDays ? Number(x.cadenceDays) : null }));
    return { relationships, problems };
}

function rowProblem(r) {
    if (!ID.test(r.relationship)) return `relationship "${r.relationship}" is not an id (lower-case letters, digits and dashes)`;
    for (const c of PROVENANCE) if (!r[c]) return `${r.relationship}: no ${c} (every row says where its facts came from)`;
    if (!ISO.test(r.observed_at)) return `${r.relationship}: observed_at "${r.observed_at}" is not an ISO 8601 UTC time`;
    if (r.kind && !KINDS.includes(r.kind)) return `${r.relationship}: kind is ${KINDS.join(' or ')}, not "${r.kind}"`;
    const bad = split(r.roles).filter(x => !ROLES.includes(x));
    if (bad.length) return `${r.relationship}: ${bad.join(', ')} is not a role (${ROLES.join(', ')})`;
    if (r.status && !STATUSES.includes(r.status)) return `${r.relationship}: status is one of ${STATUSES.join(', ')}, not "${r.status}"`;
    if (r.cadence_days && !(/^\d+$/.test(r.cadence_days) && +r.cadence_days >= 1 && +r.cadence_days <= 3650)) return `${r.relationship}: cadence_days is a whole number of days from 1 to 3650`;
    if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) return `${r.relationship}: "${r.email}" is not an address`;
    if (r.email && !r.email_page) return `${r.relationship}: an address needs the page where it was published for contact (email_page)`;
    return null;
}
const split = (s) => String(s ?? '').split(';').map(x => x.trim()).filter(Boolean);
const camel = (c) => c.replace(/_([a-z])/g, (_, x) => x.toUpperCase());

/**
 * What is wrong with one touch, or null: `{ t, relationship, way, by, ref?, note? }`, `by` the principal that records
 * it and `ref` the evidence (a calendar event, a mail, a run), by ref. The one rule the reader and the writer share.
 */
export function touchProblem(x) {
    return !x || typeof x !== 'object' || Array.isArray(x) ? 'a touch is an object'
        : !ISO.test(x.t ?? '') ? 't is an ISO 8601 UTC time'
        : !ID.test(x.relationship ?? '') ? 'relationship is the id of a row of relationships.csv'
        : !TOUCH_WAYS.includes(x.way) ? `way is one of ${TOUCH_WAYS.join(', ')}`
        : typeof x.by !== 'string' || !x.by ? 'by names who recorded it (person:… or agent:…)'
        : x.ref !== undefined && typeof x.ref !== 'string' ? 'ref is a reference by ref (a calendar event, a mail, a run)'
        : x.note !== undefined && typeof x.note !== 'string' ? 'note is a sentence'
        : null;
}
/** One touch as `touches.jsonl` holds it (a line): the fields in order, an empty ref or note left out. Throws the reason. */
export function touchLine(x) {
    const error = touchProblem(x);
    if (error) throw Error(error);
    return { t: x.t, relationship: x.relationship, way: x.way, by: x.by, ...(x.ref ? { ref: x.ref } : {}), ...(x.note ? { note: x.note } : {}) };
}

/**
 * The touches in `touches.jsonl`: `{ t, relationship, way, by, ref?, note? }` a line. → { touches, problems }. A line
 * that breaks the rule is a problem and is left out (touchProblem).
 */
export function readTouches(text) {
    const touches = [], problems = [];
    String(text ?? '').split('\n').forEach((line, i) => {
        if (!line.trim()) return;
        let x;
        try { x = JSON.parse(line); } catch (e) { return problems.push({ line: i + 1, error: e.message }); }
        const error = touchProblem(x);
        if (error) problems.push({ line: i + 1, error });
        else touches.push(touchLine(x));
    });
    return { touches, problems };
}

/**
 * The touches an outreach campaign's threads record (`campaignThreads` of ./outreach.js): each message `sent` to a
 * relationship's node. A message that failed, was refused or may not have left is not a touch.
 */
export function touchesFromThreads(threads, runOf = () => null) {
    const out = [];
    for (const th of threads ?? []) {
        if (!String(th.person).startsWith('relationship:')) continue;
        const relationship = th.person.slice('relationship:'.length);
        for (const a of th.actions?.values?.() ?? [])
            if (a.state === 'sent' && a.sentAt) out.push({ t: a.sentAt, relationship, way: 'message', by: a.by ?? 'unknown', ...(runOf(th) ? { ref: runOf(th) } : {}) });
    }
    return out;
}

/**
 * The touches a calendar holds (`packages/domain/world/agenda.js` `events`): a meeting that happened, with a
 * relationship's address among its participants, is a touch of that relationship. Nothing is written: the calendar is
 * the record, so the same meeting is never also a line of `touches.jsonl`. A relationship's addresses are its row's
 * `email` and `addresses` (its card's), lower-cased; a participant is an attendee or the organizer. An event that
 * cancelled is no touch, and neither is one that has not happened by `at` (ms): a touch is something that happened.
 * The touch's `t` is when the event ended (its start when the file gives no end), `ref` names the file and the event's
 * UID, and it has no `by`: a file records it, not a principal.
 */
export function calendarTouches({ relationships, events, at = Date.now() }) {
    const byAddress = new Map();
    for (const r of relationships ?? [])
        for (const a of [r.email, ...(r.addresses ?? [])])
            if (a) byAddress.set(String(a).trim().toLowerCase(), r.id);
    const out = [];
    for (const e of events ?? []) {
        if (/^CANCEL/i.test(String(e?.status ?? ''))) continue;
        const when = [e?.end?.ms, e?.start?.ms].find(Number.isFinite);
        if (!Number.isFinite(when) || when > at) continue;
        const people = new Set([...(e.attendees ?? []).map(a => a?.email), e.organizer?.email].filter(Boolean).map(a => String(a).toLowerCase()));
        const seen = new Set();
        for (const address of people) {
            const relationship = byAddress.get(address);
            if (!relationship || seen.has(relationship)) continue;
            seen.add(relationship);
            out.push({
                t: new Date(when).toISOString(), relationship, way: 'meeting',
                ...(e.path ? { ref: `${e.path}${e.uid ? `#${e.uid}` : ''}` } : {}), ...(e.summary ? { note: e.summary } : {}),
            });
        }
    }
    return out;
}

/**
 * Who is due a touch at `at` (ms): every relationship with a cadence that is not ended or do-not-contact, its last
 * touch and when the next is due (the last touch plus the cadence; never touched: due now). Sorted by when it is due.
 * `reach` is how the relationship is reached (`outreach` through the keep-in-touch campaign under an outreach grant,
 * `form:<url>`, `in-person`), as its rows say; a relationship whose rows give no way says so.
 */
export function cadence({ relationships, touches, at = Date.now() }) {
    const last = new Map();
    for (const x of touches) {
        const t = Date.parse(x.t);
        if (!(last.get(x.relationship)?.ms >= t)) last.set(x.relationship, { ms: t, touch: x });
    }
    return relationships
        .filter(r => r.cadenceDays && !['ended', 'do-not-contact'].includes(r.status))
        .map(r => {
            const l = last.get(r.id);
            const dueMs = l ? l.ms + r.cadenceDays * DAY : at;
            return {
                relationship: r.id, name: r.name ?? r.id, roles: r.roles, status: r.status ?? null, cadenceDays: r.cadenceDays,
                lastTouch: l ? l.touch : null, dueAt: new Date(dueMs).toISOString(), due: dueMs <= at,
                ...(dueMs <= at && l ? { overdueDays: Math.floor((at - dueMs) / DAY) } : {}),
                reach: r.reach ?? null, node: relationshipNode(r.id), ...(r.email ? { email: r.email } : {}),
            };
        })
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.relationship.localeCompare(b.relationship));
}
