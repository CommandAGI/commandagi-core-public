/**
 * What the attention adapters share (docs/mirrors.md § 5; schemas/attention.js): when an answer was served, the
 * observer it was served to, a creative's identity, and a published range as a value and its uncertainty. Pure.
 */
import { fnv32 } from './text.js';
import { feedDate } from './rss.js';

/**
 * When the surface served the answer: its `Date` header, as an ISO time. A page that says no time of its own is dated
 * by the server's answer, never by a clock the adapter reads; an answer without one throws.
 */
export function servedAt(response, id) {
    const at = feedDate(response?.headers?.date ?? response?.headers?.Date);
    if (!at) throw new Error(`${id}: the answer has no Date header`);
    return at;
}

/** The observer's name (`ctx.vantage`, docs/mirrors.md § 2), or null when the source names none. */
export const vantageOf = ctx => (typeof ctx?.vantage?.name === 'string' ? ctx.vantage.name : null);

/** The market a read stands for: the source's own `market` param, else the vantage's country, else null. */
export function marketOf(params, ctx) {
    const m = params?.market ?? ctx?.vantage?.location?.country ?? null;
    return typeof m === 'string' && /^[A-Za-z]{2}$/.test(m) ? m.toUpperCase() : null;
}

/** A creative with its absent parts left out. */
export function creativeOf({ headline, body, imageHash, landingUrl, snapshotUrl } = {}) {
    const out = {};
    for (const [k, v] of Object.entries({ headline, body, imageHash, landingUrl, snapshotUrl })) if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    return out;
}

/** The identity of a creative, the same from every vantage: `fnv:` of its publisher and its parts. */
export function creativeIdOf(publisher, creative) {
    return `fnv:${fnv32([publisher ?? '', creative.headline ?? '', creative.body ?? '', creative.imageHash ?? '', creative.landingUrl ?? ''].join('␟'))}`;
}

/**
 * A published range as a value and its uncertainty (docs/records.md § 3.2): the middle and `{ lo, hi }`; an open top
 * (Meta's "1M+") is the bottom and `unknown`; no range is null.
 */
export function rangeOf(lo, hi) {
    const l = lo == null || lo === '' ? null : Number(lo), h = hi == null || hi === '' ? null : Number(hi);
    if (l === null || !Number.isFinite(l)) return { value: null, u: null };
    if (h === null || !Number.isFinite(h)) return { value: l, u: 'unknown' };
    return { value: (l + h) / 2, u: { lo: l, hi: h } };
}

/** The bounds of a printed range ("1K-10K", "10M+", "<1K") as numbers; null when it is not one. */
export function printedRange(text) {
    const t = String(text ?? '').replace(/,/g, '').trim();
    const n = s => {
        const m = /^(\d+(?:\.\d+)?)([KMB])?$/i.exec(s.trim());
        return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]?.toLowerCase()] ?? 1) : null;
    };
    let m = /^(.+?)\s*-\s*(.+)$/.exec(t);
    if (m && n(m[1]) !== null && n(m[2]) !== null) return { lo: n(m[1]), hi: n(m[2]) };
    m = /^(.+)\+$/.exec(t);
    if (m && n(m[1]) !== null) return { lo: n(m[1]), hi: null };
    m = /^<\s*(.+)$/.exec(t);
    if (m && n(m[1]) !== null) return { lo: 0, hi: n(m[1]) };
    return null;
}

/** An address made absolute against the page it was on; null for a non-web link. */
export function absolute(href, base) {
    try {
        const u = new URL(href, base);
        return /^https?:$/.test(u.protocol) ? u.toString() : null;
    }
    catch {
        return null;
    }
}

/** The registrable-looking host of an address (www. removed), or null. */
export function hostOf(url) {
    try {
        return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    }
    catch {
        return null;
    }
}
