/**
 * A capital faucet's publish step (docs/capital.md § how it works): the run's new records folded into the faucet's
 * public files by the rule of capital.js, by program. A script that says `<publish rule="capital">` gets one cron trigger;
 * each firing hands this step a page of its run's records after the last one folded (api-worker
 * agent-thread-do/thread-records.ts `publish`). What it writes, all public in the run owner's Drive:
 *
 *   <folder>/<cycle>.json        a round's file, rewritten (foldRound: the newest read of each `about`, its words kept)
 *   <folder>/<cycle>.jsonl       a stream's file: the lines whose key it does not hold, appended (streamText)
 *   events/capital/<faucet>/<yyyy>-<mm>.jsonl   the events of the records folded, appended (eventText)
 *   statistics/capital/capital/sec-form-d.*.csv  Form D's money by month (formDRows, vcFundRows), appended (appendValues)
 *   records/investors/<cycle>.json                the venture funds of every Form D file (investorFiles), when changed
 *
 * The step is a function of the files and the records, so a step cut off and run again writes the same bytes: a round
 * file is the same fold, an append names the size it read (`append(path, tail, size)`) and the Drive refuses it when
 * another writer moved the file, and a held key, event or row is never written twice.
 *
 * A step that folded the log to its end also describes one round file (`describeRound`): the file after the last one
 * it described, in name order, round and round. Its open topics that hold no words (read before the ingest read
 * details, or held while the listing no longer shows them) are read by their adapter's `detail`, a few a step, and the
 * file is rewritten with them.
 *
 * Ports (the api worker's Drive door; a test's map): `read(path)` → the file's text or null, `put(path, text, type)`
 * replaces a file, `append(path, tail, size, type)` adds to it (`size`: the file's bytes as read), `list(folder)` → the paths of the files in it. Pure
 * otherwise: no clock (`observedAt` is given), no network.
 */
import { formDOf } from './form-d.js';
import { secHeaders } from './sources/sec.js';
import { attachedShare, combineLines, cycleOf, describedShare, entryOf, eventFilesOf, eventText, foldRound, formDRows, FORM_D_READER, investorFiles, planDetail, streamText, vcFundRows } from './capital.js';
import { appendValues } from './statistics.js';
import { whenHolds } from './predicate.js';
import { TERMS } from './terms.js';
import { sha256Parts } from './sha256.js';

/** Who a step's derived rows and files name as their reader (docs/records.md § 4). */
export const PUBLISH_READER = FORM_D_READER;

/** The provenance a cycle file keeps of a record (docs/capital.md § files): who read it, how, from where, when. */
function provenanceOf(p = {}) {
    return {
        source: p.source ?? null, url: p.url ?? null, via: p.via ?? null, ...(p.host ? { host: p.host } : {}),
        reader: p.reader ?? null, fetchedAt: p.fetchedAt ?? null,
    };
}

/** A term the catalog does not list counts as one that forbids passing the data on (terms.js `termsOf`). */
const closed = r => (r.terms ?? []).some(id => (TERMS[id]?.redistribute ?? 'no') === 'no');

/**
 * The records of a page that the step files: those `when` holds for, whose class has a cycle rule, and whose terms let
 * them be passed on. → [{ path, kind, cycle, entry }], `path` the cycle file in `folder`.
 */
export function filedEntries(records, { folder, when = null }) {
    const out = [];
    for (const r of records) {
        if (r.ref || !whenHolds(when, r) || closed(r)) continue;
        const c = cycleOf(r);
        if (!c) continue;
        out.push({ path: `${folder}/${c.file}`, kind: c.kind, cycle: c.cycle, entry: entryOf(r, provenanceOf(r.provenance)) });
    }
    return out;
}

const FORM_D = /^edgar\.filing\.d/;
/** An append names the file's size in bytes (UTF-8), as the Drive counts it. */
const bytes = text => new TextEncoder().encode(text).length;
const lineOf = text => String(text ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l));

/**
 * One step: fold `records` (the run's records after the last folded, in log order) into the faucet's files.
 * `faucet` is the folder's word, `folder` its Drive path, `home` the owner's address (`cloud://home/<account>`).
 * → { filed, files: [path], appended, amounts, events, seriesRows, investors }.
 */
export async function publishCapital(records, { faucet, folder, home, when = null, observedAt, read, put, append, list }) {
    const filed = filedEntries(records, { folder, when });
    const counts = { filed: filed.length, files: [], appended: 0, amounts: 0, events: 0, seriesRows: 0, investors: 0 };
    if (!filed.length) return counts;
    const byFile = new Map();
    for (const f of filed) {
        if (!byFile.has(f.path)) byFile.set(f.path, { kind: f.kind, cycle: f.cycle, entries: [] });
        byFile.get(f.path).entries.push(f.entry);
    }
    const eventRows = new Map();
    const addEvents = map => { for (const [path, rows] of map) eventRows.set(path, [...(eventRows.get(path) ?? []), ...rows]); };
    const formD = [];
    for (const [path, f] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const file = path.slice(folder.length + 1);
        const before = await read(path);
        if (f.kind === 'rounds') {
            const round = foldRound(before ? JSON.parse(before) : null, f.entries, { faucet, cycle: f.cycle });
            // The events of the records this step touched, as the round now holds them.
            const touched = new Set(f.entries.map(e => e.about));
            addEvents(eventFilesOf({ faucet, file, round: { records: round.records.filter(r => touched.has(r.about)) } }));
            const text = `${JSON.stringify(round, null, 1)}\n`;
            if (text === before) continue;
            await put(path, text, 'application/json');
            counts.files.push(path);
        } else {
            const next = streamText(before, f.entries);
            const keys = new Set(f.entries.map(e => e.key));
            addEvents(eventFilesOf({ faucet, file, lines: lineOf(next.text).filter(l => keys.has(l.key)) }));
            if (f.entries.some(e => FORM_D.test(e.class))) formD.push({ path, text: next.text });
            if (!next.appended && !next.amounts) continue;
            const had = before ?? '';
            await append(path, next.text.slice(had.length), bytes(had), 'application/x-ndjson');
            counts.files.push(path);
            counts.appended += next.appended;
            counts.amounts += next.amounts;
        }
    }
    for (const [path, rows] of [...eventRows].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const before = (await read(path)) ?? '';
        const next = eventText(before, rows);
        if (!next.appended) continue;
        await append(path, next.text.slice(before.length), bytes(before), 'application/x-ndjson');
        counts.files.push(path);
        counts.events += next.appended;
    }
    if (formD.length) await publishFormD(formD, { folder, home, observedAt, read, put, append, list, counts });
    return counts;
}

/** The most topic pages one describe step reads (each at its adapter's declared rate). */
export const DESCRIBE_PER_STEP = 10;

/**
 * The round file of `folder` after `after` (name order; the first when none is after it), its open topics with no words
 * read by `describe` (the adapters' `detail`, at most DESCRIBE_PER_STEP), and the file rewritten when any was read.
 * `describe(entries)` → the entries it read, each with its detail (`withDetail`); `adapterOf(entry)` its adapter.
 * → null (the folder holds no round file) | { path, toRead, read, open, described, attached } (the shares after the step).
 */
export async function describeRound({ folder, faucet, after = null, today, read, put, list, describe, adapterOf }) {
    const rounds = (await list(folder)).filter(p => /\/\d{4}-[A-Z]+\.json$/.test(p)).sort();
    if (!rounds.length) return null;
    const path = rounds.find(p => after === null || p > after) ?? rounds[0];
    const text = await read(path);
    if (!text) return null;
    const round = JSON.parse(text);
    const { toRead } = planDetail([], round, { today, adapterOf });
    const got = toRead.length ? await describe(toRead.slice(0, DESCRIBE_PER_STEP)) : [];
    const next = got.length ? foldRound(round, got, { faucet, cycle: round.cycle }) : round;
    if (got.length) {
        const body = `${JSON.stringify(next, null, 1)}\n`;
        if (body !== text) await put(path, body, 'application/json');
    }
    return { path, toRead: toRead.length, read: got.length, ...describedShare(next.records, today), attached: attachedShare(next.records, today).attached };
}

/** The headers of a request for a Form D's primary_doc.xml: the SEC's declared user agent (sec.USER_AGENT), XML. */
export const formDHeaders = secrets => ({ ...secHeaders(secrets), accept: 'application/xml' });

/** The most Form D files one amounts step asks the SEC for (each one request, at the SEC key's rate). */
export const AMOUNTS_PER_STEP = 100;
/** How many months back an amounts step looks: the stream files of this month and the two before it. */
export const AMOUNTS_MONTHS = 3;

/**
 * The Form D filings whose primary_doc.xml the SEC did not serve when they were read (`amountsStatus: unavailable`): a
 * step asks for at most AMOUNTS_PER_STEP of them again, from the filing after `after` (`<path>#<key>`, round and round),
 * through `fetchDocuments(urls)` (the SEC key's pacer, one slot a request, in order; → { documents: Map(url → the XML
 * text) of those it served, tried: how many it sent before it stopped (the key's bucket held it) }. A filing served now gets one more line of its key, of the kind
 * `amounts` (`streamText`), and the months' series and the funds are folded again (`publishFormD`).
 * → { after (where the next step goes on), asked, read, files: [path] } | null (no stream file, or none missing).
 */
export async function retryAmounts({ folder, home, after = null, today, observedAt, read, put, append, list, fetchDocuments }) {
    const month = String(today).slice(0, 7);
    const back = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 - (AMOUNTS_MONTHS - 1), 1)); return d.toISOString().slice(0, 7); })();
    const months = (await list(folder)).filter(p => /\/\d{4}-\d{2}\.jsonl$/.test(p) && p.slice(-13, -6) >= back).sort();
    const texts = new Map(), missing = [];
    for (const path of months) {
        const text = (await read(path)) ?? '';
        texts.set(path, text);
        for (const e of combineLines(lineOf(text)).values())
            if (FORM_D.test(e.class) && e.data?.amountsStatus === 'unavailable' && e.data?.amountsUrl) missing.push({ path, e, id: `${path}#${e.key}` });
    }
    if (!missing.length) return null;
    const start = Math.max(0, missing.findIndex(m => after !== null && m.id > after));
    const turn = [...missing.slice(start), ...missing.slice(0, start)].slice(0, AMOUNTS_PER_STEP);
    const { documents: served, tried } = await fetchDocuments(turn.map(m => m.e.data.amountsUrl));
    const files = [], formD = [];
    let readCount = 0;
    for (const path of months) {
        const entries = [];
        for (const { e } of turn.filter(m => m.path === path)) {
            const xml = served.get(e.data.amountsUrl);
            const amounts = xml === undefined ? null : formDOf(xml);
            if (!amounts) continue;
            entries.push({ ...e, data: { ...e.data, ...amounts, currency: 'USD', amountsStatus: 'read' },
                provenance: { source: 'edgar-search', url: e.data.amountsUrl, via: 'worker', reader: 'adapter:edgar-search', fetchedAt: observedAt } });
        }
        if (!entries.length) continue;
        const before = texts.get(path);
        const next = streamText(before, entries);
        if (!next.amounts) continue;
        await append(path, next.text.slice(before.length), bytes(before), 'application/x-ndjson');
        files.push(path);
        readCount += next.amounts;
        formD.push({ path, text: next.text });
    }
    const counts = { files, seriesRows: 0, investors: 0 };
    if (formD.length) await publishFormD(formD, { folder, home, observedAt, read, put, append, list, counts });
    return { after: tried ? turn[tried - 1].id : after, asked: tried, read: readCount, files: counts.files, seriesRows: counts.seriesRows };
}

/**
 * Form D's money as series and its venture funds as records (docs/capital.md § Form D's money, § investors), from the
 * stream files as they stand after the step: the months it touched for the sums, every month for the funds.
 */
async function publishFormD(touched, { folder, home, observedAt, read, put, append, list, counts }) {
    const sha = text => {
        const h = sha256Parts();
        h.update(new TextEncoder().encode(text));
        return h.hex();
    };
    for (const { path, text } of touched) {
        const lines = lineOf(text);
        const evidenceOf = g => ({ source: `${home}/${path}`, evidence: `sha256:${sha([...g.keys].sort().join('\n'))}` });
        const rows = new Map([...formDRows(lines, { observedAt, evidenceOf }), ...vcFundRows(lines, { observedAt, evidenceOf })]);
        for (const [rel, list_] of rows) {
            const file = `statistics/${rel}`;
            const before = (await read(file)) ?? '';
            const { text: after, added } = appendValues(before, list_);
            if (!added) continue;
            await append(file, after.slice(before.length), bytes(before), 'text/csv');
            counts.files.push(file);
            counts.seriesRows += added;
        }
    }
    const streams = new Map(touched.map(({ path, text }) => [path, text]));
    for (const path of await list(folder))
        if (/\/\d{4}-\d{2}\.jsonl$/.test(path) && !streams.has(path)) streams.set(path, (await read(path)) ?? '');
    const investors = investorFiles([...streams].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, text]) => ({ path, lines: lineOf(text) })));
    for (const [path, file] of investors) {
        const text = `${JSON.stringify(file, null, 1)}\n`;
        counts.investors += file.records.length;
        if ((await read(path)) === text) continue;
        await put(path, text, 'application/json');
        counts.files.push(path);
    }
}
