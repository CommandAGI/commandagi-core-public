import { clip, json } from './text.js';
import { aboutRetail, cleanUrl, FLIPP_RETAILERS, hashOf, MARKET, money, promotionType, RETAILERS, retailerOfBanner, ZIP } from './retail.js';

const BASE = 'https://backflipp.wishabi.com/flipp';
/** At most this many flyers a read: a market's retailer runs one to four at a time (a weekly ad, a savings book). */
const MAX_FLYERS = 6;

const norm = s => String(s ?? '').trim().toLowerCase();
/** One amount of money off in the printed words ("$3 off 1"); none for a range or a percentage. */
const amountOffOf = text => {
    const m = /\$\s*(\d+(?:\.\d{1,2})?)\s+off\b/i.exec(text ?? '');
    return m ? Number(m[1]) : null;
};
const https = url => cleanUrl(url);
/** What the price buys, as the ad prints it around the price: "2/" (two for the price) before it, "/lb" or "/ea" after. */
const unitOf = (pre, post) => {
    const before = String(pre ?? '').trim(), after = String(post ?? '').trim();
    if (/^\d+\s*\/$/.test(before)) return before.replace(/\s+/g, '');
    const m = /^\/\s*([a-z]+\.?)/i.exec(after);
    return m ? `/${m[1].replace(/\.$/, '')}` : null;
};
/** Flipp writes 0 or '' for no price, and a price as a string in a flyer and a number in a search. */
const price = v => {
    const n = money(v);
    return n !== null && n > 0 ? n : null;
};

function flyersOf(params, list) {
    const banners = new Set(RETAILERS[params.retailer].banners.map(norm));
    const seen = new Set();
    return (list.flyers ?? [])
        .filter(f => banners.has(norm(f.merchant)) && f.id != null && !seen.has(f.id) && seen.add(f.id))
        .sort((a, b) => a.id - b.id)
        .slice(0, MAX_FLYERS);
}

const listUrl = ({ postalCode }) => `${BASE}/flyers?locale=en-us&postal_code=${postalCode}`;
const searchUrl = (postalCode, q) => `${BASE}/items/search?locale=en-us&postal_code=${postalCode}&q=${encodeURIComponent(q)}`;
const flyerUrl = id => `${BASE}/flyers/${id}?locale=en-us`;

function check({ retailer, market, postalCode, kind, query }) {
    if (!ZIP.test(postalCode)) throw new Error(`flipp: postalCode is a US ZIP, not ${JSON.stringify(postalCode)}`);
    if (!MARKET.test(market)) throw new Error(`flipp: market is like us-austin, not ${JSON.stringify(market)}`);
    if (retailer !== undefined && !FLIPP_RETAILERS.includes(retailer)) throw new Error(`flipp: ${retailer} publishes no flyer through Flipp (one of ${FLIPP_RETAILERS.join(', ')})`);
    if (kind === 'weekly-ad' && !retailer) throw new Error('flipp: a weekly ad names its retailer');
    if (kind === 'search' && !(typeof query === 'string' && query.trim())) throw new Error('flipp: a search names its query');
}

/**
 * One promoted item. A flyer's own item list holds every item with its price and its percentage off; a search item
 * adds the printed words (before and after the price, the sale story), the regular price and the category, for the
 * 150 items a search answers. Both have Flipp's item id.
 */
function promotion(params, { item, rich, flyer, banner, surface, key }) {
    const r = rich ?? {};
    const promotional = price(r.current_price ?? item.price);
    const regular = price(r.original_price);
    const percentOff = typeof item.discount === 'number' && item.discount > 0 ? item.discount : null;
    const words = [r.pre_price_text, r.post_price_text, r.sale_story].map(w => (w ?? '').trim()).filter(Boolean);
    const promotionText = clip(words.join(' '), 300);
    const category = [r._L1, r._L2].filter(Boolean).join(' / ') || null;
    const name = clip(item.name ?? r.name, 300);
    const validFrom = item.valid_from ?? r.valid_from ?? flyer?.valid_from ?? null;
    const type = promotionType(promotionText, { regular, promotional, percentOff });
    const shown = promotional !== null ? `$${promotional.toFixed(2)}` : '';
    return {
        key,
        class: 'retail.promotion',
        at: validFrom,
        title: clip(`${banner}: ${name}${shown ? ` ${shown}` : ''}${promotionText ? ` (${promotionText})` : percentOff ? ` (${percentOff}% off)` : ''}`, 300),
        about: aboutRetail(params.retailer ?? retailerOfBanner(banner), null),
        data: {
            retailer: params.retailer ?? retailerOfBanner(banner),
            banner,
            market: params.market,
            postalCode: params.postalCode,
            store: null,
            surface,
            productId: item.sku ?? r.sku ?? null,
            productName: name,
            brand: clip(item.brand ?? null, 200),
            gtin: null,
            category,
            url: https(item.ttm_url ?? r.ttm_url ?? null),
            regularPrice: regular,
            promotionalPrice: promotional,
            priceUnit: unitOf(r.pre_price_text, r.post_price_text),
            currency: 'USD',
            percentOff,
            amountOff: amountOffOf(promotionText),
            promotionType: type,
            promotionText,
            headline: flyer?.name ? clip(flyer.name, 200) : null,
            imageUrl: https(item.cutout_image_url ?? r.clean_image_url ?? null),
            imageHash: null,
            validFrom,
            validTo: item.valid_to ?? r.valid_to ?? flyer?.valid_to ?? null,
            source: `flipp:${item.flyer_id ?? r.flyer_id ?? flyer?.id}`,
        },
    };
}

function cover(params, flyer) {
    const banner = flyer.merchant.trim();
    return {
        key: `flipp:${flyer.id}:cover`,
        class: 'retail.creative',
        at: flyer.valid_from,
        title: clip(`${banner}: ${flyer.name} (${String(flyer.valid_from).slice(0, 10)} to ${String(flyer.valid_to).slice(0, 10)})`, 300),
        about: aboutRetail(params.retailer, null),
        data: {
            retailer: params.retailer,
            banner,
            market: params.market,
            postalCode: params.postalCode,
            store: null,
            surface: 'weekly-ad',
            placement: 'cover',
            rank: null,
            headline: clip(flyer.name, 200),
            text: clip((flyer.categories ?? []).filter(c => c !== 'All Flyers').join(', ') || null, 500),
            imageUrl: https(flyer.thumbnail_url),
            imageHash: null,
            link: null,
            validFrom: flyer.valid_from ?? null,
            validTo: flyer.valid_to ?? null,
            source: `flipp:${flyer.id}`,
            promotionType: null,
        },
    };
}

/**
 * Flipp (Wishabi) weekly ads (docs/sources.md § flipp): most US retailers publish their circulars through Flipp, and
 * its backend serves them by ZIP, logged out. Two kinds:
 *
 * - `weekly-ad`: the flyers Flipp lists for the ZIP, then (`more`) each flyer of the retailer's banners (every item,
 *   its price and percentage off) and one search by each banner's name (the printed offer words, the regular price
 *   and the category of up to 150 of those items). One `retail.creative` per flyer (its cover) and one
 *   `retail.promotion` per item, key `flipp:<item id>`.
 * - `search`: a fixed query (`eggs`, `tv`) in the ZIP's ads, the items of the catalogued retailers (or of one), key
 *   `flipp:search:<hash of the query>:<item id>`, surface `search`: what the ads of a market offer for one need.
 */
export default {
    id: 'flipp',
    describe: 'Weekly ads by ZIP through Flipp (Wishabi): one retailer\'s flyers and items, or a fixed search across retailers; keyless, logged out',
    classes: ['retail.promotion', 'retail.creative'],
    terms: params => (params.retailer ? ['flipp', `retail-${params.retailer}`] : ['flipp', ...FLIPP_RETAILERS.map(r => `retail-${r}`)]),
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { kind: ['weekly-ad', 'search'], market: 'string', postalCode: 'string', retailer: 'string?', query: 'string?' },
    requests(params) {
        check(params);
        return params.kind === 'search'
            ? [{ url: searchUrl(params.postalCode, params.query.trim()), headers: { accept: 'application/json' } }]
            : [{ url: listUrl(params), headers: { accept: 'application/json' } }];
    },
    more(params, responses) {
        if (params.kind !== 'weekly-ad') return [];
        const first = responses[0];
        if (!first || first.status < 200 || first.status > 299) return [];
        const flyers = flyersOf(params, json(first));
        const banners = [...new Set(flyers.map(f => f.merchant.trim()))].sort();
        return [
            ...flyers.map(f => ({ url: flyerUrl(f.id), headers: { accept: 'application/json' } })),
            ...banners.map(b => ({ url: searchUrl(params.postalCode, b), headers: { accept: 'application/json' } })),
        ];
    },
    parse(params, responses) {
        const bodies = responses.map(r => ({ url: r.url, body: json(r) }));
        if (params.kind === 'search') return parseSearch(params, bodies[0].body);
        const list = bodies[0].body;
        if (!Array.isArray(list?.flyers)) throw new Error('flipp: the flyer list has no flyers');
        const flyers = flyersOf(params, list);
        const byId = new Map(flyers.map(f => [f.id, f]));
        // A search answer is found by its body's shape, a flyer's by the id it holds: the fixtures' URLs are not Flipp's.
        const rich = new Map();
        for (const { body } of bodies.slice(1)) if (Array.isArray(body?.items) && 'flyers' in body) for (const it of body.items) if (it.id != null) rich.set(it.id, it);
        // Flipp answered the ZIP's flyer list and the retailer has none in it: there is no ad here this week.
        if (!flyers.length) return { records: [], empty: true };
        const records = flyers.map(f => cover(params, f));
        const seen = new Set();
        for (const { body } of bodies.slice(1)) {
            if (!Array.isArray(body?.items) || 'flyers' in body) continue;
            for (const item of body.items) {
                const flyer = byId.get(item.flyer_id);
                if (!flyer || item.id == null || seen.has(item.id) || !(item.name ?? '').trim()) continue;
                seen.add(item.id);
                records.push(promotion(params, { item, rich: rich.get(item.id), flyer, banner: flyer.merchant.trim(), surface: 'weekly-ad', key: `flipp:${item.id}` }));
            }
        }
        return records;
    },
};

function parseSearch(params, body) {
    if (!Array.isArray(body?.items)) throw new Error('flipp: a search answer has no items');
    const q = hashOf(norm(params.query));
    const records = [];
    for (const item of body.items) {
        const banner = (item.merchant_name ?? '').trim();
        const slug = retailerOfBanner(banner);
        if (!slug || (params.retailer && slug !== params.retailer) || item.id == null || !(item.name ?? '').trim()) continue;
        const flyer = { id: item.flyer_id, valid_from: item.valid_from, valid_to: item.valid_to, name: null };
        records.push(promotion({ ...params, retailer: slug }, { item: { ...item, price: item.current_price, cutout_image_url: item.clean_image_url }, rich: item, flyer, banner, surface: 'search', key: `flipp:search:${q}:${item.id}` }));
    }
    return records;
}
