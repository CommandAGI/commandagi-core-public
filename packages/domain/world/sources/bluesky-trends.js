import { clip, clockOf, json } from './text.js';

const API = 'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends';

/**
 * Bluesky's trending topics (docs/sources.md § bluesky-trends), from the public AppView's `app.bsky.unspecced.getTrends`
 * (keyless, no account): one `attention.ranking` record a read, its items the topics in Bluesky's order with their
 * name, Bluesky's category, when the trend started and how many posts it counts. The answer also names a few accounts
 * that posted on each topic: they are private persons, and the record never holds them. `at` is the newest trend's
 * start, so two reads of an unchanged list are one record. The method is "unspecced": Bluesky may change it without
 * notice, and a changed answer fails the read by name.
 */
export default {
    id: 'bluesky-trends',
    describe: 'Bluesky: the trending topics of the public AppView (getTrends), keyless; the posting accounts never kept',
    classes: ['attention.ranking'],
    terms: 'bluesky',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { limit: 'number?' },
    requests({ limit }) {
        const n = limit ?? 25;
        if (!Number.isInteger(n) || n < 1 || n > 25) throw new Error('bluesky-trends: limit is a whole number from 1 to 25');
        return [{ url: `${API}?limit=${n}`, headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const body = json(responses[0]);
        if (!Array.isArray(body.trends)) throw new Error('bluesky-trends: the answer holds no trends');
        const items = body.trends.filter(t => typeof t?.displayName === 'string' && t.displayName.trim()).map((t, i) => ({
            rank: i + 1, id: String(t.topic ?? ''), name: clip(t.displayName.trim(), 200),
            url: typeof t.link === 'string' && t.link.startsWith('/') ? `https://bsky.app${t.link}` : null,
            value: Number.isInteger(t.postCount) ? t.postCount : null,
            category: typeof t.category === 'string' ? t.category : null,
            status: typeof t.status === 'string' ? t.status : null,
            startedAt: typeof t.startedAt === 'string' && Number.isFinite(Date.parse(t.startedAt)) ? new Date(Date.parse(t.startedAt)).toISOString() : null,
        }));
        const at = items.map(i => i.startedAt).filter(Boolean).sort().at(-1);
        if (!at) throw new Error('bluesky-trends: no trend says when it started');
        return [{
            key: `bluesky:trends:${at}`,
            class: 'attention.ranking',
            at,
            title: clip(`Bluesky trending ${at.slice(0, 16)}Z: ${items.slice(0, 3).map(i => i.name).join(', ')}${items.length > 3 ? ' …' : ''}`, 300),
            about: 'surface:bluesky:trends',
            data: { surface: 'bluesky:trends', list: 'trending', query: null, market: null, project: null, vantage: null, items, count: items.length, ads: null, day: null },
            quality: { clock: clockOf(at) },
        }];
    },
};
