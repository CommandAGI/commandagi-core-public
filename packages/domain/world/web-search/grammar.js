/* What every web search provider's grammar shares (docs/search.md § adding a provider). Pure: no network, no clock.

   A provider's file says how to ask it (a request: method, URL, headers, body) and how to read its answer (results in
   the one shape below). The executor (packages/runtime/adapters/web-search.js) sends the request; nothing here does. */

/** One result in the one shape. A provider's own fields that do not fit stay under `extra`, never dropped. */
export function result({ url, title = '', snippet = '', content = null, published = null, score = null, extra = {} }, source) {
    return {
        url: String(url),
        title: clip(plain(title), 300),
        snippet: clip(plain(snippet), 1000),
        content: content == null || content === '' ? null : String(content),
        published: isoDate(published),
        source,
        score: Number.isFinite(score) ? score : null,
        extra: compact(extra),
    };
}

/** A date a provider wrote in any common form, as an ISO date-time; null when it is not a date. */
export function isoDate(v) {
    if (v == null || v === '') return null;
    // A date-time without a zone is read as UTC: the same answer on every machine.
    const text = String(v), zoneless = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text);
    const t = typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : Date.parse(zoneless ? `${text.replace(' ', 'T')}Z` : text);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** HTML and entities out, runs of space folded: the text a person reads. */
export function plain(text) {
    return String(text ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/\s+/g, ' ').trim();
}

export const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** An object without its null, undefined and empty-string values. */
export function compact(o) {
    return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

/** `?a=1&b=2` from an object, skipping empty values. */
export function qs(params) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : '';
}

/** A JSON POST with a bearer token. */
export const bearerJson = (url, token, body, headers = {}) => ({ method: 'POST', url, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** A domain list as `site:` terms a plain query engine understands. */
export function siteTerms(domains = [], exclude = []) {
    const include = domains.length === 0 ? [] : domains.length === 1 ? [`site:${domains[0]}`] : [`(${domains.map(d => `site:${d}`).join(' OR ')})`];
    return [...include, ...exclude.map(d => `-site:${d}`)].join(' ');
}

/** The query with the request's domain filters spelled into it, for engines with no filter fields. */
export const withSites = req => [req.query, siteTerms(req.domains, req.excludeDomains)].filter(Boolean).join(' ');

/** The answer's citations: unique URLs in order. */
export function citations(list) {
    const seen = new Set(), out = [];
    for (const c of list ?? []) {
        const url = typeof c === 'string' ? c : c?.url;
        if (!url || seen.has(url)) continue;
        seen.add(url);
        out.push(compact({ url, title: typeof c === 'string' ? undefined : plain(c.title ?? '') || undefined }));
    }
    return out;
}

/** A date a request names (`since`, `until`) as YYYY-MM-DD. */
export const day = iso => (iso ? String(iso).slice(0, 10) : undefined);

/** A price in the pass-through shape (packages/domain/core/src/passthrough-price.ts), checked against `sourceUrl`. */
export const price = (provider, usage, { checkedAt = '2026-10-05', sourceUrl, note, source = 'provider-list-price' } = {}) => ({
    provider, service: 'web-search', currency: 'USD', oneTimeMicros: 0, monthlyMicros: 0,
    usage: Object.entries(usage).map(([unit, micros]) => ({ unit, micros })),
    source, checkedAt, marginRule: 'round-up', ...(sourceUrl ? { sourceUrl } : {}), ...(note ? { note } : {}),
});

/** The unit a provider's own answer reports its charge in, as micro-USD: what it says it billed is what is settled. */
export const REPORTED = 'reported-micro';
