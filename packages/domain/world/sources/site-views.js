import { json } from './text.js';

const SITE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/**
 * The page views of one of CommandAGI's own sites by day (docs/sources.md § site-views): the site's analytics summary,
 * `GET /v1/sites/<site>/analytics?days=N` (docs/site-analytics.md § the API), whose `series` holds the views of each
 * day. `site` is the site's slug (`platform`, the platform site) or its id. The account is a CommandAGI key that may
 * view the site (an org key of the org that holds it). A day's count grows until the day is over: its key holds the
 * count, so a later read of the same day is one more record, and a reader takes the newest.
 */
export default {
    id: 'site-views',
    describe: 'Page views of one of CommandAGI\'s own sites by day (its site analytics); a CommandAGI key that may view the site',
    classes: ['site.views'],
    terms: 'own-analytics',
    needs: ['commandagi.API_KEY'],
    optional: [],
    minEvery: '1h',
    start: '30d',
    params: { site: 'string', api: 'string?' },
    requests({ site, api = 'https://api.commandagi.com' }, { secrets = {}, since = null, now = null } = {}) {
        if (!SITE.test(String(site ?? ''))) throw new Error(`site-views: site is a site's slug or id (lower-case letters, digits and dashes), not ${JSON.stringify(site)}`);
        if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(String(api)) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(api))) throw new Error(`site-views: api is the API's origin (https://api.commandagi.com), not ${JSON.stringify(api)}`);
        // The read starts at the first day of `since`, so the day still counting is read again; with none, 30 days.
        const at = now === null ? null : new Date(now).getTime();
        const from = since && at !== null && DAY.test(String(since).slice(0, 10)) ? Date.parse(`${String(since).slice(0, 10)}T00:00:00Z`) : null;
        const days = from === null ? 30 : Math.max(1, Math.min(400, Math.floor((at - from) / DAY_MS) + 1));
        const path = `/v1/sites/${site}/analytics?days=${days}`;
        return [{ url: `${api}${path}`, shownUrl: `${api}${path}`, method: 'GET', headers: { authorization: `Bearer ${secrets['commandagi.API_KEY'] ?? ''}` } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status && (response.status < 200 || response.status > 299)) throw new Error(`site-views: HTTP ${response.status}`);
            const body = json(response);
            if (!Array.isArray(body?.series)) throw new Error('site-views: no series in the answer');
            for (const r of body.series) {
                const day = String(r.day ?? ''), views = Number(r.views);
                if (!DAY.test(day) || !Number.isInteger(views)) continue;
                records.push({
                    key: `${params.site}:${day}:${views}`, class: 'site.views', at: `${day}T00:00:00Z`,
                    title: `${params.site}: ${views} page views on ${day}`, about: `site:${params.site}`,
                    data: { site: params.site, day, views, visitors: Number(r.visitors) || 0, sessions: Number(r.sessions) || 0 },
                });
            }
        }
        return records;
    },
};
