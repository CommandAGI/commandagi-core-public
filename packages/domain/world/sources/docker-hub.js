import { purl } from './packages.js';
import { clip, clocked, json } from './text.js';

const PART = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/**
 * Docker Hub's API (docs/sources.md § docker-hub), anonymous: one repository's (`repo`, `<namespace>/<name>`; official
 * images are `library/<name>`) named `tags`, one request each (at most 10), or without `tags` its 100 most recently
 * pushed tags. A record per tag and digest: a tag pushed again (a rebuild, a new patch release behind
 * `24-bookworm-slim`) points at a new digest and is a new record. Why one request per named tag: an official image
 * pushes dozens of variants a day, so a named tag is often not among the newest 100.
 */
export default {
    id: 'docker-hub',
    describe: "Docker Hub: a repository's named tags, or its recently pushed ones, and the digest each points at; anonymous",
    classes: ['container.tag'],
    terms: 'docker-hub',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { repo: 'string', tags: 'string[]?' },
    requests({ repo, tags }) {
        const [namespace, name, ...rest] = String(repo).split('/');
        if (!namespace || !name || rest.length || !PART.test(namespace) || !PART.test(name)) throw new Error(`docker-hub: repo is <namespace>/<name>, not ${JSON.stringify(repo)}`);
        if (tags && (tags.length > 10 || tags.some((t) => !TAG.test(t)))) throw new Error('docker-hub: at most 10 tags, each letters, digits, _, . and -');
        const base = `https://hub.docker.com/v2/namespaces/${namespace}/repositories/${name}/tags`;
        const headers = { accept: 'application/json' };
        return tags ? tags.map((t) => ({ url: `${base}/${t}`, headers })) : [{ url: `${base}?page_size=100&ordering=last_updated`, headers }];
    },
    parse({ repo }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            // A named tag answers one tag; the listing answers a page of them.
            const list = Array.isArray(body.results) ? body.results : body.name && body.digest ? [body] : null;
            if (!list) throw new Error(`docker-hub: ${body.message ?? body.detail ?? 'not a tag'}`);
            for (const t of list) {
                const pushed = t.tag_last_pushed ?? t.last_updated;
                if (!t.name || !t.digest || !pushed) continue;
                const platforms = [...new Set((t.images ?? []).filter((i) => i.os && i.architecture && i.os !== 'unknown').map((i) => [i.os, i.architecture, i.variant].filter(Boolean).join('/')))];
                records.push({
                    key: `${repo}:${t.name}@${t.digest}`,
                    class: 'container.tag',
                    at: pushed,
                    title: clip(`${repo}:${t.name} pushed (${t.digest.slice(0, 19)})`, 300),
                    about: purl('docker', repo),
                    data: {
                        repo, tag: t.name, digest: t.digest, pushed, size: Number.isInteger(t.full_size) ? t.full_size : null, platforms,
                        url: `https://hub.docker.com/layers/${repo}/${t.name}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};
