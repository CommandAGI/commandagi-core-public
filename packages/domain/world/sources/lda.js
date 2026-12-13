import { clip, clocked, daysBefore, json, num, secret } from './text.js';

/**
 * Lobbying Disclosure Act filings (docs/sources.md § lda), newest posted first, narrowed by client or registrant name or
 * words of the specific lobbying issues (the API's text search; it has no filter by general issue code). The API is at
 * lda.gov (lda.senate.gov was sunset on 2026-07-31). Key: the filing's UUID. Class `lda.filing.<type>` (`q3`, `q3a` an amendment, `rr` a registration, `mm` a mid-year contribution report …).
 * The key goes in the Authorization header, never in the URL.
 */
export default {
    id: 'lda',
    describe: 'Senate/House lobbying disclosure (LDA) filings by client, registrant or issue; needs an LDA key',
    classes: ['lda.filing.*'],
    terms: 'lda',
    needs: ['lda.API_KEY'],
    optional: [],
    minEvery: '15m',
    rate: { by: 'lda', limits: [{ per: '1m', max: 120 }] },
    params: { client: 'string?', registrant: 'string?', issues: 'string?' },
    requests({ client, registrant, issues }, { secrets, since } = {}) {
        const key = secret(secrets, 'lda.API_KEY', 'lda');
        const query = new URLSearchParams();
        if (client) query.set('client_name', client);
        if (registrant) query.set('registrant_name', registrant);
        if (issues) query.set('filing_specific_lobbying_issues', issues);
        if (since) query.set('filing_dt_posted_after', daysBefore(since, 2));
        query.set('ordering', '-dt_posted');
        query.set('page_size', '25');
        return [{ url: `https://lda.gov/api/v1/filings/?${query}`, headers: { accept: 'application/json', authorization: `Token ${key}` } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results)) throw new Error(`lda: ${body.detail ?? 'no results in the answer'}`);
            for (const f of body.results) {
                if (!f.filing_uuid || !f.dt_posted) continue;
                const registrant = f.registrant?.name ?? null, client = f.client?.name ?? null;
                const issues = (f.lobbying_activities ?? []).map(a => a.general_issue_code).filter(Boolean);
                const money = num(f.income) ?? num(f.expenses);
                records.push({
                    key: f.filing_uuid,
                    class: `lda.filing.${String(f.filing_type ?? 'unknown').toLowerCase()}`,
                    at: new Date(f.dt_posted).toISOString(),
                    title: clip(`${registrant} for ${client}: ${f.filing_type_display ?? f.filing_type} ${f.filing_year}${money != null ? `, $${money}` : ''}${issues.length ? ` (${[...new Set(issues)].join(', ')})` : ''}`, 300),
                    about: `lda:client:${f.client?.id ?? client}`,
                    data: {
                        uuid: f.filing_uuid, type: f.filing_type, typeName: f.filing_type_display ?? null, year: f.filing_year, period: f.filing_period ?? null,
                        registrant, registrantId: f.registrant?.id ?? null, client, clientId: f.client?.id ?? null, income: num(f.income), expenses: num(f.expenses),
                        terminated: f.termination_date ?? null, posted: f.dt_posted, document: f.filing_document_url ?? null,
                        activities: (f.lobbying_activities ?? []).slice(0, 20).map(a => ({ issue: a.general_issue_code, description: clip(a.description, 300), lobbyists: (a.lobbyists ?? []).length, entities: (a.government_entities ?? []).map(g => g.name).slice(0, 10) })),
                    },
                });
            }
        }
        return clocked(records);
    },
};
