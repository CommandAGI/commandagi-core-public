import { clip, clocked, fnv32, json } from './text.js';

const BASE = 'https://services.nvd.nist.gov/rest/json/cves/2.0';
const PAGE = 500;
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const DAY = 86400000;
/** The NVD refuses a lastMod window longer than 120 days. */
const WINDOW_DAYS = 120;
const iso = (t) => new Date(t).toISOString();
/** The NVD writes times without a zone; they are UTC. */
const utc = (t) => (t ? (/[zZ]$|[+-]\d{2}:\d{2}$/.test(t) ? t : `${t}Z`) : null);
const english = (list) => (list ?? []).find((d) => d.lang === 'en')?.value ?? null;

/** The metric of a CVSS version: the NVD's own (Primary) when it scored, else the first a CNA gave. */
function metric(list) {
    if (!list?.length) return null;
    return list.find((m) => m.type === 'Primary') ?? list[0];
}

/** `<vendor>:<product>` of the vulnerable CPE matches, else of the CNA's affected list; at most 20, in order. */
function products(cve) {
    const out = new Set();
    for (const config of cve.configurations ?? []) for (const node of config.nodes ?? []) for (const m of node.cpeMatch ?? []) {
        if (!m.vulnerable) continue;
        const [, , , vendor, product] = String(m.criteria ?? '').split(':');
        if (vendor && product) out.add(`${vendor}:${product}`);
    }
    if (!out.size) for (const a of cve.affected ?? []) for (const d of a.affectedData ?? []) if (d.vendor && d.product) out.add(`${d.vendor}:${d.product}`);
    return [...out].slice(0, 20);
}

/** A CVE id. */
const CVE = /^CVE-\d{4}-\d{4,}$/;

function request(params, since, startIndex) {
    // One CVE by its id: its record as the NVD holds it now, whatever changed it (an exploit's own thread).
    if (params.cve) return { url: `${BASE}?cveId=${params.cve}`, headers: { accept: 'application/json' } };
    const query = new URLSearchParams();
    if (since) {
        // From a day before since (the NVD's index lags its own times), for the longest window the API takes.
        const start = Date.parse(since) - DAY;
        if (!Number.isFinite(start)) throw new Error(`nvd-cve: since is not an ISO time: ${since}`);
        query.set('lastModStartDate', iso(start));
        query.set('lastModEndDate', iso(start + WINDOW_DAYS * DAY));
    }
    if (params.severity) query.set('cvssV3Severity', params.severity);
    if (params.keyword) query.set('keywordSearch', params.keyword);
    if (params.cpe) query.set('virtualMatchString', params.cpe);
    query.set('resultsPerPage', String(PAGE));
    query.set('startIndex', String(startIndex));
    // hasKev takes no value; URLSearchParams would write `hasKev=`.
    return { url: `${BASE}?${query}${params.kev ? '&hasKev' : ''}`, headers: { accept: 'application/json' } };
}

/**
 * The NVD's CVE API 2.0 (docs/sources.md § nvd-cve), keyless: the CVEs the NVD changed from a day before `since`, with
 * a CVSS v3 `severity`, a `keyword`, a CPE match string (`cpe`) or the KEV mark (`kev`) to narrow them; 500 a page and
 * the next pages by `more` (at most 2 000 a read; the rest is a gap the read says). One record per version of a CVE: the
 * key holds a hash of what the record says, so a change that says nothing new (a reference added) is no new record.
 * Or one CVE by its id (`cve`): its record now, one request, whatever window. Keyless reads share 5 requests in 30
 * seconds per address; a key would allow 50 (docs/next.md § waiting on the owner).
 */
export default {
    id: 'nvd-cve',
    describe: 'NVD CVE API 2.0: CVEs changed since the last read, by CVSS v3 severity, keyword, CPE or KEV mark; or one CVE by its id; keyless',
    classes: ['security.cve'],
    terms: 'nvd',
    needs: [],
    optional: [],
    // The NVD asks a client to sync its changes at most once every two hours.
    minEvery: '2h',
    // A first read is one day of changes. Without a since the API answers from its oldest CVE: start keeps one.
    start: '1d',
    rate: { by: 'nvd-anonymous', limits: [{ per: '1m', max: 5 }] },
    params: { severity: 'string?', keyword: 'string?', cpe: 'string?', kev: 'boolean?', cve: 'string?' },
    requests(params, { since } = {}) {
        if (params.cve !== undefined && !CVE.test(params.cve)) throw new Error(`nvd-cve: cve is a CVE id (CVE-2021-44228), not ${JSON.stringify(params.cve)}`);
        if (params.cve && (params.severity || params.keyword || params.cpe || params.kev)) throw new Error('nvd-cve: cve reads one CVE; it takes no severity, keyword, cpe or kev');
        if (params.severity && !SEVERITIES.includes(params.severity)) throw new Error(`nvd-cve: severity is one of ${SEVERITIES.join(', ')}`);
        if (params.cpe && !/^cpe:2\.3:[aho*]:\S+$/.test(params.cpe)) throw new Error('nvd-cve: cpe is a CPE 2.3 match string (cpe:2.3:a:<vendor>:<product>…)');
        return [request(params, since, 0)];
    },
    more(params, responses, { since } = {}) {
        if (params.cve) return [];
        const last = json(responses.at(-1));
        const next = (last.startIndex ?? 0) + (last.resultsPerPage ?? 0);
        if (!(next < (last.totalResults ?? 0)) || responses.length >= 4) return [];
        return [request(params, since, next)];
    },
    parse(params, responses) {
        const records = [];
        let left = 0;
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.vulnerabilities)) throw new Error(`nvd-cve: ${body.message ?? 'not a CVE list'}`);
            left = (body.totalResults ?? 0) - (body.startIndex ?? 0) - (body.resultsPerPage ?? 0);
            for (const { cve } of body.vulnerabilities) {
                if (!cve?.id || !cve.lastModified || !cve.published) continue;
                const v3 = metric(cve.metrics?.cvssMetricV31) ?? metric(cve.metrics?.cvssMetricV30);
                const v4 = metric(cve.metrics?.cvssMetricV40);
                const data = {
                    id: cve.id, status: cve.vulnStatus ?? 'Received', published: utc(cve.published), modified: utc(cve.lastModified), source: cve.sourceIdentifier ?? 'unknown',
                    description: clip(english(cve.descriptions), 1000),
                    cvss3: v3?.cvssData?.baseScore ?? null, cvss3Severity: v3?.cvssData?.baseSeverity ?? null, cvss3Vector: v3?.cvssData?.vectorString ?? null, cvss3By: v3?.source ?? null,
                    cvss4: v4?.cvssData?.baseScore ?? null, cvss4Severity: v4?.cvssData?.baseSeverity ?? null,
                    cwes: [...new Set((cve.weaknesses ?? []).flatMap((w) => (w.description ?? []).map((d) => d.value)).filter((c) => /^CWE-\d+$/.test(c)))],
                    products: products(cve),
                    kevAdded: cve.cisaExploitAdd ?? null, kevDue: cve.cisaActionDue ?? null,
                    references: (cve.references ?? []).length,
                    url: `https://nvd.nist.gov/vuln/detail/${cve.id}`,
                };
                const { modified, references, ...said } = data;
                const score = data.cvss3 != null ? ` CVSS ${data.cvss3} ${data.cvss3Severity}` : data.cvss4 != null ? ` CVSS 4 ${data.cvss4} ${data.cvss4Severity}` : '';
                records.push({
                    key: `${cve.id}:${fnv32(JSON.stringify(said))}`,
                    class: 'security.cve',
                    at: data.modified,
                    title: clip(`${cve.id}${score} (${data.status})${data.kevAdded ? ', known exploited' : ''}: ${data.description ?? ''}`, 300),
                    about: `cve:${cve.id}`,
                    data,
                });
            }
        }
        const out = clocked(records);
        // More changes than a read takes: the rest is said, not guessed.
        return left > 0 ? { records: out, gap: { state: 'not_observed', reason: `${left} changed CVEs past the pages one read takes` } } : out;
    },
};
