import { clip, clocked, DAY_CLOCK, daysBefore, json, secret } from './text.js';

const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Regulations.gov API v4 (docs/sources.md § regulations-gov): one agency's documents or dockets, last modified first,
 * 250 a read. A document's key holds its comment period's end and whether it was withdrawn, so a comment period that
 * opens, is extended or closes early, and a withdrawal, are each a new record. A docket's key is its id: a new docket
 * is a record; a docket's later edits are not. The key (api.data.gov) goes in the `X-Api-Key` header.
 */
export default {
    id: 'regulations-gov',
    describe: 'Regulations.gov dockets and documents of one agency, with comment periods; needs an api.data.gov key',
    classes: ['regulations-gov.document.*', 'regulations-gov.docket'],
    terms: 'regulations-gov',
    needs: ['data-gov.API_KEY'],
    optional: [],
    minEvery: '15m',
    params: { agency: 'string', kind: ['documents', 'dockets'], types: 'string[]?', docket: 'string?' },
    requests({ agency, kind, types = [], docket }, { secrets, since } = {}) {
        const key = secret(secrets, 'data-gov.API_KEY', 'regulations-gov');
        const query = new URLSearchParams();
        query.set('filter[agencyId]', agency);
        if (kind === 'documents') {
            if (types.length) query.set('filter[documentType]', types.join(','));
            if (docket) query.set('filter[docketId]', docket);
        }
        if (since) query.set('filter[lastModifiedDate][ge]', `${daysBefore(since, 2)} 00:00:00`);
        query.set('sort', '-lastModifiedDate');
        query.set('page[size]', '250');
        return [{ url: `https://api.regulations.gov/v4/${kind}?${query}`, headers: { accept: 'application/vnd.api+json', 'x-api-key': key } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.errors) throw new Error(`regulations-gov: ${body.errors.map(e => e.detail ?? e.title).join('; ')}`);
            if (!Array.isArray(body.data)) throw new Error('regulations-gov: no data in the answer');
            for (const item of body.data) {
                const a = item.attributes ?? {};
                if (!item.id) continue;
                if (item.type === 'dockets') {
                    if (!a.lastModifiedDate) continue;
                    records.push({
                        key: item.id,
                        class: 'regulations-gov.docket',
                        at: a.lastModifiedDate,
                        title: clip(`${a.agencyId} docket ${item.id} (${a.docketType ?? 'docket'}): ${a.title}`, 300),
                        about: `regulations-gov:${item.id}`,
                        data: { docket: item.id, agency: a.agencyId ?? null, type: a.docketType ?? null, title: a.title ?? null, modified: a.lastModifiedDate, url: `https://www.regulations.gov/docket/${item.id}` },
                    });
                    continue;
                }
                if (!a.postedDate) continue;
                const period = a.commentEndDate ? `, comments until ${a.commentEndDate.slice(0, 10)}` : '';
                records.push({
                    key: `${item.id}:${a.commentEndDate ?? 'no-comment-end'}${a.withdrawn ? ':withdrawn' : ''}`,
                    class: `regulations-gov.document.${slug(a.documentType ?? 'other')}`,
                    at: a.postedDate,
                    title: clip(`${a.agencyId} ${a.documentType ?? 'document'}${a.withdrawn ? ' (withdrawn)' : ''}: ${a.title}${period}`, 300),
                    about: `regulations-gov:${a.docketId ?? item.id}`,
                    data: {
                        document: item.id, docket: a.docketId ?? null, agency: a.agencyId ?? null, type: a.documentType ?? null, subtype: a.subtype ?? null, title: a.title ?? null,
                        frDocument: a.frDocNum ?? null, posted: a.postedDate, modified: a.lastModifiedDate ?? null, commentStart: a.commentStartDate ?? null, commentEnd: a.commentEndDate ?? null,
                        openForComment: a.openForComment === true, withdrawn: a.withdrawn === true, url: `https://www.regulations.gov/document/${item.id}`,
                    },
                });
            }
        }
        return clocked(records, DAY_CLOCK);
    },
};
