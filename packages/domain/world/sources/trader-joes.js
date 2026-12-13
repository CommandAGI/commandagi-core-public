import { clip, json } from './text.js';
import { aboutRetail, MARKET, money } from './retail.js';

const PAGE = 1000;
/** At most this many pages a read: a store listed 1 770 products on 2026-10-12. */
const MAX_PAGES = 3;
const QUERY = 'query SearchProducts($pageSize: Int, $currentPage: Int, $storeCode: String, $availability: String, $published: String) { products(filter: {store_code: {eq: $storeCode}, published: {eq: $published}, availability: {match: $availability}}, pageSize: $pageSize, currentPage: $currentPage) { items { sku item_title retail_price sales_size sales_uom_description url_key category_hierarchy { name } primary_image new_product promotion } total_count } }';

const request = (store, page) => ({
    url: 'https://www.traderjoes.com/api/graphql',
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ operationName: 'SearchProducts', variables: { storeCode: store, availability: '1', published: '1', currentPage: page, pageSize: PAGE }, query: QUERY }),
});

const productsOf = response => {
    const body = json(response);
    if (body?.errors?.length) throw new Error(`trader-joes: ${clip(body.errors[0].message, 200)}`);
    const products = body?.data?.products;
    if (!Array.isArray(products?.items)) throw new Error('trader-joes: the answer has no products');
    return products;
};

/**
 * Trader Joe's shelf prices of one store (docs/sources.md § trader-joes), through the GraphQL API its own product pages
 * read (POST `/api/graphql`, `SearchProducts` filtered by the store's code). Trader Joe's runs no weekly ad: a price is
 * the fact, and the API marks a few products as promoted (`promotion: "1"`). One `retail.price` per product, key
 * `tj:<store>:<sku>:<price>`: a changed price is a new record. `at` is the answer's `Date` header. `more` reads the
 * pages after the first, at most three in all. The store code is the store's number on locations.traderjoes.com.
 */
export default {
    id: 'trader-joes',
    describe: "Trader Joe's shelf prices of one store, with its promoted products (GraphQL, by POST); keyless, logged out",
    classes: ['retail.price'],
    terms: () => ['retail-trader-joes'],
    needs: [],
    optional: [],
    minEvery: '1d',
    params: { store: 'string', market: 'string' },
    requests({ store, market }) {
        if (!/^\d{1,4}$/.test(store)) throw new Error(`trader-joes: store is the store's number, not ${JSON.stringify(store)}`);
        if (!MARKET.test(market)) throw new Error(`trader-joes: market is like us-austin, not ${JSON.stringify(market)}`);
        return [request(store, 1)];
    },
    more({ store }, responses) {
        const first = responses[0];
        if (!first || first.status < 200 || first.status > 299) return [];
        const pages = Math.min(Math.ceil((productsOf(first).total_count ?? 0) / PAGE), MAX_PAGES);
        return Array.from({ length: Math.max(0, pages - 1) }, (_, i) => request(store, i + 2));
    },
    parse(params, responses) {
        const date = Object.entries(responses[0]?.headers ?? {}).find(([k]) => k.toLowerCase() === 'date')?.[1];
        const pages = responses.map(productsOf);
        const seen = Date.parse(date ?? '');
        if (!Number.isFinite(seen)) throw new Error('trader-joes: the answer has no Date header, so the prices have no day');
        const at = new Date(seen).toISOString().replace('.000Z', 'Z');
        const records = [], keys = new Set();
        for (const item of pages.flatMap(p => p.items)) {
            const price = money(item?.retail_price);
            if (!item?.sku || !item.item_title || price === null || price <= 0) continue;
            const key = `tj:${params.store}:${item.sku}:${price}`;
            if (keys.has(key)) continue;
            keys.add(key);
            const size = item.sales_size != null && item.sales_uom_description ? `${item.sales_size} ${item.sales_uom_description}` : null;
            const category = (item.category_hierarchy ?? []).map(c => c?.name).filter(n => n && n !== 'Products').join(' / ') || null;
            records.push({
                key,
                class: 'retail.price',
                at,
                title: clip(`Trader Joe's ${params.store}: ${item.item_title}${size ? `, ${size}` : ''} $${price.toFixed(2)}${item.promotion === '1' ? ' (promoted)' : ''}`, 300),
                about: aboutRetail('trader-joes', params.store),
                data: {
                    retailer: 'trader-joes',
                    banner: null,
                    market: params.market,
                    postalCode: null,
                    store: params.store,
                    surface: 'category',
                    productId: item.sku,
                    productName: clip(item.item_title, 300),
                    brand: null,
                    gtin: null,
                    category,
                    url: item.url_key ? `https://www.traderjoes.com/home/products/pdp/${item.url_key}` : null,
                    price,
                    regularPrice: null,
                    priceUnit: size,
                    currency: 'USD',
                    onPromotion: item.promotion === '1',
                    source: `tj:graphql:${params.store}`,
                },
                quality: { clock: { sd: 500 } },
            });
        }
        return records;
    },
};
