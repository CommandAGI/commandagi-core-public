/**
 * THE WEB SEARCH EDITOR'S OPERATION, declared once (docs/operations-and-tools.md § market, phone, postal, web search
 * and run review): one call of web search. Its params are the call itself, the body of `POST /web/search` and of the
 * platform's `/v1/web/search`: what `validateRequest` (./web-search.js) takes. The editor draws it in the page
 * (workbench/editors/web-search.js, `operationForm`), and a saved note's first line holds the same call.
 *
 * ONE SCHEMA with the agent's tools. Every field here IS the field of `WEB_TOOLS` (./web-search.js): the same object
 * where the form adds nothing, else that object with the form's keywords over it (`x-showIf`, `x-widget`, `x-pick`, a
 * first value). The tools are views of this call (`toolRequest` maps a tool's arguments to it): `web_search` is the
 * query kinds, `web_fetch` and `web_crawl` the page kinds, `web_answer` the answer and the research report. So the web
 * tools stay the catalog's (`agents: []`): the local host and the platform list `WEB_TOOLS` as they are.
 *
 *   ctx.ask(call)   → the answer ({ results, answer?, providers, micros, via? }); throws the route's refusal
 *
 * Pure: no DOM, no network, no import of the layer.
 */
import { WEB_TOOLS, CAPABILITIES, CAPABILITY_IDS, validateRequest } from './web-search.js';

export const WEB_ROOT = 'workbench.web';

const tool = name => WEB_TOOLS.find(t => t.name === name).inputSchema.properties;
const SEARCH = tool('web_search'), FETCH = tool('web_fetch'), CRAWL = tool('web_crawl');
const needing = needs => CAPABILITY_IDS.filter(c => CAPABILITIES[c].needs === needs);

/** The English catalog of this declaration (es and zh-Hans are in the shell's catalogs). */
export const WEB_MESSAGES = {
    operations: {
        search: {
            label: 'Search the web',
            description: 'Ask web search once: pages, news, papers, code, posts, images or videos for a query, pages like a page, one page or a site as clean text, or an answer written from search results. Each provider is named on its results, with what it did and what it cost.',
            params: { query: 'Search for', url: 'Page', capability: 'Kind', pages: 'Pages', limit: 'Results', provider: 'Provider', since: 'Since', until: 'Until', domains: 'Only these domains', excludeDomains: 'Never these domains', language: 'Language', country: 'Country', fanOut: 'Providers at once' },
            values: { capability: { search: 'Web', news: 'News', academic: 'Papers', code: 'Code', social: 'Posts', images: 'Images', video: 'Videos', similar: 'Pages like a page', fetch: 'A page', crawl: 'A site', answer: 'Answer', research: 'Research report' } },
        },
    },
};

export const searchOperation = Object.freeze({
    id: 'search',
    label: `${WEB_ROOT}.operations.search.label`,
    icon: 'search',
    readOnly: true,
    params: {
        type: 'object',
        properties: {
            // The query and the page start empty and in view (no checkbox to set them): the call says which one it needs.
            query: { ...SEARCH.query, default: '', 'x-showIf': { capability: needing('query') } },
            url: { ...FETCH.url, default: '', 'x-widget': 'url', 'x-showIf': { capability: needing('url') } },
            capability: { type: 'string', enum: [...CAPABILITY_IDS], default: 'search', 'x-widget': 'select', description: Object.entries(CAPABILITIES).map(([id, c]) => `${id}: ${c.label}`).join('; ') },
            pages: { ...CRAWL.pages, 'x-showIf': { capability: ['crawl'] } },
            limit: SEARCH.limit,
            provider: { ...SEARCH.provider, 'x-pick': 'provider' },
            since: { ...SEARCH.since, 'x-widget': 'date' },
            until: { ...SEARCH.until, 'x-widget': 'date' },
            domains: SEARCH.domains,
            excludeDomains: SEARCH.excludeDomains,
            language: SEARCH.language,
            country: SEARCH.country,
            fanOut: SEARCH.fanOut,
        },
        required: ['capability'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const call = callOf(p);
        // The route's own check, before anything is sent: the same refusal, and no provider is asked.
        validateRequest(call);
        return { call, answer: await ctx.ask(call) };
    },
});

/** The form's value as the call that is sent and that a note keeps: a text left empty is not a field of it. */
export function callOf(params) {
    const { capability, ...rest } = params;
    return { capability, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== '' && v !== undefined)) };
}

/** Which field of a call holds its words: `query` or `url`. */
export const wordsField = capability => CAPABILITIES[capability]?.needs ?? 'query';

export const WEB_OPERATIONS = [searchOperation];
/** This module as the shell's index lists it (./declared.js). */
export const WEB = { root: WEB_ROOT, messages: WEB_MESSAGES, operations: WEB_OPERATIONS, agents: [] };
