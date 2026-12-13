/**
 * The presence channels of the market manager (docs/market-manager.md § channels), listed once. A channel is a place
 * CommandAGI is present: a listing (`<opportunity kind="listing" channel handle>`) names it and its handle there.
 *
 * Each has three capabilities, and each is an existing interface, not a new one:
 *  - `discover` and `metrics` name a source adapter of the sources catalog (sources.js) and the params a handle or a
 *    search text gives it: the same reads the scripts make, with the same accounts, rates and terms. `values` turns a
 *    read's records into the observation's numbers for the handle (pure).
 *  - `publish` says how a listing's approved draft reaches the channel: `api` (a request this host makes as a service
 *    account of CommandAGI's, under an outreach grant that names the channel), `git` (what CommandAGI publishes there
 *    is a commit, landed by git, never by this tool) or `person` (the channel posts as a person: the approved draft is
 *    theirs to post, by hand). `blocked` says why an `api` channel cannot publish yet.
 *
 * Nothing here posts from, connects to or changes a person's own third-party account (owner, 2026-11-06).
 */

const sum = (records, field) => records.reduce((n, r) => n + (Number.isInteger(r.data?.[field]) ? r.data[field] : 0), 0);
/** The newest record of each key prefix (a repository, an agent): a count is part of the key, so later reads add records. */
const newestOf = (records, idOf) => {
    const by = new Map();
    for (const r of records) {
        const id = idOf(r), held = by.get(id);
        if (!held || Date.parse(r.at) >= Date.parse(held.at)) by.set(id, r);
    }
    return [...by.values()];
};

export const CHANNELS = Object.freeze({
    github: Object.freeze({
        id: 'github', name: 'GitHub', handle: 'an organization (CommandAGI) or a repository (CommandAGI/commandagi)',
        discover: Object.freeze({ source: 'github-presence', params: org => ({ org: String(org).split('/')[0] }) }),
        metrics: Object.freeze({
            source: 'github-presence', params: handle => ({ org: String(handle).split('/')[0] }),
            values(records, handle) {
                const mine = newestOf(records.filter(r => r.class === 'github.presence' && (!String(handle).includes('/') || r.data.repo === handle)), r => r.data.repo);
                if (!mine.length) return null;
                return { repositories: mine.length, stars: sum(mine, 'stars'), forks: sum(mine, 'forks'), watchers: sum(mine, 'watchers'), openIssues: sum(mine, 'openIssues') };
            },
        }),
        publish: Object.freeze({ mode: 'git', why: 'what CommandAGI publishes on GitHub is a commit, landed by git; this tool publishes nothing there' }),
    }),
    agentverse: Object.freeze({
        id: 'agentverse', name: 'Agentverse (fetch.ai)', handle: "an agent's address (agent1…) or its handle",
        discover: Object.freeze({ source: 'agentverse', params: text => ({ text: String(text), limit: 30 }) }),
        metrics: Object.freeze({
            source: 'agentverse', params: handle => ({ text: String(handle), limit: 10 }),
            values(records, handle) {
                const mine = newestOf(records.filter(r => r.class === 'agentverse.agent' && (r.data.address === handle || r.data.handle === handle)), r => r.data.address);
                if (mine.length !== 1) return null;
                const d = mine[0].data;
                return Object.fromEntries(Object.entries({ interactions: d.interactions, recentInteractions: d.recentInteractions, rating: d.rating }).filter(([, v]) => Number.isFinite(v)));
            },
        }),
        publish: Object.freeze({
            mode: 'api', needs: Object.freeze(['agentverse.API_KEY']),
            blocked: "registering an agent on Agentverse acts as an Agentverse account of CommandAGI's: none is held (no agentverse row in infra/services/accounts.csv), its registration API is not read, and fetch.ai's terms hold automated use until its written permission (consent-requests/agentverse.md)",
        }),
    }),
    linkedin: Object.freeze({
        id: 'linkedin', name: 'LinkedIn', handle: 'a company page (commandagi) or a person\'s profile',
        discover: null,
        metrics: null,
        publish: Object.freeze({ mode: 'person', why: "a LinkedIn post is a person's act from their own account: the approved draft is theirs to post by hand; nothing here reads or posts LinkedIn" }),
    }),
    site: Object.freeze({
        id: 'site', name: "CommandAGI's own sites", handle: "a site's slug or id (platform, the platform site)",
        discover: null,
        metrics: Object.freeze({
            source: 'site-views', params: handle => ({ site: String(handle) }),
            values(records, handle) {
                const days = newestOf(records.filter(r => r.class === 'site.views' && r.data.site === handle), r => r.data.day).sort((a, b) => a.data.day.localeCompare(b.data.day));
                if (!days.length) return null;
                const last7 = days.slice(-7);
                return { viewsLastDay: days.at(-1).data.views, viewsLast7Days: sum(last7, 'views'), viewsRead: sum(days, 'views') };
            },
        }),
        publish: Object.freeze({ mode: 'git', why: "a site's page is a file of its repository, deployed from git (docs/site-hosting.md); this tool publishes nothing there" }),
    }),
});

/** The channel of an id, or a throw that names the channels there are. */
export function channelOf(id) {
    const c = CHANNELS[id];
    if (!c) throw Object.assign(Error(`no channel ${JSON.stringify(id)}: the channels are ${Object.keys(CHANNELS).join(', ')}`), { status: 404 });
    return c;
}
/** Why a channel cannot publish an approved draft from this host, or null when it can. */
export function publishRefusal(channel) {
    const p = channel.publish;
    if (!p) return `${channel.name} has no publish`;
    if (p.mode === 'git' || p.mode === 'person') return p.why;
    if (p.blocked) return p.blocked;
    return typeof p.request === 'function' ? null : `${channel.name}'s publish request is not built`;
}
