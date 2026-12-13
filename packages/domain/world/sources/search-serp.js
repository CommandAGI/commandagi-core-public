import { bodyOf, decodeEntities, fnv32, plain } from './text.js';
import { absolute, creativeIdOf, creativeOf, hostOf, marketOf, servedAt, vantageOf } from './attention.js';

/**
 * A search engine's result page for fixed queries, logged out, as one vantage is served it (docs/sources.md §
 * search-serp). Each query is one request; each page gives one `attention.ranking` (the organic results in order, and
 * how many ads came with them) and one `attention.exposure` per ad (its advertiser, top or bottom, its rank there).
 *
 * Engines, by their terms (terms/attention.js): `duckduckgo` reads `html.duckduckgo.com/html/`, whose robots.txt
 * allows it; `google` and `bing` are written in full and commented out in the monitors: Google's robots.txt disallows
 * /search and its terms forbid automated access against it; Bing's robots.txt disallows /search and its terms forbid
 * scraping. Their parsers were tested on synthetic pages of the shape their result pages had; no page was read.
 *
 * Keys hold the vantage and a hash of the query: two vantages and several queries share one script's thread. A page
 * that is a robot check is `gap: access_denied`, never zero results.
 */
const ENGINES = {
    duckduckgo: { surface: 'duckduckgo:serp', terms: 'duckduckgo', host: 'duckduckgo.com', url: q => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}` },
    google: { surface: 'google:serp', terms: 'google-search', host: 'google.com', url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=en&num=10` },
    bing: { surface: 'bing:serp', terms: 'bing', host: 'bing.com', url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
};
/** The robot checks met so far: a page that is one holds no results. */
const CHECKS = [/anomaly-modal|anomaly\.js/i, /unusual traffic from your computer network|\/sorry\/index/i, /<title>[^<]*captcha/i];

/** DuckDuckGo wraps every result in `//duckduckgo.com/l/?uddg=<the address>`. */
const unwrapDdg = href => {
    const u = absolute(decodeEntities(href), 'https://duckduckgo.com/');
    if (!u) return null;
    const inner = new URL(u).searchParams.get('uddg');
    return inner ?? u;
};

/** DuckDuckGo's results in page order: `{ ad, title, url, snippet, advertiser }`. An ad's advertiser is its ad_domain. */
function duckduckgo(html) {
    const out = [];
    for (const block of html.split(/(?=<div class="result results_links)/).slice(1)) {
        const head = /^<div class="([^"]*)"/.exec(block)?.[1] ?? '';
        const a = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
        if (!a) continue;
        const target = unwrapDdg(a[1]);
        const snippet = plain(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/.exec(block)?.[1] ?? '') || null;
        if (/\bresult--ad\b/.test(head)) {
            let advertiser = null;
            try {
                advertiser = new URL(target).searchParams.get('ad_domain');
            }
            catch { /* an ad whose click address is not a URL names no advertiser */ }
            out.push({ ad: true, title: plain(a[2]), url: null, snippet, advertiser: advertiser?.toLowerCase() ?? null });
        }
        else out.push({ ad: false, title: plain(a[2]), url: target, snippet, advertiser: null });
    }
    return out;
}

/** Google's results: a link to `/url?q=<address>` (or the address) around an `<h3>`; ads are `data-text-ad` blocks. */
function google(html) {
    const out = [];
    for (const m of html.matchAll(/<div[^>]*data-text-ad[^>]*>([\s\S]*?)<\/div>\s*<\/div>|<a[^>]*href="([^"]+)"[^>]*>\s*<h3[^>]*>([\s\S]*?)<\/h3>/g)) {
        if (m[1] !== undefined) {
            const title = plain(/role="heading"[^>]*>([\s\S]*?)<\/div>/.exec(m[1])?.[1] ?? '');
            const shown = /data-dtld="([^"]+)"/.exec(m[1])?.[1] ?? null;
            if (title) out.push({ ad: true, title, url: null, snippet: null, advertiser: shown?.toLowerCase() ?? null });
            continue;
        }
        const href = decodeEntities(m[2]);
        const target = href.startsWith('/url?') ? new URL(href, 'https://www.google.com').searchParams.get('q') : absolute(href, 'https://www.google.com/');
        if (target && !hostOf(target)?.endsWith('google.com')) out.push({ ad: false, title: plain(m[3]), url: target, snippet: null, advertiser: null });
    }
    return out;
}

/** Bing's results: `<li class="b_algo">` with an `<h2><a href>`; ads `<li class="b_ad">` lists of `<h2><a>` with a shown domain. */
function bing(html) {
    const out = [];
    for (const m of html.matchAll(/<li class="(b_algo|b_ad)[^"]*"[^>]*>([\s\S]*?)<\/li>/g)) {
        const a = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(m[2]);
        if (!a) continue;
        if (m[1] === 'b_ad') out.push({ ad: true, title: plain(a[2]), url: null, snippet: null, advertiser: plain(/<cite[^>]*>([\s\S]*?)<\/cite>/.exec(m[2])?.[1] ?? '').replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '').toLowerCase() || null });
        else out.push({ ad: false, title: plain(a[2]), url: absolute(decodeEntities(a[1]), 'https://www.bing.com/'), snippet: null, advertiser: null });
    }
    return out;
}

const PARSERS = { duckduckgo, google, bing };

export default {
    id: 'search-serp',
    describe: "A search engine's logged-out result page for fixed queries, as a vantage is served it: organic results and ads",
    terms: ({ engine } = {}) => ENGINES[engine]?.terms ?? 'google-search',
    classes: ['attention.ranking', 'attention.exposure'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { engine: ['duckduckgo', 'google', 'bing'], queries: 'string[]', market: 'string?' },
    requests({ engine, queries }) {
        if (!queries?.length || queries.length > 10) throw new Error('search-serp: queries is a list of 1 to 10 searches');
        return queries.map(q => ({ url: ENGINES[engine].url(q) }));
    },
    parse(params, responses, ctx = {}) {
        const { engine } = params;
        const { surface, host } = ENGINES[engine];
        const vantage = vantageOf(ctx), market = marketOf(params, ctx);
        const records = [];
        for (const [i, response] of responses.entries()) {
            const html = bodyOf(response);
            if (CHECKS.some(re => re.test(html))) return { records, gap: { state: 'access_denied', reason: `${engine} answered a robot check` } };
            // The answers come in the order of the requests: one a query.
            const query = params.queries[i];
            const at = servedAt(response, 'search-serp');
            const results = PARSERS[engine](html);
            const organic = results.filter(r => !r.ad);
            const firstOrganic = results.findIndex(r => !r.ad);
            const base = `${surface}@${vantage ?? 'self'}:${fnv32(query)}:${at}`;
            records.push({
                key: base,
                class: 'attention.ranking',
                at,
                title: `${engine} "${query}"${vantage ? ` (${vantage})` : ''}: ${organic.slice(0, 3).map(r => hostOf(r.url)).join(', ')}${results.length > organic.length ? `; ${results.length - organic.length} ads` : ''}`,
                about: `surface:${surface}`,
                data: {
                    surface, list: 'serp', query, market, project: null, vantage,
                    items: organic.map((r, i) => ({ rank: i + 1, id: r.url, name: r.title, url: r.url })),
                    count: organic.length,
                    ads: results.length - organic.length,
                    day: null,
                },
            });
            const placed = { top: 0, bottom: 0 };
            results.forEach((r, i) => {
                if (!r.ad) return;
                const placement = firstOrganic < 0 || i < firstOrganic ? 'top' : 'bottom';
                const rank = ++placed[placement];
                const creative = creativeOf({ headline: r.title, body: r.snippet });
                records.push({
                    key: `${base}:${placement}:${rank}`,
                    class: 'attention.exposure',
                    at,
                    title: `${engine} ad "${query}" ${placement} #${rank}: ${r.advertiser ?? 'unknown advertiser'}: ${r.title.slice(0, 120)}`,
                    about: r.advertiser ? `advertiser:domain:${r.advertiser}` : `surface:${surface}`,
                    data: { surface, kind: 'ad', placement, rank, query, creative, creativeId: creativeIdOf(r.advertiser ?? host, creative), advertiser: r.advertiser ? { name: r.advertiser, id: r.advertiser } : null, publisher: host, market, vantage },
                });
            });
        }
        return records;
    },
};
