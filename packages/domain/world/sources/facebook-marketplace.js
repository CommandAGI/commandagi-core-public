import { decodeEntities } from './text.js';
import { pageHtml, price, readAt, word } from './page.js';

/**
 * Facebook Marketplace search results of one city, logged out (`facebook.com/marketplace/<city>/search/?query=<q>`),
 * as a browser renders them (docs/sources.md § facebook-marketplace). A page adapter. **Unverified:** the parser is
 * written to the page's structure as it is described (each result is a link to `/marketplace/item/<id>/`, whose text
 * runs price, title, place), and tested on a synthetic page of that shape, not on a captured one: Meta's terms forbid
 * automated collection (`packages/domain/world/terms/meta.js`), so no page was read to make a fixture, and every
 * script that names this adapter keeps its source commented out.
 *
 * A record is one item at one price: key `facebook:<item>:<price>`. `at` is the read's time.
 */
const CITY = /^[a-z][a-z0-9-]{1,40}$/;
const ITEM = /<a\b[^>]*href="(?:https:\/\/www\.facebook\.com)?\/marketplace\/item\/(\d{6,20})\/?[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
/** The text leaves of a result link, in order. */
const leaves = html => [...html.matchAll(/>([^<>]+)</g)].map(m => decodeEntities(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean);
const PRICE = /^(?:free|[^\d\s]{0,4}\s?\d[\d,.]*\s?[^\d\s]{0,4})$/i;
const CURRENCY = { $: 'USD', '£': 'GBP', '€': 'EUR', '¥': 'JPY', '₹': 'INR' };

export default {
    id: 'facebook-marketplace',
    describe: 'Facebook Marketplace search results of one city, logged out, read in a browser (a page adapter; unverified)',
    terms: 'meta',
    classes: ['marketplace.listing'],
    needs: [],
    optional: [],
    minEvery: '1h',
    reader: 'page',
    params: { city: 'string', query: 'string' },
    pages({ city, query }) {
        word(city, CITY, 'facebook-marketplace', 'city');
        if (typeof query !== 'string' || !query.trim() || query.length > 100) throw new Error('facebook-marketplace: query is a search of at most 100 characters');
        return [{ url: `https://www.facebook.com/marketplace/${city}/search/?query=${encodeURIComponent(query.trim())}`, waitMs: 15000 }];
    },
    extract({ city, query }, pages) {
        const records = new Map();
        for (const page of pages) {
            const html = pageHtml(page, 'facebook-marketplace'), at = readAt(page, 'facebook-marketplace');
            if (/id="login_form"|<title>Log into Facebook/i.test(html) && !/\/marketplace\/item\//.test(html)) throw new Error('facebook-marketplace: the page asks for a log-in');
            for (const [, item, inner] of html.matchAll(ITEM)) {
                const texts = leaves(inner);
                const p = texts.findIndex(t => PRICE.test(t));
                if (p < 0) continue;
                const [title, location] = texts.slice(p + 1).filter(t => !PRICE.test(t));
                if (!title) continue;
                const free = /^free$/i.test(texts[p]);
                const amount = free ? 0 : price(texts[p]);
                const currency = free ? null : CURRENCY[texts[p].replace(/[\d,.\s]/g, '')] ?? null;
                const key = `facebook:${item}:${amount ?? '-'}`;
                if (records.has(key)) continue;
                records.set(key, {
                    key, class: 'marketplace.listing', at,
                    title: `${title.slice(0, 200)} — ${texts[p]}${location ? ` (${location})` : ''}`,
                    about: `facebook:marketplace:${city}`,
                    data: { platform: 'facebook', seller: null, item, title, url: `https://www.facebook.com/marketplace/item/${item}/`, price: amount, currency, location: location ?? null, query },
                });
            }
        }
        return [...records.values()];
    },
};
