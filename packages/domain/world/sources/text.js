/**
 * Pure text helpers of the source adapters (docs/sources.md): CSV rows, XML and HTML pieces by regular expression, and
 * dates. No DOM: the world package runs in a worker, a host and a page alike.
 */

/**
 * A URL without its query, for an error message. A thrown message becomes a `source_failed` record, and several sources
 * take their key in the query, so a message never holds a query.
 */
export function pathOf(url) {
    return String(url ?? 'request').replace(/[?#].*$/s, '');
}

/** The SHA-256 of some bytes, hex: an image's identity when a read fetched it (docs/mirrors.md § 4). */
export async function sha256Hex(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The body of a response, or a thrown error when the source refused. A parser never turns a refusal into records. */
export function bodyOf(response) {
    if (!response || typeof response.text !== 'string') throw new Error('source: a response without a body');
    if (response.status != null && (response.status < 200 || response.status > 299)) throw new Error(`source: ${pathOf(response.url)} answered HTTP ${response.status}`);
    return response.text.replace(/^﻿/, '');
}

export function json(response) {
    return JSON.parse(bodyOf(response));
}

/**
 * RFC 4180 rows: quoted fields may hold commas, quotes ("") and line breaks; a field may mix quoted and bare runs
 * (OFAC writes `-0- ` with a space after its quotes). Fields are slices of `text`, never built a character at a time:
 * a field grown by `+=` costs a string per character, and OFAC's 5.7 MB list then needed more than 128 MB.
 */
export function csvRows(text) {
    const rows = [], n = text.length;
    let row = [], parts = [], i = 0, start = 0;
    while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 34) {
            if (i > start) parts.push(text.slice(start, i));
            let j = i + 1, segment = '';
            for (;;) {
                const q = text.indexOf('"', j);
                if (q < 0) { segment += text.slice(j); j = n; break; }
                segment += text.slice(j, q);
                if (text.charCodeAt(q + 1) === 34) { segment += '"'; j = q + 2; continue; }
                j = q + 1;
                break;
            }
            parts.push(segment);
            i = start = j;
            continue;
        }
        if (c === 44 || c === 10 || c === 13) {
            if (i > start) parts.push(text.slice(start, i));
            row.push(parts.length === 1 ? parts[0] : parts.join(''));
            parts = [];
            if (c !== 44) {
                if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
                rows.push(row);
                row = [];
            }
            i = start = i + 1;
            continue;
        }
        i++;
    }
    if (i > start) parts.push(text.slice(start, i));
    if (parts.length || row.length) { row.push(parts.join('')); rows.push(row); }
    return rows.filter(r => r.length > 1 || r[0] !== '');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', ndash: '–', mdash: '—', hellip: '…', pound: '£', euro: '€' };
export function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
        if (name[0] === '#') return String.fromCodePoint(name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
        return ENTITIES[name.toLowerCase()] ?? all;
    });
}

/** The text of the first `<tag>` in `xml` (CDATA unwrapped, entities decoded, trimmed), or null. */
export function tagText(xml, tag) {
    const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
    if (!m) return null;
    const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(m[1]);
    return (cdata ? cdata[1] : decodeEntities(m[1])).trim();
}

/** Every `<tag>…</tag>` block of `xml`, in order. */
export function blocks(xml, tag) {
    return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'))].map(m => m[0]);
}

/** HTML to one line of text: tags out, entities decoded, white space collapsed. */
export function plain(html) {
    return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = n => String(n).padStart(2, '0');
export const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/** `since` (an ISO time or null) less `days`, as YYYY-MM-DD; null stays null. No clock is read. */
export function daysBefore(since, days) {
    if (!since) return null;
    const t = Date.parse(since);
    if (!Number.isFinite(t)) throw new Error(`source: since is not an ISO time: ${since}`);
    return new Date(t - days * 86400000).toISOString().slice(0, 10);
}

/** A number from a source's text, or null for a missing value ("", ".", "-", "null", "(NA)"). */
export function num(text) {
    if (text == null) return null;
    const t = String(text).replace(/,/g, '').trim();
    if (t === '' || t === '.' || t === '-' || t === 'null' || t === '(NA)') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

/** FNV-1a of a string as 8 hex digits: a short, stable part of a key made from a long text (an action's words). */
export function fnv32(text) {
    let h = 0x811c9dc5;
    for (const c of String(text)) {
        h ^= c.codePointAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/** A period as the date it starts: "2026" → 2026-01-01, "2026-08" → 2026-08-01, "2026-Q2" → 2026-04-01, a day stays. */
export function periodDate(period) {
    const p = String(period ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(p)) return `${p}:00:00Z`;
    let m = /^(\d{4})-?(\d{2})$/.exec(p);
    if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return ymd(m[1], Number(m[2]), 1);
    m = /^(\d{4})-?Q([1-4])$/.exec(p);
    if (m) return ymd(m[1], 3 * Number(m[2]) - 2, 1);
    if (/^\d{4}$/.test(p)) return ymd(p, 1, 1);
    return null;
}

/** A clipped text for `data`: a source's long fields (a description, an article summary) are not the record. */
export function clip(text, max = 500) {
    if (text == null || text === '') return null;
    const t = String(text).replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * A request whose query holds a secret: `url` to fetch, and `shownUrl`, the same URL without the secret parameters,
 * for provenance (docs/sources.md § what an adapter takes and gives). `query` is a list of [name, value] pairs; a null
 * value is left out.
 */
export function keyedRequest(base, query, secretParams, headers = {}) {
    const all = new URLSearchParams(), shown = new URLSearchParams();
    for (const [name, value] of query) {
        if (value === undefined || value === null) continue;
        all.append(name, String(value));
        if (!secretParams.includes(name)) shown.append(name, String(value));
    }
    const url = `${base}?${all}`, shownUrl = `${base}?${shown}`;
    return url === shownUrl ? { url, headers } : { url, shownUrl, headers };
}

/** The secret a request needs, or a thrown error naming it. The runtime records `source_blocked` before it gets here. */
export function secret(secrets, name, id) {
    const value = secrets?.[name];
    if (!value) throw new Error(`${id}: needs ${name}`);
    return value;
}

/**
 * The rounding of a number as its source printed it (docs/records.md § 3.2): `{ half }`, half a unit of its last
 * digit ("4.80" → 0.005, "159,044" → 0.5, "1.5E3" → 50). Null for a text that is not a plain number. The digits are
 * the printed ones: 4.80 read as a number would lose its last zero.
 */
export function printedHalf(text) {
    const m = /^[+-]?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(text ?? '').replace(/,/g, '').trim());
    if (!m || !(m[1] || m[2])) return null;
    const decimals = (m[2] ?? '').length - Number(m[3] ?? 0);
    return { half: Number((0.5 * 10 ** -decimals).toPrecision(12)) };
}

/** `quality.u` of the named fields as printed (`{ value: "4.80" }` → `{ value: { half: 0.005 } }`); a field not printed is left out. */
export function printedU(printed) {
    const u = {};
    for (const [name, text] of Object.entries(printed)) {
        const half = printedHalf(text);
        if (half) u[name] = half;
    }
    return u;
}

const DAY_MS = 86400000;

/**
 * The uncertainty of a record's `at` from how the source wrote the time (§ 3.1 `clock`), `{ sd }` in ms: half its last
 * unit, a bound on the spread. A day → half a day; to the minute → 30 s; to the second → 500 ms; n decimals of a
 * second → 500 / 10ⁿ ms. Decimals that are all zeros are padding (EDGAR and Hugging Face write .000): to the second.
 * Null for a text with no date or time.
 */
export function clockOf(text) {
    const t = String(text ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { sd: DAY_MS / 2 };
    const m = /\d{1,2}:\d{2}(?::(\d{2})(?:[.,](\d+))?)?/.exec(t);
    if (!m) return null;
    if (m[1] === undefined) return { sd: 30000 };
    const decimals = /^0*$/.test(m[2] ?? '') ? 0 : m[2].length;
    return { sd: Number((500 / 10 ** decimals).toPrecision(12)) };
}

/** Half a day in ms: the clock of an `at` that is a day. */
export const DAY_CLOCK = Object.freeze({ sd: DAY_MS / 2 });

/**
 * Each record with `quality.clock` from how finely its `at` was written (`clockOf`), or `clock` when the source's own
 * resolution is coarser than its text (regulations.gov writes a day as midnight Eastern). A record keeps a clock it has.
 */
export function clocked(records, clock = null) {
    for (const r of records) {
        const c = clock ?? clockOf(r.at);
        if (c && !r.quality?.clock) r.quality = { ...r.quality, clock: c };
    }
    return records;
}

/**
 * `{ quality }` to spread into a record, its empty parts left out; nothing when nothing is left (an absent `quality`
 * means the schema's defaults).
 */
export function withQuality(parts) {
    const quality = {};
    for (const [k, v] of Object.entries(parts)) {
        if (v === undefined || v === null || v === false) continue;
        if (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length) continue;
        quality[k] = v;
    }
    return Object.keys(quality).length ? { quality } : {};
}
