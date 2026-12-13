import { blocks, bodyOf, clockOf, tagText } from './text.js';

const FEEDS = { all: 'https://www.federalreserve.gov/feeds/press_all.xml', monetary: 'https://www.federalreserve.gov/feeds/press_monetary.xml' };

/** The class of a press release, from its title (docs/sources.md § fed-press). */
export function pressClass(title) {
    if (/\bFOMC statement\b/i.test(title)) return 'fomc.statement';
    if (/^Minutes of the Federal Open Market Committee\b/i.test(title)) return 'fomc.minutes';
    if (/\beconomic projections\b/i.test(title) && /\b(FOMC|Federal Open Market Committee)\b/.test(title)) return 'fomc.projections';
    return 'fed.press';
}

/** Federal Reserve Board press releases from its RSS feeds (keyless): the newest items of the feed, one record each. */
export default {
    id: 'fed-press',
    describe: 'Federal Reserve Board press releases (RSS: all, or monetary policy), FOMC statements and minutes classed apart',
    classes: ['fomc.statement', 'fomc.minutes', 'fomc.projections', 'fed.press'],
    terms: 'fed',
    needs: [],
    optional: [],
    minEvery: '5m',
    params: { topic: ['all', 'monetary'] },
    requests({ topic }) {
        if (!FEEDS[topic]) throw new Error(`fed-press: topic is "all" or "monetary", not ${JSON.stringify(topic)}`);
        return [{ url: FEEDS[topic], headers: { accept: 'application/rss+xml, application/xml' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            for (const item of blocks(bodyOf(response), 'item')) {
                const title = tagText(item, 'title'), link = tagText(item, 'link') ?? tagText(item, 'guid');
                const published = tagText(item, 'pubDate');
                const t = Date.parse(published ?? '');
                if (!title || !link || !Number.isFinite(t)) continue;
                const cls = pressClass(title);
                records.push({
                    key: link,
                    class: cls,
                    at: new Date(t).toISOString(),
                    title,
                    about: cls.startsWith('fomc.') ? 'fomc:' : 'fed:board',
                    data: { title, link, category: tagText(item, 'category'), published },
                    quality: { clock: clockOf(published) },
                });
            }
        }
        return records;
    },
};
