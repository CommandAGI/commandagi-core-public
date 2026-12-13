import { bodyOf, fnv32 } from './text.js';
import { elements, feedDate, textOf } from './rss.js';

/**
 * Google Trends' trending searches of one country (docs/sources.md § google-trends), from its public RSS feed
 * `trends.google.com/trending/rss?geo=<geo>`, keyless (robots.txt does not disallow it). One `attention.ranking` record a
 * read: the searches in the feed's order, each with Google's approximate traffic (`2000+` is 2000: a lower bound) and
 * the first news article it links. `at` is the newest item's time; the key holds a hash of the searches, so a feed
 * that has not changed is dropped.
 */
const GEO = /^[A-Z]{2}$/;

export default {
    id: 'google-trends',
    describe: "Google Trends' trending searches of one country (its public RSS feed, keyless)",
    terms: 'google-trends',
    classes: ['attention.ranking'],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { geo: 'string' },
    requests({ geo }) {
        if (!GEO.test(geo ?? '')) throw new Error(`google-trends: geo is an ISO 3166-1 alpha-2 code in capitals, not ${JSON.stringify(geo)}`);
        return [{ url: `https://trends.google.com/trending/rss?geo=${geo}` }];
    },
    parse({ geo }, responses) {
        const xml = bodyOf(responses[0]);
        if (!/<rss\b/.test(xml)) throw new Error('google-trends: the answer is not an RSS feed');
        const items = [];
        let newest = null;
        for (const { inner } of elements(xml, 'item')) {
            const name = textOf(elements(inner, 'title')[0]?.inner ?? null);
            if (!name) continue;
            const traffic = /^([\d,]+)\+?$/.exec(textOf(elements(inner, 'ht:approx_traffic')[0]?.inner ?? null) ?? '');
            const at = feedDate(textOf(elements(inner, 'pubDate')[0]?.inner ?? null));
            if (at && (!newest || at > newest)) newest = at;
            items.push({ rank: items.length + 1, id: name.toLowerCase(), name, value: traffic ? Number(traffic[1].replace(/,/g, '')) : null, url: textOf(elements(inner, 'ht:news_item_url')[0]?.inner ?? null) });
        }
        if (!items.length) throw new Error('google-trends: the feed has no items');
        if (!newest) throw new Error('google-trends: no item has a date');
        return [{
            key: `google-trends:${geo}:${newest}:${fnv32(items.map(i => i.id).join('\n'))}`,
            class: 'attention.ranking',
            at: newest,
            title: `Google Trends ${geo}: ${items.slice(0, 3).map(i => i.name).join(', ')}${items.length > 3 ? ' …' : ''}`,
            about: `surface:google-trends:daily:${geo.toLowerCase()}`,
            data: { surface: 'google-trends', list: 'daily', query: null, market: geo, project: null, vantage: null, items, count: items.length, ads: null, day: null },
            quality: { clock: { sd: 30000 } },
        }];
    },
};
