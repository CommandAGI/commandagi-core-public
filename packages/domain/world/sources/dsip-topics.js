import { clip, fnv32, json } from './text.js';

const API = 'https://www.dodsbirsttr.mil/topics/api/public/topics/search';
/** The release states of a topic the search takes: 591 pre-release, 592 open (the topics app's own filter). */
const OPEN_STATES = [591, 592];
const SIZE = 100;
/** The most pages a read takes: 2 000 topics, about ten times the most the portal has held open at once. */
const MAX_PAGES = 20;
const SEARCH = {
    searchText: null, components: null, programYear: null, solicitationCycleNames: ['openTopics'], releaseNumbers: [],
    topicReleaseStatus: OPEN_STATES, modernizationPriorities: null, sortBy: 'finalTopicCode,asc', technologyAreaIds: [],
    component: null, program: null,
};
const pageUrl = page => `${API}?searchParam=${encodeURIComponent(JSON.stringify(SEARCH))}&size=${SIZE}&page=${page}`;

const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const val = v => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

/**
 * The Department of War's (Defense's) SBIR/STTR Innovation Portal (DSIP), the topics search its public topics app reads
 * (docs/sources.md § dsip-topics), keyless JSON: every pre-release and open topic of the DoD's SBIR and STTR BAAs and
 * CSOs (Army, Navy, Air Force, DARPA, SOCOM, MDA …), with its cycle (`DOD_SBIR_2027_P1_CBZ`), solicitation (`27.BZ`),
 * pre-release, open and close times. 100 topics a page (the most a page takes): one request, then one `more` round for
 * the other pages the first page's `total` names (2026-11-11 production: 110 open topics on two pages). A read whose
 * pages hold fewer topics than the total (a page past MAX_PAGES, or the set moved between pages) refuses the read.
 *
 * Class `dsip.topic`. Key `<topicId>:<FNV-1a of status, start, end and title>`: an amended date is a new record.
 */
export default {
    id: 'dsip-topics',
    describe: 'DoD SBIR/STTR Innovation Portal: every pre-release and open DoD SBIR/STTR topic with its cycle and dates; keyless',
    classes: ['dsip.topic'],
    terms: 'dsip',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: {},
    /**
     * The second read of a topic (docs/capital.md § topics' full text): the portal's details answer for its topic id (the
     * record's `url`). Its description, objective and the three phases' descriptions are HTML as the topic's author
     * wrote them. The portal refuses a request without a user agent.
     */
    detail: {
        fields: ['objective', 'phase1', 'phase2', 'phase3', 'keywords'],
        rate: { per: '1m', max: 30 },
        wants: (data, today) => data.closes == null || String(data.closes).slice(0, 10) >= today,
        requests: data => [{ url: data.url, headers: { accept: 'application/json' } }],
        parse(data, responses) {
            const t = json(responses[0]);
            if (!t || typeof t !== 'object' || t.topicId !== data.topicId) throw new Error('dsip-topics: not the topic asked for');
            return {
                description: val(t.description), descriptionFormat: 'html', descriptionUrl: data.url,
                objective: val(t.objective), phase1: val(t.phase1Description), phase2: val(t.phase2Description), phase3: val(t.phase3Description), keywords: val(t.keywords),
            };
        },
    },
    requests() {
        return [{ url: pageUrl(0), headers: { accept: 'application/json' } }];
    },
    more(_params, responses) {
        if (responses.length !== 1) return [];
        const pages = Math.min(Math.ceil(Number(json(responses[0])?.total ?? 0) / SIZE), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => ({ url: pageUrl(i + 1), headers: { accept: 'application/json' } }));
    },
    parse(_params, responses) {
        const records = [];
        const seen = new Set();
        let total = null;
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body?.data)) throw new Error('dsip-topics: not a topics answer');
            total ??= Number(body.total);
            for (const t of body.data) {
                const id = val(t.topicId), code = val(t.topicCode), title = val(t.topicTitle);
                if (id) seen.add(id);
                const opens = iso(t.topicStartDate), closes = iso(t.topicEndDate), preRelease = iso(t.topicPreReleaseStartDate);
                const at = preRelease ?? opens;
                if (!id || !code || !title || !at) continue;
                records.push({
                    key: `${id}:${fnv32([val(t.topicStatus), opens, closes, title].join('\u001f'))}`,
                    class: 'dsip.topic',
                    at,
                    title: clip(`${val(t.component) ?? 'DoD'} ${code}: ${title}${opens ? `, opens ${opens.slice(0, 10)}` : ''}${closes ? `, closes ${closes.slice(0, 10)}` : ''}`, 300),
                    about: `sbir:dod:${code}`,
                    data: {
                        topicId: id,
                        topicCode: code,
                        title,
                        component: val(t.component),
                        command: val(t.command),
                        program: val(t.program),
                        solicitation: val(t.solicitationNumber),
                        solicitationTitle: val(t.solicitationTitle),
                        cycle: val(t.cycleName),
                        status: val(t.topicStatus),
                        preRelease,
                        opens,
                        closes,
                        url: `https://www.dodsbirsttr.mil/topics/api/public/topics/${encodeURIComponent(id)}/details`,
                    },
                });
            }
        }
        if (total > seen.size) throw new Error(`dsip-topics: ${total} topics are open and ${seen.size} came back`);
        return records;
    },
};
