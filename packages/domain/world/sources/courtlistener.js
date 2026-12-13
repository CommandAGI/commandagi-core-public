import { clip, clocked, daysBefore, json } from './text.js';

const SITE = 'https://www.courtlistener.com';

/**
 * CourtListener's search API v4 (docs/sources.md § courtlistener), Free Law Project: the newest opinions (one record
 * per opinion cluster: a decision with its majority, concurring and dissenting opinions) or the newest dockets of one
 * court (`scotus`, `ca2`, `ca9`, `cadc`, `cafc`, `delch` …), by date filed, 20 a read; `query` narrows by the search's
 * words. Keyless today; `courtlistener.API_TOKEN`, when held, goes in the `Authorization` header.
 */
export default {
    id: 'courtlistener',
    describe: 'CourtListener (Free Law Project): new opinions and dockets of a named court; keyless, a token when held',
    classes: ['court.opinion', 'court.docket'],
    terms: 'courtlistener',
    needs: [],
    optional: ['courtlistener.API_TOKEN'],
    minEvery: '1h',
    params: { court: 'string', kind: ['opinions', 'dockets'], query: 'string?' },
    requests({ court, kind, query }, { secrets, since } = {}) {
        const q = new URLSearchParams();
        q.set('type', kind === 'opinions' ? 'o' : 'd');
        q.set('court', court);
        if (query) q.set('q', query);
        if (since) q.set('filed_after', daysBefore(since, 7));
        q.set('order_by', 'dateFiled desc');
        const headers = { accept: 'application/json' };
        if (secrets?.['courtlistener.API_TOKEN']) headers.authorization = `Token ${secrets['courtlistener.API_TOKEN']}`;
        return [{ url: `${SITE}/api/rest/v4/search/?${q}`, headers }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results)) throw new Error(`courtlistener: ${body.detail ?? 'no results in the answer'}`);
            for (const r of body.results) {
                if (!r.dateFiled) continue;
                if (params.kind === 'opinions') {
                    if (r.cluster_id == null) continue;
                    records.push({
                        key: `cluster-${r.cluster_id}`,
                        class: 'court.opinion',
                        at: r.dateFiled,
                        title: clip(`${r.court_citation_string ?? r.court_id}: ${r.caseName}${r.docketNumber ? ` (${r.docketNumber})` : ''}, filed ${r.dateFiled}`, 300),
                        about: `court:${r.court_id}`,
                        data: {
                            cluster: r.cluster_id, docket: r.docket_id ?? null, court: r.court_id, caseName: r.caseName, docketNumber: r.docketNumber || null, filed: r.dateFiled,
                            status: r.status || null, judge: r.judge || null, citations: r.citation ?? [],
                            opinions: (r.opinions ?? []).slice(0, 10).map(o => ({ id: o.id, type: o.type ?? null, perCuriam: o.per_curiam === true, document: o.download_url || null })),
                            url: r.absolute_url ? `${SITE}${r.absolute_url}` : null,
                        },
                    });
                }
                else {
                    if (r.docket_id == null) continue;
                    records.push({
                        key: `docket-${r.docket_id}`,
                        class: 'court.docket',
                        at: r.dateFiled,
                        title: clip(`${r.court_citation_string ?? r.court_id}: ${r.caseName}${r.docketNumber ? ` (${r.docketNumber})` : ''}, docketed ${r.dateFiled}`, 300),
                        about: `court:${r.court_id}`,
                        data: {
                            docket: r.docket_id, court: r.court_id, caseName: r.caseName, docketNumber: r.docketNumber || null, filed: r.dateFiled, terminated: r.dateTerminated ?? null,
                            nature: r.suitNature || null, cause: r.cause || null, url: r.docket_absolute_url ? `${SITE}${r.docket_absolute_url}` : null,
                        },
                    });
                }
            }
        }
        return clocked(records);
    },
};
