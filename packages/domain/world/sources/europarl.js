import { json, DAY_CLOCK } from './text.js';

/**
 * The European Parliament's texts adopted in plenary (Open Data Portal API v2 `/adopted-texts`, keyless, CC BY 4.0),
 * newest first, in English: one record per adopted text. The API asks for a User-Agent of the form
 * `{user-id}-{env}-{version}` and allows 500 requests in 5 minutes.
 */
export default {
    id: 'europarl',
    describe: 'European Parliament: texts adopted in plenary (Open Data Portal API v2 adopted-texts), keyless',
    classes: ['legislature.text'],
    terms: 'europarl',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { term: 'number' },
    requests({ term }) {
        const query = new URLSearchParams({ 'parliamentary-term': String(term), 'sort-by': 'date:desc', format: 'application/ld+json', language: 'en', offset: '0', limit: '20' });
        return [{ url: `https://data.europarl.europa.eu/api/v2/adopted-texts?${query}`, headers: { accept: 'application/ld+json', 'user-agent': 'CommandAGI-prd-1.0.0' } }];
    },
    parse(_params, responses) {
        const out = [];
        for (const response of responses) {
            for (const t of json(response).data ?? []) {
                const id = t.identifier;
                if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(t.document_date ?? '')) continue;
                const en = (t.is_realized_by ?? []).find(e => /\/en$/.test(e.id ?? '')) ?? {};
                const title = en.title?.en ?? t.title_dcterms?.en ?? t.label ?? id;
                const procedure = (t.inverse_created_a_realization_of ?? []).map(p => /^eli\/dl\/proc\/(\d{4})-(\d{4})$/.exec(p)).find(Boolean);
                out.push({
                    key: id,
                    class: 'legislature.text',
                    at: t.document_date,
                    title: `${t.notation_publicRegister ?? id}: ${title}`.slice(0, 400),
                    about: 'legislature:EU',
                    data: {
                        legislature: 'EU', id, reference: t.notation_publicRegister ?? null, title, longTitle: en.title_alternative?.en ?? null,
                        date: t.document_date, procedure: procedure ? `${procedure[1]}/${procedure[2]}` : null,
                        url: `https://www.europarl.europa.eu/doceo/document/${id}_EN.html`,
                    },
                    quality: { clock: DAY_CLOCK },
                });
            }
        }
        return out;
    },
};
