import { clip, fnv32, json } from './text.js';

/** The portal's search, with the public key its own pages send (`SEDIA`: not a secret, the portal publishes it). */
const API = 'https://api.tech.ec.europa.eu/search-api/prod/rest/search?apiKey=SEDIA&text=***';
const TOPIC = 'https://ec.europa.eu/info/funding-tenders/opportunities/data/topicDetails/';
const PAGE = 100;
const MAX_PAGES = 20;
/** The portal's codes: types 1 (a call topic) and 2 (a call for proposals); statuses forthcoming and open. */
const TYPES = ['1', '2'];
const STATUS = { 31094501: 'forthcoming', 31094502: 'open', 31094503: 'closed' };
const BOUNDARY = 'commandagi-eu-funding';

const first = v => (Array.isArray(v) ? v[0] : v) ?? null;
const val = v => (v === null || v === undefined || String(v).trim() === '' ? null : String(v));
/** The documents a call publishes (`publicationDocuments`: one JSON text of a list), the English ones: { name, type, url, at }. */
function documentsOf(v) {
    let list;
    try { list = JSON.parse(first(v) ?? '[]'); } catch { return []; }
    return (Array.isArray(list) ? list : []).filter(d => d?.docUrl && String(d.languageDoc ?? 'EN').toUpperCase() === 'EN').map(d => ({
        name: val(d.nameDoc), type: val(d.typeDoc)?.toLowerCase() ?? null, url: d.docUrl,
        at: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(String(d.finalPublicDocDate ?? '')) ? String(d.finalPublicDocDate).replace(' ', 'T').slice(0, 19) : null,
    }));
}
const dayOf = v => (/^\d{4}-\d{2}-\d{2}/.test(String(first(v) ?? '')) ? String(first(v)).slice(0, 10) : null);

/** The search's multipart form: its query (the Elasticsearch-like filter the portal sends) and its languages. */
function form({ programme }) {
    const must = [{ terms: { type: TYPES } }, { terms: { status: ['31094501', '31094502'] } }, ...(programme ? [{ terms: { frameworkProgramme: [programme] } }] : [])];
    const part = (name, value) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}\r\n`;
    return `${part('query', { bool: { must } })}${part('languages', ['en'])}${part('sort', { field: 'sortStatus', order: 'ASC' })}--${BOUNDARY}--\r\n`;
}
const request = (params, page) => ({
    url: `${API}&pageSize=${PAGE}&pageNumber=${page}`, method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, accept: 'application/json' }, body: form(params),
});

/**
 * The EU Funding & Tenders portal's search API (docs/sources.md § eu-funding), keyless JSON: every forthcoming and open
 * call topic of the EU's programmes (Horizon Europe and the EIC, Digital Europe, LIFE, CEF, EDF …), or of one
 * `programme` (the portal's framework programme code: 43108390 is Horizon Europe). 100 a page, at most 20 pages.
 *
 * A topic's description (`descriptionByte`: the expected outcome and scope, HTML) comes with the search answer, kept as
 * published. A call for proposals of an external-aid programme (type 2) and a topic whose deadline has passed carry none; a
 * topic of type 1 the search gives no words for is read from the portal's topic file (`detail`).
 *
 * Class `eu-funding.topic`. Key `<identifier>:<FNV-1a of status, opening and deadline>`.
 */
export default {
    id: 'eu-funding',
    describe: 'EU Funding & Tenders portal: forthcoming and open call topics of every EU programme (Horizon Europe, EIC …); keyless',
    classes: ['eu-funding.topic'],
    terms: 'eu-funding',
    needs: [],
    optional: [],
    minEvery: '6h',
    rate: { by: 'eu-funding', limits: [{ per: '1m', max: 30 }] },
    params: { programme: 'string?' },
    /**
     * The third read of a call for proposals of an external-aid programme (type 2), which has no words in the search
     * answer (docs/capital.md § notice attachments): the newest of its published documents, its text taken by the
     * document's format. The files come from the portal's document service.
     */
    attachment: {
        rate: { per: '1m', max: 30 },
        wants: data => data.type === '2',
    },
    /**
     * The second read of a topic that the search answer gave no words for (docs/capital.md § topics' full text): the
     * portal's own topic file, `data/topicDetails/<identifier in lower case>.json`, which the topic's page is drawn from.
     * Its `description` is HTML as published. The search drops some forthcoming topics that this file still holds.
     */
    detail: {
        fields: [],
        rate: { per: '1m', max: 30 },
        wants: data => data.type === '1' && data.description == null,
        requests: data => [{ url: `${TOPIC}${String(data.identifier).toLowerCase()}.json`, headers: { accept: 'application/json' } }],
        parse(data, responses) {
            const t = json(responses[0])?.TopicDetails;
            if (t?.identifier !== data.identifier) throw new Error('eu-funding: not the topic asked for');
            return { description: val(t.description), descriptionFormat: 'html', descriptionUrl: data.url };
        },
    },
    requests(params) {
        return [request(params, 1)];
    },
    more(params, responses) {
        const total = Number(json(responses[0])?.totalResults ?? 0);
        const pages = Math.min(Math.ceil(total / PAGE), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => request(params, i + 2));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body?.results)) throw new Error('eu-funding: not a search answer');
            for (const r of body.results) {
                const m = r.metadata ?? {};
                const id = first(m.identifier), title = first(m.title) ?? first(m.callTitle);
                const opens = dayOf(m.startDate), deadline = dayOf(m.deadlineDate), status = STATUS[first(m.status)] ?? null;
                if (!id || !title || seen.has(id)) continue;
                const at = opens ?? dayOf(m.esDA_FirstIngestDate);
                if (!at) continue;
                seen.add(id);
                const budget = Number(first(m.budget));
                records.push({
                    key: `${id}:${fnv32([status, opens, deadline].join('\u001f'))}`,
                    class: 'eu-funding.topic',
                    at,
                    title: clip(`${id}: ${title}${status ? ` (${status})` : ''}${deadline ? `, deadline ${deadline}` : ''}`, 300),
                    about: `eu-funding:${id}`,
                    data: {
                        identifier: id,
                        title: clip(String(title), 300),
                        call: first(m.callTitle) ? clip(String(first(m.callTitle)), 300) : null,
                        callIdentifier: first(m.callIdentifier),
                        programme: first(m.frameworkProgramme),
                        programmePeriod: first(m.programmePeriod),
                        type: first(m.type),
                        status,
                        opens,
                        deadline,
                        deadlineModel: first(m.deadlineModel),
                        budget: Number.isFinite(budget) && budget > 0 ? budget : null,
                        currency: 'EUR',
                        description: val(first(m.descriptionByte)),
                        descriptionFormat: 'html',
                        descriptionUrl: first(m.url) ?? r.url ?? null,
                        documents: documentsOf(m.publicationDocuments),
                        url: first(m.url) ?? r.url ?? null,
                    },
                });
            }
        }
        return records;
    },
};
