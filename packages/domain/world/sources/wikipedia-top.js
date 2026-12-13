import { DAY_CLOCK, json } from './text.js';

/**
 * The most-viewed articles of one Wikimedia project and day (docs/sources.md § wikipedia-top), from the Wikimedia
 * pageviews API `metrics/pageviews/top/<project>/<access>/<yyyy>/<mm>/<dd>`, keyless (CC0). One day a read: the day
 * after `since`, else `start`. The API publishes a day some hours after it ends; a day not yet published answers
 * HTTP 404, and the next tick asks again. One `attention.ranking` record a day, key `wikipedia:<project>:<access>:<day>`.
 * The list is as published: the main page and special pages (Spezial:Suche) are in it.
 *
 * Each article's Wikidata item (`wikidata: 'Q…'`) comes from the project's own `wikibase_item` page property
 * (`api.php?prop=pageprops`, 50 titles a request, asked by `more`): a structured lookup, so a trend's subject is an
 * id, not a reading of the article's title (docs/world-events.md § the mappers). Only an article (namespace 0) gets one;
 * the main page, special pages and project pages have none. The lookup is optional: when it fails, the list is kept
 * without items.
 */
const PROJECT = /^[a-z][a-z0-9-]{1,20}\.(wikipedia|wiktionary|wikinews|wikiquote|wikisource|wikivoyage)$/;
const ACCESS = ['all-access', 'desktop', 'mobile-app', 'mobile-web'];
const DAY_MS = 86400000;
/** The most titles one `prop=pageprops` request takes (MediaWiki's limit for a client without the high limits). */
const TITLES = 50;
const limitOf = limit => {
    const n = limit ?? 100;
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error('wikipedia-top: limit is a whole number from 1 to 200');
    return n;
};

/** The Wikidata item of each title the page-property answers name: from each title as asked (normalized) to its item. */
function itemsOfTitles(responses) {
    const out = new Map();
    for (const r of responses) {
        if (r?.status !== 200) continue;
        let q;
        try {
            q = json(r)?.query;
        } catch {
            continue;
        }
        const byTitle = new Map((q?.pages ?? []).filter(p => p?.ns === 0 && /^Q\d+$/.test(p?.pageprops?.wikibase_item ?? '')).map(p => [p.title, p.pageprops.wikibase_item]));
        const asked = new Map((q?.normalized ?? []).map(n => [n.from, n.to]));
        for (const [from, to] of asked) if (byTitle.has(to)) out.set(from, byTitle.get(to));
        for (const [title, item] of byTitle) out.set(title, item);
    }
    return out;
}

/** The day to read: the one after `since`'s day, else `start`. */
function dayOf({ start }, since) {
    if (since) {
        const t = Date.parse(since);
        if (!Number.isFinite(t)) throw new Error(`wikipedia-top: since is not an ISO time: ${since}`);
        return new Date(Math.floor(t / DAY_MS) * DAY_MS + DAY_MS).toISOString().slice(0, 10);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '')) throw new Error(`wikipedia-top: start is a day (YYYY-MM-DD), not ${JSON.stringify(start)}`);
    return start;
}

export default {
    id: 'wikipedia-top',
    describe: 'The most-viewed articles of one Wikimedia project and day (the pageviews API, keyless, CC0)',
    terms: 'wikimedia',
    classes: ['attention.ranking'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { project: 'string', start: 'string', access: 'string?', limit: 'number?' },
    requests({ project, start, access }, { since } = {}) {
        if (!PROJECT.test(project ?? '')) throw new Error(`wikipedia-top: project is <language>.wikipedia (or another Wikimedia project), not ${JSON.stringify(project)}`);
        const a = access ?? 'all-access';
        if (!ACCESS.includes(a)) throw new Error(`wikipedia-top: access is one of ${ACCESS.join(', ')}`);
        const [y, m, d] = dayOf({ start }, since).split('-');
        return [{ url: `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${project}/${a}/${y}/${m}/${d}` }];
    },
    /** After the list: its titles' Wikidata items, by the project's page properties (optional requests). */
    more({ project, limit }, responses) {
        if (responses.length !== 1 || responses[0]?.status !== 200) return [];
        let articles;
        try {
            articles = json(responses[0])?.items?.[0]?.articles;
        } catch {
            return [];
        }
        if (!Array.isArray(articles)) return [];
        const titles = articles.slice(0, limitOf(limit)).map(a => String(a.article));
        const out = [];
        for (let i = 0; i < titles.length; i += TITLES)
            out.push({ url: `https://${project}.org/w/api.php?action=query&format=json&formatversion=2&prop=pageprops&ppprop=wikibase_item&titles=${encodeURIComponent(titles.slice(i, i + TITLES).join('|'))}`, optional: true });
        return out;
    },
    parse({ project, access, limit }, responses) {
        const item = json(responses[0])?.items?.[0];
        if (!item || !Array.isArray(item.articles)) throw new Error('wikipedia-top: the answer holds no list');
        const n = limitOf(limit);
        const day = `${item.year}-${item.month}-${item.day}`;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`wikipedia-top: the list's day is not a day (${day})`);
        const wikidata = itemsOfTitles(responses.slice(1));
        const items = item.articles.slice(0, n).map(a => ({ rank: a.rank, id: a.article, name: a.article.replace(/_/g, ' '), value: a.views, ...(wikidata.has(a.article) ? { wikidata: wikidata.get(a.article) } : {}) }));
        const a = access ?? 'all-access';
        return [{
            key: `wikipedia:${project}:${a}:${day}`,
            class: 'attention.ranking',
            at: day,
            title: `${project} ${day}: ${items.slice(0, 3).map(i => `${i.name} (${i.value})`).join(', ')}${items.length > 3 ? ' …' : ''}`,
            about: `surface:wikipedia:${project}`,
            data: { surface: 'wikipedia', list: a, query: null, market: null, project, vantage: null, items, count: items.length, ads: null, day },
            quality: { clock: DAY_CLOCK },
        }];
    },
};
