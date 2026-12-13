import { clip, clocked, json } from './text.js';

/** A GitHub login or repository name; `.` and `..` would walk the API's path. */
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

/**
 * GitHub's REST API (docs/sources.md § github-presence): how a presence on GitHub stands at each read. The public
 * repositories of one `org`, the one pushed last first, 100 a read, each with its stars, forks, watchers and open
 * issues; or one `repo`'s views of the last 14 days (`traffic`), which GitHub gives only to a token with push access to
 * it (`github.TOKEN`). A repository's state is not an event: its key holds the counts, so a read that sees the same
 * counts adds nothing and a changed count is one more record (docs/sources.md: a revision is a new record).
 * `github-releases` reads the same API for what is new (a release, a repository's creation); this one reads standing.
 */
export default {
    id: 'github-presence',
    describe: 'GitHub presence: the public repositories of an organization with their stars, forks and watchers; a repository\'s views with a token (REST API)',
    classes: ['github.presence', 'github.traffic'],
    terms: 'github',
    needs: [],
    optional: ['github.TOKEN'],
    minEvery: '1h',
    // One bucket with github-releases and github-advisories: GitHub's limit is per address, or per token.
    rate: { by: 'github', limits: [{ per: '1h', max: 60 }] },
    params: { org: 'string?', repo: 'string?', traffic: 'boolean?' },
    requests({ org, repo, traffic }, { secrets = {} } = {}) {
        const headers = { accept: 'application/vnd.github+json', 'user-agent': 'CommandAGI-scripts', 'x-github-api-version': '2022-11-28' };
        if (traffic) {
            const [owner, name, ...rest] = String(repo ?? '').split('/');
            if (org || !owner || !name || rest.length || !NAME.test(owner) || !NAME.test(name)) throw new Error(`github-presence: traffic is of one repo, owner/name, not ${JSON.stringify(repo ?? org)}`);
            if (!secrets['github.TOKEN']) throw new Error('github-presence: a repository\'s views need github.TOKEN, a token with push access to it');
            return [{ url: `https://api.github.com/repos/${owner}/${name}/traffic/views`, headers: { ...headers, authorization: `Bearer ${secrets['github.TOKEN']}` } }];
        }
        if (!org || repo) throw new Error('github-presence: an org (its repositories), or a repo with traffic');
        if (!NAME.test(org)) throw new Error(`github-presence: org is a login, not ${JSON.stringify(org)}`);
        return [{ url: `https://api.github.com/orgs/${org}/repos?type=public&sort=pushed&direction=desc&per_page=100`, headers: { ...headers, ...(secrets['github.TOKEN'] ? { authorization: `Bearer ${secrets['github.TOKEN']}` } : {}) } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status && (response.status < 200 || response.status > 299)) throw new Error(`github-presence: HTTP ${response.status}`);
            const body = json(response);
            if (params.traffic) {
                if (!Array.isArray(body?.views)) throw new Error(`github-presence: ${body?.message ?? 'no views'}`);
                for (const v of body.views) {
                    if (!v.timestamp) continue;
                    records.push({
                        key: `${params.repo}:${v.timestamp.slice(0, 10)}:${v.count}:${v.uniques}`, class: 'github.traffic', at: v.timestamp,
                        title: `${params.repo}: ${v.count} views by ${v.uniques} visitors on ${v.timestamp.slice(0, 10)}`, about: `github:${params.repo}`,
                        data: { repo: params.repo, day: v.timestamp.slice(0, 10), views: v.count, visitors: v.uniques },
                    });
                }
                continue;
            }
            if (!Array.isArray(body)) throw new Error(`github-presence: ${body?.message ?? 'not a list'}`);
            for (const r of body) {
                if (r.id == null || r.private || !r.full_name) continue;
                const counts = [r.stargazers_count, r.forks_count, r.watchers_count, r.open_issues_count].map(n => (Number.isInteger(n) ? n : null));
                records.push({
                    key: `${r.id}:${counts.join(':')}`, class: 'github.presence', at: r.pushed_at ?? r.updated_at ?? r.created_at,
                    title: clip(`${r.full_name}: ${counts[0] ?? '?'} stars, ${counts[1] ?? '?'} forks`, 300), about: `github:${params.org}`,
                    data: {
                        repo: r.full_name, id: r.id, stars: counts[0], forks: counts[1], watchers: counts[2], openIssues: counts[3],
                        fork: r.fork === true, archived: r.archived === true, pushed: r.pushed_at ?? null, url: r.html_url,
                    },
                });
            }
        }
        return clocked(records);
    },
};
