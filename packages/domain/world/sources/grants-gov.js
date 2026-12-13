import { clip, fnv32, json } from './text.js';

const API = 'https://api.grants.gov/v1/api/search2';
const ROWS = 1000;
const MAX_PAGES = 5;
/** The statuses search2 takes (`oppStatuses`, joined by "|"). */
const STATUSES = ['forecasted', 'posted', 'closed', 'archived'];

/** Grants.gov writes days as MM/DD/YYYY, and an absent one as "". */
const day = text => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(text ?? '').trim());
    return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
};
const FETCH = 'https://api.grants.gov/v1/api/fetchOpportunity';
/** An award bound as the opportunity prints it: a number, or null when it prints "none" or nothing. */
const amount = v => (v !== null && v !== undefined && /^\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);
/** Grants.gov prints a time as "Jun 01, 2026 12:57:05 PM EDT"; the day and clock as printed, in ISO form (the zone is dropped: one opportunity's files share it). */
const printedTime = text => {
    const m = /^([A-Z][a-z]{2}) (\d{2}), (\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([AP])M/.exec(String(text ?? '').trim());
    const month = m ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1]) + 1 : 0;
    if (!month) return null;
    const hour = Number(m[4]) % 12 + (m[7] === 'P' ? 12 : 0);
    return `${m[3]}-${String(month).padStart(2, '0')}-${m[2]}T${String(hour).padStart(2, '0')}:${m[5]}:${m[6]}`;
};
/** The notice's folders that hold the announcement itself (Grants.gov's own folder types), not forms or supporting files. */
const NOTICE_FOLDERS = ['Full Announcement', 'Revised Full Announcement'];
const DOWNLOAD = 'https://apply07.grants.gov/grantsws/rest/opportunity/att/download/';
const val = v => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

function request({ keyword, agencies, cfda, statuses = ['forecasted', 'posted'] }, start) {
    for (const s of statuses) if (!STATUSES.includes(s)) throw new Error(`grants-gov: a status is one of ${STATUSES.join(', ')}`);
    const body = { rows: ROWS, startRecordNum: start, oppStatuses: statuses.join('|'), ...(keyword ? { keyword } : {}), ...(agencies?.length ? { agencies: agencies.join('|') } : {}), ...(cfda ? { cfda } : {}) };
    return { url: API, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) };
}

/**
 * Grants.gov's search2 API (docs/sources.md § grants-gov), keyless JSON by POST: the federal funding opportunities
 * (notices of funding opportunity and forecasts) of every agency, narrowed by words (`keyword`, the API's own search),
 * agency codes (`agencies`: `HHS-NIH11`, `DOE-ARPAE`, `NSF`), assistance listings (`cfda`) and statuses (`statuses`,
 * absent: forecasted and posted). 1 000 a page, at most 5 pages (all of Grants.gov's
 * forecasted and posted opportunities were 1 461 on 2026-11-03); a read that saw fewer than the count says so as a gap.
 *
 * Class `grants-gov.opportunity`. Key `<id>:<FNV-1a of status, open and close date>`: a forecast that is posted, or a
 * moved deadline, is a new record.
 */
export default {
    id: 'grants-gov',
    describe: 'Grants.gov search2: federal funding opportunities and forecasts by keyword, agency, assistance listing and status; keyless',
    classes: ['grants-gov.opportunity'],
    terms: 'grants-gov',
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { keyword: 'string?', agencies: 'string[]?', cfda: 'string?', statuses: 'string[]?' },
    /**
     * The second read of an opportunity (docs/capital.md § topics' full text): fetchOpportunity, keyless JSON by POST.
     * The description is the synopsis's (a forecast's, for a forecast) as Grants.gov prints it, HTML and all; so is the
     * eligibility text. The search answer holds neither. The announcement's attachments (`synopsisAttachmentFolders`, the
     * folders of the announcement) are listed as `documents`: { name, type (the file name's extension), url, bytes, at, folder }.
     */
    detail: {
        fields: ['eligibility', 'awardCeiling', 'awardFloor', 'documents'],
        rate: { per: '1m', max: 50 },
        wants: data => data.status === 'posted',
        requests: data => [{ url: FETCH, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ opportunityId: Number(data.id) }) }],
        parse(data, responses) {
            const body = json(responses[0]);
            if (body?.errorcode !== 0 || !body?.data) throw new Error(`grants-gov: ${body?.msg ?? 'not an opportunity'}`);
            if (String(body.data.id) !== String(data.id)) throw new Error(`grants-gov: asked for ${data.id} and got ${body.data.id}`);
            const forecast = body.data.docType === 'forecast', s = (forecast ? body.data.forecast : body.data.synopsis) ?? {};
            return {
                description: val(forecast ? s.forecastDesc : s.synopsisDesc), descriptionFormat: 'html', descriptionUrl: data.url,
                eligibility: val(s.applicantEligibilityDesc), awardCeiling: amount(s.awardCeiling), awardFloor: amount(s.awardFloor),
                documents: (forecast ? [] : body.data.synopsisAttachmentFolders ?? []).filter(f => NOTICE_FOLDERS.includes(f.folderType)).flatMap(f => (f.synopsisAttachments ?? []).map(a => ({
                    name: a.fileName, type: /\.([A-Za-z0-9]+)$/.exec(a.fileName ?? '')?.[1].toLowerCase() ?? null, url: `${DOWNLOAD}${a.id}`,
                    bytes: Number.isFinite(Number(a.fileLobSize)) ? Number(a.fileLobSize) : null, at: printedTime(a.createdDate), folder: f.folderType,
                }))),
            };
        },
    },
    /**
     * The third read (docs/capital.md § notice attachments): the newest of the announcement's attachments, its text taken
     * by the document's format. The files are downloads of the same host, read at the detail's pace.
     */
    attachment: {
        rate: { per: '1m', max: 50 },
        wants: data => data.status === 'posted',
    },
    requests(params) {
        return [request(params, 0)];
    },
    more(params, responses) {
        const hits = Number(json(responses[0])?.data?.hitCount ?? 0);
        const pages = Math.min(Math.ceil(hits / ROWS), MAX_PAGES);
        return Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => request(params, (i + 1) * ROWS));
    },
    parse(_params, responses) {
        const records = [], seen = new Set();
        let hits = 0;
        for (const response of responses) {
            const body = json(response);
            if (body?.errorcode !== 0 || !Array.isArray(body?.data?.oppHits)) throw new Error(`grants-gov: ${body?.msg ?? 'not a search answer'}`);
            hits = Math.max(hits, Number(body.data.hitCount) || 0);
            for (const o of body.data.oppHits) {
                const id = val(o.id), title = val(o.title), opens = day(o.openDate), closes = day(o.closeDate), status = val(o.oppStatus);
                if (!id || seen.has(id)) continue;
                seen.add(id);
                if (!title || !opens) continue;
                records.push({
                    key: `${id}:${fnv32([status, opens, closes].join('\u001f'))}`,
                    class: 'grants-gov.opportunity',
                    at: opens,
                    title: clip(`${val(o.agencyCode) ?? val(o.agency) ?? 'Grants.gov'} ${val(o.number) ?? id}: ${title}${status ? ` (${status})` : ''}${closes ? `, closes ${closes}` : ''}`, 300),
                    about: `grants-gov:${id}`,
                    data: {
                        id,
                        number: val(o.number),
                        title,
                        agency: val(o.agency),
                        agencyCode: val(o.agencyCode),
                        status,
                        docType: val(o.docType),
                        opens,
                        closes,
                        cfda: (o.cfdaList ?? []).map(val).filter(Boolean),
                        url: `https://www.grants.gov/search-results-detail/${id}`,
                    },
                });
            }
        }
        return seen.size < hits ? { records, gap: { state: 'not_observed', reason: `${hits} opportunities match and the pages held ${seen.size}` } } : records;
    },
};
