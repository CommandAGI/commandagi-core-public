import { clip, clocked, json } from './text.js';

/** A GitHub login or repository name; `.` and `..` would walk the API's path. */
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

/**
 * GitHub's REST API (docs/sources.md § github-releases), keyless: the releases of one `repo` (`owner/name`), newest
 * first, 30 a read; or the newest repositories of one `org`, by creation, 30 a read. A release's key is its id (a
 * draft is never public; an edited release keeps its id); a repository's key is its id. Keyless calls share 60 an hour
 * per address: the cadences of the monitors keep to it (docs/sources.md § github-releases). GitHub refuses a request
 * without a User-Agent; the adapter sends one.
 */
export default {
    id: 'github-releases',
    describe: 'GitHub releases of a named repository, or new repositories of an organization (REST API); keyless',
    classes: ['github.release', 'github.repository'],
    terms: 'github',
    needs: [],
    optional: [],
    minEvery: '1h',
    // GitHub's keyless limit is 60 calls an hour per address, shared with github-advisories (docs/sources.md §
    // declared rates): the two adapters take from one bucket.
    rate: { by: 'github', limits: [{ per: '1h', max: 60 }] },
    params: { repo: 'string?', org: 'string?' },
    requests({ repo, org }) {
        const headers = { accept: 'application/vnd.github+json', 'user-agent': 'CommandAGI-scripts', 'x-github-api-version': '2022-11-28' };
        if (repo && !org) {
            const [owner, name, ...rest] = repo.split('/');
            if (!owner || !name || rest.length || !NAME.test(owner) || !NAME.test(name)) throw new Error(`github-releases: repo is owner/name, not ${JSON.stringify(repo)}`);
            return [{ url: `https://api.github.com/repos/${owner}/${name}/releases?per_page=30`, headers }];
        }
        if (org && !repo) {
            if (!NAME.test(org)) throw new Error(`github-releases: org is a login, not ${JSON.stringify(org)}`);
            return [{ url: `https://api.github.com/orgs/${org}/repos?sort=created&direction=desc&per_page=30`, headers }];
        }
        throw new Error('github-releases: one of repo or org');
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error(`github-releases: ${body.message ?? 'not a list'}`);
            for (const r of body) {
                if (params.repo) {
                    if (r.id == null || r.draft || !(r.published_at ?? r.created_at)) continue;
                    records.push({
                        key: String(r.id),
                        class: 'github.release',
                        at: r.published_at ?? r.created_at,
                        title: clip(`${params.repo} ${r.tag_name}${r.name && r.name !== r.tag_name ? ` (${r.name})` : ''}${r.prerelease ? ' pre-release' : ''}`, 300),
                        about: `github:${params.repo}`,
                        data: {
                            repo: params.repo, id: r.id, tag: r.tag_name, name: r.name || null, prerelease: r.prerelease === true, published: r.published_at ?? null,
                            author: r.author?.login ?? null, notes: clip(r.body, 2000), assets: (r.assets ?? []).length, url: r.html_url,
                        },
                    });
                }
                else {
                    if (r.id == null || !r.created_at || r.private) continue;
                    records.push({
                        key: String(r.id),
                        class: 'github.repository',
                        at: r.created_at,
                        title: clip(`${r.full_name} created${r.fork ? ' (fork)' : ''}${r.description ? `: ${r.description}` : ''}`, 300),
                        about: `github:${params.org}`,
                        data: {
                            repo: r.full_name, id: r.id, description: clip(r.description, 500), fork: r.fork === true, language: r.language ?? null, license: r.license?.spdx_id ?? null,
                            created: r.created_at, stars: r.stargazers_count ?? null, url: r.html_url,
                        },
                    });
                }
            }
        }
        return clocked(records);
    },
};
