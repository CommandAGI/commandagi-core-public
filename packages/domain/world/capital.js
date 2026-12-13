/**
 * The capital faucets' published files (docs/capital.md § cycles, § files): which cycle a record belongs to, and how a
 * cycle's file takes new records. Pure: no clock, no I/O. A faucet's publish step folds by these rules on the platform
 * (capital-publish.js, docs/capital.md § how it works).
 *
 * One rule names every cycle: `<year>-<period>`, in UTC.
 *   - A faucet that runs in rounds (topics, calls, batches, competitions) names the quarter of the round's opening
 *     day as a season: WINTER (Jan–Mar), SPRING (Apr–Jun), SUMMER (Jul–Sep), FALL (Oct–Dec). `2026-FALL`. Its file is
 *     `<cycle>.json`: the round's records, the newest of each thing, and their events (opens, closes).
 *   - A faucet that is a stream (filings, awards) names the month of the record's day. `2026-11`. Its file is
 *     `<cycle>.jsonl`: one record a line, appended; an amounts line adds a Form D's money to a held key (`streamText`), and readers combine a key's lines (`combineLines`).
 */

import { checkValue, csvObjects } from './statistics.js';

export const SEASONS = Object.freeze(['WINTER', 'SPRING', 'SUMMER', 'FALL']);

/**
 * How each class is filed: `kind` (rounds or stream), `day` (the data field that dates the cycle; `at` when absent) and,
 * for rounds, the fields that are its events (`events`), for a stream its one event (`event`, dated by `day`) and, for both,
 * the data fields that name participants beside the record's `about` (`participants`: field -> id prefix; docs/capital.md § events).
 */
export const CYCLE_RULES = Object.freeze({
    'sbir.topic': { kind: 'rounds', day: 'opens', events: { opens: 'opens', closes: 'closes' }, participants: { agency: 'agency' } },
    'dsip.topic': { kind: 'rounds', day: 'opens', events: { 'pre-release': 'preRelease', opens: 'opens', closes: 'closes' }, participants: { component: 'agency' } },
    'grants-gov.opportunity': { kind: 'rounds', day: 'opens', events: { opens: 'opens', closes: 'closes' }, participants: { agencyCode: 'agency' } },
    'eu-funding.topic': { kind: 'rounds', day: 'opens', events: { opens: 'opens', deadline: 'deadline' }, participants: { programme: 'programme' } },
    'innovate-uk.competition': { kind: 'rounds', day: 'opens', events: { opens: 'opens', closes: 'closes' }, participants: {} },
    'nsf.solicitation': { kind: 'rounds', day: 'opens', events: { opens: 'opens', closes: 'closes' }, participants: {} },
    'edgar.filing.*': { kind: 'stream', day: 'filed', event: 'filed', participants: {} },
    'nih.project': { kind: 'stream', day: 'noticeDate', event: 'awarded', participants: { institute: 'agency', organization: 'organization' } },
    'nsf.award': { kind: 'stream', day: 'awarded', event: 'awarded', participants: { uei: 'uei' } },
    'sam.opportunity.*': { kind: 'rounds', day: 'posted', events: { posted: 'posted', 'responses-due': 'responseDeadline' }, participants: { organizationCode: 'agency' } },
    'federal-register.*': { kind: 'stream', event: 'published', participants: {} },
    'sba.loan': { kind: 'stream', day: 'approved', event: 'approved', participants: { lender: 'organization', borrowerState: 'state' } },
    'usagov.challenge': { kind: 'rounds', day: 'opens', events: { opens: 'opens', closes: 'closes' }, participants: { agency: 'agency' } },
    'usaspending.assistance': { kind: 'stream', day: 'modified', event: 'modified', participants: { agency: 'agency', subAgency: 'agency' } },
    // Founder programs (docs/applications.md): a page read is a stream; the program a model agent reads from its pages is a round.
    'program.page': { kind: 'stream', day: 'readAt', event: 'read', participants: {} },
    // `listed`: the first day a read saw the program on its own page. A rolling program has no open or close day, and
    // without one dated event the matcher, which takes its candidates from the events, would never see it.
    'founder-program': { kind: 'rounds', day: 'opens', events: { listed: 'listed', opens: 'opens', closes: 'closes' }, participants: {} },
});

const DAY = /^(\d{4})-(\d{2})-\d{2}/;

/** The rule of a class: its own entry, else a family glob (`edgar.filing.*`), else null. */
export function ruleOf(cls) {
    if (Object.hasOwn(CYCLE_RULES, cls)) return CYCLE_RULES[cls];
    const glob = Object.keys(CYCLE_RULES).find(g => g.endsWith('*') && cls.startsWith(g.slice(0, -1)));
    return glob ? CYCLE_RULES[glob] : null;
}

/** `2026-10-28` → `2026-FALL`. */
export function seasonOf(day) {
    const m = DAY.exec(String(day ?? ''));
    if (!m) throw new Error(`capital: a day is YYYY-MM-DD, not ${JSON.stringify(day)}`);
    return `${m[1]}-${SEASONS[Math.floor((Number(m[2]) - 1) / 3)]}`;
}

/** `2026-11-03` → `2026-11`. */
export function monthOf(day) {
    const m = DAY.exec(String(day ?? ''));
    if (!m) throw new Error(`capital: a day is YYYY-MM-DD, not ${JSON.stringify(day)}`);
    return `${m[1]}-${m[2]}`;
}

/** The cycle of a record and its file's name: `{ kind, cycle, file }`, or null for a class no rule files. */
export function cycleOf(record) {
    const rule = ruleOf(record.class);
    if (!rule) return null;
    const day = record.data?.[rule.day] ?? record.at;
    const cycle = rule.kind === 'rounds' ? seasonOf(day) : monthOf(day);
    return { kind: rule.kind, cycle, file: `${cycle}.${rule.kind === 'rounds' ? 'json' : 'jsonl'}` };
}

const slugOf = v => String(v).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The events of CommandAGI's Drive for the capital faucets (docs/capital.md § events): one folder a faucet, one file a month. */
export const eventFileOf = (faucet, occurredAt) => `events/capital/${faucet}/${monthOf(occurredAt)}.jsonl`;

/**
 * A cycle-file record as the world-model's events (`events/<topic>/<dataset>/<year>.jsonl`, docs/statistics.md): a round's
 * record gives one event for each dated field of its rule (opens, closes, deadline ...); a stream's record gives its one
 * event on its day. A row is the event's own fields (`event_type`, `occurred_at`, `participants`, `attributes`), its `key`
 * (the record's about, the kind and the day, so a moved date is a new line), `record` (the cycle record's key) and
 * provenance: `evidence` is `capital/<faucet>/<cycle file>#<about>` (a round) or `#<key>` (a stream), `source` the page the
 * record was read from, `observed_at` the read's time and `reader`. Participants are the record's `about`, then the ids
 * its rule names (`agency:<slug>`: a field read as written and only slugged, never interpreted). -> rows.
 */
export function eventsOf(entry, { faucet, file }) {
    const rule = ruleOf(entry.class);
    if (!rule) return [];
    const dates = rule.kind === 'rounds'
        ? Object.entries(rule.events ?? {}).map(([kind, field]) => [kind, entry.data?.[field]])
        : [[rule.event, rule.day ? entry.data?.[rule.day] : entry.at]];
    const participants = [entry.about];
    for (const [field, prefix] of Object.entries(rule.participants ?? {})) {
        const v = entry.data?.[field];
        if (v !== undefined && v !== null && String(v).trim() !== '') participants.push(`${prefix}:${slugOf(v)}`);
    }
    const p = entry.provenance ?? {};
    const out = [];
    for (const [kind, at] of dates) {
        if (!at || !DAY.test(String(at))) continue;
        const day = String(at).slice(0, 10);
        out.push({
            key: `${entry.about}:${kind}:${day}`, event_type: kind, occurred_at: day, participants: [...new Set(participants)],
            attributes: { faucet, class: entry.class, title: entry.title, ...(entry.data?.url ? { url: entry.data.url } : {}), ...(entry.data?.status ? { status: entry.data.status } : {}) },
            record: entry.key, evidence: `capital/${faucet}/${file}#${rule.kind === 'rounds' ? entry.about : entry.key}`,
            source: p.url ?? '', observed_at: p.fetchedAt ?? '', reader: p.reader ?? '',
        });
    }
    return out;
}

/** The events of a round's file (`foldRound`'s result) or of a stream's lines (combined by key), as rows of their month's file. -> Map(path -> rows). */
export function eventFilesOf({ faucet, file, round = null, lines = null }) {
    const entries = round ? round.records : [...combineLines(lines).values()];
    const files = new Map();
    for (const e of entries) {
        for (const row of eventsOf(e, { faucet, file })) {
            const path = eventFileOf(faucet, row.occurred_at);
            if (!files.has(path)) files.set(path, []);
            files.get(path).push(row);
        }
    }
    return files;
}

const CLOSING = Object.freeze(['closes', 'deadline', 'responses-due']);

/**
 * The matcher's candidates, from the events of `events/capital/` (`rows`, any order): each round's `about` with its newest
 * observed close, kept when that day is `today` or later, and each round with a close in no event, which is rolling. A
 * moved close day is a later `observed_at` on a new line, so the newest-observed close is the current one. Streams
 * (filings, awards) are not rounds and give none. -> [{ about, faucet, record, closes, rolling, evidence }], sorted by about.
 * `evidence` is `capital/<faucet>/<cycle file>#<about>`, the record the matcher then reads: a status that changed leaves the
 * event lines as they are, so the record, not the event, says whether the topic is still open (`isOpenTopic`).
 */
export function openCandidates(rows, today) {
    const byAbout = new Map();
    for (const r of rows) {
        if (ruleOf(r.attributes?.class ?? '')?.kind !== 'rounds') continue;
        const a = byAbout.get(r.participants?.[0]) ?? { any: null, close: null };
        const newer = (x, y) => !x || (y.observed_at ?? '') > (x.observed_at ?? '') || ((y.observed_at ?? '') === (x.observed_at ?? '') && y.occurred_at > x.occurred_at);
        if (newer(a.any, r)) a.any = r;
        if (CLOSING.includes(r.event_type) && newer(a.close, r)) a.close = r;
        byAbout.set(r.participants?.[0], a);
    }
    const out = [];
    for (const [about, { any, close }] of byAbout) {
        const row = close ?? any;
        if (close && close.occurred_at < today) continue;
        out.push({ about, faucet: row.attributes.faucet, record: row.record, closes: close ? close.occurred_at : null, rolling: !close, evidence: row.evidence });
    }
    return out.sort((x, y) => (x.about < y.about ? -1 : 1));
}

/** The lines an events file takes: the rows whose key it does not hold, in time order. Append-only; a held line is never touched. */
export function eventText(existingText, rows) {
    const existing = String(existingText ?? '');
    const held = new Set(existing.split('\n').filter(Boolean).map(l => JSON.parse(l).key));
    const fresh = rows.filter(r => !held.has(r.key) && held.add(r.key));
    fresh.sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : a.key < b.key ? -1 : 1));
    return { text: existing + fresh.map(r => `${JSON.stringify(r)}\n`).join(''), appended: fresh.length };
}

/** A record as a cycle file holds it: the record's own fields and its provenance (who read it, how, from where, when). */
export const entryOf = (record, provenance) => ({
    key: record.key, class: record.class, at: record.at, title: record.title, about: record.about, data: record.data,
    ...(record.terms ? { terms: record.terms } : {}), provenance,
});

const newer = (a, b) => String(a.provenance?.fetchedAt ?? '') > String(b.provenance?.fetchedAt ?? '') || (a.provenance?.fetchedAt === b.provenance?.fetchedAt && a.key >= b.key);

/**
 * A round's file with `entries` folded in: one record for each thing (`about`), the newest read of it winning, sorted
 * by `about`; and its events, one for each dated field of the rule (`{ at, kind, about }`), sorted by time. `existing` is
 * the file as it is (null: none yet). The file says its faucet, cycle and rule.
 */
export function foldRound(existing, entries, { faucet, cycle }) {
    const byAbout = new Map((existing?.records ?? []).map(e => [e.about, e]));
    for (const e of entries) {
        const was = byAbout.get(e.about);
        if (!was || newer(e, was)) byAbout.set(e.about, was ? withHeldWords(e, was) : e);
    }
    const records = [...byAbout.values()].sort((a, b) => (a.about < b.about ? -1 : a.about > b.about ? 1 : 0));
    const events = [];
    for (const e of records) {
        for (const [kind, field] of Object.entries(ruleOf(e.class)?.events ?? {})) {
            const at = e.data?.[field];
            if (at) events.push({ at, kind, about: e.about });
        }
    }
    events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.about < b.about ? -1 : a.about > b.about ? 1 : 0));
    return { faucet, cycle, rule: 'docs/capital.md § cycles', records, events };
}

/**
 * A topic's own words (docs/capital.md § topics' full text). The listings give a title, and SBIR.gov a summary cut at
 * 500 characters; the topic's description is a second read of its page or door (an adapter's `detail`), or comes with
 * the listing (the EU portal's search). It is kept as the source published it, never summarised or interpreted:
 * `data.description` (a string, or null when the source holds none), `descriptionFormat` (`text` or `html`),
 * `descriptionUrl` (where it was read) and, for a second read, `descriptionReadAt`. A round file is rewritten by `foldRound`
 * and a newer read of a topic replaces the older one, so a read of a topic whose key is unchanged carries the held
 * detail (`planDetail`): a topic is read once while it is unchanged.
 */
export const DESCRIPTION_FIELDS = Object.freeze(['description', 'descriptionFormat', 'descriptionUrl', 'descriptionReadAt']);

/**
 * A newer read of a record with the words the held record of the same key already has. A listing carries neither a
 * description nor an attachment, so whoever rewrites a round (`foldRound`: a faucet's publish step) must carry them,
 * or its write drops what a second or third read took. Only an unchanged key carries (a moved date is a new key, read
 * again); a field the newer read has stays the newer read's; the held attachment is dropped when the record now lists a
 * newer document.
 */
const HELD_WORDS = Object.freeze([...DESCRIPTION_FIELDS, 'topicNumber', 'solicitation', 'objective', 'phase1', 'phase2', 'phase3', 'keywords', 'eligibility', 'awardCeiling', 'awardFloor', 'documents', 'attachment']);
export function withHeldWords(entry, was) {
    if (!was || was.key !== entry.key) return entry;
    const carried = {};
    for (const f of HELD_WORDS) {
        if (entry.data?.[f] !== undefined || was.data?.[f] === undefined) continue;
        if (f === 'attachment') {
            const doc = newestDocument(entry.data?.documents ?? was.data.documents);
            if (doc && was.data.attachment?.url !== doc.url) continue;
        }
        carried[f] = was.data[f];
    }
    return Object.keys(carried).length ? { ...entry, data: { ...entry.data, ...carried } } : entry;
}

const closeDay = data => {
    const v = data?.closes ?? data?.deadline ?? null;
    return v ? String(v).slice(0, 10) : null;
};

/**
 * Whether a topic is open on `today` for the matcher: not forecast or closed, and its close day (`closes`, or `deadline`)
 * not passed. A posted topic with no close day is rolling, and is open.
 */
export function isOpenTopic(data, today) {
    if (['forecasted', 'closed', 'archived'].includes(data?.status)) return false;
    const close = closeDay(data);
    return close === null || close >= today;
}

/**
 * Which of a round's `entries` need a detail read, and the entries with the detail they already have. `existing` is the
 * round's file as it is (null: none). An entry whose adapter has a `detail` and whose held record has the same key and
 * a `descriptionReadAt` takes that record's detail fields (`detail.fields` and DESCRIPTION_FIELDS); else, when the
 * topic is open and `detail.wants` it, it is to be read (once for the same about and key). A held record that the listing
 * no longer shows, with no words, is read too and joins `entries`. → { entries, toRead } (`toRead` are members of `entries`).
 */
export function planDetail(entries, existing, { today, adapterOf }) {
    const held = new Map((existing?.records ?? []).map(r => [r.about, r]));
    const toRead = [];
    const out = entries.map(entry => {
        const detail = adapterOf(entry)?.detail;
        if (!detail) return entry;
        const was = held.get(entry.about);
        if (was && was.key === entry.key && was.data?.descriptionReadAt) {
            const carried = Object.fromEntries([...DESCRIPTION_FIELDS, ...detail.fields].filter(f => was.data[f] !== undefined).map(f => [f, was.data[f]]));
            return { ...entry, data: { ...entry.data, ...carried } };
        }
        // A topic that two listings both carry (same about and key) is read once.
        if (isOpenTopic(entry.data, today) && detail.wants(entry.data, today) && !toRead.some(r => r.about === entry.about && r.key === entry.key)) toRead.push(entry);
        return entry;
    });
    // A held record the listing no longer shows (the EU search drops forthcoming topics that its topic pages still hold)
    // is read too while it is open and has no words: its entry is the held record, folded back as it is read.
    const listed = new Set(entries.map(e => e.about));
    const stale = [];
    for (const was of held.values()) {
        const detail = adapterOf(was)?.detail;
        if (!detail || listed.has(was.about) || was.data?.descriptionReadAt || typeof was.data?.description === 'string') continue;
        if (isOpenTopic(was.data, today) && detail.wants(was.data, today)) { stale.push(was); toRead.push(was); }
    }
    return { entries: [...out, ...stale], toRead };
}

/** The document formats the reader takes by their grammars (`scripts/statistics/report-lib.mjs`, `documentText`). */
export const READABLE_DOCUMENTS = Object.freeze(['pdf', 'docx', 'html', 'htm', 'txt']);

/**
 * The newest of a topic's `documents` ({ name, type, url, at }) that the reader takes, by day: the publisher uploads a
 * call's files in one batch, a few seconds apart, so within the newest day the first listed wins (the publisher lists the
 * guidelines first). A document with no time is the oldest. null when none is readable.
 */
export function newestDocument(documents) {
    const readable = (documents ?? []).filter(d => d?.url && READABLE_DOCUMENTS.includes(d.type));
    const day = d => (d.at ?? '').slice(0, 10);
    return readable.reduce((best, d) => (best === null || day(d) > day(best) ? d : best), null);
}

/**
 * The Drive path of a topic's attachment text: `records/topics/<faucet>/<id>.txt`, the id being the topic's `about` after
 * its source prefix with every character outside letters, digits, `.` and `-` made `_` (an EU identifier has slashes).
 */
export const topicTextPath = (faucet, about) => `records/topics/${faucet}/${String(about).replace(/^[^:]*:/, '').replace(/[^A-Za-z0-9.-]/g, '_')}.txt`;

/**
 * A notice's attachment text (docs/capital.md § notice attachments): `data.attachment` = { name, type, url, bytes, sha256,
 * readAt, textPath, chars } for the newest readable document of `data.documents`; `textPath` is null when the document
 * holds no text (a scan). The text is kept as the reader took it, in the file `textPath` names. `readAttachments`
 * (source-attachment.js) takes it; a rewrite of the round keeps it for an unchanged key (`withHeldWords`).
 */
export const withAttachment = (entry, attachment) => ({ ...entry, data: { ...entry.data, attachment } });

/** An entry with the fields of a detail read laid over its data (the read's time as `descriptionReadAt`). */
export const withDetail = (entry, fields, readAt, field = 'descriptionReadAt') => ({ ...entry, data: { ...entry.data, ...fields, [field]: readAt } });

/**
 * How many of a round's open topics hold a description: { open, described }. A description is a non-empty string.
 */
export function describedShare(records, today) {
    const open = records.filter(r => isOpenTopic(r.data, today));
    return { open: open.length, described: open.filter(r => typeof r.data?.description === 'string' && r.data.description.trim() !== '').length };
}

/** How many of a round's open topics hold attachment text: { open, attached } (an attachment with a `textPath`). */
export function attachedShare(records, today) {
    const open = records.filter(r => isOpenTopic(r.data, today));
    return { open: open.length, attached: open.filter(r => typeof r.data?.attachment?.textPath === 'string').length };
}

/** The lines a stream's file takes: the entries whose key it does not hold yet, in time order, each one JSON line. */
export function streamLines(existingText, entries) {
    const held = new Set(String(existingText ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line).key));
    const fresh = entries.filter(e => !held.has(e.key) && held.add(e.key));
    fresh.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
    return fresh.map(e => `${JSON.stringify(e)}\n`).join('');
}

/** The kind of a line that adds fields to a held key: a Form D's amounts, read after the filing was first filed. */
export const AMOUNTS_KIND = 'amounts';

/**
 * The lines a stream's file takes (append-only: no held line is touched, none moves). A new key is a base line
 * (`streamLines`). A held key whose lines do not yet carry the amounts of its Form D, when the entry has them, gets one
 * more line of the kind `amounts`: `{ key, kind, class, at, about, data: <the amount fields>, provenance }`. A key
 * whose amounts are held gets nothing. -> { text: the file after, appended (base lines), amounts (amounts lines) }.
 */
export function streamText(existingText, entries) {
    const existing = String(existingText ?? '');
    const fresh = streamLines(existing, entries);
    const held = combineLines(existing.split('\n').filter(Boolean).map(l => JSON.parse(l)));
    const baseKeys = new Set(fresh.split('\n').filter(Boolean).map(l => JSON.parse(l).key));
    const extra = [];
    for (const e of entries) {
        const was = held.get(e.key);
        if (!was || baseKeys.has(e.key) || e.data?.amountsStatus !== 'read' || was.data?.amountsStatus === 'read') continue;
        const { accession, form, cik, company, filed, businessLocation, businessState, incorporated, fileNumber, items, filers, url, ...fields } = e.data;
        extra.push({ key: e.key, kind: AMOUNTS_KIND, class: e.class, at: e.at, about: e.about, data: fields, provenance: e.provenance });
    }
    extra.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
    const body = existing + fresh + extra.map(e => `${JSON.stringify(e)}\n`).join('');
    return { text: body, appended: fresh.split('\n').filter(Boolean).length, amounts: extra.length };
}

/**
 * A stream's lines as records, one for each key: the base line, with the fields of its `amounts` lines laid over its
 * data in file order (the newest wins), and the newest provenance. A reader counts these, never the lines: an
 * amounts line adds fields to a record and is no record of its own. -> Map(key -> record).
 */
export function combineLines(lines) {
    const out = new Map();
    for (const l of lines) {
        const was = out.get(l.key);
        if (!was) { out.set(l.key, l); continue; }
        if (l.kind === AMOUNTS_KIND) out.set(l.key, { ...was, data: { ...was.data, ...l.data }, provenance: l.provenance });
    }
    return out;
}

/**
 * The opportunity matcher's file (docs/capital.md § the threads that act on it): `records/opportunities/<cycle>.json`,
 * `<cycle>` the season of the day it was judged. Each record is one open topic or call that a model agent scored against
 * the capability profile; a program does not judge fit. The record names what it judged (`source`: the capital file,
 * the topic record's key and about) and how (`provenance`: the matcher, the topic's URL, the agent that read it, when,
 * the profile, and the topic record's own provenance as `from`).
 */
export const OPPORTUNITY_CLASS = 'capital.opportunity';
/** The private thread that judges the open calls (`capital/open-call-matcher/`); its file is `capital/open-call-matcher/<cycle>.json`. */
export const OPEN_CALL_MATCHER = 'open-call-matcher';
/** A fit this good and a close date more than DRAFT_DAYS away gets a proposal outline. */
export const DRAFT_FIT = 70;
export const DRAFT_DAYS = 21;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const HTTPS = /^https:\/\/\S+$/;
const text = v => typeof v === 'string' && v.trim() !== '';

/** What is wrong with one record of the matcher's file: [] when it holds its fields, its source and its provenance. */
export function opportunityProblems(r) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(why); };
    need(r?.class === OPPORTUNITY_CLASS, `class is ${OPPORTUNITY_CLASS}`);
    need(text(r?.key) && text(r?.about) && text(r?.title), 'key, about and title are words');
    const d = r?.data ?? {};
    need(text(d.topic) && text(d.agency), 'data.topic and data.agency are words');
    // A rolling grant (a posted Grants.gov opportunity with no close day) has `rolling: true` and `closes: null`; any other has a close day.
    // A precedent (an award that was made, README step 2) has no close day and is never open.
    if (d.precedent === true) need(d.closes === null && d.rolling !== true && d.draft === null, 'a precedent has closes null, is not rolling and has no draft');
    else if (d.rolling === true) need(d.closes === null, 'data.closes is null for a rolling opportunity');
    else need(ISO_DAY.test(String(d.closes ?? '')) && (d.rolling === undefined || d.rolling === false), 'data.closes is a day (YYYY-MM-DD)');
    need(Number.isInteger(d.fit) && d.fit >= 0 && d.fit <= 100, 'data.fit is a whole number from 0 to 100');
    need(Array.isArray(d.reasons) && d.reasons.length > 0 && d.reasons.every(text), 'data.reasons is a list of sentences');
    need(HTTPS.test(String(d.url ?? '')), 'data.url is the topic\'s https link');
    need(d.draft === null || (text(d.draft) && d.draft.startsWith(`${COMPANY_DRIVE}/${APPLICATIONS}/${applicationFolderOf(r?.about ?? '')}/`) && d.draft.endsWith('.page.tsx')),
        `data.draft is null or the .page.tsx of its application folder (${COMPANY_DRIVE}/${APPLICATIONS}/<about, ":" as "-">/: a record is in the system account's Drive, the folder in the company's)`);
    need(d.blockedBy === undefined || (Array.isArray(d.blockedBy) && d.blockedBy.every(f => ELIGIBILITY_FACTS.includes(f))), 'data.blockedBy is a list of eligibility facts');
    const s = r?.source ?? {};
    need(text(s.file) && s.file.startsWith('capital/') && text(s.key) && s.about === r?.about, 'source names the capital file, the topic record\'s key and its about');
    const p = r?.provenance ?? {};
    // An open call's pages are private by their sites' terms: only the private open-call matcher judges one, so the
    // public matcher's file never holds a program's record (docs/capital.md § open calls).
    const matcher = PROGRAM_FAUCETS.some(f => String(s.file ?? '').startsWith(`capital/${f}/`)) ? OPEN_CALL_MATCHER : 'opportunity-matcher';
    need(p.source === matcher && p.via === 'agent', `provenance.source is ${matcher}, via agent`);
    need(p.url === d.url, 'provenance.url is the topic\'s link');
    need(/^agent:\S+$/.test(String(p.reader ?? '')), 'provenance.reader is the agent that judged it (agent:<id>)');
    need(ISO_TIME.test(String(p.judgedAt ?? '')), 'provenance.judgedAt is an ISO time');
    need(p.profile === 'capital/opportunity-matcher/profile.md', 'provenance.profile is the profile it was judged against');
    const f = p.from ?? {};
    need(text(f.source) && HTTPS.test(String(f.url ?? '')) && text(f.reader) && ISO_TIME.test(String(f.fetchedAt ?? '')), 'provenance.from is the topic record\'s provenance (source, url, reader, fetchedAt)');
    return out;
}

/**
 * CommandAGI's own applications (docs/capital.md § applications). Each round it may apply to is one folder,
 * `companies/commandagi/applications/<the topic record's about, ":" as "-">/`, in the company's private tree:
 *   README.md              the round's fields, a two-column table `| field | value |` (APPLICATION_FIELDS)
 *   <draft>.page.tsx       the draft, in the SDK's page vocabulary: the documents app opens it and writes each edit back
 *   owner-steps.task.tsx   the owner's steps, with its subtasks; every one is assigned to the owner alone
 *   outcome.csv            append-only (OUTCOME_COLUMNS): what happened to the application, each row with its source
 * An agent writes the draft and the steps up to the owner's. Only the owner registers, signs and submits, so an outcome
 * row is written from a source the owner or the agency gave (a DSIP confirmation, a letter), never assumed.
 */
/** The Drive of CommandAGI the company (org-commandagi, owner decision 2026-11-11): its applications are there. */
export const COMPANY_DRIVE = 'cloud://home/org-commandagi';
/** The system account's Drive: the faucets' cycle files (`capital/<faucet>/<cycle>.json`) and the records are there. */
export const CAPITAL_DRIVE = 'cloud://home/user-commandagi';
/** An application's `record` (the address of a cycle file in {@link CAPITAL_DRIVE}) as its path in that Drive, or null. */
export const cycleFileOf = record => {
    const path = String(record ?? '').startsWith(`${CAPITAL_DRIVE}/`) ? String(record).slice(CAPITAL_DRIVE.length + 1) : '';
    return /^capital\/[^/]+\/\d{4}-(WINTER|SPRING|SUMMER|FALL)\.json$/.test(path) ? path : null;
};
export const APPLICATIONS = 'companies/commandagi/applications';
export const applicationFolderOf = about => String(about ?? '').replace(/:/g, '-');
export const APPLICATION_FIELDS = Object.freeze(['record', 'about', 'key', 'opportunity', 'program', 'form', 'closes', 'fit', 'draft', 'steps', 'outcome']);
export const OUTCOME_COLUMNS = Object.freeze(['at', 'status', 'source', 'evidence', 'by']);
export const OUTCOME_STATUSES = Object.freeze(['submitted', 'received', 'awarded', 'declined']);
/** An application with no outcome row is a draft. */
export const APPLICATION_STATUSES = Object.freeze(['draft', ...OUTCOME_STATUSES]);
export const APPLICATION_STEPS = 'owner-steps.task.tsx';
export const APPLICATION_OUTCOME = 'outcome.csv';
/** The README's `record` of a round that no faucet's cycle file holds. */
export const APPLICATION_NO_RECORD = 'none';
/** The label of the step that submits: it is the owner's. */
export const SUBMIT_LABEL = 'submit';

/**
 * The fields of an application's README: its first table whose header is `| field | value |`, a cell's backticks
 * dropped. The table is written by the agent that makes the folder; this reads its grammar, not a person's prose.
 */
export function applicationFields(readme) {
    const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    const lines = String(readme ?? '').split('\n');
    const head = lines.findIndex(l => l.trim().startsWith('|') && cells(l).join('|') === 'field|value');
    if (head < 0) return {};
    const out = {};
    for (const l of lines.slice(head + 2)) {
        if (!l.trim().startsWith('|')) break;
        const [k, v = ''] = cells(l);
        out[k] = v.replace(/^`|`$/g, '');
    }
    return out;
}

/** The status an outcome file says: its last row's, or `draft` when it has none. */
export const applicationStatus = rows => (rows.length ? rows[rows.length - 1].status : 'draft');

/** What is wrong with an outcome file's rows (csvObjects of outcome.csv): [] when each row has its status, day, source and principal, in time order. */
export function outcomeProblems(rows) {
    const out = [];
    let last = '', submitted = false, closed = false;
    rows.forEach((r, i) => {
        const at = `outcome.csv row ${i + 1}`;
        if (!OUTCOME_STATUSES.includes(r.status)) out.push(`${at}: status is one of ${OUTCOME_STATUSES.join(', ')}`);
        if (!(ISO_DAY.test(r.at ?? '') || ISO_TIME.test(r.at ?? ''))) out.push(`${at}: at is a day or an ISO time`);
        if (String(r.at) < last) out.push(`${at}: rows are in time order (append-only)`);
        if (!text(r.source) || !text(r.evidence)) out.push(`${at}: source and evidence name where the status was read`);
        if (!/^(user|agent|person|org):\S+$/.test(String(r.by ?? ''))) out.push(`${at}: by is the principal that wrote it`);
        if (r.status !== 'submitted' && !submitted) out.push(`${at}: ${r.status} comes after submitted`);
        if (closed) out.push(`${at}: nothing follows awarded or declined`);
        if (r.status === 'submitted') submitted = true;
        if (r.status === 'awarded' || r.status === 'declined') closed = true;
        last = String(r.at ?? '');
    });
    return out;
}

/**
 * What is wrong with one application folder: [] when it holds the shape. `files` are the names in the folder (a
 * subtask folder's files as `<folder>/<name>`); `page` is the run of the draft (`{ format, document }`), `tasks` the runs
 * of its task files (`[{ path, document }]`), `outcome` the outcome file's rows, `owner` the owner's principal (the
 * `owner` role of `roles/assignments.csv`), `record` the topic record of the README's cycle file, or undefined when the
 * caller did not read it, and `readme` the README's text (a founder program's folder lists the owner's decision there).
 */
export function applicationProblems({ folder, fields, files = [], page, tasks = [], outcome = [], owner, record, readme }) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(`${folder}: ${why}`); };
    for (const k of APPLICATION_FIELDS) need(text(fields?.[k]), `README's table has the field ${k}`);
    need(folder === applicationFolderOf(fields?.about), `the folder is named by its about (${applicationFolderOf(fields?.about)})`);
    // A solicitation no faucet reads (NSF's SBIR/STTR solicitation is in Research.gov only) has no cycle file: its
    // record is `none`, and the README names the solicitation's own page instead.
    const unrecorded = fields?.record === APPLICATION_NO_RECORD;
    need(unrecorded || cycleFileOf(fields?.record) !== null, `record is the round's cycle file (${CAPITAL_DRIVE}/capital/<faucet>/<cycle>.json), or ${APPLICATION_NO_RECORD}`);
    need(!unrecorded || /^https:\/\/\S+$/.test(String(fields?.solicitation ?? '')), `a folder whose record is ${APPLICATION_NO_RECORD} names its solicitation's https page`);
    need(ISO_DAY.test(String(fields?.closes ?? '')) || fields?.closes === 'rolling', 'closes is a day, or rolling');
    need(/^\d+$/.test(String(fields?.fit ?? '')) && Number(fields.fit) <= 100, 'fit is a whole number from 0 to 100');
    need(String(fields?.draft ?? '').endsWith('.page.tsx') && files.includes(fields.draft), 'draft is a .page.tsx in the folder');
    need(fields?.steps === APPLICATION_STEPS && files.includes(APPLICATION_STEPS), `steps is ${APPLICATION_STEPS}, in the folder`);
    need(fields?.outcome === APPLICATION_OUTCOME && files.includes(APPLICATION_OUTCOME), `outcome is ${APPLICATION_OUTCOME}, in the folder`);
    need(page?.format === 'page' && Array.isArray(page?.document?.blocks) && page.document.blocks.length > 0, 'the draft runs as a page with blocks');
    const root = tasks.find(t => t.path === APPLICATION_STEPS);
    need(Boolean(root), 'the steps file runs as a task');
    for (const ref of root?.document?.subtasks ?? []) need(tasks.some(t => t.path === ref), `the subtask ${ref} is a task file of the folder`);
    need(tasks.length > 0 && tasks.every(t => t.path === APPLICATION_STEPS || (root?.document?.subtasks ?? []).includes(t.path)), 'every task file is the steps file or one of its subtasks');
    for (const t of tasks) {
        const a = t.document?.assignees ?? [];
        need(a.length === 1 && a[0] === owner, `${t.path} is assigned to the owner (${owner}) alone`);
    }
    need(tasks.some(t => (t.document?.labels ?? []).includes(SUBMIT_LABEL)), `one step is labelled ${SUBMIT_LABEL}`);
    out.push(...outcomeProblems(outcome).map(p => `${folder}: ${p}`));
    if (isProgramFolder(fields)) out.push(...programFolderProblems({ folder, fields, readme }));
    if (record !== undefined && !unrecorded) {
        need(record !== null, `${fields?.record} holds a record of ${fields?.about}`);
        if (record) {
            need(record.about === fields.about, 'the record\'s about is the README\'s');
            need(record.key === fields.key, `the README's key is the record's (${record.key}): the topic changed since the draft was written`);
            const closes = record.data?.closes ?? record.data?.deadline ?? null;
            // A solicitation with several due dates (NSF 26-510) has a record whose `closes` is the last of them; a folder may name any of its `deadlines`.
            const due = (record.data?.deadlines ?? []).map(d => String(d).slice(0, 10));
            need(closes === null ? fields.closes === 'rolling' : String(closes).slice(0, 10) === fields.closes || due.includes(fields.closes), `closes is the record's (${closes === null ? 'rolling' : String(closes).slice(0, 10)}) or one of its deadlines`);
        }
    }
    return out;
}

/**
 * The open applications as the owner reads them (the company's `applications` part; docs/capital.md § applications):
 * each folder's program, status, close day and fit from its README and outcome file, and its next deadline, the first
 * open owner step by its due day, and its eligibility finding's verdict (`findingOf`). A folder whose outcome is awarded
 * or declined is closed and left out. `folders` are
 * `[{ folder, readme, outcome: rows of outcome.csv, steps: [{ path, title, status, dueAt }] }]` (`dueAt` a day or
 * milliseconds); a step under `<folder>/owner-steps…` is the folder's. → rows, in `rankApplications`' order
 * (one ranking for this board and the market manager's), each with its `stage`, `decision`, `value`, `score`,
 * `daysLeft` and `rank`. `today` is the day the rank is read on.
 */
const CLOSED_STEP = ['done', 'cancelled'];
const dayText = v => typeof v === 'number' && Number.isFinite(v) ? new Date(v).toISOString().slice(0, 10) : ISO_DAY.test(String(v ?? '').slice(0, 10)) ? String(v).slice(0, 10) : null;
export function applicationBoard(folders, today) {
    const out = [];
    for (const { folder, readme, outcome = [], steps = [] } of folders) {
        const status = applicationStatus(outcome);
        if (status === 'awarded' || status === 'declined') continue;
        const f = applicationFields(readme);
        const open = steps.filter(s => !CLOSED_STEP.includes(s.status)).map(s => ({ ...s, due: dayText(s.dueAt) }));
        const next = open.filter(s => s.due).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.path < b.path ? -1 : 1))[0] ?? null;
        out.push({
            folder, about: f.about ?? null, program: f.program ?? null, status, fit: f.fit ? Number(f.fit) : null, value: f.value ? Number(f.value) : null,
            stage: applicationStage({ readme, outcome }), decision: decisionOf(f),
            closes: f.closes ?? null, finding: findingOf(readme)?.verdict ?? null, steps: { open: open.length, total: steps.length },
            next: next ? { title: next.title ?? next.path, due: next.due, path: next.path } : null,
        });
    }
    return rankApplications(out, today);
}

/**
 * Founder programs: accelerators, residencies, memberships, pre-accelerators, grants and competitions for founders
 * (docs/applications.md). The faucet `capital/founder-programs/` reads each program's pages (`program.page`, the
 * `program-page` adapter: robots.txt first); a model agent reads the pages' words and writes one `founder-program`
 * record a program to `capital/founder-programs/<cycle>.json`. A program the owner may apply to is an application
 * folder like any other, with four more README fields. The engine's order is discover, deduplicate, check eligibility,
 * rank, draft, review, submit, monitor, follow up; the code here does the parts that read structured fields (the
 * duplicates by URL, the rank, the stage, the deadlines), and the model does the parts that read words.
 */
export const PROGRAM_CLASS = 'founder-program';
export const PROGRAM_FAUCET = 'founder-programs';
/**
 * The faucets whose records are programs: founder-programs, and the open calls of the accelerators, the foundations
 * and XPRIZE (docs/capital.md § open calls). A folder that names a round of any of them is a program's folder.
 */
export const PROGRAM_FAUCETS = Object.freeze([PROGRAM_FAUCET, 'accelerators', 'foundations', 'xprize']);
export const PROGRAM_KINDS = Object.freeze(['membership', 'residency', 'pre-accelerator', 'accelerator', 'fellowship', 'grant', 'competition', 'feed']);
/**
 * Whether a program takes applications now, as its own page says (`data.status`): `open`, `forecasted` (announced, not
 * yet open: "we will open applications … later this year") or `closed` (no call, or no more). The matcher's
 * `isOpenTopic` drops forecasted and closed; a record with no status is open while its close day has not passed.
 */
export const PROGRAM_STATUSES = Object.freeze(['open', 'forecasted', 'closed']);
/** What a program gives (`data.award.form`): an investment for equity, a grant, a prize, or nothing in money. */
export const AWARD_FORMS = Object.freeze(['investment', 'grant', 'prize', 'none']);

/** A quote as a page's text is compared: typographic quotes and dashes folded, spaces collapsed. */
const foldQuote = s => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
/** The quoted facts of a program record: costs, terms, eligibility, the award and its status, each `{ quote, url }`. */
export const programQuotes = data => [...(data?.costs ?? []), ...(data?.terms ?? []), ...(data?.eligibility ?? []), ...(data?.award ? [data.award] : []), ...(data?.statusQuote ? [data.statusQuote] : [])];

/**
 * What is wrong with a program record of a round file: [] when its shape holds and every quote it makes of a page in
 * `pages` (Map url → that page's text, as program-page read it) is in that text. A quote may skip words with " … ";
 * each part must be there. A quote of a page not in `pages` is not checked. Code checks only that the words are the
 * page's: what they mean is the agent's reading (AGENTS.md § code).
 */
export function programProblems(record, pages = new Map()) {
    const out = [], d = record?.data ?? {};
    const at = record?.about ?? record?.key ?? '?';
    const need = (ok, why) => { if (!ok) out.push(`${at}: ${why}`); };
    need(record?.class === PROGRAM_CLASS, `class is ${PROGRAM_CLASS}`);
    need(/^founder-program:[a-z0-9]+(-[a-z0-9]+)*$/.test(String(record?.about ?? '')), 'about is founder-program:<slug>');
    need(PROGRAM_KINDS.includes(d.kind), `kind is one of ${PROGRAM_KINDS.join(', ')}`);
    need(/^https:\/\//.test(String(d.url ?? '')), 'url is the program\'s own https page');
    need(d.status === undefined || PROGRAM_STATUSES.includes(d.status), `status is one of ${PROGRAM_STATUSES.join(', ')}`);
    need(d.status === undefined || d.status === 'open' || d.statusQuote, 'a program that is not open quotes the words that say so (statusQuote)');
    need(d.award === undefined || d.award === null || (AWARD_FORMS.includes(d.award.form) && (d.award.usd === null || Number.isFinite(d.award.usd))), `award is { form: ${AWARD_FORMS.join(' | ')}, usd: a number or null, quote, url }`);
    for (const k of ['opens', 'closes']) need(d[k] === null || d[k] === undefined || ISO_DAY.test(d[k]), `${k} is a day or null`);
    need(!(d.rolling && d.closes), 'a rolling program has no close day');
    for (const q of programQuotes(d)) {
        need(text(q?.quote) && /^https:\/\//.test(String(q?.url ?? '')), 'every cost, term, eligibility rule, award and status is { quote, url }');
        const page = pages.get(q?.url);
        if (page === undefined || !text(q?.quote)) continue;
        const hay = foldQuote(page);
        for (const part of foldQuote(q.quote).split(/\s*…\s*/).filter(Boolean)) need(hay.includes(part), `"${part}" is not in ${q.url} as read`);
    }
    const p = record?.provenance ?? {};
    need(text(p.reader) && text(p.url) && Number.isFinite(Date.parse(p.fetchedAt ?? '')), 'provenance names the reader, the page and the read time');
    return out;
}
/** The README fields a founder program's folder adds: its expected value (0-100), what it costs, the terms it makes the applicant accept, and who approves. */
export const PROGRAM_FIELDS = Object.freeze(['value', 'costs', 'terms', 'approval']);
/** The one principal that approves a submission, a fee, a deposit or a term: the owner (AGENTS.md § autonomy; the owner's request of 2026-11-08). */
export const PROGRAM_APPROVAL = 'owner';
/** The README section that lists what the owner decides before the submit step. */
export const OWNER_DECISION = "## the owner's decision";
export const isProgramFolder = fields => PROGRAM_FAUCETS.some(f => String(cycleFileOf(fields?.record) ?? '').startsWith(`capital/${f}/`));

/** What is wrong with a founder program's folder beyond the common shape: [] when it says its value, costs, terms and approval, and lists the owner's decision. */
export function programFolderProblems({ folder, fields, readme }) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(`${folder}: ${why}`); };
    for (const k of PROGRAM_FIELDS) need(text(fields?.[k]), `README's table has the field ${k}`);
    need(/^\d+$/.test(String(fields?.value ?? '')) && Number(fields.value) <= 100, 'value is a whole number from 0 to 100');
    need(fields?.approval === PROGRAM_APPROVAL, `approval is ${PROGRAM_APPROVAL}: only the owner submits, pays or accepts terms`);
    need(String(readme ?? '').includes(OWNER_DECISION), `README has the section "${OWNER_DECISION.slice(3)}": what the owner approves before the submit step`);
    return out;
}

/**
 * An eligibility finding of a README (`**Finding (YYYY-MM-DD): <verdict>…**`, docs/capital.md § applications): the line
 * the agent writes, read by its grammar. → { day, verdict } or null. The verdicts: eligible, eligible only with a partner,
 * not eligible, unknown (the questions for the owner follow it).
 */
export const FINDINGS = Object.freeze(['eligible only with a partner', 'not eligible', 'eligible', 'unknown']);
export function findingOf(readme) {
    const m = /\*\*Finding \((\d{4}-\d{2}-\d{2})\): ([a-z ]+?)[.,:]/.exec(String(readme ?? ''));
    if (!m) return null;
    const verdict = FINDINGS.find(f => m[2] === f || m[2].startsWith(`${f} `));
    return verdict ? { day: m[1], verdict } : null;
}

/**
 * Where an application stands: `review` while its draft waits for the owner, `not-eligible` when its finding says so,
 * else its outcome's status. A program with no folder is `discovered` (the round file holds it).
 */
export const APPLICATION_STAGES = Object.freeze(['discovered', 'review', 'not-eligible', ...OUTCOME_STATUSES]);
export function applicationStage({ readme, outcome = [] }) {
    if (outcome.length) return applicationStatus(outcome);
    return findingOf(readme)?.verdict === 'not eligible' ? 'not-eligible' : 'review';
}

/**
 * The key two reads of one program share, from its URL alone: the host without `www.`, and the path without a trailing
 * slash, a query or a fragment, lower case. A feed (Malaika Commons' radar) and a seed that name the same page are one
 * program; two programs of one site keep their own paths.
 */
export function programKeyOf(url) {
    let u;
    try { u = new URL(String(url)); } catch { return null; }
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}`;
}

/**
 * The program records with their duplicates folded: records of one `about`, or whose `data.url` has one key, are one
 * program; and a link to a site's root (a feed names `https://www.joinef.com`, the seed `/faqs/us/`) is the program of
 * that site when exactly one program of the records is there; with two or more it is ambiguous and stays apart. The
 * program's own read is kept over a feed's (`data.via`), else the newest, and names the others' `about` in
 * `data.duplicates`. → { kept, duplicates: [{ about, of }] }.
 */
export function dedupePrograms(records) {
    const hostOf = k => k.split('/')[0];
    const groups = [];
    const siteMatch = k => {
        if (!k) return null;
        const bare = !k.includes('/');
        const there = groups.filter(x => [...x.keys].some(y => hostOf(y) === hostOf(k) && (bare || !y.includes('/'))));
        return there.length === 1 ? there[0] : null;
    };
    for (const r of records) {
        const k = programKeyOf(r.data?.url);
        const g = groups.find(x => x.abouts.has(r.about) || (k && x.keys.has(k))) ?? siteMatch(k);
        if (g) { g.records.push(r); g.abouts.add(r.about); if (k) g.keys.add(k); }
        else groups.push({ records: [r], abouts: new Set([r.about]), keys: new Set(k ? [k] : []) });
    }
    const kept = [], duplicates = [];
    for (const g of groups) {
        // The program's own page outranks a feed that lists it (`data.via`, the feed's page); then the newer read.
        const second = r => (r.data?.via ? 1 : 0);
        const [head, ...rest] = [...g.records].sort((a, b) => second(a) - second(b) || (newer(a, b) ? -1 : 1));
        const others = [...new Set(rest.map(r => r.about).filter(a => a !== head.about))];
        kept.push(others.length ? { ...head, data: { ...head.data, duplicates: others } } : head);
        for (const about of others) duplicates.push({ about, of: head.about });
    }
    return { kept: kept.sort((a, b) => (a.about < b.about ? -1 : 1)), duplicates };
}

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** A deadline this near comes before every other order of the rank. */
export const RANK_URGENT_DAYS = 14;

/**
 * The applications in the order the owner acts on them: an open one that closes within RANK_URGENT_DAYS first, the
 * nearest first; then by expected value times fit (`score`, 0-100), the higher first; a closed one after them, and one
 * that is no longer in review (submitted, answered, not eligible) last. Rows are `{ folder, fit, value, closes, stage }`
 * (closes a day or `rolling`), as the README says them; a folder with no value (a grant's) counts its fit for both.
 * → the rows with `score`, `daysLeft` (null for rolling) and `rank` (1 is first).
 */
export function rankApplications(rows, today) {
    const scored = rows.map(r => {
        const daysLeft = ISO_DAY.test(String(r.closes ?? '')) ? daysBetween(today, r.closes) : null;
        return { ...r, score: Math.round((Number(r.fit) || 0) * (Number(r.value ?? r.fit) || 0) / 100), daysLeft };
    });
    const band = r => (r.stage && r.stage !== 'review' ? 3 : r.daysLeft !== null && r.daysLeft < 0 ? 2 : r.daysLeft !== null && r.daysLeft <= RANK_URGENT_DAYS ? 0 : 1);
    scored.sort((a, b) => band(a) - band(b) || (band(a) === 0 ? a.daysLeft - b.daysLeft : 0) || b.score - a.score || (a.folder < b.folder ? -1 : 1));
    return scored.map((r, i) => ({ ...r, rank: i + 1 }));
}

/** The days before a close on which the owner is told, once each. */
export const ALERT_DAYS = Object.freeze([14, 7, 3, 1, 0]);
export const ALERTS_FILE = `${APPLICATIONS}/alerts.csv`;
export const ALERT_COLUMNS = Object.freeze(['at', 'key', 'folders', 'closes', 'band', 'title', 'sent', 'by']);
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = day => `${MONTH_NAMES[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
const andList = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * The deadline notices due today (docs/applications.md § deadline alerts). An application still in review whose close
 * day is ALERT_DAYS[i] days away or nearer is due the notice of the smallest such band it has not been told; the
 * applications that close on one day share one notice ("Constellation and Funding Breakthrough Lab close Nov 15").
 * `rows` are `{ folder, program, closes, stage, decision }` (`decision`: what the owner approves, one line); `told` is the
 * set of keys already told (alerts.csv's `key` column, one key a folder: `<folder>@<closes>:<band>`). → notices
 * `{ key, keys, closes, band, folders, title, body }`, the nearest day first.
 */
export function deadlineAlerts(rows, today, told = new Set()) {
    const byDay = new Map();
    for (const r of rows) {
        if (r.stage !== 'review' || !ISO_DAY.test(String(r.closes ?? ''))) continue;
        const left = daysBetween(today, r.closes);
        if (left < 0) continue;
        const band = ALERT_DAYS.filter(b => left <= b).at(-1);
        if (band === undefined) continue;
        const key = `${r.folder}@${r.closes}:${band}`;
        if (told.has(key)) continue;
        if (!byDay.has(r.closes)) byDay.set(r.closes, []);
        byDay.get(r.closes).push({ ...r, key, left, band });
    }
    return [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([closes, due]) => {
        due.sort((a, b) => (a.folder < b.folder ? -1 : 1));
        const left = due[0].left;
        const when = left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`;
        return {
            key: `${closes}:${due.map(d => d.folder).join('+')}:${Math.min(...due.map(d => d.band))}`,
            keys: due.map(d => d.key), closes, band: Math.min(...due.map(d => d.band)), folders: due.map(d => d.folder),
            title: `${andList(due.map(d => d.program))} close${due.length === 1 ? 's' : ''} ${shortDay(closes)} (${when})`,
            body: due.map(d => `${d.program}: ${d.decision}`).join('\n'),
        };
    });
}

/** The keys alerts.csv holds that were sent (each row's `key` column is its folders' keys, joined by spaces); an unsent row is told again. */
export const toldOf = csv => new Set(csvObjects(String(csv ?? '')).filter(r => r.sent === 'yes').flatMap(r => String(r.key ?? '').split(' ').filter(Boolean)));

/** What the owner approves for a folder, one line: a founder program's costs and terms, else the signature and submission. */
export function decisionOf(fields) {
    if (!isProgramFolder(fields)) return 'the owner reviews the draft, registers where it says, signs and submits';
    const parts = [];
    if (fields.costs && fields.costs !== 'none') parts.push(`costs ${fields.costs}`);
    if (fields.terms && fields.terms !== 'none') parts.push(`terms ${fields.terms}`);
    return `approve and submit${parts.length ? `: ${parts.join('; ')}` : ''}`;
}

/** The rows the rank and the alerts read, from folders `[{ folder, readme, outcome }]` (outcome: rows of outcome.csv). */
export function applicationRowsOf(folders) {
    return folders.map(({ folder, readme, outcome = [] }) => {
        const f = applicationFields(readme);
        return {
            folder, program: f.program ?? folder, about: f.about ?? null, closes: f.closes ?? null,
            fit: f.fit ? Number(f.fit) : null, value: f.value ? Number(f.value) : null,
            stage: applicationStage({ readme, outcome }), decision: decisionOf(f), program_folder: isProgramFolder(f),
        };
    });
}
/** The owner's user id from roles/assignments.csv (`user:<id>` of the `owner` role), or null. */
export const ownerUserOf = csv => String(csvObjects(String(csv ?? '')).find(r => r.role === 'owner')?.principal_ref ?? '').replace(/^user:/, '') || null;
/** alerts.csv's line for a notice told (or not) at `at` by `by`. */
export const alertLine = (notice, { at, sent, by }) => [at, notice.keys.join(' '), notice.folders.join(' '), notice.closes, notice.band, notice.title, sent ? 'yes' : 'no', by]
    .map(v => csvCell(String(v))).join(',');
/** A CSV cell (RFC 4180): quoted when it holds a quote, a comma or a line break, each quote doubled. */
const QUOTE = '"';
const csvCell = s => ([QUOTE, ',', '\n'].some(c => s.includes(c)) ? QUOTE + s.split(QUOTE).join(QUOTE + QUOTE) + QUOTE : s);
export const ALERTS_HEADER = ALERT_COLUMNS.join(',');

/**
 * CommandAGI's eligibility facts (docs/capital.md § eligibility facts): `companies/commandagi/eligibility.csv`, private,
 * one row a registration or partner an application can need. A row never holds an identifier (a UEI, an EIN): it says
 * whether the thing exists and where it is recorded. `held` is the only status that unblocks a round; `none`, `pending`,
 * `unknown` and `owner` (only the owner can say) leave it blocked. An unknown fact is a row with `unknown` or `owner`,
 * never an invented value.
 */
export const ELIGIBILITY_FILE = 'companies/commandagi/eligibility.csv';
export const ELIGIBILITY_COLUMNS = Object.freeze(['fact', 'status', 'recorded_in', 'as_of', 'source', 'by']);
export const ELIGIBILITY_STATUSES = Object.freeze(['none', 'pending', 'held', 'unknown', 'owner']);
export const ELIGIBILITY_FACTS = Object.freeze(['ein', 'login-gov', 'sam-uei', 'sbir-gov', 'dsip', 'research-gov', 'era-commons', 'grants-gov', 'sttr-partner']);
/** The facts each faucet class needs (`eligibilityClassOf`); an STTR program also needs `sttr-partner`. */
export const ELIGIBILITY_RULES = Object.freeze({
    'sbir.dod': Object.freeze(['sam-uei', 'sbir-gov', 'dsip']),
    'sbir.nsf': Object.freeze(['sam-uei', 'research-gov']),
    'sbir.nih': Object.freeze(['sam-uei', 'era-commons', 'sbir-gov']),
    'grants-gov': Object.freeze(['sam-uei', 'grants-gov']),
});
const STTR_FACT = 'sttr-partner';

/** The rows of eligibility.csv by fact: Map(fact -> row). */
export function eligibilityOf(csv) {
    return new Map(csvObjects(csv).map(r => [r.fact, r]));
}

/** What is wrong with eligibility.csv's text: [] when each fact is one row with a known status, a day, a source and a principal. */
export function eligibilityProblems(csv) {
    const out = [];
    const seen = new Set();
    csvObjects(csv).forEach((r, i) => {
        const at = `eligibility.csv row ${i + 1}`;
        if (!ELIGIBILITY_FACTS.includes(r.fact)) out.push(`${at}: fact is one of ${ELIGIBILITY_FACTS.join(', ')}`);
        if (seen.has(r.fact)) out.push(`${at}: ${r.fact} is a second row`);
        seen.add(r.fact);
        if (!ELIGIBILITY_STATUSES.includes(r.status)) out.push(`${at}: status is one of ${ELIGIBILITY_STATUSES.join(', ')}`);
        if (!ISO_DAY.test(r.as_of ?? '')) out.push(`${at}: as_of is a day`);
        if (!text(r.source)) out.push(`${at}: source names where the status was read`);
        if (!/^(user|agent|person|org):\S+$/.test(String(r.by ?? ''))) out.push(`${at}: by is the principal that wrote it`);
        if (r.status === 'held' && !text(r.recorded_in)) out.push(`${at}: a held fact says where it is recorded`);
        if (/\b[A-Z0-9]{12}\b/.test(r.recorded_in ?? '')) out.push(`${at}: recorded_in names a place, not an identifier`);
    });
    for (const f of ELIGIBILITY_FACTS) if (!seen.has(f)) out.push(`eligibility.csv has no row for ${f}`);
    return out;
}

/**
 * The faucet class of a matcher record, read from its source file, its about, its agency and its program fields (never
 * from its words): `sbir.dod`, `sbir.nsf`, `sbir.nih`, `grants-gov`, or null when no registration of ours is in the rule
 * table (an EU call, a precedent).
 */
export function eligibilityClassOf(record) {
    const faucet = String(record?.source?.file ?? '').split('/')[1];
    const about = String(record?.about ?? '');
    const program = String(record?.data?.program ?? '');
    const agency = String(record?.data?.agency ?? '');
    if (record?.data?.precedent === true) return null;
    if (faucet === 'sbir') {
        if (about.startsWith('sbir:dod:')) return 'sbir.dod';
        if (/NIH/.test(program)) return 'sbir.nih';
        if (/National Science Foundation/.test(agency)) return 'sbir.nsf';
        return null;
    }
    if (faucet === 'grants-gov') return /^SBIR\/STTR \(NSF\)/.test(program) ? 'sbir.nsf' : 'grants-gov';
    return null;
}

/** The facts a record needs: its class's, and the STTR partner for an STTR program. [] when its class has no rule. */
export function neededFacts(record) {
    const cls = eligibilityClassOf(record);
    if (!cls) return [];
    return /^STTR\b/.test(String(record?.data?.program ?? '')) ? [...ELIGIBILITY_RULES[cls], STTR_FACT] : [...ELIGIBILITY_RULES[cls]];
}

/**
 * The facts a record needs that are not `held`; the matcher writes this as `data.blockedBy`. A fact with no row blocks.
 * null when no rule covers the record (no `blockedBy` is written).
 */
export function blockedByOf(record, facts) {
    if (!eligibilityClassOf(record)) return null;
    return neededFacts(record).filter(f => facts.get(f)?.status !== 'held');
}

/**
 * The applications by status, as one row a status for the day (`capital:applications.<status>`, subject
 * `company:commandagi`; docs/capital.md § applications): the count of folders whose outcome file says that status.
 * → Map(file → rows), files relative to the Drive's statistics/.
 */
export const APPLICATIONS_READER = 'program:scripts/drive/applications.mjs';
export function applicationRows(statuses, { day, observedAt, evidence }) {
    const files = new Map();
    for (const status of APPLICATION_STATUSES) {
        const row = {
            series: `capital:applications.${status}`, subject: 'company:commandagi', period: day, valid_from: day, valid_to: '',
            value: statuses.filter(s => s === status).length, unit: 'applications', missing_reason: '', vintage: '', published_at: '',
            dimensions: '', source: 'capital-applications', evidence, observed_at: observedAt, reader: APPLICATIONS_READER,
        };
        const problems = checkValue(row);
        if (problems.length) throw new Error(`${row.series} ${day}: ${problems.join('; ')}`);
        files.set(`capital/capital/applications.${status}.csv`, [row]);
    }
    return files;
}

/** `2026-11-03` → `2026-W45`: the ISO 8601 week (Monday first; week 1 holds the year's first Thursday). */
export function isoWeekOf(day) {
    if (!DAY.test(String(day ?? ''))) throw new Error(`capital: a day is YYYY-MM-DD, not ${JSON.stringify(day)}`);
    const d = new Date(`${String(day).slice(0, 10)}T00:00:00Z`);
    const thursday = new Date(d.getTime() + (3 - ((d.getUTCDay() + 6) % 7)) * 86400000);
    const year = thursday.getUTCFullYear();
    const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86400000));
    return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The weekly brief's file in the Drive for the week of `day`. */
export const briefPathOf = day => `records/briefs/capital/${isoWeekOf(day)}.md`;

/** The owner's money section of that week's brief: a private file beside the public brief (docs/capital.md § the owner's money). */
export const ownerBriefPathOf = day => `records/briefs/capital/${isoWeekOf(day)}.owner.md`;

/**
 * The money of Form D as series (docs/capital.md § sec-form-d, docs/statistics.md § capital outputs are series): the
 * dollars of the initial Form D filings of one month, by industry group. `capital:sec-form-d.sold` sums the amounts sold,
 * `capital:sec-form-d.offered` the offering sizes the filers gave as a number (an "Indefinite" offering is counted in
 * `dimensions.indefinite`, never summed). An amendment (D/A) restates an offering already counted, so it is not summed.
 * `lines` are the stream's lines (the cycle file's; the amounts lines are combined with their keys'); the subject is `industry:<group>` and `industry:all`.
 * A month is a sum over the filings read so far: `dimensions.through` is the last day read, and a later read with more
 * filings appends a revised row (appendValues keeps both). → Map(file → rows), files relative to the Drive's statistics/.
 */
export const FORM_D_SERIES = Object.freeze({ sold: 'capital:sec-form-d.sold', offered: 'capital:sec-form-d.offered' });
/** Who Form D's series rows and the investor records name as their reader: the publish step (capital-publish.js). */
export const FORM_D_READER = 'program:api-worker publish capital';
export const formDFile = output => `capital/capital/sec-form-d.${output}.csv`;

export function formDRows(lines, { observedAt, evidenceOf }) {
    const entries = [...combineLines(lines).values()];
    const slug = g => `industry:${String(g ?? 'unstated').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unstated'}`;
    const groups = new Map();
    for (const e of entries) {
        const d = e.data ?? {};
        if (e.class !== 'edgar.filing.d' || d.amountsStatus !== 'read' || !/^\d{4}-\d{2}-\d{2}$/.test(d.filed ?? '')) continue;
        const month = d.filed.slice(0, 7);
        for (const subject of new Set([slug(d.industryGroup), 'industry:all'])) {
            const id = `${month}\u0001${subject}`;
            if (!groups.has(id)) groups.set(id, { month, subject, sold: 0, offered: 0, filings: 0, indefinite: 0, through: '', keys: [] });
            const g = groups.get(id);
            g.filings++; g.keys.push(e.key);
            if (d.amountSold !== null && d.amountSold !== undefined) g.sold += d.amountSold;
            if (d.offeringAmount !== null && d.offeringAmount !== undefined) g.offered += d.offeringAmount;
            if (d.offeringIndefinite) g.indefinite++;
            if (d.filed > g.through) g.through = d.filed;
        }
    }
    const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
    const files = new Map();
    for (const g of [...groups.values()].sort((a, b) => (a.month + a.subject < b.month + b.subject ? -1 : 1))) {
        for (const output of ['sold', 'offered']) {
            const row = {
                series: FORM_D_SERIES[output], subject: g.subject, period: g.month, valid_from: `${g.month}-01`, valid_to: `${nextMonth(g.month)}-01`,
                value: g[output], unit: 'US dollars', missing_reason: '', vintage: '', published_at: '',
                dimensions: { filings: g.filings, indefinite: g.indefinite, through: g.through },
                ...evidenceOf(g), observed_at: observedAt, reader: FORM_D_READER,
            };
            const problems = checkValue(row);
            if (problems.length) throw new Error(`${row.series} ${g.subject} ${g.month}: ${problems.join('; ')}`);
            const file = formDFile(output);
            if (!files.has(file)) files.set(file, []);
            files.get(file).push(row);
        }
    }
    return files;
}

/**
 * Investors are records (docs/capital.md § investors). The venture funds raising money now are the Form D filers whose
 * filing says so in its structured fields: industry group "Pooled Investment Fund" and fund type "Venture Capital Fund"
 * (`industryGroupType`, `investmentFundType` of primary_doc.xml). `investorFiles` folds the combined lines of the
 * Form D stream files into `records/investors/<cycle>.json` (public): one record a fund's CIK, with every filing the
 * files hold as an event that cites its accession number and its URL. A fund is in the file of each season it filed
 * in, and each copy holds its whole history. The fold reads fields, never a name or any other words.
 */
export const INVESTOR_CLASS = 'capital.investor';
export const INVESTOR_INDUSTRY = 'Pooled Investment Fund';
export const INVESTOR_FUND_TYPES = Object.freeze(['Venture Capital Fund']);
export const INVESTOR_RULE = 'docs/capital.md § investors';
export const investorFileOf = cycle => `records/investors/${cycle}.json`;
/** The forms whose filing is a fund's event: an initial Form D is `filed`, an amendment `amended`. */
const FUND_FORMS = Object.freeze({ 'edgar.filing.d': 'filed', 'edgar.filing.d-a': 'amended' });
/** A line of a Form D stream file that is a venture fund's filing, with its amounts read. */
export const isVentureFundFiling = e => FUND_FORMS[e?.class] !== undefined && e.data?.amountsStatus === 'read'
    && e.data.industryGroup === INVESTOR_INDUSTRY && INVESTOR_FUND_TYPES.includes(e.data.fundType) && ISO_DAY.test(e.data.filed ?? '');
const edgarFilerUrl = cik => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=D&dateb=&owner=include&count=40`;
const byDayThenKey = (a, b) => (a.e.data.filed < b.e.data.filed ? -1 : a.e.data.filed > b.e.data.filed ? 1 : a.e.key < b.e.key ? -1 : 1);

/**
 * `streams`: [{ path: 'capital/sec-form-d/<yyyy>-<mm>.jsonl', lines }], the stream files' lines as they stand.
 * -> Map(`records/investors/<cycle>.json` -> { cycle, rule, class, records }), each file's records sorted by CIK.
 */
export function investorFiles(streams) {
    const byCik = new Map();
    for (const { path, lines } of streams) {
        for (const e of combineLines(lines).values()) {
            if (!isVentureFundFiling(e)) continue;
            if (!byCik.has(e.data.cik)) byCik.set(e.data.cik, []);
            byCik.get(e.data.cik).push({ path, e });
        }
    }
    const files = new Map();
    for (const [cik, filings] of [...byCik].sort(([a], [b]) => (a < b ? -1 : 1))) {
        filings.sort(byDayThenKey);
        const newest = filings[filings.length - 1].e, d = newest.data;
        const withManagers = [...filings].reverse().find(f => Array.isArray(f.e.data.relatedEntities));
        const record = {
            key: `investor:cik:${cik}`, class: INVESTOR_CLASS, at: d.filed, about: `cik:${cik}`,
            title: `${d.company ?? cik}: ${d.fundType}, ${filings.length} Form D filing${filings.length === 1 ? '' : 's'}, last filed ${d.filed}`,
            data: {
                cik, name: d.company ?? null, fundType: d.fundType, entityType: d.entityType ?? null, jurisdictionOfInc: d.jurisdictionOfInc ?? null,
                yearOfInc: d.yearOfInc ?? null, businessLocation: d.businessLocation ?? null,
                filings: filings.length, firstFiled: filings[0].e.data.filed, lastFiled: d.filed,
                // The money is the newest filing's, as filed (an amendment restates the offering); `amountsFrom` names that filing.
                offeringAmount: d.offeringAmount ?? null, offeringIndefinite: d.offeringIndefinite ?? false, amountSold: d.amountSold ?? null,
                amountRemaining: d.amountRemaining ?? null, investors: d.investors ?? null, minimumInvestment: d.minimumInvestment ?? null,
                firstSale: d.firstSale ?? null, currency: 'USD', amountsFrom: d.accession,
                // A filing read before the reader named entities has none: null, not an empty list.
                managers: withManagers ? withManagers.e.data.relatedEntities : null, naturalPersons: d.naturalPersons ?? null,
                url: edgarFilerUrl(cik),
            },
            events: filings.map(({ path, e }) => ({
                at: e.data.filed, kind: FUND_FORMS[e.class], accession: e.data.accession, form: e.data.form, url: e.data.amountsUrl ?? e.data.url,
                offeringAmount: e.data.offeringAmount ?? null, offeringIndefinite: e.data.offeringIndefinite ?? false, amountSold: e.data.amountSold ?? null,
                investors: e.data.investors ?? null, firstSale: e.data.firstSale ?? null, evidence: `${path}#${e.key}`,
            })),
            terms: newest.terms ?? ['sec'],
            provenance: { source: 'sec-form-d', via: 'program', reader: FORM_D_READER, files: [...new Set(filings.map(f => f.path))].sort(), fetchedAt: newest.provenance?.fetchedAt ?? null, from: newest.provenance ?? null },
        };
        for (const cycle of new Set(filings.map(f => seasonOf(f.e.data.filed)))) {
            const file = investorFileOf(cycle);
            if (!files.has(file)) files.set(file, { cycle, rule: INVESTOR_RULE, class: INVESTOR_CLASS, records: [] });
            files.get(file).records.push(record);
        }
    }
    return files;
}

/**
 * The new venture-fund dollars of a month as a series (docs/statistics.md § capital outputs are series):
 * `capital:sec-form-d.vc-funds-sold`, subject `fund-type:venture-capital-fund`, the sum of the amounts sold of the
 * month's initial Form D filings (not D/A, which restate an offering) of venture funds; `dimensions.funds` counts them.
 * Like `formDRows`, a month is a sum over the filings read so far, and a later read appends a revised row. -> Map(file -> rows).
 */
export const VC_FUNDS_SERIES = 'capital:sec-form-d.vc-funds-sold';
export const VC_FUNDS_SUBJECT = 'fund-type:venture-capital-fund';
export const VC_FUNDS_FILE = 'capital/capital/sec-form-d.vc-funds-sold.csv';
export function vcFundRows(lines, { observedAt, evidenceOf }) {
    const months = new Map();
    for (const e of combineLines(lines).values()) {
        if (e.class !== 'edgar.filing.d' || !isVentureFundFiling(e)) continue;
        const month = e.data.filed.slice(0, 7);
        if (!months.has(month)) months.set(month, { month, sold: 0, funds: 0, through: '', keys: [] });
        const g = months.get(month);
        g.funds++; g.keys.push(e.key);
        if (Number.isFinite(e.data.amountSold)) g.sold += e.data.amountSold;
        if (e.data.filed > g.through) g.through = e.data.filed;
    }
    const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
    const rows = [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map(g => {
        const row = {
            series: VC_FUNDS_SERIES, subject: VC_FUNDS_SUBJECT, period: g.month, valid_from: `${g.month}-01`, valid_to: `${nextMonth(g.month)}-01`,
            value: g.sold, unit: 'US dollars', missing_reason: '', vintage: '', published_at: '',
            dimensions: { funds: g.funds, through: g.through }, ...evidenceOf(g), observed_at: observedAt, reader: FORM_D_READER,
        };
        const problems = checkValue(row);
        if (problems.length) throw new Error(`${VC_FUNDS_SERIES} ${g.month}: ${problems.join('; ')}`);
        return row;
    });
    return rows.length ? new Map([[VC_FUNDS_FILE, rows]]) : new Map();
}

/**
 * The investor matcher's file (docs/capital.md § investors): `records/investor-fits/<cycle>.json`, `<cycle>` the season
 * of the day judged. Each record is one fund of `records/investors/` that a model agent judged against the capability
 * profile, from the fund's own filings and its company record (same-as by CIK). A program does not judge fit, and no
 * fund is contacted.
 */
export const INVESTOR_FIT_CLASS = 'capital.investor-fit';
export const investorFitFileOf = cycle => `records/investor-fits/${cycle}.json`;
export const INVESTOR_PROFILE = 'capital/opportunity-matcher/profile.md';

/** What is wrong with one record of the investor matcher's file: [] when it holds its fields, its source and its provenance. */
export function investorFitProblems(r) {
    const out = [];
    const need = (ok, why) => { if (!ok) out.push(why); };
    need(r?.class === INVESTOR_FIT_CLASS, `class is ${INVESTOR_FIT_CLASS}`);
    need(/^cik:\d{10}$/.test(String(r?.about ?? '')) && r?.key === `investor-fit:${r?.about}`, 'about is the fund\'s cik:<10 digits> and key is investor-fit:<about>');
    need(text(r?.title) && ISO_DAY.test(String(r?.at ?? '')), 'title is words and at is the day judged');
    const d = r?.data ?? {};
    need(text(d.name) && text(d.fundType), 'data.name and data.fundType are the investor record\'s');
    need(Number.isInteger(d.fit) && d.fit >= 0 && d.fit <= 100, 'data.fit is a whole number from 0 to 100');
    need(Array.isArray(d.reasons) && d.reasons.length > 0 && d.reasons.length <= 3 && d.reasons.every(text), 'data.reasons is one to three sentences');
    need(Array.isArray(d.filings) && d.filings.length > 0 && d.filings.every(a => /^\d{10}-\d{2}-\d{6}$/.test(String(a))), 'data.filings lists the accession numbers judged');
    need(d.record === null || /^records\/companies\/[a-z0-9-]+$/.test(String(d.record ?? '')), 'data.record is null or the fund\'s records/companies/<slug> (same-as by CIK)');
    need(HTTPS.test(String(d.url ?? '')), 'data.url is the fund\'s https link at EDGAR');
    need(d.contacted === undefined, 'no fund is contacted: a fit record has no contact field');
    const s = r?.source ?? {};
    need(/^records\/investors\/\d{4}-(WINTER|SPRING|SUMMER|FALL)\.json$/.test(String(s.file ?? '')) && s.key === `investor:${r?.about}` && s.about === r?.about, 'source names the investors file, the investor record\'s key and its about');
    const p = r?.provenance ?? {};
    need(p.source === 'investor-matcher' && p.via === 'agent', 'provenance.source is investor-matcher, via agent');
    need(/^agent:\S+$/.test(String(p.reader ?? '')), 'provenance.reader is the agent that judged it (agent:<id>)');
    need(ISO_TIME.test(String(p.judgedAt ?? '')), 'provenance.judgedAt is an ISO time');
    need(p.profile === INVESTOR_PROFILE, `provenance.profile is ${INVESTOR_PROFILE}`);
    const f = p.from ?? {};
    need(f.source === 'sec-form-d' && text(f.reader) && ISO_TIME.test(String(f.fetchedAt ?? '')), 'provenance.from is the investor record\'s provenance (source, reader, fetchedAt)');
    return out;
}
