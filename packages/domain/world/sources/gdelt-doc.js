import { bodyOf, pathOf, clip } from './text.js';
import { fipsOf, isoOfCountryName, bcp47OfLanguageName, gdeltLanguageOf } from './news-codes.js';

const API = 'https://api.gdeltproject.org/api/v2/doc/doc';
/** Half of GDELT's 15-minute update pass, in ms: when in the pass GDELT saw an article is not said. */
const SEEN_CLOCK = Object.freeze({ sd: 450000 });

/** GDELT's `seendate` (`20261010T064500Z`) as an ISO time, or null. */
export function seenDate(text) {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(text ?? ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null;
}

/** An ISO time less `hours`, as GDELT's `YYYYMMDDHHMMSS`. No clock is read. */
function gdeltTime(since, hours) {
    const t = Date.parse(since);
    if (!Number.isFinite(t)) throw new Error(`gdelt-doc: since is not an ISO time: ${since}`);
    return new Date(t - hours * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

/** The DOC 2.0 query of a script's params: its words, then the theme, the outlets' country and language as operators. */
export function docQuery({ query, theme, country, language }) {
    const parts = [];
    if (query) parts.push(query);
    if (theme) parts.push(`theme:${theme}`);
    if (country) parts.push(`sourcecountry:${fipsOf(country)}`);
    if (language) parts.push(`sourcelang:${gdeltLanguageOf(language)}`);
    return parts.join(' ');
}

/**
 * GDELT DOC 2.0 article lists (keyless; docs/sources.md § gdelt-doc): the newest 250 articles GDELT saw for a query, a
 * GKG theme, the outlets of one country, one language, or a mix. GDELT asks for one request every 5 seconds per
 * address and answers HTTP 429 above it.
 */
export default {
    id: 'gdelt-doc',
    describe: 'GDELT DOC 2.0 article lists by words, GKG theme, outlet country and language (keyless; one request every 5 s per address)',
    classes: ['news.article'],
    needs: [],
    optional: [],
    minEvery: '15m',
    terms: 'gdelt',
    // GDELT asks for one request every 5 s per address (HTTP 429 above it), a gap and not a count: the pacer spaces the
    // reads that tick in the same minute rather than refusing all but the first (docs/sources.md § declared rates).
    // Twice that gap: GDELT answered 429 at one each 6 s (2026-11-04), and the Workers' egress addresses are shared
    // with other clients of GDELT. A 429 is the read's gap (access_denied); nothing is retried.
    rate: { by: 'gdelt-doc', every: '10s' },
    params: { query: 'string?', theme: 'string?', country: 'string?', language: 'string?' },
    requests(params, { since } = {}) {
        if (!params.query && !params.theme && !params.country) throw new Error('gdelt-doc: needs a query, a theme or a country');
        if (params.theme && !/^[A-Z0-9_]+$/.test(params.theme)) throw new Error(`gdelt-doc: theme is a GKG theme (ECON_CENTRALBANK), not ${JSON.stringify(params.theme)}`);
        if (params.country && !/^[A-Z]{2}$/.test(params.country)) throw new Error(`gdelt-doc: country is ISO 3166-1 alpha-2, not ${JSON.stringify(params.country)}`);
        const query = new URLSearchParams({ query: docQuery(params), mode: 'artlist', format: 'json', maxrecords: '250', sort: 'datedesc' });
        // Two hours before `since`: GDELT indexes an article some minutes after its seendate.
        if (since) query.set('startdatetime', gdeltTime(since, 2));
        return [{ url: `${API}?${query}`, headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response).trim();
            // GDELT answers a refused query (a phrase too short, an unknown operator) with HTTP 200 and a sentence.
            if (!text.startsWith('{')) throw new Error(`gdelt-doc: ${pathOf(response.url)} refused the query: ${clip(text, 200)}`);
            const body = JSON.parse(text);
            for (const a of body.articles ?? []) {
                const seenAt = seenDate(a.seendate);
                if (!a.url || !a.title || !seenAt) continue;
                const outlet = String(a.domain || new URL(a.url).hostname).toLowerCase();
                records.push({
                    key: `gdelt:${a.url}`,
                    class: 'news.article',
                    at: seenAt,
                    title: clip(`${outlet}: ${a.title}`, 300),
                    about: `outlet:${outlet}`,
                    data: {
                        url: a.url,
                        canonicalUrl: null,
                        outlet,
                        outletCountry: isoOfCountryName(a.sourcecountry),
                        language: bcp47OfLanguageName(a.language),
                        headline: clip(a.title, 500),
                        summary: null,
                        publishedAt: null,
                        updatedAt: null,
                        seenAt,
                        authors: null,
                        section: null,
                        entities: null,
                    },
                    // GDELT sees articles in 15-minute passes: seendate is the pass, not the publication.
                    quality: { clock: SEEN_CLOCK },
                });
            }
        }
        return records;
    },
};
