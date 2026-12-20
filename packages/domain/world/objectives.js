/**
 * The objectives document of a business or an account (docs/objectives.md): what it is trying to reach,
 * who each objective waits on, and when an objective has stopped moving.
 *
 *   1. The document: quantified objectives (a target, the current value, a deadline, the counterparty
 *      role that blocks it) and semantic objectives (a statement, who it waits on, since when).
 *   2. Derived progress: the fraction reached, what remains and the daily pace the deadline requires.
 *   3. The stall evaluator: from the document, the events about it and `now`, the records to append
 *      (`objective.stalled`, `approval.aging`, `counterparty.overdue`).
 *
 * Everything is decided by structure: fields, kinds and times. No function here reads a title, a
 * statement or any other free text. Pure: no DOM, no network, no clock (pass `now`).
 */

export const OBJECTIVE_KINDS = Object.freeze(['quantified', 'semantic']);

/** Who an objective can wait on. The founder is a counterparty like the others. */
export const COUNTERPARTY_ROLES = Object.freeze([
    'founder',
    'buyer',
    'investor',
    'partner',
    'advisor',
    'supplier',
    'regulator',
    'agent',
]);

export const OBJECTIVE_STATUSES = Object.freeze(['open', 'met', 'dropped']);

/** The events the stall evaluator reads; an event of another kind is not about objectives and is passed over. */
export const OBJECTIVE_EVENT_KINDS = Object.freeze([
    'objective.progress',
    'approval.requested',
    'approval.resolved',
    'counterparty.asked',
    'counterparty.answered',
]);

export const STALL_RECORD_CLASSES = Object.freeze(['objective.stalled', 'approval.aging', 'counterparty.overdue']);

/** The hours with no movement after which an objective is stalled, when neither it nor its document says. */
export const DEFAULT_STALE_AFTER_HOURS = 48;
/** The hours after which an unresolved approval is aging, when neither it nor the caller says. */
export const DEFAULT_APPROVAL_AGING_HOURS = 24;
/** The hours after which an ask with no due time is overdue, when the caller does not say. */
export const DEFAULT_COUNTERPARTY_OVERDUE_HOURS = 72;

const KIND_SET = new Set(OBJECTIVE_KINDS);
const ROLE_SET = new Set(COUNTERPARTY_ROLES);
const STATUS_SET = new Set(OBJECTIVE_STATUSES);
const EVENT_KIND_SET = new Set(OBJECTIVE_EVENT_KINDS);

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const absent = v => v === undefined || v === null;
const nonEmptyStr = s => typeof s === 'string' && s.trim().length > 0;
const finite = n => typeof n === 'number' && Number.isFinite(n);
const positive = n => finite(n) && n > 0;
/** A time is an ISO 8601 time or epoch milliseconds; a created document holds the ISO form. */
const isTime = s => (typeof s === 'string' && ISO_TS_RE.test(s) && Number.isFinite(Date.parse(s))) || (finite(s) && s >= 0 && s <= 8.64e15);
const msOf = t => (typeof t === 'number' ? t : Date.parse(t));
const isDay = s => typeof s === 'string' && ISO_DAY_RE.test(s) && Number.isFinite(Date.parse(s));
/** A deadline or a due time may be a day (`2027-01-01`): "by January 1" holds until that day ends, UTC. */
const isDeadline = s => isTime(s) || isDay(s);
const deadlineMsOf = d => (isDay(d) ? Date.parse(d) + DAY_MS - 1 : msOf(d));
const titleOf = o => (nonEmptyStr(o.title) ? o.title : o.text);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round4 = x => Math.round(x * 10000) / 10000;
const round1 = x => Math.round(x * 10) / 10;
const iso = ms => new Date(ms).toISOString();
const timeOrNull = t => (absent(t) ? null : iso(msOf(t)));
/** A name inside a record's title: a record's title holds 500 characters at most (RECORD_LIMITS, core/records.ts). */
const shown = text => (text.length > 200 ? `${text.slice(0, 199)}…` : text);

function instantMs(value, name) {
    const ms = isTime(value) ? msOf(value) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO 8601 time or epoch milliseconds (this module reads no clock).`);
    return ms;
}

// ── 1. THE DOCUMENT ──────────────────────────────────────────────────────────────────────────────────────────────

function objectiveErrors(o, at) {
    if (!isObject(o)) return [`${at} must be an object.`];
    const errors = [];
    const bad = message => errors.push(`${at}.${message}`);
    if (!nonEmptyStr(o.id) || !ID_RE.test(o.id)) bad('id must be an identifier (letters, digits, ., _, :, /, -).');
    if (!KIND_SET.has(o.kind)) bad(`kind must be one of: ${OBJECTIVE_KINDS.join(', ')}.`);
    if (!nonEmptyStr(titleOf(o))) bad('title (or text) must be a non-empty string.');
    if (!absent(o.title) && !absent(o.text) && o.title !== o.text) bad('title and text say the same thing: give one.');
    if (!absent(o.blocker) && !ROLE_SET.has(o.blocker)) bad(`blocker must be one of: ${COUNTERPARTY_ROLES.join(', ')}, or null.`);
    if (!absent(o.waitingOn) && !nonEmptyStr(o.waitingOn)) bad('waitingOn must be a counterparty role or an actor id, or null.');
    if (!absent(o.since) && !isTime(o.since)) bad('since must be a time (ISO 8601 or epoch milliseconds) or null.');
    if (!absent(o.staleAfterHours) && !positive(o.staleAfterHours)) bad('staleAfterHours must be a positive number or null.');
    if (!absent(o.status) && !STATUS_SET.has(o.status)) bad(`status must be one of: ${OBJECTIVE_STATUSES.join(', ')}.`);
    if (!absent(o.done) && typeof o.done !== 'boolean') bad('done must be true or false.');
    if (o.done === true && !absent(o.status) && o.status !== 'met') bad('done disagrees with status.');
    if (!isTime(o.updatedAt)) bad('updatedAt must be a time (ISO 8601 or epoch milliseconds).');
    if (!absent(o.createdAt) && !isTime(o.createdAt)) bad('createdAt must be a time or null.');
    if (!absent(o.unit) && typeof o.unit !== 'string') bad('unit must be a string or null.');
    if (!absent(o.statement) && typeof o.statement !== 'string') bad('statement must be a string or null.');
    if (!absent(o.deadline) && !isDeadline(o.deadline)) bad('deadline must be an ISO 8601 day or time, or null.');
    if (!absent(o.baseline) && !finite(o.baseline)) bad('baseline must be a number or null.');
    if (!absent(o.startedAt) && !isTime(o.startedAt)) bad('startedAt must be a time or null.');
    if (o.kind === 'quantified') {
        if (!finite(o.target)) bad('target must be a number (a quantified objective).');
        if (!finite(o.current)) bad('current must be a number (a quantified objective).');
        if (finite(o.target) && o.target === (o.baseline ?? 0)) bad('target must differ from baseline.');
    } else {
        if (!absent(o.target) && !finite(o.target)) bad('target must be a number or null.');
        if (!absent(o.current) && !finite(o.current)) bad('current must be a number or null.');
    }
    return errors;
}

/** Validate an objectives document. Returns `{ valid, errors }`. */
export function validateObjectivesDocument(document) {
    if (!isObject(document)) return { valid: false, errors: ['An objectives document must be an object: { objectives: [...] }.'] };
    const errors = [];
    if (!Array.isArray(document.objectives)) {
        errors.push('objectives must be an array.');
    } else {
        const seen = new Set();
        document.objectives.forEach((o, i) => {
            errors.push(...objectiveErrors(o, `objectives[${i}]`));
            if (isObject(o) && nonEmptyStr(o.id)) {
                if (seen.has(o.id)) errors.push(`objectives[${i}].id "${o.id}" is given twice.`);
                seen.add(o.id);
            }
        });
    }
    if (!absent(document.staleAfterHours) && !positive(document.staleAfterHours)) errors.push('staleAfterHours must be a positive number or null.');
    if (!absent(document.updatedAt) && !isTime(document.updatedAt)) errors.push('updatedAt must be a time (ISO 8601 or epoch milliseconds) or null.');
    return { valid: errors.length === 0, errors };
}

/**
 * The document in its one shape: every field present, an absent one null (`status` is `open`, a quantified
 * objective's `baseline` 0), every time an ISO 8601 time, `text` as `title`, `done: true` as `status: "met"`.
 * Throws on an invalid document, naming every problem.
 */
export function createObjectivesDocument(input) {
    const check = validateObjectivesDocument(input);
    if (!check.valid) throw new Error(`Invalid objectives document: ${check.errors.join(' ')}`);
    return {
        objectives: input.objectives.map(o => {
            const quantified = o.kind === 'quantified';
            return {
                id: o.id,
                kind: o.kind,
                title: titleOf(o).trim(),
                statement: nonEmptyStr(o.statement) ? o.statement.trim() : null,
                target: o.target ?? null,
                current: o.current ?? null,
                baseline: quantified ? (o.baseline ?? 0) : (o.baseline ?? null),
                unit: nonEmptyStr(o.unit) ? o.unit.trim() : null,
                deadline: absent(o.deadline) ? null : (isDay(o.deadline) ? o.deadline : iso(msOf(o.deadline))),
                startedAt: timeOrNull(o.startedAt),
                createdAt: timeOrNull(o.createdAt),
                blocker: o.blocker ?? null,
                waitingOn: nonEmptyStr(o.waitingOn) ? o.waitingOn.trim() : null,
                since: timeOrNull(o.since),
                staleAfterHours: o.staleAfterHours ?? null,
                status: o.status ?? (o.done === true ? 'met' : 'open'),
                updatedAt: iso(msOf(o.updatedAt)),
            };
        }),
        staleAfterHours: input.staleAfterHours ?? null,
        updatedAt: timeOrNull(input.updatedAt),
    };
}

// ── 2. DERIVED PROGRESS AND PACE ─────────────────────────────────────────────────────────────────────────────────

const baselineOf = o => o.baseline ?? 0;
const reached = o => o.kind === 'quantified' && (o.current - baselineOf(o)) / (o.target - baselineOf(o)) >= 1;
const isMet = o => o.status === 'met' || o.done === true || reached(o);

/**
 * What an objective has reached at `now`.
 *
 * Quantified: `fraction` of the way from `baseline` to `target` (a target below the baseline counts down),
 * `remaining` in the objective's unit, and `requiredDailyPace`: what remains over the days left, where a
 * day that has begun counts as a day, so the last hours ask for all of it. With a start (`startedAt`, else
 * `createdAt`) it also says the pace so far, and with a deadline too whether the objective is on the
 * straight line from start to deadline.
 */
export function objectiveProgress(objective, now) {
    const nowMs = instantMs(now, 'now');
    const o = objective;
    if (o.kind !== 'quantified') {
        const sinceMs = absent(o.since) ? null : msOf(o.since);
        return {
            kind: 'semantic',
            met: isMet(o),
            waitingOn: o.waitingOn,
            waitingHours: sinceMs === null ? null : round1(Math.max(0, nowMs - sinceMs) / HOUR_MS),
        };
    }
    const baseline = baselineOf(o);
    const span = o.target - baseline;
    const toward = Math.sign(span);
    const met = isMet(o);
    const remaining = met ? 0 : round4((o.target - o.current) * toward);
    const deadlineMs = absent(o.deadline) ? null : deadlineMsOf(o.deadline);
    const started = o.startedAt ?? o.createdAt;
    const startedMs = absent(started) ? null : msOf(started);
    const daysLeft = deadlineMs === null ? null : (deadlineMs - nowMs) / DAY_MS;
    const overdue = !met && deadlineMs !== null && nowMs > deadlineMs;
    const elapsedDays = startedMs === null ? null : (nowMs - startedMs) / DAY_MS;
    const fraction = round4(clamp((o.current - baseline) / span, 0, 1));
    const expectedFraction = startedMs === null || deadlineMs === null || deadlineMs <= startedMs
        ? null
        : round4(clamp((nowMs - startedMs) / (deadlineMs - startedMs), 0, 1));
    return {
        kind: 'quantified',
        met,
        fraction,
        remaining,
        unit: o.unit,
        daysLeft: daysLeft === null ? null : round4(daysLeft),
        overdue,
        requiredDailyPace: met || daysLeft === null || overdue ? null : round4(remaining / Math.max(1, Math.ceil(daysLeft))),
        actualDailyPace: elapsedDays === null || elapsedDays <= 0 ? null : round4(((o.current - baseline) * toward) / Math.max(1, elapsedDays)),
        expectedFraction,
        onTrack: met ? true : (overdue ? false : (expectedFraction === null ? null : fraction >= expectedFraction)),
    };
}

/** Every objective of a document with its progress at `now`: `[{ ...objective, progress }]`. */
export function deriveObjectives(document, now) {
    const doc = createObjectivesDocument(document);
    return doc.objectives.map(o => ({ ...o, progress: objectiveProgress(o, now) }));
}

// ── 3. THE STALL EVALUATOR ───────────────────────────────────────────────────────────────────────────────────────

function eventErrors(ev) {
    const errors = [];
    if (!nonEmptyStr(ev.id) && ev.kind !== 'objective.progress') errors.push('id is required.');
    if (!isTime(ev.t)) errors.push('t must be a time (ISO 8601 or epoch milliseconds).');
    if (ev.kind === 'objective.progress' && !nonEmptyStr(ev.objectiveId)) errors.push('objectiveId is required.');
    if (!absent(ev.objectiveId) && !nonEmptyStr(ev.objectiveId)) errors.push('objectiveId must be a string or null.');
    if (ev.kind === 'approval.requested') {
        if (!absent(ev.waitingOn) && !nonEmptyStr(ev.waitingOn)) errors.push('waitingOn must be a string or null.');
        if (!absent(ev.agingAfterHours) && !positive(ev.agingAfterHours)) errors.push('agingAfterHours must be a positive number or null.');
    }
    if (ev.kind === 'counterparty.asked') {
        if (!ROLE_SET.has(ev.role)) errors.push(`role must be one of: ${COUNTERPARTY_ROLES.join(', ')}.`);
        if (!absent(ev.actorId) && !nonEmptyStr(ev.actorId)) errors.push('actorId must be a string or null.');
        if (!absent(ev.dueAt) && !isDeadline(ev.dueAt)) errors.push('dueAt must be a day or a time, or null.');
    }
    return errors;
}

/** Whole periods of `repeatEveryHours` past the threshold: one record a period, each with its own key. */
const periodOf = (lateMs, repeatEveryHours) => (repeatEveryHours === null ? '' : `:${Math.floor(lateMs / (repeatEveryHours * HOUR_MS))}`);

/**
 * The records to append for what has stopped moving at `now`. Each is a record as a script's source gives
 * one: `{ key, class, at, title, about, data }`, its `key` stable for one episode so a second sweep appends
 * nothing (pass the keys already appended as `appendedKeys`).
 *
 * - `objective.stalled` (`no_movement`): an open, unmet objective whose last movement (the latest of its
 *   `updatedAt`, its `since` and its `objective.progress` events) is more than `staleAfterHours` ago.
 * - `objective.stalled` (`deadline_passed`): an open, unmet quantified objective past its deadline.
 * - `approval.aging`: an `approval.requested` with no `approval.resolved`, more than `agingAfterHours` ago.
 * - `counterparty.overdue`: a `counterparty.asked` with no `counterparty.answered`, past its `dueAt`
 *   (with none: `counterpartyOverdueHours` after the ask).
 *
 * An event later than `now` has not happened. An event of a kind not in `OBJECTIVE_EVENT_KINDS` is passed
 * over. A malformed event of a known kind throws: a sweep must not report "nothing stalled" over input it
 * could not read. `repeatEveryHours` makes one more record each such period while the stall lasts.
 */
export function evaluateObjectiveStalls(document, events, now, {
    appendedKeys = [],
    approvalAgingHours = DEFAULT_APPROVAL_AGING_HOURS,
    counterpartyOverdueHours = DEFAULT_COUNTERPARTY_OVERDUE_HOURS,
    repeatEveryHours = null,
} = {}) {
    const nowMs = instantMs(now, 'now');
    const at = iso(nowMs);
    const doc = createObjectivesDocument(document);
    if (!Array.isArray(events)) throw new Error('events must be an array.');
    for (const [name, value] of [['approvalAgingHours', approvalAgingHours], ['counterpartyOverdueHours', counterpartyOverdueHours]]) {
        if (!positive(value)) throw new Error(`${name} must be a positive number.`);
    }
    if (repeatEveryHours !== null && !positive(repeatEveryHours)) throw new Error('repeatEveryHours must be a positive number or null.');
    const skip = new Set(appendedKeys);

    const known = [];
    events.forEach((ev, i) => {
        if (!isObject(ev) || !EVENT_KIND_SET.has(ev.kind)) return;
        const errors = eventErrors(ev);
        if (errors.length) throw new Error(`Invalid ${ev.kind} event at events[${i}]: ${errors.join(' ')}`);
        if (msOf(ev.t) <= nowMs) known.push(ev);
    });
    const ofKind = kind => known.filter(ev => ev.kind === kind);
    const records = [];
    const push = record => { if (!skip.has(record.key)) { skip.add(record.key); records.push(record); } };

    const lastProgress = new Map();
    for (const ev of ofKind('objective.progress')) {
        const ms = msOf(ev.t);
        if (ms > (lastProgress.get(ev.objectiveId) ?? -Infinity)) lastProgress.set(ev.objectiveId, ms);
    }

    for (const o of doc.objectives) {
        if (o.status !== 'open' || reached(o)) continue;
        const progress = objectiveProgress(o, nowMs);
        const common = { objectiveId: o.id, kind: o.kind, title: o.title, blocker: o.blocker, waitingOn: o.waitingOn, progress };
        const movedMs = Math.max(Date.parse(o.updatedAt), o.since ? Date.parse(o.since) : -Infinity, lastProgress.get(o.id) ?? -Infinity);
        const staleAfterHours = o.staleAfterHours ?? doc.staleAfterHours ?? DEFAULT_STALE_AFTER_HOURS;
        const lateMs = nowMs - movedMs - staleAfterHours * HOUR_MS;
        if (lateMs > 0) {
            const hours = round1((nowMs - movedMs) / HOUR_MS);
            push({
                key: `objective.stalled:${o.id}:no_movement:${iso(movedMs)}${periodOf(lateMs, repeatEveryHours)}`,
                class: 'objective.stalled',
                at,
                title: `Objective stalled: ${shown(o.title)} (no movement for ${hours} h)`,
                about: `objective:${o.id}`,
                data: { ...common, reason: 'no_movement', since: iso(movedMs), hours, staleAfterHours },
            });
        }
        if (progress.kind === 'quantified' && progress.overdue) {
            const deadlineMs = deadlineMsOf(o.deadline);
            const hours = round1((nowMs - deadlineMs) / HOUR_MS);
            push({
                key: `objective.stalled:${o.id}:deadline_passed:${iso(deadlineMs)}${periodOf(nowMs - deadlineMs, repeatEveryHours)}`,
                class: 'objective.stalled',
                at,
                title: `Objective stalled: ${shown(o.title)} (deadline passed ${hours} h ago)`,
                about: `objective:${o.id}`,
                data: { ...common, reason: 'deadline_passed', since: iso(deadlineMs), hours, staleAfterHours },
            });
        }
    }

    const titleOfObjective = id => doc.objectives.find(o => o.id === id)?.title ?? null;
    const closedIds = kind => new Set(ofKind(kind).map(ev => ev.id));

    const resolved = closedIds('approval.resolved');
    for (const ev of ofKind('approval.requested')) {
        if (resolved.has(ev.id)) continue;
        const requestedMs = msOf(ev.t);
        const agingAfterHours = ev.agingAfterHours ?? approvalAgingHours;
        const lateMs = nowMs - requestedMs - agingAfterHours * HOUR_MS;
        if (lateMs <= 0) continue;
        const hours = round1((nowMs - requestedMs) / HOUR_MS);
        push({
            key: `approval.aging:${ev.id}:${iso(requestedMs)}${periodOf(lateMs, repeatEveryHours)}`,
            class: 'approval.aging',
            at,
            title: `Approval waiting for ${hours} h${ev.waitingOn ? ` on ${shown(ev.waitingOn)}` : ''}`,
            about: `approval:${ev.id}`,
            data: {
                approvalId: ev.id,
                objectiveId: ev.objectiveId ?? null,
                objectiveTitle: titleOfObjective(ev.objectiveId),
                waitingOn: ev.waitingOn ?? null,
                requestedAt: iso(requestedMs),
                hours,
                agingAfterHours,
            },
        });
    }

    const answered = closedIds('counterparty.answered');
    for (const ev of ofKind('counterparty.asked')) {
        if (answered.has(ev.id)) continue;
        const askedMs = msOf(ev.t);
        const dueMs = absent(ev.dueAt) ? askedMs + counterpartyOverdueHours * HOUR_MS : deadlineMsOf(ev.dueAt);
        const lateMs = nowMs - dueMs;
        if (lateMs <= 0) continue;
        const hoursOverdue = round1(lateMs / HOUR_MS);
        push({
            key: `counterparty.overdue:${ev.id}:${iso(dueMs)}${periodOf(lateMs, repeatEveryHours)}`,
            class: 'counterparty.overdue',
            at,
            title: `Overdue by ${hoursOverdue} h: ${ev.role}${ev.actorId ? ` ${shown(ev.actorId)}` : ''}`,
            about: `counterparty:${ev.actorId ?? ev.role}`,
            data: {
                askId: ev.id,
                objectiveId: ev.objectiveId ?? null,
                objectiveTitle: titleOfObjective(ev.objectiveId),
                role: ev.role,
                actorId: ev.actorId ?? null,
                askedAt: iso(askedMs),
                dueAt: iso(dueMs),
                hoursOverdue,
            },
        });
    }

    return records;
}

// ── 4. THE EVENTS, FROM WHAT THE PLATFORM RECORDS ────────────────────────────────────────────────────────────────

/** The outcome kinds of an attempt that the counterparty answered (relationship-graph.js CHANNEL_OUTCOME_KINDS). */
const ANSWERED_KINDS = new Set(['answered', 'replied_fast']);

/**
 * The evaluator's events, from what the platform already records (docs/objectives.md § the events). Pure: no
 * free text is read, only fields.
 *
 * - `questions`: the questions of the business's thread (docs/questions.md), each `{ id, t, state, waitsFor,
 *   file, element, closedAt }`. A question is an approval that waits from `t`: `approval.requested`. One that
 *   is `answered` or `withdrawn` is also `approval.resolved` at `closedAt`. A question whose `file` is the
 *   objectives document (`documentPath`: the address or the ref ends with it) and whose `element` is an
 *   objective's id names that objective.
 * - `ledgerEvents`: the actor event ledger (relationship-graph.js). An outbound event with an `ask` is
 *   `counterparty.asked`: the ask's `id` (absent: the event's), its `role`, `dueAt` and `objectiveId`, and the
 *   event's first actor. It is answered (`counterparty.answered`) by the first later event that says
 *   `answers: <ask id>`, or, with none, by the first later event of the same actor that is `inbound` or whose
 *   `outcomeKind` is `answered` or `replied_fast`. An answer to an ask that names an objective is also
 *   `objective.progress` on it: the objective moved.
 *
 * An ask whose `role` is not a counterparty role is returned as it is: the evaluator throws on it and names
 * it, so a sweep never passes over an ask it could not read.
 */
export function objectiveEventsFrom({ document = null, documentPath = null, questions = [], ledgerEvents = [] } = {}) {
    if (!Array.isArray(questions)) throw new Error('questions must be an array.');
    if (!Array.isArray(ledgerEvents)) throw new Error('ledgerEvents must be an array.');
    const objectiveIds = new Set((isObject(document) && Array.isArray(document.objectives) ? document.objectives : []).map(o => o?.id).filter(nonEmptyStr));
    const events = [];

    for (const q of questions) {
        if (!isObject(q) || !nonEmptyStr(q.id) || !isTime(q.t)) continue;
        const ofDocument = nonEmptyStr(documentPath) && nonEmptyStr(q.file) && (q.file === documentPath || q.file.endsWith(`/${documentPath}`));
        const objectiveId = ofDocument && objectiveIds.has(q.element) ? q.element : null;
        const waitingOn = Array.isArray(q.waitsFor) && nonEmptyStr(q.waitsFor[0]) ? q.waitsFor[0] : null;
        events.push({ kind: 'approval.requested', id: q.id, t: q.t, objectiveId, waitingOn });
        if ((q.state === 'answered' || q.state === 'withdrawn') && isTime(q.closedAt)) events.push({ kind: 'approval.resolved', id: q.id, t: q.closedAt });
    }

    const ordered = ledgerEvents
        .map((ev, i) => ({ ev, i, ms: isObject(ev) && typeof ev.t === 'string' ? Date.parse(ev.t) : NaN }))
        .filter(e => Number.isFinite(e.ms))
        .sort((a, b) => a.ms - b.ms || a.i - b.i);
    const actorsOf = ev => [...(Array.isArray(ev.actorIds) ? ev.actorIds : []), ...(nonEmptyStr(ev.targetActorId) ? [ev.targetActorId] : [])];
    const open = [];
    const answer = (ask, ev) => {
        events.push({ kind: 'counterparty.answered', id: ask.id, t: ev.t });
        if (ask.objectiveId !== null) events.push({ kind: 'objective.progress', objectiveId: ask.objectiveId, t: ev.t });
        open.splice(open.indexOf(ask), 1);
    };
    for (const { ev, ms } of ordered) {
        if (nonEmptyStr(ev.answers)) {
            const ask = open.find(a => a.id === ev.answers);
            if (ask) answer(ask, ev);
        } else if (ev.direction === 'inbound' || ANSWERED_KINDS.has(ev.outcomeKind)) {
            // It closes the asks made before it. An attempt that itself asks stays open: that the call was picked
            // up does not say the question in it was answered.
            const actors = actorsOf(ev);
            for (const ask of open.filter(a => a.ms < ms && actors.includes(a.actorId))) answer(ask, ev);
        }
        if (isObject(ev.ask) && ev.direction === 'outbound') {
            const ask = {
                id: nonEmptyStr(ev.ask.id) ? ev.ask.id : ev.id,
                ms,
                actorId: actorsOf(ev)[0] ?? null,
                objectiveId: nonEmptyStr(ev.ask.objectiveId) ? ev.ask.objectiveId : null,
            };
            events.push({ kind: 'counterparty.asked', id: ask.id, t: ev.t, role: ev.ask.role, actorId: ask.actorId, objectiveId: ask.objectiveId, dueAt: ev.ask.dueAt ?? null });
            open.push(ask);
        }
    }
    return events;
}

// ── 5. SPEND STALLS, REPEAT HOLDS, GRADUATIONS AND CRITIQUE RECORDS ──────────────────────────────────────────────

export const EXTENDED_OBJECTIVE_RECORD_CLASSES = Object.freeze([
    'objective.spend_stalled',
    'objective.repeat_hold',
    'objective.graduated',
]);

export const CRITIQUE_STATUSES = Object.freeze(['open', 'probing', 'confirmed', 'refuted', 'resolved']);

export const GRADUATION_TARGET_ROLES = Object.freeze(['review_chair', 'supervisor', 'consumers']);

export const DEFAULT_MAX_SPEND_DELTA_USD = 50;
export const DEFAULT_MAX_CONSECUTIVE_HOLDS = 2;

const CRITIQUE_STATUS_SET = new Set(CRITIQUE_STATUSES);
const PROGRESS_ADVANCE_KINDS = new Set(['objective.progress', 'objective.phase_advanced']);
const HOLD_VERDICTS = new Set(['hold', 'on_hold', 'defer', 'deferred', 'internal', 'internal_only']);
const INTERNAL_SCOPES = new Set(['internal', 'internal_only']);
const GRADUATION_EVENT_KINDS = new Set([
    'objective.milestone_published',
    'objective.report_published',
    'objective.certified',
]);

const nonNegative = n => finite(n) && n >= 0;
const positiveInt = n => Number.isInteger(n) && n >= 1;

function rawObjectiveMap(document) {
    const map = new Map();
    if (isObject(document) && Array.isArray(document.objectives)) {
        for (const o of document.objectives) {
            if (isObject(o) && nonEmptyStr(o.id)) map.set(o.id, o);
        }
    }
    return map;
}

function resolveRoleTarget(value, fallback) {
    if (nonEmptyStr(value)) return value.trim();
    return fallback;
}

function resolveConsumersTarget(value) {
    if (Array.isArray(value)) {
        const list = value.filter(nonEmptyStr).map(v => v.trim());
        if (list.length) return list;
    }
    if (nonEmptyStr(value)) return [value.trim()];
    return ['role:consumers'];
}

/**
 * Validate a first-class falsifiable critique record for an objective:
 * `{ id, objectiveId, hypothesis, probe, version, status }`.
 * Status must be one of `'open' | 'probing' | 'confirmed' | 'refuted' | 'resolved'`.
 * Returns `{ valid, errors }`.
 */
export function validateCritiqueRecord(record) {
    if (!isObject(record)) return { valid: false, errors: ['A critique record must be an object.'] };
    const errors = [];
    const bad = message => errors.push(message);
    if (!nonEmptyStr(record.id) || !ID_RE.test(record.id)) bad('id must be an identifier (letters, digits, ., _, :, /, -).');
    if (!nonEmptyStr(record.objectiveId) || !ID_RE.test(record.objectiveId)) bad('objectiveId must be an identifier (letters, digits, ., _, :, /, -).');
    if (!nonEmptyStr(record.hypothesis)) bad('hypothesis must be a non-empty string.');
    if (!nonEmptyStr(record.probe)) bad('probe must be a non-empty string.');
    if (!positiveInt(record.version)) bad('version must be a positive integer.');
    if (!CRITIQUE_STATUS_SET.has(record.status)) bad(`status must be one of: ${CRITIQUE_STATUSES.join(', ')}.`);
    if (!absent(record.createdAt) && !isTime(record.createdAt)) bad('createdAt must be a time (ISO 8601 or epoch milliseconds) or null.');
    if (!absent(record.updatedAt) && !isTime(record.updatedAt)) bad('updatedAt must be a time (ISO 8601 or epoch milliseconds) or null.');
    if (!absent(record.resolvedAt) && !isTime(record.resolvedAt)) bad('resolvedAt must be a time (ISO 8601 or epoch milliseconds) or null.');
    if (!absent(record.author) && !nonEmptyStr(record.author)) bad('author must be a non-empty string or null.');
    return { valid: errors.length === 0, errors };
}

/**
 * Evaluate `objective.spend_stalled`: fires for open, unmet objectives whose cumulative spend delta
 * (`objective.spend` events with `amountUsd`) since the last `objective.progress` or `objective.phase_advanced`
 * event strictly exceeds `maxSpendDeltaUsd` (per-objective override, else caller option, else default).
 */
export function evaluateSpendStalled(document, events, now, {
    appendedKeys = [],
    maxSpendDeltaUsd = DEFAULT_MAX_SPEND_DELTA_USD,
} = {}) {
    const nowMs = instantMs(now, 'now');
    const at = iso(nowMs);
    const doc = createObjectivesDocument(document);
    const rawById = rawObjectiveMap(document);
    if (!Array.isArray(events)) throw new Error('events must be an array.');
    if (!positive(maxSpendDeltaUsd)) throw new Error('maxSpendDeltaUsd must be a positive number.');
    const skip = new Set(appendedKeys);

    const lastProgress = new Map();
    const spends = [];
    events.forEach((ev, i) => {
        if (!isObject(ev) || (!PROGRESS_ADVANCE_KINDS.has(ev.kind) && ev.kind !== 'objective.spend')) return;
        const errors = [];
        if (!nonEmptyStr(ev.objectiveId)) errors.push('objectiveId is required.');
        if (!isTime(ev.t)) errors.push('t must be a time (ISO 8601 or epoch milliseconds).');
        if (ev.kind === 'objective.spend' && !nonNegative(ev.amountUsd)) errors.push('amountUsd must be a non-negative number.');
        if (errors.length) throw new Error(`Invalid ${ev.kind} event at events[${i}]: ${errors.join(' ')}`);
        const ms = msOf(ev.t);
        if (ms > nowMs) return;
        if (PROGRESS_ADVANCE_KINDS.has(ev.kind)) {
            if (ms > (lastProgress.get(ev.objectiveId) ?? -Infinity)) lastProgress.set(ev.objectiveId, ms);
        } else {
            spends.push({ objectiveId: ev.objectiveId, ms, amountUsd: ev.amountUsd });
        }
    });

    const records = [];
    for (const o of doc.objectives) {
        if (o.status !== 'open' || reached(o)) continue;
        const raw = rawById.get(o.id);
        const limit = positive(raw?.maxSpendDeltaUsd) ? raw.maxSpendDeltaUsd : maxSpendDeltaUsd;
        const sinceMs = lastProgress.get(o.id) ?? -Infinity;
        let spendTotal = 0;
        let spendEventCount = 0;
        for (const s of spends) {
            if (s.objectiveId === o.id && s.ms > sinceMs) {
                spendTotal += s.amountUsd;
                spendEventCount++;
            }
        }
        const spendDeltaUsd = round4(spendTotal);
        if (spendDeltaUsd <= limit) continue;
        const since = sinceMs === -Infinity ? null : iso(sinceMs);
        const key = `objective.spend_stalled:${o.id}:${since ?? 'origin'}:${limit}`;
        if (skip.has(key)) continue;
        skip.add(key);
        records.push({
            key,
            class: 'objective.spend_stalled',
            at,
            title: `Objective spend stalled: ${shown(o.title)} ($${spendDeltaUsd} spent without progress, limit $${limit})`,
            about: `objective:${o.id}`,
            data: {
                objectiveId: o.id,
                kind: o.kind,
                title: o.title,
                blocker: o.blocker,
                waitingOn: o.waitingOn,
                spendDeltaUsd,
                maxSpendDeltaUsd: limit,
                since,
                spendEventCount,
            },
        });
    }
    return records;
}

/**
 * Evaluate `objective.repeat_hold`: fires for open, unmet objectives when at least `maxConsecutiveHolds`
 * consecutive evaluations/reviews (`objective.evaluation` or `objective.review`) remain on hold or
 * internal-only scope. An evaluation/review that advances or opens external scope resets the streak.
 */
export function evaluateRepeatHold(document, events, now, {
    appendedKeys = [],
    maxConsecutiveHolds = DEFAULT_MAX_CONSECUTIVE_HOLDS,
} = {}) {
    const nowMs = instantMs(now, 'now');
    const at = iso(nowMs);
    const doc = createObjectivesDocument(document);
    const rawById = rawObjectiveMap(document);
    if (!Array.isArray(events)) throw new Error('events must be an array.');
    if (!positiveInt(maxConsecutiveHolds)) throw new Error('maxConsecutiveHolds must be a positive integer.');
    const skip = new Set(appendedKeys);

    const reviews = [];
    events.forEach((ev, i) => {
        if (!isObject(ev) || (ev.kind !== 'objective.evaluation' && ev.kind !== 'objective.review')) return;
        const errors = [];
        if (!nonEmptyStr(ev.objectiveId)) errors.push('objectiveId is required.');
        if (!isTime(ev.t)) errors.push('t must be a time (ISO 8601 or epoch milliseconds).');
        if (errors.length) throw new Error(`Invalid ${ev.kind} event at events[${i}]: ${errors.join(' ')}`);
        const ms = msOf(ev.t);
        if (ms <= nowMs) reviews.push({ ev, ms, i });
    });
    reviews.sort((a, b) => a.ms - b.ms || a.i - b.i);

    const isHoldEvent = ev => {
        const verdict = ev.decision ?? ev.verdict ?? ev.outcome ?? null;
        if (typeof verdict === 'string' && HOLD_VERDICTS.has(verdict.toLowerCase())) return true;
        if (typeof ev.scope === 'string' && INTERNAL_SCOPES.has(ev.scope.toLowerCase())) return true;
        return ev.internalOnly === true || ev.hold === true;
    };

    const records = [];
    for (const o of doc.objectives) {
        if (o.status !== 'open' || reached(o)) continue;
        const raw = rawById.get(o.id);
        const limit = positiveInt(raw?.maxConsecutiveHolds) ? raw.maxConsecutiveHolds : maxConsecutiveHolds;
        let consecutiveHolds = 0;
        let firstHoldMs = null;
        let lastHoldMs = null;
        let lastScope = null;
        let lastVerdict = null;
        for (const { ev, ms } of reviews) {
            if (ev.objectiveId !== o.id) continue;
            if (isHoldEvent(ev)) {
                if (consecutiveHolds === 0) firstHoldMs = ms;
                consecutiveHolds++;
                lastHoldMs = ms;
                lastScope = typeof ev.scope === 'string' ? ev.scope : (ev.internalOnly === true ? 'internal_only' : null);
                const verdict = ev.decision ?? ev.verdict ?? ev.outcome ?? null;
                lastVerdict = typeof verdict === 'string' ? verdict : (ev.hold === true ? 'hold' : null);
            } else {
                consecutiveHolds = 0;
                firstHoldMs = null;
                lastHoldMs = null;
                lastScope = null;
                lastVerdict = null;
            }
        }
        if (consecutiveHolds < limit) continue;
        const firstHoldAt = iso(firstHoldMs);
        const lastHoldAt = iso(lastHoldMs);
        const key = `objective.repeat_hold:${o.id}:${firstHoldAt}:${consecutiveHolds}`;
        if (skip.has(key)) continue;
        skip.add(key);
        records.push({
            key,
            class: 'objective.repeat_hold',
            at,
            title: `Objective repeated hold: ${shown(o.title)} (${consecutiveHolds} consecutive holds)`,
            about: `objective:${o.id}`,
            data: {
                objectiveId: o.id,
                kind: o.kind,
                title: o.title,
                blocker: o.blocker,
                waitingOn: o.waitingOn,
                consecutiveHolds,
                maxConsecutiveHolds: limit,
                firstHoldAt,
                lastHoldAt,
                lastScope,
                lastVerdict,
            },
        });
    }
    return records;
}

/**
 * Evaluate `objective.graduated`: fires when an objective publishes or certifies a milestone or report
 * (`objective.milestone_published`, `objective.report_published`, `objective.certified`), returning
 * structured role targets (`review_chair`, `supervisor`, `consumers`) inside `data.roleTargets`.
 */
export function evaluateObjectiveGraduations(document, events, now, {
    appendedKeys = [],
    roleTargets = {},
} = {}) {
    const nowMs = instantMs(now, 'now');
    const at = iso(nowMs);
    const doc = createObjectivesDocument(document);
    const rawById = rawObjectiveMap(document);
    const byId = new Map(doc.objectives.map(o => [o.id, o]));
    if (!Array.isArray(events)) throw new Error('events must be an array.');
    const skip = new Set(appendedKeys);

    const records = [];
    events.forEach((ev, i) => {
        if (!isObject(ev) || !GRADUATION_EVENT_KINDS.has(ev.kind)) return;
        const eventId = nonEmptyStr(ev.id) ? ev.id : (nonEmptyStr(ev.milestoneId) ? ev.milestoneId : (nonEmptyStr(ev.artifactId) ? ev.artifactId : null));
        const errors = [];
        if (!eventId) errors.push('id (or milestoneId/artifactId) is required.');
        if (!nonEmptyStr(ev.objectiveId)) errors.push('objectiveId is required.');
        if (!isTime(ev.t)) errors.push('t must be a time (ISO 8601 or epoch milliseconds).');
        if (errors.length) throw new Error(`Invalid ${ev.kind} event at events[${i}]: ${errors.join(' ')}`);
        const ms = msOf(ev.t);
        if (ms > nowMs) return;
        const objective = byId.get(ev.objectiveId);
        if (!objective) return;
        const raw = rawById.get(objective.id);
        const evTargets = isObject(ev.targets) ? ev.targets : {};
        const objTargets = isObject(raw?.roleTargets) ? raw.roleTargets : {};
        const baseTargets = isObject(roleTargets) ? roleTargets : {};
        const resolvedTargets = {
            review_chair: resolveRoleTarget(evTargets.review_chair ?? objTargets.review_chair ?? baseTargets.review_chair, 'role:review_chair'),
            supervisor: resolveRoleTarget(evTargets.supervisor ?? objTargets.supervisor ?? baseTargets.supervisor, 'role:supervisor'),
            consumers: resolveConsumersTarget(evTargets.consumers ?? objTargets.consumers ?? baseTargets.consumers),
        };
        const graduatedAt = iso(ms);
        const key = `objective.graduated:${objective.id}:${eventId}:${ev.kind}`;
        if (skip.has(key)) return;
        skip.add(key);
        records.push({
            key,
            class: 'objective.graduated',
            at,
            title: `Objective graduated: ${shown(objective.title)} (${ev.kind.replace('objective.', '')})`,
            about: `objective:${objective.id}`,
            data: {
                objectiveId: objective.id,
                kind: objective.kind,
                title: objective.title,
                graduationKind: ev.kind,
                milestoneId: eventId,
                artifact: nonEmptyStr(ev.artifact) ? ev.artifact.trim() : null,
                version: (finite(ev.version) || nonEmptyStr(ev.version)) ? ev.version : null,
                graduatedAt,
                roleTargets: resolvedTargets,
            },
        });
    });
    return records;
}
