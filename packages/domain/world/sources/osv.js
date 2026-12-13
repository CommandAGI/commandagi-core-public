import { advisoryRecord } from './advisories.js';
import { clip, clocked, json } from './text.js';

/** OSV's ecosystem names for the registries the monitors read (https://ossf.github.io/osv-schema/#affectedpackage-field). */
const ECOSYSTEMS = ['npm', 'PyPI', 'crates.io', 'Go', 'Maven', 'NuGet', 'RubyGems', 'Packagist', 'Pub', 'Hex', 'GitHub Actions'];
const QUERY = 'https://api.osv.dev/v1/query';
const VULN = 'https://api.osv.dev/v1/vulns/';
/** An id OSV keys a record by (CVE-2021-44228, GHSA-jfh8-c2jp-5v3q, RUSTSEC-2026-0144 …). */
const ID = /^[A-Za-z][A-Za-z0-9]*-[A-Za-z0-9._:-]{1,80}$/;
/** The aliases one read by id follows: GitHub's reviewed advisories of the same weakness, at most three. */
const ALIASES = 3;
const byId = (id) => ({ url: `${VULN}${encodeURIComponent(id)}`, headers: { accept: 'application/json' }, missing: true });

/** OSV writes nanoseconds (`…19.035733420Z`); a record keeps milliseconds, which every reader parses. */
const ms = (t) => (t ? t.replace(/(\.\d{3})\d+(?=Z|[+-]\d{2}:\d{2}$)/, '$1') : null);

/** The CVSS vector OSV gives: v3 first, else v4. */
function vectorOf(severity) {
    const all = severity ?? [];
    return (all.find((s) => s.type === 'CVSS_V3') ?? all.find((s) => s.type === 'CVSS_V4'))?.score ?? null;
}

/** An affected package's ranges as one string (`>=1.0.0 <4.12.7`, `<0.2.1`), and its first fixed version. */
function rangeOf(affected) {
    const parts = [], fixed = [];
    for (const r of affected.ranges ?? []) {
        if (r.type === 'GIT') continue;
        for (const e of r.events ?? []) {
            if (e.introduced && e.introduced !== '0') parts.push(`>=${e.introduced}`);
            if (e.fixed) { parts.push(`<${e.fixed}`); fixed.push(e.fixed); }
            if (e.last_affected) parts.push(`<=${e.last_affected}`);
        }
    }
    if (!parts.length && affected.versions?.length) parts.push(`${affected.versions.length} versions listed`);
    return { vulnerable: parts.join(' ') || null, fixed: fixed[0] ?? null };
}

const body = (params, pageToken) => JSON.stringify({ package: { name: params.package, ecosystem: params.ecosystem }, ...(params.version ? { version: params.version } : {}), ...(pageToken ? { page_token: pageToken } : {}) });

/**
 * OSV.dev's query API (docs/sources.md § osv), keyless: every advisory OSV holds for one package (`ecosystem` as OSV
 * names it, `package`), or for one `version` of it, by POST; a long answer's next pages by `more` (`next_page_token`).
 * OSV gathers GitHub's, PyPA's, RustSec's and Go's databases and others, so one package's read covers them all. Or one
 * advisory by its `id` (a CVE an exploit's thread follows), then the GitHub advisories its aliases name (`more`); a
 * 404 is OSV's answer that it holds no record of that id, an empty read. One record per version of an advisory
 * (`security.advisory`, `advisories.js`).
 */
export default {
    id: 'osv',
    describe: "OSV.dev: every advisory of one package (or one version of it), or one advisory by id with its GitHub aliases, from the databases OSV gathers; keyless",
    classes: ['security.advisory'],
    terms: 'osv',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { ecosystem: [...ECOSYSTEMS, null], package: 'string?', version: 'string?', id: 'string?' },
    requests(params) {
        if (params.id) {
            if (params.ecosystem || params.package || params.version) throw new Error('osv: id reads one advisory; it takes no ecosystem, package or version');
            if (!ID.test(params.id)) throw new Error(`osv: id is an advisory id (CVE-2021-44228, GHSA-…), not ${JSON.stringify(params.id)}`);
            return [byId(params.id)];
        }
        if (!params.ecosystem || !params.package) throw new Error('osv: a read names an ecosystem and a package, or an id');
        return [{ url: QUERY, method: 'POST', body: body(params), headers: { accept: 'application/json', 'content-type': 'application/json' } }];
    },
    more(params, responses) {
        if (params.id) {
            // One round: the first answer's GitHub aliases, each read by its own id.
            if (responses.length !== 1 || responses[0].status === 404) return [];
            const aliases = (json(responses[0]).aliases ?? []).filter((a) => typeof a === 'string' && /^GHSA-/.test(a));
            return aliases.slice(0, ALIASES).map(byId);
        }
        const token = json(responses.at(-1)).next_page_token;
        if (!token || responses.length >= 4) return [];
        // A page names its next page by a token in the body: the runtime tells requests apart by their body too.
        return [{ url: QUERY, method: 'POST', body: body(params, token), headers: { accept: 'application/json', 'content-type': 'application/json' } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            if (response.status === 404) continue;
            const answer = json(response);
            for (const v of params.id ? [answer] : answer.vulns ?? []) {
                if (!v.id || !v.modified) continue;
                const db = v.database_specific ?? {};
                const packages = (v.affected ?? []).filter((a) => a.package?.name).slice(0, 20).map((a) => ({ ecosystem: a.package.ecosystem, name: a.package.name, ...rangeOf(a) }));
                records.push(advisoryRecord({
                    id: v.id, database: 'osv', aliases: (v.aliases ?? []).filter((x) => typeof x === 'string'),
                    summary: clip(v.summary, 300), details: clip(v.details, 1000),
                    severity: typeof db.severity === 'string' ? db.severity.toLowerCase() : null,
                    cvss: null, cvssVector: vectorOf(v.severity),
                    cwes: Array.isArray(db.cwe_ids) ? db.cwe_ids.filter((c) => typeof c === 'string') : [],
                    published: ms(v.published), modified: ms(v.modified), withdrawn: ms(v.withdrawn),
                    packages,
                    url: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
                }));
            }
        }
        // OSV holds no record of the id: its answer that there is nothing, not a failure.
        if (params.id && responses[0]?.status === 404) return { records: [], empty: true };
        return clocked(records);
    },
};
