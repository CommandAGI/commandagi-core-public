import { bodyOf, clip, clocked, daysBefore, keyedRequest } from './text.js';
import grammar from '../web-search/openalex.js';

/** OpenAlex ids: a topic T, an institution I, an author A (or the ROR or ORCID the API takes in their place). */
const IDS = {
    topic: /^T\d+$/,
    institution: /^(I\d+|https:\/\/ror\.org\/[a-z0-9]{9})$/,
    author: /^(A\d+|https:\/\/orcid\.org\/\d{4}-\d{4}-\d{4}-\d{3}[\dX])$/,
};
const DOI = /^10\.\d{4,9}\/\S+$/i;
const WORK_FIELDS = 'id,doi,title,type,publication_date,created_date,primary_location,authorships,primary_topic,open_access,cited_by_count,abstract_inverted_index';
const CITATION_FIELDS = 'id,doi,title,publication_year,cited_by_count,counts_by_year,updated_date';
/** Works OpenAlex adds with a publication day more than this before the last read are not asked for. */
const WINDOW_DAYS = 14;

const short = (id) => String(id ?? '').replace('https://openalex.org/', '');
const doiOf = (doi) => (doi ? String(doi).replace(/^https:\/\/doi\.org\//, '').toLowerCase() : null);
const day = (t) => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null);

/** The abstract from OpenAlex's inverted index (word → positions), clipped. */
function abstractOf(index) {
    if (!index || typeof index !== 'object') return null;
    const words = [];
    for (const [word, positions] of Object.entries(index)) for (const p of positions) words[p] = word;
    return clip(words.filter((w) => w !== undefined).join(' '), 1000);
}

/**
 * A subfield's week of works by primary topic: one record per topic, for the window the request asked (from `since`).
 */
function topicCounts(params, responses, since) {
    const records = [];
    const from = daysBefore(since, 0), to = daysBefore(since, -6), after = daysBefore(since, -7);
    if (!from) throw new Error('openalex: topic-counts count the week from since');
    for (const response of responses) {
        const body = JSON.parse(bodyOf(response));
        if (!Array.isArray(body.group_by)) throw new Error(`openalex: ${body.message ?? body.error ?? 'not a group-by answer'}`);
        for (const g of body.group_by) {
            const topicId = short(g.key);
            if (!/^T\d+$/.test(topicId) || !Number.isInteger(g.count)) continue;
            const topic = clip(g.key_display_name, 300) ?? topicId;
            records.push({
                key: `openalex:${params.subfield}:${topicId}:${from}`,
                class: 'scholarly.topic-count',
                at: after,
                title: clip(`${topic}: ${g.count} works published ${from} to ${to}`, 300),
                about: `openalex:${topicId}`,
                data: { topicId, topic, subfieldId: params.subfield, count: g.count, from, to },
                quality: { coverage: { share: null, of: 'works OpenAlex had indexed when read' } },
            });
        }
    }
    return clocked(records);
}

/**
 * A list of works, at the base the one OpenAlex grammar names (web-search/openalex.js: one file names each search
 * provider's host); the key, when held, in the query and out of the shown URL.
 */
function list(filter, select, perPage, sort, key, groupBy = null) {
    const query = [['filter', filter], ['select', select], ['group_by', groupBy], ['per-page', String(perPage)], ['sort', sort ?? null], ['api_key', key ?? null]];
    return keyedRequest(`${grammar.base}/works`, query, ['api_key'], { accept: 'application/json' });
}

/**
 * OpenAlex (docs/sources.md § openalex), keyless. `kind: "works"`: the works of a `search` (titles and abstracts), a
 * `topic`, an `institution` or an `author` (any of them together), published from 14 days before `since` to 2 days
 * after it, newest publication first, 50 a read. Each work is one `scholarly.work` the first time it is seen (key its
 * OpenAlex id), `at` the day OpenAlex added it: a publication day can be a later issue's, months ahead, and would carry
 * `since` past today. `kind: "citations"`: the citation count of each work in `works` (DOIs), one request for up to
 * 50; a new count is a new record. `kind: "topic-counts"`: how many works of one `subfield` (its number, 1702) were
 * published in the 7 days from `since`, by primary topic (OpenAlex's group-by, one list request, the 200 largest
 * topics); one `scholarly.topic-count` per topic, `at` the day after the window, so the next read takes the next week.
 * Without a key OpenAlex allows $0.10 a day: a list costs $0.0001, a search $0.001.
 * OpenAlex no longer reads a `mailto` (its polite pool is gone). The platform's `openalex.API_KEY` (web search's), when
 * held, gives $1 a day; it is not held yet (docs/next.md).
 */
export default {
    id: 'openalex',
    describe: 'OpenAlex: new works of a search, topic, institution or author; citation counts of named works; a subfield\'s weekly works by topic; keyless, a key when held',
    classes: ['scholarly.work', 'scholarly.citations', 'scholarly.topic-count'],
    terms: 'openalex',
    needs: [],
    optional: ['openalex.API_KEY'],
    minEvery: '6h',
    // A first read is the window around a day ago; without a since the newest-first page is works dated years ahead.
    start: '1d',
    // $0.10 a day without a key buys 100 searches; every read is one request (docs/sources.md § openalex). The bucket
    // keeps the keyless budget even when a key is held: the monitors' totals are in science/science.tsx.
    rate: { by: 'openalex-anonymous', limits: [{ per: '1s', max: 10 }, { per: '1d', max: 100 }] },
    params: { kind: ['works', 'citations', 'topic-counts'], search: 'string?', topic: 'string?', institution: 'string?', author: 'string?', works: 'string[]?', subfield: 'string?' },
    requests(params, { secrets, since } = {}) {
        if (params.kind === 'topic-counts') {
            if (!/^\d{4}$/.test(params.subfield ?? '')) throw new Error('openalex: topic-counts name a subfield by its number (1702)');
            const from = daysBefore(since, 0);
            if (!from) throw new Error('openalex: topic-counts count the week from since');
            const filter = `primary_topic.subfield.id:${params.subfield},from_publication_date:${from},to_publication_date:${daysBefore(since, -6)}`;
            return [list(filter, null, 200, null, secrets?.['openalex.API_KEY'], 'primary_topic.id')];
        }
        if (params.kind === 'citations') {
            if (!params.works?.length || params.works.length > 50 || params.works.some((d) => !DOI.test(d) || d.includes('|'))) throw new Error('openalex: citations name 1–50 DOIs in works');
            return [list(`doi:${params.works.map((d) => d.toLowerCase()).join('|')}`, CITATION_FIELDS, 50, null, secrets?.['openalex.API_KEY'])];
        }
        const filters = [];
        if (params.search) {
            if (/[,|]/.test(params.search)) throw new Error('openalex: a search has no , or |');
            filters.push(`title_and_abstract.search:${params.search}`);
        }
        for (const name of ['topic', 'institution', 'author']) {
            if (!params[name]) continue;
            if (!IDS[name].test(params[name])) throw new Error(`openalex: ${name} is an OpenAlex id (${name === 'topic' ? 'T…' : name === 'institution' ? 'I… or a ROR' : 'A… or an ORCID'})`);
            filters.push(`${name === 'topic' ? 'topics.id' : name === 'institution' ? 'institutions.id' : 'authorships.author.id'}:${params[name]}`);
        }
        if (!filters.length) throw new Error('openalex: works need a search, a topic, an institution or an author');
        // A window around since: works dated months ahead (a later issue) would fill the newest-first page; they are
        // read when their day comes into the window.
        const from = daysBefore(since, WINDOW_DAYS), to = daysBefore(since, -2);
        if (from) filters.push(`from_publication_date:${from}`, `to_publication_date:${to}`);
        return [list(filters.join(','), WORK_FIELDS, 50, 'publication_date:desc', secrets?.['openalex.API_KEY'])];
    },
    parse(params, responses, { since } = {}) {
        if (params.kind === 'topic-counts') return topicCounts(params, responses, since);
        const records = [];
        for (const response of responses) {
            const body = JSON.parse(bodyOf(response));
            if (!Array.isArray(body.results)) throw new Error(`openalex: ${body.message ?? body.error ?? 'not a list of works'}`);
            for (const w of body.results) {
                const id = short(w.id), title = clip(w.title ?? w.display_name, 500);
                if (!/^W\d+$/.test(id) || !title) continue;
                if (params.kind === 'citations') {
                    if (!Number.isInteger(w.cited_by_count) || !w.updated_date) continue;
                    const updated = /[zZ]$/.test(w.updated_date) ? w.updated_date : `${w.updated_date}Z`;
                    records.push({
                        key: `openalex:${id}:${w.cited_by_count}`,
                        class: 'scholarly.citations',
                        at: updated,
                        title: clip(`${title}: ${w.cited_by_count} citations in OpenAlex`, 300),
                        about: `openalex:${id}`,
                        data: {
                            id, doi: doiOf(w.doi), title, year: Number.isInteger(w.publication_year) ? w.publication_year : null, citedBy: w.cited_by_count,
                            byYear: (w.counts_by_year ?? []).slice(0, 3).map((c) => ({ year: c.year, count: c.cited_by_count })),
                            url: `https://openalex.org/${id}`,
                        },
                        quality: { coverage: { share: null, of: 'citing works' } },
                    });
                    continue;
                }
                const added = day(w.created_date);
                if (!added) continue;
                const authors = (w.authorships ?? []).map((a) => a.author?.display_name).filter(Boolean);
                const institutions = [...new Set((w.authorships ?? []).flatMap((a) => (a.institutions ?? []).map((i) => i.display_name)).filter(Boolean))];
                records.push({
                    key: `openalex:${id}`,
                    class: 'scholarly.work',
                    at: added,
                    title: clip(`${title}${authors.length ? ` (${authors[0]}${authors.length > 1 ? ' et al.' : ''})` : ''}`, 300),
                    about: `openalex:${id}`,
                    data: {
                        id, index: 'openalex', doi: doiOf(w.doi), title, type: w.type ?? null, published: day(w.publication_date),
                        venue: clip(w.primary_location?.source?.display_name, 300), publisher: clip(w.primary_location?.source?.host_organization_name, 300),
                        authors: authors.slice(0, 30), authorCount: authors.length, institutions: institutions.slice(0, 20),
                        topic: w.primary_topic?.display_name ?? null, openAccess: typeof w.open_access?.is_oa === 'boolean' ? w.open_access.is_oa : null,
                        citedBy: Number.isInteger(w.cited_by_count) ? w.cited_by_count : null, abstract: abstractOf(w.abstract_inverted_index),
                        url: w.doi ? `https://doi.org/${doiOf(w.doi)}` : `https://openalex.org/${id}`,
                    },
                });
            }
        }
        // A work's at is a day (half a day's clock); an update time is to the microsecond.
        return clocked(records);
    },
};
