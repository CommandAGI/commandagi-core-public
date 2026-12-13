import { decodeEntities, fnv32, plain } from './text.js';
import CAPITAL_TERMS from '../terms/capital.js';

/**
 * A founder program's own pages (docs/applications.md § discovery): an accelerator's, a residency's, a membership's, a
 * grant's. The first request is the site's robots.txt; `more` asks only for the pages it allows. The page's words are
 * kept as text, block by block, never interpreted: a model agent reads them (capital/founder-programs/README.md).
 *
 * robots.txt is read by its grammar (RFC 9309): the group of our product token, else `*`; the longest matching rule
 * wins and Allow wins a tie; `*` and `$` in a rule. A site also refuses us when a group of a named AI agent (AI_AGENTS)
 * disallows the page: the owner's rule is that a site that disallows agents is not read (2026-11-08). A robots.txt
 * that answers 4xx allows every page; one that answers 5xx, or no answer, allows none (RFC 9309 § 2.3.1.3, 2.3.1.4), and
 * the read fails so the next read asks again.
 * A page robots.txt refuses is recorded with `robots: "disallowed"`, its rule quoted, and `manualStep`: a person opens
 * it. It is never fetched.
 *
 * Class `program.page`. One record a page a read: key `<program>:<path>:<FNV-1a of the text, or of the verdict>`, so
 * a changed page is a new record and an unchanged one is not appended again.
 */
export const PRODUCT_TOKEN = 'commandagi';
/** The AI agents' tokens whose refusal we take as the site's refusal of agents. */
export const AI_AGENTS = Object.freeze(['gptbot', 'chatgpt-user', 'oai-searchbot', 'claudebot', 'claude-web', 'claude-user', 'anthropic-ai', 'ccbot', 'google-extended', 'perplexitybot', 'bytespider', 'applebot-extended', 'meta-externalagent', 'cohere-ai', 'amazonbot']);
const MAX_PAGES = 6;
const MAX_TEXT = 60_000;
/** How long a script has to draw a page before the browser's DOM is read. */
const RENDER_WAIT_MS = 15_000;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** robots.txt's groups: `[{ agents: [token], rules: [{ allow, path }] }]`, the lines read by RFC 9309's grammar. */
export function robotsGroups(text) {
    const groups = [];
    let group = null, inAgents = false;
    for (const raw of String(text ?? '').split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
        if (!m) continue;
        const field = m[1].toLowerCase(), value = m[2].trim();
        if (field === 'user-agent') {
            if (!inAgents) { group = { agents: [], rules: [] }; groups.push(group); }
            group.agents.push(value.toLowerCase());
            inAgents = true;
        } else if (field === 'allow' || field === 'disallow') {
            inAgents = false;
            if (group) group.rules.push({ allow: field === 'allow', path: value, line: `${m[1]}: ${value}` });
        } else inAgents = false;
    }
    return groups;
}

const ruleMatches = (rule, path) => {
    if (rule.path === '') return false;
    const anchored = rule.path.endsWith('$');
    const body = (anchored ? rule.path.slice(0, -1) : rule.path).split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
};

/** The verdict of one group's rules for a path: the longest match, Allow on a tie; none matching allows. */
function groupVerdict(rules, path) {
    let best = null;
    for (const r of rules) {
        if (!ruleMatches(r, path)) continue;
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
    return best ?? { allow: true, line: null };
}

/**
 * Whether robots.txt lets us read a path, and why. `status` is robots.txt's HTTP status (0: no answer). → { allowed,
 * agent, line }: the group that decided (`commandagi`, `*`, or the AI agent whose group refused) and its rule.
 */
export function robotsVerdict(text, status, path) {
    if (status >= 400 && status < 500) return { allowed: true, agent: null, line: `robots.txt answered ${status}` };
    if (!(status >= 200 && status < 300)) return { allowed: false, agent: null, line: status ? `robots.txt answered ${status}` : 'robots.txt did not answer' };
    const groups = robotsGroups(text);
    const rulesOf = token => groups.filter(g => g.agents.includes(token)).flatMap(g => g.rules);
    const own = rulesOf(PRODUCT_TOKEN);
    const mine = own.length || groups.some(g => g.agents.includes(PRODUCT_TOKEN)) ? { agent: PRODUCT_TOKEN, v: groupVerdict(own, path) } : { agent: '*', v: groupVerdict(rulesOf('*'), path) };
    if (!mine.v.allow) return { allowed: false, agent: mine.agent, line: mine.v.line };
    for (const token of AI_AGENTS) {
        const v = groupVerdict(rulesOf(token), path);
        if (!v.allow) return { allowed: false, agent: token, line: v.line };
    }
    return { allowed: true, agent: mine.agent, line: mine.v.line };
}

/** A page's words as text: one line a heading, paragraph, list item, cell or label, in document order; a feed's (RSS, Atom) one line a title, description or date of an item. */
export function pageText(html) {
    const body = String(html ?? '').replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
    const lines = body.replace(/<\/?(h[1-6]|p|li|tr|td|th|dt|dd|div|section|article|header|footer|main|label|button|option|br|blockquote|figcaption|item|entry|title|description|summary|pubDate|updated)\b[^>]*>/gi, '\n')
        .split('\n').map(l => plain(l)).filter(Boolean);
    const out = [];
    for (const l of lines) if (out.at(-1) !== l) out.push(l);
    return out.join('\n');
}

const titleOf = html => {
    const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html ?? ''))?.[1];
    return t ? decodeEntities(plain(t)) : null;
};
const robotsUrlOf = url => `${new URL(url).origin}/robots.txt`;
const pathAndQuery = url => { const u = new URL(url); return `${u.pathname}${u.search}`; };

/**
 * The terms of a read: program-sites, and the site's own entry when its terms were read (terms/capital.js `hosts`). A
 * site whose entry is held or read by a person is refused before any request, robots.txt too (terms.js `heldTerms`).
 */
export function programTerms(params) {
    let host = null;
    try { host = new URL(params?.urls?.[0]).hostname.toLowerCase(); } catch { /* checked() says why */ }
    const site = Object.keys(CAPITAL_TERMS).filter(id => CAPITAL_TERMS[id].hosts?.includes(host));
    return ['program-sites', ...site];
}

function checked({ program, urls }) {
    if (!SLUG.test(program ?? '')) throw new Error(`program-page: program is a slug (founders-guild), not ${JSON.stringify(program)}`);
    if (!Array.isArray(urls) || !urls.length || urls.length > MAX_PAGES) throw new Error(`program-page: urls lists 1 to ${MAX_PAGES} pages`);
    const origins = new Set(urls.map(u => {
        let x;
        try { x = new URL(u); } catch { throw new Error(`program-page: ${JSON.stringify(u)} is not a URL`); }
        if (x.protocol !== 'https:') throw new Error(`program-page: ${u} is not https`);
        return x.origin;
    }));
    if (origins.size !== 1) throw new Error('program-page: the pages of one source are on one site (one robots.txt)');
    return urls;
}

/** The records of one read, from robots.txt's answer and each page's `{ status, text }` (the fetched body, or the browser's DOM). */
function programRecords(params, urls, robots, stamp, pages, rendered = false) {
    const robotsUrl = robotsUrlOf(urls[0]);
    // A robots.txt that did not answer, or answered a server error, allows nothing (RFC 9309) and is not a verdict
    // to record: the read fails, and the next one asks again.
    if (!(robots?.status >= 200 && robots.status < 500)) throw new Error(`program-page: ${robotsUrl} answered HTTP ${robots?.status ?? 0}`);
    if (stamp === undefined) throw new Error('program-page: no answer has a Date header, so the read has no time');
    const readAt = new Date(stamp).toISOString();
    return urls.map(url => {
        const verdict = robotsVerdict(robots?.text, robots?.status ?? 0, pathAndQuery(url));
        const page = verdict.allowed ? pages.get(url) : null;
        const ok = page && page.status >= 200 && page.status < 300 && typeof page.text === 'string' && page.text !== '';
        const text = ok ? pageText(page.text).slice(0, MAX_TEXT) : null;
        const path = new URL(url).pathname;
        const basis = text ?? `${verdict.allowed ? `status ${page?.status ?? 0}` : `disallowed ${verdict.agent} ${verdict.line}`}`;
        return {
            key: `${params.program}:${path}:${fnv32(basis)}`,
            class: 'program.page',
            at: readAt.slice(0, 10),
            title: `${params.program}: ${url}${verdict.allowed ? (ok ? '' : `, HTTP ${page?.status ?? 0}`) : ', disallowed by robots.txt'}`,
            about: `founder-program:${params.program}`,
            data: {
                program: params.program,
                url,
                readAt,
                ...(rendered ? { rendered: true } : {}),
                robots: verdict.allowed ? 'allowed' : 'disallowed',
                robotsUrl,
                robotsAgent: verdict.agent,
                robotsLine: verdict.line,
                status: verdict.allowed ? page?.status ?? 0 : null,
                pageTitle: ok ? titleOf(page.text) : null,
                text,
                textFormat: text === null ? null : 'text',
                textHash: text === null ? null : fnv32(text),
                manualStep: verdict.allowed ? null : `robots.txt (${robotsUrl}) refuses this page to ${verdict.agent ?? 'every reader'} (${verdict.line}): a person opens ${url} and reads it; no agent fetches it.`,
            },
        };
    });
}

export default Object.freeze({
    id: 'program-page',
    describe: "A founder program's own pages (accelerator, residency, membership, grant): robots.txt first, then each page it allows, as text; keyless",
    classes: ['program.page'],
    terms: programTerms,
    needs: [],
    optional: [],
    minEvery: '1d',
    // A program's site is a small one: one request every ten seconds, the crawl delay the strictest sites we read ask.
    rate: { by: 'program-page', limits: [{ per: '1m', max: 6 }] },
    params: { program: 'string', urls: 'string[]', rendered: 'boolean?' },
    requests(params) {
        const urls = checked(params);
        return [{ url: robotsUrlOf(urls[0]), headers: { accept: 'text/plain' }, optional: true }];
    },
    more(params, responses) {
        if (responses.length > 1) return [];
        const robots = responses[0];
        return checked(params).filter(u => robotsVerdict(robots?.text, robots?.status ?? 0, pathAndQuery(u)).allowed)
            .map(url => ({ url, headers: { accept: 'text/html' }, optional: true }));
    },
    parse(params, responses) {
        const urls = checked(params);
        const robots = responses[0];
        // The read's time is the sites' own: the Date header of robots.txt, else of the first page that has one.
        const stamp = responses.map(r => Date.parse(r?.headers?.date ?? r?.headers?.Date ?? '')).find(Number.isFinite);
        const pages = new Map(responses.slice(1).map(r => [r.url, { status: r.status, text: r.text }]));
        return programRecords(params, urls, robots, stamp, pages);
    },
    // The rendered read (docs/sources.md § page adapters): the same terms, robots.txt and records, with each allowed page
    // drawn by a headless browser, for a site whose words a script draws. robots.txt itself is plain text, fetched.
    rendered: params => params?.rendered === true,
    pages(params) {
        return checked(params).map(url => ({ url, waitMs: RENDER_WAIT_MS }));
    },
    gate: {
        requests(params) {
            return [{ url: robotsUrlOf(checked(params)[0]), headers: { accept: 'text/plain' }, optional: true }];
        },
        admit(params, [robots], pages) {
            return pages.filter(p => robotsVerdict(robots?.text, robots?.status ?? 0, pathAndQuery(p.url)).allowed);
        },
    },
    extract(params, rendered, ctx) {
        const urls = checked(params);
        const robots = ctx?.gate?.[0];
        const stamp = [Date.parse(robots?.headers?.date ?? robots?.headers?.Date ?? ''), ...rendered.map(p => Date.parse(p.at))].find(Number.isFinite);
        const pages = new Map(rendered.map(p => [p.url, { status: p.status, text: p.html }]));
        return programRecords(params, urls, robots, stamp, pages, true);
    },
});
