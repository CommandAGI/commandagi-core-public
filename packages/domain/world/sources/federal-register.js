import { clip, clocked, daysBefore, json } from './text.js';

/** The API's document types and the class word of each. */
const TYPES = { RULE: 'rule', PRORULE: 'proposed-rule', NOTICE: 'notice', PRESDOCU: 'presidential' };
const BY_NAME = { Rule: 'rule', 'Proposed Rule': 'proposed-rule', Notice: 'notice', 'Presidential Document': 'presidential' };
const FIELDS = ['document_number', 'type', 'subtype', 'title', 'action', 'abstract', 'publication_date', 'effective_on', 'comments_close_on', 'signing_date',
    'agencies', 'cfr_references', 'docket_ids', 'regulation_id_numbers', 'citation', 'html_url', 'pdf_url', 'significant', 'executive_order_number', 'proclamation_number', 'president'];
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** `federal-register.rule`, `…proposed-rule`, `…notice`, `…presidential.<subtype>` (`executive-order`, `proclamation`, `memorandum` …). */
export function documentClass(doc) {
    const kind = BY_NAME[doc.type] ?? 'other';
    if (kind !== 'presidential') return `federal-register.${kind}`;
    return `federal-register.presidential.${doc.subtype ? slug(doc.subtype) : 'other'}`;
}

/**
 * The Federal Register's documents API (docs/sources.md § federal-register), keyless: the documents one agency (its
 * federalregister.gov slug) or every agency published, newest first, 100 a read; `types` keeps those document types
 * (`RULE`, `PRORULE`, `NOTICE`, `PRESDOCU`) and `term` is the API's full-text search. Key: the document number (a
 * correction is a document with its own number). Presidential actions come through here (`types: ["PRESDOCU"]`): there
 * is no second adapter for them.
 */
export default {
    id: 'federal-register',
    describe: 'Federal Register documents by agency and type: rules, proposed rules, notices, presidential documents; keyless',
    classes: ['federal-register.rule', 'federal-register.proposed-rule', 'federal-register.notice', 'federal-register.presidential.*', 'federal-register.other'],
    terms: 'federal-register',
    needs: [],
    optional: [],
    minEvery: '15m',
    params: { agency: 'string?', types: 'string[]?', term: 'string?', from: 'date?', to: 'date?', page: 'number?' },
    requests({ agency, types = [], term, from, to, page }, { since } = {}) {
        const query = new URLSearchParams();
        for (const type of types) {
            if (!Object.hasOwn(TYPES, type)) throw new Error(`federal-register: a type is one of ${Object.keys(TYPES).join(', ')}, not ${JSON.stringify(type)}`);
            query.append('conditions[type][]', type);
        }
        if (agency) query.append('conditions[agencies][]', agency);
        if (term) query.set('conditions[term]', term);
        for (const [name, day] of [['from', from], ['to', to]]) if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`federal-register: ${name} is a day YYYY-MM-DD, not ${JSON.stringify(day)}`);
        // `from` and `to` are the API's publication-date filters (a catch-up reads a year by month); `since` is the keeper's overlap.
        if (from || since) query.set('conditions[publication_date][gte]', from ?? daysBefore(since, 3));
        if (to) query.set('conditions[publication_date][lte]', to);
        if (page) query.set('page', String(page));
        for (const field of FIELDS) query.append('fields[]', field);
        query.set('order', 'newest');
        query.set('per_page', '100');
        return [{ url: `https://www.federalregister.gov/api/v1/documents.json?${query}`, headers: { accept: 'application/json' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.errors || body.status >= 400) throw new Error(`federal-register: ${body.message ?? JSON.stringify(body.errors)}`);
            // The API leaves `results` out when nothing matches.
            for (const d of body.results ?? []) {
                if (!d.document_number || !d.publication_date) continue;
                const agencies = (d.agencies ?? []).map(a => a.slug ?? slug(a.raw_name ?? a.name ?? '')).filter(Boolean);
                // Only an agency the API names with its own slug is an agency node; a raw name alone (an office) is not.
                const agencyNodes = (d.agencies ?? []).map(a => a.slug).filter(Boolean);
                const cfr = (d.cfr_references ?? []).filter(c => c.title != null && c.part).map(c => `${c.title}:${c.part}`);
                const number = d.executive_order_number ?? d.proclamation_number ?? null;
                records.push({
                    key: d.document_number,
                    class: documentClass(d),
                    at: d.publication_date,
                    title: clip(`${d.subtype ?? d.type}${number ? ` ${number}` : ''}: ${d.title}`, 300),
                    about: `federal-register:${agencies[0] ?? 'unknown'}`,
                    data: {
                        document: d.document_number, type: d.type, subtype: d.subtype ?? null, title: d.title, action: d.action ?? null, abstract: clip(d.abstract, 1000),
                        published: d.publication_date, effective: d.effective_on ?? null, commentsClose: d.comments_close_on ?? null, signed: d.signing_date ?? null,
                        agencies, agencyNodes, cfr, dockets: d.docket_ids ?? [], rins: d.regulation_id_numbers ?? [], citation: d.citation ?? null, significant: d.significant ?? null,
                        executiveOrder: d.executive_order_number ?? null, proclamation: d.proclamation_number ?? null, president: d.type === 'Presidential Document' ? d.president?.identifier ?? null : null,
                        url: d.html_url ?? null, pdf: d.pdf_url ?? null,
                    },
                });
            }
        }
        return clocked(records);
    },
};
