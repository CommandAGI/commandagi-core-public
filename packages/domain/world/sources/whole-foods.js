import { bodyOf, clip } from './text.js';
import { aboutRetail, MARKET, priceText, promotionType } from './retail.js';

/**
 * Whole Foods Market's weekly sales of one store (docs/sources.md § whole-foods): the sales-flyer page of the store
 * (`/sales-flyer?store-id=<id>`, the id from the store's page on wholefoodsmarket.com), whose Next.js data holds every
 * promotion of the week. An item has two offers: the sale price for everyone and the Prime member price. Each is one
 * `retail.promotion`, key `wfm:<store>:<promotion id>:sale|prime`; a price written as a range ("$1.79 to $10.99") is
 * no number, and an offer written as "16% off" is `percentOff`.
 */
export default {
    id: 'whole-foods',
    describe: "Whole Foods Market's weekly sales of one store: the sale and the Prime member price of each item; keyless, logged out",
    classes: ['retail.promotion'],
    terms: () => ['retail-whole-foods'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { store: 'string', market: 'string' },
    requests({ store, market }) {
        if (!/^\d{5}$/.test(store)) throw new Error(`whole-foods: store is a five-digit store id, not ${JSON.stringify(store)}`);
        if (!MARKET.test(market)) throw new Error(`whole-foods: market is like us-austin, not ${JSON.stringify(market)}`);
        return [{ url: `https://www.wholefoodsmarket.com/sales-flyer?store-id=${store}`, headers: { accept: 'text/html' } }];
    },
    parse(params, responses) {
        const html = bodyOf(responses[0]);
        const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
        if (!m) throw new Error('whole-foods: the page has no __NEXT_DATA__ (a changed page, or a page for robots)');
        const props = JSON.parse(m[1])?.props?.pageProps;
        if (!Array.isArray(props?.promotions)) throw new Error('whole-foods: the page has no promotions');
        if (String(props.storeId) !== params.store) throw new Error(`whole-foods: the page is of store ${props.storeId}, not ${params.store}`);
        const records = [];
        for (const p of props.promotions) {
            if (!p?.promotionId || !p.productName || !p.startDate) continue;
            const regular = priceText(p.regularPrice);
            const name = clip([p.originBrandName, p.productName].filter(Boolean).join(' '), 300);
            for (const [offer, text] of [['sale', p.salePrice], ['prime', p.primePrice]]) {
                if (!text) continue;
                const shown = priceText(text);
                const words = offer === 'prime' ? `${text} with Prime` : text;
                // A sales flyer's sale price is a discount even where the regular price is not printed ("Regular prices vary").
                const sale = promotionType(text, { regular: regular.price, promotional: shown.price, percentOff: shown.percent });
                const type = offer === 'prime' ? (promotionType(text) === 'bogo' ? 'bogo' : 'member-price') : sale === 'featured' ? 'discount' : sale;
                records.push({
                    key: `wfm:${params.store}:${p.promotionId}:${offer}`,
                    class: 'retail.promotion',
                    at: p.startDate,
                    title: clip(`Whole Foods ${props.storeName ?? params.store}: ${name} ${words}${p.regularPrice ? ` (regular ${p.regularPrice})` : ''}`, 300),
                    about: aboutRetail('whole-foods', params.store),
                    data: {
                        retailer: 'whole-foods',
                        banner: null,
                        market: params.market,
                        postalCode: null,
                        store: params.store,
                        surface: 'weekly-ad',
                        productId: p.asin || (p.asinsList?.length === 1 ? p.asinsList[0] : null),
                        productName: name,
                        brand: clip(p.originBrandName || null, 200),
                        gtin: null,
                        category: null,
                        url: null,
                        regularPrice: regular.price,
                        promotionalPrice: shown.price,
                        priceUnit: shown.unit ?? regular.unit,
                        currency: 'USD',
                        percentOff: shown.percent,
                        amountOff: null,
                        promotionType: type,
                        promotionText: clip(words, 300),
                        headline: clip(p.headline || null, 200),
                        imageUrl: p.productImage || null,
                        imageHash: null,
                        validFrom: p.startDate,
                        validTo: p.endDate ?? null,
                        source: `wfm:sales-flyer:${params.store}`,
                    },
                });
            }
        }
        return records;
    },
};
