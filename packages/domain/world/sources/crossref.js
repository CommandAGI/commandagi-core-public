import { contactOf } from './contact.js';
import { clip, clocked, daysBefore, json, plain } from './text.js';

const ISSN = /^\d{4}-\d{3}[\dX]$/;
const ID = /^[0-9.]+(\/[0-9A-Za-z.]+)?$/;
const SELECT = 'DOI,title,type,created,published,container-title,publisher,author,is-referenced-by-count,URL';
const ymd = (parts) => {
    const [y, m, d] = parts?.[0] ?? [];
    return Number.isInteger(y) && Number.isInteger(m) && Number.isInteger(d) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};

/**
 * Crossref's REST API (docs/sources.md § crossref), keyless, in its polite pool (the `mailto` parameter): the works
 * registered with a DOI in one journal (`issn`), in one proceedings or book by its exact title (`container`, as
 * Crossref writes it: "CLEO 2026"), of one funder (`funder`, its Funder Registry id) or of one member (`member`, a
 * publisher), from a day before `since`, newest registration first, 100 a read. One `scholarly.work` per
 * DOI, `at` when the DOI was registered. Abstracts are left out: Crossref says they may be their publishers' or
 * authors' copyright. The contact is the platform's held `sec.USER_AGENT` address (optional); the shown URL leaves it out.
 */
export default {
    id: 'crossref',
    describe: 'Crossref REST API: new DOIs of a journal (ISSN), a proceedings (its title), a funder or a member, newest first; keyless, polite pool',
    classes: ['scholarly.work'],
    terms: 'crossref',
    needs: [],
    optional: ['sec.USER_AGENT'],
    minEvery: '6h',
    rate: { by: 'crossref', limits: [{ per: '1s', max: 3 }] },
    params: { issn: 'string?', container: 'string?', funder: 'string?', member: 'string?' },
    requests(params, { secrets, since } = {}) {
        const filters = [];
        if (params.issn) {
            if (!ISSN.test(params.issn)) throw new Error('crossref: issn is NNNN-NNNC');
            filters.push(`issn:${params.issn}`);
        }
        if (params.container) {
            // Crossref's filter list is split on commas: a title with one cannot be named.
            if (/[,]/.test(params.container) || params.container.length > 300) throw new Error('crossref: container is an exact title without a comma');
            filters.push(`container-title:${params.container}`);
        }
        for (const name of ['funder', 'member']) {
            if (!params[name]) continue;
            if (!ID.test(params[name])) throw new Error(`crossref: ${name} is a Crossref id`);
            filters.push(`${name}:${params[name]}`);
        }
        if (filters.length !== 1) throw new Error('crossref: one of issn, container, funder or member');
        const from = daysBefore(since, 1);
        if (from) filters.push(`from-created-date:${from}`);
        const query = [['filter', filters.join(',')], ['sort', 'created'], ['order', 'desc'], ['rows', '100'], ['select', SELECT]];
        const shownUrl = `https://api.crossref.org/works?${new URLSearchParams(query)}`;
        const contact = contactOf(secrets?.['sec.USER_AGENT']);
        if (!contact) return [{ url: shownUrl, headers: { accept: 'application/json' } }];
        return [{
            url: `https://api.crossref.org/works?${new URLSearchParams([...query, ['mailto', contact]])}`, shownUrl,
            headers: { accept: 'application/json', 'user-agent': `CommandAGI-scripts (https://commandagi.com; mailto:${contact})` },
        }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.status !== 'ok' || !Array.isArray(body.message?.items)) throw new Error(`crossref: ${JSON.stringify(body.message ?? body).slice(0, 200)}`);
            for (const w of body.message.items) {
                const doi = String(w.DOI ?? '').toLowerCase(), created = w.created?.['date-time'];
                const title = clip(plain((w.title ?? [])[0] ?? ''), 500);
                if (!doi || !created || !title) continue;
                const authors = (w.author ?? []).map((a) => [a.given, a.family].filter(Boolean).join(' ') || a.name).filter(Boolean);
                records.push({
                    key: `doi:${doi}`,
                    class: 'scholarly.work',
                    at: created,
                    title: clip(`${title}${authors.length ? ` (${authors[0]}${authors.length > 1 ? ' et al.' : ''})` : ''}`, 300),
                    about: `doi:${doi}`,
                    data: {
                        id: doi, index: 'crossref', doi, title, type: w.type ?? null, published: ymd(w.published?.['date-parts']),
                        venue: clip((w['container-title'] ?? [])[0], 300), publisher: clip(w.publisher, 300),
                        authors: authors.slice(0, 30), authorCount: authors.length, institutions: [], topic: null, openAccess: null,
                        citedBy: Number.isInteger(w['is-referenced-by-count']) ? w['is-referenced-by-count'] : null, abstract: null,
                        url: w.URL ?? `https://doi.org/${doi}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};
