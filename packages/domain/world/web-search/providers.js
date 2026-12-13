/* The web search providers, listed once (docs/search.md § adding a provider). Each file is one provider's grammar. */
import arxiv from './arxiv.js';
import brave from './brave.js';
import cloudflareBrowserRun from './cloudflare-browser-run.js';
import cloudflareWebSearch from './cloudflare-web-search.js';
import contextDev from './context-dev.js';
import exa from './exa.js';
import firecrawl from './firecrawl.js';
import github from './github.js';
import hackerNews from './hacker-news.js';
import jina from './jina.js';
import kagi from './kagi.js';
import linkup from './linkup.js';
import openalex from './openalex.js';
import parallel from './parallel.js';
import perplexity from './perplexity.js';
import searxng from './searxng.js';
import semanticScholar from './semantic-scholar.js';
import serpapi from './serpapi.js';
import serper from './serper.js';
import tavily from './tavily.js';
import wikipedia from './wikipedia.js';
import xai from './xai.js';
import you from './you.js';

export const PROVIDERS = Object.freeze([arxiv, brave, cloudflareBrowserRun, cloudflareWebSearch, contextDev, exa, firecrawl, github, hackerNews, jina, kagi, linkup, openalex, parallel, perplexity, searxng, semanticScholar, serpapi, serper, tavily, wikipedia, xai, you]);
