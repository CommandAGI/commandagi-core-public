import { bodyOf, clocked, plain, ymd } from './text.js';
import fedCalendar, { meetingLinks, meetingSpan, monthOf, SITE } from './fed-calendar.js';

/** The last year of the Fed's per-year historical pages: they are published five years after (2020's in 2026). The calendar page lists 2021 on. */
const LAST_HISTORY_YEAR = 2020;
/** The first year of the target-range table on openmarket.htm; the years before are on its archive page, which this does not read. */
const FIRST_TABLE_YEAR = 2003;
/** A move of the target is in effect the day after its decision, or the next business day: at most 3 days after the meeting's last day. */
const EFFECT_DAYS = 3;
const DAY = 86_400_000;

/**
 * One meeting block of a historical year page: an `h5.panel-heading` "January 28-29 Meeting - 2020",
 * "Jul/Aug 31-1 Meeting - 2018", "March 15 (unscheduled) Meeting - 2020", "March 19 (notation vote) - 2020". A
 * cancelled meeting decided nothing and is no record.
 */
function historyMeeting(block) {
    const head = /^\s*<h5 class="panel-heading[^"]*">([\s\S]*?)<\/h5>/.exec(block)?.[1];
    if (!head) return null;
    const h = /^([A-Za-z]+(?:\/[A-Za-z]+)?) (\d{1,2})(?:-(\d{1,2}))?(?: \(([^)]*)\))?(?: Meeting)? - (\d{4})$/.exec(plain(head));
    if (!h) return null;
    const year = Number(h[5]), note = h[4] ?? null;
    if (note === 'cancelled') return null;
    const days = meetingSpan(year, h[1], Number(h[2]), Number(h[3] ?? h[2]));
    if (!days) return null;
    const data = { start: days.start, end: days.end, ...meetingLinks(block) };
    data.sep = Boolean(data.projections);
    if (note) data.note = note;
    // The minutes' line: "Minutes (Released February 20, 2019):". A statement's own "(Released …)" is not the minutes'.
    const released = /Minutes \(Released ([A-Z][a-z]+) (\d{1,2}), (\d{4})\)/.exec(block);
    if (released) data.minutesReleased = ymd(released[3], monthOf(released[1]), released[2]);
    return { key: days.start === days.end ? days.start : `${days.start}/${days.end}`, year, span: days.span, data };
}

/**
 * The moves of the target on openmarket.htm: under each `<h4>yyyy</h4>` one table of Date, Increase, Decrease (basis
 * points) and Level (%): "3.75-4.00" (a range, from December 2008) or "1.00" (one rate). Read by the cells' places in
 * the header the table writes, not by words in its text.
 */
function targetMoves(html) {
    const moves = [];
    for (const section of html.split(/<h4>(?=\d{4}<\/h4>)/).slice(1)) {
        const year = Number(section.slice(0, 4));
        const table = /<table[\s\S]*?<\/table>/.exec(section)?.[0];
        if (!table) continue;
        const head = [...(/<thead>[\s\S]*?<\/thead>/.exec(table)?.[0] ?? '').matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(m => plain(m[1]));
        const col = name => head.findIndex(t => t.startsWith(name));
        const [date, up, down, level] = [col('Date'), col('Increase'), col('Decrease'), col('Level')];
        if ([date, up, down, level].some(i => i < 0)) throw new Error(`fomc-decisions: the ${year} table has the columns ${JSON.stringify(head)}`);
        for (const tr of (/<tbody>([\s\S]*?)<\/tbody>/.exec(table)?.[1] ?? '').split(/<tr[^>]*>/).slice(1)) {
            const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => plain(m[1]));
            const d = /^([A-Za-z]+) (\d{1,2})/.exec(cells[date] ?? ''), month = d && monthOf(d[1]);
            const l = /^(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?$/.exec(cells[level] ?? '');
            if (!month || !l) throw new Error(`fomc-decisions: a ${year} row is not a date and a level: ${JSON.stringify(cells)}`);
            // An empty side of a move is "0", or "..." in the earlier years' tables.
            const bp = text => /^\d+$/.test(text ?? '') ? Number(text) : 0;
            moves.push({ on: ymd(year, month, Number(d[2])), change: bp(cells[up]) - bp(cells[down]), level: cells[level], low: Number(l[1]), high: Number(l[2] ?? l[1]) });
        }
    }
    return moves.sort((a, b) => a.on.localeCompare(b.on));
}

/** The words of a decision for a title: "cut 100 bp to 0-0.25%", "held at 1.50-1.75%". */
const decisionText = d => d.change > 0 ? `raised ${d.change} bp to ${d.level}%` : d.change < 0 ? `cut ${-d.change} bp to ${d.level}%` : d.level ? `held at ${d.level}%` : 'held';

/**
 * FOMC meetings and their decisions: the Fed's historical page of each year from `from` to 2020
 * (`fomchistorical<yyyy>.htm`), the calendar page for 2021 on (parsed by fed-calendar), and the moves of the target on
 * openmarket.htm. A move belongs to the meeting whose last day is at most 3 days before it; a scheduled meeting with a
 * statement and no move held the target. Unscheduled meetings and notation votes are no record unless `unscheduled` is true: a
 * feature of a forecast is only what was known ahead (docs/sources.md § fomc-decisions).
 */
export default {
    id: 'fomc-decisions',
    describe: 'FOMC meetings and their decisions (federalreserve.gov): the historical year pages, the calendar page and the target-range table',
    classes: ['fomc.meeting'],
    terms: 'fed',
    needs: [],
    optional: [],
    minEvery: '6h',
    // Static pages of one site: one request every 2 s.
    rate: { by: 'federalreserve', every: '2s' },
    params: { from: 'number', unscheduled: 'boolean?' },
    requests({ from }) {
        if (!Number.isInteger(from) || from < FIRST_TABLE_YEAR || from > LAST_HISTORY_YEAR + 1) throw new Error(`fomc-decisions: from is a year from ${FIRST_TABLE_YEAR} to ${LAST_HISTORY_YEAR + 1}`);
        const html = url => ({ url, headers: { accept: 'text/html' } });
        const years = Array.from({ length: Math.max(0, LAST_HISTORY_YEAR - from + 1) }, (_, i) => from + i);
        return [...years.map(y => html(`${SITE}/monetarypolicy/fomchistorical${y}.htm`)), ...fedCalendar.requests().map(r => html(r.url)), html(`${SITE}/monetarypolicy/openmarket.htm`)];
    },
    parse({ from, unscheduled = false }, responses) {
        // A refusal of any page throws before a record is made.
        for (const r of responses) bodyOf(r);
        if (responses.length < 2) throw new Error('fomc-decisions: the calendar page and the target-range table are both needed');
        const table = responses.at(-1), calendar = responses.at(-2);
        const meetings = new Map();
        for (const r of fedCalendar.parse({}, [calendar])) meetings.set(r.key, { key: r.key, year: Number(r.at.slice(0, 4)), title: r.title, data: r.data });
        for (const response of responses.slice(0, -2)) {
            for (const block of bodyOf(response).split(/<div class="panel panel-default[^"]*">/).slice(1)) {
                const m = historyMeeting(block);
                if (m && m.year >= from && !meetings.has(m.key)) meetings.set(m.key, m);
            }
        }
        const held = [...meetings.values()].sort((a, b) => a.data.end.localeCompare(b.data.end));
        const moves = targetMoves(bodyOf(table));
        const decided = new Map();
        for (const move of moves) {
            const on = Date.parse(move.on);
            const m = held.filter(x => x.data.end < move.on && on - Date.parse(x.data.end) <= EFFECT_DAYS * DAY).at(-1);
            if (m) decided.set(m.key, move);
        }
        const records = [];
        for (const m of held) {
            const data = { ...m.data, scheduled: !m.data.note };
            const move = decided.get(m.key);
            // A scheduled meeting with a statement decided; the table lists every move from 2003, so one without a move held
            // the target. An unscheduled meeting or a notation vote decided on the target only when a move is its.
            if (move || (data.statement && data.scheduled)) {
                const before = moves.filter(x => x.on <= m.data.end).at(-1);
                const d = move ?? { change: 0, level: before?.level ?? null, low: before?.low ?? null, high: before?.high ?? null };
                Object.assign(data, { change: d.change, targetLow: d.low, targetHigh: d.high });
                m.decision = decisionText(d);
            }
            if (!data.scheduled && !unscheduled) continue;
            const title = m.title ?? `FOMC meeting ${m.span}, ${m.year}${data.note ? ` (${data.note})` : ''}`;
            records.push({ key: m.key, class: 'fomc.meeting', at: data.start, title: m.decision ? `${title}: ${m.decision}` : title, about: 'fomc:', data });
        }
        return clocked(records);
    },
};
