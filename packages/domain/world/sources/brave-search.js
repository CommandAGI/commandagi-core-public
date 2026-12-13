import { fnv32, json, secret } from './text.js';
import { marketOf, servedAt, vantageOf } from './attention.js';
import brave from '../web-search/brave.js';

/**
 * Brave Search's official Web Search API for fixed queries (docs/sources.md § brave-search), through the one Brave
 * grammar the platform's web search uses (`web-search/brave.js`): the key in the `x-subscription-token` header only.
 * One `attention.ranking` a query: the web results in order. The API serves no ads. `country` asks for one country's
 * results (the API's own parameter; the vantage does not change them). Reads with the platform's `brave.API_KEY`
 * (docs/providers/brave.md: $5 per 1 000 requests after $5 of credit a month). Tested on the shape of the API's
 * documented answer, not a live one.
 */
const COUNTRY = /^[A-Z]{2}$/;
const search = brave.capabilities.search;

export default {
    id: 'brave-search',
    describe: "Brave Search's Web Search API for fixed queries (official; the platform's Brave key)",
    terms: 'brave-search',
    classes: ['attention.ranking'],
    needs: ['brave.API_KEY'],
    optional: [],
    minEvery: '6h',
    // The Search plan's published limit (docs/providers/brave.md).
    rate: { by: 'brave', limits: [{ per: '1s', max: 50 }] },
    params: { queries: 'string[]', country: 'string?' },
    requests({ queries, country }, { secrets } = {}) {
        if (!queries?.length || queries.length > 10) throw new Error('brave-search: queries is a list of 1 to 10 searches');
        if (country != null && !COUNTRY.test(country)) throw new Error(`brave-search: country is an ISO 3166-1 alpha-2 code in capitals, not ${JSON.stringify(country)}`);
        const creds = { BRAVE_API_KEY: secret(secrets, 'brave.API_KEY', 'brave-search') };
        return queries.map(query => {
            const { url, headers } = search.request({ query, limit: 20, country }, { base: brave.base, creds });
            return { url, headers };
        });
    },
    parse(params, responses, ctx = {}) {
        const vantage = vantageOf(ctx), market = params.country ?? marketOf(params, ctx);
        return responses.map(response => {
            const body = json(response);
            if (body?.type === 'ErrorResponse' || body?.error) throw new Error(`brave-search: ${body.error?.detail ?? body.error?.code ?? 'an error answer'}`);
            const query = body?.query?.original;
            if (typeof query !== 'string') throw new Error('brave-search: the answer names no query');
            const at = servedAt(response, 'brave-search');
            const items = search.parse({ json: body }).results.map((r, i) => ({ rank: i + 1, id: r.url, name: r.title, url: r.url }));
            return {
                key: `brave:serp@${vantage ?? 'self'}:${market ?? 'any'}:${fnv32(query)}:${at}`,
                class: 'attention.ranking',
                at,
                title: `Brave "${query}"${market ? ` (${market})` : ''}: ${items.slice(0, 3).map(i => i.name).join(' | ')}`,
                about: 'surface:brave:serp',
                data: { surface: 'brave:serp', list: 'serp', query, market, project: null, vantage, items, count: items.length, ads: null, day: null },
            };
        });
    },
};
