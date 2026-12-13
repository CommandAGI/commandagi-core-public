import { attr, pageHtml, price, readAt, word } from './page.js';

/**
 * One Alibaba.com supplier's product list (`<supplier>.en.alibaba.com/productlist-<n>.html`), as a browser renders it
 * (docs/sources.md § alibaba-supplier). A page adapter: Alibaba answered headless Chrome with its "CAPTCHA
 * Verification" (baxia) on 2026-10-07, so the parser (the store sync's first Alibaba.com script, written then by
 * scripts/drive/stores/generate.mjs) has never read a live page. `pages` (absent: 3) is how many list pages are read.
 *
 * A record is one product at its lowest listed price: key `alibaba:<product>:<price>`. Prices are in USD as the list
 * writes them ("US $1.20-2.50": the low end). `at` is the read's time.
 *
 * KEPT AS WHAT IT IS: Alibaba.com's terms bar a robot read (docs/stores.md § 2a), so no source runs it. Its
 * key holds a price, so it is a record of one read, never an identity: nothing maps it to a catalog item. The supported
 * path is the buyer API adapter (api-worker `supplier-connectors/alibaba.ts`; docs/alibaba.md), whose item is the
 * SKU (`<product>:<sku>`) and whose ladder is a fact of that item, not of its name.
 */
const SUPPLIER = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PRODUCT = /href="[^"]*?\/product(?:-detail)?\/(?:[^"]*?_)?(\d{6,})\.html[^"]*"[^>]*?title="([^"]+)"[\s\S]{0,2000}?(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)/g;

export default {
    id: 'alibaba-supplier',
    describe: "An Alibaba.com supplier's product list, read in a browser (a page adapter; its terms bar the read, so nothing runs it)",
    terms: 'alibaba',
    classes: ['marketplace.listing'],
    needs: [],
    optional: [],
    minEvery: '6h',
    reader: 'page',
    params: { supplier: 'string', pages: 'number?' },
    pages({ supplier, pages = 3 }) {
        word(supplier, SUPPLIER, 'alibaba-supplier', 'supplier');
        if (!Number.isInteger(pages) || pages < 1 || pages > 30) throw new Error('alibaba-supplier: pages is a whole number from 1 to 30');
        return Array.from({ length: pages }, (_, i) => ({ url: `https://${supplier}.en.alibaba.com/productlist-${i + 1}.html`, waitMs: 15000 }));
    },
    extract({ supplier }, pages) {
        const records = new Map();
        for (const page of pages) {
            const html = pageHtml(page, 'alibaba-supplier'), at = readAt(page, 'alibaba-supplier');
            for (const [, item, rawTitle, rawPrice] of html.matchAll(PRODUCT)) {
                const amount = price(rawPrice);
                const key = `alibaba:${item}:${amount ?? '-'}`;
                if (records.has(key)) continue;
                const title = attr(rawTitle).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
                records.set(key, {
                    key, class: 'marketplace.listing', at,
                    title: `${title.slice(0, 200)}${amount !== null ? ` — USD ${amount}` : ''}`,
                    about: `alibaba:supplier:${supplier}`,
                    data: { platform: 'alibaba', seller: supplier, item, title, url: `https://www.alibaba.com/product-detail/_${item}.html`, price: amount, currency: amount !== null ? 'USD' : null, location: null, query: null },
                });
            }
        }
        if (!records.size) throw new Error('alibaba-supplier: the pages list no products');
        return [...records.values()];
    },
};
