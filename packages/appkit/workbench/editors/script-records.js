/**
 * A script's records in its run's view (docs/scripts.md § the run's view): the run's `records` stream
 * (`streams/records@<replica>/records.jsonl`, each line an event record of the thread's log, thread-log.js) as one
 * table of time, class, fields and source, filtered by class, and followed as the run appends.
 *
 * Terms (docs/records.md § 5): every record shown carries the attribution line its terms ask for, with a link to the
 * terms (FRED's terms require both). A record whose terms forbid passing it on (`redistribute: "no"`, or a term the
 * catalog does not list) is shown only to the account that holds the Drive the run is in: the page may write there
 * (`holder`). Anyone else sees how many such records there are, not what they say.
 */
import { h, checkbox, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { eventOfRecord } from '../../../domain/world/thread-log.js';
import { TERMS } from '../../../domain/world/terms.js';
import { recordFacts } from '../record-facts.js';
import { followFile } from '../../../runtime/adapters/files.js';

/** The table shows at most this many records, the newest of the class chosen. */
export const SHOWN_MAX = 500;
/** A drive that cannot say when a file changed (a cloud home) is looked at this often while the view follows. */
const LOOK_MS = 10000;
const ALL = '';

/** Is this stream a script's records (a thread's log, its `record` part)? */
export const isScriptRecords = (id, meta) => id === 'records' && meta?.format === 'thread-log';

/** A record's terms that forbid passing it on: `redistribute` not `yes` or `attribution` (an unlisted id counts as no). */
export const forbiddenTerms = record => (record?.terms ?? []).filter(id => !['yes', 'attribution'].includes(TERMS[id]?.redistribute));

/**
 * The rows of a records stream's lines (pure): `[{ seq, logged, record, source }]` in log order, one per record event.
 * A line that is no record event (a torn line, another part's) is not a row.
 */
export function scriptRecordRows(lines) {
    const rows = [];
    for (const line of lines) {
        const ev = eventOfRecord(line);
        if (ev?.type === 'record' && ev.record && typeof ev.record === 'object')
            rows.push({ seq: ev.seq, logged: ev.at, record: ev.record, source: ev.source ?? ev.record.provenance?.reader ?? null });
    }
    return rows.sort((a, b) => a.seq - b.seq);
}

/** The fields of a record as short text: its facts' values (with their uncertainty), else its data's own fields. */
function fieldsOf(record) {
    if (record.ref)
        return l10n('workbench.ui.a-copy-of-record-seq-of-thread', 'A copy of record {seq} of {thread}', { seq: record.ref.seq, thread: record.ref.thread });
    const facts = recordFacts(record).values;
    if (facts.length)
        return facts.map(v => `${v.field} ${v.text}`).join(' · ');
    const data = record.data && typeof record.data === 'object' ? record.data : {};
    return Object.entries(data).slice(0, 6).map(([k, v]) => `${k} ${v !== null && typeof v === 'object' ? JSON.stringify(v).slice(0, 60) : String(v).slice(0, 60)}`).join(' · ');
}

const timeOf = (at, logged) => {
    const t = Date.parse(at ?? '');
    const iso = new Date(Number.isFinite(t) ? t : logged).toISOString();
    // A source that gave a date (stored as the day's start in UTC) shows the day.
    return /^\d{4}-\d{2}-\d{2}$/.test(String(at ?? '')) || iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z');
};

/** The attribution lines of these records, each once, with a link to its terms. */
function attributionsOf(records) {
    const seen = new Map();
    for (const r of records)
        for (const id of r.terms ?? []) {
            const t = TERMS[id];
            if (t?.attribution && !seen.has(t.attribution))
                seen.set(t.attribution, t.url ?? null);
        }
    return [...seen];
}

/**
 * The view. `strands`: each strand of the records stream, `{ path, records, from }` (its records.jsonl, the lines read
 * already, and how many bytes they were). `holder`: the page may write the run's Drive. → { el, close() }.
 */
export function scriptRecordsView({ source = null, strands = [], holder = false, followMs = LOOK_MS } = {}) {
    const lines = new Map(strands.map(s => [s.path, [...(s.records ?? [])]]));
    let rows = scriptRecordRows([...lines.values()].flat()), cls = ALL, following = true, lastSeen = rows.at(-1)?.seq ?? 0;
    const pick = h('select', { 'aria-label': l10n('workbench.ui.records-of-class', 'Records of class'), 'data-records-class': '', onChange: () => { cls = pick.value; draw(); } });
    const follow = checkbox({ checked: true, 'data-records-follow': '', onChange: () => { following = follow.checked; if (following)
            draw(); } });
    const head = h('div', { class: 'sr-head' }, pick, h('label', { class: 'sr-follow' }, follow, l10n('workbench.ui.follow-as-records-arrive', 'Follow as records arrive')));
    const table = h('table', { class: 'sr-table', 'data-script-records': '' });
    const foot = h('div', { class: 'sr-foot' });
    const el = h('div', { class: 'sr' }, head, table, foot);
    const followers = [];
    // Each strand is followed from where it was read: a host's drive says when it grew, a cloud home is looked at.
    for (const s of strands) {
        const tail = { text: '' };
        const f = followFile(source, s.path, { from: s.from ?? 0, everyMs: followMs, onBytes: (bytes, { reset }) => {
                const text = (reset ? '' : tail.text) + new TextDecoder().decode(bytes);
                const parts = text.split('\n');
                tail.text = parts.pop() ?? '';
                const got = parts.filter(l => l.trim()).flatMap(l => { try {
                    return [JSON.parse(l)];
                }
                catch {
                    return [];
                } });
                lines.set(s.path, [...(reset ? [] : lines.get(s.path) ?? []), ...got]);
                rows = scriptRecordRows([...lines.values()].flat());
                if (following)
                    draw();
            } });
        if (f)
            followers.push(f);
    }
    draw();
    return { el, close() { for (const f of followers)
            f.close(); } };

    function draw() {
        const counts = new Map();
        for (const r of rows)
            counts.set(r.record.class, (counts.get(r.record.class) ?? 0) + 1);
        if (cls !== ALL && !counts.has(cls))
            cls = ALL;
        pick.replaceChildren(h('option', { value: ALL, selected: cls === ALL }, l10n('workbench.ui.every-class-count', 'Every class ({count})', { count: rows.length })), ...[...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([c, n]) => h('option', { value: c, selected: c === cls }, l10n('workbench.ui.class-count', '{class} ({count})', { class: c, count: n }))));
        const chosen = rows.filter(r => cls === ALL || r.record.class === cls);
        const hidden = holder ? [] : chosen.filter(r => forbiddenTerms(r.record).length);
        const shown = chosen.filter(r => holder || !forbiddenTerms(r.record).length).slice(-SHOWN_MAX);
        table.replaceChildren(h('thead', {}, h('tr', {}, h('th', {}, l10n('workbench.ui.time', 'Time')), h('th', {}, l10n('workbench.ui.class', 'Class')), h('th', {}, l10n('workbench.ui.fields', 'Fields')), h('th', {}, l10n('workbench.ui.source', 'Source')))), h('tbody', {}, shown.map(r => {
            const p = r.record.provenance ?? {}, f = recordFacts(r.record), restricted = forbiddenTerms(r.record);
            const src = p.source ?? r.source ?? '';
            return h('tr', { 'data-record': r.record.key ?? String(r.seq), 'data-new': r.seq > lastSeen ? '' : null, title: r.record.title ?? '' },
                h('td', { class: 'sr-time' }, timeOf(r.record.at, r.logged)),
                h('td', { class: 'sr-class' }, r.record.class ?? ''),
                h('td', { class: 'sr-fields' }, h('div', {}, r.record.title ?? ''), h('div', { class: 'muted' }, fieldsOf(r.record)),
                    ...f.attribution.map(a => h('div', { class: 'sr-attribution', 'data-record-attribution': '' }, a)),
                    restricted.length ? h('div', { class: 'sr-restricted', 'data-record-restricted': restricted.join(' ') }, l10n('workbench.ui.only-for-this-drive-terms', 'For this Drive only: its terms ({terms}) forbid passing it on', { terms: restricted.join(', ') })) : null),
                h('td', { class: 'sr-source' }, p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, src) : src));
        })));
        if (!chosen.length)
            table.append(h('caption', {}, l10n('workbench.ui.no-record-yet', 'No record yet')));
        // The attribution its terms ask for, with the terms, for what the table shows.
        foot.replaceChildren(...(chosen.length - hidden.length > shown.length ? [notice(l10n('workbench.ui.the-newest-shown-of-count-records', 'The newest {shown} of {count} records', { shown: shown.length, count: chosen.length - hidden.length }), 'muted')] : []), ...(hidden.length ? [h('div', { class: 'notice warn', 'data-records-hidden': String(hidden.length) }, l10n('workbench.ui.records-hidden-their-terms', '{count, plural, one {# record is} other {# records are}} not shown: their terms let only the account whose Drive holds this run see them', { count: hidden.length }))] : []), ...attributionsOf(shown.map(r => r.record)).map(([line, url]) => h('div', { class: 'sr-attribution', 'data-attribution': '' }, line, url ? [' ', h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, l10n('workbench.ui.terms-of-use', 'Terms of use'))] : null)));
        if (following) {
            lastSeen = Math.max(lastSeen, rows.at(-1)?.seq ?? 0);
            table.querySelector('tbody tr:last-child')?.scrollIntoView?.({ block: 'nearest' });
        }
    }
}
