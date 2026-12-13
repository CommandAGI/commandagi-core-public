/**
 * Reading an app's chat list from an Android screen dump (`uiautomator dump`, the XML of the view hierarchy), for the
 * mirrors that read an app on a phone (whatsapp, wechat; docs/mirrors.md § 3). Pure: the dump is text the host read.
 *
 * A chat list shows each conversation's last message and a time. A clock time ("14:05"), "Yesterday" or a weekday
 * cannot be placed without the phone's day, and an adapter reads no clock: such a row is not made a record, and the
 * read says how many it could not place. A row whose date the screen states fully becomes a record at that day's start
 * in UTC, with `quality.clock` of half a day plus the widest time zone offset (the screen shows the phone's local day).
 */
import { messageRecord } from './conversation-records.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const unescape = s => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()]));

/** The dump's nodes as a tree: `{ attrs, children, parent }` under a root with no attrs. */
export function parseDump(xml) {
    const start = xml.indexOf('<hierarchy');
    if (start < 0) throw new Error('the dump holds no view hierarchy');
    const root = { attrs: {}, children: [], parent: null };
    let at = root;
    for (const m of xml.slice(start).matchAll(/<node\b([^>]*?)(\/?)>|<\/node>/g)) {
        if (m[0] === '</node>') {
            at = at.parent ?? root;
            continue;
        }
        const attrs = {};
        for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = unescape(a[2]);
        const node = { attrs, children: [], parent: at };
        at.children.push(node);
        if (m[2] !== '/') at = node;
    }
    return root;
}

export function* walk(node) {
    for (const c of node.children) {
        yield c;
        yield* walk(c);
    }
}

/** The packages a dump shows (the app in front). */
export const packagesOf = root => new Set([...walk(root)].map(n => n.attrs.package).filter(Boolean));

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const day = (y, m, d) => {
    const year = y < 100 ? 2000 + y : y;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    const t = new Date(Date.UTC(year, m - 1, d));
    return t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : null;
};

/**
 * The day a row's time states, as `YYYY-MM-DD`, or null when it states no day (a clock time, "Yesterday", a weekday)
 * or states one the locale cannot settle (`3/4/26` without a locale). `locale` is the vantage's (BCP 47): `en-US`
 * writes month first, others day first.
 */
export function dateOf(text, locale) {
    const t = String(text ?? '').trim();
    let m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(t) ?? /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(t);
    if (m) return day(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
    if (m) {
        if (!locale) return null;
        const monthFirst = /^en-US$/i.test(locale) || (/[/]/.test(t) && /-(US|PH|CA)$/i.test(locale));
        return monthFirst ? day(+m[3], +m[1], +m[2]) : day(+m[3], +m[2], +m[1]);
    }
    m = /^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})$/.exec(t);
    if (m && MONTHS[m[1].toLowerCase()]) return day(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
    m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})$/.exec(t);
    if (m && MONTHS[m[2].toLowerCase()]) return day(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
    return null;
}

/** Half a day plus the widest zone offset (14 h), in ms: where in UTC a phone's local day can be. */
export const LOCAL_DAY_CLOCK = { sd: (12 + 14) * 3600 * 1000 };

/**
 * The records of chat rows `[{ name, preview, time, outgoing }]`: one `message.received` (or `.sent` when the row shows
 * the app's sent mark) per row whose day the screen states, and the gap of the rest.
 */
export function rowsToRead(platform, rows, { account, locale }) {
    const records = [];
    let unplaced = 0;
    for (const r of rows) {
        const date = dateOf(r.time, locale);
        if (!date) {
            unplaced++;
            continue;
        }
        const record = messageRecord(r.outgoing ? 'sent' : 'received', {
            platform, account, conversation: `name:${r.name}`, messageId: null,
            from: null, fromName: r.outgoing ? null : r.name, to: null,
            text: r.preview, excerpt: true, sentAt: `${date}T00:00:00.000Z`, way: 'app-screen',
        });
        records.push({ ...record, quality: { clock: LOCAL_DAY_CLOCK } });
    }
    const reasons = ['the chat list shows each conversation\'s last message only'];
    if (unplaced) reasons.push(`${unplaced} row(s) show a time without a day`);
    return { records, gap: { state: 'not_observed', reason: reasons.join('; ') } };
}

/** The read of a dump that is not the app's chat list: nothing seen, and why. */
export const notTheList = (app, packages) => ({
    records: [],
    gap: { state: 'not_observed', reason: `the screen is not ${app}'s chat list (in front: ${[...packages].join(', ') || 'nothing'})` },
});

/** One dump command for a device. */
export const dumpCommand = serial => ({ args: ['-s', serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty'] });

/** The dump's XML in a command's output (adb adds a "UI hierchary dumped to" line). */
export const dumpOf = outputs => {
    const text = outputs.map(o => o.stdout).join('\n');
    const end = text.lastIndexOf('</hierarchy>');
    if (end < 0) throw new Error('the dump holds no view hierarchy');
    return text.slice(0, end + '</hierarchy>'.length);
};
