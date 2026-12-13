/**
 * PROPOSALS (docs/suggestions.md § proposals): a suggestion that asks to act is a task (`<name>.task.tsx`) with status
 * `proposed`. Its `sketch` names the file that shows what it will do; each of its `asks` has the shape of one standing
 * grant (./grants.js, the one validator). A person's approval at the page makes each ask a grant (`POST
 * /devices/grants`, `askGrantRequest`) and writes `todo`, `approvedBy`, `approvedAt` and `grants` on the task. The
 * authority is the grant, never the sketch: a later edit of the asks widens nothing.
 *
 * Afterwards `compareRuns(sketch, actual)` sets the sketch beside what the physical run did: by unit and channel, from
 * each run's start, per value the largest and the RMS deviation and when the largest was. What the actual run does not
 * know (a state `unknown`, a lost link, a stream with no end, before it joined) stays unknown and is never counted as
 * agreement. Pure: no DOM, no network, no files.
 */
import { resolveRef, isAddress } from './addresses.js';
import { validateGrantScope, grantKind, hoursRefusal } from './grants.js';
import { spansOf } from './streams.js';
/** The fields of one ask (the SDK's `ASK_FIELDS`). */
export const ASK_FIELDS = Object.freeze(['world', 'units', 'channels', 'verbs', 'folder', 'files', 'venues', 'symbols', 'maxQty', 'maxNotional', 'perDay', 'hours', 'note']);
/** A proposal is `proposed` until a person approves it (`todo`) or declines it (`declined`). */
export const PROPOSED = 'proposed', DECLINED = 'declined';
const ms = t => typeof t === 'number' ? t : Date.parse(t);
/** Whether a task is a proposal: proposed, declined, approved, or naming a sketch, asks or changes. */
export const isProposal = doc => !!doc && (doc.status === PROPOSED || doc.status === DECLINED || doc.sketch !== undefined || (Array.isArray(doc.asks) && doc.asks.length > 0) || (Array.isArray(doc.changes) && doc.changes.length > 0) || doc.approvedAt !== undefined);
/**
 * A CHANGE PROPOSAL (an engineering change, docs/suggestions.md § change proposals) carries the files it changes: each
 * `<change file base proposed>` names the design file it edits, the content id (SHA-256) of the version the edit was
 * made from, and the edited copy, refs from the task's file. Its review shows what each change does (the semantic
 * diff), the checks before and after, and the bill of materials, mass and cost deltas; a person's approval writes each
 * copy over its file while the file is still `base` (all of them, or none), then closes the task.
 *
 * → [{ n, file, proposed, base }] with `file` and `proposed` as addresses. Throws `change n: …`.
 */
export function changesOf(doc, address) {
    const list = doc?.changes ?? [];
    if (!Array.isArray(list))
        throw Error('changes is a list of changes');
    const seen = new Set();
    return list.map((c, i) => {
        const n = i + 1;
        if (!c || typeof c !== 'object')
            throw Error(`change ${n} is { file, base, proposed }`);
        if (typeof c.base !== 'string' || !/^[0-9a-f]{64}$/.test(c.base))
            throw Error(`change ${n}: base is the content id (SHA-256, hex) of the version the edit was made from`);
        let file, proposed;
        try {
            file = resolveRef(address, c.file);
            proposed = resolveRef(address, c.proposed);
        }
        catch (e) {
            throw Error(`change ${n}: ${e.message}`);
        }
        if (file === proposed)
            throw Error(`change ${n}: the edited copy is the file itself`);
        if (seen.has(file))
            throw Error(`change ${n}: ${c.file} is changed twice`);
        seen.add(file);
        return { n, file, proposed, base: c.base };
    });
}
/**
 * The plan of an approval: each change's file, its edited copy, and the version it must still be (`base`); refused by
 * name when a file changed since the proposal was made (`now`: each file's content id now, by address; null: gone).
 * → { writes: [{ file, proposed, expect }], stale: [{ n, file, now }] }. Approve only when `stale` is empty.
 */
export function changePlan(doc, address, now) {
    const changes = changesOf(doc, address);
    const stale = changes.filter(c => now[c.file] !== c.base).map(c => ({ n: c.n, file: c.file, now: now[c.file] ?? null }));
    return { writes: changes.map(c => ({ file: c.file, proposed: c.proposed, expect: c.base })), stale };
}
/**
 * What a whole change does to the mass and the cost of what it changes, from each change's semantic diff (a review's
 * `changes`, design-diff.js): the 3D documents' mass deltas summed, and each currency's bill-of-materials cost delta.
 * → { massG, cost: { <currency>: delta } }.
 */
export function changeTotals(changes) {
    const massG = changes.reduce((s, c) => s + (c.diff?.kind === '3d' ? c.diff.totals.massG.delta : 0), 0);
    const cost = {};
    for (const c of changes)
        for (const [currency, v] of Object.entries(c.diff?.bom?.cost ?? {}))
            cost[currency] = Number(((cost[currency] ?? 0) + v.delta).toFixed(4));
    return { massG: Number(massG.toFixed(4)), cost };
}
/** Whether a proposal past its `expires` (epoch ms, `now` too): it is not offered, and it is not approved. */
export const isExpired = (doc, now = Date.now()) => doc?.status === PROPOSED && typeof doc.expires === 'number' && doc.expires <= now;
/** Whether a proposal is offered now: proposed, and not past its `expires`. */
export const isOffered = (doc, now = Date.now()) => doc?.status === PROPOSED && !isExpired(doc, now);
/** Whether a person approved it: its approval is written and it is neither proposed nor declined. */
export const isApproved = doc => typeof doc?.approvedAt === 'number' && typeof doc?.approvedBy === 'string' && doc.status !== PROPOSED && doc.status !== DECLINED;
/**
 * The sentence that refuses an agent's write of a task file that sets, changes or drops who approved it, or null. A person
 * approves (LABS-27). `before` and `after` are the documents the file declares, in whatever language it is written (null:
 * the file is absent, empty or declares nothing), so the one rule holds for a `.task.tsx`, `.jsx`, `.py` and `.rs`, and
 * for an attribute set by a spread or a variable.
 */
export function approvalWriteRefusal(path, before, after) {
    const same = d => `${d?.approvedBy ?? ''}\n${d?.approvedAt ?? ''}`;
    return same(before) === same(after) ? null : `${path} would set or change who approved it (approvedBy, approvedAt): a person approves a task, at the page or with their own key; an agent's write keeps both as they are`;
}
/**
 * The principal the asks are for: the proposal's one agent assignee (`agent:<id>`), or null when it names none or more
 * than one (such a proposal asks for nothing it can be given).
 */
export function granteeOf(doc) {
    const agents = (doc?.assignees ?? []).filter(a => typeof a === 'string' && a.startsWith('agent:'));
    return agents.length === 1 ? agents[0] : null;
}
/**
 * What an ask covers, as a grant scope: its refs read from the task's address (`task`). A world ask names the world
 * file by a ref; a files or market ask names the folder it covers (`folder`, a ref; absent: the task's own folder).
 */
export function askScope(ask, task) {
    const kind = grantKind(ask);
    const folder = () => resolveRef(task, ask.folder ?? '.');
    if (kind === 'unit') {
        if (typeof ask.world !== 'string' || !ask.world)
            throw Error('a unit ask names its world: world="…/world.tsx"');
        return pick({ world: resolveRef(task, ask.world), units: ask.units, channels: ask.channels, verbs: ask.verbs });
    }
    if (kind === 'files')
        return pick({ folder: folder(), files: ask.files });
    if (kind === 'market')
        return pick({ folder: folder(), venues: ask.venues, symbols: ask.symbols, maxQty: ask.maxQty, maxNotional: ask.maxNotional, perDay: ask.perDay });
    throw Error('an ask is a unit, files or market grant (an outreach grant is made in settings → grants)');
}
const pick = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
/**
 * Check one ask (the n-th, from 1): its fields, its duration and the grant it would make, by the one grant validator.
 * → the grant scope. Throws `ask n: …`.
 */
export function validateAsk(ask, { task, n = 1 }) {
    const what = `ask ${n}`;
    if (!ask || typeof ask !== 'object' || Array.isArray(ask))
        throw Error(`${what} is an object: the shape of one standing grant`);
    const extra = Object.keys(ask).find(k => !ASK_FIELDS.includes(k));
    if (extra)
        throw Error(`${what}: ${extra} is not a field of an ask (${ASK_FIELDS.join(', ')})`);
    const long = hoursRefusal(ask.hours);
    if (long)
        throw Error(`${what}: ${long}`);
    if (ask.note !== undefined && (typeof ask.note !== 'string' || ask.note.length > 300))
        throw Error(`${what}: note is a short text`);
    if (ask.folder !== undefined && grantKind(ask) === 'unit')
        throw Error(`${what}: a unit ask names its world, not a folder`);
    let scope;
    try {
        scope = askScope(ask, task);
    }
    catch (e) {
        throw Error(`${what}: ${e.message}`);
    }
    return validateGrantScope(scope, what);
}
/**
 * Check a proposal read from the file at address `address`. Throws the first problem. A proposal that asks names one
 * agent assignee (the principal of its grants); its sketch is a ref; its times are epoch ms; an approved one names the
 * grants its approval made.
 */
export function validateProposal(doc, { address }) {
    if (!doc || typeof doc !== 'object')
        throw Error('a proposal is a task');
    if (!isAddress(address))
        throw Error('a proposal is read from a file, by its address');
    if (doc.sketch !== undefined && (typeof doc.sketch !== 'string' || !doc.sketch))
        throw Error('sketch is a ref to the file that shows the work');
    if (doc.sketch !== undefined)
        resolveRef(address, doc.sketch);
    for (const k of ['expires', 'approvedAt'])
        if (doc[k] !== undefined && !Number.isFinite(doc[k]))
            throw Error(`${k} is a time`);
    if (doc.asks !== undefined && !Array.isArray(doc.asks))
        throw Error('asks is a list of asks');
    const asks = doc.asks ?? [];
    asks.forEach((a, i) => validateAsk(a, { task: address, n: i + 1 }));
    if (asks.length && !granteeOf(doc))
        throw Error('a proposal that asks names one agent among its assignees: the principal its grants are for');
    if (doc.grants !== undefined && (!Array.isArray(doc.grants) || !doc.grants.every(id => typeof id === 'string' && /^g-[a-z0-9]{6,32}$/.test(id))))
        throw Error('grants is the list of the grants its approval made (g-…)');
    if (doc.approvedBy !== undefined && (typeof doc.approvedBy !== 'string' || !doc.approvedBy.startsWith('person:')))
        throw Error('approvedBy is the person who approved it (person:<id>): an agent cannot approve');
    changesOf(doc, address);
    return doc;
}
/**
 * The request that makes the grant one ask names, at the page (the page's own Origin; an agent key cannot): `POST
 * /devices/grants` with `body`, and for a files or market grant the folder it covers as the request's
 * `x-commandagi-folder` (`folder`; the host reads the folder from the request, never from the body). `task` is the
 * proposal's address; `principal` its grantee. → { body, folder | null }.
 */
export function askGrantRequest(ask, { task, principal, n = 1 }) {
    const scope = validateAsk(ask, { task, n });
    const note = ask.note ? `${ask.note} (proposal ${task})` : `proposal ${task}`;
    const tail = { ...(ask.hours !== undefined ? { hours: ask.hours } : {}), note: note.slice(0, 300) };
    const kind = grantKind(scope);
    if (kind === 'unit')
        return { body: { principal, ...scope, ...tail }, folder: null };
    const { folder, ...rest } = scope;
    return { body: { principal, ...rest, ...tail }, folder };
}
/**
 * Where a page makes the grant an ask names (the review's approve), by what it covers (`scope`, askScope's):
 *
 *   host      the page's own host keeps it (a local:// address of `hostId`, the page has its token): POST /devices/grants
 *   link      another host of the account keeps it, on the platform link now (`linked`: host ids): POST
 *             /platform/v1/hosts/<host>/call { method: 'grant' }, as the account's person
 *   account   the account keeps it (a cloud://home/ address, `account`: the page reaches the account's grants): POST
 *             /platform/v1/accounts/me/standing-grants; a files grant is a host's only
 *
 * → { via, host? } or { why: 'files-in-cloud' | 'host-unreachable' | 'no-account' | 'nowhere', host? } (the page
 * words why). Pure.
 */
export function grantPlace(scope, { hostId = null, token = false, account = false, linked = [] } = {}) {
    const at = scope.world ?? scope.folder ?? '';
    const local = /^local:\/\/([^/]+)\//.exec(at);
    if (local) {
        const host = local[1];
        if (token && host === hostId)
            return { via: 'host', host };
        if (linked.includes(host))
            return { via: 'link', host };
        return { why: 'host-unreachable', host };
    }
    if (at.startsWith('cloud://home/')) {
        if (grantKind(scope) === 'files')
            return { why: 'files-in-cloud' };
        return account ? { via: 'account' } : { why: 'no-account' };
    }
    return { why: 'nowhere' };
}
/** The body of an account's standing grant (POST /accounts/:id/standing-grants) for a host-shaped request body. */
export function accountGrantBody(body, now = Date.now()) {
    const { principal, hours, note, venues, symbols, maxQty, maxNotional, perDay, world, units, channels, verbs } = body;
    const tail = { ...(hours ? { expiresAt: now + Math.round(hours * 3600000) } : {}), ...(note ? { note } : {}) };
    if (venues)
        return { principal, market: pick({ folder: body.folder, venues, symbols, maxQty, maxNotional, perDay }), ...tail };
    return pick({ principal, world, units, channels, verbs, ...tail });
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/**
 * Whether a grant holds what an ask asks now (the same principal, scope and duration, to the minute). The review shows
 * where an edit of the asks after approval no longer matches the grants: the grants hold what the person approved.
 */
export function grantMatchesAsk(grant, ask, { task, principal }) {
    let scope;
    try {
        scope = askScope(ask, task);
    }
    catch {
        return false;
    }
    if (!grant || grant.principal !== principal)
        return false;
    for (const k of ['world', 'units', 'channels', 'verbs', 'folder', 'files', 'venues', 'symbols', 'maxQty', 'maxNotional', 'perDay'])
        if (!same(grant[k], scope[k]))
            return false;
    const lasts = grant.expires ? (Date.parse(grant.expires) - Date.parse(grant.created)) / 3600000 : null;
    return ask.hours === undefined ? lasts === null : lasts !== null && Math.abs(lasts - ask.hours) < 1 / 60;
}
// ── comparing a sketch with what happened ───────────────────────────────────────────────────────────────────────────
/**
 * One unit's channel of a run as a timeline from the work's start (ms): its state samples and the stretches where its
 * state is known. A stream is known only inside its spans, from its first state record, and within an open span only to
 * its last record; a state `unknown` is unknown until the next state that is not.
 *
 * The work's start is the stream's first command that sends what the sketch's work starts with (`startLine`: the
 * sketch's first command line), else its first command, else the run's start. So a machine that was opened, identified
 * and armed before its program ran is compared from its program, as its sketch is.
 */
const firstCommand = stream => (stream?.records ?? []).find(r => r.kind === 'command');
function timeline(run, stream, startLine = null) {
    const commands = (stream?.records ?? []).filter(r => r.kind === 'command');
    const first = (startLine !== null ? commands.find(r => r.line === startLine) : null) ?? commands[0];
    const t0 = first ? ms(first.t) : ms(run.started), recs = (stream?.records ?? []).filter(r => r.kind === 'state').map(r => ({ ...r, at: ms(r.t) - t0 }));
    const lastOf = (s, e) => recs.filter(r => r.at >= s && r.at <= e).at(-1)?.at ?? s;
    // Where the stream was bound: a closed span to its end, an open one (no end: interrupted, or still recording) only to
    // its last record.
    const spans = (stream?.meta ? spansOf(stream.meta) : []).map(sp => {
        const s = ms(sp.started) - t0;
        return [s, sp.ended !== undefined ? ms(sp.ended) - t0 : lastOf(s, Infinity)];
    });
    const samples = [], known = [];
    let cur = null;
    for (const r of recs) {
        const span = spans.find(([s, e]) => s <= r.at && r.at <= e);
        if (!span)
            continue;
        if (cur && cur.span !== span) {
            known.push([cur.from, cur.span[1]]);
            cur = null;
        }
        if (r.status === 'unknown') {
            if (cur)
                known.push([cur.from, r.at]);
            cur = null;
            continue;
        }
        samples.push({ t: r.at, values: r.values ?? {} });
        cur ??= { span, from: r.at };
    }
    if (cur)
        known.push([cur.from, cur.span[1]]);
    return { start: t0, samples, known, end: Math.max(0, recs.at(-1)?.at ?? 0, ...spans.map(([, e]) => e)) };
}
const knownAt = (tl, t) => tl.known.some(([a, b]) => a <= t && t <= b);
/** A value at t from samples: linear between the two around t, held after the last; undefined before the first. */
function valueAt(samples, name, t) {
    let before = null, after = null;
    for (const s of samples) {
        if (typeof s.values[name] !== 'number')
            continue;
        if (s.t <= t)
            before = s;
        else {
            after = s;
            break;
        }
    }
    if (!before)
        return undefined;
    if (!after || after.t === before.t)
        return before.values[name];
    return before.values[name] + (after.values[name] - before.values[name]) * (t - before.t) / (after.t - before.t);
}
/** The actual value at t within the known stretch that holds t (never across an unknown gap). */
function knownValueAt(tl, name, t) {
    const stretch = tl.known.find(([a, b]) => a <= t && t <= b);
    if (!stretch)
        return undefined;
    return valueAt(tl.samples.filter(s => s.t >= stretch[0] && s.t <= stretch[1]), name, t);
}
const streamKey = s => `${s.meta?.unit}.${s.meta?.channel}`;
/**
 * A unit's streams a comparison reads: a records stream, and a bytes stream with a frames encoding whose frames its
 * reader gave as state records (bytes.js framesAsRecords; both the run's picture and the review read them so). A raw
 * capture has no values and no timing inside, so it is never paired.
 */
const unitStreams = r => (r?.streams ?? []).filter(s => s.meta?.unit && ((s.meta.medium ?? 'records') === 'records' || (s.meta.medium === 'bytes' && s.meta.encoding?.type === 'frames')));
/** Merge [from, to] stretches into a sorted list without overlaps. */
function merged(list) {
    const out = [];
    for (const [a, b] of [...list].sort((x, y) => x[0] - y[0]))
        if (out.length && a <= out.at(-1)[1])
            out.at(-1)[1] = Math.max(out.at(-1)[1], b);
        else
            out.push([a, b]);
    return out;
}
/** Where in [0, end] the timeline is not known: the complement of its known stretches. */
function unknownIn(tl, end) {
    const out = [];
    let at = 0;
    for (const [a, b] of merged(tl.known)) {
        if (a > at)
            out.push([at, Math.min(a, end)]);
        at = Math.max(at, b);
    }
    if (at < end)
        out.push([at, end]);
    return out.filter(([a, b]) => b > a);
}
/**
 * Set a sketch run beside the run that acted, by unit and channel, from each run's start. `sketch` and `actual` are
 * `{ run: run.json, streams: [{ meta: stream.json, records }] }` (the shape RunWriter.fork reads a parent in; one entry
 * for each stream, its strands merged: sync.js mergeStrands), where a frames stream's `records` are its frames as state
 * records (bytes.js framesAsRecords). For each unit channel of the sketch:
 *
 *   { unit, channel, values: { <name>: { max, rms, at, samples } }, unknown: [{ from, to }], unknownMs, missing? }
 *
 * `max` and `rms` are the deviations |actual − sketch| at the state times of both runs (each value linear between its
 * samples), `at` the time (ms from the start) of the largest. A time where the actual run's state is unknown is not
 * compared: it is in `unknown`, and a value never compared has max, rms and at null. `missing: 'actual'` when the
 * actual run has no such stream (all of it unknown); a stream only the actual run has is listed with `missing:
 * 'sketch'`. `worst` is the largest deviation of all.
 */
export function compareRuns(sketch, actual) {
    const pairs = [], actualBy = new Map(unitStreams(actual).map(s => [streamKey(s), s]));
    for (const s of unitStreams(sketch)) {
        const a = actualBy.get(streamKey(s));
        actualBy.delete(streamKey(s));
        const st = timeline(sketch.run, s), at = timeline(actual?.run ?? sketch.run, a, firstCommand(s)?.line ?? null);
        const end = Math.max(st.end, at.end);
        const names = [...new Set(st.samples.flatMap(x => Object.keys(x.values)))].sort();
        const times = [...new Set([...st.samples.map(x => x.t), ...at.samples.map(x => x.t)])].filter(t => t >= 0 && t <= end).sort((x, y) => x - y);
        const values = {};
        for (const name of names) {
            let max = null, when = null, sum = 0, n = 0;
            for (const t of times) {
                if (!a || !knownAt(at, t))
                    continue;
                const sv = valueAt(st.samples, name, t), av = knownValueAt(at, name, t);
                if (sv === undefined || av === undefined)
                    continue;
                const d = Math.abs(av - sv);
                sum += d * d;
                n++;
                if (max === null || d > max) {
                    max = d;
                    when = t;
                }
            }
            values[name] = { max, rms: n ? Math.sqrt(sum / n) : null, at: when, samples: n };
        }
        const unknown = (a ? unknownIn(at, end) : [[0, end]]).map(([from, to]) => ({ from, to }));
        pairs.push({ unit: s.meta.unit, channel: s.meta.channel, values, unknown, unknownMs: unknown.reduce((n, u) => n + u.to - u.from, 0), ...(a ? {} : { missing: 'actual' }) });
    }
    for (const a of actualBy.values())
        pairs.push({ unit: a.meta.unit, channel: a.meta.channel, values: {}, unknown: [], unknownMs: 0, missing: 'sketch' });
    let worst = null;
    for (const p of pairs)
        for (const [name, v] of Object.entries(p.values))
            if (v.max !== null && (!worst || v.max > worst.max))
                worst = { unit: p.unit, channel: p.channel, value: name, max: v.max, at: v.at };
    return { pairs, worst };
}
/**
 * Where a picture may draw the path of unit `uid` in the run that acted, between `from` and `to` (epoch ms): the
 * stretches in which every stream of the unit that `pairs` (alignedPaths) set beside the sketch is known. A unit that
 * the sketch does not name has all of it. → [[from, to], …] in epoch ms.
 */
export function knownBetween(pairs, uid, from, to) {
    let known = [[from, to]];
    for (const p of pairs.filter(p => p.unit === uid && p.actualStart !== null))
        known = known.flatMap(([a, b]) => p.stretches.map(s => [Math.max(a, p.actualStart + s.from), Math.min(b, p.actualStart + s.to)])).filter(([a, b]) => b > a);
    return known;
}
/**
 * The two runs' paths, aligned for a picture (the run's preview draws the sketch dashed under the actual path): by unit
 * and channel, each run's state samples with t in ms from its own work's start (`actualStart`: that moment of the run
 * that acted, epoch ms; null when it has no such stream). The actual path holds only known samples, in the stretches
 * where its state is known (`stretches`), so a picture never joins across an unknown gap.
 */
export function alignedPaths(sketch, actual) {
    const actualBy = new Map(unitStreams(actual).map(s => [streamKey(s), s]));
    return unitStreams(sketch).map(s => {
        const a = actualBy.get(streamKey(s)), st = timeline(sketch.run, s), at = a ? timeline(actual.run, a, firstCommand(s)?.line ?? null) : null;
        return {
            unit: s.meta.unit,
            channel: s.meta.channel,
            sketch: st.samples,
            actual: at ? at.samples.filter(x => knownAt(at, x.t)) : [],
            stretches: at ? merged(at.known).map(([from, to]) => ({ from, to })) : [],
            actualStart: at ? at.start : null
        };
    });
}
