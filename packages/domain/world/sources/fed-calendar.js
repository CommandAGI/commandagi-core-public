import { bodyOf, clocked, decodeEntities, MONTHS, plain, ymd } from './text.js';
export const SITE = 'https://www.federalreserve.gov';
export const monthOf = name => { const i = MONTHS.findIndex(m => m.toLowerCase().startsWith(name.trim().toLowerCase().slice(0, 3))); return i < 0 ? null : i + 1; };

/**
 * A meeting's days from the month cell and the day cell the Fed's pages write: "April/May" + "30-1", "Jul/Aug" +
 * "31-1", "January" + "27-28". → { start, end, span } (span: "April 30-May 1") | null.
 */
export function meetingSpan(year, monthText, startDay, endDay = startDay) {
    const [m1, m2 = m1] = monthText.split('/').map(monthOf);
    if (!m1 || !m2) return null;
    // A meeting that crosses into the next month (or year) without saying so in the month cell.
    let endMonth = endDay < startDay && m2 === m1 ? m1 + 1 : m2, endYear = year;
    if (endMonth > 12) { endMonth -= 12; endYear++; }
    else if (endMonth < m1) endYear++;
    const start = ymd(year, m1, startDay), end = ymd(endYear, endMonth, endDay);
    const span = start === end ? `${MONTHS[m1 - 1]} ${startDay}` : m1 === endMonth ? `${MONTHS[m1 - 1]} ${startDay}-${endDay}` : `${MONTHS[m1 - 1]} ${startDay}-${MONTHS[endMonth - 1]} ${endDay}`;
    return { start, end, span };
}

/** The links of one meeting's block, by their targets' file names: the statement, the press conference, the projection tables, the minutes. */
export function meetingLinks(block) {
    const links = [...block.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, href, text]) => ({ url: href.startsWith('/') ? SITE + decodeEntities(href) : decodeEntities(href), text: plain(text) }));
    const find = re => links.find(l => re.test(l.url))?.url;
    const statement = find(/\/pressreleases\/monetary\d{8}a\.htm$/), pressConference = links.find(l => /press conference/i.test(l.text))?.url;
    const projections = find(/\/fomcprojtabl\d{8}\.htm$/), minutes = find(/\/fomcminutes\d{8}\.htm$/);
    return { ...(statement && { statement }), ...(pressConference && { pressConference }), ...(projections && { projections }), ...(minutes && { minutes }) };
}

/** One meeting row: "January" + "27-28*", "Apr/May" + "30-1", "August" + "22 (notation vote)". */
function meeting(year, block) {
    const monthText = /fomc-meeting__month[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1];
    const dateText = /fomc-meeting__date[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1];
    if (!monthText || !dateText) return null;
    const d = /^(\d{1,2})(?:-(\d{1,2}))?(\*)?\s*(?:\(([^)]*)\))?$/.exec(plain(dateText));
    if (!d) return null;
    const days = meetingSpan(year, plain(monthText), Number(d[1]), Number(d[2] ?? d[1]));
    if (!days) return null;
    const { start, end, span } = days;
    const released = /\(Released ([A-Z][a-z]+) (\d{1,2}), (\d{4})\)/.exec(block);
    const data = { start, end, sep: Boolean(d[3]) };
    if (d[4]) data.note = d[4];
    Object.assign(data, meetingLinks(block));
    if (released) data.minutesReleased = ymd(released[3], monthOf(released[1]), released[2]);
    return {
        key: start === end ? start : `${start}/${end}`,
        class: 'fomc.meeting',
        at: start,
        title: `FOMC meeting ${span}, ${year}${data.sep ? ', with economic projections' : ''}${data.note ? ` (${data.note})` : ''}`,
        about: 'fomc:',
        data,
    };
}

/**
 * The FOMC meeting calendar page (keyless HTML), parsed with regular expressions: every meeting of every year the page
 * lists, keyed by its dates. A moved meeting is a new key; later additions to a known meeting (its statement, minutes)
 * do not make a new record here, fed-press carries them.
 */
export default {
    id: 'fed-calendar',
    describe: 'FOMC meeting calendar (federalreserve.gov): scheduled meetings, projections flag, minutes date',
    classes: ['fomc.meeting'],
    terms: 'fed',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: {},
    requests() {
        return [{ url: `${SITE}/monetarypolicy/fomccalendars.htm`, headers: { accept: 'text/html' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            const panels = bodyOf(response).split(/<div class="panel-heading"><h4>/).slice(1);
            for (const panel of panels) {
                const year = Number(/^<a[^>]*>(\d{4}) FOMC Meetings<\/a>/.exec(panel)?.[1]);
                if (!year) continue;
                const rows = panel.split(/(?=<div class="[^"]*\bfomc-meeting\b[^"]*"[^>]*>\s*<div class="[^"]*fomc-meeting__month)/).slice(1);
                for (const row of rows) { const r = meeting(year, row); if (r) records.push(r); }
            }
        }
        return clocked(records);
    },
};
