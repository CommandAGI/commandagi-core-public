import { bodyOf, clip, decodeEntities, plain, sha256Hex } from './text.js';
import { aboutRetail, cleanUrl, hashOf, MARKET, promotionType, RETAILERS, ZIP } from './retail.js';

/** At most this many banners a page: the hero, the carousels and the deal tiles come first in the markup. */
const MAX_BANNERS = 40;
/** At most this many banner images a read fetches: the first banners carry the page's offer (docs/sources.md § more). */
const MAX_IMAGES = 8;
/** A link whose words say it is the site's chrome, not a promotion. */
const CHROME = /\b(logo|privacy|sign in|sign-in|log in|account|cookie|accessibility|terms of use|skip to|app store|google play)\b/i;

/** The words of a link: its image's alt text and its own text, with a phrase the markup repeats said once. */
function wordsOf(alt, text) {
    const parts = [];
    for (const p of [alt, text].map(s => (s ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean)) if (!parts.some(q => q.includes(p))) parts.push(p);
    return parts.join(' · ');
}

/**
 * The linked images of a page in document order: `<a href> … <img alt src> … </a>`, scripts and styles left out.
 * Regular expressions over the markup, no DOM (the world package runs in a worker).
 */
export function linkedImages(html, site) {
    const body = html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, '');
    const out = [];
    for (const m of body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
        const href = /\bhref\s*=\s*"([^"]*)"/i.exec(m[1])?.[1];
        const img = /<img\b[^>]*>/i.exec(m[2])?.[0];
        if (!href || !img) continue;
        const alt = decodeEntities(/\balt\s*=\s*"([^"]*)"/i.exec(img)?.[1] ?? '');
        const src = decodeEntities(/\bsrc\s*=\s*"([^"]*)"/i.exec(img)?.[1] ?? '');
        const words = wordsOf(alt, plain(m[2]));
        if (words.length < 12 || CHROME.test(words)) continue;
        const link = decodeEntities(href);
        out.push({ words, image: src, link: absolute(link, site) });
    }
    if (out.length >= 3) return out;
    // A card that lays its image beside its link (Walmart's carousels): an image with alt text, and the first link after it.
    const cards = [];
    for (const m of body.matchAll(/<img\b[^>]*>/gi)) {
        const alt = decodeEntities(/\balt\s*=\s*"([^"]*)"/i.exec(m[0])?.[1] ?? '').replace(/\s+/g, ' ').trim();
        if (alt.length < 12 || CHROME.test(alt)) continue;
        const after = body.slice(m.index, m.index + 3000);
        const href = /<a\b[^>]*\bhref\s*=\s*"([^"]*)"/i.exec(after)?.[1];
        if (!href) continue;
        cards.push({ words: alt, image: decodeEntities(/\bsrc\s*=\s*"([^"]*)"/i.exec(m[0])?.[1] ?? ''), link: absolute(decodeEntities(href), site) });
    }
    return cards.length > out.length ? cards : out;
}

const absolute = (link, site) => (link.startsWith('/') && !link.startsWith('//') ? `${site}${link}` : link);

/** An image's URL on https, absolute: its `src` may be a path or protocol-relative. */
const imageUrlOf = (src, site) => {
    const url = absolute(src, site);
    if (url.startsWith('//')) return `https:${url}`;
    return /^https?:\/\//i.test(url) ? url.replace(/^http:\/\//i, 'https://') : null;
};

/**
 * The banner images a read fetches: the first `MAX_IMAGES` distinct image URLs of the page, in banner order, each the
 * image as served (its query kept: the size and format are part of it). `parse` gives each record its hash when the read
 * fetched it (docs/mirrors.md § 4: a banner's identity is its words and image).
 */
function imageUrlsOf(html, site) {
    const out = [];
    for (const b of linkedImages(html, site)) {
        const url = imageUrlOf(b.image, site);
        if (!url || out.includes(url)) continue;
        out.push(url);
        if (out.length >= MAX_IMAGES) break;
    }
    return out;
}

/**
 * The promotion banners of a retailer's own page (docs/sources.md § retail-page): its homepage, a category page or a
 * deals page, read logged out. One `retail.creative` per linked image whose words are not the site's chrome, in page
 * order (`rank`), with the kind of offer its words name. The page has no date of its own: `at` is the answer's
 * `Date` header, when the vantage saw it. Key `page:<path>:<hash of the words, the image and the link>`: the same
 * banner seen again is the same key.
 */
export default {
    id: 'retail-page',
    describe: "A retailer's own homepage, category or deals page: its promotion banners in page order; keyless, logged out",
    classes: ['retail.creative'],
    terms: params => [`retail-${params.retailer}`],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { retailer: Object.keys(RETAILERS), market: 'string', surface: ['homepage', 'category', 'deals'], path: 'string?', postalCode: 'string?' },
    requests({ retailer, market, path, postalCode }) {
        if (!MARKET.test(market)) throw new Error(`retail-page: market is like us-austin, not ${JSON.stringify(market)}`);
        if (postalCode !== undefined && !ZIP.test(postalCode)) throw new Error('retail-page: postalCode is a US ZIP');
        const p = path ?? '/';
        if (!/^\/[^\s#]*$/.test(p) || p.startsWith('//')) throw new Error(`retail-page: path is a path on the retailer's site, not ${JSON.stringify(p)}`);
        return [{ url: `${RETAILERS[retailer].site}${p}`, headers: { accept: 'text/html' } }];
    },
    // A banner's image, fetched after the page (docs/sources.md § more): an image that cannot be read keeps its record
    // with no hash, so a blocked image host never turns a page read into a failed one.
    more(params, responses) {
        const first = responses[0];
        if (!first || first.status !== 200) return [];
        return imageUrlsOf(bodyOf(first), RETAILERS[params.retailer].site).map(url => ({ url, as: 'bytes', optional: true }));
    },
    async parse(params, responses) {
        const response = responses[0];
        const html = bodyOf(response);
        const date = Object.entries(response.headers ?? {}).find(([k]) => k.toLowerCase() === 'date')?.[1];
        const seen = Date.parse(date ?? '');
        if (!Number.isFinite(seen)) throw new Error('retail-page: the answer has no Date header, so the page has no day');
        if (!/<html|<body|<a\b/i.test(html)) throw new Error('retail-page: the answer is not a page');
        const at = new Date(seen).toISOString().replace('.000Z', 'Z');
        const site = RETAILERS[params.retailer].site, path = params.path ?? '/';
        const urls = imageUrlsOf(html, site);
        const imageHashes = new Map();
        for (const [i, url] of urls.entries()) {
            const image = responses[i + 1];
            if (!image?.bytes?.length) continue;
            imageHashes.set(url, `sha-256:${await sha256Hex(image.bytes)}`);
        }
        const records = [], keys = new Set();
        for (const b of linkedImages(html, site)) {
            const link = cleanUrl(b.link), image = cleanUrl(b.image), served = imageUrlOf(b.image, site);
            const key = `page:${path}:${hashOf(b.words, image, link)}`;
            if (keys.has(key)) continue;
            keys.add(key);
            const type = promotionType(b.words);
            records.push({
                key,
                class: 'retail.creative',
                at,
                title: clip(`${RETAILERS[params.retailer].name} ${params.surface} #${records.length + 1}: ${b.words}`, 300),
                about: aboutRetail(params.retailer, null),
                data: {
                    retailer: params.retailer,
                    banner: null,
                    market: params.market,
                    postalCode: params.postalCode ?? null,
                    store: null,
                    surface: params.surface,
                    placement: 'linked-image',
                    rank: records.length + 1,
                    headline: clip(b.words, 200),
                    text: clip(b.words, 500),
                    imageUrl: image,
                    imageHash: served ? (imageHashes.get(served) ?? null) : null,
                    link,
                    validFrom: null,
                    validTo: null,
                    source: `${site}${path}`,
                    promotionType: type === 'featured' ? null : type,
                },
                quality: { clock: { sd: 500 } },
            });
            if (records.length >= MAX_BANNERS) break;
        }
        if (!records.length) {
            // A refusal page served with HTTP 200 (Lowe's "Access Denied", Walmart's "Robot or human?") is what the vantage
            // was shown, not a failed read: the read saw nothing it was meant to see.
            const refusal = /<title>\s*(Access Denied|Robot or human\?|Just a moment|Attention Required)/i.exec(html)?.[1];
            if (refusal) return { records, gap: { state: 'access_denied', reason: `the site answered "${refusal}"` } };
            throw new Error('retail-page: no banner on the page (a changed page)');
        }
        return records;
    },
};
