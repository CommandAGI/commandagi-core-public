import { bodyOf, decodeEntities, json, num, secret, withQuality } from './text.js';

const FORMS = new Set(['13F-HR', '13F-HR/A']);
const pad10 = cik => String(cik).replace(/\D/g, '').padStart(10, '0');

/** The text of the first `<tag>` in `xml`, with or without a namespace prefix (`<ns1:value>`), or null. */
function field(xml, tag) {
    const m = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`).exec(xml);
    return m ? decodeEntities(m[1]).trim() : null;
}
const header = (text, name) => new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm').exec(text)?.[1]?.trim() ?? null;
/** The submissions answer is JSON; a filing's full text is SGML. */
const isSubmissions = response => /^\s*\{/.test(response.text ?? '');
const ymd = d => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null);

/**
 * 13F-HR holdings of one institutional investment manager (`cik`), from EDGAR (keyless; the SEC asks for a user agent
 * with a contact). Two steps: `requests` reads the manager's submissions; `more` names the full text of each 13F-HR
 * and 13F-HR/A whose period is on or after `since` (the newest two on a first read, at most four), and `parse` reads
 * the information table in each. The ingest runtime runs `more` until it names nothing new (docs/sources.md § sec-13f:
 * not yet in the worker).
 *
 * One record per row of the information table. Key `<accession>:<row>`: an amendment has its own accession, so a
 * restatement stays beside what it restates. `at` is the period of the report (the quarter's end). `value` is in US
 * dollars: filings made before 2023-01-03 reported thousands and are multiplied by 1 000.
 */
export default {
    id: 'sec-13f',
    describe: 'SEC 13F-HR holdings of one institutional investment manager (EDGAR information tables); needs a user agent',
    terms: 'sec',
    classes: ['sec.holding.13f'],
    needs: ['sec.USER_AGENT'],
    optional: [],
    minEvery: '6h',
    rate: { by: 'sec', limits: [{ per: '1s', max: 10 }] },
    params: { cik: 'string' },
    requests({ cik }, { secrets } = {}) {
        const agent = secret(secrets, 'sec.USER_AGENT', 'sec-13f');
        return [{ url: `https://data.sec.gov/submissions/CIK${pad10(cik)}.json`, headers: { 'user-agent': agent, accept: 'application/json' } }];
    },
    more({ cik }, responses, { secrets, since } = {}) {
        const agent = secret(secrets, 'sec.USER_AGENT', 'sec-13f');
        const submissions = responses.find(isSubmissions);
        if (!submissions || submissions.status < 200 || submissions.status > 299) return [];
        const recent = json(submissions).filings?.recent ?? {};
        const filings = (recent.form ?? []).map((form, i) => ({ form, accession: recent.accessionNumber[i], period: recent.reportDate[i] }))
            .filter(f => FORMS.has(f.form) && f.accession);
        const chosen = since ? filings.filter(f => f.period && f.period >= since.slice(0, 10)).slice(0, 4) : filings.slice(0, 2);
        const done = new Set(responses.map(r => r.url));
        const id = String(Number(pad10(cik)));
        return chosen
            .map(f => `https://www.sec.gov/Archives/edgar/data/${id}/${f.accession.replaceAll('-', '')}/${f.accession}.txt`)
            .filter(url => !done.has(url))
            .map(url => ({ url, headers: { 'user-agent': agent, accept: 'text/plain' } }));
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            const text = bodyOf(response);
            if (isSubmissions(response)) continue;
            const accession = header(text, 'ACCESSION NUMBER'), form = header(text, 'CONFORMED SUBMISSION TYPE');
            if (!accession || !FORMS.has(form)) throw new Error('sec-13f: not the full text of a 13F-HR filing');
            const period = ymd(header(text, 'CONFORMED PERIOD OF REPORT')), filed = ymd(header(text, 'FILED AS OF DATE'));
            const manager = pad10(header(text, 'CENTRAL INDEX KEY')), managerName = header(text, 'COMPANY CONFORMED NAME');
            const scale = filed && filed < '2023-01-03' ? 1000 : 1;
            const amendmentType = field(text, 'amendmentType');
            const rows = [...text.matchAll(/<(?:[\w-]+:)?infoTable>([\s\S]*?)<\/(?:[\w-]+:)?infoTable>/g)].map(m => m[1]);
            rows.forEach((row, i) => {
                const value = num(field(row, 'value')), shares = num(field(row, 'sshPrnamt'));
                const cusip = field(row, 'cusip');
                if (value === null || shares === null || !cusip) return;
                const issuer = field(row, 'nameOfIssuer'), putCall = field(row, 'putCall');
                records.push({
                    key: `${accession}:${i + 1}`,
                    class: 'sec.holding.13f',
                    at: period,
                    title: `${managerName} 13F ${period}: ${issuer} ${shares} ${field(row, 'sshPrnamtType') ?? ''}${putCall ? ` ${putCall}` : ''}, $${value * scale}`.replace(/\s+,/, ','),
                    about: `cik:${manager}`,
                    data: {
                        manager, managerName, accession, form, period, filed, amendmentType,
                        row: i + 1, issuer, titleOfClass: field(row, 'titleOfClass'), cusip, figi: field(row, 'figi'),
                        value: value * scale, shares, sharesType: field(row, 'sshPrnamtType'), putCall,
                        discretion: field(row, 'investmentDiscretion'), otherManagers: field(row, 'otherManager'),
                        votingSole: num(field(row, 'Sole')), votingShared: num(field(row, 'Shared')), votingNone: num(field(row, 'None')),
                    },
                    // A filing in thousands rounds each value to the thousand; a restatement amendment revises the report it amends.
                    ...withQuality({ u: scale > 1 ? { value: { half: scale / 2 } } : null, status: amendmentType === 'RESTATEMENT' ? 'revised' : null }),
                });
            });
        }
        return records;
    },
};
