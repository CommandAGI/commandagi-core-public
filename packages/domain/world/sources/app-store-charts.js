import { clockOf, json } from './text.js';
import { feedDate } from './rss.js';

/**
 * Apple's App Store charts by country, from Apple's RSS Feed Generator (docs/sources.md § app-store-charts), keyless:
 * `rss.marketingtools.apple.com/api/v2/<country>/apps/<chart>/<limit>/apps.json`. One `attention.ranking` record a read,
 * key `app-store:<country>:<chart>:<at>`, `at` the feed's own `updated` time. Each item is an app: its id, name, the
 * developer (`by`) and its store address. Google Play has no public chart feed (docs/sources.md § sources looked at).
 */
const COUNTRY = /^[a-z]{2}$/;
const LIMITS = [10, 25, 50, 100];

export default {
    id: 'app-store-charts',
    describe: "Apple's App Store top charts of one country (the RSS Feed Generator's JSON, keyless)",
    terms: 'apple-charts',
    classes: ['attention.ranking'],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { country: 'string', chart: ['top-free', 'top-paid'], limit: 'number?' },
    requests({ country, chart, limit }) {
        if (!COUNTRY.test(country ?? '')) throw new Error(`app-store-charts: country is two lower-case letters, not ${JSON.stringify(country)}`);
        const n = limit ?? 100;
        if (!LIMITS.includes(n)) throw new Error(`app-store-charts: limit is one of ${LIMITS.join(', ')}`);
        return [{ url: `https://rss.marketingtools.apple.com/api/v2/${country}/apps/${chart}/${n}/apps.json` }];
    },
    parse({ country, chart }, responses) {
        const feed = json(responses[0])?.feed;
        if (!feed || !Array.isArray(feed.results)) throw new Error('app-store-charts: the answer is not a chart feed');
        const at = feedDate(feed.updated);
        if (!at) throw new Error(`app-store-charts: the feed has no update time (${JSON.stringify(feed.updated)})`);
        const items = feed.results.map((r, i) => ({ rank: i + 1, id: String(r.id), name: r.name, url: r.url, by: r.artistName ?? null }));
        const market = (feed.country ?? country).toUpperCase();
        return [{
            key: `app-store:${country}:${chart}:${at}`,
            class: 'attention.ranking',
            at,
            title: `App Store ${market} ${chart}: ${items.slice(0, 3).map(i => i.name).join(', ')}${items.length > 3 ? ' …' : ''}`,
            about: `surface:app-store:${chart}:${country}`,
            data: { surface: 'app-store', list: chart, query: null, market, project: null, vantage: null, items, count: items.length, ads: null, day: null },
            quality: { clock: clockOf(feed.updated) },
        }];
    },
};
