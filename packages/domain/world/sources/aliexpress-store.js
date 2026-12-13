import { attr, pageHtml, price, readAt, word } from './page.js';

/**
 * One AliExpress store's listings, from its all-items page as a browser renders it (docs/sources.md § aliexpress-store).
 * A page adapter: AliExpress answers a plain fetch with its "punish" captcha, so the page is read in a browser
 * (`via` browser, vm, android-vm or phone). The parser is the store sync's (a store's Inventory/read.mjs in
 * working/home+org-commandagi/relisting/aliexpress-<id>/): an item card is its link, whose `pdp_npi` parameter holds the currency and the prices, then its picture's
 * alt text. On 2026-10-07 the grid came with 30 s of render time and not with 15 s; "?page=2" answered page 1 again, so
 * one page is read (40 items of Espressif's 44).
 *
 * A record is one item at one price: key `aliexpress:<item>:<price>`, so a price change is a new record and the old one
 * stays. `at` is the read's time (the page carries none).
 */
const STORE = /^\d{6,14}$/;
const CARD = /href="(?:https:)?\/\/www\.aliexpress\.(?:com|us)\/item\/(\d+)\.html\?([^"]*)"[\s\S]{0,3000}?alt="([^"]+)"/g;

export default {
    id: 'aliexpress-store',
    describe: "An AliExpress store's listings from its all-items page, read in a browser (a page adapter)",
    terms: 'aliexpress',
    classes: ['marketplace.listing'],
    needs: [],
    optional: [],
    minEvery: '6h',
    reader: 'page',
    params: { store: 'string' },
    pages({ store }) {
        word(store, STORE, 'aliexpress-store', 'store');
        return [{ url: `https://www.aliexpress.com/store/${store}/pages/all-items.html`, waitMs: 30000 }];
    },
    extract({ store }, pages) {
        const records = new Map();
        for (const page of pages) {
            const html = pageHtml(page, 'aliexpress-store'), at = readAt(page, 'aliexpress-store');
            for (const [, item, query, alt] of html.matchAll(CARD)) {
                // pdp_npi: "<n>@dis!<currency>!<list price>!<sale price>!…"
                const npi = decodeURIComponent(/pdp_npi=([^&]*)/.exec(attr(query))?.[1] ?? '').split('!');
                const amount = price(npi[3] || npi[2]);
                const key = `aliexpress:${item}:${amount ?? '-'}`;
                if (records.has(key)) continue;
                const title = attr(alt).replace(/\s+/g, ' ').trim();
                records.set(key, {
                    key, class: 'marketplace.listing', at,
                    title: `${title.slice(0, 200)}${amount !== null ? ` — ${npi[1]} ${amount}` : ''}`,
                    about: `aliexpress:store:${store}`,
                    data: { platform: 'aliexpress', seller: store, item, title, url: `https://www.aliexpress.com/item/${item}.html`, price: amount, currency: amount !== null ? npi[1] || null : null, location: null, query: null },
                });
            }
        }
        if (!records.size) throw new Error('aliexpress-store: the page has no item grid (AliExpress serves it unevenly; docs/stores.md § 6)');
        return [...records.values()];
    },
};
