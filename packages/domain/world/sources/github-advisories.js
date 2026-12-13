import { advisoryRecord } from './advisories.js';
import { clip, clocked, daysBefore, json } from './text.js';

/** GitHub's ecosystem names (its `ecosystem` query parameter). */
const ECOSYSTEMS = ['actions', 'composer', 'erlang', 'go', 'maven', 'npm', 'nuget', 'other', 'pip', 'pub', 'rubygems', 'rust', 'swift'];
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
/** A package name as an ecosystem writes it: scoped npm names, PyPI's dots, Maven's group:artifact. */
const PACKAGE = /^[@A-Za-z0-9][A-Za-z0-9@/._:-]*$/;

/**
 * GitHub's Advisory Database through the REST API (docs/sources.md § github-advisories), keyless (60 calls an hour per
 * address, shared with github-releases): the reviewed advisories of one `ecosystem`, of the packages named in
 * `affects` (one call for many), or of a `severity`, newest update first, 100 a read; with `since`, those updated from a
 * day before it. One record per version of an advisory (`security.advisory`, `advisories.js`).
 */
export default {
    id: 'github-advisories',
    describe: "GitHub Advisory Database (REST): reviewed advisories of an ecosystem's named packages, newest update first; keyless",
    classes: ['security.advisory'],
    terms: 'github-advisories',
    needs: [],
    optional: [],
    minEvery: '1h',
    // The same 60 an hour of the address that github-releases reads with (docs/sources.md § declared rates).
    rate: { by: 'github', limits: [{ per: '1h', max: 60 }] },
    params: { ecosystem: 'string?', affects: 'string[]?', severity: 'string?' },
    requests({ ecosystem, affects, severity }, { since } = {}) {
        if (ecosystem && !ECOSYSTEMS.includes(ecosystem)) throw new Error(`github-advisories: ecosystem is one of ${ECOSYSTEMS.join(', ')}`);
        if (severity && !SEVERITIES.includes(severity)) throw new Error(`github-advisories: severity is one of ${SEVERITIES.join(', ')}`);
        if (affects && (!ecosystem || affects.some((p) => !PACKAGE.test(p)))) throw new Error('github-advisories: affects names packages of one ecosystem');
        const query = new URLSearchParams({ type: 'reviewed' });
        if (ecosystem) query.set('ecosystem', ecosystem);
        if (affects) query.set('affects', affects.join(','));
        if (severity) query.set('severity', severity);
        const from = daysBefore(since, 1);
        if (from) query.set('updated', `>=${from}`);
        query.set('sort', 'updated');
        query.set('direction', 'desc');
        query.set('per_page', '100');
        return [{ url: `https://api.github.com/advisories?${query}`, headers: { accept: 'application/vnd.github+json', 'user-agent': 'CommandAGI-scripts', 'x-github-api-version': '2022-11-28' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error(`github-advisories: ${body.message ?? 'not a list'}`);
            for (const a of body) {
                if (!a.ghsa_id || !a.updated_at) continue;
                const v3 = a.cvss_severities?.cvss_v3, v4 = a.cvss_severities?.cvss_v4;
                records.push(advisoryRecord({
                    id: a.ghsa_id, database: 'github',
                    aliases: (a.identifiers ?? []).map((i) => i.value).filter((v) => v && v !== a.ghsa_id),
                    summary: clip(a.summary, 300), details: clip(a.description, 1000),
                    severity: a.severity && a.severity !== 'unknown' ? a.severity : null,
                    cvss: v3?.vector_string ? v3.score : null,
                    cvssVector: v3?.vector_string ?? v4?.vector_string ?? null,
                    cwes: (a.cwes ?? []).map((c) => c.cwe_id).filter(Boolean),
                    published: a.published_at ?? null, modified: a.updated_at, withdrawn: a.withdrawn_at ?? null,
                    packages: (a.vulnerabilities ?? []).filter((v) => v.package?.name).slice(0, 20).map((v) => ({
                        ecosystem: v.package.ecosystem, name: v.package.name, vulnerable: v.vulnerable_version_range ?? null, fixed: v.first_patched_version ?? null,
                    })),
                    url: a.html_url ?? `https://github.com/advisories/${a.ghsa_id}`,
                }));
            }
        }
        return clocked(records);
    },
};
