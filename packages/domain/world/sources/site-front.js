import { bodyOf, decodeEntities, plain } from './text.js';
import { absolute, creativeIdOf, creativeOf, hostOf, marketOf, servedAt, vantageOf } from './attention.js';

/**
 * A site's front page as one vantage is served it (docs/sources.md § site-front): the headlines in the page's order,
 * each an `attention.exposure` (kind `editorial`, placement `front`, its rank). The page is read as served HTML, so
 * this adapter reads on every fetch path, an exit's too (`via="vpn"`): the difference between vantages is the signal
 * (docs/mirrors.md § 5). A page drawn by script shows no headlines here and fails the read; a rendered read (a page
 * adapter) is not built (docs/next.md § mirrors).
 *
 * A headline is a heading (`<h1>`–`<h4>`) with a link inside it or around it, to the site itself; the first `top` of
 * them in document order (absent 20) are the records. "Above the fold" is not known from HTML: rank is the order in
 * the document. `at` is the answer's Date. Key `site-front:<site>@<vantage>:<at>:front:<rank>`: two vantages of one
 * script both record. `creativeId` is the same headline and address from every vantage, so `consolidate` says how
 * many vantages were served one headline.
 */
const SITE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** The front-page terms the catalog holds (terms/attention.js); another site reads under `front-unread`. */
const TERMED = { 'tagesschau.de': 'front-tagesschau', 'yle.fi': 'front-yle', 'spiegel.de': 'front-spiegel', 'theguardian.com': 'front-guardian' };
const HEADING = /<(h[1-4])\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
/** How far back a link that wraps a heading may open (a teaser card's markup before its heading). */
const WRAP = 4000;

/** The link of a heading: one inside it, else an `<a>` opened before it and not yet closed. */
function linkOf(html, at, inner) {
    const own = /<a\b[^>]*?\shref\s*=\s*"([^"]+)"/i.exec(inner);
    if (own) return own[1];
    const before = html.slice(Math.max(0, at - WRAP), at);
    const open = before.toLowerCase().lastIndexOf('<a '), close = before.toLowerCase().lastIndexOf('</a>');
    if (open < 0 || close > open) return null;
    return /\shref\s*=\s*"([^"]+)"/i.exec(before.slice(open))?.[1] ?? null;
}

export default {
    id: 'site-front',
    describe: "A site's front page as a vantage is served it: its headlines in order, as exposures",
    terms: ({ site } = {}) => TERMED[site] ?? 'front-unread',
    classes: ['attention.exposure'],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { site: 'string', url: 'string', top: 'number?', market: 'string?' },
    requests({ site, url }) {
        if (!SITE.test(site ?? '')) throw new Error(`site-front: site is a domain (tagesschau.de), not ${JSON.stringify(site)}`);
        if (hostOf(url) !== site && !hostOf(url)?.endsWith(`.${site}`)) throw new Error(`site-front: ${url} is not on ${site}`);
        return [{ url }];
    },
    parse(params, responses, ctx = {}) {
        const { site, top } = params;
        const response = responses[0];
        const html = bodyOf(response);
        const at = servedAt(response, 'site-front');
        const n = top ?? 20;
        if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('site-front: top is a whole number from 1 to 50');
        const vantage = vantageOf(ctx), market = marketOf(params, ctx);
        const seen = new Set(), records = [];
        for (const m of html.matchAll(HEADING)) {
            if (records.length >= n) break;
            const headline = plain(m[2]);
            const href = linkOf(html, m.index, m[2]);
            if (!headline || !href) continue;
            const landingUrl = absolute(decodeEntities(href), params.url);
            const host = landingUrl && hostOf(landingUrl);
            // A link off the site (a partner, a shop) is not the site's headline.
            if (!host || (host !== site && !host.endsWith(`.${site}`)) || seen.has(landingUrl)) continue;
            seen.add(landingUrl);
            const rank = records.length + 1;
            const creative = creativeOf({ headline, landingUrl });
            records.push({
                key: `site-front:${site}@${vantage ?? 'self'}:${at}:front:${rank}`,
                class: 'attention.exposure',
                at,
                title: `${site} #${rank}${vantage ? ` (${vantage})` : ''}: ${headline.slice(0, 160)}`,
                about: `surface:site-front:${site}`,
                data: { surface: `site-front:${site}`, kind: 'editorial', placement: 'front', rank, query: null, creative, creativeId: creativeIdOf(site, creative), advertiser: null, publisher: site, market, vantage },
            });
        }
        if (!records.length) throw new Error(`site-front: no headline links to ${site} in the served page (drawn by script, or the markup changed)`);
        return records;
    },
};
