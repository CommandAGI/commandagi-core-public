/**
 * Mail and calendar files for people (docs/formats.md "mailbox and calendar view"): pure readers of the plain files a
 * mail client and a calendar export — `.mbox` / `.eml` (RFC 5322 messages with MIME parts, RFC 2045/2046) and `.ics`
 * (iCalendar, RFC 5545). No DOM, no network. A viewer, not a client: nothing here sends, accepts or answers anything
 * (an outbound message is an action that the host records with its principal before it sends it, docs/outreach.md).
 * What the file does not say is null, never guessed: a message with no Date has no date, a time with no zone is shown
 * as written, messages join a thread only by the ids they answer, and a rule this reader cannot expand is read out and
 * shown once, not approximated.
 */
import { addresses } from './graph-formats.js';

const unfold = text => String(text).replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Headers of one message or MIME part, lower-cased names, unfolded; the first value of a repeated header wins. */
function headersOf(block) {
    const out = {};
    for (const line of unfold(block).split('\n')) {
        const at = line.indexOf(':');
        if (at < 1 || /^\s/.test(line))
            continue;
        out[line.slice(0, at).toLowerCase()] ??= line.slice(at + 1).trim();
    }
    return out;
}
const latin1 = s => Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);
function decodeText(bytes, charset) {
    try {
        return new TextDecoder(charset || 'utf-8').decode(bytes);
    }
    catch {
        return new TextDecoder('utf-8').decode(bytes);
    }
}
/** Decode `=?utf-8?q?…?=` / `=?utf-8?b?…?=` words in a header; anything it cannot decode stays as written. */
function decodeWords(s) {
    return String(s).replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (all, charset, enc, text) => {
        try {
            const raw = enc.toLowerCase() === 'b' ? atob(text) : text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, hex) => String.fromCharCode(parseInt(hex, 16)));
            return new TextDecoder(charset).decode(latin1(raw));
        }
        catch {
            return all;
        }
    });
}
/** `text/plain; charset="utf-8"; name=a.csv` → { value: 'text/plain', charset: 'utf-8', name: 'a.csv' }; RFC 2231 `name*=utf-8''…` too. */
function headerParams(v) {
    const [value, ...rest] = String(v ?? '').split(';'), out = { value: value.trim().toLowerCase() };
    for (const p of rest) {
        const at = p.indexOf('=');
        if (at < 0)
            continue;
        const key = p.slice(0, at).trim().toLowerCase(), raw = p.slice(at + 1).trim().replace(/^"(.*)"$/, '$1');
        const ext = key.endsWith('*') ? /^([^']*)'[^']*'(.*)$/.exec(raw) : null;
        if (ext) {
            try {
                out[key.slice(0, -1)] = decodeText(latin1(unescape(ext[2])), ext[1]);
            }
            catch {
                out[key.slice(0, -1)] = raw;
            }
        }
        else
            out[key] ??= decodeWords(raw);
    }
    return out;
}
/** A part's body as bytes, by its Content-Transfer-Encoding (base64, quoted-printable, or as written); null when it does not decode. */
function bodyBytes(body, encoding) {
    if (encoding === 'base64') {
        try {
            return latin1(atob(body.replace(/[^A-Za-z0-9+/=]/g, '')));
        }
        catch {
            return null;
        }
    }
    if (encoding === 'quoted-printable') {
        const soft = body.replace(/=[ \t]*\n/g, ''), out = [], enc = new TextEncoder();
        for (let i = 0; i < soft.length; i++) {
            const hex = soft[i] === '=' ? /^[0-9a-f]{2}$/i.exec(soft.slice(i + 1, i + 3)) : null;
            if (hex) {
                out.push(parseInt(hex[0], 16));
                i += 2;
            }
            else
                out.push(...enc.encode(soft[i]));
        }
        return Uint8Array.from(out);
    }
    return new TextEncoder().encode(body);
}
const htmlText = html => String(html).replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
/**
 * One MIME entity → its readable text and its attachments, into `out`. A multipart's parts are read in order; of an
 * alternative, the plain text wins over HTML (HTML is read as text, its tags removed). A part with a file name, an
 * `attachment` disposition or a type that is not text is an attachment: { name, type, size, bytes }.
 */
function readEntity(head, body, out, depth = 0) {
    const ct = headerParams(head['content-type'] ?? 'text/plain'), cd = headerParams(head['content-disposition'] ?? '');
    const encoding = clean(head['content-transfer-encoding']).toLowerCase();
    if (ct.value.startsWith('multipart/') && ct.boundary && depth < 8) {
        const parts = [];
        let cur = null;
        for (const line of body.split('\n')) {
            const t = line.trimEnd();
            if (t === `--${ct.boundary}` || t === `--${ct.boundary}--`) {
                if (cur)
                    parts.push(cur);
                cur = t.endsWith('--') && t !== `--${ct.boundary}` ? null : [];
                if (!cur)
                    break;
                continue;
            }
            cur?.push(line);
        }
        if (cur)
            parts.push(cur);
        const read = parts.map(p => { const text = p.join('\n'), cut = text.indexOf('\n\n'); return { head: headersOf(cut < 0 ? text : text.slice(0, cut)), body: cut < 0 ? '' : text.slice(cut + 2) }; });
        const type = p => headerParams(p.head['content-type'] ?? 'text/plain').value;
        if (ct.value === 'multipart/alternative') {
            const best = read.find(p => type(p) === 'text/plain') ?? read.find(p => type(p) === 'text/html') ?? read[0];
            if (best)
                readEntity(best.head, best.body, out, depth + 1);
            return;
        }
        for (const p of read)
            readEntity(p.head, p.body, out, depth + 1);
        return;
    }
    const bytes = bodyBytes(body.replace(/\n+$/, ''), encoding), name = cd.filename ?? ct.name ?? null;
    const text = cd.value !== 'attachment' && !name && ['text/plain', 'text/html', ''].includes(ct.value);
    if (!bytes)
        out.undecoded.push(encoding);
    else if (text) {
        const s = decodeText(bytes, ct.charset);
        out.texts.push(ct.value === 'text/html' ? htmlText(s) : s.replace(/\n+$/, ''));
    }
    else
        out.attachments.push({ name: name ?? `part-${out.attachments.length + 1}`, type: ct.value || 'application/octet-stream', size: bytes.byteLength, bytes });
}
const ids = v => String(v ?? '').match(/<[^>]+>/g)?.map(s => s.slice(1, -1)) ?? [];
const dateMs = m => m.date ? Date.parse(m.date) : -Infinity;
/**
 * The messages of an `.mbox` (each starts at a line beginning `From `) or one `.eml`, newest first (a message with no
 * date sorts last). Its MIME parts are read: `body` is its text (the plain part of an alternative), `attachments` its
 * other parts, decoded. `inReplyTo` and `references` are the ids of the messages it answers (threads()). `encoded`
 * names an encoding a text part used that did not decode (its body is then not shown as text).
 */
export function messages(text) {
    const src = String(text).replace(/\r\n/g, '\n'), parts = /^From /.test(src) ? src.split(/^From [^\n]*\n/m).filter(p => p.trim()) : [src];
    const out = parts.map((part, i) => {
        const cut = part.indexOf('\n\n'), h = headersOf(cut < 0 ? part : part.slice(0, cut));
        const raw = cut < 0 ? '' : part.slice(cut + 2).replace(/\n+$/, '').replace(/^>(>*From )/gm, '$1');
        const from = addresses(h.from)[0] ?? null, ms = Date.parse(h.date ?? ''), read = { texts: [], attachments: [], undecoded: [] };
        readEntity(h, raw, read);
        const body = read.texts.join('\n\n');
        return { index: i, from: from?.email ?? (clean(h.from) || null), fromName: from?.name ? decodeWords(from.name) : null, to: addresses(h.to).map(a => a.email), cc: addresses(h.cc).map(a => a.email), subject: decodeWords(h.subject ?? '') || '(no subject)', date: Number.isFinite(ms) ? new Date(ms).toISOString() : null, messageId: ids(h['message-id'])[0] ?? null, inReplyTo: ids(h['in-reply-to'])[0] ?? null, references: ids(h.references), body, attachments: read.attachments, encoded: read.undecoded[0] ?? null, snippet: clean(body).slice(0, 160) };
    });
    return out.sort((a, b) => dateMs(b) - dateMs(a));
}
/**
 * Conversations: messages joined by the ids they answer (`In-Reply-To`, `References`; RFC 5322 §3.6.4), never by a
 * subject that looks alike. Each: { id, subject (its first message's, without `Re:`), messages oldest first, date
 * (its newest message's) }, newest conversation first.
 */
export function threads(list) {
    const parent = new Map();
    const add = k => { if (!parent.has(k))
        parent.set(k, k); return k; };
    const find = k => { let r = add(k); while (parent.get(r) !== r)
        r = parent.get(r); parent.set(k, r); return r; };
    const key = m => m.messageId ? `id:${m.messageId}` : `#${m.index}`;
    for (const m of list)
        for (const id of [m.inReplyTo, ...(m.references ?? [])].filter(Boolean)) {
            const a = find(key(m)), b = find(`id:${id}`);
            if (a !== b)
                parent.set(a, b);
        }
    const groups = new Map();
    for (const m of list) {
        const r = find(key(m));
        (groups.get(r) ?? groups.set(r, []).get(r)).push(m);
    }
    return [...groups.values()].map(ms => {
        ms.sort((a, b) => dateMs(a) - dateMs(b) || a.index - b.index);
        const newest = ms.reduce((n, m) => dateMs(m) > dateMs(n) ? m : n, ms[ms.length - 1]);
        return { id: key(ms[0]), subject: ms[0].subject.replace(/^((re|fwd?|aw)\s*:\s*)+/i, '') || ms[0].subject, messages: ms, date: newest.date };
    }).sort((a, b) => (b.date ? Date.parse(b.date) : -Infinity) - (a.date ? Date.parse(a.date) : -Infinity));
}

// Calendars. A time is read in its own zone (`Z`, a `TZID`, or none: floating, shown as written), turned into an
// instant, then shown in the viewer's zone. A rule (`RRULE`) is expanded in the event's own wall time, so a weekly
// 09:00 in New York stays 09:00 there across a daylight-saving change.

const pad = n => String(n).padStart(2, '0');
const DAY = 86400000;
/** A zone's offset from UTC at an instant, in ms (IANA names, through Intl); null for a name Intl does not know. */
function zoneOffset(ms, zone) {
    let f;
    try {
        f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }
    catch {
        return null;
    }
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
/** True when Intl knows the zone (an IANA name, or UTC). */
export const knownZone = zone => typeof zone === 'string' && zoneOffset(0, zone) !== null;
/** Wall time (its fields as UTC) in `zone` → the instant. A wall time a spring-forward skips moves forward by the gap (RFC 5545 §3.3.5). */
function instantOf(wall, zone) {
    if (zone === 'UTC')
        return wall;
    const o1 = zoneOffset(wall, zone), o2 = zoneOffset(wall - o1, zone);
    return o1 === o2 ? wall - o1 : wall - Math.min(o1, o2);
}
/** An instant → { date, time } in `zone`. */
function wallIn(ms, zone) {
    const d = new Date(ms + (zone === 'UTC' ? 0 : zoneOffset(ms, zone)));
    return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}
/** `20260814T070000Z` / `20260817` / `20260814T070000` → { wall (its fields as UTC ms), allDay, utc, tzid }, or null. */
function icsTime(value, params = '') {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value).trim());
    if (!m)
        return null;
    const allDay = m[4] === undefined || /VALUE=DATE(?!-TIME)/i.test(params);
    return { wall: Date.UTC(+m[1], +m[2] - 1, +m[3], allDay ? 0 : +m[4], allDay ? 0 : +m[5], allDay ? 0 : +(m[6] ?? 0)), allDay, utc: m[7] === 'Z', tzid: /TZID="?([^;:"]+)"?/i.exec(params)?.[1] ?? null };
}
const unescapeIcs = s => String(s ?? '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
/** One calendar participant: the address its CAL-ADDRESS states (lower-cased, `mailto:` dropped) and its CN when named. */
function icsPerson(value, params = '') {
    const email = clean(value).replace(/^mailto:/i, '').split(/[;,]/, 1)[0].trim().toLowerCase();
    if (!email) return null;
    const cn = /(?:^|;)CN=(?:"([^"]*)"|([^;]*))/i.exec(params);
    const name = unescapeIcs(clean(cn?.[1] ?? cn?.[2] ?? ''));
    return name ? { email, name } : { email };
}
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const parseRule = rule => Object.fromEntries(String(rule).split(';').filter(Boolean).map(p => { const at = p.indexOf('='); return [p.slice(0, at).toUpperCase(), p.slice(at + 1)]; }));
/** "FREQ=WEEKLY;BYDAY=TH;COUNT=8" → "weekly on TH, 8 times" (the rule read out). */
function repeats(rule) {
    if (!rule)
        return null;
    const r = parseRule(rule), until = r.UNTIL ? icsTime(r.UNTIL) : null;
    const unit = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[r.FREQ] ?? `repeats (${r.FREQ ?? rule})`;
    return `${r.INTERVAL && r.INTERVAL !== '1' ? `every ${r.INTERVAL} ` : ''}${unit}${r.BYDAY ? ` on ${r.BYDAY}` : ''}${r.BYMONTHDAY ? ` on day ${r.BYMONTHDAY}` : ''}${r.COUNT ? `, ${r.COUNT} times` : ''}${r.UNTIL ? `, until ${until ? new Date(until.wall).toISOString().slice(0, 10) : r.UNTIL}` : ''}`;
}
/** The rule parts this reader expands. A rule with another part (BYSETPOS, BYHOUR …) is read out and shown once (`notExpanded`). */
const EXPANDS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']);
const dayOf = ms => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const weekday = ms => new Date(ms).getUTCDay();
/** The days of month `m` (0-based) of year `y` that BYDAY (`TU`, `2TU`, `-1FR`) and BYMONTHDAY (`1`, `-1`) choose, as day numbers in order. */
function monthDays(y, m, byday, bymonthday) {
    const n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), all = Array.from({ length: n }, (_, i) => i + 1);
    const wd = d => weekday(Date.UTC(y, m, d));
    return all.filter(d => (!bymonthday.length || bymonthday.some(x => (x > 0 ? x : n + x + 1) === d)) && (!byday.length || byday.some(({ ord, day }) => {
        if (wd(d) !== day)
            return false;
        if (!ord)
            return true;
        const same = all.filter(x => wd(x) === day);
        return (ord > 0 ? same[ord - 1] : same[same.length + ord]) === d;
    })));
}
/**
 * The starts (wall times) a rule gives from `start`, in order, up to COUNT, UNTIL or `horizon`, at most `cap`. The
 * first is always DTSTART (RFC 5545 §3.8.5.3: it counts toward COUNT). `bounded`: the rule itself ends.
 */
function expandRule(r, start, { horizon, cap }) {
    const interval = Math.max(1, parseInt(r.INTERVAL ?? '1', 10) || 1), count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
    const until = r.UNTIL ? icsTime(r.UNTIL)?.wall ?? null : null, end = Math.min(until ?? Infinity, horizon), most = Math.min(count, cap);
    const byday = (r.BYDAY ? r.BYDAY.split(',') : []).map(s => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(s.trim().toUpperCase())).filter(Boolean).map(m => ({ ord: m[1] ? parseInt(m[1], 10) : 0, day: WEEKDAYS.indexOf(m[2]) }));
    const bymonthday = (r.BYMONTHDAY ? r.BYMONTHDAY.split(',') : []).map(Number).filter(Number.isInteger);
    const bymonth = (r.BYMONTH ? r.BYMONTH.split(',') : []).map(x => Number(x) - 1).filter(Number.isInteger);
    const d0 = new Date(start), y0 = d0.getUTCFullYear(), m0 = d0.getUTCMonth(), day0 = d0.getUTCDate(), tod = start - dayOf(start);
    const inMonth = ms => !bymonth.length || bymonth.includes(new Date(ms).getUTCMonth());
    // A period's days: a day (DAILY), a week from WKST (WEEKLY), a month (MONTHLY), a year's months (YEARLY).
    const period = {
        DAILY: k => { const d = dayOf(start) + k * interval * DAY; return { from: d, days: [d].filter(x => inMonth(x) && (!bymonthday.length || monthDays(new Date(x).getUTCFullYear(), new Date(x).getUTCMonth(), [], bymonthday).includes(new Date(x).getUTCDate())) && (!byday.length || byday.some(b => b.day === weekday(x)))) }; },
        WEEKLY: k => {
            const wkst = Math.max(0, WEEKDAYS.indexOf((r.WKST ?? 'MO').toUpperCase())), first = dayOf(start) - ((weekday(start) - wkst + 7) % 7) * DAY, week = first + k * interval * 7 * DAY;
            const wds = byday.length ? byday.map(b => b.day) : [weekday(start)];
            return { from: week, days: Array.from({ length: 7 }, (_, i) => week + i * DAY).filter(d => wds.includes(weekday(d)) && inMonth(d)) };
        },
        MONTHLY: k => {
            const mi = m0 + k * interval, y = y0 + Math.floor(mi / 12), m = ((mi % 12) + 12) % 12;
            return { from: Date.UTC(y, m, 1), days: !bymonth.length || bymonth.includes(m) ? monthDays(y, m, byday, byday.length || bymonthday.length ? bymonthday : [day0]).map(d => Date.UTC(y, m, d)) : [] };
        },
        YEARLY: k => { const y = y0 + k * interval; return { from: Date.UTC(y, 0, 1), days: (bymonth.length ? bymonth : [m0]).flatMap(m => monthDays(y, m, byday, byday.length || bymonthday.length ? bymonthday : [day0]).map(d => Date.UTC(y, m, d))) }; },
    }[r.FREQ];
    const out = [start];
    for (let k = 0; out.length < most && k < 100000; k++) {
        const { from, days } = period(k);
        if (from > end)
            break;
        for (const d of days.sort((a, b) => a - b)) {
            const w = d + tod;
            if (w <= start)
                continue;
            if (w > end || out.length >= most)
                break;
            out.push(w);
        }
    }
    return { starts: out, bounded: Number.isFinite(count) || until !== null };
}
const durationMs = d => { const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(d ?? '').trim()); return m ? (m[1] === '-' ? -1 : 1) * ((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * DAY + (+(m[4] ?? 0) * 3600 + +(m[5] ?? 0) * 60 + +(m[6] ?? 0)) * 1000) : null; };
/**
 * The events of an `.ics`, one row per occurrence, in the order they happen: { uid, summary, start, end, location,
 * description, repeats, attendees, organizer, status, occurrence?, continues?, notExpanded? }. A participant is
 * `{ email, name? }` as ATTENDEE and ORGANIZER state it (the address lower-cased, `mailto:` dropped); `status` is
 * STATUS as written (a cancelled meeting is `CANCELLED`), null when the file does not say. `start` / `end`: { date, time, allDay, utc, tzid,
 * zone, ms }; date and time are in `zone` (the viewer's zone; UTC unless given), `zone` is null for a floating time
 * (no `Z`, no `TZID`) and for a TZID that Intl does not know: both are shown as written. A rule is expanded (EXDATE
 * removed, RDATE added, the instance a `RECURRENCE-ID` names replaced by its own VEVENT); a rule with no end runs to
 * `horizon` (a wall time; a year after its start unless given), and its last row `continues`. A VEVENT with no
 * readable start is left out and counted in `skipped`.
 */
export function events(text, { zone = 'UTC', horizon = null, cap = 500 } = {}) {
    const raw = [];
    let cur = null, skipped = 0, nested = 0;
    for (const line of unfold(text).split('\n')) {
        if (/^BEGIN:VEVENT\s*$/i.test(line)) {
            cur = { exdates: [], rdates: [] };
            nested = 0;
            continue;
        }
        if (!cur)
            continue;
        if (/^END:VEVENT\s*$/i.test(line)) {
            if (cur.start)
                raw.push(cur);
            else
                skipped++;
            cur = null;
            continue;
        }
        // An alarm inside an event has its own DESCRIPTION and SUMMARY: they are not the event's.
        if (/^BEGIN:/i.test(line))
            nested++;
        else if (/^END:/i.test(line))
            nested = Math.max(0, nested - 1);
        if (nested || /^(BEGIN|END):/i.test(line))
            continue;
        const at = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
        if (at < 1)
            continue;
        const [name, ...p] = line.slice(0, at).split(';'), value = line.slice(at + 1), params = p.join(';'), key = name.toUpperCase();
        if (key === 'DTSTART')
            cur.start = icsTime(value, params);
        else if (key === 'DTEND')
            cur.end = icsTime(value, params);
        else if (key === 'DURATION')
            cur.duration = durationMs(value);
        else if (key === 'SUMMARY')
            cur.summary = unescapeIcs(value);
        else if (key === 'LOCATION')
            cur.location = unescapeIcs(value);
        else if (key === 'DESCRIPTION')
            cur.description = unescapeIcs(value);
        else if (key === 'RRULE')
            cur.rrule = value;
        else if (key === 'UID')
            cur.uid = value;
        else if (key === 'STATUS')
            cur.status = clean(value).toUpperCase() || null;
        else if (key === 'ATTENDEE') {
            const a = icsPerson(value, params);
            if (a) cur.attendees = [...(cur.attendees ?? []), a];
        } else if (key === 'ORGANIZER')
            cur.organizer = icsPerson(value, params);
        else if (key === 'RECURRENCE-ID')
            cur.recurrenceId = icsTime(value, params);
        else if (key === 'EXDATE' || key === 'RDATE')
            cur[key === 'EXDATE' ? 'exdates' : 'rdates'].push(...value.split(',').map(v => icsTime(v, params)).filter(Boolean));
    }
    // A time's own zone: `Z` is UTC, a TZID Intl knows is that zone, else none (floating, or a zone not known here).
    const own = t => t.allDay ? null : t.utc ? 'UTC' : knownZone(t.tzid) ? t.tzid : null;
    const at = (t, wall = t.wall) => own(t) ? instantOf(wall, own(t)) : wall;
    const shown = (t, wall) => {
        if (t.allDay)
            return { date: wallIn(wall, 'UTC').date, time: null, allDay: true, utc: false, tzid: null, zone: null, ms: wall };
        const z = own(t), ms = z ? instantOf(wall, z) : wall;
        return { ...wallIn(ms, z ? zone : 'UTC'), allDay: false, utc: t.utc, tzid: t.tzid, zone: z ? zone : null, ms };
    };
    const row = (e, wall, extra = {}) => {
        const length = e.end ? e.end.wall - e.start.wall : e.duration ?? null;
        return { uid: e.uid ?? null, summary: e.summary || '(no title)', start: shown(e.start, wall), end: length === null ? null : shown(e.end ?? e.start, wall + length), location: e.location ?? null, description: e.description ?? null, repeats: repeats(e.rrule), attendees: e.attendees ?? [], organizer: e.organizer ?? null, status: e.status ?? null, ...extra };
    };
    const overrides = new Map(raw.filter(e => e.recurrenceId && e.uid).map(e => [`${e.uid} ${at(e.recurrenceId)}`, e]));
    const out = [];
    for (const e of raw) {
        if (e.recurrenceId && raw.some(x => x !== e && x.uid === e.uid && !x.recurrenceId))
            continue;
        const r = e.rrule ? parseRule(e.rrule) : null;
        if (!r && !e.rdates.length) {
            out.push(row(e, e.start.wall));
            continue;
        }
        const unknown = r ? Object.keys(r).filter(k => !EXPANDS.has(k)) : [];
        if (r && (unknown.length || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.FREQ))) {
            out.push(row(e, e.start.wall, { notExpanded: unknown.length ? unknown.join(', ') : `FREQ=${r.FREQ ?? ''}` }));
            continue;
        }
        const { starts, bounded } = r ? expandRule(r, e.start.wall, { horizon: horizon ?? e.start.wall + 366 * DAY, cap }) : { starts: [e.start.wall], bounded: true };
        const gone = new Set(e.exdates.map(t => t.allDay ? `d${t.wall}` : `t${own(t) || !own(e.start) ? at(t) : instantOf(t.wall, own(e.start))}`));
        const kept = [...new Set([...starts, ...e.rdates.map(t => t.wall)])].sort((a, b) => a - b).filter(w => !gone.has(`d${dayOf(w)}`) && !gone.has(`t${at(e.start, w)}`));
        kept.forEach((w, i) => {
            const o = overrides.get(`${e.uid} ${at(e.start, w)}`);
            out.push(o ? row(o, o.start.wall, { repeats: repeats(e.rrule), occurrence: i + 1 }) : row(e, w, { occurrence: i + 1, ...(!bounded && i === kept.length - 1 ? { continues: true } : {}) }));
        });
    }
    out.sort((a, b) => a.start.date.localeCompare(b.start.date) || (a.start.allDay === b.start.allDay ? (a.start.time ?? '').localeCompare(b.start.time ?? '') : a.start.allDay ? -1 : 1));
    return { events: out, skipped };
}
/** An all-day event's end is the day after its last day (iCalendar's exclusive DTEND): the last day it covers. */
export function lastDay(e) {
    if (!e.end)
        return e.start.date;
    if (!e.end.allDay)
        return e.end.date;
    const d = new Date(`${e.end.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const day = d.toISOString().slice(0, 10);
    return day < e.start.date ? e.start.date : day;
}
