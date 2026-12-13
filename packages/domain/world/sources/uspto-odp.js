import { clip, clocked, json, secret } from './text.js';

const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? ''));
const day = d => (isDay(String(d ?? '').slice(0, 10)) ? String(d).slice(0, 10) : null);
/** A Lucene phrase for the search's `q`: a name with a quote or a backslash is refused, not escaped. */
function phrase(name, value) {
    if (/["\\]/.test(value)) throw new Error(`uspto-odp: ${name} holds no quote`);
    return `"${value}"`;
}

/**
 * The USPTO Open Data Portal's Patent File Wrapper search (docs/sources.md § uspto-odp; PatentsView moved into it):
 * the applications of one first applicant (`applicant`, as filed) or of one CPC symbol (`cpc`, a class, subclass or
 * group; a prefix), newest status first, 100 a read, by POST. Each status of an application is a record (key: the
 * application, its status code and day): a grant is the status "Patented Case". Needs an ODP API key (free, with an
 * ID.me check of a person: docs/next.md § waiting on the owner). The field names are the portal's documented ones;
 * no answer has been read live.
 */
export default {
    id: 'uspto-odp',
    describe: 'USPTO Open Data Portal: patent applications and grants by first applicant or CPC symbol, newest status first; needs an ODP API key',
    classes: ['uspto.application'],
    terms: 'uspto',
    needs: ['uspto.API_KEY'],
    optional: [],
    minEvery: '6h',
    params: { applicant: 'string?', cpc: 'string?' },
    requests({ applicant, cpc }, { secrets } = {}) {
        if (!applicant === !cpc) throw new Error('uspto-odp: name an applicant or a cpc symbol, not both');
        if (cpc && !/^[A-HY]\d{2}[A-Z](\d{1,4}(\/\d{1,6})?)?$/.test(cpc)) throw new Error(`uspto-odp: a CPC symbol is like B25J or G06N3/067, not ${JSON.stringify(cpc)}`);
        const key = secret(secrets, 'uspto.API_KEY', 'uspto-odp');
        const q = applicant ? `applicationMetaData.firstApplicantName:${phrase('applicant', applicant)}` : `applicationMetaData.cpcClassificationBag:${cpc.replace('/', '\\/')}*`;
        const body = JSON.stringify({ q, sort: [{ field: 'applicationMetaData.applicationStatusDate', order: 'desc' }], pagination: { offset: 0, limit: 100 } });
        return [{ url: 'https://api.uspto.gov/api/v1/patent/applications/search', method: 'POST', body, headers: { accept: 'application/json', 'content-type': 'application/json', 'x-api-key': key } }];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            // The portal answers 404 when the search matches nothing: no records, not a failed read.
            if (response.status === 404 && /no matching records/i.test(response.text ?? '')) continue;
            const body = json(response);
            if (!Array.isArray(body.patentFileWrapperDataBag)) throw new Error(`uspto-odp: ${body.errorDetails ?? body.message ?? 'no patentFileWrapperDataBag in the answer'}`);
            for (const w of body.patentFileWrapperDataBag) {
                const m = w.applicationMetaData ?? {};
                const application = w.applicationNumberText;
                const statusDate = day(m.applicationStatusDate), filed = day(m.filingDate);
                const at = statusDate ?? filed;
                if (!application || !at) continue;
                const status = m.applicationStatusDescriptionText ?? 'unknown';
                const statusCode = m.applicationStatusCode != null ? String(m.applicationStatusCode) : null;
                const applicants = (m.applicantBag ?? []).map(a => a.applicantNameText).filter(Boolean);
                records.push({
                    key: `${application}:${statusCode ?? status}:${at}`,
                    class: 'uspto.application',
                    at,
                    title: clip(`${application}${m.patentNumber ? ` (US ${m.patentNumber})` : ''}: ${m.inventionTitle ?? 'untitled'}: ${status}, ${at}`, 300),
                    about: `uspto:${application}`,
                    data: {
                        application, title: m.inventionTitle ?? '', applicants: applicants.length ? applicants : [m.firstApplicantName].filter(Boolean),
                        inventors: [m.firstInventorName].filter(Boolean), filed, status, statusCode, statusDate, type: m.applicationTypeLabelName ?? null,
                        patent: m.patentNumber ? String(m.patentNumber) : null, granted: day(m.grantDate),
                        publication: m.earliestPublicationNumber ?? null, published: day(m.earliestPublicationDate),
                        cpc: m.cpcClassificationBag ?? [],
                    },
                });
            }
        }
        return clocked(records);
    },
};
