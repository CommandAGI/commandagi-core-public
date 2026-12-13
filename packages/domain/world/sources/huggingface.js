import { clip, clocked, json } from './text.js';

const NAME = /^[A-Za-z0-9_.-]+$/;
const SINGULAR = { models: 'model', datasets: 'dataset' };
const COMMON = ['author', 'sha', 'createdAt', 'lastModified', 'private', 'gated', 'tags'];
const EXPAND = { models: [...COMMON, 'pipeline_tag', 'library_name'], datasets: [...COMMON, 'description'] };

/**
 * The Hugging Face Hub API (docs/sources.md § huggingface), keyless: one author's (an org or a user) models or
 * datasets, last modified first, 50 a read. Each repository gives two records: `hf.<kind>.created` (key its id, `at`
 * its creation; the first sighting stays the only one) and `hf.<kind>.revision` (key `<id>@<commit sha>`, `at` the
 * commit's time; each new commit of the default branch is a new record).
 */
export default {
    id: 'huggingface',
    describe: 'Hugging Face Hub: new and updated models or datasets of one author (org or user); keyless',
    classes: ['hf.model.created', 'hf.model.revision', 'hf.dataset.created', 'hf.dataset.revision'],
    terms: 'huggingface',
    needs: [],
    optional: [],
    minEvery: '1h',
    // The Hub's keyless window is 500 calls in five minutes per address, 100 a minute (docs/sources.md § declared
    // rates); lmarena reads the Hub's datasets server with the same window.
    rate: { by: 'huggingface', limits: [{ per: '1m', max: 100 }] },
    params: { author: 'string', kind: ['models', 'datasets'] },
    requests({ author, kind }) {
        if (!NAME.test(author)) throw new Error(`huggingface: author is a name, not ${JSON.stringify(author)}`);
        // The listing gives a commit sha only when asked for it by `expand`, and then only the fields named.
        const query = new URLSearchParams({ author, sort: 'lastModified', direction: '-1', limit: '50' });
        for (const field of EXPAND[kind]) query.append('expand[]', field);
        return [{ url: `https://huggingface.co/api/${kind}?${query}`, headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const kind = SINGULAR[params.kind];
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error(`huggingface: ${body.error ?? 'not a list'}`);
            for (const r of body) {
                if (!r.id || r.private) continue;
                const data = {
                    id: r.id, author: r.author ?? params.author, created: r.createdAt ?? null, modified: r.lastModified ?? null, sha: r.sha ?? null, gated: r.gated ?? false,
                    task: r.pipeline_tag ?? null, library: r.library_name ?? null, license: (r.tags ?? []).find(t => t.startsWith('license:'))?.slice(8) ?? null,
                    baseModels: (r.tags ?? []).filter(t => t.startsWith('base_model:') && t.split(':').length === 2).map(t => t.slice(11)).slice(0, 5),
                    description: clip(r.description, 500), url: `https://huggingface.co/${kind === 'dataset' ? 'datasets/' : ''}${r.id}`,
                };
                if (r.createdAt) records.push({ key: r.id, class: `hf.${kind}.created`, at: r.createdAt, title: clip(`${r.id}: new ${kind}${data.task ? ` (${data.task})` : ''}`, 300), about: `hf:${r.id}`, data });
                if (r.sha && r.lastModified) records.push({ key: `${r.id}@${r.sha}`, class: `hf.${kind}.revision`, at: r.lastModified, title: clip(`${r.id}: ${kind} updated (${r.sha.slice(0, 7)})`, 300), about: `hf:${r.id}`, data });
            }
        }
        return clocked(records);
    },
};
